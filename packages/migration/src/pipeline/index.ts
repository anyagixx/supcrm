// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Stage, transform, import, reconcile and roll back SUP business data through injected ports.
// SCOPE: Explicit migration-source gate, immutable staged batches, dependency-ordered idempotent import, typed reconciliation and checkpoint rollback.
// DEPENDS: M-002 persistence conventions (ports only); M-005 crosswalk module ids; M-010..M-014 target modules; M-020/M-022 downstream stage slots.
// LINKS: docs/modules/M-006.xml; docs/verification/V-M-006.xml; docs/adr/ADR-1-functional-parity-over-1c-cloning.md
// END_MODULE_CONTRACT

// START_MODULE_MAP
// validateSourceDescriptor -> explicit source gate, inventory, manifest and checksum diagnostics
// stageBatch -> snapshot validation plus immutable staged records with source references
// transformBatch -> dependency-ordered target envelopes using M-005 crosswalk module ids
// importBatch -> checkpointed, idempotent upsert with source-reference maps
// reconcileBatch -> authorized per-entity counts, reference integrity, content checksums, totals and digest
// rollbackImport -> authorized, verified compensating checkpoint restore with typed refusals
// serializeReconciliationReport -> canonical byte-stable report serialization
// createImportOrchestrator -> public orchestration surface over the injected ports
// createAttachmentImporter -> authorized reference-only attachment accounting with durable dedupe
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Require an explicit dt-backup or full-export descriptor and reject the configuration dump.
// - Harden the source gate: a full export manifest must declare the SUP export signature and a
//   supported inventory schema version, so a mislabeled dump on a neutral path is still refused.
// - Allow a dt-backup to carry an optional export manifest (documented exception for verified backups).
// - Validate manifests, checksums, entity inventories and record counts before reading any data.
// - Verify per-entity inventory checksums against the staged source content; substituted data fails
//   with SOURCE_ENTITY_CHECKSUM_MISMATCH instead of trusting the self-attested source checksum.
// - Stage primitive-only records immutably with sourceUuid/sourceCode references and keep a
//   "__proto__" payload key as an own data property through staging and canonical serialization.
// - Mark project/task stages as forward slots for M-020/M-022: the runtime order is unchanged, but a
//   slot with records stays inactive until the target module is declared available (FORWARD_SLOT_INACTIVE).
// - Import in a frozen dependency order with an idempotent batch id and per-entity source-reference lookup.
// - Count re-upserts as skipped (a replay imports nothing new) and refuse cross-batch source conflicts.
// - Refuse broken references with entity, field and source-reference diagnostics and roll back the checkpoint.
// - Reconcile entity counts, reference integrity, content checksums and exact integer business totals into a
//   canonical report; a non-empty unresolved-reference set fails an otherwise committed reconciliation.
// - Require the administrator role plus canonical user:manage for stage, import, reconcile, rollback and
//   attachment operations; ad-hoc permissions and non-canonical roles are refused.
// - Roll back with a compensating checkpoint only for the latest committed batch: later committed batches,
//   restored-count drift or surviving batch rows fail ROLLBACK_VERIFICATION_FAILED. The port contract
//   documents that checkpoints are global compensating snapshots, not per-batch undo logs.
// - Reconcile sorts staged and target content with the same total (entityKind, sourceReference) comparator,
//   so unsorted exports reconcile deterministically and equal source refs across entity kinds never tie.
// - Attachment import requires authorization, a committed batch and a staged source linkage; unlinked
//   references increment `rejected`, duplicate references are skipped, and dedupe is persisted in the
//   staging store so a new importer instance can replay it. Attachment bytes remain deferred to the
//   object-storage phase: only opaque storage references are accounted for.
// - Emit fixed secret-free markers only; record payloads, personal data and source values are never logged.
// END_CHANGE_SUMMARY

import { createHash } from "node:crypto";

export const MIGRATION_PIPELINE_SCHEMA_VERSION = "1.0.0" as const;

// An explicit full-export manifest signature prevents a mislabeled configuration dump (or an unversioned
// export) from passing the source gate on a neutral file name alone.
export const MIGRATION_EXPORT_SIGNATURE = "SUP-FULL-EXPORT" as const;
export const MIGRATION_INVENTORY_SCHEMA_VERSION = "1.0.0" as const;

export const MIGRATION_LOG_MARKERS = Object.freeze({
  stageBatch: "[MigrationPipeline][ImportOrchestrator][BLOCK_STAGE_BATCH]",
  importBatch: "[MigrationPipeline][ImportOrchestrator][BLOCK_IMPORT_BATCH]",
  reconcileBatch: "[MigrationPipeline][ReconciliationReport][BLOCK_RECONCILE]",
  rollbackImport: "[MigrationPipeline][ImportOrchestrator][BLOCK_ROLLBACK]",
});

