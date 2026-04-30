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
  // Task #708: forward URL ?orgId=N as X-Act-As-Org. Server gates it
  // to super_admin only; non-privileged requests are silently ignored.
  const actAsOrg = typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("orgId")
    : null;

  const headers = new Headers(init.headers || {});
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (branch && branch !== "all" && !headers.has("X-Branch-Id")) {
    headers.set("X-Branch-Id", branch);
  }
  if (actAsOrg && /^\d+$/.test(actAsOrg) && !headers.has("X-Act-As-Org")) {
    headers.set("X-Act-As-Org", actAsOrg);
  }
  // Default Content-Type to application/json when a body is present and the
  // caller has not set one explicitly. Skip for FormData/Blob/URLSearchParams
  // so the browser can set the correct multipart/form boundaries.
  if (init.body != null && !headers.has("Content-Type")) {
    const body: BodyInit = init.body;
    const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
    const isBlob = typeof Blob !== "undefined" && body instanceof Blob;
    const isUrlSearchParams = typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams;
    const isArrayBuffer = typeof ArrayBuffer !== "undefined"
      && (body instanceof ArrayBuffer || ArrayBuffer.isView(body as ArrayBufferView));
    if (!isFormData && !isBlob && !isUrlSearchParams && !isArrayBuffer) {
      headers.set("Content-Type", "application/json");
    }
  }
  return fetch(input, { ...init, headers });
}
