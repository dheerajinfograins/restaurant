"use client";

import React, { useEffect, useState, useRef, useCallback } from "react";
import { useSocket } from "@/components/providers/socket-provider";
import { useWaiterUser } from "@/components/providers/waiter-user-provider";
import { AdminCallAlertModal, AdminCallData } from "./AdminCallAlertModal";
import toast from "react-hot-toast";

export function WaiterAlertListener() {
  const { socket } = useSocket();
  const { currentUser } = useWaiterUser();
  const [adminCall, setAdminCall] = useState<AdminCallData | null>(null);
  const lastCallIdRef = useRef<string | null>(null);
  const lastCallTimeRef = useRef<number>(0);
  const dismissedCallIdsRef = useRef<Set<string>>(new Set());

  // 1. Live real-time socket events
  useEffect(() => {
    if (!socket) return;

    const handleAdminCall = (data: AdminCallData) => {
      if (data.id && dismissedCallIdsRef.current.has(data.id)) return;

      // Customer "Call Waiter" bells are broadcast to every waiter. Admin
      // calls are targeted at one waiter only.
      const isForMe =
        Boolean(data.forAllWaiters) ||
        !data.waiterId ||
        !currentUser?.id ||
        data.waiterId === currentUser.id;

      if (!isForMe) return;

      const now = Date.now();
      if (data.id && data.id === lastCallIdRef.current) return;
      if (now - lastCallTimeRef.current < 4000 && data.waiterId === currentUser?.id) {
        return;
      }

      lastCallIdRef.current = data.id || null;
      lastCallTimeRef.current = now;
      setAdminCall(data);
    };

    const handleStaffStatusChanged = (data: { userId: string; isActive: boolean }) => {
      if (currentUser?.id && data.userId === currentUser.id && !data.isActive) {
        toast.error(
          "Your staff account has been deactivated by administrator. Redirecting to login...",
          {
            id: "staff-deactivated-listener",
            duration: 4000,
          }
        );
        setTimeout(() => {
          window.location.href = "/login";
        }, 1200);
      }
    };

    const handleCallAcknowledged = (data: { callId?: string; id?: string }) => {
      const ackedCallId = data.callId || data.id;
      if (!ackedCallId) return;

      dismissedCallIdsRef.current.add(ackedCallId);
      setAdminCall((prev) => (prev?.id === ackedCallId ? null : prev));
    };

    socket.on("waiter:call", handleAdminCall);
    socket.on("waiter:call:acknowledged", handleCallAcknowledged);
    socket.on("staff:status_changed", handleStaffStatusChanged);

    return () => {
      socket.off("waiter:call", handleAdminCall);
      socket.off("waiter:call:acknowledged", handleCallAcknowledged);
      socket.off("staff:status_changed", handleStaffStatusChanged);
    };
  }, [socket, currentUser?.id]);

  // 2. High-reliability polling (every 2s) as a fallback when sockets are
  // blocked (Vercel, restrictive proxies, iOS backgrounding).
  useEffect(() => {
    let isCancelled = false;

    const checkActiveCalls = async () => {
      try {
        const params = new URLSearchParams({
          activeOnly: "true",
          t: String(Date.now()),
        });

        if (currentUser?.id) params.set("waiterId", currentUser.id);
        if (currentUser?.restaurantId) params.set("restaurantId", currentUser.restaurantId);

        const res = await fetch(`/api/waiter/call?${params.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) return;

        const json = await res.json();
        if (isCancelled) return;

        const incomingCall: AdminCallData | null =
          json?.activeCall ||
          (Array.isArray(json?.calls) && json.calls.length > 0 ? json.calls[0] : null);

        if (!incomingCall?.id) {
          // The call was acknowledged/dismissed elsewhere. Close the modal,
          // but only after a short grace period to avoid flicker.
          setAdminCall((prev) => {
            if (!prev) return prev;
            if (Date.now() - lastCallTimeRef.current < 3000) return prev;
            return null;
          });
          return;
        }

        if (dismissedCallIdsRef.current.has(incomingCall.id)) return;

        setAdminCall((prev) => {
          if (prev?.id === incomingCall.id) return prev;
          lastCallIdRef.current = incomingCall.id;
          lastCallTimeRef.current = Date.now();
          return incomingCall;
        });
      } catch {
        // Silently catch network errors during offline / navigation
      }
    };

    void checkActiveCalls();

    const interval = setInterval(() => {
      void checkActiveCalls();
    }, 2000);

    return () => {
      isCancelled = true;
      clearInterval(interval);
    };
  }, [currentUser?.id, currentUser?.restaurantId]);

  const handleDismiss = useCallback(async () => {
    if (adminCall) {
      if (adminCall.id) {
        dismissedCallIdsRef.current.add(adminCall.id);
      }

      const isCustomerCall =
        adminCall.source === "CUSTOMER" ||
        (adminCall.callerName || "").startsWith("Customer");

      // Customer bells are broadcast to every waiter; dismissing locally must
      // not cancel the request on the server for other waiters.
      if (!isCustomerCall) {
        try {
          await fetch("/api/waiter/call/dismiss", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              callId: adminCall.id,
              waiterId: currentUser?.id || adminCall.waiterId,
            }),
          });
        } catch {
          // ignore
        }
      }
    }
    setAdminCall(null);
  }, [adminCall, currentUser]);

  const handleAcknowledge = useCallback(() => {
    if (adminCall?.id) {
      dismissedCallIdsRef.current.add(adminCall.id);
    }
    setAdminCall(null);
  }, [adminCall]);

  return (
    <AdminCallAlertModal
      callData={adminCall}
      onDismiss={handleDismiss}
      onAcknowledgeSuccess={handleAcknowledge}
      ackWaiterId={currentUser?.id}
      ackWaiterName={currentUser?.name}
    />
  );
}
