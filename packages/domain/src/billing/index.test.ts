import { describe, expect, test } from "bun:test";
import {
  formatDecimal,
  parseDecimal,
  toUtcTimestamp,
} from "../../../data/src/foundation/index";
import {
  createInMemoryLedgerStore,
  type InMemoryLedgerStore,
  type LedgerActor,
  type LedgerService,
} from "../../../data/src/ledger/index";
import {
  createContractsBusinessTimePort,
  createContractsRates,
  createInMemoryContractsRatesStore,
  createInMemoryCounterpartyReferencePort,
  createInMemoryEmployeeReferencePort,
  createInMemoryOrganizationReferencePort,
  type ContractsRates,
  type ContractsRatesActor,
} from "../contracts/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  TIMESHEET_BILLING_LOG_MARKERS,
  TIMESHEET_BILLING_PERMISSIONS,
  TIMESHEET_LINE_GROUPS,
  TIMESHEET_STATUSES,
  TIMESHEET_TYPES,
  TimeSheetBillingError,
  calculateBillingTotals,
  calculateClientMinutesAmount,
  calculateLineAmounts,
  calculateRfcLineAmount,
  createContractBillingRatePort,
  createInMemoryBillingCalendarPort,
  createInMemoryBillingClientPort,
  createInMemoryBillingLedgerPort,
  createInMemoryBillingProjectPort,
  createInMemoryBillingRfcPort,
  createInMemoryBillingTaskPort,
  createInMemoryBillingTimePort,
  createInMemoryTimeSheetBillingStore,
  createTimeSheetBilling,
  splitHoursAtLimit,
  type BillingClientRecord,
  type BillingProjectRecord,
  type BillingRfcRecord,
  type BillingTaskRecord,
  type BillingTrackedTimeRecord,
  type CreateTimeSheetInput,
  type InMemoryBillingRfcPort,
  type InMemoryTimeSheetBillingStore,
  type TimeSheetBilling,
  type TimeSheetBillingActor,
  type TimeSheetRfcLineInput,
  type TimeSheetTaskLineInput,
  type TimeSheetView,
} from "./index";

const FIXED_NOW = toUtcTimestamp("2026-11-28T09:00:00.000Z");
const TENANT = "tenant-1";

const adminActor: TimeSheetBillingActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

const auditorActor: TimeSheetBillingActor = Object.freeze({
  id: "user-auditor",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
});

const managerActor: TimeSheetBillingActor = Object.freeze({
  id: "user-manager",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze(["payroll:read"]),
});

const clientActor: TimeSheetBillingActor = Object.freeze({
  id: "user-client",
  kind: "client",
  employerId: "client-1",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
});

const contractActor: ContractsRatesActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

const ledgerActorRecord: LedgerActor = {
  id: "user-admin",
  employerId: TENANT,
  kind: "internal",
  roles: ["administrator"],
  permissions: ["payroll:read"],
};

interface RateSeed {
  readonly date: string;
  readonly value: string;
  readonly cloud?: string | null;
  readonly within?: string | null;
  readonly over?: string | null;
}

async function createRateDirectory(
  seeds: readonly RateSeed[],
  clients: readonly string[] = ["client-1", "client-2"],
): Promise<ContractsRates> {
  const store = createInMemoryContractsRatesStore();
  let sequence = 0;
  const clock = { now: () => new Date(FIXED_NOW) };
  const directory = createContractsRates({
    transactions: store,
    clock,
    logger: { info: () => undefined },
    idGenerator: () => `contract-id-${++sequence}`,
    businessTime: createContractsBusinessTimePort({
      timeZone: "Europe/Moscow",
      clock,
    }),
    counterparties: createInMemoryCounterpartyReferencePort([
      "client-1",
      "client-2",
      "partner-1",
    ]),
    employees: createInMemoryEmployeeReferencePort(["emp-1", "emp-2"]),
    organizations: createInMemoryOrganizationReferencePort(["org-1"]),
  });
  for (const clientId of clients) {
    const contract = await directory.contracts.createContract(contractActor, {
      counterpartyId: clientId,
      description: `Договор ${clientId}`,
      number: `Д-${clientId}`,
      type: "Техподдержка",
      validityStart: "2024-01-01",
      validityEnd: "2028-12-31",
      billManagerHours: false,
      managerPercentage: "0.00",
      subscriptionHours: "100.00",
      signerRef: "emp-1",
      organizationRef: "org-1",
      sourceCode: clientId === "client-1" ? "C1" : "C2",
    });
    for (const seed of seeds) {
      await directory.clientRates.upsertClientHourRate(contractActor, {
        contractId: contract.id,
        effectiveDate: seed.date,
        hourRate: seed.value,
        cloudUserCost: seed.cloud ?? null,
        cloudWithinLimitCost: seed.within ?? null,
        cloudOverLimitCost: seed.over ?? null,
      });
    }
  }
  return directory;
}

