import { chatSecret } from "@/lib/supabase";
import { NextResponse } from "next/server";
import { z } from "zod";
import { runTenantAiCompletion } from "@/lib/ai";
import { handleApiError, workspace } from "@/lib/context";
import { ValidationError, NotFoundError } from "@/lib/errors";
import { CREDIT_COST_PER_MESSAGE } from "@/lib/seed";

const chatRequestSchema = z.object({
  prompt: z.string().trim().min(2, "Enter a prompt to send.").max(2000),
  threadId: z.string().trim().optional(),
});

export async function GET(request: Request) {
  try {
    const { actor, store } = await workspace(request);

    const thread = await store.ensureDefaultThread(actor);
    const [messages, memories, tenant] = await Promise.all([
      store.getThreadMessages(actor, thread.id),
      store.listMemoryFacts(actor),
      store.getTenant(actor),
    ]);

    return NextResponse.json({
      thread,
      messages,
      memories,
      tenant,
      creditCostPerMessage: CREDIT_COST_PER_MESSAGE,
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: Request) {
  try {
    const { actor, store } = await workspace(request);
    const body: unknown = await request.json();
    const parsed = chatRequestSchema.safeParse(body);

    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues[0]?.message || "Invalid chat request."
      );
    }

    if (store.mode === "supabase") chatSecret();
    // 1. Enforce metered credit quota BEFORE invoking any AI provider.
    const tenant = await store.assertCreditQuota(
      actor,
      CREDIT_COST_PER_MESSAGE
    );

    const thread = parsed.data.threadId
      ? { id: parsed.data.threadId }
      : await store.ensureDefaultThread(actor);

    if (parsed.data.threadId) {
      // Authorize the supplied thread before loading memory or invoking a provider.
      const threads = await store.listThreads(actor);
      if (!threads.some(row => row.id === thread.id)) {
        throw new NotFoundError("ChatThread", thread.id);
      }
    }

    // 2. Load strictly tenant-scoped persistent memory facts.
    const memories = await store.listMemoryFacts(actor);

    // 3. Execute AI completion (Anthropic, OpenAI, or deterministic Demo AI).
    const aiResult = await runTenantAiCompletion({
      tenant,
      prompt: parsed.data.prompt,
      memories,
    });

    // 4. Persist messages, extracted memories, and credit deduction atomically.
    const saved = await store.appendChatExchange(actor, {
      threadId: thread.id,
      userPrompt: parsed.data.prompt,
      assistantReply: aiResult.reply,
      provider: aiResult.provider,
      appliedMemoryIds: aiResult.appliedMemoryIds,
      extractedMemories: aiResult.extractedMemories,
      creditsCharged: CREDIT_COST_PER_MESSAGE,
    });

    return NextResponse.json(
      {
        threadId: thread.id,
        userMessage: saved.userMessage,
        assistantMessage: saved.assistantMessage,
        extractedFacts: saved.extractedFacts,
        appliedMemoryIds: aiResult.appliedMemoryIds,
        creditsCharged: CREDIT_COST_PER_MESSAGE,
        provider: aiResult.provider,
        tenant: saved.tenant,
        ledgerEntry: saved.ledgerEntry,
      },
      { status: 201 }
    );
  } catch (error) {
    return handleApiError(error);
  }
}
