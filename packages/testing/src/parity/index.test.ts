import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCoverageManifest,
  parseSupDump,
  SUP_METADATA_OBJECT_COUNT,
  type MetadataCrosswalkManifest,
} from "../../../migration/src/metadata-crosswalk/index";
import {
  REPORTING_MAX_LIMIT,
  REPORTING_PERMISSIONS,
  REPORT_GOLDEN_FIXTURES,
  buildReportingTestCalendar,
  createInMemoryReportingPorts,
  createReportingAnalytics,
  type ReportingActor,
} from "../../../domain/src/reporting/index";
import {
  GOLDEN_SCENARIOS,
  PARITY_LOG_MARKERS,
  NOOP_PARITY_LOGGER,
  InvalidParityInputError,
  ParityVerificationError,
  buildCoverageRegistry,
  buildMetadataInventory,
  buildParityGate,
  compareReportFixtures,
  compareReportSnapshot,
  compareScenarioOutcome,
  createDumpTree,
  createGoldenScenarioRunner,
  createParitySuite,
  createSecuritySuite,
  evaluateCoverage,
  inventoryReconciliationFigures,
  isParityVerificationError,
  readSupDumpTree,
  reconcileMigrationTotals,
  runReportComparison,
  runSecuritySelfTest,
  snapshotFromReportQuery,
  type CoverageReport,
  type CoverageRegistry,
  type GoldenScenario,
  type MetadataInventory,
  type ParityGateInput,
  type SecurityProbe,
  type SecurityProbeInput,
} from "./index";
import { createIdentitySecurityProbe, DEFAULT_SECURITY_CASES } from "./fixtures";

const DUMP_ROOT = join(import.meta.dir, "..", "..", "..", "..", "sup_conf_xml");
const GRAPH_INDEX = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "..",
  "docs",
  "graph-index.xml",
);

const SCENARIO_MARKER =
  "[ParityVerification][GoldenScenarioRunner][BLOCK_COMPARE_SCENARIO]";
const SECURITY_MARKER =
  "[ParityVerification][SecuritySuite][BLOCK_TEST_ISOLATION]";
const REQUIRED_MARKERS: readonly string[] = [SCENARIO_MARKER, SECURITY_MARKER];

const ALL_MARKERS = new Set<string>(Object.values(PARITY_LOG_MARKERS));

// Two-mode suite (M-056). The proprietary `sup_conf_xml/` 1C dump is deliberately excluded from
// the public repository, so every dump-derived value is loaded lazily on first use and only when
// `sup_conf_xml/ConfigDumpInfo.xml` (plus its Configuration.xml sibling) is present:
//   - dump present (local / private CI): all 30 tests execute with the real dump and unchanged
//     assertions (620 metadata objects, 621 total, 2207 directories, 2222 files, 621/621 coverage);
//   - dump absent (public repository): the four dump-dependent describes skip with an explicit
//     reason and one dedicated skipped test names the missing private dump. Golden scenarios,
//     report comparison, security and markers/log hygiene still run.
// Nothing is read from the dump at import time, so a missing dump can never crash module loading.
const DUMP_TRIGGER_FILE = join(DUMP_ROOT, "ConfigDumpInfo.xml");
const DUMP_CONFIGURATION_FILE = join(DUMP_ROOT, "Configuration.xml");
const DUMP_PRESENT =
  existsSync(DUMP_TRIGGER_FILE) && existsSync(DUMP_CONFIGURATION_FILE);

/** Exact, machine-visible reason used by the dedicated skipped test in the public repository. */
const DUMP_UNAVAILABLE_REASON =
  "sup_conf_xml dump unavailable — parity inventory/coverage/reconciliation checks require the private 1C dump";

interface DumpContext {
  readonly parsedDump: ReturnType<typeof parseSupDump>;
  readonly tree: ReturnType<typeof readSupDumpTree>;
  readonly inventory: MetadataInventory;
  readonly manifest: MetadataCrosswalkManifest;
  readonly registry: CoverageRegistry;
  readonly coverage: CoverageReport;
}

let dumpContext: DumpContext | null = null;

/**
 * Loads the read-only dump evidence once, on demand. Callers are the dump-dependent tests only;
 * the dump-independent suites never touch this function.
 */
