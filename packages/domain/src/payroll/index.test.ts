import { describe, expect, test } from "bun:test";
import {
  formatDecimal,
  parseDecimal,
  type Decimal,
} from "../../../data/src/foundation/index";
import {
  createInMemoryLedgerStore,
  createLedgerService,
  type InMemoryLedgerStore,
  type LedgerActor,
  type LedgerService,
  type LedgerStoreOperation,
} from "../../../data/src/ledger/index";
import {
  BONUS_COEFFICIENT_HIGH,
  BONUS_COEFFICIENT_LOW,
  BONUS_THRESHOLD_MINUTES,
  PAYROLL_LOG_MARKERS,
  PayrollCalculationError,
  createInMemoryPayrollCalendarPort,
  createInMemoryPayrollEmployeePort,
  createInMemoryPayrollLeavePort,
  createInMemoryPayrollRatePort,
  createInMemoryPayrollRfcPaymentPort,
  createInMemoryPayrollStore,
  createInMemoryPayrollTimePort,
  createPayrollCalculation,
  createPayrollLedgerPort,
  createSequentialPayrollIdGenerator,
  type CalculatePayslipInput,
  type InMemoryPayrollCalendarRecord,
  type InMemoryPayrollEmployeeRecord,
  type InMemoryPayrollLeaveRecord,
  type InMemoryPayrollRateRecord,
  type InMemoryPayrollRfcPaymentPort,
  type InMemoryPayrollTimeRecord,
  type PayrollActor,
  type PayrollCalculation,
  type PayrollRfcPaymentLink,
  type PayrollRfcPaymentOperation,
  type PayslipCalculation,
  type PayslipParticipationLine,
  type UpsertPayslipInput,
} from "./index";

const TENANT = "tenant-1";
const EMPLOYEE = "emp-1";
const FIXED_NOW = "2026-11-28T12:00:00.000Z";
const CLOCK = Object.freeze({ now: () => FIXED_NOW });

const ADMIN: PayrollActor = Object.freeze({
  id: "actor-admin",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
  employeeId: null,
});

const AUDITOR: PayrollActor = Object.freeze({
  id: "actor-auditor",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
  employeeId: null,
});

const CLIENT: PayrollActor = Object.freeze({
  id: "actor-client",
  kind: "client",
  employerId: "client-1",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze(["payroll:read"]),
  employeeId: null,
});

