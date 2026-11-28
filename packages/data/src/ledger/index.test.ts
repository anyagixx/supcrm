import { describe, expect, test } from "bun:test";
import {
  addDecimal,
  formatDecimal,
  parseDecimal,
  subtractDecimal,
  toUtcTimestamp,
} from "../foundation/index";
import {
  LEDGER_LOG_MARKERS,
  LEDGER_PERMISSIONS,
  LEDGER_REGISTERS,
  LEDGER_REGISTER_NAMES,
  LedgerEngineError,
  buildLeaveSheetMovements,
  buildPayrollSheetMovements,
  buildTimesheetBridgeMovements,
  createInMemoryLedgerDependencyProbe,
  createInMemoryLedgerStore,
  createLedgerService,
  createLedgerTransaction,
  getRegisterDefinition,
  type LedgerActor,
  type LedgerDecimalInput,
  type LedgerDependency,
  type LedgerMovementLineInput,
  type LedgerRecorderRef,
  type LedgerService,
  type LedgerStoreOperation,
  type PostMovementsInput,
} from "./index";

const FIXED_NOW = toUtcTimestamp("2026-11-28T00:00:00.000Z");
const FIXED_CLOCK = Object.freeze({ now: () => FIXED_NOW });
const NOVEMBER = toUtcTimestamp("2026-11-01T00:00:00.000Z");
const NOVEMBER_MID = toUtcTimestamp("2026-11-15T00:00:00.000Z");
const DECEMBER = toUtcTimestamp("2026-12-01T00:00:00.000Z");
const TENANT = "tenant-1";
const OTHER_TENANT = "tenant-2";

const LEAVE_RECORDER: LedgerRecorderRef = Object.freeze({
  documentType: "ОтпускнойЛист",
  id: "leave-sheet-1",
  tenantId: TENANT,
});
const SECOND_LEAVE_RECORDER: LedgerRecorderRef = Object.freeze({
  documentType: "ОтпускнойЛист",
  id: "leave-sheet-2",
  tenantId: TENANT,
});
const TIMESHEET_RECORDER: LedgerRecorderRef = Object.freeze({
  documentType: "ЛистУчета",
  id: "timesheet-1",
  tenantId: TENANT,
});
const PAYROLL_RECORDER: LedgerRecorderRef = Object.freeze({
  documentType: "РасчетныйЛист",
  id: "payroll-1",
  tenantId: TENANT,
});

const ADMIN_ACTOR: LedgerActor = Object.freeze({
  id: "actor-admin",
  employerId: TENANT,
  kind: "internal",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});
