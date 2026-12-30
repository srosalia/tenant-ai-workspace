import { NextResponse } from "next/server";
import {
  getRuntimeModes,
  handleApiError,
  workspace,
} from "@/lib/context";
import { CREDIT_COST_PER_MESSAGE } from "@/lib/seed";

export async function GET(request: Request) {
  try {
    const { actor, store } = await workspace(request);

    const [tenants, activeTenant, memories, threads] = await Promise.all([
      store.listVisibleTenants(),
      store.getTenant(actor),
      store.listMemoryFacts(actor),
      store.listThreads(actor),
    ]);

    return NextResponse.json({
      actor,
      activeTenant,
      tenants,
      counts: {
        memoryFacts: memories.length,
        chatThreads: threads.length,
      },
      creditCostPerMessage: CREDIT_COST_PER_MESSAGE,
      modes: getRuntimeModes(store),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