interface FixtureOptions {
  readonly rates?: readonly RateSeed[] | undefined;
  readonly payByRfc?: boolean | undefined;
  readonly calendarDates?: readonly string[] | undefined;
  readonly tasks?: readonly BillingTaskRecord[] | undefined;
  readonly rfcs?: readonly BillingRfcRecord[] | undefined;
  readonly clients?: readonly BillingClientRecord[] | undefined;
  readonly projects?: readonly BillingProjectRecord[] | undefined;
  readonly time?: readonly BillingTrackedTimeRecord[] | undefined;
}

interface Fixture {
  readonly billing: TimeSheetBilling;
  readonly store: InMemoryTimeSheetBillingStore;
  readonly ledgerStore: InMemoryLedgerStore;
  readonly ledger: LedgerService;
  readonly rfcs: InMemoryBillingRfcPort;
  readonly messages: string[];
}

function defaultClients(payByRfc: boolean): readonly BillingClientRecord[] {
  return [
    { id: "client-1", tenantId: TENANT, name: "Клиент 1", payByRfc },
    { id: "client-2", tenantId: TENANT, name: "Клиент 2", payByRfc: true },
  ];
}

function defaultProjects(): readonly BillingProjectRecord[] {
  return [
    { id: "project-1", tenantId: TENANT, clientId: "client-1", name: "Проект 1" },
    { id: "project-2", tenantId: TENANT, clientId: "client-2", name: "Проект 2" },
  ];
}

function defaultTasks(): readonly BillingTaskRecord[] {
  return [
    {
      id: "task-1",
      tenantId: TENANT,
      clientId: "client-1",
      projectId: "project-1",
      subProjectId: "rfc-1",
      description: "Работа по проекту",
      responsibleId: "emp-1",
      initiatorId: "client-user-1",
      createdAt: toUtcTimestamp("2025-05-01T09:00:00.000Z"),
      billingDate: toUtcTimestamp("2025-05-10T00:00:00.000Z"),
      clientTimeMinutes: 90,
    },
    {
      id: "task-2",
      tenantId: TENANT,
      clientId: "client-2",
      projectId: "project-2",
      description: "Работа по RFC",
      responsibleId: "emp-1",
      clientTimeMinutes: 60,
    },
    {
      id: "task-3",
      tenantId: TENANT,
      clientId: "client-1",
      projectId: "project-1",
      description: "Наша ошибка",
      ourError: true,
      clientTimeMinutes: 0,
    },
  ];
}

function defaultRfcs(): readonly BillingRfcRecord[] {
  return [
    {
      id: "rfc-1",
      tenantId: TENANT,
      clientId: "client-1",
      number: "РФС-1",
      projectId: "project-1",
      description: "RFC по проекту",
      agreedHours: "2.00",
      payByRfc: true,
    },
    {
      id: "rfc-2",
      tenantId: TENANT,
      clientId: "client-2",
      number: "РФС-2",
      projectId: "project-2",
      description: "RFC клиента 2",
      agreedHours: "1.00",
      payByRfc: true,
    },
  ];
}

function defaultTime(): readonly BillingTrackedTimeRecord[] {
  return [
    { id: "time-1", tenantId: TENANT, taskId: "task-1", billingDate: "2025-05-10", minutes: 120 },
    { id: "time-2", tenantId: TENANT, taskId: "task-2", billingDate: "2025-05-10", minutes: 60 },
  ];
}

async function createFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const rates = await createRateDirectory(
    options.rates ?? [{ date: "2025-01-01", value: "1000.00", cloud: "100.00" }],
  );
  const ledgerStore = createInMemoryLedgerStore();
  let sequence = 0;
  const store = createInMemoryTimeSheetBillingStore({ ledgerStore });
  const ledgerPort = createInMemoryBillingLedgerPort({
    store: ledgerStore,
    idGenerator: () => `ledger-${++sequence}`,
  });
  const messages: string[] = [];
  const rfcs = createInMemoryBillingRfcPort(options.rfcs ?? defaultRfcs());
  const billing = createTimeSheetBilling({
    transactions: store,
    clock: { now: () => new Date(FIXED_NOW) },
    logger: { info: (message: string) => messages.push(message) },
    idGenerator: () => `billing-${++sequence}`,
    rates: createContractBillingRatePort({ rates: rates.rates, actor: contractActor }),
    clients: createInMemoryBillingClientPort(
      options.clients ?? defaultClients(options.payByRfc ?? false),
    ),
    projects: createInMemoryBillingProjectPort(options.projects ?? defaultProjects()),
    tasks: createInMemoryBillingTaskPort(options.tasks ?? defaultTasks()),
    rfcs,
    time: createInMemoryBillingTimePort(options.time ?? defaultTime()),
    calendar: createInMemoryBillingCalendarPort(
      options.calendarDates === undefined
        ? {}
        : { billableDates: options.calendarDates },
    ),
    ledger: ledgerPort,
  });
  return {
    billing,
    store,
    ledgerStore,
    ledger: ledgerPort.service,
    rfcs,
    messages,
  };
}

