import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from "react";
import { useAuth } from "./AuthContext";

const STORAGE_KEY = "hims_selected_branch";

interface BranchContextValue {
  selectedBranchId: number | null;
  setSelectedBranchId: (id: number | null) => void;
  canSwitch: boolean;
  options: { id: number; name: string }[];
  selectedBranchName: string;
}

const BranchContext = createContext<BranchContextValue | null>(null);

function readStored(): number | "all" | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    if (raw === "all") return "all";
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeStored(value: number | null) {
  try {
    if (value == null) window.localStorage.setItem(STORAGE_KEY, "all");
    else window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {}
}

export function BranchProvider({ children }: { children: ReactNode }) {
  const { user, allowedBranches, isAuthenticated } = useAuth();
  const isAdmin = user?.role === "org_admin" || user?.role === "super_admin";
  const canSwitch = !!isAdmin && allowedBranches.length > 1;

  const [selectedBranchId, setSelectedState] = useState<number | null>(() => {
    const stored = readStored();
    if (stored === "all" || stored == null) return null;
    return stored;
  });

  // Reconcile selection with the user's allowed branches once they load.
  useEffect(() => {
    if (!isAuthenticated || !user) return;
    if (isAdmin) {
      // Admins default to "all branches" unless they previously chose one
      // that is still in their allowed list. Skip the reset until the
      // allowedBranches list has actually loaded (otherwise the stored
      // selection is wiped on every reload before /auth/permissions returns).
      if (
        allowedBranches.length > 0 &&
        selectedBranchId != null &&
        !allowedBranches.some(b => b.id === selectedBranchId)
      ) {
        setSelectedState(null);
        writeStored(null);
      }
      return;
    }
    // Scoped user: lock to their JWT branch (or first allowed branch)
    const lock = user.branchId ?? allowedBranches[0]?.id ?? null;
    if (lock !== selectedBranchId) {
      setSelectedState(lock);
      writeStored(lock);
    }
  }, [isAuthenticated, user, isAdmin, allowedBranches, selectedBranchId]);

  const setSelectedBranchId = useCallback((id: number | null) => {
    setSelectedState(id);
    writeStored(id);
    // Reload so every in-flight cache (react-query, SWR, hand-rolled fetches)
    // re-fetches with the new X-Branch-Id header. This is the simplest way
    // to guarantee a clean view across the entire app.
    if (typeof window !== "undefined") window.location.reload();
  }, []);

  const selectedBranchName = selectedBranchId == null
    ? "All branches"
    : (allowedBranches.find(b => b.id === selectedBranchId)?.name || `Branch #${selectedBranchId}`);

  return (
    <BranchContext.Provider value={{
      selectedBranchId,
      setSelectedBranchId,
      canSwitch,
      options: allowedBranches,
      selectedBranchName,
    }}>
      {children}
    </BranchContext.Provider>
  );
}

export function useBranch() {
  const ctx = useContext(BranchContext);
  if (!ctx) throw new Error("useBranch must be used within BranchProvider");
  return ctx;
}
