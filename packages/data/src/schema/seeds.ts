// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Re-export the canonical enum and code lists that the schema seeds without duplicating a single literal.
// SCOPE: 38-enum/174-value reference catalogue plus the application code sets used by CHECK constraints and lookup tables.
// DEPENDS: M-014 reference data, M-011 workforce, M-013 contracts, M-012 infrastructure, M-022 tasks,
//          M-023 collaboration, M-024 problems, M-025 releases, M-026..M-028 time/attendance/leave,
//          M-031 billing, M-032 payroll, M-040 notifications, M-044 files (read-only constants).
// LINKS: docs/modules/M-060.xml; docs/verification/V-M-060.xml
// END_MODULE_CONTRACT

import {
  CUSTOM_PROPERTY_TYPES,
  STATUS_DICTIONARY_ENUM_NAMES,
  createEnumCatalog,
} from "../../../domain/src/reference-data/index";
import { EMPLOYMENT_STATUSES } from "../../../domain/src/workforce/index";
import { CLIENT_IDENTITY_ROLES, INTERNAL_IDENTITY_ROLES, PROJECT_SCOPES } from "../../../domain/src/identity/index";
import { CONTRACT_TYPES } from "../../../domain/src/contracts/index";
import {
  INFRASTRUCTURE_ENTITY_KINDS,
  INFRASTRUCTURE_ENUM_VALUES,
} from "../../../domain/src/infrastructure/index";
import {
  TASK_CANCELLATION_REASONS,
  TASK_CONSULTATION_TYPES,
  TASK_TYPES,
} from "../../../domain/src/tasks/index";
import {
  COMMENT_SUBJECT_KINDS,
  COMMENT_VISIBILITIES,
  READ_RECEIPT_ENTITY_KINDS,
  READER_ROLES,
  REMINDER_MODES,
  REMINDER_STATUSES,
} from "../../../domain/src/collaboration/index";
import {
  PROBLEM_LINK_KINDS,
  PROBLEM_LINK_OBJECT_KINDS,
} from "../../../domain/src/problems/index";
import { TASK_PLACEMENT_STATUSES } from "../../../domain/src/releases/index";
import {
  PRESENCE_EVENT_TYPES,
  PRODUCTION_DAY_TYPES,
  SCHEDULE_PRESENCE_TYPES,
} from "../../../domain/src/attendance/index";
import { LEAVE_KINDS, LEAVE_REQUEST_STATUSES } from "../../../domain/src/leave/index";
import {
  TIMESHEET_LINE_GROUPS,
  TIMESHEET_STATUSES,
  TIMESHEET_TYPES,
} from "../../../domain/src/billing/index";
import { PARTICIPATION_TYPES, PAYSLIP_STATUSES } from "../../../domain/src/payroll/index";
import {
  ATTACHED_FILE_TYPES,
  ATTACHMENT_OWNER_KINDS,
  FILE_STORAGE_METHODS,
} from "../../../domain/src/files/index";
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_KINDS,
  NOTIFICATION_MESSAGE_STATES,
} from "../../../domain/src/notifications/index";

/** Global reference-data tenant row; canonical catalogues are shared by every tenant. */
export const GLOBAL_REFERENCE_TENANT_ID = "00000000-0000-0000-0000-000000000000";

export interface EnumValueSeed {
  readonly code: string;
  readonly label: string;
  readonly sourceUuid: string;
  readonly ordinal: number;
}

export interface EnumSeed {
  readonly name: string;
  readonly label: string;
  readonly sourceUuid: string;
  readonly ordinal: number;
  readonly values: readonly EnumValueSeed[];
}

const catalogue = createEnumCatalog();

