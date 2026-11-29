// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Hold every zod request/query schema for the versioned M-065 routes.
// SCOPE: Bounded IDs, canonical enum values, pagination, If-Match-adjacent command bodies and client scope fields.
// DEPENDS: M-022/M-020/M-021/M-024/M-025/M-026/M-028/M-031/M-033/M-053 vocabularies and the M-052 request surface.
// LINKS: docs/modules/M-065.xml; docs/verification/V-M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// id/optionalId/isoTimestamp/wholeMinutes -> reusable bounded primitives
// Task*/Project*/Rfc*/Problem*/Release*/WorkEntry*/Leave*/TimeSheet* -> command and query schemas
// Finance*/Report*/ClientTask*/EditorSave* -> read, analytics and editor schemas
// adminAuditQuery/adminAuditPage -> bounded M-072 audit filters and the payload-free page contract
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add validated versioned REST schemas for every M-065 endpoint group.
// - Keep client task creation fields present but non-authoritative; server scope comes from the actor.
// - Validate canonical statuses, priorities, dates, pagination and exact decimal strings.
// - Reuse the flat business-date period for the M-073 reconciliation route.
// - Add the M-072 bounded audit query (action/outcome/target/actor/date, limit/offset caps) and page schema.
// END_CHANGE_SUMMARY

import { z } from "zod";
import { TASK_STATUS_NAMES } from "./dto";

export const id = z.string().min(1).max(200);
export const optionalId = id.nullable().optional();
export const isoDate = z.string().min(4).max(40);
export const optionalIsoDate = isoDate.nullable().optional();
export const wholeMinutes = z.union([z.string().regex(/^-?\d+$/), z.number().int()]);
export const optionalText = z.string().max(1_000_000).nullable().optional();
export const taskStatus = z.enum(TASK_STATUS_NAMES);
export const taskPriority = z.enum(["Высокий", "Нормальный", "Низкий", "Отложено"]);
export const projectStatus = z.enum([
  "Новый", "Презентация", "ВРаботе", "ЖдемОплату", "Сдан", "Закрыт", "Расторгнут",
]);
export const rfcStatus = z.enum([
  "ВПостановке", "НаСогласованииМС", "НаОценке", "СогласованиеБюджета", "ВРаботе",
  "ОжидаетРелиз", "Сделан", "Закрыт", "Аннулирован", "Отложен",
]);
export const problemStatus = z.enum([
  "Формализация", "ОжиданиеРешения", "Устраняется", "Решена",
]);
export const releaseStatus = z.enum([
  "Планируется", "Аналитика", "ВРаботе", "ВИнтегральномТестировании", "НаРабочей",
]);
export const taskType = z.enum([
  "Разработка", "Баг", "Администрирование", "Консультация", "Аналитика",
  "СистемноеАдминистрирование", "Встреча", "Интервью", "Другое",
]);

export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});

export const sortQuery = z.object({
  sortColumn: z.string().max(64).default("number"),
  sortDirection: z.enum(["asc", "desc"]).default("asc"),
});

export const taskListQuery = pageQuery.merge(sortQuery).extend({
  role: z.enum(["developer", "manager", "client", "first-line"]).optional(),
  employeeId: z.string().max(200).optional(),
  executorScope: z.enum(["current", "all"]).optional(),
  statuses: z.string().max(2_000).optional(),
  search: z.string().max(200).optional(),
});

export const kpiQuery = z.object({
  role: z.enum(["developer", "manager", "client", "first-line"]).default("manager"),
  employeeId: z.string().max(200).optional(),
  statuses: z.string().max(2_000).optional(),
  search: z.string().max(200).optional(),
});