// Mirrors the canonical M-003 vocabulary exactly; M-006 does not depend on M-003 and must not invent permissions.
export const CANONICAL_PERMISSIONS = Object.freeze([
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
export type CanonicalPermission = (typeof CANONICAL_PERMISSIONS)[number];

export const CANONICAL_ROLES = Object.freeze([
  "administrator",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "auditor",
  "viewer",
  "client_administrator",
  "client_manager",
  "client_member",
  "client_viewer",
] as const);
export type CanonicalRole = (typeof CANONICAL_ROLES)[number];

export const MIGRATION_REQUIRED_ROLE = "administrator" as const;
export const MIGRATION_REQUIRED_PERMISSION = "user:manage" as const;

export type MigrationPipelineErrorCode =
  | "MIGRATIONPIPELINE_INVALID_INPUT"
  | "MIGRATIONPIPELINE_POLICY_VIOLATION";

export type MigrationDiagnostic =
  | "SOURCE_DESCRIPTOR_REQUIRED"
  | "SOURCE_DESCRIPTOR_INVALID"
  | "SOURCE_DESCRIPTOR_UNSUPPORTED_FIELD"
  | "SOURCE_DESCRIPTOR_SECRET_REJECTED"
  | "SOURCE_IS_CONFIGURATION_DUMP"
  | "SOURCE_KIND_UNSUPPORTED"
  | "SOURCE_MANIFEST_REQUIRED"
  | "SOURCE_MANIFEST_INVALID"
  | "SOURCE_EXPORT_SIGNATURE_REQUIRED"
  | "SOURCE_INVENTORY_SCHEMA_UNSUPPORTED"
  | "SOURCE_DESCRIPTOR_CHECKSUM_MISMATCH"
  | "SOURCE_UNKNOWN_ENTITY"
  | "SOURCE_ENTITY_INVENTORY_INCOMPLETE"
  | "SOURCE_ENTITY_INVENTORY_DUPLICATE"
  | "SOURCE_COUNT_MISMATCH"
  | "SOURCE_READER_CHECKSUM_MISMATCH"
  | "SOURCE_ENTITY_CHECKSUM_MISMATCH"
  | "SOURCE_SNAPSHOT_INVALID"
  | "STAGED_RECORD_INVALID"
  | "STAGED_RECORD_DUPLICATE_SOURCE"
  | "STAGE_PLAN_INVALID"
  | "FORWARD_SLOT_INACTIVE"
  | "BROKEN_SOURCE_REFERENCE"
  | "SOURCE_REFERENCE_CONFLICT"
  | "UNRESOLVED_REFERENCES_PRESENT"
  | "RECONCILIATION_MISMATCH"
  | "BATCH_UNKNOWN"
  | "BATCH_ALREADY_ROLLED_BACK"
  | "BATCH_NOT_IMPORTED"
  | "ROLLBACK_REQUIRES_APPROVAL"
  | "ROLLBACK_LATER_BATCH_EXISTS"
  | "ROLLBACK_VERIFICATION_FAILED"
  | "PERMISSION_NOT_CANONICAL"
  | "ROLE_NOT_CANONICAL"
  | "ACTION_NOT_PERMITTED"
  | "PORTS_INVALID"
  | "ATTACHMENT_INVALID"
  | "ATTACHMENT_BATCH_NOT_COMMITTED";

export interface SourceReferenceValue {
  readonly sourceUuid: string | null;
  readonly sourceCode: string | null;
}

export interface SourceReference extends SourceReferenceValue {
  readonly entityKind: MigrationEntityKind;
}

export interface MigrationDiagnosticDetails {
  readonly field?: string;
  readonly entity?: MigrationEntityKind;
  readonly sourceReference?: SourceReference;
  readonly batchId?: string;
}

export class MigrationPipelineError extends Error {
  readonly code: MigrationPipelineErrorCode;
  readonly diagnostic: MigrationDiagnostic;
  readonly field: string | undefined;
  readonly entity: MigrationEntityKind | undefined;
  readonly sourceReference: SourceReference | undefined;
  readonly batchId: string | undefined;

  constructor(
    code: MigrationPipelineErrorCode,
    diagnostic: MigrationDiagnostic,
    message: string,
    details: MigrationDiagnosticDetails = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.diagnostic = diagnostic;
    this.field = details.field;
    this.entity = details.entity;
    this.sourceReference = details.sourceReference;
    this.batchId = details.batchId;
  }
}

export class InvalidMigrationInputError extends MigrationPipelineError {
  constructor(
    diagnostic: MigrationDiagnostic,
    message: string,
    details: MigrationDiagnosticDetails = {},
  ) {
    super("MIGRATIONPIPELINE_INVALID_INPUT", diagnostic, message, details);
  }
}

export class MigrationPolicyViolationError extends MigrationPipelineError {
  constructor(
    diagnostic: MigrationDiagnostic,
    message: string,
    details: MigrationDiagnosticDetails = {},
  ) {
    super("MIGRATIONPIPELINE_POLICY_VIOLATION", diagnostic, message, details);
  }
}

export interface MigrationClock {
  readonly now: () => Date;
}

export interface MigrationLogger {
  readonly info: (message: string) => void;
}

export interface MigrationIdGenerator {
  readonly nextId: () => string;
}

export interface MigrationActor {
  readonly id: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

export type MigrationEntityKind =
  | "counterparty"
  | "reference-data"
  | "employee"
  | "infrastructure"
  | "contract"
  | "rate"
  | "project"
  | "task";

export const MIGRATION_ENTITY_KINDS = Object.freeze([
  "counterparty",
  "reference-data",
  "employee",
  "infrastructure",
  "contract",
  "rate",
  "project",
  "task",
] as const);

export type MigrationSourceKind = "dt-backup" | "full-export";
export type MigrationBatchStatus = "staged" | "committed" | "failed" | "rolled_back";
export type MigrationPrimitiveValue = string | number | boolean | null;
export type MigrationPayload = Readonly<Record<string, MigrationPrimitiveValue>>;

export interface MigrationEntityReferenceDefinition {
  readonly field: string;
  readonly entityKind: MigrationEntityKind;
}

export interface MigrationEntityDefinition {
  readonly entityKind: MigrationEntityKind;
  readonly targetModule: string;
  readonly stage: number;
  readonly requiredFields: readonly string[];
  readonly references: readonly MigrationEntityReferenceDefinition[];
  readonly businessTotalField: string | null;
  // A forward slot keeps its runtime order but stays inactive until the target module is available.
  readonly forwardSlot: boolean;
}

function defineEntity(
  definition: MigrationEntityDefinition,
): MigrationEntityDefinition {
  return Object.freeze({
    ...definition,
    requiredFields: Object.freeze([...definition.requiredFields]),
    references: Object.freeze(
      definition.references.map((reference) => Object.freeze({ ...reference })),
    ),
  });
}

// M-005 crosswalk target module ids per migrated entity kind; stage numbers encode the dependency order.
export const MIGRATION_ENTITY_DEFINITIONS: Readonly<
  Record<MigrationEntityKind, MigrationEntityDefinition>
> = Object.freeze({
  counterparty: defineEntity({
    entityKind: "counterparty",
    targetModule: "M-010",
    stage: 1,
    requiredFields: ["name"],
    references: [],
    businessTotalField: null,
    forwardSlot: false,
  }),
  "reference-data": defineEntity({
    entityKind: "reference-data",
    targetModule: "M-014",
    stage: 2,
    requiredFields: ["code", "label"],
    references: [],
    businessTotalField: null,
    forwardSlot: false,
  }),
  employee: defineEntity({
    entityKind: "employee",
    targetModule: "M-011",
    stage: 3,
    requiredFields: ["fullName", "plannedLoadMinutes"],
    references: [{ field: "position", entityKind: "reference-data" }],
    businessTotalField: "plannedLoadMinutes",
    forwardSlot: false,
  }),
  infrastructure: defineEntity({
    entityKind: "infrastructure",
    targetModule: "M-012",
    stage: 4,
    requiredFields: ["name"],
    references: [{ field: "owner", entityKind: "counterparty" }],
    businessTotalField: null,
    forwardSlot: false,
  }),
  contract: defineEntity({
    entityKind: "contract",
    targetModule: "M-013",
    stage: 5,
    requiredFields: ["number", "subscriptionHours"],
    references: [{ field: "counterparty", entityKind: "counterparty" }],
    businessTotalField: "subscriptionHours",
    forwardSlot: false,
  }),
  rate: defineEntity({
    entityKind: "rate",
    targetModule: "M-013",
    stage: 6,
    requiredFields: ["amountMinor"],
    references: [
      { field: "contract", entityKind: "contract" },
      { field: "employee", entityKind: "employee" },
    ],
    businessTotalField: "amountMinor",
    forwardSlot: false,
  }),
  project: defineEntity({
    entityKind: "project",
    targetModule: "M-020",
    stage: 7,
    requiredFields: ["name"],
    references: [
      { field: "counterparty", entityKind: "counterparty" },
      { field: "manager", entityKind: "employee" },
    ],
    businessTotalField: null,
    forwardSlot: true,
  }),
  task: defineEntity({
    entityKind: "task",
    targetModule: "M-022",
    stage: 8,
    requiredFields: ["title"],
    references: [{ field: "project", entityKind: "project" }],
    businessTotalField: null,
    forwardSlot: true,
  }),
});

export interface MigrationStagePlanEntry {
  readonly stage: number;
  readonly entityKind: MigrationEntityKind;
  readonly targetModule: string;
  readonly dependsOn: readonly MigrationEntityKind[];
  readonly forwardSlot: boolean;
}

// M-020/M-022 are the project/task targets; M-006 does not depend on them yet, so their slots stay
// inactive until the controller adds the graph dependency and the modules are declared available.
export const MIGRATION_FORWARD_SLOT_MODULES = Object.freeze([
  "M-020",
  "M-022",
] as const);

// START_CONTRACT: stagePlan
// INPUT: none.
// OUTPUT: frozen dependency-ordered stage plan.
// ERROR: none.
// INVARIANT: Stage order is counterparties, reference data, employees, infrastructure, contracts/rates, downstream.
export const MIGRATION_STAGE_PLAN: readonly MigrationStagePlanEntry[] = Object.freeze(
  MIGRATION_ENTITY_KINDS.map((entityKind) => {
    const definition = MIGRATION_ENTITY_DEFINITIONS[entityKind];
    const dependsOn = Object.freeze(
      [...new Set(definition.references.map((reference) => reference.entityKind))].sort(),
    );
    return Object.freeze({
      stage: definition.stage,
      entityKind,
      targetModule: definition.targetModule,
      dependsOn,
      forwardSlot: definition.forwardSlot,
    });
  }).sort((left, right) => left.stage - right.stage),
);
// END_CONTRACT: stagePlan

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => canonicalize(entry));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.entries(record)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    // A null-prototype accumulator keeps an own "__proto__" payload key instead of mutating the prototype.
    const accumulator = Object.create(null) as Record<string, unknown>;
    for (const [key, entry] of entries) {
      accumulator[key] = canonicalize(entry);
    }
    return accumulator;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

export const MIGRATION_STAGE_PLAN_HASH: string = sha256Hex(
  canonicalJson({
    schemaVersion: MIGRATION_PIPELINE_SCHEMA_VERSION,
    stagePlan: MIGRATION_STAGE_PLAN,
  }),
);

export function stagePlanHash(): string {
  return MIGRATION_STAGE_PLAN_HASH;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const SECRET_KEY_PATTERN =
  /password|passwd|passphrase|token|secret|apikey|privatekey|credential|парол|токен|секрет/i;
const SECRET_VALUE_PATTERN =
  /(?:password|passwd|token|secret|api[_-]?key)\s*[:=]\s*\S+/i;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const EXPORTED_AT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const CONFIGURATION_DUMP_PATTERN =
  /sup_conf_xml|configdumpinfo|configuration\.xml|configdump\.xml/i;

function detailsOf(
  field?: string,
  entity?: MigrationEntityKind,
  sourceReference?: SourceReference,
  batchId?: string,
): MigrationDiagnosticDetails {
  return {
    ...(field === undefined ? {} : { field }),
    ...(entity === undefined ? {} : { entity }),
    ...(sourceReference === undefined ? {} : { sourceReference }),
    ...(batchId === undefined ? {} : { batchId }),
  };
}

function failInput(
  diagnostic: MigrationDiagnostic,
  field: string,
  requirement: string,
  entity?: MigrationEntityKind,
  sourceReference?: SourceReference,
  batchId?: string,
): never {
  throw new InvalidMigrationInputError(
    diagnostic,
    `${field} ${requirement}`,
    detailsOf(field, entity, sourceReference, batchId),
  );
}

function failPolicy(
  diagnostic: MigrationDiagnostic,
  field: string,
  requirement: string,
  entity?: MigrationEntityKind,
  sourceReference?: SourceReference,
  batchId?: string,
): never {
  throw new MigrationPolicyViolationError(
    diagnostic,
    `${field} ${requirement}`,
    detailsOf(field, entity, sourceReference, batchId),
  );
}

function asRecord(
  value: unknown,
  field: string,
  diagnostic: MigrationDiagnostic,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInput(diagnostic, field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function asArray(
  value: unknown,
  field: string,
  diagnostic: MigrationDiagnostic,
): readonly unknown[] {
  if (!Array.isArray(value)) {
    failInput(diagnostic, field, "must be an array.");
  }
  return value;
}

function asString(
  value: unknown,
  field: string,
  diagnostic: MigrationDiagnostic,
): string {
  if (typeof value !== "string" || value.length === 0) {
    failInput(diagnostic, field, "must be a non-empty string.");
  }
  return value;
}

function asNonNegativeInteger(
  value: unknown,
  field: string,
  diagnostic: MigrationDiagnostic,
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    failInput(diagnostic, field, "must be a non-negative safe integer.");
  }
  return value;
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
  diagnostic: MigrationDiagnostic,
): void {
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    failInput(diagnostic, field, "contains unsupported fields.");
  }
}

function normalizeSha256(
  value: unknown,
  field: string,
  diagnostic: MigrationDiagnostic,
): string {
  const text = asString(value, field, diagnostic).trim().toLowerCase();
  const normalized = text.startsWith("sha256:") ? text.slice("sha256:".length) : text;
  if (!SHA256_PATTERN.test(normalized)) {
    failInput(diagnostic, field, "must be a SHA-256 hex digest.");
  }
  return normalized;
}

function isMigrationEntityKind(value: unknown): value is MigrationEntityKind {
  return (
    typeof value === "string" &&
    (MIGRATION_ENTITY_KINDS as readonly string[]).includes(value)
  );
}

function isCanonicalPermission(value: string): value is CanonicalPermission {
  return (CANONICAL_PERMISSIONS as readonly string[]).includes(value);
}

function isCanonicalRole(value: string): value is CanonicalRole {
  return (CANONICAL_ROLES as readonly string[]).includes(value);
}

export interface MigrationSourceManifest {
  readonly path: string;
  readonly checksum: string;
  readonly exportSignature: string;
  readonly inventorySchemaVersion: string;
}

export interface SourceEntityInventory {
  readonly entityKind: string;
  readonly recordCount: number;
  readonly checksum?: string | null;
}

export interface MigrationSourceDescriptor {
  readonly kind: string;
  readonly sourceId: string;
  readonly sourcePath: string;
  readonly exportedAt: string;
  readonly checksum: string;
  readonly manifest?: MigrationSourceManifest | null;
  readonly entities: readonly SourceEntityInventory[];
}

export interface ValidatedSourceDescriptor {
  readonly kind: MigrationSourceKind;
  readonly sourceId: string;
  readonly sourcePath: string;
  readonly exportedAt: string;
  readonly checksum: string;
  readonly manifest: MigrationSourceManifest | null;
  readonly entities: readonly {
    readonly entityKind: MigrationEntityKind;
    readonly recordCount: number;
    readonly checksum: string | null;
  }[];
}

export interface SourceDescriptorChecksumInput {
  readonly kind: string;
  readonly sourceId: string;
  readonly sourcePath: string;
  readonly exportedAt: string;
  readonly manifest: MigrationSourceManifest | null;
  readonly entities: readonly SourceEntityInventory[];
}

// START_CONTRACT: computeSourceDescriptorChecksum
// INPUT: descriptor identity, manifest and entity inventory.
// OUTPUT: SHA-256 over a canonical, sorted projection.
// ERROR: none; malformed values are normalized as text.
// INVARIANT: Entity order and key order never change the checksum.
export function computeSourceDescriptorChecksum(
  input: SourceDescriptorChecksumInput,
): string {
  const entities = input.entities
    .map((entity) => ({
      entityKind: entity.entityKind,
      recordCount: entity.recordCount,
      checksum:
        typeof entity.checksum === "string"
          ? entity.checksum.trim().toLowerCase()
          : null,
    }))
    .sort((left, right) =>
      left.entityKind < right.entityKind ? -1 : left.entityKind > right.entityKind ? 1 : 0,
    );
  const projection = {
    schemaVersion: MIGRATION_PIPELINE_SCHEMA_VERSION,
    kind: input.kind,
    sourceId: input.sourceId,
    sourcePath: input.sourcePath,
    exportedAt: input.exportedAt,
    manifest:
      input.manifest === null
        ? null
        : {
            path: input.manifest.path,
            checksum: input.manifest.checksum.trim().toLowerCase(),
            exportSignature: input.manifest.exportSignature,
            inventorySchemaVersion: input.manifest.inventorySchemaVersion,
          },
    entities,
  };
  return sha256Hex(canonicalJson(projection));
}
// END_CONTRACT: computeSourceDescriptorChecksum

export interface MigrationEntityContentRecord {
  readonly sourceUuid: string | null;
  readonly sourceCode: string | null;
  readonly payload: MigrationPayload;
}

function compareSourceReferenceTuple(
  left: { readonly sourceUuid: string | null; readonly sourceCode: string | null },
  right: { readonly sourceUuid: string | null; readonly sourceCode: string | null },
): number {
  const leftKey = `${left.sourceUuid ?? ""}\u0000${left.sourceCode ?? ""}`;
  const rightKey = `${right.sourceUuid ?? ""}\u0000${right.sourceCode ?? ""}`;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

// START_CONTRACT: computeEntityContentChecksum
// INPUT: staged or target content records for one entity kind.
// OUTPUT: SHA-256 over the canonical, source-reference-sorted content.
// ERROR: none.
// INVARIANT: Source order never changes the checksum; only the sorted content matters.
export function computeEntityContentChecksum(
  records: readonly MigrationEntityContentRecord[],
): string {
  const sorted = [...records].sort(compareSourceReferenceTuple);
  return sha256Hex(
    canonicalJson(
      sorted.map((record) => ({
        sourceUuid: record.sourceUuid,
        sourceCode: record.sourceCode,
        payload: record.payload,
      })),
    ),
  );
}
// END_CONTRACT: computeEntityContentChecksum

function assertDescriptorSecretFree(value: unknown, field: string): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      assertDescriptorSecretFree(entry, `${field}[${index}]`),
    );
    return;
  }
  if (typeof value === "string") {
    if (SECRET_VALUE_PATTERN.test(value)) {
      failInput(
        "SOURCE_DESCRIPTOR_SECRET_REJECTED",
        field,
        "must not carry credential material.",
      );
    }
    return;
  }
  if (value === null || typeof value !== "object") {
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      failInput(
        "SOURCE_DESCRIPTOR_SECRET_REJECTED",
        `${field}.${key}`,
        "must not carry credential material.",
      );
    }
    assertDescriptorSecretFree(entry, `${field}.${key}`);
  }
}

function assertNotConfigurationDumpPath(
  sourcePath: string,
  field: string,
): void {
  if (CONFIGURATION_DUMP_PATTERN.test(sourcePath.replace(/\\/g, "/"))) {
    failInput(
      "SOURCE_IS_CONFIGURATION_DUMP",
      field,
      "must reference a .dt backup or complete data export, not the configuration dump.",
    );
  }
}

