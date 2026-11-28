// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide deterministic in-memory migration adapters and synthetic fixtures for M-006 tests.
// SCOPE: Source reader, staging store, target repository, checkpoint participant, transaction manager, clock, logger and id generator.
// DEPENDS: M-006 pipeline ports and canonical entity definitions.
// LINKS: docs/modules/M-006.xml; docs/verification/V-M-006.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createInMemorySourceReader -> replayable snapshot source reader
// createInMemoryStageStore -> batch ledger plus durable attachment-reference ledger
// createInMemoryTargetRepository -> checkpointable upsert store with source-reference lookup
// createInMemoryTransactionManager -> pre-batch snapshots with exact restore and pre/post counts
// createSyntheticMigrationFixture -> synthetic descriptor, records and snapshot
// createInMemoryMigrationHarness -> wired ports, log capture and forward-slot availability
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Keep every adapter deterministic and free of PostgreSQL, filesystem and network access.
// - Snapshot and restore target rows exactly for checkpoint rollback assertions and report both sides' counts.
// - Record upsert order to prove dependency-ordered import and sort entity-kind-first like the pipeline.
// - Persist attachment references in the staging store so dedupe is replayable across importer instances.
// - Provide synthetic-only fixtures with a signed export manifest and configurable forward-slot availability.
// - No real business data is read or fabricated.
// END_CHANGE_SUMMARY

import {
  MIGRATION_ENTITY_KINDS,
  MIGRATION_EXPORT_SIGNATURE,
  MIGRATION_FORWARD_SLOT_MODULES,
  MIGRATION_INVENTORY_SCHEMA_VERSION,
  computeSourceDescriptorChecksum,
  type MigrationCheckpointParticipant,
  type MigrationClock,
  type MigrationEntityKind,
  type MigrationIdGenerator,
  type MigrationLogger,
  type MigrationPipelinePorts,
  type MigrationSourceDescriptor,
  type MigrationSourceReader,
  type MigrationStageStore,
  type MigrationTargetRepository,
  type MigrationTransactionManager,
  type MigrationPayload,
  type MigrationPrimitiveValue,
  type SourceReferenceValue,
  type SourceSnapshot,
  type StagedBatch,
  type TargetRecord,
  type TargetUpsertInput,
  type ValidatedSourceDescriptor,
} from "./index";

function clonePayload(payload: MigrationPayload): MigrationPayload {
  return Object.freeze({ ...payload });
}

function cloneRecord(record: TargetRecord): TargetRecord {
  return Object.freeze({
    id: record.id,
    batchId: record.batchId,
    entityKind: record.entityKind,
    targetModule: record.targetModule,
    stage: record.stage,
    sourceUuid: record.sourceUuid,
    sourceCode: record.sourceCode,
    payload: clonePayload(record.payload),
  });
}

function sourceMatches(
  record: TargetRecord,
  value: SourceReferenceValue,
): boolean {
  if (value.sourceUuid !== null) {
    return record.sourceUuid?.toLowerCase() === value.sourceUuid.toLowerCase();
  }
  if (value.sourceCode !== null) {
    return record.sourceCode === value.sourceCode;
  }
  return false;
}

function compareTargets(left: TargetRecord, right: TargetRecord): number {
  const entityOrder =
    left.entityKind < right.entityKind ? -1 : left.entityKind > right.entityKind ? 1 : 0;
  if (entityOrder !== 0) {
    return entityOrder;
  }
  const leftKey = `${left.sourceUuid ?? ""}\u0000${left.sourceCode ?? ""}`;
  const rightKey = `${right.sourceUuid ?? ""}\u0000${right.sourceCode ?? ""}`;
  return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
}

export interface InMemorySourceReader extends MigrationSourceReader {
  readonly setSnapshot: (snapshot: SourceSnapshot) => void;
  readonly readCount: () => number;
}

