"use client";

import {
  Building2,
  Cpu,
  CreditCard,
  Database,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
import type { MemberRole, RuntimeModes, Tenant } from "@/lib/types";

interface TopBarProps {
  tenants: Pick<Tenant, "id" | "name" | "plan">[];
  activeTenant: Tenant;
  activeRole: MemberRole;
  modes: RuntimeModes;
  onSelectTenant: (tenantId: string) => void;
  onSelectRole: (role: MemberRole) => void;
}

export function TopBar({
  tenants,
  activeTenant,
  activeRole,
  modes,
  onSelectTenant,
  onSelectRole,
}: TopBarProps) {
  const usagePct =
    activeTenant.creditLimit > 0
      ? Math.min(
          100,
          Math.round((activeTenant.creditsUsed / activeTenant.creditLimit) * 100)
        )
      : 100;
  const remaining = Math.max(
    0,
    activeTenant.creditLimit - activeTenant.creditsUsed
  );
  const isExhausted = remaining < 10;
  const isLow = !isExhausted && usagePct >= 75;

  const storeLabel =
    modes.store === "supabase" ? "Supabase RLS" : "Local Demo Store";
  const aiLabel =
    modes.ai === "anthropic"
      ? "Anthropic Claude"
      : modes.ai === "openai"
        ? "OpenAI"
        : "Demo AI";
  const billingLabel =
    modes.billing === "stripe" ? "Stripe Live/Test" : modes.billing === "disabled" ? "Billing off" : "Demo Billing";

  return (
    <header className="border-b border-[#DCE2F0] bg-white">
      <div className="mx-auto max-w-6xl px-4 py-4 sm:px-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          {/* Brand and mode badges */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-cobalt text-white">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-[1.75rem] font-bold leading-tight tracking-tight text-ink">
                  Tenant AI Workspace
                </h1>
                <p className="text-sm text-[#4C5C82]">
                  Isolated multi-tenant AI memory, RBAC, and metered credits.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DCE2F0] bg-paper px-2.5 py-0.5 text-xs font-medium text-ink">
                <Database className="h-3.5 w-3.5 text-cobalt" />
                {storeLabel}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DCE2F0] bg-paper px-2.5 py-0.5 text-xs font-medium text-ink">
                <Cpu className="h-3.5 w-3.5 text-cobalt" />
                {aiLabel}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DCE2F0] bg-paper px-2.5 py-0.5 text-xs font-medium text-ink">
                <CreditCard className="h-3.5 w-3.5 text-cobalt" />
                {billingLabel}
              </span>
            </div>
          </div>

          {/* Controls: Tenant Switcher, Role Switcher, Credit Meter */}
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            {/* 1-Click Tenant Switcher */}
            <div className="flex flex-col gap-1">
              <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-[#5B6B90]">
                <Building2 className="h-3 w-3" />
                Active Tenant
              </span>
              <div className="inline-flex rounded-lg border border-[#DCE2F0] bg-paper p-1">
                {tenants.map((tenant) => {
                  const selected = tenant.id === activeTenant.id;
                  return (
                    <button
                      key={tenant.id}
                      type="button"
                      onClick={() => onSelectTenant(tenant.id)}
                      className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                        selected
                          ? "bg-cobalt text-white shadow-sm"
                          : "text-ink hover:bg-white"
                      }`}
                    >
                      <span>{tenant.name}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          selected
                            ? tenant.plan === "pro"
                              ? "bg-mint text-ink"
                              : "bg-white/20 text-white"
                            : tenant.plan === "pro"
                              ? "bg-mint text-ink"
                              : "bg-[#E4E9F5] text-ink"
                        }`}
                      >
                        {tenant.plan}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Role Switcher */}
            <div className="flex flex-col gap-1">
              <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-[#5B6B90]">
                <UserCheck className="h-3 w-3" />
                Active Role
              </span>
              <div className="inline-flex rounded-lg border border-[#DCE2F0] bg-paper p-1">
                {modes.store !== "demo_local" ? activeRole : (["owner", "member"] as const).map((role) => {
                  const selected = role === activeRole;
                  return (
                    <button
                      key={role}
                      type="button"
                      onClick={() => onSelectRole(role)}
                      className={`rounded-md px-3 py-1.5 text-xs font-semibold capitalize transition ${
                        selected
                          ? "bg-ink text-white shadow-sm"
                          : "text-ink hover:bg-white"
                      }`}
                    >
                      {role}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Live Credit Usage Meter */}
            <div className="min-w-[205px] rounded-xl border border-[#DCE2F0] bg-paper px-3.5 py-2">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-[#4C5C82]">Monthly Credits</span>
                <span
                  className={
                    isExhausted
                      ? "text-[#B42318]"
                      : isLow
                        ? "text-[#B54708]"
                        : "text-ink"
                  }
                >
                  {activeTenant.creditsUsed.toLocaleString()} /{" "}
                  {activeTenant.creditLimit.toLocaleString()}
                </span>
              </div>
              <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[#DCE2F0]">
                <div
                  className={`h-full rounded-full transition-all ${
                    isExhausted
                      ? "bg-[#D92D20]"
                      : isLow
                        ? "bg-[#F79009]"
                        : "bg-cobalt"
                  }`}
                  style={{ width: `${usagePct}%` }}
                />
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-[#5B6B90]">
                <span>{remaining.toLocaleString()} left</span>
                <span>{usagePct}% used</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}