function taskLine(
  overrides: Partial<TimeSheetTaskLineInput> = {},
): TimeSheetTaskLineInput {
  return {
    group: "Задачи",
    taskId: "task-1",
    clientMinutes: 90,
    billingMinutes: 120,
    ...overrides,
  } as TimeSheetTaskLineInput;
}

function rfcLine(
  overrides: Partial<TimeSheetRfcLineInput> = {},
): TimeSheetRfcLineInput {
  return {
    group: "Задания",
    rfcId: "rfc-1",
    hours: "1.50",
    ...overrides,
  } as TimeSheetRfcLineInput;
}

function documentInput(
  overrides: Partial<CreateTimeSheetInput> = {},
): CreateTimeSheetInput {
  return {
    type: "ДляАкта",
    status: "Согласование",
    clientId: "client-1",
    projectId: "project-1",
    authorId: "emp-1",
    responsibleId: "emp-1",
    periodStart: "2025-05-01T00:00:00.000Z",
    periodEnd: "2025-05-31T23:59:59.000Z",
    documentDate: "2025-05-15T00:00:00.000Z",
    sourceCode: "LUV-1",
    lines: [taskLine()],
    ...overrides,
  };
}

async function createDocument(
  fixture: Fixture,
  overrides: Partial<CreateTimeSheetInput> = {},
): Promise<TimeSheetView> {
  return fixture.billing.timeSheets.createTimeSheet(
    adminActor,
    documentInput(overrides),
  );
}

