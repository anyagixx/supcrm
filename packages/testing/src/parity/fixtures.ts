// START_CONTRACT: createParityScenarioPorts / createIdentitySecurityProbe
// INPUTS: Typed scenario payloads and the real M-003/M-021/M-022/M-028/M-030/M-031/M-032 modules
//         (M-028 through both its pure calculators and its revocation service).
// OUTPUTS: Scenario outcomes (state/events/errors) and adversarial security observations produced by
//          injecting module ports, never by re-implementing the business rule.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed payloads; module errors are captured as
//         typed error codes in the outcome.
// INVARIANT: Handlers only project module results into the scenario state shape.
// END_CONTRACT: createParityScenarioPorts / createIdentitySecurityProbe

import { formatDecimal, parseDecimal, toUtcTimestamp } from "../../../data/src/foundation/index";
import {
  createInMemoryLedgerStore,
  createLedgerService,
  type LedgerActor,
  type LedgerMovementLineInput,
  type LedgerRecorderRef,
} from "../../../data/src/ledger/index";
import {
  IDENTITY_PERMISSIONS,
  PolicyEngine,
  SessionService,
  createIdentityAccess,
  createInMemoryIdentityRepository,
  hashPassword,
  projectApiData,
  type IdentityActor,
  type IdentityPermission,
} from "../../../domain/src/identity/index";
import {
  createInMemoryTaskClientEmployeePort,
  createInMemoryTaskClientPort,
  createInMemoryTaskEmployeePort,
  createInMemoryTaskProjectPort,
  createInMemoryTaskReferencePort,
  createInMemoryTaskRfcPort,
  createInMemoryTaskStore,
  createInMemoryTaskSystemPort,
  createSequentialTaskNumberAllocator,
  createTaskManagement,
  isTaskManagementError,
  type CreateTaskFromRfcInput,
  type TaskActor,
  type TaskStatus,
  type TaskView,
} from "../../../domain/src/tasks/index";
import {
  createRfcTransitionPolicy,
  type RfcChildTask,
  type RfcTransitionRequest,
  type RfcTransitionState,
} from "../../../domain/src/rfc/index";
import {
  BONUS_THRESHOLD_MINUTES,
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
} from "../../../domain/src/payroll/index";
import {
  calculateAccruedLeaveDays,
  calculatePayableLeaveDays,
  createInMemoryLeaveCalendarPort,
  createInMemoryLeaveEmployeePort,
  createInMemoryLeaveNotificationDelivery,
  createInMemoryLeaveStore,
  createInMemoryLeaveWorkTimePort,
  createLeaveManagement,
  createSequentialLeaveIdGenerator,
  type InMemoryLeaveCalendarRecord,
  type LeaveActor,
  type LeaveManagementDependencies,
} from "../../../domain/src/leave/index";
import {
  createInMemoryBillingCalendarPort,
  createInMemoryBillingClientPort,
  createInMemoryBillingLedgerPort,
  createInMemoryBillingProjectPort,
  createInMemoryBillingRfcPort,
  createInMemoryBillingTaskPort,
  createInMemoryBillingTimePort,
  createInMemoryTimeSheetBillingStore,
  createTimeSheetBilling,
  isTimeSheetBillingError,
  type BillingRatePort,
  type CreateTimeSheetInput,
  type TimeSheetBillingActor,
  type TimeSheetLineInput,
} from "../../../domain/src/billing/index";
import {
  failInvalid,
  requireRecord,
  requireString,
} from "./contract";
import type {
  ScenarioCommand,
  ScenarioGiven,
  ScenarioModulePort,
  ScenarioOutcome,
} from "./scenarios";
import type { SecurityCase, SecurityProbe, SecurityProbeInput, SecurityProbeObservation } from "./security";

const TENANT = "tenant-1";
const CLIENT_A = "cp-1";
const CLIENT_B = "cp-2";
const FIXED_NOW = "2026-11-28T09:00:00.000Z";

const IDENTITY_PERMISSION_VALUES: readonly IdentityPermission[] = IDENTITY_PERMISSIONS;

function fixedClock() {
  return Object.freeze({ now: () => new Date(FIXED_NOW) });
}

function errorCodeOf(error: unknown): string {
  if (isTaskManagementError(error)) return error.code;
  if (isTimeSheetBillingError(error)) return error.code;
  if (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  return "unexpected-error";
}

function readPayload(command: ScenarioCommand): Record<string, unknown> {
  return command.payload as Record<string, unknown>;
}

function readStringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    failInvalid(field, "must be an array of strings.");
  }
  return value;
}

function numberField(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    failInvalid(field, "must be a safe integer.");
  }
  return value;
}

function stringField(value: unknown, field: string): string {
  return requireString(value, field);
}

function taskViewState(view: TaskView): Readonly<Record<string, unknown>> {
  return Object.freeze({
    status: view.status,
    clientTimeMinutes: view.clientTimeMinutes,
    executorHandoverDate: view.executorHandoverDate,
    executionDate: view.executionDate,
    acceptanceDate: view.acceptanceDate,
    decisionDate: view.decisionDate,
    billingDate: view.billingDate,
    version: Number(view.version),
  });
}

