"use client";

import { useCallback, useEffect, useState } from "react";
import { Brain, CreditCard, MessageSquare } from "lucide-react";
import type { IsolationProbeResult } from "@/lib/store";
import type {
  BillingEvent,
  ChatMessage,
  MemberRole,
  MemoryCategory,
  MemoryFact,
  RuntimeModes,
  Tenant,
  UsageLedgerEntry,
} from "@/lib/types";
import { BillingAuditPanel } from "./BillingAuditPanel";
import { ChatPanel } from "./ChatPanel";
import { MemoryPanel } from "./MemoryPanel";
import { TopBar } from "./TopBar";

type WorkspaceTab = "chat" | "memory" | "billing";

interface WorkspaceState {
  tenants: Pick<Tenant, "id" | "name" | "plan">[];
  role: MemberRole;
  activeTenant: Tenant;
  modes: RuntimeModes;
  creditCostPerMessage: number;
  messages: ChatMessage[];
  memories: MemoryFact[];
  usageLedger: UsageLedgerEntry[];
  billingEvents: BillingEvent[];
}

export function WorkspaceApp({ token, initialTenant = "tenant-northstar" }: {
  token?: string; initialTenant?: string;
}) {
  const [tenant, setTenant] = useState(initialTenant);
  // Remount all tenant state, including drafts and pending fetches, on selection.
  return <TenantView key={tenant} activeTenantId={tenant} token={token} select={setTenant} />;
}

