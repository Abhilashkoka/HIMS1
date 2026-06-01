import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import jwt from "jsonwebtoken";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
const TAG = `__hriso__${process.pid}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
const SHORT = `H${Date.now().toString(36).slice(-6)}${Math.random().toString(36).slice(2, 6)}`;

let app: any;
let request: any;
let supertest: any;

let branchAId = 0;
let branchBId = 0;
let userAId = 0, sessionAId = 0, tokenA = "";
let userBId = 0, sessionBId = 0, tokenB = "";
let adminUserId = 0, adminSessionId = 0, tokenAdmin = "";

let empAId = 0, empBId = 0;
let leaveTypeId = 0;
let leaveTypeBranchAId = 0;
let designationOrgWideId = 0, designationBranchAId = 0;
let shiftOrgWideId = 0, shiftBranchAId = 0;
let leaveAId = 0, leaveBId = 0;
let payrollAId = 0, payrollBId = 0;
let recruitmentAId = 0, recruitmentBId = 0;
let complianceAId = 0, complianceBId = 0;
let separationAId = 0, separationBId = 0;
let attendanceAId = 0, attendanceBId = 0;

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

function tokenFor(uid: number, username: string, role: string, bId: number | null, sid: number, orgId = 1) {
  return jwt.sign({ userId: uid, username, role, branchId: bId, sessionId: sid, orgId }, JWT_SECRET, { expiresIn: "1h" });
}

beforeAll(async () => {
  const mod = await import("../app");
  app = mod.default;
  supertest = (await import("supertest")).default;
  request = () => supertest(app);

  const { backfillHrBranches } = await import("../services/hr-branch-backfill");
  await backfillHrBranches();

  const a = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${"H" + Math.random().toString(36).slice(2, 8).toUpperCase()}, ${TAG + "-A"}, 'branch', true) RETURNING id
  `);
  branchAId = Number((a.rows[0] as any).id);
  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${"H" + Math.random().toString(36).slice(2, 8).toUpperCase()}, ${TAG + "-B"}, 'branch', true) RETURNING id
  `);
  branchBId = Number((b.rows[0] as any).id);

  const uA = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-userA"}, 'x', ${TAG + "-userA"}, 'hr_manager', ${branchAId}, true) RETURNING id
  `);
  userAId = Number((uA.rows[0] as any).id);
  const sA = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userAId}, ${branchAId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionAId = Number((sA.rows[0] as any).id);
  tokenA = tokenFor(userAId, TAG + "-userA", "hr_manager", branchAId, sessionAId);

  const uB = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-userB"}, 'x', ${TAG + "-userB"}, 'hr_manager', ${branchBId}, true) RETURNING id
  `);
  userBId = Number((uB.rows[0] as any).id);
  const sB = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${userBId}, ${branchBId}, now(), now() + interval '1 hour', true) RETURNING id
  `);
  sessionBId = Number((sB.rows[0] as any).id);
  tokenB = tokenFor(userBId, TAG + "-userB", "hr_manager", branchBId, sessionBId);

  const uAdmin = await exec(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${TAG + "-admin"}, 'x', ${TAG + "-admin"}, 'org_admin', NULL, true) RETURNING id
  `);
  adminUserId = Number((uAdmin.rows[0] as any).id);
  const sAdmin = await exec(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${adminUserId}, NULL, now(), now() + interval '1 hour', true) RETURNING id
  `);
  adminSessionId = Number((sAdmin.rows[0] as any).id);
  tokenAdmin = tokenFor(adminUserId, TAG + "-admin", "org_admin", null, adminSessionId);

  // Employees, one per branch.
  const eA = await exec(sql`
    INSERT INTO hr_employees (branch_id, employee_code, first_name, last_name, date_of_joining)
    VALUES (${branchAId}, ${SHORT + "-eA"}, 'AliceA', 'TestA', CURRENT_DATE) RETURNING id
  `);
  empAId = Number((eA.rows[0] as any).id);
  const eB = await exec(sql`
    INSERT INTO hr_employees (branch_id, employee_code, first_name, last_name, date_of_joining)
    VALUES (${branchBId}, ${SHORT + "-eB"}, 'BobB', 'TestB', CURRENT_DATE) RETURNING id
  `);
  empBId = Number((eB.rows[0] as any).id);

  // Leave types: one org-wide (NULL branch_id) and one stamped to branch A.
  // Per task #115 product decision, hr_leave_types is treated as an org-wide
  // shared catalog: NULL branch_id → visible to every branch; concrete
  // branch_id → visible to that branch + admins only.
  const lt = await exec(sql`
    INSERT INTO hr_leave_types (branch_id, name, code, annual_quota)
    VALUES (NULL, ${TAG + "-CL"}, ${SHORT.slice(0,8) + "L"}, 12) RETURNING id
  `);
  leaveTypeId = Number((lt.rows[0] as any).id);
  const ltA = await exec(sql`
    INSERT INTO hr_leave_types (branch_id, name, code, annual_quota)
    VALUES (${branchAId}, ${TAG + "-CLA"}, ${SHORT.slice(0,7) + "A"}, 5) RETURNING id
  `);
  leaveTypeBranchAId = Number((ltA.rows[0] as any).id);

  // Designations (org-wide shared master): one NULL, one branch-A-owned.
  const dOrg = await exec(sql`
    INSERT INTO hr_designations (branch_id, title, category, level)
    VALUES (NULL, ${TAG + "-desigOrg"}, 'general', 1) RETURNING id
  `);
  designationOrgWideId = Number((dOrg.rows[0] as any).id);
  const dA = await exec(sql`
    INSERT INTO hr_designations (branch_id, title, category, level)
    VALUES (${branchAId}, ${TAG + "-desigA"}, 'general', 2) RETURNING id
  `);
  designationBranchAId = Number((dA.rows[0] as any).id);

  // Shifts (org-wide shared master): one NULL, one branch-A-owned.
  const shOrg = await exec(sql`
    INSERT INTO hr_shifts (branch_id, name, start_time, end_time)
    VALUES (NULL, ${TAG + "-shiftOrg"}, '09:00', '17:00') RETURNING id
  `);
  shiftOrgWideId = Number((shOrg.rows[0] as any).id);
  const shA = await exec(sql`
    INSERT INTO hr_shifts (branch_id, name, start_time, end_time)
    VALUES (${branchAId}, ${TAG + "-shiftA"}, '10:00', '18:00') RETURNING id
  `);
  shiftBranchAId = Number((shA.rows[0] as any).id);

  const lA = await exec(sql`
    INSERT INTO hr_leaves (branch_id, employee_id, leave_type_id, from_date, to_date, days, status)
    VALUES (${branchAId}, ${empAId}, ${leaveTypeId}, CURRENT_DATE, CURRENT_DATE, 1, 'pending') RETURNING id
  `);
  leaveAId = Number((lA.rows[0] as any).id);
  const lB = await exec(sql`
    INSERT INTO hr_leaves (branch_id, employee_id, leave_type_id, from_date, to_date, days, status)
    VALUES (${branchBId}, ${empBId}, ${leaveTypeId}, CURRENT_DATE, CURRENT_DATE, 1, 'pending') RETURNING id
  `);
  leaveBId = Number((lB.rows[0] as any).id);

  const pA = await exec(sql`
    INSERT INTO hr_payroll (branch_id, month, year, status)
    VALUES (${branchAId}, 1, 2099, 'draft') RETURNING id
  `);
  payrollAId = Number((pA.rows[0] as any).id);
  const pB = await exec(sql`
    INSERT INTO hr_payroll (branch_id, month, year, status)
    VALUES (${branchBId}, 1, 2099, 'draft') RETURNING id
  `);
  payrollBId = Number((pB.rows[0] as any).id);

  const rA = await exec(sql`
    INSERT INTO hr_recruitment (branch_id, title, positions, status)
    VALUES (${branchAId}, ${TAG + "-recA"}, 1, 'open') RETURNING id
  `);
  recruitmentAId = Number((rA.rows[0] as any).id);
  const rB = await exec(sql`
    INSERT INTO hr_recruitment (branch_id, title, positions, status)
    VALUES (${branchBId}, ${TAG + "-recB"}, 1, 'open') RETURNING id
  `);
  recruitmentBId = Number((rB.rows[0] as any).id);

  const cA = await exec(sql`
    INSERT INTO hr_compliance_records (branch_id, type, title, status)
    VALUES (${branchAId}, 'general', ${TAG + "-cmpA"}, 'pending') RETURNING id
  `);
  complianceAId = Number((cA.rows[0] as any).id);
  const cB = await exec(sql`
    INSERT INTO hr_compliance_records (branch_id, type, title, status)
    VALUES (${branchBId}, 'general', ${TAG + "-cmpB"}, 'pending') RETURNING id
  `);
  complianceBId = Number((cB.rows[0] as any).id);

  const sepA = await exec(sql`
    INSERT INTO hr_separations (branch_id, employee_id, type, status)
    VALUES (${branchAId}, ${empAId}, 'resignation', 'initiated') RETURNING id
  `);
  separationAId = Number((sepA.rows[0] as any).id);
  const sepB = await exec(sql`
    INSERT INTO hr_separations (branch_id, employee_id, type, status)
    VALUES (${branchBId}, ${empBId}, 'resignation', 'initiated') RETURNING id
  `);
  separationBId = Number((sepB.rows[0] as any).id);

  const atA = await exec(sql`
    INSERT INTO hr_attendance (branch_id, employee_id, date, status)
    VALUES (${branchAId}, ${empAId}, CURRENT_DATE, 'present') RETURNING id
  `);
  attendanceAId = Number((atA.rows[0] as any).id);
  const atB = await exec(sql`
    INSERT INTO hr_attendance (branch_id, employee_id, date, status)
    VALUES (${branchBId}, ${empBId}, CURRENT_DATE, 'present') RETURNING id
  `);
  attendanceBId = Number((atB.rows[0] as any).id);
});