export const createTaskBody = z.object({
  clientId: id,
  rfcId: optionalId,
  projectId: optionalId,
  systemId: optionalId,
  databaseId: optionalId,
  name: z.string().min(1).max(100),
  description: z.string().max(1_000_000).default(""),
  descriptionForTask: optionalText,
  finalComment: optionalText,
  internalFinalComment: optionalText,
  descriptionForLuvr: optionalText,
  descriptionForRelease: optionalText,
  type: taskType.nullable().optional(),
  consultationType: z.enum(["Звонок", "Письмо", "Мессенджер"]).nullable().optional(),
  priority: taskPriority.nullable().optional(),
  authorId: optionalId,
  responsibleEmployeeId: optionalId,
  executorEmployeeId: optionalId,
  initiatorId: optionalId,
  plannedResponsibleMinutes: wholeMinutes.optional(),
  plannedExecutorMinutes: wholeMinutes.optional(),
  actualAuthorMinutes: wholeMinutes.optional(),
  actualExecutorMinutes: wholeMinutes.optional(),
  actualResponsibleMinutes: wholeMinutes.optional(),
  clientTimeMinutes: wholeMinutes.optional(),
  onProduction: z.boolean().optional(),
  onTest: z.boolean().optional(),
  ourMistake: z.boolean().optional(),
  urgent: z.boolean().optional(),
  clientApproved: z.boolean().optional(),
  workAfterUpdate: z.boolean().optional(),
  useForSite: z.boolean().optional(),
  billingDate: optionalIsoDate,
  requiredDate: optionalIsoDate,
  requiredClientDate: optionalIsoDate,
  initialRequiredDate: optionalIsoDate,
  appealDate: optionalIsoDate,
  cancellationReason: z
    .enum(["ОшибкаПроекта", "ОтказКлиента", "Дубль", "ТехническиНевозможно", "МоральноУстарела", "НайденаАльтернатива"])
    .nullable()
    .optional(),
  sourceUrl: z.string().max(200).nullable().optional(),
  sourceNumber: z.string().max(11).nullable().optional(),
  sourceUuid: z.string().max(64).nullable().optional(),
  status: taskStatus.optional(),
});

export const updateTaskBody = createTaskBody.partial().omit({ clientId: true, status: true });

export const transitionBody = z.object({
  status: taskStatus.optional(),
  toStatus: taskStatus.optional(),
  fromStatus: taskStatus.optional(),
  columnId: z.string().max(64).optional(),
  cancellationReason: z
    .enum(["ОшибкаПроекта", "ОтказКлиента", "Дубль", "ТехническиНевозможно", "МоральноУстарела", "НайденаАльтернатива"])
    .nullable()
    .optional(),
});

export const createProjectBody = z.object({
  clientId: id,
  name: z.string().min(1).max(150),
  description: optionalText,
  status: projectStatus.optional(),
  statusDate: optionalIsoDate,
  contractId: optionalId,
  organizationId: optionalId,
  contactPersonId: optionalId,
  authorEmployeeId: optionalId,
  responsibleEmployeeId: optionalId,
  finControllerEmployeeId: optionalId,
  initiatorClientEmployeeId: optionalId,
  executorEmployeeIds: z.array(id).max(200).optional(),
  systemIds: z.array(id).max(200).optional(),
  isInternal: z.boolean().optional(),
  approvedByFinControl: z.boolean().optional(),
  financialApprovalAt: optionalIsoDate,
  agreedHours: z.string().regex(/^-?\d+(?:\.\d{1,2})?$/).optional(),
  prepaidHours: z.string().regex(/^-?\d+(?:\.\d{1,2})?$/).optional(),
  budgetControlEnabled: z.boolean().optional(),
  requiredDate: isoDate,
  initialRequiredDate: optionalIsoDate,
  signingDate: optionalIsoDate,
  nextContactDate: optionalIsoDate,
  sourceDocumentId: optionalId,
  sourceCode: z.string().max(9).nullable().optional(),
  sourceUuid: z.string().max(64).nullable().optional(),
  comment: optionalText,
});

export const updateProjectBody = createProjectBody.partial().omit({ clientId: true, status: true });

export const projectStatusBody = z.object({
  status: projectStatus,
  statusDate: optionalIsoDate,
});

