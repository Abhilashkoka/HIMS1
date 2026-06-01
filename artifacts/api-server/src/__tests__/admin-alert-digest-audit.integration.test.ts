import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";

vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async () => true),
}));

import {
  updateDigestSettings,
  listDigestSettingsAudit,
  countDigestSettingsAudit,
  getDigestSettings,
} from "../services/admin-alert-digest";

/**
 * The digest settings row is a singleton overwritten on every Save. This
 * test verifies that each successful change writes an audit row recording
 * who changed it, when, and a JSON diff of the changed fields — and that a
 * no-op Save does not create a spurious audit entry.
 */

const TAG = `__digestaudit__${process.pid}`;
let actorId = 0;
const actorEmail = `${TAG.toLowerCase()}-actor@test`;

beforeAll(async () => {
  await import("../app");
  const r = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, email, role, is_active)
    VALUES (${`${TAG}-actor`}, 'x', 'Audit Actor', ${actorEmail}, 'org_admin', true)
    RETURNING id
  `);
  actorId = Number((r.rows[0] as { id: number }).id);
  // Ensure the singleton settings row exists (lazy table creation), then
  // touch the listing helper so the lazily-created audit table exists too.
  await getDigestSettings();
  await listDigestSettingsAudit(1);
  // Reset the singleton settings to a known baseline that differs from the
  // values the first test writes, so the change is never a no-op across
  // repeat runs (the settings row persists between test runs).
  await pool.query(
    `UPDATE admin_alert_digest_settings
        SET frequency = 'daily',
            hour_of_day = 0,
            minute_of_hour = 0,
            day_of_week = 0,
            timezone = 'UTC',
            extra_recipients = '{}'::text[],
            excluded_recipients = '{}'::text[],
            immediate_email_threshold = 0
      WHERE id = 1`,
  );
  // Clean slate for the audit trail.
  await pool.query(`DELETE FROM admin_alert_digest_settings_audit`);
});

afterAll(async () => {
  await pool.query(`DELETE FROM admin_alert_digest_settings_audit`).catch(() => {});
  if (actorId) {
    await pool.query(`DELETE FROM auth_users WHERE id = $1`, [actorId]);
  }
});

describe("admin alert digest settings audit trail", () => {
  it("records a diff with actor identity on a real change", async () => {
    await updateDigestSettings(
      { frequency: "weekly", extraRecipients: ["ops@example.com"] },
      { userId: actorId, username: `${TAG}-actor` },
    );

    const entries = await listDigestSettingsAudit(10);
    expect(entries.length).toBeGreaterThanOrEqual(1);
    const latest = entries[0]!;
    expect(latest.actorUserId).toBe(actorId);
    expect(latest.actorEmail).toBe(actorEmail);
    expect(latest.actorName).toBe("Audit Actor");
    // The diff carries from/to for each changed field.
    expect(latest.changes["frequency"]).toBeDefined();
    expect(latest.changes["frequency"]!.to).toBe("weekly");
    expect(latest.changes["extraRecipients"]!.to).toEqual(["ops@example.com"]);
    expect(typeof latest.createdAt).toBe("string");
  });

  it("does not write an audit row for a no-op save", async () => {
    const before = await listDigestSettingsAudit(100);
    // Re-save the exact same values that are already persisted.
    await updateDigestSettings(
      { frequency: "weekly", extraRecipients: ["ops@example.com"] },
      { userId: actorId },
    );
    const after = await listDigestSettingsAudit(100);
    expect(after.length).toBe(before.length);
  });

  it("returns entries newest-first and honours the limit", async () => {
    await updateDigestSettings({ minuteOfHour: 5 }, { userId: actorId });
    await updateDigestSettings({ minuteOfHour: 15 }, { userId: actorId });

    const limited = await listDigestSettingsAudit(1);
    expect(limited.length).toBe(1);
    // Newest change should be the minute → 15 update.
    expect(limited[0]!.changes["minuteOfHour"]!.to).toBe(15);
  });

  it("pages through older entries with offset and exposes a stable total", async () => {
    // Make several distinct changes so multiple pages exist.
    await updateDigestSettings({ hourOfDay: 1 }, { userId: actorId });
    await updateDigestSettings({ hourOfDay: 2 }, { userId: actorId });
    await updateDigestSettings({ hourOfDay: 3 }, { userId: actorId });

    const total = await countDigestSettingsAudit();
    expect(total).toBeGreaterThanOrEqual(4);

    const firstPage = await listDigestSettingsAudit(2, 0);
    const secondPage = await listDigestSettingsAudit(2, 2);
    expect(firstPage.length).toBe(2);
    expect(secondPage.length).toBeGreaterThanOrEqual(1);

    // Pages must not overlap: newest two ids differ from the next two.
    const firstIds = firstPage.map((e) => e.id);
    const secondIds = secondPage.map((e) => e.id);
    expect(firstIds.some((id) => secondIds.includes(id))).toBe(false);

    // Offset preserves the newest-first ordering (ids strictly descending).
    const allIds = [...firstIds, ...secondIds];
    const sortedDesc = [...allIds].sort((a, b) => b - a);
    expect(allIds).toEqual(sortedDesc);
  });

  it("rolls back the settings change when the audit insert fails", async () => {
    const before = await countDigestSettingsAudit();
    const settingsBefore = await pool.query(
      `SELECT timezone FROM admin_alert_digest_settings WHERE id = 1`,
    );
    const tzBefore = (settingsBefore.rows[0] as { timezone: string }).timezone;
    const targetTz = tzBefore === "Asia/Kolkata" ? "UTC" : "Asia/Kolkata";

    // Force the audit INSERT to fail by temporarily renaming the audit
    // table. Because the update + audit insert share one transaction, the
    // settings change must roll back too.
    await pool.query(
      `ALTER TABLE admin_alert_digest_settings_audit RENAME TO admin_alert_digest_settings_audit_bak`,
    );
    try {
      await expect(
        updateDigestSettings({ timezone: targetTz }, { userId: actorId }),
      ).rejects.toThrow();
    } finally {
      await pool.query(
        `ALTER TABLE admin_alert_digest_settings_audit_bak RENAME TO admin_alert_digest_settings_audit`,
      );
    }

    // No audit row was written and the settings value is unchanged.
    const after = await countDigestSettingsAudit();
    expect(after).toBe(before);
    const settingsAfter = await pool.query(
      `SELECT timezone FROM admin_alert_digest_settings WHERE id = 1`,
    );
    expect((settingsAfter.rows[0] as { timezone: string }).timezone).toBe(tzBefore);
  });
});
