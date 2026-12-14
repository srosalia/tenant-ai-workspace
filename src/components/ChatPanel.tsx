"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Brain,
  Send,
  Sparkles,
  Zap,
} from "lucide-react";
import type { ChatMessage, MemoryFact, Tenant } from "@/lib/types";

interface ChatPanelProps {
  tenant: Tenant;
  messages: ChatMessage[];
  memories: MemoryFact[];
  creditCostPerMessage: number;
  sending: boolean;
  quotaBlockedMessage: string | null;
  errorMessage: string | null;
  onSendPrompt: (prompt: string) => Promise<boolean>;
  onGoToBilling: () => void;
}

const TENANT_PLACEHOLDERS: Record<string, string> = {
  "tenant-northstar":
    'Ask Northstar Logistics AI or write "Remember: our Q4 SLA response target is 30 minutes."',
  "tenant-solstice":
    'Ask Solstice Commerce AI or write "Remember: our Q4 promo cap is 15%."',
};

const QUICK_PROMPTS: Record<string, string[]> = {
  "tenant-northstar": [
    "Draft a short cold-chain SLA update for a healthcare logistics director.",
    "Remember: our Q4 fuel surcharge cap is 6% for contract accounts.",
    "Summarize our hub reliability and temperature escalation policy.",
  ],
  "tenant-solstice": [
    "Remember: our Q4 promo cap is 15%.",
    "Write a short holiday SMS for first-time shoppers.",
    "Draft a customer reply explaining shipping thresholds and 30-day returns.",
  ],
};

