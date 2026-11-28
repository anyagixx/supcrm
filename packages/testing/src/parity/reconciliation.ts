// START_CONTRACT: reconcileMigrationTotals
// INPUTS: Expected 1C figures and imported migration figures as exact numeric strings.
// OUTPUTS: Typed missing/extra/value-mismatch classification with zero tolerance.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed figures or duplicated keys.
// INVARIANT: Only an exact match on every expected figure can pass.
// END_CONTRACT: reconcileMigrationTotals

import {
  compareText,
  requireArray,
  requireRecord,
  requireString,
} from "./contract";

const CANONICAL_NUMBER = /^-?\d+(?:\.\d+)?$/;

export interface ReconciliationFigure {
  readonly objectKind: string;
  readonly metric: string;
  /** Exact integer or decimal string; never a JavaScript number. */
  readonly value: string;
}

export interface ReconciliationInput {
  readonly expected: readonly ReconciliationFigure[];
  readonly imported: readonly ReconciliationFigure[];
}

export type ReconciliationDiscrepancyKind =
  | "missing"
  | "extra"
  | "value-mismatch"
  | "duplicate-figure"
  | "non-canonical-number";

export interface ReconciliationDiscrepancy {
  readonly kind: ReconciliationDiscrepancyKind;
  readonly objectKind: string;
  readonly metric: string;
  readonly expected: string | undefined;
  readonly actual: string | undefined;
  readonly message: string;
}

export interface ReconciliationReport {
  readonly totalExpected: number;
  readonly totalImported: number;
  readonly matched: number;
  readonly discrepancies: readonly ReconciliationDiscrepancy[];
  readonly passed: boolean;
}

function readFigure(value: unknown, field: string): ReconciliationFigure {
  const record = requireRecord(value, field);
  return Object.freeze({
    objectKind: requireString(record["objectKind"], `${field}.objectKind`),
    metric: requireString(record["metric"], `${field}.metric`),
    value: requireString(record["value"], `${field}.value`),
  });
}

function figureKey(figure: ReconciliationFigure): string {
  return `${figure.objectKind}\u0000${figure.metric}`;
}

function discrepancy(
  kind: ReconciliationDiscrepancyKind,
  figure: { readonly objectKind: string; readonly metric: string },
  message: string,
  expected?: string,
  actual?: string,
): ReconciliationDiscrepancy {
  return Object.freeze({
    kind,
    objectKind: figure.objectKind,
    metric: figure.metric,
    expected,
    actual,
    message,
  });
}

export function reconcileMigrationTotals(
  input: ReconciliationInput,
): ReconciliationReport {
  const record = requireRecord(input, "reconciliation");
  const expected = requireArray(record["expected"], "expected").map(
    (value, index) => readFigure(value, `expected[${index}]`),
  );
  const imported = requireArray(record["imported"], "imported").map(
    (value, index) => readFigure(value, `imported[${index}]`),
  );
  const discrepancies: ReconciliationDiscrepancy[] = [];
  const expectedByKey = new Map<string, ReconciliationFigure>();
  for (const figure of expected) {
    const key = figureKey(figure);
    if (expectedByKey.has(key)) {
      discrepancies.push(
        discrepancy(
          "duplicate-figure",
          figure,
          "The expected figure list repeats the same object kind and metric.",
        ),
      );
      continue;
    }
    expectedByKey.set(key, figure);
  }
  const importedByKey = new Map<string, ReconciliationFigure>();
  for (const figure of imported) {
    const key = figureKey(figure);
    if (importedByKey.has(key)) {
      discrepancies.push(
        discrepancy(
          "duplicate-figure",
          figure,
          "The imported figure list repeats the same object kind and metric.",
        ),
      );
      continue;
    }
    importedByKey.set(key, figure);
  }

  let matched = 0;
  for (const [key, figure] of expectedByKey) {
    const importedFigure = importedByKey.get(key);
    if (!CANONICAL_NUMBER.test(figure.value)) {
      discrepancies.push(
        discrepancy(
          "non-canonical-number",
          figure,
          "The expected figure is not an exact integer or decimal string.",
          figure.value,
        ),
      );
      continue;
    }
    if (importedFigure === undefined) {
      discrepancies.push(
        discrepancy(
          "missing",
          figure,
          "The imported data has no figure for this expected object kind and metric.",
          figure.value,
        ),
      );
      continue;
    }
    if (!CANONICAL_NUMBER.test(importedFigure.value)) {
      discrepancies.push(
        discrepancy(
          "non-canonical-number",
          figure,
          "The imported figure is not an exact integer or decimal string.",
          figure.value,
          importedFigure.value,
        ),
      );
      continue;
    }
    if (figure.value !== importedFigure.value) {
      discrepancies.push(
        discrepancy(
          "value-mismatch",
          figure,
          "The imported figure differs from the expected 1C figure; tolerance is zero.",
          figure.value,
          importedFigure.value,
        ),
      );
      continue;
    }
    matched += 1;
  }
  for (const [key, figure] of importedByKey) {
    if (!expectedByKey.has(key)) {
      discrepancies.push(
        discrepancy(
          "extra",
          figure,
          "The imported data contains a figure the expected 1C totals do not declare.",
          undefined,
          figure.value,
        ),
      );
    }
  }
  discrepancies.sort(
    (left, right) =>
      compareText(left.objectKind, right.objectKind) ||
      compareText(left.metric, right.metric) ||
      compareText(left.kind, right.kind),
  );
  return Object.freeze({
    totalExpected: expected.length,
    totalImported: imported.length,
    matched,
    discrepancies: Object.freeze(discrepancies),
    passed: discrepancies.length === 0 && matched === expectedByKey.size,
  });
}
