import { beforeEach, describe, expect, it } from "vitest";
import { POST as auditIsolationPost } from "@/app/api/audit/isolation/route";
import { POST as demoUpgradePost } from "@/app/api/billing/demo-upgrade/route";
import { DELETE as deleteMemoryRoute } from "@/app/api/memory/[id]/route";
import { GET as getMemoryRoute } from "@/app/api/memory/route";
import {
  RoleAuthorizationError,
  TenantIsolationError,
} from "@/lib/errors";
import {
  createInMemoryDemoStore,
  setWorkspaceStoreForTests,
  type LocalDemoStore,
} from "@/lib/store";
import type { ActorContext } from "@/lib/types";

const northstarOwner: ActorContext = {
  tenantId: "tenant-northstar",
  userId: "user-northstar-owner",
  role: "owner",
};

const northstarMember: ActorContext = {
  tenantId: "tenant-northstar",
  userId: "user-northstar-member",
  role: "member",
};

const solsticeOwner: ActorContext = {
  tenantId: "tenant-solstice",
  userId: "user-solstice-owner",
  role: "owner",
};

describe("Cross-tenant isolation and RBAC guards", () => {
  let store: LocalDemoStore;

  beforeEach(() => {
    store = createInMemoryDemoStore();
    setWorkspaceStoreForTests(store);
  });

  it("blocks Tenant A from reading Tenant B memory facts", async () => {
    await expect(
      store.listMemoryFacts(northstarOwner, "tenant-solstice")
    ).rejects.toBeInstanceOf(TenantIsolationError);

    const req = new Request(
      "http://localhost:3000/api/memory?tenantId=tenant-solstice",
      {
        headers: {
          "x-tenant-id": "tenant-northstar",
          "x-user-role": "owner",
        },
      }
    );
    const res = await getMemoryRoute(req);
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error.code).toBe("TENANT_ISOLATION_VIOLATION");
  });

  it("blocks Tenant A from deleting Tenant B memory facts", async () => {
    const solsticeFacts = await store.listMemoryFacts(solsticeOwner);
    expect(solsticeFacts.length).toBeGreaterThan(0);
    const targetId = solsticeFacts[0].id;

    await expect(
      store.deleteMemoryFact(northstarOwner, targetId)
    ).rejects.toBeInstanceOf(TenantIsolationError);

    const req = new Request(`http://localhost:3000/api/memory/${targetId}`, {
      method: "DELETE",
      headers: {
        "x-tenant-id": "tenant-northstar",
        "x-user-role": "owner",
      },
    });
    const res = await deleteMemoryRoute(req, {
      params: Promise.resolve({ id: targetId }),
    });
    expect(res.status).toBe(403);

    // Verify Tenant B's record is untouched.
    const afterFacts = await store.listMemoryFacts(solsticeOwner);
    expect(afterFacts.some((f) => f.id === targetId)).toBe(true);
  });

  it("blocks Tenant A from reading Tenant B chat threads", async () => {
    const solsticeThreads = await store.listThreads(solsticeOwner);
    expect(solsticeThreads.length).toBeGreaterThan(0);

    await expect(
      store.getThreadMessages(northstarOwner, solsticeThreads[0].id)
    ).rejects.toBeInstanceOf(TenantIsolationError);
  });

  it("returns HTTP 403 audit proof from /api/audit/isolation with redacted foreign resource ID", async () => {
    const solsticeFacts = await store.listMemoryFacts(solsticeOwner);
    expect(solsticeFacts.length).toBeGreaterThan(0);

    const req = new Request("http://localhost:3000/api/audit/isolation", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-northstar",
        "x-user-role": "owner",
      },
      body: JSON.stringify({ targetTenantId: "tenant-solstice" }),
    });

    const res = await auditIsolationPost(req);
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.probe.blocked).toBe(true);
    expect(json.probe.code).toBe("TENANT_ISOLATION_VIOLATION");
    expect(json.probe.actorTenantId).toBe("tenant-northstar");
    expect(json.probe.targetTenantId).toBe("tenant-solstice");
    expect(json.probe.attemptedTargetResource).toBe(
      "[redacted-foreign-resource]"
    );

    // Ensure no real foreign fact IDs leak in the 403 audit payload.
    const serialized = JSON.stringify(json);
    for (const foreignFact of solsticeFacts) {
      expect(serialized).not.toContain(foreignFact.id);
    }
    expect(serialized).not.toContain("fact-sc-");
  });

  it("enforces owner-only role for memory deletion and billing upgrades", async () => {
    const northstarFacts = await store.listMemoryFacts(northstarOwner);
    const ownFactId = northstarFacts[0].id;

    await expect(
      store.deleteMemoryFact(northstarMember, ownFactId)
    ).rejects.toBeInstanceOf(RoleAuthorizationError);

    const upgradeReq = new Request(
      "http://localhost:3000/api/billing/demo-upgrade",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-solstice",
          "x-user-role": "member",
        },
        body: JSON.stringify({}),
      }
    );
    const upgradeRes = await demoUpgradePost(upgradeReq);
    expect(upgradeRes.status).toBe(403);
    const json = await upgradeRes.json();
    expect(json.error.code).toBe("INSUFFICIENT_ROLE");
  });
});