export function ChatPanel({
  tenant,
  messages,
  memories,
  creditCostPerMessage,
  sending,
  quotaBlockedMessage,
  errorMessage,
  onSendPrompt,
  onGoToBilling,
}: ChatPanelProps) {
  const [prompt, setPrompt] = useState("");
  const messagesFeedRef = useRef<HTMLDivElement>(null);
  const memoryMap = new Map(memories.map((fact) => [fact.id, fact]));
  const suggestions =
    QUICK_PROMPTS[tenant.id] ?? QUICK_PROMPTS["tenant-northstar"];
  const inputPlaceholder =
    TENANT_PLACEHOLDERS[tenant.id] ??
    `Ask ${tenant.name}'s AI or write "Remember: ..." to save a rule.`;

  useEffect(() => {
    const feed = messagesFeedRef.current;
    if (feed) {
      feed.scrollTop = feed.scrollHeight;
    }
  }, [messages, tenant.id]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (!trimmed || sending) return;
    const succeeded = await onSendPrompt(trimmed);
    if (succeeded) {
      setPrompt("");
    }
  }

  async function handleQuickPrompt(text: string) {
    if (sending) return;
    const succeeded = await onSendPrompt(text);
    if (!succeeded && !prompt.trim()) {
      setPrompt(text);
    }
  }

  return (
    <section className="rounded-xl border border-[#DCE2F0] bg-white p-5 sm:p-6">
      <div className="flex flex-col gap-2 border-b border-[#E6EBF5] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-ink">AI Workspace Chat</h2>
          <p className="text-sm text-[#4C5C82]">
            Replies load only{" "}
            <span className="font-semibold text-ink">{tenant.name}</span>{" "}
            memory ({memories.length} active facts). Start a line with{" "}
            <code className="rounded bg-paper px-1.5 py-0.5 text-xs font-semibold text-cobalt">
              Remember:
            </code>{" "}
            to save a new fact.
          </p>
        </div>
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-paper px-3 py-1 text-xs font-semibold text-ink">
          <Zap className="h-3.5 w-3.5 text-cobalt" />
          {creditCostPerMessage} credits / message
        </span>
      </div>

      {/* Quota Exhausted 402 Banner */}
      {quotaBlockedMessage && (
        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#D92D20]" />
            <div>
              <p className="text-sm font-bold text-[#912018]">
                HTTP 402 Payment Required — Credit Quota Reached
              </p>
              <p className="mt-0.5 text-sm text-[#B42318]">
                {quotaBlockedMessage}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onGoToBilling}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-cobalt px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#1D3BC0]"
          >
            Upgrade to Pro ($49/mo)
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {errorMessage && !quotaBlockedMessage && (
        <div className="mt-4 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-3 text-sm text-[#B42318]">
          {errorMessage}
        </div>
      )}

      {/* Messages Feed */}
      <div
        ref={messagesFeedRef}
        className="mt-4 flex max-h-[460px] flex-col gap-3 overflow-y-auto pr-1"
      >
        {messages.map((msg) => {
          const isUser = msg.role === "user";
          const applied = msg.appliedMemoryIds
            .map((id) => memoryMap.get(id))
            .filter((item): item is MemoryFact => Boolean(item));
          const extracted = msg.extractedMemoryIds
            .map((id) => memoryMap.get(id))
            .filter((item): item is MemoryFact => Boolean(item));

          return (
            <div
              key={msg.id}
              className={`rounded-xl border p-4 ${
                isUser
                  ? "ml-auto w-full max-w-2xl border-[#C8D4F8] bg-[#EEF2FF]"
                  : "mr-auto w-full max-w-3xl border-[#DCE2F0] bg-paper"
              }`}
            >
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-ink">
                  {isUser ? `${tenant.name} User` : "Tenant AI Assistant"}
                </span>
                <div className="flex items-center gap-2 text-[11px] text-[#5B6B90]">
                  {msg.provider && (
                    <span className="rounded bg-white px-2 py-0.5 font-medium text-ink">
                      {msg.provider === "demo"
                        ? "Demo AI"
                        : msg.provider === "anthropic"
                          ? "Anthropic"
                          : "OpenAI"}
                    </span>
                  )}
                  {msg.creditsCharged > 0 && (
                    <span className="rounded bg-white px-2 py-0.5 font-semibold text-cobalt">
                      -{msg.creditsCharged} credits
                    </span>
                  )}
                </div>
              </div>

              <p className="whitespace-pre-line text-sm leading-relaxed text-ink">
                {msg.content}
              </p>

              {/* Applied Memory Pills */}
              {applied.length > 0 && (
                <div className="mt-3 border-t border-[#E2E8F5] pt-2.5">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#5B6B90]">
                    <Brain className="h-3.5 w-3.5 text-cobalt" />
                    Applied Tenant Memory ({applied.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {applied.map((fact) => (
                      <span
                        key={fact.id}
                        className="rounded-md border border-[#DCE2F0] bg-white px-2 py-1 text-xs text-ink"
                      >
                        <span className="font-semibold text-cobalt">
                          [{fact.category.replace("_", " ")}]
                        </span>{" "}
                        {fact.content.length > 85
                          ? `${fact.content.slice(0, 85)}...`
                          : fact.content}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Newly Extracted Memory Badge */}
              {extracted.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {extracted.map((fact) => (
                    <span
                      key={fact.id}
                      className="inline-flex items-center gap-1.5 rounded-md bg-mint px-2.5 py-1 text-xs font-semibold text-ink"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-ink" />
                      Saved to {tenant.name} memory: &ldquo;{fact.content}&rdquo;
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Quick Prompts */}
      <div className="mt-4 border-t border-[#E6EBF5] pt-4">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#5B6B90]">
          Try a prompt for {tenant.name}
        </p>
        <div className="flex flex-wrap gap-2">
          {suggestions.map((text) => (
            <button
              key={text}
              type="button"
              disabled={sending}
              onClick={() => handleQuickPrompt(text)}
              className="rounded-lg border border-[#DCE2F0] bg-paper px-3 py-1.5 text-left text-xs font-medium text-ink transition hover:border-cobalt hover:bg-white disabled:opacity-50"
            >
              {text}
            </button>
          ))}
        </div>
      </div>

      {/* Input Form */}
      <form onSubmit={handleSubmit} className="mt-4 flex gap-2">
        <input
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={inputPlaceholder}
          className="flex-1 rounded-lg border border-[#CBD5E8] bg-white px-3.5 py-2.5 text-sm text-ink placeholder:text-[#7A89AC] focus:border-cobalt focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending || !prompt.trim()}
          className="inline-flex items-center gap-2 rounded-lg bg-cobalt px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1D3BC0] disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
          {sending ? "Running..." : "Send"}
        </button>
      </form>
    </section>
  );
}