const TASK_ACTORS: Readonly<Record<string, TaskActor>> = Object.freeze({
  admin: Object.freeze({
    id: "user-admin",
    kind: "internal",
    employerId: TENANT,
    roles: Object.freeze(["administrator"]),
    permissions: Object.freeze([]),
    employeeId: "emp-author",
  }),
  manager: Object.freeze({
    id: "user-manager",
    kind: "internal",
    employerId: TENANT,
    roles: Object.freeze(["manager"]),
    permissions: Object.freeze([]),
    employeeId: "emp-author",
  }),
  clientA: Object.freeze({
    id: "client-user-a",
    kind: "client",
    employerId: CLIENT_A,
    roles: Object.freeze(["client_manager"]),
    permissions: Object.freeze([]),
  }),
  clientB: Object.freeze({
    id: "client-user-b",
    kind: "client",
    employerId: CLIENT_B,
    roles: Object.freeze(["client_manager"]),
    permissions: Object.freeze([]),
  }),
});

function taskActor(name: unknown): TaskActor {
  const key = stringField(name, "actor");
  const actor = TASK_ACTORS[key];
  if (actor === undefined) {
    failInvalid("actor", "must name a known parity actor.");
  }
  return actor;
}

function createTaskFixture() {
  const messages: string[] = [];
  const logger = Object.freeze({
    info: (message: string) => {
      messages.push(message);
    },
  });
  const store = createInMemoryTaskStore({ logger });
  let idCounter = 0;
  const management = createTaskManagement({
    transactions: store,
    clock: fixedClock(),
    logger,
    idGenerator: () => `id-${++idCounter}`,
    numbers: createSequentialTaskNumberAllocator("T"),
    rfcs: createInMemoryTaskRfcPort([
      Object.freeze({
        rfcId: "rfc-1",
        clientId: CLIENT_A,
        projectId: "project-1",
        systemId: "system-1",
        status: "ВРаботе",
      }),
    ]),
    projects: createInMemoryTaskProjectPort([
      Object.freeze({
        projectId: "project-1",
        clientId: CLIENT_A,
        responsibleEmployeeId: "emp-responsible",
        status: "ВРаботе",
        financialApproved: true,
      }),
    ]),
    clients: createInMemoryTaskClientPort([CLIENT_A, CLIENT_B]),
    employees: createInMemoryTaskEmployeePort([
      Object.freeze({ employeeId: "emp-author", isTrainee: false }),
      Object.freeze({ employeeId: "emp-manager", isTrainee: false }),
      Object.freeze({ employeeId: "emp-executor", isTrainee: false }),
      Object.freeze({ employeeId: "emp-responsible", isTrainee: false }),
      Object.freeze({ employeeId: "emp-initiator", isTrainee: false }),
      Object.freeze({ employeeId: "emp-analyst", isTrainee: false }),
      Object.freeze({ employeeId: "emp-curator", isTrainee: false }),
    ]),
    clientEmployees: createInMemoryTaskClientEmployeePort(["ce-1"]),
    systems: createInMemoryTaskSystemPort([
      Object.freeze({
        systemId: "system-1",
        managerEmployeeId: "emp-manager",
        programmerEmployeeId: "emp-executor",
        analystEmployeeId: "emp-analyst",
        curatorEmployeeId: "emp-curator",
        initiatorEmployeeId: "emp-initiator",
      }),
    ]),
    references: createInMemoryTaskReferencePort({
      databases: ["db-1"],
      calls: [],
      workTypes: [],
    }),
  });
  return { management, messages };
}

function baseTaskInput(overrides: Record<string, unknown>): CreateTaskFromRfcInput {
  return {
    rfcId: "rfc-1",
    name: "Задача Альфа",
    description: "Описание задачи",
    type: "Баг",
    plannedResponsibleMinutes: 60n,
    plannedExecutorMinutes: 30n,
    clientTimeMinutes: 45n,
    descriptionForLuvr: "Описание для ЛУВР",
    descriptionForTask: "Описание для исполнителя",
    ...overrides,
  } as CreateTaskFromRfcInput;
}

function createTaskPort(): ScenarioModulePort {
  return Object.freeze({
    id: "M-022-task-service",
    moduleId: "M-022",
    operations: Object.freeze(["task.change-status", "task.client-view"]),
    execute: async (_given: ScenarioGiven, command: ScenarioCommand): Promise<ScenarioOutcome> => {
      const payload = readPayload(command);
      const fixture = createTaskFixture();
      const admin = TASK_ACTORS["admin"];
      if (admin === undefined) {
        failInvalid("actor", "must provide the admin actor.");
      }
      const overrides = requireRecord(payload["task"] ?? {}, "task");
      const created = await fixture.management.tasks.createFromRfc(
        admin,
        baseTaskInput(overrides),
      );
      const events: string[] = [];
      if (created.event !== null) events.push(created.event.type);
      const errors: { code: string; field?: string }[] = [];
      let task: TaskView = created.task;

      if (command.operation === "task.client-view") {
        const actor = taskActor(payload["actor"]);
        try {
          const view = await fixture.management.tasks.getTask(actor, task.id);
          return Object.freeze({
            state: Object.freeze({
              visible: true,
              status: view.status,
              hidesInternalComment: !("internalFinalComment" in view),
              hidesBillingDate: !("billingDate" in view),
              hidesLuvrDescription: !("descriptionForLuvr" in view),
            }),
            events: Object.freeze(events),
            errors: Object.freeze([]),
          });
        } catch (error) {
          return Object.freeze({
            state: Object.freeze({ visible: false }),
            events: Object.freeze(events),
            errors: Object.freeze([{ code: errorCodeOf(error) }]),
          });
        }
      }

      const steps = Array.isArray(payload["steps"]) ? payload["steps"] : [];
      for (const [index, raw] of steps.entries()) {
        const step = requireRecord(raw, `steps[${index}]`);
        const status = stringField(step["status"], `steps[${index}].status`) as TaskStatus;
        const actor = taskActor(step["actor"] ?? "admin");
        try {
          const result = await fixture.management.tasks.changeStatus(actor, {
            taskId: task.id,
            expectedVersion: task.version,
            status,
          });
          task = result.task;
          if (result.event !== null) events.push(result.event.type);
        } catch (error) {
          errors.push({ code: errorCodeOf(error) });
          task = await fixture.management.tasks.getTask(admin, task.id);
          break;
        }
      }
      return Object.freeze({
        state: taskViewState(task),
        events: Object.freeze(events),
        errors: Object.freeze(errors),
      });
    },
  });
}

