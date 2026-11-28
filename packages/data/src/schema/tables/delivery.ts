// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define projects, RFCs, tasks, problems, releases, their assignments, executors, work lines and histories.
// SCOPE: Delivery context tables only; statuses and link kinds are constrained from the owning module constants.
// DEPENDS: conventions.ts, seeds.ts, clients, workforce, infrastructure, contracts, identity.
// LINKS: docs/modules/M-020.xml, M-021.xml, M-022.xml, M-024.xml, M-025.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  countColumn,
  dateColumn,
  enumCheck,
  instantColumn,
  integerColumn,
  minutesColumn,
  moneyColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import {
  PROJECT_STATUS_CODES,
  RFC_STATUS_CODES,
  PROBLEM_STATUS_CODES,
  RELEASE_STATUS_CODES,
  TASK_CANCELLATION_REASONS,
  TASK_CONSULTATION_TYPES,
  TASK_PRIORITY_CODES,
  TASK_STATUS_CODES,
  TASK_TYPES,
  PROJECT_SCOPES,
} from "../seeds";
import {
  PROBLEM_LINK_KINDS,
  PROBLEM_LINK_OBJECT_KINDS,
} from "../../../../domain/src/problems/index";
import { counterparties, clientEmployees, contacts, organizations } from "./clients";
import { employees } from "./workforce";
import { clientSystems, databases } from "./infrastructure";
import { contracts } from "./contracts";
import { identityUsers } from "./identity";

const ASSIGNMENT_ROLES = Object.freeze(["author", "responsible", "executor", "curator", "initiator"] as const);
const RELEASE_BASIS_KINDS = Object.freeze(["task", "rfc"] as const);

export const projects = pgTable(
  "projects",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").notNull(),
    statusDate: dateColumn("status_date").notNull(),
    posted: booleanColumn("posted").notNull(),
    agreedHours: moneyColumn("agreed_hours").notNull(),
    prepaidHours: moneyColumn("prepaid_hours").notNull(),
    budgetControlEnabled: booleanColumn("budget_control_enabled").notNull(),
    financialApproved: booleanColumn("financial_approved").notNull(),
    approvedAt: instantColumn("approved_at"),
    finControllerEmployeeId: uuid("fin_controller_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    contractId: uuid("contract_id").references(() => contracts.id, { onDelete: "set null" }),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    contactPersonId: uuid("contact_person_id").references(() => contacts.id, {
      onDelete: "set null",
    }),
    authorEmployeeId: uuid("author_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    responsibleEmployeeId: uuid("responsible_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    initiatorClientEmployeeId: uuid("initiator_client_employee_id").references(
      () => clientEmployees.id,
      { onDelete: "set null" },
    ),
    basisDocumentId: uuid("basis_document_id"),
    isInternal: booleanColumn("is_internal").notNull(),
    requiredDate: dateColumn("required_date").notNull(),
    initialRequiredDate: dateColumn("initial_required_date"),
    signingDate: dateColumn("signing_date"),
    nextContactDate: dateColumn("next_contact_date"),
  },
  (table) => [
    index("ix_projects_tenant_client").on(table.tenantId, table.clientId),
    index("ix_projects_tenant_status").on(table.tenantId, table.status, table.statusDate),
    index("ix_projects_contract").on(table.tenantId, table.contractId),
    enumCheck("projects", table.status, PROJECT_STATUS_CODES),
  ],
);

