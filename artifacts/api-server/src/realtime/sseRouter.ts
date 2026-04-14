import { Router, Request, Response } from "express";
import { verifyToken } from "../middleware/auth";
import { queryEngine, widgetCache } from "../routes/dashboard-mgmt";
import emitter from "./realtimeEmitter";
import { SSE_CHANNEL_MAP } from "./realtimeTierMap";

const router = Router();

router.get("/widgets", (req: Request, res: Response) => {
  const token =
    (req.query.token as string) || req.headers.authorization?.replace("Bearer ", "");
  if (!token) {
    res.status(401).json({ error: "Auth required" });
    return;
  }

  let user: any;
  try {
    user = verifyToken(token);
  } catch {
    res.status(401).json({ error: "Invalid token" });
    return;
  }

  const requestedKeys = ((req.query.keys as string) || "").split(",").filter(Boolean);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.flushHeaders();

  const sendEvent = (eventName: string, data: any) => {
    if (res.writableEnded) return;
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  const sendInitial = async () => {
    await Promise.all(
      requestedKeys.map(async (widgetKey) => {
        const fn = queryEngine[widgetKey];
        if (!fn) return;
        try {
          const data = await fn({ user_id: user.userId, branch_id: user.branchId });
          sendEvent("widget_data", { widget_key: widgetKey, data, source: "initial" });
        } catch {}
      })
    );
  };
  sendInitial();

  const heartbeat = setInterval(() => {
    if (res.writableEnded) {
      clearInterval(heartbeat);
      return;
    }
    res.write(`: heartbeat ${Date.now()}\n\n`);
  }, 30000);

  const listeners: Record<string, Array<(payload: any) => void>> = {};

  requestedKeys.forEach((widgetKey) => {
    const channel = SSE_CHANNEL_MAP[widgetKey];
    if (!channel) return;
    if (!listeners[channel]) listeners[channel] = [];

    const handler = async (payload: any) => {
      if (res.writableEnded) return;
      widgetCache.invalidate(widgetKey);
      const fn = queryEngine[widgetKey];
      if (!fn) return;
      try {
        const data = await fn({ user_id: user.userId, branch_id: user.branchId });
        sendEvent("widget_data", {
          widget_key: widgetKey,
          data,
          source: "change_push",
          trigger: channel,
          timestamp: payload.timestamp,
        });
      } catch {}
    };

    listeners[channel].push(handler);
    emitter.on(channel, handler);
  });

  req.on("close", () => {
    clearInterval(heartbeat);
    Object.entries(listeners).forEach(([channel, handlers]) => {
      handlers.forEach((h) => emitter.off(channel, h));
    });
    if (!res.writableEnded) res.end();
  });
});

export default router;