const LEDGER_ADMIN: LedgerActor = Object.freeze({
  id: "actor-admin",
  employerId: TENANT,
  kind: "internal",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

const EMPLOYEES: readonly InMemoryPayrollEmployeeRecord[] = Object.freeze([
  Object.freeze({
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    employmentStatus: "Работает",
  }),
]);

const RATES: readonly InMemoryPayrollRateRecord[] = Object.freeze([
  Object.freeze({
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    effectiveDate: "2026-01-01",
    executorRate: "500",
    responsibleRate: "1000",
    traineeRate: "200",
    fixedPay: "0",
    rfcRate: "300",
  }),
]);

const MIXED_TIME: readonly InMemoryPayrollTimeRecord[] = Object.freeze([
  Object.freeze({
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    taskId: "task-a",
    projectId: null,
    clientId: null,
    type: "Ответственный" as const,
    minutes: 120n,
    clientMinutes: 60n,
    acceptedMinutes: 120n,
  }),
  Object.freeze({
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    taskId: "task-a",
    projectId: null,
    clientId: null,
    type: "Исполнитель" as const,
    minutes: 60n,
    clientMinutes: 0n,
    acceptedMinutes: null,
  }),
  Object.freeze({
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    taskId: "task-b",
    projectId: null,
    clientId: null,
    type: "Автор" as const,
    minutes: 30n,
    clientMinutes: 0n,
    acceptedMinutes: null,
  }),
  Object.freeze({
    tenantId: TENANT,
    employeeId: EMPLOYEE,
    taskId: "task-b",
    projectId: null,
    clientId: null,
    type: "Куратор" as const,
    minutes: 60n,
    clientMinutes: 30n,
    acceptedMinutes: null,
  }),
]);

interface HarnessOptions {
  readonly employees?: readonly InMemoryPayrollEmployeeRecord[];
  readonly rates?: readonly InMemoryPayrollRateRecord[];
  readonly time?: readonly InMemoryPayrollTimeRecord[];
  readonly leave?: readonly InMemoryPayrollLeaveRecord[];
  readonly calendar?: readonly InMemoryPayrollCalendarRecord[];
  readonly ledgerFault?: (
    operation: LedgerStoreOperation,
  ) => Error | undefined;
  readonly rfcPaymentLinks?: readonly PayrollRfcPaymentLink[];
  readonly rfcPaymentFault?: (
    operation: PayrollRfcPaymentOperation,
  ) => Error | undefined;
}

interface PayrollHarness {
  readonly payroll: PayrollCalculation;
  readonly store: ReturnType<typeof createInMemoryPayrollStore>;
  readonly ledgerStore: InMemoryLedgerStore;
  readonly ledgerService: LedgerService;
  readonly rfcPayments: InMemoryPayrollRfcPaymentPort;
  readonly logs: readonly string[];
}

function createHarness(options: HarnessOptions = {}): PayrollHarness {
  const logs: string[] = [];
  const logger = Object.freeze({
    info: (message: string) => {
      logs.push(message);
    },
  });
  const ledgerStore = createInMemoryLedgerStore(
    options.ledgerFault === undefined
      ? {}
      : { fault: options.ledgerFault },
  );
  const ledgerService = createLedgerService({
    store: ledgerStore,
    clock: CLOCK,
    idGenerator: createSequentialPayrollIdGenerator("movement"),
  });
  const rfcPayments = createInMemoryPayrollRfcPaymentPort({
    ...(options.rfcPaymentLinks === undefined
      ? {}
      : { links: options.rfcPaymentLinks }),
    ...(options.rfcPaymentFault === undefined
      ? {}
      : { fault: options.rfcPaymentFault }),
  });
  const store = createInMemoryPayrollStore({
    logger,
    ledger: ledgerStore,
    rfcPayments,
  });
  const payroll = createPayrollCalculation({
    transactions: store,
    clock: CLOCK,
    logger,
    ids: createSequentialPayrollIdGenerator("payslip"),
    employees: createInMemoryPayrollEmployeePort(
      options.employees ?? EMPLOYEES,
    ),
    rates: createInMemoryPayrollRatePort(options.rates ?? RATES),
    time: createInMemoryPayrollTimePort(options.time ?? MIXED_TIME),
    leave: createInMemoryPayrollLeavePort(options.leave ?? []),
    calendar: createInMemoryPayrollCalendarPort(options.calendar ?? []),
    ledger: createPayrollLedgerPort(ledgerService),
    rfcPayments,
  });
  return Object.freeze({
    payroll,
    store,
    ledgerStore,
    ledgerService,
    rfcPayments,
    logs,
  });
}

function baseInput(
  overrides: Partial<CalculatePayslipInput> = {},
): CalculatePayslipInput {
  return {
    employeeId: EMPLOYEE,
    periodFrom: "2026-11-01",
    periodTo: "2026-11-30",
    documentDate: "2026-11-30T00:00:00.000Z",
    ...overrides,
  };
}

function upsertInput(
  overrides: Partial<UpsertPayslipInput> = {},
): UpsertPayslipInput {
  return {
    ...baseInput(),
    sourceUuid: "document-uuid-1",
    sourceCode: "РЛ-000001",
    ...overrides,
  };
}

function lineOf(
  calculation: PayslipCalculation,
  type: PayslipParticipationLine["type"],
): PayslipParticipationLine {
  const line = calculation.lines.find((candidate) => candidate.type === type);
  if (line === undefined) {
    throw new Error(`missing ${type} line`);
  }
  return line;
}

function format(value: Decimal): string {
  return formatDecimal(value);
}

async function createPayslip(
  harness: PayrollHarness,
  overrides: Partial<UpsertPayslipInput> = {},
) {
  return harness.payroll.payslips.upsert(ADMIN, upsertInput(overrides));
}

async function expectError(
  operation: Promise<unknown>,
): Promise<PayrollCalculationError> {
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(PayrollCalculationError);
    return error as PayrollCalculationError;
  }
  throw new Error("expected a PayrollCalculationError");
}

function listLedgerMovements(
  harness: PayrollHarness,
  payslipId: string,
) {
  return harness.ledgerService.listMovements(
    {
      register: "РасчетныйЛист",
      actor: LEDGER_ADMIN,
      recorder: {
        documentType: "РасчетныйЛист",
        id: payslipId,
        tenantId: TENANT,
      },
    },
    harness.ledgerStore.transaction,
  );
}

describe("payroll participation rates", () => {
  test("mixed-role payslip matches each source participation rate", async () => {
    const harness = createHarness();
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput(),
    );

    const responsible = lineOf(calculation, "Ответственный");
    const executor = lineOf(calculation, "Исполнитель");
    const author = lineOf(calculation, "Автор");
    const curator = lineOf(calculation, "Куратор");

    expect(responsible.rateField).toBe("responsibleRate");
    expect(format(responsible.rate)).toBe("1000.00");
    expect(format(responsible.baseAmount)).toBe("2000.00");
    expect(format(responsible.bonusAmount)).toBe("250.00");

    expect(executor.rateField).toBe("executorRate");
    expect(format(executor.rate)).toBe("500.00");
    expect(format(executor.baseAmount)).toBe("500.00");
    expect(format(executor.bonusAmount)).toBe("0.00");

    // The dump reuses СтавкаОтветственного for Автор.
    expect(author.rateField).toBe("responsibleRate");
    expect(format(author.rate)).toBe("1000.00");
    expect(format(author.baseAmount)).toBe("500.00");

    // The dump uses СтавкаСтажера for Куратор.
    expect(curator.rateField).toBe("traineeRate");
    expect(format(curator.rate)).toBe("200.00");
    expect(format(curator.baseAmount)).toBe("200.00");

    expect(format(calculation.totals.responsible)).toBe("2000.00");
    expect(format(calculation.totals.executor)).toBe("500.00");
    expect(format(calculation.totals.author)).toBe("500.00");
    expect(format(calculation.totals.curator)).toBe("200.00");
    expect(format(calculation.totals.bonus)).toBe("250.00");
    expect(format(calculation.totals.amount)).toBe("3450.00");
    expect(format(calculation.totals.lineTotal)).toBe("3450.00");
    expect(format(calculation.roundingCorrection.amount)).toBe("0.00");
  });

  test("author and curator never receive a bonus line", async () => {
    const harness = createHarness();
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput(),
    );
    expect(format(lineOf(calculation, "Автор").bonusAmount)).toBe("0.00");
    expect(format(lineOf(calculation, "Куратор").bonusAmount)).toBe("0.00");
    expect(format(lineOf(calculation, "Исполнитель").bonusAmount)).toBe("0.00");
  });
});

