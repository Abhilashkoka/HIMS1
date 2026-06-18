---
name: Global body parser pre-empts route-level limit
description: Why a route-level express.json({limit}) cannot accept bodies larger than the global parser's limit, and how to allow large uploads on one path.
---

# Global body parser pre-empts route-level size limit

`artifacts/api-server/src/app.ts` mounts a global `express.json({ limit: "1mb" })`
(with a raw-body verify hook for webhook HMAC) BEFORE the `/api` router. A
route that adds its own `express.json({ limit: "12mb" })` does **not** raise the
cap: the global parser runs first, sees the oversized stream, and rejects it
with **413 Payload Too Large** before the route middleware ever executes.

**Rule:** to accept a body larger than the global limit on a specific path, you
must exempt that path at the *global mount*, then let a dedicated higher-limit
parser on the route handle it.

**How to apply:** wrap the global parser in a passthrough that calls `next()`
(skipping the global parser) when `req.method` + `req.path` match the
large-upload route, e.g.

```ts
const RE = /^\/api\/opd\/visits\/\d+\/symptom-photos\/?$/;
const globalJsonParser = express.json({ limit: "1mb", verify: ... });
app.use((req, res, next) =>
  req.method === "POST" && RE.test(req.path) ? next() : globalJsonParser(req, res, next),
);
```

The route then mounts `express.json({ limit: "12mb" })` as its first handler.

**Why:** the symptom-photo upload sends a base64 image in JSON; base64 inflates
bytes ~33%, so client raw-size caps must be set below `limit / 1.37` (an 8MB raw
cap → ~11MB JSON, safely under a 12MB route parser).