function TenantView({ activeTenantId, token, select }: {
  activeTenantId: string; token?: string; select: (tenant: string) => void;
}) {
  const [activeRole, setActiveRole] = useState<MemberRole>("owner");
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("chat");

  const [data, setData] = useState<WorkspaceState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [chatError, setChatError] = useState<string | null>(null);
  const [quotaBlockedMessage, setQuotaBlockedMessage] = useState<string | null>(null);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingStatus, setBillingStatus] = useState<string | null>(null);
  const [isolationProbe, setIsolationProbe] =
    useState<IsolationProbeResult | null>(null);

  const actorHeaders = useCallback(
    (tenantId = activeTenantId, role = activeRole): HeadersInit => ({
      "content-type": "application/json",
      "x-tenant-id": tenantId,
      ...(token ? { authorization: "Bearer " + token } : { "x-user-role": role }),
    }),
    [activeTenantId, activeRole, token]
  );

  const loadWorkspace = useCallback(
    async (tenantId = activeTenantId, role = activeRole) => {
      const headers = actorHeaders(tenantId, role);
      const [workspaceRes, chatRes, billingRes] = await Promise.all([
        fetch("/api/workspace", { headers, cache: "no-store" }),
        fetch("/api/chat", { headers, cache: "no-store" }),
        fetch("/api/billing", { headers, cache: "no-store" }),
      ]);

      if (!workspaceRes.ok || !chatRes.ok || !billingRes.ok) {
        setData(null);
        throw new Error("Could not load workspace. Check membership or sign in again.");
      }

      const workspaceJson = await workspaceRes.json();
      const chatJson = await chatRes.json();
      const billingJson = await billingRes.json();

      setData({
        tenants: workspaceJson.tenants,
        role: workspaceJson.actor.role,
        activeTenant: workspaceJson.activeTenant,
        modes: workspaceJson.modes,
        creditCostPerMessage: workspaceJson.creditCostPerMessage,
        messages: chatJson.messages,
        memories: chatJson.memories,
        usageLedger: billingJson.usageLedger,
        billingEvents: billingJson.billingEvents,
      });
    },
    [activeTenantId, activeRole, actorHeaders]
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setChatError(null);
    setQuotaBlockedMessage(null);
    setMemoryError(null);
    setBillingError(null);
    setBillingStatus(null);
    setIsolationProbe(null);

    loadWorkspace(activeTenantId, activeRole)
      .catch((err) => {
        if (!cancelled) {
          setChatError(
            err instanceof Error ? err.message : "Failed to load workspace."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTenantId, activeRole, loadWorkspace]);

  async function handleSendPrompt(prompt: string): Promise<boolean> {
    setBusy(true);
    setChatError(null);
    setQuotaBlockedMessage(null);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: actorHeaders(),
        body: JSON.stringify({ prompt }),
      });
      const json = await res.json();

      if (res.status === 402) {
        setQuotaBlockedMessage(
          json.error?.message || "Credit quota reached. Upgrade to Pro."
        );
        return false;
      }

      if (!res.ok) {
        setChatError(json.error?.message || "Chat request failed.");
        return false;
      }

      await loadWorkspace();
      return true;
    } catch (err) {
      setChatError(
        err instanceof Error ? err.message : "Chat request failed."
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleAddFact(category: MemoryCategory, content: string) {
    setBusy(true);
    setMemoryError(null);
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: actorHeaders(),
        body: JSON.stringify({ category, content }),
      });
      const json = await res.json();
      if (!res.ok) {
        setMemoryError(json.error?.message || "Could not add memory fact.");
        return;
      }
      await loadWorkspace();
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteFact(factId: string): Promise<boolean> {
    setBusy(true);
    setMemoryError(null);
    try {
      const res = await fetch(`/api/memory/${encodeURIComponent(factId)}`, {
        method: "DELETE",
        headers: actorHeaders(),
      });
      const json = await res.json();
      if (!res.ok) {
        setMemoryError(
          `HTTP ${res.status}: ${json.error?.message || "Delete blocked."}`
        );
        return false;
      }
      await loadWorkspace();
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function handleUpgradeToPro() {
    if (!data) return;
    setBusy(true);
    setBillingError(null);
    setBillingStatus(null);

    try {
      if (data.modes.billing === "stripe") {
        const res = await fetch("/api/billing/checkout", {
          method: "POST",
          headers: actorHeaders(),
        });
        const json = await res.json();
        if (!res.ok) {
          setBillingError(
            `HTTP ${res.status}: ${json.error?.message || "Checkout failed."}`
          );
          return;
        }
        if (json.session?.checkoutUrl) {
          window.location.href = json.session.checkoutUrl;
          return;
        }
      }

      if (token) return;
      const res = await fetch("/api/billing/demo-upgrade", {
        method: "POST",
        headers: actorHeaders(),
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) {
        setBillingError(
          `HTTP ${res.status}: ${json.error?.message || "Upgrade failed."}`
        );
        return;
      }

      setBillingStatus(
        `Signed webhook verified (${json.event?.eventId}). ${data.activeTenant.name} upgraded to Pro with 5,000 credits.`
      );
      setQuotaBlockedMessage(null);
      await loadWorkspace();
    } finally {
      setBusy(false);
    }
  }

  async function handleReplayWebhook(eventId: string) {
    setBusy(true);
    setBillingError(null);
    setBillingStatus(null);
    try {
      const res = await fetch("/api/billing/demo-upgrade", {
        method: "POST",
        headers: actorHeaders(),
        body: JSON.stringify({ replayEventId: eventId }),
      });
      const json = await res.json();
      if (!res.ok) {
        setBillingError(
          `HTTP ${res.status}: ${json.error?.message || "Replay failed."}`
        );
        return;
      }
      setBillingStatus(
        `Idempotency confirmed: duplicate event ${eventId} returned "${json.status}" with zero double-crediting.`
      );
      await loadWorkspace();
    } finally {
      setBusy(false);
    }
  }

  async function handleRunIsolationCheck() {
    if (!data) return;
    const other = data.tenants.find((t) => t.id !== data.activeTenant.id);
    if (!other) return;

    setBusy(true);
    setBillingError(null);
    try {
      const res = await fetch("/api/audit/isolation", {
        method: "POST",
        headers: actorHeaders(),
        body: JSON.stringify({ targetTenantId: other.id }),
      });
      const json = await res.json();
      if (json.probe) {
        setIsolationProbe(json.probe);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleResetDemo() {
    setBusy(true);
    setBillingError(null);
    setBillingStatus(null);
    setIsolationProbe(null);
    setQuotaBlockedMessage(null);
    try {
      const res = await fetch("/api/demo/reset", { method: "POST" });
      if (res.ok) {
        setBillingStatus("Demo workspace reset to seeded tenants and quotas.");
        await loadWorkspace();
      }
    } finally {
      setBusy(false);
    }
  }

  if (loading || !data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper p-6 text-sm font-medium text-[#4C5C82]">
        {chatError ?? "Loading multi-tenant workspace..."}
      </div>
    );
  }

  const otherTenant =
    data.tenants.find((t) => t.id !== data.activeTenant.id) ?? null;

  return (
    <div className="min-h-screen bg-paper">
      <TopBar
        tenants={data.tenants}
        activeTenant={data.activeTenant}
        activeRole={data.role}
        modes={data.modes}
        onSelectTenant={(id) => { if (!busy) select(id); }}
        onSelectRole={setActiveRole}
      />

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {/* Tabs */}
        <nav
          aria-label="Workspace views"
          className="mb-6 inline-flex flex-wrap gap-1 rounded-xl border border-[#DCE2F0] bg-white p-1.5"
        >
          <button
            type="button"
            onClick={() => setActiveTab("chat")}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition ${
              activeTab === "chat"
                ? "bg-cobalt text-white"
                : "text-ink hover:bg-paper"
            }`}
          >
            <MessageSquare className="h-4 w-4" />
            AI Workspace Chat
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("memory")}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition ${
              activeTab === "memory"
                ? "bg-cobalt text-white"
                : "text-ink hover:bg-paper"
            }`}
          >
            <Brain className="h-4 w-4" />
            Tenant Memory ({data.memories.length})
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("billing")}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition ${
              activeTab === "billing"
                ? "bg-cobalt text-white"
                : "text-ink hover:bg-paper"
            }`}
          >
            <CreditCard className="h-4 w-4" />
            Billing &amp; Isolation Audit
          </button>
        </nav>

        {activeTab === "chat" && (
          <ChatPanel
            tenant={data.activeTenant}
            messages={data.messages}
            memories={data.memories}
            creditCostPerMessage={data.creditCostPerMessage}
            sending={busy}
            quotaBlockedMessage={quotaBlockedMessage}
            errorMessage={chatError}
            onSendPrompt={handleSendPrompt}
            onGoToBilling={() => setActiveTab("billing")}
          />
        )}

        {activeTab === "memory" && (
          <MemoryPanel
            tenant={data.activeTenant}
            role={data.role}
            facts={data.memories}
            busy={busy}
            errorMessage={memoryError}
            onAddFact={handleAddFact}
            onDeleteFact={handleDeleteFact}
          />
        )}

        {activeTab === "billing" && (
          <BillingAuditPanel
            tenant={data.activeTenant}
            otherTenant={otherTenant}
            role={data.role}
            billingMode={data.modes.billing}
            storeMode={data.modes.store}
            usageLedger={data.usageLedger}
            billingEvents={data.billingEvents}
            busy={busy}
            statusMessage={billingStatus}
            errorMessage={billingError}
            isolationProbe={isolationProbe}
            onUpgradeToPro={handleUpgradeToPro}
            onReplayWebhook={handleReplayWebhook}
            onRunIsolationCheck={handleRunIsolationCheck}
            onResetDemo={handleResetDemo}
          />
        )}
      </main>
    </div>
  );
}