export function createInMemorySourceReader(
  snapshot: SourceSnapshot,
): InMemorySourceReader {
  let current = snapshot;
  let reads = 0;
  return Object.freeze({
    readSource: async (_descriptor: ValidatedSourceDescriptor) => {
      reads += 1;
      return current;
    },
    setSnapshot: (next: SourceSnapshot) => {
      current = next;
    },
    readCount: () => reads,
  });
}

export interface InMemoryStageStore extends MigrationStageStore {
  readonly batches: () => ReadonlyMap<string, StagedBatch>;
}

export function createInMemoryStageStore(): InMemoryStageStore {
  const batches = new Map<string, StagedBatch>();
  const attachmentReferences = new Map<string, string[]>();
  return Object.freeze({
    loadBatch: async (batchId: string) => batches.get(batchId) ?? null,
    saveBatch: async (batch: StagedBatch) => {
      batches.set(batch.batchId, batch);
    },
    listBatches: async () => Object.freeze([...batches.values()]),
    loadAttachmentReferences: async (batchId: string) =>
      Object.freeze([...(attachmentReferences.get(batchId) ?? [])]),
    saveAttachmentReferences: async (
      batchId: string,
      references: readonly string[],
    ) => {
      attachmentReferences.set(batchId, [...references]);
    },
    batches: () => new Map(batches),
  });
}

export interface InMemoryTargetRepository
  extends MigrationTargetRepository,
    MigrationCheckpointParticipant {
  readonly rows: () => readonly TargetRecord[];
  readonly upsertOrder: () => readonly MigrationEntityKind[];
  readonly seed: (records: readonly TargetRecord[]) => void;
}

function checkpointCounts(
  store: () => readonly TargetRecord[],
): readonly { readonly entityKind: string; readonly recordCount: number }[] {
  const counts = new Map<string, number>();
  for (const record of store()) {
    counts.set(record.entityKind, (counts.get(record.entityKind) ?? 0) + 1);
  }
  return Object.freeze(
    [...counts.entries()]
      .map(([entityKind, recordCount]) =>
        Object.freeze({ entityKind, recordCount }),
      )
      .sort((left, right) =>
        left.entityKind < right.entityKind ? -1 : left.entityKind > right.entityKind ? 1 : 0,
      ),
  );
}

export function createInMemoryTargetRepository(
  seedRecords: readonly TargetRecord[] = [],
): InMemoryTargetRepository {
  let store: TargetRecord[] = seedRecords.map(cloneRecord);
  const order: MigrationEntityKind[] = [];

  const api = {
    upsert: async (input: TargetUpsertInput): Promise<TargetRecord> => {
      const value: SourceReferenceValue = {
        sourceUuid: input.sourceReference.sourceUuid,
        sourceCode: input.sourceReference.sourceCode,
      };
      const index = store.findIndex(
        (record) =>
          record.entityKind === input.entityKind && sourceMatches(record, value),
      );
      if (index >= 0) {
        const current = store[index];
        if (current === undefined) {
          throw new Error("IN_MEMORY_ROW_LOST");
        }
        const updated: TargetRecord = cloneRecord({
          ...current,
          batchId: input.batchId,
          targetModule: input.targetModule,
          stage: input.stage,
          payload: input.payload,
        });
        store[index] = updated;
        order.push(input.entityKind);
        return updated;
      }
      const inserted = cloneRecord({
        id: input.id,
        batchId: input.batchId,
        entityKind: input.entityKind,
        targetModule: input.targetModule,
        stage: input.stage,
        sourceUuid: input.sourceReference.sourceUuid,
        sourceCode: input.sourceReference.sourceCode,
        payload: input.payload,
      });
      store.push(inserted);
      order.push(input.entityKind);
      return inserted;
    },
    findBySourceReference: async (
      entityKind: MigrationEntityKind,
      value: SourceReferenceValue,
    ): Promise<TargetRecord | null> => {
      const found = store.find(
        (record) => record.entityKind === entityKind && sourceMatches(record, value),
      );
      return found === undefined ? null : cloneRecord(found);
    },
    listByBatch: async (batchId: string): Promise<readonly TargetRecord[]> =>
      Object.freeze(
        store
          .filter((record) => record.batchId === batchId)
          .map(cloneRecord)
          .sort(compareTargets),
      ),
    countByBatch: async (batchId: string): Promise<number> =>
      store.filter((record) => record.batchId === batchId).length,
    captureCheckpointState: (): unknown => Object.freeze(store.map(cloneRecord)),
    restoreCheckpointState: (state: unknown): void => {
      if (!Array.isArray(state)) {
        throw new Error("IN_MEMORY_CHECKPOINT_INVALID");
      }
      store = (state as readonly TargetRecord[]).map(cloneRecord);
    },
    checkpointCounts: () => checkpointCounts(() => store),
    rows: () => Object.freeze(store.map(cloneRecord)),
    upsertOrder: () => Object.freeze([...order]),
    seed: (records: readonly TargetRecord[]) => {
      for (const record of records) {
        store.push(cloneRecord(record));
      }
    },
  };

  return Object.freeze(api);
}