afterAll(async () => {
  for (const id of [attendanceAId, attendanceBId]) if (id) await exec(sql`DELETE FROM hr_attendance WHERE id = ${id}`);
  for (const id of [separationAId, separationBId]) if (id) {
    await exec(sql`DELETE FROM hr_fnf_settlements WHERE separation_id = ${id}`);
    await exec(sql`DELETE FROM hr_clearance_items WHERE separation_id = ${id}`);
    await exec(sql`DELETE FROM hr_separations WHERE id = ${id}`);
  }
  for (const id of [complianceAId, complianceBId]) if (id) await exec(sql`DELETE FROM hr_compliance_records WHERE id = ${id}`);
  for (const id of [recruitmentAId, recruitmentBId]) if (id) await exec(sql`DELETE FROM hr_recruitment WHERE id = ${id}`);
  for (const id of [payrollAId, payrollBId]) if (id) await exec(sql`DELETE FROM hr_payroll WHERE id = ${id}`);
  for (const id of [leaveAId, leaveBId]) if (id) await exec(sql`DELETE FROM hr_leaves WHERE id = ${id}`);
  for (const id of [leaveTypeId, leaveTypeBranchAId]) if (id) await exec(sql`DELETE FROM hr_leave_types WHERE id = ${id}`);
  for (const id of [designationOrgWideId, designationBranchAId]) if (id) await exec(sql`DELETE FROM hr_designations WHERE id = ${id}`);
  for (const id of [shiftOrgWideId, shiftBranchAId]) if (id) await exec(sql`DELETE FROM hr_shifts WHERE id = ${id}`);
  for (const id of [empAId, empBId]) if (id) {
    await exec(sql`DELETE FROM hr_fnf_settlements WHERE separation_id IN (SELECT id FROM hr_separations WHERE employee_id = ${id})`);
    await exec(sql`DELETE FROM hr_clearance_items WHERE separation_id IN (SELECT id FROM hr_separations WHERE employee_id = ${id})`);
    await exec(sql`DELETE FROM hr_separations WHERE employee_id = ${id}`);
    await exec(sql`DELETE FROM hr_employees WHERE id = ${id}`);
  }
  for (const sid of [sessionAId, sessionBId, adminSessionId]) {
    if (sid) await exec(sql`DELETE FROM auth_sessions WHERE id = ${sid}`);
  }
  for (const uid of [userAId, userBId, adminUserId]) {
    if (uid) await exec(sql`DELETE FROM auth_users WHERE id = ${uid}`);
  }
  for (const bid of [branchAId, branchBId]) {
    if (bid) await exec(sql`DELETE FROM auth_branches WHERE id = ${bid}`);
  }
});