function requireDumpContext(): DumpContext {
  if (!DUMP_PRESENT) {
    throw new Error(DUMP_UNAVAILABLE_REASON);
  }
  if (dumpContext !== null) {
    return dumpContext;
  }
  const parsedDump = parseSupDump({
    configDumpXml: readFileSync(DUMP_TRIGGER_FILE, "utf8"),
    configurationXml: readFileSync(DUMP_CONFIGURATION_FILE, "utf8"),
  });
  const tree = readSupDumpTree(DUMP_ROOT);
  const inventory = buildMetadataInventory({
    tree,
    configuration: parsedDump.configuration,
  });
  const manifest: MetadataCrosswalkManifest = buildCoverageManifest({
    parsed: parsedDump,
    graphIndexXml: readFileSync(GRAPH_INDEX, "utf8"),
  });
  const registry = buildCoverageRegistry({ manifest });
  const coverage = evaluateCoverage({
    inventory,
    registry,
    expectedTotal: SUP_METADATA_OBJECT_COUNT,
  });
  dumpContext = Object.freeze({
    parsedDump,
    tree,
    inventory,
    manifest,
    registry,
    coverage,
  });
  return dumpContext;
}

function captureLogger(): {
  readonly messages: string[];
  readonly logger: { readonly info: (message: string) => void };
} {
  const messages: string[] = [];
  return {
    messages,
    logger: Object.freeze({
      info: (message: string) => {
        messages.push(message);
      },
    }),
  };
}

function reportingActor(): ReportingActor {
  return Object.freeze({
    id: "actor-admin",
    kind: "internal",
    employerId: "tenant-sup",
    roles: Object.freeze(["administrator"]),
    permissions: Object.freeze([...REPORTING_PERMISSIONS]),
    employeeId: null,
  });
}

async function reportSnapshots() {
  const snapshots = [];
  for (const fixture of REPORT_GOLDEN_FIXTURES) {
    const calendar =
      fixture.seed.calendar ??
      buildReportingTestCalendar(fixture.period.from, fixture.period.to);
    const analytics = createReportingAnalytics({
      ports: createInMemoryReportingPorts({ ...fixture.seed, calendar }),
      clock: Object.freeze({ now: () => new Date("2024-04-01T00:00:00.000Z") }),
    });
    const result = await analytics.queries.execute(
      fixture.actor ?? reportingActor(),
      {
        reportId: fixture.reportId,
        period: fixture.period,
        filters: fixture.filters,
        limit: REPORTING_MAX_LIMIT,
      },
    );
    snapshots.push(snapshotFromReportQuery(result));
  }
  return snapshots;
}

function cloneScenario(scenario: GoldenScenario): GoldenScenario {
  return {
    ...scenario,
    given: { ...scenario.given, state: { ...scenario.given.state } },
    when: {
      ...scenario.when,
      payload: { ...scenario.when.payload },
    },
    then: {
      state: { ...scenario.then.state },
      events: [...scenario.then.events],
      errors: scenario.then.errors.map((error) => ({ ...error })),
    },
  };
}

function findScenario(id: string): GoldenScenario {
  const scenario = GOLDEN_SCENARIOS.find((entry) => entry.id === id);
  if (scenario === undefined) {
    throw new Error(`Missing scenario ${id}.`);
  }
  return scenario;
}

