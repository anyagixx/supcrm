// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define the closed, typed failure surface shared by every PostgreSQL core adapter.
// SCOPE: Error codes, error class and type guard only; no SQL, connection or logging code.
// DEPENDS: none (pure TypeScript).
// LINKS: docs/modules/M-061.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// POSTGRES_CORE_ERROR_CODES -> the four stable codes required by V-M-061
// PostgresCoreError -> typed adapter error carrying code, field, entity and version evidence
// PostgresCoreInputError/PolicyError/NotFoundError/VersionConflictError -> precise subclasses
// isPostgresCoreError -> structural guard used when mapping driver failures
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the four V-M-061 codes with fixed, SQL-free and table-free messages.
// - Carry expected/actual versions only as structured metadata, never inside the message.
// END_CHANGE_SUMMARY

export const POSTGRES_CORE_ERROR_CODES = Object.freeze([
  "POSTGRESCORE_INVALID_INPUT",
  "POSTGRESCORE_POLICY_VIOLATION",
  "POSTGRESCORE_NOT_FOUND",
  "POSTGRESCORE_VERSION_CONFLICT",
] as const);

export type PostgresCoreErrorCode = (typeof POSTGRES_CORE_ERROR_CODES)[number];

export interface PostgresCoreErrorOptions {
  readonly field?: string;
  readonly entity?: string;
  readonly reason?: string;
  readonly expectedVersion?: bigint;
  readonly actualVersion?: bigint;
  readonly cause?: unknown;
}

export class PostgresCoreError extends Error {
  readonly code: PostgresCoreErrorCode;
  readonly field: string | undefined;
  readonly entity: string | undefined;
  readonly reason: string | undefined;
  readonly expectedVersion: bigint | undefined;
  readonly actualVersion: bigint | undefined;
  override readonly cause: unknown;

  constructor(
    code: PostgresCoreErrorCode,
    message: string,
    options: PostgresCoreErrorOptions = {},
  ) {
    super(message);
    this.name = "PostgresCoreError";
    this.code = code;
    this.field = options.field;
    this.entity = options.entity;
    this.reason = options.reason;
    this.expectedVersion = options.expectedVersion;
    this.actualVersion = options.actualVersion;
    this.cause = options.cause;
  }
}

export class PostgresCoreInputError extends PostgresCoreError {
  constructor(message = "The repository input is invalid.", options: PostgresCoreErrorOptions = {}) {
    super("POSTGRESCORE_INVALID_INPUT", message, options);
    this.name = "PostgresCoreInputError";
  }
}

export class PostgresCorePolicyError extends PostgresCoreError {
  constructor(message = "The requested operation is outside the repository scope.", options: PostgresCoreErrorOptions = {}) {
    super("POSTGRESCORE_POLICY_VIOLATION", message, options);
    this.name = "PostgresCorePolicyError";
  }
}

export class PostgresCoreNotFoundError extends PostgresCoreError {
  constructor(message = "The record was not found in the repository scope.", options: PostgresCoreErrorOptions = {}) {
    super("POSTGRESCORE_NOT_FOUND", message, options);
    this.name = "PostgresCoreNotFoundError";
  }
}

export class PostgresCoreVersionConflictError extends PostgresCoreError {
  constructor(options: PostgresCoreErrorOptions = {}) {
    super(
      "POSTGRESCORE_VERSION_CONFLICT",
      "The record changed after it was read.",
      options,
    );
    this.name = "PostgresCoreVersionConflictError";
  }
}

export function isPostgresCoreError(value: unknown): value is PostgresCoreError {
  return value instanceof PostgresCoreError;
}
