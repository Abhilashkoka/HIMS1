import { lazy, Suspense } from "react";

const SettingsDashboardMgmt = lazy(() => import("./SettingsDashboardMgmt"));

export default function DashboardManagement() {
  return (
    <div className="p-8 max-w-[1400px]">
      <div className="mb-6">
        <h1 className="text-2xl font-bold tracking-tight">Dashboard Management</h1>
        <p className="text-muted-foreground">
          Design, configure, and assign dashboards. Create custom layouts from 27+ widgets, assign by role or department, and use AI to generate intelligent dashboards.
        </p>
      </div>
      <Suspense fallback={<div className="text-sm text-gray-500 py-4">Loading...</div>}>
        <SettingsDashboardMgmt />
      </Suspense>
    </div>
  );
}