// START_CONTRACT: validateSourceDescriptor
// INPUT: untrusted migration source descriptor.
// OUTPUT: frozen, normalized descriptor identity with complete entity inventory.
// ERROR: MIGRATIONPIPELINE_INVALID_INPUT with precise source diagnostics.
// INVARIANT: The configuration dump, missing manifests, unknown entities and inconsistent checksums are refused.
// START_BLOCK_VALIDATE_SOURCE
export function validateSourceDescriptor(
  descriptor: unknown,
): ValidatedSourceDescriptor {
  if (
    descriptor === null ||
    descriptor === undefined ||
    typeof descriptor !== "object" ||
    Array.isArray(descriptor)
  ) {
    failInput(
      "SOURCE_DESCRIPTOR_REQUIRED",
      "descriptor",
      "must be supplied explicitly as a migration source descriptor.",
    );
  }

  const record = descriptor as Record<string, unknown>;
  assertDescriptorSecretFree(record, "descriptor");
  assertAllowedKeys(
    record,
    ["kind", "sourceId", "sourcePath", "exportedAt", "checksum", "manifest", "entities"],
    "descriptor",
    "SOURCE_DESCRIPTOR_UNSUPPORTED_FIELD",
  );

  const kindValue = record.kind;
  if (kindValue === "configuration-dump") {
    failInput(
      "SOURCE_IS_CONFIGURATION_DUMP",
      "descriptor.kind",
      "must not be the configuration dump; supply a .dt backup or complete data export.",
    );
  }
  if (kindValue !== "dt-backup" && kindValue !== "full-export") {
    failInput(
      "SOURCE_KIND_UNSUPPORTED",
      "descriptor.kind",
      "must be dt-backup or full-export.",
    );
  }
  const kind: MigrationSourceKind = kindValue;

  const sourceId = asString(
    record.sourceId,
    "descriptor.sourceId",
    "SOURCE_DESCRIPTOR_INVALID",
  );
  const sourcePath = asString(
    record.sourcePath,
    "descriptor.sourcePath",
    "SOURCE_DESCRIPTOR_INVALID",
  );
  if (CONTROL_CHARACTER_PATTERN.test(sourcePath) || sourcePath.trim() !== sourcePath) {
    failInput(
      "SOURCE_DESCRIPTOR_INVALID",
      "descriptor.sourcePath",
      "must be a control-character-free path.",
    );
  }
  assertNotConfigurationDumpPath(sourcePath, "descriptor.sourcePath");
  if (kind === "dt-backup" && !sourcePath.toLowerCase().endsWith(".dt")) {
    failInput(
      "SOURCE_KIND_UNSUPPORTED",
      "descriptor.sourcePath",
      "must reference a .dt backup file for kind dt-backup.",
    );
  }
  if (kind === "full-export" && sourcePath.toLowerCase().endsWith(".dt")) {
    failInput(
      "SOURCE_KIND_UNSUPPORTED",
      "descriptor.sourcePath",
      "must reference a complete export for kind full-export.",
    );
  }

  const exportedAt = asString(
    record.exportedAt,
    "descriptor.exportedAt",
    "SOURCE_DESCRIPTOR_INVALID",
  );
  if (!EXPORTED_AT_PATTERN.test(exportedAt) || Number.isNaN(Date.parse(exportedAt))) {
    failInput(
      "SOURCE_DESCRIPTOR_INVALID",
      "descriptor.exportedAt",
      "must be a canonical UTC timestamp.",
    );
  }

  const checksum = normalizeSha256(
    record.checksum,
    "descriptor.checksum",
    "SOURCE_DESCRIPTOR_INVALID",
  );

  let manifest: MigrationSourceManifest | null = null;
  if (record.manifest !== undefined && record.manifest !== null) {
    const manifestRecord = asRecord(
      record.manifest,
      "descriptor.manifest",
      "SOURCE_MANIFEST_INVALID",
    );
    assertAllowedKeys(
      manifestRecord,
      ["path", "checksum", "exportSignature", "inventorySchemaVersion"],
      "descriptor.manifest",
      "SOURCE_MANIFEST_INVALID",
    );
    const exportSignature = asString(
      manifestRecord.exportSignature,
      "descriptor.manifest.exportSignature",
      "SOURCE_EXPORT_SIGNATURE_REQUIRED",
    );
    if (exportSignature !== MIGRATION_EXPORT_SIGNATURE) {
      failInput(
        "SOURCE_EXPORT_SIGNATURE_REQUIRED",
        "descriptor.manifest.exportSignature",
        `must be the explicit ${MIGRATION_EXPORT_SIGNATURE} export signature.`,
      );
    }
    const inventorySchemaVersion = asString(
      manifestRecord.inventorySchemaVersion,
      "descriptor.manifest.inventorySchemaVersion",
      "SOURCE_INVENTORY_SCHEMA_UNSUPPORTED",
    );
    if (inventorySchemaVersion !== MIGRATION_INVENTORY_SCHEMA_VERSION) {
      failInput(
        "SOURCE_INVENTORY_SCHEMA_UNSUPPORTED",
        "descriptor.manifest.inventorySchemaVersion",
        `must be the supported inventory schema ${MIGRATION_INVENTORY_SCHEMA_VERSION}.`,
      );
    }
    manifest = Object.freeze({
      path: asString(
        manifestRecord.path,
        "descriptor.manifest.path",
        "SOURCE_MANIFEST_INVALID",
      ),
      checksum: normalizeSha256(
        manifestRecord.checksum,
        "descriptor.manifest.checksum",
        "SOURCE_MANIFEST_INVALID",
      ),
      exportSignature,
      inventorySchemaVersion,
    });
  }
  if (kind === "full-export" && manifest === null) {
    failInput(
      "SOURCE_MANIFEST_REQUIRED",
      "descriptor.manifest",
      "is required for a full-export source with an explicit export signature and inventory schema version.",
    );
  }
  // Documented exception: a verified .dt backup may carry the same signed inventory manifest as an export.
  // It is never required for dt-backup, but when supplied it must satisfy the full manifest contract.

  const entityValues = asArray(
    record.entities,
    "descriptor.entities",
    "SOURCE_DESCRIPTOR_INVALID",
  );
  if (entityValues.length === 0) {
    failInput(
      "SOURCE_ENTITY_INVENTORY_INCOMPLETE",
      "descriptor.entities",
      "must list every migrated entity kind.",
    );
  }

  const seen = new Set<MigrationEntityKind>();
  const entities: {
    entityKind: MigrationEntityKind;
    recordCount: number;
    checksum: string | null;
  }[] = [];
  for (const [index, entityValue] of entityValues.entries()) {
    const field = `descriptor.entities[${index}]`;
    const entityRecord = asRecord(
      entityValue,
      field,
      "SOURCE_DESCRIPTOR_INVALID",
    );
    assertAllowedKeys(
      entityRecord,
      ["entityKind", "recordCount", "checksum"],
      field,
      "SOURCE_DESCRIPTOR_UNSUPPORTED_FIELD",
    );
    const entityKind = entityRecord.entityKind;
    if (!isMigrationEntityKind(entityKind)) {
      failInput(
        "SOURCE_UNKNOWN_ENTITY",
        `${field}.entityKind`,
        "must be a known migrated entity kind.",
      );
    }
    if (seen.has(entityKind)) {
      failInput(
        "SOURCE_ENTITY_INVENTORY_DUPLICATE",
        `${field}.entityKind`,
        `duplicates entity kind ${entityKind}.`,
      );
    }
    seen.add(entityKind);
    const recordCount = asNonNegativeInteger(
      entityRecord.recordCount,
      `${field}.recordCount`,
      "SOURCE_DESCRIPTOR_INVALID",
    );
    const entityChecksum =
      entityRecord.checksum === undefined || entityRecord.checksum === null
        ? null
        : normalizeSha256(
            entityRecord.checksum,
            `${field}.checksum`,
            "SOURCE_DESCRIPTOR_INVALID",
          );
    entities.push({ entityKind, recordCount, checksum: entityChecksum });
  }

  const missing = MIGRATION_ENTITY_KINDS.filter((entityKind) => !seen.has(entityKind));
  if (missing.length > 0) {
    failInput(
      "SOURCE_ENTITY_INVENTORY_INCOMPLETE",
      "descriptor.entities",
      `must list every migrated entity kind; missing ${missing.join(", ")}.`,
    );
  }

  const expectedChecksum = computeSourceDescriptorChecksum({
    kind,
    sourceId,
    sourcePath,
    exportedAt,
    manifest,
    entities,
  });
  if (expectedChecksum !== checksum) {
    failInput(
      "SOURCE_DESCRIPTOR_CHECKSUM_MISMATCH",
      "descriptor.checksum",
      "does not match the descriptor identity, manifest and entity inventory.",
    );
  }

  const projectedEntities = entities
    .map((entity) =>
      Object.freeze({
        entityKind: entity.entityKind,
        recordCount: entity.recordCount,
        checksum: entity.checksum,
      }),
    )
    .sort((left, right) => left.entityKind.localeCompare(right.entityKind, "en"));

  return Object.freeze({
    kind,
    sourceId,
    sourcePath,
    exportedAt,
    checksum,
    manifest,
    entities: Object.freeze(projectedEntities),
  });
}
// END_BLOCK_VALIDATE_SOURCE
// END_CONTRACT: validateSourceDescriptor

export function computeBatchId(descriptor: ValidatedSourceDescriptor): string {
  return `mig_${sha256Hex(
    `${MIGRATION_PIPELINE_SCHEMA_VERSION}\u0000${descriptor.checksum}\u0000${MIGRATION_STAGE_PLAN_HASH}`,
  )}`;
}

