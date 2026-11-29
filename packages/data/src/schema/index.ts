// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define the PostgreSQL schema, typed Drizzle tables and versioned SQL migrations for every persisted aggregate.
// SCOPE: Data definition only — typed table registry, table metadata, convention validation and a forward-only
//        checksummed migration plan (tables, indexes, canonical seeds, RLS policies, pg_trgm/FTS indexes).
//        No HTTP, repositories, seeding of business data or live database connection lives here.
// DEPENDS: M-001 tooling; M-002 MigrationRunner/defineMigration and column conventions; read-only canonical constants
//          from the existing M-011..M-032/M-040/M-044 domain modules (imported, never re-declared).
// LINKS: docs/modules/M-060.xml; docs/verification/V-M-060.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createSchemaRegistry -> frozen typed tables grouped by bounded context plus flat lookup and metadata
// listMigrations -> immutable prefix-ordered forward SQL plan with SHA-256 checksums (M-002 Migration)
// resolveTableMetadata -> table/column metadata with exact precision, scale, nullability and FK target
// validateSchemaAgainstFoundation -> typed proof that every table obeys tenant/version/audit/scale conventions
// SCHEMA_LOG_MARKERS -> fixed markers [DatabaseSchema][MigrationPlanner][BLOCK_PLAN_MIGRATIONS],
//                       [DatabaseSchema][SchemaRegistry][BLOCK_VALIDATE_CONVENTIONS]
// RLS_POLICY_MODEL / SCHEMA_EXTENSION_REQUIREMENTS -> documented policy and extension decisions
// LATE_TABLE_GROUPS / listTableGroups -> additive post-016 table group rendered as migration 017 (M-075)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add normalized Drizzle tables for every persisted bounded context (identity, directories, delivery, finance,
//   collaboration, files and platform), with tenant/version/audit conventions and soft deletion where required.
// - Model money as numeric(15,2), minutes as bigint, periods as UTC timestamptz, statuses as text checks seeded
//   from the existing module constants, and canonical enum/code tables seeded from M-014.
// - Add a deterministic forward-only migration plan in dependency order with idempotent guards, FK lookup,
//   tenant scoping and history-ordering indexes, pg_trgm/FTS indexes and row-level security policies.
// - Add typed errors and a convention validator (tenant, uuid id, bigint version, timestamptz audit, exact scale,
//   minute bigint, date-only date, soft-delete completeness, FK targets, duplicate tables/columns).
// - Add resolveTableMetadata for repository adapters and keep all logs marker-only (no connection strings or data).
// - M-075: migration 017 adds workload_snapshots, attendance_history_entries and leave_notifications as an additive
//   late table group with their own indexes and forced tenant RLS; migrations 001-016 and their checksums stay frozen.
// - Quote every rendered PostgreSQL identifier (tables, columns, constraints, indexes, policies, seed columns and
//   search-index expressions) with SQL-standard escaping so reserved words such as right/group cannot break DDL.
// END_CHANGE_SUMMARY

import type { PgTable } from "drizzle-orm/pg-core";
import { getTableConfig } from "drizzle-orm/pg-core";
import type { DatabaseLogger, Migration } from "../foundation/index";
import { collectTableViolations, listEnumChecks } from "./conventions";
import {
  FOUNDATION_MANAGED_TABLES,
  LATE_TABLE_GROUPS,
  MIGRATION_GROUPS,
  SCHEMA_CONTEXTS,
  listTableGroups,
  type SchemaContextName,
} from "./contexts";
import {
  buildSchemaMigrations,
  listTableMetadata,
  resolveTableMetadata,
  tableMetadata,
  type ColumnMetadata,
  type TableMetadata,
} from "./ddl";
import { DatabaseSchemaError, type SchemaViolation } from "./errors";

export const SCHEMA_LOG_MARKERS = Object.freeze({
  planMigrations: "[DatabaseSchema][MigrationPlanner][BLOCK_PLAN_MIGRATIONS]",
  validateConventions: "[DatabaseSchema][SchemaRegistry][BLOCK_VALIDATE_CONVENTIONS]",
});

export const CONVENTION_RULES = Object.freeze([
  "tenant_id uuid NOT NULL on every aggregate table",
  "id uuid PRIMARY KEY DEFAULT gen_random_uuid()",
  "version bigint NOT NULL DEFAULT 1",
  "created_at/updated_at timestamptz NOT NULL DEFAULT now()",
  "money numeric(15,2), coefficients numeric(9,4), day quantities numeric(7,2)",
  "durations bigint whole minutes",
  "instants *_at timestamptz, date-only *_date date",
  "is_deleted/deleted_at/deleted_by together or not at all",
  "every declared FK target exists in an earlier migration group",
] as const);

export interface SchemaRegistry {
  readonly contexts: typeof SCHEMA_CONTEXTS;
  readonly tables: Readonly<Record<string, PgTable>>;
  readonly tableList: readonly PgTable[];
  readonly metadata: readonly TableMetadata[];
  table(name: string): PgTable;
}

