// START_CONTRACT: buildParityGate
// INPUTS: Typed coverage, scenario, report, security and reconciliation results.
// OUTPUTS: One typed parity gate result with actionable, secret-free failures.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed stage results.
// INVARIANT: Pure aggregation: no logging, no writes, no side effects; any failed stage fails the gate.
// END_CONTRACT: buildParityGate

import { failInvalid, requireRecord } from "./contract";
import type { CoverageReport } from "./coverage";
import type { ReconciliationReport } from "./reconciliation";
import type { ReportComparisonSummary } from "./reports";
import type { ScenarioRunSummary } from "./scenarios";
import type { SecuritySuiteResult } from "./security";

export type ParityStageId =
  | "coverage"
  | "scenarios"
  | "reports"
  | "security"
  | "reconciliation";

export interface ParityGateInput {
  readonly coverage: CoverageReport;
  readonly scenarios: ScenarioRunSummary;
  readonly reports: ReportComparisonSummary;
  readonly security: SecuritySuiteResult;
  readonly reconciliation: ReconciliationReport;
}

export type ParityFailureCode =
  | "coverage-diagnostic"
  | "scenario-difference"
  | "report-mismatch"
  | "security-failure"
  | "reconciliation-discrepancy";

export interface ParityGateFailure {
  readonly stage: ParityStageId;
  readonly code: ParityFailureCode;
  readonly subject: string;
  readonly message: string;
  readonly remediation: string;
}

export interface ParityGateStageResult {
  readonly stage: ParityStageId;
  readonly passed: boolean;
  readonly failureCount: number;
}

export interface ParityGateResult {
  readonly passed: boolean;
  readonly stages: readonly ParityGateStageResult[];
  readonly failures: readonly ParityGateFailure[];
  readonly summary: Readonly<{
    readonly coverageText: string;
    readonly scenariosPassed: number;
    readonly scenariosTotal: number;
    readonly reportsPassed: number;
    readonly reportsTotal: number;
    readonly securityPassed: number;
    readonly securityTotal: number;
    readonly reconciliationMatched: number;
    readonly reconciliationExpected: number;
  }>;
}

function gateFailure(
  stage: ParityStageId,
  code: ParityFailureCode,
  subject: string,
  message: string,
  remediation: string,
): ParityGateFailure {
  return Object.freeze({ stage, code, subject, message, remediation });
}

function listed(values: readonly string[], limit = 5): string {
  const head = values.slice(0, limit).join(", ");
  return values.length > limit ? `${head} (+${values.length - limit} more)` : head;
}

