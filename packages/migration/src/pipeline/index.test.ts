// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify the deterministic, fail-closed, idempotent, authorized and reversible M-006 pipeline.
// SCOPE: Scoped Bun tests for the source gate, staged import, reconciliation, rollback, authorization, forward slots and log hygiene.
// DEPENDS: M-006 implementation and in-memory adapters; synthetic fixtures only.
// LINKS: docs/modules/M-006.xml; docs/verification/V-M-006.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// source gate tests -> configuration dump, signed manifest, checksum, inventory, content and count refusals
// forward slot tests -> M-020/M-022 stay inactive until declared available
// staging tests -> immutable batches, deterministic ids, dependency order and __proto__ payload safety
// import/replay tests -> no duplicates, skipped re-upserts and byte-identical reconciliation on replay
// reference tests -> precise broken-reference diagnostics with no partial rows
// rollback tests -> exact compensating restore, latest-batch refusal and post-restore verification
// authorization tests -> administrator role and canonical 13-permission vocabulary only
// reconciliation tests -> sorted totals, entity-kind tie-breaks, unresolved references and canonical serialization
// attachment tests -> authorized, committed-batch, source-linked and durably deduplicated references
// hygiene tests -> required markers with no payload, personal data or source values in logs
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Cover every source-gate refusal with a precise typed diagnostic, including a signed manifest on a neutral path.
// - Prove per-entity inventory checksums detect substituted reader data.
// - Prove forward slots stay inactive until the target module is declared available.
// - Prove dependency-ordered import, deterministic batch identity and a safe "__proto__" payload key.
// - Prove replay idempotency, meaningful skipped counts and byte-identical reconciliation output.
// - Prove unsorted export order and equal source refs across entity kinds reconcile deterministically.
// - Prove failed imports leave no partial rows and remain rollback-capable.
// - Prove authorized reconcile/attachment operations and denial for non-administrators.
// - Prove rollback refuses later committed batches and verifies restored counts against imported counts.
// - Prove business totals, unresolved references, count drift and log hygiene are enforced.
// END_CHANGE_SUMMARY

import { describe, expect, test } from "bun:test";
import {
  MIGRATION_ENTITY_DEFINITIONS,
  MIGRATION_ENTITY_KINDS,
  MIGRATION_EXPORT_SIGNATURE,
  MIGRATION_INVENTORY_SCHEMA_VERSION,
  MIGRATION_LOG_MARKERS,
  MIGRATION_STAGE_PLAN,
  MigrationPipelineError,
  canonicalJson,
  computeEntityContentChecksum,
  computeSourceDescriptorChecksum,
  createAttachmentImporter,
  importBatch,
  migrate,
  reconcileBatch,
  rollbackImport,
  serializeReconciliationReport,
  stageBatch,
  type AttachmentImportRequest,
  type MigrationActor,
  type MigrationPipelinePorts,
  type MigrationSourceDescriptor,
  type MigrationSourceManifest,
  type ReconciliationReport,
  type SourceSnapshot,
  type StagedBatch,
  type TargetRecord,
} from "./index";
import {
  SYNTHETIC_SOURCE_UUIDS,
  buildSyntheticSnapshot,
  createInMemoryMigrationHarness,
  createSyntheticMigrationFixture,
  createSyntheticSourceRecords,
  type InMemoryMigrationHarness,
} from "./in-memory";

const ADMIN: MigrationActor = Object.freeze({
  id: "actor-administrator",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze(["user:manage"]),
});

const MANAGER: MigrationActor = Object.freeze({
  id: "actor-manager",
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze(["user:manage"]),
});

const SENTINELS = Object.freeze([
  "Иванов",
  "Ромашка",
  "POS-001",
  "ДГ-001",
  "4800",
  "125000",
  SYNTHETIC_SOURCE_UUIDS.counterpartyPrimary,
]);

const fixture = createSyntheticMigrationFixture();

const VALID_MANIFEST: MigrationSourceManifest = Object.freeze({
  path: "fixtures/sup-synthetic-export/manifest.json",
  checksum: "a".repeat(64),
  exportSignature: MIGRATION_EXPORT_SIGNATURE,
  inventorySchemaVersion: MIGRATION_INVENTORY_SCHEMA_VERSION,
});

function createHarness(
  snapshot: SourceSnapshot,
  options: {
    readonly seedRows?: readonly TargetRecord[];
    readonly availableTargetModules?: readonly string[];
  } = {},
): InMemoryMigrationHarness {
  return createInMemoryMigrationHarness({
    snapshot,
    ...(options.seedRows === undefined ? {} : { seedRows: options.seedRows }),
    ...(options.availableTargetModules === undefined
      ? {}
      : { availableTargetModules: options.availableTargetModules }),
  });
}

async function captureError(
  action: Promise<unknown>,
): Promise<MigrationPipelineError> {
  try {
    await action;
  } catch (error) {
    expect(error).toBeInstanceOf(MigrationPipelineError);
    return error as MigrationPipelineError;
  }
  throw new Error("Expected a MigrationPipelineError.");
}

function descriptorWith(
  overrides: Partial<MigrationSourceDescriptor>,
): MigrationSourceDescriptor {
  return { ...fixture.descriptor, ...overrides };
}

function withDescriptorChecksum(
  base: MigrationSourceDescriptor,
  overrides: Partial<MigrationSourceDescriptor>,
): MigrationSourceDescriptor {
  const merged = { ...base, ...overrides };
  const checksum = computeSourceDescriptorChecksum({
    kind: merged.kind,
    sourceId: merged.sourceId,
    sourcePath: merged.sourcePath,
    exportedAt: merged.exportedAt,
    manifest: merged.manifest ?? null,
    entities: merged.entities,
  });
  return Object.freeze({ ...merged, checksum });
}