describe("HR list endpoints — branch isolation", () => {
  // Endpoint -> { idA, idB } where each list returns rows with `id` field.
  const cases: Array<{ name: string; path: string; idA: () => number; idB: () => number }> = [
    { name: "employees",    path: "/api/hr/employees",    idA: () => empAId,         idB: () => empBId },
    { name: "leaves",       path: "/api/hr/leaves",       idA: () => leaveAId,       idB: () => leaveBId },
    { name: "payroll",      path: "/api/hr/payroll",      idA: () => payrollAId,     idB: () => payrollBId },
    { name: "recruitment",  path: "/api/hr/recruitment",  idA: () => recruitmentAId, idB: () => recruitmentBId },
    { name: "compliance",   path: "/api/hr/compliance",   idA: () => complianceAId,  idB: () => complianceBId },
    { name: "separations",  path: "/api/hr/separations",  idA: () => separationAId,  idB: () => separationBId },
    { name: "attendance",   path: "/api/hr/attendance",   idA: () => attendanceAId,  idB: () => attendanceBId },
  ];

  for (const c of cases) {
    describe(`GET ${c.path}`, () => {
      it("requires authentication", async () => {
        await request().get(c.path).expect(401);
      });
      it("branch A user only sees branch A's record", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenA}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.idA());
        expect(ids).not.toContain(c.idB());
      });
      it("branch B user only sees branch B's record", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenB}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.idB());
        expect(ids).not.toContain(c.idA());
      });
      it("org_admin sees both branches' records", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.idA());
        expect(ids).toContain(c.idB());
      });
    });
  }
});

describe("HR org-wide config masters (task #115)", () => {
  // hr_designations / hr_leave_types / hr_shifts are org-wide shared catalogs.
  // Rows with NULL branch_id are visible to every branch; rows stamped to a
  // specific branch are visible only to that branch (and to org admins).
  const cases: Array<{
    name: string; path: string;
    orgId: () => number; branchAOwnedId: () => number;
  }> = [
    { name: "designations", path: "/api/hr/designations", orgId: () => designationOrgWideId, branchAOwnedId: () => designationBranchAId },
    { name: "shifts",       path: "/api/hr/shifts",       orgId: () => shiftOrgWideId,       branchAOwnedId: () => shiftBranchAId },
    { name: "leave-types",  path: "/api/hr/leave-types",  orgId: () => leaveTypeId,          branchAOwnedId: () => leaveTypeBranchAId },
  ];
  for (const c of cases) {
    describe(`GET ${c.path}`, () => {
      it("branch A user sees both org-wide (NULL) and own-branch rows", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenA}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.orgId());
        expect(ids).toContain(c.branchAOwnedId());
      });
      it("branch B user sees the org-wide row but NOT branch-A-owned row", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenB}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.orgId());
        expect(ids).not.toContain(c.branchAOwnedId());
      });
      it("org_admin sees both org-wide and branch-owned rows", async () => {
        const r = await request().get(c.path).set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.orgId());
        expect(ids).toContain(c.branchAOwnedId());
      });
    });
  }
});