/** Frozen 38-enum canonical catalogue derived from the M-014 source, not re-declared here. */
export const CANONICAL_ENUM_SEEDS: readonly EnumSeed[] = Object.freeze(
  catalogue.list().map((definition) =>
    Object.freeze({
      name: definition.name,
      label: definition.label,
      sourceUuid: definition.sourceUuid,
      ordinal: definition.ordinal,
      values: Object.freeze(
        definition.values.map((value) =>
          Object.freeze({
            code: value.name,
            label: value.label,
            sourceUuid: value.sourceUuid,
            ordinal: value.ordinal,
          })),
      ),
    })),
);

export function enumCodes(enumName: string): readonly string[] {
  const definition = catalogue.get(enumName);
  return Object.freeze(definition.values.map((value) => value.name));
}

export const TASK_STATUS_CODES = enumCodes(STATUS_DICTIONARY_ENUM_NAMES.task);
export const RFC_STATUS_CODES = enumCodes(STATUS_DICTIONARY_ENUM_NAMES.rfc);
export const PROJECT_STATUS_CODES = enumCodes(STATUS_DICTIONARY_ENUM_NAMES.project);
export const RELEASE_STATUS_CODES = enumCodes(STATUS_DICTIONARY_ENUM_NAMES.release);
export const PAYSLIP_STATUS_CODES = enumCodes("СтатусыРасчетовСотр");
export const TASK_PRIORITY_CODES = enumCodes("ПриоритетыЗадач");
export const PROBLEM_STATUS_CODES = enumCodes("СтатусыПроблемы");
export const SCHEDULE_PRESENCE_ENUM_CODES = enumCodes("ТипыПребывания");
export const ATTENDANCE_PRESENCE_ENUM_CODES = enumCodes("ВидыЯвокНаРабочемМесте");
export const PRODUCTION_DAY_ENUM_CODES = enumCodes("ВидыДнейПроизводственногоКалендаря");
export const LEAVE_STATUS_ENUM_CODES = enumCodes("СтатусыЗаявленияНаОтпуск");
export const LEAVE_KIND_ENUM_CODES = enumCodes("ВидыОтпусков");

export interface CodeSetSeed {
  readonly codeSet: string;
  readonly description: string;
  readonly values: readonly string[];
}

