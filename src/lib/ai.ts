import type {
  AiProviderMode,
  MemoryCategory,
  MemoryFact,
  Tenant,
} from "./types";

export interface ExtractedMemoryCandidate {
  category: MemoryCategory;
  content: string;
}

export interface AiReplyResult {
  reply: string;
  provider: AiProviderMode;
  appliedMemoryIds: string[];
  extractedMemories: ExtractedMemoryCandidate[];
}

export function getActiveAiProvider(): AiProviderMode {
  if (process.env.ANTHROPIC_API_KEY?.trim()) {
    return "anthropic";
  }
  if (process.env.OPENAI_API_KEY?.trim()) {
    return "openai";
  }
  return "demo";
}

function classifyMemoryCategory(text: string): MemoryCategory {
  const lower = text.toLowerCase();
  if (
    /(discount|promo|price|pricing|shipping|coupon|margin|cap|budget|\$|%)/.test(
      lower
    )
  ) {
    return "pricing";
  }
  if (
    /(tone|voice|style|copy|write|audience|headline|jargon|brand)/.test(lower)
  ) {
    return "brand_voice";
  }
  if (
    /(policy|return|refund|sla|compliance|escalation|legal|never|always|must)/.test(
      lower
    )
  ) {
    return "policy";
  }
  if (/(hub|fleet|warehouse|carrier|schedule|ops|delivery|inventory)/.test(lower)) {
    return "operations";
  }
  return "general";
}

/**
 * Extracts explicit memory directives from user messages, such as:
 * "Remember: our Q4 promo cap is 15%" or "Note that we do not ship on Sundays."
 */
