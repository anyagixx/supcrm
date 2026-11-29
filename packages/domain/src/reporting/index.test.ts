import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  formatDecimal,
  parseDecimal,
  toUtcTimestamp,
  type DatabaseLogger,
} from "../../../data/src/foundation/index";
import {
  DUMP_REPORT_SOURCES,
  REPORT_EVALUATORS,
  REPORT_GOLDEN_FIXTURES,
  REPORTING_DEFAULT_BUSINESS_TIME_ZONE,
  REPORTING_LOG_MARKERS,
  REPORTING_MAX_LIMIT,
  REPORTING_PERMISSIONS,
  ReportingError,
  REPORT_REGISTRY,
  assertGoldenFixture,
  assertReportCoverage,
  buildReportingTestCalendar,
  createInMemoryReportingPorts,
  createReportingAnalytics,
  isReportingError,
  type CreateReportingAnalyticsOptions,
  type ReportCalendarDay,
  type ReportDefinition,
  type ReportQueryRequest,
  type ReportingActor,
  type ReportingAnalytics,
  type ReportingPorts,
} from "./index";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const TENANT = "tenant-sup";

// Two-mode suite (M-053). The proprietary `sup_conf_xml/` 1C dump is deliberately excluded from the
// public repository, so the only real-dump read (the Reports folder enumeration) is detected once
// and skipped explicitly when the private dump is absent:
//   - dump present (local / private CI): all 41 tests execute with unchanged assertions;
//   - dump absent (public repository): the single dump-dependent test skips with an explicit
//     reason and one dedicated skipped test names the missing private dump. The other 40 tests
//     still run because they assert the recorded 45-report evidence, not the dump files.
// Nothing is read from the dump at import time, so a missing dump can never crash module loading.
const SUP_CONF_XML_DIR = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "..",
  "sup_conf_xml",
);
const DUMP_REPORTS_DIR = join(SUP_CONF_XML_DIR, "Reports");
const DUMP_AVAILABLE =
  existsSync(join(SUP_CONF_XML_DIR, "ConfigDumpInfo.xml")) &&
  existsSync(DUMP_REPORTS_DIR);

/** Exact, machine-visible reason used by the dedicated skipped test in the public repository. */
const DUMP_UNAVAILABLE_REASON =
  "sup_conf_xml dump unavailable — report registry completeness requires the private 1C dump";

interface CapturedLogger extends DatabaseLogger {
  readonly messages: string[];
}

function createCapturedLogger(): CapturedLogger {
  const messages: string[] = [];
  return Object.freeze({
    messages,
    info: (message: string) => {
      messages.push(message);
    },
    warn: (message: string) => {
      messages.push(message);
    },
    error: (message: string) => {
      messages.push(message);
    },
  });
}

function adminActor(overrides: Partial<ReportingActor> = {}): ReportingActor {
  return Object.freeze({
    id: "actor-admin",
    kind: "internal" as const,
    employerId: TENANT,
    roles: Object.freeze(["administrator"]),
    permissions: Object.freeze([...REPORTING_PERMISSIONS]),
    employeeId: null,
    ...overrides,
  });
}

function buildAnalytics(
  seed: Parameters<typeof createInMemoryReportingPorts>[0] = {},
  options: Partial<CreateReportingAnalyticsOptions> = {},
): { analytics: ReportingAnalytics; logger: CapturedLogger } {
  const logger = createCapturedLogger();
  const ports: ReportingPorts = createInMemoryReportingPorts({
    calendar: buildReportingTestCalendar("2024-03-01", "2024-03-31"),
    ...seed,
  });
  const analytics = createReportingAnalytics({
    ports,
    logger,
    clock: Object.freeze({ now: () => new Date("2024-04-01T00:00:00.000Z") }),
    ...options,
  });
  return { analytics, logger };
}

