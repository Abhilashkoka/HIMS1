---
name: Physio episode documents storage
description: How file attachments on physio care episodes are stored/served, and the proven storage pattern to copy for similar HIMS upload features.
---

The HIMS api-server has two file-upload patterns. For new clinical-file
features, copy the **symptom-photo** pattern, not the object-storage skill's
presigned-URL/Uppy approach (which would add a new lib + React 19 peer-dep
juggling for no benefit here).

**Pattern (base64 → backend → GCS):**
- Client reads File via FileReader → bare base64 → POST JSON to api-server.
- A per-feature storage helper (e.g. `services/physio/document-storage.ts`,
  cloned from `services/symptom-photo-storage.ts`) builds the GCS `Storage`
  client against the Replit sidecar at `http://127.0.0.1:1106`, stores under
  `<privateRoot>/<prefix>/YYYY-MM-DD/<uuid>.<ext>`, and mints short-lived V4
  signed GET URLs via the sidecar's `/object-storage/signed-object-url`.
  Returns `null` (never throws) when storage is unconfigured so the route can
  fail-closed with a 503.
- Metadata row lives in its own table, created via **runtime DDL bootstrap**
  (`CREATE TABLE IF NOT EXISTS` on first request) because the dev migrate
  pipeline is blocked — same reason `symptom-photos.ts` does it.
- Route needs a **route-level** `express.json({ limit })` because the global
  parser is 1mb (see global-json-parser memory). Base64 inflates ~33%, so size
  the limit accordingly (25 MB raw → 36 MB route limit).

**Branch scoping for episode-child resources:** load the parent
`physio_care_episodes` row (org_id match), read its `branch_id`, then
`assertBranchAllowed(req,res,branchId)` from `middleware/require-permission`.
RBAC resource is `physio_episodes` (actions view/edit/delete).

**signed-object-url quirk:** the sidecar endpoint does NOT accept a
response-content-disposition override; you cannot force a download filename via
the signed URL. The frontend `<a download>` attribute is the only filename hint.
