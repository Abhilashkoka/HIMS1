import { Server, Socket } from "socket.io";
import type { Server as HttpServer } from "http";
import { verifyToken, type AuthPayload } from "../middleware/auth";
import { queryEngine, widgetCache } from "../routes/dashboard-mgmt";
import emitter from "./realtimeEmitter";
import { SOCKET_WIDGETS, SOCKET_PUSH_INTERVAL } from "./realtimeTierMap";
import { attachVcSignaller, startVcReconnectJanitor } from "./vcSocket";

let io: Server | null = null;

interface AuthSocket extends Socket {
  user?: AuthPayload;
  subscribedWidgets?: Set<string>;
}

const fetchWidgetData = async (widgetKey: string, filters: Record<string, any>) => {
  const cached = widgetCache.get(widgetKey, filters);
  if (cached) return cached;
  const fn = queryEngine[widgetKey];
  if (!fn) return null;
  try {
    const data = await fn(filters);
    widgetCache.set(widgetKey, filters, data);
    return data;
  } catch (e: any) {
    console.error(`[Socket] fetch error [${widgetKey}]:`, e.message);
    return null;
  }
};

const sendInitialData = async (socket: AuthSocket, widgetKeys: string[]) => {
  const user = socket.user;
  await Promise.all(
    widgetKeys.map(async (widgetKey) => {
      const data = await fetchWidgetData(widgetKey, {
        user_id: user?.userId,
        branch_id: user?.branchId,
      });
      socket.emit("widget_update", { widget_key: widgetKey, data, source: "initial_load" });
    })
  );
};

export const initSocketServer = (httpServer: HttpServer) => {
  io = new Server(httpServer, {
    cors: { origin: "*", methods: ["GET", "POST"], credentials: true },
    transports: ["websocket", "polling"],
    pingTimeout: 60000,
    pingInterval: 25000,
    path: "/api/dashboards/ws",
  });

  io.use((socket: AuthSocket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) return next(new Error("Authentication required"));
    try {
      const user = verifyToken(token as string);
      socket.user = user;
      next();
    } catch {
      next(new Error("Invalid token"));
    }
  });

  io.on("connection", (rawSocket) => {
    const socket = rawSocket as AuthSocket;
    const user = socket.user;
    console.log(`[Dashboard WS] connected: user ${user?.userId}`);

    socket.join(`user_${user?.userId || 0}`);
    if (user?.branchId) {
      socket.join(`branch_${user.branchId}`);
    }

    socket.on("subscribe_widgets", (data: { widget_keys?: string[] }) => {
      const validKeys = (data.widget_keys || []).filter((k) => SOCKET_WIDGETS.has(k));
      if (!socket.subscribedWidgets) socket.subscribedWidgets = new Set();
      const newKeys: string[] = [];
      validKeys.forEach((k) => {
        if (!socket.subscribedWidgets!.has(k)) {
          socket.subscribedWidgets!.add(k);
          newKeys.push(k);
        }
      });
      if (newKeys.length > 0) sendInitialData(socket, newKeys);
    });

    socket.on("unsubscribe_widgets", (data: { widget_keys?: string[] }) => {
      (data.widget_keys || []).forEach((k) => socket.subscribedWidgets?.delete(k));
    });

    socket.on("refresh_widget", async (data: { widget_key: string }) => {
      if (!SOCKET_WIDGETS.has(data.widget_key)) return;
      widgetCache.invalidate(data.widget_key);
      const freshData = await fetchWidgetData(data.widget_key, {
        user_id: user?.userId,
        branch_id: user?.branchId,
      });
      socket.emit("widget_update", {
        widget_key: data.widget_key,
        data: freshData,
        source: "manual_refresh",
      });
    });

    socket.on("ping_dashboard", () => {
      socket.emit("pong_dashboard", { server_time: new Date().toISOString() });
    });

    socket.on("disconnect", (reason) => {
      console.log(`[Dashboard WS] disconnected: ${user?.userId} reason: ${reason}`);
    });
  });

  SOCKET_WIDGETS.forEach((widgetKey) => {
    const interval = SOCKET_PUSH_INTERVAL[widgetKey] || 15000;

    setInterval(async () => {
      if (!io) return;
      const allSockets = await io.fetchSockets();
      const subscribers = allSockets.filter((s: any) => s.subscribedWidgets?.has(widgetKey));
      if (subscribers.length === 0) return;

      const data = await fetchWidgetData(widgetKey, {});
      subscribers.forEach((s: any) => {
        s.emit("widget_update", {
          widget_key: widgetKey,
          data,
          source: "server_push",
          timestamp: new Date().toISOString(),
        });
      });
    }, interval);
  });

  const broadcastToSubscribers = async (widgetKey: string, extra: Record<string, any> = {}) => {
    if (!io) return;
    const allSockets = await io.fetchSockets();
    const data = await fetchWidgetData(widgetKey, {});
    allSockets.forEach((s: any) => {
      if (s.subscribedWidgets?.has(widgetKey)) {
        s.emit("widget_update", { widget_key: widgetKey, data, source: "event_trigger", ...extra });
      }
    });
  };

  emitter.on("mews_updated", async (payload: any) => {
    if (payload.level !== "critical" && payload.level !== "high") return;
    broadcastToSubscribers("ipd_mews_alerts", { urgency: payload.level });
  });

  emitter.on("lab_result_created", async (payload: any) => {
    if (!payload.is_critical) return;
    broadcastToSubscribers("lab_critical_values_today", { urgency: "critical" });
  });

  emitter.on("opd_visit_created", async () => {
    broadcastToSubscribers("opd_waiting_queue");
  });

  // task-1014: when a bed flips to "reserved" because an online advance
  // was confirmed by the gateway webhook, push a `bed_blocked` event to
  // staff in the relevant branch room so the IPD bed board reacts live.
  // Scoped to `branch_<id>` (branch ids are globally unique, so this is
  // tenant-safe); events without a branch are dropped rather than
  // broadcast org-wide.
  emitter.on("bed_blocked_on_payment", (payload: any) => {
    if (!io) return;
    const branchId = payload?.branchId;
    if (branchId == null || !Number.isFinite(Number(branchId))) return;
    io.to(`branch_${Number(branchId)}`).emit("bed_blocked", payload);
  });

  // Task #959: VC live-room signalling is mounted as a NAMESPACE on
  // the dashboards Engine.IO server. Clients connect to namespace
  // `/api/vc/ws` over the existing dashboards path.
  attachVcSignaller(io.of("/api/vc/ws"));
  startVcReconnectJanitor();

  return io;
};

export const getIo = () => io;
