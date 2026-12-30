import { NextResponse } from "next/server";
import { requireDemo, handleApiError } from "@/lib/context";
import { getWorkspaceStore } from "@/lib/store";

export async function POST() {
  try {
    requireDemo();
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