describe.skipIf(!DUMP_PRESENT)("M-056 dump metadata inventory", () => {
  test("enumerates the dump tree deterministically with exact per-kind counts", () => {
    const { inventory, parsedDump } = requireDumpContext();
    const second = buildMetadataInventory({
      tree: readSupDumpTree(DUMP_ROOT),
      configuration: parsedDump.configuration,
    });
    expect(second).toEqual(inventory);
    expect(inventory.schemaVersion).toBe("1.0.0");
    expect(inventory.metadataObjectTotal).toBe(620);
    expect(inventory.objectTotal).toBe(621);
    expect(inventory.objectTotal).toBe(SUP_METADATA_OBJECT_COUNT);
    expect(inventory.directoryTotal).toBe(2207);
    expect(inventory.fileTotal).toBe(2222);
    expect(inventory.kinds.length).toBe(27);
    expect(inventory.kinds.filter((kind) => kind.present).length).toBe(26);

    const counts = Object.fromEntries(
      inventory.kinds.map((kind) => [kind.metadataType, kind.objectCount]),
    );
    expect(counts).toEqual({
      AccumulationRegister: 5,
      Catalog: 31,
      ChartOfCharacteristicTypes: 2,
      CommandGroup: 3,
      CommonCommand: 12,
      CommonForm: 25,
      CommonModule: 85,
      CommonPicture: 143,
      CommonTemplate: 4,
      Constant: 25,
      DataProcessor: 33,
      Document: 18,
      DocumentJournal: 4,
      Enum: 38,
      EventSubscription: 12,
      ExchangePlan: 0,
      FilterCriterion: 1,
      FunctionalOption: 7,
      InformationRegister: 52,
      Language: 1,
      Report: 45,
      Role: 16,
      ScheduledJob: 12,
      SessionParameter: 19,
      Style: 5,
      StyleItem: 11,
      Subsystem: 11,
    });
    expect(counts["Report"]).toBe(45);
    expect(counts["ExchangePlan"]).toBe(0);
    const objects = inventory.kinds.flatMap((kind) => kind.objects);
    expect(objects).toHaveLength(620);
    expect(objects.every((object) => object.sourcePath.startsWith("sup_conf_xml/"))).toBe(true);
    expect(inventory.ignoredDirectories).toEqual([
      Object.freeze({
        path: "Ext",
        reason: "ignored-directory",
        nestedDirectoryCount: 2,
        fileCount: 12,
      }),
    ]);
    expect(inventory.configurationObject).toEqual({
      metadataType: "Configuration",
      nameRu: "SUP",
      sourcePath: "sup_conf_xml/Configuration.xml",
    });
  });

  test("fails closed on an unknown top-level directory", () => {
    expect(() =>
      buildMetadataInventory({
        tree: createDumpTree({
          directories: ["Catalogs", "Catalogs/Контрагенты", "Unexpected"],
          files: ["Catalogs/Контрагенты.xml", "Configuration.xml"],
        }),
        configuration: { name: "SUP", uuid: "u", version: "2.05" },
      }),
    ).toThrow(ParityVerificationError);
  });

  test("rejects a stray non-XML metadata node", () => {
    expect(() =>
      buildMetadataInventory({
        tree: createDumpTree({
          directories: ["Catalogs"],
          files: ["Catalogs/Контрагенты.bin", "Configuration.xml"],
        }),
      }),
    ).toThrow(InvalidParityInputError);
  });
});

