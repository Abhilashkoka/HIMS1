import { useState, useEffect, useRef, useCallback } from "react";
import { authFetch } from "@/lib/authFetch";

const API = import.meta.env.VITE_API_URL || "";
const token = () => localStorage.getItem("hims_access_token") || "";

export interface CatalogMatch {
  id: number;
  name: string;
  department: string | null;
  price: number;
  score: number;
  exact: boolean;
}

interface Props {
  /** Current committed catalog name. Empty string means "nothing picked yet". */
  value: string;
  /** Pathology master vs Radiology master. */
  category: "pathology" | "radiology";
  /** Fired only when the user picks a candidate from the dropdown (or accepts an
   *  auto-mapped suggestion). The parent should set both name and category from this. */
  onPick: (match: CatalogMatch) => void;
  /** Allow editing? Disables typing when false. */
  disabled?: boolean;
  /** Optional placeholder text. */
  placeholder?: string;
  /** Optional: show a warning style when value is non-empty but not a catalog match
   *  (used for AI suggestions that scored below the auto-map threshold). */
  needsPicking?: boolean;
  /** Extra className for outer wrapper. */
  className?: string;
  /** Auto-focus on mount (useful when row is freshly added). */
  autoFocus?: boolean;
}

/**
 * Catalog-backed autocomplete picker.
 *
 * - Doctor types in the input → debounced /api/catalog/match call → dropdown of
 *   candidates with department + price.
 * - Doctor picks a candidate → `onPick` fires with the canonical catalog row.
 * - Free text is NOT committed. The OPD finalize validator requires every test
 *   name to match the master, so this component refuses to surface an unknown
 *   name as a valid value.
 */