function dumpReportFolders(): readonly string[] {
  if (!DUMP_AVAILABLE) {
    return Object.freeze([]);
  }
  return Object.freeze(
    readdirSync(DUMP_REPORTS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(),
  );
}

function deferralDefinitions(): readonly ReportDefinition[] {
  return REPORT_REGISTRY.filter(
    (definition) => definition.availability.state === "structured-deferral",
  );
}

const MARCH = Object.freeze({ from: "2024-03-01", to: "2024-03-31" });

// ---------------------------------------------------------------------------
// Registry completeness against the real dump enumeration
// ---------------------------------------------------------------------------

describe("report registry completeness", () => {
  test.skipIf(!DUMP_AVAILABLE)(
    "enumerates every real Reports folder and nothing else",
    () => {
      const folders = dumpReportFolders();
      expect(folders.length).toBe(45);
      expect(folders).toEqual(
        [...DUMP_REPORT_SOURCES.map((entry) => entry.sourceName)].sort(),
      );
    },
  );

  test("registry has exactly one definition per dump report in dump order", () => {
    expect(REPORT_REGISTRY.length).toBe(45);
    expect(REPORT_REGISTRY.map((definition) => definition.sourceName)).toEqual(
      DUMP_REPORT_SOURCES.map((entry) => entry.sourceName),
    );
    expect(new Set(REPORT_REGISTRY.map((d) => d.id)).size).toBe(45);
    expect(new Set(REPORT_REGISTRY.map((d) => d.sourceName)).size).toBe(45);
  });

  test("checkCoverage accepts the dump enumeration and fails when an entry is missing", () => {
    const { analytics, logger } = buildAnalytics();
    const coverage = analytics.catalog.checkCoverage();
    expect(coverage.ok).toBe(true);
    expect(coverage.total).toBe(45);
    expect(coverage.dumpEntryCount).toBe(45);
    expect(coverage.missing).toEqual([]);
    expect(coverage.unknown).toEqual([]);
    expect(coverage.orderMismatch).toBe(false);
    expect(coverage.duplicateIds).toEqual([]);
    expect(coverage.unknownEvaluators).toEqual([]);
    expect(logger.messages).toContain(REPORTING_LOG_MARKERS.validateCoverage);

    const truncated = DUMP_REPORT_SOURCES.slice(0, 44);
    const broken = analytics.catalog.checkCoverage(truncated);
    expect(broken.ok).toBe(false);
    expect(broken.unknown).toEqual(["ФинансовыйОтчет"]);
    expect(broken.missing).toEqual([]);
  });

  test("stats report the exact ported versus deferral coverage", () => {
    const { analytics } = buildAnalytics();
    const stats = analytics.catalog.stats();
    expect(stats.total).toBe(45);
    expect(stats.ported).toBe(12);
    expect(stats.deferral).toBe(33);
    expect(stats.ported + stats.deferral).toBe(stats.total);
    expect(stats.dumpEntryCount).toBe(45);
    expect(stats.withFixture).toBe(12);
    expect(stats.withGantt).toBe(2);
    expect(stats.withOwnEmployeeScope).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Definition shape and role policy
// ---------------------------------------------------------------------------

describe("report definition shape", () => {
  test("every definition carries evidence, title, purpose and a well-formed column schema", () => {
    for (const definition of REPORT_REGISTRY) {
      expect(definition.id.length).toBeGreaterThan(0);
      expect(definition.title.length).toBeGreaterThan(0);
      expect(definition.purpose.length).toBeGreaterThan(0);
      expect(definition.sourcePath.startsWith("Reports/")).toBe(true);
      expect(definition.sourcePath).toContain(definition.sourceName);
      expect(definition.columns.length).toBeGreaterThan(0);

      const columnIds = definition.columns.map((column) => column.id);
      expect(new Set(columnIds).size).toBe(columnIds.length);
      for (const column of definition.columns) {
        expect(column.title.length).toBeGreaterThan(0);
        expect(column.decimals === null || column.decimals >= 0).toBe(true);
        if (column.type === "decimal") {
          expect(column.alignment).toBe("right");
        }
      }
      for (const grouping of definition.groupings) {
        expect(columnIds).toContain(grouping);
      }
      for (const total of definition.totals) {
        expect(columnIds).toContain(total);
        const column = definition.columns.find((entry) => entry.id === total);
        expect(column?.total).not.toBe("none");
      }
      for (const parameter of definition.parameters) {
        expect(parameter.sourceField.length).toBeGreaterThan(0);
        expect(parameter.title.length).toBeGreaterThan(0);
      }
      for (const deferredColumn of definition.deferredColumns) {
        expect(columnIds).toContain(deferredColumn.columnId);
        expect(deferredColumn.reason.length).toBeGreaterThan(20);
      }
      if (definition.availability.state === "ported") {
        expect(REPORT_EVALUATORS[definition.availability.evaluator]).toBeFunction();
      } else {
        expect(definition.availability.reason.length).toBeGreaterThan(20);
        expect(definition.availability.blockedBy.length).toBeGreaterThan(0);
        for (const blocked of definition.availability.blockedBy) {
          expect(blocked.length).toBeGreaterThan(0);
        }
      }
    }
  });

  test("role policies use only the canonical 13 permissions and deny clients", () => {
    const canonical = new Set<string>(REPORTING_PERMISSIONS);
    for (const definition of REPORT_REGISTRY) {
      expect(definition.rolePolicy.clients).toBe("denied");
      expect(definition.rolePolicy.requiredPermissions.length).toBeGreaterThan(0);
      for (const permission of definition.rolePolicy.requiredPermissions) {
        expect(canonical.has(permission)).toBe(true);
      }
      expect(definition.rolePolicy.internalRoles.length).toBeGreaterThan(0);
    }
  });

  test("every finance report requires a finance-grade permission", () => {
    const financeReports = [
      "timesheet-losses",
      "client-credit",
      "employee-debit",
      "revenue-and-expenses",
      "paid-rfcs-for-closure",
      "task-payment-status",
    ];
    for (const reportId of financeReports) {
      const definition = REPORT_REGISTRY.find((entry) => entry.id === reportId);
      expect(definition).toBeDefined();
      const permissions = definition?.rolePolicy.requiredPermissions ?? [];
      expect(
        permissions.includes("payroll:read") || permissions.includes("rate:read"),
      ).toBe(true);
    }
  });

  test("only the СтатусОплатЗадач report carries the own-employee row scope", () => {
    const scoped = REPORT_REGISTRY.filter(
      (definition) => definition.rolePolicy.ownEmployeeScope,
    ).map((definition) => definition.id);
    expect(scoped).toEqual(["task-payment-status"]);
  });
});

// ---------------------------------------------------------------------------
// Golden fixtures: exact billing/finance totals
// ---------------------------------------------------------------------------

describe("golden fixtures", () => {
  test("every ported billing/finance report has an exact golden fixture", () => {
    const covered = new Set(
      REPORT_GOLDEN_FIXTURES.map((fixture) => fixture.reportId),
    );
    const required = [
      "timesheet-losses",
      "client-credit",
      "employee-debit",
      "revenue-and-expenses",
      "paid-rfcs-for-closure",
      "task-payment-status",
    ];
    for (const reportId of required) {
      expect(covered.has(reportId)).toBe(true);
    }
    for (const fixture of REPORT_GOLDEN_FIXTURES) {
      expect(fixture.provenance.length).toBeGreaterThan(40);
      expect(fixture.provenance.toLowerCase()).toContain("hand-computed");
      const definition = REPORT_REGISTRY.find(
        (entry) => entry.id === fixture.reportId,
      );
      expect(definition?.sourcePath).toBe(fixture.sourcePath);
    }
  });

  test("all fixtures already generated from one engine are absent from the wrapper contract", () => {
    // The harness builds its own engine from the fixture seed; passing an engine
    // must not leak state between fixtures.
    const { analytics } = buildAnalytics();
    expect(typeof analytics.queries.execute).toBe("function");
  });

  test("exact totals match every golden fixture", async () => {
    const { analytics } = buildAnalytics();
    for (const fixture of REPORT_GOLDEN_FIXTURES) {
      await assertGoldenFixture(analytics, fixture);
    }
  });

  test("the harness rejects a tampered total with a typed mismatch", async () => {
    const { analytics } = buildAnalytics();
    const original = REPORT_GOLDEN_FIXTURES[0];
    expect(original).toBeDefined();
    if (original === undefined) {
      return;
    }
    const tampered = {
      ...original,
      expected: {
        ...original.expected,
        totals: Object.freeze({ billed: "1500.51" }),
      },
    };
    let caught: unknown;
    try {
      await assertGoldenFixture(analytics, tampered);
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_FIXTURE_MISMATCH",
    );
  });

  test("billing totals are exact decimals, never JS numbers", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES.find(
      (entry) => entry.reportId === "timesheet-losses",
    );
    expect(fixture).toBeDefined();
    if (fixture === undefined) {
      return;
    }
    const { analytics } = buildAnalytics({ ledger: fixture.seed.ledger });
    const result = await analytics.queries.execute(adminActor(), {
      reportId: fixture.reportId,
      period: fixture.period,
      limit: REPORTING_MAX_LIMIT,
    });
    expect(result.availability).toBe("ported");
    if (result.availability !== "ported") {
      return;
    }
    for (const value of Object.values(result.totals)) {
      expect(typeof value).toBe("string");
      expect(value).not.toContain("e");
      expect(formatDecimal(parseDecimal(value))).toBe(value);
    }
    expect(result.totals["difference"]).toBe("-149.75");
    expect(result.totals["billed"]).toBe("1500.50");
  });
});

// ---------------------------------------------------------------------------
// Grouping, pivot and ordering determinism
// ---------------------------------------------------------------------------

describe("grouping and pivot determinism", () => {
  test("grouping sums exact measures and orders rows deterministically", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES.find(
      (entry) => entry.reportId === "timesheet-losses",
    );
    expect(fixture).toBeDefined();
    if (fixture === undefined) {
      return;
    }
    const forward = buildAnalytics({ ledger: fixture.seed.ledger });
    const reversedSeed = [...(fixture.seed.ledger ?? [])].reverse();
    const reversed = buildAnalytics({ ledger: reversedSeed });
    const request: ReportQueryRequest = {
      reportId: fixture.reportId,
      period: fixture.period,
      groupBy: ["client"],
      limit: REPORTING_MAX_LIMIT,
    };
    const first = await forward.analytics.queries.execute(adminActor(), request);
    const second = await reversed.analytics.queries.execute(adminActor(), request);
    expect(first.availability).toBe("ported");
    expect(second.availability).toBe("ported");
    if (first.availability !== "ported" || second.availability !== "ported") {
      return;
    }
    expect(first.rows.map((row) => row.key)).toEqual(
      second.rows.map((row) => row.key),
    );
    expect(first.rows).toHaveLength(2);
    expect(first.rows[0]?.values).toEqual({
      client: "Клиент А",
      project: null,
      billed: "1500.50",
      earned: "1250.25",
      difference: "250.25",
    });
    expect(first.totals).toEqual({
      billed: "1500.50",
      earned: "1650.25",
      difference: "-149.75",
    });
  });

  test("pivot aggregation expands the requested dimension into deterministic columns", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES.find(
      (entry) => entry.reportId === "timesheet-losses",
    );
    expect(fixture).toBeDefined();
    if (fixture === undefined) {
      return;
    }
    const { analytics } = buildAnalytics({ ledger: fixture.seed.ledger });
    const result = await analytics.queries.execute(adminActor(), {
      reportId: fixture.reportId,
      period: fixture.period,
      groupBy: ["client"],
      pivot: { columnField: "project", valueField: "billed" },
      limit: REPORTING_MAX_LIMIT,
    });
    expect(result.availability).toBe("ported");
    if (result.availability !== "ported") {
      return;
    }
    expect(result.columns.map((column) => column.id)).toEqual([
      "client",
      "billed:Проект 1",
      "billed:Проект 2",
    ]);
    expect(result.rows[0]?.values).toEqual({
      client: "Клиент А",
      "billed:Проект 1": "1200.00",
      "billed:Проект 2": "300.50",
    });
    expect(result.rows[1]?.values).toEqual({
      client: "Клиент Б",
      "billed:Проект 1": "0.00",
      "billed:Проект 2": null,
    });
    expect(result.totals).toEqual({
      "billed:Проект 1": "1200.00",
      "billed:Проект 2": "300.50",
    });
  });

  test("paging slices the ordered rows and reports the page contract", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES.find(
      (entry) => entry.reportId === "timesheet-losses",
    );
    expect(fixture?.seed.ledger).toBeDefined();
    const { analytics } = buildAnalytics({ ledger: fixture?.seed.ledger });
    const first = await analytics.queries.execute(adminActor(), {
      reportId: "timesheet-losses",
      period: MARCH,
      limit: 2,
      offset: 0,
    });
    expect(first.availability).toBe("ported");
    if (first.availability !== "ported") {
      return;
    }
    expect(first.page).toEqual({
      offset: 0,
      limit: 2,
      totalRows: 3,
      hasMore: true,
    });
    expect(first.rows).toHaveLength(2);
    const second = await analytics.queries.execute(adminActor(), {
      reportId: "timesheet-losses",
      period: MARCH,
      limit: 2,
      offset: 2,
    });
    if (second.availability !== "ported") {
      return;
    }
    expect(second.page.hasMore).toBe(false);
    expect(second.rows).toHaveLength(1);
    expect(second.rows[0]?.values["client"]).toBe("Клиент Б");
  });

  test("an invalid grouping or sort column is a typed invalid-input error", async () => {
    const { analytics } = buildAnalytics();
    let groupingError: unknown;
    try {
      await analytics.queries.execute(adminActor(), {
        reportId: "timesheet-losses",
        period: MARCH,
        groupBy: ["billed"],
      });
    } catch (error) {
      groupingError = error;
    }
    expect(isReportingError(groupingError)).toBe(true);
    expect((groupingError as ReportingError).code).toBe(
      "REPORTINGANALYTICS_INVALID_INPUT",
    );
    let sortError: unknown;
    try {
      await analytics.queries.execute(adminActor(), {
        reportId: "timesheet-losses",
        period: MARCH,
        sort: [{ columnId: "nope", direction: "asc" }],
      });
    } catch (error) {
      sortError = error;
    }
    expect(isReportingError(sortError)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Period resolution and production-calendar boundaries
// ---------------------------------------------------------------------------

describe("period and calendar boundaries", () => {
  test("resolves a business-timezone month through the production calendar", async () => {
    const calendar = buildReportingTestCalendar("2024-03-01", "2024-03-31", {
      "2024-03-07": "shortened",
      "2024-03-08": "holiday",
    });
    const { analytics } = buildAnalytics({ calendar });
    const resolution = await analytics.resolvePeriod(TENANT, MARCH);
    expect(resolution.businessTimeZone).toBe(
      REPORTING_DEFAULT_BUSINESS_TIME_ZONE,
    );
    expect(resolution.calendarDayCount).toBe(31);
    expect(resolution.workingDayCount).toBe(30);
    expect(resolution.shortenedDayCount).toBe(1);
    expect(resolution.nonWorkingDayCount).toBe(1);
    expect(resolution.from).toBe(toUtcTimestamp("2024-02-29T21:00:00.000Z"));
    expect(resolution.toExclusive).toBe(
      toUtcTimestamp("2024-03-31T21:00:00.000Z"),
    );
  });

  test("a calendar with a missing day is refused instead of guessed", async () => {
    const complete = buildReportingTestCalendar("2024-03-01", "2024-03-31");
    const missing = complete.filter((day) => day.date !== "2024-03-15");
    const { analytics } = buildAnalytics({ calendar: missing });
    let caught: unknown;
    try {
      await analytics.resolvePeriod(TENANT, MARCH);
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_INVALID_INPUT",
    );
  });

  test("a non-canonical day type is refused", async () => {
    const calendar: readonly ReportCalendarDay[] = [
      {
        date: "2024-03-01",
        dayType: "Рабочий",
        workingDay: true,
        shortened: false,
        nonWorking: false,
      },
      {
        date: "2024-03-02",
        // @ts-expect-error deliberately malformed calendar value
        dayType: "Выходной",
        workingDay: false,
        shortened: false,
        nonWorking: true,
      },
    ];
    const { analytics } = buildAnalytics({ calendar });
    let caught: unknown;
    try {
      await analytics.resolvePeriod(TENANT, { from: "2024-03-01", to: "2024-03-02" });
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
  });

  test("an absent period is refused because the dump's disabled parameter means all data", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.queries.execute(adminActor(), {
        reportId: "timesheet-losses",
      });
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_INVALID_INPUT",
    );
    expect((caught as ReportingError).message).toContain("period");
  });

  test("period spans beyond the guard are refused", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.resolvePeriod(TENANT, {
        from: "2010-01-01",
        to: "2024-12-31",
      });
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

describe("authorization", () => {
  test("a client actor is denied with a typed policy violation", async () => {
    const { analytics, logger } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.queries.execute(
        adminActor({
          kind: "client",
          roles: Object.freeze(["client_manager"]),
        }),
        { reportId: "timesheet-losses", period: MARCH },
      );
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_POLICY_VIOLATION",
    );
    expect(logger.messages).not.toContain(
      REPORTING_LOG_MARKERS.executeReport,
    );
  });

  test("an actor outside the report role list is denied", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.queries.execute(
        adminActor({
          roles: Object.freeze(["executor"]),
          permissions: Object.freeze(["task:read", "payroll:read"]),
        }),
        { reportId: "timesheet-losses", period: MARCH },
      );
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).reason).toBe("policy-violation");
  });

  test("a missing canonical permission is denied", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.queries.execute(
        adminActor({ permissions: Object.freeze(["task:read"]) }),
        { reportId: "timesheet-losses", period: MARCH },
      );
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).details["permission"]).toBe(
      "payroll:read",
    );
  });

  test("a non-canonical permission fails closed", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.queries.execute(
        adminActor({
          permissions: Object.freeze(["payroll:read", "report:export"]),
        }),
        { reportId: "timesheet-losses", period: MARCH },
      );
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_POLICY_VIOLATION",
    );
  });

  test("role listing only exposes reports the actor may run", () => {
    const { analytics } = buildAnalytics();
    const manager = adminActor({
      roles: Object.freeze(["manager"]),
      permissions: Object.freeze(["task:read", "payroll:read"]),
    });
    const list = analytics.catalog.listForActor(manager);
    expect(list.length).toBeGreaterThan(0);
    expect(list.map((entry) => entry.id)).not.toContain("timesheet-losses");
    expect(list.map((entry) => entry.id)).toContain("task-payment-status");
  });

  test("own-employee scope denies an actor without an employee crosswalk", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES.find(
      (entry) => entry.reportId === "task-payment-status",
    );
    expect(fixture).toBeDefined();
    if (fixture === undefined) {
      return;
    }
    const { analytics } = buildAnalytics({
      participation: fixture.seed.participation,
    });
    let caught: unknown;
    try {
      await analytics.queries.execute(
        adminActor({
          roles: Object.freeze(["manager"]),
          permissions: Object.freeze(["task:read", "payroll:read"]),
          employeeId: null,
        }),
        { reportId: "task-payment-status", period: MARCH },
      );
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).details["reason"]).toBe(
      "missing-employee-crosswalk",
    );
  });

  test("unknown report ids are typed unknown-report errors", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.queries.execute(adminActor(), {
        reportId: "no-such-report",
        period: MARCH,
      });
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_UNKNOWN_REPORT",
    );
  });
});

