import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiError, resolveActorContext } from "@/lib/context";
import { ValidationError } from "@/lib/errors";
import { getWorkspaceStore } from "@/lib/store";

const probeSchema = z.object({
  targetTenantId: z.string().trim().min(1),
});

export async function POST(request: Request) {
  try {
    const actor = resolveActorContext(request);
    const store = getWorkspaceStore();
    const body: unknown = await request.json();
    const parsed = probeSchema.safeParse(body);

    if (!parsed.success) {
      throw new ValidationError("targetTenantId is required.");
    }

    const probe = await store.runCrossTenantIsolationProbe(
      actor,
      parsed.data.targetTenantId
    );

    return NextResponse.json(
      { probe },
      { status: probe.blocked ? 403 : 200 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
