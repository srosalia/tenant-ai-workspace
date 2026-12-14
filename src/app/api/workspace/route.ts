import { NextResponse } from "next/server";
import {
  getRuntimeModes,
  handleApiError,
  resolveActorContext,
} from "@/lib/context";
import { CREDIT_COST_PER_MESSAGE } from "@/lib/seed";
import { getWorkspaceStore } from "@/lib/store";

export async function GET(request: Request) {
  try {
    const actor = resolveActorContext(request);
    const store = getWorkspaceStore();

    const [tenants, activeTenant, memories, threads] = await Promise.all([
      store.listDemoTenants(),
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
      modes: getRuntimeModes(),
    });
  } catch (error) {
    return handleApiError(error);
  }
}