describe("HR list endpoints — ?branchId query-param policy", () => {
  const cases: Array<{ name: string; path: string; idA: () => number; idB: () => number }> = [
    { name: "employees",    path: "/api/hr/employees",    idA: () => empAId,         idB: () => empBId },
    { name: "leaves",       path: "/api/hr/leaves",       idA: () => leaveAId,       idB: () => leaveBId },
    { name: "payroll",      path: "/api/hr/payroll",      idA: () => payrollAId,     idB: () => payrollBId },
    { name: "recruitment",  path: "/api/hr/recruitment",  idA: () => recruitmentAId, idB: () => recruitmentBId },
    { name: "compliance",   path: "/api/hr/compliance",   idA: () => complianceAId,  idB: () => complianceBId },
    { name: "separations",  path: "/api/hr/separations",  idA: () => separationAId,  idB: () => separationBId },
    { name: "attendance",   path: "/api/hr/attendance",   idA: () => attendanceAId,  idB: () => attendanceBId },
  ];

  for (const c of cases) {
    describe(`GET ${c.path}?branchId=N`, () => {
      it("400 on non-numeric branchId", async () => {
        await request().get(`${c.path}?branchId=abc`)
          .set("Authorization", `Bearer ${tokenA}`).expect(400);
      });
      it("400 when branchId is sent as a list (array)", async () => {
        const r = await request().get(`${c.path}?branchId=${branchAId}&branchId=${branchBId}`)
          .set("Authorization", `Bearer ${tokenA}`).expect(400);
        expect(r.body.error).toMatch(/Invalid branchId/i);
      });
      it("400 when admin sends branchId as a list (array)", async () => {
        await request().get(`${c.path}?branchId=${branchAId}&branchId=${branchBId}`)
          .set("Authorization", `Bearer ${tokenAdmin}`).expect(400);
      });
      it("403 when branch A user requests branch B's branchId", async () => {
        await request().get(`${c.path}?branchId=${branchBId}`)
          .set("Authorization", `Bearer ${tokenA}`).expect(403);
      });
      it("200 when branch A user requests their own branchId, returns only own rows", async () => {
        const r = await request().get(`${c.path}?branchId=${branchAId}`)
          .set("Authorization", `Bearer ${tokenA}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.idA());
        expect(ids).not.toContain(c.idB());
      });
      it("200 when org_admin requests a specific branchId, returns only that branch's rows", async () => {
        const r = await request().get(`${c.path}?branchId=${branchBId}`)
          .set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
        const ids = (r.body as any[]).map(x => Number(x.id));
        expect(ids).toContain(c.idB());
        expect(ids).not.toContain(c.idA());
      });
    });
  }
});

describe("HR list endpoints — other id query params reject array values", () => {
  // Task #150: qInt() now throws InvalidQueryParamError when a query param is
  // sent as an array (e.g. ?employeeId=1&employeeId=2), and every call site in
  // hr.ts passes a meaningful name so the response says "Invalid <name>".
  it("400 'Invalid employeeId' when /api/hr/leaves?employeeId is sent as a list", async () => {
    const r = await request()
      .get(`/api/hr/leaves?employeeId=${empAId}&employeeId=${empBId}`)
      .set("Authorization", `Bearer ${tokenA}`).expect(400);
    expect(r.body.error).toMatch(/Invalid employeeId/i);
  });
  it("400 'Invalid payrollId' when /api/hr/payslips?payrollId is sent as a list", async () => {
    const r = await request()
      .get(`/api/hr/payslips?payrollId=${payrollAId}&payrollId=${payrollBId}`)
      .set("Authorization", `Bearer ${tokenA}`).expect(400);
    expect(r.body.error).toMatch(/Invalid payrollId/i);
  });
  it("400 'Invalid cycleId' when /api/hr/appraisals?cycleId is sent as a list", async () => {
    const r = await request()
      .get(`/api/hr/appraisals?cycleId=1&cycleId=2`)
      .set("Authorization", `Bearer ${tokenA}`).expect(400);
    expect(r.body.error).toMatch(/Invalid cycleId/i);
  });
});

describe("HR cross-branch read/mutate denial", () => {
  it("GET /api/hr/employees/:id — branch A user cannot read branch B employee (404)", async () => {
    await request().get(`/api/hr/employees/${empBId}`).set("Authorization", `Bearer ${tokenA}`).expect(404);
  });
  it("GET /api/hr/employees/:id — branch A user can read own employee (200)", async () => {
    await request().get(`/api/hr/employees/${empAId}`).set("Authorization", `Bearer ${tokenA}`).expect(200);
  });
  it("GET /api/hr/employees/:id — org_admin can read any employee (200)", async () => {
    await request().get(`/api/hr/employees/${empBId}`).set("Authorization", `Bearer ${tokenAdmin}`).expect(200);
  });

  it("PATCH /api/hr/employees/:id — branch A user cannot mutate branch B employee (404)", async () => {
    await request().patch(`/api/hr/employees/${empBId}`)
      .set("Authorization", `Bearer ${tokenA}`).send({ phone: "999" }).expect(404);
  });
  it("PATCH /api/hr/attendance/:id — branch A user cannot mutate branch B attendance (404)", async () => {
    await request().patch(`/api/hr/attendance/${attendanceBId}`)
      .set("Authorization", `Bearer ${tokenA}`).send({ status: "absent" }).expect(404);
  });
  it("PATCH /api/hr/recruitment/:id — branch A user cannot mutate branch B recruitment (404)", async () => {
    await request().patch(`/api/hr/recruitment/${recruitmentBId}`)
      .set("Authorization", `Bearer ${tokenA}`).send({ status: "closed" }).expect(404);
  });
  it("PATCH /api/hr/compliance/:id — branch A user cannot mutate branch B compliance (404)", async () => {
    await request().patch(`/api/hr/compliance/${complianceBId}`)
      .set("Authorization", `Bearer ${tokenA}`).send({ status: "renewed" }).expect(404);
  });

  it("PATCH /api/hr/attendance/:id — branchId in body cannot reassign record to another branch", async () => {
    await request().patch(`/api/hr/attendance/${attendanceAId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ branchId: branchBId, status: "present" }).expect(200);
    const r = await exec(sql`SELECT branch_id FROM hr_attendance WHERE id = ${attendanceAId}`);
    expect(Number((r.rows[0] as any).branch_id)).toBe(branchAId);
  });
  it("PATCH /api/hr/recruitment/:id — branchId in body cannot reassign record to another branch", async () => {
    await request().patch(`/api/hr/recruitment/${recruitmentAId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ branchId: branchBId, status: "open" }).expect(200);
    const r = await exec(sql`SELECT branch_id FROM hr_recruitment WHERE id = ${recruitmentAId}`);
    expect(Number((r.rows[0] as any).branch_id)).toBe(branchAId);
  });
  it("PATCH /api/hr/compliance/:id — branchId in body cannot reassign record to another branch", async () => {
    await request().patch(`/api/hr/compliance/${complianceAId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ branchId: branchBId, status: "active" }).expect(200);
    const r = await exec(sql`SELECT branch_id FROM hr_compliance_records WHERE id = ${complianceAId}`);
    expect(Number((r.rows[0] as any).branch_id)).toBe(branchAId);
  });
  it("PATCH /api/hr/employees/:id — branchId in body cannot reassign record to another branch", async () => {
    await request().patch(`/api/hr/employees/${empAId}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ branchId: branchBId, phone: "111" }).expect(200);
    const r = await exec(sql`SELECT branch_id FROM hr_employees WHERE id = ${empAId}`);
    expect(Number((r.rows[0] as any).branch_id)).toBe(branchAId);
  });

  it("POST /api/hr/separations — branch A user cannot create separation for branch B employee (404)", async () => {
    await request().post(`/api/hr/separations`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ employeeId: empBId, type: "resignation", reason: "test" })
      .expect(404);
  });

  it("PATCH /api/hr/separations/:id — completing a separation cannot deactivate an employee from another branch", async () => {
    const before = await exec(sql`SELECT status FROM hr_employees WHERE id = ${empBId}`);
    const beforeStatus = (before.rows[0] as any).status;

    const sepRow = await exec(sql`
      INSERT INTO hr_separations (branch_id, employee_id, type, reason, status)
      VALUES (${branchAId}, ${empBId}, 'resignation', 'crafted-cross-branch', 'pending')
      RETURNING id
    `);
    const crafted = Number((sepRow.rows[0] as any).id);

    await request().patch(`/api/hr/separations/${crafted}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ status: "completed" })
      .expect(200);

    const after = await exec(sql`SELECT status FROM hr_employees WHERE id = ${empBId}`);
    expect((after.rows[0] as any).status).toBe(beforeStatus);
  });
});

// Task #121: only org_admin / super_admin may publish org-wide (NULL
// branch_id) rows in the shared HR catalogs (designations, leave types,
// shifts) by passing `scope: "org"` on the create endpoint. Branch-scoped
// users that try are rejected with 403; default writes continue to pin to
// the caller's branch.
describe("HR shared catalogs — admin-only org-wide create (task #121)", () => {
  const createdIds: { table: string; id: number }[] = [];

  afterAll(async () => {
    for (const r of createdIds.reverse()) {
      await exec(sql`DELETE FROM ${sql.identifier(r.table)} WHERE id = ${r.id}`);
    }
  });

  // Per-suite uniqueness for hr_leave_types (which has UNIQUE(name, code)).
  const sfx = () => Math.random().toString(36).slice(2, 8);

  describe("POST /api/hr/designations", () => {
    it("org_admin can publish org-wide (scope:'org' → branch_id NULL)", async () => {
      const title = `${TAG}-d-org-${sfx()}`;
      const r = await request().post("/api/hr/designations")
        .set("Authorization", `Bearer ${tokenAdmin}`)
        .send({ title, scope: "org" }).expect(201);
      expect(r.body.branchId).toBeNull();
      createdIds.push({ table: "hr_designations", id: Number(r.body.id) });
    });

    it("branch user is rejected with 403 when sending scope:'org'", async () => {
      const r = await request().post("/api/hr/designations")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ title: `${TAG}-d-blocked-${sfx()}`, scope: "org" }).expect(403);
      expect(r.body.error).toMatch(/org_admin|super_admin/i);
    });

    it("branch user without scope still pins to their own branch", async () => {
      const title = `${TAG}-d-branchA-${sfx()}`;
      const r = await request().post("/api/hr/designations")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ title }).expect(201);
      expect(Number(r.body.branchId)).toBe(branchAId);
      createdIds.push({ table: "hr_designations", id: Number(r.body.id) });
    });

    it("org_admin without scope:'org' still requires branchId (not org-wide by default)", async () => {
      // Admins must be explicit: omitting scope and branchId is a 400.
      await request().post("/api/hr/designations")
        .set("Authorization", `Bearer ${tokenAdmin}`)
        .send({ title: `${TAG}-d-noscope-${sfx()}` }).expect(400);
    });
  });

  describe("POST /api/hr/shifts", () => {
    it("org_admin can publish org-wide (scope:'org' → branch_id NULL)", async () => {
      const name = `${TAG}-s-org-${sfx()}`;
      const r = await request().post("/api/hr/shifts")
        .set("Authorization", `Bearer ${tokenAdmin}`)
        .send({ name, startTime: "09:00", endTime: "17:00", scope: "org" })
        .expect(201);
      expect(r.body.branchId).toBeNull();
      createdIds.push({ table: "hr_shifts", id: Number(r.body.id) });
    });

    it("branch user is rejected with 403 when sending scope:'org'", async () => {
      await request().post("/api/hr/shifts")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ name: `${TAG}-s-blocked-${sfx()}`, startTime: "09:00", endTime: "17:00", scope: "org" })
        .expect(403);
    });

    it("branch user without scope still pins to their own branch", async () => {
      const r = await request().post("/api/hr/shifts")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ name: `${TAG}-s-branchA-${sfx()}`, startTime: "10:00", endTime: "18:00" })
        .expect(201);
      expect(Number(r.body.branchId)).toBe(branchAId);
      createdIds.push({ table: "hr_shifts", id: Number(r.body.id) });
    });
  });

  describe("POST /api/hr/leave-types", () => {
    // hr_leave_types has UNIQUE(name) and UNIQUE(code), so the suite
    // generates per-test unique values to avoid retry collisions.
    it("org_admin can publish org-wide (scope:'org' → branch_id NULL)", async () => {
      const s = sfx();
      const r = await request().post("/api/hr/leave-types")
        .set("Authorization", `Bearer ${tokenAdmin}`)
        .send({ name: `${TAG}-lt-org-${s}`, code: `O${s.slice(0,4)}`, annualQuota: 8, scope: "org" })
        .expect(201);
      expect(r.body.branchId).toBeNull();
      createdIds.push({ table: "hr_leave_types", id: Number(r.body.id) });
    });

    it("branch user is rejected with 403 when sending scope:'org'", async () => {
      const s = sfx();
      await request().post("/api/hr/leave-types")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ name: `${TAG}-lt-blocked-${s}`, code: `B${s.slice(0,4)}`, scope: "org" })
        .expect(403);
    });

    it("branch user without scope still pins to their own branch", async () => {
      const s = sfx();
      const r = await request().post("/api/hr/leave-types")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ name: `${TAG}-lt-branchA-${s}`, code: `A${s.slice(0,4)}`, annualQuota: 5 })
        .expect(201);
      expect(Number(r.body.branchId)).toBe(branchAId);
      createdIds.push({ table: "hr_leave_types", id: Number(r.body.id) });
    });

    it("requires authentication", async () => {
      await request().post("/api/hr/leave-types")
        .send({ name: `${TAG}-lt-noauth`, code: `X${sfx().slice(0,4)}` })
        .expect(401);
    });

    it("rejects malformed body with 400", async () => {
      await request().post("/api/hr/leave-types")
        .set("Authorization", `Bearer ${tokenAdmin}`)
        .send({ name: "" }).expect(400);
    });
  });
});