export const createRfcBody = z.object({
  clientId: id,
  projectId: optionalId,
  basisDocumentId: optionalId,
  systemId: id,
  typeRfc: z.string().max(64).nullable().optional(),
  name: z.string().min(1).max(150),
  description: z.string().max(1_000_000).default(""),
  status: rfcStatus.optional(),
  statusDate: optionalIsoDate,
  requiredDate: optionalIsoDate,
  plannedDate: optionalIsoDate,
  initialRequiredDate: optionalIsoDate,
  responsibleEmployeeId: optionalId,
  authorId: optionalId,
  initiatorId: optionalId,
  executorEmployeeIds: z.array(id).max(200).optional(),
  contractId: optionalId,
  organizationId: optionalId,
  comment: optionalText,
  clientComment: optionalText,
  descriptionForLuvr: optionalText,
  descriptionForRelease: optionalText,
  paymentByRfc: z.boolean().optional(),
  budgetControlEnabled: z.boolean().optional(),
  clientApproved: z.boolean().optional(),
  isInternal: z.boolean().optional(),
  useForSite: z.boolean().optional(),
  cause: optionalText,
  dependency: optionalText,
  bitrixTaskNumber: z.string().max(10).nullable().optional(),
  bitrixUrl: z.string().max(500).nullable().optional(),
  sourceUrl: z.string().max(200).nullable().optional(),
  agreedHours: z.string().regex(/^-?\d+(?:\.\d{1,2})?$/).optional(),
  prepaidHours: z.string().regex(/^-?\d+(?:\.\d{1,2})?$/).optional(),
  executionTermDays: z.string().regex(/^\d+$/).nullable().optional(),
  additionalAgreementNumber: z.string().max(25).nullable().optional(),
  additionalAgreementDate: optionalIsoDate,
  billingCloseDate: optionalIsoDate,
  workLines: z.array(z.object({ shortDescription: z.string().max(500) })).max(1_000).optional(),
  sourceCode: z.string().max(11).nullable().optional(),
  sourceUuid: z.string().max(64).nullable().optional(),
});

export const updateRfcBody = createRfcBody.partial().omit({ clientId: true, status: true });
export const rfcStatusBody = z.object({
  status: rfcStatus,
  statusDate: optionalIsoDate,
  cause: optionalText,
});

export const createProblemBody = z.object({
  number: z.string().min(1).max(9),
  sourceUuid: z.string().max(64).nullable().optional(),
  name: z.string().min(1).max(512),
  description: optionalText,
  solutionDescription: optionalText,
  comment: optionalText,
  systemId: id,
  ownerEmployeeId: id,
  clientId: id,
  classId: id,
  status: problemStatus.default("Формализация"),
});

export const updateProblemBody = createProblemBody.partial().omit({ number: true, clientId: true, status: true });
export const problemStatusBody = z.object({ status: problemStatus });
export const problemLinkBody = z.object({
  linkKind: z.enum(["source", "solution"]),
  objectKind: z.enum(["task", "rfc", "project"]),
  objectId: id,
});

export const createReleaseBody = z.object({
  name: z.string().min(1).max(150),
  description: optionalText,
  clientId: id,
  systemId: id,
  databaseId: optionalId,
  releaseManagerEmployeeId: id,
  status: releaseStatus.optional(),
  plannedDate: optionalIsoDate,
  actualDate: optionalIsoDate,
  sourceCode: z.string().max(9).nullable().optional(),
  sourceUuid: z.string().max(64).nullable().optional(),
});

export const updateReleaseBody = createReleaseBody.partial().omit({ clientId: true, systemId: true, status: true });
export const releaseStatusBody = z.object({ status: releaseStatus });
export const releaseAssignBody = z.object({
  basisKind: z.enum(["task", "rfc"]),
  basisId: id,
  releaseId: id,
});

export const createWorkEntryBody = z.object({
  period: optionalIsoDate,
  taskId: optionalId,
  clientId: id,
  initiatorId: optionalId,
  minutes: wholeMinutes.optional(),
  name: z.string().max(200).optional(),
  description: z.string().max(1_000_000).default(""),
  startTime: z.string().max(8).nullable().optional(),
  endTime: z.string().max(8).nullable().optional(),
  hidden: z.boolean().optional(),
  sourceIdentifier: z.string().max(200).optional(),
  sourceCode: z.string().max(64).nullable().optional(),
});

export const updateWorkEntryBody = z.object({
  patch: z.object({
    period: optionalIsoDate,
    taskId: optionalId,
    clientId: id.optional(),
    initiatorId: optionalId,
    minutes: wholeMinutes.optional(),
    name: z.string().max(200).optional(),
    description: z.string().max(1_000_000).optional(),
    startTime: z.string().max(8).nullable().optional(),
    endTime: z.string().max(8).nullable().optional(),
    hidden: z.boolean().optional(),
  }),
});

