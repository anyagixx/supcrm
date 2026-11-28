// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Run metadata coverage, golden 1C scenarios, report comparisons, security tests and
//          migration reconciliation, then aggregate one typed parity gate result.
// SCOPE: Read-only dump inventory and coverage (621/621 with explicit approved exclusions), a typed
//        golden-scenario runner over injected module ports (task lifecycle/Done invariants, RFC
//        placement/release, billing zero-client-time, payroll bonus threshold, leave
//        accrual/revocation, ledger posting/reversal, permission/redaction, client isolation), exact
//        M-053 report-total comparison with zero tolerance, fail-closed adversarial security checks
//        with a deliberate-regression self-test, typed migration reconciliation (missing/extra/value
//        mismatch), and a pure parity gate aggregator. Marker-only logging; no writes.
// DEPENDS: M-005 metadata crosswalk manifest; M-006 migration reconciliation evidence; the read-only
//          sup_conf_xml dump tree; the public APIs of M-003, M-021, M-022, M-028, M-030, M-031,
//          M-032 and M-053 through injected ports and adapters.
// LINKS: docs/modules/M-056.xml; docs/verification/V-M-056.xml; UC-008, UC-016, UC-018,
//        UC-020, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// buildMetadataInventory/readSupDumpTree -> deterministic per-kind dump inventory (621 objects).
// buildCoverageRegistry/evaluateCoverage -> module-or-approved-exclusion coverage report.
// createGoldenScenarioRunner -> typed given/when/then scenario comparison with exact diffs.
// compareReportSnapshot/runReportComparison -> exact M-053 report totals, zero tolerance.
// createSecuritySuite/runSecuritySelfTest -> fail-closed adversarial security checks and regression proof.
// reconcileMigrationTotals -> typed missing/extra/value-mismatch migration classification.
// buildParityGate -> one typed gate result over coverage, scenarios, reports, security and reconciliation.
// createParitySuite -> composition root over the injected module ports, security probe and logger.
// createParityScenarioPorts -> real module adapters (tasks, RFC, identity, billing, payroll, leave service/calculators, ledger).
// GOLDEN_SCENARIOS -> representative active-rule fixtures, each with exact expected outcomes.
// DEFAULT_SECURITY_CASES/createIdentitySecurityProbe -> adversarial cases over real M-003 logic.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-056 initial implementation. Dump evidence (read-only sup_conf_xml, never written):
// - 27 declared metadata kinds, 26 present; 620 metadata objects plus Configuration = 621 objects,
//   2207 directories and 2222 files; AccumulationRegister 5, Catalog 31, Document 18,
//   InformationRegister 52, Enum 38, Report 45, DataProcessor 33, CommonModule 85, ScheduledJob 12,
//   Role 16, Constant 25, ChartOfCharacteristicTypes 2, CommandGroup 3, CommonCommand 12,
//   ExchangePlan 0 (absent), CommonForm 25, CommonPicture 143, CommonTemplate 4, DocumentJournal 4,
//   EventSubscription 12, FilterCriterion 1, FunctionalOption 7, Language 1, SessionParameter 19,
//   Style 5, StyleItem 11, Subsystem 11. `Ext` is the only ignored dump directory.
// - M-005 owns the fail-closed crosswalk: 621 objects, 0 unclassified, 0 approved exclusions, 31
//   target modules; M-056 re-derives the registry and hardens the completeness report.
// 2026-11-28 | Golden scenarios bind the real modules: M-022 TaskService lifecycle/Done/client
// projection, M-021 pure RFC transition policy, M-031 posting zero-client-time guard, M-032 bonus
// allocator threshold, M-028 accrual/payable formulas, M-030 posting/reversal, M-003 policy and
// projection. Report comparison consumes M-053 REPORT_GOLDEN_FIXTURES through the harness.
// 2026-11-28 | Leave parity covers both the accrual/payable formulas and the real M-028 revocation
// workflow (approved movement reversal, balance restoration, 7-day lead guard).
// 2026-11-28 | Deferred, explicitly: 1C print/layout parity, PostgreSQL-backed migration counts
// (injected figures only) and the thirty-five M-053 structured-deferral reports.
// END_CHANGE_SUMMARY