// Admins may edit/retire any shared-catalog row (org-wide or branch-owned);
// branch users may only edit/retire rows owned by their own branch — org-wide
// (NULL branch_id) rows and other branches' rows return 404 for them.
describe("HR shared catalogs — edit + retire (task #748)", () => {
  describe("PATCH /api/hr/designations/:id", () => {
    it("admin can edit an org-wide designation", async () => {
      const r = await request().patch(`/api/hr/designations/${designationOrgWideId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`)
        .send({ category: "edited-cat", level: 7 }).expect(200);
      expect(r.body.category).toBe("edited-cat");
      expect(Number(r.body.level)).toBe(7);
      expect(r.body.branchId).toBeNull();
    });

    it("admin can retire (isActive=false) and reactivate an org-wide designation", async () => {
      const off = await request().patch(`/api/hr/designations/${designationOrgWideId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`).send({ isActive: false }).expect(200);
      expect(off.body.isActive).toBe(false);
      const on = await request().patch(`/api/hr/designations/${designationOrgWideId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`).send({ isActive: true }).expect(200);
      expect(on.body.isActive).toBe(true);
    });

    it("branch A user can edit their own branch designation", async () => {
      const r = await request().patch(`/api/hr/designations/${designationBranchAId}`)
        .set("Authorization", `Bearer ${tokenA}`).send({ title: `${TAG}-desigA-renamed` }).expect(200);
      expect(r.body.title).toBe(`${TAG}-desigA-renamed`);
    });

    it("branch A user cannot edit an org-wide designation (404)", async () => {
      await request().patch(`/api/hr/designations/${designationOrgWideId}`)
        .set("Authorization", `Bearer ${tokenA}`).send({ category: "hack" }).expect(404);
    });

    it("branch B user cannot retire branch A's designation (404)", async () => {
      await request().patch(`/api/hr/designations/${designationBranchAId}`)
        .set("Authorization", `Bearer ${tokenB}`).send({ isActive: false }).expect(404);
    });

    it("requires authentication", async () => {
      await request().patch(`/api/hr/designations/${designationBranchAId}`)
        .send({ isActive: false }).expect(401);
    });
  });

  describe("PATCH /api/hr/leave-types/:id", () => {
    it("admin can edit an org-wide leave type", async () => {
      const r = await request().patch(`/api/hr/leave-types/${leaveTypeId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`)
        .send({ annualQuota: 21, isPaid: false }).expect(200);
      expect(Number(r.body.annualQuota)).toBe(21);
      expect(r.body.isPaid).toBe(false);
      expect(r.body.branchId).toBeNull();
    });

    it("admin can retire and reactivate an org-wide leave type", async () => {
      const off = await request().patch(`/api/hr/leave-types/${leaveTypeId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`).send({ isActive: false }).expect(200);
      expect(off.body.isActive).toBe(false);
      const on = await request().patch(`/api/hr/leave-types/${leaveTypeId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`).send({ isActive: true }).expect(200);
      expect(on.body.isActive).toBe(true);
    });

    it("branch A user can retire their own branch leave type", async () => {
      const r = await request().patch(`/api/hr/leave-types/${leaveTypeBranchAId}`)
        .set("Authorization", `Bearer ${tokenA}`).send({ isActive: false }).expect(200);
      expect(r.body.isActive).toBe(false);
      // restore so later branch-isolation assertions are unaffected
      await request().patch(`/api/hr/leave-types/${leaveTypeBranchAId}`)
        .set("Authorization", `Bearer ${tokenA}`).send({ isActive: true }).expect(200);
    });

    it("branch A user cannot edit an org-wide leave type (404)", async () => {
      await request().patch(`/api/hr/leave-types/${leaveTypeId}`)
        .set("Authorization", `Bearer ${tokenA}`).send({ annualQuota: 99 }).expect(404);
    });

    it("branch B user cannot edit branch A's leave type (404)", async () => {
      await request().patch(`/api/hr/leave-types/${leaveTypeBranchAId}`)
        .set("Authorization", `Bearer ${tokenB}`).send({ annualQuota: 1 }).expect(404);
    });
  });

  describe("PATCH /api/hr/shifts/:id", () => {
    it("admin can edit an org-wide shift", async () => {
      const r = await request().patch(`/api/hr/shifts/${shiftOrgWideId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`)
        .send({ breakMinutes: 45, isNightShift: true }).expect(200);
      expect(Number(r.body.breakMinutes)).toBe(45);
      expect(r.body.isNightShift).toBe(true);
      expect(r.body.branchId).toBeNull();
    });

    it("admin can retire and reactivate an org-wide shift", async () => {
      const off = await request().patch(`/api/hr/shifts/${shiftOrgWideId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`).send({ isActive: false }).expect(200);
      expect(off.body.isActive).toBe(false);
      const on = await request().patch(`/api/hr/shifts/${shiftOrgWideId}`)
        .set("Authorization", `Bearer ${tokenAdmin}`).send({ isActive: true }).expect(200);
      expect(on.body.isActive).toBe(true);
    });

    it("branch A user can edit their own branch shift", async () => {
      const r = await request().patch(`/api/hr/shifts/${shiftBranchAId}`)
        .set("Authorization", `Bearer ${tokenA}`).send({ endTime: "19:00" }).expect(200);
      expect(r.body.endTime).toBe("19:00");
    });

    it("branch A user cannot retire an org-wide shift (404)", async () => {
      await request().patch(`/api/hr/shifts/${shiftOrgWideId}`)
        .set("Authorization", `Bearer ${tokenA}`).send({ isActive: false }).expect(404);
    });

    it("branch B user cannot edit branch A's shift (404)", async () => {
      await request().patch(`/api/hr/shifts/${shiftBranchAId}`)
        .set("Authorization", `Bearer ${tokenB}`).send({ endTime: "20:00" }).expect(404);
    });

    it("rejects an unknown shift id (404)", async () => {
      await request().patch(`/api/hr/shifts/999999999`)
        .set("Authorization", `Bearer ${tokenAdmin}`).send({ isActive: false }).expect(404);
    });
  });
});

