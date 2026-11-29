// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Group the typed Drizzle tables by bounded context and define the dependency-ordered migration groups.
// SCOPE: Declarative table inventory only; no SQL is emitted here.
// DEPENDS: tables/*.
// LINKS: docs/modules/M-060.xml
// END_MODULE_CONTRACT

import type { PgTable } from "drizzle-orm/pg-core";
import {
  auditEntries,
  databaseMigrations,
  historyEntries,
  idempotencyKeys,
  jobDefinitions,
  jobRuns,
  notifications,
  outboxMessages,
  reportSettings,
  tenants,
} from "./tables/platform";
import {
  identityGrants,
  identityRoles,
  identitySessions,
  identityUserRoles,
  identityUsers,
} from "./tables/identity";
import { clientEmployees, contacts, counterparties, organizationContactInformation, organizations } from "./tables/clients";
import {
  departments,
  employeeDepartments,
  employeeNotificationPreferences,
  employees,
  positions,
} from "./tables/workforce";
import {
  clientSystems,
  cloudAccounts,
  databases,
  mailboxes,
  serverAccounts,
  servers,
  services,
  systemTeamMembers,
} from "./tables/infrastructure";
import { clientHourRates, cloudPrices, contracts, employeeRates, partnerRates } from "./tables/contracts";
import {
  canonicalCodes,
  canonicalEnums,
  canonicalEnumValues,
  customPropertyDefinitions,
  customPropertyValues,
  dictionaries,
  dictionaryNodes,
  predefinedValues,
} from "./tables/reference";
import {
  problemClasses,
  problemObjectLinks,
  problems,
  projectExecutors,
  projectSystems,
  projectUserAssignments,
  projects,
  releaseAssignmentHistory,
  releaseAssignments,
  releases,
  rfcExecutors,
  rfcPaymentRegistrations,
  rfcWorkLines,
  rfcs,
  taskAttributes,
  taskCallLinks,
  taskExecutors,
  taskWorkLines,
  tasks,
} from "./tables/delivery";
import { comments, notes, readReceipts, reminders } from "./tables/collaboration";
import {
  attendanceHistoryEntries,
  dailyAttendance,
  dailyReportLines,
  dailyWorkReports,
  dailyWorkTime,
  presenceEvents,
  productionCalendarDays,
  workEntries,
  workScheduleDays,
  workSchedules,
  workloadSnapshots,
} from "./tables/time";
import { leaveMovements, leaveNotifications, leaveRequests } from "./tables/leave";
import {
  billingRateSnapshots,
  ledgerAggregates,
  ledgerMovements,
  ledgerRegisters,
  payslipLines,
  payslips,
  timesheetCloudLines,
  timesheetLines,
  timesheets,
} from "./tables/finance";
import {
  fileExtractedImages,
  fileRevisions,
  files,
  searchDocuments,
} from "./tables/files";

export const platformContext = {
  tenants,
  databaseMigrations,
  outboxMessages,
  idempotencyKeys,
  auditEntries,
  historyEntries,
  jobDefinitions,
  jobRuns,
  notifications,
  reportSettings,
} as const;

export const referenceDataContext = {
  canonicalEnums,
  canonicalEnumValues,
  canonicalCodes,
  dictionaries,
  dictionaryNodes,
  predefinedValues,
  customPropertyDefinitions,
  customPropertyValues,
} as const;

export const identityContext = {
  identityRoles,
  identityUsers,
  identityUserRoles,
  identityGrants,
  identitySessions,
} as const;

export const workforceContext = {
  departments,
  positions,
  employees,
  employeeDepartments,
  employeeNotificationPreferences,
} as const;

export const clientsContext = {
  counterparties,
  organizations,
  organizationContactInformation,
  contacts,
  clientEmployees,
} as const;

export const infrastructureContext = {
  servers,
  clientSystems,
  systemTeamMembers,
  databases,
  serverAccounts,
  services,
  cloudAccounts,
  mailboxes,
} as const;

export const contractsContext = {
  contracts,
  clientHourRates,
  employeeRates,
  partnerRates,
  cloudPrices,
} as const;

export const deliveryContext = {
  projects,
  projectExecutors,
  projectSystems,
  projectUserAssignments,
  rfcs,
  rfcWorkLines,
  rfcExecutors,
  rfcPaymentRegistrations,
  tasks,
  taskWorkLines,
  taskCallLinks,
  taskExecutors,
  taskAttributes,
  problemClasses,
  problems,
  problemObjectLinks,
  releases,
  releaseAssignments,
  releaseAssignmentHistory,
} as const;

export const collaborationContext = {
  comments,
  notes,
  reminders,
  readReceipts,
} as const;

export const timeContext = {
  workEntries,
  dailyWorkReports,
  dailyReportLines,
  workSchedules,
  workScheduleDays,
  dailyWorkTime,
  dailyAttendance,
  presenceEvents,
  productionCalendarDays,
  workloadSnapshots,
  attendanceHistoryEntries,
  leaveRequests,
  leaveMovements,
  leaveNotifications,
} as const;

export const financeContext = {
  timesheets,
  timesheetLines,
  timesheetCloudLines,
  billingRateSnapshots,
  ledgerRegisters,
  ledgerMovements,
  ledgerAggregates,
  payslips,
  payslipLines,
} as const;

export const filesContext = {
  files,
  fileRevisions,
  fileExtractedImages,
  searchDocuments,
} as const;

