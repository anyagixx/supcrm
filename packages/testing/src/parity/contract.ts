// START_CONTRACT: parity contract primitives
// INPUTS: Untrusted caller input and an optional marker-only logger.
// OUTPUTS: Typed parity errors, fixed log markers and narrow validation helpers.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed input; PARITYVERIFICATION_POLICY_VIOLATION
//         for a fail-closed parity policy decision.
// INVARIANT: Markers are static; no parity log line ever contains values, identities or payloads.
// END_CONTRACT: parity contract primitives

export const PARITY_SCHEMA_VERSION = "1.0.0" as const;

/**
 * Fixed, value-free markers. V-M-056 requires the scenario and isolation markers;
 * the remaining markers follow the same `[Module][Function][BLOCK_NAME]` shape.
 */
export const PARITY_LOG_MARKERS = Object.freeze({
  inventory:
    "[ParityVerification][MetadataInventory][BLOCK_INVENTORY_DUMP]",
  coverage:
    "[ParityVerification][CoverageRegistry][BLOCK_VALIDATE_COVERAGE]",
  scenario:
    "[ParityVerification][GoldenScenarioRunner][BLOCK_COMPARE_SCENARIO]",
  report:
    "[ParityVerification][ReportSnapshotComparator][BLOCK_COMPARE_REPORT]",
  security:
    "[ParityVerification][SecuritySuite][BLOCK_TEST_ISOLATION]",
  reconciliation:
    "[ParityVerification][MigrationReconciliation][BLOCK_RECONCILE_MIGRATION]",
  gate: "[ParityVerification][ParitySuite][BLOCK_EVALUATE_GATE]",
});

export type ParityLogMarker =
  (typeof PARITY_LOG_MARKERS)[keyof typeof PARITY_LOG_MARKERS];

export type ParityVerificationErrorCode =
  | "PARITYVERIFICATION_INVALID_INPUT"
  | "PARITYVERIFICATION_POLICY_VIOLATION";

export interface ParityErrorOptions {
  readonly field?: string;
  readonly details?: Readonly<Record<string, string | number | boolean>>;
}

export class ParityVerificationError extends Error {
  readonly code: ParityVerificationErrorCode;
  readonly field: string | undefined;
  readonly details: Readonly<Record<string, string | number | boolean>>;

  constructor(
    code: ParityVerificationErrorCode,
    message: string,
    options: ParityErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.details = Object.freeze({ ...(options.details ?? {}) });
  }
}

export class InvalidParityInputError extends ParityVerificationError {
  constructor(field: string, message: string) {
    super("PARITYVERIFICATION_INVALID_INPUT", message, { field });
  }
}

export class ParityPolicyViolationError extends ParityVerificationError {
  constructor(message: string, options: ParityErrorOptions = {}) {
    super("PARITYVERIFICATION_POLICY_VIOLATION", message, options);
  }
}

export function isParityVerificationError(
  value: unknown,
): value is ParityVerificationError {
  return value instanceof ParityVerificationError;
}

/** Marker-only logger: parity never logs counts, identities or payload values. */
export interface ParityLogger {
  readonly info: (message: string) => void;
}

export const NOOP_PARITY_LOGGER: ParityLogger = Object.freeze({
  info: (): void => undefined,
});

export function resolveParityLogger(logger?: ParityLogger): ParityLogger {
  if (logger === undefined) {
    return NOOP_PARITY_LOGGER;
  }
  if (
    logger === null ||
    typeof logger !== "object" ||
    typeof logger.info !== "function"
  ) {
    throw new InvalidParityInputError(
      "logger",
      "logger must provide an info() function.",
    );
  }
  return logger;
}

/**
 * Emits exactly one static marker. The marker is validated against the frozen
 * table so a caller can never smuggle a dynamic value into the log.
 */
export function logParityMarker(
  logger: ParityLogger,
  marker: ParityLogMarker,
): void {
  const known = Object.values(PARITY_LOG_MARKERS);
  if (!known.includes(marker)) {
    throw new InvalidParityInputError(
      "marker",
      "marker must be one of the fixed parity markers.",
    );
  }
  logger.info(marker);
}

export function failInvalid(field: string, requirement: string): never {
  throw new InvalidParityInputError(
    field,
    `${field} ${requirement}`,
  );
}

export function failPolicy(
  message: string,
  options: ParityErrorOptions = {},
): never {
  throw new ParityPolicyViolationError(message, options);
}

export function requireRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

export function requireArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  return value;
}

export function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    failInvalid(field, "must be a non-empty string.");
  }
  return value;
}

export function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

export function requireNonNegativeInteger(
  value: unknown,
  field: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    failInvalid(field, "must be a non-negative safe integer.");
  }
  return value;
}

export function requireFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    failInvalid(field, "must be a finite number.");
  }
  return value;
}

/** Codepoint comparison keeps ordering deterministic across platforms. */
export function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function freezeRecord<T extends Record<string, unknown>>(
  value: T,
): Readonly<T> {
  return Object.freeze(value);
}
