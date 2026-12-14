"use client";

import { useEffect, useRef, useState } from "react";
import { Lock, Plus, Trash2 } from "lucide-react";
import type {
  MemberRole,
  MemoryCategory,
  MemoryFact,
  Tenant,
} from "@/lib/types";

interface MemoryPanelProps {
  tenant: Tenant;
  role: MemberRole;
  facts: MemoryFact[];
  busy: boolean;
  errorMessage: string | null;
  onAddFact: (category: MemoryCategory, content: string) => Promise<void>;
  onDeleteFact: (factId: string) => Promise<boolean>;
}

const CATEGORIES: Array<{ value: MemoryCategory; label: string }> = [
  { value: "brand_voice", label: "Brand Voice" },
  { value: "operations", label: "Operations" },
  { value: "pricing", label: "Pricing" },
  { value: "policy", label: "Policy" },
  { value: "general", label: "General" },
];

export function MemoryPanel({
  tenant,
  role,
  facts,
  busy,
  errorMessage,
  onAddFact,
  onDeleteFact,
}: MemoryPanelProps) {
  const [category, setCategory] = useState<MemoryCategory>("policy");
  const [content, setContent] = useState("");
  const [failedFactId, setFailedFactId] = useState<string | null>(null);
  const errorBannerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFailedFactId(null);
  }, [tenant.id, role]);

  useEffect(() => {
    if (errorMessage && errorBannerRef.current) {
      errorBannerRef.current.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  }, [errorMessage]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = content.trim();
    if (!trimmed || busy) return;
    setFailedFactId(null);
    await onAddFact(category, trimmed);
    setContent("");
  }

  async function handleDeleteClick(factId: string) {
    if (busy) return;
    const deleted = await onDeleteFact(factId);
    setFailedFactId(deleted ? null : factId);
  }

  return (
    <section className="rounded-xl border border-[#DCE2F0] bg-white p-5 sm:p-6">
      <div className="flex flex-col gap-2 border-b border-[#E6EBF5] pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-ink">Tenant Memory Manager</h2>
          <p className="text-sm text-[#4C5C82]">
            Showing facts scoped only to{" "}
            <span className="font-semibold text-ink">{tenant.name}</span>.
            Switch tenants in the top bar to confirm strict isolation.
          </p>
        </div>
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-mint px-3 py-1 text-xs font-semibold text-ink">
          <Lock className="h-3.5 w-3.5" />
          Scoped to {tenant.id}
        </span>
      </div>

      {errorMessage && (
        <div
          ref={errorBannerRef}
          role="alert"
          className="mt-4 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-3 text-sm font-medium text-[#B42318]"
        >
          {errorMessage}
        </div>
      )}

      {/* Add Memory Form */}
      <form
        onSubmit={handleSubmit}
        className="mt-4 flex flex-col gap-2.5 rounded-xl border border-[#DCE2F0] bg-paper p-4 sm:flex-row"
      >
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value as MemoryCategory)}
          aria-label="Memory category"
          className="rounded-lg border border-[#CBD5E8] bg-white px-3 py-2 text-sm font-medium text-ink focus:border-cobalt focus:outline-none"
        >
          {CATEGORIES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>

        <input
          type="text"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder={`Add a brand or ops rule for ${tenant.name}...`}
          className="flex-1 rounded-lg border border-[#CBD5E8] bg-white px-3.5 py-2 text-sm text-ink placeholder:text-[#7A89AC] focus:border-cobalt focus:outline-none"
        />

        <button
          type="submit"
          disabled={busy || !content.trim()}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-cobalt px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#1D3BC0] disabled:opacity-50"
        >
          <Plus className="h-4 w-4" />
          Add Fact
        </button>
      </form>

      {/* Fact List */}
      <div className="mt-4 flex flex-col gap-2.5">
        {facts.length === 0 ? (
          <p className="rounded-xl border border-[#DCE2F0] bg-paper p-6 text-center text-sm text-[#5B6B90]">
            No memory facts saved for {tenant.name} yet.
          </p>
        ) : (
          facts.map((fact) => (
            <div
              key={fact.id}
              className="rounded-xl border border-[#DCE2F0] bg-white p-4"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="rounded bg-[#EEF2FF] px-2 py-0.5 font-semibold capitalize text-cobalt">
                      {fact.category.replace("_", " ")}
                    </span>
                    <span
                      className={`rounded px-2 py-0.5 font-medium ${
                        fact.source === "chat_extracted"
                          ? "bg-mint text-ink"
                          : "bg-paper text-[#4C5C82]"
                      }`}
                    >
                      {fact.source === "chat_extracted"
                        ? "Extracted from chat"
                        : fact.source === "seed"
                          ? "Seeded"
                          : "Manual"}
                    </span>
                    <span className="font-mono text-[11px] text-[#6B7A9E]">
                      {fact.id}
                    </span>
                  </div>
                  <p className="text-sm leading-relaxed text-ink">
                    {fact.content}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleDeleteClick(fact.id)}
                  title={
                    role === "owner"
                      ? "Delete memory fact"
                      : "Members cannot delete facts (triggers 403 RBAC check)"
                  }
                  className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-lg border border-[#DCE2F0] bg-paper px-3 py-1.5 text-xs font-semibold text-ink transition hover:border-[#F04438] hover:text-[#B42318] disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Delete
                </button>
              </div>

              {failedFactId === fact.id && errorMessage && (
                <p
                  role="alert"
                  className="mt-2.5 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]"
                >
                  {errorMessage}
                </p>
              )}
            </div>
          ))
        )}
      </div>

      {role === "member" && (
        <p className="mt-3 text-xs text-[#5B6B90]">
          Current role is <span className="font-semibold text-ink">Member</span>
          . Adding facts is allowed, while deleting facts requires the{" "}
          <span className="font-semibold text-ink">Owner</span> role (clicking
          Delete tests the live HTTP 403 guard).
        </p>
      )}
    </section>
  );
}
