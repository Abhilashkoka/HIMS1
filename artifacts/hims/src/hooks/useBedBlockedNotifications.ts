import { useEffect, useRef } from "react";
import { io, type Socket } from "socket.io-client";
import { useAuth } from "@/contexts/AuthContext";

const API = import.meta.env.VITE_API_URL || "";

export interface BedBlockedEvent {
  bedBlockingRequestId: number;
  bedId: number | null;
  patientId: number | null;
  branchId: number | null;
  bedNumber: string | null;
  wardName: string | null;
  patientName: string | null;
  timestamp?: string;
}

/**
 * Subscribes to realtime `bed_blocked` events for the logged-in user's
 * branch. The API auto-joins each authenticated socket to its
 * `branch_<id>` room, so nothing extra needs to be emitted from the
 * client — we just connect and listen. Fired when an online bed-blocking
 * advance is confirmed by the gateway webhook (task-1014), letting the
 * IPD bed board react and highlight the newly reserved bed live.
 *
 * A dedicated lightweight connection is used (separate from the dashboard
 * widget socket in `useSocketWidget`) so listening does not depend on any
 * widget being mounted.
 */
export function useBedBlockedNotifications(
  onEvent: (event: BedBlockedEvent) => void,
): void {
  const { accessToken } = useAuth();
  const cbRef = useRef(onEvent);
  cbRef.current = onEvent;

  useEffect(() => {
    if (!accessToken) return;

    const socket: Socket = io(API || window.location.origin, {
      auth: { token: accessToken },
      path: "/api/dashboards/ws",
      transports: ["websocket", "polling"],
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
    });

    const handler = (payload: BedBlockedEvent) => {
      cbRef.current(payload);
    };
    socket.on("bed_blocked", handler);

    return () => {
      socket.off("bed_blocked", handler);
      socket.disconnect();
    };
  }, [accessToken]);
}

export default useBedBlockedNotifications;