function attachment(
  overrides: Partial<AttachmentImportRequest> = {},
): AttachmentImportRequest {
  return {
    sourceUuid: SYNTHETIC_SOURCE_UUIDS.contract,
    sourceCode: "ДГ-001",
    fileName: "invoice.pdf",
    contentType: "application/pdf",
    byteSize: 1024,
    storageReference: "attachmentref_0001",
    ...overrides,
  };
}

describe("M-006 source gate", () => {
  test("requires an explicit migration source descriptor", async () => {
    const harness = createHarness(fixture.snapshot);
    const error = await captureError(
      migrate(harness.ports, { actor: ADMIN, descriptor: undefined }),
    );
    expect(error.diagnostic).toBe("SOURCE_DESCRIPTOR_REQUIRED");
    expect(error.code).toBe("MIGRATIONPIPELINE_INVALID_INPUT");
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("rejects the configuration dump by kind and by path", async () => {
    const harness = createHarness(fixture.snapshot);
    const byKind = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({ kind: "configuration-dump" }),
      }),
    );
    expect(byKind.diagnostic).toBe("SOURCE_IS_CONFIGURATION_DUMP");
    expect(byKind.field).toBe("descriptor.kind");

    const byPath = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          sourcePath: "sup_conf_xml/ConfigDumpInfo.xml",
        }),
      }),
    );
    expect(byPath.diagnostic).toBe("SOURCE_IS_CONFIGURATION_DUMP");
    expect(byPath.field).toBe("descriptor.sourcePath");
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("rejects a mislabeled dump with a neutral path and no export signature", async () => {
    const harness = createHarness(fixture.snapshot);
    const error = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          kind: "full-export",
          sourcePath: "exports/business-complete",
          manifest: {
            ...VALID_MANIFEST,
            exportSignature: "configuration-dump",
          },
        }),
      }),
    );
    expect(error.diagnostic).toBe("SOURCE_EXPORT_SIGNATURE_REQUIRED");
    expect(error.field).toBe("descriptor.manifest.exportSignature");
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("requires a signed manifest with a supported inventory schema", async () => {
    const harness = createHarness(fixture.snapshot);
    const missingSignature = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          manifest: {
            path: VALID_MANIFEST.path,
            checksum: VALID_MANIFEST.checksum,
          } as unknown as MigrationSourceManifest,
        }),
      }),
    );
    expect(missingSignature.diagnostic).toBe("SOURCE_EXPORT_SIGNATURE_REQUIRED");

    const unsupportedSchema = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          manifest: {
            ...VALID_MANIFEST,
            inventorySchemaVersion: "0.9.0",
          },
        }),
      }),
    );
    expect(unsupportedSchema.diagnostic).toBe(
      "SOURCE_INVENTORY_SCHEMA_UNSUPPORTED",
    );
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("rejects malformed manifest shapes", async () => {
    const harness = createHarness(fixture.snapshot);
    const asArray = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          manifest: [] as unknown as MigrationSourceManifest,
        }),
      }),
    );
    expect(asArray.diagnostic).toBe("SOURCE_MANIFEST_INVALID");

    const extraField = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          manifest: {
            ...VALID_MANIFEST,
            unexpected: true,
          } as unknown as MigrationSourceManifest,
        }),
      }),
    );
    expect(extraField.diagnostic).toBe("SOURCE_MANIFEST_INVALID");

    const badChecksum = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          manifest: { ...VALID_MANIFEST, checksum: "not-a-checksum" },
        }),
      }),
    );
    expect(badChecksum.diagnostic).toBe("SOURCE_MANIFEST_INVALID");
    expect(badChecksum.field).toBe("descriptor.manifest.checksum");
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("rejects unsupported source kinds", async () => {
    const harness = createHarness(fixture.snapshot);
    const error = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({ kind: "csv-dump" }),
      }),
    );
    expect(error.diagnostic).toBe("SOURCE_KIND_UNSUPPORTED");
  });

  test("requires a manifest for a full export", async () => {
    const harness = createHarness(fixture.snapshot);
    const error = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({ manifest: null }),
      }),
    );
    expect(error.diagnostic).toBe("SOURCE_MANIFEST_REQUIRED");
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("rejects a descriptor checksum mismatch", async () => {
    const harness = createHarness(fixture.snapshot);
    const error = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({ checksum: "f".repeat(64) }),
      }),
    );
    expect(error.diagnostic).toBe("SOURCE_DESCRIPTOR_CHECKSUM_MISMATCH");
    expect(error.field).toBe("descriptor.checksum");
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("rejects unknown entity kinds and incomplete inventories", async () => {
    const harness = createHarness(fixture.snapshot);
    const unknown = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          entities: [
            ...fixture.descriptor.entities,
            { entityKind: "payroll-slip", recordCount: 0 },
          ],
        }),
      }),
    );
    expect(unknown.diagnostic).toBe("SOURCE_UNKNOWN_ENTITY");

    const incomplete = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          entities: fixture.descriptor.entities.filter(
            (entity) => entity.entityKind !== "task",
          ),
        }),
      }),
    );
    expect(incomplete.diagnostic).toBe("SOURCE_ENTITY_INVENTORY_INCOMPLETE");
  });

  test("rejects truncated record counts before import", async () => {
    const truncated = buildSyntheticSnapshot(
      { ...fixture.records, contract: [] },
      fixture.descriptor.checksum,
    );
    const harness = createHarness(truncated);
    const error = await captureError(
      migrate(harness.ports, { actor: ADMIN, descriptor: fixture.descriptor }),
    );
    expect(error.diagnostic).toBe("SOURCE_COUNT_MISMATCH");
    expect(error.entity).toBe("contract");
    expect(harness.targetRepository.rows()).toHaveLength(0);
  });

  test("rejects a source-reader checksum mismatch", async () => {
    const harness = createHarness({
      ...fixture.snapshot,
      checksum: "0".repeat(64),
    });
    const error = await captureError(
      migrate(harness.ports, { actor: ADMIN, descriptor: fixture.descriptor }),
    );
    expect(error.diagnostic).toBe("SOURCE_READER_CHECKSUM_MISMATCH");
    expect(harness.targetRepository.rows()).toHaveLength(0);
  });

  test("rejects substituted reader data against per-entity inventory checksums", async () => {
    const entities = MIGRATION_ENTITY_KINDS.map((entityKind) => ({
      entityKind,
      recordCount: fixture.records[entityKind].length,
      checksum: computeEntityContentChecksum(
        fixture.records[entityKind].map((record) => ({
          sourceUuid: record.sourceUuid ?? null,
          sourceCode: record.sourceCode ?? null,
          payload: record.payload,
        })),
      ),
    }));
    const descriptor = withDescriptorChecksum(fixture.descriptor, { entities });
    const substituted = createSyntheticSourceRecords({
      counterparty: fixture.records.counterparty.map((record, index) =>
        index === 0
          ? {
              ...record,
              payload: { ...record.payload, name: "Подменённые данные" },
            }
          : record,
      ),
    });
    const harness = createHarness(
      buildSyntheticSnapshot(substituted, descriptor.checksum),
    );
    const error = await captureError(
      migrate(harness.ports, { actor: ADMIN, descriptor }),
    );
    expect(error.diagnostic).toBe("SOURCE_ENTITY_CHECKSUM_MISMATCH");
    expect(error.entity).toBe("counterparty");
    expect(harness.sourceReader.readCount()).toBe(1);
    expect(harness.targetRepository.rows()).toHaveLength(0);
  });

  test("accepts a dt-backup descriptor with a .dt path", async () => {
    const entities = MIGRATION_ENTITY_KINDS.map((entityKind) => ({
      entityKind,
      recordCount: fixture.records[entityKind].length,
      checksum: null,
    }));
    const checksum = computeSourceDescriptorChecksum({
      kind: "dt-backup",
      sourceId: "sup-synthetic-dt",
      sourcePath: "fixtures/sup-synthetic-backup.dt",
      exportedAt: "2026-01-15T00:00:00Z",
      manifest: null,
      entities,
    });
    const descriptor: MigrationSourceDescriptor = {
      kind: "dt-backup",
      sourceId: "sup-synthetic-dt",
      sourcePath: "fixtures/sup-synthetic-backup.dt",
      exportedAt: "2026-01-15T00:00:00Z",
      checksum,
      manifest: null,
      entities,
    };
    const harness = createHarness(
      buildSyntheticSnapshot(fixture.records, checksum),
    );
    const result = await migrate(harness.ports, { actor: ADMIN, descriptor });
    expect(result.status).toBe("committed");
    expect(harness.targetRepository.rows()).toHaveLength(11);
  });

  test("accepts a dt-backup with a signed manifest (documented exception)", async () => {
    const descriptor = withDescriptorChecksum(fixture.descriptor, {
      kind: "dt-backup",
      sourceId: "sup-synthetic-dt-manifest",
      sourcePath: "fixtures/sup-synthetic-backup.dt",
      manifest: VALID_MANIFEST,
    });
    const harness = createHarness(
      buildSyntheticSnapshot(fixture.records, descriptor.checksum),
    );
    const result = await migrate(harness.ports, { actor: ADMIN, descriptor });
    expect(result.status).toBe("committed");
    expect(harness.targetRepository.rows()).toHaveLength(11);
  });

  test("refuses descriptor credential material", async () => {
    const harness = createHarness(fixture.snapshot);
    const error = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({
          // @ts-expect-error - intentionally hostile extra field
          password: "sentinel-secret",
        }),
      }),
    );
    expect(error.diagnostic).toBe("SOURCE_DESCRIPTOR_SECRET_REJECTED");

    const inlineSecret = await captureError(
      migrate(harness.ports, {
        actor: ADMIN,
        descriptor: descriptorWith({ sourceId: "token=super-secret-value" }),
      }),
    );
    expect(inlineSecret.diagnostic).toBe("SOURCE_DESCRIPTOR_SECRET_REJECTED");
    expect(inlineSecret.field).toBe("descriptor.sourceId");
  });
});

