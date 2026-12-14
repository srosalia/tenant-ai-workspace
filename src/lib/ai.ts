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

const MEMORY_DIRECTIVE_PATTERNS = [
  /(?:^|[.\n]\s*)(?:remember|save to memory|memorize|store fact)\s*(?:that|:)\s*([^\n]+?)(?:[.!?](?=\s|$)|$)/gi,
  /(?:^|[.\n]\s*)(?:note that|please note|policy update)\s*[:,-]?\s*([^\n]+?)(?:[.!?](?=\s|$)|$)/gi,
];

/**
 * Extracts explicit memory directives from user messages, such as:
 * "Remember: our Q4 promo cap is 15%" or "Note that we do not ship on Sundays."
 */
export function extractMemoryCandidates(
  prompt: string
): ExtractedMemoryCandidate[] {
  const results: ExtractedMemoryCandidate[] = [];
  const seen = new Set<string>();

  for (const baseRegex of MEMORY_DIRECTIVE_PATTERNS) {
    const regex = new RegExp(baseRegex.source, baseRegex.flags);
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

/**
 * Removes matched memory directives from a prompt and returns any remaining
 * follow-up task or question (e.g. "Draft a short client update.").
 */
export function extractFollowUpPrompt(prompt: string): string {
  let remaining = prompt;
  for (const baseRegex of MEMORY_DIRECTIVE_PATTERNS) {
    const regex = new RegExp(baseRegex.source, baseRegex.flags);
    remaining = remaining.replace(regex, " ");
  }
  return remaining
    .replace(/^[\s.,;:!?-]+/, "")
    .replace(/\s+/g, " ")
    .trim();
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

function buildSystemPrompt(
  tenant: Tenant,
  memories: MemoryFact[],
  newlyExtracted: ExtractedMemoryCandidate[] = []
): string {
  const existingLines = memories.map(
    (m, i) => `${i + 1}. [${m.category}] ${m.content}`
  );
  const newLines = newlyExtracted.map(
    (m, i) =>
      `${memories.length + i + 1}. [${m.category}] (just saved) ${m.content}`
  );
  const allLines = [...existingLines, ...newLines];
  const memoryLines =
    allLines.length > 0 ? allLines.join("\n") : "No saved memory facts yet.";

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
  const followUpTask =
    extracted.length > 0 ? extractFollowUpPrompt(prompt) : prompt.trim();
  const selectionQuery = followUpTask || prompt;
  const selected = selectRelevantMemories(selectionQuery, memories);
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

  const isMemoryOnlyCommand = extracted.length > 0 && followUpTask.length < 4;

  if (!isMemoryOnlyCommand) {
    const taskPrompt = followUpTask || prompt.trim();
    sections.push(`Draft for ${tenant.name} (${tenant.industry}):`);

    const appliedBullets = [
      ...extracted.map(
        (fact) => `- [${fact.category.replace("_", " ")} · new] ${fact.content}`
      ),
      ...selected.map(
        (fact) => `- [${fact.category.replace("_", " ")}] ${fact.content}`
      ),
    ];

    if (appliedBullets.length > 0) {
      sections.push(
        `Applied ${appliedBullets.length} isolated tenant memory fact${appliedBullets.length === 1 ? "" : "s"}:\n${appliedBullets.join("\n")}`
      );
    }

    const brandVoice = selected.find((m) => m.category === "brand_voice");
    const newFact = extracted[0];
    const supportingFact =
      selected.find((m) => m.category !== "brand_voice") ?? selected[0];

    if (newFact && supportingFact) {
      sections.push(
        `Recommended response for "${taskPrompt.slice(0, 120)}": Lead with "${newFact.content}" alongside "${supportingFact.content}"${
          brandVoice
            ? ` while following your brand guide ("${brandVoice.content}").`
            : "."
        }`
      );
    } else if (newFact) {
      sections.push(
        `Recommended response for "${taskPrompt.slice(0, 120)}": Lead with "${newFact.content}"${
          brandVoice
            ? ` while following your brand guide ("${brandVoice.content}").`
            : "."
        }`
      );
    } else if (supportingFact) {
      sections.push(
        `Recommended response for "${taskPrompt.slice(0, 120)}": Lead with "${supportingFact.content}"${
          brandVoice
            ? ` while following your brand guide ("${brandVoice.content}").`
            : "."
        }`
      );
    } else {
      sections.push(
        `Recommended response: "${taskPrompt}" — add brand or operations facts in Tenant Memory to tailor future drafts.`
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

  const systemPrompt = buildSystemPrompt(
    params.tenant,
    params.memories,
    extractedMemories
  );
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