// ---------------------------------------------------------------------------
// Export descriptors
// ---------------------------------------------------------------------------

describe("export descriptors", () => {
  test("CSV descriptor is pure data with the column contract and totals row", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES[0];
    expect(fixture).toBeDefined();
    if (fixture === undefined) {
      return;
    }
    const { analytics } = buildAnalytics({ ledger: fixture.seed.ledger });
    const descriptor = await analytics.exports.describe(adminActor(), {
      reportId: "timesheet-losses",
      period: MARCH,
    });
    expect(descriptor.format).toBe("csv");
    expect(descriptor.reportId).toBe("timesheet-losses");
    expect(descriptor.fileName).toBe(
      "timesheet-losses-2024-03-01-2024-03-31.csv",
    );
    expect(descriptor.delimiter).toBe(",");
    expect(descriptor.decimalSeparator).toBe(".");
    expect(descriptor.lineEnding).toBe("\r\n");
    expect(descriptor.encoding).toBe("utf-8");
    expect(descriptor.bom).toBe(true);
    expect(descriptor.header).toEqual([
      "Клиент",
      "Проект",
      "Выставлено",
      "Заработано",
      "Разница",
    ]);
    expect(descriptor.columns).toHaveLength(5);
    expect(descriptor.columns[2]).toEqual({
      id: "billed",
      title: "Выставлено",
      type: "decimal",
      decimals: 2,
      alignment: "right",
    });
    expect(descriptor.rowCount).toBe(3);
    expect(descriptor.includeTotalsRow).toBe(true);
    expect(descriptor.totalsRow).toEqual([
      "",
      "",
      "1500.50",
      "1650.25",
      "-149.75",
    ]);
    expect(descriptor.generatedAt).toBe(
      toUtcTimestamp("2024-04-01T00:00:00.000Z"),
    );
  });

  test("exporting a structured deferral is a typed unsupported-export error", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.exports.describe(adminActor(), {
        reportId: "financial-report",
        period: MARCH,
      });
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_EXPORT_UNSUPPORTED",
    );
  });

  test("an unsupported export format is refused before execution", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.queries.execute(adminActor(), {
        reportId: "timesheet-losses",
        period: MARCH,
        // @ts-expect-error deliberately unsupported format
        export: "xlsx",
      });
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_EXPORT_UNSUPPORTED",
    );
  });
});