import {
  PARITY_LOG_MARKERS,
  PARITY_SCHEMA_VERSION,
  NOOP_PARITY_LOGGER,
  ParityVerificationError,
  InvalidParityInputError,
  ParityPolicyViolationError,
  isParityVerificationError,
  logParityMarker,
  resolveParityLogger,
  type ParityLogger,
} from "./contract";
import {
  buildMetadataInventory,
  DEFAULT_IGNORED_DUMP_DIRECTORIES,
  METADATA_KINDS,
  type BuildMetadataInventoryInput,
  type MetadataInventory,
} from "./inventory";
import { createDumpTree, readSupDumpTree } from "./dump-tree";
import {
  buildCoverageRegistry,
  coverageObjectKey,
  evaluateCoverage,
  type ApprovedCoverageExclusion,
  type CoverageAssignment,
  type CoverageRegistry,
  type CoverageReport,
  type EvaluateCoverageInput,
} from "./coverage";
import {
  compareReportFixtures,
  compareReportSnapshot,
  runReportComparison,
  snapshotFromReportQuery,
  summarizeReportComparisons,
  type GoldenReportFixture,
  type ReportComparison,
  type ReportComparisonSummary,
  type ReportSnapshot,
} from "./reports";
import {
  compareScenarioOutcome,
  createGoldenScenarioRunner,
  type GoldenScenario,
  type GoldenScenarioRunner,
  type ScenarioCommand,
  type ScenarioDifference,
  type ScenarioErrorExpectation,
  type ScenarioExpectation,
  type ScenarioGiven,
  type ScenarioModulePort,
  type ScenarioOutcome,
  type ScenarioRunResult,
  type ScenarioRunSummary,
} from "./scenarios";
import {
  createSecuritySuite,
  runSecuritySelfTest,
  type SecurityCase,
  type SecurityCaseResult,
  type SecurityFailure,
  type SecurityProbe,
  type SecurityProbeInput,
  type SecurityProbeObservation,
  type SecuritySelfTestResult,
  type SecuritySuite,
  type SecuritySuiteResult,
} from "./security";
import {
  reconcileMigrationTotals,
  type ReconciliationDiscrepancy,
  type ReconciliationFigure,
  type ReconciliationInput,
  type ReconciliationReport,
} from "./reconciliation";
import {
  buildParityGate,
  type ParityFailureCode,
  type ParityGateFailure,
  type ParityGateInput,
  type ParityGateResult,
  type ParityGateStageResult,
  type ParityStageId,
} from "./gate";
import {
  createIdentitySecurityProbe,
  createParityScenarioPorts,
  DEFAULT_SECURITY_CASES,
} from "./fixtures";
import { GOLDEN_SCENARIOS, inventoryReconciliationFigures } from "./golden-scenarios";

export {
  PARITY_LOG_MARKERS,
  PARITY_SCHEMA_VERSION,
  NOOP_PARITY_LOGGER,
  ParityVerificationError,
  InvalidParityInputError,
  ParityPolicyViolationError,
  isParityVerificationError,
  logParityMarker,
  resolveParityLogger,
  buildMetadataInventory,
  DEFAULT_IGNORED_DUMP_DIRECTORIES,
  METADATA_KINDS,
  createDumpTree,
  readSupDumpTree,
  buildCoverageRegistry,
  coverageObjectKey,
  evaluateCoverage,
  compareReportFixtures,
  compareReportSnapshot,
  runReportComparison,
  snapshotFromReportQuery,
  summarizeReportComparisons,
  compareScenarioOutcome,
  createGoldenScenarioRunner,
  createSecuritySuite,
  runSecuritySelfTest,
  reconcileMigrationTotals,
  buildParityGate,
  createIdentitySecurityProbe,
  createParityScenarioPorts,
  DEFAULT_SECURITY_CASES,
  GOLDEN_SCENARIOS,
  inventoryReconciliationFigures,
};
export type {
  ParityLogger,
  BuildMetadataInventoryInput,
  MetadataInventory,
  ApprovedCoverageExclusion,
  CoverageAssignment,
  CoverageRegistry,
  CoverageReport,
  EvaluateCoverageInput,
  GoldenReportFixture,
  ReportComparison,
  ReportComparisonSummary,
  ReportSnapshot,
  GoldenScenario,
  GoldenScenarioRunner,
  ScenarioCommand,
  ScenarioDifference,
  ScenarioErrorExpectation,
  ScenarioExpectation,
  ScenarioGiven,
  ScenarioModulePort,
  ScenarioOutcome,
  ScenarioRunResult,
  ScenarioRunSummary,
  SecurityCase,
  SecurityCaseResult,
  SecurityFailure,
  SecurityProbe,
  SecurityProbeInput,
  SecurityProbeObservation,
  SecuritySelfTestResult,
  SecuritySuite,
  SecuritySuiteResult,
  ReconciliationDiscrepancy,
  ReconciliationFigure,
  ReconciliationInput,
  ReconciliationReport,
  ParityFailureCode,
  ParityGateFailure,
  ParityGateInput,
  ParityGateResult,
  ParityGateStageResult,
  ParityStageId,
};

