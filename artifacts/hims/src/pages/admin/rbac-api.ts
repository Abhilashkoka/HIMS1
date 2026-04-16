const API = import.meta.env.VITE_API_URL || "/api";

function authHeaders(): HeadersInit {
  const t = localStorage.getItem("hims_access_token");
  return { "Content-Type": "application/json", Authorization: `Bearer ${t || ""}` };
}

export async function rbacFetch<T = any>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(`${API}${path}`, { ...init, headers: { ...authHeaders(), ...(init?.headers || {}) } });
  if (!r.ok) {
    const e = await r.json().catch(() => ({ error: r.statusText }));
    throw new Error(e.error || `HTTP ${r.status}`);
  }
  return r.json();
}