const AUDITOR_ACTOR: LedgerActor = Object.freeze({
  id: "actor-auditor",
  employerId: TENANT,
  kind: "internal",
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
});
const EXECUTOR_ACTOR: LedgerActor = Object.freeze({
  id: "actor-executor",
  employerId: TENANT,
  kind: "internal",
  roles: Object.freeze(["executor"]),
  permissions: Object.freeze([]),
});
const CLIENT_ACTOR: LedgerActor = Object.freeze({
  id: "actor-client",
  employerId: TENANT,
  kind: "client",
  roles: Object.freeze(["client_administrator"]),
  permissions: Object.freeze(["payroll:read"] as const),
});
const OTHER_TENANT_ADMIN: LedgerActor = Object.freeze({
  id: "actor-other",
  employerId: OTHER_TENANT,
  kind: "internal",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

function createHarness(
  options: {
    readonly fault?: (operation: LedgerStoreOperation) => Error | undefined;
  } = {},
): {
  readonly store: ReturnType<typeof createInMemoryLedgerStore>;
  readonly service: LedgerService;
  readonly probe: ReturnType<typeof createInMemoryLedgerDependencyProbe>;
  readonly logs: string[];
} {
  const logs: string[] = [];
  const logger = {
    info: (message: string): void => {
      logs.push(message);
    },
  };
  const store =
    options.fault === undefined
      ? createInMemoryLedgerStore({ logger })
      : createInMemoryLedgerStore({ logger, fault: options.fault });
  const probe = createInMemoryLedgerDependencyProbe();
  let sequence = 0;
  const service = createLedgerService({
    store,
    clock: FIXED_CLOCK,
    idGenerator: () => `movement-${++sequence}`,
    logger,
    dependencyProbe: probe,
  });
  return { store, service, probe, logs };
}

function leaveLine(
  overrides: {
    readonly period?: string;
    readonly employeeId?: string;
    readonly days?: string;
    readonly payableDays?: string;
    readonly amount?: string;
    readonly dayCost?: string;
  } = {},
): LedgerMovementLineInput {
  return Object.freeze({
    period: overrides.period ?? NOVEMBER,
    dimensions: Object.freeze({ Сотрудник: overrides.employeeId ?? "employee-1" }),
    resources: Object.freeze({
      СуммаКОплате: overrides.amount ?? "1000.00",
      КоличествоДней: overrides.days ?? "5",
      КоличествоДнейОплачиваемых: overrides.payableDays ?? "5",
    }),
    attributes: Object.freeze({ СтоимостьДня: overrides.dayCost ?? "200.00" }),
  });
}

function leavePosting(
  lines: readonly LedgerMovementLineInput[],
  recorder: LedgerRecorderRef = LEAVE_RECORDER,
): PostMovementsInput {
  return Object.freeze({
    register: "РасчетОтпускныхДней",
    recorder,
    lines,
  });
}

function timesheetLine(
  overrides: {
    readonly clientId?: string;
    readonly projectId?: string | null;
    readonly taskId?: string;
    readonly amount?: string;
    readonly laborCost?: string;
  } = {},
): LedgerMovementLineInput {
  return Object.freeze({
    period: NOVEMBER,
    dimensions: Object.freeze({
      Клиент: overrides.clientId ?? "client-1",
      Проект: overrides.projectId === undefined ? "project-1" : overrides.projectId,
      Задание: overrides.taskId ?? "task-1",
    }),
    resources: Object.freeze({
      Сумма: overrides.amount ?? "100.00",
      Трудозатраты: overrides.laborCost ?? "1.00",
    }),
  });
}

function timesheetPosting(
  lines: readonly LedgerMovementLineInput[],
  register = "ОплатаПоRFC",
): PostMovementsInput {
  return Object.freeze({ register, recorder: TIMESHEET_RECORDER, lines });
}

function balanceOf(
  harness: ReturnType<typeof createHarness>,
  register: string,
  dimensions?: Readonly<Record<string, string | null>>,
  period?: { readonly from?: string; readonly to?: string },
): Promise<Awaited<ReturnType<LedgerService["getBalance"]>>> {
  return harness.service.getBalance(
    {
      register,
      actor: ADMIN_ACTOR,
      ...(dimensions === undefined ? {} : { dimensions }),
      ...(period === undefined ? {} : { period }),
    },
    harness.store.transaction,
  );
}

async function captureLedgerError(
  action: () => Promise<unknown>,
): Promise<LedgerEngineError> {
  try {
    await action();
  } catch (error) {
    if (error instanceof LedgerEngineError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected a LedgerEngineError.");
}

function totalOf(
  result: { readonly totals: readonly { readonly resource: string; readonly net: ReturnType<typeof parseDecimal> }[] },
  resource: string,
): string {
  const total = result.totals.find((entry) => entry.resource === resource);
  if (total === undefined) {
    throw new Error(`Missing resource ${resource}.`);
  }
  return formatDecimal(total.net);
}

describe("M-030 dump-derived register registry", () => {
  test("declares exactly the five confirmed accumulation registers", () => {
    expect([...LEDGER_REGISTER_NAMES]).toEqual([
      "ОплатаПоRFC",
      "ПотериПоЛУВР",
      "ПотериПоЛУВРДетали",
      "РасчетныйЛист",
      "РасчетОтпускныхДней",
    ]);
    expect(Object.keys(LEDGER_REGISTERS).sort()).toEqual(
      [...LEDGER_REGISTER_NAMES].sort(),
    );
    const uuids = new Set<string>();
    for (const name of LEDGER_REGISTER_NAMES) {
      const definition = LEDGER_REGISTERS[name];
      expect(definition.kind).toBe("turnovers");
      expect(definition.writeMode).toBe("recorder-subordinate");
      expect(definition.periodKind).toBe("utc-timestamp");
      expect(definition.sourceUuid.length).toBeGreaterThan(10);
      expect(uuids.has(definition.sourceUuid)).toBe(false);
      uuids.add(definition.sourceUuid);
      expect(Object.isFrozen(definition)).toBe(true);
      expect(Object.isFrozen(definition.dimensions)).toBe(true);
      expect(Object.isFrozen(definition.resources)).toBe(true);
    }
  });

  test("vacation-days register keeps dump dimensions, resources and attribute", () => {
    const definition = LEDGER_REGISTERS["РасчетОтпускныхДней"];
    expect(definition.recorders).toEqual(["ОтпускнойЛист"]);
    expect(definition.dimensions).toEqual([
      {
        name: "Сотрудник",
        refType: "catalog:Сотрудники",
        order: 1,
        required: false,
        useInTotals: true,
      },
    ]);
    expect(
      definition.resources.map((resource) => [
        resource.name,
        resource.digits,
        resource.scale,
        resource.allowedSign,
        resource.order,
      ]),
    ).toEqual([
      ["СуммаКОплате", 15, 2, "any", 1],
      ["КоличествоДней", 10, 0, "any", 2],
      ["КоличествоДнейОплачиваемых", 10, 0, "any", 3],
    ]);
    expect(definition.attributes).toEqual([
      {
        name: "СтоимостьДня",
        type: "decimal",
        digits: 15,
        scale: 2,
        allowedSign: "any",
        order: 1,
      },
    ]);
  });

  test("RFC payment register keeps three dimensions in dump order", () => {
    const definition = LEDGER_REGISTERS["ОплатаПоRFC"];
    expect(definition.recorders).toEqual(["ЛистУчета"]);
    expect(
      definition.dimensions.map((dimension) => [
        dimension.name,
        dimension.refType,
        dimension.required,
        dimension.order,
      ]),
    ).toEqual([
      ["Клиент", "catalog:Контрагенты", true, 1],
      ["Проект", "document:Проект", false, 2],
      ["Задание", "document:Задание", false, 3],
    ]);
    expect(
      definition.resources.map((resource) => [
        resource.name,
        resource.digits,
        resource.scale,
        resource.allowedSign,
      ]),
    ).toEqual([
      ["Сумма", 15, 2, "nonnegative"],
      ["Трудозатраты", 15, 2, "nonnegative"],
    ]);
  });

  test("loss registers and payroll register keep their dump qualifiers", () => {
    for (const name of ["ПотериПоЛУВР", "ПотериПоЛУВРДетали"] as const) {
      const definition = LEDGER_REGISTERS[name];
      expect(definition.recorders).toEqual(["ЛистУчета"]);
      expect(definition.dimensions.map((dimension) => dimension.name)).toEqual([
        "Клиент",
        "Проект",
        "Подпроект",
      ]);
      expect(definition.dimensions[2]?.refType).toBe("document:Задание");
      expect(definition.resources.map((resource) => resource.name)).toEqual([
        "Выставлено",
        "Заработано",
      ]);
    }
    const payroll = LEDGER_REGISTERS["РасчетныйЛист"];
    expect(payroll.recorders).toEqual(["РасчетныйЛист"]);
    expect(payroll.dimensions.map((dimension) => dimension.name)).toEqual([
      "Сотрудник",
    ]);
    expect(
      payroll.resources.map((resource) => [
        resource.name,
        resource.digits,
        resource.scale,
      ]),
    ).toEqual([
      ["Сумма", 10, 2],
      ["СуммаБонусная", 10, 2],
      ["СуммаФиксированная", 10, 2],
      ["СуммаОтветственного", 10, 2],
      ["СуммаИсполнителя", 10, 2],
      ["СуммаАвтора", 10, 2],
      ["СуммаКуратора", 10, 2],
    ]);
  });

  test("unknown registers fail closed with a typed error", () => {
    expect(() => getRegisterDefinition("НесуществующийРегистр")).toThrow(
      LedgerEngineError,
    );
    try {
      getRegisterDefinition("НесуществующийРегистр");
    } catch (error) {
      const typed = error as LedgerEngineError;
      expect(typed.code).toBe("LEDGERENGINE_INVALID_INPUT");
      expect(typed.reason).toBe("unknown-register");
    }
  });
});

describe("M-030 transaction port", () => {
  test("transaction handles wrap the M-002 PgExecutor port", () => {
    const executor = {
      query: async () => ({ rows: [], rowCount: 0 }),
    };
    const transaction = createLedgerTransaction(executor, "unit-test");
    expect(transaction.id).toBe("unit-test");
    expect(transaction.executor).toBe(executor);
    expect(Object.isFrozen(transaction)).toBe(true);
    expect(() =>
      createLedgerTransaction(null as unknown as typeof executor),
    ).toThrow(LedgerEngineError);
  });
});

describe("M-030 posting", () => {
  test("posting creates recorder-linked movements, aggregates and balances", async () => {
    const harness = createHarness();
    const result = await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    expect(result.status).toBe("posted");
    expect(result.lineCount).toBe(1);
    expect(result.replacedLineCount).toBe(0);
    const movement = result.movements[0];
    expect(movement).toBeDefined();
    if (movement === undefined) return;
    expect(movement.register).toBe("РасчетОтпускныхДней");
    expect(movement.recorder).toEqual(LEAVE_RECORDER);
    expect(movement.lineNumber).toBe(1);
    expect(movement.entryKind).toBe("posting");
    expect(movement.reversalOf).toBeNull();
    expect(movement.attributes["СтоимостьДня"]).toEqual(parseDecimal("200.00"));
    expect(formatDecimal(movement.resources["СуммаКОплате"] ?? parseDecimal("0"))).toBe(
      "1000.00",
    );
    expect(formatDecimal(movement.resources["КоличествоДней"] ?? parseDecimal("0"))).toBe(
      "5",
    );
    const movements = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(movements.length).toBe(1);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("1000.00");
    expect(totalOf(balance, "КоличествоДней")).toBe("5");
    expect(balance.netLineCount).toBe(1);
    const amount = balance.totals.find((entry) => entry.resource === "СуммаКОплате");
    expect(formatDecimal(amount?.receipt ?? parseDecimal("0"))).toBe("1000.00");
    expect(formatDecimal(amount?.expense ?? parseDecimal("0"))).toBe("0.00");
  });

  test("identical replay is a no-op and keeps movement identity", async () => {
    const harness = createHarness();
    const first = await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    const second = await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    expect(second.status).toBe("unchanged");
    expect(second.movements.map((movement) => movement.id)).toEqual(
      first.movements.map((movement) => movement.id),
    );
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("1000.00");
    expect(balance.netLineCount).toBe(1);
    expect(
      harness.logs.some((line) =>
        line.startsWith(LEDGER_LOG_MARKERS.idempotentReplay),
      ),
    ).toBe(true);
  });

  test("reposting replaces exactly the recorder movements", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine({ amount: "1000.00" })]),
      harness.store.transaction,
    );
    const replaced = await harness.service.postMovements(
      leavePosting([leaveLine({ amount: "250.00", days: "2", payableDays: "2" })]),
      harness.store.transaction,
    );
    expect(replaced.status).toBe("posted");
    expect(replaced.replacedLineCount).toBe(1);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("250.00");
    expect(balance.netLineCount).toBe(1);
  });

  test("posting an empty movement set clears the recorder", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    const cleared = await harness.service.postMovements(
      leavePosting([]),
      harness.store.transaction,
    );
    expect(cleared.status).toBe("posted");
    expect(cleared.lineCount).toBe(0);
    expect(cleared.replacedLineCount).toBe(1);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("0.00");
    expect(balance.netLineCount).toBe(0);
  });
});