export interface MigrationSourceRecord {
  readonly sourceUuid?: string | null;
  readonly sourceCode?: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface SourceSnapshotEntity {
  readonly entityKind: string;
  readonly recordCount: number;
  readonly records: readonly MigrationSourceRecord[];
}

export interface SourceSnapshot {
  readonly checksum: string;
  readonly entities: readonly SourceSnapshotEntity[];
}

export interface MigrationSourceReader {
  readonly readSource: (descriptor: ValidatedSourceDescriptor) => Promise<SourceSnapshot>;
}

export interface StagedRecord {
  readonly entityKind: MigrationEntityKind;
  readonly stage: number;
  readonly targetModule: string;
  readonly ordinal: number;
  readonly sourceReference: SourceReference;
  readonly payload: MigrationPayload;
}

export interface StagedEntity {
  readonly entityKind: MigrationEntityKind;
  readonly targetModule: string;
  readonly stage: number;
  readonly recordCount: number;
}

export interface StagedBatch {
  readonly schemaVersion: typeof MIGRATION_PIPELINE_SCHEMA_VERSION;
  readonly batchId: string;
  readonly sourceId: string;
  readonly sourceKind: MigrationSourceKind;
  readonly sourceChecksum: string;
  readonly stagePlanHash: string;
  readonly stagedAt: string;
  readonly entities: readonly StagedEntity[];
  readonly records: readonly StagedRecord[];
  readonly recordCount: number;
  readonly status: MigrationBatchStatus;
  readonly checkpointId: string | null;
  readonly reportDigest: string | null;
}

export interface MigrationStageStore {
  readonly loadBatch: (batchId: string) => Promise<StagedBatch | null>;
  readonly saveBatch: (batch: StagedBatch) => Promise<void>;
  // Storage order is creation order; rollback uses it to detect batches committed after the target batch.
  readonly listBatches: () => Promise<readonly StagedBatch[]>;
  // Durable attachment-reference ledger, so replayable dedupe survives a new importer instance.
  readonly loadAttachmentReferences: (batchId: string) => Promise<readonly string[]>;
  readonly saveAttachmentReferences: (
    batchId: string,
    references: readonly string[],
  ) => Promise<void>;
}

export interface TargetRecord {
  readonly id: string;
  readonly batchId: string;
  readonly entityKind: MigrationEntityKind;
  readonly targetModule: string;
  readonly stage: number;
  readonly sourceUuid: string | null;
  readonly sourceCode: string | null;
  readonly payload: MigrationPayload;
}

export interface TargetUpsertInput {
  readonly id: string;
  readonly batchId: string;
  readonly entityKind: MigrationEntityKind;
  readonly targetModule: string;
  readonly stage: number;
  readonly sourceReference: SourceReference;
  readonly payload: MigrationPayload;
}

export interface MigrationTargetRepository {
  readonly upsert: (input: TargetUpsertInput) => Promise<TargetRecord>;
  readonly findBySourceReference: (
    entityKind: MigrationEntityKind,
    sourceReference: SourceReferenceValue,
  ) => Promise<TargetRecord | null>;
  readonly listByBatch: (batchId: string) => Promise<readonly TargetRecord[]>;
  readonly countByBatch: (batchId: string) => Promise<number>;
}

export interface MigrationCheckpointRestore {
  readonly checkpointId: string;
  // Entity totals immediately before the restore; rollback compares them with the restored totals.
  readonly preRestoreEntities: readonly {
    readonly entityKind: string;
    readonly recordCount: number;
  }[];
  readonly restoredEntities: readonly {
    readonly entityKind: string;
    readonly recordCount: number;
  }[];
}

/**
 * Compensating-rollback contract.
 *
 * A checkpoint is a global snapshot of the target state taken before one batch import. It is a
 * compensating mechanism, not a per-batch undo log: restoring it removes every write made after the
 * snapshot, so a batch may only be rolled back while no later batch has committed. `restoreCheckpoint`
 * must restore exactly once and report both the pre-restore totals (`preRestoreEntities`) and the
 * post-restore totals (`restoredEntities`); callers verify them against the imported counts and then
 * release the checkpoint. A failed verification must be reported, not repaired locally.
 */
export interface MigrationTransactionManager {
  readonly beginCheckpoint: (label: string) => Promise<string>;
  readonly runInTransaction: <T>(
    checkpointId: string,
    work: () => Promise<T>,
  ) => Promise<T>;
  readonly restoreCheckpoint: (
    checkpointId: string,
  ) => Promise<MigrationCheckpointRestore>;
  readonly releaseCheckpoint: (checkpointId: string) => Promise<void>;
}

export interface MigrationCheckpointParticipant {
  readonly captureCheckpointState: () => unknown;
  readonly restoreCheckpointState: (state: unknown) => void;
  readonly checkpointCounts: () => readonly {
    readonly entityKind: string;
    readonly recordCount: number;
  }[];
}

export interface MigrationPipelinePorts {
  readonly sourceReader: MigrationSourceReader;
  readonly stageStore: MigrationStageStore;
  readonly targetRepository: MigrationTargetRepository;
  readonly transactionManager: MigrationTransactionManager;
  readonly clock: MigrationClock;
  readonly logger: MigrationLogger;
  readonly idGenerator: MigrationIdGenerator;
  // Target modules that are implemented and may accept data. Forward slots (M-020/M-022) stay inactive
  // until the controller adds the graph dependency and lists them here.
  readonly availableTargetModules?: readonly string[];
}

export interface StageBatchInput {
  readonly actor: MigrationActor;
  readonly descriptor: unknown;
}

export interface TransformBatchInput {
  readonly batch: StagedBatch;
}

export interface EnvelopeReference {
  readonly field: string;
  readonly entityKind: MigrationEntityKind;
  readonly value: string;
}

export interface TargetEntityEnvelope {
  readonly batchId: string;
  readonly entityKind: MigrationEntityKind;
  readonly targetModule: string;
  readonly stage: number;
  readonly ordinal: number;
  readonly sourceReference: SourceReference;
  readonly payload: MigrationPayload;
  readonly references: readonly EnvelopeReference[];
}

export interface TransformedBatch {
  readonly batchId: string;
  readonly stagePlanHash: string;
  readonly envelopes: readonly TargetEntityEnvelope[];
  readonly entityCounts: readonly StagedEntity[];
}

export interface EntityReconciliation {
  readonly entityKind: MigrationEntityKind;
  readonly targetModule: string;
  readonly stage: number;
  readonly staged: number;
  readonly imported: number;
  readonly skipped: number;
  readonly failed: number;
  readonly checksum: string;
}

export interface UnresolvedReference {
  readonly entityKind: MigrationEntityKind;
  readonly field: string;
  readonly referencedEntityKind: MigrationEntityKind;
  readonly sourceReference: SourceReferenceValue;
}

export interface BusinessTotal {
  readonly entityKind: MigrationEntityKind;
  readonly field: string;
  readonly total: number;
  readonly recordCount: number;
}

export interface ReconciliationReport {
  readonly schemaVersion: typeof MIGRATION_PIPELINE_SCHEMA_VERSION;
  readonly batchId: string;
  readonly sourceChecksum: string;
  readonly stagePlanHash: string;
  readonly entities: readonly EntityReconciliation[];
  readonly unresolvedReferences: readonly UnresolvedReference[];
  readonly businessTotals: readonly BusinessTotal[];
  readonly checksum: string;
  readonly digest: string;
}

export interface ImportBatchInput {
  readonly actor: MigrationActor;
  readonly batchId: string;
}

export interface ReconcileBatchInput {
  readonly actor: MigrationActor;
  readonly batchId: string;
}

export interface MigrateInput {
  readonly actor: MigrationActor;
  readonly descriptor: unknown;
}

export interface SourceReferenceMapEntry {
  readonly entityKind: MigrationEntityKind;
  readonly sourceUuid: string | null;
  readonly sourceCode: string | null;
  readonly targetId: string;
}

export interface ImportResult {
  readonly batchId: string;
  readonly status: "committed";
  readonly imported: number;
  readonly skipped: number;
  readonly sourceReferenceMap: readonly SourceReferenceMapEntry[];
  readonly report: ReconciliationReport;
}

export interface RollbackImportInput {
  readonly actor: MigrationActor;
  readonly batchId: string;
  readonly allowCommittedRollback?: boolean;
}

export interface RollbackResult {
  readonly batchId: string;
  readonly status: "rolled_back";
  readonly checkpointId: string;
  readonly restoredEntities: readonly {
    readonly entityKind: MigrationEntityKind;
    readonly recordCount: number;
  }[];
}

function assertPorts(ports: MigrationPipelinePorts): MigrationPipelinePorts {
  const record = asRecord(ports, "ports", "PORTS_INVALID");
  const required: readonly [string, unknown][] = [
    ["sourceReader.readSource", (record.sourceReader as Record<string, unknown> | undefined)?.readSource],
    ["stageStore.loadBatch", (record.stageStore as Record<string, unknown> | undefined)?.loadBatch],
    ["stageStore.saveBatch", (record.stageStore as Record<string, unknown> | undefined)?.saveBatch],
    ["stageStore.listBatches", (record.stageStore as Record<string, unknown> | undefined)?.listBatches],
    [
      "stageStore.loadAttachmentReferences",
      (record.stageStore as Record<string, unknown> | undefined)?.loadAttachmentReferences,
    ],
    [
      "stageStore.saveAttachmentReferences",
      (record.stageStore as Record<string, unknown> | undefined)?.saveAttachmentReferences,
    ],
    [
      "targetRepository.upsert",
      (record.targetRepository as Record<string, unknown> | undefined)?.upsert,
    ],
    [
      "targetRepository.findBySourceReference",
      (record.targetRepository as Record<string, unknown> | undefined)?.findBySourceReference,
    ],
    [
      "targetRepository.listByBatch",
      (record.targetRepository as Record<string, unknown> | undefined)?.listByBatch,
    ],
    [
      "targetRepository.countByBatch",
      (record.targetRepository as Record<string, unknown> | undefined)?.countByBatch,
    ],
    [
      "transactionManager.beginCheckpoint",
      (record.transactionManager as Record<string, unknown> | undefined)?.beginCheckpoint,
    ],
    [
      "transactionManager.runInTransaction",
      (record.transactionManager as Record<string, unknown> | undefined)?.runInTransaction,
    ],
    [
      "transactionManager.restoreCheckpoint",
      (record.transactionManager as Record<string, unknown> | undefined)?.restoreCheckpoint,
    ],
    [
      "transactionManager.releaseCheckpoint",
      (record.transactionManager as Record<string, unknown> | undefined)?.releaseCheckpoint,
    ],
    ["clock.now", (record.clock as Record<string, unknown> | undefined)?.now],
    ["logger.info", (record.logger as Record<string, unknown> | undefined)?.info],
    ["idGenerator.nextId", (record.idGenerator as Record<string, unknown> | undefined)?.nextId],
  ];
  for (const [field, candidate] of required) {
    if (typeof candidate !== "function") {
      failInput("PORTS_INVALID", `ports.${field}`, "must be a function.");
    }
  }
  if (record.availableTargetModules !== undefined) {
    const modules = asArray(
      record.availableTargetModules,
      "ports.availableTargetModules",
      "PORTS_INVALID",
    );
    for (const [index, module] of modules.entries()) {
      asString(module, `ports.availableTargetModules[${index}]`, "PORTS_INVALID");
    }
  }
  return ports;
}

function assertForwardSlotsActive(
  entities: readonly { readonly entityKind: MigrationEntityKind; readonly recordCount: number }[],
  availableTargetModules: readonly string[] | undefined,
  fieldPrefix: string,
  batchId?: string,
): void {
  for (const entity of entities) {
    const definition = MIGRATION_ENTITY_DEFINITIONS[entity.entityKind];
    if (!definition.forwardSlot || entity.recordCount === 0) {
      continue;
    }
    if (availableTargetModules?.includes(definition.targetModule)) {
      continue;
    }
    failInput(
      "FORWARD_SLOT_INACTIVE",
      `${fieldPrefix}.${entity.entityKind}`,
      `targets forward module ${definition.targetModule}, which must stay inactive until the target module is available.`,
      entity.entityKind,
      undefined,
      batchId,
    );
  }
}

function assertActor(actor: MigrationActor, action: string): void {
  const record = asRecord(actor, "actor", "PORTS_INVALID");
  asString(record.id, "actor.id", "PORTS_INVALID");
  const roles = asArray(record.roles, "actor.roles", "PORTS_INVALID");
  const permissions = asArray(
    record.permissions,
    "actor.permissions",
    "PORTS_INVALID",
  );
  for (const [index, role] of roles.entries()) {
    const roleValue = asString(role, `actor.roles[${index}]`, "PORTS_INVALID");
    if (!isCanonicalRole(roleValue)) {
      failPolicy(
        "ROLE_NOT_CANONICAL",
        `actor.roles[${index}]`,
        "is not part of the canonical role vocabulary.",
      );
    }
  }
  for (const [index, permission] of permissions.entries()) {
    const permissionValue = asString(
      permission,
      `actor.permissions[${index}]`,
      "PORTS_INVALID",
    );
    if (!isCanonicalPermission(permissionValue)) {
      failPolicy(
        "PERMISSION_NOT_CANONICAL",
        `actor.permissions[${index}]`,
        "is not part of the canonical 13-permission vocabulary.",
      );
    }
  }
  const roleSet = roles as readonly CanonicalRole[];
  const permissionSet = permissions as readonly CanonicalPermission[];
  if (
    !roleSet.includes(MIGRATION_REQUIRED_ROLE) ||
    !permissionSet.includes(MIGRATION_REQUIRED_PERMISSION)
  ) {
    failPolicy(
      "ACTION_NOT_PERMITTED",
      "actor",
      `must hold the ${MIGRATION_REQUIRED_ROLE} role and the ${MIGRATION_REQUIRED_PERMISSION} permission to ${action}.`,
    );
  }
}

function freezePayload(
  payload: Record<string, MigrationPrimitiveValue>,
): MigrationPayload {
  return Object.freeze({ ...payload });
}

function freezeStagedBatch(batch: StagedBatch): StagedBatch {
  return Object.freeze({
    ...batch,
    entities: Object.freeze([...batch.entities]),
    records: Object.freeze([...batch.records]),
  });
}

function withBatchState(
  batch: StagedBatch,
  status: MigrationBatchStatus,
  checkpointId: string | null,
  reportDigest: string | null,
): StagedBatch {
  return freezeStagedBatch({ ...batch, status, checkpointId, reportDigest });
}

function sourceReferenceKey(reference: SourceReferenceValue): string {
  return reference.sourceUuid !== null
    ? `uuid:${reference.sourceUuid.toLowerCase()}`
    : `code:${reference.sourceCode ?? ""}`;
}

function referenceLookup(value: string): SourceReferenceValue {
  const text = value.trim();
  return UUID_PATTERN.test(text)
    ? Object.freeze({ sourceUuid: text.toLowerCase(), sourceCode: null })
    : Object.freeze({ sourceUuid: null, sourceCode: text });
}

function readStagedSource(
  value: unknown,
  field: string,
  entityKind: MigrationEntityKind,
): SourceReference {
  const record = asRecord(value, field, "STAGED_RECORD_INVALID");
  const rawUuid = record.sourceUuid;
  const rawCode = record.sourceCode;
  const sourceUuid =
    rawUuid === undefined || rawUuid === null
      ? null
      : asString(rawUuid, `${field}.sourceUuid`, "STAGED_RECORD_INVALID").toLowerCase();
  const sourceCode =
    rawCode === undefined || rawCode === null
      ? null
      : asString(rawCode, `${field}.sourceCode`, "STAGED_RECORD_INVALID");
  if (sourceUuid !== null && !UUID_PATTERN.test(sourceUuid)) {
    failInput(
      "STAGED_RECORD_INVALID",
      `${field}.sourceUuid`,
      "must be a canonical UUID.",
      entityKind,
    );
  }
  if (
    sourceCode !== null &&
    (sourceCode.trim() !== sourceCode || CONTROL_CHARACTER_PATTERN.test(sourceCode))
  ) {
    failInput(
      "STAGED_RECORD_INVALID",
      `${field}.sourceCode`,
      "must be a control-character-free source code.",
      entityKind,
    );
  }
  if (sourceUuid === null && sourceCode === null) {
    failInput(
      "STAGED_RECORD_INVALID",
      field,
      "must carry a sourceUuid or a sourceCode.",
      entityKind,
    );
  }
  return Object.freeze({ entityKind, sourceUuid, sourceCode });
}

function readStagedPayload(
  value: unknown,
  field: string,
  entityKind: MigrationEntityKind,
  sourceReference: SourceReference,
  definition: MigrationEntityDefinition,
): MigrationPayload {
  const payloadRecord = asRecord(value, field, "STAGED_RECORD_INVALID");
  const entries = Object.entries(payloadRecord);
  if (entries.length === 0) {
    failInput(
      "STAGED_RECORD_INVALID",
      field,
      "must contain at least one business field.",
      entityKind,
      sourceReference,
    );
  }
  // Null-prototype storage keeps a literal "__proto__" payload key as data instead of mutating the prototype.
  const payload = Object.create(null) as Record<string, MigrationPrimitiveValue>;
  for (const [key, entry] of entries) {
    if (key.length === 0 || CONTROL_CHARACTER_PATTERN.test(key)) {
      failInput(
        "STAGED_RECORD_INVALID",
        `${field}.<key>`,
        "must be a control-character-free field name.",
        entityKind,
        sourceReference,
      );
    }
    if (
      entry !== null &&
      typeof entry !== "string" &&
      typeof entry !== "number" &&
      typeof entry !== "boolean"
    ) {
      failInput(
        "STAGED_RECORD_INVALID",
        `${field}.${key}`,
        "must be a primitive string, number, boolean or null.",
        entityKind,
        sourceReference,
      );
    }
    if (typeof entry === "number" && !Number.isFinite(entry)) {
      failInput(
        "STAGED_RECORD_INVALID",
        `${field}.${key}`,
        "must be a finite number.",
        entityKind,
        sourceReference,
      );
    }
    if (
      typeof entry === "string" &&
      (entry.length === 0 || CONTROL_CHARACTER_PATTERN.test(entry))
    ) {
      failInput(
        "STAGED_RECORD_INVALID",
        `${field}.${key}`,
        "must be a non-empty control-character-free string.",
        entityKind,
        sourceReference,
      );
    }
    payload[key] = entry;
  }
  for (const requiredField of definition.requiredFields) {
    const entry = payload[requiredField];
    const valid =
      (typeof entry === "string" && entry.length > 0) ||
      (typeof entry === "number" && Number.isFinite(entry)) ||
      typeof entry === "boolean";
    if (!valid) {
      failInput(
        "STAGED_RECORD_INVALID",
        `${field}.${requiredField}`,
        "is a required business field and must be present.",
        entityKind,
        sourceReference,
      );
    }
  }
  return freezePayload(payload);
}

function buildStagedRecords(
  descriptor: ValidatedSourceDescriptor,
  snapshot: SourceSnapshot,
): StagedRecord[] {
  const snapshotRecord = asRecord(
    snapshot,
    "snapshot",
    "SOURCE_SNAPSHOT_INVALID",
  );
  const snapshotChecksum = normalizeSha256(
    snapshotRecord.checksum,
    "snapshot.checksum",
    "SOURCE_SNAPSHOT_INVALID",
  );
  if (snapshotChecksum !== descriptor.checksum) {
    failInput(
      "SOURCE_READER_CHECKSUM_MISMATCH",
      "snapshot.checksum",
      "does not match the validated source descriptor checksum.",
    );
  }

  const entityValues = asArray(
    snapshotRecord.entities,
    "snapshot.entities",
    "SOURCE_SNAPSHOT_INVALID",
  );
  const snapshotEntities = new Map<
    MigrationEntityKind,
    { recordCount: number; records: readonly unknown[] }
  >();
  for (const [index, entityValue] of entityValues.entries()) {
    const field = `snapshot.entities[${index}]`;
    const entityRecord = asRecord(
      entityValue,
      field,
      "SOURCE_SNAPSHOT_INVALID",
    );
    const entityKind = entityRecord.entityKind;
    if (!isMigrationEntityKind(entityKind)) {
      failInput(
        "SOURCE_UNKNOWN_ENTITY",
        `${field}.entityKind`,
        "must be a known migrated entity kind.",
      );
    }
    if (snapshotEntities.has(entityKind)) {
      failInput(
        "SOURCE_ENTITY_INVENTORY_DUPLICATE",
        `${field}.entityKind`,
        `duplicates entity kind ${entityKind}.`,
      );
    }
    const recordCount = asNonNegativeInteger(
      entityRecord.recordCount,
      `${field}.recordCount`,
      "SOURCE_SNAPSHOT_INVALID",
    );
    const records = asArray(
      entityRecord.records,
      `${field}.records`,
      "SOURCE_SNAPSHOT_INVALID",
    );
    snapshotEntities.set(entityKind, { recordCount, records });
  }

  const inventory = new Map(
    descriptor.entities.map((entity) => [entity.entityKind, entity.recordCount]),
  );
  const inventoryChecksums = new Map(
    descriptor.entities.map((entity) => [entity.entityKind, entity.checksum]),
  );
  const missing = MIGRATION_ENTITY_KINDS.filter(
    (entityKind) => !snapshotEntities.has(entityKind),
  );
  if (missing.length > 0) {
    failInput(
      "SOURCE_COUNT_MISMATCH",
      "snapshot.entities",
      `must cover every inventory entity kind; missing ${missing.join(", ")}.`,
    );
  }

  const records: StagedRecord[] = [];
  let ordinal = 0;
  for (const entityKind of MIGRATION_ENTITY_KINDS) {
    const definition = MIGRATION_ENTITY_DEFINITIONS[entityKind];
    const snapshotEntity = snapshotEntities.get(entityKind);
    if (snapshotEntity === undefined) {
      failInput(
        "SOURCE_COUNT_MISMATCH",
        `snapshot.entities.${entityKind}`,
        "is required by the descriptor inventory.",
      );
    }
    const expected = inventory.get(entityKind) ?? 0;
    if (
      snapshotEntity.recordCount !== expected ||
      snapshotEntity.records.length !== expected
    ) {
      failInput(
        "SOURCE_COUNT_MISMATCH",
        `snapshot.entities.${entityKind}`,
        `must match the descriptor inventory and record list (expected ${expected}, declared ${snapshotEntity.recordCount}, actual ${snapshotEntity.records.length}).`,
        entityKind,
      );
    }
    const uuidSeen = new Set<string>();
    const codeSeen = new Set<string>();
    const entityRecords: StagedRecord[] = [];
    for (const [index, rawRecord] of snapshotEntity.records.entries()) {
      const field = `snapshot.entities.${entityKind}.records[${index}]`;
      const record = asRecord(rawRecord, field, "STAGED_RECORD_INVALID");
      assertAllowedKeys(
        record,
        ["sourceUuid", "sourceCode", "payload"],
        field,
        "STAGED_RECORD_INVALID",
      );
      const sourceReference = readStagedSource(record, field, entityKind);
      const duplicate =
        (sourceReference.sourceUuid !== null &&
          uuidSeen.has(sourceReference.sourceUuid)) ||
        (sourceReference.sourceCode !== null &&
          codeSeen.has(sourceReference.sourceCode));
      if (duplicate) {
        failInput(
          "STAGED_RECORD_DUPLICATE_SOURCE",
          `${field}.sourceUuid`,
          "duplicates an earlier source reference for this entity kind.",
          entityKind,
          sourceReference,
        );
      }
      if (sourceReference.sourceUuid !== null) {
        uuidSeen.add(sourceReference.sourceUuid);
      }
      if (sourceReference.sourceCode !== null) {
        codeSeen.add(sourceReference.sourceCode);
      }
      const payload = readStagedPayload(
        record.payload,
        `${field}.payload`,
        entityKind,
        sourceReference,
        definition,
      );
      const stagedRecord: StagedRecord = Object.freeze({
        entityKind,
        stage: definition.stage,
        targetModule: definition.targetModule,
        ordinal,
        sourceReference,
        payload,
      });
      entityRecords.push(stagedRecord);
      records.push(stagedRecord);
      ordinal += 1;
    }

    const inventoryChecksum = inventoryChecksums.get(entityKind) ?? null;
    if (inventoryChecksum !== null) {
      const contentChecksum = computeEntityContentChecksum(
        entityRecords.map((record) => ({
          sourceUuid: record.sourceReference.sourceUuid,
          sourceCode: record.sourceReference.sourceCode,
          payload: record.payload,
        })),
      );
      if (contentChecksum !== inventoryChecksum) {
        failInput(
          "SOURCE_ENTITY_CHECKSUM_MISMATCH",
          `snapshot.entities.${entityKind}.checksum`,
          "does not match the content checksum declared by the source inventory.",
          entityKind,
        );
      }
    }
  }

  return records;
}

function buildStagedEntities(records: readonly StagedRecord[]): StagedEntity[] {
  return MIGRATION_ENTITY_KINDS.map((entityKind) => {
    const definition = MIGRATION_ENTITY_DEFINITIONS[entityKind];
    const recordCount = records.filter(
      (record) => record.entityKind === entityKind,
    ).length;
    return Object.freeze({
      entityKind,
      targetModule: definition.targetModule,
      stage: definition.stage,
      recordCount,
    });
  }).sort((left, right) => left.stage - right.stage);
}

// START_CONTRACT: stageBatch
// INPUT: authorized actor and an explicit migration source descriptor.
// OUTPUT: immutable staged batch with source references and a deterministic batch id.
// ERROR: MIGRATIONPIPELINE_INVALID_INPUT for source, snapshot, count or record violations.
// INVARIANT: The configuration dump never reaches business staging; data is never fabricated or completed.
// START_BLOCK_STAGE_BATCH
export async function stageBatch(
  ports: MigrationPipelinePorts,
  input: StageBatchInput,
): Promise<StagedBatch> {
  const pipelinePorts = assertPorts(ports);
  assertActor(input.actor, "stage a migration batch");
  const inputRecord = asRecord(input, "input", "SOURCE_DESCRIPTOR_INVALID");
  const descriptor = validateSourceDescriptor(inputRecord.descriptor);
  const batchId = computeBatchId(descriptor);
  assertForwardSlotsActive(
    descriptor.entities,
    pipelinePorts.availableTargetModules,
    "descriptor.entities",
    batchId,
  );

  const existing = await pipelinePorts.stageStore.loadBatch(batchId);
  if (existing !== null) {
    pipelinePorts.logger.info(
      `${MIGRATION_LOG_MARKERS.stageBatch} batch=${batchId} status=${existing.status} records=${existing.recordCount} reused=true`,
    );
    return existing;
  }

  const snapshot = await pipelinePorts.sourceReader.readSource(descriptor);
  const records = Object.freeze(buildStagedRecords(descriptor, snapshot));
  const entities = Object.freeze(buildStagedEntities(records));
  const batch = freezeStagedBatch({
    schemaVersion: MIGRATION_PIPELINE_SCHEMA_VERSION,
    batchId,
    sourceId: descriptor.sourceId,
    sourceKind: descriptor.kind,
    sourceChecksum: descriptor.checksum,
    stagePlanHash: MIGRATION_STAGE_PLAN_HASH,
    stagedAt: pipelinePorts.clock.now().toISOString(),
    entities,
    records,
    recordCount: records.length,
    status: "staged",
    checkpointId: null,
    reportDigest: null,
  });
  await pipelinePorts.stageStore.saveBatch(batch);

  pipelinePorts.logger.info(
    `${MIGRATION_LOG_MARKERS.stageBatch} batch=${batchId} entities=${entities.length} records=${batch.recordCount} status=staged`,
  );
  return batch;
}
// END_BLOCK_STAGE_BATCH
// END_CONTRACT: stageBatch

// START_CONTRACT: transformBatch
// INPUT: frozen staged batch.
// OUTPUT: dependency-ordered target envelopes carrying M-005 crosswalk module ids.
// ERROR: MIGRATIONPIPELINE_INVALID_INPUT for stage-plan or reference-shape violations.
// INVARIANT: Envelope order is by stage then source order; no payload value is invented or rewritten.
export function transformBatch(input: TransformBatchInput): TransformedBatch {
  const inputRecord = asRecord(input, "input", "STAGE_PLAN_INVALID");
  const batch = inputRecord.batch as StagedBatch;
  const batchRecord = asRecord(batch, "input.batch", "STAGE_PLAN_INVALID");
  const batchId = asString(
    batchRecord.batchId,
    "input.batch.batchId",
    "STAGE_PLAN_INVALID",
  );
  const records = asArray(
    batchRecord.records,
    "input.batch.records",
    "STAGE_PLAN_INVALID",
  );

  let previousStage = 0;
  const envelopes: TargetEntityEnvelope[] = [];
  for (const [index, recordValue] of records.entries()) {
    const field = `input.batch.records[${index}]`;
    const record = asRecord(recordValue, field, "STAGE_PLAN_INVALID");
    const entityKind = record.entityKind;
    if (!isMigrationEntityKind(entityKind)) {
      failInput(
        "SOURCE_UNKNOWN_ENTITY",
        `${field}.entityKind`,
        "must be a known migrated entity kind.",
      );
    }
    const definition = MIGRATION_ENTITY_DEFINITIONS[entityKind];
    const stage = asNonNegativeInteger(
      record.stage,
      `${field}.stage`,
      "STAGE_PLAN_INVALID",
    );
    if (stage !== definition.stage) {
      failInput(
        "STAGE_PLAN_INVALID",
        `${field}.stage`,
        `must be the frozen stage ${definition.stage} for ${entityKind}.`,
        entityKind,
      );
    }
    if (stage < previousStage) {
      failInput(
        "STAGE_PLAN_INVALID",
        `${field}.stage`,
        "breaks the dependency-ordered stage plan.",
        entityKind,
      );
    }
    previousStage = stage;
    const targetModule = asString(
      record.targetModule,
      `${field}.targetModule`,
      "STAGE_PLAN_INVALID",
    );
    if (targetModule !== definition.targetModule) {
      failInput(
        "STAGE_PLAN_INVALID",
        `${field}.targetModule`,
        `must be the M-005 crosswalk module ${definition.targetModule} for ${entityKind}.`,
        entityKind,
      );
    }
    const sourceReference = record.sourceReference as SourceReference;
    const payload = record.payload as MigrationPayload;
    const references: EnvelopeReference[] = [];
    for (const reference of definition.references) {
      const value = payload[reference.field];
      if (typeof value !== "string" || value.length === 0) {
        failInput(
          "STAGED_RECORD_INVALID",
          `${field}.payload.${reference.field}`,
          "must carry the referenced source value.",
          entityKind,
          sourceReference,
        );
      }
      references.push(
        Object.freeze({
          field: reference.field,
          entityKind: reference.entityKind,
          value,
        }),
      );
    }
    envelopes.push(
      Object.freeze({
        batchId,
        entityKind,
        targetModule: definition.targetModule,
        stage: definition.stage,
        ordinal: asNonNegativeInteger(
          record.ordinal,
          `${field}.ordinal`,
          "STAGE_PLAN_INVALID",
        ),
        sourceReference,
        payload,
        references: Object.freeze(references),
      }),
    );
  }

  return Object.freeze({
    batchId,
    stagePlanHash: asString(
      batchRecord.stagePlanHash,
      "input.batch.stagePlanHash",
      "STAGE_PLAN_INVALID",
    ),
    envelopes: Object.freeze(envelopes),
    entityCounts: Object.freeze([...(batch.entities as readonly StagedEntity[])]),
  });
}
// END_CONTRACT: transformBatch

function brokenReferenceError(
  envelope: TargetEntityEnvelope,
  reference: EnvelopeReference,
): InvalidMigrationInputError {
  const lookup = referenceLookup(reference.value);
  return new InvalidMigrationInputError(
    "BROKEN_SOURCE_REFERENCE",
    `${envelope.entityKind}.${reference.field} references an unresolved ${reference.entityKind} source record.`,
    detailsOf(
      reference.field,
      envelope.entityKind,
      Object.freeze({
        entityKind: reference.entityKind,
        sourceUuid: lookup.sourceUuid,
        sourceCode: lookup.sourceCode,
      }),
      envelope.batchId,
    ),
  );
}

function rowContent(row: TargetRecord): unknown {
  return {
    entityKind: row.entityKind,
    sourceUuid: row.sourceUuid,
    sourceCode: row.sourceCode,
    payload: row.payload,
  };
}

// Total order: entityKind first, then the source reference. Equal source refs across entity kinds
// therefore never tie, and both staged and target content can be sorted with the same comparator.
function compareRows(left: TargetRecord, right: TargetRecord): number {
  const entityOrder =
    left.entityKind < right.entityKind ? -1 : left.entityKind > right.entityKind ? 1 : 0;
  if (entityOrder !== 0) {
    return entityOrder;
  }
  return compareSourceReferenceTuple(left, right);
}

function sumBusinessField(
  rows: readonly TargetRecord[],
  field: string,
  entityKind: MigrationEntityKind,
): number {
  let total = 0;
  for (const row of rows) {
    const value = row.payload[field];
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      failInput(
        "RECONCILIATION_MISMATCH",
        `${entityKind}.payload.${field}`,
        "must be a safe integer for business-total reconciliation.",
        entityKind,
        undefined,
        row.batchId,
      );
    }
    total += value;
    if (!Number.isSafeInteger(total)) {
      failInput(
        "RECONCILIATION_MISMATCH",
        `${entityKind}.businessTotal.${field}`,
        "exceeds the safe integer range.",
        entityKind,
        undefined,
        row.batchId,
      );
    }
  }
  return total;
}