describe("HR org-wide config FK in scope (task #122)", () => {
  // hr_designations / hr_leave_types / hr_shifts are org-wide shared catalogs
  // (task #115). On writes that consume these as foreign keys, the API must
  // reject ids that point at another branch's row — otherwise a branch-A user
  // could submit a branch-B-owned id and the resulting row would be created
  // (then invisible to the branch-A UI, since the list endpoints filter by
  // branchScopeWhereNullable).
  //
  // Branch-B-owned config rows (no equivalents seeded for B in beforeAll, so
  // we craft them here once per describe block).
  let leaveTypeBranchBId = 0;
  let designationBranchBId = 0;
  let shiftBranchBId = 0;

  beforeAll(async () => {
    const lt = await exec(sql`
      INSERT INTO hr_leave_types (branch_id, name, code, annual_quota)
      VALUES (${branchBId}, ${TAG + "-CLB"}, ${SHORT.slice(0,7) + "B"}, 7) RETURNING id
    `);
    leaveTypeBranchBId = Number((lt.rows[0] as any).id);
    const dB = await exec(sql`
      INSERT INTO hr_designations (branch_id, title, category, level)
      VALUES (${branchBId}, ${TAG + "-desigB"}, 'general', 3) RETURNING id
    `);
    designationBranchBId = Number((dB.rows[0] as any).id);
    const shB = await exec(sql`
      INSERT INTO hr_shifts (branch_id, name, start_time, end_time)
      VALUES (${branchBId}, ${TAG + "-shiftB"}, '11:00', '19:00') RETURNING id
    `);
    shiftBranchBId = Number((shB.rows[0] as any).id);
  });

  afterAll(async () => {
    // PATCH tests below leave designation_id pointing at branch-A / org-wide
    // designations on empAId/empBId; null them out so the outer afterAll can
    // delete the designation rows without violating the FK.
    await exec(sql`UPDATE hr_employees SET designation_id = NULL WHERE id IN (${empAId}, ${empBId})`);
    if (leaveTypeBranchBId) await exec(sql`DELETE FROM hr_leave_types WHERE id = ${leaveTypeBranchBId}`);
    if (designationBranchBId) await exec(sql`DELETE FROM hr_designations WHERE id = ${designationBranchBId}`);
    if (shiftBranchBId) await exec(sql`DELETE FROM hr_shifts WHERE id = ${shiftBranchBId}`);
  });

  describe("POST /api/hr/leaves leaveTypeId", () => {
    it("rejects a leaveTypeId owned by another branch (404) and does not insert", async () => {
      const before = await exec(sql`SELECT count(*)::int AS c FROM hr_leaves WHERE branch_id = ${branchAId} AND leave_type_id = ${leaveTypeBranchBId}`);
      await request().post("/api/hr/leaves").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, leaveTypeId: leaveTypeBranchBId,
        fromDate: "2099-01-01", toDate: "2099-01-01", days: "1", reason: "cross-branch fk",
      }).expect(404);
      const after = await exec(sql`SELECT count(*)::int AS c FROM hr_leaves WHERE branch_id = ${branchAId} AND leave_type_id = ${leaveTypeBranchBId}`);
      expect(Number((after.rows[0] as any).c)).toBe(Number((before.rows[0] as any).c));
    });
    it("accepts an org-wide leaveTypeId (NULL branch)", async () => {
      const r = await request().post("/api/hr/leaves").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, leaveTypeId,
        fromDate: "2099-02-01", toDate: "2099-02-01", days: "1", reason: "org-wide ok",
      }).expect(201);
      const newId = Number(r.body.id);
      await exec(sql`DELETE FROM hr_leaves WHERE id = ${newId}`);
    });
    it("accepts the caller's own-branch leaveTypeId", async () => {
      const r = await request().post("/api/hr/leaves").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, leaveTypeId: leaveTypeBranchAId,
        fromDate: "2099-03-01", toDate: "2099-03-01", days: "1", reason: "own branch ok",
      }).expect(201);
      const newId = Number(r.body.id);
      await exec(sql`DELETE FROM hr_leaves WHERE id = ${newId}`);
    });
    it("404 for a non-existent leaveTypeId", async () => {
      await request().post("/api/hr/leaves").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, leaveTypeId: 99999999,
        fromDate: "2099-04-01", toDate: "2099-04-01", days: "1", reason: "missing fk",
      }).expect(404);
    });
  });

  describe("POST /api/hr/duty-roster shiftId", () => {
    it("rejects a shiftId owned by another branch (404) and does not insert", async () => {
      const before = await exec(sql`SELECT count(*)::int AS c FROM hr_duty_roster WHERE branch_id = ${branchAId} AND shift_id = ${shiftBranchBId}`);
      await request().post("/api/hr/duty-roster").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, shiftId: shiftBranchBId, date: "2099-01-01",
      }).expect(404);
      const after = await exec(sql`SELECT count(*)::int AS c FROM hr_duty_roster WHERE branch_id = ${branchAId} AND shift_id = ${shiftBranchBId}`);
      expect(Number((after.rows[0] as any).c)).toBe(Number((before.rows[0] as any).c));
    });
    it("accepts an org-wide shiftId (NULL branch)", async () => {
      const r = await request().post("/api/hr/duty-roster").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, shiftId: shiftOrgWideId, date: "2099-02-01",
      }).expect(201);
      const newId = Number(r.body.id);
      await exec(sql`DELETE FROM hr_duty_roster WHERE id = ${newId}`);
    });
    it("accepts the caller's own-branch shiftId", async () => {
      const r = await request().post("/api/hr/duty-roster").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, shiftId: shiftBranchAId, date: "2099-03-01",
      }).expect(201);
      const newId = Number(r.body.id);
      await exec(sql`DELETE FROM hr_duty_roster WHERE id = ${newId}`);
    });
  });

  describe("POST /api/hr/employees designationId", () => {
    let createdId = 0;
    afterAll(async () => { if (createdId) await exec(sql`DELETE FROM hr_employees WHERE id = ${createdId}`); });

    it("rejects a designationId owned by another branch (404) and does not insert", async () => {
      const code = SHORT + "-fkA";
      const before = await exec(sql`SELECT count(*)::int AS c FROM hr_employees WHERE first_name = ${code}`);
      await request().post("/api/hr/employees").set("Authorization", `Bearer ${tokenA}`).send({
        firstName: code, lastName: "X", dateOfJoining: "2099-01-01",
        designationId: designationBranchBId,
      }).expect(404);
      const after = await exec(sql`SELECT count(*)::int AS c FROM hr_employees WHERE first_name = ${code}`);
      expect(Number((after.rows[0] as any).c)).toBe(Number((before.rows[0] as any).c));
    });
    it("accepts an org-wide designationId (NULL branch)", async () => {
      const code = SHORT + "-fkOk";
      const r = await request().post("/api/hr/employees").set("Authorization", `Bearer ${tokenA}`).send({
        firstName: code, lastName: "Y", dateOfJoining: "2099-01-01",
        designationId: designationOrgWideId,
      }).expect(201);
      createdId = Number(r.body.id);
    });
  });

  describe("PATCH /api/hr/employees/:id designationId", () => {
    it("rejects re-pointing to another branch's designationId (404) and does not update", async () => {
      const before = await exec(sql`SELECT designation_id FROM hr_employees WHERE id = ${empAId}`);
      await request().patch(`/api/hr/employees/${empAId}`).set("Authorization", `Bearer ${tokenA}`).send({
        designationId: designationBranchBId,
      }).expect(404);
      const after = await exec(sql`SELECT designation_id FROM hr_employees WHERE id = ${empAId}`);
      expect((after.rows[0] as any).designation_id).toEqual((before.rows[0] as any).designation_id);
    });
    it("accepts an org-wide designationId on update", async () => {
      await request().patch(`/api/hr/employees/${empAId}`).set("Authorization", `Bearer ${tokenA}`).send({
        designationId: designationOrgWideId,
      }).expect(200);
      const after = await exec(sql`SELECT designation_id FROM hr_employees WHERE id = ${empAId}`);
      expect(Number((after.rows[0] as any).designation_id)).toBe(designationOrgWideId);
    });
    it("accepts the caller's own-branch designationId on update", async () => {
      await request().patch(`/api/hr/employees/${empAId}`).set("Authorization", `Bearer ${tokenA}`).send({
        designationId: designationBranchAId,
      }).expect(200);
      const after = await exec(sql`SELECT designation_id FROM hr_employees WHERE id = ${empAId}`);
      expect(Number((after.rows[0] as any).designation_id)).toBe(designationBranchAId);
    });
    it("org_admin may patch employee with a branch-owned designationId from any branch", async () => {
      await request().patch(`/api/hr/employees/${empBId}`).set("Authorization", `Bearer ${tokenAdmin}`).send({
        designationId: designationBranchAId,
      }).expect(200);
      const after = await exec(sql`SELECT designation_id FROM hr_employees WHERE id = ${empBId}`);
      expect(Number((after.rows[0] as any).designation_id)).toBe(designationBranchAId);
    });
  });

  describe("POST /api/hr/attendance shiftId (task #743)", () => {
    it("rejects a shiftId owned by another branch (404) and does not insert", async () => {
      const before = await exec(sql`SELECT count(*)::int AS c FROM hr_attendance WHERE branch_id = ${branchAId} AND shift_id = ${shiftBranchBId}`);
      await request().post("/api/hr/attendance").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, date: "2099-01-01", shiftId: shiftBranchBId,
      }).expect(404);
      const after = await exec(sql`SELECT count(*)::int AS c FROM hr_attendance WHERE branch_id = ${branchAId} AND shift_id = ${shiftBranchBId}`);
      expect(Number((after.rows[0] as any).c)).toBe(Number((before.rows[0] as any).c));
    });
    it("accepts an org-wide shiftId (NULL branch)", async () => {
      const r = await request().post("/api/hr/attendance").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, date: "2099-02-01", shiftId: shiftOrgWideId,
      }).expect(201);
      await exec(sql`DELETE FROM hr_attendance WHERE id = ${Number(r.body.id)}`);
    });
    it("accepts the caller's own-branch shiftId", async () => {
      const r = await request().post("/api/hr/attendance").set("Authorization", `Bearer ${tokenA}`).send({
        employeeId: empAId, date: "2099-03-01", shiftId: shiftBranchAId,
      }).expect(201);
      await exec(sql`DELETE FROM hr_attendance WHERE id = ${Number(r.body.id)}`);
    });
  });

  describe("POST /api/hr/recruitment designationId (task #743)", () => {
    let createdId = 0;
    afterAll(async () => { if (createdId) await exec(sql`DELETE FROM hr_recruitment WHERE id = ${createdId}`); });

    it("rejects a designationId owned by another branch (404) and does not insert", async () => {
      const title = TAG + "-recA";
      const before = await exec(sql`SELECT count(*)::int AS c FROM hr_recruitment WHERE title = ${title}`);
      await request().post("/api/hr/recruitment").set("Authorization", `Bearer ${tokenA}`).send({
        title, designationId: designationBranchBId,
      }).expect(404);
      const after = await exec(sql`SELECT count(*)::int AS c FROM hr_recruitment WHERE title = ${title}`);
      expect(Number((after.rows[0] as any).c)).toBe(Number((before.rows[0] as any).c));
    });
    it("accepts an org-wide designationId (NULL branch)", async () => {
      const r = await request().post("/api/hr/recruitment").set("Authorization", `Bearer ${tokenA}`).send({
        title: TAG + "-recOk", designationId: designationOrgWideId,
      }).expect(201);
      createdId = Number(r.body.id);
    });
  });

  describe("PATCH /api/hr/recruitment/:id designationId (task #743)", () => {
    let recId = 0;
    beforeAll(async () => {
      const r = await exec(sql`
        INSERT INTO hr_recruitment (branch_id, title, status)
        VALUES (${branchAId}, ${TAG + "-recPatch"}, 'open') RETURNING id
      `);
      recId = Number((r.rows[0] as any).id);
    });
    afterAll(async () => { if (recId) await exec(sql`DELETE FROM hr_recruitment WHERE id = ${recId}`); });

    it("rejects re-pointing to another branch's designationId (404) and does not update", async () => {
      const before = await exec(sql`SELECT designation_id FROM hr_recruitment WHERE id = ${recId}`);
      await request().patch(`/api/hr/recruitment/${recId}`).set("Authorization", `Bearer ${tokenA}`).send({
        designationId: designationBranchBId,
      }).expect(404);
      const after = await exec(sql`SELECT designation_id FROM hr_recruitment WHERE id = ${recId}`);
      expect((after.rows[0] as any).designation_id).toEqual((before.rows[0] as any).designation_id);
    });
    it("accepts an org-wide designationId on update", async () => {
      await request().patch(`/api/hr/recruitment/${recId}`).set("Authorization", `Bearer ${tokenA}`).send({
        designationId: designationOrgWideId,
      }).expect(200);
      const after = await exec(sql`SELECT designation_id FROM hr_recruitment WHERE id = ${recId}`);
      expect(Number((after.rows[0] as any).designation_id)).toBe(designationOrgWideId);
    });
    it("accepts the caller's own-branch designationId on update", async () => {
      await request().patch(`/api/hr/recruitment/${recId}`).set("Authorization", `Bearer ${tokenA}`).send({
        designationId: designationBranchAId,
      }).expect(200);
      const after = await exec(sql`SELECT designation_id FROM hr_recruitment WHERE id = ${recId}`);
      expect(Number((after.rows[0] as any).designation_id)).toBe(designationBranchAId);
    });
  });
});
