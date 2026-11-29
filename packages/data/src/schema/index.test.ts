// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify the M-060 schema registry, convention validator, migration plan, canonical seeds and log hygiene without a live database.
// SCOPE: Registry completeness, typed convention failures, immutable prefix-ordered checksummed migrations, seed parity,
//        FK integrity, SQL safety, metadata scales, RLS coverage and marker-only logging.
// DEPENDS: bun:test, drizzle-orm pg-core, M-002 checksum helper, schema index and the existing module constants.
// LINKS: docs/verification/V-M-060.xml
// END_MODULE_CONTRACT

import { describe, expect, it } from "bun:test";
import { bigint, boolean, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { getTableConfig } from "drizzle-orm/pg-core";
import { calculateMigrationChecksum } from "../foundation/index";
import {
  CANONICAL_CODE_SETS,
  CANONICAL_ENUM_COUNTS,
  CANONICAL_ENUM_SEEDS,
  DatabaseSchemaError,
  RLS_POLICY_MODEL,
  SCHEMA_EXTENSION_REQUIREMENTS,
  SCHEMA_LOG_MARKERS,
  baseColumnViolationRules,
  buildSchemaMigrations,
  collectSchemaViolationRules,
  createSchemaRegistry,
  listMigrations,
  listTableMetadata,
  resolveTableMetadata,
  validateSchemaAgainstFoundation,
  validateTableConventions,
} from "./index";
import { quoteIdentifier, quoteSchemaObject } from "./identifiers";
import type { SchemaRegistry } from "./index";
import { CANONICAL_ENUM_COUNT, CANONICAL_ENUM_VALUE_COUNT } from "../../../domain/src/reference-data/index";
import { CONTRACT_TYPES } from "../../../domain/src/contracts/index";
import { EMPLOYMENT_STATUSES } from "../../../domain/src/workforce/index";
import { LEAVE_KINDS, LEAVE_REQUEST_STATUSES } from "../../../domain/src/leave/index";
import { TIMESHEET_TYPES, TIMESHEET_STATUSES } from "../../../domain/src/billing/index";
import { NOTIFICATION_KINDS, NOTIFICATION_CHANNELS } from "../../../domain/src/notifications/index";
import { FILE_STORAGE_METHODS, ATTACHED_FILE_TYPES } from "../../../domain/src/files/index";

function evaluateMetadataLength(): number {
  return listTableMetadata().length;
}

function tableNames(registry: SchemaRegistry): readonly string[] {
  return registry.tableList.map((table) => getTableConfig(table).name).sort();
}

function sqlOf(migration: { readonly sql: string | readonly string[] }): string {
  return typeof migration.sql === "string" ? migration.sql : migration.sql.join("\n");
}

/** Migrations that create tables/indexes: every table group, including the late additive 017 group. */
function tableMigrationSql(migrations: readonly { readonly id: string; readonly sql: string | readonly string[] }[]): string {
  return migrations
    .filter(
      (migration) =>
        migration.id !== "014_seed_reference_data" &&
        migration.id !== "015_row_level_security" &&
        migration.id !== "016_search_indexes",
    )
    .map((migration) => sqlOf(migration))
    .join("\n");
}

function captureLogger(): { messages: string[]; logger: { info: (message: string) => void } } {
  const messages: string[] = [];
  return { messages, logger: { info: (message: string) => messages.push(message) } };
}

describe("DatabaseSchema registry", () => {
  const registry = createSchemaRegistry();

  it("covers every persisted aggregate exactly once", () => {
    const expected = [
      // platform
      "tenants",
      "database_migrations",
      "outbox_messages",
      "idempotency_keys",
      "audit_entries",
      "history_entries",
      "job_definitions",
      "job_runs",
      "notifications",
      "report_settings",
      // reference data
      "canonical_enums",
      "canonical_enum_values",
      "canonical_codes",
      "dictionaries",
      "dictionary_nodes",
      "predefined_values",
      "custom_property_definitions",
      "custom_property_values",
      // identity
      "identity_roles",
      "identity_users",
      "identity_user_roles",
      "identity_grants",
      "identity_sessions",
      // workforce
      "departments",
      "positions",
      "employees",
      "employee_departments",
      "employee_notification_preferences",
      // clients
      "counterparties",
      "organizations",
      "organization_contact_information",
      "contacts",
      "client_employees",
      // infrastructure
      "servers",
      "client_systems",
      "system_team_members",
      "databases",
      "server_accounts",
      "services",
      "cloud_accounts",
      "mailboxes",
      // contracts
      "contracts",
      "client_hour_rates",
      "employee_rates",
      "partner_rates",
      "cloud_prices",
      // delivery
      "projects",
      "project_executors",
      "project_systems",
      "project_user_assignments",
      "rfcs",
      "rfc_work_lines",
      "rfc_executors",
      "rfc_payment_registrations",
      "tasks",
      "task_work_lines",
      "task_call_links",
      "task_executors",
      "task_attributes",
      "problem_classes",
      "problems",
      "problem_object_links",
      "releases",
      "release_assignments",
      "release_assignment_history",
      // collaboration
      "comments",
      "notes",
      "reminders",
      "read_receipts",
      // time, attendance and leave
      "work_entries",
      "daily_work_reports",
      "daily_report_lines",
      "work_schedules",
      "work_schedule_days",
      "daily_work_time",
      "daily_attendance",
      "presence_events",
      "production_calendar_days",
      "leave_requests",
      "leave_movements",
      "workload_snapshots",
      "attendance_history_entries",
      "leave_notifications",
      // finance
      "timesheets",
      "timesheet_lines",
      "timesheet_cloud_lines",
      "billing_rate_snapshots",
      "ledger_registers",
      "ledger_movements",
      "ledger_aggregates",
      "payslips",
      "payslip_lines",
      // files and search
      "files",
      "file_revisions",
      "file_extracted_images",
      "search_documents",
    ].sort();

    expect(tableNames(registry)).toEqual(expected);
    expect(registry.tableList.length).toBe(96);
    expect(new Set(tableNames(registry)).size).toBe(96);
  });

  it("groups typed tables by bounded context", () => {
    expect(getTableConfig(registry.contexts.delivery.tasks).name).toBe("tasks");
    expect(getTableConfig(registry.contexts.finance.payslips).name).toBe("payslips");
    expect(getTableConfig(registry.contexts.files.files).name).toBe("files");
    expect(registry.table("timesheets")).toBe(registry.contexts.finance.timesheets);
    expect(() => registry.table("missing_table")).toThrow(DatabaseSchemaError);
  });

  it("has an existing table for every declared foreign key", () => {
    const known = new Set(tableNames(registry));
    for (const table of registry.tableList) {
      const config = getTableConfig(table);
      for (const foreignKey of config.foreignKeys) {
        const target = getTableConfig(foreignKey.reference().foreignTable).name;
        expect(known.has(target)).toBe(true);
      }
    }
  });

  it("exposes exact metadata scales and nullability", () => {
    const amount = resolveTableMetadata("payslips", "amount");
    expect("sqlType" in amount ? amount.sqlType : "").toBe("numeric(15,2)");
    expect("scale" in amount ? amount.scale : undefined).toBe(2);
    expect("precision" in amount ? amount.precision : undefined).toBe(15);

    const minutes = resolveTableMetadata("tasks", "planned_executor_minutes");
    expect("sqlType" in minutes ? minutes.sqlType : "").toBe("bigint");
    expect("minutes" in minutes ? minutes.minutes : false).toBe(true);

    const statusDate = resolveTableMetadata("projects", "status_date");
    expect("sqlType" in statusDate ? statusDate.sqlType : "").toBe("date");
    expect("nullable" in statusDate ? statusDate.nullable : true).toBe(false);

    const dotted = resolveTableMetadata("timesheets.earned");
    expect("sqlType" in dotted ? dotted.sqlType : "").toBe("numeric(15,2)");

    const projects = resolveTableMetadata("projects");
    expect("softDelete" in projects ? projects.softDelete : false).toBe(true);
    expect("foundationManaged" in projects ? projects.foundationManaged : true).toBe(false);
    expect(evaluateMetadataLength()).toBe(96);
  });

  it("counts the registered foreign keys and indexes", () => {
    const metadata = listTableMetadata();
    expect(metadata.reduce((total, table) => total + table.foreignKeys.length, 0)).toBe(153);
    expect(metadata.reduce((total, table) => total + table.indexes.length, 0)).toBe(197);
    const gapTables = new Set(["workload_snapshots", "attendance_history_entries", "leave_notifications"]);
    const gap = metadata.filter((table) => gapTables.has(table.name));
    expect(gap.reduce((total, table) => total + table.foreignKeys.length, 0)).toBe(4);
    // Declared indexes; the DDL planner adds the four FK-lookup indexes on top (11 statements for 017).
    expect(gap.reduce((total, table) => total + table.indexes.length, 0)).toBe(7);
  });

  it("validates the canonical registry without violations", () => {
    const report = validateSchemaAgainstFoundation();
    expect(report.violations).toEqual([]);
    expect(report.tableCount).toBe(96);
    expect(report.migrationCount).toBe(17);
  });
});

describe("DatabaseSchema convention validator", () => {
  const brokenTenant = pgTable("broken_tenant", {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
  });

  const brokenMoney = pgTable(
    "broken_money",
    {
      id: uuid("id").primaryKey().defaultRandom(),
      tenantId: uuid("tenant_id").notNull(),
      version: bigint("version", { mode: "bigint" }).notNull().default(1n),
      createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
      amount: numeric("amount", { precision: 12, scale: 2, mode: "string" }).notNull(),
      durationMinutes: numeric("duration_minutes", { precision: 10, scale: 0, mode: "string" }).notNull(),
      isDeleted: boolean("is_deleted").notNull(),
    },
  );

  it("rejects a table missing tenant, version and timestamps with typed violations", () => {
    const rules = collectSchemaViolationRules([brokenTenant], { broken_tenant: brokenTenant });
    expect(rules).toContain("MISSING_TENANT");
    expect(rules).toContain("MISSING_VERSION");
    expect(rules).toContain("MISSING_TIMESTAMPS");

    let error: unknown;
    try {
      validateTableConventions(brokenTenant);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(DatabaseSchemaError);
    expect((error as DatabaseSchemaError).code).toBe("DATABASESCHEMA_CONVENTION_VIOLATION");
    expect((error as DatabaseSchemaError).table).toBe("broken_tenant");
    expect((error as DatabaseSchemaError).violations.length).toBeGreaterThan(0);
  });

  it("rejects wrong money scale, non-bigint minutes and incomplete soft deletion", () => {
    const rules = collectSchemaViolationRules([brokenMoney], { broken_money: brokenMoney });
    expect(rules).toContain("MONEY_SCALE");
    expect(rules).toContain("MINUTES_TYPE");
    expect(rules).toContain("SOFT_DELETE_INCOMPLETE");
    expect(rules).toContain("MISSING_DEFAULT");
  });

  it("exposes the mandatory convention rule list", () => {
    expect(baseColumnViolationRules()).toContain("MISSING_TENANT");
    expect(baseColumnViolationRules()).toContain("MONEY_SCALE");
  });
});

describe("DatabaseSchema migration plan", () => {
  const migrations = listMigrations();

  it("is prefix ordered, unique and immutable", () => {
    expect(migrations.length).toBe(17);
    const ids = migrations.map((migration) => migration.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(ids);
    expect(Object.isFrozen(migrations)).toBe(true);
    for (const migration of migrations) {
      expect(Object.isFrozen(migration)).toBe(true);
      // M-002 stores statements as an immutable list; M-060 supplies exactly one deterministic string per migration.
      expect(Array.isArray(migration.sql) || typeof migration.sql === "string").toBe(true);
      expect(Array.isArray(migration.sql) ? migration.sql.length : 1).toBe(1);
      expect(sqlOf(migration).endsWith(";")).toBe(true);
    }
  });

  it("is checksummed and deterministic across builds", () => {
    for (const migration of migrations) {
      expect(migration.checksum).toMatch(/^[a-f0-9]{64}$/);
      expect(migration.checksum).toBe(calculateMigrationChecksum(migration.sql));
    }
    const again = listMigrations();
    expect(again).toBe(migrations);
    expect(again.map((entry) => entry.checksum)).toEqual(migrations.map((entry) => entry.checksum));
  });

  it("creates every normal table once with idempotent guards", () => {
    const sql = migrations.map((migration) => String(migration.sql)).join("\n");
    const created = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (?:public\.)?"?([a-z_]+)"?/g)].map(
      (match) => match[1],
    );
    expect(new Set(created).size).toBe(96);
    expect(created.length).toBe(96);
    for (const statement of sql.split("\n")) {
      if (statement.startsWith("CREATE INDEX") || statement.startsWith("CREATE UNIQUE INDEX")) {
        expect(statement).toContain("IF NOT EXISTS");
      }
      if (statement.startsWith("INSERT INTO")) {
        expect(statement).toContain("ON CONFLICT DO NOTHING");
      }
    }
  });

  it("is forward-only and free of unguarded destructive or secret statements", () => {
    const sql = migrations.map(sqlOf).join("\n");
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).not.toMatch(/ALTER TABLE[^;]*DROP COLUMN/);
    expect(sql).not.toMatch(/postgres:\/\//);
    expect(sql).not.toContain("DATABASE_URL");
    expect(sql).not.toMatch(/password\s*=/i);
    expect(sql).not.toMatch(/sk-[A-Za-z0-9]/);
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS "pg_trgm"');
  });

  it("indexes every foreign-key lookup column", () => {
    const ddl = tableMigrationSql(migrations);
    for (const table of listTableMetadata()) {
      const indexes = [
        ...ddl.matchAll(new RegExp(`ON public\\."${table.name}" \\(([^)]*)\\)`, "g")),
      ].map(
        (match) =>
          match[1]?.split(",").map((column) => column.trim().replaceAll('"', "")) ?? [],
      );
      for (const foreignKey of table.foreignKeys) {
        const leading = foreignKey.columns[0];
        expect(indexes.some((columns) => columns[0] === leading)).toBe(true);
      }
    }
  });

  it("documents the pg_trgm/FTS extension requirement", () => {
    expect(SCHEMA_EXTENSION_REQUIREMENTS.map((entry) => entry.extension)).toEqual(["pg_trgm"]);
    const search = migrations.find((migration) => migration.id === "016_search_indexes");
    expect(search).toBeDefined();
    const sql = search === undefined ? "" : sqlOf(search);
    expect(sql).toContain("to_tsvector('simple'");
    expect(sql).toContain("gin_trgm_ops");
  });

  it("enables forced row-level security with a default-deny tenant policy", () => {
    const rls = migrations.find((migration) => migration.id === "015_row_level_security");
    expect(rls).toBeDefined();
    const sql = rls === undefined ? "" : sqlOf(rls);
    const enabled = [...sql.matchAll(/ALTER TABLE public\."([a-z_]+)" ENABLE ROW LEVEL SECURITY/g)].map(
      (match) => match[1],
    );
    expect(enabled.length).toBe(91);
    for (const name of enabled) {
      expect(sql).toContain(`ALTER TABLE public."${name}" FORCE ROW LEVEL SECURITY`);
      expect(sql).toContain(`CREATE POLICY "${RLS_POLICY_MODEL.tenantPolicy}" ON public."${name}"`);
      expect(sql).toContain(`current_setting('${RLS_POLICY_MODEL.tenantSetting}', true)::uuid`);
    }
    const clientScoped = migrations.length > 0
      ? [...sql.matchAll(new RegExp(`CREATE POLICY "${RLS_POLICY_MODEL.clientPolicy}" ON public\\."([a-z_]+)"`, "g"))].map((m) => m[1])
      : [];
    expect(clientScoped.length).toBeGreaterThan(10);
    expect(clientScoped).toContain("tasks");
    expect(clientScoped).toContain("timesheets");
    expect(clientScoped).toContain("counterparties");
    expect(clientScoped).toContain("search_documents");
    expect(sql).toContain(`"tenant_id" = '00000000-0000-0000-0000-000000000000'::uuid`);
  });

  it("applies migration 017 additively after 016 for the M-075 persistence gaps", () => {
    const ids = migrations.map((migration) => migration.id);
    expect(ids[ids.length - 1]).toBe("017_persistence_gaps");
    expect(ids[ids.length - 2]).toBe("016_search_indexes");
    const frozen = migrations.slice(0, 16).map(sqlOf).join("\n");
    const gap = migrations[16];
    expect(gap).toBeDefined();
    const gapSql = gap === undefined ? "" : sqlOf(gap);
    for (const table of [
      "workload_snapshots",
      "attendance_history_entries",
      "leave_notifications",
    ]) {
      // Forward-only: the frozen 001-016 prefix never mentions the new tables.
      expect(frozen).not.toContain(`public."${table}"`);
      expect(gapSql).toContain(`CREATE TABLE IF NOT EXISTS public."${table}"`);
    }
    // 017 is additive only: no DROP, no extension work and no alteration of an existing table definition.
    expect(gapSql).not.toContain("DROP TABLE");
    expect(gapSql).not.toMatch(/ALTER TABLE[^;]*DROP COLUMN/);
  });

  it("binds the M-075 natural keys with unique indexes", () => {
    const gap = migrations.find((migration) => migration.id === "017_persistence_gaps");
    const sql = gap === undefined ? "" : sqlOf(gap);
    expect(sql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "ux_workload_snapshots_natural_key" ON public."workload_snapshots" ("tenant_id", "employee_id", "period_start", "period_end")',
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "ux_attendance_history_entries_sequence" ON public."attendance_history_entries" ("tenant_id", "record_kind", "record_id", "sequence")',
    );
    expect(sql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "ux_leave_notifications_dedupe_key" ON public."leave_notifications" ("tenant_id", "dedupe_key")',
    );
  });

  it("enables forced tenant row-level security on the M-075 tables in migration 017", () => {
    const gap = migrations.find((migration) => migration.id === "017_persistence_gaps");
    const sql = gap === undefined ? "" : sqlOf(gap);
    const enabled = [...sql.matchAll(/ALTER TABLE public\."([a-z_]+)" ENABLE ROW LEVEL SECURITY/g)].map(
      (match) => match[1],
    );
    expect(enabled).toEqual([
      "workload_snapshots",
      "attendance_history_entries",
      "leave_notifications",
    ]);
    for (const name of enabled) {
      expect(sql).toContain(`ALTER TABLE public."${name}" FORCE ROW LEVEL SECURITY`);
      expect(sql).toContain(`CREATE POLICY "${RLS_POLICY_MODEL.tenantPolicy}" ON public."${name}"`);
      expect(sql).toContain(`current_setting('${RLS_POLICY_MODEL.tenantSetting}', true)::uuid`);
    }
    // Leave and attendance data is employee-scoped, so these tables never receive the client policy.
    expect(sql).not.toContain(`CREATE POLICY "${RLS_POLICY_MODEL.clientPolicy}"`);
  });

  it("keeps the M-075 columns exact, versioned and tenant-scoped", () => {
    const gapTables = new Set([
      "workload_snapshots",
      "attendance_history_entries",
      "leave_notifications",
    ]);
    const tables = listTableMetadata().filter((table) => gapTables.has(table.name));
    expect(tables.map((table) => table.name)).toEqual([
      "workload_snapshots",
      "attendance_history_entries",
      "leave_notifications",
    ]);
    for (const table of tables) {
      const columns = new Map(table.columns.map((column) => [column.name, column]));
      expect(columns.get("tenant_id")?.sqlType).toBe("uuid");
      expect(columns.get("tenant_id")?.nullable).toBe(false);
      expect(columns.get("version")?.sqlType).toBe("bigint");
      expect(columns.get("id")?.primaryKey).toBe(true);
      expect(columns.get("created_at")?.sqlType).toBe("timestamptz");
      expect(columns.get("updated_at")?.sqlType).toBe("timestamptz");
      expect(table.foreignKeys.length).toBeGreaterThan(0);
      expect(table.clientScoped).toBe(false);
    }
    const planned = resolveTableMetadata("workload_snapshots", "planned_minutes");
    expect("sqlType" in planned ? planned.sqlType : "").toBe("bigint");
    expect("minutes" in planned ? planned.minutes : false).toBe(true);
    expect("nullable" in planned ? planned.nullable : true).toBe(false);
    const fact = resolveTableMetadata("workload_snapshots", "fact_minutes");
    expect("nullable" in fact ? fact.nullable : false).toBe(true);
    const workload = resolveTableMetadata("workload_snapshots", "workload");
    expect("sqlType" in workload ? workload.sqlType : "").toBe("text");
    const businessDate = resolveTableMetadata("attendance_history_entries", "business_date");
    expect("sqlType" in businessDate ? businessDate.sqlType : "").toBe("date");
    expect("nullable" in businessDate ? businessDate.nullable : false).toBe(true);
    const occurredAt = resolveTableMetadata("leave_notifications", "occurred_at");
    expect("sqlType" in occurredAt ? occurredAt.sqlType : "").toBe("timestamptz");
    const dedupe = resolveTableMetadata("leave_notifications", "dedupe_key");
    expect("sqlType" in dedupe ? dedupe.sqlType : "").toBe("text");
  });
});

/**
 * PostgreSQL 16 keywords that cannot appear as a bare identifier:
 * pg_get_keywords() category R (reserved) and T (reserved, can be function or type name).
 * The current registry uses two of them as column names: `right` and `group`.
 */
const POSTGRESQL16_QUOTED_IDENTIFIER_KEYWORDS: ReadonlySet<string> = new Set([
  "all", "analyse", "analyze", "and", "any", "array", "as", "asc", "asymmetric",
  "authorization", "binary", "both", "case", "cast", "check", "collate", "collation",
  "column", "concurrently", "constraint", "create", "cross", "current_catalog",
  "current_date", "current_role", "current_schema", "current_time", "current_timestamp",
  "current_user", "default", "deferrable", "desc", "distinct", "do", "else", "end",
  "except", "false", "fetch", "for", "foreign", "freeze", "from", "full", "grant",
  "group", "having", "ilike", "in", "initially", "inner", "intersect", "into", "is",
  "isnull", "join", "lateral", "leading", "left", "like", "limit", "localtime",
  "localtimestamp", "natural", "not", "notnull", "null", "offset", "on", "only", "or",
  "order", "outer", "overlaps", "placing", "primary", "references", "returning", "right",
  "select", "session_user", "similar", "some", "symmetric", "system_user", "table",
  "tablesample", "then", "to", "trailing", "true", "union", "unique", "user", "using",
  "variadic", "verbose", "when", "where", "window", "with",
]);

function createTableBlock(sql: string, tableName: string): string {
  const header = `CREATE TABLE IF NOT EXISTS public."${tableName}" (`;
  const start = sql.indexOf(header);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf("\n)", start);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end);
}

