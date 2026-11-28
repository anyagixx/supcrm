// START_CONTRACT: compareReportSnapshot / runReportComparison
// INPUTS: Golden report expectations (M-053 fixtures) and measured report snapshots.
// OUTPUTS: Exact comparisons with zero tolerance and explicit per-field diagnostics.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed fixtures or snapshots.
// INVARIANT: Totals are exact decimal strings; a mismatch never passes and never throws.
// END_CONTRACT: compareReportSnapshot / runReportComparison

import type { ReportQueryResult } from "../../../domain/src/reporting/index";
import {
  compareText,
  failInvalid,
  logParityMarker,
  PARITY_LOG_MARKERS,
  requireArray,
  requireNonNegativeInteger,
  requireRecord,
  requireString,
  resolveParityLogger,
  type ParityLogger,
} from "./contract";

const CANONICAL_DECIMAL = /^-?\d+(?:\.\d+)?$/;

export type ReportSnapshotStatus = "ok" | "no-data" | "structured-deferral";

export interface ReportSnapshot {
  readonly reportId: string;
  readonly status: ReportSnapshotStatus;
  readonly rowCount: number;
  readonly totals: Readonly<Record<string, string>>;
  readonly integrity?: Readonly<Record<string, number>> | undefined;
  readonly rows?: readonly Readonly<Record<string, string | null>>[] | undefined;
}

export interface GoldenReportExpectation {
  readonly status: "ok" | "no-data";
  readonly rowCount: number;
  readonly totals: Readonly<Record<string, string>>;
  readonly integrity?: Readonly<Record<string, number>> | undefined;
  readonly rows?: readonly Readonly<Record<string, string | null>>[] | undefined;
}

export interface GoldenReportFixture {
  readonly reportId: string;
  readonly expected: GoldenReportExpectation;
}

export type ReportMismatchKind =
  | "status"
  | "row-count"
  | "missing-total"
  | "extra-total"
  | "total-value"
  | "non-canonical-decimal"
  | "missing-integrity"
  | "extra-integrity"
  | "integrity-value"
  | "row-count-mismatch"
  | "row-value"
  | "missing-report"
  | "unexpected-report";

export interface ReportMismatch {
  readonly kind: ReportMismatchKind;
  readonly reportId: string;
  readonly column: string | undefined;
  readonly rowIndex: number | undefined;
  readonly expected: string | undefined;
  readonly actual: string | undefined;
  /** Actionable, secret-free diagnostic text. */
  readonly message: string;
}

export interface ReportComparison {
  readonly reportId: string;
  readonly passed: boolean;
  readonly mismatches: readonly ReportMismatch[];
}

export interface ReportComparisonSummary {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly ok: boolean;
  readonly comparisons: readonly ReportComparison[];
  readonly mismatches: readonly ReportMismatch[];
}

export interface RunReportComparisonInput {
  readonly fixtures: readonly GoldenReportFixture[];
  readonly execute: (fixture: GoldenReportFixture) => Promise<ReportSnapshot>;
  readonly logger?: ParityLogger;
}

function mismatch(
  kind: ReportMismatchKind,
  reportId: string,
  message: string,
  extra: {
    readonly column?: string | undefined;
    readonly rowIndex?: number | undefined;
    readonly expected?: string | undefined;
    readonly actual?: string | undefined;
  } = {},
): ReportMismatch {
  return Object.freeze({
    kind,
    reportId,
    column: extra.column,
    rowIndex: extra.rowIndex,
    expected: extra.expected,
    actual: extra.actual,
    message,
  });
}

/** Maps a typed M-053 report result into the parity snapshot shape. */
export function snapshotFromReportQuery(
  result: ReportQueryResult,
): ReportSnapshot {
  if (result.availability === "structured-deferral") {
    return Object.freeze({
      reportId: result.reportId,
      status: "structured-deferral",
      rowCount: 0,
      totals: Object.freeze({}),
    });
  }
  return Object.freeze({
    reportId: result.reportId,
    status: result.status,
    rowCount: result.rows.length,
    totals: Object.freeze({ ...result.totals }),
    integrity: Object.freeze({ ...result.integrity }),
    rows: Object.freeze(
      result.rows.map((row) => Object.freeze({ ...row.values })),
    ),
  });
}

