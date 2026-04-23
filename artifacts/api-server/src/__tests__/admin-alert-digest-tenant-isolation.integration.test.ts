import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Integration test: the admin alert email digest must group alerts by
 * `org_id` and only deliver each org-tagged alert to admins of that org.
 *
 * Without tenant scoping, AP invoice override alerts (which contain
 * supplier/invoice details) would be emailed to admins in unrelated
 * tenants. This test exercises `runAdminAlertDigest` end-to-end with a
 * mocked SMTP transport and asserts:
 *   - Org A's override alert is only emailed to Org A admins.
 *   - Org B's override alert is only emailed to Org B admins.
 *   - The two emails have disjoint recipient lists (no cross-tenant leak).
 */

const sentMessages: Array<{ to: string[]; subject: string; text: string }> = [];

vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async (msg: { to: string | string[]; subject: string; text: string }) => {
    const to = Array.isArray(msg.to) ? msg.to : [msg.to];
    sentMessages.push({ to, subject: msg.subject, text: msg.text });
    return true;
  }),
}));

const TAG = `__digest_iso__${process.pid}`;
const orgA = 90_001;
const orgB = 90_002;
let roleId = 0;
const userIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  await import("../app");

  // Make sure the alerts table exists (lazy-created on first upsert).
  const { upsertAdminAlert } = await import("../services/admin-alerts");
  await upsertAdminAlert({ code: `${TAG}-bootstrap`, title: "bootstrap", orgId: orgA });
  await pool.query(`DELETE FROM admin_alerts WHERE code = $1`, [`${TAG}-bootstrap`]);

  // Reuse an existing admin role_key recognised by the digest
  // (super_admin/hospital_admin/org_admin/admin). We create a per-test
  // role row scoped to a synthetic org so we don't perturb real data.
  const r = await exec(sql`
    INSERT INTO roles (org_id, role_key, role_name, is_system_role)
    VALUES (${orgA}, ${`${TAG}-org_admin`}, ${`${TAG}-Org Admin`}, false)
    RETURNING id
  `);
  roleId = Number((r.rows[0] as { id: number }).id);

  const adminA = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, email, role, is_active)
    VALUES (${`${TAG}-A1`}, 'x', 'Admin A1', ${`${TAG.toLowerCase()}-a1@test`}, 'finance_user', true)
    RETURNING id
  `);
  const adminAId = Number((adminA.rows[0] as { id: number }).id);
  userIds.push(adminAId);
  await exec(sql`
    INSERT INTO user_roles (user_id, role_id, org_id, is_active)
    VALUES (${adminAId}, ${roleId}, ${orgA}, true)
  `);
  // Override the role_key resolution: the digest joins via roles.role_key.
  // We stored a synthetic key above; alias it to a recognised admin key by
  // also inserting a row with role_key='org_admin' for the same org.
  const orgAdminRoleA = await exec(sql`
    INSERT INTO roles (org_id, role_key, role_name, is_system_role)
    VALUES (${orgA}, 'org_admin', ${`${TAG}-A-OrgAdmin`}, false)
    RETURNING id
  `);
  await exec(sql`
    INSERT INTO user_roles (user_id, role_id, org_id, is_active)
    VALUES (${adminAId}, ${Number((orgAdminRoleA.rows[0] as { id: number }).id)}, ${orgA}, true)
  `);

  const adminB = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, email, role, is_active)
    VALUES (${`${TAG}-B1`}, 'x', 'Admin B1', ${`${TAG.toLowerCase()}-b1@test`}, 'finance_user', true)
    RETURNING id
  `);
  const adminBId = Number((adminB.rows[0] as { id: number }).id);
  userIds.push(adminBId);
  const orgAdminRoleB = await exec(sql`
    INSERT INTO roles (org_id, role_key, role_name, is_system_role)
    VALUES (${orgB}, 'org_admin', ${`${TAG}-B-OrgAdmin`}, false)
    RETURNING id
  `);
  await exec(sql`
    INSERT INTO user_roles (user_id, role_id, org_id, is_active)
    VALUES (${adminBId}, ${Number((orgAdminRoleB.rows[0] as { id: number }).id)}, ${orgB}, true)
  `);
});

afterAll(async () => {
  await pool.query(`DELETE FROM admin_alerts WHERE code LIKE $1`, [`${TAG}%`]);
  if (userIds.length > 0) {
    await pool.query(
      `DELETE FROM user_roles WHERE user_id = ANY($1::int[])`,
      [userIds],
    );
    await pool.query(
      `DELETE FROM auth_users WHERE id = ANY($1::int[])`,
      [userIds],
    );
  }
  await pool.query(
    `DELETE FROM roles WHERE org_id IN ($1, $2) AND role_name LIKE $3`,
    [orgA, orgB, `${TAG}%`],
  );
  await pool.query(
    `DELETE FROM admin_alert_digest_log WHERE fingerprint LIKE $1`,
    [`%${TAG}%`],
  );
});

describe("Admin alert email digest: tenant isolation", () => {
  it("delivers each org's override alert only to that org's admins", async () => {
    const { upsertAdminAlert } = await import("../services/admin-alerts");
    const { runAdminAlertDigest } = await import("../services/admin-alert-digest");

    const codeA = `${TAG}-finance.ap_invoice_override.${orgA}.1`;
    const codeB = `${TAG}-finance.ap_invoice_override.${orgB}.1`;
    await upsertAdminAlert({
      code: codeA,
      title: `Org A: AP invoice INV-A1 approved with override`,
      severity: "warning",
      orgId: orgA,
      payload: { kind: "ap_invoice_override", supplier_name: "ACME-A" },
    });
    await upsertAdminAlert({
      code: codeB,
      title: `Org B: AP invoice INV-B1 approved with override`,
      severity: "warning",
      orgId: orgB,
      payload: { kind: "ap_invoice_override", supplier_name: "ACME-B" },
    });

    sentMessages.length = 0;
    const result = await runAdminAlertDigest({ force: true });
    expect(result.status).toBe("sent");

    const orgAEmail = `${TAG.toLowerCase()}-a1@test`;
    const orgBEmail = `${TAG.toLowerCase()}-b1@test`;

    const msgsForA = sentMessages.filter(m => m.text.includes("INV-A1"));
    const msgsForB = sentMessages.filter(m => m.text.includes("INV-B1"));
    expect(msgsForA.length).toBeGreaterThan(0);
    expect(msgsForB.length).toBeGreaterThan(0);

    // Org A's content goes only to Org A admins (and never to Org B admins).
    for (const m of msgsForA) {
      expect(m.to).toContain(orgAEmail);
      expect(m.to).not.toContain(orgBEmail);
    }
    // Org B's content goes only to Org B admins (and never to Org A admins).
    for (const m of msgsForB) {
      expect(m.to).toContain(orgBEmail);
      expect(m.to).not.toContain(orgAEmail);
    }
    // No single email mixes the two orgs' invoice details.
    for (const m of sentMessages) {
      expect(m.text.includes("INV-A1") && m.text.includes("INV-B1")).toBe(false);
    }
  });
});
