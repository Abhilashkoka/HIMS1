import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { rbacFetch } from "./rbac-api";
import { Save, ChevronRight, ChevronDown } from "lucide-react";

interface Action { id: number; actionKey: string; actionName: string; }
interface Tab { id: number; tabKey: string; tabName: string; }
interface Screen { id: number; screenKey: string; screenName: string; tabs: Tab[]; }
interface Module { id: number; moduleKey: string; moduleName: string; screens: Screen[]; }
interface Permission { moduleId: number; screenId: number | null; tabId: number | null; actionId: number; isAllowed: boolean; }
interface Role { id: number; roleKey: string; roleName: string; color: string; }

type PermKey = string; // `${moduleId}|${screenId||0}|${tabId||0}|${actionId}`
const k = (m: number, s: number | null, t: number | null, a: number) => `${m}|${s || 0}|${t || 0}|${a}`;

// Tri-state checkbox: native HTML supports `indeterminate` but only via JS property.
function CheckboxTri({ checked, indeterminate, onChange, title, testId }: {
  checked: boolean; indeterminate: boolean;
  onChange: (v: boolean) => void; title?: string; testId?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = indeterminate && !checked; },
    [indeterminate, checked]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      title={title}
      data-testid={testId}
      className="w-4 h-4 cursor-pointer"
    />
  );
}