export interface SchemaValidationReport {
  readonly tableCount: number;
  readonly migrationCount: number;
  readonly tables: readonly TableMetadata[];
  readonly violations: readonly SchemaViolation[];
}

export interface SchemaOptions {
  readonly logger?: DatabaseLogger;
}

function logMarker(logger: DatabaseLogger | undefined, marker: string, message: string): void {
  try {
    logger?.info(`${marker} ${message}`);
  } catch {
    // Logging must never change schema behaviour.
  }
}

const SILENT_LOGGER: DatabaseLogger = Object.freeze({ info: () => undefined });

function buildTableMap(): Readonly<Record<string, PgTable>> {
  const tables: Record<string, PgTable> = {};
  for (const group of listTableGroups()) {
    for (const table of group.tables) {
      const name = getTableConfig(table).name;
      if (Object.hasOwn(tables, name)) {
        throw new DatabaseSchemaError(
          "DATABASESCHEMA_DUPLICATE_TABLE",
          "The schema registry defines the same table name twice.",
          { table: name },
        );
      }
      tables[name] = table;
    }
  }
  for (const table of FOUNDATION_MANAGED_TABLES) {
    const name = getTableConfig(table).name;
    if (Object.hasOwn(tables, name)) {
      continue;
    }
    tables[name] = table;
  }
  return Object.freeze(tables);
}


function collectSchemaViolations(
  tableList: readonly PgTable[],
  tableMap: Readonly<Record<string, PgTable>>,
): readonly SchemaViolation[] {
  const violations: SchemaViolation[] = [];
  const names = new Set<string>();
  for (const table of tableList) {
    const name = getTableConfig(table).name;
    if (names.has(name)) {
      violations.push({ rule: "DUPLICATE_TABLE", table: name, detail: "table name must be unique" });
    }
    names.add(name);
    const foundationManaged = FOUNDATION_MANAGED_TABLES.includes(table);
    violations.push(...collectTableViolations(table, { foundationManaged }));
  }

  for (const check of listEnumChecks()) {
    const table = tableMap[check.table];
    if (table === undefined) {
      violations.push({
        rule: "ENUM_CHECK_TARGET_MISSING",
        table: check.table,
        column: check.column,
        detail: "enum check references an unregistered table",
      });
      continue;
    }
    const config = getTableConfig(table);
    const column = config.columns.find((entry) => entry.name === check.column);
    if (column === undefined) {
      violations.push({
        rule: "ENUM_CHECK_COLUMN_MISSING",
        table: check.table,
        column: check.column,
        detail: "enum check references an unregistered column",
      });
      continue;
    }
    if (column.columnType !== "PgText") {
      violations.push({
        rule: "ENUM_CHECK_COLUMN_TYPE",
        table: check.table,
        column: check.column,
        detail: "text enums must use a text column",
      });
    }
  }

  for (const table of tableList) {
    const config = getTableConfig(table);
    for (const foreignKey of config.foreignKeys) {
      const target = getTableConfig(foreignKey.reference().foreignTable).name;
      if (tableMap[target] === undefined) {
        violations.push({
          rule: "FK_TARGET_MISSING",
          table: config.name,
          detail: `foreign key target ${target} is not part of the schema registry`,
        });
      }
    }
  }

  return Object.freeze(violations);
}

/** Rule names that every aggregate table must satisfy; shared by tests and the validator report. */
export function baseColumnViolationRules(): readonly string[] {
  return Object.freeze([
    "MISSING_TENANT",
    "MISSING_ID",
    "MISSING_VERSION",
    "MISSING_TIMESTAMPS",
    "MONEY_SCALE",
    "MINUTES_TYPE",
    "SOFT_DELETE_INCOMPLETE",
    "MISSING_DEFAULT",
  ]);
}

/** Collect convention rule names for an arbitrary set of tables (used by negative validator tests). */
export function collectSchemaViolationRules(
  tableList: readonly PgTable[],
  tableMap: Readonly<Record<string, PgTable>>,
): readonly string[] {
  return Object.freeze(
    collectSchemaViolations(tableList, tableMap).map((violation) => violation.rule),
  );
}

function buildRegistry(): SchemaRegistry {
  const tableList = Object.freeze([
    ...listTableGroups().flatMap((group) => [...group.tables]),
    ...FOUNDATION_MANAGED_TABLES,
  ]);
  const tables = buildTableMap();
  const metadata = Object.freeze(listTableMetadata());
  return Object.freeze({
    contexts: SCHEMA_CONTEXTS,
    tables,
    tableList,
    metadata,
    table: (name: string): PgTable => {
      const table = tables[name];
      if (table === undefined) {
        throw new DatabaseSchemaError(
          "DATABASESCHEMA_INVALID_INPUT",
          "Unknown schema table.",
          { table: name },
        );
      }
      return table;
    },
  });
}