export function createInMemoryTransactionManager(
  participant: MigrationCheckpointParticipant,
): MigrationTransactionManager {
  let counter = 0;
  const checkpoints = new Map<string, unknown>();
  return Object.freeze({
    beginCheckpoint: async (_label: string) => {
      counter += 1;
      const checkpointId = `checkpoint-${counter.toString().padStart(4, "0")}`;
      checkpoints.set(checkpointId, participant.captureCheckpointState());
      return checkpointId;
    },
    runInTransaction: async <T>(
      checkpointId: string,
      work: () => Promise<T>,
    ): Promise<T> => {
      if (!checkpoints.has(checkpointId)) {
        throw new Error("IN_MEMORY_CHECKPOINT_UNKNOWN");
      }
      try {
        return await work();
      } catch (error) {
        participant.restoreCheckpointState(checkpoints.get(checkpointId));
        throw error;
      }
    },
    restoreCheckpoint: async (checkpointId: string) => {
      if (!checkpoints.has(checkpointId)) {
        throw new Error("IN_MEMORY_CHECKPOINT_UNKNOWN");
      }
      const preRestoreEntities = participant.checkpointCounts();
      participant.restoreCheckpointState(checkpoints.get(checkpointId));
      return Object.freeze({
        checkpointId,
        preRestoreEntities,
        restoredEntities: participant.checkpointCounts(),
      });
    },
    releaseCheckpoint: async (checkpointId: string) => {
      checkpoints.delete(checkpointId);
    },
  });
}

export interface SyntheticSourceRecord {
  readonly sourceUuid?: string | null;
  readonly sourceCode?: string | null;
  readonly payload: Readonly<Record<string, MigrationPrimitiveValue>>;
}

export const SYNTHETIC_SOURCE_UUIDS = Object.freeze({
  counterpartyPrimary: "11111111-1111-4111-8111-111111111111",
  counterpartySecondary: "22222222-2222-4222-8222-222222222222",
  position: "33333333-3333-4333-8333-333333333333",
  employeePrimary: "44444444-4444-4444-8444-444444444444",
  employeeSecondary: "45454545-4545-4545-8545-454545454545",
  system: "55555555-5555-4555-8555-555555555555",
  contract: "66666666-6666-4666-8666-666666666666",
  ratePrimary: "77777777-7777-4777-8777-777777777777",
  rateSecondary: "78787878-7878-4787-8787-787878787878",
  project: "88888888-8888-4888-8888-888888888888",
  task: "99999999-9999-4999-8999-999999999999",
});

