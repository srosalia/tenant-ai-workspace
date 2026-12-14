import { NextResponse } from "next/server";
import { getActiveAiProvider } from "./ai";
import { getActiveBillingMode } from "./billing";
import { AppError } from "./errors";
import { getWorkspaceStore } from "./store";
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

export function resolveActorContext(request: Request): ActorContext {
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

export function getRuntimeModes(): RuntimeModes {
  const store = getWorkspaceStore();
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

  const message =
    error instanceof Error ? error.message : "Unexpected server error.";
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
