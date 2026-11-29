// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Render the deterministic forward SQL plan (tables, indexes, seeds, RLS, search) and column metadata from the Drizzle registry.
// SCOPE: SQL text generation and metadata projection only; never connects to PostgreSQL and never logs data values.
// DEPENDS: drizzle-orm pg-core introspection, M-002 defineMigration, seeds.ts, contexts.ts.
// LINKS: docs/modules/M-060.xml; docs/verification/V-M-060.xml
// END_MODULE_CONTRACT

import { getTableConfig } from "drizzle-orm/pg-core";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import {
  defineMigration,
  MIGRATION_LEDGER_SCHEMA_SQL,
  OUTBOX_SCHEMA_SQL,
  type Migration,
} from "../foundation/index";
import {
  FOUNDATION_MANAGED_TABLES,
  LATE_TABLE_GROUPS,
  MIGRATION_GROUPS,
  SCHEMA_CONTEXTS,
  listTableGroups,
  type MigrationGroup,
  type SchemaContextName,
} from "./contexts";
import {
  listEnumChecks,
  sqlLiteral,
  type EnumCheckDefinition,
} from "./conventions";
import { DatabaseSchemaError } from "./errors";
import { quoteIdentifier, quoteSchemaObject } from "./identifiers";
import {
  CANONICAL_CODE_SETS,
  CANONICAL_ENUM_SEEDS,
  GLOBAL_REFERENCE_TENANT_ID,
} from "./seeds";

export const SCHEMA_EXTENSION_REQUIREMENTS = Object.freeze([
  Object.freeze({
    extension: "pg_trgm",
    purpose: "Trigram indexes for fuzzy filename, title and free-text search.",
  }),
]);

export const RLS_POLICY_MODEL = Object.freeze({
  tenantPolicy: "tenant_isolation",
  clientPolicy: "client_scope",
  tenantSetting: "app.tenant_id",
  clientSetting: "app.client_id",
  description:
    "Repositories SET LOCAL app.tenant_id (and app.client_id inside the client portal); policies default-deny when the setting is absent. Migrations/seeding run as a BYPASSRLS owner from 001_foundation onward.",
});

export interface ColumnReference {
  readonly table: string;
  readonly column: string;
}

export interface ColumnMetadata {
  readonly table: string;
  readonly context: SchemaContextName;
  readonly name: string;
  readonly sqlType: string;
  readonly nullable: boolean;
  readonly primaryKey: boolean;
  readonly hasDefault: boolean;
  readonly precision?: number;
  readonly scale?: number;
  readonly exactDecimal: boolean;
  readonly minutes: boolean;
  readonly references?: ColumnReference;
}

export interface IndexMetadata {
  readonly name: string;
  readonly unique: boolean;
  readonly columns: readonly string[];
}

export interface ForeignKeyMetadata {
  readonly name: string;
  readonly columns: readonly string[];
  readonly targetTable: string;
  readonly targetColumns: readonly string[];
  readonly onDelete: string | undefined;
}

export interface TableMetadata {
  readonly name: string;
  readonly context: SchemaContextName;
  readonly foundationManaged: boolean;
  readonly softDelete: boolean;
  readonly clientScoped: boolean;
  readonly primaryKey: readonly string[];
  readonly columns: readonly ColumnMetadata[];
  readonly indexes: readonly IndexMetadata[];
  readonly foreignKeys: readonly ForeignKeyMetadata[];
}