describe("M-030 unposting", () => {
  test("unpost removes exactly the recorder movements and aggregates", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine({ employeeId: "employee-1", amount: "100.00" })]),
      harness.store.transaction,
    );
    await harness.service.postMovements(
      leavePosting(
        [leaveLine({ employeeId: "employee-2", amount: "250.00" })],
        SECOND_LEAVE_RECORDER,
      ),
      harness.store.transaction,
    );
    const result = await harness.service.unpost(
      {
        register: "РасчетОтпускныхДней",
        recorder: LEAVE_RECORDER,
        actor: ADMIN_ACTOR,
      },
      harness.store.transaction,
    );
    expect(result.status).toBe("unposted");
    expect(result.removedLineCount).toBe(1);
    const remaining = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(remaining.length).toBe(1);
    expect(remaining[0]?.recorder.id).toBe(SECOND_LEAVE_RECORDER.id);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("250.00");
    const again = await harness.service.unpost(
      {
        register: "РасчетОтпускныхДней",
        recorder: LEAVE_RECORDER,
        actor: ADMIN_ACTOR,
      },
      harness.store.transaction,
    );
    expect(again.status).toBe("no-movements");
  });

  test("unpost is denied without payroll:read and leaves state unchanged", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    const error = await captureLedgerError(() =>
      harness.service.unpost(
        {
          register: "РасчетОтпускныхДней",
          recorder: LEAVE_RECORDER,
          actor: EXECUTOR_ACTOR,
        },
        harness.store.transaction,
      ),
    );
    expect(error.code).toBe("LEDGERENGINE_POLICY_VIOLATION");
    expect(error.reason).toBe("permission-denied");
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("1000.00");
    expect(balance.netLineCount).toBe(1);
  });

  test("an auditor cannot unpost because the mutation role is missing", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    const error = await captureLedgerError(() =>
      harness.service.unpost(
        {
          register: "РасчетОтпускныхДней",
          recorder: LEAVE_RECORDER,
          actor: AUDITOR_ACTOR,
        },
        harness.store.transaction,
      ),
    );
    expect(error.reason).toBe("permission-denied");
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(balance.netLineCount).toBe(1);
  });

  test("client actors are denied financial access", async () => {
    const harness = createHarness();
    const error = await captureLedgerError(() =>
      harness.service.getBalance(
        { register: "РасчетОтпускныхДней", actor: CLIENT_ACTOR },
        harness.store.transaction,
      ),
    );
    expect(error.code).toBe("LEDGERENGINE_POLICY_VIOLATION");
    expect(error.reason).toBe("permission-denied");
  });

  test("non-canonical permission strings fail closed", async () => {
    const harness = createHarness();
    const bogus = {
      ...ADMIN_ACTOR,
      permissions: Object.freeze(["ledger:write"]),
    } as unknown as LedgerActor;
    const error = await captureLedgerError(() =>
      harness.service.getBalance(
        { register: "РасчетОтпускныхДней", actor: bogus },
        harness.store.transaction,
      ),
    );
    expect(error.reason).toBe("permission-vocabulary");
    expect(LEDGER_PERMISSIONS.length).toBe(13);
  });

  test("protected unpost is rejected with dependencies and unchanged state", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    const dependency: LedgerDependency = Object.freeze({
      entity: "payrollSheet",
      id: "payroll-1",
      label: "Расчетный лист",
    });
    harness.probe.registerDependency({
      register: "РасчетОтпускныхДней",
      recorder: LEAVE_RECORDER,
      dependent: dependency,
    });
    const error = await captureLedgerError(() =>
      harness.service.unpost(
        {
          register: "РасчетОтпускныхДней",
          recorder: LEAVE_RECORDER,
          actor: ADMIN_ACTOR,
        },
        harness.store.transaction,
      ),
    );
    expect(error.code).toBe("LEDGERENGINE_POLICY_VIOLATION");
    expect(error.reason).toBe("protected-unpost");
    expect(error.dependencies).toEqual([dependency]);
    const movements = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(movements.length).toBe(1);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("1000.00");
    expect(balance.netLineCount).toBe(1);
  });

  test("actors cannot mutate another tenant's movements", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    const error = await captureLedgerError(() =>
      harness.service.unpost(
        {
          register: "РасчетОтпускныхДней",
          recorder: LEAVE_RECORDER,
          actor: OTHER_TENANT_ADMIN,
        },
        harness.store.transaction,
      ),
    );
    expect(error.reason).toBe("permission-denied");
  });
});

