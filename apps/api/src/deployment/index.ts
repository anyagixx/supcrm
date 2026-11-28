// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Package, deploy, migrate, smoke-test, monitor and roll back the SUP web replacement safely.
// SCOPE: A reviewed environment-config gate that accepts schema-validated plain values and opaque
//        secret references only; a typed blocking preflight over backup freshness/checksum, the M-056
//        parity gate, the M-005/M-006 migration plan, smoke/health registry composition and the
//        rollback checkpoint; a canonical eight-step release plan with per-step preconditions,
//        timeouts and an explicit abort policy; a write-frozen cutover that applies migrations,
//        replays delta imports idempotently, deploys the application, runs health and role-based
//        smoke checks and reconciles exact totals with zero tolerance before unfreezing; a
//        documented application -> data-restore -> unfreeze/announce rollback that refuses unsafe
//        preconditions and reports a typed divergence check; structured secret-free deployment
//        events, append-only audit evidence and a health snapshot. Every side effect arrives through
//        an injected port; in-memory fakes make the tests deterministic and I/O-free.
// DEPENDS: M-002 Clock/DatabaseLogger/UtcTimestamp conventions only (no PostgreSQL, filesystem,
//          network or Node-only import). M-004 reviewed configuration and feature/switch state,
//          M-006 migration runner plus delta-import reconciliation, M-054 operator/audit conventions
//          and M-056 parity gate are consumed through structural ports so this module never imports
//          their implementations. The canonical M-003 thirteen-permission vocabulary is mirrored
//          structurally (as M-054/M-055/M-006 do) so no ad-hoc operator permission can be invented.
// LINKS: docs/modules/M-057.xml; docs/verification/V-M-057.xml; UC-020; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// DeploymentCutoverError/DEPLOYMENT_CUTOVER_ERROR_CODES -> typed closed input/policy/step failure surface.
// DEPLOYMENT_PERMISSIONS/DEPLOYMENT_INTERNAL_ROLES/assertDeploymentAdministrator -> canonical admin gate.
// DEPLOYMENT_LOG_MARKERS/createCapturingDeploymentLogger -> fixed [DeploymentCutover][...][BLOCK_...] markers.
// DEPLOYMENT_ENVIRONMENTS/DEPLOYMENT_*_CONFIG_KEYS/validateEnvironmentConfig -> reviewed, secret-reference-only config.
// planSecretProvisioning -> resolves only opaque references into deployment artifact provisioning requests.
// DeploymentBackupEvidence/BackupServicePort/inspectBackupEvidence -> freshness, completeness and checksum gate.
// DEPLOYMENT_PARITY_STAGES/ParityGateProvider/inspectParityGate -> M-056 gate pass and stage completeness.
// DeploymentMigrationPlan/MigrationRunnerPort/inspectMigrationPlan -> M-005 crosswalk + M-006 schema plan gate.
// DeploymentReconciliationFigure/reconcileDeploymentTotals -> exact decimal-string reconciliation, zero tolerance.
// DeltaImportBatch/DeltaImportOrchestratorPort/createInMemoryDeltaImportOrchestrator -> idempotent replay port/fake.
// WriteFreezeState/WriteFreezeSwitchPort/createInMemoryWriteFreezeSwitch -> write-freeze enforcement port/fake.
// HealthCheckDefinition/HealthCheckService/createHealthCheckService -> injected health-check registry and service.
// SmokeCheckDefinition/SmokeTestRegistry/createSmokeTestRegistry -> five mandatory role-based smoke checks.
// DeploymentApplicationPort/DeploymentRollbackExecutorPort/createInMemory* -> deploy and ordered reversal ports/fakes.
// DeploymentMetricEvent/DeploymentMetricsSink/DeploymentAuditEntry/DeploymentAuditSink -> secret-free monitoring evidence.
// ReleaseStep/ReleasePlan/createReleasePlan/validateReleasePlan -> canonical ordered release model.
// DeploymentPreflightReport/preflight -> typed blocking findings that abort before any mutation.
// CutoverRunbook/DeploymentCutoverResult/createCutoverRunbook -> stepwise cutover with rollback on failure.
// RollbackService/DeploymentRollbackResult/createRollbackService -> documented reversal with divergence refusal.
// DeploymentService/createDeploymentService -> composition root, plan factory and health snapshot.
// createInMemory*/createCapturingDeploymentLogger -> deterministic, I/O-free test doubles.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-057 initial implementation.
// - Contract refined under the approved implementation policy: typed error codes, release/result
//   types and the four annotated public interfaces are stated below. Purpose, scope, dependencies
//   and architecture are unchanged.
// - Environment configuration is schema-validated against an allowlisted key set. Required keys
//   must carry plain values; credential keys must carry a `vault://` reference and a raw
//   credential-looking value is rejected with DEPLOYMENTCUTOVER_SECRET_VALUE_REJECTED. A reviewed
//   change reference is mandatory and SUP_ENVIRONMENT/SUP_VERSION must agree with the document.
//   planSecretProvisioning emits references only, so a deployment artifact never carries a credential value.
// - Preflight is read-only and collects typed blocking findings for config, backup freshness and
//   checksum verification, parity gate/stage completeness, migration plan/crosswalk presence and
//   smoke/health registry composition. Any blocking finding returns outcome `aborted` before the
//   migration, freeze, delta-import, deploy or rollback ports are touched.
// - The release plan is fixed to the reviewed eight-step order
//   (preflight, backup-verification, migration, delta-import/write-freeze, app-deploy,
//   smoke-tests, reconciliation, unfreeze) with per-step preconditions, timeouts and abort policy.
//   Preflight/backup/migration/unfreeze failures abort; delta/deploy/smoke/reconciliation failures
//   trigger the documented rollback.
// - Delta import is idempotent by batch id: a replay imports nothing, is reported as `replay`, and
//   never duplicates effects. Totals are compared as exact decimal strings against expected figures
//   with zero tolerance; a single missing/extra/value difference fails reconciliation and prevents
//   unfreeze.
// - Smoke tests cover exactly the five required kinds (health endpoint, auth, key read paths, job
//   scheduler, storage). A failed health or smoke check triggers
//   rollbackApplication -> restoreData (verified) -> unfreeze -> announce.
// - Rollback refuses to start when writes are not frozen, when blocked write attempts were observed
//   during the freeze, when there is no deployed application, or when the checkpoint figures are
//   missing; the typed refusal explains the likely divergence. Restored figures must match the
//   checkpoint exactly or the result is `diverged` and the system stays frozen.
// - Monitoring emits fixed structured events/metrics and audit entries with plan/deployment/step
//   identifiers only; no secret values, actor identities, payloads or raw errors. Logging is
//   marker-only and the two markers required by V-M-057 are emitted by the named functions.
// - No dump artifact is referenced by this module, so no new dump evidence was read for M-057.
// - Deferred: real PostgreSQL migration/backup/delta adapters, the M-007 composition wiring, the
//   M-004 feature-flag-backed switch adapter, M-054 audit persistence and a production monitoring
//   sink. Tests use injected fakes only and perform no real IO.
// END_CHANGE_SUMMARY

import { SYSTEM_CLOCK, toUtcTimestamp } from "@sup/data/foundation";
import type { Clock, DatabaseLogger, UtcTimestamp } from "@sup/data/foundation";

/* ------------------------------------------------------------------------------------------------
 * Closed failure surface
 * ---------------------------------------------------------------------------------------------- */

export const DEPLOYMENT_CUTOVER_ERROR_CODES = Object.freeze([
  "DEPLOYMENTCUTOVER_INVALID_INPUT",
  "DEPLOYMENTCUTOVER_POLICY_VIOLATION",
  "DEPLOYMENTCUTOVER_PREFLIGHT_BLOCKED",
  "DEPLOYMENTCUTOVER_STEP_FAILED",
  "DEPLOYMENTCUTOVER_STEP_TIMEOUT",
  "DEPLOYMENTCUTOVER_FREEZE_NOT_ENFORCED",
  "DEPLOYMENTCUTOVER_RECONCILIATION_MISMATCH",
  "DEPLOYMENTCUTOVER_SMOKE_TEST_FAILED",
  "DEPLOYMENTCUTOVER_HEALTH_CHECK_FAILED",
  "DEPLOYMENTCUTOVER_ROLLBACK_REFUSED",
  "DEPLOYMENTCUTOVER_ROLLBACK_DIVERGENCE",
  "DEPLOYMENTCUTOVER_SECRET_VALUE_REJECTED",
  "DEPLOYMENTCUTOVER_PERMISSION_NOT_CANONICAL",
] as const);

export type DeploymentCutoverErrorCode =
  (typeof DEPLOYMENT_CUTOVER_ERROR_CODES)[number];

export interface DeploymentCutoverErrorOptions {
  readonly field?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly findings?: readonly DeploymentPreflightFinding[] | undefined;
  readonly cause?: unknown;
}

export class DeploymentCutoverError extends Error {
  readonly code: DeploymentCutoverErrorCode;
  readonly field: string | null;
  readonly reason: string | null;
  readonly findings: readonly DeploymentPreflightFinding[];
  override readonly cause: unknown;

  constructor(
    code: DeploymentCutoverErrorCode,
    message: string,
    options: DeploymentCutoverErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field ?? null;
    this.reason = options.reason ?? null;
    this.findings = Object.freeze([...(options.findings ?? [])]);
    this.cause = options.cause;
  }
}

export function isDeploymentCutoverError(
  value: unknown,
  code?: DeploymentCutoverErrorCode,
): value is DeploymentCutoverError {
  return (
    value instanceof DeploymentCutoverError &&
    (code === undefined || value.code === code)
  );
}

function failInvalid(field: string, reason: string): never {
  throw new DeploymentCutoverError(
    "DEPLOYMENTCUTOVER_INVALID_INPUT",
    "The deployment input is invalid.",
    { field, reason },
  );
}

function failPolicy(field: string, reason: string): never {
  throw new DeploymentCutoverError(
    "DEPLOYMENTCUTOVER_POLICY_VIOLATION",
    "The deployment policy denies the operation.",
    { field, reason },
  );
}

function failSecretValue(field: string): never {
  throw new DeploymentCutoverError(
    "DEPLOYMENTCUTOVER_SECRET_VALUE_REJECTED",
    "A raw credential value is not accepted; use an opaque secret reference.",
    { field, reason: "raw-secret-value" },
  );
}

/* ------------------------------------------------------------------------------------------------
 * Canonical M-003 operator vocabulary (mirrored structurally; no M-003 import in M-057)
 * ---------------------------------------------------------------------------------------------- */

/** Exact canonical M-003 permission vocabulary (thirteen values). */
export const DEPLOYMENT_PERMISSIONS = Object.freeze([
  "task:read",
  "task:create",
  "task:update",
  "task:comment",
  "task:assign",
  "project:read",
  "project:create",
  "project:update",
  "user:manage",
  "payroll:read",
  "rate:read",
  "taxId:read",
  "internalComment:read",
] as const);

export type DeploymentPermission = (typeof DEPLOYMENT_PERMISSIONS)[number];

/** Exact canonical M-003 internal role vocabulary (eight values). */
export const DEPLOYMENT_INTERNAL_ROLES = Object.freeze([
  "administrator",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "auditor",
  "viewer",
] as const);

export type DeploymentRole = (typeof DEPLOYMENT_INTERNAL_ROLES)[number];

const DEPLOYMENT_PERMISSION_SET: ReadonlySet<string> = new Set(
  DEPLOYMENT_PERMISSIONS,
);
const DEPLOYMENT_ROLE_SET: ReadonlySet<string> = new Set(
  DEPLOYMENT_INTERNAL_ROLES,
);

/** A cutover is an operator action; the canonical administrator gate is the only accepted one. */
export const DEPLOYMENT_REQUIRED_ROLE: DeploymentRole = "administrator";
export const DEPLOYMENT_REQUIRED_PERMISSION: DeploymentPermission =
  "user:manage";
export const DEPLOYMENT_ACTOR_KINDS = Object.freeze([
  "internal",
  "service",
] as const);
export type DeploymentActorKind = (typeof DEPLOYMENT_ACTOR_KINDS)[number];

export interface DeploymentActor {
  readonly id: string;
  readonly kind: DeploymentActorKind;
  readonly roles: readonly DeploymentRole[];
  readonly permissions: readonly DeploymentPermission[];
}

/**
 * Fail-closed operator gate. Client actors are refused by kind, ad-hoc permissions or roles are
 * refused as non-canonical, and the administrator role plus user:manage are mandatory.
 */
export function assertDeploymentAdministrator(
  value: unknown,
): DeploymentActor {
  const record = requireRecord(value, "actor");
  assertAllowedKeys(record, ["id", "kind", "roles", "permissions"], "actor");
  const id = requireIdentifier(record["id"], "actor.id");
  const kind = requireActorKind(record["kind"]);
  const roles = requireStringArray(record["roles"], "actor.roles");
  const permissions = requireStringArray(
    record["permissions"],
    "actor.permissions",
  );
  for (const role of roles) {
    if (!DEPLOYMENT_ROLE_SET.has(role)) {
      failPolicy("actor.roles", "non-canonical-role");
    }
  }
  for (const permission of permissions) {
    if (!DEPLOYMENT_PERMISSION_SET.has(permission)) {
      throw new DeploymentCutoverError(
        "DEPLOYMENTCUTOVER_PERMISSION_NOT_CANONICAL",
        "The operator permission is not part of the canonical vocabulary.",
        { field: "actor.permissions", reason: "non-canonical-permission" },
      );
    }
  }
  if (!roles.includes(DEPLOYMENT_REQUIRED_ROLE)) {
    failPolicy("actor.roles", "administrator-required");
  }
  if (!permissions.includes(DEPLOYMENT_REQUIRED_PERMISSION)) {
    failPolicy("actor.permissions", "user-manage-required");
  }
  return Object.freeze({
    id,
    kind,
    roles: Object.freeze([...roles] as DeploymentRole[]),
    permissions: Object.freeze([...permissions] as DeploymentPermission[]),
  });
}

/* ------------------------------------------------------------------------------------------------
 * Marker-only logging
 * ---------------------------------------------------------------------------------------------- */

export const DEPLOYMENT_LOG_MARKERS = Object.freeze({
  verifyReadiness:
    "[DeploymentCutover][CutoverRunbook][BLOCK_VERIFY_READINESS]",
  restoreCheckpoint:
    "[DeploymentCutover][RollbackService][BLOCK_RESTORE_CHECKPOINT]",
  validateConfig:
    "[DeploymentCutover][EnvironmentConfigLoader][BLOCK_VALIDATE_CONFIG]",
  executeStep: "[DeploymentCutover][CutoverRunbook][BLOCK_EXECUTE_STEP]",
  freezeWrites:
    "[DeploymentCutover][WriteFreezeSwitch][BLOCK_FREEZE_WRITES]",
  importDelta:
    "[DeploymentCutover][DeltaImportOrchestrator][BLOCK_IMPORT_DELTA]",
  reconcileTotals:
    "[DeploymentCutover][CutoverRunbook][BLOCK_RECONCILE_TOTALS]",
  runSmoke: "[DeploymentCutover][SmokeTestRegistry][BLOCK_RUN_SMOKE_TESTS]",
  checkHealth:
    "[DeploymentCutover][HealthCheckService][BLOCK_CHECK_HEALTH]",
  rollback: "[DeploymentCutover][RollbackService][BLOCK_ROLLBACK]",
  emitEvent: "[DeploymentCutover][DeploymentMetricsSink][BLOCK_EMIT_EVENT]",
  audit: "[DeploymentCutover][DeploymentAuditSink][BLOCK_APPEND_AUDIT]",
} as const);

