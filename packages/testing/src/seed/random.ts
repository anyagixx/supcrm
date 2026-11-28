// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide clock-free, timezone-free deterministic primitives (hashes, uuids, unit streams) for the demo seed.
// SCOPE: SHA-256 derivation, UUIDv5-style identifiers, per-index unit streams, exact-cent money and UTC date helpers.
//        Never reads the wall clock, never mutates global state, never touches a database.
// DEPENDS: node:crypto only.
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// sha256Hex -> lowercase hex digest of joined parts
// deriveUuid -> stable RFC-4122 UUID from seed key, profile, entity and natural key
// createSeedStream -> deterministic unit/int/pick stream keyed by row index (no shared PRNG state)
// SEED_TABLE_ORDER-independent helpers: moneyToCents/centsToMoney/rateAmount, UTC date arithmetic
// END_MODULE_MAP

import { createHash } from "node:crypto";

const HEX = "0123456789abcdef";
const DAY_MS = 86_400_000;

export function sha256Hex(...parts: readonly string[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
    hash.update("\u0000");
  }
  return hash.digest("hex");
}

function uuidFromDigest(digest: string): string {
  const chars = digest.slice(0, 32).split("");
  // RFC 4122 version 5 layout with the variant bits forced to 10xx.
  chars[12] = "5";
  const variant = Number.parseInt(chars[16] ?? "0", 16);
  chars[16] = HEX[(variant & 0x3) | 0x8] ?? "8";
  const hex = chars.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** Stable UUID for a natural key; identical for every run of the same seed key and profile. */
export function deriveUuid(
  seedKey: string,
  profile: string,
  entity: string,
  key: string | number,
): string {
  return uuidFromDigest(sha256Hex(seedKey, profile, entity, String(key)));
}

/** Deterministic per-index unit stream; every call is independent of call order and of the machine clock. */
export function createSeedStream(
  seedKey: string,
  profile: string,
  entity: string,
): Readonly<{
  unit: (index: number) => number;
  int: (index: number, min: number, max: number) => number;
  pick: <T>(index: number, values: readonly T[]) => T;
}> {
  const unit = (index: number): number => {
    const digest = sha256Hex(seedKey, profile, entity, String(index));
    return Number.parseInt(digest.slice(0, 12), 16) / 0x1000000000000;
  };
  const int = (index: number, min: number, max: number): number => {
    if (max < min) {
      throw new RangeError("Seed stream range is inverted.");
    }
    return min + Math.floor(unit(index) * (max - min + 1));
  };
  return Object.freeze({
    unit,
    int,
    pick: <T>(index: number, values: readonly T[]): T => {
      if (values.length === 0) {
        throw new RangeError("Seed stream cannot pick from an empty list.");
      }
      const position = Math.min(values.length - 1, Math.floor(unit(index) * values.length));
      return values[position] as T;
    },
  });
}

// ---------------------------------------------------------------------------
// Exact money (integer cents) — never binary floating point for persisted values
// ---------------------------------------------------------------------------

export function moneyToCents(value: string): bigint {
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (match === null) {
    throw new RangeError("Money value must be a decimal string with at most two fraction digits.");
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const whole = BigInt(match[2] ?? "0");
  const fraction = BigInt((match[3] ?? "").padEnd(2, "0"));
  return sign * (whole * 100n + fraction);
}

export function centsToMoney(cents: bigint): string {
  const sign = cents < 0n ? "-" : "";
  const absolute = cents < 0n ? -cents : cents;
  return `${sign}${String(absolute / 100n)}.${String(absolute % 100n).padStart(2, "0")}`;
}

/** Exact `rate × minutes / 60` rounded half-up to cents; minutes are whole. */
export function rateAmount(rate: string, minutes: number): string {
  if (!Number.isInteger(minutes) || minutes < 0) {
    throw new RangeError("Minutes must be a non-negative integer.");
  }
  const cents = moneyToCents(rate);
  return centsToMoney((cents * BigInt(minutes) + 30n) / 60n);
}

export function addCents(...values: readonly string[]): string {
  let total = 0n;
  for (const value of values) {
    total += moneyToCents(value);
  }
  return centsToMoney(total);
}

export function negateMoney(value: string): string {
  return centsToMoney(-moneyToCents(value));
}

// ---------------------------------------------------------------------------
// UTC date arithmetic — no local timezone, no clock
// ---------------------------------------------------------------------------

export function dayMs(isoDate: string): number {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (parts === null) {
    throw new RangeError("Date must use the YYYY-MM-DD form.");
  }
  return Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
}

export function toIsoDate(dayValue: number): string {
  return new Date(dayValue).toISOString().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  return toIsoDate(dayMs(isoDate) + days * DAY_MS);
}

export function addMonths(isoDate: string, months: number): string {
  const day = dayMs(isoDate);
  const date = new Date(day);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  return toIsoDate(target.getTime());
}

export function monthKey(isoDate: string): string {
  return isoDate.slice(0, 7);
}

export function monthStart(key: string): string {
  return `${key}-01`;
}

export function daysInMonth(key: string): number {
  const year = Number(key.slice(0, 4));
  const month = Number(key.slice(5, 7));
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function monthEnd(key: string): string {
  return `${key}-${String(daysInMonth(key)).padStart(2, "0")}`;
}

export function monthKeys(startKey: string, count: number): readonly string[] {
  const keys: string[] = [];
  let key = startKey;
  for (let index = 0; index < count; index += 1) {
    keys.push(key);
    key = monthKey(addMonths(monthStart(key), 1));
  }
  return Object.freeze(keys);
}

export function isWeekend(isoDate: string): boolean {
  const weekday = new Date(dayMs(isoDate)).getUTCDay();
  return weekday === 0 || weekday === 6;
}

export function isoWeekday(isoDate: string): number {
  const weekday = new Date(dayMs(isoDate)).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

export function isoWeek(isoDate: string): string {
  const day = dayMs(isoDate);
  const date = new Date(day);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((target.getTime() - yearStart.getTime()) / DAY_MS + 1) / 7);
  return `${String(target.getUTCFullYear())}-W${String(week).padStart(2, "0")}`;
}

export function quarterOf(isoDate: string): number {
  return Math.floor((Number(isoDate.slice(5, 7)) - 1) / 3) + 1;
}

export function businessDaysBetween(fromDate: string, toDate: string): readonly string[] {
  const days: string[] = [];
  for (let cursor = fromDate; cursor <= toDate; cursor = addDays(cursor, 1)) {
    if (!isWeekend(cursor) && !isPublicHoliday(cursor)) {
      days.push(cursor);
    }
  }
  return Object.freeze(days);
}

/** Russian public holidays fixed to UTC dates (January 1-8, February 23, March 8, May 1/9, June 12, November 4). */
export function isPublicHoliday(isoDate: string): boolean {
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  if (month === 1) {
    return day >= 1 && day <= 8;
  }
  return (
    (month === 2 && day === 23) ||
    (month === 3 && day === 8) ||
    (month === 5 && (day === 1 || day === 9)) ||
    (month === 6 && day === 12) ||
    (month === 11 && day === 4)
  );
}

/** UTC instant for a date-only value plus an offset in minutes; always rendered with a trailing Z. */
export function instantAt(isoDate: string, hoursUtc: number, minutesUtc = 0): string {
  return new Date(dayMs(isoDate) + (hoursUtc * 60 + minutesUtc) * 60_000).toISOString();
}

export function addMinutesToInstant(instant: string, minutes: number): string {
  return new Date(Date.parse(instant) + minutes * 60_000).toISOString();
}

export function dateOfInstant(instant: string): string {
  return instant.slice(0, 10);
}

export function padNumber(value: number, width: number): string {
  return String(value).padStart(width, "0");
}
