import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Integration test: the admin alert digest preview must surface the
 * resolved recipient list — computed from the same path the scheduled
 * send uses (role-derived org admins ∪ operator extras, minus the
 * centralized opt-out list). This lets admins catch silent
 * misconfigurations (empty role list, a former admin still on the list)
 * before the next digest fires. No email is ever sent by the preview.
 */

vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async () => true),
}));

const TAG = `__digest_preview__${process.pid}`;
const org = 91_001;
const adminEmail = `${TAG.toLowerCase()}-admin@test.local`;
const userIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  await import("../app");

  const { upsertAdminAlert } = await import("../services/admin-alerts");
  await upsertAdminAlert({ code: `${TAG}-bootstrap`, title: "bootstrap", orgId: org });
  await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [`${TAG}-bootstrap`]);

  const admin = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, email, role, is_active)
    VALUES (${`${TAG}-A1`}, 'x', 'Admin A1', ${adminEmail}, 'finance_user', true)
    RETURNING id
  `);
  const adminId = Number((admin.rows[0] as { id: number }).id);
  userIds.push(adminId);

  const role = await exec(sql`
    INSERT INTO roles (org_id, role_key, role_name, is_system_role)
    VALUES (${org}, 'org_admin', ${`${TAG}-OrgAdmin`}, false)
    RETURNING id
  `);
  await exec(sql`
    INSERT INTO user_roles (user_id, role_id, org_id, is_active)
    VALUES (${adminId}, ${Number((role.rows[0] as { id: number }).id)}, ${org}, true)
  `);
});

afterAll(async () => {
  await pool.query(`DELETE FROM admin_alerts WHERE code LIKE $1`, [`${TAG}%`]);
  if (userIds.length > 0) {
    await pool.query(`DELETE FROM user_roles WHERE user_id = ANY($1::int[])`, [userIds]);
    await pool.query(`DELETE FROM auth_users WHERE id = ANY($1::int[])`, [userIds]);
  }
  await pool.query(
    `DELETE FROM roles WHERE org_id = $1 AND role_name LIKE $2`,
    [org, `${TAG}%`],
  );
});

describe("Admin alert digest preview: resolved recipients", () => {
  it("surfaces role-derived admins, applies extras, and honours opt-outs without sending", async () => {
    const { upsertAdminAlert } = await import("../services/admin-alerts");
    const { previewDigest } = await import("../services/admin-alert-digest");
    const email = await import("../services/email");

    await upsertAdminAlert({
      code: `${TAG}-finance.ap_invoice_override.${org}.1`,
      title: `Org: AP invoice INV-1 approved with override`,
      severity: "warning",
      orgId: org,
      payload: { kind: "ap_invoice_override" },
    });

    // Base: the role-derived admin should be present.
    const base = await previewDigest();
    expect(base.hasAlerts).toBe(true);
    expect(base.recipients).toContain(adminEmail);
    expect(base.recipientCount).toBe(base.recipients.length);
    expect(base.recipientBuckets.some(b => b.recipients.includes(adminEmail))).toBe(
      true,
    );

    // Extras override is unioned in live.
    const extra = `${TAG.toLowerCase()}-ops@test.local`;
    const withExtra = await previewDigest({ extraRecipients: [extra] });
    expect(withExtra.recipients).toContain(adminEmail);
    expect(withExtra.recipients).toContain(extra);

    // Excluding the role admin drops it from the resolved list.
    const withExclusion = await previewDigest({
      extraRecipients: [extra],
      excludedRecipients: [adminEmail],
    });
    expect(withExclusion.recipients).not.toContain(adminEmail);
    expect(withExclusion.recipients).toContain(extra);

    // The preview never sends.
    expect(email.sendMail).not.toHaveBeenCalled();
  });
});