describe("M-030 reversal", () => {
  test("reversal restores the prior balance and preserves audit rows", async () => {
    const harness = createHarness();
    const posted = await harness.service.postMovements(
      leavePosting([leaveLine({ amount: "600.00", days: "3", payableDays: "3" })]),
      harness.store.transaction,
    );
    const originalId = posted.movements[0]?.id;
    const reversal = await harness.service.reversePosting(
      {
        register: "РасчетОтпускныхДней",
        recorder: LEAVE_RECORDER,
        actor: ADMIN_ACTOR,
      },
      harness.store.transaction,
    );
    expect(reversal.status).toBe("reversed");
    expect(reversal.reversalMovements.length).toBe(1);
    const compensating = reversal.reversalMovements[0];
    expect(compensating?.entryKind).toBe("reversal");
    expect(compensating?.reversalOf).toBe(originalId ?? null);
    expect(formatDecimal(compensating?.resources["СуммаКОплате"] ?? parseDecimal("0"))).toBe(
      "-600.00",
    );
    const movements = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(movements.length).toBe(2);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("0.00");
    expect(balance.netLineCount).toBe(0);
    const amount = balance.totals.find((entry) => entry.resource === "СуммаКОплате");
    expect(formatDecimal(amount?.receipt ?? parseDecimal("1"))).toBe("0.00");
    expect(formatDecimal(amount?.expense ?? parseDecimal("1"))).toBe("0.00");
    expect(
      harness.logs.some((line) =>
        line.startsWith(LEDGER_LOG_MARKERS.reversePosting),
      ),
    ).toBe(true);
    const again = await harness.service.reversePosting(
      {
        register: "РасчетОтпускныхДней",
        recorder: LEAVE_RECORDER,
        actor: ADMIN_ACTOR,
      },
      harness.store.transaction,
    );
    expect(again.status).toBe("already-reversed");
    const after = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(after.length).toBe(2);
  });

  test("reversal of a negative turnover keeps both directions exact", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([
        leaveLine({ amount: "-600.00", days: "3", payableDays: "3" }),
      ]),
      harness.store.transaction,
    );
    const negative = await harness.service.getBalance(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    const negativeAmount = negative.totals.find(
      (entry) => entry.resource === "СуммаКОплате",
    );
    expect(formatDecimal(negativeAmount?.receipt ?? parseDecimal("1"))).toBe("0.00");
    expect(formatDecimal(negativeAmount?.expense ?? parseDecimal("0"))).toBe("600.00");
    await harness.service.reversePosting(
      {
        register: "РасчетОтпускныхДней",
        recorder: LEAVE_RECORDER,
        actor: ADMIN_ACTOR,
      },
      harness.store.transaction,
    );
    const reversed = await balanceOf(harness, "РасчетОтпускныхДней");
    const reversedAmount = reversed.totals.find(
      (entry) => entry.resource === "СуммаКОплате",
    );
    expect(formatDecimal(reversedAmount?.receipt ?? parseDecimal("1"))).toBe("0.00");
    expect(formatDecimal(reversedAmount?.expense ?? parseDecimal("1"))).toBe("0.00");
  });

  test("multi-line reversal compensates every line with new line numbers", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([
        leaveLine({ amount: "100.00", days: "1", payableDays: "1" }),
        leaveLine({ amount: "50.00", days: "2", payableDays: "2" }),
      ]),
      harness.store.transaction,
    );
    const before = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(before, "СуммаКОплате")).toBe("150.00");
    expect(before.netLineCount).toBe(2);
    const reversal = await harness.service.reversePosting(
      {
        register: "РасчетОтпускныхДней",
        recorder: LEAVE_RECORDER,
        actor: ADMIN_ACTOR,
      },
      harness.store.transaction,
    );
    expect(reversal.reversalMovements.map((movement) => movement.lineNumber)).toEqual([
      3,
      4,
    ]);
    const movements = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(movements.map((movement) => movement.entryKind)).toEqual([
      "posting",
      "posting",
      "reversal",
      "reversal",
    ]);
    const after = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(after, "СуммаКОплате")).toBe("0.00");
    expect(after.netLineCount).toBe(0);
  });

  test("a repost after reversal supersedes the compensating entries", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    await harness.service.reversePosting(
      {
        register: "РасчетОтпускныхДней",
        recorder: LEAVE_RECORDER,
        actor: ADMIN_ACTOR,
      },
      harness.store.transaction,
    );
    const reposted = await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    expect(reposted.status).toBe("posted");
    expect(reposted.replacedLineCount).toBe(2);
    const movements = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(movements.length).toBe(1);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("1000.00");
  });

  test("reversal is denied for non-financial actors", async () => {
    const harness = createHarness();
    const error = await captureLedgerError(() =>
      harness.service.reversePosting(
        {
          register: "РасчетОтпускныхДней",
          recorder: LEAVE_RECORDER,
          actor: EXECUTOR_ACTOR,
        },
        harness.store.transaction,
      ),
    );
    expect(error.reason).toBe("permission-denied");
  });
});

describe("M-030 transaction atomicity", () => {
  test("a failed caller transaction rolls movements and aggregates back", async () => {
    const harness = createHarness();
    await expect(
      harness.store.withTransaction(async (transaction) => {
        await harness.service.postMovements(leavePosting([leaveLine()]), transaction);
        throw new Error("caller rolled back");
      }),
    ).rejects.toThrow("caller rolled back");
    const movements = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(movements.length).toBe(0);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("0.00");
    expect(balance.netLineCount).toBe(0);
    expect(
      harness.logs.some((line) =>
        line.startsWith(LEDGER_LOG_MARKERS.storeRollback),
      ),
    ).toBe(true);
  });

  test("an injected store failure aborts posting without partial state", async () => {
    const harness = createHarness({
      fault: (operation) =>
        operation === "applyAggregateChanges"
          ? new Error("aggregate store unavailable")
          : undefined,
    });
    const error = await captureLedgerError(() =>
      harness.store.withTransaction(async (transaction) => {
        await harness.service.postMovements(leavePosting([leaveLine()]), transaction);
      }),
    );
    expect(error.code).toBe("LEDGERENGINE_TRANSACTION_FAILED");
    expect(error.reason).toBe("store-failure");
    const movements = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(movements.length).toBe(0);
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(balance.netLineCount).toBe(0);
    expect(totalOf(balance, "СуммаКОплате")).toBe("0.00");
  });

  test("a committed caller transaction persists movements and aggregates", async () => {
    const harness = createHarness();
    await harness.store.withTransaction(async (transaction) => {
      await harness.service.postMovements(leavePosting([leaveLine()]), transaction);
    });
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("1000.00");
    expect(
      harness.logs.some((line) => line.startsWith(LEDGER_LOG_MARKERS.storeCommit)),
    ).toBe(true);
  });
});