function columnType(column: PgColumn): { sqlType: string; precision?: number; scale?: number } {
  switch (column.columnType) {
    case "PgUUID":
      return { sqlType: "uuid" };
    case "PgText":
      return { sqlType: "text" };
    case "PgBigInt64":
    case "PgBigInt53":
      return { sqlType: "bigint" };
    case "PgNumeric": {
      const numeric = column as unknown as { precision?: number; scale?: number };
      if (numeric.precision === undefined || numeric.scale === undefined) {
        throw new DatabaseSchemaError(
          "DATABASESCHEMA_CONVENTION_VIOLATION",
          "Numeric columns must declare an explicit precision and scale.",
          { field: "numeric", column: column.name },
        );
      }
      return {
        sqlType: `numeric(${numeric.precision},${numeric.scale})`,
        ...(numeric.precision === undefined ? {} : { precision: numeric.precision }),
        ...(numeric.scale === undefined ? {} : { scale: numeric.scale }),
      };
    }
    case "PgBoolean":
      return { sqlType: "boolean" };
    case "PgTimestampString":
      return { sqlType: "timestamptz" };
    case "PgDateString":
      return { sqlType: "date" };
    case "PgJsonb":
      return { sqlType: "jsonb" };
    case "PgInteger":
      return { sqlType: "integer" };
    case "PgSmallInt":
      return { sqlType: "smallint" };
    default:
      throw new DatabaseSchemaError(
        "DATABASESCHEMA_INVALID_INPUT",
        `Unsupported PostgreSQL column type ${column.columnType} in the schema registry.`,
        { field: "columnType", column: column.name },
      );
  }
}

const FOUNDATION_NAMES: ReadonlySet<string> = new Set(
  FOUNDATION_MANAGED_TABLES.map((table) => getTableConfig(table).name),
);

function defaultClause(name: string): string | undefined {
  if (name === "id") {
    return "gen_random_uuid()";
  }
  if (name === "version") {
    return "1";
  }
  if (name === "created_at" || name === "updated_at") {
    return "now()";
  }
  if (name === "is_deleted") {
    return "false";
  }
  return undefined;
}

function fkName(foreignTable: string, columns: readonly string[], targetTable: string, targetColumns: readonly string[]): string {
  return `${foreignTable}_${columns.join("_")}_${targetTable}_${targetColumns.join("_")}_fk`;
}

function renderColumnList(columns: readonly string[]): string {
  return columns.map((column) => quoteIdentifier(column)).join(", ");
}

function renderChecks(checks: readonly EnumCheckDefinition[]): readonly string[] {
  return checks.map(
    (check) =>
      `  CONSTRAINT ${quoteIdentifier(check.constraint)} CHECK (${quoteIdentifier(check.column)} IN (${check.values.map(sqlLiteral).join(", ")}))`,
  );
}

function renderCreateTable(table: PgTable, checks: readonly EnumCheckDefinition[], created: ReadonlySet<string>): string {
  const config = getTableConfig(table);
  const lines: string[] = [];
  const primary: string[] = [];
  for (const column of config.columns) {
    if (column.primary) {
      primary.push(column.name);
    }
    const { sqlType } = columnType(column);
    const parts = [`  ${quoteIdentifier(column.name)} ${sqlType}`];
    const fallback = column.hasDefault ? defaultClause(column.name) : undefined;
    if (fallback !== undefined) {
      parts.push(`DEFAULT ${fallback}`);
    }
    if (column.notNull) {
      parts.push("NOT NULL");
    }
    lines.push(parts.join(" "));
  }
  if (primary.length > 0) {
    lines.push(
      `  CONSTRAINT ${quoteIdentifier(`${config.name}_pkey`)} PRIMARY KEY (${renderColumnList(primary)})`,
    );
  }
  for (const foreignKey of config.foreignKeys) {
    const reference = foreignKey.reference();
    const targetTable = getTableConfig(reference.foreignTable).name;
    if (!created.has(targetTable)) {
      throw new DatabaseSchemaError(
        "DATABASESCHEMA_MISSING_FK_TARGET",
        "A foreign key target is created later than its referencing table; the migration groups are not dependency ordered.",
        { table: config.name, field: targetTable },
      );
    }
    const columns = reference.columns.map((column) => column.name);
    const targetColumns = reference.foreignColumns.map((column) => column.name);
    const actions = foreignKey.onDelete === undefined ? "" : ` ON DELETE ${foreignKey.onDelete.toUpperCase()}`;
    lines.push(
      `  CONSTRAINT ${quoteIdentifier(fkName(config.name, columns, targetTable, targetColumns))} FOREIGN KEY (${renderColumnList(columns)}) REFERENCES ${quoteSchemaObject(targetTable)} (${renderColumnList(targetColumns)})${actions}`,
    );
  }
  lines.push(...renderChecks(checks));
  return `CREATE TABLE IF NOT EXISTS ${quoteSchemaObject(config.name)} (\n${lines.join(",\n")}\n)`;
}