export default function RbacPermissions() {
  const { toast } = useToast();
  const [modules, setModules] = useState<Module[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [selectedRole, setSelectedRole] = useState<string>("");
  const [perms, setPerms] = useState<Map<PermKey, boolean>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => { (async () => {
    try {
      const [s, r] = await Promise.all([
        rbacFetch<{ modules: Module[]; actions: Action[] }>("/admin/rbac/structure"),
        rbacFetch<{ roles: Role[] }>("/admin/rbac/roles"),
      ]);
      setModules(s.modules); setActions(s.actions); setRoles(r.roles);
    } catch (e: any) { toast({ title: "Load failed", description: e.message, variant: "destructive" }); }
  })(); }, []);

  useEffect(() => {
    if (!selectedRole) return;
    (async () => {
      try {
        const r = await rbacFetch<{ permissions: Permission[] }>(`/admin/rbac/roles/${selectedRole}/permissions`);
        const m = new Map<PermKey, boolean>();
        const expandSet = new Set<string>();
        r.permissions.forEach(p => {
          if (p.isAllowed) m.set(k(p.moduleId, p.screenId, p.tabId, p.actionId), true);
          // Auto-expand parents so the user actually sees screen/tab-scoped perms.
          if (p.screenId) expandSet.add(`m${p.moduleId}`);
          if (p.tabId) expandSet.add(`s${p.screenId}`);
        });
        setPerms(m); setExpanded(expandSet); setDirty(false);
      } catch (e: any) { toast({ title: "Load perms failed", description: e.message, variant: "destructive" }); }
    })();
  }, [selectedRole]);

  const toggleExp = (id: string) => {
    const s = new Set(expanded);
    s.has(id) ? s.delete(id) : s.add(id);
    setExpanded(s);
  };

  const setPerm = (mId: number, sId: number | null, tId: number | null, aId: number, val: boolean) => {
    const key = k(mId, sId, tId, aId);
    const m = new Map(perms);
    if (val) m.set(key, true); else m.delete(key);
    setPerms(m); setDirty(true);
  };

  const toggleRow = (mId: number, sId: number | null, tId: number | null, allOn: boolean) => {
    const m = new Map(perms);
    actions.forEach(a => {
      const key = k(mId, sId, tId, a.id);
      if (!allOn) m.set(key, true); else m.delete(key);
    });
    setPerms(m); setDirty(true);
  };

  const save = async () => {
    if (!selectedRole) return;
    setSaving(true);
    try {
      const list: any[] = [];
      perms.forEach((v, key) => {
        const [m, s, t, a] = key.split("|").map(Number);
        list.push({ moduleId: m, screenId: s || null, tabId: t || null, actionId: a, isAllowed: v });
      });
      await rbacFetch(`/admin/rbac/roles/${selectedRole}/permissions`, {
        method: "PUT", body: JSON.stringify({ permissions: list }),
      });
      toast({ title: "Permissions saved" }); setDirty(false);
    } catch (e: any) { toast({ title: "Save failed", description: e.message, variant: "destructive" }); }
    finally { setSaving(false); }
  };

  const role = useMemo(() => roles.find(r => String(r.id) === selectedRole), [roles, selectedRole]);

  // Rollup: does any descendant of (mId, sId, tId) have action aId granted?
  // - For a module row (sId=null, tId=null): check any (mId, screen, *, aId) or (mId, screen, tab, aId)
  // - For a screen row (sId set, tId=null): check any (mId, sId, tab, aId)
  // - For a tab row: no rollup (leaf).
  const hasDescendantPerm = (mId: number, sId: number | null, tId: number | null, aId: number): boolean => {
    if (tId !== null) return false; // leaf
    const mod = modules.find(m => m.id === mId); if (!mod) return false;
    if (sId === null) {
      for (const s of mod.screens) {
        if (perms.get(k(mId, s.id, null, aId))) return true;
        for (const t of s.tabs) if (perms.get(k(mId, s.id, t.id, aId))) return true;
      }
      return false;
    }
    const scr = mod.screens.find(s => s.id === sId); if (!scr) return false;
    for (const t of scr.tabs) if (perms.get(k(mId, sId, t.id, aId))) return true;
    return false;
  };

  const renderActionCells = (mId: number, sId: number | null, tId: number | null) => {
    const allOn = actions.every(a => perms.get(k(mId, sId, tId, a.id)));
    return (
      <>
        {actions.map(a => {
          const key = k(mId, sId, tId, a.id);
          const v = !!perms.get(key);
          const desc = !v && hasDescendantPerm(mId, sId, tId, a.id);
          return (
            <td key={a.id} className="text-center p-1">
              <CheckboxTri
                checked={v}
                indeterminate={desc}
                title={desc ? "Granted via a child screen/tab — expand to see" : undefined}
                onChange={(checked) => setPerm(mId, sId, tId, a.id, checked)}
                testId={`perm-${mId}-${sId || 0}-${tId || 0}-${a.actionKey}`}
              />
            </td>
          );
        })}
        <td className="text-center p-1">
          <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => toggleRow(mId, sId, tId, allOn)}>
            {allOn ? "None" : "All"}
          </Button>
        </td>
      </>
    );
  };

  return (
    <div className="container mx-auto p-6 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">RBAC — Permission Matrix</h1>
          <p className="text-sm text-muted-foreground">Configure module/screen/tab × action permissions per role</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={selectedRole} onValueChange={setSelectedRole}>
            <SelectTrigger className="w-64" data-testid="select-role"><SelectValue placeholder="Select a role" /></SelectTrigger>
            <SelectContent>
              {roles.map(r => (
                <SelectItem key={r.id} value={String(r.id)}>
                  <span className="inline-block w-3 h-3 rounded mr-2 align-middle" style={{ background: r.color }} />
                  {r.roleName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button onClick={save} disabled={!dirty || saving || !selectedRole} data-testid="button-save-perms">
            <Save className="h-4 w-4 mr-2" />{saving ? "Saving..." : "Save"}
          </Button>
        </div>
      </div>

      {role && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <span className="inline-block w-4 h-4 rounded" style={{ background: role.color }} />
              {role.roleName}
              {dirty && <Badge variant="destructive">Unsaved changes</Badge>}
            </CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead className="sticky top-0 bg-background">
                <tr className="border-b">
                  <th className="text-left p-2 min-w-[240px]">Module / Screen / Tab</th>
                  {actions.map(a => (
                    <th key={a.id} className="text-center p-1 min-w-[60px] text-xs whitespace-nowrap">{a.actionName}</th>
                  ))}
                  <th className="text-center p-1 w-20">Toggle</th>
                </tr>
              </thead>
              <tbody>
                {modules.map(m => {
                  const mExp = expanded.has(`m${m.id}`);
                  return (
                    <Fragment key={`m${m.id}`}>
                      <tr className="bg-muted/40 border-b hover:bg-muted/60">
                        <td className="p-2 font-semibold cursor-pointer" onClick={() => toggleExp(`m${m.id}`)}>
                          {mExp ? <ChevronDown className="inline h-4 w-4" /> : <ChevronRight className="inline h-4 w-4" />}
                          {" "}{m.moduleName}
                        </td>
                        {renderActionCells(m.id, null, null)}
                      </tr>
                      {mExp && m.screens.map(s => {
                        const sExp = expanded.has(`s${s.id}`);
                        return (
                          <Fragment key={`s${s.id}`}>
                            <tr className="border-b hover:bg-muted/30">
                              <td className="p-2 pl-8 cursor-pointer" onClick={() => toggleExp(`s${s.id}`)}>
                                {s.tabs.length > 0 ? (sExp ? <ChevronDown className="inline h-4 w-4" /> : <ChevronRight className="inline h-4 w-4" />) : <span className="inline-block w-4" />}
                                {" "}{s.screenName}
                              </td>
                              {renderActionCells(m.id, s.id, null)}
                            </tr>
                            {sExp && s.tabs.map(t => (
                              <tr key={`t${t.id}`} className="border-b hover:bg-muted/30">
                                <td className="p-2 pl-16 text-xs text-muted-foreground">↳ {t.tabName}</td>
                                {renderActionCells(m.id, s.id, t.id)}
                              </tr>
                            ))}
                          </Fragment>
                        );
                      })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {!selectedRole && (
        <Card><CardContent className="py-12 text-center text-muted-foreground">Select a role to begin editing permissions</CardContent></Card>
      )}
    </div>
  );
}
