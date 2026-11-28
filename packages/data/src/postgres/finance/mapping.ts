// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Convert PostgreSQL result rows into the exact branded value types shared by the M-063 ports.
// SCOPE: Row shape guards, exact decimal/minute/timestamp mapping and canonical JSON helpers; no SQL and no I/O.
// DEPENDS: M-002 Decimal/Minutes/UtcTimestamp helpers; M-063 errors.
// LINKS: docs/modules/M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// rowString/rowStringOrNull -> bounded text columns
// rowBoolean/rowNumber/rowCount -> integer and boolean columns
// rowDecimal/rowDecimalOrNull -> numeric(15,2) strings parsed without floating point
// rowMinutes/rowMinutesNumber -> bigint whole-minute columns
// rowTimestamp/rowTimestampOrNull -> timestamptz values as canonical UTC timestamps
// rowJson -> jsonb columns parsed with a typed error on malformed data
// canonicalJson -> stable key ordering used by idempotent outbox comparison
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add strict row conversion: a malformed driver value fails with POSTGRESFINANCE_INVALID_INPUT.
// - Never use JS floating point for money: numeric values are parsed from strings into bigint decimals.
// - Add stable JSON serialization for outbox idempotency comparisons.
// END_CHANGE_SUMMARY

import type { Decimal, UtcTimestamp } from "../../foundation/index";
import { parseDecimal, toUtcTimestamp } from "../../foundation/index";
import { invalidFinanceInput } from "./errors";

export type SqlRow = Record<string, unknown>;

function requireRow(row: SqlRow | undefined, field: string): SqlRow {
  if (row === undefined) {
    invalidFinanceInput(field, "must be present in the result set.");
  }
  return row;
}

export function rowString(row: SqlRow, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    invalidFinanceInput(key, "must be a database text value.");
  }
  return value;
}

export function rowStringOrNull(row: SqlRow, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    invalidFinanceInput(key, "must be a database text value or null.");
  }
  return value;
}

export function rowBoolean(row: SqlRow, key: string): boolean {
  const value = row[key];
  if (typeof value !== "boolean") {
    invalidFinanceInput(key, "must be a database boolean value.");
  }
  return value;
}

export function rowBooleanOrNull(row: SqlRow, key: string): boolean | null {
  const value = row[key];
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "boolean") {
    invalidFinanceInput(key, "must be a database boolean value or null.");
  }
  return value;
}

export function rowInteger(row: SqlRow, key: string): number {
  const value = row[key];
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const parsed = Number.parseInt(value, 10);
    if (Number.isSafeInteger(parsed)) {
      return parsed;
    }
  }
  if (typeof value === "bigint") {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) {
      return parsed;
    }
  }
  invalidFinanceInput(key, "must be a safe database integer value.");
}

export function rowIntegerOrNull(row: SqlRow, key: string): number | null {
  const value = row[key];
  if (value === null || value === undefined) {
    return null;
  }
  return rowInteger(row, key);
}

export function rowBigInt(row: SqlRow, key: string): bigint {
  const value = row[key];
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    return BigInt(value);
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  invalidFinanceInput(key, "must be a database bigint value.");
}

export function rowMinutesNumber(row: SqlRow, key: string): number {
  const value = rowBigInt(row, key);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    invalidFinanceInput(key, "must be a safe whole-minute value.");
  }
  return parsed;
}

function decimalFromDatabaseValue(value: unknown, field: string): Decimal {
  if (typeof value === "string") {
    try {
      return parseDecimal(value);
    } catch {
      invalidFinanceInput(field, "must be an exact database decimal value.");
    }
  }
  if (typeof value === "bigint") {
    return parseDecimal(value.toString());
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return parseDecimal(value.toString());
  }
  return invalidFinanceInput(field, "must be an exact database decimal value.");
}

export function rowDecimal(row: SqlRow, key: string): Decimal {
  return decimalFromDatabaseValue(row[key], key);
}

export function rowDecimalOrNull(row: SqlRow, key: string): Decimal | null {
  const value = row[key];
  if (value === null || value === undefined) {
    return null;
  }
  return decimalFromDatabaseValue(value, key);
}

export function rowTimestamp(row: SqlRow, key: string): UtcTimestamp {
  const value = row[key];
  try {
    return toUtcTimestamp(value);
  } catch {
    return invalidFinanceInput(key, "must be a database timestamptz value.");
  }
}

export function rowTimestampOrNull(row: SqlRow, key: string): UtcTimestamp | null {
  const value = row[key];
  if (value === null || value === undefined) {
    return null;
  }
  return rowTimestamp(row, key);
}

export function rowDateString(row: SqlRow, key: string): string {
  const value = row[key];
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  invalidFinanceInput(key, "must be a database date value.");
}

export function rowDateStringOrNull(row: SqlRow, key: string): string | null {
  const value = row[key];
  if (value === null || value === undefined) {
    return null;
  }
  return rowDateString(row, key);
}

export function rowJson(row: SqlRow, key: string): unknown {
  const value = row[key];
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return invalidFinanceInput(key, "must be a valid JSON database value.");
    }
  }
  if (value === null || value === undefined) {
    invalidFinanceInput(key, "must be a JSON database value.");
  }
  return value;
}

export function rowRecord(row: SqlRow, key: string): Readonly<Record<string, unknown>> {
  const value = rowJson(row, key);
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalidFinanceInput(key, "must be a JSON object.");
  }
  return value as Readonly<Record<string, unknown>>;
}

export function requireFirstRow(row: SqlRow | undefined, field: string): SqlRow {
  return requireRow(row, field);
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      sorted[key] = sortJsonValue(source[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJsonValue(value));
}
