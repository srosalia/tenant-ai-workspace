import { NextResponse } from "next/server";
import { getActiveBillingMode } from "@/lib/billing";
import { handleApiError, resolveActorContext } from "@/lib/context";
import {
  CREDIT_COST_PER_MESSAGE,
  PRO_PLAN_CREDIT_LIMIT,
  PRO_PLAN_PRICE_CENTS,
} from "@/lib/seed";
import { getWorkspaceStore } from "@/lib/store";

export async function GET(request: Request) {
  try {
    const actor = resolveActorContext(request);
    const store = getWorkspaceStore();

    const [tenant, usageLedger, billingEvents] = await Promise.all([
      store.getTenant(actor),
      store.listUsageLedger(actor),
      store.listBillingEvents(actor),
    ]);

    return NextResponse.json({
      tenant,
      usageLedger,
      billingEvents,
      billingMode: getActiveBillingMode(),
      pricing: {
        proPriceUsd: PRO_PLAN_PRICE_CENTS / 100,
        proCredits: PRO_PLAN_CREDIT_LIMIT,
        creditCostPerMessage: CREDIT_COST_PER_MESSAGE,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