export function createSyntheticSourceRecords(
  overrides: Partial<Record<MigrationEntityKind, readonly SyntheticSourceRecord[]>> = {},
): Record<MigrationEntityKind, readonly SyntheticSourceRecord[]> {
  const base: Record<MigrationEntityKind, readonly SyntheticSourceRecord[]> = {
    counterparty: [
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.counterpartyPrimary,
        sourceCode: "000000001",
        payload: { name: "ООО Ромашка", kind: "client" },
      },
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.counterpartySecondary,
        sourceCode: "000000002",
        payload: { name: "ИП Иванов", kind: "partner" },
      },
    ],
    "reference-data": [
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.position,
        sourceCode: "POS-001",
        payload: { code: "POS-001", label: "Инженер" },
      },
    ],
    employee: [
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.employeePrimary,
        sourceCode: "000000010",
        payload: {
          fullName: "Иванов Иван",
          position: "POS-001",
          plannedLoadMinutes: 4800,
        },
      },
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.employeeSecondary,
        sourceCode: "000000011",
        payload: {
          fullName: "Петров Пётр",
          position: "POS-001",
          plannedLoadMinutes: 2400,
        },
      },
    ],
    infrastructure: [
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.system,
        sourceCode: "SYS-001",
        payload: { name: "Система", owner: SYNTHETIC_SOURCE_UUIDS.counterpartyPrimary },
      },
    ],
    contract: [
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.contract,
        sourceCode: "ДГ-001",
        payload: {
          number: "ДГ-001",
          counterparty: SYNTHETIC_SOURCE_UUIDS.counterpartyPrimary,
          subscriptionHours: 40,
        },
      },
    ],
    rate: [
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.ratePrimary,
        sourceCode: "RATE-001",
        payload: {
          contract: SYNTHETIC_SOURCE_UUIDS.contract,
          employee: SYNTHETIC_SOURCE_UUIDS.employeePrimary,
          amountMinor: 125000,
        },
      },
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.rateSecondary,
        sourceCode: "RATE-002",
        payload: {
          contract: SYNTHETIC_SOURCE_UUIDS.contract,
          employee: SYNTHETIC_SOURCE_UUIDS.employeeSecondary,
          amountMinor: 75000,
        },
      },
    ],
    project: [
      {
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.project,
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
        sourceUuid: SYNTHETIC_SOURCE_UUIDS.task,
        sourceCode: "TSK-001",
        payload: { title: "Задача", project: SYNTHETIC_SOURCE_UUIDS.project },
      },
    ],
  };

  const merged: Record<MigrationEntityKind, readonly SyntheticSourceRecord[]> = {
    ...base,
  };
  for (const [entityKind, records] of Object.entries(overrides)) {
    if (records !== undefined) {
      merged[entityKind as MigrationEntityKind] = records;
    }
  }
  return merged;
}

export function buildSyntheticSnapshot(
  records: Record<MigrationEntityKind, readonly SyntheticSourceRecord[]>,
  checksum: string,
): SourceSnapshot {
  return Object.freeze({
    checksum,
    entities: Object.freeze(
      MIGRATION_ENTITY_KINDS.map((entityKind) =>
        Object.freeze({
          entityKind,
          recordCount: records[entityKind].length,
          records: Object.freeze(
            records[entityKind].map((record) =>
              Object.freeze({
                ...(record.sourceUuid === undefined
                  ? {}
                  : { sourceUuid: record.sourceUuid }),
                ...(record.sourceCode === undefined
                  ? {}
                  : { sourceCode: record.sourceCode }),
                payload: Object.freeze({ ...record.payload }),
              }),
            ),
          ),
        }),
      ),
    ),
  });
}

export interface SyntheticMigrationFixture {
  readonly descriptor: MigrationSourceDescriptor;
  readonly snapshot: SourceSnapshot;
  readonly records: Record<MigrationEntityKind, readonly SyntheticSourceRecord[]>;
}