function renderIndexes(table: PgTable): readonly string[] {
  const config = getTableConfig(table);
  const statements: string[] = [];
  // Track leading columns from metadata, never by parsing rendered SQL: quoting must not change index coverage.
  const indexedLeading = new Set<string>();
  for (const item of config.indexes) {
    const indexName = item.config.name;
    if (indexName === undefined) {
      throw new DatabaseSchemaError(
        "DATABASESCHEMA_INVALID_INPUT",
        "Every index must declare an explicit deterministic name.",
        { table: config.name, field: "index.name" },
      );
    }
    const columns: string[] = [];
    for (const column of item.config.columns) {
      const candidate = column as { name?: unknown };
      if (typeof candidate.name !== "string") {
        throw new DatabaseSchemaError(
          "DATABASESCHEMA_INVALID_INPUT",
          "Expression indexes belong to the hand-authored search migration, not the table registry.",
          { table: config.name, field: indexName },
        );
      }
      columns.push(candidate.name);
    }
    statements.push(
      `CREATE ${item.config.unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${quoteIdentifier(indexName)} ON ${quoteSchemaObject(config.name)} (${renderColumnList(columns)})`,
    );
    const leading = columns[0];
    if (leading !== undefined) {
      indexedLeading.add(leading);
    }
  }
  if (!indexedLeading.has("tenant_id")) {
    statements.push(
      `CREATE INDEX IF NOT EXISTS ${quoteIdentifier(`ix_${config.name}_tenant`)} ON ${quoteSchemaObject(config.name)} (${quoteIdentifier("tenant_id")})`,
    );
    indexedLeading.add("tenant_id");
  }
  for (const foreignKey of config.foreignKeys) {
    const reference = foreignKey.reference();
    const columns = reference.columns.map((column) => column.name);
    const leading = columns[0];
    if (leading === undefined || indexedLeading.has(leading)) {
      continue;
    }
    statements.push(
      `CREATE INDEX IF NOT EXISTS ${quoteIdentifier(`ix_${config.name}_${columns.join("_")}`)} ON ${quoteSchemaObject(config.name)} (${renderColumnList(columns)})`,
    );
    indexedLeading.add(leading);
  }
  return statements;
}

export function tableMetadata(table: PgTable, context: SchemaContextName): TableMetadata {
  const config = getTableConfig(table);
  const foundationManaged = FOUNDATION_NAMES.has(config.name);
  const columns = config.columns.map((column): ColumnMetadata => {
    const { sqlType, precision, scale } = columnType(column);
    const reference = config.foreignKeys
      .map((foreignKey) => foreignKey.reference())
      .find((candidate) => candidate.columns.some((entry) => entry.name === column.name));
    const target = reference === undefined
      ? undefined
      : {
          table: getTableConfig(reference.foreignTable).name,
          column:
            reference.foreignColumns[
              reference.columns.findIndex((entry) => entry.name === column.name)
            ]?.name ?? "",
        };
    return {
      table: config.name,
      context,
      name: column.name,
      sqlType,
      nullable: !column.notNull,
      primaryKey: column.primary,
      hasDefault: column.hasDefault,
      ...(precision === undefined ? {} : { precision }),
      ...(scale === undefined ? {} : { scale }),
      exactDecimal: column.columnType === "PgNumeric",
      minutes: column.columnType === "PgBigInt64" && /(^minutes$|_minutes$)/.test(column.name),
      ...(target === undefined || target.column === "" ? {} : { references: target }),
    };
  });
  const indexes: IndexMetadata[] = [];
  for (const item of config.indexes) {
    const indexName = item.config.name;
    if (indexName === undefined) {
      continue;
    }
    const names: string[] = [];
    for (const column of item.config.columns) {
      const candidate = column as { name?: unknown };
      if (typeof candidate.name !== "string") {
        continue;
      }
      names.push(candidate.name);
    }
    indexes.push(
      Object.freeze({ name: indexName, unique: item.config.unique, columns: Object.freeze(names) }),
    );
  }
  const foreignKeys = config.foreignKeys.map((foreignKey): ForeignKeyMetadata => {
    const reference = foreignKey.reference();
    const columns = reference.columns.map((column) => column.name);
    const targetTable = getTableConfig(reference.foreignTable).name;
    const targetColumns = reference.foreignColumns.map((column) => column.name);
    return Object.freeze({
      name: fkName(config.name, columns, targetTable, targetColumns),
      columns: Object.freeze(columns),
      targetTable,
      targetColumns: Object.freeze(targetColumns),
      onDelete: foreignKey.onDelete,
    });
  });
  const columnNames = new Set(config.columns.map((column) => column.name));
  return Object.freeze({
    name: config.name,
    context,
    foundationManaged,
    softDelete: columnNames.has("is_deleted") && columnNames.has("deleted_at"),
    clientScoped:
      columnNames.has("client_id") ||
      config.name === "counterparties" ||
      config.name === "search_documents",
    primaryKey: Object.freeze(config.columns.filter((column) => column.primary).map((column) => column.name)),
    columns: Object.freeze(columns),
    indexes: Object.freeze(indexes),
    foreignKeys: Object.freeze(foreignKeys),
  });
}