/** Remove string literals so enum/code values cannot be mistaken for identifiers. */
function withoutStringLiterals(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "''");
}

describe("DatabaseSchema identifier quoting", () => {
  const migrations = listMigrations();
  const fullSql = migrations.map(sqlOf).join("\n");
  const schemaDdl = tableMigrationSql(migrations);
  const seedSql = sqlOf(migrations.find((migration) => migration.id === "014_seed_reference_data") ?? migrations[0]!);
  const rlsSql = sqlOf(migrations.find((migration) => migration.id === "015_row_level_security") ?? migrations[0]!);
  const searchSql = sqlOf(migrations.find((migration) => migration.id === "016_search_indexes") ?? migrations[0]!);

  it("quotes identifiers and doubles embedded quotes", () => {
    expect(quoteIdentifier("right")).toBe('"right"');
    expect(quoteIdentifier('odd"name')).toBe('"odd""name"');
    expect(quoteSchemaObject("cloud_accounts")).toBe('public."cloud_accounts"');
    expect(() => quoteIdentifier("")).toThrow(DatabaseSchemaError);
  });

  it("renders the reserved cloud_accounts.right column and CHECK quoted", () => {
    const block = createTableBlock(fullSql, "cloud_accounts");
    expect(block).toContain('  "right" text');
    expect(block).toContain('CONSTRAINT "cloud_accounts_right_enum_ck" CHECK ("right" IN (');
    expect(block).not.toMatch(/\bright\s+text/);
    expect(fullSql).toContain('"right"');
    const metadata = resolveTableMetadata("cloud_accounts", "right");
    expect("name" in metadata ? metadata.name : "").toBe("right");
  });

  it("renders the reserved timesheet_lines.group column and CHECK quoted", () => {
    const block = createTableBlock(fullSql, "timesheet_lines");
    expect(block).toContain('  "group" text NOT NULL');
    expect(block).toContain('CONSTRAINT "timesheet_lines_group_enum_ck" CHECK ("group" IN (');
  });

  it("quotes every metadata identifier across all 94 M-060-owned tables", () => {
    // database_migrations/outbox_messages are rendered by M-002 (outside M-060's write scope)
    // and contain no keyword identifiers; the other 94 tables are generated by ddl.ts.
    const owned = listTableMetadata().filter((table) => !table.foundationManaged);
    expect(owned.length).toBe(94);
    for (const table of owned) {
      const block = createTableBlock(fullSql, table.name);
      const bodyLines = block.split("\n").slice(1);
      const columnNames = bodyLines
        .filter((line) => line.startsWith("  ") && !line.startsWith("  CONSTRAINT "))
        .map((line) => /^  "([^"]+)"/.exec(line)?.[1]);
      expect(columnNames).toEqual(table.columns.map((column) => column.name));
      for (const line of bodyLines) {
        if (line.startsWith("  ")) {
          expect(line).toMatch(/^  (?:CONSTRAINT )?"/);
        }
      }
      expect(block).toContain(`CONSTRAINT "${table.name}_pkey" PRIMARY KEY (`);
      for (const index of table.indexes) {
        expect(fullSql).toContain(`INDEX IF NOT EXISTS "${index.name}" ON public."${table.name}" (`);
      }
      for (const foreignKey of table.foreignKeys) {
        expect(block).toContain(`CONSTRAINT "${foreignKey.name}" FOREIGN KEY (`);
        expect(block).toContain(`REFERENCES public."${foreignKey.targetTable}" (`);
      }
    }
  });

  it("quotes every table index name, table reference and column list", () => {
    const statements = [
      ...schemaDdl.matchAll(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (\S+) ON (\S+) \(([^)]*)\)/g),
    ];
    expect(statements.length).toBe(348);
    for (const statement of statements) {
      const [, name, table, columns] = statement;
      expect(name).toMatch(/^"[^"]+"$/);
      expect(table).toMatch(/^public\."[^"]+"$/);
      for (const column of columns?.split(",") ?? []) {
        expect(column.trim()).toMatch(/^"[^"]+"$/);
      }
    }
  });

  it("quotes RLS policy names, table references and predicate columns", () => {
    expect(rlsSql).toContain('ALTER TABLE public."tasks" ENABLE ROW LEVEL SECURITY');
    expect(rlsSql).toContain('CREATE POLICY "tenant_isolation" ON public."tasks" FOR ALL USING ("tenant_id" = current_setting(');
    expect(rlsSql).toContain('CREATE POLICY "client_scope" ON public."tasks" FOR ALL USING (current_setting(');
    expect(rlsSql).toContain('"client_id" = current_setting(');
    expect(rlsSql).not.toMatch(/ALTER TABLE public\.[a-z_]+ ENABLE/);
    expect(rlsSql).not.toMatch(/POLICY [a-z_]+ ON/);
  });

  it("quotes seed INSERT targets and column lists", () => {
    expect(seedSql).toContain('INSERT INTO public."canonical_enums" ("tenant_id", "name", "label", "source_uuid", "ordinal") VALUES');
    expect(seedSql).toContain('INSERT INTO public."canonical_enum_values" ("tenant_id", "enum_name", "code", "label", "source_uuid", "ordinal") VALUES');
    expect(seedSql).toContain('INSERT INTO public."canonical_codes" ("tenant_id", "code_set", "code", "label", "sort_order") VALUES');
    expect(seedSql).not.toMatch(/INSERT INTO public\.[a-z_]+ \(/);
  });

  it("quotes search-index names, tables and expression columns", () => {
    for (const [indexName, tableName] of [
      ["ix_search_documents_body_fts", "search_documents"],
      ["ix_search_documents_title_trgm", "search_documents"],
      ["ix_files_filename_trgm", "files"],
      ["ix_comments_body_trgm", "comments"],
      ["ix_notes_text_trgm", "notes"],
      ["ix_tasks_name_trgm", "tasks"],
    ] as const) {
      expect(searchSql).toContain(`INDEX IF NOT EXISTS "${indexName}" ON public."${tableName}"`);
    }
    expect(searchSql).toContain('coalesce("title", \'\')');
    expect(searchSql).toContain('coalesce("body", \'\')');
    expect(searchSql).toContain('("filename" gin_trgm_ops)');
    expect(searchSql).toContain('("body_text" gin_trgm_ops)');
    expect(searchSql).toContain('("name" gin_trgm_ops)');
    expect(searchSql).toContain('("text" gin_trgm_ops)');
  });

  it("leaves no reserved keyword identifier bare anywhere in the plan", () => {
    const names = new Set<string>();
    for (const table of listTableMetadata()) {
      names.add(table.name);
      for (const column of table.columns) names.add(column.name);
      for (const index of table.indexes) names.add(index.name);
      for (const foreignKey of table.foreignKeys) names.add(foreignKey.name);
    }
    const collisions = [...names]
      .filter((name) => POSTGRESQL16_QUOTED_IDENTIFIER_KEYWORDS.has(name))
      .sort();
    expect(collisions).toContain("right");
    expect(collisions).toContain("group");
    const codeOnly = withoutStringLiterals(fullSql);
    for (const name of collisions) {
      // Present, but only as a quoted identifier (the constraint name may embed it after an underscore).
      expect(fullSql).toContain(`"${name}"`);
      expect(codeOnly).not.toMatch(new RegExp(`(?<![\\w"])${name}(?![\\w"])`));
    }
  });

  it("keeps the quoted plan deterministic and checksummed", () => {
    const regenerated = buildSchemaMigrations();
    expect(regenerated.map((migration) => migration.id)).toEqual(migrations.map((migration) => migration.id));
    expect(regenerated.map((migration) => migration.checksum)).toEqual(migrations.map((migration) => migration.checksum));
    expect(regenerated.map(sqlOf)).toEqual(migrations.map(sqlOf));
    expect(new Set(migrations.map((migration) => migration.checksum)).size).toBe(17);
    for (const migration of regenerated) {
      expect(migration.checksum).toBe(calculateMigrationChecksum(migration.sql));
    }
    expect(sqlOf(regenerated[0]!)).toContain('CREATE EXTENSION IF NOT EXISTS "pg_trgm"');
  });
});

