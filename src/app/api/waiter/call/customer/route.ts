import { NextResponse } from "next/server";
import { UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { emitAppSocketEvent } from "@/lib/socket-server";

/**
 * Public endpoint used by the customer order tracker ("Call Waiter" bell).
 *
 * The customer is not logged in, so we trust the order id (a cuid) or an
 * explicit restaurant + table pair. The call is stored once per table and
 * broadcast to every waiter/admin of that restaurant in real time.
 */

interface CustomerCallBody {
  orderId?: string;
  restaurantId?: string;
  tableId?: string;
  tableNumber?: string;
  reason?: string;
}

interface WaiterCallRow {
  id: string;
  restaurantId: string;
  waiterId: string;
  callerName: string | null;
  message: string | null;
  status: "PENDING" | "ACKNOWLEDGED" | "DISMISSED";
  createdAt: Date;
}

const CUSTOMER_CALLER_PREFIX = "Customer";
const DUPLICATE_WINDOW_MS = 2 * 60 * 1000;

function buildCustomerCallPayload(
  call: WaiterCallRow,
  waiterName: string,
  extras: {
    restaurantName: string;
    tableId?: string;
    tableNumber?: string;
    reason?: string;
  }
) {
  return {
    id: call.id,
    waiterId: call.waiterId,
    waiterName,
    callerName: call.callerName || "Customer",
    message: call.message || "",
    timestamp: call.createdAt.toISOString(),
    status: call.status,
    restaurantId: call.restaurantId,
    restaurantName: extras.restaurantName,
    tableId: extras.tableId,
    tableNumber: extras.tableNumber,
    reason: extras.reason,
    source: "CUSTOMER" as const,
    // Tells every waiter app to ring, not just the assigned waiter.
    forAllWaiters: true,
  };
}

function extractReason(message: string | null | undefined): string | undefined {
  if (!message) return undefined;
  const marker = message.indexOf(": ");
  if (marker === -1) return undefined;
  return message.slice(marker + 2).trim() || undefined;
}

type CallContextResult =
  | {
      ok: true;
      restaurantId: string;
      tableId?: string;
      tableNumber?: string;
      restaurantName: string;
    }
  | { ok: false; response: NextResponse };

async function resolveCallContext(body: CustomerCallBody): Promise<CallContextResult> {
  let restaurantId = body.restaurantId?.trim() || undefined;
  let tableId = body.tableId?.trim() || undefined;
  let tableNumber = body.tableNumber?.trim() || undefined;
  let restaurantName = "";

  if (body.orderId) {
    const order = await prisma.order.findUnique({
      where: { id: body.orderId },
      select: {
        restaurantId: true,
        tableId: true,
        table: { select: { tableNumber: true } },
        restaurant: { select: { name: true } },
      },
    });

    if (!order) {
      return { ok: false, response: NextResponse.json({ error: "Order not found." }, { status: 404 }) };
    }

    restaurantId = order.restaurantId;
    tableId = order.tableId || undefined;
    tableNumber = order.table?.tableNumber || tableNumber;
    restaurantName = order.restaurant?.name || restaurantName;
  }

  if (!tableNumber && tableId) {
    const table = await prisma.restaurantTable.findUnique({
      where: { id: tableId },
      select: { tableNumber: true },
    });
    tableNumber = table?.tableNumber;
  }

  if (!restaurantId) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Could not find the restaurant for this table." },
        { status: 400 }
      ),
    };
  }

  // Only allow calls that are tied to a real order or a specific table.
  // This prevents anonymous callers from ringing a whole restaurant.
  if (!body.orderId && !tableNumber) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Table information is required to call a waiter." },
        { status: 400 }
      ),
    };
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { id: true, name: true, isActive: true },
  });

  if (!restaurant) {
    return { ok: false, response: NextResponse.json({ error: "Restaurant not found." }, { status: 404 }) };
  }

  if (!restaurant.isActive) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This restaurant is currently unavailable." },
        { status: 409 }
      ),
    };
  }

  return {
    ok: true,
    restaurantId,
    tableId,
    tableNumber,
    restaurantName: restaurantName || restaurant.name,
  };
}

async function findActiveAssignee(restaurantId: string) {
  const waiter = await prisma.user.findFirst({
    where: {
      restaurantId,
      role: UserRole.WAITER,
      isActive: true,
    },
    select: { id: true, name: true },
    orderBy: { updatedAt: "desc" },
  });

  if (waiter) return waiter;

  return prisma.user.findFirst({
    where: {
      restaurantId,
      isActive: true,
      role: { in: [UserRole.MANAGER, UserRole.OWNER] },
    },
    select: { id: true, name: true },
    orderBy: { updatedAt: "desc" },
  });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as CustomerCallBody;
    const context = await resolveCallContext(body);
    if (!context.ok) {
      return context.response;
    }

    const { restaurantId, tableId, tableNumber, restaurantName } = context;
    const tableLabel = tableNumber ? `Table ${tableNumber}` : "your table";
    const customerCallerName = `${CUSTOMER_CALLER_PREFIX} (${tableLabel})`;
    const reason = body.reason?.trim() || undefined;
    const alertMessage = reason
      ? `Customer at ${tableLabel} needs assistance: ${reason}`
      : `Customer at ${tableLabel} is calling for service. Please visit the table.`;

    // If the same table already called in the last 2 minutes, re-use that call
    // instead of creating duplicates on every tap.
    const existingCall = await prisma.waiterCall.findFirst({
      where: {
        restaurantId,
        status: "PENDING",
        callerName: customerCallerName,
        createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
      },
      include: { waiter: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
    });

    if (existingCall) {
      const callData = buildCustomerCallPayload(existingCall, existingCall.waiter?.name || "Waiter", {
        restaurantName,
        tableId,
        tableNumber,
        reason: reason || extractReason(existingCall.message),
      });

      emitAppSocketEvent("waiter:call", callData, restaurantId);

      return NextResponse.json({ success: true, callData, duplicate: true });
    }

    // Pick an active waiter of the restaurant. If no waiter is online, fall
    // back to an owner/manager so the alert is still delivered.
    const assignee = await findActiveAssignee(restaurantId);

    if (!assignee) {
      return NextResponse.json(
        { error: "No active staff is available right now. Please ask at the counter." },
        { status: 409 }
      );
    }

    const dbCall = await prisma.waiterCall.create({
      data: {
        restaurantId,
        waiterId: assignee.id,
        callerName: customerCallerName,
        message: alertMessage,
        status: "PENDING",
      },
    });

    const callData = buildCustomerCallPayload(dbCall, assignee.name, {
      restaurantName,
      tableId,
      tableNumber,
      reason,
    });

    emitAppSocketEvent("waiter:call", callData, restaurantId);

    return NextResponse.json({ success: true, callData });
  } catch (error) {
    console.error("Failed to dispatch customer waiter call:", error);
    return NextResponse.json(
      { error: "Could not reach the staff. Please try again." },
      { status: 500 }
    );
  }
}
