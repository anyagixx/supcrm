import { describe, expect, test } from "bun:test";
import type { AppContext } from "../../../runtime/src/index";
import {
  DATABASE_FOUNDATION_LOG_MARKERS,
  DatabaseFoundationError,
  MigrationFailedError,
  OptimisticVersionConflictError,
  OutboxConflictError,
  TransactionFailedError,
  VERSIONED_TABLE_COLUMNS,
  addDecimal,
  addMinutes,
  addMoney,
  calculateMigrationChecksum,
  compareDecimal,
  compareMinutes,
  compareMoney,
  createDatabaseFoundation,
  createMoney,
  decimalFromParts,
  defineMigration,
  divideDecimal,
  divideMoney,
  formatDecimal,
  formatMinutes,
  formatUtcTimestamp,
  minutesBetween,
  multiplyDecimal,
  multiplyMoney,
  parseDecimal,
  parseMinutes,
  subtractDecimal,
  subtractMinutes,
  subtractMoney,
  toUtcTimestamp,
  updateVersioned,
  type Clock,
  type DatabaseFoundation,
  type DatabaseLogger,
  type Migration,
  type PgClient,
  type PgConnection,
  type PgExecutor,
  type PgQueryResult,
  type PgRow,
  type PgTransaction,
  type UnitOfWork,
  type VersionedTable,
} from "./index";

type MemoryRow = Record<string, unknown>;
type MemoryTables = Record<string, MemoryRow[]>;

const FIXED_NOW = "2026-11-28T00:00:00.000Z";
const FIXED_CLOCK: Clock = Object.freeze({ now: () => FIXED_NOW });

function result<TRow extends PgRow>(rows: readonly TRow[]): PgQueryResult<TRow> {
  return { rows, rowCount: rows.length };
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, " ").trim();
}

function numericVersion(value: unknown): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    return BigInt(value);
  }
  throw new Error("Invalid fake version value.");
}

class MemoryPgClient implements PgClient {
  tables: MemoryTables = {
    projects: [],
    audit_events: [],
    outbox_messages: [],
    database_migrations: [],
  };
  readonly events: string[] = [];
  connectError: Error | undefined;
  beginError: Error | undefined;
  commitError: Error | undefined;
  closeError: Error | undefined;
  rollbackError: Error | undefined;
  failQuerySubstring: string | undefined;
  queryError: Error | undefined;
  queryGate: {
    readonly substring: string;
    readonly entered: () => void;
    readonly wait: Promise<void>;
  } | undefined;
  onAdvisoryLockRequest: (() => void) | undefined;
  private idSequence = 0;
  private advisoryLockTail: Promise<void> = Promise.resolve();

  async acquireAdvisoryLock(): Promise<() => void> {
    this.onAdvisoryLockRequest?.();
    const predecessor = this.advisoryLockTail;
    let release!: () => void;
    this.advisoryLockTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await predecessor;
    this.events.push("ADVISORY_LOCK_ACQUIRED");
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.events.push("ADVISORY_LOCK_RELEASED");
      release();
    };
  }

  nextId(): string {
    this.idSequence += 1;
    return `memory-${this.idSequence}`;
  }

  async connect(): Promise<PgConnection> {
    this.events.push("CONNECT");
    if (this.connectError !== undefined) {
      throw this.connectError;
    }
    return new MemoryConnection(this);
  }

  snapshot(): MemoryTables {
    return structuredClone(this.tables);
  }

  restore(snapshot: MemoryTables): void {
    this.tables = snapshot;
  }
}

class MemoryConnection implements PgConnection {
  private transaction: MemoryTransaction | undefined;

  constructor(private readonly client: MemoryPgClient) {}

  query: PgExecutor["query"] = <TRow extends PgRow = PgRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<PgQueryResult<TRow>> => {
    if (this.transaction === undefined) {
      return Promise.reject(new Error("Query issued outside a fake transaction."));
    }
    return this.transaction.query<TRow>(sql, params);
  };

  async begin(): Promise<PgTransaction> {
    this.client.events.push("BEGIN");
    if (this.client.beginError !== undefined) {
      throw this.client.beginError;
    }
    this.transaction = new MemoryTransaction(this.client);
    return this.transaction;
  }

  async close(): Promise<void> {
    this.client.events.push("CLOSE");
    if (this.client.closeError !== undefined) {
      throw this.client.closeError;
    }
  }
}

class MemoryTransaction implements PgTransaction {
  private readonly snapshot: MemoryTables;
  private finished = false;
  private dirty = false;
  private releaseAdvisoryLock: (() => void) | undefined;

  constructor(private readonly client: MemoryPgClient) {
    this.snapshot = client.snapshot();
  }

  private ensureActive(): void {
    if (this.finished) {
      throw new Error("Query issued after fake transaction finished.");
    }
  }