describe.skipIf(!DUMP_PRESENT)("M-056 metadata coverage", () => {
  test("proves 621/621 coverage with zero unexplained objects", () => {
    const { coverage } = requireDumpContext();
    expect(coverage.total).toBe(621);
    expect(coverage.covered).toBe(621);
    expect(coverage.excluded).toBe(0);
    expect(coverage.unexplained).toBe(0);
    expect(coverage.coverageText).toBe("621/621");
    expect(coverage.passed).toBe(true);
    expect(coverage.diagnostics).toEqual([]);
    const perModuleTotal = coverage.perModule.reduce(
      (sum, entry) => sum + entry.count,
      0,
    );
    expect(perModuleTotal).toBe(621);
    expect(coverage.perModule.every((entry) => /^M-/.test(entry.moduleId))).toBe(
      true,
    );
    expect(
      coverage.perModule.find((entry) => entry.moduleId === "M-053")?.count,
    ).toBeGreaterThan(0);
  });

  test("fails with an uncovered object when a module assignment is removed", () => {
    const { inventory, registry } = requireDumpContext();
    const reduced: CoverageRegistry = {
      assignments: registry.assignments.slice(1),
      exclusions: registry.exclusions,
      unapprovedManifestExclusions: registry.unapprovedManifestExclusions,
    };
    const report = evaluateCoverage({
      inventory,
      registry: reduced,
      expectedTotal: SUP_METADATA_OBJECT_COUNT,
    });
    expect(report.passed).toBe(false);
    expect(report.unexplained).toBe(1);
    expect(report.covered).toBe(620);
    expect(report.coverageText).toBe("620/621");
    expect(report.uncovered).toHaveLength(1);
    expect(report.diagnostics.some((entry) => entry.code === "uncovered")).toBe(
      true,
    );
  });

  test("accepts an explicit approved exclusion and still reaches 621/621", () => {
    const { inventory, registry } = requireDumpContext();
    const removed = registry.assignments[0];
    if (removed === undefined) throw new Error("Missing assignment.");
    const excluded: CoverageRegistry = {
      assignments: registry.assignments.slice(1),
      exclusions: [
        {
          metadataType: removed.metadataType,
          nameRu: removed.nameRu,
          sourcePath: removed.sourcePath,
          reason: "Platform-only object replaced by the runtime.",
          approvalRef: "ADR-1",
        },
      ],
      unapprovedManifestExclusions: registry.unapprovedManifestExclusions,
    };
    const report = evaluateCoverage({
      inventory,
      registry: excluded,
      expectedTotal: SUP_METADATA_OBJECT_COUNT,
    });
    expect(report.passed).toBe(true);
    expect(report.covered).toBe(620);
    expect(report.excluded).toBe(1);
    expect(report.unexplained).toBe(0);
    expect(report.coverageText).toBe("621/621");
  });

  test("rejects an exclusion without reason or approval reference", () => {
    const { inventory, registry } = requireDumpContext();
    const removed = registry.assignments[0];
    if (removed === undefined) throw new Error("Missing assignment.");
    const report = evaluateCoverage({
      inventory,
      registry: {
        assignments: registry.assignments.slice(1),
        exclusions: [
          {
            metadataType: removed.metadataType,
            nameRu: removed.nameRu,
            sourcePath: removed.sourcePath,
            reason: " ",
            approvalRef: "",
          },
        ],
        unapprovedManifestExclusions: [],
      },
      expectedTotal: SUP_METADATA_OBJECT_COUNT,
    });
    expect(report.passed).toBe(false);
    const codes = report.diagnostics.map((entry) => entry.code);
    expect(codes).toContain("invalid-exclusion");
    expect(codes).toContain("missing-approval-reference");
  });

  test("detects duplicate, unknown and total-mismatch registry problems", () => {
    const { inventory, registry } = requireDumpContext();
    const first = registry.assignments[0];
    if (first === undefined) throw new Error("Missing assignment.");
    const duplicated = evaluateCoverage({
      inventory,
      registry: {
        assignments: [...registry.assignments, first],
        exclusions: [],
        unapprovedManifestExclusions: [],
      },
      expectedTotal: SUP_METADATA_OBJECT_COUNT,
    });
    expect(duplicated.passed).toBe(false);
    expect(
      duplicated.diagnostics.some((entry) => entry.code === "duplicate-coverage"),
    ).toBe(true);

    const unknown = evaluateCoverage({
      inventory,
      registry: {
        assignments: [
          ...registry.assignments,
          {
            metadataType: "Catalog",
            nameRu: "НеизвестныйОбъект",
            sourcePath: "sup_conf_xml/Catalogs/НеизвестныйОбъект.xml",
            targetModule: "M-001",
            classification: "port",
          },
        ],
        exclusions: [],
        unapprovedManifestExclusions: [],
      },
      expectedTotal: SUP_METADATA_OBJECT_COUNT,
    });
    expect(
      unknown.diagnostics.some((entry) => entry.code === "unknown-object"),
    ).toBe(true);

    const mismatch = evaluateCoverage({
      inventory,
      registry,
      expectedTotal: SUP_METADATA_OBJECT_COUNT + 1,
    });
    expect(mismatch.passed).toBe(false);
    expect(
      mismatch.diagnostics.some((entry) => entry.code === "total-mismatch"),
    ).toBe(true);
  });
});