describe("M-006 forward slots", () => {
  test("keeps project/task stages in runtime order but inactive until available", async () => {
    expect(
      MIGRATION_STAGE_PLAN.filter((entry) => entry.forwardSlot).map(
        (entry) => `${entry.entityKind}:${entry.targetModule}`,
      ),
    ).toEqual(["project:M-020", "task:M-022"]);

    const harness = createInMemoryMigrationHarness({
      snapshot: fixture.snapshot,
      availableTargetModules: [],
    });
    const error = await captureError(
      migrate(harness.ports, { actor: ADMIN, descriptor: fixture.descriptor }),
    );
    expect(error.diagnostic).toBe("FORWARD_SLOT_INACTIVE");
    expect(error.entity).toBe("project");
    expect(harness.sourceReader.readCount()).toBe(0);
    expect(harness.targetRepository.rows()).toHaveLength(0);
  });
});

describe("M-006 staged import", () => {
  test("stages immutable records with deterministic batch identity", async () => {
    const firstHarness = createHarness(fixture.snapshot);
    const first = await stageBatch(firstHarness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const secondHarness = createHarness(fixture.snapshot);
    const second = await stageBatch(secondHarness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });

    expect(first.batchId).toBe(second.batchId);
    expect(first.batchId).toMatch(/^mig_[0-9a-f]{64}$/);
    expect(first.recordCount).toBe(11);
    expect(first.status).toBe("staged");
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.records)).toBe(true);
    const record = first.records[0];
    expect(record).toBeDefined();
    expect(Object.isFrozen(record)).toBe(true);
    expect(Object.isFrozen(record?.payload)).toBe(true);
    expect(first.records.map((entry) => entry.stage)).toEqual(
      [...first.records.map((entry) => entry.stage)].sort((a, b) => a - b),
    );
  });

  test("preserves a literal __proto__ payload key without prototype pollution", async () => {
    const hostilePayload = JSON.parse(
      '{"__proto__":"proto-safe","name":"ООО Ромашка"}',
    );
    const records = createSyntheticSourceRecords({
      counterparty: [
        {
          sourceUuid: SYNTHETIC_SOURCE_UUIDS.counterpartyPrimary,
          sourceCode: "000000001",
          payload: hostilePayload,
        },
      ],
    });
    const hostileFixture = createSyntheticMigrationFixture({
      counterparty: records.counterparty,
    });
    const harness = createHarness(hostileFixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: hostileFixture.descriptor,
    });
    expect(result.status).toBe("committed");

    const staged = await harness.batch(result.batchId);
    const stagedRecord = staged?.records.find(
      (entry) => entry.entityKind === "counterparty",
    );
    expect(stagedRecord).toBeDefined();
    expect(
      Object.prototype.hasOwnProperty.call(
        stagedRecord?.payload,
        "__proto__",
      ),
    ).toBe(true);
    expect(stagedRecord?.payload["__proto__"]).toBe("proto-safe");
    expect(Object.getPrototypeOf(stagedRecord?.payload)).toBe(Object.prototype);
    expect(canonicalJson(stagedRecord?.payload)).toContain(
      '"__proto__":"proto-safe"',
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("imports in dependency order with M-005 crosswalk modules", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });

    expect(result.status).toBe("committed");
    expect(harness.targetRepository.upsertOrder()).toEqual([
      "counterparty",
      "counterparty",
      "reference-data",
      "employee",
      "employee",
      "infrastructure",
      "contract",
      "rate",
      "rate",
      "project",
      "task",
    ]);
    expect(result.report.entities.map((entity) => entity.entityKind)).toEqual([
      ...MIGRATION_ENTITY_KINDS,
    ]);

    const rows = harness.targetRepository.rows();
    expect(rows).toHaveLength(11);
    for (const row of rows) {
      expect(row.targetModule).toBe(
        MIGRATION_ENTITY_DEFINITIONS[row.entityKind].targetModule,
      );
    }
    const contract = rows.find((row) => row.entityKind === "contract");
    expect(contract?.sourceUuid).toBe(SYNTHETIC_SOURCE_UUIDS.contract);
    expect(contract?.sourceCode).toBe("ДГ-001");
    expect(contract?.batchId).toBe(result.batchId);
    expect(result.sourceReferenceMap).toHaveLength(11);
    const mappedContract = result.sourceReferenceMap.find(
      (entry) =>
        entry.entityKind === "contract" &&
        entry.sourceUuid === SYNTHETIC_SOURCE_UUIDS.contract,
    );
    expect(mappedContract?.targetId).toBe(contract?.id);
    expect(mappedContract?.sourceCode).toBe("ДГ-001");
  });

  test("replay creates no duplicates and counts re-upserts as skipped", async () => {
    const harness = createHarness(fixture.snapshot);
    const first = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const rowsAfterFirst = harness.targetRepository.rows();
    const second = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const rowsAfterReplay = harness.targetRepository.rows();

    expect(rowsAfterReplay).toHaveLength(rowsAfterFirst.length);
    expect(rowsAfterReplay).toHaveLength(11);
    const references = rowsAfterReplay.map(
      (row) => `${row.entityKind}:${row.sourceUuid ?? row.sourceCode}`,
    );
    expect(new Set(references).size).toBe(rowsAfterReplay.length);
    expect(second.batchId).toBe(first.batchId);
    expect(second.report.digest).toBe(first.report.digest);
    expect(second.report.checksum).toBe(first.report.checksum);
    expect(serializeReconciliationReport(second.report)).toBe(
      serializeReconciliationReport(first.report),
    );
    expect(first.imported).toBe(11);
    expect(first.skipped).toBe(0);
    expect(second.imported).toBe(0);
    expect(second.skipped).toBe(11);
  });

  test("reconciles an unsorted export deterministically", async () => {
    const unsorted = createSyntheticMigrationFixture({
      counterparty: [...fixture.records.counterparty].reverse(),
      employee: [...fixture.records.employee].reverse(),
      rate: [...fixture.records.rate].reverse(),
    });
    const firstHarness = createHarness(unsorted.snapshot);
    const first = await migrate(firstHarness.ports, {
      actor: ADMIN,
      descriptor: unsorted.descriptor,
    });
    const secondHarness = createHarness(unsorted.snapshot);
    const second = await migrate(secondHarness.ports, {
      actor: ADMIN,
      descriptor: unsorted.descriptor,
    });

    expect(first.status).toBe("committed");
    expect(first.report.digest).toBe(second.report.digest);
    expect(serializeReconciliationReport(first.report)).toBe(
      serializeReconciliationReport(second.report),
    );
    expect(firstHarness.targetRepository.rows()).toHaveLength(11);
  });
});