  query: PgExecutor["query"] = async <TRow extends PgRow = PgRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<PgQueryResult<TRow>> => {
    this.ensureActive();
    if (
      this.client.failQuerySubstring !== undefined &&
      sql.includes(this.client.failQuerySubstring)
    ) {
      throw this.client.queryError ?? new Error("Injected fake query failure.");
    }
    const gate = this.client.queryGate;
    if (gate !== undefined && sql.includes(gate.substring)) {
      this.client.queryGate = undefined;
      gate.entered();
      await gate.wait;
      this.ensureActive();
    }

    const normalized = normalizeSql(sql);
    if (normalized.startsWith("SELECT pg_advisory_xact_lock")) {
      this.releaseAdvisoryLock = await this.client.acquireAdvisoryLock();
      return result([{ pg_advisory_xact_lock: "" }]) as unknown as PgQueryResult<TRow>;
    }
    if (normalized.startsWith("CREATE TABLE IF NOT EXISTS database_migrations")) {
      this.dirty = true;
      this.client.tables.database_migrations ??= [];
      return result([]) as PgQueryResult<TRow>;
    }
    if (normalized.startsWith("SELECT id, checksum, applied_at FROM database_migrations")) {
      return result(
        [...(this.client.tables.database_migrations ?? [])].sort((left, right) =>
          String(left.id).localeCompare(String(right.id)),
        ),
      ) as PgQueryResult<TRow>;
    }
    if (normalized.startsWith("INSERT INTO outbox_messages")) {
      const [id, tenantId, dedupeKey, eventType, payloadJson, createdAt] = params;
      const rows = (this.client.tables.outbox_messages ??= []);
      const duplicate = rows.find(
        (row) => row.tenant_id === tenantId && row.dedupe_key === dedupeKey,
      );
      if (duplicate !== undefined) {
        return result([]) as PgQueryResult<TRow>;
      }
      const row: MemoryRow = {
        id,
        tenant_id: tenantId,
        dedupe_key: dedupeKey,
        event_type: eventType,
        payload: JSON.parse(String(payloadJson)) as unknown,
        created_at: createdAt,
      };
      this.dirty = true;
      rows.push(row);
      return result([row]) as PgQueryResult<TRow>;
    }
    if (normalized.startsWith("SELECT id, tenant_id, dedupe_key, event_type, payload, created_at FROM outbox_messages")) {
      const row = (this.client.tables.outbox_messages ?? []).find(
        (candidate) => candidate.tenant_id === params[0] && candidate.dedupe_key === params[1],
      );
      return result(row === undefined ? [] : [row]) as PgQueryResult<TRow>;
    }
    if (normalized.startsWith("UPDATE ")) {
      return this.update(normalized, params) as PgQueryResult<TRow>;
    }

    const insert = normalized.match(
      /^INSERT INTO ([a-z][a-z0-9_]*) \(([^)]+)\) VALUES \(([^)]+)\)/,
    );
    if (insert !== null) {
      const table = insert[1];
      const columns = insert[2]?.split(",").map((column) => column.trim()) ?? [];
      if (table === undefined || columns.length !== params.length) {
        throw new Error("Unsupported fake insert shape.");
      }
      const row: MemoryRow = {};
      columns.forEach((column, index) => {
        row[column] = params[index];
      });
      this.dirty = true;
      (this.client.tables[table] ??= []).push(row);
      return result([row]) as PgQueryResult<TRow>;
    }

    if (
      normalized.startsWith("CREATE TABLE") ||
      normalized.startsWith("ALTER TABLE") ||
      normalized.startsWith("CREATE INDEX")
    ) {
      this.dirty = true;
      return result([]) as PgQueryResult<TRow>;
    }
    throw new Error(`Unsupported fake SQL: ${normalized}`);
  };

  private update(sql: string, params: readonly unknown[]): PgQueryResult<PgRow> {
    const match = sql.match(
      /^UPDATE ([a-z][a-z0-9_]*) SET (.+) WHERE id = \$(\d+) AND tenant_id = \$(\d+) AND version = \$(\d+) RETURNING /,
    );
    if (match === null) {
      throw new Error("Unsupported fake update shape.");
    }
    const table = match[1] ?? "";
    const assignments = match[2] ?? "";
    const idIndex = Number(match[3]) - 1;
    const tenantIndex = Number(match[4]) - 1;
    const versionIndex = Number(match[5]) - 1;
    const rows = this.client.tables[table] ?? [];
    const row = rows.find(
      (candidate) =>
        candidate.id === params[idIndex] &&
        candidate.tenant_id === params[tenantIndex] &&
        numericVersion(candidate.version) === BigInt(String(params[versionIndex])),
    );
    if (row === undefined) {
      return result([]);
    }

    this.dirty = true;
    for (const assignment of assignments.split(", ")) {
      const placeholder = assignment.match(/^([a-z][a-z0-9_]*) = \$(\d+)$/);
      if (placeholder !== null) {
        const column = placeholder[1] ?? "";
        const index = Number(placeholder[2]) - 1;
        row[column] = params[index];
      }
    }
    row.version = numericVersion(row.version) + 1n;
    row.source_uuid ??= null;
    row.source_ref ??= null;
    row.human_number ??= null;
    row.is_deleted ??= false;
    return result([row]);
  }

  async commit(): Promise<void> {
    this.client.events.push("COMMIT");
    if (this.client.commitError !== undefined) {
      throw this.client.commitError;
    }
    this.finished = true;
    this.releaseAdvisoryLock?.();
    this.releaseAdvisoryLock = undefined;
  }

  async rollback(): Promise<void> {
    this.client.events.push("ROLLBACK");
    this.finished = true;
    if (this.dirty) {
      this.client.restore(this.snapshot);
    }
    this.releaseAdvisoryLock?.();
    this.releaseAdvisoryLock = undefined;
    if (this.client.rollbackError !== undefined) {
      throw this.client.rollbackError;
    }
  }
}

function projectRow(overrides: MemoryRow = {}): MemoryRow {
  return {
    id: "project-1",
    tenant_id: "tenant-1",
    version: 3n,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    is_deleted: false,
    source_uuid: "source-uuid-1",
    source_ref: "source-ref-1",
    human_number: "PRJ-001",
    name: "Original",
    ...overrides,
  };
}

function foundationFor(
  client: MemoryPgClient,
  options: { readonly logger?: DatabaseLogger; readonly idGenerator?: () => string } = {},
): DatabaseFoundation {
  let sequence = 0;
  return createDatabaseFoundation({
    client,
    clock: FIXED_CLOCK,
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    idGenerator: options.idGenerator ?? (() => {
      sequence += 1;
      return `generated-${sequence}`;
    }),
  });
}