describe("bonus coefficient threshold", () => {
  const rate = parseDecimal("1000");

  test("just below 70 responsible client hours uses 1/4", () => {
    const harness = createHarness();
    const allocation = harness.payroll.bonusAllocator.allocate({
      rate,
      clientMinutes: BONUS_THRESHOLD_MINUTES - 1n,
    });
    expect(format(allocation.coefficient)).toBe("0.25");
    expect(format(BONUS_COEFFICIENT_LOW)).toBe("0.25");
    expect(allocation.thresholdReached).toBe(false);
    expect(format(allocation.bonus)).toBe("17495.83");
  });

  test("exactly 70 responsible client hours stays at 1/4", () => {
    const harness = createHarness();
    const allocation = harness.payroll.bonusAllocator.allocate({
      rate,
      clientMinutes: BONUS_THRESHOLD_MINUTES,
    });
    expect(format(allocation.coefficient)).toBe("0.25");
    expect(allocation.thresholdReached).toBe(false);
    expect(format(allocation.bonus)).toBe("17500.00");
  });

  test("just above 70 responsible client hours switches to 1/2", () => {
    const harness = createHarness();
    const allocation = harness.payroll.bonusAllocator.allocate({
      rate,
      clientMinutes: BONUS_THRESHOLD_MINUTES + 1n,
    });
    expect(format(allocation.coefficient)).toBe("0.50");
    expect(format(BONUS_COEFFICIENT_HIGH)).toBe("0.50");
    expect(allocation.thresholdReached).toBe(true);
    expect(format(allocation.bonus)).toBe("35008.33");
  });

  test("payslip bonus uses the same boundary for the responsible line", async () => {
    const harness = createHarness();
    const atBoundary = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput({
        participation: Array.from({ length: 5 }, (_, index) =>
          Object.freeze({
            taskId: `task-z${index}`,
            projectId: null,
            clientId: null,
            type: "Ответственный" as const,
            minutes: 60n,
            clientMinutes: 840n,
            acceptedMinutes: null,
          }),
        ),
      }),
    );
    expect(format(atBoundary.totals.bonus)).toBe("17500.00");

    const aboveBoundary = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput({
        participation: [
          ...Array.from({ length: 4 }, (_, index) =>
            Object.freeze({
              taskId: `task-z${index}`,
              projectId: null,
              clientId: null,
              type: "Ответственный" as const,
              minutes: 60n,
              clientMinutes: 999n,
              acceptedMinutes: null,
            }),
          ),
          Object.freeze({
            taskId: "task-z4",
            projectId: null,
            clientId: null,
            type: "Ответственный" as const,
            minutes: 60n,
            clientMinutes: 205n,
            acceptedMinutes: null,
          }),
        ],
      }),
    );
    expect(format(aboveBoundary.totals.bonus)).toBe("35008.33");
  });
});

describe("fixed-pay allocation", () => {
  test("allocates the fixed amount by participation minutes", async () => {
    const harness = createHarness({
      rates: [
        {
          tenantId: TENANT,
          employeeId: EMPLOYEE,
          effectiveDate: "2026-01-01",
          executorRate: "0",
          responsibleRate: "0",
          traineeRate: "0",
          fixedPay: "6000",
          rfcRate: "0",
        },
      ],
    });
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput(),
    );
    expect(format(lineOf(calculation, "Ответственный").fixedAllocation)).toBe(
      "2666.67",
    );
    expect(format(lineOf(calculation, "Исполнитель").fixedAllocation)).toBe(
      "1333.33",
    );
    expect(format(lineOf(calculation, "Автор").fixedAllocation)).toBe(
      "666.67",
    );
    expect(format(lineOf(calculation, "Куратор").fixedAllocation)).toBe(
      "1333.33",
    );
    expect(format(calculation.totals.fixedAllocation)).toBe("6000.00");
    expect(format(calculation.totals.fixed)).toBe("6000.00");
    expect(format(calculation.totals.amount)).toBe("6000.00");
    expect(format(calculation.totals.lineTotal)).toBe("6000.00");
  });

  test("zero total minutes yields zero fixed allocation", async () => {
    const harness = createHarness();
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput({ participation: [] }),
    );
    expect(calculation.lines).toHaveLength(0);
    expect(format(calculation.totals.fixedAllocation)).toBe("0.00");
    expect(format(calculation.totals.amount)).toBe("0.00");
  });
});