// START_CONTRACT: validateSchemaAgainstFoundation
// INPUTS: Optional schema registry; omitted builds the canonical registry.
// OUTPUTS: Frozen report with table count, migration count, metadata and an empty violation list.
// ERRORS: DATABASESCHEMA_CONVENTION_VIOLATION (or DUPLICATE_TABLE/MISSING_FK_TARGET) with typed table/column payloads.
// END_CONTRACT: validateSchemaAgainstFoundation
// START_BLOCK_VALIDATE_CONVENTIONS
export function validateSchemaAgainstFoundation(
  options: SchemaOptions = {},
): SchemaValidationReport {
  const logger = options.logger ?? SILENT_LOGGER;
  const tableList = Object.freeze([
    ...listTableGroups().flatMap((group) => [...group.tables]),
    ...FOUNDATION_MANAGED_TABLES,
  ]);
  const tableMap = buildTableMap();
  const violations = collectSchemaViolations(tableList, tableMap);
  logMarker(
    logger,
    SCHEMA_LOG_MARKERS.validateConventions,
    violations.length === 0
      ? `validated ${String(tableList.length)} tables`
      : `rejected ${String(violations.length)} convention violations`,
  );
  if (violations.length > 0) {
    const first = violations[0];
    const code = first?.rule === "DUPLICATE_TABLE"
      ? "DATABASESCHEMA_DUPLICATE_TABLE"
      : first?.rule === "FK_TARGET_MISSING"
        ? "DATABASESCHEMA_MISSING_FK_TARGET"
        : "DATABASESCHEMA_CONVENTION_VIOLATION";
    throw new DatabaseSchemaError(code, "The schema registry violates the M-002 conventions.", {
      ...(first?.table === undefined ? {} : { table: first.table }),
      ...(first?.column === undefined ? {} : { column: first.column }),
      ...(first?.rule === undefined ? {} : { field: first.rule }),
      violations,
    });
  }
  return Object.freeze({
    tableCount: tableList.length,
    migrationCount: MIGRATION_GROUPS.length + LATE_TABLE_GROUPS.length + 3,
    tables: Object.freeze(listTableMetadata()),
    violations: Object.freeze([]),
  });
}
// END_BLOCK_VALIDATE_CONVENTIONS

// START_CONTRACT: createSchemaRegistry
// INPUTS: Optional marker logger.
// OUTPUTS: Frozen typed tables per bounded context with a flat by-name lookup and metadata.
// ERRORS: Convention/duplicate/FK typed errors from validateSchemaAgainstFoundation.
// END_CONTRACT: createSchemaRegistry
export function createSchemaRegistry(options: SchemaOptions = {}): SchemaRegistry {
  validateSchemaAgainstFoundation({ logger: options.logger ?? SILENT_LOGGER });
  return buildRegistry();
}

let cachedMigrations: readonly Migration[] | undefined;

// START_CONTRACT: listMigrations
// INPUTS: Optional marker logger.
// OUTPUTS: Frozen, prefix-ordered, checksummed forward-only Migration[] consumable by M-002 MigrationRunner.
// ERRORS: Convention/duplicate/FK errors surface before any SQL is returned.
// END_CONTRACT: listMigrations
// START_BLOCK_PLAN_MIGRATIONS
export function listMigrations(options: SchemaOptions = {}): readonly Migration[] {
  const logger = options.logger ?? SILENT_LOGGER;
  validateSchemaAgainstFoundation({ logger });
  if (cachedMigrations === undefined) {
    cachedMigrations = buildSchemaMigrations();
  }
  logMarker(
    logger,
    SCHEMA_LOG_MARKERS.planMigrations,
    `planned ${String(cachedMigrations.length)} forward migrations`,
  );
  return cachedMigrations;
}
// END_BLOCK_PLAN_MIGRATIONS

export {
  MIGRATION_GROUPS,
  LATE_TABLE_GROUPS,
  SCHEMA_CONTEXTS,
  FOUNDATION_MANAGED_TABLES,
  listTableGroups,
  type SchemaContextName,
};
export { buildSchemaMigrations, listTableMetadata, resolveTableMetadata, tableMetadata };
export type { ColumnMetadata, TableMetadata };
export {
  RLS_POLICY_MODEL,
  SCHEMA_EXTENSION_REQUIREMENTS,
  type ColumnReference,
  type ForeignKeyMetadata,
  type IndexMetadata,
} from "./ddl";
export { DatabaseSchemaError, type DatabaseSchemaErrorCode, type SchemaViolation } from "./errors";
export { collectTableViolations, validateTableConventions } from "./conventions";
export type { ConventionViolation, ConventionRule, EnumCheckDefinition } from "./conventions";
export {
  CANONICAL_CODE_SETS,
  CANONICAL_ENUM_COUNTS,
  CANONICAL_ENUM_SEEDS,
  GLOBAL_REFERENCE_TENANT_ID,
  codeSetValues,
  enumCodes,
} from "./seeds";

