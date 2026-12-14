import { NextResponse } from "next/server";
import { processStripeWebhook } from "@/lib/billing";
import { handleApiError } from "@/lib/context";
import { getWorkspaceStore } from "@/lib/store";

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const signatureHeader = request.headers.get("stripe-signature");
    const store = getWorkspaceStore();

    const result = await processStripeWebhook({
      rawBody,
      signatureHeader,
      store,
    });

    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