describe("M-006 reference integrity", () => {
  test("stops on a broken reference with entity, field and source reference", async () => {
    const missingUuid = "00000000-0000-4000-8000-000000000000";
    const records = createSyntheticSourceRecords({
      contract: [
        {
          sourceUuid: SYNTHETIC_SOURCE_UUIDS.contract,
          sourceCode: "ДГ-001",
          payload: {
            number: "ДГ-001",
            counterparty: missingUuid,
            subscriptionHours: 40,
          },
        },
      ],
    });
    const harness = createHarness(
      buildSyntheticSnapshot(records, fixture.descriptor.checksum),
    );

    const error = await captureError(
      migrate(harness.ports, { actor: ADMIN, descriptor: fixture.descriptor }),
    );
    expect(error.diagnostic).toBe("BROKEN_SOURCE_REFERENCE");
    expect(error.code).toBe("MIGRATIONPIPELINE_INVALID_INPUT");
    expect(error.entity).toBe("contract");
    expect(error.field).toBe("counterparty");
    expect(error.sourceReference?.entityKind).toBe("counterparty");
    expect(error.sourceReference?.sourceUuid).toBe(missingUuid);

    expect(harness.targetRepository.rows()).toHaveLength(0);
    const stored = await harness.batch(error.batchId ?? "");
    expect(stored?.status).toBe("failed");

    const failedReport = await reconcileBatch(harness.ports, {
      actor: ADMIN,
      batchId: error.batchId ?? "",
    });
    expect(failedReport.unresolvedReferences.length).toBeGreaterThan(0);
    expect(
      failedReport.unresolvedReferences.some(
        (reference) =>
          reference.entityKind === "contract" &&
          reference.field === "counterparty",
      ),
    ).toBe(true);

    const rolledBack = await rollbackImport(harness.ports, {
      actor: ADMIN,
      batchId: error.batchId ?? "",
    });
    expect(rolledBack.status).toBe("rolled_back");
    expect(harness.targetRepository.rows()).toHaveLength(0);
  });

  test("refuses a source reference that belongs to another batch", async () => {
    const harness = createHarness(fixture.snapshot);
    const first = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const competing = withDescriptorChecksum(fixture.descriptor, {
      sourceId: "sup-synthetic-export-competing",
    });
    harness.sourceReader.setSnapshot({
      ...fixture.snapshot,
      checksum: competing.checksum,
    });
    const competingBatch = await stageBatch(harness.ports, {
      actor: ADMIN,
      descriptor: competing,
    });
    const conflict = await captureError(
      importBatch(harness.ports, {
        actor: ADMIN,
        batchId: competingBatch.batchId,
      }),
    );
    expect(conflict.diagnostic).toBe("SOURCE_REFERENCE_CONFLICT");
    expect(harness.targetRepository.rows()).toHaveLength(11);
    expect(harness.targetRepository.rows()[0]?.batchId).toBe(first.batchId);
  });
});