function readTotals(
  value: unknown,
  field: string,
): Readonly<Record<string, string>> {
  const record = requireRecord(value, field);
  const totals: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry !== "string") {
      failInvalid(`${field}.${key}`, "must be an exact decimal string.");
    }
    totals[key] = entry;
  }
  return Object.freeze(totals);
}

function readRows(
  value: unknown,
  field: string,
): readonly Readonly<Record<string, string | null>>[] {
  return Object.freeze(
    requireArray(value, field).map((row, index) => {
      const cells = requireRecord(row, `${field}[${index}]`);
      const values: Record<string, string | null> = {};
      for (const [key, cell] of Object.entries(cells)) {
        if (cell !== null && typeof cell !== "string") {
          failInvalid(`${field}[${index}].${key}`, "must be a string or null.");
        }
        values[key] = cell;
      }
      return Object.freeze(values);
    }),
  );
}

function readIntegrity(
  value: unknown,
  field: string,
): Readonly<Record<string, number>> {
  const record = requireRecord(value, field);
  const counters: Record<string, number> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry !== "number" || !Number.isSafeInteger(entry)) {
      failInvalid(`${field}.${key}`, "must be a safe integer counter.");
    }
    counters[key] = entry;
  }
  return Object.freeze(counters);
}

function readExpectation(
  value: unknown,
  field: string,
): GoldenReportExpectation {
  const record = requireRecord(value, field);
  const status = requireString(record["status"], `${field}.status`);
  if (status !== "ok" && status !== "no-data") {
    failInvalid(`${field}.status`, "must be ok or no-data.");
  }
  const integrity =
    record["integrity"] === undefined
      ? undefined
      : readIntegrity(record["integrity"], `${field}.integrity`);
  const rows =
    record["rows"] === undefined
      ? undefined
      : readRows(record["rows"], `${field}.rows`);
  return Object.freeze({
    status,
    rowCount: requireNonNegativeInteger(record["rowCount"], `${field}.rowCount`),
    totals: readTotals(record["totals"], `${field}.totals`),
    ...(integrity === undefined ? {} : { integrity }),
    ...(rows === undefined ? {} : { rows }),
  });
}

function readFixture(value: unknown, field: string): GoldenReportFixture {
  const record = requireRecord(value, field);
  return Object.freeze({
    reportId: requireString(record["reportId"], `${field}.reportId`),
    expected: readExpectation(record["expected"], `${field}.expected`),
  });
}

function readSnapshot(value: unknown, field: string): ReportSnapshot {
  const record = requireRecord(value, field);
  const status = requireString(record["status"], `${field}.status`);
  if (status !== "ok" && status !== "no-data" && status !== "structured-deferral") {
    failInvalid(`${field}.status`, "must be ok, no-data or structured-deferral.");
  }
  const integrity =
    record["integrity"] === undefined
      ? undefined
      : readIntegrity(record["integrity"], `${field}.integrity`);
  const rows =
    record["rows"] === undefined
      ? undefined
      : readRows(record["rows"], `${field}.rows`);
  return Object.freeze({
    reportId: requireString(record["reportId"], `${field}.reportId`),
    status,
    rowCount: requireNonNegativeInteger(record["rowCount"], `${field}.rowCount`),
    totals: readTotals(record["totals"], `${field}.totals`),
    ...(integrity === undefined ? {} : { integrity }),
    ...(rows === undefined ? {} : { rows }),
  });
}

function compareRows(
  reportId: string,
  expected: readonly Readonly<Record<string, string | null>>[],
  actual: readonly Readonly<Record<string, string | null>>[],
): readonly ReportMismatch[] {
  const mismatches: ReportMismatch[] = [];
  if (expected.length !== actual.length) {
    mismatches.push(
      mismatch(
        "row-count-mismatch",
        reportId,
        "The report exposes a different number of rows than the golden fixture.",
        { expected: String(expected.length), actual: String(actual.length) },
      ),
    );
  }
  const rowCount = Math.min(expected.length, actual.length);
  for (let index = 0; index < rowCount; index += 1) {
    const expectedRow = expected[index];
    const actualRow = actual[index];
    if (expectedRow === undefined || actualRow === undefined) continue;
    const columns = new Set([
      ...Object.keys(expectedRow),
      ...Object.keys(actualRow),
    ]);
    for (const column of [...columns].sort(compareText)) {
      const expectedCell = expectedRow[column] ?? null;
      const actualCell = actualRow[column] ?? null;
      if (expectedCell !== actualCell) {
        mismatches.push(
          mismatch("row-value", reportId, "A report cell differs from the golden fixture.", {
            column,
            rowIndex: index,
            expected: expectedCell === null ? "null" : expectedCell,
            actual: actualCell === null ? "null" : actualCell,
          }),
        );
      }
    }
  }
  return Object.freeze(mismatches);
}