export type DeploymentLogMarker =
  (typeof DEPLOYMENT_LOG_MARKERS)[keyof typeof DEPLOYMENT_LOG_MARKERS];

const ALL_DEPLOYMENT_MARKERS: ReadonlySet<string> = new Set(
  Object.values(DEPLOYMENT_LOG_MARKERS),
);

export type DeploymentLogger = DatabaseLogger;

const NOOP_DEPLOYMENT_LOGGER: DeploymentLogger = Object.freeze({
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
});

function resolveLogger(logger?: DeploymentLogger): DeploymentLogger {
  return logger ?? NOOP_DEPLOYMENT_LOGGER;
}

function logMarker(logger: DeploymentLogger, marker: DeploymentLogMarker): void {
  try {
    logger.info(marker);
  } catch {
    // Logging must never change deployment state or expose an injected error.
  }
}

export interface CapturingDeploymentLogger {
  readonly logger: DeploymentLogger;
  readonly entries: readonly string[];
}

/** Deterministic logger for tests and local composition; records fixed markers only. */
export function createCapturingDeploymentLogger(): CapturingDeploymentLogger {
  const entries: string[] = [];
  return {
    logger: {
      info: (message: string) => {
        entries.push(message);
      },
      warn: (message: string) => {
        entries.push(message);
      },
      error: (message: string) => {
        entries.push(message);
      },
    },
    entries,
  };
}

export function isDeclaredDeploymentMarker(value: string): boolean {
  return ALL_DEPLOYMENT_MARKERS.has(value);
}

/* ------------------------------------------------------------------------------------------------
 * Validation primitives
 * ---------------------------------------------------------------------------------------------- */

type UnknownRecord = Readonly<Record<string, unknown>>;

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const CHECKSUM_PATTERN = /^[a-f0-9]{64}$/i;
const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/;
const MAX_TEXT_LENGTH = 512;
const MAX_STEP_TIMEOUT_MS = 600_000;

// Mirrors M-012's opaque vault grammar exactly so a reference accepted here is safe there.
const VAULT_REFERENCE_PATTERN =
  /^vault:\/\/[a-z][a-z0-9-]{0,31}(?:\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}){1,8}$/;
const URL_CREDENTIAL_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/;
const CREDENTIAL_ASSIGNMENT_PATTERN =
  /(?:^|[;\s])(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|connectionstring)\s*[:=]/i;
const BEARER_PATTERN = /^Bearer\s+\S+/i;
const BASIC_PATTERN = /^Basic\s+[A-Za-z0-9+/=]{8,}$/i;
const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const OPAQUE_TOKEN_PATTERN = /^[A-Za-z0-9+/=_-]{40,}$/;
const JWT_PATTERN = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./;

/** Mirrors M-012's raw-credential classifier; the value itself is never echoed in an error. */
function looksLikeRawCredential(value: string): boolean {
  return (
    URL_CREDENTIAL_PATTERN.test(value) ||
    CREDENTIAL_ASSIGNMENT_PATTERN.test(value) ||
    BEARER_PATTERN.test(value) ||
    BASIC_PATTERN.test(value) ||
    PRIVATE_KEY_PATTERN.test(value) ||
    OPAQUE_TOKEN_PATTERN.test(value) ||
    JWT_PATTERN.test(value)
  );
}

function requireRecord(value: unknown, field: string): UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    failInvalid(field, "must-be-object");
  }
  return value as UnknownRecord;
}

function assertAllowedKeys(
  record: UnknownRecord,
  allowed: readonly string[],
  field: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      failInvalid(field, "unsupported-field");
    }
  }
}

function requireArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must-be-array");
  }
  return value;
}

function requireText(
  value: unknown,
  field: string,
  maxLength = MAX_TEXT_LENGTH,
): string {
  if (typeof value !== "string" || value.length === 0) {
    failInvalid(field, "must-be-non-empty-string");
  }
  if (value.length > maxLength) {
    failInvalid(field, "too-long");
  }
  if (value !== value.trim()) {
    failInvalid(field, "surrounding-whitespace");
  }
  if (CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid(field, "control-character");
  }
  return value;
}

function optionalText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return requireText(value, field);
}

function requireIdentifier(value: unknown, field: string): string {
  const text = requireText(value, field, 128);
  if (!IDENTIFIER_PATTERN.test(text)) {
    failInvalid(field, "invalid-identifier");
  }
  return text;
}

function requireSemver(value: unknown, field: string): string {
  const text = requireText(value, field, 64);
  if (!SEMVER_PATTERN.test(text)) {
    failInvalid(field, "invalid-version");
  }
  return text;
}

function requireChecksum(value: unknown, field: string): string {
  const text = requireText(value, field, 64);
  if (!CHECKSUM_PATTERN.test(text)) {
    failInvalid(field, "invalid-checksum");
  }
  return text.toLowerCase();
}

function requireStringArray(
  value: unknown,
  field: string,
): readonly string[] {
  const items = requireArray(value, field);
  return items.map((item, index) => requireText(item, `${field}[${index}]`, 128));
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must-be-boolean");
  }
  return value;
}

function requireIntegerInRange(
  value: unknown,
  field: string,
  minimum: number,
  maximum: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    failInvalid(field, "out-of-range");
  }
  return value;
}

function requireActorKind(value: unknown): DeploymentActorKind {
  if (value === "internal" || value === "service") return value;
  failPolicy("actor.kind", "client-actor-denied");
}

function nowIso(clock: Clock): UtcTimestamp {
  return toUtcTimestamp(clock.now());
}

function isIsoTimestamp(value: string): boolean {
  return !Number.isNaN(Date.parse(value));
}

/* ------------------------------------------------------------------------------------------------
 * Exact figures and zero-tolerance reconciliation
 * ---------------------------------------------------------------------------------------------- */

export interface DeploymentReconciliationFigure {
  readonly objectKind: string;
  readonly metric: string;
  /** Exact integer or decimal string; never a JavaScript number. */
  readonly value: string;
}

export type DeploymentReconciliationDifferenceKind =
  | "missing"
  | "extra"
  | "value-mismatch"
  | "duplicate";

export interface DeploymentReconciliationDifference {
  readonly kind: DeploymentReconciliationDifferenceKind;
  readonly objectKind: string;
  readonly metric: string;
  readonly expected: string | null;
  readonly actual: string | null;
  readonly message: string;
}

export interface DeploymentReconciliation {
  readonly passed: boolean;
  readonly expectedCount: number;
  readonly actualCount: number;
  readonly matched: number;
  readonly differences: readonly DeploymentReconciliationDifference[];
}

function figureKey(figure: DeploymentReconciliationFigure): string {
  return `${figure.objectKind}\u0000${figure.metric}`;
}

function readFigure(
  value: unknown,
  field: string,
): DeploymentReconciliationFigure {
  const record = requireRecord(value, field);
  assertAllowedKeys(record, ["objectKind", "metric", "value"], field);
  const objectKind = requireText(record["objectKind"], `${field}.objectKind`, 96);
  const metric = requireText(record["metric"], `${field}.metric`, 96);
  const figureValue = requireText(record["value"], `${field}.value`, 64);
  if (!DECIMAL_PATTERN.test(figureValue)) {
    failInvalid(`${field}.value`, "non-canonical-number");
  }
  return Object.freeze({ objectKind, metric, value: figureValue });
}

export function normalizeReconciliationFigures(
  value: unknown,
  field = "figures",
): readonly DeploymentReconciliationFigure[] {
  const items = requireArray(value, field);
  return Object.freeze(
    items.map((item, index) => readFigure(item, `${field}[${index}]`)),
  );
}

function difference(
  kind: DeploymentReconciliationDifferenceKind,
  figure: { readonly objectKind: string; readonly metric: string },
  message: string,
  expected: string | null,
  actual: string | null,
): DeploymentReconciliationDifference {
  return Object.freeze({
    kind,
    objectKind: figure.objectKind,
    metric: figure.metric,
    expected,
    actual,
    message,
  });
}

/**
 * Exact decimal-string comparison. A single missing, extra, duplicate or value difference fails;
 * there is no tolerance band and no numeric coercion.
 */
// START_CONTRACT: reconcileDeploymentTotals
// INPUTS: Expected reviewed figures and imported/restored figures as exact decimal strings.
// OUTPUTS: Typed zero-tolerance reconciliation with actionable differences.
// ERRORS: DEPLOYMENTCUTOVER_INVALID_INPUT for malformed figures or duplicate keys.
// INVARIANT: Only an exact match for every expected figure can pass.
// END_CONTRACT: reconcileDeploymentTotals
export function reconcileDeploymentTotals(
  expectedValue: unknown,
  actualValue: unknown,
): DeploymentReconciliation {
  const expected = normalizeReconciliationFigures(expectedValue, "expected");
  const actual = normalizeReconciliationFigures(actualValue, "actual");

  const differences: DeploymentReconciliationDifference[] = [];
  const expectedByKey = new Map<string, DeploymentReconciliationFigure>();
  for (const figure of expected) {
    const key = figureKey(figure);
    if (expectedByKey.has(key)) {
      differences.push(
        difference(
          "duplicate",
          figure,
          "The expected figure list repeats the same object kind and metric.",
          figure.value,
          null,
        ),
      );
      continue;
    }
    expectedByKey.set(key, figure);
  }

  const actualByKey = new Map<string, DeploymentReconciliationFigure>();
  for (const figure of actual) {
    const key = figureKey(figure);
    if (actualByKey.has(key)) {
      differences.push(
        difference(
          "duplicate",
          figure,
          "The actual figure list repeats the same object kind and metric.",
          null,
          figure.value,
        ),
      );
      continue;
    }
    actualByKey.set(key, figure);
  }

  let matched = 0;
  for (const [key, expectedFigure] of expectedByKey) {
    const actualFigure = actualByKey.get(key);
    if (actualFigure === undefined) {
      differences.push(
        difference(
          "missing",
          expectedFigure,
          "The expected figure is absent from the reconciled totals.",
          expectedFigure.value,
          null,
        ),
      );
      continue;
    }
    if (actualFigure.value !== expectedFigure.value) {
      differences.push(
        difference(
          "value-mismatch",
          expectedFigure,
          "The reconciled value differs from the expected value.",
          expectedFigure.value,
          actualFigure.value,
        ),
      );
      continue;
    }
    matched += 1;
  }
  for (const [key, actualFigure] of actualByKey) {
    if (!expectedByKey.has(key)) {
      differences.push(
        difference(
          "extra",
          actualFigure,
          "The reconciled totals contain a figure with no expectation.",
          null,
          actualFigure.value,
        ),
      );
    }
  }

  return Object.freeze({
    passed: differences.length === 0,
    expectedCount: expectedByKey.size,
    actualCount: actualByKey.size,
    matched,
    differences: Object.freeze(differences),
  });
}

/* ------------------------------------------------------------------------------------------------
 * Reviewed environment configuration (schema validation and secret references only)
 * ---------------------------------------------------------------------------------------------- */

export const DEPLOYMENT_ENVIRONMENTS = Object.freeze([
  "staging",
  "production",
] as const);

export type DeploymentEnvironment = (typeof DEPLOYMENT_ENVIRONMENTS)[number];

function parseEnvironment(value: unknown): DeploymentEnvironment {
  if (value === "staging" || value === "production") return value;
  failInvalid("environment", "unsupported-environment");
}

export const DEPLOYMENT_REQUIRED_CONFIG_KEYS = Object.freeze([
  "SUP_ENVIRONMENT",
  "SUP_VERSION",
  "DATABASE_HOST",
  "DATABASE_NAME",
  "PUBLIC_BASE_URL",
  "OBJECT_STORAGE_BUCKET",
  "JOB_SCHEDULER_MODE",
] as const);

export const DEPLOYMENT_REQUIRED_SECRET_CONFIG_KEYS = Object.freeze([
  "DATABASE_PASSWORD",
  "SESSION_SECRET",
] as const);

export const DEPLOYMENT_OPTIONAL_CONFIG_KEYS = Object.freeze([
  "SMOKE_BASE_URL",
  "MONITORING_ENDPOINT",
] as const);

export const DEPLOYMENT_SECRET_CONFIG_KEYS = Object.freeze([
  "DATABASE_PASSWORD",
  "SESSION_SECRET",
  "TELEGRAM_BOT_TOKEN",
  "OBJECT_STORAGE_SECRET_KEY",
] as const);

const DEPLOYMENT_CONFIG_KEY_SET: ReadonlySet<string> = new Set([
  ...DEPLOYMENT_REQUIRED_CONFIG_KEYS,
  ...DEPLOYMENT_REQUIRED_SECRET_CONFIG_KEYS,
  ...DEPLOYMENT_OPTIONAL_CONFIG_KEYS,
  ...DEPLOYMENT_SECRET_CONFIG_KEYS,
]);
const DEPLOYMENT_SECRET_KEY_SET: ReadonlySet<string> = new Set(
  DEPLOYMENT_SECRET_CONFIG_KEYS,
);
const DEPLOYMENT_REQUIRED_KEY_SET: ReadonlySet<string> = new Set([
  ...DEPLOYMENT_REQUIRED_CONFIG_KEYS,
  ...DEPLOYMENT_REQUIRED_SECRET_CONFIG_KEYS,
]);

export interface DeploymentConfigEntry {
  readonly key: string;
  readonly value: string | null;
  readonly secretReference: string | null;
}

export interface DeploymentEnvironmentConfig {
  readonly environment: DeploymentEnvironment;
  readonly version: string;
  /** Reviewed change/record reference; the document is refused without one. */
  readonly reviewReference: string;
  readonly entries: readonly DeploymentConfigEntry[];
  readonly values: Readonly<Record<string, string>>;
  readonly secretReferences: Readonly<Record<string, string>>;
}

export interface EnvironmentConfigLoader {
  readonly load: () => Promise<unknown>;
}

function assertVaultReference(value: string, field: string): void {
  if (value.length > 512 || looksLikeRawCredential(value)) {
    failSecretValue(field);
  }
  if (!VAULT_REFERENCE_PATTERN.test(value)) {
    failInvalid(field, "secret-reference-invalid");
  }
}

/**
 * Schema-validates a reviewed environment document. Plain keys must carry plain values; secret
 * keys must carry opaque `vault://` references. A credential key with a raw value and any
 * credential-looking plain value are rejected before preflight can pass.
 */