describe("vacation pay", () => {
  test("pro-rates the payable amount over the period overlap", async () => {
    const calendar: readonly InMemoryPayrollCalendarRecord[] = Array.from(
      { length: 11 },
      (_, index) => {
        const day = String(20 + index).padStart(2, "0");
        return Object.freeze({
          tenantId: TENANT,
          date: `2026-11-${day}`,
          workingDay: index < 8,
          dayType: null,
        });
      },
    );
    const harness = createHarness({ calendar });
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput({
        vacation: [
          {
            leaveSheetId: "leave-sheet-1",
            startDate: "2026-11-20",
            endDate: "2026-12-04",
            payableAmount: parseDecimal("15000"),
          },
        ],
      }),
    );
    expect(calculation.vacationLines).toHaveLength(1);
    const vacation = calculation.vacationLines[0];
    if (vacation === undefined) {
      throw new Error("missing vacation line");
    }
    expect(vacation.overlapDays).toBe(11);
    expect(vacation.totalDays).toBe(15);
    expect(vacation.workingDays).toBe(8);
    expect(format(vacation.amount)).toBe("11000.00");
    expect(format(calculation.totals.vacationPay)).toBe("11000.00");
    // The dump's ОбщаяСумма excludes СуммаОтпускные.
    expect(format(calculation.totals.amount)).toBe("3450.00");
    expect(format(calculation.totals.lineTotal)).toBe("3450.00");
  });

  test("RFC and partnership sums are part of the declared total", async () => {
    const harness = createHarness();
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput({
        participation: [
          {
            taskId: "task-a",
            projectId: null,
            clientId: null,
            type: "Исполнитель",
            minutes: 60n,
            clientMinutes: 0n,
            acceptedMinutes: null,
          },
        ],
        rfc: [{ rfcId: "rfc-1", clientId: null, minutes: 60n }],
        partnership: [
          {
            counterpartyId: "partner-1",
            hours: parseDecimal("2"),
            amount: parseDecimal("1000"),
          },
        ],
      }),
    );
    expect(format(calculation.totals.executor)).toBe("500.00");
    expect(format(calculation.totals.rfc)).toBe("300.00");
    expect(format(calculation.totals.partnership)).toBe("1000.00");
    expect(format(calculation.totals.amount)).toBe("1800.00");
    expect(format(calculation.totals.lineTotal)).toBe("1800.00");
    expect(format(calculation.totals.vacationPay)).toBe("0.00");
  });

  test("ignores leave sheets outside the payslip period", async () => {
    const harness = createHarness();
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput({
        vacation: [
          {
            leaveSheetId: "leave-sheet-2",
            startDate: "2026-12-01",
            endDate: "2026-12-10",
            payableAmount: parseDecimal("9000"),
          },
        ],
      }),
    );
    expect(calculation.vacationLines).toHaveLength(0);
    expect(format(calculation.totals.vacationPay)).toBe("0.00");
  });
});

