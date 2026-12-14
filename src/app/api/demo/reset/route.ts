import { NextResponse } from "next/server";
import { handleApiError } from "@/lib/context";
import { getWorkspaceStore } from "@/lib/store";

export async function POST() {
  try {
    const store = getWorkspaceStore();
    await store.reset();
    return NextResponse.json({
      reset: true,
      message: "Demo workspace reset to seeded tenants, memory facts, and quotas.",
    });
  } catch (error) {
    return handleApiError(error);
  }
}
