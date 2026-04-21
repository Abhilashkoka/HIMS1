// Drop-in replacement for window.fetch that automatically attaches the
// Authorization Bearer token stored by AuthContext.  Use this for any
// call to the /api backend that requires authentication.
export function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const token = typeof window !== "undefined"
    ? window.localStorage.getItem("hims_access_token")
    : null;
  const branch = typeof window !== "undefined"
    ? window.localStorage.getItem("hims_selected_branch")
    : null;

  const headers = new Headers(init.headers || {});
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (branch && branch !== "all" && !headers.has("X-Branch-Id")) {
    headers.set("X-Branch-Id", branch);
  }
  return fetch(input, { ...init, headers });
}