describe("M-056 golden scenarios", () => {
  test("runs every representative active rule against real module ports", async () => {
    const suite = createParitySuite();
    const summary = await suite.runScenarios();
    expect(summary.total).toBe(GOLDEN_SCENARIOS.length);
    expect(summary.failed).toBe(0);
    expect(summary.ok).toBe(true);
    const rules = new Set(GOLDEN_SCENARIOS.map((scenario) => scenario.rule));
    for (const required of [
      "task.status-lifecycle",
      "task.done-invariants",
      "rfc.placement-release",
      "billing.zero-client-time",
      "payroll.bonus-threshold",
      "leave.accrual-revocation",
      "ledger.posting-reversal",
      "identity.permission-redaction",
      "task.client-isolation",
    ]) {
      expect(rules.has(required)).toBe(true);
    }
  });

  test("fails an altered expectation with an exact state difference", async () => {
    const suite = createParitySuite();
    const tampered = cloneScenario(findScenario("task-done-invariants-blocked"));
    (tampered.then.state as Record<string, unknown>)["status"] = "Сделано";
    const result = await suite.scenarioRunner.run(tampered);
    expect(result.passed).toBe(false);
    expect(
      result.differences.some(
        (difference) =>
          difference.path === "state.status" && difference.kind === "value",
      ),
    ).toBe(true);
  });

  test("fails an unexplained extra event and a wrong expected error code", () => {
    const scenario = findScenario("task-status-lifecycle");
    const outcome = {
      state: { ...scenario.then.state },
      events: [...scenario.then.events, "task.soft-deleted"],
      errors: [{ code: "TASKMANAGEMENT_POLICY_VIOLATION" }],
    };
    const differences = compareScenarioOutcome(scenario, outcome);
    expect(
      differences.some(
        (difference) =>
          difference.kind === "extra" && difference.path === "events[3]",
      ),
    ).toBe(true);
    expect(
      differences.some(
        (difference) =>
          difference.kind === "extra" && difference.path === "errors[0]",
      ),
    ).toBe(true);
  });

  test("fails closed when no injected port executes the operation", async () => {
    const runner = createGoldenScenarioRunner({ ports: [] });
    const result = await runner.run(findScenario("billing-zero-client-time-blocked"));
    expect(result.passed).toBe(false);
    expect(result.differences[0]?.kind).toBe("missing-port");
  });

  test("rejects duplicated scenario ids", async () => {
    const runner = createGoldenScenarioRunner({ ports: [] });
    const first = findScenario("task-status-lifecycle");
    let caught: unknown;
    try {
      await runner.runAll([first, first]);
    } catch (error) {
      caught = error;
    }
    expect(isParityVerificationError(caught)).toBe(true);
  });
});

describe("M-056 report comparison", () => {
  test("matches all M-053 golden report totals with zero tolerance", async () => {
    const snapshots = await reportSnapshots();
    const summary = compareReportFixtures({
      fixtures: REPORT_GOLDEN_FIXTURES,
      snapshots,
    });
    expect(summary.total).toBe(REPORT_GOLDEN_FIXTURES.length);
    expect(summary.failed).toBe(0);
    expect(summary.ok).toBe(true);
    expect(summary.mismatches).toEqual([]);
  });

  test("reports exact diagnostics on a tampered total", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES[0];
    if (fixture === undefined) throw new Error("Missing fixture.");
    const snapshot = (await reportSnapshots())[0];
    if (snapshot === undefined) throw new Error("Missing snapshot.");
    const tampered = {
      ...fixture,
      expected: {
        ...fixture.expected,
        totals: { ...fixture.expected.totals, billed: "1500.51" },
      },
    };
    const comparison = compareReportSnapshot(tampered, snapshot);
    expect(comparison.passed).toBe(false);
    const mismatch = comparison.mismatches.find(
      (entry) => entry.column === "billed",
    );
    expect(mismatch?.kind).toBe("total-value");
    expect(mismatch?.expected).toBe("1500.51");
    expect(mismatch?.actual).toBe(fixture.expected.totals["billed"]);
    expect(mismatch?.message).toContain("tolerance is zero");
  });

  test("rejects exponent notation even when numerically equal", () => {
    const comparison = compareReportSnapshot(
      {
        reportId: "timesheet-losses",
        expected: {
          status: "ok",
          rowCount: 1,
          totals: { billed: "1500.50" },
        },
      },
      {
        reportId: "timesheet-losses",
        status: "ok",
        rowCount: 1,
        totals: { billed: "1.5e3" },
      },
    );
    expect(comparison.passed).toBe(false);
    expect(
      comparison.mismatches.some(
        (entry) => entry.kind === "non-canonical-decimal",
      ),
    ).toBe(true);
  });

  test("runs the async comparison harness with marker-only logging", async () => {
    const snapshots = await reportSnapshots();
    const byReport = new Map(
      snapshots.map((snapshot) => [snapshot.reportId, snapshot]),
    );
    const captured = captureLogger();
    const summary = await runReportComparison({
      fixtures: REPORT_GOLDEN_FIXTURES,
      execute: async (fixture) => {
        const snapshot = byReport.get(fixture.reportId);
        if (snapshot === undefined) throw new Error("Missing snapshot.");
        return snapshot;
      },
      logger: captured.logger,
    });
    expect(summary.ok).toBe(true);
    expect(captured.messages).toEqual([PARITY_LOG_MARKERS.report]);
  });

  test("reports missing and unexpected reports", () => {
    const fixture = REPORT_GOLDEN_FIXTURES[0];
    if (fixture === undefined) throw new Error("Missing fixture.");
    const summary = compareReportFixtures({
      fixtures: [fixture],
      snapshots: [
        {
          reportId: "unknown-report",
          status: "ok",
          rowCount: 0,
          totals: {},
        },
      ],
    });
    expect(summary.ok).toBe(false);
    const kinds = summary.mismatches.map((entry) => entry.kind);
    expect(kinds).toContain("missing-report");
    expect(kinds).toContain("unexpected-report");
  });
});

