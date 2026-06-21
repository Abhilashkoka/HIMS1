/**
 * Task #1082 — verify `recordPhysioEvent` fans an event out to exactly
 * the channels its registry entry declares, for every one of the
 * physio notification event types.
 *
 * The scheduler and the inline routes only ever hand `recordPhysioEvent`
 * a *type symbol*; the fan-out (one `physio_notifications_log` row per
 * registered channel, addressed to the registered recipient role) is the
 * single contract every notification in the addon rides on. A regression
 * here — a dropped channel, a wrong recipient default — is silent until a
 * clinician notices a missing SMS, so this test pins the contract for the
 * whole registry at once.
 *
 * This is a focused behavioural test of `recordPhysioEvent` only: it does
 * not exercise the dispatcher's provider seams (covered by
 * `physio-notifications-dispatcher.integration.test.ts`). It asserts the
 * audit rows the fan-out writes, which is exactly what `recordPhysioEvent`
 * owns. Rows for deliverable channels (sms/whatsapp/email) with no
 * resolvable recipient address are still written (status `failed`) — the
 * fan-out always records the attempt — so the channel/recipient_type
 * columns we assert on are present regardless of delivery outcome.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensurePhysioTables } from "../services/physio/bootstrap";
import {
  PHYSIO_NOTIFICATION_TYPES,
  PHYSIO_NOTIFICATION_REGISTRY,
  recordPhysioEvent,
  getPhysioNotificationRegistry,
  getPhysioNotificationRegistration,
} from "../services/physio/notificationTypes";

const TAG = `1082fan_${process.pid}`;
const ORG_ID = 1_082_900;
const PATIENT_ID = 1_082_910;
const DOCTOR_ID = 1_082_920;
let episodeId = 0;

async function cleanupLog(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID}`);
}

beforeAll(async () => {
  await ensurePhysioTables();

  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${"Physio Fanout Org " + TAG}, ${"PHYFAN-" + ORG_ID}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG_ID}, TRUE)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE
  `);
  // Patient + doctor so address resolution has something to chew on for
  // the deliverable channels (not strictly required — the fan-out writes
  // the row either way — but it keeps the rows out of the `failed` path
  // and mirrors prod more closely).
  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                          gender, date_of_birth)
    VALUES (${PATIENT_ID}, ${ORG_ID}, ${"MRN-1082F-" + PATIENT_ID},
            'Fan', 'Out', '+910001082910', ${"fan-1082@example.test"},
            'other', '1990-01-01')
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id,
                         phone, email, license_number, org_id)
    VALUES (${DOCTOR_ID}, 'Phy', 'Sio', 'Physiotherapy', 1,
            '+910001082920', ${"phyfan-1082@example.test"},
            ${"LIC-1082F-" + DOCTOR_ID}, ${ORG_ID})
    ON CONFLICT (id) DO UPDATE SET org_id = ${ORG_ID}
  `);
  const [ep] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, patient_id, primary_physio_id, episode_status, episode_number)
    VALUES (${ORG_ID}, ${PATIENT_ID}, ${DOCTOR_ID}, 'active', ${"PHY-EP-1082F"})
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  episodeId = ep!.id;

  await cleanupLog();
});

afterAll(async () => {
  await cleanupLog();
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id = ${DOCTOR_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM org_settings WHERE org_id = ${ORG_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_organizations WHERE id = ${ORG_ID}`).catch(() => {});
});

beforeEach(async () => {
  await cleanupLog();
});

describe("physio notification registry contract", () => {
  it("registers every declared type exactly once (no orphans, no dupes)", () => {
    // The union and the registry must stay in lock-step: every type has
    // a registration, and the registry has no entry for a type not in
    // the union.
    expect(getPhysioNotificationRegistry()).toHaveLength(
      PHYSIO_NOTIFICATION_TYPES.length,
    );
    const seen = new Set<string>();
    for (const t of PHYSIO_NOTIFICATION_TYPES) {
      const reg = getPhysioNotificationRegistration(t);
      expect(reg.type).toBe(t);
      expect(reg.channels.length).toBeGreaterThan(0);
      expect(reg.recipient).toBeTruthy();
      expect(seen.has(t)).toBe(false);
      seen.add(t);
    }
    // Every registry row maps back to a declared type.
    for (const reg of PHYSIO_NOTIFICATION_REGISTRY) {
      expect(PHYSIO_NOTIFICATION_TYPES).toContain(reg.type);
    }
  });
});

describe("recordPhysioEvent fan-out — every event type", () => {
  // Drive one parametrised test per registered event type so a CI
  // failure names the exact type whose fan-out broke.
  for (const reg of PHYSIO_NOTIFICATION_REGISTRY) {
    it(`writes one ${reg.channels.join("+")} row to ${reg.recipient} for ${reg.type}`, async () => {
      // recipientId is chosen to match the registry's recipient role so
      // address resolution has the best chance of succeeding; for org
      // inboxes (coordinator/department) it is irrelevant.
      const recipientId =
        reg.recipient === "patient"
          ? PATIENT_ID
          : reg.recipient === "physio" ||
            reg.recipient === "surgeon" ||
            reg.recipient === "doctor"
          ? DOCTOR_ID
          : null;

      await recordPhysioEvent(reg.type, {
        orgId: ORG_ID,
        episodeId,
        recipientId,
        message: `fan-out probe for ${reg.type}`,
      });

      const r = await db.execute<{
        notification_type: string;
        channel: string;
        recipient_type: string | null;
      }>(sql`
        SELECT notification_type, channel, recipient_type
          FROM physio_notifications_log
         WHERE org_id = ${ORG_ID}
           AND notification_type = ${reg.type}
         ORDER BY channel
      `);
      const rows = (r as unknown as {
        rows: Array<{
          notification_type: string;
          channel: string;
          recipient_type: string | null;
        }>;
      }).rows;

      // Exactly one row per registered channel — no more (no accidental
      // double fan-out) and no fewer (no dropped channel).
      expect(rows).toHaveLength(reg.channels.length);
      expect(rows.map((x) => x.channel).sort()).toEqual(
        [...reg.channels].sort(),
      );
      // Every row carries the right type and defaults the recipient role
      // to the registry's recipient when the caller doesn't override it.
      for (const row of rows) {
        expect(row.notification_type).toBe(reg.type);
        expect(row.recipient_type).toBe(reg.recipient);
      }
    });
  }

  it("honours an explicit recipientType override instead of the registry default", async () => {
    // The fan-out defaults recipient_type to the registry recipient, but
    // a caller can override it (e.g. routing a normally-department event
    // to a specific physio inbox). Verify the override wins.
    await recordPhysioEvent("physio_referral_created", {
      orgId: ORG_ID,
      episodeId,
      recipientType: "physio",
      recipientId: DOCTOR_ID,
    });
    const r = await db.execute<{ recipient_type: string | null }>(sql`
      SELECT recipient_type FROM physio_notifications_log
       WHERE org_id = ${ORG_ID} AND notification_type = 'physio_referral_created'
    `);
    const rows = (r as unknown as { rows: Array<{ recipient_type: string | null }> }).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.recipient_type).toBe("physio");
  });

  it("writes one row total across the whole registry in a single sweep", async () => {
    // Fire every event type once and assert the aggregate row count
    // equals the sum of all registered channels — a belt-and-braces
    // check that the per-type loop above isn't masking cross-type
    // interference.
    let expectedTotal = 0;
    for (const reg of PHYSIO_NOTIFICATION_REGISTRY) {
      expectedTotal += reg.channels.length;
      await recordPhysioEvent(reg.type, {
        orgId: ORG_ID,
        episodeId,
        recipientId: reg.recipient === "patient" ? PATIENT_ID : DOCTOR_ID,
      });
    }
    const r = await db.execute<{ n: number }>(sql`
      SELECT COUNT(*)::int AS n FROM physio_notifications_log WHERE org_id = ${ORG_ID}
    `);
    const n = (r as unknown as { rows: Array<{ n: number }> }).rows[0]!.n;
    expect(Number(n)).toBe(expectedTotal);
  });
});