export const projectExecutors = pgTable(
  "project_executors",
  {
    ...baseColumns(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    uniqueIndex("ux_project_executors").on(table.tenantId, table.projectId, table.employeeId),
    index("ix_project_executors_employee").on(table.tenantId, table.employeeId),
  ],
);

export const projectSystems = pgTable(
  "project_systems",
  {
    ...baseColumns(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    systemId: uuid("system_id")
      .notNull()
      .references(() => clientSystems.id, { onDelete: "restrict" }),
  },
  (table) => [
    uniqueIndex("ux_project_systems").on(table.tenantId, table.projectId, table.systemId),
    index("ix_project_systems_system").on(table.tenantId, table.systemId),
  ],
);

export const projectUserAssignments = pgTable(
  "project_user_assignments",
  {
    ...baseColumns(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => identityUsers.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
  },
  (table) => [
    uniqueIndex("ux_project_user_assignments").on(table.tenantId, table.projectId, table.userId),
    index("ix_project_user_assignments_user").on(table.tenantId, table.userId),
    enumCheck("project_user_assignments", table.scope, PROJECT_SCOPES),
  ],
);

export const rfcs = pgTable(
  "rfcs",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    basisDocumentId: uuid("basis_document_id"),
    systemId: uuid("system_id")
      .notNull()
      .references(() => clientSystems.id, { onDelete: "restrict" }),
    contractId: uuid("contract_id").references(() => contracts.id, { onDelete: "set null" }),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    responsibleEmployeeId: uuid("responsible_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    authorId: uuid("author_id").references(() => employees.id, { onDelete: "set null" }),
    initiatorId: uuid("initiator_id").references(() => clientEmployees.id, {
      onDelete: "set null",
    }),
    userId: uuid("user_id").references(() => identityUsers.id, { onDelete: "set null" }),
    status: text("status").notNull(),
    statusDate: dateColumn("status_date").notNull(),
    typeRfc: text("type_rfc"),
    name: text("name").notNull(),
    description: text("description").notNull(),
    requiredDate: dateColumn("required_date"),
    plannedDate: dateColumn("planned_date"),
    initialRequiredDate: dateColumn("initial_required_date"),
    comment: text("comment"),
    clientComment: text("client_comment"),
    descriptionForLuvr: text("description_for_luvr"),
    descriptionForRelease: text("description_for_release"),
    paymentByRfc: booleanColumn("payment_by_rfc").notNull(),
    budgetControlEnabled: booleanColumn("budget_control_enabled").notNull(),
    clientApproved: booleanColumn("client_approved").notNull(),
    isInternal: booleanColumn("is_internal").notNull(),
    useForSite: booleanColumn("use_for_site").notNull(),
    cause: text("cause"),
    dependency: text("dependency"),
    bitrixTaskNumber: text("bitrix_task_number"),
    bitrixUrl: text("bitrix_url"),
    sourceUrl: text("source_url"),
    agreedHours: moneyColumn("agreed_hours").notNull(),
    prepaidHours: moneyColumn("prepaid_hours").notNull(),
    executionTermDays: countColumn("execution_term_days"),
    additionalAgreementNumber: text("additional_agreement_number"),
    additionalAgreementDate: dateColumn("additional_agreement_date"),
    billingCloseDate: dateColumn("billing_close_date"),
  },
  (table) => [
    index("ix_rfcs_tenant_client").on(table.tenantId, table.clientId),
    index("ix_rfcs_tenant_project").on(table.tenantId, table.projectId),
    index("ix_rfcs_tenant_status").on(table.tenantId, table.status, table.statusDate),
    index("ix_rfcs_system").on(table.tenantId, table.systemId),
    enumCheck("rfcs", table.status, RFC_STATUS_CODES),
  ],
);

export const rfcWorkLines = pgTable(
  "rfc_work_lines",
  {
    ...baseColumns(),
    rfcId: uuid("rfc_id")
      .notNull()
      .references(() => rfcs.id, { onDelete: "cascade" }),
    lineNumber: integerColumn("line_number").notNull(),
    shortDescription: text("short_description").notNull(),
  },
  (table) => [
    uniqueIndex("ux_rfc_work_lines").on(table.tenantId, table.rfcId, table.lineNumber),
  ],
);

export const rfcExecutors = pgTable(
  "rfc_executors",
  {
    ...baseColumns(),
    rfcId: uuid("rfc_id")
      .notNull()
      .references(() => rfcs.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
  },
  (table) => [
    uniqueIndex("ux_rfc_executors").on(table.tenantId, table.rfcId, table.employeeId),
    index("ix_rfc_executors_employee").on(table.tenantId, table.employeeId),
  ],
);

export const rfcPaymentRegistrations = pgTable(
  "rfc_payment_registrations",
  {
    ...baseColumns(),
    rfcId: uuid("rfc_id")
      .notNull()
      .references(() => rfcs.id, { onDelete: "cascade" }),
    responsibleEmployeeId: uuid("responsible_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    agreedHours: moneyColumn("agreed_hours").notNull(),
    responsibleTimeForRfcMinutes: minutesColumn("responsible_time_for_rfc_minutes").notNull(),
    clientMinutes: minutesColumn("client_minutes").notNull(),
    responsibleActualMinutes: minutesColumn("responsible_actual_minutes").notNull(),
    executorActualMinutes: minutesColumn("executor_actual_minutes").notNull(),
    curatorActualMinutes: minutesColumn("curator_actual_minutes").notNull(),
  },
  (table) => [uniqueIndex("ux_rfc_payment_registrations").on(table.tenantId, table.rfcId)],
);

export const tasks = pgTable(
  "tasks",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    rfcId: uuid("rfc_id").references(() => rfcs.id, { onDelete: "set null" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    systemId: uuid("system_id").references(() => clientSystems.id, { onDelete: "set null" }),
    databaseId: uuid("database_id").references(() => databases.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    descriptionForTask: text("description_for_task"),
    finalComment: text("final_comment"),
    internalFinalComment: text("internal_final_comment"),
    descriptionForLuvr: text("description_for_luvr"),
    descriptionForRelease: text("description_for_release"),
    type: text("type"),
    consultationType: text("consultation_type"),
    priority: text("priority"),
    status: text("status").notNull(),
    previousStatus: text("previous_status"),
    authorId: uuid("author_id").references(() => employees.id, { onDelete: "set null" }),
    responsibleEmployeeId: uuid("responsible_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    executorEmployeeId: uuid("executor_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    initiatorId: uuid("initiator_id").references(() => clientEmployees.id, {
      onDelete: "set null",
    }),
    plannedResponsibleMinutes: minutesColumn("planned_responsible_minutes").notNull(),
    plannedExecutorMinutes: minutesColumn("planned_executor_minutes").notNull(),
    actualAuthorMinutes: minutesColumn("actual_author_minutes").notNull(),
    actualExecutorMinutes: minutesColumn("actual_executor_minutes").notNull(),
    actualResponsibleMinutes: minutesColumn("actual_responsible_minutes").notNull(),
    clientTimeMinutes: minutesColumn("client_time_minutes").notNull(),
    onProduction: booleanColumn("on_production").notNull(),
    onTest: booleanColumn("on_test").notNull(),
    ourMistake: booleanColumn("our_mistake").notNull(),
    urgent: booleanColumn("urgent").notNull(),
    clientApproved: booleanColumn("client_approved").notNull(),
    workAfterUpdate: booleanColumn("work_after_update").notNull(),
    useForSite: booleanColumn("use_for_site").notNull(),
    billingAt: instantColumn("billing_at"),
    requiredAt: instantColumn("required_at"),
    requiredClientAt: instantColumn("required_client_at"),
    initialRequiredAt: instantColumn("initial_required_at"),
    appealAt: instantColumn("appeal_at"),
    cancellationReason: text("cancellation_reason"),
    statusAt: instantColumn("status_at").notNull(),
    executorHandoverAt: instantColumn("executor_handover_at"),
    executionAt: instantColumn("execution_at"),
    acceptanceAt: instantColumn("acceptance_at"),
    testApprovalAt: instantColumn("test_approval_at"),
    clientHandoverAt: instantColumn("client_handover_at"),
    decisionAt: instantColumn("decision_at"),
    cancelAt: instantColumn("cancel_at"),
    sourceUrl: text("source_url"),
    sourceNumber: text("source_number"),
  },
  (table) => [
    index("ix_tasks_tenant_client").on(table.tenantId, table.clientId),
    index("ix_tasks_tenant_status").on(table.tenantId, table.status, table.statusAt),
    index("ix_tasks_tenant_project").on(table.tenantId, table.projectId),
    index("ix_tasks_tenant_rfc").on(table.tenantId, table.rfcId),
    index("ix_tasks_executor").on(table.tenantId, table.executorEmployeeId, table.statusAt),
    index("ix_tasks_responsible").on(table.tenantId, table.responsibleEmployeeId),
    enumCheck("tasks", table.status, TASK_STATUS_CODES),
    enumCheck("tasks", table.previousStatus, TASK_STATUS_CODES),
    enumCheck("tasks", table.priority, TASK_PRIORITY_CODES),
    enumCheck("tasks", table.type, TASK_TYPES),
    enumCheck("tasks", table.consultationType, TASK_CONSULTATION_TYPES),
    enumCheck("tasks", table.cancellationReason, TASK_CANCELLATION_REASONS),
  ],
);

export const taskWorkLines = pgTable(
  "task_work_lines",
  {
    ...baseColumns(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    lineNumber: integerColumn("line_number").notNull(),
    workTypeRef: text("work_type_ref").notNull(),
    quantity: countColumn("quantity").notNull(),
    minutes: minutesColumn("minutes").notNull(),
  },
  (table) => [uniqueIndex("ux_task_work_lines").on(table.tenantId, table.taskId, table.lineNumber)],
);

export const taskCallLinks = pgTable(
  "task_call_links",
  {
    ...baseColumns(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    callId: text("call_id").notNull(),
    clientEmployeeId: uuid("client_employee_id").references(() => clientEmployees.id, {
      onDelete: "set null",
    }),
    startedAt: instantColumn("started_at"),
    endedAt: instantColumn("ended_at"),
    durationMinutes: minutesColumn("duration_minutes").notNull(),
  },
  (table) => [
    uniqueIndex("ux_task_call_links").on(table.tenantId, table.taskId, table.callId),
  ],
);

export const taskExecutors = pgTable(
  "task_executors",
  {
    ...baseColumns(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    role: text("role").notNull(),
  },
  (table) => [
    uniqueIndex("ux_task_executors").on(table.tenantId, table.taskId, table.employeeId, table.role),
    index("ix_task_executors_employee").on(table.tenantId, table.employeeId),
    enumCheck("task_executors", table.role, ASSIGNMENT_ROLES),
  ],
);

export const taskAttributes = pgTable(
  "task_attributes",
  {
    ...baseColumns(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    attributeType: text("attribute_type").notNull(),
    value: jsonb("value").notNull(),
  },
  (table) => [
    uniqueIndex("ux_task_attributes").on(table.tenantId, table.taskId, table.code),
    index("ix_task_attributes_code").on(table.tenantId, table.code),
  ],
);

export const problemClasses = pgTable(
  "problem_classes",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    parentId: uuid("parent_id"),
  },
  (table) => [
    uniqueIndex("ux_problem_classes_tenant_code").on(table.tenantId, table.code),
    index("ix_problem_classes_parent").on(table.tenantId, table.parentId),
  ],
);

export const problems = pgTable(
  "problems",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    number: text("number").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    solutionDescription: text("solution_description").notNull(),
    comment: text("comment").notNull(),
    systemId: uuid("system_id")
      .notNull()
      .references(() => clientSystems.id, { onDelete: "restrict" }),
    ownerEmployeeId: uuid("owner_employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    classId: uuid("class_id")
      .notNull()
      .references(() => problemClasses.id, { onDelete: "restrict" }),
    status: text("status").notNull(),
  },
  (table) => [
    uniqueIndex("ux_problems_tenant_number").on(table.tenantId, table.number),
    index("ix_problems_tenant_client").on(table.tenantId, table.clientId),
    index("ix_problems_tenant_status").on(table.tenantId, table.status),
    index("ix_problems_class").on(table.tenantId, table.classId),
    enumCheck("problems", table.status, PROBLEM_STATUS_CODES),
  ],
);

export const problemObjectLinks = pgTable(
  "problem_object_links",
  {
    ...baseColumns(),
    problemId: uuid("problem_id")
      .notNull()
      .references(() => problems.id, { onDelete: "cascade" }),
    linkKind: text("link_kind").notNull(),
    objectKind: text("object_kind").notNull(),
    objectId: uuid("object_id").notNull(),
    linkedAt: instantColumn("linked_at").notNull(),
    linkedBy: uuid("linked_by").notNull(),
  },
  (table) => [
    uniqueIndex("ux_problem_object_links").on(table.tenantId, table.problemId, table.linkKind),
    index("ix_problem_object_links_object").on(table.tenantId, table.objectKind, table.objectId),
    enumCheck("problem_object_links", table.linkKind, PROBLEM_LINK_KINDS),
    enumCheck("problem_object_links", table.objectKind, PROBLEM_LINK_OBJECT_KINDS),
  ],
);

export const releases = pgTable(
  "releases",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    systemId: uuid("system_id")
      .notNull()
      .references(() => clientSystems.id, { onDelete: "restrict" }),
    databaseId: uuid("database_id").references(() => databases.id, { onDelete: "set null" }),
    releaseManagerEmployeeId: uuid("release_manager_employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description").notNull(),
    status: text("status").notNull(),
    statusPlannedAt: instantColumn("status_planned_at"),
    statusAnalyticsAt: instantColumn("status_analytics_at"),
    statusInWorkAt: instantColumn("status_in_work_at"),
    statusIntegrationTestingAt: instantColumn("status_integration_testing_at"),
    statusProductionAt: instantColumn("status_production_at"),
    plannedAt: instantColumn("planned_at"),
    actualAt: instantColumn("actual_at"),
    posted: booleanColumn("posted").notNull(),
    postedAt: instantColumn("posted_at"),
    sourceCode: text("source_code").notNull(),
    createdBy: uuid("created_by").notNull(),
    updatedBy: uuid("updated_by").notNull(),
  },
  (table) => [
    index("ix_releases_tenant_client").on(table.tenantId, table.clientId),
    index("ix_releases_tenant_system").on(table.tenantId, table.systemId, table.status),
    enumCheck("releases", table.status, RELEASE_STATUS_CODES),
  ],
);

export const releaseAssignments = pgTable(
  "release_assignments",
  {
    ...baseColumns(),
    basisKind: text("basis_kind").notNull(),
    basisId: uuid("basis_id").notNull(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    systemId: uuid("system_id")
      .notNull()
      .references(() => clientSystems.id, { onDelete: "restrict" }),
    releaseId: uuid("release_id")
      .notNull()
      .references(() => releases.id, { onDelete: "cascade" }),
    assignedAt: instantColumn("assigned_at").notNull(),
    assignedBy: uuid("assigned_by").notNull(),
  },
  (table) => [
    uniqueIndex("ux_release_assignments_basis").on(
      table.tenantId,
      table.basisKind,
      table.basisId,
    ),
    index("ix_release_assignments_release").on(table.tenantId, table.releaseId),
    enumCheck("release_assignments", table.basisKind, RELEASE_BASIS_KINDS),
  ],
);

export const releaseAssignmentHistory = pgTable(
  "release_assignment_history",
  {
    ...baseColumns(),
    basisKind: text("basis_kind").notNull(),
    basisId: uuid("basis_id").notNull(),
    fromReleaseId: uuid("from_release_id").references(() => releases.id, { onDelete: "set null" }),
    toReleaseId: uuid("to_release_id").references(() => releases.id, { onDelete: "set null" }),
    movedAt: instantColumn("moved_at").notNull(),
    movedBy: uuid("moved_by").notNull(),
    note: text("note"),
  },
  (table) => [
    index("ix_release_assignment_history_basis").on(
      table.tenantId,
      table.basisKind,
      table.basisId,
      table.movedAt,
    ),
    enumCheck("release_assignment_history", table.basisKind, RELEASE_BASIS_KINDS),
  ],
);