function contextOf(name: string): SchemaContextName {
  for (const [context, tables] of Object.entries(SCHEMA_CONTEXTS)) {
    if (Object.values(tables).some((table) => getTableConfig(table as PgTable).name === name)) {
      return context as SchemaContextName;
    }
  }
  throw new DatabaseSchemaError(
    "DATABASESCHEMA_INVALID_INPUT",
    "Table is not part of the registered schema contexts.",
    { table: name },
  );
}

export function listTableMetadata(): readonly TableMetadata[] {
  const tables: TableMetadata[] = [];
  const seen = new Set<string>();
  for (const group of listTableGroups()) {
    for (const table of group.tables) {
      const name = getTableConfig(table).name;
      if (seen.has(name)) {
        throw new DatabaseSchemaError(
          "DATABASESCHEMA_DUPLICATE_TABLE",
          "The registry defines the same table twice.",
          { table: name },
        );
      }
      seen.add(name);
      tables.push(tableMetadata(table, group.context));
    }
  }
  for (const table of FOUNDATION_MANAGED_TABLES) {
    const name = getTableConfig(table).name;
    if (!seen.has(name)) {
      seen.add(name);
      tables.push(tableMetadata(table, "platform"));
    }
  }
  return Object.freeze(tables);
}

export function resolveTableMetadata(tableName: string, columnName?: string): TableMetadata | ColumnMetadata {
  const [resolvedTable, resolvedColumn] = columnName === undefined && tableName.includes(".")
    ? (tableName.split(".", 2) as [string, string])
    : [tableName, columnName] as const;
  const found = listTableMetadata().find((entry) => entry.name === resolvedTable);
  if (found === undefined) {
    throw new DatabaseSchemaError(
      "DATABASESCHEMA_INVALID_INPUT",
      "Unknown schema table.",
      { table: resolvedTable },
    );
  }
  if (resolvedColumn === undefined) {
    return found;
  }
  const column = found.columns.find((entry) => entry.name === resolvedColumn);
  if (column === undefined) {
    throw new DatabaseSchemaError(
      "DATABASESCHEMA_INVALID_INPUT",
      "Unknown schema column.",
      { table: resolvedTable, column: resolvedColumn },
    );
  }
  return column;
}