describe("M-030 validation", () => {
  test("unknown dimensions, resources and recorders fail closed", async () => {
    const harness = createHarness();
    const unknownDimension = await captureLedgerError(() =>
      harness.service.postMovements(
        leavePosting([
          {
            period: NOVEMBER,
            dimensions: { Неизвестное: "x" },
            resources: { СуммаКОплате: "1.00" },
          },
        ]),
        harness.store.transaction,
      ),
    );
    expect(unknownDimension.reason).toBe("unknown-dimension");
    const unknownResource = await captureLedgerError(() =>
      harness.service.postMovements(
        leavePosting([
          {
            period: NOVEMBER,
            dimensions: { Сотрудник: "employee-1" },
            resources: { НеизвестныйРесурс: "1.00" },
          },
        ]),
        harness.store.transaction,
      ),
    );
    expect(unknownResource.reason).toBe("unknown-resource");
    const wrongRecorder = await captureLedgerError(() =>
      harness.service.postMovements(
        {
          register: "РасчетОтпускныхДней",
          recorder: TIMESHEET_RECORDER,
          lines: [leaveLine()],
        },
        harness.store.transaction,
      ),
    );
    expect(wrongRecorder.reason).toBe("unknown-recorder");
    const unknownRegister = await captureLedgerError(() =>
      harness.service.postMovements(
        {
          register: "НеизвестныйРегистр",
          recorder: LEAVE_RECORDER,
          lines: [],
        },
        harness.store.transaction,
      ),
    );
    expect(unknownRegister.reason).toBe("unknown-register");
  });

  test("required dimensions and typed references are enforced", async () => {
    const harness = createHarness();
    const missing = await captureLedgerError(() =>
      harness.service.postMovements(
        {
          register: "ОплатаПоRFC",
          recorder: TIMESHEET_RECORDER,
          lines: [
            {
              period: NOVEMBER,
              dimensions: { Проект: "project-1" },
              resources: { Сумма: "10.00", Трудозатраты: "1.00" },
            },
          ],
        },
        harness.store.transaction,
      ),
    );
    expect(missing.reason).toBe("required-dimension-missing");
    const mismatch = await captureLedgerError(() =>
      harness.service.postMovements(
        timesheetPosting([
          {
            period: NOVEMBER,
            dimensions: {
              Клиент: { type: "catalog:Сотрудники", id: "employee-1" },
              Проект: "project-1",
              Задание: "task-1",
            },
            resources: { Сумма: "10.00", Трудозатраты: "1.00" },
          },
        ]),
        harness.store.transaction,
      ),
    );
    expect(mismatch.reason).toBe("dimension-type-mismatch");
    const posted = await harness.service.postMovements(
      timesheetPosting([
        {
          period: NOVEMBER,
          dimensions: { Клиент: "client-1" },
          resources: { Сумма: "10.00", Трудозатраты: "1.00" },
        },
      ]),
      harness.store.transaction,
    );
    expect(posted.status).toBe("posted");
    expect(posted.movements[0]?.dimensions.map((dimension) => dimension.id)).toEqual([
      "client-1",
      null,
      null,
    ]);
  });

  test("resource scale, precision, sign and type are enforced", async () => {
    const harness = createHarness();
    const scale = await captureLedgerError(() =>
      harness.service.postMovements(
        leavePosting([leaveLine({ days: "5.5" })]),
        harness.store.transaction,
      ),
    );
    expect(scale.reason).toBe("resource-scale-mismatch");
    const fraction = await captureLedgerError(() =>
      harness.service.postMovements(
        leavePosting([leaveLine({ amount: "1.234" })]),
        harness.store.transaction,
      ),
    );
    expect(fraction.reason).toBe("resource-scale-mismatch");
    const precision = await captureLedgerError(() =>
      harness.service.postMovements(
        {
          register: "РасчетныйЛист",
          recorder: PAYROLL_RECORDER,
          lines: [
            {
              period: NOVEMBER,
              dimensions: { Сотрудник: "employee-1" },
              resources: { Сумма: "123456789.00" },
            },
          ],
        },
        harness.store.transaction,
      ),
    );
    expect(precision.reason).toBe("resource-scale-mismatch");
    const sign = await captureLedgerError(() =>
      harness.service.postMovements(
        {
          register: "РасчетныйЛист",
          recorder: PAYROLL_RECORDER,
          lines: [
            {
              period: NOVEMBER,
              dimensions: { Сотрудник: "employee-1" },
              resources: { Сумма: "-1.00" },
            },
          ],
        },
        harness.store.transaction,
      ),
    );
    expect(sign.reason).toBe("resource-sign-mismatch");
    const jsNumber = await captureLedgerError(() =>
      harness.service.postMovements(
        leavePosting([
          {
            period: NOVEMBER,
            dimensions: { Сотрудник: "employee-1" },
            resources: { СуммаКОплате: 1000 as unknown as LedgerDecimalInput },
          },
        ]),
        harness.store.transaction,
      ),
    );
    expect(jsNumber.reason).toBe("resource-type-mismatch");
  });

  test("the maximum 15.2 precision boundary is accepted exactly", async () => {
    const harness = createHarness();
    const posted = await harness.service.postMovements(
      leavePosting([leaveLine({ amount: "9999999999999.99" })]),
      harness.store.transaction,
    );
    expect(posted.status).toBe("posted");
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("9999999999999.99");
  });

  test("unknown attributes fail closed and attributes are not aggregated", async () => {
    const harness = createHarness();
    const error = await captureLedgerError(() =>
      harness.service.postMovements(
        leavePosting([
          {
            period: NOVEMBER,
            dimensions: { Сотрудник: "employee-1" },
            resources: { СуммаКОплате: "1.00" },
            attributes: { НеизвестныйАтрибут: "1.00" },
          },
        ]),
        harness.store.transaction,
      ),
    );
    expect(error.reason).toBe("unknown-attribute");
    await harness.service.postMovements(
      leavePosting([leaveLine({ dayCost: "300.00" })]),
      harness.store.transaction,
    );
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(balance.totals.map((entry) => entry.resource)).toEqual([
      "СуммаКОплате",
      "КоличествоДней",
      "КоличествоДнейОплачиваемых",
    ]);
  });

  test("invalid periods and inverted ranges are rejected", async () => {
    const harness = createHarness();
    const period = await captureLedgerError(() =>
      harness.service.postMovements(
        leavePosting([leaveLine({ period: "2026-11-01" })]),
        harness.store.transaction,
      ),
    );
    expect(period.reason).toBe("invalid-period");
    const range = await captureLedgerError(() =>
      harness.service.getBalance(
        {
          register: "РасчетОтпускныхДней",
          actor: ADMIN_ACTOR,
          period: { from: DECEMBER, to: NOVEMBER },
        },
        harness.store.transaction,
      ),
    );
    expect(range.reason).toBe("invalid-range");
  });
});