async function insertProject(unitOfWork: UnitOfWork, row: MemoryRow = projectRow()): Promise<void> {
  await unitOfWork.query(
    `INSERT INTO projects
      (id, tenant_id, version, created_at, updated_at, is_deleted, source_uuid, source_ref, human_number, name)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      row.id,
      row.tenant_id,
      row.version,
      row.created_at,
      row.updated_at,
      row.is_deleted,
      row.source_uuid,
      row.source_ref,
      row.human_number,
      row.name,
    ],
  );
}

describe("exact decimal and money values", () => {
  test("preserves coefficients above 2^53 and performs exact arithmetic", () => {
    const large = parseDecimal("9007199254740993.125");
    expect(large.coefficient).toBe(9007199254740993125n);
    expect(large.scale).toBe(3);
    expect(formatDecimal(large)).toBe("9007199254740993.125");
    expect(formatDecimal(addDecimal(large, parseDecimal("0.875")))).toBe("9007199254740994.000");
    expect(formatDecimal(subtractDecimal(large, parseDecimal("0.125")))).toBe("9007199254740993.000");
    expect(formatDecimal(multiplyDecimal(parseDecimal("1.25"), parseDecimal("2.00")))).toBe("2.5000");
    expect(compareDecimal(parseDecimal("1.0"), parseDecimal("1.00"))).toBe(0);
  });

  test("divides exactly or rejects non-terminating division without rounding", () => {
    expect(formatDecimal(divideDecimal(parseDecimal("1"), parseDecimal("8")))).toBe("0.125");
    expect(formatDecimal(divideDecimal(parseDecimal("1.50"), parseDecimal("3")))).toBe("0.5");
    expect(() => divideDecimal(parseDecimal("1"), parseDecimal("3"))).toThrow(DatabaseFoundationError);
    expect(() => divideDecimal(parseDecimal("1"), parseDecimal("0"))).toThrow(DatabaseFoundationError);
  });

  test("rejects numbers, exponents, non-finite values and whitespace", () => {
    for (const invalid of [1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1e3", "NaN", "Infinity", " 1", "1 ", "", "1."]) {
      expect(() => parseDecimal(invalid)).toThrow(DatabaseFoundationError);
    }
    expect(parseDecimal(".5").coefficient).toBe(5n);
    expect(parseDecimal("+5").coefficient).toBe(5n);
    expect(decimalFromParts(-5n, 2).coefficient).toBe(-5n);
  });

  test("requires matching currencies and never rounds money implicitly", () => {
    const rubles = createMoney("10.00", "RUB");
    expect(formatDecimal(addMoney(rubles, createMoney("0.25", "RUB")).amount)).toBe("10.25");
    expect(formatDecimal(subtractMoney(rubles, createMoney("0.50", "RUB")).amount)).toBe("9.50");
    expect(formatDecimal(multiplyMoney(rubles, "1.5").amount)).toBe("15.000");
    expect(formatDecimal(divideMoney(rubles, 4n).amount)).toBe("2.5");
    expect(compareMoney(rubles, createMoney("10.000", "RUB"))).toBe(0);
    expect(() => addMoney(rubles, createMoney("1", "USD"))).toThrow(DatabaseFoundationError);
    expect(() => divideMoney(rubles, 3n)).toThrow(DatabaseFoundationError);
  });
});

describe("minutes and canonical UTC timestamps", () => {
  test("accepts only non-negative whole minutes", () => {
    expect(formatMinutes(parseMinutes(15))).toBe("15");
    expect(formatMinutes(parseMinutes(15n))).toBe("15");
    expect(formatMinutes(parseMinutes("15"))).toBe("15");
    expect(formatMinutes(parseMinutes("9007199254740993"))).toBe("9007199254740993");
    expect(formatMinutes(addMinutes(parseMinutes(10), parseMinutes(5)))).toBe("15");
    expect(formatMinutes(subtractMinutes(parseMinutes(10), parseMinutes(5)))).toBe("5");
    expect(compareMinutes(parseMinutes(5), parseMinutes(6))).toBe(-1);
    expect(() => parseMinutes(-1)).toThrow(DatabaseFoundationError);
    expect(() => parseMinutes(-1n)).toThrow(DatabaseFoundationError);
    expect(() => parseMinutes(1.5)).toThrow(DatabaseFoundationError);
    expect(() => parseMinutes("1.5")).toThrow(DatabaseFoundationError);
    expect(() => parseMinutes("1e2")).toThrow(DatabaseFoundationError);
    expect(() => parseMinutes(" 15 ")).toThrow(DatabaseFoundationError);
    expect(() => parseMinutes(Number.MAX_SAFE_INTEGER + 1)).toThrow(DatabaseFoundationError);
  });

  test("requires canonical UTC Z timestamps and whole-minute intervals", () => {
    expect(formatUtcTimestamp(toUtcTimestamp(new Date("2026-11-28T03:00:00+03:00")))).toBe(FIXED_NOW);
    expect(formatUtcTimestamp(toUtcTimestamp(FIXED_NOW))).toBe(FIXED_NOW);
    expect(formatMinutes(minutesBetween(toUtcTimestamp("2026-11-28T00:00:00.000Z"), toUtcTimestamp("2026-11-28T01:30:00.000Z")))).toBe("90");
    for (const invalid of [
      "2026-11-28T03:00:00+03:00",
      "2026-11-28T00:00:00Z",
      "2026-11-28T00:00:00.000+00:00",
      "2026-02-30T00:00:00.000Z",
      " 2026-11-28T00:00:00.000Z",
    ]) {
      expect(() => toUtcTimestamp(invalid)).toThrow(DatabaseFoundationError);
    }
    expect(() => minutesBetween(toUtcTimestamp("2026-11-28T00:00:00.000Z"), toUtcTimestamp("2026-11-28T00:00:00.001Z"))).toThrow(DatabaseFoundationError);
    expect(() => minutesBetween(toUtcTimestamp("2026-11-28T00:01:00.000Z"), toUtcTimestamp(FIXED_NOW))).toThrow(DatabaseFoundationError);
  });

  test("rejects Date values whose ISO year is outside 0000 through 9999", () => {
    const beforeSupportedRange = new Date("0000-01-01T00:00:00.000Z");
    beforeSupportedRange.setUTCFullYear(-1);
    const afterSupportedRange = new Date("0000-01-01T00:00:00.000Z");
    afterSupportedRange.setUTCFullYear(10_000);

    expect(beforeSupportedRange.toISOString()).toBe("-000001-01-01T00:00:00.000Z");
    expect(afterSupportedRange.toISOString()).toBe("+010000-01-01T00:00:00.000Z");
    expect(() => toUtcTimestamp(beforeSupportedRange)).toThrow(DatabaseFoundationError);
    expect(() => toUtcTimestamp(afterSupportedRange)).toThrow(DatabaseFoundationError);
    expect(formatUtcTimestamp(toUtcTimestamp(new Date("0000-01-01T00:00:00.000Z")))).toBe("0000-01-01T00:00:00.000Z");
    expect(formatUtcTimestamp(toUtcTimestamp(new Date("9999-12-31T23:59:59.999Z")))).toBe("9999-12-31T23:59:59.999Z");
  });
});

describe("transaction-bound unit of work", () => {
  test("commits aggregate, audit and outbox together before the commit marker", async () => {
    const client = new MemoryPgClient();
    const logs: string[] = [];
    const logger: DatabaseLogger = { info: (message) => logs.push(message) };
    const foundation = foundationFor(client, { logger });
    const message = await foundation.withTransaction(async (unitOfWork) => {
      await insertProject(unitOfWork);
      await unitOfWork.query(
        "INSERT INTO audit_events (id, tenant_id, event_type, payload, created_at) VALUES ($1, $2, $3, $4::jsonb, $5)",
        ["audit-1", "tenant-1", "project.created", JSON.stringify({ projectId: "project-1" }), FIXED_NOW],
      );
      return unitOfWork.outbox.enqueue({
        tenantId: "tenant-1",
        dedupeKey: "project-1:created",
        eventType: "project.created",
        payload: { projectId: "project-1" },
      });
    });

    expect(client.tables.projects).toHaveLength(1);
    expect(client.tables.audit_events).toHaveLength(1);
    expect(client.tables.outbox_messages).toHaveLength(1);
    expect(message.id).toBe("generated-2");
    expect(client.events).toEqual(["CONNECT", "BEGIN", "COMMIT", "CLOSE"]);
    expect(logs).toEqual([`${DATABASE_FOUNDATION_LOG_MARKERS.commit} Transaction committed.`]);
  });

  test("rolls back operation failure, closes, and preserves the domain error", async () => {
    const client = new MemoryPgClient();
    const logs: string[] = [];
    const foundation = foundationFor(client, { logger: { info: (message) => logs.push(message) } });
    const domainError = new DatabaseFoundationError(
      "DATABASEFOUNDATION_POLICY_VIOLATION",
      "Domain rejected the transition.",
    );

    await expect(foundation.withTransaction(async (unitOfWork) => {
      await insertProject(unitOfWork);
      throw domainError;
    })).rejects.toBe(domainError);

    expect(client.tables.projects).toHaveLength(0);
    expect(client.events).toEqual(["CONNECT", "BEGIN", "ROLLBACK", "CLOSE"]);
    expect(logs.some((entry) => entry.includes("BLOCK_COMMIT"))).toBe(false);
    expect(logs.some((entry) => entry.includes("BLOCK_ROLLBACK"))).toBe(true);
  });

  test("rolls back commit failure, closes, and returns a typed transaction error", async () => {
    const client = new MemoryPgClient();
    client.commitError = new Error("commit failed");
    const foundation = foundationFor(client);

    await expect(foundation.withTransaction(async (unitOfWork) => {
      await insertProject(unitOfWork);
      return "not committed";
    })).rejects.toMatchObject({ name: "TransactionFailedError", code: "TRANSACTION_FAILED" });

    expect(client.tables.projects).toHaveLength(0);
    expect(client.events).toEqual(["CONNECT", "BEGIN", "COMMIT", "ROLLBACK", "CLOSE"]);
  });

  test("returns the committed result and emits a fixed warning when close fails after commit", async () => {
    const client = new MemoryPgClient();
    const closeSecret = "close failure must not be logged";
    client.closeError = new Error(closeSecret);
    const logs: { readonly level: string; readonly message: string }[] = [];
    const foundation = foundationFor(client, {
      logger: {
        info: (message) => logs.push({ level: "info", message }),
        warn: (message) => logs.push({ level: "warn", message }),
      },
    });

    const value = await foundation.withTransaction(async (unitOfWork) => {
      await insertProject(unitOfWork);
      return "committed";
    });

    expect(value).toBe("committed");
    expect(client.tables.projects).toHaveLength(1);
    expect(client.events).toEqual(["CONNECT", "BEGIN", "COMMIT", "CLOSE"]);
    expect(logs).toContainEqual({
      level: "warn",
      message: `${DATABASE_FOUNDATION_LOG_MARKERS.closeFailure} Transaction committed; the PostgreSQL connection could not be closed.`,
    });
    expect(JSON.stringify(logs)).not.toContain(closeSecret);
  });

  test("forces a query failure after aggregate, audit and outbox writes and rolls back all of them", async () => {
    const client = new MemoryPgClient();
    const queryFailure = new Error("forced failure after outbox");
    client.failQuerySubstring = "FORCE_FAILURE_AFTER_OUTBOX";
    client.queryError = queryFailure;
    const logs: string[] = [];
    const foundation = foundationFor(client, { logger: { info: (message) => logs.push(message) } });

    await expect(foundation.withTransaction(async (unitOfWork) => {
      await insertProject(unitOfWork);
      await unitOfWork.query(
        "INSERT INTO audit_events (id, tenant_id, event_type, payload, created_at) VALUES ($1, $2, $3, $4::jsonb, $5)",
        ["audit-1", "tenant-1", "project.created", JSON.stringify({ projectId: "project-1" }), FIXED_NOW],
      );
      await unitOfWork.outbox.enqueue({
        tenantId: "tenant-1",
        dedupeKey: "project-1:created",
        eventType: "project.created",
        payload: { projectId: "project-1" },
      });
      await unitOfWork.query("FORCE_FAILURE_AFTER_OUTBOX");
    })).rejects.toBe(queryFailure);

    expect(client.tables.projects).toHaveLength(0);
    expect(client.tables.audit_events).toHaveLength(0);
    expect(client.tables.outbox_messages).toHaveLength(0);
    expect(client.events).toEqual(["CONNECT", "BEGIN", "ROLLBACK", "CLOSE"]);
    expect(logs.some((entry) => entry.includes("BLOCK_COMMIT"))).toBe(false);
  });

  test("closes after begin failure and rejects nested independent transactions", async () => {
    const beginClient = new MemoryPgClient();
    beginClient.beginError = new Error("begin failed");
    await expect(foundationFor(beginClient).withTransaction(async () => "unreachable")).rejects.toBeInstanceOf(TransactionFailedError);
    expect(beginClient.events).toEqual(["CONNECT", "BEGIN", "CLOSE"]);

    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    await foundation.withTransaction(async (unitOfWork) => {
      await expect(foundation.withTransaction(async () => "nested")).rejects.toMatchObject({
        code: "DATABASEFOUNDATION_POLICY_VIOLATION",
      });
      await insertProject(unitOfWork);
    });
    expect(client.events.filter((event) => event === "BEGIN")).toHaveLength(1);
    expect(client.tables.projects).toHaveLength(1);
  });

  test("rejects outbox use after its unit of work is no longer active", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    let captured: UnitOfWork | undefined;
    await foundation.withTransaction(async (unitOfWork) => {
      captured = unitOfWork;
    });
    expect(captured).toBeDefined();
    await expect(captured?.outbox.enqueue({
      tenantId: "tenant-1",
      dedupeKey: "late",
      eventType: "late",
      payload: {},
    })).rejects.toMatchObject({ code: "DATABASEFOUNDATION_POLICY_VIOLATION" });
    expect(client.tables.outbox_messages).toHaveLength(0);
  });

  test("passes AppContext as metadata without applying its business timezone to UTC values", async () => {
    const client = new MemoryPgClient();
    const foundation = createDatabaseFoundation({
      client,
      clock: { now: () => new Date("2026-11-28T03:00:00+03:00") },
      idGenerator: () => "context-id",
    });
    const context = { timezone: "America/New_York" } as AppContext;
    const observed = await foundation.withTransaction(async (unitOfWork) => ({
      context: unitOfWork.context,
      now: await unitOfWork.outbox.enqueue({
        tenantId: "tenant-1",
        dedupeKey: "context",
        eventType: "context.created",
        payload: {},
      }),
    }), context);
    expect(observed.context).toBe(context);
    expect(formatUtcTimestamp(observed.now.createdAt)).toBe(FIXED_NOW);
  });
});

describe("optimistic version updates", () => {
  test("atomically increments version and updated_at while preserving source fields", async () => {
    const client = new MemoryPgClient();
    client.tables.projects?.push(projectRow());
    const foundation = foundationFor(client);
    const updated = await foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      table: "projects",
      tenantId: "tenant-1",
      id: "project-1",
      expectedVersion: 3n,
      values: { name: "Updated", source_ref: "source-ref-2" },
    }));

    expect(updated).toMatchObject({
      id: "project-1",
      tenantId: "tenant-1",
      version: 4n,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: FIXED_NOW,
      sourceUuid: "source-uuid-1",
      sourceRef: "source-ref-2",
      humanNumber: "PRJ-001",
    });
    expect(client.tables.projects?.[0]).toMatchObject({ name: "Updated", version: 4n, updated_at: FIXED_NOW });
  });

  test("enforces column-aware exact decimal, minute, timestamp and date values", async () => {
    const client = new MemoryPgClient();
    client.tables.contracts = [{ ...projectRow(), id: "contract-1", rate: "1.00" }];
    client.tables.ledger_entries = [{ ...projectRow(), id: "ledger-1", amount: "2.00" }];
    client.tables.time_entries = [{ ...projectRow(), id: "time-1", minutes: "15" }];
    client.tables.tasks = [{ ...projectRow(), id: "task-1", estimate_minutes: "30" }];
    client.tables.projects?.push(projectRow());
    const foundation = foundationFor(client);
    const invalidPatches: readonly {
      readonly table: VersionedTable;
      readonly id: string;
      readonly values: Readonly<Record<string, unknown>>;
    }[] = [
      { table: "contracts", id: "contract-1", values: { rate: 1 } },
      { table: "contracts", id: "contract-1", values: { rate: 0.1 } },
      { table: "contracts", id: "contract-1", values: { rate: 1.5 } },
      { table: "contracts", id: "contract-1", values: { rate: 9007199254740992 } },
      { table: "contracts", id: "contract-1", values: { rate: "1.25" } },
      { table: "contracts", id: "contract-1", values: { rate: Number.NaN } },
      { table: "ledger_entries", id: "ledger-1", values: { amount: 2 } },
      { table: "ledger_entries", id: "ledger-1", values: { amount: "2.00" } },
      { table: "time_entries", id: "time-1", values: { minutes: 15 } },
      { table: "time_entries", id: "time-1", values: { minutes: "15" } },
      { table: "time_entries", id: "time-1", values: { minutes: -1n } },
      { table: "time_entries", id: "time-1", values: { minutes: 1.5 } },
      { table: "tasks", id: "task-1", values: { estimate_minutes: 30 } },
      { table: "projects", id: "project-1", values: { starts_at: new Date(FIXED_NOW) } },
      { table: "projects", id: "project-1", values: { starts_at: "2026-11-28T03:00:00+03:00" } },
      { table: "projects", id: "project-1", values: { starts_at: "2026-11-28T00:00:00Z" } },
      { table: "time_entries", id: "time-1", values: { work_date: "2026-02-30" } },
      { table: "time_entries", id: "time-1", values: { work_date: FIXED_NOW } },
      { table: "ledger_entries", id: "ledger-1", values: { posting_date: "2026-11-28T00:00:00.000Z" } },
    ];

    for (const patch of invalidPatches) {
      await expect(foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
        table: patch.table,
        tenantId: "tenant-1",
        id: patch.id,
        expectedVersion: 3n,
        values: patch.values,
      }))).rejects.toMatchObject({ code: "DATABASEFOUNDATION_INVALID_INPUT" });
    }
    await expect(foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      table: "projects",
      tenantId: "tenant-1",
      id: "project-1",
      expectedVersion: 3 as unknown as bigint,
      values: { name: "Invalid version type" },
    }))).rejects.toMatchObject({ code: "DATABASEFOUNDATION_INVALID_INPUT", field: "expectedVersion" });

    await foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      table: "contracts",
      tenantId: "tenant-1",
      id: "contract-1",
      expectedVersion: 3n,
      values: {
        rate: parseDecimal("9007199254740993.125"),
        starts_at: toUtcTimestamp(new Date("2026-11-28T03:00:00+03:00")),
        description: "arbitrary text remains flexible",
      },
    }));
    await foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      table: "ledger_entries",
      tenantId: "tenant-1",
      id: "ledger-1",
      expectedVersion: 3n,
      values: { amount: decimalFromParts(9007199254740993125n, 3), posting_date: "2026-11-28" },
    }));
    await foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      table: "time_entries",
      tenantId: "tenant-1",
      id: "time-1",
      expectedVersion: 3n,
      values: { minutes: parseMinutes(15), work_date: "2026-11-28" },
    }));
    await foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      table: "tasks",
      tenantId: "tenant-1",
      id: "task-1",
      expectedVersion: 3n,
      values: { estimate_minutes: parseMinutes("30"), title: "1.25 is valid text" },
    }));

    expect(client.tables.contracts?.[0]).toMatchObject({
      rate: "9007199254740993.125",
      starts_at: FIXED_NOW,
      description: "arbitrary text remains flexible",
    });
    expect(client.tables.ledger_entries?.[0]).toMatchObject({ amount: "9007199254740993.125", posting_date: "2026-11-28" });
    expect(client.tables.time_entries?.[0]).toMatchObject({ minutes: "15", work_date: "2026-11-28" });
    expect(client.tables.tasks?.[0]).toMatchObject({ estimate_minutes: "30", title: "1.25 is valid text" });
  });

  test("detects a typed conflict when two updates interleave at the same version", async () => {
    const client = new MemoryPgClient();
    client.tables.projects?.push(projectRow());
    const foundation = foundationFor(client);
    let releaseGate!: () => void;
    const wait = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    client.queryGate = { substring: "UPDATE projects", entered: markEntered, wait };
    const input = {
      table: "projects",
      tenantId: "tenant-1",
      id: "project-1",
      expectedVersion: 3n,
    } as const;

    const first = foundation.withTransaction((unitOfWork) => updateVersioned(unitOfWork, {
      ...input,
      values: { name: "First writer" },
    }));
    const firstOutcome = first.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    await entered;
    const second = foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      ...input,
      values: { name: "Second writer" },
    }));
    const secondOutcome = second.then(
      (value) => ({ status: "fulfilled" as const, value }),
      (error: unknown) => ({ status: "rejected" as const, error }),
    );
    const secondResult = await secondOutcome;
    releaseGate();
    const firstResult = await firstOutcome;

    expect(firstResult.status).toBe("rejected");
    if (firstResult.status === "rejected") {
      expect(firstResult.error).toBeInstanceOf(OptimisticVersionConflictError);
    }
    expect(secondResult.status).toBe("fulfilled");
    if (secondResult.status === "fulfilled") {
      expect(secondResult.value.version).toBe(4n);
    }
    expect(client.tables.projects?.[0]).toMatchObject({ name: "Second writer", version: 4n });
    expect(client.events.filter((event) => event === "COMMIT")).toHaveLength(1);
    expect(client.events.filter((event) => event === "ROLLBACK")).toHaveLength(1);
  });

  test("rejects unknown tables, unknown columns and identity/tenant/version/audit patches", async () => {
    const client = new MemoryPgClient();
    client.tables.projects?.push(projectRow());
    const foundation = foundationFor(client);
    for (const column of ["id", "tenant_id", "version", "created_at", "updated_at", "created_by", "audit_id"]) {
      await expect(foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
        table: "projects",
        tenantId: "tenant-1",
        id: "project-1",
        expectedVersion: 3n,
        values: { [column]: "forbidden" },
      }))).rejects.toMatchObject({ code: "DATABASEFOUNDATION_INVALID_INPUT" });
    }
    await expect(foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      table: "projects; DROP TABLE projects" as VersionedTable,
      tenantId: "tenant-1",
      id: "project-1",
      expectedVersion: 3n,
      values: { name: "bad" },
    }))).rejects.toMatchObject({ code: "DATABASEFOUNDATION_INVALID_INPUT" });
    await expect(foundation.withTransaction((unitOfWork) => unitOfWork.updateVersioned({
      table: "projects",
      tenantId: "tenant-1",
      id: "project-1",
      expectedVersion: 3n,
      values: { "name = 'x'; DROP TABLE projects; --": "bad" },
    }))).rejects.toMatchObject({ code: "DATABASEFOUNDATION_INVALID_INPUT" });
    expect(Object.isFrozen(VERSIONED_TABLE_COLUMNS.projects)).toBe(true);
  });
});

describe("outbox idempotency", () => {
  test("returns the existing row for an identical tenant/dedupe envelope", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    const input = {
      tenantId: "tenant-1",
      dedupeKey: "event-1",
      eventType: "amount.recorded",
      payload: {
        amount: parseDecimal("9007199254740993.125"),
        minutes: parseMinutes(15),
        at: toUtcTimestamp(FIXED_NOW),
      },
    } as const;
    const [first, second] = await foundation.withTransaction(async (unitOfWork) => [
      await unitOfWork.outbox.enqueue(input),
      await unitOfWork.outbox.enqueue(input),
    ]);
    expect(second).toEqual(first);
    expect(client.tables.outbox_messages).toHaveLength(1);
    expect(client.tables.outbox_messages?.[0]?.payload).toEqual({
      amount: "9007199254740993.125",
      minutes: "15",
      at: FIXED_NOW,
    });
  });

  test("preserves an own __proto__ JSON key without mutating prototypes or envelope equality", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    const payload = JSON.parse('{"__proto__":{"polluted":true},"amount":"1.00"}') as Record<string, unknown>;
    const first = await foundation.withTransaction((unitOfWork) => unitOfWork.outbox.enqueue({
      tenantId: "tenant-1",
      dedupeKey: "proto-event",
      eventType: "amount.recorded",
      payload,
    }));

    expect(Object.hasOwn(first.payload, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(first.payload)).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(client.tables.outbox_messages?.[0]?.payload as object, "__proto__")).toBe(true);

    await expect(foundation.withTransaction((unitOfWork) => unitOfWork.outbox.enqueue({
      tenantId: "tenant-1",
      dedupeKey: "proto-event",
      eventType: "amount.recorded",
      payload: { amount: "1.00" },
    }))).rejects.toBeInstanceOf(OutboxConflictError);
    expect(client.tables.outbox_messages).toHaveLength(1);
  });

  test("conflicts and rolls back when the same dedupe key carries a changed envelope", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    await foundation.withTransaction((unitOfWork) => unitOfWork.outbox.enqueue({
      tenantId: "tenant-1",
      dedupeKey: "event-1",
      eventType: "amount.recorded",
      payload: { amount: parseDecimal("1.00") },
    }));
    await expect(foundation.withTransaction((unitOfWork) => unitOfWork.outbox.enqueue({
      tenantId: "tenant-1",
      dedupeKey: "event-1",
      eventType: "amount.recorded",
      payload: { amount: parseDecimal("2.00") },
    }))).rejects.toBeInstanceOf(OutboxConflictError);
    expect(client.tables.outbox_messages).toHaveLength(1);
    expect(client.tables.outbox_messages?.[0]?.payload).toEqual({ amount: "1.00" });
  });
});

describe("forward-only migration runner", () => {
  test("applies ordered migrations, records ledger status, then skips matching checksums", async () => {
    const client = new MemoryPgClient();
    const logs: { readonly message: string; readonly events: readonly string[] }[] = [];
    const foundation = foundationFor(client, {
      logger: {
        info: (message) => logs.push({ message, events: [...client.events] }),
      },
    });
    const migrations: readonly Migration[] = Object.freeze([
      defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text PRIMARY KEY)" }),
      defineMigration({ id: "002", sql: ["ALTER TABLE widgets ADD COLUMN name text", "CREATE INDEX widgets_name_idx ON widgets (name)"] }),
    ]);
    expect(Object.isFrozen(migrations[0])).toBe(true);
    expect(Object.isFrozen(migrations[1]?.sql)).toBe(true);

    const runner = foundation.createMigrationRunner(migrations);
    const applied = await runner.run();
    expect(applied.map((entry) => entry.status)).toEqual(["applied", "applied"]);
    expect(client.tables.database_migrations).toHaveLength(2);
    expect(client.tables.database_migrations?.map((row) => row.id)).toEqual(["001", "002"]);
    expect(client.tables.database_migrations?.[0]?.checksum).toBe(calculateMigrationChecksum(migrations[0]?.sql ?? ""));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.message).toBe(`${DATABASE_FOUNDATION_LOG_MARKERS.migrate} Migration batch committed.`);
    expect(logs[0]?.events).toEqual([
      "CONNECT",
      "BEGIN",
      "ADVISORY_LOCK_ACQUIRED",
      "COMMIT",
      "ADVISORY_LOCK_RELEASED",
    ]);
    expect(client.events.at(-1)).toBe("CLOSE");

    const skipped = await runner.run();
    expect(skipped.map((entry) => entry.status)).toEqual(["skipped", "skipped"]);
    expect(client.tables.database_migrations).toHaveLength(2);
  });

  test("returns committed migration results and warns when close fails after commit", async () => {
    const client = new MemoryPgClient();
    const closeSecret = "migration close failure must not be logged";
    client.closeError = new Error(closeSecret);
    const logs: { readonly level: string; readonly message: string }[] = [];
    const foundation = foundationFor(client, {
      logger: {
        info: (message) => logs.push({ level: "info", message }),
        warn: (message) => logs.push({ level: "warn", message }),
      },
    });
    const runner = foundation.migrationRunner([
      defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text PRIMARY KEY)" }),
    ]);

    const results = await runner.run();

    expect(results.map((entry) => entry.status)).toEqual(["applied"]);
    expect(client.tables.database_migrations).toHaveLength(1);
    expect(client.events).not.toContain("ROLLBACK");
    expect(logs).toContainEqual({
      level: "warn",
      message: `${DATABASE_FOUNDATION_LOG_MARKERS.migrationCloseFailure} Migration batch committed; the PostgreSQL connection could not be closed.`,
    });
    expect(JSON.stringify(logs)).not.toContain(closeSecret);
  });

  test("serializes concurrent runners through advisory lock acquisition and release", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    const migrations = [
      defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text PRIMARY KEY)" }),
    ];
    let releaseGate!: () => void;
    const wait = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    client.queryGate = {
      substring: "SELECT id, checksum, applied_at FROM database_migrations",
      entered: markEntered,
      wait,
    };

    const first = foundation.migrationRunner(migrations).run();
    await entered;
    let markSecondLockRequest!: () => void;
    const secondLockRequested = new Promise<void>((resolve) => {
      markSecondLockRequest = resolve;
    });
    client.onAdvisoryLockRequest = markSecondLockRequest;
    const second = foundation.migrationRunner(migrations).run();
    const settled = Promise.allSettled([first, second]);
    try {
      await secondLockRequested;
      expect(client.events.filter((event) => event === "ADVISORY_LOCK_ACQUIRED")).toHaveLength(1);
      expect(client.events).not.toContain("COMMIT");
      expect(client.tables.database_migrations).toHaveLength(0);
    } finally {
      releaseGate();
    }
    const outcomes = await settled;
    const firstOutcome = outcomes[0];
    const secondOutcome = outcomes[1];
    expect(firstOutcome?.status).toBe("fulfilled");
    expect(secondOutcome?.status).toBe("fulfilled");
    if (firstOutcome?.status !== "fulfilled" || secondOutcome?.status !== "fulfilled") {
      throw new Error("A serialized migration runner failed.");
    }

    expect(firstOutcome.value.map((entry) => entry.status)).toEqual(["applied"]);
    expect(secondOutcome.value.map((entry) => entry.status)).toEqual(["skipped"]);
    expect(client.tables.database_migrations).toHaveLength(1);
    expect(client.events.filter((event) => event.startsWith("ADVISORY_LOCK_"))).toEqual([
      "ADVISORY_LOCK_ACQUIRED",
      "ADVISORY_LOCK_RELEASED",
      "ADVISORY_LOCK_ACQUIRED",
      "ADVISORY_LOCK_RELEASED",
    ]);
    const firstAcquire = client.events.indexOf("ADVISORY_LOCK_ACQUIRED");
    const firstCommit = client.events.indexOf("COMMIT");
    const firstRelease = client.events.indexOf("ADVISORY_LOCK_RELEASED");
    const secondAcquire = client.events.indexOf("ADVISORY_LOCK_ACQUIRED", firstAcquire + 1);
    expect(firstAcquire).toBeLessThan(firstCommit);
    expect(firstCommit).toBeLessThan(firstRelease);
    expect(firstRelease).toBeLessThan(secondAcquire);
  });

  test("rejects applied ledger ids absent from the supplied complete plan", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    const known = defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text PRIMARY KEY)" });
    client.tables.database_migrations = [{
      id: "099",
      checksum: calculateMigrationChecksum("CREATE TABLE legacy_widgets (id text PRIMARY KEY)"),
      applied_at: FIXED_NOW,
    }];
    const before = structuredClone(client.tables.database_migrations);

    await expect(foundation.migrationRunner([known]).run()).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      migrationId: "099",
    });
    expect(client.tables.database_migrations).toEqual(before);
    expect(client.events).toContain("ROLLBACK");
    expect(client.events).not.toContain("COMMIT");
  });

  test("rejects inserting an earlier migration after a later applied id", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    const earlier = defineMigration({ id: "001", sql: "CREATE TABLE earlier_widgets (id text PRIMARY KEY)" });
    const later = defineMigration({ id: "002", sql: "CREATE TABLE widgets (id text PRIMARY KEY)" });
    client.tables.database_migrations = [{
      id: later.id,
      checksum: later.checksum,
      applied_at: FIXED_NOW,
    }];
    client.failQuerySubstring = "CREATE TABLE earlier_widgets";
    const before = structuredClone(client.tables.database_migrations);

    await expect(foundation.migrationRunner([earlier, later]).run()).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      migrationId: "002",
    });
    expect(client.tables.database_migrations).toEqual(before);
    expect(client.events).not.toContain("COMMIT");
  });

  test("rejects an applied non-prefix plan before applying an earlier gap", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    const first = defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text PRIMARY KEY)" });
    const middle = defineMigration({ id: "002", sql: "CREATE TABLE middle_widgets (id text PRIMARY KEY)" });
    const last = defineMigration({ id: "003", sql: "ALTER TABLE widgets ADD COLUMN name text" });
    client.tables.database_migrations = [
      { id: first.id, checksum: first.checksum, applied_at: FIXED_NOW },
      { id: last.id, checksum: last.checksum, applied_at: FIXED_NOW },
    ];
    client.failQuerySubstring = "CREATE TABLE middle_widgets";
    const before = structuredClone(client.tables.database_migrations);

    await expect(foundation.migrationRunner([first, middle, last]).run()).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      migrationId: "003",
    });
    expect(client.tables.database_migrations).toEqual(before);
    expect(client.events).not.toContain("COMMIT");
  });

  test("verifies a supplied migration checksum against the ordered SQL", async () => {
    const sql = ["CREATE TABLE widgets (id text PRIMARY KEY)", "CREATE INDEX widgets_id_idx ON widgets (id)"];
    const checksum = calculateMigrationChecksum(sql);
    expect(defineMigration({ id: "001", sql, checksum }).checksum).toBe(checksum);
    expect(() => defineMigration({
      id: "001",
      sql,
      checksum: calculateMigrationChecksum("CREATE TABLE different_widgets (id text PRIMARY KEY)"),
    })).toThrow(DatabaseFoundationError);
  });

  test("fails on checksum drift without changing the ledger", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    await foundation.migrationRunner([
      defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text PRIMARY KEY)" }),
    ]).run();
    const before = structuredClone(client.tables.database_migrations);

    await expect(foundation.migrationRunner([
      defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text PRIMARY KEY, name text)" }),
    ]).run()).rejects.toMatchObject({ name: "MigrationFailedError", code: "MIGRATION_FAILED", migrationId: "001" });
    expect(client.tables.database_migrations).toEqual(before);
    expect(client.events).toContain("ROLLBACK");
    expect(client.events.at(-1)).toBe("CLOSE");
  });

  test("rolls back SQL and ledger markers when a later migration fails", async () => {
    const client = new MemoryPgClient();
    client.failQuerySubstring = "FAIL_MIGRATION";
    client.queryError = new Error("injected migration failure");
    const foundation = foundationFor(client);
    const runner = foundation.migrationRunner([
      defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text PRIMARY KEY)" }),
      defineMigration({ id: "002", sql: "FAIL_MIGRATION" }),
    ]);

    await expect(runner.run()).rejects.toMatchObject({ code: "MIGRATION_FAILED", migrationId: "002" });
    expect(client.tables.database_migrations).toHaveLength(0);
    expect(client.events).toContain("ROLLBACK");
    expect(client.events.at(-1)).toBe("CLOSE");
  });

  test("rejects duplicate ids and mutable/down migration definitions", async () => {
    const client = new MemoryPgClient();
    const foundation = foundationFor(client);
    const migration = defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text)" });
    expect(() => foundation.migrationRunner([migration, migration])).toThrow(DatabaseFoundationError);
    expect(() => defineMigration({ id: "001", sql: "CREATE TABLE widgets (id text)", checksum: "not-a-checksum" })).toThrow(DatabaseFoundationError);
    expect(Object.isFrozen(migration)).toBe(true);
    expect(Object.isFrozen(migration.sql)).toBe(true);
  });
});

describe("secret-free observability", () => {
  test("never logs SQL parameters, credentials, payloads or raw errors", async () => {
    const secret = "password=do-not-log-this";
    const client = new MemoryPgClient();
    client.failQuerySubstring = "INSERT INTO audit_events";
    client.queryError = new Error(secret);
    const logs: string[] = [];
    const foundation = foundationFor(client, {
      logger: {
        info: (message) => logs.push(message),
        warn: (message) => logs.push(message),
        error: (message) => logs.push(message),
      },
    });

    await expect(foundation.withTransaction(async (unitOfWork) => {
      await unitOfWork.query("INSERT INTO audit_events (payload) VALUES ($1)", [secret]);
      await unitOfWork.outbox.enqueue({
        tenantId: "tenant-1",
        dedupeKey: "secret-event",
        eventType: "secret.event",
        payload: { credential: secret },
      });
    })).rejects.toThrow(secret);

    expect(logs.length).toBeGreaterThan(0);
    expect(JSON.stringify(logs)).not.toContain(secret);
    expect(JSON.stringify(logs)).not.toContain("INSERT INTO");
    expect(JSON.stringify(logs)).not.toContain("credential");
    expect(logs.every((entry) => entry.startsWith("[DatabaseFoundation]"))).toBe(true);
  });

  test("migration failures also produce only fixed secret-free markers", async () => {
    const secret = "postgresql://user:secret@localhost/db";
    const client = new MemoryPgClient();
    client.failQuerySubstring = "FAIL_MIGRATION";
    client.queryError = new Error(secret);
    const logs: string[] = [];
    const foundation = foundationFor(client, {
      logger: {
        info: (message) => logs.push(message),
        error: (message) => logs.push(message),
      },
    });
    await expect(foundation.migrationRunner([
      defineMigration({ id: "001", sql: "FAIL_MIGRATION" }),
    ]).run()).rejects.toBeInstanceOf(MigrationFailedError);
    expect(JSON.stringify(logs)).not.toContain(secret);
    expect(logs).toEqual([]);
  });
});