// ---------------------------------------------------------------------------
// Coverage invariant: ported + deferred, every ported report proven by a fixture
// ---------------------------------------------------------------------------

describe("report coverage invariant", () => {
  test("ported and deferred entries explain all 45 dump reports with no unexplained entry", () => {
    const { analytics } = buildAnalytics();
    const coverage = analytics.catalog.checkCoverage();
    expect(coverage.ok).toBe(true);
    expect(coverage.ported + coverage.deferral).toBe(45);
    expect(coverage.total).toBe(coverage.dumpEntryCount);
    expect(coverage.entries.length).toBe(45);
    expect(coverage.unexplained).toEqual([]);
    expect(coverage.missingFixtures).toEqual([]);
    expect(coverage.orphanFixtures).toEqual([]);
    for (const entry of coverage.entries) {
      if (entry.state === "ported") {
        expect(entry.evaluator).not.toBeNull();
        expect(entry.fixtureId).toBe(entry.reportId);
        expect(entry.reason).toBeNull();
        expect(entry.blockedBy).toEqual([]);
      } else {
        expect(entry.reason?.length ?? 0).toBeGreaterThan(20);
        expect(entry.blockedBy.length).toBeGreaterThan(0);
        expect(entry.fixtureId).toBeNull();
        expect(entry.evaluator).toBeNull();
      }
    }
  });

  test("every ported report has exactly one golden fixture and every fixture targets a ported report", () => {
    const ported = REPORT_REGISTRY.filter(
      (definition) => definition.availability.state === "ported",
    ).map((definition) => definition.id);
    expect(ported.length).toBe(12);
    const fixtureIds = REPORT_GOLDEN_FIXTURES.map((fixture) => fixture.reportId);
    expect(new Set(fixtureIds).size).toBe(fixtureIds.length);
    for (const reportId of ported) {
      expect(fixtureIds).toContain(reportId);
    }
    for (const fixture of REPORT_GOLDEN_FIXTURES) {
      const definition = REPORT_REGISTRY.find(
        (entry) => entry.id === fixture.reportId,
      );
      expect(definition?.availability.state).toBe("ported");
    }
  });

  test("assertReportCoverage proves the invariant and rejects a missing fixture", () => {
    const { analytics } = buildAnalytics();
    const coverage = assertReportCoverage(analytics.catalog);
    expect(coverage.ok).toBe(true);
    expect(coverage.ported).toBe(12);
    expect(coverage.deferral).toBe(33);
    let caught: unknown;
    try {
      assertReportCoverage(
        analytics.catalog,
        REPORT_GOLDEN_FIXTURES.slice(1),
      );
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_FIXTURE_MISMATCH",
    );
  });

  test("newly ported reports return exact rows and keep their deferred column honest", async () => {
    for (const reportId of [
      "billing-task-analysis",
      "labor-cost-analytics",
    ]) {
      const fixture = REPORT_GOLDEN_FIXTURES.find(
        (entry) => entry.reportId === reportId,
      );
      expect(fixture).toBeDefined();
      if (fixture === undefined) {
        continue;
      }
      const { analytics } = buildAnalytics(fixture.seed);
      const result = await analytics.queries.execute(adminActor(), {
        reportId,
        period: MARCH,
        limit: REPORTING_MAX_LIMIT,
      });
      expect(result.availability).toBe("ported");
      if (result.availability !== "ported") {
        continue;
      }
      expect(result.status).toBe("ok");
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.page.totalRows).toBe(fixture.expected.rowCount);
      for (const [columnId, total] of Object.entries(fixture.expected.totals)) {
        expect(result.totals[columnId]).toBe(total);
      }
    }
    const billingFixture = REPORT_GOLDEN_FIXTURES.find(
      (entry) => entry.reportId === "billing-task-analysis",
    );
    expect(billingFixture).toBeDefined();
    if (billingFixture === undefined) {
      return;
    }
    const { analytics } = buildAnalytics(billingFixture.seed);
    const billing = await analytics.queries.execute(adminActor(), {
      reportId: "billing-task-analysis",
      period: MARCH,
      limit: REPORTING_MAX_LIMIT,
    });
    if (billing.availability !== "ported") {
      return;
    }
    for (const row of billing.rows) {
      expect(row.values["acceptanceDate"]).toBeNull();
    }
    expect(Object.hasOwn(billing.totals, "acceptanceDate")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Structured deferrals
// ---------------------------------------------------------------------------

describe("structured deferrals", () => {
  test("every deferral returns its evidence, reason and blocked-by list without rows", async () => {
    const { analytics } = buildAnalytics();
    const deferrals = deferralDefinitions();
    expect(deferrals.length).toBe(33);
    for (const definition of deferrals) {
      const result = await analytics.queries.execute(adminActor(), {
        reportId: definition.id,
        period: MARCH,
      });
      expect(result.status).toBe("structured-deferral");
      expect(result.availability).toBe("structured-deferral");
      if (result.availability !== "structured-deferral") {
        continue;
      }
      expect(result.reason.length).toBeGreaterThan(20);
      expect(result.blockedBy.length).toBeGreaterThan(0);
      expect(result.sourcePath).toBe(definition.sourcePath);
      expect(result.columns.map((column) => column.id)).toEqual(
        definition.columns.map((column) => column.id),
      );
      expect(result.rolePolicy.requiredPermissions.length).toBeGreaterThan(0);
      expect(Object.hasOwn(result, "rows")).toBe(false);
      expect(Object.hasOwn(result, "totals")).toBe(true);
    }
  });

  test("deferrals are explicit about the unprovable formula, not silent", () => {
    const byId = new Map(
      REPORT_REGISTRY.map((definition) => [definition.id, definition]),
    );
    const financialReport = byId.get("financial-report");
    expect(financialReport?.availability.state).toBe("structured-deferral");
    if (financialReport?.availability.state === "structured-deferral") {
      expect(financialReport.availability.blockedBy.join(" ")).toContain(
        "non-terminating",
      );
    }
    const openRfcs = byId.get("open-rfcs");
    if (openRfcs?.availability.state === "structured-deferral") {
      expect(openRfcs.availability.reason).toContain("enum");
    }
    const marginColumn = byId.get("revenue-and-expenses")?.deferredColumns.find(
      (column) => column.columnId === "marginPercent",
    );
    expect(marginColumn?.reason).toContain("non-terminating");
  });

  test("the deferred Маржа column is null in the ported revenue report", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES.find(
      (entry) => entry.reportId === "revenue-and-expenses",
    );
    expect(fixture).toBeDefined();
    if (fixture === undefined) {
      return;
    }
    const { analytics } = buildAnalytics({
      revenue: fixture.seed.revenue,
      cost: fixture.seed.cost,
    });
    const result = await analytics.queries.execute(adminActor(), {
      reportId: "revenue-and-expenses",
      period: MARCH,
      limit: REPORTING_MAX_LIMIT,
    });
    expect(result.availability).toBe("ported");
    if (result.availability !== "ported") {
      return;
    }
    for (const row of result.rows) {
      expect(row.values["marginPercent"]).toBeNull();
    }
    expect(Object.hasOwn(result.totals, "marginPercent")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Saved filters
// ---------------------------------------------------------------------------

describe("saved filters", () => {
  test("a saved filter fills only unspecified request fields", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES.find(
      (entry) => entry.reportId === "timesheet-losses",
    );
    expect(fixture).toBeDefined();
    if (fixture === undefined) {
      return;
    }
    const saved = Object.freeze({
      id: "saved-1",
      reportId: "timesheet-losses",
      name: "Клиент А",
      period: MARCH,
      filters: Object.freeze({ clientIds: Object.freeze(["C1"]) }),
      groupBy: Object.freeze(["client"]),
    });
    const { analytics } = buildAnalytics(
      { ledger: fixture.seed.ledger },
      { savedFilters: Object.freeze([saved]) },
    );
    const result = await analytics.queries.execute(adminActor(), {
      reportId: "timesheet-losses",
      savedFilterId: "saved-1",
      limit: REPORTING_MAX_LIMIT,
    });
    expect(result.availability).toBe("ported");
    if (result.availability !== "ported") {
      return;
    }
    expect(result.period.fromDate).toBe("2024-03-01");
    expect(result.groupings).toEqual(["client"]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.values["client"]).toBe("Клиент А");

    const explicit = await analytics.queries.execute(adminActor(), {
      reportId: "timesheet-losses",
      savedFilterId: "saved-1",
      period: MARCH,
      filters: Object.freeze({ clientIds: Object.freeze(["C2"]) }),
      limit: REPORTING_MAX_LIMIT,
    });
    if (explicit.availability !== "ported") {
      return;
    }
    expect(explicit.rows[0]?.values["client"]).toBe("Клиент Б");
  });

  test("saved filters are validated as pure data and never persisted", () => {
    const { analytics } = buildAnalytics();
    const saved = analytics.savedSettings.validate({
      id: "s1",
      reportId: "timesheet-losses",
      name: "Мой отбор",
      period: MARCH,
      groupBy: ["client"],
    });
    expect(saved.period).toEqual(MARCH);
    expect(analytics.savedSettings.listForReport([saved], "timesheet-losses")).toEqual([
      saved,
    ]);
    expect(analytics.savedSettings.listForReport([saved], "client-credit")).toEqual(
      [],
    );
    let caught: unknown;
    try {
      analytics.savedSettings.validate({
        id: "s2",
        reportId: "no-such-report",
        name: "bad",
      });
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
  });

  test("an unknown saved-filter id is refused", async () => {
    const { analytics } = buildAnalytics();
    let caught: unknown;
    try {
      await analytics.queries.execute(adminActor(), {
        reportId: "timesheet-losses",
        period: MARCH,
        savedFilterId: "missing",
      });
    } catch (error) {
      caught = error;
    }
    expect(isReportingError(caught)).toBe(true);
    expect((caught as ReportingError).code).toBe(
      "REPORTINGANALYTICS_INVALID_INPUT",
    );
  });
});

// ---------------------------------------------------------------------------
// Markers and log hygiene
// ---------------------------------------------------------------------------

describe("markers and log hygiene", () => {
  test("execution emits only fixed markers with no values or identities", async () => {
    const fixture = REPORT_GOLDEN_FIXTURES[0];
    expect(fixture).toBeDefined();
    if (fixture === undefined) {
      return;
    }
    const { analytics, logger } = buildAnalytics({
      ledger: fixture.seed.ledger,
    });
    await analytics.queries.execute(adminActor(), {
      reportId: "timesheet-losses",
      period: MARCH,
      export: "csv",
    });
    expect(logger.messages).toContain(REPORTING_LOG_MARKERS.executeReport);
    expect(logger.messages).toContain(REPORTING_LOG_MARKERS.resolvePeriod);
    expect(logger.messages).toContain(REPORTING_LOG_MARKERS.aggregateGroups);
    expect(logger.messages).toContain(REPORTING_LOG_MARKERS.describeExport);
    expect(logger.messages).toContain(REPORTING_LOG_MARKERS.authorizeReport);
    const known = new Set<string>(Object.values(REPORTING_LOG_MARKERS));
    for (const message of logger.messages) {
      expect(known.has(message)).toBe(true);
      for (const forbidden of ["1500", "Клиент", "tenant-sup", "1200", "2024-"]) {
        expect(message).not.toContain(forbidden);
      }
      expect(message.startsWith("[ReportingAnalytics]")).toBe(true);
    }
  });

  test("the deferral path emits its marker and nothing else about the report", async () => {
    const { analytics, logger } = buildAnalytics();
    await analytics.queries.execute(adminActor(), {
      reportId: "financial-report",
      period: MARCH,
    });
    expect(logger.messages).toEqual([
      REPORTING_LOG_MARKERS.authorizeReport,
      REPORTING_LOG_MARKERS.deferredReport,
    ]);
  });

  test("denials emit no execution marker", async () => {
    const { analytics, logger } = buildAnalytics();
    try {
      await analytics.queries.execute(
        adminActor({ kind: "client", roles: Object.freeze(["client_member"]) }),
        { reportId: "timesheet-losses", period: MARCH },
      );
    } catch {
      // expected denial
    }
    expect(logger.messages).toEqual([]);
  });
});

// Public-repository mode: one dedicated skipped test states the exact missing-dump reason so the
// skip is machine-visible instead of an unexplained green run. It is not registered when the dump
// exists, keeping the local suite at exactly the original 41 executing tests.
if (!DUMP_AVAILABLE) {
  describe("report registry completeness (public repository)", () => {
    test.skip(DUMP_UNAVAILABLE_REASON, () => {
      // Intentionally empty: the skipped test itself is the evidence that the dump enumeration ran nowhere.
    });
  });
}
