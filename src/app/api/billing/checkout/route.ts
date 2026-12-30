import { NextResponse } from "next/server";
import { initiateProUpgradeCheckout } from "@/lib/billing";
import { handleApiError, workspace } from "@/lib/context";

export async function POST(request: Request) {
  try {
    const { actor, store } = await workspace(request);
    const origin =
      process.env.NEXT_PUBLIC_APP_URL?.trim() ||
      new URL(request.url).origin;

    const session = await initiateProUpgradeCheckout({
      actor,
      store,
      origin,
    });

    return NextResponse.json({ session });
  } catch (error) {
    return handleApiError(error);
  }
}