describe("M-030 exact decimal accumulation and queries", () => {
  test("decimal accumulation is exact and never floating point", async () => {
    const harness = createHarness();
    const amounts = ["0.10", "0.20", "0.30"];
    for (const [index, amount] of amounts.entries()) {
      await harness.service.postMovements(
        leavePosting(
          [leaveLine({ amount, days: "0", payableDays: "0" })],
          {
            documentType: "ОтпускнойЛист",
            id: `leave-sheet-${index + 1}`,
            tenantId: TENANT,
          },
        ),
        harness.store.transaction,
      );
    }
    const balance = await balanceOf(harness, "РасчетОтпускныхДней");
    expect(totalOf(balance, "СуммаКОплате")).toBe("0.60");
  });

  test("balances filter by dimension set, period range and excluded recorder", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine({ period: NOVEMBER, amount: "100.00" })]),
      harness.store.transaction,
    );
    await harness.service.postMovements(
      leavePosting(
        [leaveLine({ period: NOVEMBER_MID, amount: "200.00", employeeId: "employee-2" })],
        SECOND_LEAVE_RECORDER,
      ),
      harness.store.transaction,
    );
    const midOnly = await balanceOf(harness, "РасчетОтпускныхДней", undefined, {
      from: NOVEMBER_MID,
      to: NOVEMBER_MID,
    });
    expect(totalOf(midOnly, "СуммаКОплате")).toBe("200.00");
    expect(midOnly.period).toEqual({ from: NOVEMBER_MID, to: NOVEMBER_MID });
    const secondEmployee = await balanceOf(harness, "РасчетОтпускныхДней", {
      Сотрудник: "employee-2",
    });
    expect(totalOf(secondEmployee, "СуммаКОплате")).toBe("200.00");
    const excluding = await harness.service.getBalance(
      {
        register: "РасчетОтпускныхДней",
        actor: ADMIN_ACTOR,
        excludeRecorder: SECOND_LEAVE_RECORDER,
      },
      harness.store.transaction,
    );
    expect(totalOf(excluding, "СуммаКОплате")).toBe("100.00");
    expect(excluding.netLineCount).toBe(1);
  });

  test("turnover groups are deterministic and keep both directions", async () => {
    const harness = createHarness();
    const employees = ["employee-b", "employee-c", "employee-a"];
    for (const [index, employeeId] of employees.entries()) {
      await harness.service.postMovements(
        leavePosting(
          [leaveLine({ employeeId, amount: `${index + 1}.00` })],
          {
            documentType: "ОтпускнойЛист",
            id: `leave-sheet-${index + 1}`,
            tenantId: TENANT,
          },
        ),
        harness.store.transaction,
      );
    }
    const turnovers = await harness.service.getTurnovers(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR, groupBy: ["Сотрудник"] },
      harness.store.transaction,
    );
    expect(
      turnovers.groups.map((group) => group.dimensions[0]?.id),
    ).toEqual(["employee-a", "employee-b", "employee-c"]);
    expect(turnovers.groupBy).toEqual(["Сотрудник"]);
    for (const group of turnovers.groups) {
      for (const total of group.totals) {
        expect(formatDecimal(total.net)).toBe(
          formatDecimal(subtractDecimal(total.receipt, total.expense)),
        );
      }
    }
    const overall = await harness.service.getTurnovers(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR, groupBy: [] },
      harness.store.transaction,
    );
    expect(overall.groups.length).toBe(1);
    const amount = overall.groups[0]?.totals.find(
      (entry) => entry.resource === "СуммаКОплате",
    );
    expect(formatDecimal(amount?.receipt ?? parseDecimal("0"))).toBe("6.00");
    expect(formatDecimal(amount?.expense ?? parseDecimal("1"))).toBe("0.00");
    expect(formatDecimal(amount?.net ?? parseDecimal("0"))).toBe("6.00");
  });

  test("turnovers group by a canonical subset of dimensions", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      timesheetPosting([
        timesheetLine({
          clientId: "client-2",
          projectId: "project-9",
          taskId: "task-9",
          amount: "40.00",
        }),
        timesheetLine({
          clientId: "client-1",
          projectId: "project-2",
          taskId: "task-2",
          amount: "10.00",
        }),
        timesheetLine({
          clientId: "client-1",
          projectId: "project-1",
          taskId: "task-1",
          amount: "5.00",
        }),
      ]),
      harness.store.transaction,
    );
    const turnovers = await harness.service.getTurnovers(
      { register: "ОплатаПоRFC", actor: ADMIN_ACTOR, groupBy: ["Клиент"] },
      harness.store.transaction,
    );
    expect(turnovers.groupBy).toEqual(["Клиент"]);
    expect(turnovers.groups.map((group) => group.dimensions[0]?.id)).toEqual([
      "client-1",
      "client-2",
    ]);
    expect(
      turnovers.groups.map((group) =>
        formatDecimal(
          group.totals.find((entry) => entry.resource === "Сумма")?.net ??
            parseDecimal("0"),
        ),
      ),
    ).toEqual(["15.00", "40.00"]);
    const reordered = await harness.service.getTurnovers(
      {
        register: "ОплатаПоRFC",
        actor: ADMIN_ACTOR,
        groupBy: ["Задание", "Клиент"],
      },
      harness.store.transaction,
    );
    expect(reordered.groupBy).toEqual(["Клиент", "Задание"]);
    expect(reordered.groups.length).toBe(3);
    const invalid = await captureLedgerError(() =>
      harness.service.getTurnovers(
        { register: "ОплатаПоRFC", actor: ADMIN_ACTOR, groupBy: ["Неизвестное"] },
        harness.store.transaction,
      ),
    );
    expect(invalid.reason).toBe("unknown-dimension");
  });

  test("movement listings are ordered by recorder, line and id", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting(
        [leaveLine({ amount: "100.00" }), leaveLine({ amount: "200.00" })],
        SECOND_LEAVE_RECORDER,
      ),
      harness.store.transaction,
    );
    await harness.service.postMovements(
      leavePosting([leaveLine({ amount: "300.00" })], LEAVE_RECORDER),
      harness.store.transaction,
    );
    const movements = await harness.service.listMovements(
      { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
      harness.store.transaction,
    );
    expect(
      movements.map((movement) => [movement.recorder.id, movement.lineNumber]),
    ).toEqual([
      ["leave-sheet-1", 1],
      ["leave-sheet-2", 1],
      ["leave-sheet-2", 2],
    ]);
    const scoped = await harness.service.listMovements(
      {
        register: "РасчетОтпускныхДней",
        actor: ADMIN_ACTOR,
        recorder: SECOND_LEAVE_RECORDER,
        entryKind: "posting",
      },
      harness.store.transaction,
    );
    expect(scoped.length).toBe(2);
  });

  test("balances are tenant-isolated", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    const otherTenant = await harness.service.getBalance(
      {
        register: "РасчетОтпускныхДней",
        actor: OTHER_TENANT_ADMIN,
      },
      harness.store.transaction,
    );
    expect(totalOf(otherTenant, "СуммаКОплате")).toBe("0.00");
    expect(otherTenant.netLineCount).toBe(0);
  });

  test("an actor cannot exclude another tenant's recorder", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine()]),
      harness.store.transaction,
    );
    const error = await captureLedgerError(() =>
      harness.service.getBalance(
        {
          register: "РасчетОтпускныхДней",
          actor: OTHER_TENANT_ADMIN,
          excludeRecorder: LEAVE_RECORDER,
        },
        harness.store.transaction,
      ),
    );
    expect(error.code).toBe("LEDGERENGINE_POLICY_VIOLATION");
    expect(error.reason).toBe("permission-denied");
    const turnoversError = await captureLedgerError(() =>
      harness.service.getTurnovers(
        {
          register: "РасчетОтпускныхДней",
          actor: OTHER_TENANT_ADMIN,
          excludeRecorder: LEAVE_RECORDER,
        },
        harness.store.transaction,
      ),
    );
    expect(turnoversError.reason).toBe("permission-denied");
  });
});

