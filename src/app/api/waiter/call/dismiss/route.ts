import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getOptionalPayload } from "@/lib/permissions";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { callId, waiterId } = body;

    if (!waiterId && !callId) {
      return NextResponse.json(
        { error: "callId or waiterId is required" },
        { status: 400 }
      );
    }

    if (callId) {
      const call = await prisma.waiterCall.findUnique({
        where: { id: callId },
        select: { id: true, restaurantId: true },
      });

      if (call && waiterId) {
        const payload = await getOptionalPayload();
        const waiter = await prisma.user.findUnique({
          where: { id: waiterId },
          select: { restaurantId: true },
        });
        const waiterRestaurantId = waiter?.restaurantId || payload?.restaurantId || null;

        if (waiterRestaurantId && waiterRestaurantId !== call.restaurantId) {
          return NextResponse.json(
            { error: "Not allowed to dismiss this call" },
            { status: 403 }
          );
        }
      }

      // Only dismiss calls that are still pending. Never overwrite a call the
      // waiter has already acknowledged ("I'm on my way").
      await prisma.waiterCall.updateMany({
        where: { id: callId, status: "PENDING" },
        data: { status: "DISMISSED" },
      });
    } else if (waiterId) {
      await prisma.waiterCall.updateMany({
        where: {
          waiterId,
          status: "PENDING",
          createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
        },
        data: { status: "DISMISSED" },
      });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Failed to dismiss waiter call:", error);
    return NextResponse.json(
      { error: "Internal server error dismissing waiter call" },
      { status: 500 }
    );
  }
}