function sortReconciliationEntities(
  entities: readonly EntityReconciliation[],
): EntityReconciliation[] {
  return [...entities].sort(
    (left, right) =>
      left.stage - right.stage ||
      (left.entityKind < right.entityKind ? -1 : left.entityKind > right.entityKind ? 1 : 0),
  );
}

function sortUnresolvedReferences(
  references: readonly UnresolvedReference[],
): UnresolvedReference[] {
  return [...references].sort((left, right) => {
    const leftKey = `${left.entityKind}\u0000${left.field}\u0000${left.referencedEntityKind}\u0000${left.sourceReference.sourceUuid ?? ""}\u0000${left.sourceReference.sourceCode ?? ""}`;
    const rightKey = `${right.entityKind}\u0000${right.field}\u0000${right.referencedEntityKind}\u0000${right.sourceReference.sourceUuid ?? ""}\u0000${right.sourceReference.sourceCode ?? ""}`;
    return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
  });
}

interface BusinessTotalWithStage extends BusinessTotal {
  readonly stage: number;
}

function sortBusinessTotals(
  totals: readonly BusinessTotalWithStage[],
): BusinessTotalWithStage[] {
  return [...totals].sort((left, right) =>
    left.stage !== right.stage
      ? left.stage - right.stage
      : left.entityKind < right.entityKind
        ? -1
        : left.entityKind > right.entityKind
          ? 1
          : 0,
  );
}