export function compareReportSnapshot(
  fixture: unknown,
  snapshot: unknown,
): ReportComparison {
  const readFixtureValue = readFixture(fixture, "fixture");
  const readSnapshotValue = readSnapshot(snapshot, "snapshot");
  const reportId = readFixtureValue.reportId;
  const mismatches: ReportMismatch[] = [];
  const expected = readFixtureValue.expected;
  if (readSnapshotValue.reportId !== reportId) {
    mismatches.push(
      mismatch(
        "missing-report",
        reportId,
        "The measured snapshot belongs to a different report.",
        { expected: reportId, actual: readSnapshotValue.reportId },
      ),
    );
  }
  if (readSnapshotValue.status !== expected.status) {
    mismatches.push(
      mismatch(
        "status",
        reportId,
        "The report status differs from the golden fixture.",
        { expected: expected.status, actual: readSnapshotValue.status },
      ),
    );
  }
  if (readSnapshotValue.rowCount !== expected.rowCount) {
    mismatches.push(
      mismatch(
        "row-count",
        reportId,
        "The report row count differs from the golden fixture.",
        {
          expected: String(expected.rowCount),
          actual: String(readSnapshotValue.rowCount),
        },
      ),
    );
  }
  const totalColumns = new Set([
    ...Object.keys(expected.totals),
    ...Object.keys(readSnapshotValue.totals),
  ]);
  for (const column of [...totalColumns].sort(compareText)) {
    const expectedValue = expected.totals[column];
    const actualValue = readSnapshotValue.totals[column];
    if (expectedValue === undefined) {
      mismatches.push(
        mismatch(
          "extra-total",
          reportId,
          "The report exposes a total that the golden fixture does not declare.",
          { column, actual: actualValue },
        ),
      );
      continue;
    }
    if (actualValue === undefined) {
      mismatches.push(
        mismatch(
          "missing-total",
          reportId,
          "The golden fixture declares a total the report did not produce.",
          { column, expected: expectedValue },
        ),
      );
      continue;
    }
    if (!CANONICAL_DECIMAL.test(expectedValue)) {
      mismatches.push(
        mismatch(
          "non-canonical-decimal",
          reportId,
          "The golden fixture total is not a canonical decimal string.",
          { column, expected: expectedValue, actual: actualValue },
        ),
      );
    }
    if (!CANONICAL_DECIMAL.test(actualValue)) {
      mismatches.push(
        mismatch(
          "non-canonical-decimal",
          reportId,
          "The measured total is not a canonical decimal string.",
          { column, expected: expectedValue, actual: actualValue },
        ),
      );
    }
    if (expectedValue !== actualValue) {
      mismatches.push(
        mismatch(
          "total-value",
          reportId,
          "The exact decimal total differs; tolerance is zero.",
          { column, expected: expectedValue, actual: actualValue },
        ),
      );
    }
  }
  const expectedIntegrity = expected.integrity;
  if (expectedIntegrity !== undefined) {
    const actualIntegrity = readSnapshotValue.integrity ?? {};
    const keys = new Set([
      ...Object.keys(expectedIntegrity),
      ...Object.keys(actualIntegrity),
    ]);
    for (const key of [...keys].sort(compareText)) {
      const expectedValue = expectedIntegrity[key];
      const actualValue = actualIntegrity[key];
      if (expectedValue === undefined) {
        mismatches.push(
          mismatch(
            "extra-integrity",
            reportId,
            "The report exposes an integrity counter the fixture does not declare.",
            { column: key, actual: actualValue === undefined ? undefined : String(actualValue) },
          ),
        );
      } else if (actualValue === undefined) {
        mismatches.push(
          mismatch(
            "missing-integrity",
            reportId,
            "The golden fixture declares an integrity counter the report did not produce.",
            { column: key, expected: String(expectedValue) },
          ),
        );
      } else if (expectedValue !== actualValue) {
        mismatches.push(
          mismatch(
            "integrity-value",
            reportId,
            "An integrity counter differs from the golden fixture.",
            {
              column: key,
              expected: String(expectedValue),
              actual: String(actualValue),
            },
          ),
        );
      }
    }
  }
  const expectedRows = expected.rows;
  if (expectedRows !== undefined) {
    mismatches.push(
      ...compareRows(reportId, expectedRows, readSnapshotValue.rows ?? []),
    );
  }
  return Object.freeze({
    reportId,
    passed: mismatches.length === 0,
    mismatches: Object.freeze(mismatches),
  });
}