describe("M-056 security suite", () => {
  test("passes every fail-closed adversarial check", async () => {
    const suite = createParitySuite();
    const result = await suite.runSecurity();
    expect(result.total).toBe(DEFAULT_SECURITY_CASES.length);
    expect(result.failed).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.marker).toBe(SECURITY_MARKER);
  });

  test("a deliberate cross-tenant regression makes the suite fail", async () => {
    const suite = createParitySuite();
    const regressed: SecurityProbe = Object.freeze({
      id: "regressed-always-allow",
      probe: async (input: SecurityProbeInput) => {
        if (input.operation === "authorize") {
          return Object.freeze({ decision: "allow" as const });
        }
        if (input.operation === "project-dto") {
          return Object.freeze({ dto: input.payload });
        }
        const logs = await createIdentitySecurityProbe().probe(input);
        return logs;
      },
    });
    const selfTest = await runSecuritySelfTest({
      suite: suite.securitySuite,
      regressedProbe: regressed,
    });
    expect(selfTest.baselinePassed).toBe(true);
    expect(selfTest.regressionDetected).toBe(true);
    expect(selfTest.passed).toBe(true);
    expect(selfTest.regressedFailureIds).toContain("cross-tenant-task-read");
    expect(selfTest.regressedFailureIds).toContain(
      "client-internal-payroll-entity",
    );
    expect(selfTest.regressedFailureIds).toContain(
      "unknown-permission-rejected",
    );
    expect(selfTest.regressedFailureIds).toContain("payload-redaction");
  });

  test("a deliberate log leak makes the security suite fail without echoing the secret", async () => {
    const suite = createSecuritySuite({
      probe: createIdentitySecurityProbe(),
      cases: DEFAULT_SECURITY_CASES.filter(
        (entry) => entry.id === "secret-free-auth-logs",
      ),
    });
    const leaked = await suite.run({
      probe: Object.freeze({
        id: "leaky-logs",
        probe: async () => ({
          logs: Object.freeze(["Bearer parity-correct-horse-battery-staple"]),
        }),
      }),
    });
    expect(leaked.ok).toBe(false);
    expect(leaked.cases[0]?.failures[0]?.code).toBe("secret-in-log");
    expect(JSON.stringify(leaked)).not.toContain(
      "parity-correct-horse-battery-staple",
    );
  });

  test("a deliberate redaction regression fails with secret-in-dto", async () => {
    const suite = createSecuritySuite({
      probe: createIdentitySecurityProbe(),
      cases: DEFAULT_SECURITY_CASES.filter(
        (entry) => entry.id === "payload-redaction",
      ),
    });
    const redactionCase = DEFAULT_SECURITY_CASES.find(
      (entry) => entry.id === "payload-redaction",
    );
    const leaked = await suite.run({
      probe: Object.freeze({
        id: "leaky-dto",
        probe: async () => ({ dto: redactionCase?.input.payload }),
      }),
    });
    expect(leaked.ok).toBe(false);
    expect(leaked.cases[0]?.failures.some((failure) => failure.code === "secret-in-dto")).toBe(
      true,
    );
  });
});