// START_CONTRACT: reconcileBatch
// INPUT: injected ports plus an authorized actor and a staged batch id.
// OUTPUT: frozen typed reconciliation report with counts, checksums, totals and a deterministic digest.
// ERROR: MIGRATIONPIPELINE_INVALID_INPUT for unknown batches, policy violations, duplicate rows, count drift,
// content-checksum drift, unresolved references or total drift.
// INVARIANT: Replaying the same batch yields byte-identical canonical report output regardless of source order.
// START_BLOCK_RECONCILE
export async function reconcileBatch(
  ports: MigrationPipelinePorts,
  input: ReconcileBatchInput,
): Promise<ReconciliationReport> {
  const pipelinePorts = assertPorts(ports);
  assertActor(input.actor, "reconcile a migration batch");
  const inputRecord = asRecord(input, "input", "BATCH_UNKNOWN");
  const batchId = asString(inputRecord.batchId, "input.batchId", "BATCH_UNKNOWN");
  const batch = await pipelinePorts.stageStore.loadBatch(batchId);
  if (batch === null) {
    failInput(
      "BATCH_UNKNOWN",
      "input.batchId",
      "does not identify a stored migration batch.",
      undefined,
      undefined,
      batchId,
    );
  }
  assertForwardSlotsActive(
    batch.entities,
    pipelinePorts.availableTargetModules,
    "batch.entities",
    batchId,
  );
  const transformed = transformBatch({ batch });
  const rows = [...(await pipelinePorts.targetRepository.listByBatch(batchId))].sort(
    compareRows,
  );

  const rowsByEntity = new Map<MigrationEntityKind, TargetRecord[]>();
  const seenSources = new Set<string>();
  for (const row of rows) {
    const definition = MIGRATION_ENTITY_DEFINITIONS[row.entityKind];
    if (row.targetModule !== definition.targetModule) {
      failInput(
        "RECONCILIATION_MISMATCH",
        `${row.entityKind}.targetModule`,
        `must be the M-005 crosswalk module ${definition.targetModule}.`,
        row.entityKind,
        undefined,
        batchId,
      );
    }
    const key = `${row.entityKind}\u0000${sourceReferenceKey({
      sourceUuid: row.sourceUuid,
      sourceCode: row.sourceCode,
    })}`;
    if (seenSources.has(key)) {
      failInput(
        "RECONCILIATION_MISMATCH",
        `${row.entityKind}.sourceReference`,
        "duplicates another imported row.",
        row.entityKind,
        undefined,
        batchId,
      );
    }
    seenSources.add(key);
    const bucket = rowsByEntity.get(row.entityKind) ?? [];
    bucket.push(row);
    rowsByEntity.set(row.entityKind, bucket);
  }

  const stagedCounts = new Map(
    batch.entities.map((entity) => [entity.entityKind, entity.recordCount]),
  );
  const pendingChecksumChecks: {
    entityKind: MigrationEntityKind;
    targetChecksum: string;
    stagedChecksum: string;
  }[] = [];
  const entities: EntityReconciliation[] = [];
  for (const entityKind of MIGRATION_ENTITY_KINDS) {
    const definition = MIGRATION_ENTITY_DEFINITIONS[entityKind];
    const entityRows = rowsByEntity.get(entityKind) ?? [];
    const staged = stagedCounts.get(entityKind) ?? 0;
    const imported = entityRows.length;
    if (imported > staged) {
      failInput(
        "RECONCILIATION_MISMATCH",
        `${entityKind}.imported`,
        "exceeds the staged record count.",
        entityKind,
        undefined,
        batchId,
      );
    }
    const failed = batch.status === "failed" ? staged - imported : 0;
    if (batch.status !== "failed" && imported !== staged) {
      failInput(
        "RECONCILIATION_MISMATCH",
        `${entityKind}.imported`,
        "does not match the staged record count.",
        entityKind,
        undefined,
        batchId,
      );
    }
    const targetChecksum = computeEntityContentChecksum(
      entityRows.map((row) => ({
        sourceUuid: row.sourceUuid,
        sourceCode: row.sourceCode,
        payload: row.payload,
      })),
    );
    if (batch.status !== "failed") {
      pendingChecksumChecks.push({
        entityKind,
        targetChecksum,
        stagedChecksum: computeEntityContentChecksum(
          batch.records
            .filter((record) => record.entityKind === entityKind)
            .map((record) => ({
              sourceUuid: record.sourceReference.sourceUuid,
              sourceCode: record.sourceReference.sourceCode,
              payload: record.payload,
            })),
        ),
      });
    }
    entities.push(
      Object.freeze({
        entityKind,
        targetModule: definition.targetModule,
        stage: definition.stage,
        staged,
        imported,
        skipped: 0,
        failed,
        checksum: targetChecksum,
      }),
    );
  }

  const unresolvedReferences: UnresolvedReference[] = [];
  for (const envelope of transformed.envelopes) {
    for (const reference of envelope.references) {
      const lookup = referenceLookup(reference.value);
      const found = await pipelinePorts.targetRepository.findBySourceReference(
        reference.entityKind,
        lookup,
      );
      if (found === null) {
        unresolvedReferences.push(
          Object.freeze({
            entityKind: envelope.entityKind,
            field: reference.field,
            referencedEntityKind: reference.entityKind,
            sourceReference: lookup,
          }),
        );
      }
    }
  }

  if (batch.status !== "failed" && unresolvedReferences.length > 0) {
    const first = unresolvedReferences[0];
    if (first !== undefined) {
      failInput(
        "UNRESOLVED_REFERENCES_PRESENT",
        `${first.entityKind}.${first.field}`,
        `reports ${unresolvedReferences.length} unresolved source reference(s); the first is not present in the target repository.`,
        first.entityKind,
        Object.freeze({
          entityKind: first.referencedEntityKind,
          sourceUuid: first.sourceReference.sourceUuid,
          sourceCode: first.sourceReference.sourceCode,
        }),
        batchId,
      );
    }
  }

  const businessTotals: BusinessTotalWithStage[] = [];
  for (const entityKind of MIGRATION_ENTITY_KINDS) {
    const definition = MIGRATION_ENTITY_DEFINITIONS[entityKind];
    if (definition.businessTotalField === null) {
      continue;
    }
    const entityRows = rowsByEntity.get(entityKind) ?? [];
    const stagedRows = batch.records.filter(
      (record) => record.entityKind === entityKind,
    );
    const targetTotal = sumBusinessField(
      entityRows,
      definition.businessTotalField,
      entityKind,
    );
    const stagedTotal = sumBusinessField(
      stagedRows.map((record) =>
        Object.freeze({
          id: `staged-${record.ordinal}`,
          batchId,
          entityKind: record.entityKind,
          targetModule: record.targetModule,
          stage: record.stage,
          sourceUuid: record.sourceReference.sourceUuid,
          sourceCode: record.sourceReference.sourceCode,
          payload: record.payload,
        }),
      ),
      definition.businessTotalField,
      entityKind,
    );
    if (batch.status !== "failed" && targetTotal !== stagedTotal) {
      failInput(
        "RECONCILIATION_MISMATCH",
        `${entityKind}.${definition.businessTotalField}`,
        `business total ${targetTotal} does not match the staged total ${stagedTotal}.`,
        entityKind,
        undefined,
        batchId,
      );
    }
    businessTotals.push({
      entityKind,
      field: definition.businessTotalField,
      total: targetTotal,
      recordCount: entityRows.length,
      stage: definition.stage,
    });
  }

  for (const check of pendingChecksumChecks) {
    if (check.targetChecksum !== check.stagedChecksum) {
      failInput(
        "RECONCILIATION_MISMATCH",
        `${check.entityKind}.checksum`,
        "diverges from the staged record content.",
        check.entityKind,
        undefined,
        batchId,
      );
    }
  }

  const sortedEntities = Object.freeze(sortReconciliationEntities(entities));
  const sortedUnresolved = Object.freeze(sortUnresolvedReferences(unresolvedReferences));
  const sortedTotals = Object.freeze(
    sortBusinessTotals(businessTotals).map((total) =>
      Object.freeze({
        entityKind: total.entityKind,
        field: total.field,
        total: total.total,
        recordCount: total.recordCount,
      }),
    ),
  );
  const checksum = sha256Hex(
    canonicalJson({
      rows: rows.map(rowContent),
      unresolvedReferences: sortedUnresolved,
    }),
  );
  const core = {
    schemaVersion: MIGRATION_PIPELINE_SCHEMA_VERSION,
    batchId,
    sourceChecksum: batch.sourceChecksum,
    stagePlanHash: MIGRATION_STAGE_PLAN_HASH,
    entities: sortedEntities,
    unresolvedReferences: sortedUnresolved,
    businessTotals: sortedTotals,
    checksum,
  };
  const digest = sha256Hex(canonicalJson(core));
  const report: ReconciliationReport = Object.freeze({
    ...core,
    entities: sortedEntities,
    businessTotals: sortedTotals,
    digest,
  });

  pipelinePorts.logger.info(
    `${MIGRATION_LOG_MARKERS.reconcileBatch} batch=${batchId} entities=${sortedEntities.length} records=${rows.length} unresolved=${sortedUnresolved.length} digest=${digest}`,
  );
  return report;
}
// END_BLOCK_RECONCILE
// END_CONTRACT: reconcileBatch