/** Application code sets used by lookup tables and by the generated CHECK constraints. */
export const CANONICAL_CODE_SETS: readonly CodeSetSeed[] = Object.freeze([
  { codeSet: "identity.role", description: "Internal and client identity roles", values: Object.freeze([...INTERNAL_IDENTITY_ROLES, ...CLIENT_IDENTITY_ROLES]) },
  { codeSet: "project.scope", description: "M-003 project assignment scope", values: PROJECT_SCOPES },
  { codeSet: "employment.status", description: "M-011 employment status", values: EMPLOYMENT_STATUSES },
  { codeSet: "contract.type", description: "M-013 contract type", values: CONTRACT_TYPES },
  { codeSet: "infrastructure.entity-kind", description: "M-012 infrastructure aggregate kinds", values: INFRASTRUCTURE_ENTITY_KINDS },
  { codeSet: "infrastructure.server-owner", description: "M-012 server owner kind", values: INFRASTRUCTURE_ENUM_VALUES.serverOwner },
  { codeSet: "infrastructure.server-right", description: "M-012 server right", values: INFRASTRUCTURE_ENUM_VALUES.serverRight },
  { codeSet: "infrastructure.log-retention", description: "M-012 registration-log retention", values: INFRASTRUCTURE_ENUM_VALUES.logRetention },
  { codeSet: "infrastructure.smtp-authentication", description: "M-012 SMTP authentication mode", values: INFRASTRUCTURE_ENUM_VALUES.smtpAuthentication },
  { codeSet: "task.type", description: "M-022 task type", values: TASK_TYPES },
  { codeSet: "task.consultation-type", description: "M-022 consultation type", values: TASK_CONSULTATION_TYPES },
  { codeSet: "task.cancellation-reason", description: "M-022 cancellation reason", values: TASK_CANCELLATION_REASONS },
  { codeSet: "task.placement-status", description: "M-025 task placement status", values: TASK_PLACEMENT_STATUSES },
  { codeSet: "collaboration.comment-subject-kind", description: "M-023 comment subject kind", values: COMMENT_SUBJECT_KINDS },
  { codeSet: "collaboration.comment-visibility", description: "M-023 comment visibility", values: COMMENT_VISIBILITIES },
  { codeSet: "collaboration.reminder-status", description: "M-023 reminder status", values: REMINDER_STATUSES },
  { codeSet: "collaboration.reminder-mode", description: "M-023 reminder mode", values: REMINDER_MODES },
  { codeSet: "collaboration.read-receipt-entity", description: "M-023 read-receipt entity kind", values: READ_RECEIPT_ENTITY_KINDS },
  { codeSet: "collaboration.reader-role", description: "M-023 reader role", values: READER_ROLES },
  { codeSet: "problem.link-kind", description: "M-024 source/solution link kind", values: PROBLEM_LINK_KINDS },
  { codeSet: "problem.link-object-kind", description: "M-024 link target kind", values: PROBLEM_LINK_OBJECT_KINDS },
  { codeSet: "attendance.schedule-presence", description: "M-027 schedule presence type", values: SCHEDULE_PRESENCE_TYPES },
  { codeSet: "attendance.presence-event", description: "M-027 presence event type", values: PRESENCE_EVENT_TYPES },
  { codeSet: "attendance.production-day", description: "M-027 production calendar day type", values: PRODUCTION_DAY_TYPES },
  { codeSet: "leave.kind", description: "M-028 leave kind", values: LEAVE_KINDS },
  { codeSet: "leave.request-status", description: "M-028 leave request status", values: LEAVE_REQUEST_STATUSES },
  { codeSet: "billing.timesheet-type", description: "M-031 LUVr type", values: TIMESHEET_TYPES },
  { codeSet: "billing.timesheet-status", description: "M-031 LUVr status", values: TIMESHEET_STATUSES },
  { codeSet: "billing.timesheet-line-group", description: "M-031 LUVr line group", values: TIMESHEET_LINE_GROUPS },
  { codeSet: "payroll.payslip-status", description: "M-032 payslip status", values: PAYSLIP_STATUSES },
  { codeSet: "payroll.participation-type", description: "M-032 participation type", values: PARTICIPATION_TYPES },
  { codeSet: "notification.kind", description: "M-040 notification kind", values: NOTIFICATION_KINDS },
  { codeSet: "notification.channel", description: "M-040 notification channel", values: NOTIFICATION_CHANNELS },
  { codeSet: "notification.state", description: "M-040 notification message state", values: NOTIFICATION_MESSAGE_STATES },
  { codeSet: "file.storage-method", description: "M-044 file storage method", values: FILE_STORAGE_METHODS },
  { codeSet: "file.attached-type", description: "M-044 attached file type", values: ATTACHED_FILE_TYPES },
  { codeSet: "file.owner-kind", description: "M-044 attachment owner kind", values: ATTACHMENT_OWNER_KINDS },
  { codeSet: "custom-property.type", description: "M-014 custom property type", values: CUSTOM_PROPERTY_TYPES },
] as const satisfies readonly CodeSetSeed[]);

export function codeSetValues(codeSet: string): readonly string[] {
  const found = CANONICAL_CODE_SETS.find((entry) => entry.codeSet === codeSet);
  if (found === undefined) {
    throw new Error(`Unknown canonical code set: ${codeSet}`);
  }
  return found.values;
}

export const CANONICAL_ENUM_COUNTS = Object.freeze({
  enums: CANONICAL_ENUM_SEEDS.length,
  values: CANONICAL_ENUM_SEEDS.reduce((total, entry) => total + entry.values.length, 0),
});

export { TASK_CANCELLATION_REASONS, TASK_CONSULTATION_TYPES, TASK_TYPES };
export { PROJECT_SCOPES };