describe("M-006 rollback", () => {
  const seedRow: TargetRecord = Object.freeze({
    id: "seed-0001",
    batchId: "seed-batch",
    entityKind: "counterparty",
    targetModule: "M-010",
    stage: 1,
    sourceUuid: null,
    sourceCode: "SEED-001",
    payload: Object.freeze({ name: "Seed" }),
  });

  test("restores the pre-batch checkpoint exactly", async () => {
    const harness = createHarness(fixture.snapshot, { seedRows: [seedRow] });
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    expect(harness.targetRepository.rows()).toHaveLength(12);

    const refusal = await captureError(
      rollbackImport(harness.ports, {
        actor: ADMIN,
        batchId: result.batchId,
      }),
    );
    expect(refusal.diagnostic).toBe("ROLLBACK_REQUIRES_APPROVAL");

    const rolledBack = await rollbackImport(harness.ports, {
      actor: ADMIN,
      batchId: result.batchId,
      allowCommittedRollback: true,
    });
    const restored = harness.targetRepository.rows();
    expect(restored).toHaveLength(1);
    expect(restored[0]).toEqual(seedRow);
    expect(rolledBack.status).toBe("rolled_back");
    expect(
      rolledBack.restoredEntities.find(
        (entity) => entity.entityKind === "counterparty",
      )?.recordCount,
    ).toBe(1);
    expect(
      rolledBack.restoredEntities.find((entity) => entity.entityKind === "task")
        ?.recordCount ?? 0,
    ).toBe(0);
    expect(harness.targetRepository.rows().length).toBe(1);
  });

  test("refuses unknown and already rolled-back batches", async () => {
    const harness = createHarness(fixture.snapshot);
    const unknown = await captureError(
      rollbackImport(harness.ports, {
        actor: ADMIN,
        batchId: "mig_unknown",
      }),
    );
    expect(unknown.diagnostic).toBe("BATCH_UNKNOWN");

    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    await rollbackImport(harness.ports, {
      actor: ADMIN,
      batchId: result.batchId,
      allowCommittedRollback: true,
    });
    const repeated = await captureError(
      rollbackImport(harness.ports, {
        actor: ADMIN,
        batchId: result.batchId,
      }),
    );
    expect(repeated.diagnostic).toBe("BATCH_ALREADY_ROLLED_BACK");
    expect(harness.targetRepository.rows()).toHaveLength(0);
  });

  test("refuses batches that were never imported", async () => {
    const harness = createHarness(fixture.snapshot);
    const staged = await stageBatch(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const error = await captureError(
      rollbackImport(harness.ports, {
        actor: ADMIN,
        batchId: staged.batchId,
      }),
    );
    expect(error.diagnostic).toBe("BATCH_NOT_IMPORTED");
  });

  test("refuses rollback while a later committed batch exists", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const stored = await harness.batch(result.batchId);
    expect(stored).not.toBeNull();
    const later: StagedBatch = {
      ...(stored as StagedBatch),
      batchId: "mig_later_committed",
      status: "committed",
      checkpointId: "checkpoint-later",
      reportDigest: null,
    };
    await harness.stageStore.saveBatch(later);

    const error = await captureError(
      rollbackImport(harness.ports, {
        actor: ADMIN,
        batchId: result.batchId,
        allowCommittedRollback: true,
      }),
    );
    expect(error.diagnostic).toBe("ROLLBACK_LATER_BATCH_EXISTS");
    expect(harness.targetRepository.rows()).toHaveLength(11);
    expect((await harness.batch(result.batchId))?.status).toBe("committed");
  });

  test("verifies restored counts against the imported counts", async () => {
    const harness = createHarness(fixture.snapshot, { seedRows: [seedRow] });
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const restore = harness.transactionManager.restoreCheckpoint;
    const tamperedPorts: MigrationPipelinePorts = {
      ...harness.ports,
      transactionManager: {
        ...harness.transactionManager,
        restoreCheckpoint: async (checkpointId: string) => {
          const restored = await restore(checkpointId);
          return {
            ...restored,
            restoredEntities: restored.restoredEntities.map((entity) =>
              entity.entityKind === "counterparty"
                ? { ...entity, recordCount: 99 }
                : entity,
            ),
          };
        },
      },
    };
    const error = await captureError(
      rollbackImport(tamperedPorts, {
        actor: ADMIN,
        batchId: result.batchId,
        allowCommittedRollback: true,
      }),
    );
    expect(error.diagnostic).toBe("ROLLBACK_VERIFICATION_FAILED");
    expect(error.entity).toBe("counterparty");
    expect((await harness.batch(result.batchId))?.status).toBe("committed");
  });

  test("verifies the batch rows are gone after restore", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const tamperedPorts: MigrationPipelinePorts = {
      ...harness.ports,
      targetRepository: {
        ...harness.targetRepository,
        countByBatch: async () => 1,
      },
    };
    const error = await captureError(
      rollbackImport(tamperedPorts, {
        actor: ADMIN,
        batchId: result.batchId,
        allowCommittedRollback: true,
      }),
    );
    expect(error.diagnostic).toBe("ROLLBACK_VERIFICATION_FAILED");
    expect(error.field).toBe("batch.rows");
  });
});