describe("DatabaseSchema canonical seeds", () => {
  const migrations = listMigrations();
  const seedMigration = migrations.find((migration) => migration.id === "014_seed_reference_data");
  const seedSql = seedMigration === undefined ? "" : sqlOf(seedMigration);

  it("matches the canonical 38-enum/174-value catalogue", () => {
    expect(CANONICAL_ENUM_COUNTS.enums).toBe(CANONICAL_ENUM_COUNT);
    expect(CANONICAL_ENUM_COUNTS.values).toBe(CANONICAL_ENUM_VALUE_COUNT);
    expect(CANONICAL_ENUM_COUNTS.enums).toBe(38);
    expect(CANONICAL_ENUM_COUNTS.values).toBe(174);
    expect(CANONICAL_ENUM_SEEDS.length).toBe(38);
  });

  it("seeds every canonical enum and value row from the module constants", () => {
    for (const entry of CANONICAL_ENUM_SEEDS) {
      expect(seedSql).toContain(`'${entry.name}'`);
      for (const value of entry.values) {
        expect(seedSql).toContain(`'${value.code}'`);
        expect(seedSql).toContain(`'${value.sourceUuid}'`);
      }
    }
  });

  it("keeps every application code set identical to its module constant", () => {
    const expected: Readonly<Record<string, readonly string[]>> = {
      "contract.type": CONTRACT_TYPES,
      "employment.status": EMPLOYMENT_STATUSES,
      "leave.kind": LEAVE_KINDS,
      "leave.request-status": LEAVE_REQUEST_STATUSES,
      "billing.timesheet-type": TIMESHEET_TYPES,
      "billing.timesheet-status": TIMESHEET_STATUSES,
      "notification.kind": NOTIFICATION_KINDS,
      "notification.channel": NOTIFICATION_CHANNELS,
      "file.storage-method": FILE_STORAGE_METHODS,
      "file.attached-type": ATTACHED_FILE_TYPES,
    };
    for (const [codeSet, values] of Object.entries(expected)) {
      const seeded = CANONICAL_CODE_SETS.find((entry) => entry.codeSet === codeSet);
      expect(seeded?.values).toEqual(values);
      for (const value of values) {
        expect(seedSql).toContain(`'${value.replaceAll("'", "''")}'`);
      }
    }
  });

  it("never seeds business data or credentials", () => {
    expect(seedSql).not.toContain("password");
    expect(seedSql).not.toContain("token");
    expect(seedSql).not.toContain("postgres://");
    expect(seedSql).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  });
});