export function summarizeReportComparisons(
  comparisons: readonly ReportComparison[],
  mismatches: readonly ReportMismatch[] = comparisons.flatMap(
    (comparison) => comparison.mismatches,
  ),
): ReportComparisonSummary {
  const passed = comparisons.filter((comparison) => comparison.passed).length;
  const failed = comparisons.length - passed;
  return Object.freeze({
    total: comparisons.length,
    passed,
    failed,
    ok: failed === 0 && mismatches.length === 0,
    comparisons: Object.freeze([...comparisons]),
    mismatches: Object.freeze([...mismatches]),
  });
}

export function compareReportFixtures(input: {
  readonly fixtures: readonly unknown[];
  readonly snapshots: readonly unknown[];
}): ReportComparisonSummary {
  const record = requireRecord(input, "input");
  const fixtures = requireArray(record["fixtures"], "fixtures").map(
    (value, index) => readFixture(value, `fixtures[${index}]`),
  );
  const snapshots = requireArray(record["snapshots"], "snapshots").map(
    (value, index) => readSnapshot(value, `snapshots[${index}]`),
  );
  const snapshotByReport = new Map<string, ReportSnapshot>();
  const diagnostics: ReportMismatch[] = [];
  for (const snapshot of snapshots) {
    if (snapshotByReport.has(snapshot.reportId)) {
      diagnostics.push(
        mismatch(
          "unexpected-report",
          snapshot.reportId,
          "The same report was measured more than once.",
        ),
      );
      continue;
    }
    snapshotByReport.set(snapshot.reportId, snapshot);
  }
  const fixtureIds = new Set(fixtures.map((fixture) => fixture.reportId));
  for (const snapshot of snapshots) {
    if (!fixtureIds.has(snapshot.reportId)) {
      diagnostics.push(
        mismatch(
          "unexpected-report",
          snapshot.reportId,
          "A measured report has no golden fixture.",
        ),
      );
    }
  }
  const comparisons: ReportComparison[] = [];
  for (const fixture of fixtures) {
    const snapshot = snapshotByReport.get(fixture.reportId);
    if (snapshot === undefined) {
      comparisons.push(
        Object.freeze({
          reportId: fixture.reportId,
          passed: false,
          mismatches: Object.freeze([
            mismatch(
              "missing-report",
              fixture.reportId,
              "The golden fixture has no measured report snapshot.",
            ),
          ]),
        }),
      );
      continue;
    }
    comparisons.push(compareReportSnapshot(fixture, snapshot));
  }
  return summarizeReportComparisons(comparisons, [
    ...comparisons.flatMap((comparison) => comparison.mismatches),
    ...diagnostics,
  ]);
}

export async function runReportComparison(
  input: RunReportComparisonInput,
): Promise<ReportComparisonSummary> {
  const record = requireRecord(input, "input");
  const logger = resolveParityLogger(record["logger"] as ParityLogger | undefined);
  const fixtures = requireArray(record["fixtures"], "fixtures").map(
    (value, index) => readFixture(value, `fixtures[${index}]`),
  );
  const execute = record["execute"];
  if (typeof execute !== "function") {
    failInvalid("execute", "must be a function returning a report snapshot.");
  }
  logParityMarker(logger, PARITY_LOG_MARKERS.report);
  const snapshots: ReportSnapshot[] = [];
  for (const fixture of fixtures) {
    const snapshot = await (
      execute as (fixture: GoldenReportFixture) => Promise<ReportSnapshot>
    )(fixture);
    snapshots.push(readSnapshot(snapshot, "snapshot"));
  }
  return compareReportFixtures({ fixtures, snapshots });
}