describe("M-006 authorization", () => {
  test("rejects ad-hoc permissions outside the canonical vocabulary", async () => {
    const harness = createHarness(fixture.snapshot);
    const error = await captureError(
      migrate(harness.ports, {
        actor: {
          id: "actor-ad-hoc",
          roles: ["administrator"],
          permissions: ["user:manage", "migration:run"],
        },
        descriptor: fixture.descriptor,
      }),
    );
    expect(error.code).toBe("MIGRATIONPIPELINE_POLICY_VIOLATION");
    expect(error.diagnostic).toBe("PERMISSION_NOT_CANONICAL");
    expect(error.field).toBe("actor.permissions[1]");
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("rejects non-canonical roles", async () => {
    const harness = createHarness(fixture.snapshot);
    const error = await captureError(
      migrate(harness.ports, {
        actor: {
          id: "actor-root",
          roles: ["superadmin"],
          permissions: ["user:manage"],
        },
        descriptor: fixture.descriptor,
      }),
    );
    expect(error.diagnostic).toBe("ROLE_NOT_CANONICAL");
    expect(error.field).toBe("actor.roles[0]");
  });

  test("requires the administrator role and user:manage", async () => {
    const harness = createHarness(fixture.snapshot);
    const nonAdmin = await captureError(
      migrate(harness.ports, {
        actor: {
          id: "actor-manager",
          roles: ["manager"],
          permissions: ["user:manage"],
        },
        descriptor: fixture.descriptor,
      }),
    );
    expect(nonAdmin.diagnostic).toBe("ACTION_NOT_PERMITTED");

    const wrongPermission = await captureError(
      migrate(harness.ports, {
        actor: {
          id: "actor-auditor",
          roles: ["administrator"],
          permissions: ["task:read"],
        },
        descriptor: fixture.descriptor,
      }),
    );
    expect(wrongPermission.diagnostic).toBe("ACTION_NOT_PERMITTED");
    expect(harness.sourceReader.readCount()).toBe(0);
  });

  test("requires the administrator role for reconciliation", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const error = await captureError(
      reconcileBatch(harness.ports, {
        actor: MANAGER,
        batchId: result.batchId,
      }),
    );
    expect(error.diagnostic).toBe("ACTION_NOT_PERMITTED");
  });

  test("requires the administrator role for attachment operations", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const importer = createAttachmentImporter(harness.stageStore);
    const error = await captureError(
      importer.importAttachments({
        actor: MANAGER,
        batchId: result.batchId,
        attachments: [attachment()],
      }),
    );
    expect(error.diagnostic).toBe("ACTION_NOT_PERMITTED");
  });
});

