// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Enforce the M-002 PostgreSQL column conventions through reusable Drizzle builders and a typed validator.
// SCOPE: Common column sets, exact numeric/minute/period builders, text-enum check registry, convention rules and typed violations.
// DEPENDS: M-002 foundation conventions (tenant/version/audit/soft-delete/optimistic names); drizzle-orm pg-core.
// LINKS: docs/modules/M-060.xml; docs/verification/V-M-060.xml
// END_MODULE_CONTRACT

import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  boolean,
  check as pgCheck,
  date,
  integer,
  jsonb,
  numeric,
  text,
  timestamp,
  uuid,
  type AnyPgColumn,
  type PgColumn,
  type PgTable,
} from "drizzle-orm/pg-core";
import { getTableConfig } from "drizzle-orm/pg-core";
import { DatabaseSchemaError, type SchemaViolation } from "./errors";

/** Fixed precision/scale for monetary and exact decimal amounts. */
export const MONEY_PRECISION = 15;
export const MONEY_SCALE = 2;
/** Unit coefficients (bonus percentages, profit ratios) keep four fractional digits. */
export const COEFFICIENT_PRECISION = 9;
export const COEFFICIENT_SCALE = 4;
/** Leave/work day quantities keep two fractional digits. */
export const DAYS_PRECISION = 7;
export const DAYS_SCALE = 2;

export type ConventionRule =
  | "MISSING_TENANT"
  | "TENANT_TYPE"
  | "MISSING_ID"
  | "ID_TYPE"
  | "MISSING_VERSION"
  | "VERSION_TYPE"
  | "MISSING_TIMESTAMPS"
  | "TIMESTAMP_TYPE"
  | "MONEY_SCALE"
  | "MINUTES_TYPE"
  | "DATE_TYPE"
  | "SOFT_DELETE_INCOMPLETE"
  | "MISSING_DEFAULT"
  | "DUPLICATE_COLUMN";

export interface ConventionViolation extends SchemaViolation {
  readonly rule: ConventionRule;
}

export function idColumn() {
  return uuid("id").primaryKey().defaultRandom();
}

export function tenantColumn() {
  return uuid("tenant_id").notNull();
}

export function versionColumn() {
  return bigint("version", { mode: "bigint" }).notNull().default(1n);
}

export function createdAtColumn() {
  return timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow();
}

export function updatedAtColumn() {
  return timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow();
}

