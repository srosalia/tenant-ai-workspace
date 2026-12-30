import { NextResponse } from "next/server";
import { processStripeWebhook } from "@/lib/billing";
import { handleApiError } from "@/lib/context";
import { demoMode, webhookDatabase } from "@/lib/supabase";
import { getWorkspaceStore, SupabaseWorkspaceStore } from "@/lib/store";

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const signatureHeader = request.headers.get("stripe-signature");
    const store = demoMode() ? getWorkspaceStore() : new SupabaseWorkspaceStore(webhookDatabase());

    const result = await processStripeWebhook({
      rawBody,
      signatureHeader,
      store,
    });

    return NextResponse.json(store.mode === "demo_local" ? result : { status: result.status });
  } catch (error) {
    return handleApiError(error);
  }
}
