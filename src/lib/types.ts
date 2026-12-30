export type TenantPlan = "free" | "pro";
export type MemberRole = "owner" | "member";
export type MemoryCategory =
  | "brand_voice"
  | "operations"
  | "pricing"
  | "policy"
  | "general";
export type MemorySource = "seed" | "manual" | "chat_extracted";
export type AiProviderMode = "anthropic" | "openai" | "demo";
export type StoreMode = "supabase" | "demo_local";
export type BillingMode = "stripe" | "demo_stripe" | "disabled";

export interface ActorContext {
  tenantId: string;
  userId: string;
  role: MemberRole;
}

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  industry: string;
  plan: TenantPlan;
  creditLimit: number;
  creditsUsed: number;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Membership {
  id: string;
  tenantId: string;
  userId: string;
  email: string;
  role: MemberRole;
  createdAt: string;
}

export interface MemoryFact {
  id: string;
  tenantId: string;
  category: MemoryCategory;
  content: string;
  source: MemorySource;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatThread {
  id: string;
  tenantId: string;
  title: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: string;
  tenantId: string;
  threadId: string;
  role: "user" | "assistant";
  content: string;
  provider: AiProviderMode | null;
  appliedMemoryIds: string[];
  extractedMemoryIds: string[];
  creditsCharged: number;
  createdAt: string;
}

export interface UsageLedgerEntry {
  id: string;
  tenantId: string;
  actorUserId: string;
  action: "chat_completion" | "plan_upgrade_grant" | "quota_reset";
  creditsDelta: number;
  balanceAfter: number;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface BillingEvent {
  id: string;
  eventId: string;
  tenantId: string;
  eventType: string;
  provider: BillingMode;
  amountCents: number;
  creditsGranted: number;
  signatureVerified: boolean;
  payload: Record<string, unknown>;
  processedAt: string;
}

export interface StoreSnapshot {
  tenants: Tenant[];
  memberships: Membership[];
  memoryFacts: MemoryFact[];
  chatThreads: ChatThread[];
  chatMessages: ChatMessage[];
  usageLedger: UsageLedgerEntry[];
  billingEvents: BillingEvent[];
}

export interface RuntimeModes {
  store: StoreMode;
  ai: AiProviderMode;
  billing: BillingMode;
}