/** The mandatory identity, tenancy, optimistic-version and audit columns of every persisted aggregate. */
export function baseColumns() {
  return {
    id: idColumn(),
    tenantId: tenantColumn(),
    version: versionColumn(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  };
}

/** Soft deletion for aggregates that preserve a tombstone instead of a hard delete. */
export function softDeleteColumns() {
  return {
    isDeleted: boolean("is_deleted").notNull().default(false),
    deletedAt: timestamp("deleted_at", { withTimezone: true, mode: "string" }),
    deletedBy: uuid("deleted_by"),
  };
}

/** Migration traceability shared with M-002 VersionedRow (source links and human document numbers). */
export function provenanceColumns() {
  return {
    sourceUuid: text("source_uuid"),
    sourceRef: text("source_ref"),
    humanNumber: text("human_number"),
  };
}

export function moneyColumn(name: string) {
  return numeric(name, { precision: MONEY_PRECISION, scale: MONEY_SCALE, mode: "string" });
}

export function coefficientColumn(name: string) {
  return numeric(name, { precision: COEFFICIENT_PRECISION, scale: COEFFICIENT_SCALE, mode: "string" });
}

export function daysColumn(name: string) {
  return numeric(name, { precision: DAYS_PRECISION, scale: DAYS_SCALE, mode: "string" });
}

/** Whole-minute durations are always bigint; fractional minutes are not representable. */
export function minutesColumn(name: string) {
  return bigint(name, { mode: "bigint" });
}

export function countColumn(name: string) {
  return bigint(name, { mode: "bigint" });
}

/** All instants are stored as UTC timestamptz; business timezones never shift the stored value. */
export function instantColumn(name: string) {
  return timestamp(name, { withTimezone: true, mode: "string" });
}

export function dateColumn(name: string) {
  return date(name, { mode: "string" });
}

export function jsonColumn(name: string) {
  return jsonb(name);
}

export function textColumn(name: string) {
  return text(name);
}

export function integerColumn(name: string) {
  return integer(name);
}

export function booleanColumn(name: string) {
  return boolean(name);
}

// ---------------------------------------------------------------------------
// Text-enum CHECK registry
// ---------------------------------------------------------------------------
// Values always originate from the owning domain module constants (never literals
// duplicated here); the DDL planner renders the same list as a table constraint.

export interface EnumCheckDefinition {
  readonly constraint: string;
  readonly table: string;
  readonly column: string;
  readonly values: readonly string[];
}

const enumChecks = new Map<string, EnumCheckDefinition>();

export function enumCheck(
  tableName: string,
  column: AnyPgColumn,
  values: readonly string[],
): ReturnType<typeof pgCheck> {
  const constraint = `${tableName}_${column.name}_enum_ck`;
  const frozen = Object.freeze([...values]);
  enumChecks.set(constraint, {
    constraint,
    table: tableName,
    column: column.name,
    values: frozen,
  });
  const rendered = sql.join(
    frozen.map((value) => sql`${value}`),
    sql`, `,
  );
  return pgCheck(constraint, sql`${column} IN (${rendered})`);
}

export function listEnumChecks(): readonly EnumCheckDefinition[] {
  return Object.freeze([...enumChecks.values()].sort((left, right) =>
    left.constraint.localeCompare(right.constraint)));
}

export function enumCheckFor(table: string, column: string): EnumCheckDefinition | undefined {
  return [...enumChecks.values()].find((entry) => entry.table === table && entry.column === column);
}

// ---------------------------------------------------------------------------
// Convention validation
// ---------------------------------------------------------------------------

export interface TableConventionOptions {
  readonly foundationManaged?: boolean;
}

export interface ColumnShape {
  readonly name: string;
  readonly columnType: string;
  readonly notNull: boolean;
  readonly hasDefault: boolean;
  readonly isPrimary: boolean;
  readonly precision?: number;
  readonly scale?: number;
  readonly withTimezone?: boolean;
}

function shape(column: PgColumn): ColumnShape {
  const candidate = column as unknown as {
    readonly precision?: number;
    readonly scale?: number;
    readonly withTimezone?: boolean;
  };
  return {
    name: column.name,
    columnType: column.columnType,
    notNull: column.notNull,
    hasDefault: column.hasDefault,
    isPrimary: column.primary,
    ...(candidate.precision === undefined ? {} : { precision: candidate.precision }),
    ...(candidate.scale === undefined ? {} : { scale: candidate.scale }),
    ...(candidate.withTimezone === undefined ? {} : { withTimezone: candidate.withTimezone }),
  };
}

const MINUTE_COLUMN = /(^minutes$|_minutes$)/;
const COEFFICIENT_COLUMN = /(_coefficient$|_percent$)/;
const DAYS_COLUMN = /(^days$|_days$)/;
const INSTANT_COLUMN = /_at$/;
const DATE_ONLY_COLUMN = /(_date$|^date$)/;
const BOOLEAN_COLUMN_TYPES: ReadonlySet<string> = new Set(["PgBoolean"]);

export function collectTableViolations(
  table: PgTable,
  options: TableConventionOptions = {},
): readonly ConventionViolation[] {
  const violations: ConventionViolation[] = [];
  const config = getTableConfig(table);
  const name = config.name;
  const columns = config.columns.map(shape);
  const byName = new Map(columns.map((column) => [column.name, column]));
  const push = (rule: ConventionRule, detail: string, column?: string): void => {
    violations.push({ rule, table: name, ...(column === undefined ? {} : { column }), detail });
  };

  if (options.foundationManaged !== true) {
    const tenant = byName.get("tenant_id");
    if (tenant === undefined) {
      push("MISSING_TENANT", "every persisted table requires tenant_id");
    } else {
      if (tenant.columnType !== "PgUUID" || !tenant.notNull) {
        push("TENANT_TYPE", "tenant_id must be a non-null uuid", "tenant_id");
      }
    }

    const id = byName.get("id");
    if (id === undefined) {
      push("MISSING_ID", "every persisted table requires id");
    } else if (id.columnType !== "PgUUID" || !id.isPrimary) {
      push("ID_TYPE", "id must be a uuid primary key", "id");
    } else if (!id.hasDefault) {
      push("MISSING_DEFAULT", "id must default to gen_random_uuid()", "id");
    }

    const version = byName.get("version");
    if (version === undefined) {
      push("MISSING_VERSION", "every persisted table requires version");
    } else if (version.columnType !== "PgBigInt64" || !version.notNull || !version.hasDefault) {
      push("VERSION_TYPE", "version must be a non-null bigint defaulting to 1", "version");
    }

    for (const required of ["created_at", "updated_at"] as const) {
      const column = byName.get(required);
      if (column === undefined) {
        push("MISSING_TIMESTAMPS", `every persisted table requires ${required}`, required);
        continue;
      }
      if (column.columnType !== "PgTimestampString" || column.withTimezone !== true || !column.notNull) {
        push("TIMESTAMP_TYPE", `${required} must be a non-null timestamptz`, required);
      }
      if (!column.hasDefault) {
        push("MISSING_DEFAULT", `${required} must default to now()`, required);
      }
    }

    for (const column of columns) {
      if (MINUTE_COLUMN.test(column.name) && column.columnType !== "PgBigInt64") {
        push("MINUTES_TYPE", "minute columns must be bigint", column.name);
      }
      if (INSTANT_COLUMN.test(column.name) && column.columnType !== "PgTimestampString") {
        push("TIMESTAMP_TYPE", "instant columns must be timestamptz", column.name);
      }
      if (DATE_ONLY_COLUMN.test(column.name) && column.columnType !== "PgDateString") {
        push("DATE_TYPE", "date-only columns must be date", column.name);
      }
      if (BOOLEAN_COLUMN_TYPES.has(column.columnType) && column.name === "is_deleted" && !column.hasDefault) {
        push("MISSING_DEFAULT", "is_deleted must default to false", column.name);
      }
    }

    for (const column of columns) {
      if (column.columnType !== "PgNumeric") {
        continue;
      }
      const precision = column.precision;
      const scale = column.scale;
      const isCoefficient = COEFFICIENT_COLUMN.test(column.name);
      const isDays = DAYS_COLUMN.test(column.name);
      const isMoney = precision === MONEY_PRECISION && scale === MONEY_SCALE;
      const isCoefficientShape =
        isCoefficient && precision === COEFFICIENT_PRECISION && scale === COEFFICIENT_SCALE;
      const isDaysShape = isDays && precision === DAYS_PRECISION && scale === DAYS_SCALE;
      if (!isMoney && !isCoefficientShape && !isDaysShape) {
        push(
          "MONEY_SCALE",
          `numeric(${String(precision)},${String(scale)}) must be numeric(15,2), numeric(9,4) for coefficients or numeric(7,2) for days`,
          column.name,
        );
      }
    }

    const softDeleteColumnsPresent = ["is_deleted", "deleted_at", "deleted_by"].filter((column) =>
      byName.has(column));
    if (softDeleteColumnsPresent.length > 0 && softDeleteColumnsPresent.length < 3) {
      push(
        "SOFT_DELETE_INCOMPLETE",
        "soft-deleted aggregates require is_deleted, deleted_at and deleted_by together",
      );
    }
  }

  const seenColumns = new Set<string>();
  for (const column of config.columns) {
    if (seenColumns.has(column.name)) {
      push("DUPLICATE_COLUMN", "column names must be unique inside a table", column.name);
    }
    seenColumns.add(column.name);
  }

  return Object.freeze(violations);
}

export function validateTableConventions(
  table: PgTable,
  options: TableConventionOptions = {},
): void {
  const violations = collectTableViolations(table, options);
  if (violations.length === 0) {
    return;
  }
  const first = violations[0];
  throw new DatabaseSchemaError(
    "DATABASESCHEMA_CONVENTION_VIOLATION",
    `Table ${getTableConfig(table).name} violates the M-002 schema conventions.`,
    {
      ...(first?.column === undefined && first?.rule === undefined ? {} : { field: first?.column ?? first?.rule }),
      table: getTableConfig(table).name,
      ...(first?.column === undefined ? {} : { column: first.column }),
      violations,
    },
  );
}

export function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

export type { PgColumn, PgTable, SQL };
