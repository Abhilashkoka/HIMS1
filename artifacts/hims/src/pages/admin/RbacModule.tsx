import { useState, useEffect } from "react";
import { useLocation } from "wouter";
import RbacRoles from "./RbacRoles";
import RbacPermissions from "./RbacPermissions";
import RbacUsers from "./RbacUsers";
import RbacAudit from "./RbacAudit";
import { AdminSubNav } from "./components/AdminSubNav";

type RbacTab = "roles" | "permissions" | "users" | "audit";

const TABS: { id: RbacTab; label: string }[] = [
  { id: "roles", label: "Roles" },
  { id: "permissions", label: "Permissions" },
  { id: "users", label: "Users" },
  { id: "audit", label: "Audit" },
];

function getTabFromPath(path: string): RbacTab {
  if (path.endsWith("/permissions")) return "permissions";
  if (path.endsWith("/users")) return "users";
  if (path.endsWith("/audit")) return "audit";
  return "roles";
}

export default function RbacModule() {
  const [location, navigate] = useLocation();
  const [tab, setTab] = useState<RbacTab>(() => getTabFromPath(location));

  useEffect(() => {
    const next = getTabFromPath(location);
    if (next !== tab) setTab(next);
  }, [location]);

  const selectTab = (id: RbacTab) => {
    setTab(id);
    const target = id === "roles" ? "/admin/rbac" : `/admin/rbac/${id}`;
    if (location !== target) navigate(target);
  };

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="px-6 pt-4 bg-white">
        <AdminSubNav />
      </div>
      <div className="border-b bg-white px-6 py-4">
        <h1 className="text-xl font-semibold text-gray-900 tracking-tight">RBAC</h1>
        <p className="text-sm text-gray-500 mt-1">Roles, permissions, user assignments, and audit logs</p>
      </div>

      <div className="border-b bg-white px-6 overflow-x-auto">
        <div className="flex gap-0.5 min-w-max">
          {TABS.map(t => (
            <button
              key={t.id}
              onClick={() => selectTab(t.id)}
              className={`px-3 py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                tab === t.id
                  ? "border-blue-600 text-blue-600"
                  : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        {tab === "roles" && <RbacRoles />}
        {tab === "permissions" && <RbacPermissions />}
        {tab === "users" && <RbacUsers />}
        {tab === "audit" && <RbacAudit />}
      </div>
    </div>
  );
}