describe.skipIf(!DUMP_PRESENT)("M-056 migration reconciliation", () => {
  test("matches the imported counts and totals exactly", () => {
    const expected = inventoryReconciliationFigures(requireDumpContext().inventory);
    const report = reconcileMigrationTotals({
      expected,
      imported: expected,
    });
    expect(report.passed).toBe(true);
    expect(report.matched).toBe(expected.length);
    expect(report.discrepancies).toEqual([]);
    expect(report.totalExpected).toBe(31);
    expect(report.totalImported).toBe(31);
  });

  test("classifies missing, extra and value mismatch with zero tolerance", () => {
    const expected = inventoryReconciliationFigures(requireDumpContext().inventory);
    const imported = expected.slice(1).map((figure) => ({ ...figure }));
    const first = expected[0];
    if (first === undefined) throw new Error("Missing figure.");
    const mismatch = {
      ...first,
      value: String(Number(first.value) + 1),
    };
    imported[0] = mismatch;
    const report = reconcileMigrationTotals({
      expected,
      imported: [...imported, { objectKind: "Ghost", metric: "object-count", value: "1" }],
    });
    expect(report.passed).toBe(false);
    const kinds = report.discrepancies.map((entry) => entry.kind);
    expect(kinds).toContain("missing");
    expect(kinds).toContain("extra");
    expect(kinds).toContain("value-mismatch");
  });

  test("rejects duplicated figures and non-canonical numbers", () => {
    const expected = inventoryReconciliationFigures(requireDumpContext().inventory);
    const first = expected[0];
    if (first === undefined) throw new Error("Missing figure.");
    const duplicated = reconcileMigrationTotals({
      expected: [first, first],
      imported: [first],
    });
    expect(duplicated.passed).toBe(false);
    expect(
      duplicated.discrepancies.some((entry) => entry.kind === "duplicate-figure"),
    ).toBe(true);

    const nonCanonical = reconcileMigrationTotals({
      expected: [{ objectKind: "Catalog", metric: "object-count", value: "31.0" }],
      imported: [{ objectKind: "Catalog", metric: "object-count", value: "31.00" }],
    });
    expect(nonCanonical.passed).toBe(false);
    expect(
      nonCanonical.discrepancies.some((entry) => entry.kind === "value-mismatch"),
    ).toBe(true);
  });
});

