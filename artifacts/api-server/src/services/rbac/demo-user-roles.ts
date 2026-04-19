import { db } from "@workspace/db";
import { authUsersTable, rbacRolesTable, rbacUserRolesTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";

type DemoAssignment = {
  username: string;
  roleKey: string;
  branchIds: number[] | null;
  isPrimary?: boolean;
};

const DEMO_USER_ROLE_ASSIGNMENTS: DemoAssignment[] = [
  {
    username: "branch.admin",
    roleKey: "hospital_admin",
    branchIds: [2],
    isPrimary: true,
  },
];

export async function seedDemoUserRoles(orgId = 1): Promise<{ assigned: number; skipped: number }> {
  let assigned = 0;
  let skipped = 0;

  for (const a of DEMO_USER_ROLE_ASSIGNMENTS) {
    try {
      const [user] = await db
        .select({ id: authUsersTable.id })
        .from(authUsersTable)
        .where(eq(authUsersTable.username, a.username))
        .limit(1);
      if (!user) {
        skipped++;
        continue;
      }

      const [role] = await db
        .select({ id: rbacRolesTable.id })
        .from(rbacRolesTable)
        .where(and(eq(rbacRolesTable.orgId, orgId), eq(rbacRolesTable.roleKey, a.roleKey)))
        .limit(1);
      if (!role) {
        skipped++;
        continue;
      }

      const primaryBranch = a.branchIds && a.branchIds.length === 1 ? a.branchIds[0] : null;

      const [existing] = await db
        .select({ id: rbacUserRolesTable.id })
        .from(rbacUserRolesTable)
        .where(and(
          eq(rbacUserRolesTable.userId, user.id),
          eq(rbacUserRolesTable.roleId, role.id),
          eq(rbacUserRolesTable.orgId, orgId),
        ))
        .limit(1);

      if (existing) {
        await db.update(rbacUserRolesTable).set({
          branchId: primaryBranch,
          branchIds: a.branchIds,
          isActive: true,
          isPrimary: a.isPrimary ?? false,
        }).where(eq(rbacUserRolesTable.id, existing.id));
      } else {
        await db.insert(rbacUserRolesTable).values({
          userId: user.id,
          roleId: role.id,
          orgId,
          branchId: primaryBranch,
          branchIds: a.branchIds,
          isPrimary: a.isPrimary ?? false,
          isActive: true,
        });
      }
      assigned++;
    } catch (e) {
      console.error(`[demo-user-roles] failed for ${a.username} → ${a.roleKey}:`, e);
      skipped++;
    }
  }

  return { assigned, skipped };
}