async function failureOf(
  operation: Promise<unknown>,
): Promise<TimeSheetBillingError> {
  let failure: unknown = null;
  try {
    await operation;
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(TimeSheetBillingError);
  return failure as TimeSheetBillingError;
}

async function movementsOf(
  fixture: Fixture,
  register: "ОплатаПоRFC" | "ПотериПоЛУВР" | "ПотериПоЛУВРДетали",
) {
  return fixture.ledger.listMovements(
    { register, actor: ledgerActorRecord },
    fixture.ledgerStore.transaction,
  );
}

function money(value: string): string {
  return formatDecimal(parseDecimal(value));
}

describe("M-031 time-sheet billing", () => {
  test("mirrors the canonical 13-permission M-003 vocabulary and dump enums exactly", () => {
    expect(TIMESHEET_BILLING_PERMISSIONS).toHaveLength(13);
    expect([...TIMESHEET_BILLING_PERMISSIONS]).toEqual([...IDENTITY_PERMISSIONS]);
    expect([...TIMESHEET_TYPES]).toEqual(["Первичка", "Коррекционный", "ДляАкта"]);
    expect([...TIMESHEET_STATUSES]).toEqual([
      "Черновик",
      "Согласование",
      "Согласован",
      "ВыставленСчет",
      "Оплачен",
      "НеОплачен",
    ]);
    expect([...TIMESHEET_LINE_GROUPS]).toEqual([
      "Задачи",
      "ЗадачиПоПроектам",
      "Задания",
      "ЗадачиНеоплачиваемые",
      "ЗадачиПоПроектамНеоплачиваемые",
      "ЗаданияНеоплачиваемые",
    ]);
  });

  test("historical rate resolution uses the document date, never today", async () => {
    const fixture = await createFixture({
      rates: [
        { date: "2025-01-01", value: "1000.00" },
        { date: "2025-06-01", value: "2000.00" },
      ],
    });
    const historical = await createDocument(fixture, { sourceCode: "LUV-HIST" });
    expect(historical.totals.rate).toBe("1000.00");
    expect(historical.totals.rateEffectiveDate).toBe("2025-01-01");
    expect(historical.totals.earned).toBe("1500.00");
    expect(historical.totals.invoiced).toBe("2000.00");

    const current = await createDocument(fixture, {
      sourceCode: "LUV-CURRENT",
      documentDate: "2025-07-01T00:00:00.000Z",
    });
    expect(current.totals.rate).toBe("2000.00");
    expect(current.totals.rateEffectiveDate).toBe("2025-06-01");
    expect(current.totals.earned).toBe("3000.00");
    expect(current.totals.invoiced).toBe("4000.00");
  });

  test("totals combine task and RFC lines with the dump formulas", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      lines: [taskLine(), rfcLine()],
    });
    expect(document.totals.earned).toBe("3000.00");
    expect(document.totals.invoiced).toBe("3500.00");
    expect(document.totals.taskHours).toBe("2.00");
    expect(document.totals.rfcHours).toBe("1.50");
    expect(document.totals.totalHours).toBe("3.50");
    expect(document.lines).toHaveLength(2);
    expect(document.lines[1]?.group).toBe("Задания");
    expect(document.lines[1]?.rate).toBe("1000.00");
    expect(document.lines[1]?.amount).toBe("1500.00");
    expect(document.lines[1]?.profitPercent).toBe("33.3");
  });

  test("exact rounding boundaries are half away from zero at the documented points", async () => {
    expect(money(formatDecimal(calculateClientMinutesAmount(90, "1000.00")))).toBe("1500.00");
    expect(money(formatDecimal(calculateClientMinutesAmount(1, "1000.00")))).toBe("16.67");
    expect(money(formatDecimal(calculateClientMinutesAmount(1, "0.30")))).toBe("0.01");
    expect(money(formatDecimal(calculateClientMinutesAmount(1, "0.10")))).toBe("0.00");
    expect(money(formatDecimal(calculateRfcLineAmount("1.50", "1000.00")))).toBe("1500.00");
    expect(money(formatDecimal(calculateRfcLineAmount("0.01", "0.50")))).toBe("0.01");

    const oneMinute = calculateBillingTotals({
      rate: "1000.00",
      taskClientMinutes: 1,
      taskBillingMinutes: 1,
      rfcLines: [],
    });
    expect(formatDecimal(oneMinute.invoiced)).toBe("16.67");
    expect(formatDecimal(oneMinute.earned)).toBe("16.67");
    expect(formatDecimal(oneMinute.totalHours)).toBe("0.02");

    const mixed = calculateBillingTotals({
      rate: "0.50",
      taskClientMinutes: 0,
      taskBillingMinutes: 0,
      rfcLines: [{ hours: "0.01" }],
      nonBillableTaskBillingMinutes: 1,
    });
    expect(formatDecimal(mixed.invoiced)).toBe("0.01");
    expect(formatDecimal(mixed.nonBillableTaskHours)).toBe("0.02");
  });

  test("per-line earned and billed values follow the same rate and rounding", () => {
    const task = calculateLineAmounts(
      {
        group: "Задачи",
        clientMinutes: 90,
        billingMinutes: 120,
        hours: null,
        amount: null,
      },
      "1000.00",
    );
    expect(formatDecimal(task.earned!)).toBe("1500.00");
    expect(formatDecimal(task.billed!)).toBe("2000.00");

    const rfc = calculateLineAmounts(
      {
        group: "Задания",
        clientMinutes: 0,
        billingMinutes: 0,
        hours: parseDecimal("1.50"),
        amount: null,
      },
      "1000.00",
    );
    expect(formatDecimal(rfc.earned!)).toBe("1500.00");
    expect(formatDecimal(rfc.billed!)).toBe("1500.00");

    const nonBillable = calculateLineAmounts(
      {
        group: "ЗадачиНеоплачиваемые",
        clientMinutes: 30,
        billingMinutes: 30,
        hours: null,
        amount: null,
      },
      "1000.00",
    );
    expect(nonBillable.earned).toBeNull();
    expect(nonBillable.billed).toBeNull();
  });

  test("over-limit subscription split is exact and never changes posting", async () => {
    const exact = splitHoursAtLimit("10.00", "10.00");
    expect(formatDecimal(exact.withinLimitHours)).toBe("10.00");
    expect(formatDecimal(exact.overLimitHours)).toBe("0.00");
    const over = splitHoursAtLimit("12.50", "10.00");
    expect(formatDecimal(over.withinLimitHours)).toBe("10.00");
    expect(formatDecimal(over.overLimitHours)).toBe("2.50");
    const under = splitHoursAtLimit("2.00", "10.00");
    expect(formatDecimal(under.withinLimitHours)).toBe("2.00");
    expect(formatDecimal(under.overLimitHours)).toBe("0.00");
  });

  test("cloud cost counts distinct users and surfaces limit prices without applying them", async () => {
    const fixture = await createFixture({
      rates: [
        {
          date: "2025-01-01",
          value: "1000.00",
          cloud: "100.00",
          within: "50.00",
          over: "150.00",
        },
      ],
    });
    const document = await createDocument(fixture, {
      cloudLines: [
        { userId: "cloud-user-1", login: "u1" },
        { userId: "cloud-user-1", login: "u1" },
        { userId: "cloud-user-2", login: "u2" },
      ],
    });
    expect(document.totals.cloudUserCount).toBe(2);
    expect(document.totals.cloudCost).toBe("200.00");
    const resolution = await fixture.billing.rates.resolveClientRate(adminActor, {
      clientId: "client-1",
      businessDate: "2025-05-15",
    });
    expect(resolution.cloudWithinLimitCost).toBe("50.00");
    expect(resolution.cloudOverLimitCost).toBe("150.00");
    expect(resolution.cloudUserCost).toBe("100.00");
  });

  test("a missing effective rate is an explicit typed error", async () => {
    const fixture = await createFixture({
      rates: [{ date: "2026-01-01", value: "1000.00" }],
    });
    const failure = await failureOf(
      createDocument(fixture, { sourceCode: "LUV-NORATE" }),
    );
    expect(failure.code).toBe("TIMESHEETBILLING_NO_EFFECTIVE_RATE");
    expect(failure.message).toContain("2025-05-15");
    expect(fixture.store.documents()).toHaveLength(0);
  });

  test("zero billable client time blocks posting, names the task and writes no movements", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      lines: [taskLine({ clientMinutes: 0, billingMinutes: 0 })],
    });
    expect(document.posted).toBe(false);
    const failure = await failureOf(
      fixture.billing.posting.post(adminActor, {
        documentId: document.id,
        expectedVersion: 1n,
      }),
    );
    expect(failure.code).toBe("TIMESHEETBILLING_ZERO_CLIENT_TIME");
    expect(failure.message).toContain("task-1");
    expect(failure.details["taskId"]).toBe("task-1");
    expect(await movementsOf(fixture, "ПотериПоЛУВР")).toHaveLength(0);
    expect(await movementsOf(fixture, "ПотериПоЛУВРДетали")).toHaveLength(0);
    expect(await movementsOf(fixture, "ОплатаПоRFC")).toHaveLength(0);
    const stored = fixture.store.documents()[0];
    expect(stored?.posted).toBe(false);
    expect(stored?.version).toBe(1n);
    expect(fixture.store.history()).toHaveLength(1);
  });

  test("the zero-time invariant is enforced in either billable task table", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      sourceCode: "LUV-ZERO-OTHER",
      clientId: "client-2",
      projectId: "project-2",
      lines: [
        taskLine({
          group: "Задачи",
          taskId: "task-2",
          clientMinutes: 0,
          billingMinutes: 0,
        }),
        rfcLine({ rfcId: "rfc-2", hours: "1.00" }),
      ],
    });
    const failure = await failureOf(
      fixture.billing.posting.post(adminActor, {
        documentId: document.id,
        expectedVersion: 1n,
      }),
    );
    expect(failure.code).toBe("TIMESHEETBILLING_ZERO_CLIENT_TIME");
    expect(failure.message).toContain("task-2");
  });

  test("a company-error task is exempt from the zero-time posting guard", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      lines: [
        taskLine({
          taskId: "task-3",
          clientMinutes: 0,
          billingMinutes: 0,
        }),
      ],
    });
    const posted = await fixture.billing.posting.post(adminActor, {
      documentId: document.id,
      expectedVersion: 1n,
    });
    expect(posted.status).toBe("posted");
    expect(posted.document.posted).toBe(true);
    expect(await movementsOf(fixture, "ПотериПоЛУВР")).toHaveLength(1);
  });

  test("duplicate RFC lines are refused in one document and across documents", async () => {
    const fixture = await createFixture();
    const intra = await failureOf(
      createDocument(fixture, {
        sourceCode: "LUV-DUP-INTRA",
        lines: [rfcLine(), rfcLine()],
      }),
    );
    expect(intra.code).toBe("TIMESHEETBILLING_DUPLICATE_RFC");

    const first = await createDocument(fixture, {
      sourceCode: "LUV-DUP-A",
      lines: [rfcLine()],
    });
    expect(first.id.length).toBeGreaterThan(0);
    const across = await failureOf(
      createDocument(fixture, { sourceCode: "LUV-DUP-B", lines: [rfcLine()] }),
    );
    expect(across.code).toBe("TIMESHEETBILLING_DUPLICATE_RFC");
    expect(across.details["documentId"]).toBe(first.id);
  });

  test("posting writes recorder-linked movements atomically and unposting reverses them", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, { lines: [taskLine(), rfcLine()] });
    const posted = await fixture.billing.posting.post(adminActor, {
      documentId: document.id,
      expectedVersion: 1n,
    });
    expect(posted.status).toBe("posted");
    expect(posted.document.posted).toBe(true);
    expect(posted.document.version).toBe(2n);
    expect(posted.ledger.status).toBe("posted");
    expect(posted.ledger.results.map((result) => result.register).sort()).toEqual([
      "ПотериПоЛУВР",
      "ПотериПоЛУВРДетали",
    ]);

    const headerMovements = await movementsOf(fixture, "ПотериПоЛУВР");
    expect(headerMovements).toHaveLength(1);
    const header = headerMovements[0]!;
    expect(header.recorder).toEqual({
      documentType: "ЛистУчета",
      id: document.id,
      tenantId: TENANT,
    });
    expect(formatDecimal(header.resources["Заработано"]!)).toBe("3000.00");
    expect(formatDecimal(header.resources["Выставлено"]!)).toBe("3500.00");

    const detailMovements = await movementsOf(fixture, "ПотериПоЛУВРДетали");
    expect(detailMovements).toHaveLength(1);
    const detail = detailMovements[0]!;
    expect(detail.dimensions.find((dimension) => dimension.name === "Подпроект")?.id).toBe(
      "rfc-1",
    );
    expect(formatDecimal(detail.resources["Заработано"]!)).toBe("3000.00");
    expect(formatDecimal(detail.resources["Выставлено"]!)).toBe("3500.00");

    const unposted = await fixture.billing.posting.unpost(adminActor, {
      documentId: document.id,
      expectedVersion: 2n,
    });
    expect(unposted.status).toBe("unposted");
    expect(unposted.document.posted).toBe(false);
    expect(unposted.document.status).toBe("Согласование");
    expect(unposted.ledger.map((result) => result.status)).toEqual([
      "no-movements",
      "unposted",
      "unposted",
    ]);
    expect(await movementsOf(fixture, "ПотериПоЛУВР")).toHaveLength(0);
    expect(await movementsOf(fixture, "ПотериПоЛУВРДетали")).toHaveLength(0);
    expect(await movementsOf(fixture, "ОплатаПоRFC")).toHaveLength(0);
  });

  test("paid RFC closure posts the payment bridge, closes RFCs and records one history entry", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      sourceCode: "LUV-PAID",
      clientId: "client-2",
      projectId: "project-2",
      lines: [
        taskLine({
          group: "ЗадачиПоПроектам",
          taskId: "task-2",
          clientMinutes: 60,
          billingMinutes: 60,
        }),
        rfcLine({ rfcId: "rfc-2", hours: "1.00" }),
      ],
    });
    const paid = await fixture.billing.timeSheets.markPaid(adminActor, {
      documentId: document.id,
      expectedVersion: 1n,
    });
    expect(paid.status).toBe("paid");
    expect(paid.document.status).toBe("Оплачен");
    expect(paid.document.posted).toBe(true);
    expect(paid.closedRfcIds).toEqual(["rfc-2"]);
    expect(paid.closures[0]?.status).toBe("closed");

    const rfc = fixture.rfcs.records().find((record) => record.id === "rfc-2");
    if (rfc === undefined) {
      throw new Error("expected the RFC to exist");
    }
    expect(rfc.closed).toBe(true);

    const paymentMovements = await movementsOf(fixture, "ОплатаПоRFC");
    expect(paymentMovements).toHaveLength(1);
    const payment = paymentMovements[0]!;
    expect(payment.recorder.id).toBe(document.id);
    expect(payment.dimensions.find((dimension) => dimension.name === "Задание")?.id).toBe(
      "rfc-2",
    );
    expect(formatDecimal(payment.resources["Сумма"]!)).toBe("1000.00");
    expect(formatDecimal(payment.resources["Трудозатраты"]!)).toBe("1.00");

    const history = await fixture.billing.timeSheets.getHistory(adminActor, document.id);
    expect(history.map((entry) => entry.action)).toEqual(["created", "paid"]);
    expect(history[1]?.closedRfcIds).toEqual(["rfc-2"]);
  });

  test("a timesheet created directly in status Оплачен auto-posts and closes RFCs", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      sourceCode: "LUV-PAID-CREATE",
      status: "Оплачен",
      clientId: "client-2",
      projectId: "project-2",
      lines: [rfcLine({ rfcId: "rfc-2", hours: "1.00" })],
    });
    expect(document.status).toBe("Оплачен");
    expect(document.posted).toBe(true);
    expect(await movementsOf(fixture, "ОплатаПоRFC")).toHaveLength(1);
    expect(
      fixture.rfcs.records().find((record) => record.id === "rfc-2")?.closed,
    ).toBe(true);
    const history = await fixture.billing.timeSheets.getHistory(adminActor, document.id);
    expect(history.map((entry) => entry.action)).toEqual(["paid"]);
  });

  test("paid RFC closure is refused before the timesheet is paid and posted", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      sourceCode: "LUV-GUARD",
      clientId: "client-2",
      projectId: "project-2",
      lines: [rfcLine({ rfcId: "rfc-2", hours: "1.00" })],
    });
    const failure = await failureOf(
      fixture.billing.rfcClosure.closeLinkedRfcs(adminActor, {
        documentId: document.id,
      }),
    );
    expect(failure.code).toBe("TIMESHEETBILLING_INVALID_TRANSITION");
    const rfc = fixture.rfcs.records().find((record) => record.id === "rfc-2");
    expect(rfc?.closed).not.toBe(true);
  });

  test("canonical permissions only: ad-hoc strings and client actors are rejected", async () => {
    const fixture = await createFixture();
    const adHoc = await failureOf(
      fixture.billing.timeSheets.listTimeSheets({
        ...adminActor,
        permissions: ["billing:write"],
      }),
    );
    expect(adHoc.code).toBe("TIMESHEETBILLING_POLICY_VIOLATION");
    expect(adHoc.message).toContain("canonical");

    const clientRead = await failureOf(
      fixture.billing.timeSheets.listTimeSheets(clientActor),
    );
    expect(clientRead.code).toBe("TIMESHEETBILLING_POLICY_VIOLATION");

    const auditorRead = await fixture.billing.timeSheets.listTimeSheets(auditorActor);
    expect(auditorRead).toEqual([]);

    const auditedDocument = await createDocument(fixture, {
      sourceCode: "LUV-AUDITOR",
    });
    const auditorWrite = await failureOf(
      fixture.billing.timeSheets.softDeleteTimeSheet(auditorActor, {
        documentId: auditedDocument.id,
        expectedVersion: 1n,
      }),
    );
    expect(auditorWrite.code).toBe("TIMESHEETBILLING_POLICY_VIOLATION");

    const managerDocument = await fixture.billing.timeSheets.createTimeSheet(
      managerActor,
      documentInput({ sourceCode: "LUV-MANAGER" }),
    );
    expect(managerDocument.status).toBe("Согласование");

    const rateViewer: TimeSheetBillingActor = Object.freeze({
      ...managerActor,
      permissions: Object.freeze([]),
    });
    expect(await fixture.billing.timeSheets.listTimeSheets(rateViewer)).toHaveLength(2);
    const managerWrite = await failureOf(
      fixture.billing.timeSheets.createTimeSheet(
        rateViewer,
        documentInput({ sourceCode: "LUV-MANAGER-NO-PAYROLL" }),
      ),
    );
    expect(managerWrite.code).toBe("TIMESHEETBILLING_POLICY_VIOLATION");
    expect(managerWrite.message).toContain("payroll:read");
  });

  test("clients never see internal billing and other tenants are isolated", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, { sourceCode: "LUV-ISOLATION" });
    await expect(
      fixture.billing.timeSheets.getTimeSheet(clientActor, document.id),
    ).rejects.toBeInstanceOf(TimeSheetBillingError);

    const otherTenantAdmin: TimeSheetBillingActor = Object.freeze({
      ...adminActor,
      employerId: "tenant-2",
    });
    await expect(
      fixture.billing.timeSheets.getTimeSheet(otherTenantAdmin, document.id),
    ).rejects.toMatchObject({ code: "TIMESHEETBILLING_NOT_FOUND" });
    expect(
      await fixture.billing.timeSheets.listTimeSheets(otherTenantAdmin),
    ).toEqual([]);
  });

  test("optimistic versions reject stale updates", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, { sourceCode: "LUV-VERSION" });
    const failure = await failureOf(
      fixture.billing.timeSheets.updateTimeSheet(adminActor, {
        documentId: document.id,
        expectedVersion: 99n,
        name: "Новое имя",
      }),
    );
    expect(failure.code).toBe("TIMESHEETBILLING_VERSION_CONFLICT");
  });

  test("a draft may omit the source key while an upsert requires one", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, { sourceCode: undefined });
    expect(document.sourceCode).toBeNull();
    const failure = await failureOf(
      fixture.billing.timeSheets.upsertTimeSheet(
        adminActor,
        documentInput({ sourceCode: undefined }),
      ),
    );
    expect(failure.code).toBe("TIMESHEETBILLING_INVALID_INPUT");
  });

  test("upsert by source key is idempotent", async () => {
    const fixture = await createFixture();
    const input = documentInput({ sourceCode: "LUV-UPSERT" });
    const first = await fixture.billing.timeSheets.upsertTimeSheet(adminActor, input);
    const second = await fixture.billing.timeSheets.upsertTimeSheet(adminActor, input);
    expect(second.id).toBe(first.id);
    expect(second.version).toBe(2n);
    expect(fixture.store.documents()).toHaveLength(1);
  });

  test("upserting an existing draft into Оплачен posts and closes once", async () => {
    const fixture = await createFixture();
    const base = documentInput({
      sourceCode: "LUV-UPSERT-PAID",
      clientId: "client-2",
      projectId: "project-2",
      lines: [rfcLine({ rfcId: "rfc-2", hours: "1.00" })],
    });
    const draft = await fixture.billing.timeSheets.upsertTimeSheet(adminActor, base);
    const paid = await fixture.billing.timeSheets.upsertTimeSheet(adminActor, {
      ...base,
      status: "Оплачен",
    });
    expect(paid.id).toBe(draft.id);
    expect(paid.status).toBe("Оплачен");
    expect(paid.posted).toBe(true);
    expect(await movementsOf(fixture, "ОплатаПоRFC")).toHaveLength(1);
    expect(
      fixture.rfcs.records().find((record) => record.id === "rfc-2")?.closed,
    ).toBe(true);
  });

  test("every write appends one immutable history snapshot", async () => {
    const fixture = await createFixture();
    const created = await createDocument(fixture, { sourceCode: "LUV-HISTORY" });
    await fixture.billing.timeSheets.updateTimeSheet(adminActor, {
      documentId: created.id,
      expectedVersion: 1n,
      name: "Второе имя",
    });
    await fixture.billing.posting.post(adminActor, {
      documentId: created.id,
      expectedVersion: 2n,
    });
    await fixture.billing.posting.unpost(adminActor, {
      documentId: created.id,
      expectedVersion: 3n,
    });

    const history = await fixture.billing.timeSheets.getHistory(adminActor, created.id);
    expect(history.map((entry) => entry.action)).toEqual([
      "created",
      "updated",
      "posted",
      "unposted",
    ]);
    expect(history.map((entry) => entry.version)).toEqual([1n, 2n, 3n, 4n]);
    expect(history[0]?.after.name).toBeNull();
    expect(history[1]?.before?.name).toBeNull();
    expect(history[1]?.after.name).toBe("Второе имя");
    expect(history[2]?.after.posted).toBe(true);
    expect(history[3]?.after.posted).toBe(false);
    expect(history[0]?.after.posted).toBe(false);
  });

  test("required V-M-031 markers are emitted without amounts or payloads", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      sourceCode: "LUV-LOG",
      clientId: "client-2",
      projectId: "project-2",
      lines: [rfcLine({ rfcId: "rfc-2", hours: "1.00" })],
    });
    await fixture.billing.timeSheets.markPaid(adminActor, {
      documentId: document.id,
      expectedVersion: 1n,
    });
    const text = fixture.messages.join("\n");
    expect(text).toContain(
      TIMESHEET_BILLING_LOG_MARKERS.calculate,
    );
    expect(text).toContain(TIMESHEET_BILLING_LOG_MARKERS.closePaid);
    expect(text).toContain(TIMESHEET_BILLING_LOG_MARKERS.post);
    expect(text).not.toContain("1000.00");
    expect(text).not.toContain("1500.00");
    expect(text).not.toContain("{");
    expect(text).not.toContain("client-2");
  });

  test("billing days come from the injected production calendar", async () => {
    const fixture = await createFixture({
      calendarDates: ["2025-05-01", "2025-05-02", "2025-05-05"],
    });
    const document = await createDocument(fixture, { sourceCode: "LUV-CALENDAR" });
    expect(document.totals.billableDayCount).toBe(3);
  });

  test("posting an empty draft writes the zero header movement and no details", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      sourceCode: "LUV-EMPTY-POST",
      lines: [],
    });
    const posted = await fixture.billing.posting.post(adminActor, {
      documentId: document.id,
      expectedVersion: 1n,
    });
    expect(posted.status).toBe("posted");
    const header = await movementsOf(fixture, "ПотериПоЛУВР");
    expect(header).toHaveLength(1);
    expect(formatDecimal(header[0]!.resources["Заработано"]!)).toBe("0.00");
    expect(await movementsOf(fixture, "ПотериПоЛУВРДетали")).toHaveLength(0);
  });

  test("soft deletion refuses billable work and records a deleted empty timesheet", async () => {
    const fixture = await createFixture();
    const document = await createDocument(fixture, {
      sourceCode: "LUV-DELETE",
      lines: [taskLine()],
    });
    const blocked = await failureOf(
      fixture.billing.timeSheets.softDeleteTimeSheet(adminActor, {
        documentId: document.id,
        expectedVersion: 1n,
      }),
    );
    expect(blocked.code).toBe("TIMESHEETBILLING_NON_EMPTY_LINES");

    const empty = await createDocument(fixture, {
      sourceCode: "LUV-DELETE-EMPTY",
      lines: [],
    });
    const deleted = await fixture.billing.timeSheets.softDeleteTimeSheet(adminActor, {
      documentId: empty.id,
      expectedVersion: 1n,
    });
    expect(deleted.isDeleted).toBe(true);
    expect(deleted.deletedAt).not.toBeNull();
    expect(
      await fixture.billing.timeSheets.listTimeSheets(adminActor),
    ).toHaveLength(1);
  });
});