function seedStatements(): readonly string[] {
  const statements: string[] = [];
  const tenant = sqlLiteral(GLOBAL_REFERENCE_TENANT_ID);

  const enums = CANONICAL_ENUM_SEEDS.map(
    (entry) => `(${tenant}, ${sqlLiteral(entry.name)}, ${sqlLiteral(entry.label)}, ${sqlLiteral(entry.sourceUuid)}, ${entry.ordinal})`,
  );
  const enumValues = CANONICAL_ENUM_SEEDS.flatMap((entry) =>
    entry.values.map(
      (value) =>
        `(${tenant}, ${sqlLiteral(entry.name)}, ${sqlLiteral(value.code)}, ${sqlLiteral(value.label)}, ${sqlLiteral(value.sourceUuid)}, ${value.ordinal})`,
    ));
  const codes = CANONICAL_CODE_SETS.flatMap((set) =>
    set.values.map(
      (value, index) => `(${tenant}, ${sqlLiteral(set.codeSet)}, ${sqlLiteral(value)}, ${sqlLiteral(value)}, ${index})`,
    ));

  for (let index = 0; index < enums.length; index += 100) {
    statements.push(
      `INSERT INTO ${quoteSchemaObject("canonical_enums")} (${renderColumnList(["tenant_id", "name", "label", "source_uuid", "ordinal"])}) VALUES ${enums.slice(index, index + 100).join(", ")} ON CONFLICT DO NOTHING`,
    );
  }
  for (let index = 0; index < enumValues.length; index += 100) {
    statements.push(
      `INSERT INTO ${quoteSchemaObject("canonical_enum_values")} (${renderColumnList(["tenant_id", "enum_name", "code", "label", "source_uuid", "ordinal"])}) VALUES ${enumValues.slice(index, index + 100).join(", ")} ON CONFLICT DO NOTHING`,
    );
  }
  for (let index = 0; index < codes.length; index += 100) {
    statements.push(
      `INSERT INTO ${quoteSchemaObject("canonical_codes")} (${renderColumnList(["tenant_id", "code_set", "code", "label", "sort_order"])}) VALUES ${codes.slice(index, index + 100).join(", ")} ON CONFLICT DO NOTHING`,
    );
  }
  return statements;
}

const GLOBAL_REFERENCE_TABLES: ReadonlySet<string> = new Set([
  "canonical_enums",
  "canonical_enum_values",
  "canonical_codes",
]);

const CLIENT_SCOPE_COLUMN: Readonly<Record<string, string>> = Object.freeze({
  counterparties: "id",
  search_documents: "counterparty_id",
});

function rlsStatements(groups: readonly MigrationGroup[] = MIGRATION_GROUPS): readonly string[] {
  const statements: string[] = [];
  const tenantColumn = quoteIdentifier("tenant_id");
  const tenantExpression = `${tenantColumn} = current_setting('${RLS_POLICY_MODEL.tenantSetting}', true)::uuid`;
  const globalExpression = `${tenantExpression} OR ${tenantColumn} = '${GLOBAL_REFERENCE_TENANT_ID}'::uuid`;
  const tenantPolicy = quoteIdentifier(RLS_POLICY_MODEL.tenantPolicy);
  const clientPolicy = quoteIdentifier(RLS_POLICY_MODEL.clientPolicy);
  for (const group of groups) {
    for (const table of group.tables) {
      const config = getTableConfig(table);
      if (FOUNDATION_NAMES.has(config.name)) {
        continue;
      }
      const columnNames = new Set(config.columns.map((column) => column.name));
      if (!columnNames.has("tenant_id")) {
        continue;
      }
      const name = config.name;
      const qualifiedName = quoteSchemaObject(name);
      const expression = GLOBAL_REFERENCE_TABLES.has(name) ? globalExpression : tenantExpression;
      statements.push(`ALTER TABLE ${qualifiedName} ENABLE ROW LEVEL SECURITY`);
      statements.push(`ALTER TABLE ${qualifiedName} FORCE ROW LEVEL SECURITY`);
      statements.push(`DROP POLICY IF EXISTS ${tenantPolicy} ON ${qualifiedName}`);
      statements.push(
        `CREATE POLICY ${tenantPolicy} ON ${qualifiedName} FOR ALL USING (${expression}) WITH CHECK (${expression})`,
      );
      const scopeColumn = columnNames.has("client_id")
        ? "client_id"
        : CLIENT_SCOPE_COLUMN[name];
      if (scopeColumn !== undefined) {
        const clientExpression = `current_setting('${RLS_POLICY_MODEL.clientSetting}', true) IS NULL OR ${quoteIdentifier(scopeColumn)} = current_setting('${RLS_POLICY_MODEL.clientSetting}', true)::uuid`;
        statements.push(`DROP POLICY IF EXISTS ${clientPolicy} ON ${qualifiedName}`);
        statements.push(
          `CREATE POLICY ${clientPolicy} ON ${qualifiedName} FOR ALL USING (${clientExpression}) WITH CHECK (${clientExpression})`,
        );
      }
    }
  }
  return statements;
}

