/**
 * Per-org ICE-server configuration service (Task #981).
 *
 * Lets operators register STUN/TURN servers per organisation so the
 * VC consultation room can connect peers behind strict corporate
 * firewalls. The default Google STUN works for most home networks
 * but fails reliably under symmetric-NAT setups; configured TURN
 * relays let those calls succeed.
 *
 * The DB column `urls` is JSONB (string[]) to mirror the WebRTC
 * RTCIceServer.urls shape exactly. The "active" set is what
 * `getActiveIceServersForOrg` returns at session-join time.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensureVcTables } from "./bootstrap";

const ORG_ID_FALLBACK = 1;

function resolveOrgId(orgId: number | null | undefined): number {
  return typeof orgId === "number" && orgId > 0 ? orgId : ORG_ID_FALLBACK;
}

export interface VcIceServerRow {
  id: number;
  orgId: number;
  label: string | null;
  urls: string[];
  username: string | null;
  /** Credential is returned to authenticated admins so they can
   *  inspect what's configured. It is NEVER returned to the patient
   *  portal; only the active set with credential is returned at
   *  session-join time so the browser can authenticate to TURN. */
  credential: string | null;
  isActive: boolean;
}

function mapRow(r: Record<string, unknown>): VcIceServerRow {
  const rawUrls = r["urls"];
  const urls: string[] = Array.isArray(rawUrls)
    ? (rawUrls as unknown[]).map(String)
    : typeof rawUrls === "string"
      ? safeParseUrls(rawUrls)
      : [];
  return {
    id: Number(r["id"]),
    orgId: Number(r["org_id"]),
    label: r["label"] == null ? null : String(r["label"]),
    urls,
    username: r["username"] == null ? null : String(r["username"]),
    credential: r["credential"] == null ? null : String(r["credential"]),
    isActive: Boolean(r["is_active"]),
  };
}

function safeParseUrls(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export async function listIceServers(
  orgId: number | null | undefined,
): Promise<VcIceServerRow[]> {
  await ensureVcTables();
  const id = resolveOrgId(orgId);
  const r = await db.execute(sql`
    SELECT * FROM vc_ice_servers WHERE org_id = ${id} ORDER BY id ASC;
  `);
  return r.rows.map((row) => mapRow(row as Record<string, unknown>));
}

export async function getIceServerById(
  orgId: number | null | undefined,
  id: number,
): Promise<VcIceServerRow | null> {
  await ensureVcTables();
  const orgIdResolved = resolveOrgId(orgId);
  const r = await db.execute(sql`
    SELECT * FROM vc_ice_servers
     WHERE id = ${id} AND org_id = ${orgIdResolved}
     LIMIT 1;
  `);
  const row = r.rows[0];
  return row ? mapRow(row as Record<string, unknown>) : null;
}

export interface IceServerInput {
  label?: string | null;
  urls: string[];
  username?: string | null;
  credential?: string | null;
  isActive?: boolean;
}

export async function createIceServer(
  orgId: number | null | undefined,
  input: IceServerInput,
): Promise<VcIceServerRow> {
  await ensureVcTables();
  const id = resolveOrgId(orgId);
  const urlsJson = JSON.stringify(input.urls);
  const r = await db.execute(sql`
    INSERT INTO vc_ice_servers
      (org_id, label, urls, username, credential, is_active)
    VALUES
      (${id}, ${input.label ?? null}, ${urlsJson}::jsonb,
       ${input.username ?? null}, ${input.credential ?? null},
       ${input.isActive ?? true})
    RETURNING *;
  `);
  return mapRow(r.rows[0] as Record<string, unknown>);
}

export async function updateIceServer(
  orgId: number | null | undefined,
  id: number,
  input: Partial<IceServerInput>,
): Promise<VcIceServerRow | null> {
  await ensureVcTables();
  const orgIdResolved = resolveOrgId(orgId);
  const existing = await getIceServerById(orgIdResolved, id);
  if (!existing) return null;
  const next: IceServerInput = {
    label: input.label === undefined ? existing.label : input.label,
    urls: input.urls === undefined ? existing.urls : input.urls,
    username: input.username === undefined ? existing.username : input.username,
    credential:
      input.credential === undefined ? existing.credential : input.credential,
    isActive: input.isActive === undefined ? existing.isActive : input.isActive,
  };
  const urlsJson = JSON.stringify(next.urls);
  await db.execute(sql`
    UPDATE vc_ice_servers
       SET label = ${next.label ?? null},
           urls = ${urlsJson}::jsonb,
           username = ${next.username ?? null},
           credential = ${next.credential ?? null},
           is_active = ${next.isActive ?? true},
           updated_at = NOW()
     WHERE id = ${id} AND org_id = ${orgIdResolved};
  `);
  return getIceServerById(orgIdResolved, id);
}

export async function deleteIceServer(
  orgId: number | null | undefined,
  id: number,
): Promise<boolean> {
  await ensureVcTables();
  const orgIdResolved = resolveOrgId(orgId);
  const r = await db.execute(sql`
    DELETE FROM vc_ice_servers
     WHERE id = ${id} AND org_id = ${orgIdResolved};
  `);
  return (r.rowCount ?? 0) > 0;
}

/**
 * Wire-shaped ICE-server objects ready to be passed straight to
 * RTCPeerConnection / simple-peer. Returns ONLY active rows; if the
 * org has no rows at all the caller is expected to fall back to the
 * env-configured defaults so existing installations keep working.
 */
export async function getActiveIceServersForOrg(
  orgId: number | null | undefined,
): Promise<Array<{ urls: string[]; username?: string; credential?: string }>> {
  const rows = await listIceServers(orgId);
  return rows
    .filter((r) => r.isActive && r.urls.length > 0)
    .map((r) => {
      const out: { urls: string[]; username?: string; credential?: string } = {
        urls: r.urls,
      };
      if (r.username) out.username = r.username;
      if (r.credential) out.credential = r.credential;
      return out;
    });
}
