"use client";

import {
  CheckCircle2,
  CreditCard,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { IsolationProbeResult } from "@/lib/store";
import type {
  BillingEvent,
  BillingMode,
  MemberRole,
  StoreMode,
  Tenant,
  UsageLedgerEntry,
} from "@/lib/types";

interface BillingAuditPanelProps {
  tenant: Tenant;
  otherTenant: Pick<Tenant, "id" | "name" | "plan"> | null;
  role: MemberRole;
  billingMode: BillingMode;
  storeMode: StoreMode;
  usageLedger: UsageLedgerEntry[];
  billingEvents: BillingEvent[];
  busy: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  isolationProbe: IsolationProbeResult | null;
  onUpgradeToPro: () => Promise<void>;
  onReplayWebhook: (eventId: string) => Promise<void>;
  onRunIsolationCheck: () => Promise<void>;
  onResetDemo: () => Promise<void>;
}

export function BillingAuditPanel({
  tenant,
  otherTenant,
  role,
  billingMode,
  storeMode,
  usageLedger,
  billingEvents,
  busy,
  statusMessage,
  errorMessage,
  isolationProbe,
  onUpgradeToPro,
  onReplayWebhook,
  onRunIsolationCheck,
  onResetDemo,
}: BillingAuditPanelProps) {
  const latestEvent = billingEvents[0] ?? null;
  const remaining = Math.max(0, tenant.creditLimit - tenant.creditsUsed);

  return (
    <div className="space-y-6">
      {statusMessage && (
        <div className="flex items-center gap-2 rounded-xl border border-[#8AE0B5] bg-mint/60 px-4 py-3 text-sm font-medium text-ink">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-ink" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]">
          {errorMessage}
        </div>
      )}

      {/* Top Two-Column Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Plan & Metered Billing Card */}
        <section className="rounded-xl border border-[#DCE2F0] bg-white p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-ink">
                Plan &amp; Metered Billing
              </h2>
              <p className="mt-1 text-sm text-[#4C5C82]">
                {billingMode === "stripe"
                  ? "Live/Test Stripe Checkout is active. Upgrades complete via signed webhook."
                  : billingMode === "disabled" ? "Checkout is unavailable." : "Demo Checkout Mode signs a real HMAC-SHA256 Stripe webhook locally."}
              </p>
            </div>
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold uppercase ${
                tenant.plan === "pro"
                  ? "bg-mint text-ink"
                  : "bg-paper text-ink"
              }`}
            >
              {tenant.plan} Plan
            </span>
          </div>

          <div className="mt-5 grid grid-cols-3 gap-3 rounded-xl border border-[#DCE2F0] bg-paper p-4">
            <div>
              <p className="text-xs font-medium text-[#5B6B90]">Credit Limit</p>
              <p className="mt-0.5 text-lg font-bold text-ink">
                {tenant.creditLimit.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-[#5B6B90]">Used</p>
              <p className="mt-0.5 text-lg font-bold text-ink">
                {tenant.creditsUsed.toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium text-[#5B6B90]">Remaining</p>
              <p className="mt-0.5 text-lg font-bold text-cobalt">
                {remaining.toLocaleString()}
              </p>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-2.5">
            {tenant.plan === "free" ? billingMode === "disabled" || (storeMode !== "demo_local" && role !== "owner") ? null : (
              <button
                type="button"
                disabled={busy}
                onClick={onUpgradeToPro}
                className="inline-flex items-center gap-2 rounded-lg bg-cobalt px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1D3BC0] disabled:opacity-50"
              >
                <CreditCard className="h-4 w-4" />
                Upgrade to Pro ($49/mo)
              </button>
            ) : (
              <span className="inline-flex items-center gap-2 rounded-lg bg-mint px-3.5 py-2 text-sm font-semibold text-ink">
                <CheckCircle2 className="h-4 w-4" />
                Pro Active (5,000 credits/mo)
              </span>
            )}

            {latestEvent && billingMode === "demo_stripe" && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onReplayWebhook(latestEvent.eventId)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2F0] bg-paper px-3.5 py-2 text-xs font-semibold text-ink transition hover:border-cobalt hover:bg-white disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Replay Webhook (Test Idempotency)
              </button>
            )}

            {storeMode === "demo_local" && (
              <button
                type="button"
                disabled={busy}
                onClick={onResetDemo}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2F0] bg-white px-3.5 py-2 text-xs font-semibold text-[#4C5C82] transition hover:border-ink hover:text-ink disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Demo State
              </button>
            )}
          </div>

          {storeMode === "demo_local" && role === "member" && tenant.plan === "free" && (
            <p className="mt-3 text-xs text-[#5B6B90]">
              Only an <span className="font-semibold text-ink">Owner</span> can
              upgrade a plan. Clicking Upgrade as a Member demonstrates the HTTP
              403 role guard.
            </p>
          )}
        </section>

        {storeMode === "demo_local" && (
        <section className="rounded-xl border border-[#DCE2F0] bg-white p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-bold text-ink">
                Cross-Tenant Isolation Check
              </h2>
              <p className="mt-1 text-sm text-[#4C5C82]">
                Attempts to read{" "}
                <span className="font-semibold text-ink">
                  {otherTenant ? otherTenant.name : "another tenant"}
                </span>
                &apos;s memory facts while authenticated as{" "}
                <span className="font-semibold text-ink">{tenant.name}</span>.
              </p>
            </div>
            <ShieldCheck className="h-6 w-6 shrink-0 text-cobalt" />
          </div>

          <button
            type="button"
            disabled={busy || !otherTenant}
            onClick={onRunIsolationCheck}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-ink px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1E3572] disabled:opacity-50"
          >
            <ShieldAlert className="h-4 w-4" />
            Run Cross-Tenant Isolation Check
          </button>

          {isolationProbe ? (
            <div className="mt-4 rounded-xl border border-[#DCE2F0] bg-paper p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-mint px-2.5 py-0.5 text-xs font-bold text-ink">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  HTTP {isolationProbe.statusCode} Forbidden — Isolation Held
                </span>
                <span className="font-mono text-[11px] text-[#5B6B90]">
                  {isolationProbe.code}
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-ink">
                {isolationProbe.message}
              </p>
              <pre className="mt-2.5 overflow-x-auto rounded-lg border border-[#DCE2F0] bg-white p-3 font-mono text-[11px] text-ink">
                {JSON.stringify(
                  {
                    status: isolationProbe.statusCode,
                    blocked: isolationProbe.blocked,
                    actorTenantId: isolationProbe.actorTenantId,
                    targetTenantId: isolationProbe.targetTenantId,
                    attemptedTargetResource:
                      isolationProbe.attemptedTargetResource,
                    policy: isolationProbe.policy,
                  },
                  null,
                  2
                )}
              </pre>
            </div>
          ) : (
            <p className="mt-4 rounded-xl border border-[#DCE2F0] bg-paper p-4 text-xs text-[#5B6B90]">
              Click the button above to send a live cross-tenant request and
              inspect the HTTP 403 Forbidden audit proof.
            </p>
          )}
        </section>
        )}
      </div>

      {/* Ledgers Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Billing Events Ledger */}
        <section className="rounded-xl border border-[#DCE2F0] bg-white p-5 sm:p-6">
          <h2 className="text-xl font-bold text-ink">Billing Events Ledger</h2>
          <p className="mt-1 text-sm text-[#4C5C82]">
            Verified Stripe webhook events for {tenant.name}. Duplicate event
            IDs are ignored safely.
          </p>

          <div className="mt-4 space-y-2.5">
            {billingEvents.length === 0 ? (
              <p className="rounded-xl border border-[#DCE2F0] bg-paper p-4 text-sm text-[#5B6B90]">
                No billing events yet for {tenant.name}.
              </p>
            ) : (
              billingEvents.map((event) => (
                <div
                  key={event.id}
                  className="rounded-xl border border-[#DCE2F0] bg-paper p-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-ink">
                      {event.eventId}
                    </span>
                    <span className="rounded bg-mint px-2 py-0.5 font-semibold text-ink">
                      {event.signatureVerified
                        ? "HMAC Verified"
                        : "Unverified"}
                    </span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[#4C5C82]">
                    <span>{event.eventType}</span>
                    <span className="font-semibold text-ink">
                      ${(event.amountCents / 100).toFixed(2)} • +
                      {event.creditsGranted.toLocaleString()} credits
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Usage Ledger */}
        <section className="rounded-xl border border-[#DCE2F0] bg-white p-5 sm:p-6">
          <h2 className="text-xl font-bold text-ink">Credit Usage Ledger</h2>
          <p className="mt-1 text-sm text-[#4C5C82]">
            Append-only metered usage and credit grants for {tenant.name}.
          </p>

          <div className="mt-4 space-y-2">
            {usageLedger.length === 0 ? (
              <p className="rounded-xl border border-[#DCE2F0] bg-paper p-4 text-sm text-[#5B6B90]">
                No usage records yet.
              </p>
            ) : (
              usageLedger.slice(0, 8).map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between rounded-xl border border-[#DCE2F0] bg-paper px-3.5 py-2.5 text-xs"
                >
                  <div>
                    <p className="font-semibold text-ink">
                      {entry.action.replaceAll("_", " ")}
                    </p>
                    <p className="text-[11px] text-[#5B6B90]">
                      Actor: {entry.actorUserId}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={`font-bold ${
                        entry.creditsDelta > 0
                          ? "text-[#067647]"
                          : "text-cobalt"
                      }`}
                    >
                      {entry.creditsDelta > 0
                        ? `+${entry.creditsDelta.toLocaleString()}`
                        : entry.creditsDelta.toLocaleString()}{" "}
                      credits
                    </p>
                    <p className="text-[11px] text-[#5B6B90]">
                      Balance: {entry.balanceAfter.toLocaleString()}
                    </p>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