export const createLeaveBody = z.object({
  employeeId: optionalId,
  leaveKind: z.enum(["Оплачиваемый", "Неоплачиваемый"]),
  startDate: isoDate,
  endDate: isoDate,
  reason: optionalText,
  approverId: optionalId,
  organizationRef: optionalId,
});

export const leaveVersionBody = z.object({}).optional();

export const leaveListQuery = z.object({
  employeeId: z.string().max(200).optional(),
  status: z.string().max(64).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  includeDeleted: z.coerce.boolean().optional(),
});

export const leaveBalanceQuery = z.object({
  employeeId: z.string().max(200).optional(),
  asOf: isoDate.optional(),
});

export const leaveRangeQuery = z.object({
  from: isoDate,
  to: isoDate,
});

export const createTimeSheetBody = z.object({
  type: z.enum(["Первичка", "Коррекционный", "ДляАкта"]).optional(),
  status: z.enum(["Черновик", "Согласование", "Согласован", "ВыставленСчет", "Оплачен", "НеОплачен"]).optional(),
  clientId: id,
  projectId: optionalId,
  authorId: optionalId,
  responsibleId: optionalId,
  name: optionalText,
  account: optionalText,
  incomingOrder: optionalText,
  periodStart: isoDate,
  periodEnd: isoDate,
  documentDate: optionalIsoDate,
  approvalDate: optionalIsoDate,
  invoiceDate: optionalIsoDate,
  paymentDate: optionalIsoDate,
  lines: z.array(z.record(z.string(), z.unknown())).max(10_000).optional(),
  cloudLines: z.array(z.record(z.string(), z.unknown())).max(10_000).optional(),
  sourceCode: z.string().max(64).nullable().optional(),
  sourceUuid: z.string().max(64).nullable().optional(),
});

export const timeSheetListQuery = z.object({
  clientId: z.string().max(200).optional(),
  status: z.string().max(64).optional(),
  includeDeleted: z.coerce.boolean().optional(),
});

export const financePeriodBody = z.object({
  from: isoDate,
  to: isoDate,
});

/** M-073 keeps the same flat business-date body; reconciliation takes no grouping or client filters. */
export const financeReconcileBody = financePeriodBody;

export const financeRevenueBody = financePeriodBody.extend({
  groupBy: z.array(z.enum(["period", "client", "project"])).max(3).optional(),
  clientId: z.string().max(200).optional(),
  projectId: z.string().max(200).optional(),
});

export const financeCostBody = financePeriodBody.extend({
  groupBy: z.array(z.enum(["period", "employee", "project"])).max(3).optional(),
  clientId: z.string().max(200).optional(),
  projectId: z.string().max(200).optional(),
  employeeId: z.string().max(200).optional(),
});

export const financeClientCreditBody = financePeriodBody.extend({
  clientId: z.string().max(200).optional(),
  projectId: z.string().max(200).optional(),
  includeZero: z.boolean().optional(),
});

export const financePaymentStatusBody = financePeriodBody.extend({
  clientId: z.string().max(200).optional(),
  projectId: z.string().max(200).optional(),
  statuses: z.array(z.string().max(64)).max(10).optional(),
});

export const reportPeriod = z.object({ from: isoDate, to: isoDate });
export const reportFilterSet = z.object({
  clientIds: z.array(id).max(200).optional(),
  projectIds: z.array(id).max(200).optional(),
  employeeIds: z.array(id).max(200).optional(),
  statuses: z.array(z.string().max(64)).max(50).optional(),
  rfcIds: z.array(id).max(200).optional(),
});
export const reportQueryBody = z.object({
  reportId: z.string().min(1).max(120),
  period: reportPeriod.optional(),
  filters: reportFilterSet.optional(),
  groupBy: z.array(z.string().max(120)).max(20).optional(),
  pivot: z.object({ columnField: z.string().max(120), valueField: z.string().max(120) }).optional(),
  sort: z.array(z.object({ columnId: z.string().max(120), direction: z.enum(["asc", "desc"]) })).max(20).optional(),
  limit: z.number().int().min(1).max(1_000).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  savedFilterId: z.string().max(120).optional(),
});

