import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from "react";

const API = import.meta.env.VITE_API_URL || "/api";
const STORAGE_KEY = "hims_selected_entity";

export interface EntityOption {
  id: number;
  name: string;
  shortCode: string;
  role: string;
  isPrimary: boolean;
}

interface EntityContextValue {
  selectedEntityId: number | null;
  setSelectedEntityId: (id: number | null) => void;
  options: EntityOption[];
  selectedEntity: EntityOption | null;
  organization: { id: number; name: string } | null;
  canSwitch: boolean;
  isLoading: boolean;
  refresh: () => Promise<void>;
}

const EntityContext = createContext<EntityContextValue | null>(null);

function readStored(): number | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

function writeStored(value: number | null) {
  try {
    if (value == null) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {}
}

export function EntityProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<EntityOption[]>([]);
  const [organization, setOrganization] = useState<{ id: number; name: string } | null>(null);
  const [selectedEntityId, setSelectedState] = useState<number | null>(() => readStored());
  const [isLoading, setIsLoading] = useState(true);

  const refresh = useCallback(async () => {
    const t = localStorage.getItem("hims_access_token");
    if (!t) { setIsLoading(false); return; }
    try {
      const r = await fetch(`${API}/auth/me`, { headers: { Authorization: `Bearer ${t}` } });
      if (!r.ok) { setIsLoading(false); return; }
      const data = await r.json();
      const ents: EntityOption[] = Array.isArray(data.availableEntities) ? data.availableEntities : [];
      setOptions(ents);
      setOrganization(data.organization || null);
      setSelectedState(prev => {
        if (prev != null && ents.some(e => e.id === prev)) return prev;
        const primary = ents.find(e => e.isPrimary) || ents[0];
        const next = primary?.id ?? null;
        writeStored(next);
        return next;
      });
    } catch {} finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // React to login events from AuthContext (token changes)
  useEffect(() => {
    const handler = () => refresh();
    window.addEventListener("storage", handler);
    return () => window.removeEventListener("storage", handler);
  }, [refresh]);

  const setSelectedEntityId = useCallback((id: number | null) => {
    setSelectedState(id);
    writeStored(id);
    if (typeof window !== "undefined") window.location.reload();
  }, []);

  const selectedEntity = options.find(e => e.id === selectedEntityId) || null;
  const canSwitch = options.length > 1;

  return (
    <EntityContext.Provider value={{
      selectedEntityId, setSelectedEntityId, options, selectedEntity,
      organization, canSwitch, isLoading, refresh,
    }}>
      {children}
    </EntityContext.Provider>
  );
}

export function useEntity() {
  const ctx = useContext(EntityContext);
  if (!ctx) throw new Error("useEntity must be used within EntityProvider");
  return ctx;
}