export const SCHEMA_CONTEXTS = {
  platform: platformContext,
  referenceData: referenceDataContext,
  identity: identityContext,
  workforce: workforceContext,
  clients: clientsContext,
  infrastructure: infrastructureContext,
  contracts: contractsContext,
  delivery: deliveryContext,
  collaboration: collaborationContext,
  time: timeContext,
  finance: financeContext,
  files: filesContext,
} as const;

export type SchemaContextName = keyof typeof SCHEMA_CONTEXTS;

/** Tables owned by the M-002 foundation; they keep its text-id shape and are exempt from M-060 conventions. */
export const FOUNDATION_MANAGED_TABLES: readonly PgTable[] = Object.freeze([
  databaseMigrations,
  outboxMessages,
]);

export interface MigrationGroup {
  readonly id: string;
  readonly context: SchemaContextName;
  readonly tables: readonly PgTable[];
}

/** Dependency-ordered forward migration groups; every FK target precedes its referencing group. */
export const MIGRATION_GROUPS: readonly MigrationGroup[] = Object.freeze([
  { id: "001_foundation", context: "platform", tables: Object.freeze([tenants]) },
  {
    id: "002_reference_data",
    context: "referenceData",
    tables: Object.freeze([
      canonicalEnums,
      canonicalEnumValues,
      canonicalCodes,
      dictionaries,
      dictionaryNodes,
      predefinedValues,
      customPropertyDefinitions,
      customPropertyValues,
    ]),
  },
  {
    id: "003_identity",
    context: "identity",
    tables: Object.freeze([
      identityRoles,
      identityUsers,
      identityUserRoles,
      identityGrants,
      identitySessions,
    ]),
  },
  {
    id: "004_workforce",
    context: "workforce",
    tables: Object.freeze([
      departments,
      positions,
      employees,
      employeeDepartments,
      employeeNotificationPreferences,
    ]),
  },
  {
    id: "005_clients",
    context: "clients",
    tables: Object.freeze([
      counterparties,
      organizations,
      organizationContactInformation,
      contacts,
      clientEmployees,
    ]),
  },
  {
    id: "006_platform",
    context: "platform",
    tables: Object.freeze([
      idempotencyKeys,
      auditEntries,
      jobDefinitions,
      jobRuns,
      notifications,
      reportSettings,
      historyEntries,
    ]),
  },
  {
    id: "007_infrastructure",
    context: "infrastructure",
    tables: Object.freeze([
      servers,
      clientSystems,
      systemTeamMembers,
      databases,
      serverAccounts,
      services,
      cloudAccounts,
      mailboxes,
    ]),
  },
  {
    id: "008_contracts",
    context: "contracts",
    tables: Object.freeze([contracts, clientHourRates, employeeRates, partnerRates, cloudPrices]),
  },
  {
    id: "009_delivery",
    context: "delivery",
    tables: Object.freeze([
      projects,
      projectExecutors,
      projectSystems,
      projectUserAssignments,
      rfcs,
      rfcWorkLines,
      rfcExecutors,
      rfcPaymentRegistrations,
      tasks,
      taskWorkLines,
      taskCallLinks,
      taskExecutors,
      taskAttributes,
      problemClasses,
      problems,
      problemObjectLinks,
      releases,
      releaseAssignments,
      releaseAssignmentHistory,
    ]),
  },
  {
    id: "010_collaboration",
    context: "collaboration",
    tables: Object.freeze([comments, notes, reminders, readReceipts]),
  },
  {
    id: "011_time",
    context: "time",
    tables: Object.freeze([
      workEntries,
      dailyWorkReports,
      dailyReportLines,
      workSchedules,
      workScheduleDays,
      dailyWorkTime,
      dailyAttendance,
      presenceEvents,
      productionCalendarDays,
      leaveRequests,
      leaveMovements,
    ]),
  },
  {
    id: "012_finance",
    context: "finance",
    tables: Object.freeze([
      timesheets,
      timesheetLines,
      timesheetCloudLines,
      billingRateSnapshots,
      ledgerRegisters,
      ledgerMovements,
      ledgerAggregates,
      payslips,
      payslipLines,
    ]),
  },
  {
    id: "013_files",
    context: "files",
    tables: Object.freeze([files, fileRevisions, fileExtractedImages, searchDocuments]),
  },
]);

export function listContextTables(): readonly { context: SchemaContextName; tables: readonly PgTable[] }[] {
  return Object.freeze(
    (Object.keys(SCHEMA_CONTEXTS) as SchemaContextName[]).map((context) =>
      Object.freeze({
        context,
        tables: Object.freeze(Object.values(SCHEMA_CONTEXTS[context]) as PgTable[]),
      })),
  );
}

/**
 * Forward table groups that must be rendered after the frozen 001-016 prefix.
 * They exist so M-075 can add the deferred persistence tables additively: the earlier migrations
 * keep their exact SQL and checksums, and the new tables (plus their own RLS policies) land in
 * migration 017. The registry, metadata and convention validator see them through listTableGroups().
 */
export const LATE_TABLE_GROUPS: readonly MigrationGroup[] = Object.freeze([
  {
    id: "017_persistence_gaps",
    context: "time",
    tables: Object.freeze([workloadSnapshots, attendanceHistoryEntries, leaveNotifications]),
  },
]);

/** Every table-bearing migration group in dependency order, including the late M-075 group. */
export function listTableGroups(): readonly MigrationGroup[] {
  return Object.freeze([...MIGRATION_GROUPS, ...LATE_TABLE_GROUPS]);
}