export function extractMemoryCandidates(
  prompt: string
): ExtractedMemoryCandidate[] {
  const results: ExtractedMemoryCandidate[] = [];
  const seen = new Set<string>();

  const patterns = [
    /(?:^|[.\n]\s*)(?:remember|save to memory|memorize|store fact)\s*(?:that|:)\s*([^\n]+?)(?:[.!?](?=\s|$)|$)/gi,
    /(?:^|[.\n]\s*)(?:note that|please note|policy update)\s*[:,-]?\s*([^\n]+?)(?:[.!?](?=\s|$)|$)/gi,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null = regex.exec(prompt);
    while (match !== null) {
      const raw = match[1]?.trim().replace(/^["']|["']$/g, "");
      if (raw && raw.length >= 6) {
        const normalized = raw.endsWith(".") ? raw : `${raw}.`;
        const key = normalized.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          results.push({
            category: classifyMemoryCategory(normalized),
            content: normalized,
          });
        }
      }
      match = regex.exec(prompt);
    }
  }

  return results;
}

function selectRelevantMemories(
  prompt: string,
  memories: MemoryFact[]
): MemoryFact[] {
  if (memories.length === 0) return [];
  const tokens = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 3);

  const scored = memories.map((fact) => {
    const haystack = `${fact.category} ${fact.content}`.toLowerCase();
    let score = fact.category === "brand_voice" ? 1 : 0;
    for (const token of tokens) {
      if (haystack.includes(token)) {
        score += 3;
      }
    }
    return { fact, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter((item) => item.score > 0).slice(0, 3);
  if (top.length > 0) {
    return top.map((item) => item.fact);
  }
  return memories.slice(0, 2);
}

function buildSystemPrompt(tenant: Tenant, memories: MemoryFact[]): string {
  const memoryLines =
    memories.length > 0
      ? memories
          .map((m, i) => `${i + 1}. [${m.category}] ${m.content}`)
          .join("\n")
      : "No saved memory facts yet.";

  return [
    `You are the isolated AI marketing and operations assistant for "${tenant.name}" (${tenant.industry}).`,
    "Use ONLY the persistent memory facts below. Never invent facts from other organizations.",
    "Write short, clear, active sentences.",
    "",
    "Tenant Persistent Memory:",
    memoryLines,
  ].join("\n");
}

function generateDeterministicDemoReply(
  tenant: Tenant,
  prompt: string,
  memories: MemoryFact[],
  extracted: ExtractedMemoryCandidate[]
): { reply: string; appliedMemoryIds: string[] } {
  const selected = selectRelevantMemories(prompt, memories);
  const appliedMemoryIds = selected.map((m) => m.id);

  const sections: string[] = [];

  if (extracted.length > 0) {
    const savedList = extracted
      .map((item) => `"${item.content}" (${item.category})`)
      .join("; ");
    sections.push(
      `Saved to ${tenant.name} tenant memory: ${savedList}. Future replies in this workspace will apply it automatically.`
    );
  }

  const trimmedPrompt = prompt.trim();
  const isMemoryOnlyCommand =
    extracted.length > 0 &&
    /^(?:remember|save to memory|memorize|store fact|note that|please note)/i.test(
      trimmedPrompt
    ) &&
    trimmedPrompt.length < 180;

  if (!isMemoryOnlyCommand) {
    sections.push(
      `Draft for ${tenant.name} (${tenant.industry}):`
    );

    if (selected.length > 0) {
      const bulletPoints = selected.map(
        (fact) => `- [${fact.category.replace("_", " ")}] ${fact.content}`
      );
      sections.push(
        `Applied ${selected.length} isolated tenant memory fact${selected.length === 1 ? "" : "s"}:\n${bulletPoints.join("\n")}`
      );
    }

    const brandVoice = selected.find((m) => m.category === "brand_voice");
    const primaryFact =
      selected.find((m) => m.category !== "brand_voice") ?? selected[0];

    if (primaryFact) {
      sections.push(
        `Recommended response: Address "${trimmedPrompt.slice(0, 110)}" by leading with "${primaryFact.content}"${
          brandVoice
            ? ` while following your brand guide ("${brandVoice.content}").`
            : "."
        }`
      );
    } else {
      sections.push(
        `Recommended response: "${trimmedPrompt}" — add brand or operations facts in Tenant Memory to tailor future drafts.`
      );
    }
  }

  return {
    reply: sections.join("\n\n"),
    appliedMemoryIds,
  };
}

async function callAnthropic(
  systemPrompt: string,
  prompt: string
): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY!.trim();
  const model =
    process.env.ANTHROPIC_MODEL?.trim() || "claude-3-5-sonnet-latest";

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 450,
      system: systemPrompt,
      messages: [{ role: "user", content: prompt }],
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Anthropic API error (${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as {
    content?: Array<{ type: string; text?: string }>;
  };
  const text = data.content
    ?.filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n")
    .trim();

  if (!text) {
    throw new Error("Anthropic API returned an empty response.");
  }
  return text;
}

async function callOpenAI(
  systemPrompt: string,
  prompt: string
): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY!.trim();
  const model = process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini";

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: 450,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: prompt },
      ],
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`OpenAI API error (${response.status}): ${errorText}`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new Error("OpenAI API returned an empty response.");
  }
  return text;
}

export async function runTenantAiCompletion(params: {
  tenant: Tenant;
  prompt: string;
  memories: MemoryFact[];
}): Promise<AiReplyResult> {
  const provider = getActiveAiProvider();
  const extractedMemories = extractMemoryCandidates(params.prompt);
  const selectedMemories = selectRelevantMemories(
    params.prompt,
    params.memories
  );

  if (provider === "demo") {
    const demo = generateDeterministicDemoReply(
      params.tenant,
      params.prompt,
      params.memories,
      extractedMemories
    );
    return {
      reply: demo.reply,
      provider: "demo",
      appliedMemoryIds: demo.appliedMemoryIds,
      extractedMemories,
    };
  }

  const systemPrompt = buildSystemPrompt(params.tenant, params.memories);
  const reply =
    provider === "anthropic"
      ? await callAnthropic(systemPrompt, params.prompt)
      : await callOpenAI(systemPrompt, params.prompt);

  return {
    reply,
    provider,
    appliedMemoryIds: selectedMemories.map((m) => m.id),
    extractedMemories,
  };
}