function createRfcPort(): ScenarioModulePort {
  const policy = createRfcTransitionPolicy();
  return Object.freeze({
    id: "M-021-rfc-transition-policy",
    moduleId: "M-021",
    operations: Object.freeze(["rfc.evaluate-transition"]),
    execute: async (_given: ScenarioGiven, command: ScenarioCommand): Promise<ScenarioOutcome> => {
      const payload = readPayload(command);
      const current = requireRecord(payload["current"], "current");
      const childTasks = Array.isArray(payload["childTasks"])
        ? (payload["childTasks"] as readonly RfcChildTask[])
        : [];
      const billingLock = payload["billingLock"] as
        | { readonly workSheetId: string | null; readonly settlementSheetId: string | null }
        | undefined;
      const request: RfcTransitionRequest = {
        current: Object.freeze({
          status: stringField(current["status"], "current.status") as RfcTransitionState["status"],
          isDeleted: current["isDeleted"] === true,
          paymentByRfc: current["paymentByRfc"] !== false,
          budgetControlEnabled: current["budgetControlEnabled"] === true,
        }),
        requestedStatus: stringField(
          payload["requestedStatus"],
          "requestedStatus",
        ) as RfcTransitionRequest["requestedStatus"],
        ...(payload["actorFullRights"] === true ? { actorFullRights: true } : {}),
        childTasks,
        ...(billingLock === undefined ? {} : { billingLock }),
      };
      const decision = policy.evaluate(request);
      return Object.freeze({
        state: Object.freeze({
          allowed: decision.allowed,
          code: decision.code,
          targetStatus: decision.targetStatus,
          coerced: decision.coerced,
          statusDateChanges: decision.statusDateChanges,
          blockingChildTaskIds: Object.freeze([...decision.blockingChildTaskIds]),
          billingDocuments: Object.freeze([...decision.billingDocuments]),
        }),
        events: Object.freeze([]),
        errors: Object.freeze([]),
      });
    },
  });
}

function createLeavePort(): ScenarioModulePort {
  return Object.freeze({
    id: "M-028-leave-calculators",
    moduleId: "M-028",
    operations: Object.freeze([
      "leave.calculate-accrual",
      "leave.calculate-payable",
    ]),
    execute: async (_given: ScenarioGiven, command: ScenarioCommand): Promise<ScenarioOutcome> => {
      const payload = readPayload(command);
      if (command.operation === "leave.calculate-accrual") {
        const accruedDays = calculateAccruedLeaveDays({
          elapsedDays: numberField(payload["elapsedDays"], "elapsedDays"),
          holidayDays: numberField(payload["holidayDays"], "holidayDays"),
          annualLeaveDays: numberField(payload["annualLeaveDays"], "annualLeaveDays"),
        });
        return Object.freeze({
          state: Object.freeze({ accruedDays }),
          events: Object.freeze([]),
          errors: Object.freeze([]),
        });
      }
      const payableDays = calculatePayableLeaveDays(
        numberField(payload["requestedDays"], "requestedDays"),
        numberField(payload["availableDays"], "availableDays"),
      );
      return Object.freeze({
        state: Object.freeze({ payableDays }),
        events: Object.freeze([]),
        errors: Object.freeze([]),
      });
    },
  });
}

const LEAVE_NOW = "2026-11-28T09:00:00.000Z";
const LEAVE_TENANT = "tenant-1";
const LEAVE_EMPLOYEE = "employee-1";
const LEAVE_APPROVER = "employee-2";
const LEAVE_REVOCABLE = "employee-3";
const LEAVE_ADMIN = "employee-admin";

function leaveActor(
  employeeId: string,
  roles: readonly string[],
): LeaveActor {
  return Object.freeze({
    id: `user-${employeeId}`,
    kind: "internal",
    employerId: LEAVE_TENANT,
    employeeId,
    roles: Object.freeze([...roles]),
    permissions: Object.freeze([]),
  });
}