export interface CreateParitySuiteOptions {
  readonly ports?: readonly ScenarioModulePort[];
  readonly securityProbe?: SecurityProbe;
  readonly securityCases?: readonly SecurityCase[];
  readonly logger?: ParityLogger;
}

/** Composition root: one parity suite over injected module ports and the real security probe. */
export interface ParitySuite {
  readonly scenarioRunner: GoldenScenarioRunner;
  readonly securitySuite: SecuritySuite;
  readonly runScenarios: (
    scenarios?: readonly GoldenScenario[],
  ) => Promise<ScenarioRunSummary>;
  readonly runSecurity: () => Promise<SecuritySuiteResult>;
  readonly securitySelfTest: (regressedProbe: SecurityProbe) => Promise<SecuritySelfTestResult>;
  readonly coverage: (input: EvaluateCoverageInput) => CoverageReport;
  readonly reports: (
    fixtures: readonly GoldenReportFixture[],
    snapshots: readonly ReportSnapshot[],
  ) => ReportComparisonSummary;
  readonly reconciliation: (input: ReconciliationInput) => ReconciliationReport;
  readonly gate: (input: ParityGateInput) => ParityGateResult;
  readonly marker: string;
}

// START_CONTRACT: createParitySuite
// INPUTS: Optional scenario ports, security probe/cases and a marker-only logger.
// OUTPUTS: A frozen suite exposing every parity stage plus the aggregated gate.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed options; stage errors surface as typed results.
// INVARIANT: Only fixed markers are logged; the gate is pure and has no writer side effects.
// END_CONTRACT: createParitySuite
export function createParitySuite(
  options: CreateParitySuiteOptions = {},
): ParitySuite {
  const logger = resolveParityLogger(options.logger ?? NOOP_PARITY_LOGGER);
  const scenarioRunner = createGoldenScenarioRunner({
    ports: options.ports ?? createParityScenarioPorts(),
    logger,
  });
  const securitySuite = createSecuritySuite({
    probe: options.securityProbe ?? createIdentitySecurityProbe(),
    cases: options.securityCases ?? DEFAULT_SECURITY_CASES,
    logger,
  });
  return Object.freeze({
    scenarioRunner,
    securitySuite,
    runScenarios: async (scenarios: readonly GoldenScenario[] = GOLDEN_SCENARIOS) => {
      logParityMarker(logger, PARITY_LOG_MARKERS.gate);
      return scenarioRunner.runAll(scenarios);
    },
    runSecurity: async () => securitySuite.run(),
    securitySelfTest: async (regressedProbe: SecurityProbe) =>
      runSecuritySelfTest({ suite: securitySuite, regressedProbe }),
    coverage: (input: EvaluateCoverageInput) => evaluateCoverage(input),
    reports: (
      fixtures: readonly GoldenReportFixture[],
      snapshots: readonly ReportSnapshot[],
    ) => compareReportFixtures({ fixtures, snapshots }),
    reconciliation: (input: ReconciliationInput) =>
      reconcileMigrationTotals(input),
    gate: (input: ParityGateInput) => buildParityGate(input),
    marker: PARITY_LOG_MARKERS.gate,
  });
}
