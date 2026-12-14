import { NextResponse } from "next/server";
import { handleApiError, resolveActorContext } from "@/lib/context";
import { getWorkspaceStore } from "@/lib/store";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const actor = resolveActorContext(request);
    const store = getWorkspaceStore();
    const { id } = await context.params;

    const result = await store.deleteMemoryFact(actor, id);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