describe("rounding reconciliation", () => {
  test("first participation line absorbs the declared-total difference", async () => {
    const harness = createHarness();
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput({
        fixedPay: "100",
        declaredTotal: "124.99",
        participation: [
          {
            taskId: "task-r",
            projectId: null,
            clientId: null,
            type: "Ответственный",
            minutes: 1n,
            clientMinutes: 0n,
            acceptedMinutes: null,
          },
          {
            taskId: "task-e",
            projectId: null,
            clientId: null,
            type: "Исполнитель",
            minutes: 1n,
            clientMinutes: 0n,
            acceptedMinutes: null,
          },
        ],
      }),
    );
    expect(format(calculation.roundingCorrection.amount)).toBe("-0.01");
    const first = calculation.lines[0];
    if (first === undefined) {
      throw new Error("missing responsible line");
    }
    expect(calculation.roundingCorrection.appliedToLineId).toBe(first.id);
    expect(format(first.fixedAllocation)).toBe("49.99");
    expect(format(calculation.totals.lineTotal)).toBe("124.99");
    expect(format(calculation.totals.amount)).toBe("124.99");
  });

  test("multiple same-role lines reconcile to the one-rounding header total", async () => {
    const harness = createHarness();
    const calculation = await harness.payroll.payslips.calculate(
      ADMIN,
      baseInput({
        participation: [
          {
            taskId: "task-1",
            projectId: null,
            clientId: null,
            type: "Ответственный",
            minutes: 1n,
            clientMinutes: 0n,
            acceptedMinutes: null,
          },
          {
            taskId: "task-2",
            projectId: null,
            clientId: null,
            type: "Ответственный",
            minutes: 1n,
            clientMinutes: 0n,
            acceptedMinutes: null,
          },
        ],
      }),
    );
    // Per-line 16.67 + 16.67 = 33.34, but the document header rounds once to 33.33.
    expect(format(calculation.totals.responsible)).toBe("33.33");
    expect(format(calculation.totals.amount)).toBe("33.33");
    expect(format(calculation.roundingCorrection.amount)).toBe("-0.01");
    expect(format(calculation.totals.lineTotal)).toBe("33.33");
  });

  test("declared total must match the sum when no participation line can absorb it", async () => {
    const harness = createHarness();
    const error = await expectError(
      harness.payroll.payslips.calculate(
        ADMIN,
        baseInput({ participation: [], declaredTotal: "10.00" }),
      ),
    );
    expect(error.code).toBe("PAYROLLCALCULATION_INVALID_INPUT");
    expect(error.field).toBe("declaredTotal");
  });
});

describe("posting and ledger movement", () => {
  test("posting writes the seven-resource РасчетныйЛист movement through M-030", async () => {
    const harness = createHarness();
    const created = await createPayslip(harness);
    const payslipId = created.payslip.id;

    const posted = await harness.payroll.payslips.post(ADMIN, { payslipId });
    expect(posted.status).toBe("posted");
    expect(posted.payslip.posted).toBe(true);
    expect(posted.payslip.version).toBe("2");

    const movements = await listLedgerMovements(harness, payslipId);
    expect(movements).toHaveLength(1);
    const movement = movements[0];
    if (movement === undefined) {
      throw new Error("missing ledger movement");
    }
    expect(movement.register).toBe("РасчетныйЛист");
    expect(movement.recorder.id).toBe(payslipId);
    expect(movement.dimensions).toHaveLength(1);
    expect(movement.dimensions[0]?.name).toBe("Сотрудник");
    expect(movement.dimensions[0]?.id).toBe(EMPLOYEE);
    expect(Object.keys(movement.resources).sort()).toEqual(
      [
        "Сумма",
        "СуммаАвтора",
        "СуммаБонусная",
        "СуммаИсполнителя",
        "СуммаКуратора",
        "СуммаОтветственного",
        "СуммаФиксированная",
      ].sort(),
    );
    expect(format(movement.resources["Сумма"] as Decimal)).toBe("3450.00");
    expect(format(movement.resources["СуммаБонусная"] as Decimal)).toBe(
      "250.00",
    );
    expect(format(movement.resources["СуммаОтветственного"] as Decimal)).toBe(
      "2000.00",
    );
    expect(format(movement.resources["СуммаИсполнителя"] as Decimal)).toBe(
      "500.00",
    );
    expect(format(movement.resources["СуммаАвтора"] as Decimal)).toBe(
      "500.00",
    );
    expect(format(movement.resources["СуммаКуратора"] as Decimal)).toBe(
      "200.00",
    );
    expect(format(movement.resources["СуммаФиксированная"] as Decimal)).toBe(
      "0.00",
    );

    const replayed = await harness.payroll.payslips.post(ADMIN, { payslipId });
    expect(replayed.status).toBe("unchanged");
    expect(await listLedgerMovements(harness, payslipId)).toHaveLength(1);
  });

  test("unpost removes the movement and restores НаПроверке", async () => {
    const harness = createHarness();
    const created = await createPayslip(harness);
    const payslipId = created.payslip.id;
    await harness.payroll.payslips.post(ADMIN, { payslipId });

    const unposted = await harness.payroll.payslips.unpost(ADMIN, {
      payslipId,
    });
    expect(unposted.status).toBe("unposted");
    expect(unposted.payslip.posted).toBe(false);
    expect(unposted.payslip.status).toBe("НаПроверке");
    expect(await listLedgerMovements(harness, payslipId)).toHaveLength(0);

    const replayed = await harness.payroll.payslips.unpost(ADMIN, {
      payslipId,
    });
    expect(replayed.status).toBe("unchanged");
  });

  test("posted payslips are read-only until unposted", async () => {
    const harness = createHarness();
    const created = await createPayslip(harness);
    const payslipId = created.payslip.id;
    await harness.payroll.payslips.post(ADMIN, { payslipId });

    const lock = await expectError(
      harness.payroll.payslips.upsert(
        ADMIN,
        upsertInput({ status: "Согласование" }),
      ),
    );
    expect(lock.code).toBe("PAYROLLCALCULATION_POSTED_LOCK");

    const deleteLock = await expectError(
      harness.payroll.payslips.softDelete(ADMIN, { payslipId }),
    );
    expect(deleteLock.code).toBe("PAYROLLCALCULATION_POSTED_LOCK");

    const unposted = await harness.payroll.payslips.unpost(ADMIN, {
      payslipId,
    });
    expect(unposted.payslip.posted).toBe(false);
    const updated = await harness.payroll.payslips.upsert(
      ADMIN,
      upsertInput({ status: "Согласование", expectedVersion: 3n }),
    );
    expect(updated.status).toBe("updated");
  });

  test("a ledger failure rolls back posting, state and history atomically", async () => {
    const harness = createHarness({
      ledgerFault: (operation) =>
        operation === "replaceRecorderMovements"
          ? new Error("ledger write failed")
          : undefined,
    });
    const created = await createPayslip(harness);
    const payslipId = created.payslip.id;

    const error = await expectError(
      harness.payroll.payslips.post(ADMIN, { payslipId }),
    );
    expect(error.code).toBe("PAYROLLCALCULATION_LEDGER_MOVEMENT_FAILED");

    const snapshot = harness.store.snapshot();
    expect(snapshot.payslips).toHaveLength(1);
    expect(snapshot.payslips[0]?.posted).toBe(false);
    expect(snapshot.payslips[0]?.version).toBe(1n);
    expect(snapshot.history).toHaveLength(1);
    expect(await listLedgerMovements(harness, payslipId)).toHaveLength(0);
  });
});

