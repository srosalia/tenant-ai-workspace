import { NextResponse } from "next/server";
import { handleApiError, workspace } from "@/lib/context";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { actor, store } = await workspace(request);
    const { id } = await context.params;

    const result = await store.deleteMemoryFact(actor, id);
    return NextResponse.json(result);
  } catch (error) {
    return handleApiError(error);
  }
}