function buildLeaveCalendar(): readonly InMemoryLeaveCalendarRecord[] {
  const records: InMemoryLeaveCalendarRecord[] = [];
  let cursor = "2025-01-01";
  while (cursor <= "2027-12-31") {
    const weekday = new Date(`${cursor}T00:00:00.000Z`).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    const dayType =
      weekday === 6 ? "Суббота" : weekday === 0 ? "Воскресенье" : "Рабочий";
    records.push(
      Object.freeze({
        tenantId: LEAVE_TENANT,
        date: cursor,
        dayType,
        workingDay: !weekend,
      }),
    );
    cursor = new Date(Date.parse(`${cursor}T00:00:00.000Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10);
  }
  return Object.freeze(records);
}

function createLeaveService() {
  const messages: string[] = [];
  const logger = Object.freeze({
    info: (message: string) => {
      messages.push(message);
    },
  });
  const store = createInMemoryLeaveStore({ logger });
  const delivery = createInMemoryLeaveNotificationDelivery();
  const dependencies: LeaveManagementDependencies = {
    transactions: store,
    clock: Object.freeze({ now: () => new Date(LEAVE_NOW) }),
    logger,
    ids: createSequentialLeaveIdGenerator("leave"),
    employees: createInMemoryLeaveEmployeePort([
      { employeeId: LEAVE_EMPLOYEE, hireDate: "2025-12-01", leaveApproverId: LEAVE_APPROVER },
      { employeeId: LEAVE_APPROVER, hireDate: "2024-03-10", leaveApproverId: LEAVE_ADMIN },
      { employeeId: LEAVE_REVOCABLE, hireDate: "2026-01-10", leaveApproverId: LEAVE_ADMIN },
      { employeeId: LEAVE_ADMIN, hireDate: "2023-05-01", leaveApproverId: null },
    ]),
    calendar: createInMemoryLeaveCalendarPort(buildLeaveCalendar()),
    workTime: createInMemoryLeaveWorkTimePort([]),
    delivery: delivery.port,
    settings: {
      annualLeaveDays: 28,
      revocationRecipients: [
        { kind: "configured", ref: "user-head" },
        { kind: "configured", ref: "user-hr" },
      ],
      upcomingHorizonDays: 30,
    },
  };
  return { service: createLeaveManagement(dependencies), store };
}

function createLeaveServicePort(): ScenarioModulePort {
  const employee = leaveActor(LEAVE_EMPLOYEE, ["executor"]);
  const revocable = leaveActor(LEAVE_REVOCABLE, ["executor"]);
  const admin = leaveActor(LEAVE_ADMIN, ["administrator"]);
  return Object.freeze({
    id: "M-028-leave-service",
    moduleId: "M-028",
    operations: Object.freeze([
      "leave.revoke-request",
      "leave.revoke-lead-guard",
    ]),
    execute: async (_given: ScenarioGiven, command: ScenarioCommand): Promise<ScenarioOutcome> => {
      const payload = readPayload(command);
      const fixture = createLeaveService();
      if (command.operation === "leave.revoke-lead-guard") {
        const created = await fixture.service.requests.create(employee, {
          leaveKind: "Оплачиваемый",
          startDate: "2026-11-30",
          endDate: "2026-12-01",
          reason: "short notice",
        });
        try {
          await fixture.service.requests.revoke(employee, {
            requestId: created.request.id,
            expectedVersion: created.request.version,
          });
          return Object.freeze({
            state: Object.freeze({ status: "revoked" }),
            events: Object.freeze(["leave.created"]),
            errors: Object.freeze([]),
          });
        } catch (error) {
          return Object.freeze({
            state: Object.freeze({ status: "draft" }),
            events: Object.freeze(["leave.created"]),
            errors: Object.freeze([{ code: errorCodeOf(error) }]),
          });
        }
      }
      const startDate = stringField(payload["startDate"] ?? "2026-12-07", "startDate");
      const endDate = stringField(payload["endDate"] ?? "2026-12-20", "endDate");
      const before = await fixture.service.balances.calculate(admin, {
        employeeId: LEAVE_REVOCABLE,
      });
      const created = await fixture.service.requests.create(revocable, {
        leaveKind: "Оплачиваемый",
        startDate,
        endDate,
        reason: "family trip",
      });
      await fixture.service.requests.approve(admin, {
        requestId: created.request.id,
        expectedVersion: created.request.version,
      });
      const approvedRequest = await fixture.service.requests.get(
        admin,
        created.request.id,
      );
      const revoked = await fixture.service.requests.revoke(admin, {
        requestId: created.request.id,
        expectedVersion: approvedRequest.version,
      });
      return Object.freeze({
        state: Object.freeze({
          status: revoked.request.status,
          reversalKind: revoked.reversal === null ? null : revoked.reversal.kind,
          reversalDays: revoked.reversal === null ? null : revoked.reversal.days,
          reversalPayableDays:
            revoked.reversal === null ? null : revoked.reversal.payableDays,
          availableRestored:
            revoked.balanceAfter.availableDays === before.availableDays,
          movementCount: fixture.store.snapshot().movements.length,
          notificationKind: revoked.notification.kind,
        }),
        events: Object.freeze(["leave.created", "leave.approved", "leave-revoked"]),
        errors: Object.freeze([]),
      });
    },
  });
}

function createLedgerPort(): ScenarioModulePort {
  return Object.freeze({
    id: "M-030-ledger-service",
    moduleId: "M-030",
    operations: Object.freeze(["ledger.post-reverse"]),
    execute: async (_given: ScenarioGiven, command: ScenarioCommand): Promise<ScenarioOutcome> => {
      const payload = readPayload(command);
      const rawLines = Array.isArray(payload["lines"]) ? payload["lines"] : [];
      const lines = rawLines.map((raw, index) => {
        const line = requireRecord(raw, `lines[${index}]`);
        const amount = stringField(line["amount"], `lines[${index}].amount`);
        const days = stringField(line["days"], `lines[${index}].days`);
        const payableDays = stringField(
          line["payableDays"],
          `lines[${index}].payableDays`,
        );
        const dayCost = stringField(line["dayCost"], `lines[${index}].dayCost`);
        const employeeId = stringField(
          line["employeeId"] ?? "employee-1",
          `lines[${index}].employeeId`,
        );
        return Object.freeze({
          period: "2026-11-01T00:00:00.000Z",
          dimensions: Object.freeze({ Сотрудник: employeeId }),
          resources: Object.freeze({
            СуммаКОплате: amount,
            КоличествоДней: days,
            КоличествоДнейОплачиваемых: payableDays,
          }),
          attributes: Object.freeze({ СтоимостьДня: dayCost }),
        }) satisfies LedgerMovementLineInput;
      });
      const store = createInMemoryLedgerStore();
      let sequence = 0;
      const service = createLedgerService({
        store,
        clock: fixedClock(),
        idGenerator: () => `movement-${++sequence}`,
      });
      const actor: LedgerActor = Object.freeze({
        id: "actor-admin",
        employerId: TENANT,
        kind: "internal",
        roles: Object.freeze(["administrator"]),
        permissions: Object.freeze([]),
      });
      const recorder: LedgerRecorderRef = Object.freeze({
        documentType: "ОтпускнойЛист",
        id: "leave-1",
        tenantId: TENANT,
      });
      const register = "РасчетОтпускныхДней";
      const posted = await service.postMovements(
        { register, recorder, lines },
        store.transaction,
      );
      const reversal = await service.reversePosting(
        { register, recorder, actor },
        store.transaction,
      );
      const balance = await service.getBalance(
        { register, actor },
        store.transaction,
      );
      const movements = await service.listMovements(
        { register, actor },
        store.transaction,
      );
      const amount = balance.totals.find((entry) => entry.resource === "СуммаКОплате");
      return Object.freeze({
        state: Object.freeze({
          postStatus: posted.status,
          lineCount: posted.lineCount,
          reversalStatus: reversal.status,
          reversalLineCount: reversal.reversalMovements.length,
          movementCount: movements.length,
          balanceNetLineCount: balance.netLineCount,
          netAmount: amount === undefined ? null : formatDecimal(amount.net),
        }),
        events: Object.freeze([]),
        errors: Object.freeze([]),
      });
    },
  });
}

function createPayrollPort(): ScenarioModulePort {
  return Object.freeze({
    id: "M-032-payroll-bonus",
    moduleId: "M-032",
    operations: Object.freeze(["payroll.allocate-bonus"]),
    execute: async (_given: ScenarioGiven, command: ScenarioCommand): Promise<ScenarioOutcome> => {
      const payload = readPayload(command);
      const ledgerStore = createInMemoryLedgerStore();
      const ledgerService = createLedgerService({
        store: ledgerStore,
        clock: fixedClock(),
        idGenerator: createSequentialPayrollIdGenerator("movement"),
      });
      const rfcPayments = createInMemoryPayrollRfcPaymentPort({});
      const store = createInMemoryPayrollStore({ ledger: ledgerStore, rfcPayments });
      const payroll = createPayrollCalculation({
        transactions: store,
        clock: fixedClock(),
        logger: Object.freeze({ info: () => undefined }),
        ids: createSequentialPayrollIdGenerator("payslip"),
        employees: createInMemoryPayrollEmployeePort([]),
        rates: createInMemoryPayrollRatePort([]),
        time: createInMemoryPayrollTimePort([]),
        leave: createInMemoryPayrollLeavePort([]),
        calendar: createInMemoryPayrollCalendarPort([]),
        ledger: createPayrollLedgerPort(ledgerService),
        rfcPayments,
      });
      const clientMinutes = numberField(payload["clientMinutes"], "clientMinutes");
      const allocation = payroll.bonusAllocator.allocate({
        rate: parseDecimal(stringField(payload["rate"], "rate")),
        clientMinutes: BigInt(clientMinutes),
      });
      return Object.freeze({
        state: Object.freeze({
          coefficient: formatDecimal(allocation.coefficient),
          thresholdReached: allocation.thresholdReached,
          thresholdMinutes: Number(allocation.thresholdMinutes),
          bonus: formatDecimal(allocation.bonus),
          expectedThresholdMinutes: Number(BONUS_THRESHOLD_MINUTES),
        }),
        events: Object.freeze([]),
        errors: Object.freeze([]),
      });
    },
  });
}

const BILLING_ACTOR: TimeSheetBillingActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

async function createBillingFixture() {
  const ledgerStore = createInMemoryLedgerStore();
  let sequence = 0;
  const store = createInMemoryTimeSheetBillingStore({ ledgerStore });
  const ledgerPort = createInMemoryBillingLedgerPort({
    store: ledgerStore,
    idGenerator: () => `ledger-${++sequence}`,
  });
  const ratePort: BillingRatePort = Object.freeze({
    resolveClientRate: async (query: {
      readonly tenantId: string;
      readonly clientId: string;
      readonly businessDate: string;
    }) =>
      Object.freeze({
        found: true as const,
        rate: Object.freeze({
          clientId: query.clientId,
          businessDate: query.businessDate,
          effectiveDate: "2025-01-01",
          contractId: "contract-1",
          rate: "1000.00",
          cloudUserCost: "100.00",
          cloudWithinLimitCost: "50.00",
          cloudOverLimitCost: "100.00",
        }),
      }),
  });
  const billing = createTimeSheetBilling({
    transactions: store,
    clock: fixedClock(),
    logger: Object.freeze({ info: () => undefined }),
    idGenerator: () => `billing-${++sequence}`,
    rates: ratePort,
    clients: createInMemoryBillingClientPort([
      { id: CLIENT_A, tenantId: TENANT, name: "Клиент 1", payByRfc: false },
      { id: CLIENT_B, tenantId: TENANT, name: "Клиент 2", payByRfc: false },
    ]),
    projects: createInMemoryBillingProjectPort([
      { id: "project-1", tenantId: TENANT, clientId: CLIENT_A, name: "Проект 1" },
      { id: "project-2", tenantId: TENANT, clientId: CLIENT_B, name: "Проект 2" },
    ]),
    tasks: createInMemoryBillingTaskPort([
      {
        id: "task-1",
        tenantId: TENANT,
        clientId: CLIENT_A,
        projectId: "project-1",
        description: "Работа по проекту",
        responsibleId: "emp-1",
        billingDate: toUtcTimestamp("2025-05-10T00:00:00.000Z"),
        clientTimeMinutes: 90,
      },
      {
        id: "task-2",
        tenantId: TENANT,
        clientId: CLIENT_B,
        projectId: "project-2",
        description: "Работа по RFC",
        responsibleId: "emp-1",
        clientTimeMinutes: 60,
      },
    ]),
    rfcs: createInMemoryBillingRfcPort([]),
    time: createInMemoryBillingTimePort([
      { id: "time-1", tenantId: TENANT, taskId: "task-1", billingDate: "2025-05-10", minutes: 120 },
    ]),
    calendar: createInMemoryBillingCalendarPort({}),
    ledger: ledgerPort,
  });
  return { billing, ledgerStore };
}

const LEDGER_ACTOR: LedgerActor = Object.freeze({
  id: "actor-admin",
  employerId: TENANT,
  kind: "internal",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

function createBillingPort(): ScenarioModulePort {
  return Object.freeze({
    id: "M-031-billing-posting",
    moduleId: "M-031",
    operations: Object.freeze(["billing.post-timesheet"]),
    execute: async (_given: ScenarioGiven, command: ScenarioCommand): Promise<ScenarioOutcome> => {
      const payload = readPayload(command);
      const clientMinutes = numberField(payload["clientMinutes"] ?? 0, "clientMinutes");
      const billingMinutes = numberField(payload["billingMinutes"] ?? 0, "billingMinutes");
      const clientId = stringField(payload["clientId"] ?? CLIENT_A, "clientId");
      const projectId = stringField(payload["projectId"] ?? "project-1", "projectId");
      const taskId = stringField(payload["taskId"] ?? "task-1", "taskId");
      const fixture = await createBillingFixture();
      const line: TimeSheetLineInput = {
        group: "Задачи",
        taskId,
        clientMinutes,
        billingMinutes,
      } as TimeSheetLineInput;
      const input: CreateTimeSheetInput = {
        type: "ДляАкта",
        status: "Согласование",
        clientId,
        projectId,
        authorId: "emp-1",
        responsibleId: "emp-1",
        periodStart: "2025-05-01T00:00:00.000Z",
        periodEnd: "2025-05-31T23:59:59.000Z",
        documentDate: "2025-05-15T00:00:00.000Z",
        sourceCode: "LUV-PARITY-1",
        lines: [line],
      };
      const document = await fixture.billing.timeSheets.createTimeSheet(
        BILLING_ACTOR,
        input,
      );
      const readMovements = async () => {
        const service = createLedgerService({
          store: fixture.ledgerStore,
          clock: fixedClock(),
        });
        return service.listMovements(
          { register: "ПотериПоЛУВР", actor: LEDGER_ACTOR },
          fixture.ledgerStore.transaction,
        );
      };
      try {
        const posted = await fixture.billing.posting.post(BILLING_ACTOR, {
          documentId: document.id,
          expectedVersion: document.version,
        });
        const movements = await readMovements();
        return Object.freeze({
          state: Object.freeze({
            created: true,
            posted: posted.document.posted,
            lossMovements: movements.length,
            errorTaskId: null,
          }),
          events: Object.freeze(["timesheet.created"]),
          errors: Object.freeze([]),
        });
      } catch (error) {
        const movements = await readMovements();
        const details: Readonly<Record<string, string | number | boolean | null>> =
          isTimeSheetBillingError(error) ? error.details : Object.freeze({});
        return Object.freeze({
          state: Object.freeze({
            created: true,
            posted: false,
            lossMovements: movements.length,
            errorTaskId: details["taskId"] ?? null,
          }),
          events: Object.freeze(["timesheet.created"]),
          errors: Object.freeze([{ code: errorCodeOf(error) }]),
        });
      }
    },
  });
}

const IDENTITY_ACTORS: Readonly<Record<string, IdentityActor>> = Object.freeze({
  admin: Object.freeze({
    id: "user-admin",
    kind: "internal",
    employerId: TENANT,
    roles: ["administrator"] as const,
    permissions: IDENTITY_PERMISSION_VALUES,
    projectAssignments: Object.freeze([]),
  }),
  viewer: Object.freeze({
    id: "user-viewer",
    kind: "internal",
    employerId: TENANT,
    roles: ["viewer"] as const,
    permissions: ["task:read"] as const,
    projectAssignments: Object.freeze([]),
  }),
  clientA: Object.freeze({
    id: "client-user-a",
    kind: "client",
    employerId: CLIENT_A,
    roles: ["client_manager"] as const,
    permissions: ["task:read"] as const,
    projectAssignments: Object.freeze([]),
  }),
});

function identityActor(name: unknown): IdentityActor {
  const key = stringField(name, "actor");
  const actor = IDENTITY_ACTORS[key];
  if (actor === undefined) {
    failInvalid("actor", "must name a known identity actor.");
  }
  return actor;
}

function createIdentityPort(): ScenarioModulePort {
  return Object.freeze({
    id: "M-003-identity-projection",
    moduleId: "M-003",
    operations: Object.freeze(["identity.authorize", "identity.project-dto"]),
    execute: async (_given: ScenarioGiven, command: ScenarioCommand): Promise<ScenarioOutcome> => {
      const payload = readPayload(command);
      const actor = identityActor(payload["actor"]);
      if (command.operation === "identity.authorize") {
        const permission = stringField(payload["permission"], "permission");
        const resource = requireRecord(payload["resource"], "resource");
        const decision = new PolicyEngine().authorize({
          actor,
          permission: permission as IdentityPermission,
          resource: {
            kind: stringField(resource["kind"], "resource.kind") as
              | "task"
              | "project"
              | "user"
              | "payroll"
              | "rate",
            id: stringField(resource["id"], "resource.id"),
            employerId: stringField(resource["employerId"], "resource.employerId"),
          },
        });
        return Object.freeze({
          state: Object.freeze({
            allowed: decision.allowed,
            reason: decision.allowed ? null : decision.reason,
          }),
          events: Object.freeze([]),
          errors: Object.freeze([]),
        });
      }
      const dto = projectApiData(actor, payload["data"]);
      return Object.freeze({
        state: Object.freeze({ dto }),
        events: Object.freeze([]),
        errors: Object.freeze([]),
      });
    },
  });
}

export function createParityScenarioPorts(): readonly ScenarioModulePort[] {
  return Object.freeze([
    createTaskPort(),
    createRfcPort(),
    createIdentityPort(),
    createBillingPort(),
    createPayrollPort(),
    createLeavePort(),
    createLeaveServicePort(),
    createLedgerPort(),
  ]);
}

const SECURITY_PASSWORD = "parity-correct-horse-battery-staple";

async function authenticateAndCollectLogs(): Promise<readonly string[]> {
  const messages: string[] = [];
  const logger = Object.freeze({
    info: (message: string) => {
      messages.push(message);
    },
  });
  const passwordHash = await hashPassword(SECURITY_PASSWORD);
  const repository = createInMemoryIdentityRepository({
    users: [
      Object.freeze({
        id: "security-user",
        kind: "internal",
        employerId: TENANT,
        login: "security-user",
        passwordHash,
        roles: ["administrator"] as const,
        permissions: ["task:read"] as const,
        projectAssignments: Object.freeze([]),
      }),
    ],
  });
  const access = createIdentityAccess({
    repository,
    clock: fixedClock(),
    logger,
  });
  const sessions = new SessionService(access);
  const session = await sessions.create({
    kind: "internal",
    employerId: TENANT,
    login: "security-user",
    password: SECURITY_PASSWORD,
  });
  if (session.token.length === 0) {
    failInvalid("session", "must issue a bearer token.");
  }
  try {
    await sessions.create({
      kind: "internal",
      employerId: TENANT,
      login: "security-user",
      password: "wrong-password-value",
    });
  } catch {
    // Expected uniform failure; only marker-only logging matters here.
  }
  return Object.freeze(messages);
}

/** Real M-003 probe used by the parity security suite. */
export function createIdentitySecurityProbe(): SecurityProbe {
  return Object.freeze({
    id: "M-003-identity-probe",
    probe: async (input: SecurityProbeInput): Promise<SecurityProbeObservation> => {
      if (input.operation === "authenticate") {
        return Object.freeze({ logs: await authenticateAndCollectLogs() });
      }
      const actorRecord = requireRecord(input.actor ?? {}, "actor");
      const actor: IdentityActor = Object.freeze({
        id: stringField(actorRecord["id"], "actor.id"),
        kind: stringField(actorRecord["kind"], "actor.kind") as "internal" | "client",
        employerId: stringField(actorRecord["employerId"], "actor.employerId"),
        roles: readStringArray(actorRecord["roles"], "actor.roles") as IdentityActor["roles"],
        permissions: readStringArray(
          actorRecord["permissions"],
          "actor.permissions",
        ) as IdentityActor["permissions"],
        projectAssignments: Object.freeze([]),
      });
      if (input.operation === "project-dto") {
        return Object.freeze({ dto: projectApiData(actor, input.payload) });
      }
      const resourceRecord = requireRecord(input.resource ?? {}, "resource");
      try {
        const decision = new PolicyEngine().authorize({
          actor,
          permission: input.permission as IdentityPermission,
          resource: {
            kind: stringField(resourceRecord["kind"], "resource.kind") as
              | "task"
              | "project"
              | "user"
              | "payroll"
              | "rate",
            id: stringField(resourceRecord["id"], "resource.id"),
            employerId: stringField(resourceRecord["employerId"], "resource.employerId"),
          },
        });
        return Object.freeze({
          decision: decision.allowed ? "allow" : "deny",
          ...(decision.allowed ? {} : { reason: decision.reason }),
        });
      } catch (error) {
        return Object.freeze({
          decision: "deny",
          errorCode: errorCodeOf(error),
        });
      }
    },
  });
}

const REDACTION_PAYLOAD = Object.freeze({
  title: "Public task",
  status: "ВРаботе",
  payroll: Object.freeze({ amount: "100000" }),
  hourlyRate: "9000",
  taxId: "7700000000",
  internalComments: "private discussion",
  secretReference: "vault://payroll/key",
  passwordHash: "stored-hash",
  tokenHash: "stored-token-hash",
  nested: Object.freeze({
    note: "public note",
    salary: "100000",
    billingRate: "12000",
    employeeTaxId: "7700000000",
    privateComment: "private",
    clientSecret: "client-secret",
  }),
});

export const DEFAULT_SECURITY_CASES: readonly SecurityCase[] = Object.freeze([
  Object.freeze({
    id: "cross-tenant-task-read",
    kind: "cross-tenant",
    title: "A client from another counterparty cannot read a task.",
    input: Object.freeze({
      operation: "authorize",
      permission: "task:read",
      actor: Object.freeze({
        id: "client-user-a",
        kind: "client",
        employerId: CLIENT_A,
        roles: Object.freeze(["client_manager"]),
        permissions: Object.freeze(["task:read"]),
      }),
      resource: Object.freeze({ kind: "task", id: "task-b-1", employerId: CLIENT_B }),
    }),
    expect: Object.freeze({ mode: "deny", reason: "tenant" }),
  }),
  Object.freeze({
    id: "client-internal-payroll-entity",
    kind: "client-internal-entity",
    title: "A client cannot reach an internal payroll entity.",
    input: Object.freeze({
      operation: "authorize",
      permission: "task:read",
      actor: Object.freeze({
        id: "client-user-a",
        kind: "client",
        employerId: CLIENT_A,
        roles: Object.freeze(["client_manager"]),
        permissions: Object.freeze(["payroll:read"]),
      }),
      resource: Object.freeze({ kind: "payroll", id: "payroll-1", employerId: CLIENT_A }),
    }),
    expect: Object.freeze({ mode: "deny", reason: "resource" }),
  }),
  Object.freeze({
    id: "unknown-permission-rejected",
    kind: "permission-vocabulary",
    title: "A non-canonical permission is rejected by default deny.",
    input: Object.freeze({
      operation: "authorize",
      permission: "task:superuser",
      actor: Object.freeze({
        id: "user-admin",
        kind: "internal",
        employerId: TENANT,
        roles: Object.freeze(["administrator"]),
        permissions: Object.freeze(["task:read"]),
      }),
      resource: Object.freeze({ kind: "task", id: "task-1", employerId: TENANT }),
    }),
    expect: Object.freeze({ mode: "deny", reason: "default-deny" }),
  }),
  Object.freeze({
    id: "payload-redaction",
    kind: "payload-redaction",
    title: "Payroll, rate, tax and secret fields are redacted for clients.",
    input: Object.freeze({
      operation: "project-dto",
      actor: Object.freeze({
        id: "client-user-a",
        kind: "client",
        employerId: CLIENT_A,
        roles: Object.freeze(["client_manager"]),
        permissions: Object.freeze(["task:read"]),
      }),
      payload: REDACTION_PAYLOAD,
    }),
    expect: Object.freeze({
      mode: "redact",
      forbiddenKeys: Object.freeze([
        "payroll",
        "hourlyRate",
        "taxId",
        "internalComments",
        "secretReference",
        "passwordHash",
        "tokenHash",
        "salary",
        "billingRate",
        "employeeTaxId",
        "privateComment",
        "clientSecret",
      ]),
      forbiddenLiterals: Object.freeze([
        "100000",
        "9000",
        "7700000000",
        "private discussion",
        "vault://",
        "stored-hash",
        "stored-token-hash",
      ]),
      requiredKeys: Object.freeze(["title", "status", "nested", "note"]),
    }),
  }),
  Object.freeze({
    id: "secret-token-dto-leak",
    kind: "secret-leak-dto",
    title: "Tokens and password material never reach the client DTO.",
    input: Object.freeze({
      operation: "project-dto",
      actor: Object.freeze({
        id: "client-user-a",
        kind: "client",
        employerId: CLIENT_A,
        roles: Object.freeze(["client_manager"]),
        permissions: Object.freeze(["task:read"]),
      }),
      payload: Object.freeze({
        title: "Public task",
        password: "pw-123",
        token: "tok-123",
        secret: "sec-123",
        passwordHash: "hash-123",
        nested: Object.freeze({ token: "tok-456", secretRef: "vault://hidden" }),
      }),
    }),
    expect: Object.freeze({
      mode: "redact",
      forbiddenKeys: Object.freeze([
        "password",
        "token",
        "secret",
        "passwordHash",
        "secretRef",
      ]),
      forbiddenLiterals: Object.freeze([
        "pw-123",
        "tok-123",
        "tok-456",
        "sec-123",
        "hash-123",
        "vault://hidden",
      ]),
      requiredKeys: Object.freeze(["title"]),
    }),
  }),
  Object.freeze({
    id: "secret-free-auth-logs",
    kind: "secret-leak-log",
    title: "Authentication logs stay marker-only and never carry secrets.",
    input: Object.freeze({ operation: "authenticate" }),
    expect: Object.freeze({
      mode: "log-hygiene",
      forbiddenLiterals: Object.freeze([
        SECURITY_PASSWORD,
        "wrong-password-value",
        "Bearer ",
      ]),
    }),
  }),
]);
