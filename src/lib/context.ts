import { NextResponse } from "next/server";
import { getActiveAiProvider } from "./ai";
import { getActiveBillingMode } from "./billing";
import { AppError } from "./errors";
import { demoMode, sessionDatabase } from "./supabase";
import { getWorkspaceStore, SupabaseWorkspaceStore, type WorkspaceStore } from "./store";
import type { ActorContext, MemberRole, RuntimeModes } from "./types";

const DEFAULT_TENANT_ID = "tenant-northstar";
const DEFAULT_ROLE: MemberRole = "owner";

const DEMO_USERS: Record<string, Record<MemberRole, string>> = {
  "tenant-northstar": {
    owner: "user-northstar-owner",
    member: "user-northstar-member",
  },
  "tenant-solstice": {
    owner: "user-solstice-owner",
    member: "user-solstice-member",
  },
};

export function requireDemo() {
  if (!demoMode()) throw new AppError("Route unavailable.", 404, "NOT_FOUND");
}

export async function workspace(request: Request) {
  if (demoMode()) return { actor: demoActor(request), store: getWorkspaceStore() };

  const { client, userId } = await sessionDatabase(request);
  const tenantId = request.headers.get("x-tenant-id")?.trim();
  if (!tenantId) throw new AppError("Select a tenant.", 400, "TENANT_REQUIRED");
  const { data, error } = await client.from("memberships").select("role")
    .eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle();
  if (error) throw new AppError("Membership check unavailable.", 503, "MEMBERSHIP_ERROR");
  if (!data || (data.role !== "member" && data.role !== "owner")) {
    throw new AppError("Membership required.", 403, "MEMBERSHIP_REQUIRED");
  }
  const actor: ActorContext = { tenantId, userId, role: data.role };
  return { actor, store: new SupabaseWorkspaceStore(client) };
}

function demoActor(request: Request): ActorContext {
  const tenantHeader = request.headers.get("x-tenant-id")?.trim();
  const roleHeader = request.headers.get("x-user-role")?.trim();

  const tenantId = tenantHeader || DEFAULT_TENANT_ID;
  const role: MemberRole =
    roleHeader === "member" || roleHeader === "owner"
      ? roleHeader
      : DEFAULT_ROLE;

  const userId =
    request.headers.get("x-user-id")?.trim() ||
    DEMO_USERS[tenantId]?.[role] ||
    `user-${tenantId}-${role}`;

  return {
    tenantId,
    userId,
    role,
  };
}

export function getRuntimeModes(store: WorkspaceStore): RuntimeModes {
  return {
    store: store.mode,
    ai: getActiveAiProvider(),
    billing: getActiveBillingMode(),
  };
}

export function handleApiError(error: unknown): NextResponse {
  if (error instanceof AppError) {
    return NextResponse.json(
      {
        error: {
          code: error.code,
          message: error.message,
          statusCode: error.statusCode,
          details: error.details ?? {},
        },
      },
      { status: error.statusCode }
    );
  }

  const message = "Unexpected server error.";
  return NextResponse.json(
    {
      error: {
        code: "INTERNAL_SERVER_ERROR",
        message,
        statusCode: 500,
      },
    },
    { status: 500 }
  );
}