export function buildParityGate(input: ParityGateInput): ParityGateResult {
  const record = requireRecord(input, "gate");
  const coverage = record["coverage"] as CoverageReport | undefined;
  const scenarios = record["scenarios"] as ScenarioRunSummary | undefined;
  const reports = record["reports"] as ReportComparisonSummary | undefined;
  const security = record["security"] as SecuritySuiteResult | undefined;
  const reconciliation = record["reconciliation"] as ReconciliationReport | undefined;
  if (coverage === undefined || typeof coverage.passed !== "boolean") {
    failInvalid("coverage", "must be a coverage report.");
  }
  if (scenarios === undefined || typeof scenarios.ok !== "boolean") {
    failInvalid("scenarios", "must be a scenario run summary.");
  }
  if (reports === undefined || typeof reports.ok !== "boolean") {
    failInvalid("reports", "must be a report comparison summary.");
  }
  if (security === undefined || typeof security.ok !== "boolean") {
    failInvalid("security", "must be a security suite result.");
  }
  if (reconciliation === undefined || typeof reconciliation.passed !== "boolean") {
    failInvalid("reconciliation", "must be a reconciliation report.");
  }

  const failures: ParityGateFailure[] = [];
  for (const diagnostic of coverage.diagnostics) {
    const subject =
      diagnostic.object === undefined
        ? "coverage"
        : `${diagnostic.object.metadataType}.${diagnostic.object.nameRu}`;
    failures.push(
      gateFailure(
        "coverage",
        "coverage-diagnostic",
        subject,
        `${diagnostic.code}: ${diagnostic.message}`,
        "Map the dump object to its owning M-XXX module, or record an approved exclusion with reason and approval reference.",
      ),
    );
  }
  for (const result of scenarios.results) {
    if (result.passed) continue;
    const first = result.differences[0];
    failures.push(
      gateFailure(
        "scenarios",
        "scenario-difference",
        result.scenarioId,
        first === undefined
          ? "The golden scenario produced no comparable outcome."
          : `${first.kind} at ${first.path}: ${first.message}`,
        "Align the module behaviour with the golden 1C scenario or record an approved parity change.",
      ),
    );
  }
  for (const mismatch of reports.mismatches) {
    const subject =
      mismatch.column === undefined
        ? mismatch.reportId
        : `${mismatch.reportId}.${mismatch.column}`;
    failures.push(
      gateFailure(
        "reports",
        "report-mismatch",
        subject,
        `${mismatch.kind}: ${mismatch.message}`,
        "Recompute the report from the confirmed schema; tolerance is zero.",
      ),
    );
  }
  for (const result of security.cases) {
    if (result.passed) continue;
    const first = result.failures[0];
    failures.push(
      gateFailure(
        "security",
        "security-failure",
        result.caseId,
        first === undefined
          ? "The adversarial check failed closed."
          : `${first.code}: ${first.message}`,
        "Restore the server-side authorization, redaction or log-hygiene rule; hidden UI controls are not security.",
      ),
    );
  }
  for (const discrepancy of reconciliation.discrepancies) {
    failures.push(
      gateFailure(
        "reconciliation",
        "reconciliation-discrepancy",
        `${discrepancy.objectKind}.${discrepancy.metric}`,
        `${discrepancy.kind}: ${discrepancy.message}`,
        "Reload or correct the migration extract; missing references and unbalanced totals cannot be accepted.",
      ),
    );
  }

  const stageResults: ParityGateStageResult[] = [
    Object.freeze({
      stage: "coverage",
      passed: coverage.passed && !failures.some((item) => item.stage === "coverage"),
      failureCount: failures.filter((item) => item.stage === "coverage").length,
    }),
    Object.freeze({
      stage: "scenarios",
      passed: scenarios.ok,
      failureCount: failures.filter((item) => item.stage === "scenarios").length,
    }),
    Object.freeze({
      stage: "reports",
      passed: reports.ok,
      failureCount: failures.filter((item) => item.stage === "reports").length,
    }),
    Object.freeze({
      stage: "security",
      passed: security.ok,
      failureCount: failures.filter((item) => item.stage === "security").length,
    }),
    Object.freeze({
      stage: "reconciliation",
      passed: reconciliation.passed,
      failureCount: failures.filter((item) => item.stage === "reconciliation").length,
    }),
  ];
  const coverageFailureSummary = coverage.uncovered
    .map((object) => `${object.metadataType}.${object.nameRu}`)
    .slice(0, 5);
  if (!coverage.passed && coverageFailureSummary.length > 0) {
    // Keep the gate subject list readable while the diagnostics carry every object.
    failures.push(
      gateFailure(
        "coverage",
        "coverage-diagnostic",
        "uncovered-objects",
        `Unexplained dump objects: ${listed(coverageFailureSummary)}`,
        "Cover every dump object exactly once before declaring parity.",
      ),
    );
  }

  return Object.freeze({
    passed: stageResults.every((stage) => stage.passed) && failures.length === 0,
    stages: Object.freeze(stageResults),
    failures: Object.freeze(failures),
    summary: Object.freeze({
      coverageText: coverage.coverageText,
      scenariosPassed: scenarios.passed,
      scenariosTotal: scenarios.total,
      reportsPassed: reports.passed,
      reportsTotal: reports.total,
      securityPassed: security.passed,
      securityTotal: security.total,
      reconciliationMatched: reconciliation.matched,
      reconciliationExpected: reconciliation.totalExpected,
    }),
  });
}