export function createSyntheticMigrationFixture(
  overrides: Partial<
    Record<MigrationEntityKind, readonly SyntheticSourceRecord[]>
  > = {},
): SyntheticMigrationFixture {
  const records = createSyntheticSourceRecords(overrides);
  const entities = MIGRATION_ENTITY_KINDS.map((entityKind) => ({
    entityKind,
    recordCount: records[entityKind].length,
    checksum: null,
  }));
  const baseDescriptor: MigrationSourceDescriptor = {
    kind: "full-export",
    sourceId: "sup-synthetic-export",
    sourcePath: "fixtures/sup-synthetic-export",
    exportedAt: "2026-01-15T00:00:00Z",
    checksum: "",
    manifest: {
      path: "fixtures/sup-synthetic-export/manifest.json",
      checksum: "a".repeat(64),
      exportSignature: MIGRATION_EXPORT_SIGNATURE,
      inventorySchemaVersion: MIGRATION_INVENTORY_SCHEMA_VERSION,
    },
    entities,
  };
  const checksum = computeSourceDescriptorChecksum({
    kind: baseDescriptor.kind,
    sourceId: baseDescriptor.sourceId,
    sourcePath: baseDescriptor.sourcePath,
    exportedAt: baseDescriptor.exportedAt,
    manifest: baseDescriptor.manifest ?? null,
    entities,
  });
  const descriptor: MigrationSourceDescriptor = Object.freeze({
    ...baseDescriptor,
    checksum,
  });
  const snapshot = buildSyntheticSnapshot(records, checksum);
  return Object.freeze({ descriptor, snapshot, records });
}

export interface InMemoryMigrationHarness {
  readonly ports: MigrationPipelinePorts;
  readonly logs: readonly string[];
  readonly sourceReader: InMemorySourceReader;
  readonly stageStore: InMemoryStageStore;
  readonly targetRepository: InMemoryTargetRepository;
  readonly transactionManager: MigrationTransactionManager;
  readonly clock: MigrationClock;
  readonly idGenerator: MigrationIdGenerator;
  readonly batch: (batchId: string) => Promise<StagedBatch | null>;
}

export interface CreateInMemoryHarnessOptions {
  readonly snapshot: SourceSnapshot;
  readonly logs?: string[];
  readonly nowIso?: string;
  readonly seedRows?: readonly TargetRecord[];
  // Defaults to the synthetic fixture's forward modules; pass [] to prove a forward slot is inactive.
  readonly availableTargetModules?: readonly string[];
}

export function createInMemoryMigrationHarness(
  options: CreateInMemoryHarnessOptions,
): InMemoryMigrationHarness {
  const logs = options.logs ?? [];
  const logger: MigrationLogger = Object.freeze({
    info: (message: string) => {
      logs.push(message);
    },
  });
  const sourceReader = createInMemorySourceReader(options.snapshot);
  const stageStore = createInMemoryStageStore();
  const targetRepository = createInMemoryTargetRepository(
    options.seedRows ?? [],
  );
  const transactionManager = createInMemoryTransactionManager(targetRepository);
  const clock: MigrationClock = Object.freeze({
    now: () => new Date(options.nowIso ?? "2026-01-15T00:00:00.000Z"),
  });
  let counter = 0;
  const idGenerator: MigrationIdGenerator = Object.freeze({
    nextId: () => {
      counter += 1;
      return `target-${counter.toString().padStart(4, "0")}`;
    },
  });

  const ports: MigrationPipelinePorts = Object.freeze({
    sourceReader,
    stageStore,
    targetRepository,
    transactionManager,
    clock,
    logger,
    idGenerator,
    availableTargetModules: Object.freeze(
      options.availableTargetModules === undefined
        ? [...MIGRATION_FORWARD_SLOT_MODULES]
        : [...options.availableTargetModules],
    ),
  });

  return {
    ports,
    logs,
    sourceReader,
    stageStore,
    targetRepository,
    transactionManager,
    clock,
    idGenerator,
    batch: (batchId: string) => stageStore.loadBatch(batchId),
  };
}

