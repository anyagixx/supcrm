// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define the bounded error surface and marker vocabulary of the M-063 PostgreSQL finance adapters.
// SCOPE: Error codes, typed error class, marker constants and value-free log helpers only.
// DEPENDS: M-002 foundation logger contract (structural); no database driver, no environment reads.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// PostgresFinanceError -> typed adapter error with one of the five V-M-063 codes
// POSTGRES_FINANCE_LOG_MARKERS -> fixed marker strings including the two required block markers
// logFinanceMarker -> safe marker-only logging that never receives values or payloads
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the five-code POSTGRESFINANCE_* error surface required by V-M-063.
// - Add the marker-only logger wrapper with the required READ_PROJECTION and CLAIM_RUN markers.
// END_CHANGE_SUMMARY

import type { DatabaseLogger } from "../../foundation/index";

export type PostgresFinanceErrorCode =
  | "POSTGRESFINANCE_INVALID_INPUT"
  | "POSTGRESFINANCE_POLICY_VIOLATION"
  | "POSTGRESFINANCE_NOT_FOUND"
  | "POSTGRESFINANCE_VERSION_CONFLICT"
  | "POSTGRESFINANCE_LOCK_UNAVAILABLE";

export class PostgresFinanceError extends Error {
  readonly code: PostgresFinanceErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: PostgresFinanceErrorCode,
    message: string,
    field?: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = field;
    this.cause = cause;
  }
}

export function invalidFinanceInput(field: string, requirement: string): never {
  throw new PostgresFinanceError(
    "POSTGRESFINANCE_INVALID_INPUT",
    `${field} ${requirement}`,
    field,
  );
}

export function financePolicyViolation(field: string, message: string): never {
  throw new PostgresFinanceError("POSTGRESFINANCE_POLICY_VIOLATION", message, field);
}

export function financeNotFound(field: string): never {
  throw new PostgresFinanceError(
    "POSTGRESFINANCE_NOT_FOUND",
    `${field} is not available inside the caller scope.`,
    field,
  );
}

export function financeVersionConflict(field: string): never {
  throw new PostgresFinanceError(
    "POSTGRESFINANCE_VERSION_CONFLICT",
    `${field} changed or no longer exists for the expected version.`,
    field,
  );
}

export function financeLockUnavailable(message: string): never {
  throw new PostgresFinanceError(
    "POSTGRESFINANCE_LOCK_UNAVAILABLE",
    message,
    "lease",
  );
}

export const POSTGRES_FINANCE_LOG_MARKERS = Object.freeze({
  readProjection: "[PostgresRepositoriesFinance][ReportingPorts][BLOCK_READ_PROJECTION]",
  claimRun: "[PostgresRepositoriesFinance][JobStore][BLOCK_CLAIM_RUN]",
  tenantScope: "[PostgresRepositoriesFinance][TenantScope][BLOCK_SET_SCOPE]",
  versionGuard: "[PostgresRepositoriesFinance][Repository][BLOCK_VERSION_GUARD]",
  outboxEnqueue: "[PostgresRepositoriesFinance][Outbox][BLOCK_ENQUEUE]",
  notificationDue: "[PostgresRepositoriesFinance][NotificationOutbox][BLOCK_LIST_DUE]",
  search: "[PostgresRepositoriesFinance][FileSearch][BLOCK_FTS_QUERY]",
});

export function logFinanceMarker(
  logger: DatabaseLogger | undefined,
  marker: string,
  message: string,
): void {
  try {
    logger?.info(`${marker} ${message}`);
  } catch {
    // Marker logging must never change a transaction outcome or expose an injected error.
  }
}