export const adminUsersQuery = z.object({
  search: z.string().max(200).optional(),
  disabled: z.coerce.boolean().optional(),
  roleId: z.string().max(200).optional(),
  groupId: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export const adminAccessQuery = z.object({
  userId: id,
  subjectKind: z.enum(["task", "project", "user", "payroll", "rate"]).optional(),
  subjectId: z.string().max(200).optional(),
});
export const adminJobsQuery = z.object({
  state: z.enum(["pending", "running", "succeeded", "failed", "retrying", "dead-letter", "cancelled"]).optional(),
  jobId: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const editorLoadQuery = z.object({ mode: z.enum(["internal", "client"]).default("internal") });
export const editorSaveBody = z.object({
  mode: z.enum(["internal", "client"]).default("internal"),
  expectedVersion: z.string().regex(/^(0|[1-9][0-9]{0,127})$/),
  values: z.record(
    z.string().max(120),
    z.union([z.string().max(1_000_000), z.array(z.string().max(1_000)).max(500), z.boolean(), z.null()]),
  ),
});

export const clientTaskCreateBody = z.object({
  employerId: z.string().max(200).optional(),
  clientEmployeeId: z.string().max(200).optional(),
  authorId: z.string().max(200).optional(),
  initiatorId: z.string().max(200).optional(),
  systemId: z.string().max(200).nullable().optional(),
  projectId: z.string().max(200).nullable().optional(),
  name: z.string().min(1).max(100),
  description: z.string().max(50_000).default(""),
  requiredDate: z.string().max(40).nullable().optional(),
  sourceLink: z.string().max(200).nullable().optional(),
});

export const clientCommentQuery = z.object({
  subjectType: z.enum(["project", "rfc", "problem", "task"]),
  id,
});

export const clientListQuery = pageQuery.merge(sortQuery);

export type TaskListQuery = z.infer<typeof taskListQuery>;
export type TaskCreateBody = z.infer<typeof createTaskBody>;
export type TaskUpdateBody = z.infer<typeof updateTaskBody>;
export type TransitionBody = z.infer<typeof transitionBody>;
export type ProjectCreateBody = z.infer<typeof createProjectBody>;
export type RfcCreateBody = z.infer<typeof createRfcBody>;
export type ProblemCreateBody = z.infer<typeof createProblemBody>;
export type ReleaseCreateBody = z.infer<typeof createReleaseBody>;
export type WorkEntryCreateBody = z.infer<typeof createWorkEntryBody>;
export type TimeSheetCreateBody = z.infer<typeof createTimeSheetBody>;
export type ClientTaskCreateBody = z.infer<typeof clientTaskCreateBody>;
export type EditorSaveBody = z.infer<typeof editorSaveBody>;
export type ReportQueryBody = z.infer<typeof reportQueryBody>;

// ---------------------------------------------------------------------------
// M-072 administration audit read schemas
// ---------------------------------------------------------------------------

/** Inclusive business-date filter value; the composition root applies the timezone. */
export const adminAuditDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, {
  message: "must be an ISO date (YYYY-MM-DD).",
});

export const adminAuditQuery = z.object({
  action: z.string().min(1).max(120).optional(),
  outcome: z.enum(["success", "failure", "denied"]).optional(),
  targetKind: z.string().min(1).max(120).optional(),
  targetId: z.string().min(1).max(200).optional(),
  actorId: z.string().min(1).max(200).optional(),
  from: adminAuditDate.optional(),
  to: adminAuditDate.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

/** Payload-free audit row; the OpenAPI contract documents exactly these fields. */
export const adminAuditReadRow = z.object({
  id: z.string(),
  occurredAt: z.string(),
  actorId: z.string().nullable(),
  action: z.string(),
  outcome: z.enum(["success", "failure", "denied"]),
  targetKind: z.string(),
  targetId: z.string().nullable(),
  reasonPresent: z.boolean(),
});

export const adminAuditPage = z.object({
  rows: z.array(adminAuditReadRow),
  total: z.number().int().min(0),
  limit: z.number().int().min(1).max(200),
  offset: z.number().int().min(0),
});

export type AdminAuditQuery = z.infer<typeof adminAuditQuery>;
