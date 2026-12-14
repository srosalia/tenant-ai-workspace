import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  NotFoundError,
  QuotaExceededError,
  RoleAuthorizationError,
  TenantIsolationError,
  ValidationError,
} from "./errors";
import {
  createSeedSnapshot,
  PRO_PLAN_CREDIT_LIMIT,
} from "./seed";
import { getSupabaseServerClient, isSupabaseConfigured } from "./supabase";
import type {
  ActorContext,
  AiProviderMode,
  BillingEvent,
  BillingMode,
  ChatMessage,
  ChatThread,
  MemberRole,
  MemoryCategory,
  MemoryFact,
  MemorySource,
  StoreMode,
  StoreSnapshot,
  Tenant,
  UsageLedgerEntry,
} from "./types";

export function assertTenantScope(
  actorTenantId: string,
  recordTenantId: string,
  resourceLabel = "record"
): void {
  if (!actorTenantId || !recordTenantId || actorTenantId !== recordTenantId) {
    throw new TenantIsolationError(actorTenantId, recordTenantId, resourceLabel);
  }
}

export function assertOwnerRole(
  actorRole: MemberRole,
  actionLabel: string
): void {
  if (actorRole !== "owner") {
    throw new RoleAuthorizationError(actorRole, "owner", actionLabel);
  }
}

export interface AppendChatExchangeInput {
  threadId: string;
  userPrompt: string;
  assistantReply: string;
  provider: AiProviderMode;
  appliedMemoryIds: string[];
  extractedMemories: Array<{ category: MemoryCategory; content: string }>;
  creditsCharged: number;
}

export interface RecordBillingUpgradeInput {
  eventId: string;
  tenantId: string;
  eventType: string;
  provider: BillingMode;
  amountCents: number;
  creditsGranted: number;
  signatureVerified: boolean;
  payload: Record<string, unknown>;
  subscriptionId?: string | null;
}

export interface IsolationProbeResult {
  blocked: boolean;
  statusCode: number;
  code: string;
  message: string;
  policy: string;
  actorTenantId: string;
  targetTenantId: string;
  attemptedTargetResource: string;
  checkedAt: string;
}

export interface WorkspaceStore {
  readonly mode: StoreMode;
  listDemoTenants(): Promise<Tenant[]>;
  getTenant(actor: ActorContext): Promise<Tenant>;
  getTenantByIdInternal(tenantId: string): Promise<Tenant | null>;
  listMemoryFacts(
    actor: ActorContext,
    requestedTenantId?: string
  ): Promise<MemoryFact[]>;
  createMemoryFact(
    actor: ActorContext,
    input: {
      category: MemoryCategory;
      content: string;
      source?: MemorySource;
    }
  ): Promise<MemoryFact>;
  deleteMemoryFact(
    actor: ActorContext,
    factId: string
  ): Promise<{ deletedId: string }>;
  listThreads(actor: ActorContext): Promise<ChatThread[]>;
  getThreadMessages(
    actor: ActorContext,
    threadId: string
  ): Promise<ChatMessage[]>;
  ensureDefaultThread(actor: ActorContext): Promise<ChatThread>;
  assertCreditQuota(
    actor: ActorContext,
    requiredCredits: number
  ): Promise<Tenant>;
  appendChatExchange(
    actor: ActorContext,
    input: AppendChatExchangeInput
  ): Promise<{
    userMessage: ChatMessage;
    assistantMessage: ChatMessage;
    extractedFacts: MemoryFact[];
    tenant: Tenant;
    ledgerEntry: UsageLedgerEntry;
  }>;
  listUsageLedger(actor: ActorContext): Promise<UsageLedgerEntry[]>;
  listBillingEvents(actor: ActorContext): Promise<BillingEvent[]>;
  recordBillingUpgrade(input: RecordBillingUpgradeInput): Promise<{
    status: "upgraded" | "duplicate_ignored";
    event: BillingEvent;
    tenant: Tenant;
  }>;
  runCrossTenantIsolationProbe(
    actor: ActorContext,
    targetTenantId: string
  ): Promise<IsolationProbeResult>;
  reset(): Promise<void>;
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

export class LocalDemoStore implements WorkspaceStore {
  public readonly mode: StoreMode = "demo_local";
  private snapshot: StoreSnapshot;
  private readonly filePath: string | null;