describe("RFC payment records (V-M-032 scenario 3)", () => {
  const BASE_LINKS: readonly PayrollRfcPaymentLink[] = Object.freeze([
    Object.freeze({ tenantId: TENANT, rfcId: "rfc-1", payslipId: null }),
    Object.freeze({ tenantId: TENANT, rfcId: "rfc-2", payslipId: null }),
    Object.freeze({ tenantId: TENANT, rfcId: "rfc-3", payslipId: null }),
  ]);

  const RFC_INPUT = Object.freeze([
    Object.freeze({ rfcId: "rfc-1", clientId: null, minutes: 60n }),
    Object.freeze({ rfcId: "rfc-2", clientId: null, minutes: 30n }),
  ]);

  test("posting links exactly the confirmed RFC payment records", async () => {
    const harness = createHarness({ rfcPaymentLinks: BASE_LINKS });
    const created = await createPayslip(harness, {
      rfc: [
        ...RFC_INPUT,
        Object.freeze({ rfcId: "rfc-missing", clientId: null, minutes: 15n }),
      ],
    });
    const payslipId = created.payslip.id;

    const posted = await harness.payroll.payslips.post(ADMIN, { payslipId });
    expect(posted.status).toBe("posted");

    expect(harness.rfcPayments.links()).toEqual([
      { tenantId: TENANT, rfcId: "rfc-1", payslipId },
      { tenantId: TENANT, rfcId: "rfc-2", payslipId },
      { tenantId: TENANT, rfcId: "rfc-3", payslipId: null },
    ]);
    // The dump never creates a missing RFCДляОплаты row (ObjectModule.bsl:320).
    expect(
      harness.rfcPayments
        .links()
        .some((link) => link.rfcId === "rfc-missing"),
    ).toBe(false);
    expect(
      harness.rfcPayments.changes().map((change) => [
        change.rfcId,
        change.kind,
      ]),
    ).toEqual([
      ["rfc-1", "linked"],
      ["rfc-2", "linked"],
    ]);

    // Scenario 3 also requires that payroll stays internal to clients.
    const deniedPost = await expectError(
      harness.payroll.payslips.post(CLIENT, { payslipId }),
    );
    expect(deniedPost.code).toBe("PAYROLLCALCULATION_POLICY_VIOLATION");
    const deniedRead = await expectError(
      harness.payroll.payslips.get(CLIENT, payslipId),
    );
    expect(deniedRead.code).toBe("PAYROLLCALCULATION_POLICY_VIOLATION");
  });

  test("replaying posting does not duplicate the link changes", async () => {
    const harness = createHarness({ rfcPaymentLinks: BASE_LINKS });
    const created = await createPayslip(harness, { rfc: [...RFC_INPUT] });
    const payslipId = created.payslip.id;

    await harness.payroll.payslips.post(ADMIN, { payslipId });
    expect(harness.rfcPayments.changes()).toHaveLength(2);

    const replay = await harness.payroll.payslips.post(ADMIN, { payslipId });
    expect(replay.status).toBe("unchanged");
    expect(harness.rfcPayments.changes()).toHaveLength(2);
    expect(
      harness.rfcPayments
        .links()
        .filter((link) => link.payslipId === payslipId),
    ).toHaveLength(2);

    // The register operation itself is idempotent inside a transaction.
    const replayed = await harness.rfcPayments.withTransaction(
      async (transaction) =>
        harness.rfcPayments.applyPostedLinks(transaction, {
          tenantId: TENANT,
          payslipId,
          rfcIds: ["rfc-1", "rfc-2"],
        }),
    );
    expect(replayed).toHaveLength(0);
    expect(harness.rfcPayments.changes()).toHaveLength(2);
  });

  test("unpost clears every RFC payment link owned by the payslip", async () => {
    const harness = createHarness({
      rfcPaymentLinks: [
        ...BASE_LINKS,
        Object.freeze({
          tenantId: TENANT,
          rfcId: "rfc-other",
          payslipId: "other-payslip",
        }),
      ],
    });
    const created = await createPayslip(harness, { rfc: [...RFC_INPUT] });
    const payslipId = created.payslip.id;
    await harness.payroll.payslips.post(ADMIN, { payslipId });

    const unposted = await harness.payroll.payslips.unpost(ADMIN, {
      payslipId,
    });
    expect(unposted.status).toBe("unposted");

    const links = harness.rfcPayments.links();
    expect(links.find((link) => link.rfcId === "rfc-1")?.payslipId).toBeNull();
    expect(links.find((link) => link.rfcId === "rfc-2")?.payslipId).toBeNull();
    expect(
      links.find((link) => link.rfcId === "rfc-other")?.payslipId,
    ).toBe("other-payslip");
    expect(
      harness.rfcPayments
        .changes()
        .filter((change) => change.kind === "cleared")
        .map((change) => change.rfcId),
    ).toEqual(["rfc-1", "rfc-2"]);

    const replay = await harness.payroll.payslips.unpost(ADMIN, { payslipId });
    expect(replay.status).toBe("unchanged");
    expect(
      harness.rfcPayments
        .changes()
        .filter((change) => change.kind === "cleared"),
    ).toHaveLength(2);
  });

  test("an RFC register failure rolls back posting, state, history and ledger", async () => {
    const harness = createHarness({
      rfcPaymentLinks: BASE_LINKS,
      rfcPaymentFault: (operation) =>
        operation === "applyPostedLinks"
          ? new Error("rfc register write failed")
          : undefined,
    });
    const created = await createPayslip(harness, { rfc: [...RFC_INPUT] });
    const payslipId = created.payslip.id;

    const error = await expectError(
      harness.payroll.payslips.post(ADMIN, { payslipId }),
    );
    expect(error.code).toBe("PAYROLLCALCULATION_PAYMENT_LINK_FAILED");
    expect(error.field).toBe("rfcPayments");

    const snapshot = harness.store.snapshot();
    expect(snapshot.payslips).toHaveLength(1);
    expect(snapshot.payslips[0]?.posted).toBe(false);
    expect(snapshot.payslips[0]?.version).toBe(1n);
    expect(snapshot.history).toHaveLength(1);
    expect(await listLedgerMovements(harness, payslipId)).toHaveLength(0);
    expect(
      harness.rfcPayments
        .links()
        .every((link) => link.payslipId === null),
    ).toBe(true);
    expect(harness.rfcPayments.changes()).toHaveLength(0);
  });

  test("posting a payslip without RFC rows writes no payment records", async () => {
    const harness = createHarness({ rfcPaymentLinks: BASE_LINKS });
    const created = await createPayslip(harness);
    expect(created.payslip.rfcLines).toHaveLength(0);

    const posted = await harness.payroll.payslips.post(ADMIN, {
      payslipId: created.payslip.id,
    });
    expect(posted.status).toBe("posted");
    expect(harness.rfcPayments.changes()).toHaveLength(0);
    expect(
      harness.rfcPayments
        .links()
        .every((link) => link.payslipId === null),
    ).toBe(true);
  });
});

