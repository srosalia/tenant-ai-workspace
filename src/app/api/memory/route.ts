import { NextResponse } from "next/server";
import { z } from "zod";
import { handleApiError, resolveActorContext } from "@/lib/context";
import { ValidationError } from "@/lib/errors";
import { getWorkspaceStore } from "@/lib/store";

const createMemorySchema = z.object({
  category: z.enum([
    "brand_voice",
    "operations",
    "pricing",
    "policy",
    "general",
  ]),
  content: z.string().trim().min(3, "Memory fact must be at least 3 characters.").max(600),
});

export async function GET(request: Request) {
  try {
    const actor = resolveActorContext(request);
    const store = getWorkspaceStore();
    const url = new URL(request.url);
    const requestedTenantId = url.searchParams.get("tenantId") || undefined;

    const facts = await store.listMemoryFacts(actor, requestedTenantId);
    return NextResponse.json({
      tenantId: actor.tenantId,
      facts,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const actor = resolveActorContext(request);
    const store = getWorkspaceStore();
    const body: unknown = await request.json();
    const parsed = createMemorySchema.safeParse(body);

    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues[0]?.message || "Invalid memory payload."
      );
    }

    const fact = await store.createMemoryFact(actor, {
      category: parsed.data.category,
      content: parsed.data.content,
      source: "manual",
    });

    return NextResponse.json({ fact }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