// START_CONTRACT: serializeReconciliationReport
// INPUT: reconciliation report with arbitrary property and array ordering.
// OUTPUT: canonical UTF-8 JSON with sorted keys and canonical entity/reference/total order.
// ERROR: none.
// INVARIANT: Equivalent reports serialize byte-identically.
export function serializeReconciliationReport(
  report: ReconciliationReport,
): string {
  const projection = {
    schemaVersion: report.schemaVersion,
    batchId: report.batchId,
    sourceChecksum: report.sourceChecksum,
    stagePlanHash: report.stagePlanHash,
    entities: sortReconciliationEntities(report.entities).map((entity) => ({
      entityKind: entity.entityKind,
      targetModule: entity.targetModule,
      stage: entity.stage,
      staged: entity.staged,
      imported: entity.imported,
      skipped: entity.skipped,
      failed: entity.failed,
      checksum: entity.checksum,
    })),
    unresolvedReferences: sortUnresolvedReferences(report.unresolvedReferences).map(
      (reference) => ({
        entityKind: reference.entityKind,
        field: reference.field,
        referencedEntityKind: reference.referencedEntityKind,
        sourceReference: {
          sourceUuid: reference.sourceReference.sourceUuid,
          sourceCode: reference.sourceReference.sourceCode,
        },
      }),
    ),
    businessTotals: [...report.businessTotals]
      .sort((left, right) => {
        const leftStage = MIGRATION_ENTITY_DEFINITIONS[left.entityKind].stage;
        const rightStage = MIGRATION_ENTITY_DEFINITIONS[right.entityKind].stage;
        return leftStage !== rightStage
          ? leftStage - rightStage
          : left.entityKind < right.entityKind
            ? -1
            : left.entityKind > right.entityKind
              ? 1
              : 0;
      })
      .map((total) => ({
        entityKind: total.entityKind,
        field: total.field,
        total: total.total,
        recordCount: total.recordCount,
      })),
    checksum: report.checksum,
    digest: report.digest,
  };
  return `${canonicalJson(projection)}\n`;
}
// END_CONTRACT: serializeReconciliationReport

// START_CONTRACT: importBatch
// INPUT: authorized actor and a stored staged batch id.
// OUTPUT: committed import result with the reconciliation report.
// ERROR: MIGRATIONPIPELINE_INVALID_INPUT for unknown batches, broken references or count drift.
// INVARIANT: A failed batch leaves no partial rows; replays create no duplicate rows.
// START_BLOCK_IMPORT_BATCH
export async function importBatch(
  ports: MigrationPipelinePorts,
  input: ImportBatchInput,
): Promise<ImportResult> {
  const pipelinePorts = assertPorts(ports);
  assertActor(input.actor, "import a migration batch");
  const inputRecord = asRecord(input, "input", "BATCH_UNKNOWN");
  const batchId = asString(inputRecord.batchId, "input.batchId", "BATCH_UNKNOWN");
  const batch = await pipelinePorts.stageStore.loadBatch(batchId);
  if (batch === null) {
    failInput(
      "BATCH_UNKNOWN",
      "input.batchId",
      "does not identify a staged migration batch.",
      undefined,
      undefined,
      batchId,
    );
  }
  if (batch.status === "rolled_back") {
    failInput(
      "BATCH_ALREADY_ROLLED_BACK",
      "input.batchId",
      "was already rolled back and cannot be imported again.",
      undefined,
      undefined,
      batchId,
    );
  }
  assertForwardSlotsActive(
    batch.entities,
    pipelinePorts.availableTargetModules,
    "batch.entities",
    batchId,
  );

  const transformed = transformBatch({ batch });
  const attemptCheckpointId = await pipelinePorts.transactionManager.beginCheckpoint(
    `migration-batch:${batchId}`,
  );
  let imported = 0;
  let skipped = 0;
  try {
    await pipelinePorts.transactionManager.runInTransaction(
      attemptCheckpointId,
      async () => {
        for (const envelope of transformed.envelopes) {
          for (const reference of envelope.references) {
            const lookup = referenceLookup(reference.value);
            const resolved =
              await pipelinePorts.targetRepository.findBySourceReference(
                reference.entityKind,
                lookup,
              );
            if (resolved === null) {
              throw brokenReferenceError(envelope, reference);
            }
          }
          const selfLookup = Object.freeze({
            sourceUuid: envelope.sourceReference.sourceUuid,
            sourceCode: envelope.sourceReference.sourceCode,
          });
          const existing =
            await pipelinePorts.targetRepository.findBySourceReference(
              envelope.entityKind,
              selfLookup,
            );
          if (existing !== null && existing.batchId !== batchId) {
            throw new InvalidMigrationInputError(
              "SOURCE_REFERENCE_CONFLICT",
              `${envelope.entityKind} source reference already belongs to another imported batch.`,
              detailsOf(
                "sourceReference",
                envelope.entityKind,
                envelope.sourceReference,
                batchId,
              ),
            );
          }
          const isReplay = existing !== null;
          await pipelinePorts.targetRepository.upsert({
            id: existing?.id ?? pipelinePorts.idGenerator.nextId(),
            batchId,
            entityKind: envelope.entityKind,
            targetModule: envelope.targetModule,
            stage: envelope.stage,
            sourceReference: envelope.sourceReference,
            payload: envelope.payload,
          });
          // A replay re-upserts rows that already belong to this batch: count them as skipped, not imported.
          if (isReplay) {
            skipped += 1;
          } else {
            imported += 1;
          }
        }
      },
    );
  } catch (error) {
    await pipelinePorts.transactionManager.restoreCheckpoint(attemptCheckpointId);
    await pipelinePorts.stageStore.saveBatch(
      withBatchState(
        batch,
        "failed",
        batch.checkpointId ?? attemptCheckpointId,
        null,
      ),
    );
    throw error;
  }

  let report: ReconciliationReport;
  try {
    report = await reconcileBatch(pipelinePorts, {
      actor: input.actor,
      batchId,
    });
  } catch (error) {
    await pipelinePorts.transactionManager.restoreCheckpoint(attemptCheckpointId);
    await pipelinePorts.stageStore.saveBatch(
      withBatchState(batch, "failed", batch.checkpointId ?? attemptCheckpointId, null),
    );
    throw error;
  }

  await pipelinePorts.stageStore.saveBatch(
    withBatchState(
      batch,
      "committed",
      batch.checkpointId ?? attemptCheckpointId,
      report.digest,
    ),
  );
  if (batch.checkpointId !== null) {
    await pipelinePorts.transactionManager.releaseCheckpoint(attemptCheckpointId);
  }
  const committedRows = [
    ...(await pipelinePorts.targetRepository.listByBatch(batchId)),
  ].sort(compareRows);
  const sourceReferenceMap = Object.freeze(
    committedRows.map((row) =>
      Object.freeze({
        entityKind: row.entityKind,
        sourceUuid: row.sourceUuid,
        sourceCode: row.sourceCode,
        targetId: row.id,
      }),
    ),
  );

  pipelinePorts.logger.info(
    `${MIGRATION_LOG_MARKERS.importBatch} batch=${batchId} imported=${imported} skipped=${skipped} status=committed`,
  );
  return Object.freeze({
    batchId,
    status: "committed",
    imported,
    skipped,
    sourceReferenceMap,
    report,
  });
}
// END_BLOCK_IMPORT_BATCH
// END_CONTRACT: importBatch

// START_CONTRACT: migrate
// INPUT: authorized actor and an explicit migration source descriptor.
// OUTPUT: committed import result for the deterministic batch id.
// ERROR: propagates source-gate, staging, import and reconciliation errors.
// INVARIANT: Staging precedes import; no business data is read before the gate passes.
export async function migrate(
  ports: MigrationPipelinePorts,
  input: MigrateInput,
): Promise<ImportResult> {
  const batch = await stageBatch(ports, {
    actor: input.actor,
    descriptor: input.descriptor,
  });
  return importBatch(ports, { actor: input.actor, batchId: batch.batchId });
}
// END_CONTRACT: migrate

function restoredEntityKind(value: string): MigrationEntityKind | null {
  return isMigrationEntityKind(value) ? value : null;
}

function entityCountMap(
  entries: readonly { readonly entityKind: string; readonly recordCount: number }[],
  field: string,
): Map<MigrationEntityKind, number> {
  const counts = new Map<MigrationEntityKind, number>();
  for (const [index, entity] of entries.entries()) {
    const entityKind = restoredEntityKind(entity.entityKind);
    if (entityKind === null) {
      continue;
    }
    counts.set(
      entityKind,
      asNonNegativeInteger(
        entity.recordCount,
        `${field}[${index}].${entity.entityKind}`,
        "ROLLBACK_VERIFICATION_FAILED",
      ),
    );
  }
  return counts;
}