describe("authorization", () => {
  test("canonical permission vocabulary rejects an ad-hoc permission", async () => {
    const harness = createHarness();
    const actor: PayrollActor = Object.freeze({
      ...ADMIN,
      permissions: Object.freeze(["payroll:write"]),
    });
    const error = await expectError(
      harness.payroll.payslips.calculate(actor, baseInput()),
    );
    expect(error.code).toBe("PAYROLLCALCULATION_POLICY_VIOLATION");
    expect(error.cause).toBe("permission-vocabulary");
  });

  test("a client actor is denied even with a payroll permission string", async () => {
    const harness = createHarness();
    const calculation = await expectError(
      harness.payroll.payslips.calculate(CLIENT, baseInput()),
    );
    expect(calculation.code).toBe("PAYROLLCALCULATION_POLICY_VIOLATION");
    expect(calculation.cause).toBe("actor-kind");

    const read = await expectError(
      harness.payroll.payslips.list(CLIENT),
    );
    expect(read.cause).toBe("actor-kind");
  });

  test("an auditor may read but may not write payroll", async () => {
    const harness = createHarness();
    const created = await createPayslip(harness);
    const view = await harness.payroll.payslips.get(
      AUDITOR,
      created.payslip.id,
    );
    expect(view.id).toBe(created.payslip.id);
    expect(await harness.payroll.payslips.list(AUDITOR)).toHaveLength(1);

    const denied = await expectError(
      harness.payroll.payslips.upsert(AUDITOR, upsertInput()),
    );
    expect(denied.code).toBe("PAYROLLCALCULATION_POLICY_VIOLATION");
  });
});

