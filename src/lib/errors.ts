export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class TenantIsolationError extends AppError {
  constructor(
    actorTenantId: string,
    recordTenantId: string,
    resourceLabel: string
  ) {
    super(
      `Cross-tenant access denied: tenant "${actorTenantId}" cannot access ${resourceLabel} owned by "${recordTenantId}".`,
      403,
      "TENANT_ISOLATION_VIOLATION",
      {
        actorTenantId,
        targetTenantId: recordTenantId,
        resource: resourceLabel,
        policy: "rls_tenant_scope_guard",
      }
    );
  }
}

export class RoleAuthorizationError extends AppError {
  constructor(actorRole: string, requiredRole: string, actionLabel: string) {
    super(
      `Role "${actorRole}" cannot perform "${actionLabel}". Required role: "${requiredRole}".`,
      403,
      "INSUFFICIENT_ROLE",
      {
        actorRole,
        requiredRole,
        action: actionLabel,
      }
    );
  }
}

export class QuotaExceededError extends AppError {
  constructor(
    tenantId: string,
    creditsUsed: number,
    creditLimit: number,
    requiredCredits: number
  ) {
    super(
      `Monthly credit quota reached (${creditsUsed}/${creditLimit} used, ${requiredCredits} required). Upgrade to the Pro plan for 5,000 credits.`,
      402,
      "CREDIT_QUOTA_EXCEEDED",
      {
        tenantId,
        creditsUsed,
        creditLimit,
        requiredCredits,
        upgradePlan: "pro",
        upgradeCredits: 5000,
        upgradePriceUsd: 49,
      }
    );
  }
}

export class NotFoundError extends AppError {
  constructor(resourceLabel: string, id: string) {
    super(`${resourceLabel} "${id}" was not found.`, 404, "NOT_FOUND", {
      resource: resourceLabel,
      id,
    });
  }
}

export class InvalidSignatureError extends AppError {
  constructor(reason: string) {
    super(`Webhook signature verification failed: ${reason}`, 401, "INVALID_WEBHOOK_SIGNATURE", {
      reason,
    });
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 400, "VALIDATION_ERROR", details);
  }
}
