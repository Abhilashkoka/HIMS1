import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import type { Request } from "express";

export const globalApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests, please slow down." },
});

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = ipKeyGenerator(req.ip ?? "");
    const id = (req.body?.username || req.body?.email || "").toString().toLowerCase().slice(0, 200);
    return `${ip}|${id}`;
  },
  message: { error: "Too many login attempts. Try again in a few minutes." },
});

export const passwordChangeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many password changes. Try again later." },
});