describe("M-006 reconciliation", () => {
  test("reports per-entity counts and exact business totals", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const report = result.report;

    expect(report.entities).toHaveLength(8);
    const employee = report.entities.find(
      (entity) => entity.entityKind === "employee",
    );
    expect(employee).toMatchObject({
      targetModule: "M-011",
      stage: 3,
      staged: 2,
      imported: 2,
      skipped: 0,
      failed: 0,
    });
    expect(employee?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(report.unresolvedReferences).toHaveLength(0);
    expect(report.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(report.digest).toMatch(/^[0-9a-f]{64}$/);

    const totals = new Map(
      report.businessTotals.map((total) => [total.entityKind, total]),
    );
    expect(totals.get("employee")).toMatchObject({
      field: "plannedLoadMinutes",
      total: 7200,
      recordCount: 2,
    });
    expect(totals.get("contract")).toMatchObject({
      field: "subscriptionHours",
      total: 40,
      recordCount: 1,
    });
    expect(totals.get("rate")).toMatchObject({
      field: "amountMinor",
      total: 200000,
      recordCount: 2,
    });
  });

  test("orders equal source references by entity kind deterministically", async () => {
    const sharedUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const tieFixture = createSyntheticMigrationFixture({
      project: [
        {
          sourceUuid: sharedUuid,
          sourceCode: "PRJ-001",
          payload: {
            name: "Проект",
            counterparty: SYNTHETIC_SOURCE_UUIDS.counterpartyPrimary,
            manager: SYNTHETIC_SOURCE_UUIDS.employeePrimary,
          },
        },
      ],
      task: [
        {
          sourceUuid: sharedUuid,
          sourceCode: "TSK-001",
          payload: { title: "Задача", project: sharedUuid },
        },
      ],
    });
    const harness = createHarness(tieFixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: tieFixture.descriptor,
    });

    const reconcileInOrder = async (
      reverse: boolean,
    ): Promise<ReconciliationReport> => {
      const ports: MigrationPipelinePorts = {
        ...harness.ports,
        targetRepository: {
          ...harness.targetRepository,
          listByBatch: async (batchId: string) => {
            const rows = await harness.targetRepository.listByBatch(batchId);
            return reverse ? [...rows].reverse() : rows;
          },
        },
      };
      return reconcileBatch(ports, { actor: ADMIN, batchId: result.batchId });
    };

    const forward = await reconcileInOrder(false);
    const reversed = await reconcileInOrder(true);
    expect(reversed.checksum).toBe(forward.checksum);
    expect(reversed.digest).toBe(forward.digest);
    expect(serializeReconciliationReport(reversed)).toBe(
      serializeReconciliationReport(forward),
    );
  });

  test("rejects business-total drift during reconciliation", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const tamperedPorts: MigrationPipelinePorts = {
      ...harness.ports,
      targetRepository: {
        ...harness.targetRepository,
        listByBatch: async (batchId: string) => {
          const rows = await harness.targetRepository.listByBatch(batchId);
          return rows.map((row) =>
            row.entityKind === "employee"
              ? { ...row, payload: { ...row.payload, plannedLoadMinutes: 1 } }
              : row,
          );
        },
      },
    };
    const error = await captureError(
      reconcileBatch(tamperedPorts, {
        actor: ADMIN,
        batchId: result.batchId,
      }),
    );
    expect(error.diagnostic).toBe("RECONCILIATION_MISMATCH");
    expect(error.entity).toBe("employee");
    expect(error.field).toBe("employee.plannedLoadMinutes");
  });

  test("rejects staged/target checksum drift during reconciliation", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const tamperedPorts: MigrationPipelinePorts = {
      ...harness.ports,
      targetRepository: {
        ...harness.targetRepository,
        listByBatch: async (batchId: string) => {
          const rows = await harness.targetRepository.listByBatch(batchId);
          return rows.map((row) =>
            row.entityKind === "counterparty"
              ? { ...row, payload: { ...row.payload, name: "Изменено" } }
              : row,
          );
        },
      },
    };
    const error = await captureError(
      reconcileBatch(tamperedPorts, {
        actor: ADMIN,
        batchId: result.batchId,
      }),
    );
    expect(error.diagnostic).toBe("RECONCILIATION_MISMATCH");
    expect(error.entity).toBe("counterparty");
    expect(error.field).toBe("counterparty.checksum");
  });

  test("rejects more imported rows than staged rows", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const extra: TargetRecord = Object.freeze({
      id: "extra-0001",
      batchId: result.batchId,
      entityKind: "counterparty",
      targetModule: "M-010",
      stage: 1,
      sourceUuid: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      sourceCode: null,
      payload: Object.freeze({ name: "Extra" }),
    });
    const tamperedPorts: MigrationPipelinePorts = {
      ...harness.ports,
      targetRepository: {
        ...harness.targetRepository,
        listByBatch: async (batchId: string) => [
          ...(await harness.targetRepository.listByBatch(batchId)),
          extra,
        ],
      },
    };
    const error = await captureError(
      reconcileBatch(tamperedPorts, {
        actor: ADMIN,
        batchId: result.batchId,
      }),
    );
    expect(error.diagnostic).toBe("RECONCILIATION_MISMATCH");
    expect(error.entity).toBe("counterparty");
    expect(error.field).toBe("counterparty.imported");
    expect(error.message).toContain("exceeds");
  });

  test("rejects fewer imported rows than staged rows", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const tamperedPorts: MigrationPipelinePorts = {
      ...harness.ports,
      targetRepository: {
        ...harness.targetRepository,
        listByBatch: async (batchId: string) =>
          (await harness.targetRepository.listByBatch(batchId)).filter(
            (row) => row.entityKind !== "task",
          ),
      },
    };
    const error = await captureError(
      reconcileBatch(tamperedPorts, {
        actor: ADMIN,
        batchId: result.batchId,
      }),
    );
    expect(error.diagnostic).toBe("RECONCILIATION_MISMATCH");
    expect(error.entity).toBe("task");
    expect(error.field).toBe("task.imported");
  });

  test("fails a committed reconciliation with unresolved references", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const tamperedPorts: MigrationPipelinePorts = {
      ...harness.ports,
      targetRepository: {
        ...harness.targetRepository,
        findBySourceReference: async (
          entityKind,
          sourceReference,
        ) =>
          entityKind === "reference-data"
            ? null
            : harness.targetRepository.findBySourceReference(
                entityKind,
                sourceReference,
              ),
      },
    };
    const error = await captureError(
      reconcileBatch(tamperedPorts, {
        actor: ADMIN,
        batchId: result.batchId,
      }),
    );
    expect(error.diagnostic).toBe("UNRESOLVED_REFERENCES_PRESENT");
    expect(error.entity).toBe("employee");
    expect(error.field).toBe("employee.position");
    expect(error.sourceReference?.entityKind).toBe("reference-data");
  });

  test("restores the checkpoint when reconciliation fails after import", async () => {
    const harness = createHarness(fixture.snapshot);
    const tamperedPorts: MigrationPipelinePorts = {
      ...harness.ports,
      targetRepository: {
        ...harness.targetRepository,
        listByBatch: async (batchId: string) => {
          const rows = await harness.targetRepository.listByBatch(batchId);
          return rows.map((row) =>
            row.entityKind === "counterparty"
              ? { ...row, payload: { ...row.payload, name: "Изменено" } }
              : row,
          );
        },
      },
    };
    const error = await captureError(
      migrate(tamperedPorts, {
        actor: ADMIN,
        descriptor: fixture.descriptor,
      }),
    );
    expect(error.diagnostic).toBe("RECONCILIATION_MISMATCH");
    expect(error.entity).toBe("counterparty");
    expect(harness.targetRepository.rows()).toHaveLength(0);
    const stored = await harness.batch(error.batchId ?? "");
    expect(stored?.status).toBe("failed");
  });

  test("fails the import commit when reconciliation finds unresolved references", async () => {
    const harness = createHarness(fixture.snapshot);
    let referenceDataLookups = 0;
    const driftingPorts: MigrationPipelinePorts = {
      ...harness.ports,
      targetRepository: {
        ...harness.targetRepository,
        findBySourceReference: async (entityKind, sourceReference) => {
          if (entityKind === "reference-data") {
            referenceDataLookups += 1;
            // Import performs the reference-data self lookup plus both employee.position references;
            // drift starts with the reconciliation lookup that follows.
            if (referenceDataLookups > 3) {
              return null;
            }
          }
          return harness.targetRepository.findBySourceReference(
            entityKind,
            sourceReference,
          );
        },
      },
    };
    const error = await captureError(
      migrate(driftingPorts, {
        actor: ADMIN,
        descriptor: fixture.descriptor,
      }),
    );
    expect(error.diagnostic).toBe("UNRESOLVED_REFERENCES_PRESENT");
    expect(error.entity).toBe("employee");
    expect(harness.targetRepository.rows()).toHaveLength(0);
    const stored = await harness.batch(error.batchId ?? "");
    expect(stored?.status).toBe("failed");
  });

  test("serializes equivalent reports byte-identically", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const serialized = serializeReconciliationReport(result.report);

    const shuffled: ReconciliationReport = {
      digest: result.report.digest,
      checksum: result.report.checksum,
      businessTotals: [...result.report.businessTotals].reverse(),
      unresolvedReferences: [...result.report.unresolvedReferences].reverse(),
      entities: [...result.report.entities].reverse(),
      stagePlanHash: result.report.stagePlanHash,
      sourceChecksum: result.report.sourceChecksum,
      batchId: result.report.batchId,
      schemaVersion: result.report.schemaVersion,
    };
    expect(serializeReconciliationReport(shuffled)).toBe(serialized);

    const secondHarness = createHarness(fixture.snapshot);
    const second = await migrate(secondHarness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    expect(serializeReconciliationReport(second.report)).toBe(serialized);
    expect(serialized.endsWith("\n")).toBe(true);
  });
});