describe("M-030 log hygiene", () => {
  test("markers are emitted and contain no identifiers or amounts", async () => {
    const harness = createHarness();
    await harness.service.postMovements(
      leavePosting([leaveLine({ amount: "1234.56" })]),
      harness.store.transaction,
    );
    await harness.service.reversePosting(
      {
        register: "РасчетОтпускныхДней",
        recorder: LEAVE_RECORDER,
        actor: ADMIN_ACTOR,
      },
      harness.store.transaction,
    );
    await harness.store.withTransaction(async (transaction) => {
      await balanceOf0(harness, transaction);
    });
    expect(
      harness.logs.some((line) =>
        line.startsWith(LEDGER_LOG_MARKERS.postMovements),
      ),
    ).toBe(true);
    expect(
      harness.logs.some((line) =>
        line.startsWith(LEDGER_LOG_MARKERS.reversePosting),
      ),
    ).toBe(true);
    for (const line of harness.logs) {
      expect(line.startsWith("[LedgerEngine]")).toBe(true);
      expect(line).not.toContain(LEAVE_RECORDER.id);
      expect(line).not.toContain(TENANT);
      expect(line).not.toContain("employee-1");
      expect(line).not.toContain("1234.56");
      expect(line).not.toContain("1000.00");
    }
  });
});

async function balanceOf0(
  harness: ReturnType<typeof createHarness>,
  transaction: ReturnType<typeof createInMemoryLedgerStore>["transaction"],
): Promise<void> {
  await harness.service.getBalance(
    { register: "РасчетОтпускныхДней", actor: ADMIN_ACTOR },
    transaction,
  );
}