  constructor(options?: { filePath?: string | null }) {
    this.filePath =
      options && "filePath" in options
        ? options.filePath ?? null
        : process.env.DEMO_STORE_PATH?.trim() ||
          path.join(process.cwd(), ".data", "demo-store.json");
    this.snapshot = this.loadInitialSnapshot();
  }

  private loadInitialSnapshot(): StoreSnapshot {
    if (this.filePath && fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, "utf8");
        const parsed = JSON.parse(raw) as StoreSnapshot;
        if (Array.isArray(parsed.tenants) && parsed.tenants.length > 0) {
          return parsed;
        }
      } catch {
        // Fall through to clean seed if local JSON is corrupt.
      }
    }

    const seeded = createSeedSnapshot();
    this.persist(seeded);
    return seeded;
  }

  private persist(data: StoreSnapshot = this.snapshot): void {
    if (!this.filePath) {
      return;
    }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(data, null, 2), "utf8");
    } catch {
      // Ignore disk persistence errors on read-only containers; keep state in memory.
    }
  }

  async listDemoTenants(): Promise<Tenant[]> {
    return this.snapshot.tenants.map((t) => ({ ...t }));
  }

  async getTenant(actor: ActorContext): Promise<Tenant> {
    const tenant = this.snapshot.tenants.find((t) => t.id === actor.tenantId);
    if (!tenant) {
      throw new NotFoundError("Tenant", actor.tenantId);
    }
    assertTenantScope(actor.tenantId, tenant.id, "tenant");
    return { ...tenant };
  }

  async getTenantByIdInternal(tenantId: string): Promise<Tenant | null> {
    const tenant = this.snapshot.tenants.find((t) => t.id === tenantId);
    return tenant ? { ...tenant } : null;
  }

  async listMemoryFacts(
    actor: ActorContext,
    requestedTenantId?: string
  ): Promise<MemoryFact[]> {
    if (requestedTenantId) {
      assertTenantScope(actor.tenantId, requestedTenantId, "memory_facts");
    }
    return this.snapshot.memoryFacts
      .filter((fact) => fact.tenantId === actor.tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((fact) => ({ ...fact }));
  }

  async createMemoryFact(
    actor: ActorContext,
    input: {
      category: MemoryCategory;
      content: string;
      source?: MemorySource;
    }
  ): Promise<MemoryFact> {
    await this.getTenant(actor);
    const trimmed = input.content.trim();
    if (!trimmed) {
      throw new ValidationError("Memory fact content cannot be empty.");
    }

    const now = new Date().toISOString();
    const fact: MemoryFact = {
      id: makeId("fact"),
      tenantId: actor.tenantId,
      category: input.category,
      content: trimmed,
      source: input.source ?? "manual",
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
    };

    this.snapshot.memoryFacts.unshift(fact);
    this.persist();
    return { ...fact };
  }

  async deleteMemoryFact(
    actor: ActorContext,
    factId: string
  ): Promise<{ deletedId: string }> {
    const idx = this.snapshot.memoryFacts.findIndex((f) => f.id === factId);
    if (idx === -1) {
      throw new NotFoundError("MemoryFact", factId);
    }

    const target = this.snapshot.memoryFacts[idx];
    // Enforce cross-tenant isolation BEFORE role checks so cross-tenant probes always report isolation violation.
    assertTenantScope(actor.tenantId, target.tenantId, "memory_fact");
    assertOwnerRole(actor.role, "delete memory fact");

    this.snapshot.memoryFacts.splice(idx, 1);
    this.persist();
    return { deletedId: factId };
  }

  async listThreads(actor: ActorContext): Promise<ChatThread[]> {
    return this.snapshot.chatThreads
      .filter((thread) => thread.tenantId === actor.tenantId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((thread) => ({ ...thread }));
  }

  async getThreadMessages(
    actor: ActorContext,
    threadId: string
  ): Promise<ChatMessage[]> {
    const thread = this.snapshot.chatThreads.find((t) => t.id === threadId);
    if (!thread) {
      throw new NotFoundError("ChatThread", threadId);
    }
    assertTenantScope(actor.tenantId, thread.tenantId, "chat_thread");

    return this.snapshot.chatMessages
      .filter(
        (m) => m.threadId === threadId && m.tenantId === actor.tenantId
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((m) => ({ ...m }));
  }

  async ensureDefaultThread(actor: ActorContext): Promise<ChatThread> {
    const existing = this.snapshot.chatThreads.find(
      (t) => t.tenantId === actor.tenantId
    );
    if (existing) {
      return { ...existing };
    }
    const now = new Date().toISOString();
    const thread: ChatThread = {
      id: makeId("thread"),
      tenantId: actor.tenantId,
      title: "Operations & Brand Workspace",
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
    };
    this.snapshot.chatThreads.push(thread);
    this.persist();
    return { ...thread };
  }

  async assertCreditQuota(
    actor: ActorContext,
    requiredCredits: number
  ): Promise<Tenant> {
    const tenant = await this.getTenant(actor);
    if (tenant.creditsUsed + requiredCredits > tenant.creditLimit) {
      throw new QuotaExceededError(
        tenant.id,
        tenant.creditsUsed,
        tenant.creditLimit,
        requiredCredits
      );
    }
    return tenant;
  }

  async appendChatExchange(
    actor: ActorContext,
    input: AppendChatExchangeInput
  ): Promise<{
    userMessage: ChatMessage;
    assistantMessage: ChatMessage;
    extractedFacts: MemoryFact[];
    tenant: Tenant;
    ledgerEntry: UsageLedgerEntry;
  }> {
    const thread = this.snapshot.chatThreads.find(
      (t) => t.id === input.threadId
    );
    if (!thread) {
      throw new NotFoundError("ChatThread", input.threadId);
    }
    assertTenantScope(actor.tenantId, thread.tenantId, "chat_thread");

    const tenant = this.snapshot.tenants.find((t) => t.id === actor.tenantId);
    if (!tenant) {
      throw new NotFoundError("Tenant", actor.tenantId);
    }

    if (tenant.creditsUsed + input.creditsCharged > tenant.creditLimit) {
      throw new QuotaExceededError(
        tenant.id,
        tenant.creditsUsed,
        tenant.creditLimit,
        input.creditsCharged
      );
    }

    const userTimestamp = new Date().toISOString();
    const extractedFacts: MemoryFact[] = [];

    for (const candidate of input.extractedMemories) {
      const normalized = candidate.content.trim();
      if (!normalized) continue;
      const duplicate = this.snapshot.memoryFacts.find(
        (f) =>
          f.tenantId === actor.tenantId &&
          f.content.toLowerCase() === normalized.toLowerCase()
      );
      if (duplicate) continue;

      const created: MemoryFact = {
        id: makeId("fact"),
        tenantId: actor.tenantId,
        category: candidate.category,
        content: normalized,
        source: "chat_extracted",
        createdBy: actor.userId,
        createdAt: userTimestamp,
        updatedAt: userTimestamp,
      };
      this.snapshot.memoryFacts.unshift(created);
      extractedFacts.push(created);
    }

    const assistantTimestamp = new Date(Date.now() + 5).toISOString();

    const userMessage: ChatMessage = {
      id: makeId("msg"),
      tenantId: actor.tenantId,
      threadId: thread.id,
      role: "user",
      content: input.userPrompt,
      provider: null,
      appliedMemoryIds: [],
      extractedMemoryIds: [],
      creditsCharged: 0,
      createdAt: userTimestamp,
    };

    const assistantMessage: ChatMessage = {
      id: makeId("msg"),
      tenantId: actor.tenantId,
      threadId: thread.id,
      role: "assistant",
      content: input.assistantReply,
      provider: input.provider,
      appliedMemoryIds: input.appliedMemoryIds,
      extractedMemoryIds: extractedFacts.map((f) => f.id),
      creditsCharged: input.creditsCharged,
      createdAt: assistantTimestamp,
    };

    tenant.creditsUsed += input.creditsCharged;
    tenant.updatedAt = assistantTimestamp;
    thread.updatedAt = assistantTimestamp;

    const balanceAfter = Math.max(0, tenant.creditLimit - tenant.creditsUsed);
    const ledgerEntry: UsageLedgerEntry = {
      id: makeId("led"),
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: "chat_completion",
      creditsDelta: -input.creditsCharged,
      balanceAfter,
      metadata: {
        threadId: thread.id,
        provider: input.provider,
        appliedMemories: input.appliedMemoryIds.length,
        extractedMemories: extractedFacts.length,
      },
      createdAt: assistantTimestamp,
    };

    this.snapshot.chatMessages.push(userMessage, assistantMessage);
    this.snapshot.usageLedger.unshift(ledgerEntry);
    this.persist();

    return {
      userMessage: { ...userMessage },
      assistantMessage: { ...assistantMessage },
      extractedFacts: extractedFacts.map((f) => ({ ...f })),
      tenant: { ...tenant },
      ledgerEntry: { ...ledgerEntry },
    };
  }

  async listUsageLedger(actor: ActorContext): Promise<UsageLedgerEntry[]> {
    return this.snapshot.usageLedger
      .filter((entry) => entry.tenantId === actor.tenantId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((entry) => ({ ...entry }));
  }

  async listBillingEvents(actor: ActorContext): Promise<BillingEvent[]> {
    return this.snapshot.billingEvents
      .filter((event) => event.tenantId === actor.tenantId)
      .sort((a, b) => b.processedAt.localeCompare(a.processedAt))
      .map((event) => ({ ...event }));
  }

  async recordBillingUpgrade(input: RecordBillingUpgradeInput): Promise<{
    status: "upgraded" | "duplicate_ignored";
    event: BillingEvent;
    tenant: Tenant;
  }> {
    const tenant = this.snapshot.tenants.find((t) => t.id === input.tenantId);
    if (!tenant) {
      throw new NotFoundError("Tenant", input.tenantId);
    }

    const existingEvent = this.snapshot.billingEvents.find(
      (e) => e.eventId === input.eventId
    );
    if (existingEvent) {
      return {
        status: "duplicate_ignored",
        event: { ...existingEvent },
        tenant: { ...tenant },
      };
    }

    const now = new Date().toISOString();
    const grantedLimit = Math.max(
      PRO_PLAN_CREDIT_LIMIT,
      input.creditsGranted
    );

    tenant.plan = "pro";
    tenant.creditLimit = grantedLimit;
    tenant.stripeSubscriptionId =
      input.subscriptionId ?? `sub_pro_${tenant.slug}`;
    tenant.updatedAt = now;

    const event: BillingEvent = {
      id: makeId("be"),
      eventId: input.eventId,
      tenantId: tenant.id,
      eventType: input.eventType,
      provider: input.provider,
      amountCents: input.amountCents,
      creditsGranted: grantedLimit,
      signatureVerified: input.signatureVerified,
      payload: input.payload,
      processedAt: now,
    };

    const balanceAfter = Math.max(0, tenant.creditLimit - tenant.creditsUsed);
    const ledgerEntry: UsageLedgerEntry = {
      id: makeId("led"),
      tenantId: tenant.id,
      actorUserId: "stripe-webhook",
      action: "plan_upgrade_grant",
      creditsDelta: grantedLimit,
      balanceAfter,
      metadata: {
        eventId: input.eventId,
        provider: input.provider,
        plan: "pro",
      },
      createdAt: now,
    };

    this.snapshot.billingEvents.unshift(event);
    this.snapshot.usageLedger.unshift(ledgerEntry);
    this.persist();

    return {
      status: "upgraded",
      event: { ...event },
      tenant: { ...tenant },
    };
  }

  async runCrossTenantIsolationProbe(
    actor: ActorContext,
    targetTenantId: string
  ): Promise<IsolationProbeResult> {
    const targetFact = this.snapshot.memoryFacts.find(
      (f) => f.tenantId === targetTenantId
    );
    const checkedAt = new Date().toISOString();

    try {
      await this.listMemoryFacts(actor, targetTenantId);
      if (targetFact) {
        await this.deleteMemoryFact(actor, targetFact.id);
      }
      return {
        blocked: false,
        statusCode: 200,
        code: "ISOLATION_FAILED",
        message: "Unexpectedly accessed target tenant records.",
        policy: "rls_tenant_scope_guard",
        actorTenantId: actor.tenantId,
        targetTenantId,
        attemptedTargetResource: "[redacted-foreign-resource]",
        checkedAt,
      };
    } catch (error) {
      if (error instanceof TenantIsolationError) {
        return {
          blocked: true,
          statusCode: error.statusCode,
          code: error.code,
          message: error.message,
          policy: "memory_facts_select_tenant / rls_tenant_scope_guard",
          actorTenantId: actor.tenantId,
          targetTenantId,
          attemptedTargetResource: "[redacted-foreign-resource]",
          checkedAt,
        };
      }
      throw error;
    }
  }

  async reset(): Promise<void> {
    this.snapshot = createSeedSnapshot();
    this.persist();
  }
}

/**
 * Ready-to-wire Supabase repository matching supabase/migrations/001_multi_tenant_schema.sql.
 * Enforces explicit tenant scoping in application queries alongside PostgreSQL RLS policies.
 */
export class SupabaseWorkspaceStore implements WorkspaceStore {
  public readonly mode: StoreMode = "supabase";
  private readonly client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  private mapTenant(row: Record<string, unknown>): Tenant {
    return {
      id: String(row.id),
      slug: String(row.slug),
      name: String(row.name),
      industry: String(row.industry ?? "general"),
      plan: (row.plan as Tenant["plan"]) ?? "free",
      creditLimit: Number(row.credit_limit ?? 50),
      creditsUsed: Number(row.credits_used ?? 0),
      stripeCustomerId: row.stripe_customer_id
        ? String(row.stripe_customer_id)
        : null,
      stripeSubscriptionId: row.stripe_subscription_id
        ? String(row.stripe_subscription_id)
        : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  private mapMemoryFact(row: Record<string, unknown>): MemoryFact {
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      category: row.category as MemoryCategory,
      content: String(row.content),
      source: (row.source as MemorySource) ?? "manual",
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  async listDemoTenants(): Promise<Tenant[]> {
    const { data, error } = await this.client
      .from("tenants")
      .select("*")
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => this.mapTenant(row));
  }

  async getTenant(actor: ActorContext): Promise<Tenant> {
    const tenant = await this.getTenantByIdInternal(actor.tenantId);
    if (!tenant) {
      throw new NotFoundError("Tenant", actor.tenantId);
    }
    assertTenantScope(actor.tenantId, tenant.id, "tenant");
    return tenant;
  }

  async getTenantByIdInternal(tenantId: string): Promise<Tenant | null> {
    const { data, error } = await this.client
      .from("tenants")
      .select("*")
      .eq("id", tenantId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? this.mapTenant(data) : null;
  }

  async listMemoryFacts(
    actor: ActorContext,
    requestedTenantId?: string
  ): Promise<MemoryFact[]> {
    if (requestedTenantId) {
      assertTenantScope(actor.tenantId, requestedTenantId, "memory_facts");
    }
    const { data, error } = await this.client
      .from("memory_facts")
      .select("*")
      .eq("tenant_id", actor.tenantId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => this.mapMemoryFact(row));
  }

  async createMemoryFact(
    actor: ActorContext,
    input: {
      category: MemoryCategory;
      content: string;
      source?: MemorySource;
    }
  ): Promise<MemoryFact> {
    const trimmed = input.content.trim();
    if (!trimmed) {
      throw new ValidationError("Memory fact content cannot be empty.");
    }
    const now = new Date().toISOString();
    const record = {
      id: makeId("fact"),
      tenant_id: actor.tenantId,
      category: input.category,
      content: trimmed,
      source: input.source ?? "manual",
      created_by: actor.userId,
      created_at: now,
      updated_at: now,
    };
    const { data, error } = await this.client
      .from("memory_facts")
      .insert(record)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return this.mapMemoryFact(data);
  }

  async deleteMemoryFact(
    actor: ActorContext,
    factId: string
  ): Promise<{ deletedId: string }> {
    const { data, error } = await this.client
      .from("memory_facts")
      .select("id, tenant_id")
      .eq("id", factId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) throw new NotFoundError("MemoryFact", factId);

    assertTenantScope(actor.tenantId, String(data.tenant_id), "memory_fact");
    assertOwnerRole(actor.role, "delete memory fact");

    const { error: deleteError } = await this.client
      .from("memory_facts")
      .delete()
      .eq("id", factId)
      .eq("tenant_id", actor.tenantId);
    if (deleteError) throw new Error(deleteError.message);
    return { deletedId: factId };
  }

  async listThreads(actor: ActorContext): Promise<ChatThread[]> {
    const { data, error } = await this.client
      .from("chat_threads")
      .select("*")
      .eq("tenant_id", actor.tenantId)
      .order("updated_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      title: String(row.title),
      createdBy: String(row.created_by),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }));
  }

  async getThreadMessages(
    actor: ActorContext,
    threadId: string
  ): Promise<ChatMessage[]> {
    const { data: thread, error: threadErr } = await this.client
      .from("chat_threads")
      .select("id, tenant_id")
      .eq("id", threadId)
      .maybeSingle();
    if (threadErr) throw new Error(threadErr.message);
    if (!thread) throw new NotFoundError("ChatThread", threadId);
    assertTenantScope(actor.tenantId, String(thread.tenant_id), "chat_thread");

    const { data, error } = await this.client
      .from("chat_messages")
      .select("*")
      .eq("tenant_id", actor.tenantId)
      .eq("thread_id", threadId)
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);

    return (data ?? []).map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      threadId: String(row.thread_id),
      role: row.role as "user" | "assistant",
      content: String(row.content),
      provider: (row.provider as AiProviderMode | null) ?? null,
      appliedMemoryIds: Array.isArray(row.applied_memory_ids)
        ? row.applied_memory_ids.map(String)
        : [],
      extractedMemoryIds: Array.isArray(row.extracted_memory_ids)
        ? row.extracted_memory_ids.map(String)
        : [],
      creditsCharged: Number(row.credits_charged ?? 0),
      createdAt: String(row.created_at),
    }));
  }

  async ensureDefaultThread(actor: ActorContext): Promise<ChatThread> {
    const threads = await this.listThreads(actor);
    if (threads.length > 0) return threads[0];

    const now = new Date().toISOString();
    const record = {
      id: makeId("thread"),
      tenant_id: actor.tenantId,
      title: "Operations & Brand Workspace",
      created_by: actor.userId,
      created_at: now,
      updated_at: now,
    };
    const { data, error } = await this.client
      .from("chat_threads")
      .insert(record)
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return {
      id: String(data.id),
      tenantId: String(data.tenant_id),
      title: String(data.title),
      createdBy: String(data.created_by),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  async assertCreditQuota(
    actor: ActorContext,
    requiredCredits: number
  ): Promise<Tenant> {
    const tenant = await this.getTenant(actor);
    if (tenant.creditsUsed + requiredCredits > tenant.creditLimit) {
      throw new QuotaExceededError(
        tenant.id,
        tenant.creditsUsed,
        tenant.creditLimit,
        requiredCredits
      );
    }
    return tenant;
  }

  async appendChatExchange(
    actor: ActorContext,
    input: AppendChatExchangeInput
  ): Promise<{
    userMessage: ChatMessage;
    assistantMessage: ChatMessage;
    extractedFacts: MemoryFact[];
    tenant: Tenant;
    ledgerEntry: UsageLedgerEntry;
  }> {
    const tenant = await this.assertCreditQuota(actor, input.creditsCharged);
    const extractedFacts: MemoryFact[] = [];
    for (const candidate of input.extractedMemories) {
      const created = await this.createMemoryFact(actor, {
        category: candidate.category,
        content: candidate.content,
        source: "chat_extracted",
      });
      extractedFacts.push(created);
    }

    const userTimestamp = new Date().toISOString();
    const assistantTimestamp = new Date(Date.now() + 5).toISOString();
    const userMsgId = makeId("msg");
    const assistantMsgId = makeId("msg");

    const { error: msgErr } = await this.client.from("chat_messages").insert([
      {
        id: userMsgId,
        tenant_id: actor.tenantId,
        thread_id: input.threadId,
        role: "user",
        content: input.userPrompt,
        provider: null,
        applied_memory_ids: [],
        extracted_memory_ids: [],
        credits_charged: 0,
        created_at: userTimestamp,
      },
      {
        id: assistantMsgId,
        tenant_id: actor.tenantId,
        thread_id: input.threadId,
        role: "assistant",
        content: input.assistantReply,
        provider: input.provider,
        applied_memory_ids: input.appliedMemoryIds,
        extracted_memory_ids: extractedFacts.map((f) => f.id),
        credits_charged: input.creditsCharged,
        created_at: assistantTimestamp,
      },
    ]);
    if (msgErr) throw new Error(msgErr.message);

    const newCreditsUsed = tenant.creditsUsed + input.creditsCharged;
    const balanceAfter = Math.max(0, tenant.creditLimit - newCreditsUsed);

    const { error: tenantErr } = await this.client
      .from("tenants")
      .update({ credits_used: newCreditsUsed, updated_at: assistantTimestamp })
      .eq("id", actor.tenantId);
    if (tenantErr) throw new Error(tenantErr.message);

    const ledgerId = makeId("led");
    const { error: ledgerErr } = await this.client.from("usage_ledger").insert({
      id: ledgerId,
      tenant_id: actor.tenantId,
      actor_user_id: actor.userId,
      action: "chat_completion",
      credits_delta: -input.creditsCharged,
      balance_after: balanceAfter,
      metadata: { threadId: input.threadId, provider: input.provider },
      created_at: assistantTimestamp,
    });
    if (ledgerErr) throw new Error(ledgerErr.message);

    return {
      userMessage: {
        id: userMsgId,
        tenantId: actor.tenantId,
        threadId: input.threadId,
        role: "user",
        content: input.userPrompt,
        provider: null,
        appliedMemoryIds: [],
        extractedMemoryIds: [],
        creditsCharged: 0,
        createdAt: userTimestamp,
      },
      assistantMessage: {
        id: assistantMsgId,
        tenantId: actor.tenantId,
        threadId: input.threadId,
        role: "assistant",
        content: input.assistantReply,
        provider: input.provider,
        appliedMemoryIds: input.appliedMemoryIds,
        extractedMemoryIds: extractedFacts.map((f) => f.id),
        creditsCharged: input.creditsCharged,
        createdAt: assistantTimestamp,
      },
      extractedFacts,
      tenant: {
        ...tenant,
        creditsUsed: newCreditsUsed,
        updatedAt: assistantTimestamp,
      },
      ledgerEntry: {
        id: ledgerId,
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: "chat_completion",
        creditsDelta: -input.creditsCharged,
        balanceAfter,
        metadata: { threadId: input.threadId, provider: input.provider },
        createdAt: assistantTimestamp,
      },
    };
  }

  async listUsageLedger(actor: ActorContext): Promise<UsageLedgerEntry[]> {
    const { data, error } = await this.client
      .from("usage_ledger")
      .select("*")
      .eq("tenant_id", actor.tenantId)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      actorUserId: String(row.actor_user_id),
      action: row.action as UsageLedgerEntry["action"],
      creditsDelta: Number(row.credits_delta),
      balanceAfter: Number(row.balance_after),
      metadata: (row.metadata as Record<string, unknown>) ?? {},
      createdAt: String(row.created_at),
    }));
  }

  async listBillingEvents(actor: ActorContext): Promise<BillingEvent[]> {
    const { data, error } = await this.client
      .from("billing_events")
      .select("*")
      .eq("tenant_id", actor.tenantId)
      .order("processed_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []).map((row) => ({
      id: String(row.id),
      eventId: String(row.event_id),
      tenantId: String(row.tenant_id),
      eventType: String(row.event_type),
      provider: row.provider as BillingMode,
      amountCents: Number(row.amount_cents ?? 0),
      creditsGranted: Number(row.credits_granted ?? 0),
      signatureVerified: Boolean(row.signature_verified),
      payload: (row.payload as Record<string, unknown>) ?? {},
      processedAt: String(row.processed_at),
    }));
  }

  async recordBillingUpgrade(input: RecordBillingUpgradeInput): Promise<{
    status: "upgraded" | "duplicate_ignored";
    event: BillingEvent;
    tenant: Tenant;
  }> {
    const tenant = await this.getTenantByIdInternal(input.tenantId);
    if (!tenant) throw new NotFoundError("Tenant", input.tenantId);

    const { data: existing } = await this.client
      .from("billing_events")
      .select("*")
      .eq("event_id", input.eventId)
      .maybeSingle();

    if (existing) {
      return {
        status: "duplicate_ignored",
        event: {
          id: String(existing.id),
          eventId: String(existing.event_id),
          tenantId: String(existing.tenant_id),
          eventType: String(existing.event_type),
          provider: existing.provider as BillingMode,
          amountCents: Number(existing.amount_cents ?? 0),
          creditsGranted: Number(existing.credits_granted ?? 0),
          signatureVerified: Boolean(existing.signature_verified),
          payload: (existing.payload as Record<string, unknown>) ?? {},
          processedAt: String(existing.processed_at),
        },
        tenant,
      };
    }

    const now = new Date().toISOString();
    const grantedLimit = Math.max(PRO_PLAN_CREDIT_LIMIT, input.creditsGranted);
    const subId = input.subscriptionId ?? `sub_pro_${tenant.slug}`;

    const { error: updateErr } = await this.client
      .from("tenants")
      .update({
        plan: "pro",
        credit_limit: grantedLimit,
        stripe_subscription_id: subId,
        updated_at: now,
      })
      .eq("id", tenant.id);
    if (updateErr) throw new Error(updateErr.message);

    const eventIdPk = makeId("be");
    const { error: eventErr } = await this.client.from("billing_events").insert({
      id: eventIdPk,
      event_id: input.eventId,
      tenant_id: tenant.id,
      event_type: input.eventType,
      provider: input.provider,
      amount_cents: input.amountCents,
      credits_granted: grantedLimit,
      signature_verified: input.signatureVerified,
      payload: input.payload,
      processed_at: now,
    });
    if (eventErr) throw new Error(eventErr.message);

    const balanceAfter = Math.max(0, grantedLimit - tenant.creditsUsed);
    await this.client.from("usage_ledger").insert({
      id: makeId("led"),
      tenant_id: tenant.id,
      actor_user_id: "stripe-webhook",
      action: "plan_upgrade_grant",
      credits_delta: grantedLimit,
      balance_after: balanceAfter,
      metadata: { eventId: input.eventId, provider: input.provider, plan: "pro" },
      created_at: now,
    });

    return {
      status: "upgraded",
      event: {
        id: eventIdPk,
        eventId: input.eventId,
        tenantId: tenant.id,
        eventType: input.eventType,
        provider: input.provider,
        amountCents: input.amountCents,
        creditsGranted: grantedLimit,
        signatureVerified: input.signatureVerified,
        payload: input.payload,
        processedAt: now,
      },
      tenant: {
        ...tenant,
        plan: "pro",
        creditLimit: grantedLimit,
        stripeSubscriptionId: subId,
        updatedAt: now,
      },
    };
  }

  async runCrossTenantIsolationProbe(
    actor: ActorContext,
    targetTenantId: string
  ): Promise<IsolationProbeResult> {
    const checkedAt = new Date().toISOString();
    try {
      await this.listMemoryFacts(actor, targetTenantId);
      return {
        blocked: false,
        statusCode: 200,
        code: "ISOLATION_FAILED",
        message: "Unexpectedly accessed target tenant records.",
        policy: "memory_facts_select_tenant",
        actorTenantId: actor.tenantId,
        targetTenantId,
        attemptedTargetResource: "[redacted-foreign-resource]",
        checkedAt,
      };
    } catch (error) {
      if (error instanceof TenantIsolationError) {
        return {
          blocked: true,
          statusCode: error.statusCode,
          code: error.code,
          message: error.message,
          policy: "memory_facts_select_tenant / rls_tenant_scope_guard",
          actorTenantId: actor.tenantId,
          targetTenantId,
          attemptedTargetResource: "[redacted-foreign-resource]",
          checkedAt,
        };
      }
      throw error;
    }
  }

  async reset(): Promise<void> {
    throw new ValidationError(
      "Reset is only available in Local Demo Store mode."
    );
  }
}

let singletonStore: WorkspaceStore | null = null;

export function getWorkspaceStore(): WorkspaceStore {
  if (singletonStore) {
    return singletonStore;
  }

  if (isSupabaseConfigured()) {
    const client = getSupabaseServerClient();
    if (client) {
      singletonStore = new SupabaseWorkspaceStore(client);
      return singletonStore;
    }
  }

  singletonStore = new LocalDemoStore();
  return singletonStore;
}

export function createInMemoryDemoStore(): LocalDemoStore {
  return new LocalDemoStore({ filePath: null });
}

export function setWorkspaceStoreForTests(store: WorkspaceStore | null): void {
  singletonStore = store;
}