describe("DatabaseSchema logging and optional live database", () => {
  it("emits the required markers without connection strings or data", () => {
    const { messages, logger } = captureLogger();
    createSchemaRegistry({ logger });
    listMigrations({ logger });
    expect(messages.some((message) => message.startsWith(SCHEMA_LOG_MARKERS.validateConventions))).toBe(true);
    expect(messages.some((message) => message.startsWith(SCHEMA_LOG_MARKERS.planMigrations))).toBe(true);
    for (const message of messages) {
      expect(message).not.toContain("postgres://");
      expect(message).not.toContain("DATABASE_URL");
      expect(message).not.toContain("password");
      expect(message).not.toContain("token");
    }
    expect(SCHEMA_LOG_MARKERS.planMigrations).toBe(
      "[DatabaseSchema][MigrationPlanner][BLOCK_PLAN_MIGRATIONS]",
    );
    expect(SCHEMA_LOG_MARKERS.validateConventions).toBe(
      "[DatabaseSchema][SchemaRegistry][BLOCK_VALIDATE_CONVENTIONS]",
    );
  });

  it("skips the live PostgreSQL apply when DATABASE_URL is absent", () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (databaseUrl === undefined || databaseUrl.length === 0) {
      console.log(
        "[DatabaseSchema][MigrationPlanner][BLOCK_PLAN_MIGRATIONS] skipped live PostgreSQL apply: DATABASE_URL is not set",
      );
      return;
    }
    // Live apply/re-run idempotency is verified by the M-061 PostgreSQL integration suite.
    expect(databaseUrl.length).toBeGreaterThan(0);
  });
});