describe("M-030 posting document builders", () => {
  test("vacation-sheet builder clamps payable days exactly like the dump", () => {
    const base = {
      recorder: LEAVE_RECORDER,
      startPeriod: NOVEMBER,
      employeeId: "employee-1",
      days: "10",
      amountPayable: "1000.00",
      dayCost: "100.00",
    } as const;
    const clamped = buildLeaveSheetMovements({ ...base, accumulatedDays: "4" });
    const line = clamped.lines[0];
    expect(line).toBeDefined();
    if (line === undefined) return;
    expect(formatDecimal(line.resources["КоличествоДнейОплачиваемых"] as never)).toBe("4");
    const full = buildLeaveSheetMovements({ ...base, accumulatedDays: "20" });
    expect(
      formatDecimal(full.lines[0]?.resources["КоличествоДнейОплачиваемых"] as never),
    ).toBe("10");
    const negative = buildLeaveSheetMovements({ ...base, accumulatedDays: "-3" });
    expect(
      formatDecimal(
        negative.lines[0]?.resources["КоличествоДнейОплачиваемых"] as never,
      ),
    ).toBe("0");
    expect(clamped.register).toBe("РасчетОтпускныхДней");
    expect(clamped.recorder).toEqual(LEAVE_RECORDER);
  });

  test("timesheet bridge groups details and reconciles them with the header", async () => {
    const bridge = buildTimesheetBridgeMovements({
      recorder: TIMESHEET_RECORDER,
      documentPeriod: NOVEMBER,
      clientId: "client-1",
      projectId: "project-1",
      payByRfc: true,
      header: { invoiced: "300.00", earned: "250.00" },
      rfcLines: [
        {
          clientId: "client-1",
          projectId: "project-1",
          taskId: "task-2",
          amount: "60.00",
          laborCost: "0.50",
        },
        {
          clientId: "client-1",
          projectId: "project-1",
          taskId: "task-1",
          amount: "40.00",
          laborCost: "0.25",
        },
      ],
      detailLines: [
        {
          subProjectId: "subproject-2",
          invoiced: "50.00",
          earned: "70.00",
        },
        {
          subProjectId: "subproject-1",
          invoiced: "60.00",
          earned: "50.00",
        },
        {
          subProjectId: "subproject-1",
          invoiced: "40.00",
          earned: "30.00",
        },
      ],
    });
    expect(bridge.map((entry) => entry.register)).toEqual([
      "ПотериПоЛУВР",
      "ПотериПоЛУВРДетали",
      "ОплатаПоRFC",
    ]);
    const details = bridge.find((entry) => entry.register === "ПотериПоЛУВРДетали");
    expect(details?.lines.length).toBe(2);
    const ordered = details?.lines ?? [];
    expect(ordered.map((line) => line.dimensions["Подпроект"])).toEqual([
      "subproject-1",
      "subproject-2",
    ]);
    // The dump query takes Клиент and Проект from the document for every detail row.
    expect(
      ordered.every(
        (line) =>
          line.dimensions["Клиент"] === "client-1" &&
          line.dimensions["Проект"] === "project-1",
      ),
    ).toBe(true);
    const invoicedTotal = ordered.reduce(
      (total, line) =>
        addDecimal(total, line.resources["Выставлено"] as never),
      parseDecimal("0.00"),
    );
    const earnedTotal = ordered.reduce(
      (total, line) => addDecimal(total, line.resources["Заработано"] as never),
      parseDecimal("0.00"),
    );
    expect(formatDecimal(invoicedTotal)).toBe("300.00");
    expect(formatDecimal(earnedTotal)).toBe("250.00");
    const header = bridge.find((entry) => entry.register === "ПотериПоЛУВР");
    expect(
      formatDecimal(header?.lines[0]?.resources["Выставлено"] as never),
    ).toBe("300.00");
    const rfc = bridge.find((entry) => entry.register === "ОплатаПоRFC");
    expect(rfc?.lines.length).toBe(2);
    expect(
      bridge.every(
        (entry) =>
          entry.recorder.tenantId === TENANT &&
          entry.lines.every((line) => line.period === NOVEMBER),
      ),
    ).toBe(true);
  });

  test("timesheet bridge omits the RFC register unless the client pays by RFC", async () => {
    const harness = createHarness();
    const withoutRfc = buildTimesheetBridgeMovements({
      recorder: TIMESHEET_RECORDER,
      documentPeriod: NOVEMBER,
      clientId: "client-1",
      projectId: "project-1",
      payByRfc: false,
      header: { invoiced: "10.00", earned: "5.00" },
      rfcLines: [],
      detailLines: [],
    });
    expect(withoutRfc.map((entry) => entry.register)).toEqual([
      "ПотериПоЛУВР",
      "ПотериПоЛУВРДетали",
    ]);
    const posted = await harness.service.postBridge(
      withoutRfc,
      harness.store.transaction,
    );
    expect(posted.results.map((result) => result.register)).toEqual([
      "ПотериПоЛУВР",
      "ПотериПоЛУВРДетали",
    ]);
    // The header has a line; the detail set is empty and therefore unchanged.
    expect(posted.results.map((result) => result.status)).toEqual([
      "posted",
      "unchanged",
    ]);
    expect(posted.status).toBe("mixed");
    const balance = await balanceOf(harness, "ПотериПоЛУВР", {
      Клиент: "client-1",
    });
    expect(totalOf(balance, "Выставлено")).toBe("10.00");
    const replay = await harness.service.postBridge(
      withoutRfc,
      harness.store.transaction,
    );
    expect(replay.status).toBe("unchanged");
    expect(() =>
      buildTimesheetBridgeMovements({
        recorder: TIMESHEET_RECORDER,
        documentPeriod: NOVEMBER,
        clientId: "client-1",
        projectId: "project-1",
        payByRfc: false,
        header: { invoiced: "10.00", earned: "5.00" },
        rfcLines: [
          {
            clientId: "client-1",
            projectId: "project-1",
            taskId: "task-1",
            amount: "1.00",
            laborCost: "0.10",
          },
        ],
        detailLines: [],
      }),
    ).toThrow(LedgerEngineError);
  });

  test("timesheet bridge posting writes every register atomically", async () => {
    const harness = createHarness();
    const bridge = buildTimesheetBridgeMovements({
      recorder: TIMESHEET_RECORDER,
      documentPeriod: NOVEMBER,
      clientId: "client-1",
      projectId: "project-1",
      payByRfc: true,
      header: { invoiced: "120.00", earned: "100.00" },
      rfcLines: [
        {
          clientId: "client-1",
          projectId: "project-1",
          taskId: "task-1",
          amount: "60.00",
          laborCost: "1.50",
        },
      ],
      detailLines: [
        {
          subProjectId: "subproject-1",
          invoiced: "120.00",
          earned: "100.00",
        },
      ],
    });
    const result = await harness.store.withTransaction(async (transaction) =>
      harness.service.postBridge(bridge, transaction),
    );
    expect(result.status).toBe("posted");
    for (const register of [
      "ПотериПоЛУВР",
      "ПотериПоЛУВРДетали",
      "ОплатаПоRFC",
    ] as const) {
      const movements = await harness.service.listMovements(
        { register, actor: ADMIN_ACTOR },
        harness.store.transaction,
      );
      expect(movements.length).toBeGreaterThan(0);
    }
  });

  test("a bridge failure rolls every register back with the caller transaction", async () => {
    const harness = createHarness({
      fault: (operation) =>
        operation === "applyAggregateChanges"
          ? new Error("bridge aggregate failure")
          : undefined,
    });
    const bridge = buildTimesheetBridgeMovements({
      recorder: TIMESHEET_RECORDER,
      documentPeriod: NOVEMBER,
      clientId: "client-1",
      projectId: "project-1",
      payByRfc: true,
      header: { invoiced: "120.00", earned: "100.00" },
      rfcLines: [],
      detailLines: [],
    });
    const error = await captureLedgerError(() =>
      harness.store.withTransaction(async (transaction) => {
        await harness.service.postBridge(bridge, transaction);
      }),
    );
    expect(error.code).toBe("LEDGERENGINE_TRANSACTION_FAILED");
    for (const register of [
      "ПотериПоЛУВР",
      "ПотериПоЛУВРДетали",
      "ОплатаПоRFC",
    ] as const) {
      const movements = await harness.service.listMovements(
        { register, actor: ADMIN_ACTOR },
        harness.store.transaction,
      );
      expect(movements.length).toBe(0);
    }
  });

  test("payroll-sheet builder posts all seven payroll resources exactly", async () => {
    const harness = createHarness();
    const built = buildPayrollSheetMovements({
      recorder: PAYROLL_RECORDER,
      documentPeriod: NOVEMBER,
      employeeId: "employee-1",
      totals: {
        amount: "5000.00",
        bonus: "120.50",
        fixed: "300.00",
        responsible: "2100.00",
        executor: "1400.00",
        author: "800.00",
        curator: "700.00",
      },
    });
    const posted = await harness.service.postMovements(
      {
        register: built.register,
        recorder: built.recorder,
        lines: built.lines,
      },
      harness.store.transaction,
    );
    expect(posted.status).toBe("posted");
    const balance = await balanceOf(harness, "РасчетныйЛист", {
      Сотрудник: "employee-1",
    });
    expect(balance.totals.map((entry) => entry.resource)).toEqual([
      "Сумма",
      "СуммаБонусная",
      "СуммаФиксированная",
      "СуммаОтветственного",
      "СуммаИсполнителя",
      "СуммаАвтора",
      "СуммаКуратора",
    ]);
    expect(totalOf(balance, "СуммаБонусная")).toBe("120.50");
    expect(totalOf(balance, "СуммаКуратора")).toBe("700.00");
  });

  test("vacation builder output is accepted by the posting engine", async () => {
    const harness = createHarness();
    const built = buildLeaveSheetMovements({
      recorder: LEAVE_RECORDER,
      startPeriod: NOVEMBER,
      employeeId: "employee-7",
      days: "14",
      accumulatedDays: "9",
      amountPayable: "14000.00",
      dayCost: "1000.00",
    });
    const posted = await harness.service.postMovements(
      {
        register: built.register,
        recorder: built.recorder,
        lines: built.lines,
      },
      harness.store.transaction,
    );
    expect(posted.status).toBe("posted");
    expect(
      formatDecimal(
        posted.movements[0]?.resources["КоличествоДнейОплачиваемых"] as never,
      ),
    ).toBe("9");
    expect(
      formatDecimal(posted.movements[0]?.attributes["СтоимостьДня"] as never),
    ).toBe("1000.00");
  });
});