describe("M-006 attachment importer", () => {
  test("accounts for linked references with durable dedupe across instances", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const firstImporter = createAttachmentImporter(harness.stageStore);
    const first = await firstImporter.importAttachments({
      actor: ADMIN,
      batchId: result.batchId,
      attachments: [attachment()],
    });
    expect(first).toMatchObject({ imported: 1, skipped: 0, rejected: 0 });

    // A new importer instance proves the dedupe ledger lives in the staging store, not a per-instance Map.
    const secondImporter = createAttachmentImporter(harness.stageStore);
    const replay = await secondImporter.importAttachments({
      actor: ADMIN,
      batchId: result.batchId,
      attachments: [attachment()],
    });
    expect(replay).toMatchObject({ imported: 0, skipped: 1, rejected: 0 });
  });

  test("rejects unlinked attachment references without failing the batch", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const importer = createAttachmentImporter(harness.stageStore);
    const outcome = await importer.importAttachments({
      actor: ADMIN,
      batchId: result.batchId,
      attachments: [
        attachment({
          sourceUuid: "00000000-0000-4000-8000-000000000000",
          sourceCode: null,
        }),
      ],
    });
    expect(outcome).toMatchObject({ imported: 0, skipped: 0, rejected: 1 });
  });

  test("refuses unknown batches and uncommitted batches", async () => {
    const harness = createHarness(fixture.snapshot);
    const importer = createAttachmentImporter(harness.stageStore);
    const unknown = await captureError(
      importer.importAttachments({
        actor: ADMIN,
        batchId: "mig_unknown",
        attachments: [attachment()],
      }),
    );
    expect(unknown.diagnostic).toBe("BATCH_UNKNOWN");

    const staged = await stageBatch(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const notCommitted = await captureError(
      importer.importAttachments({
        actor: ADMIN,
        batchId: staged.batchId,
        attachments: [attachment()],
      }),
    );
    expect(notCommitted.diagnostic).toBe("ATTACHMENT_BATCH_NOT_COMMITTED");
  });

  test("rejects path-like storage references", async () => {
    const harness = createHarness(fixture.snapshot);
    const result = await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });
    const importer = createAttachmentImporter(harness.stageStore);
    const rejected = await captureError(
      importer.importAttachments({
        actor: ADMIN,
        batchId: result.batchId,
        attachments: [
          attachment({ storageReference: "../etc/passwd" }),
        ],
      }),
    );
    expect(rejected.diagnostic).toBe("ATTACHMENT_INVALID");
  });
});

describe("M-006 markers and log hygiene", () => {
  test("emits required markers without payload, personal data or source values", async () => {
    const harness = createHarness(fixture.snapshot);
    await migrate(harness.ports, {
      actor: ADMIN,
      descriptor: fixture.descriptor,
    });

    const logs = harness.logs;
    expect(logs.length).toBeGreaterThan(0);
    expect(
      logs.some((line) => line.includes(MIGRATION_LOG_MARKERS.stageBatch)),
    ).toBe(true);
    expect(
      logs.some((line) => line.includes(MIGRATION_LOG_MARKERS.reconcileBatch)),
    ).toBe(true);
    expect(MIGRATION_LOG_MARKERS.stageBatch).toBe(
      "[MigrationPipeline][ImportOrchestrator][BLOCK_STAGE_BATCH]",
    );
    expect(MIGRATION_LOG_MARKERS.reconcileBatch).toBe(
      "[MigrationPipeline][ReconciliationReport][BLOCK_RECONCILE]",
    );

    for (const line of logs) {
      expect(line.startsWith("[MigrationPipeline]")).toBe(true);
      for (const sentinel of SENTINELS) {
        expect(line).not.toContain(sentinel);
      }
    }
  });
});