const SEARCH_STATEMENTS: readonly string[] = Object.freeze([
  `CREATE INDEX IF NOT EXISTS ${quoteIdentifier("ix_search_documents_body_fts")} ON ${quoteSchemaObject("search_documents")} USING gin (to_tsvector('simple', coalesce(${quoteIdentifier("title")}, '') || ' ' || coalesce(${quoteIdentifier("body")}, '')))`,
  `CREATE INDEX IF NOT EXISTS ${quoteIdentifier("ix_search_documents_title_trgm")} ON ${quoteSchemaObject("search_documents")} USING gin (${quoteIdentifier("title")} gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS ${quoteIdentifier("ix_files_filename_trgm")} ON ${quoteSchemaObject("files")} USING gin (${quoteIdentifier("filename")} gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS ${quoteIdentifier("ix_comments_body_trgm")} ON ${quoteSchemaObject("comments")} USING gin (${quoteIdentifier("body_text")} gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS ${quoteIdentifier("ix_notes_text_trgm")} ON ${quoteSchemaObject("notes")} USING gin (${quoteIdentifier("text")} gin_trgm_ops)`,
  `CREATE INDEX IF NOT EXISTS ${quoteIdentifier("ix_tasks_name_trgm")} ON ${quoteSchemaObject("tasks")} USING gin (${quoteIdentifier("name")} gin_trgm_ops)`,
]);

function asSqlString(statements: readonly string[]): string {
  return `${statements.join(";\n")};`;
}

export function buildSchemaMigrations(): readonly Migration[] {
  const checks = listEnumChecks();
  const created = new Set<string>(["database_migrations", "outbox_messages"]);
  const migrations: Migration[] = [];

  for (const group of MIGRATION_GROUPS) {
    const statements: string[] = [];
    if (group.id === "001_foundation") {
      statements.push(`CREATE EXTENSION IF NOT EXISTS ${quoteIdentifier("pg_trgm")}`);
      statements.push(MIGRATION_LEDGER_SCHEMA_SQL);
      statements.push(OUTBOX_SCHEMA_SQL);
    }
    for (const table of group.tables) {
      const name = getTableConfig(table).name;
      statements.push(renderCreateTable(table, checks.filter((check) => check.table === name), created));
      statements.push(...renderIndexes(table));
      created.add(name);
    }
    migrations.push(defineMigration({ id: group.id, sql: asSqlString(statements) }));
  }

  migrations.push(defineMigration({ id: "014_seed_reference_data", sql: asSqlString(seedStatements()) }));
  migrations.push(defineMigration({ id: "015_row_level_security", sql: asSqlString(rlsStatements()) }));
  migrations.push(defineMigration({ id: "016_search_indexes", sql: asSqlString(SEARCH_STATEMENTS) }));

  // Late additive group (M-075): new tables, their indexes and their own RLS policies in migration 017.
  // It is appended last so migrations 001-016 and their checksums never change.
  for (const group of LATE_TABLE_GROUPS) {
    const statements: string[] = [];
    for (const table of group.tables) {
      const name = getTableConfig(table).name;
      statements.push(renderCreateTable(table, checks.filter((check) => check.table === name), created));
      statements.push(...renderIndexes(table));
      created.add(name);
    }
    statements.push(...rlsStatements([group]));
    migrations.push(defineMigration({ id: group.id, sql: asSqlString(statements) }));
  }

  return Object.freeze(migrations);
}

export function tableContext(table: PgTable): SchemaContextName {
  return contextOf(getTableConfig(table).name);
}
