"use client";

import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { io as ClientIO, Socket } from "socket.io-client";

type SocketContextType = {
  socket: Socket | null;
  isConnected: boolean;
};

const SocketContext = createContext<SocketContextType>({
  socket: null,
  isConnected: false,
});

export const useSocket = () => {
  return useContext(SocketContext);
};

/**
 * Normalizes the optional NEXT_PUBLIC_SOCKET_URL value.
 *
 * - Empty value => connect to the current origin (custom server.ts deployment).
 * - HTTP value on an HTTPS page => upgrade to HTTPS, otherwise iOS Safari
 *   blocks it as mixed content.
 */
function resolveSocketUrl(rawUrl?: string): string {
  const value = rawUrl?.trim();

  if (!value) {
    return window.location.origin;
  }

  try {
    const parsed = new URL(value);

    if (window.location.protocol === "https:") {
      if (parsed.protocol === "http:") {
        parsed.protocol = "https:";
      } else if (parsed.protocol === "ws:") {
        parsed.protocol = "wss:";
      }
    }

    // Socket.IO always uses the /socket.io path, so only the origin matters.
    return parsed.origin;
  } catch {
    let end = value.length;
    while (end > 0 && value[end - 1] === "/") {
      end -= 1;
    }
    return value.slice(0, end);
  }
}

export const SocketProvider = ({
  children,
  restaurantId,
  role,
}: {
  children: React.ReactNode;
  restaurantId?: string;
  role?: string;
}) => {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [isConnected, setIsConnected] = useState(false);

  // Keep the latest room values available inside the connect handler.
  const roomRef = useRef({ restaurantId, role });

  useEffect(() => {
    roomRef.current = { restaurantId, role };
  }, [restaurantId, role]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const targetUrl = resolveSocketUrl(process.env.NEXT_PUBLIC_SOCKET_URL);

    const socketInstance = ClientIO(targetUrl, {
      autoConnect: true,
      path: "/socket.io",
      withCredentials: true,
      reconnection: true,
      // Keep trying forever. iOS Safari suspends tabs and mobile networks
      // drop connections often, so giving up after 3 attempts is too early.
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      randomizationFactor: 0.5,
      timeout: 20000,
      // Polling first is the most compatible order for iOS Safari and
      // restrictive reverse proxies. Socket.IO upgrades to WebSocket after.
      transports: ["polling", "websocket"],
      tryAllTransports: true,
      upgrade: true,
      rememberUpgrade: false,
    });

    const joinRooms = () => {
      const current = roomRef.current;

      if (current.role === "SUPER_ADMIN") {
        socketInstance.emit("join_super_admin");
      }

      if (current.restaurantId) {
        socketInstance.emit("join_restaurant", current.restaurantId);
      }
    };

    let authRejected = false;

    const handleConnect = () => {
      authRejected = false;
      setSocket(socketInstance);
      setIsConnected(true);
      joinRooms();
    };

    const handleDisconnect = () => {
      setIsConnected(false);
    };

    const handleConnectError = (error: Error) => {
      setIsConnected(false);

      if (
        error.message === "Unauthorized" ||
        error.message === "Server auth misconfigured"
      ) {
        authRejected = true;
        socketInstance.disconnect();
      }

      if (process.env.NODE_ENV !== "production") {
        console.warn("[socket] connection error:", error.message);
      }
    };

    // iOS Safari pauses timers/websockets when the app goes to the background.
    // Reconnect as soon as the page is visible or the phone is back online.
    const reconnectIfNeeded = () => {
      if (authRejected) return;
      if (document.visibilityState === "visible" && !socketInstance.connected) {
        socketInstance.connect();
      }
    };

    socketInstance.on("connect", handleConnect);
    socketInstance.on("disconnect", handleDisconnect);
    socketInstance.on("connect_error", handleConnectError);

    window.addEventListener("online", reconnectIfNeeded);
    window.addEventListener("focus", reconnectIfNeeded);
    window.addEventListener("pageshow", reconnectIfNeeded);
    document.addEventListener("visibilitychange", reconnectIfNeeded);

    // The connection might already be open before the listeners are attached.
    if (socketInstance.connected) {
      handleConnect();
    }

    setSocket(socketInstance);

    return () => {
      window.removeEventListener("online", reconnectIfNeeded);
      window.removeEventListener("focus", reconnectIfNeeded);
      window.removeEventListener("pageshow", reconnectIfNeeded);
      document.removeEventListener("visibilitychange", reconnectIfNeeded);

      socketInstance.removeAllListeners();
      socketInstance.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!socket || !isConnected) return;

    if (role === "SUPER_ADMIN") {
      socket.emit("join_super_admin");
    }

    if (restaurantId) {
      socket.emit("join_restaurant", restaurantId);
    }
  }, [socket, isConnected, restaurantId, role]);

  const value = useMemo(
    () => ({ socket, isConnected }),
    [socket, isConnected]
  );

  return (
    <SocketContext.Provider value={value}>
      {children}
    </SocketContext.Provider>
  );
};