export function TestCatalogPicker({
  value,
  category,
  onPick,
  disabled = false,
  placeholder,
  needsPicking = false,
  className = "",
  autoFocus = false,
}: Props) {
  const [query, setQuery] = useState(value);
  const [matches, setMatches] = useState<CatalogMatch[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);

  // Keep input in sync if the parent value changes (e.g. AI auto-mapping)
  useEffect(() => { setQuery(value); }, [value]);

  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, [autoFocus]);

  // Click-outside closes the dropdown
  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const search = useCallback(async (q: string) => {
    if (!q || q.trim().length < 2) {
      setMatches([]);
      setLoading(false);
      return;
    }
    const mySeq = ++seqRef.current;
    setLoading(true);
    try {
      const url = `${API}/api/catalog/match?q=${encodeURIComponent(q)}&category=${category}&limit=8`;
      const r = await authFetch(url, { headers: { Authorization: `Bearer ${token()}` } });
      if (!r.ok) {
        if (mySeq === seqRef.current) { setMatches([]); setLoading(false); }
        return;
      }
      const data = await r.json();
      if (mySeq !== seqRef.current) return;     // stale response, ignore
      setMatches(Array.isArray(data.matches) ? data.matches : []);
      setActiveIdx(-1);
    } catch {
      if (mySeq === seqRef.current) setMatches([]);
    } finally {
      if (mySeq === seqRef.current) setLoading(false);
    }
  }, [category]);

  function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    const v = e.target.value;
    setQuery(v);
    setOpen(true);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => { void search(v); }, 220);
  }

  function commit(m: CatalogMatch) {
    setQuery(m.name);
    setOpen(false);
    setMatches([]);
    onPick(m);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx(i => Math.min(matches.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx(i => Math.max(-1, i - 1));
    } else if (e.key === "Enter") {
      if (activeIdx >= 0 && matches[activeIdx]) {
        e.preventDefault();
        commit(matches[activeIdx]);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  // Visual state:
  //   - value matches what's in the input AND something was actually picked → green border (valid)
  //   - needsPicking → amber border (AI suggested, doctor must pick)
  //   - value empty → neutral
  const isValid = !!value && value === query;
  const borderClass = needsPicking
    ? "border-amber-400 bg-amber-50"
    : isValid
      ? "border-green-300 bg-green-50/40"
      : "border-gray-300";

  return (
    <div ref={wrapRef} className={`relative ${className}`}>
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={onChange}
        onFocus={() => { if (matches.length > 0 || query.length >= 2) setOpen(true); }}
        onKeyDown={onKeyDown}
        disabled={disabled}
        placeholder={placeholder || "Search catalog (min 2 chars)..."}
        aria-autocomplete="list"
        aria-expanded={open}
        className={`w-full border rounded px-2 py-1 text-sm disabled:bg-gray-100 disabled:cursor-not-allowed ${borderClass}`}
      />
      {needsPicking && !isValid && (
        <div className="absolute -bottom-4 left-0 text-[10px] text-amber-700 font-medium">
          Pick a catalog match
        </div>
      )}
      {open && (
        <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-md shadow-lg z-50 max-h-72 overflow-y-auto">
          {loading && (
            <div className="px-3 py-2 text-xs text-gray-500">Searching...</div>
          )}
          {!loading && query.length < 2 && (
            <div className="px-3 py-2 text-xs text-gray-400">Type at least 2 characters.</div>
          )}
          {!loading && query.length >= 2 && matches.length === 0 && (
            <div className="px-3 py-2 text-xs text-gray-500">
              No catalog match for "{query}". Ask admin to add this {category} test.
            </div>
          )}
          {!loading && matches.map((m, i) => (
            <button
              key={m.id}
              type="button"
              onClick={() => commit(m)}
              onMouseEnter={() => setActiveIdx(i)}
              className={`block w-full text-left px-3 py-2 text-sm border-b border-gray-100 last:border-b-0 ${
                i === activeIdx ? "bg-blue-50" : "hover:bg-gray-50"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-gray-900 truncate">{m.name}</span>
                <span className="text-xs text-gray-700 font-medium whitespace-nowrap">
                  ₹{Math.round(m.price)}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[10px] text-gray-500 mt-0.5">
                {m.department && <span>{m.department}</span>}
                {m.exact && <span className="text-green-700 font-medium">exact match</span>}
                {!m.exact && m.score >= 0.85 && <span className="text-green-700">strong</span>}
                {!m.exact && m.score < 0.85 && m.score >= 0.4 && <span className="text-amber-700">possible</span>}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Helper used by the AI suggestion pipeline. Calls the same /catalog/match
 * endpoint and returns the top hit if its score clears the auto-map threshold,
 * otherwise null (caller should show "needs picking" UI).
 */
export async function tryAutoMapCatalog(
  testName: string,
  category: "pathology" | "radiology",
  threshold = 0.85,
  /** Min score gap between the #1 and #2 candidate required before we'll
   *  auto-map. Prevents silent picks when an ambiguous shorthand (e.g.
   *  a shared alias) hits multiple catalog rows with similar scores. */
  ambiguityGap = 0.15,
): Promise<CatalogMatch | null> {
  if (!testName || testName.trim().length < 2) return null;
  try {
    // Fetch top 2 so we can detect ambiguity. If the runner-up is nearly
    // as good as the leader, the picker must show both and let the doctor
    // choose.
    const url = `${API}/api/catalog/match?q=${encodeURIComponent(testName)}&category=${category}&limit=2`;
    const r = await authFetch(url, { headers: { Authorization: `Bearer ${token()}` } });
    if (!r.ok) return null;
    const data = await r.json();
    const matches: any[] = Array.isArray(data.matches) ? data.matches : [];
    const top = matches[0];
    const runnerUp = matches[1];
    if (!top) return null;
    const topScore = Number(top.score ?? 0);
    if (topScore < threshold && !top.exact) return null;
    if (runnerUp) {
      const gap = topScore - Number(runnerUp.score ?? 0);
      if (gap < ambiguityGap) {
        // Top two are close — ambiguous, force the doctor to pick.
        return null;
      }
    }
    return {
      id: Number(top.id),
      name: String(top.name),
      department: top.department ?? null,
      price: Number(top.price ?? 0),
      score: topScore,
      exact: Boolean(top.exact),
    };
  } catch {
    return null;
  }
}