// START_CONTRACT: validateEnvironmentConfig
// INPUTS: Untrusted environment document with environment, version, reviewReference and entries.
// OUTPUTS: Frozen typed config with plain values and secret references separated.
// ERRORS: DEPLOYMENTCUTOVER_INVALID_INPUT for schema/key/consistency violations;
//         DEPLOYMENTCUTOVER_SECRET_VALUE_REJECTED for raw credential material.
// INVARIANT: No raw credential value is accepted, stored, logged or returned.
// END_CONTRACT: validateEnvironmentConfig
// START_BLOCK_VALIDATE_CONFIG
export function validateEnvironmentConfig(
  value: unknown,
): DeploymentEnvironmentConfig {
  const record = requireRecord(value, "environmentConfig");
  assertAllowedKeys(
    record,
    ["environment", "version", "reviewReference", "entries"],
    "environmentConfig",
  );
  const environment = parseEnvironment(record["environment"]);
  const version = requireSemver(record["version"], "environmentConfig.version");
  const reviewReference = requireText(
    record["reviewReference"],
    "environmentConfig.reviewReference",
    128,
  );
  const rawEntries = requireArray(
    record["entries"],
    "environmentConfig.entries",
  );

  const entries: DeploymentConfigEntry[] = [];
  const values: Record<string, string> = {};
  const secretReferences: Record<string, string> = {};
  const seenKeys = new Set<string>();

  for (let index = 0; index < rawEntries.length; index += 1) {
    const field = `environmentConfig.entries[${index}]`;
    const item = requireRecord(rawEntries[index], field);
    assertAllowedKeys(item, ["key", "value", "secretReference"], field);
    const key = requireText(item["key"], `${field}.key`, 96);
    if (!DEPLOYMENT_CONFIG_KEY_SET.has(key)) {
      failInvalid(`${field}.key`, "unknown-config-key");
    }
    if (seenKeys.has(key)) {
      failInvalid(`${field}.key`, "duplicate-config-key");
    }
    seenKeys.add(key);

    const entryValue = optionalText(item["value"], `${field}.value`);
    const secretReference = optionalText(
      item["secretReference"],
      `${field}.secretReference`,
    );
    if (entryValue !== null && secretReference !== null) {
      failInvalid(field, "ambiguous-config-entry");
    }

    if (DEPLOYMENT_SECRET_KEY_SET.has(key)) {
      if (entryValue !== null) {
        failSecretValue(`${field}.value`);
      }
      if (secretReference === null) {
        failInvalid(field, "secret-reference-required");
      }
      assertVaultReference(secretReference, `${field}.secretReference`);
      secretReferences[key] = secretReference;
      entries.push(
        Object.freeze({ key, value: null, secretReference }),
      );
      continue;
    }

    if (secretReference !== null) {
      failInvalid(field, "secret-reference-only-for-secret-keys");
    }
    if (entryValue === null) {
      failInvalid(field, "value-required");
    }
    if (looksLikeRawCredential(entryValue)) {
      failSecretValue(`${field}.value`);
    }
    values[key] = entryValue;
    entries.push(
      Object.freeze({ key, value: entryValue, secretReference: null }),
    );
  }

  for (const requiredKey of DEPLOYMENT_REQUIRED_KEY_SET) {
    if (!seenKeys.has(requiredKey)) {
      failInvalid("environmentConfig.entries", "required-key-missing");
    }
  }

  const supEnvironment = values["SUP_ENVIRONMENT"];
  if (supEnvironment === undefined) {
    failInvalid("environmentConfig.entries", "required-key-missing");
  }
  if (parseEnvironment(supEnvironment) !== environment) {
    failInvalid("environmentConfig", "environment-entry-mismatch");
  }

  const supVersion = values["SUP_VERSION"];
  if (supVersion === undefined) {
    failInvalid("environmentConfig.entries", "required-key-missing");
  }
  if (requireSemver(supVersion, "SUP_VERSION") !== version) {
    failInvalid("environmentConfig", "version-entry-mismatch");
  }

  const publicBaseUrl = values["PUBLIC_BASE_URL"] ?? "";
  if (!/^https?:\/\/[^\s]+$/i.test(publicBaseUrl)) {
    failInvalid("PUBLIC_BASE_URL", "invalid-public-url");
  }
  const schedulerMode = values["JOB_SCHEDULER_MODE"];
  if (schedulerMode !== "in-process" && schedulerMode !== "external") {
    failInvalid("JOB_SCHEDULER_MODE", "unsupported-scheduler-mode");
  }
  if (environment === "production" && !publicBaseUrl.startsWith("https://")) {
    failPolicy("PUBLIC_BASE_URL", "https-required-in-production");
  }

  return Object.freeze({
    environment,
    version,
    reviewReference,
    entries: Object.freeze(entries),
    values: Object.freeze(values),
    secretReferences: Object.freeze(secretReferences),
  });
}
// END_BLOCK_VALIDATE_CONFIG

export interface DeploymentSecretProvisioningEntry {
  readonly key: string;
  readonly reference: string;
}

/**
 * Turns the reviewed configuration into the secret-store provisioning requests a deployment
 * artifact may carry. Only opaque references leave this boundary; the resolved values never do.
 */
export function planSecretProvisioning(
  config: DeploymentEnvironmentConfig,
): readonly DeploymentSecretProvisioningEntry[] {
  return Object.freeze(
    Object.entries(config.secretReferences).map(([key, reference]) =>
      Object.freeze({ key, reference }),
    ),
  );
}

/** Deterministic loader for tests; it returns an in-memory document and performs no IO. */
export function createInMemoryEnvironmentConfigLoader(
  document: unknown,
): EnvironmentConfigLoader {
  return Object.freeze({ load: async () => document });
}

/* ------------------------------------------------------------------------------------------------
 * Backup verification port
 * ---------------------------------------------------------------------------------------------- */

export interface DeploymentBackupEvidence {
  readonly backupId: string;
  readonly environment: DeploymentEnvironment;
  readonly createdAt: string;
  readonly checksum: string;
  readonly completed: boolean;
}

export interface BackupVerification {
  readonly valid: boolean;
}

export interface BackupServicePort {
  readonly latestBackup: (
    environment: DeploymentEnvironment,
  ) => Promise<DeploymentBackupEvidence | null>;
  readonly verifyBackup: (
    evidence: DeploymentBackupEvidence,
  ) => Promise<BackupVerification>;
}

export interface InMemoryBackupService extends BackupServicePort {
  readonly calls: readonly string[];
}