// START_CONTRACT: rollbackImport
// INPUT: authorized actor, batch id and explicit committed-rollback approval.
// OUTPUT: typed rollback result listing restored entities and counts.
// ERROR: MIGRATIONPIPELINE_INVALID_INPUT for unknown/rolled-back batches; policy error without approval.
// INVARIANT: The restored state equals the pre-batch checkpoint exactly.
// START_BLOCK_ROLLBACK
export async function rollbackImport(
  ports: MigrationPipelinePorts,
  input: RollbackImportInput,
): Promise<RollbackResult> {
  const pipelinePorts = assertPorts(ports);
  assertActor(input.actor, "roll back a migration batch");
  const inputRecord = asRecord(input, "input", "BATCH_UNKNOWN");
  const batchId = asString(inputRecord.batchId, "input.batchId", "BATCH_UNKNOWN");
  const batch = await pipelinePorts.stageStore.loadBatch(batchId);
  if (batch === null) {
    failInput(
      "BATCH_UNKNOWN",
      "input.batchId",
      "does not identify a stored migration batch.",
      undefined,
      undefined,
      batchId,
    );
  }
  if (batch.status === "rolled_back") {
    failInput(
      "BATCH_ALREADY_ROLLED_BACK",
      "input.batchId",
      "was already rolled back.",
      undefined,
      undefined,
      batchId,
    );
  }
  if (batch.status === "staged" || batch.checkpointId === null) {
    failInput(
      "BATCH_NOT_IMPORTED",
      "input.batchId",
      "has not imported any rows and has no checkpoint.",
      undefined,
      undefined,
      batchId,
    );
  }
  if (
    batch.status === "committed" &&
    inputRecord.allowCommittedRollback !== true
  ) {
    failPolicy(
      "ROLLBACK_REQUIRES_APPROVAL",
      "input.allowCommittedRollback",
      "must be true to roll back a committed batch.",
      undefined,
      undefined,
      batchId,
    );
  }

  // A checkpoint is a global compensating snapshot, so any later committed batch would also be undone.
  const batches = await pipelinePorts.stageStore.listBatches();
  const batchIndex = batches.findIndex((entry) => entry.batchId === batchId);
  const laterBatches = (
    batchIndex >= 0
      ? batches.slice(batchIndex + 1)
      : batches.filter((entry) => entry.batchId !== batchId)
  ).filter((entry) => entry.status === "committed");
  if (laterBatches.length > 0) {
    failInput(
      "ROLLBACK_LATER_BATCH_EXISTS",
      "input.batchId",
      `cannot be rolled back while later committed batch(es) ${laterBatches
        .map((entry) => entry.batchId)
        .join(", ")} exist.`,
      undefined,
      undefined,
      batchId,
    );
  }

  const importedRows = await pipelinePorts.targetRepository.listByBatch(batchId);
  const importedCounts = new Map<MigrationEntityKind, number>();
  for (const row of importedRows) {
    importedCounts.set(row.entityKind, (importedCounts.get(row.entityKind) ?? 0) + 1);
  }

  const restore = await pipelinePorts.transactionManager.restoreCheckpoint(
    batch.checkpointId,
  );
  const previousCounts = entityCountMap(restore.preRestoreEntities, "preRestoreEntities");
  const restoredCounts = entityCountMap(restore.restoredEntities, "restoredEntities");

  for (const entityKind of MIGRATION_ENTITY_KINDS) {
    const imported = importedCounts.get(entityKind) ?? 0;
    const previous = previousCounts.get(entityKind) ?? 0;
    const expected = previous - imported;
    if (expected < 0) {
      failInput(
        "ROLLBACK_VERIFICATION_FAILED",
        `${entityKind}.recordCount`,
        `reports ${previous} pre-restore row(s) but ${imported} imported row(s) were expected to be removed.`,
        entityKind,
        undefined,
        batchId,
      );
    }
    const restored = restoredCounts.get(entityKind) ?? 0;
    if (restored !== expected) {
      failInput(
        "ROLLBACK_VERIFICATION_FAILED",
        `${entityKind}.recordCount`,
        `restored ${restored} row(s) but the imported count requires ${expected}.`,
        entityKind,
        undefined,
        batchId,
      );
    }
  }
  const remaining = await pipelinePorts.targetRepository.countByBatch(batchId);
  if (remaining !== 0) {
    failInput(
      "ROLLBACK_VERIFICATION_FAILED",
      "batch.rows",
      `leaves ${remaining} batch row(s) in the target repository after restore.`,
      undefined,
      undefined,
      batchId,
    );
  }

  const restoredEntities = restore.restoredEntities
    .map((entity) => {
      const entityKind = restoredEntityKind(entity.entityKind);
      if (entityKind === null) {
        return null;
      }
      return Object.freeze({
        entityKind,
        recordCount: asNonNegativeInteger(
          entity.recordCount,
          `restored.${entity.entityKind}`,
          "RECONCILIATION_MISMATCH",
        ),
      });
    })
    .filter(
      (
        entity,
      ): entity is { readonly entityKind: MigrationEntityKind; readonly recordCount: number } =>
        entity !== null,
    )
    .sort(
      (left, right) =>
        MIGRATION_ENTITY_DEFINITIONS[left.entityKind].stage -
          MIGRATION_ENTITY_DEFINITIONS[right.entityKind].stage ||
        left.entityKind.localeCompare(right.entityKind, "en"),
    );

  await pipelinePorts.stageStore.saveBatch(
    withBatchState(batch, "rolled_back", batch.checkpointId, batch.reportDigest),
  );
  await pipelinePorts.transactionManager.releaseCheckpoint(batch.checkpointId);
  pipelinePorts.logger.info(
    `${MIGRATION_LOG_MARKERS.rollbackImport} batch=${batchId} entities=${restoredEntities.length} status=rolled_back`,
  );

  return Object.freeze({
    batchId,
    status: "rolled_back",
    checkpointId: batch.checkpointId,
    restoredEntities: Object.freeze(restoredEntities),
  });
}
// END_BLOCK_ROLLBACK
// END_CONTRACT: rollbackImport

export interface ImportOrchestrator {
  readonly stageBatch: (input: StageBatchInput) => Promise<StagedBatch>;
  readonly transformBatch: (batch: StagedBatch) => TransformedBatch;
  readonly importBatch: (input: ImportBatchInput) => Promise<ImportResult>;
  readonly migrate: (input: MigrateInput) => Promise<ImportResult>;
  readonly reconcileBatch: (input: ReconcileBatchInput) => Promise<ReconciliationReport>;
  readonly rollbackImport: (input: RollbackImportInput) => Promise<RollbackResult>;
}

export function createImportOrchestrator(
  ports: MigrationPipelinePorts,
): ImportOrchestrator {
  assertPorts(ports);
  return Object.freeze({
    stageBatch: (input: StageBatchInput) => stageBatch(ports, input),
    transformBatch: (batch: StagedBatch) => transformBatch({ batch }),
    importBatch: (input: ImportBatchInput) => importBatch(ports, input),
    migrate: (input: MigrateInput) => migrate(ports, input),
    reconcileBatch: (input: ReconcileBatchInput) => reconcileBatch(ports, input),
    rollbackImport: (input: RollbackImportInput) => rollbackImport(ports, input),
  });
}

export interface AttachmentImportRequest {
  readonly sourceUuid: string | null;
  readonly sourceCode: string | null;
  readonly fileName: string;
  readonly contentType: string;
  readonly byteSize: number;
  readonly storageReference: string;
}

export interface AttachmentImportResult {
  readonly batchId: string;
  readonly imported: number;
  readonly skipped: number;
  readonly rejected: number;
}

export interface AttachmentImportInput {
  readonly actor: MigrationActor;
  readonly batchId: string;
  readonly attachments: readonly AttachmentImportRequest[];
}

export interface AttachmentImporter {
  readonly importAttachments: (
    input: AttachmentImportInput,
  ) => Promise<AttachmentImportResult>;
}

function attachmentSourceReference(
  record: Record<string, unknown>,
  field: string,
): SourceReferenceValue {
  const rawUuid = record.sourceUuid;
  const rawCode = record.sourceCode;
  const sourceUuid =
    rawUuid === undefined || rawUuid === null
      ? null
      : asString(rawUuid, `${field}.sourceUuid`, "ATTACHMENT_INVALID").toLowerCase();
  const sourceCode =
    rawCode === undefined || rawCode === null
      ? null
      : asString(rawCode, `${field}.sourceCode`, "ATTACHMENT_INVALID");
  if (sourceUuid !== null && !UUID_PATTERN.test(sourceUuid)) {
    failInput(
      "ATTACHMENT_INVALID",
      `${field}.sourceUuid`,
      "must be a canonical UUID.",
    );
  }
  if (
    sourceCode !== null &&
    (sourceCode.trim() !== sourceCode || CONTROL_CHARACTER_PATTERN.test(sourceCode))
  ) {
    failInput(
      "ATTACHMENT_INVALID",
      `${field}.sourceCode`,
      "must be a control-character-free source code.",
    );
  }
  if (sourceUuid === null && sourceCode === null) {
    failInput(
      "ATTACHMENT_INVALID",
      field,
      "must carry a sourceUuid or a sourceCode for staged linkage.",
    );
  }
  return Object.freeze({ sourceUuid, sourceCode });
}

function attachmentLinksToStaged(
  batch: StagedBatch,
  reference: SourceReferenceValue,
): boolean {
  return batch.records.some((record) => {
    const candidate = record.sourceReference;
    if (reference.sourceUuid !== null && candidate.sourceUuid !== reference.sourceUuid) {
      return false;
    }
    if (reference.sourceCode !== null && candidate.sourceCode !== reference.sourceCode) {
      return false;
    }
    return true;
  });
}

// START_CONTRACT: createAttachmentImporter
// INPUT: injected stage store and authorized opaque attachment references.
// OUTPUT: deterministic import/skip/reject accounting without reading attachment bytes.
// ERROR: MIGRATIONPIPELINE_INVALID_INPUT for unknown batches, uncommitted batches or malformed references;
// policy errors for non-administrator actors.
// INVARIANT: Only opaque storage references are recorded; dedupe is durable in the staging store, so a new
// importer instance replays it. Attachment bytes remain deferred to the object-storage phase.
export function createAttachmentImporter(
  stageStore: MigrationStageStore,
): AttachmentImporter {
  return Object.freeze({
    importAttachments: async (
      input: AttachmentImportInput,
    ): Promise<AttachmentImportResult> => {
      assertActor(input.actor, "import attachment references");
      const inputRecord = asRecord(input, "input", "ATTACHMENT_INVALID");
      const batchId = asString(inputRecord.batchId, "input.batchId", "BATCH_UNKNOWN");
      const batch = await stageStore.loadBatch(batchId);
      if (batch === null) {
        failInput(
          "BATCH_UNKNOWN",
          "input.batchId",
          "does not identify a stored migration batch.",
          undefined,
          undefined,
          batchId,
        );
      }
      if (batch.status !== "committed") {
        failInput(
          "ATTACHMENT_BATCH_NOT_COMMITTED",
          "input.batchId",
          `must identify a committed batch (current status ${batch.status}).`,
          undefined,
          undefined,
          batchId,
        );
      }
      const attachmentValues = asArray(
        inputRecord.attachments,
        "input.attachments",
        "ATTACHMENT_INVALID",
      );
      const knownReferences = new Set(
        await stageStore.loadAttachmentReferences(batchId),
      );
      let imported = 0;
      let skipped = 0;
      let rejected = 0;
      for (const [index, attachment] of attachmentValues.entries()) {
        const field = `input.attachments[${index}]`;
        const record = asRecord(attachment, field, "ATTACHMENT_INVALID");
        const storageReference = asString(
          record.storageReference,
          `${field}.storageReference`,
          "ATTACHMENT_INVALID",
        );
        if (
          storageReference.includes("/") ||
          storageReference.includes("\\") ||
          storageReference.includes("..")
        ) {
          failInput(
            "ATTACHMENT_INVALID",
            `${field}.storageReference`,
            "must be an opaque reference, not a filesystem path.",
          );
        }
        asString(record.fileName, `${field}.fileName`, "ATTACHMENT_INVALID");
        asString(record.contentType, `${field}.contentType`, "ATTACHMENT_INVALID");
        asNonNegativeInteger(
          record.byteSize,
          `${field}.byteSize`,
          "ATTACHMENT_INVALID",
        );
        const sourceReference = attachmentSourceReference(record, field);
        if (!attachmentLinksToStaged(batch, sourceReference)) {
          rejected += 1;
          continue;
        }
        if (knownReferences.has(storageReference)) {
          skipped += 1;
          continue;
        }
        knownReferences.add(storageReference);
        imported += 1;
      }
      await stageStore.saveAttachmentReferences(
        batchId,
        Object.freeze([...knownReferences]),
      );
      return Object.freeze({
        batchId,
        imported,
        skipped,
        rejected,
      });
    },
  });
}
// END_CONTRACT: createAttachmentImporter