describe("versions, idempotency and history", () => {
  test("idempotent upsert by source key does not write again", async () => {
    const harness = createHarness();
    const first = await createPayslip(harness);
    const second = await createPayslip(harness);
    expect(first.status).toBe("created");
    expect(second.status).toBe("unchanged");
    expect(second.payslip.id).toBe(first.payslip.id);
    expect(second.payslip.version).toBe("1");
    expect(harness.store.snapshot().history).toHaveLength(1);
  });

  test("stale expected version fails and the current version updates", async () => {
    const harness = createHarness();
    const first = await createPayslip(harness);
    const conflict = await expectError(
      harness.payroll.payslips.upsert(
        ADMIN,
        upsertInput({ status: "Согласование", expectedVersion: 0n }),
      ),
    );
    expect(conflict.code).toBe("PAYROLLCALCULATION_VERSION_CONFLICT");

    const updated = await harness.payroll.payslips.upsert(
      ADMIN,
      upsertInput({ status: "Согласование", expectedVersion: 1n }),
    );
    expect(updated.status).toBe("updated");
    expect(updated.payslip.version).toBe("2");
    expect(updated.payslip.status).toBe("Согласование");
    expect(updated.payslip.id).toBe(first.payslip.id);
  });

  test("every write appends one immutable history snapshot", async () => {
    const harness = createHarness();
    const created = await createPayslip(harness);
    const payslipId = created.payslip.id;
    await harness.payroll.payslips.upsert(
      ADMIN,
      upsertInput({ status: "Согласование", expectedVersion: 1n }),
    );
    await harness.payroll.payslips.post(ADMIN, { payslipId });
    await harness.payroll.payslips.unpost(ADMIN, { payslipId });
    await harness.payroll.payslips.softDelete(ADMIN, { payslipId });

    const history = await harness.payroll.payslips.history(ADMIN, payslipId);
    expect(history.map((entry) => entry.operation)).toEqual([
      "create",
      "update",
      "post",
      "unpost",
      "soft-delete",
    ]);
    expect(history.map((entry) => entry.version)).toEqual([
      1n,
      2n,
      3n,
      4n,
      5n,
    ]);
    const first = history[0];
    if (first === undefined) {
      throw new Error("missing history");
    }
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.snapshot)).toBe(true);
    expect(Object.isFrozen(first.snapshot.lines)).toBe(true);
    expect(first.snapshot.posted).toBe(false);
    expect(format(first.snapshot.totals.amount)).toBe("3450.00");

    expect(await harness.payroll.payslips.list(ADMIN)).toHaveLength(0);
  });
});

describe("reference errors and markers", () => {
  test("missing employee and missing effective rate are typed reference errors", async () => {
    const noEmployee = createHarness({ employees: [] });
    const employeeError = await expectError(
      noEmployee.payroll.payslips.calculate(ADMIN, baseInput()),
    );
    expect(employeeError.code).toBe("PAYROLLCALCULATION_UNKNOWN_REFERENCE");

    const noRate = createHarness({ rates: [] });
    const rateError = await expectError(
      noRate.payroll.payslips.calculate(ADMIN, baseInput()),
    );
    expect(rateError.code).toBe("PAYROLLCALCULATION_UNKNOWN_REFERENCE");
  });

  test("required V-M-032 markers are emitted and logs carry no payloads", async () => {
    const harness = createHarness();
    await harness.payroll.payslips.calculate(ADMIN, baseInput());
    await createPayslip(harness);

    expect(PAYROLL_LOG_MARKERS.calculateBonus).toBe(
      "[PayrollCalculation][BonusAllocator][BLOCK_CALCULATE_BONUS]",
    );
    expect(PAYROLL_LOG_MARKERS.reconcileTotal).toBe(
      "[PayrollCalculation][PayrollCalculator][BLOCK_RECONCILE_TOTAL]",
    );
    expect(
      harness.logs.some((message) =>
        message.startsWith(
          "[PayrollCalculation][BonusAllocator][BLOCK_CALCULATE_BONUS]",
        ),
      ),
    ).toBe(true);
    expect(
      harness.logs.some((message) =>
        message.startsWith(
          "[PayrollCalculation][PayrollCalculator][BLOCK_RECONCILE_TOTAL]",
        ),
      ),
    ).toBe(true);
    for (const message of harness.logs) {
      expect(message.startsWith("[PayrollCalculation]")).toBe(true);
      expect(message).not.toContain(EMPLOYEE);
      expect(message).not.toContain("3450");
      expect(message).not.toMatch(/\d+\.\d{2}/);
    }
  });
});