export function createInMemoryBackupService(
  options: {
    readonly latest?: DeploymentBackupEvidence | null;
    readonly verification?: BackupVerification;
  } = {},
): InMemoryBackupService {
  const calls: string[] = [];
  return {
    calls,
    latestBackup: async () => {
      calls.push("latestBackup");
      return options.latest ?? null;
    },
    verifyBackup: async () => {
      calls.push("verifyBackup");
      return options.verification ?? { valid: true };
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Parity gate port (M-056 structural boundary)
 * ---------------------------------------------------------------------------------------------- */

export const DEPLOYMENT_PARITY_STAGES = Object.freeze([
  "coverage",
  "scenarios",
  "reports",
  "security",
  "reconciliation",
] as const);

export type DeploymentParityStage =
  (typeof DEPLOYMENT_PARITY_STAGES)[number];

export interface DeploymentParityStageResult {
  readonly stage: DeploymentParityStage;
  readonly passed: boolean;
  readonly failureCount: number;
}

export interface DeploymentParityGateResult {
  readonly passed: boolean;
  readonly stages: readonly DeploymentParityStageResult[];
}

export interface ParityGateProvider {
  readonly evaluate: (input: {
    readonly environment: DeploymentEnvironment;
    readonly version: string;
  }) => Promise<DeploymentParityGateResult>;
}

export interface InMemoryParityGateProvider extends ParityGateProvider {
  readonly calls: readonly string[];
}

export function createInMemoryParityGateProvider(
  result?: DeploymentParityGateResult,
): InMemoryParityGateProvider {
  const calls: string[] = [];
  const defaultResult: DeploymentParityGateResult = Object.freeze({
    passed: true,
    stages: Object.freeze(
      DEPLOYMENT_PARITY_STAGES.map((stage) =>
        Object.freeze({ stage, passed: true, failureCount: 0 }),
      ),
    ),
  });
  return {
    calls,
    evaluate: async () => {
      calls.push("evaluate");
      return result ?? defaultResult;
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Migration plan port (M-005 crosswalk + M-006 schema runner structural boundary)
 * ---------------------------------------------------------------------------------------------- */

export interface DeploymentMigrationStep {
  readonly id: string;
  readonly checksum: string;
}

export interface DeploymentMigrationPlan {
  readonly planId: string;
  /** M-005 crosswalk digest: proves the reviewed metadata crosswalk is the one being deployed. */
  readonly crosswalkDigest: string;
  readonly steps: readonly DeploymentMigrationStep[];
}

export interface MigrationRunResult {
  readonly applied: readonly string[];
  readonly skipped: readonly string[];
}

export interface MigrationRunnerPort {
  readonly plan: () => Promise<DeploymentMigrationPlan | null>;
  readonly apply: (
    plan: DeploymentMigrationPlan,
  ) => Promise<MigrationRunResult>;
}

export interface InMemoryMigrationRunner extends MigrationRunnerPort {
  readonly calls: readonly string[];
}

export function createInMemoryMigrationRunner(
  plan: DeploymentMigrationPlan | null,
  result?: MigrationRunResult,
): InMemoryMigrationRunner {
  const calls: string[] = [];
  return {
    calls,
    plan: async () => {
      calls.push("plan");
      return plan;
    },
    apply: async (appliedPlan) => {
      calls.push("apply");
      return (
        result ?? {
          applied: appliedPlan.steps.map((step) => step.id),
          skipped: [],
        }
      );
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Delta-import port and idempotent in-memory implementation
 * ---------------------------------------------------------------------------------------------- */

export interface DeltaImportBatch {
  readonly batchId: string;
  readonly figures: readonly DeploymentReconciliationFigure[];
}

export interface DeltaImportRequest {
  readonly batchId: string;
  readonly environment: DeploymentEnvironment;
  readonly version: string;
  readonly figures: readonly DeploymentReconciliationFigure[];
}

export interface DeltaImportResult {
  readonly batchId: string;
  readonly replay: boolean;
  readonly imported: number;
  readonly skipped: number;
  readonly figures: readonly DeploymentReconciliationFigure[];
}

export interface DeltaImportOrchestratorPort {
  readonly importDelta: (
    request: DeltaImportRequest,
  ) => Promise<DeltaImportResult>;
}

export interface InMemoryDeltaImportOrchestrator
  extends DeltaImportOrchestratorPort {
  readonly calls: readonly string[];
  readonly commits: readonly string[];
  latestFigures: () => readonly DeploymentReconciliationFigure[];
}

/**
 * Idempotent replay fake: the first import of a batch commits its figures; replaying the same
 * batch imports nothing, reports `replay: true`, increases `skipped` and leaves the totals intact.
 */
export function createInMemoryDeltaImportOrchestrator(): InMemoryDeltaImportOrchestrator {
  const calls: string[] = [];
  const commits: string[] = [];
  const committed = new Map<string, DeltaImportResult>();
  let latest: readonly DeploymentReconciliationFigure[] = Object.freeze([]);
  return {
    calls,
    commits,
    latestFigures: () => latest,
    importDelta: async (request) => {
      const batchId = requireIdentifier(request.batchId, "batchId");
      const figures = normalizeReconciliationFigures(
        request.figures,
        "delta.figures",
      );
      calls.push(batchId);
      const existing = committed.get(batchId);
      if (existing !== undefined) {
        return Object.freeze({
          batchId,
          replay: true,
          imported: 0,
          skipped: existing.imported + existing.skipped,
          figures: existing.figures,
        });
      }
      const result: DeltaImportResult = Object.freeze({
        batchId,
        replay: false,
        imported: figures.length,
        skipped: 0,
        figures,
      });
      committed.set(batchId, result);
      commits.push(batchId);
      latest = figures;
      return result;
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Write-freeze switch port
 * ---------------------------------------------------------------------------------------------- */

export interface WriteFreezeState {
  readonly frozen: boolean;
  readonly frozenAt: string | null;
  /** Write attempts that arrived while frozen; any value above zero is treated as divergence risk. */
  readonly writeAttemptsWhileFrozen: number;
}

/**
 * Feature/write-freeze boundary. A production adapter backs this with M-004 feature-flag state so
 * the cutover feature can be disabled while writes are frozen; the cutover itself only requires the
 * freeze and refuses to proceed when it cannot be confirmed.
 */
export interface WriteFreezeSwitchPort {
  readonly freeze: (label: string) => Promise<WriteFreezeState>;
  readonly unfreeze: (label: string) => Promise<WriteFreezeState>;
  readonly snapshot: () => Promise<WriteFreezeState>;
}

export interface InMemoryWriteFreezeSwitch extends WriteFreezeSwitchPort {
  readonly calls: readonly string[];
  recordWriteAttempt: () => void;
}

export function createInMemoryWriteFreezeSwitch(
  clock: Clock = SYSTEM_CLOCK,
): InMemoryWriteFreezeSwitch {
  const calls: string[] = [];
  let state: WriteFreezeState = Object.freeze({
    frozen: false,
    frozenAt: null,
    writeAttemptsWhileFrozen: 0,
  });
  return {
    calls,
    freeze: async (label) => {
      requireText(label, "label", 128);
      calls.push("freeze");
      state = Object.freeze({
        frozen: true,
        frozenAt: state.frozen ? state.frozenAt : nowIso(clock),
        writeAttemptsWhileFrozen: 0,
      });
      return state;
    },
    unfreeze: async (label) => {
      requireText(label, "label", 128);
      calls.push("unfreeze");
      state = Object.freeze({
        ...state,
        frozen: false,
        frozenAt: null,
      });
      return state;
    },
    snapshot: async () => {
      calls.push("snapshot");
      return state;
    },
    recordWriteAttempt: () => {
      if (state.frozen) {
        state = Object.freeze({
          ...state,
          writeAttemptsWhileFrozen: state.writeAttemptsWhileFrozen + 1,
        });
      }
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Health checks
 * ---------------------------------------------------------------------------------------------- */

export interface CheckObservation {
  readonly ok: boolean;
}

export interface HealthCheckDefinition {
  readonly id: string;
  readonly timeoutMs: number;
  readonly run: () => Promise<CheckObservation>;
}

export interface HealthCheckResult {
  readonly id: string;
  readonly ok: boolean;
  readonly timedOut: boolean;
  readonly durationMs: number;
}

export interface HealthCheckReport {
  readonly passed: boolean;
  readonly checkedAt: string;
  readonly results: readonly HealthCheckResult[];
}

export interface HealthCheckRegistry {
  readonly checks: () => readonly HealthCheckDefinition[];
}

export function createHealthCheckRegistry(
  definitions: readonly HealthCheckDefinition[],
): HealthCheckRegistry {
  validateCheckDefinitions(definitions, "health");
  return Object.freeze({ checks: () => definitions });
}

function validateCheckDefinitions(
  definitions: readonly HealthCheckDefinition[],
  family: "health" | "smoke",
): void {
  if (definitions.length === 0) {
    failInvalid(`${family}.checks`, "checks-required");
  }
  const seenIds = new Set<string>();
  for (const definition of definitions) {
    const id = requireIdentifier(definition.id, `${family}.checks[].id`);
    if (seenIds.has(id)) {
      failInvalid(`${family}.checks`, "duplicate-check-id");
    }
    seenIds.add(id);
    requireIntegerInRange(
      definition.timeoutMs,
      `${family}.checks[${id}].timeoutMs`,
      1,
      MAX_STEP_TIMEOUT_MS,
    );
    if (typeof definition.run !== "function") {
      failInvalid(`${family}.checks[${id}].run`, "check-run-required");
    }
  }
}

async function runCheckDefinitions(
  definitions: readonly HealthCheckDefinition[],
  clock: Clock,
): Promise<readonly HealthCheckResult[]> {
  const results: HealthCheckResult[] = [];
  for (const definition of definitions) {
    const startedAt = Date.parse(nowIso(clock));
    let ok = false;
    try {
      const observation = await definition.run();
      ok = observation.ok === true;
    } catch {
      ok = false;
    }
    const durationMs = Math.max(0, Date.parse(nowIso(clock)) - startedAt);
    const timedOut = durationMs > definition.timeoutMs;
    results.push(
      Object.freeze({
        id: definition.id,
        ok: ok && !timedOut,
        timedOut,
        durationMs,
      }),
    );
  }
  return Object.freeze(results);
}

export interface HealthCheckService {
  readonly run: () => Promise<HealthCheckReport>;
  readonly snapshot: () => readonly HealthCheckResult[];
  readonly checks: () => readonly HealthCheckDefinition[];
}

export function createHealthCheckService(options: {
  readonly registry: HealthCheckRegistry;
  readonly clock?: Clock | undefined;
  readonly logger?: DeploymentLogger | undefined;
}): HealthCheckService {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const logger = resolveLogger(options.logger);
  let lastResults: readonly HealthCheckResult[] = Object.freeze([]);
  return Object.freeze({
    run: async () => {
      logMarker(logger, DEPLOYMENT_LOG_MARKERS.checkHealth);
      const results = await runCheckDefinitions(options.registry.checks(), clock);
      lastResults = results;
      return Object.freeze({
        passed: results.every((result) => result.ok),
        checkedAt: nowIso(clock),
        results,
      });
    },
    snapshot: () => lastResults,
    checks: () => options.registry.checks(),
  });
}

/* ------------------------------------------------------------------------------------------------
 * Smoke tests
 * ---------------------------------------------------------------------------------------------- */

export const DEPLOYMENT_SMOKE_CHECK_KINDS = Object.freeze([
  "health-endpoint",
  "auth",
  "key-read-path",
  "job-scheduler",
  "storage",
] as const);

export type DeploymentSmokeCheckKind =
  (typeof DEPLOYMENT_SMOKE_CHECK_KINDS)[number];

export interface SmokeCheckDefinition extends HealthCheckDefinition {
  readonly kind: DeploymentSmokeCheckKind;
}

export interface SmokeCheckResult extends HealthCheckResult {
  readonly kind: DeploymentSmokeCheckKind;
}

export interface SmokeTestReport {
  readonly passed: boolean;
  readonly checkedAt: string;
  readonly results: readonly SmokeCheckResult[];
}

export interface SmokeTestRegistry {
  readonly checks: () => readonly SmokeCheckDefinition[];
  readonly run: () => Promise<SmokeTestReport>;
}

export function createSmokeTestRegistry(
  definitions: readonly SmokeCheckDefinition[],
  clock: Clock = SYSTEM_CLOCK,
): SmokeTestRegistry {
  validateCheckDefinitions(definitions, "smoke");
  const kinds = new Set<DeploymentSmokeCheckKind>();
  for (const definition of definitions) {
    if (!DEPLOYMENT_SMOKE_CHECK_KINDS.includes(definition.kind)) {
      failInvalid("smoke.checks[].kind", "unsupported-smoke-check-kind");
    }
    kinds.add(definition.kind);
  }
  for (const requiredKind of DEPLOYMENT_SMOKE_CHECK_KINDS) {
    if (!kinds.has(requiredKind)) {
      failInvalid("smoke.checks", `missing-smoke-check:${requiredKind}`);
    }
  }
  return Object.freeze({
    checks: () => definitions,
    run: async () => {
      const baseResults = await runCheckDefinitions(definitions, clock);
      const results = Object.freeze(
        baseResults.map((result, index) => {
          const definition = definitions[index];
          if (definition === undefined) {
            failInvalid("smoke.checks", "definition-mismatch");
          }
          return Object.freeze({ ...result, kind: definition.kind });
        }),
      );
      return Object.freeze({
        passed: results.every((result) => result.ok),
        checkedAt: nowIso(clock),
        results,
      });
    },
  });
}

/* ------------------------------------------------------------------------------------------------
 * Application deployment and ordered rollback ports
 * ---------------------------------------------------------------------------------------------- */

export interface ApplicationDeploymentEvidence {
  readonly deploymentId: string;
  readonly deployedVersion: string;
}

export interface DeploymentApplicationPort {
  readonly deploy: (input: {
    readonly planId: string;
    readonly environment: DeploymentEnvironment;
    readonly version: string;
  }) => Promise<ApplicationDeploymentEvidence>;
}

export interface DataRestoreEvidence {
  readonly restored: boolean;
  readonly checkpointId: string;
  readonly figures: readonly DeploymentReconciliationFigure[];
}

export interface DeploymentRollbackExecutorPort {
  readonly rollbackApplication: (input: {
    readonly environment: DeploymentEnvironment;
    readonly version: string;
    readonly deploymentId: string;
  }) => Promise<{ readonly rolledBack: boolean; readonly version: string }>;
  readonly restoreData: (input: {
    readonly environment: DeploymentEnvironment;
    readonly checkpointId: string;
  }) => Promise<DataRestoreEvidence>;
  readonly announce: (input: {
    readonly environment: DeploymentEnvironment;
    readonly version: string;
    readonly outcome: "rolled_back";
  }) => Promise<void>;
}

export interface InMemoryApplicationPort extends DeploymentApplicationPort {
  readonly calls: readonly string[];
}

export function createInMemoryApplicationPort(
  options: {
    readonly deploymentId?: string;
    readonly deployedVersion?: string;
    readonly succeed?: boolean;
  } = {},
): InMemoryApplicationPort {
  const calls: string[] = [];
  return {
    calls,
    deploy: async (input) => {
      calls.push("deploy");
      if (options.succeed === false) {
        throw new DeploymentCutoverError(
          "DEPLOYMENTCUTOVER_STEP_FAILED",
          "The injected application deployment failed.",
          { reason: "application-deploy-failed" },
        );
      }
      return Object.freeze({
        deploymentId: options.deploymentId ?? "deployment-1",
        deployedVersion: options.deployedVersion ?? input.version,
      });
    },
  };
}

export interface InMemoryRollbackExecutor
  extends DeploymentRollbackExecutorPort {
  readonly calls: readonly string[];
}

export function createInMemoryRollbackExecutor(
  options: {
    readonly restoredFigures?:
      | readonly DeploymentReconciliationFigure[]
      | undefined;
    readonly restored?: boolean;
    readonly applicationRolledBack?: boolean;
    readonly announceSucceeds?: boolean;
  } = {},
): InMemoryRollbackExecutor {
  const calls: string[] = [];
  return {
    calls,
    rollbackApplication: async () => {
      calls.push("rollbackApplication");
      return Object.freeze({
        rolledBack: options.applicationRolledBack ?? true,
        version: "previous",
      });
    },
    restoreData: async (input) => {
      calls.push("restoreData");
      return Object.freeze({
        restored: options.restored ?? true,
        checkpointId: input.checkpointId,
        figures: Object.freeze([...(options.restoredFigures ?? [])]),
      });
    },
    announce: async () => {
      calls.push("announce");
      if (options.announceSucceeds === false) {
        throw new DeploymentCutoverError(
          "DEPLOYMENTCUTOVER_STEP_FAILED",
          "The injected rollback announcement failed.",
          { reason: "rollback-announce-failed" },
        );
      }
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Monitoring events, audit evidence and secret-free projections
 * ---------------------------------------------------------------------------------------------- */

export type DeploymentMetricType =
  | "preflight"
  | "step"
  | "cutover"
  | "rollback";

export type DeploymentMetricStatus =
  | "started"
  | "passed"
  | "failed"
  | "blocked"
  | "skipped"
  | "completed"
  | "refused"
  | "diverged";

export interface DeploymentMetricEvent {
  readonly type: DeploymentMetricType;
  readonly at: string;
  readonly planId: string;
  readonly environment: DeploymentEnvironment;
  readonly version: string;
  readonly step: ReleaseStepKind | null;
  readonly status: DeploymentMetricStatus;
  readonly code: string | null;
  readonly deploymentId: string | null;
}

export interface DeploymentMetricsSink {
  readonly emit: (event: DeploymentMetricEvent) => void;
  readonly events: () => readonly DeploymentMetricEvent[];
  readonly lastEvent: () => DeploymentMetricEvent | null;
}

export function createInMemoryMetricsSink(): DeploymentMetricsSink {
  const events: DeploymentMetricEvent[] = [];
  return Object.freeze({
    emit: (event: DeploymentMetricEvent) => {
      events.push(event);
    },
    events: () => Object.freeze([...events]),
    lastEvent: () => events.at(-1) ?? null,
  });
}

export const DEPLOYMENT_AUDIT_ACTIONS = Object.freeze([
  "cutover.preflight",
  "cutover.step",
  "cutover.completed",
  "cutover.aborted",
  "rollback.started",
  "rollback.completed",
  "rollback.refused",
  "rollback.diverged",
] as const);

export type DeploymentAuditAction =
  (typeof DEPLOYMENT_AUDIT_ACTIONS)[number];

export interface DeploymentAuditEntry {
  readonly action: DeploymentAuditAction;
  readonly outcome: "success" | "failure" | "blocked";
  readonly planId: string;
  readonly environment: DeploymentEnvironment;
  readonly version: string;
  readonly at: string;
  readonly step: ReleaseStepKind | null;
  readonly code: string | null;
  readonly deploymentId: string | null;
}

export interface DeploymentAuditSink {
  readonly append: (entry: DeploymentAuditEntry) => void;
}

export interface InMemoryDeploymentAuditSink extends DeploymentAuditSink {
  readonly entries: readonly DeploymentAuditEntry[];
}

export function createInMemoryDeploymentAuditSink(): InMemoryDeploymentAuditSink {
  const entries: DeploymentAuditEntry[] = [];
  return {
    entries,
    append: (entry) => {
      entries.push(entry);
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Release plan model
 * ---------------------------------------------------------------------------------------------- */

export const RELEASE_STEP_ORDER = Object.freeze([
  "preflight",
  "backup-verification",
  "migration",
  "delta-import",
  "app-deploy",
  "smoke-tests",
  "reconciliation",
  "unfreeze",
] as const);

export type ReleaseStepKind = (typeof RELEASE_STEP_ORDER)[number];

export type ReleasePrecondition =
  | "reviewed-environment-config"
  | "verified-current-backup"
  | "parity-gate-passed"
  | "migration-plan-ready"
  | "schema-migrated"
  | "writes-frozen"
  | "delta-imported"
  | "application-deployed"
  | "smoke-tests-passed"
  | "reconciliation-passed";

export type ReleaseAbortPolicy = "abort" | "rollback";

export interface ReleaseStep {
  readonly kind: ReleaseStepKind;
  readonly timeoutMs: number;
  readonly onFailure: ReleaseAbortPolicy;
  readonly preconditions: readonly ReleasePrecondition[];
}

export interface ReleasePlan {
  readonly planId: string;
  readonly environment: DeploymentEnvironment;
  readonly version: string;
  readonly steps: readonly ReleaseStep[];
  /** Preflight/backup/migration abort; delta/deploy/smoke/reconciliation roll back. */
  readonly abortPolicy: "rollback-after-mutation";
}

const STEP_TIMEOUTS: Readonly<Record<ReleaseStepKind, number>> = Object.freeze({
  preflight: 5_000,
  "backup-verification": 5_000,
  migration: 120_000,
  "delta-import": 600_000,
  "app-deploy": 300_000,
  "smoke-tests": 120_000,
  reconciliation: 60_000,
  unfreeze: 30_000,
});

const STEP_FAILURE_POLICIES: Readonly<
  Record<ReleaseStepKind, ReleaseAbortPolicy>
> = Object.freeze({
  preflight: "abort",
  "backup-verification": "abort",
  migration: "abort",
  "delta-import": "rollback",
  "app-deploy": "rollback",
  "smoke-tests": "rollback",
  reconciliation: "rollback",
  unfreeze: "abort",
});

export const RELEASE_STEP_PRECONDITIONS: Readonly<
  Record<ReleaseStepKind, readonly ReleasePrecondition[]>
> = Object.freeze({
  preflight: Object.freeze(["reviewed-environment-config"] as const),
  "backup-verification": Object.freeze([
    "reviewed-environment-config",
    "parity-gate-passed",
  ] as const),
  migration: Object.freeze([
    "verified-current-backup",
    "migration-plan-ready",
  ] as const),
  "delta-import": Object.freeze([
    "schema-migrated",
    "writes-frozen",
  ] as const),
  "app-deploy": Object.freeze([
    "delta-imported",
    "writes-frozen",
  ] as const),
  "smoke-tests": Object.freeze(["application-deployed"] as const),
  reconciliation: Object.freeze([
    "delta-imported",
    "application-deployed",
  ] as const),
  unfreeze: Object.freeze([
    "smoke-tests-passed",
    "reconciliation-passed",
  ] as const),
});

export interface CreateReleasePlanInput {
  readonly planId: string;
  readonly environment: DeploymentEnvironment;
  readonly version: string;
  readonly timeouts?: Partial<
    Readonly<Record<ReleaseStepKind, number>>
  > | undefined;
}

// START_CONTRACT: createReleasePlan
// INPUTS: Plan id, environment, version and optional per-step timeout overrides.
// OUTPUTS: Frozen canonical eight-step release plan.
// ERRORS: DEPLOYMENTCUTOVER_INVALID_INPUT for malformed ids/versions/timeouts.
// INVARIANT: Step order, preconditions and abort policy cannot be weakened.
// END_CONTRACT: createReleasePlan
export function createReleasePlan(
  input: CreateReleasePlanInput,
): ReleasePlan {
  const planId = requireIdentifier(input.planId, "planId");
  const environment = parseEnvironment(input.environment);
  const version = requireSemver(input.version, "version");
  const steps = RELEASE_STEP_ORDER.map((kind) => {
    const timeoutMs =
      input.timeouts?.[kind] ?? STEP_TIMEOUTS[kind];
    return Object.freeze({
      kind,
      timeoutMs: requireIntegerInRange(
        timeoutMs,
        `steps[${kind}].timeoutMs`,
        1,
        MAX_STEP_TIMEOUT_MS,
      ),
      onFailure: STEP_FAILURE_POLICIES[kind],
      preconditions: RELEASE_STEP_PRECONDITIONS[kind],
    });
  });
  return validateReleasePlan({
    planId,
    environment,
    version,
    steps,
    abortPolicy: "rollback-after-mutation",
  });
}

// START_CONTRACT: validateReleasePlan
// INPUTS: Untrusted release plan.
// OUTPUTS: Frozen canonical release plan.
// ERRORS: DEPLOYMENTCUTOVER_INVALID_INPUT for order, timeout, precondition or policy drift.
// INVARIANT: Preflight cannot be moved after a mutation and no step can relax its abort policy.
// END_CONTRACT: validateReleasePlan
export function validateReleasePlan(value: unknown): ReleasePlan {
  const record = requireRecord(value, "plan");
  assertAllowedKeys(
    record,
    ["planId", "environment", "version", "steps", "abortPolicy"],
    "plan",
  );
  const planId = requireIdentifier(record["planId"], "plan.planId");
  const environment = parseEnvironment(record["environment"]);
  const version = requireSemver(record["version"], "plan.version");
  if (record["abortPolicy"] !== "rollback-after-mutation") {
    failInvalid("plan.abortPolicy", "unsupported-abort-policy");
  }
  const rawSteps = requireArray(record["steps"], "plan.steps");
  if (rawSteps.length !== RELEASE_STEP_ORDER.length) {
    failInvalid("plan.steps", "step-count-mismatch");
  }
  const steps: ReleaseStep[] = [];
  for (let index = 0; index < rawSteps.length; index += 1) {
    const field = `plan.steps[${index}]`;
    const stepRecord = requireRecord(rawSteps[index], field);
    assertAllowedKeys(
      stepRecord,
      ["kind", "timeoutMs", "onFailure", "preconditions"],
      field,
    );
    const expectedKind = RELEASE_STEP_ORDER[index];
    if (expectedKind === undefined || stepRecord["kind"] !== expectedKind) {
      failInvalid(`${field}.kind`, "step-order-mismatch");
    }
    const kind = expectedKind;
    const timeoutMs = requireIntegerInRange(
      stepRecord["timeoutMs"],
      `${field}.timeoutMs`,
      1,
      MAX_STEP_TIMEOUT_MS,
    );
    if (stepRecord["onFailure"] !== STEP_FAILURE_POLICIES[kind]) {
      failInvalid(`${field}.onFailure`, "abort-policy-downgrade");
    }
    const onFailure: ReleaseAbortPolicy = STEP_FAILURE_POLICIES[kind];
    const preconditions = requireStringArray(
      stepRecord["preconditions"],
      `${field}.preconditions`,
    );
    const expectedPreconditions = RELEASE_STEP_PRECONDITIONS[kind];
    if (
      preconditions.length !== expectedPreconditions.length ||
      preconditions.some(
        (precondition) => !expectedPreconditions.includes(precondition as ReleasePrecondition),
      )
    ) {
      failInvalid(`${field}.preconditions`, "precondition-drift");
    }
    steps.push(
      Object.freeze({
        kind,
        timeoutMs,
        onFailure,
        preconditions: expectedPreconditions,
      }),
    );
  }
  return Object.freeze({
    planId,
    environment,
    version,
    steps: Object.freeze(steps),
    abortPolicy: "rollback-after-mutation",
  });
}

/* ------------------------------------------------------------------------------------------------
 * Preflight report
 * ---------------------------------------------------------------------------------------------- */

export const DEPLOYMENT_PREFLIGHT_FINDING_CODES = Object.freeze([
  "CONFIG_INVALID",
  "CONFIG_SECRET_VALUE_REJECTED",
  "CONFIG_ENV_MISMATCH",
  "CONFIG_VERSION_MISMATCH",
  "BACKUP_MISSING",
  "BACKUP_EVIDENCE_INVALID",
  "BACKUP_INCOMPLETE",
  "BACKUP_STALE",
  "BACKUP_CHECKSUM_INVALID",
  "BACKUP_ENVIRONMENT_MISMATCH",
  "BACKUP_UNVERIFIED",
  "PARITY_GATE_FAILED",
  "PARITY_GATE_INCOMPLETE",
  "PARITY_STAGE_FAILED",
  "MIGRATION_PLAN_MISSING",
  "MIGRATION_PLAN_EMPTY",
  "MIGRATION_PLAN_INVALID",
  "MIGRATION_CROSSWALK_INVALID",
  "SMOKE_REGISTRY_INCOMPLETE",
  "HEALTH_REGISTRY_EMPTY",
  "DELTA_BATCHES_MISSING",
  "EXPECTED_TOTALS_MISSING",
  "CHECKPOINT_MISSING",
] as const);

export type DeploymentPreflightFindingCode =
  (typeof DEPLOYMENT_PREFLIGHT_FINDING_CODES)[number];

export interface DeploymentPreflightFinding {
  readonly code: DeploymentPreflightFindingCode;
  readonly severity: "blocking" | "warning";
  readonly subject: string;
  readonly message: string;
  readonly remediation: string;
}

export interface DeploymentPreflightReport {
  readonly ready: boolean;
  readonly checkedAt: string;
  readonly findings: readonly DeploymentPreflightFinding[];
  readonly config: DeploymentEnvironmentConfig | null;
  readonly backup: DeploymentBackupEvidence | null;
  readonly parity: DeploymentParityGateResult | null;
  readonly migration: DeploymentMigrationPlan | null;
}

function blocking(
  code: DeploymentPreflightFindingCode,
  subject: string,
  message: string,
  remediation: string,
): DeploymentPreflightFinding {
  return Object.freeze({
    code,
    severity: "blocking",
    subject,
    message,
    remediation,
  });
}

function configFinding(error: unknown): DeploymentPreflightFinding {
  if (
    isDeploymentCutoverError(error) &&
    error.code === "DEPLOYMENTCUTOVER_SECRET_VALUE_REJECTED"
  ) {
    return blocking(
      "CONFIG_SECRET_VALUE_REJECTED",
      "environment-config",
      "The reviewed configuration contains a raw credential value.",
      "Replace raw credential values with opaque vault references.",
    );
  }
  return blocking(
    "CONFIG_INVALID",
    "environment-config",
    "The reviewed environment configuration is missing or invalid.",
    "Fix the configuration schema, required keys and environment/version consistency.",
  );
}

function inspectBackupEvidence(
  value: DeploymentBackupEvidence | null,
  plan: ReleasePlan,
  clock: Clock,
  maxAgeMs: number,
): {
  readonly evidence: DeploymentBackupEvidence | null;
  readonly findings: readonly DeploymentPreflightFinding[];
} {
  if (value === null) {
    return {
      evidence: null,
      findings: [
        blocking(
          "BACKUP_MISSING",
          "backup",
          "No current backup evidence was recorded for the target environment.",
          "Create and record a current backup before cutover.",
        ),
      ],
    };
  }
  try {
    const record = requireRecord(value, "backup");
    const backupId = requireIdentifier(record["backupId"], "backup.backupId");
    const environment = parseEnvironment(record["environment"]);
    const createdAt = requireText(record["createdAt"], "backup.createdAt", 64);
    const checksum = requireChecksum(record["checksum"], "backup.checksum");
    const completed = requireBoolean(record["completed"], "backup.completed");
    const evidence: DeploymentBackupEvidence = Object.freeze({
      backupId,
      environment,
      createdAt,
      checksum,
      completed,
    });
    const findings: DeploymentPreflightFinding[] = [];
    if (environment !== plan.environment) {
      findings.push(
        blocking(
          "BACKUP_ENVIRONMENT_MISMATCH",
          "backup",
          "The recorded backup belongs to a different environment.",
          "Record the backup created for the target environment.",
        ),
      );
    }
    if (!completed) {
      findings.push(
        blocking(
          "BACKUP_INCOMPLETE",
          "backup",
          "The recorded backup has not completed.",
          "Wait for the backup to complete and verify it before cutover.",
        ),
      );
    }
    if (!isIsoTimestamp(createdAt)) {
      findings.push(
        blocking(
          "BACKUP_EVIDENCE_INVALID",
          "backup",
          "The recorded backup timestamp is not a canonical instant.",
          "Record the backup creation time as an ISO-8601 UTC instant.",
        ),
      );
    } else {
      const ageMs = Date.parse(nowIso(clock)) - Date.parse(createdAt);
      if (ageMs < 0) {
        findings.push(
          blocking(
            "BACKUP_EVIDENCE_INVALID",
            "backup",
            "The recorded backup timestamp is in the future.",
            "Correct the backup timestamp against the deployment clock.",
          ),
        );
      } else if (ageMs > maxAgeMs) {
        findings.push(
          blocking(
            "BACKUP_STALE",
            "backup",
            "The recorded backup is older than the reviewed freshness window.",
            "Take a fresh backup and record its checksum.",
          ),
        );
      }
    }
    return { evidence, findings };
  } catch {
    return {
      evidence: null,
      findings: [
        blocking(
          "BACKUP_EVIDENCE_INVALID",
          "backup",
          "The recorded backup evidence is malformed.",
          "Record backup id, environment, UTC creation time, SHA-256 checksum and completion flag.",
        ),
      ],
    };
  }
}

function inspectParityGate(
  result: DeploymentParityGateResult | null,
): {
  readonly parity: DeploymentParityGateResult | null;
  readonly findings: readonly DeploymentPreflightFinding[];
} {
  if (result === null) {
    return {
      parity: null,
      findings: [
        blocking(
          "PARITY_GATE_FAILED",
          "parity-gate",
          "The M-056 parity gate did not produce a result.",
          "Run the full parity gate and record its typed result.",
        ),
      ],
    };
  }
  const byStage = new Map<DeploymentParityStage, DeploymentParityStageResult>();
  for (const stage of result.stages) {
    byStage.set(stage.stage, stage);
  }
  const findings: DeploymentPreflightFinding[] = [];
  if (!result.passed) {
    findings.push(
      blocking(
        "PARITY_GATE_FAILED",
        "parity-gate",
        "The M-056 parity gate has not passed.",
        "Complete the parity gate with zero failures before cutover.",
      ),
    );
  }
  for (const requiredStage of DEPLOYMENT_PARITY_STAGES) {
    const stage = byStage.get(requiredStage);
    if (stage === undefined) {
      findings.push(
        blocking(
          "PARITY_GATE_INCOMPLETE",
          `parity-gate:${requiredStage}`,
          "A required parity stage did not report a result.",
          "Run all five parity stages (coverage, scenarios, reports, security, reconciliation).",
        ),
      );
      continue;
    }
    if (!stage.passed || stage.failureCount > 0) {
      findings.push(
        blocking(
          "PARITY_STAGE_FAILED",
          `parity-gate:${requiredStage}`,
          "A required parity stage reported failures.",
          "Resolve the stage failures and re-run the parity gate.",
        ),
      );
    }
  }
  return { parity: result, findings };
}

function inspectMigrationPlan(
  value: DeploymentMigrationPlan | null,
): {
  readonly migration: DeploymentMigrationPlan | null;
  readonly findings: readonly DeploymentPreflightFinding[];
} {
  if (value === null) {
    return {
      migration: null,
      findings: [
        blocking(
          "MIGRATION_PLAN_MISSING",
          "migration",
          "No migration plan is available for the target version.",
          "Produce the M-005/M-006 migration plan before cutover.",
        ),
      ],
    };
  }
  try {
    const record = requireRecord(value, "migrationPlan");
    const planId = requireIdentifier(record["planId"], "migrationPlan.planId");
    const crosswalkDigest = requireChecksum(
      record["crosswalkDigest"],
      "migrationPlan.crosswalkDigest",
    );
    const rawSteps = requireArray(record["steps"], "migrationPlan.steps");
    if (rawSteps.length === 0) {
      return {
        migration: null,
        findings: [
          blocking(
            "MIGRATION_PLAN_EMPTY",
            "migration",
            "The migration plan contains no ordered migration steps.",
            "Review the forward migration plan before cutover.",
          ),
        ],
      };
    }
    const steps: DeploymentMigrationStep[] = [];
    const seenIds = new Set<string>();
    for (let index = 0; index < rawSteps.length; index += 1) {
      const field = `migrationPlan.steps[${index}]`;
      const step = requireRecord(rawSteps[index], field);
      const id = requireIdentifier(step["id"], `${field}.id`);
      if (seenIds.has(id)) {
        failInvalid(`${field}.id`, "duplicate-migration-step");
      }
      seenIds.add(id);
      const checksum = requireChecksum(step["checksum"], `${field}.checksum`);
      steps.push(Object.freeze({ id, checksum }));
    }
    return {
      migration: Object.freeze({
        planId,
        crosswalkDigest,
        steps: Object.freeze(steps),
      }),
      findings: [],
    };
  } catch (error) {
    const code: DeploymentPreflightFindingCode =
      isDeploymentCutoverError(error) && error.reason === "invalid-checksum"
        ? "MIGRATION_CROSSWALK_INVALID"
        : "MIGRATION_PLAN_INVALID";
    return {
      migration: null,
      findings: [
        blocking(
          code,
          "migration",
          "The migration plan or M-005 crosswalk digest is invalid.",
          "Regenerate the reviewed migration plan and crosswalk digest.",
        ),
      ],
    };
  }
}

/* ------------------------------------------------------------------------------------------------
 * Cutover command and results
 * ---------------------------------------------------------------------------------------------- */

export interface DeploymentCheckpoint {
  readonly checkpointId: string;
  readonly figures: readonly DeploymentReconciliationFigure[];
}

export interface CutoverCommand {
  readonly actor: unknown;
  readonly plan: ReleasePlan;
  readonly deltaBatches: readonly DeltaImportBatch[];
  readonly expectedTotals: readonly DeploymentReconciliationFigure[];
  readonly checkpoint: DeploymentCheckpoint;
  readonly correlationId: string;
}

export type DeploymentStepFailureCode =
  | "BACKUP_EVIDENCE_INVALID"
  | "MIGRATION_APPLY_FAILED"
  | "MIGRATION_RESULT_INVALID"
  | "FREEZE_NOT_ENFORCED"
  | "WRITE_FREEZE_VIOLATION"
  | "DELTA_IMPORT_FAILED"
  | "DELTA_IMPORT_INVALID"
  | "APP_DEPLOY_FAILED"
  | "APP_VERSION_MISMATCH"
  | "HEALTH_CHECK_FAILED"
  | "SMOKE_TEST_FAILED"
  | "RECONCILIATION_MISMATCH"
  | "UNFREEZE_FAILED"
  | "STEP_TIMEOUT";

export interface DeploymentStepOutcome {
  readonly step: ReleaseStepKind;
  readonly status: "passed" | "failed" | "skipped";
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly code: DeploymentStepFailureCode | null;
  readonly findings: readonly DeploymentPreflightFinding[];
}

export type DeploymentCutoverOutcome =
  | "deployed"
  | "aborted"
  | "rolled_back"
  | "rollback_refused"
  | "rollback_diverged"
  | "rollback_failed";

export interface DeploymentCutoverResult {
  readonly outcome: DeploymentCutoverOutcome;
  readonly planId: string;
  readonly environment: DeploymentEnvironment;
  readonly version: string;
  readonly steps: readonly DeploymentStepOutcome[];
  readonly preflight: DeploymentPreflightReport;
  readonly reconciliation: DeploymentReconciliation | null;
  readonly smoke: SmokeTestReport | null;
  readonly health: HealthCheckReport | null;
  readonly deploymentId: string | null;
  readonly frozen: boolean;
  readonly rollback: DeploymentRollbackResult | null;
  readonly completedAt: string;
}

export type DeploymentRollbackReason =
  | "operator-request"
  | "delta-import-failure"
  | "deployment-failure"
  | "health-check-failure"
  | "smoke-test-failure"
  | "reconciliation-mismatch"
  | "unfreeze-failure";

export type DeploymentRollbackOutcome =
  | "rolled_back"
  | "refused"
  | "diverged"
  | "failed";

export const DEPLOYMENT_ROLLBACK_STEP_ORDER = Object.freeze([
  "application",
  "data-restore",
  "unfreeze",
  "announce",
] as const);

export type DeploymentRollbackStepKind =
  (typeof DEPLOYMENT_ROLLBACK_STEP_ORDER)[number];

export interface DeploymentRollbackStepOutcome {
  readonly step: DeploymentRollbackStepKind;
  readonly status: "passed" | "failed" | "skipped";
  readonly code: string | null;
}

export type DeploymentRollbackRefusalCode =
  | "WRITES_NOT_FROZEN"
  | "WRITES_DETECTED_DURING_FREEZE"
  | "CHECKPOINT_UNAVAILABLE"
  | "CHECKPOINT_FIGURES_EMPTY"
  | "RESTORED_TOTALS_DIVERGED";

export interface DeploymentRollbackRefusal {
  readonly code: DeploymentRollbackRefusalCode;
  readonly message: string;
}

export interface DeploymentDivergenceCheck {
  readonly checked: boolean;
  readonly diverged: boolean;
  readonly expectedCount: number;
  readonly restoredCount: number;
  readonly differences: readonly DeploymentReconciliationDifference[];
}

export interface DeploymentRollbackResult {
  readonly outcome: DeploymentRollbackOutcome;
  readonly reason: DeploymentRollbackReason;
  readonly planId: string;
  readonly environment: DeploymentEnvironment;
  readonly version: string;
  readonly refusals: readonly DeploymentRollbackRefusal[];
  readonly steps: readonly DeploymentRollbackStepOutcome[];
  readonly divergence: DeploymentDivergenceCheck;
  readonly frozen: boolean;
  readonly restoredVersion: string | null;
  readonly completedAt: string;
}

export interface DeploymentRollbackCommand {
  readonly actor: unknown;
  readonly plan: ReleasePlan;
  readonly deployment: ApplicationDeploymentEvidence | null;
  readonly checkpoint: DeploymentCheckpoint | null;
  readonly reason: DeploymentRollbackReason;
}

export interface DeploymentRollbackPreconditionReport {
  readonly safe: boolean;
  readonly freeze: WriteFreezeState | null;
  readonly refusals: readonly DeploymentRollbackRefusal[];
}

/* ------------------------------------------------------------------------------------------------
 * Rollback service
 * ---------------------------------------------------------------------------------------------- */

export interface RollbackService {
  readonly inspectPreconditions: (
    command: DeploymentRollbackCommand,
  ) => Promise<DeploymentRollbackPreconditionReport>;
  readonly rollback: (
    command: DeploymentRollbackCommand,
  ) => Promise<DeploymentRollbackResult>;
}

interface RollbackDependencies {
  readonly writeFreeze: WriteFreezeSwitchPort;
  readonly executor: DeploymentRollbackExecutorPort;
  readonly metrics: DeploymentMetricsSink;
  readonly audit: DeploymentAuditSink;
  readonly clock: Clock;
  readonly logger: DeploymentLogger;
}

function refusal(
  code: DeploymentRollbackRefusalCode,
  message: string,
): DeploymentRollbackRefusal {
  return Object.freeze({ code, message });
}

function emptyDivergence(
  expected: readonly DeploymentReconciliationFigure[],
): DeploymentDivergenceCheck {
  return Object.freeze({
    checked: false,
    diverged: false,
    expectedCount: expected.length,
    restoredCount: 0,
    differences: Object.freeze([]),
  });
}

function rollbackStep(
  step: DeploymentRollbackStepKind,
  status: "passed" | "failed" | "skipped",
  code: string | null,
): DeploymentRollbackStepOutcome {
  return Object.freeze({ step, status, code });
}

function emitRollbackEvent(
  deps: RollbackDependencies,
  plan: ReleasePlan,
  status: DeploymentMetricStatus,
  code: string | null,
  deploymentId: string | null,
): void {
  deps.metrics.emit(
    Object.freeze({
      type: "rollback",
      at: nowIso(deps.clock),
      planId: plan.planId,
      environment: plan.environment,
      version: plan.version,
      step: null,
      status,
      code,
      deploymentId,
    }),
  );
}

function auditRollback(
  deps: RollbackDependencies,
  plan: ReleasePlan,
  action: DeploymentAuditAction,
  outcome: "success" | "failure" | "blocked",
  code: string | null,
  deploymentId: string | null,
): void {
  deps.audit.append(
    Object.freeze({
      action,
      outcome,
      planId: plan.planId,
      environment: plan.environment,
      version: plan.version,
      at: nowIso(deps.clock),
      step: null,
      code,
      deploymentId,
    }),
  );
}

// START_CONTRACT: createRollbackService
// INPUTS: Injected freeze switch, ordered rollback executor, metrics/audit sinks and clock/logger.
// OUTPUTS: A RollbackService that inspects preconditions and performs app -> data -> unfreeze -> announce.
// ERRORS: DEPLOYMENTCUTOVER_POLICY_VIOLATION for non-operator callers; typed result otherwise.
// INVARIANT: No rollback mutation starts while divergence is likely; a mismatched restore stays frozen.
// END_CONTRACT: createRollbackService
export function createRollbackService(
  deps: RollbackDependencies,
): RollbackService {
  async function inspectPreconditions(
    command: DeploymentRollbackCommand,
  ): Promise<DeploymentRollbackPreconditionReport> {
    assertDeploymentAdministrator(command.actor);
    validateReleasePlan(command.plan);
    if (command.deployment !== null) {
      const record = requireRecord(command.deployment, "deployment");
      assertAllowedKeys(
        record,
        ["deploymentId", "deployedVersion"],
        "deployment",
      );
      requireIdentifier(record["deploymentId"], "deployment.deploymentId");
      requireSemver(record["deployedVersion"], "deployment.deployedVersion");
    }
    if (command.checkpoint !== null) {
      const record = requireRecord(command.checkpoint, "checkpoint");
      assertAllowedKeys(record, ["checkpointId", "figures"], "checkpoint");
      requireIdentifier(record["checkpointId"], "checkpoint.checkpointId");
      normalizeReconciliationFigures(
        record["figures"],
        "checkpoint.figures",
      );
    }
    const refusals: DeploymentRollbackRefusal[] = [];
    let freeze: WriteFreezeState | null = null;
    try {
      freeze = await deps.writeFreeze.snapshot();
    } catch {
      refusals.push(
        refusal(
          "WRITES_NOT_FROZEN",
          "The write-freeze state cannot be read, so writes may still be reaching the database.",
        ),
      );
    }
    if (freeze !== null) {
      if (!freeze.frozen) {
        refusals.push(
          refusal(
            "WRITES_NOT_FROZEN",
            "Writes are not frozen; restoring the checkpoint would race live writes and diverge data.",
          ),
        );
      } else if (freeze.writeAttemptsWhileFrozen > 0) {
        refusals.push(
          refusal(
            "WRITES_DETECTED_DURING_FREEZE",
            "Write attempts were observed during the freeze; some path may bypass the switch and diverge data.",
          ),
        );
      }
    }
    if (command.checkpoint === null || command.checkpoint.checkpointId.length === 0) {
      refusals.push(
        refusal(
          "CHECKPOINT_UNAVAILABLE",
          "The pre-cutover checkpoint is missing; restoration cannot be proven non-divergent.",
        ),
      );
    } else if (command.checkpoint.figures.length === 0) {
      refusals.push(
        refusal(
          "CHECKPOINT_FIGURES_EMPTY",
          "The checkpoint has no totals to compare, so data divergence cannot be excluded.",
        ),
      );
    }
    return Object.freeze({
      safe: refusals.length === 0,
      freeze,
      refusals: Object.freeze(refusals),
    });
  }

  async function rollback(
    command: DeploymentRollbackCommand,
  ): Promise<DeploymentRollbackResult> {
    const plan = validateReleasePlan(command.plan);
    const preconditions = await inspectPreconditions(command);
    const deploymentId = command.deployment?.deploymentId ?? null;
    logMarker(deps.logger, DEPLOYMENT_LOG_MARKERS.rollback);

    if (!preconditions.safe) {
      const snapshot = await safeFreezeSnapshot(deps);
      emitRollbackEvent(deps, plan, "refused", "ROLLBACK_REFUSED", deploymentId);
      auditRollback(
        deps,
        plan,
        "rollback.refused",
        "blocked",
        "ROLLBACK_REFUSED",
        deploymentId,
      );
      return Object.freeze({
        outcome: "refused",
        reason: command.reason,
        planId: plan.planId,
        environment: plan.environment,
        version: plan.version,
        refusals: preconditions.refusals,
        steps: Object.freeze([]),
        divergence: emptyDivergence(command.checkpoint?.figures ?? []),
        frozen: snapshot?.frozen ?? false,
        restoredVersion: null,
        completedAt: nowIso(deps.clock),
      });
    }

    // Preconditions are safe, so the checkpoint is present; the deploy may have failed before
    // recording an application deployment, in which case only the data restore is required.
    const deployment = command.deployment;
    const checkpoint = command.checkpoint as DeploymentCheckpoint;
    const steps: DeploymentRollbackStepOutcome[] = [];
    let restoredVersion: string | null = null;
    let divergence = emptyDivergence(checkpoint.figures);
    auditRollback(
      deps,
      plan,
      "rollback.started",
      "success",
      null,
      deploymentId,
    );

    if (deployment === null) {
      steps.push(rollbackStep("application", "skipped", null));
    } else {
      try {
        const application = await deps.executor.rollbackApplication({
          environment: plan.environment,
          version: deployment.deployedVersion,
          deploymentId: deployment.deploymentId,
        });
        if (!application.rolledBack) {
          throw new DeploymentCutoverError(
            "DEPLOYMENTCUTOVER_STEP_FAILED",
            "The application rollback was not confirmed.",
            { reason: "application-rollback-unconfirmed" },
          );
        }
        restoredVersion = application.version;
        steps.push(rollbackStep("application", "passed", null));
      } catch {
        steps.push(
          rollbackStep("application", "failed", "APPLICATION_ROLLBACK_FAILED"),
        );
        steps.push(rollbackStep("data-restore", "skipped", "SKIPPED"));
        steps.push(rollbackStep("unfreeze", "skipped", "SKIPPED"));
        steps.push(rollbackStep("announce", "skipped", "SKIPPED"));
        return finalizeFailure(
          deps,
          plan,
          command,
          steps,
          divergence,
          deploymentId,
          null,
          "failed",
          "APPLICATION_ROLLBACK_FAILED",
        );
      }
    }

    logMarker(deps.logger, DEPLOYMENT_LOG_MARKERS.restoreCheckpoint);
    // START_BLOCK_RESTORE_CHECKPOINT
    let restoredFigures: readonly DeploymentReconciliationFigure[];
    try {
      const restore = await deps.executor.restoreData({
        environment: plan.environment,
        checkpointId: checkpoint.checkpointId,
      });
      if (
        !restore.restored ||
        restore.checkpointId !== checkpoint.checkpointId
      ) {
        throw new DeploymentCutoverError(
          "DEPLOYMENTCUTOVER_STEP_FAILED",
          "The data restore was not confirmed.",
          { reason: "data-restore-unconfirmed" },
        );
      }
      restoredFigures = normalizeReconciliationFigures(
        restore.figures,
        "restore.figures",
      );
    } catch {
      steps.push(rollbackStep("data-restore", "failed", "DATA_RESTORE_FAILED"));
      steps.push(rollbackStep("unfreeze", "skipped", "SKIPPED"));
      steps.push(rollbackStep("announce", "skipped", "SKIPPED"));
      return finalizeFailure(
        deps,
        plan,
        command,
        steps,
        divergence,
        deploymentId,
        restoredVersion,
        "failed",
        "DATA_RESTORE_FAILED",
      );
    }

    const comparison = reconcileDeploymentTotals(
      checkpoint.figures,
      restoredFigures,
    );
    divergence = Object.freeze({
      checked: true,
      diverged: !comparison.passed,
      expectedCount: comparison.expectedCount,
      restoredCount: comparison.actualCount,
      differences: comparison.differences,
    });

    if (divergence.diverged) {
      steps.push(rollbackStep("data-restore", "failed", "DATA_DIVERGENCE"));
      steps.push(rollbackStep("unfreeze", "skipped", "SKIPPED"));
      steps.push(rollbackStep("announce", "skipped", "SKIPPED"));
      emitRollbackEvent(
        deps,
        plan,
        "diverged",
        "ROLLBACK_DIVERGENCE",
        deploymentId,
      );
      auditRollback(
        deps,
        plan,
        "rollback.diverged",
        "failure",
        "ROLLBACK_DIVERGENCE",
        deploymentId,
      );
      const snapshot = await safeFreezeSnapshot(deps);
      return Object.freeze({
        outcome: "diverged",
        reason: command.reason,
        planId: plan.planId,
        environment: plan.environment,
        version: plan.version,
        refusals: Object.freeze([
          refusal(
            "RESTORED_TOTALS_DIVERGED",
            "Restored totals do not match the checkpoint; the system stays frozen for investigation.",
          ),
        ]),
        steps: Object.freeze(steps),
        divergence,
        frozen: snapshot?.frozen ?? true,
        restoredVersion,
        completedAt: nowIso(deps.clock),
      });
    }
    steps.push(rollbackStep("data-restore", "passed", null));
    // END_BLOCK_RESTORE_CHECKPOINT

    try {
      const state = await deps.writeFreeze.snapshot();
      if (!state.frozen || state.writeAttemptsWhileFrozen > 0) {
        throw new DeploymentCutoverError(
          "DEPLOYMENTCUTOVER_FREEZE_NOT_ENFORCED",
          "The freeze cannot be released safely.",
          { reason: "freeze-integrity-lost" },
        );
      }
      await deps.writeFreeze.unfreeze(`rollback:${plan.planId}`);
      const after = await deps.writeFreeze.snapshot();
      if (after.frozen) {
        throw new DeploymentCutoverError(
          "DEPLOYMENTCUTOVER_FREEZE_NOT_ENFORCED",
          "The write freeze is still active after unfreeze.",
          { reason: "unfreeze-unconfirmed" },
        );
      }
      steps.push(rollbackStep("unfreeze", "passed", null));
    } catch {
      steps.push(rollbackStep("unfreeze", "failed", "UNFREEZE_FAILED"));
      steps.push(rollbackStep("announce", "skipped", "SKIPPED"));
      return finalizeFailure(
        deps,
        plan,
        command,
        steps,
        divergence,
        deploymentId,
        restoredVersion,
        "failed",
        "UNFREEZE_FAILED",
      );
    }

    try {
      await deps.executor.announce({
        environment: plan.environment,
        version: plan.version,
        outcome: "rolled_back",
      });
      steps.push(rollbackStep("announce", "passed", null));
    } catch {
      steps.push(rollbackStep("announce", "failed", "ANNOUNCE_FAILED"));
    }

    emitRollbackEvent(deps, plan, "completed", null, deploymentId);
    auditRollback(
      deps,
      plan,
      "rollback.completed",
      "success",
      null,
      deploymentId,
    );
    const snapshot = await safeFreezeSnapshot(deps);
    return Object.freeze({
      outcome: "rolled_back",
      reason: command.reason,
      planId: plan.planId,
      environment: plan.environment,
      version: plan.version,
      refusals: Object.freeze([]),
      steps: Object.freeze(steps),
      divergence,
      frozen: snapshot?.frozen ?? false,
      restoredVersion,
      completedAt: nowIso(deps.clock),
    });
  }

  return Object.freeze({ inspectPreconditions, rollback });
}

async function safeFreezeSnapshot(
  deps: RollbackDependencies,
): Promise<WriteFreezeState | null> {
  try {
    return await deps.writeFreeze.snapshot();
  } catch {
    return null;
  }
}

function finalizeFailure(
  deps: RollbackDependencies,
  plan: ReleasePlan,
  command: DeploymentRollbackCommand,
  steps: readonly DeploymentRollbackStepOutcome[],
  divergence: DeploymentDivergenceCheck,
  deploymentId: string | null,
  restoredVersion: string | null,
  outcome: "failed",
  code: string,
): DeploymentRollbackResult {
  emitRollbackEvent(deps, plan, "failed", code, deploymentId);
  auditRollback(deps, plan, "rollback.completed", "failure", code, deploymentId);
  return Object.freeze({
    outcome,
    reason: command.reason,
    planId: plan.planId,
    environment: plan.environment,
    version: plan.version,
    refusals: Object.freeze([]),
    steps: Object.freeze([...steps]),
    divergence,
    frozen: true,
    restoredVersion,
    completedAt: nowIso(deps.clock),
  });
}

/* ------------------------------------------------------------------------------------------------
 * Cutover runbook
 * ---------------------------------------------------------------------------------------------- */

export interface CutoverRunbook {
  readonly verifyReadiness: (
    command: CutoverCommand,
  ) => Promise<DeploymentPreflightReport>;
  readonly execute: (
    command: CutoverCommand,
  ) => Promise<DeploymentCutoverResult>;
}

interface CutoverDependencies {
  readonly config: EnvironmentConfigLoader;
  readonly backup: BackupServicePort;
  readonly parity: ParityGateProvider;
  readonly migration: MigrationRunnerPort;
  readonly deltaImport: DeltaImportOrchestratorPort;
  readonly writeFreeze: WriteFreezeSwitchPort;
  readonly application: DeploymentApplicationPort;
  readonly healthChecks: HealthCheckService;
  readonly smokeTests: SmokeTestRegistry;
  readonly rollbackService: RollbackService;
  readonly metrics: DeploymentMetricsSink;
  readonly audit: DeploymentAuditSink;
  readonly clock: Clock;
  readonly logger: DeploymentLogger;
  readonly backupMaxAgeMs: number;
}

interface PreparedCutover {
  readonly plan: ReleasePlan;
  readonly deltaBatches: readonly DeltaImportBatch[];
  readonly expectedTotals: readonly DeploymentReconciliationFigure[];
  readonly checkpoint: DeploymentCheckpoint;
  readonly correlationId: string;
}

function prepareCutover(command: CutoverCommand): PreparedCutover {
  assertDeploymentAdministrator(command.actor);
  const plan = validateReleasePlan(command.plan);
  const correlationId = requireIdentifier(
    command.correlationId,
    "correlationId",
  );
  if (!Array.isArray(command.deltaBatches)) {
    failInvalid("deltaBatches", "must-be-array");
  }
  const deltaBatches: DeltaImportBatch[] = [];
  const seenBatchIds = new Set<string>();
  for (let index = 0; index < command.deltaBatches.length; index += 1) {
    const field = `deltaBatches[${index}]`;
    const batch = requireRecord(command.deltaBatches[index], field);
    assertAllowedKeys(batch, ["batchId", "figures"], field);
    const batchId = requireIdentifier(batch["batchId"], `${field}.batchId`);
    if (seenBatchIds.has(batchId)) {
      failInvalid(`${field}.batchId`, "duplicate-delta-batch");
    }
    seenBatchIds.add(batchId);
    deltaBatches.push(
      Object.freeze({
        batchId,
        figures: normalizeReconciliationFigures(
          batch["figures"],
          `${field}.figures`,
        ),
      }),
    );
  }
  const expectedTotals = normalizeReconciliationFigures(
    command.expectedTotals,
    "expectedTotals",
  );
  const checkpointRecord = requireRecord(command.checkpoint, "checkpoint");
  assertAllowedKeys(
    checkpointRecord,
    ["checkpointId", "figures"],
    "checkpoint",
  );
  const checkpoint: DeploymentCheckpoint = Object.freeze({
    checkpointId: requireIdentifier(
      checkpointRecord["checkpointId"],
      "checkpoint.checkpointId",
    ),
    figures: normalizeReconciliationFigures(
      checkpointRecord["figures"],
      "checkpoint.figures",
    ),
  });
  return Object.freeze({
    plan,
    deltaBatches: Object.freeze(deltaBatches),
    expectedTotals,
    checkpoint,
    correlationId,
  });
}

function emitMetric(
  deps: CutoverDependencies,
  plan: ReleasePlan,
  type: DeploymentMetricType,
  status: DeploymentMetricStatus,
  step: ReleaseStepKind | null,
  code: string | null,
  deploymentId: string | null,
): void {
  deps.metrics.emit(
    Object.freeze({
      type,
      at: nowIso(deps.clock),
      planId: plan.planId,
      environment: plan.environment,
      version: plan.version,
      step,
      status,
      code,
      deploymentId,
    }),
  );
}

function appendAudit(
  deps: CutoverDependencies,
  plan: ReleasePlan,
  action: DeploymentAuditAction,
  outcome: "success" | "failure" | "blocked",
  step: ReleaseStepKind | null,
  code: string | null,
  deploymentId: string | null,
): void {
  deps.audit.append(
    Object.freeze({
      action,
      outcome,
      planId: plan.planId,
      environment: plan.environment,
      version: plan.version,
      at: nowIso(deps.clock),
      step,
      code,
      deploymentId,
    }),
  );
}

async function verifyReadinessPrepared(
  deps: CutoverDependencies,
  prepared: PreparedCutover,
): Promise<DeploymentPreflightReport> {
  // START_BLOCK_VERIFY_READINESS
  logMarker(deps.logger, DEPLOYMENT_LOG_MARKERS.verifyReadiness);
  const findings: DeploymentPreflightFinding[] = [];
  let config: DeploymentEnvironmentConfig | null = null;
  let backup: DeploymentBackupEvidence | null = null;
  let parity: DeploymentParityGateResult | null = null;
  let migration: DeploymentMigrationPlan | null = null;

  try {
    config = validateEnvironmentConfig(await deps.config.load());
    if (config.environment !== prepared.plan.environment) {
      findings.push(
        blocking(
          "CONFIG_ENV_MISMATCH",
          "environment-config",
          "The reviewed configuration targets a different environment.",
          "Regenerate the reviewed configuration for the target environment.",
        ),
      );
    }
    if (config.version !== prepared.plan.version) {
      findings.push(
        blocking(
          "CONFIG_VERSION_MISMATCH",
          "environment-config",
          "The reviewed configuration version differs from the release plan.",
          "Align SUP_VERSION with the release plan version.",
        ),
      );
    }
  } catch (error) {
    findings.push(configFinding(error));
  }

  let latest: DeploymentBackupEvidence | null = null;
  try {
    latest = await deps.backup.latestBackup(prepared.plan.environment);
  } catch {
    // inspectBackupEvidence(null) records the typed BACKUP_MISSING finding below.
    latest = null;
  }
  const inspected = inspectBackupEvidence(
    latest,
    prepared.plan,
    deps.clock,
    deps.backupMaxAgeMs,
  );
  backup = inspected.evidence;
  findings.push(...inspected.findings);
  if (backup !== null && inspected.findings.length === 0) {
    try {
      const verification = await deps.backup.verifyBackup(backup);
      if (!verification.valid) {
        findings.push(
          blocking(
            "BACKUP_UNVERIFIED",
            "backup",
            "The recorded backup checksum did not verify.",
            "Re-run backup verification and record the verified checksum.",
          ),
        );
      }
    } catch {
      findings.push(
        blocking(
          "BACKUP_UNVERIFIED",
          "backup",
          "The backup verifier failed to confirm the recorded checksum.",
          "Restore the backup verifier and re-verify the backup.",
        ),
      );
    }
  }

  try {
    parity = await deps.parity.evaluate({
      environment: prepared.plan.environment,
      version: prepared.plan.version,
    });
  } catch {
    parity = null;
  }
  const parityInspection = inspectParityGate(parity);
  parity = parityInspection.parity;
  findings.push(...parityInspection.findings);

  try {
    migration = await deps.migration.plan();
  } catch {
    migration = null;
  }
  const migrationInspection = inspectMigrationPlan(migration);
  migration = migrationInspection.migration;
  findings.push(...migrationInspection.findings);

  try {
    const smokeChecks = deps.smokeTests.checks();
    validateCheckDefinitions(smokeChecks, "smoke");
    const smokeKinds = new Set(smokeChecks.map((check) => check.kind));
    for (const requiredKind of DEPLOYMENT_SMOKE_CHECK_KINDS) {
      if (!smokeKinds.has(requiredKind)) {
        findings.push(
          blocking(
            "SMOKE_REGISTRY_INCOMPLETE",
            "smoke-registry",
            "A required role-based smoke check kind is not registered.",
            "Register health-endpoint, auth, key-read-path, job-scheduler and storage checks.",
          ),
        );
        break;
      }
    }
  } catch {
    findings.push(
      blocking(
        "SMOKE_REGISTRY_INCOMPLETE",
        "smoke-registry",
        "The smoke-test registry is invalid or incomplete.",
        "Register the five required smoke check kinds before cutover.",
      ),
    );
  }

  try {
    if (deps.healthChecks.checks().length === 0) {
      findings.push(
        blocking(
          "HEALTH_REGISTRY_EMPTY",
          "health-registry",
          "No health checks are registered.",
          "Register at least one liveness/readiness check.",
        ),
      );
    }
  } catch {
    findings.push(
      blocking(
        "HEALTH_REGISTRY_EMPTY",
        "health-registry",
        "The health-check registry is invalid.",
        "Register at least one liveness/readiness check.",
      ),
    );
  }

  if (prepared.deltaBatches.length === 0) {
    findings.push(
      blocking(
        "DELTA_BATCHES_MISSING",
        "delta-import",
        "No reviewed delta batch is available for the final cutover.",
        "Provide at least one reviewed delta batch or document a write-freeze-only cutover.",
      ),
    );
  }
  if (prepared.expectedTotals.length === 0) {
    findings.push(
      blocking(
        "EXPECTED_TOTALS_MISSING",
        "reconciliation",
        "No expected reconciliation totals were supplied.",
        "Supply the expected exact totals for zero-tolerance reconciliation.",
      ),
    );
  }
  if (prepared.checkpoint.figures.length === 0) {
    findings.push(
      blocking(
        "CHECKPOINT_MISSING",
        "checkpoint",
        "No pre-cutover checkpoint totals were supplied for rollback.",
        "Capture the pre-cutover checkpoint figures before cutover.",
      ),
    );
  }

  return Object.freeze({
    ready: findings.length === 0,
    checkedAt: nowIso(deps.clock),
    findings: Object.freeze(findings),
    config,
    backup,
    parity,
    migration,
  });
  // END_BLOCK_VERIFY_READINESS
}

function failureForStep(
  _kind: ReleaseStepKind,
  code: DeploymentStepFailureCode,
  message: string,
): { readonly code: DeploymentStepFailureCode; readonly message: string } {
  return Object.freeze({ code, message });
}

function rollbackReasonForStep(
  kind: ReleaseStepKind,
): DeploymentRollbackReason {
  switch (kind) {
    case "delta-import":
      return "delta-import-failure";
    case "app-deploy":
      return "deployment-failure";
    case "smoke-tests":
      return "smoke-test-failure";
    case "reconciliation":
      return "reconciliation-mismatch";
    case "unfreeze":
      return "unfreeze-failure";
    default:
      return "operator-request";
  }
}

// START_CONTRACT: createCutoverRunbook
// INPUTS: Injected readiness, migration, delta, freeze, deploy, health/smoke, rollback and monitoring ports.
// OUTPUTS: A runbook that preflights read-only, then executes the canonical plan stepwise.
// ERRORS: typed DeploymentCutoverError for input/policy violations; typed result for step failures.
// INVARIANT: No mutation occurs before readiness; unfreeze happens only after every check passes.
// END_CONTRACT: createCutoverRunbook
export function createCutoverRunbook(
  deps: CutoverDependencies,
): CutoverRunbook {
  async function verifyReadiness(
    command: CutoverCommand,
  ): Promise<DeploymentPreflightReport> {
    const prepared = prepareCutover(command);
    return verifyReadinessPrepared(deps, prepared);
  }

  async function execute(
    command: CutoverCommand,
  ): Promise<DeploymentCutoverResult> {
    const prepared = prepareCutover(command);
    const preflight = await verifyReadinessPrepared(deps, prepared);
    const plan = prepared.plan;
    const steps: DeploymentStepOutcome[] = [];

    if (!preflight.ready) {
      const abortedFreeze = await safeCutoverFreezeSnapshot(deps);
      emitMetric(deps, plan, "preflight", "blocked", null, "PREFLIGHT_BLOCKED", null);
      appendAudit(deps, plan, "cutover.aborted", "blocked", null, "PREFLIGHT_BLOCKED", null);
      emitMetric(deps, plan, "cutover", "blocked", null, "PREFLIGHT_BLOCKED", null);
      return Object.freeze({
        outcome: "aborted",
        planId: plan.planId,
        environment: plan.environment,
        version: plan.version,
        steps: Object.freeze([]),
        preflight,
        reconciliation: null,
        smoke: null,
        health: null,
        deploymentId: null,
        frozen: abortedFreeze?.frozen ?? false,
        rollback: null,
        completedAt: nowIso(deps.clock),
      });
    }

    emitMetric(deps, plan, "preflight", "passed", null, null, null);
    appendAudit(deps, plan, "cutover.preflight", "success", null, null, null);
    emitMetric(deps, plan, "cutover", "started", null, null, null);

    let deployment: ApplicationDeploymentEvidence | null = null;
    let health: HealthCheckReport | null = null;
    let smoke: SmokeTestReport | null = null;
    let reconciliation: DeploymentReconciliation | null = null;
    let importedFigures: readonly DeploymentReconciliationFigure[] =
      Object.freeze([]);
    let failure:
      | { readonly step: ReleaseStepKind; readonly code: DeploymentStepFailureCode }
      | null = null;

    for (let index = 0; index < plan.steps.length; index += 1) {
      const step = plan.steps[index];
      if (step === undefined) {
        failInvalid("plan.steps", "step-missing");
      }
      if (failure !== null) {
        steps.push(
          Object.freeze({
            step: step.kind,
            status: "skipped",
            startedAt: nowIso(deps.clock),
            finishedAt: nowIso(deps.clock),
            code: null,
            findings: Object.freeze([]),
          }),
        );
        continue;
      }

      const stepStartedAt = nowIso(deps.clock);
      logMarker(deps.logger, DEPLOYMENT_LOG_MARKERS.executeStep);
      let stepFailure:
        | { readonly code: DeploymentStepFailureCode; readonly message: string }
        | null = null;

      try {
        switch (step.kind) {
          case "preflight":
            stepFailure = null;
            break;
          case "backup-verification":
            stepFailure =
              preflight.backup === null
                ? failureForStep(
                    step.kind,
                    "BACKUP_EVIDENCE_INVALID",
                    "The verified backup evidence is unavailable.",
                  )
                : null;
            break;
          case "migration": {
            const migrationPlan = preflight.migration;
            if (migrationPlan === null) {
              stepFailure = failureForStep(
                step.kind,
                "MIGRATION_RESULT_INVALID",
                "The migration plan is unavailable.",
              );
              break;
            }
            const run = await deps.migration.apply(migrationPlan);
            stepFailure = validateMigrationRun(run, migrationPlan);
            break;
          }
          case "delta-import": {
            logMarker(deps.logger, DEPLOYMENT_LOG_MARKERS.freezeWrites);
            const freeze = await deps.writeFreeze.freeze(
              `cutover:${plan.planId}`,
            );
            if (!freeze.frozen) {
              stepFailure = failureForStep(
                step.kind,
                "FREEZE_NOT_ENFORCED",
                "The write freeze was not confirmed.",
              );
              break;
            }
            let lastFigures: readonly DeploymentReconciliationFigure[] | null =
              null;
            // START_BLOCK_IMPORT_DELTA
            for (const batch of prepared.deltaBatches) {
              logMarker(deps.logger, DEPLOYMENT_LOG_MARKERS.importDelta);
              const result = await deps.deltaImport.importDelta({
                batchId: batch.batchId,
                environment: plan.environment,
                version: plan.version,
                figures: batch.figures,
              });
              if (result.batchId !== batch.batchId) {
                stepFailure = failureForStep(
                  step.kind,
                  "DELTA_IMPORT_INVALID",
                  "The delta import reported a mismatched batch.",
                );
                break;
              }
              try {
                lastFigures = normalizeReconciliationFigures(
                  result.figures,
                  "delta.figures",
                );
              } catch {
                stepFailure = failureForStep(
                  step.kind,
                  "DELTA_IMPORT_INVALID",
                  "The delta import reported invalid reconciliation figures.",
                );
                break;
              }
            }
            if (stepFailure !== null) break;
            const state = await deps.writeFreeze.snapshot();
            if (!state.frozen) {
              stepFailure = failureForStep(
                step.kind,
                "FREEZE_NOT_ENFORCED",
                "The write freeze was lost during delta import.",
              );
              break;
            }
            if (state.writeAttemptsWhileFrozen > 0) {
              stepFailure = failureForStep(
                step.kind,
                "WRITE_FREEZE_VIOLATION",
                "Write attempts were observed while the cutover freeze was active.",
              );
              break;
            }
            importedFigures = lastFigures ?? Object.freeze([]);
            // END_BLOCK_IMPORT_DELTA
            break;
          }
          case "app-deploy": {
            deployment = await deps.application.deploy({
              planId: plan.planId,
              environment: plan.environment,
              version: plan.version,
            });
            if (
              deployment.deployedVersion !== plan.version ||
              deployment.deploymentId.length === 0
            ) {
              stepFailure = failureForStep(
                step.kind,
                "APP_VERSION_MISMATCH",
                "The deployed application version does not match the release plan.",
              );
              break;
            }
            health = await deps.healthChecks.run();
            if (!health.passed) {
              stepFailure = failureForStep(
                step.kind,
                "HEALTH_CHECK_FAILED",
                "A post-deploy health check failed.",
              );
            }
            break;
          }
          case "smoke-tests": {
            logMarker(deps.logger, DEPLOYMENT_LOG_MARKERS.runSmoke);
            smoke = await deps.smokeTests.run();
            if (!smoke.passed) {
              stepFailure = failureForStep(
                step.kind,
                "SMOKE_TEST_FAILED",
                "A role-based smoke test failed.",
              );
            }
            break;
          }
          case "reconciliation": {
            logMarker(deps.logger, DEPLOYMENT_LOG_MARKERS.reconcileTotals);
            reconciliation = reconcileDeploymentTotals(
              prepared.expectedTotals,
              importedFigures,
            );
            if (!reconciliation.passed) {
              stepFailure = failureForStep(
                step.kind,
                "RECONCILIATION_MISMATCH",
                "Reconciled totals do not match the expected figures.",
              );
            }
            break;
          }
          case "unfreeze": {
            const state = await deps.writeFreeze.snapshot();
            if (!state.frozen) {
              stepFailure = failureForStep(
                step.kind,
                "UNFREEZE_FAILED",
                "The write freeze was already released.",
              );
              break;
            }
            if (state.writeAttemptsWhileFrozen > 0) {
              stepFailure = failureForStep(
                step.kind,
                "WRITE_FREEZE_VIOLATION",
                "Write attempts were observed while the cutover freeze was active.",
              );
              break;
            }
            await deps.writeFreeze.unfreeze(`cutover:${plan.planId}`);
            const after = await deps.writeFreeze.snapshot();
            if (after.frozen) {
              stepFailure = failureForStep(
                step.kind,
                "UNFREEZE_FAILED",
                "The write freeze is still active after unfreeze.",
              );
            }
            break;
          }
          default:
            stepFailure = failureForStep(
              step.kind,
              "STEP_TIMEOUT",
              "The release step is not implemented.",
            );
        }
      } catch {
        stepFailure = failureForStep(
          step.kind,
          portFailureCode(step.kind),
          "An injected deployment port failed.",
        );
      }

      const stepFinishedAt = nowIso(deps.clock);
      const elapsedMs =
        Date.parse(stepFinishedAt) - Date.parse(stepStartedAt);
      if (stepFailure === null && elapsedMs > step.timeoutMs) {
        stepFailure = failureForStep(
          step.kind,
          "STEP_TIMEOUT",
          "The release step exceeded its reviewed timeout.",
        );
      }

      if (stepFailure === null) {
        steps.push(
          Object.freeze({
            step: step.kind,
            status: "passed",
            startedAt: stepStartedAt,
            finishedAt: stepFinishedAt,
            code: null,
            findings: Object.freeze([]),
          }),
        );
        emitMetric(deps, plan, "step", "passed", step.kind, null, deployment?.deploymentId ?? null);
        appendAudit(deps, plan, "cutover.step", "success", step.kind, null, deployment?.deploymentId ?? null);
        continue;
      }

      steps.push(
        Object.freeze({
          step: step.kind,
          status: "failed",
          startedAt: stepStartedAt,
          finishedAt: stepFinishedAt,
          code: stepFailure.code,
          findings: Object.freeze([]),
        }),
      );
      emitMetric(
        deps,
        plan,
        "step",
        "failed",
        step.kind,
        stepFailure.code,
        deployment?.deploymentId ?? null,
      );
      appendAudit(
        deps,
        plan,
        "cutover.step",
        "failure",
        step.kind,
        stepFailure.code,
        deployment?.deploymentId ?? null,
      );
      failure = { step: step.kind, code: stepFailure.code };
    }

    if (failure === null) {
      const snapshot = await safeCutoverFreezeSnapshot(deps);
      emitMetric(deps, plan, "cutover", "completed", null, null, deployment?.deploymentId ?? null);
      appendAudit(deps, plan, "cutover.completed", "success", null, null, deployment?.deploymentId ?? null);
      return Object.freeze({
        outcome: "deployed",
        planId: plan.planId,
        environment: plan.environment,
        version: plan.version,
        steps: Object.freeze(steps),
        preflight,
        reconciliation,
        smoke,
        health,
        deploymentId: deployment?.deploymentId ?? null,
        frozen: snapshot?.frozen ?? false,
        rollback: null,
        completedAt: nowIso(deps.clock),
      });
    }

    const failedStep = plan.steps.find(
      (step) => step.kind === failure?.step,
    );
    if (failedStep?.onFailure === "rollback") {
      const rollback = await deps.rollbackService.rollback({
        actor: command.actor,
        plan,
        deployment,
        checkpoint: prepared.checkpoint,
        reason: rollbackReasonForStep(failure.step),
      });
      const cutoverOutcome: DeploymentCutoverOutcome =
        rollback.outcome === "rolled_back"
          ? "rolled_back"
          : rollback.outcome === "diverged"
            ? "rollback_diverged"
            : rollback.outcome === "refused"
              ? "rollback_refused"
              : "rollback_failed";
      emitMetric(
        deps,
        plan,
        "cutover",
        rollback.outcome === "rolled_back" ? "completed" : "failed",
        failure.step,
        failure.code,
        deployment?.deploymentId ?? null,
      );
      appendAudit(
        deps,
        plan,
        "cutover.completed",
        rollback.outcome === "rolled_back" ? "success" : "failure",
        failure.step,
        failure.code,
        deployment?.deploymentId ?? null,
      );
      return Object.freeze({
        outcome: cutoverOutcome,
        planId: plan.planId,
        environment: plan.environment,
        version: plan.version,
        steps: Object.freeze(steps),
        preflight,
        reconciliation,
        smoke,
        health,
        deploymentId: deployment?.deploymentId ?? null,
        frozen: rollback.frozen,
        rollback,
        completedAt: nowIso(deps.clock),
      });
    }

    emitMetric(deps, plan, "cutover", "completed", failure.step, failure.code, deployment?.deploymentId ?? null);
    appendAudit(deps, plan, "cutover.aborted", "failure", failure.step, failure.code, deployment?.deploymentId ?? null);
    const snapshot = await safeCutoverFreezeSnapshot(deps);
    return Object.freeze({
      outcome: "aborted",
      planId: plan.planId,
      environment: plan.environment,
      version: plan.version,
      steps: Object.freeze(steps),
      preflight,
      reconciliation,
      smoke,
      health,
      deploymentId: deployment?.deploymentId ?? null,
      frozen: snapshot?.frozen ?? false,
      rollback: null,
      completedAt: nowIso(deps.clock),
    });
  }

  return Object.freeze({ verifyReadiness, execute });
}

function portFailureCode(kind: ReleaseStepKind): DeploymentStepFailureCode {
  switch (kind) {
    case "migration":
      return "MIGRATION_APPLY_FAILED";
    case "delta-import":
      return "DELTA_IMPORT_FAILED";
    case "app-deploy":
      return "APP_DEPLOY_FAILED";
    case "smoke-tests":
      return "SMOKE_TEST_FAILED";
    case "unfreeze":
      return "UNFREEZE_FAILED";
    default:
      return "STEP_TIMEOUT";
  }
}

function validateMigrationRun(
  value: MigrationRunResult,
  plan: DeploymentMigrationPlan,
): { readonly code: DeploymentStepFailureCode; readonly message: string } | null {
  try {
    const record = requireRecord(value, "migrationRun");
    const applied = requireStringArray(record["applied"], "migrationRun.applied");
    const skipped = requireStringArray(record["skipped"], "migrationRun.skipped");
    const accounted = [...applied, ...skipped];
    if (accounted.length !== plan.steps.length) {
      return failureForStep(
        "migration",
        "MIGRATION_RESULT_INVALID",
        "The migration result does not account for every planned step.",
      );
    }
    const seen = new Set<string>();
    for (const id of accounted) {
      if (!plan.steps.some((step) => step.id === id) || seen.has(id)) {
        return failureForStep(
          "migration",
          "MIGRATION_RESULT_INVALID",
          "The migration result references an unknown or duplicate step.",
        );
      }
      seen.add(id);
    }
    return null;
  } catch {
    return failureForStep(
      "migration",
      "MIGRATION_RESULT_INVALID",
      "The migration result is malformed.",
    );
  }
}

async function safeCutoverFreezeSnapshot(
  deps: CutoverDependencies,
): Promise<WriteFreezeState | null> {
  try {
    return await deps.writeFreeze.snapshot();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------------------------------
 * Composition root
 * ---------------------------------------------------------------------------------------------- */

export interface DeploymentPorts {
  readonly environmentConfig: EnvironmentConfigLoader;
  readonly backup: BackupServicePort;
  readonly parity: ParityGateProvider;
  readonly migration: MigrationRunnerPort;
  readonly deltaImport: DeltaImportOrchestratorPort;
  readonly writeFreeze: WriteFreezeSwitchPort;
  readonly application: DeploymentApplicationPort;
  readonly healthChecks: HealthCheckRegistry;
  readonly smokeTests: SmokeTestRegistry;
  readonly rollback: DeploymentRollbackExecutorPort;
  readonly metrics: DeploymentMetricsSink;
  readonly audit: DeploymentAuditSink;
  readonly clock?: Clock | undefined;
  readonly logger?: DeploymentLogger | undefined;
}

export interface DeploymentServiceOptions {
  /** Reviewed freshness window for the pre-cutover backup. Defaults to 24 hours. */
  readonly backupMaxAgeMs?: number;
}

export const DEFAULT_BACKUP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface DeploymentHealthSnapshot {
  readonly healthy: boolean;
  readonly checkedAt: string;
  readonly frozen: boolean;
  readonly environment: DeploymentEnvironment | null;
  readonly version: string | null;
  readonly deploymentId: string | null;
  readonly checks: readonly HealthCheckResult[];
  readonly lastEvent: DeploymentMetricEvent | null;
}

export interface DeploymentService {
  readonly runbook: CutoverRunbook;
  readonly rollbackService: RollbackService;
  readonly healthChecks: HealthCheckService;
  readonly smokeTests: SmokeTestRegistry;
  readonly metrics: DeploymentMetricsSink;
  readonly audit: DeploymentAuditSink;
  readonly createPlan: (input: CreateReleasePlanInput) => ReleasePlan;
  readonly healthSnapshot: () => Promise<DeploymentHealthSnapshot>;
}

// START_CONTRACT: createDeploymentService
// INPUTS: Injected deployment ports, an optional reviewed backup freshness window and clock/logger.
// OUTPUTS: Composition root exposing the runbook, rollback service, health service, plan factory and snapshot.
// ERRORS: DEPLOYMENTCUTOVER_INVALID_INPUT for a malformed freshness window.
// INVARIANT: The composition root creates no IO, timer, network or filesystem side effect.
// END_CONTRACT: createDeploymentService
export function createDeploymentService(
  ports: DeploymentPorts,
  options: DeploymentServiceOptions = {},
): DeploymentService {
  const clock = ports.clock ?? SYSTEM_CLOCK;
  const logger = resolveLogger(ports.logger);
  const backupMaxAgeMs = requireIntegerInRange(
    options.backupMaxAgeMs ?? DEFAULT_BACKUP_MAX_AGE_MS,
    "backupMaxAgeMs",
    1,
    7 * 24 * 60 * 60 * 1000,
  );
  const healthChecks = createHealthCheckService({
    registry: ports.healthChecks,
    clock,
    logger,
  });
  const rollbackService = createRollbackService({
    writeFreeze: ports.writeFreeze,
    executor: ports.rollback,
    metrics: ports.metrics,
    audit: ports.audit,
    clock,
    logger,
  });
  const runbook = createCutoverRunbook({
    config: ports.environmentConfig,
    backup: ports.backup,
    parity: ports.parity,
    migration: ports.migration,
    deltaImport: ports.deltaImport,
    writeFreeze: ports.writeFreeze,
    application: ports.application,
    healthChecks,
    smokeTests: ports.smokeTests,
    rollbackService,
    metrics: ports.metrics,
    audit: ports.audit,
    clock,
    logger,
    backupMaxAgeMs,
  });
  return Object.freeze({
    runbook,
    rollbackService,
    healthChecks,
    smokeTests: ports.smokeTests,
    metrics: ports.metrics,
    audit: ports.audit,
    createPlan: (input: CreateReleasePlanInput) => createReleasePlan(input),
    healthSnapshot: async (): Promise<DeploymentHealthSnapshot> => {
      const report = await healthChecks.run();
      let frozen = false;
      try {
        frozen = (await ports.writeFreeze.snapshot()).frozen;
      } catch {
        frozen = false;
      }
      const lastEvent = ports.metrics.lastEvent();
      return Object.freeze({
        healthy: report.passed,
        checkedAt: report.checkedAt,
        frozen,
        environment: lastEvent?.environment ?? null,
        version: lastEvent?.version ?? null,
        deploymentId: lastEvent?.deploymentId ?? null,
        checks: report.results,
        lastEvent,
      });
    },
  });
}
