import express, { type Express, type ErrorRequestHandler } from "express";
import cors, { type CorsOptions } from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { globalApiLimiter } from "./middleware/rate-limit";
import { rejectDuplicateQueryParams } from "./middleware/no-duplicate-query";
import { recordResponseOutcomes } from "./middleware/request-log";
import { InvalidQueryParamError } from "./lib/query";

const app: Express = express();
const trustProxy = process.env.TRUST_PROXY ?? "1";
app.set("trust proxy", /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

// ---- Security headers (Helmet) ----
// CSP is disabled here because the React SPA is served by the Vite dev server
// (separate origin). The frontend build sets its own CSP via meta tag.
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    hsts: process.env.NODE_ENV === "production"
      ? { maxAge: 15552000, includeSubDomains: true }
      : false,
  }),
);

// ---- CORS allow-list ----
// In dev, allow all (Replit/Vite proxies). In prod, CORS_ORIGINS is
// required. Fail-closed: missing env blocks non-whitelisted origins.
const corsOriginsEnv = process.env.CORS_ORIGINS;
const isProd = process.env.NODE_ENV === "production";
if (isProd && !corsOriginsEnv) {
  throw new Error("[SECURITY] CORS_ORIGINS must be set in production.");
}
const corsOptions: CorsOptions = corsOriginsEnv
  ? {
      origin: (origin, cb) => {
        const allowed = corsOriginsEnv.split(",").map(s => s.trim()).filter(Boolean);
        if (!origin) return cb(null, true); // server-to-server / curl
        if (allowed.includes("*") || allowed.includes(origin)) return cb(null, true);
        return cb(new Error(`CORS: origin ${origin} not allowed`));
      },
      credentials: true,
    }
  : { origin: true, credentials: true };
app.use(cors(corsOptions));

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
// Capture raw body bytes for HMAC verification (e.g. payment webhooks).
// We can't use express.raw() on the webhook route alone because this global
// JSON parser would already have consumed the stream by the time the route
// runs. Instead, the verify hook stashes a copy of the raw bytes on the
// request, and the JSON parser still produces req.body for normal routes.
// Symptom-photo uploads carry base64 image payloads that exceed the global
// 1MB cap, so they opt out of this parser and use a dedicated higher-limit
// JSON parser mounted on their own route (see routes/opd-symptom-photos.ts).
const SYMPTOM_PHOTO_UPLOAD_RE = /^\/api\/opd\/visits\/\d+\/symptom-photos\/?$/;
const globalJsonParser = express.json({
  limit: "1mb",
  verify: (req, _res, buf) => {
    (req as unknown as { rawBody?: Buffer }).rawBody = Buffer.from(buf);
  },
});
app.use((req, res, next) => {
  if (req.method === "POST" && SYMPTOM_PHOTO_UPLOAD_RE.test(req.path)) {
    return next();
  }
  return globalJsonParser(req, res, next);
});
// Same raw-body capture for form-encoded payloads. Required so the PayU
// webhook receiver can verify SHA-512 reverse hashes — PayU posts
// `application/x-www-form-urlencoded` by default, which Express would
// otherwise consume into req.body without preserving the byte sequence the
// hash was computed over. Guard against double-write so a future upstream
// parser can't quietly clobber the JSON branch's snapshot.
app.use(
  express.urlencoded({
    extended: true,
    limit: "1mb",
    verify: (req, _res, buf) => {
      const r = req as unknown as { rawBody?: Buffer };
      if (!r.rawBody) r.rawBody = Buffer.from(buf);
    },
  }),
);

app.use(recordResponseOutcomes());

app.use("/api", globalApiLimiter, rejectDuplicateQueryParams(), router);

// Convert query-param coercion errors (qInt/qStr seeing array values) to 400.
const queryParamErrorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof InvalidQueryParamError) {
    return res.status(400).json({ error: err.message });
  }
  return next(err);
};
app.use(queryParamErrorHandler);

export default app;