describe.skipIf(!DUMP_PRESENT)("M-056 parity gate", () => {
  async function passingInputs(): Promise<ParityGateInput> {
    const { coverage, inventory } = requireDumpContext();
    const suite = createParitySuite();
    const snapshots = await reportSnapshots();
    return {
      coverage,
      scenarios: await suite.runScenarios(),
      reports: compareReportFixtures({
        fixtures: REPORT_GOLDEN_FIXTURES,
        snapshots,
      }),
      security: await suite.runSecurity(),
      reconciliation: reconcileMigrationTotals({
        expected: inventoryReconciliationFigures(inventory),
        imported: inventoryReconciliationFigures(inventory),
      }),
    };
  }

  test("aggregates every passing stage into one typed gate result", async () => {
    const inputs = await passingInputs();
    const gate = buildParityGate(inputs);
    expect(gate.passed).toBe(true);
    expect(gate.failures).toEqual([]);
    expect(gate.stages.map((stage) => stage.stage)).toEqual([
      "coverage",
      "scenarios",
      "reports",
      "security",
      "reconciliation",
    ]);
    expect(gate.stages.every((stage) => stage.passed)).toBe(true);
    expect(gate.summary.coverageText).toBe("621/621");
    expect(gate.summary.scenariosPassed).toBe(gate.summary.scenariosTotal);
    expect(gate.summary.securityPassed).toBe(gate.summary.securityTotal);
    expect(Object.isFrozen(gate)).toBe(true);
  });

  test("fails with actionable failures when coverage is incomplete", async () => {
    const inputs = await passingInputs();
    const { inventory, registry } = requireDumpContext();
    const uncovered = evaluateCoverage({
      inventory,
      registry: {
        assignments: registry.assignments.slice(1),
        exclusions: [],
        unapprovedManifestExclusions: [],
      },
      expectedTotal: SUP_METADATA_OBJECT_COUNT,
    });
    const gate = buildParityGate({ ...inputs, coverage: uncovered });
    expect(gate.passed).toBe(false);
    expect(gate.stages[0]?.passed).toBe(false);
    const failure = gate.failures.find((entry) => entry.stage === "coverage");
    expect(failure?.code).toBe("coverage-diagnostic");
    expect(failure?.remediation).toContain("approved exclusion");
  });

  test("fails for scenario, report, security and reconciliation differences", async () => {
    const inputs = await passingInputs();
    const tamperedScenario = cloneScenario(findScenario("rfc-placement-to-work"));
    (tamperedScenario.then.state as Record<string, unknown>)["targetStatus"] =
      "Закрыт";
    const tamperedReport = {
      ...REPORT_GOLDEN_FIXTURES[0],
      expected: {
        status: "ok" as const,
        rowCount: 1,
        totals: { billed: "0.00" },
      },
    };
    const regressedProbe: SecurityProbe = Object.freeze({
      id: "regressed-allow",
      probe: async (input: SecurityProbeInput) =>
        input.operation === "authorize"
          ? Object.freeze({ decision: "allow" as const })
          : createIdentitySecurityProbe().probe(input),
    });
    const security = await createSecuritySuite({
      probe: regressedProbe,
      cases: DEFAULT_SECURITY_CASES,
    }).run();
    const reconciliation = reconcileMigrationTotals({
      expected: [{ objectKind: "Catalog", metric: "object-count", value: "31" }],
      imported: [{ objectKind: "Catalog", metric: "object-count", value: "30" }],
    });
    const gate = buildParityGate({
      coverage: inputs.coverage,
      scenarios: await createParitySuite().scenarioRunner.runAll([
        tamperedScenario,
      ]),
      reports: compareReportFixtures({
        fixtures: [tamperedReport],
        snapshots: await reportSnapshots(),
      }),
      security,
      reconciliation,
    });
    expect(gate.passed).toBe(false);
    const stages = new Set(gate.failures.map((entry) => entry.stage));
    expect(stages).toContain("scenarios");
    expect(stages).toContain("reports");
    expect(stages).toContain("security");
    expect(stages).toContain("reconciliation");
    for (const failure of gate.failures) {
      expect(failure.remediation.length).toBeGreaterThan(10);
    }
  });
});

describe("M-056 markers and log hygiene", () => {
  test("emits the required markers and never logs values or identities", async () => {
    const captured = captureLogger();
    const suite = createParitySuite({ logger: captured.logger });
    await suite.runScenarios();
    await suite.runSecurity();
    await suite.runScenarios();
    for (const marker of REQUIRED_MARKERS) {
      expect(captured.messages as readonly string[]).toContain(marker);
    }
    for (const message of captured.messages) {
      expect(ALL_MARKERS.has(message)).toBe(true);
    }
    const serialized = captured.messages.join("\n");
    for (const forbidden of [
      "parity-correct-horse-battery-staple",
      "Bearer ",
      "7700000000",
      "100000",
      "private discussion",
      "vault://",
      "tenant-1",
      "cp-1",
      "user-admin",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  test("the parity suite exposes a marker-only gate and typed errors", async () => {
    const suite = createParitySuite();
    expect(suite.marker).toBe(PARITY_LOG_MARKERS.gate);
    expect(NOOP_PARITY_LOGGER.info("x")).toBeUndefined();
    let caught: unknown;
    try {
      buildMetadataInventory({
        tree: createDumpTree({ directories: [], files: ["bogus.xml"] }),
      });
    } catch (error) {
      caught = error;
    }
    expect(isParityVerificationError(caught)).toBe(true);
    expect((caught as ParityVerificationError).code).toBe(
      "PARITYVERIFICATION_INVALID_INPUT",
    );
  });
});

// Public-repository mode: one dedicated skipped test states the exact missing-dump reason so the
// skip is machine-visible instead of an unexplained green run. It is not registered when the dump
// exists, keeping the local suite at exactly the original 30 executing tests.
if (!DUMP_PRESENT) {
  describe("M-056 dump-dependent checks (public repository)", () => {
    test.skip(DUMP_UNAVAILABLE_REASON, () => {
      // Intentionally empty: the skipped test itself is the evidence that private dump checks ran nowhere.
    });
  });
}

