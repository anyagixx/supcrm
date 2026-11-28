// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage runtime settings, feature flags, business calendars and immutable audited operational events.
// SCOPE: Administrator-only configuration mutations, optimistic versioning, SUP metadata-name mapping, UTC/business-time facades, append-only audit and deterministic persistence fakes.
// DEPENDS: M-002 Clock; M-005 opaque secret-reference convention; no global repositories, credentials or configuration values.
// LINKS: docs/modules/M-004.xml; docs/verification/V-M-004.xml; docs/modules/M-002.xml; docs/modules/M-005.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createConfigurationAudit -> injected settings/audit repositories, M-002 Clock, safe logger and business clock
// SettingsService -> validated reads and administrator-only optimistic setting updates
// FeatureFlagService -> validated reads and administrator-only optimistic feature-flag updates
// AuditSink -> append-only, correlation-bound, redacted audit evidence; update/delete always fail closed
// BusinessClock -> canonical UTC instants plus IANA business-calendar projections and UTC-only date arithmetic
// SUP_SETTING_DEFINITIONS/SUP_FEATURE_FLAG_DEFINITIONS -> static value-free SUP 2.05 Constant/FunctionalOption metadata-name/kind/type maps
// InMemorySettingsRepository/InMemoryAuditRepository -> deterministic transaction-aware test adapters for future PostgreSQL ports
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add typed settings and feature-flag services with administrator-only mutations and bigint optimistic versions.
// - Map the canonical SUP 2.05 inventory of 25 Constants and 7 FunctionalOptions by exact Russian metadata name, kind and source type without source values or invented aliases.
// - Record authenticated actor, action, entity, correlation ID, safe before/after metadata and typed outcomes.
// - Enforce tenant scope and append/query permissions on audit evidence; internal writes may bypass only with trusted server evidence.
// - Persist conflict evidence separately after rollback so transactional state and audit cannot commit independently for failed writes.
// - Enforce append-only audit and recursively redact English/Russian credentials, payroll, tax IDs, comments and raw payloads.
// - Reject unsupported metadata kinds and validate file-storage enum references against both canonical SUP enum values.
// - Preserve canonical UTC timestamps while exposing a validated IANA business timezone and UTC-only calendar arithmetic.
// - Emit fixed structured markers without identifiers, values, payloads or raw errors.
// - Provide deterministic in-memory repositories and PostgreSQL-ready persistence ports.
// END_CHANGE_SUMMARY

import type { Clock } from "../../../data/src/foundation/index";

export const CONFIGURATION_AUDIT_LOG_MARKERS = Object.freeze({
  updateSetting: "[ConfigurationAudit][SettingsService][BLOCK_UPDATE_SETTING]",
  updateFeatureFlag:
    "[ConfigurationAudit][FeatureFlagService][BLOCK_UPDATE_FEATURE_FLAG]",
  appendEvent: "[ConfigurationAudit][AuditSink][BLOCK_APPEND_EVENT]",
  validateMetadata:
    "[ConfigurationAudit][AuditSink][BLOCK_VALIDATE_METADATA]",
  redactMetadata:
    "[ConfigurationAudit][AuditSink][BLOCK_REDACT_METADATA]",
  businessCalendar:
    "[ConfigurationAudit][BusinessClock][BLOCK_BUSINESS_CALENDAR]",
});

export type ConfigurationAuditErrorCode =
  | "CONFIGURATIONAUDIT_INVALID_INPUT"
  | "CONFIGURATIONAUDIT_POLICY_VIOLATION"
  | "VERSION_CONFLICT";

export type ConfigurationPermission = "configuration.read" | "configuration.write" | "audit.read" | "audit.write";

export class ConfigurationAuditError extends Error {
  readonly code: ConfigurationAuditErrorCode;
  readonly field: string | undefined;

  constructor(
    code: ConfigurationAuditErrorCode,
    message: string,
    field?: string,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = field;
  }
}

export class InvalidConfigurationInputError extends ConfigurationAuditError {
  constructor(field: string, requirement: string) {
    super(
      "CONFIGURATIONAUDIT_INVALID_INPUT",
      `${field} ${requirement}`,
      field,
    );
  }
}

export class ConfigurationPolicyViolationError extends ConfigurationAuditError {
  constructor(field: string, requirement: string) {
    super(
      "CONFIGURATIONAUDIT_POLICY_VIOLATION",
      `${field} ${requirement}`,
      field,
    );
  }
}

export class ConfigurationVersionConflictError extends ConfigurationAuditError {
  readonly tenantId: string;
  readonly entityType: "setting" | "feature_flag";
  readonly entityId: string;
  readonly expectedVersion: bigint;

  constructor(
    tenantId: string,
    entityType: "setting" | "feature_flag",
    entityId: string,
    expectedVersion: bigint,
  ) {
    super(
      "VERSION_CONFLICT",
      "The configuration row changed or no longer exists for the expected version.",
      "expectedVersion",
    );
    this.tenantId = tenantId;
    this.entityType = entityType;
    this.entityId = entityId;
    this.expectedVersion = expectedVersion;
  }
}

export class ConfigurationScopeViolationError extends ConfigurationAuditError {
  readonly scope: "tenant" | "permission" | "query";

  constructor(scope: "tenant" | "permission" | "query", requirement: string) {
    super("CONFIGURATIONAUDIT_POLICY_VIOLATION", requirement, scope);
    this.scope = scope;
  }
}

export class AuditMutationForbiddenError extends ConfigurationAuditError {
  readonly operation: "update" | "delete";

  constructor(operation: "update" | "delete") {
    super(
      "CONFIGURATIONAUDIT_POLICY_VIOLATION",
      `Audit records are append-only; ${operation} is forbidden.`,
      "audit",
    );
    this.operation = operation;
  }
}

export interface ConfigurationLogger {
  readonly info: (message: string) => void;
  readonly warn?: (message: string) => void;
  readonly error?: (message: string) => void;
}

export type ActorType = "user" | "service" | "system";

export interface ConfigurationContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly actorType: ActorType;
  readonly roles: readonly string[];
  readonly permissions?: readonly ConfigurationPermission[];
  readonly correlationId: string;
}

export type SettingValue = string | number | boolean;

export type FileStorageEnumRef =
  | "EnumRef.СпособыХраненияФайлов.НаДиске"
  | "EnumRef.СпособыХраненияФайлов.ВБазе";

export const FILE_STORAGE_ENUM_REFERENCES: readonly FileStorageEnumRef[] = Object.freeze([
  "EnumRef.СпособыХраненияФайлов.НаДиске",
  "EnumRef.СпособыХраненияФайлов.ВБазе",
]);

export type SettingValueType =
  | "string"
  | "boolean"
  | "integer"
  | "number"
  | "secretRef";
export type SettingValueFormat = "text" | "date" | "enum-ref" | "secret-ref";

export type SupConstantValueType =
  | "xs:string"
  | "xs:boolean"
  | "xs:decimal"
  | "xs:dateTime"
  | "v8:ValueStorage"
  | "cfg:EnumRef.СпособыХраненияФайлов";

export interface SupStringQualifiers {
  readonly length: number;
  readonly allowedLength: "Variable";
}

export interface SupNumberQualifiers {
  readonly digits: number;
  readonly fractionDigits: number;
  readonly allowedSign: "Nonnegative";
}

export interface SupDateQualifiers {
  readonly dateFractions: "Date";
}

export interface SupMetadataReference {
  readonly metadataType: "Constant";
  readonly metadataName: string;
}

export interface SupSettingDefinition {
  readonly metadataType: "Constant";
  readonly metadataName: string;
  readonly valueType: SupConstantValueType;
  readonly runtimeValueType: SettingValueType;
  readonly valueFormat: SettingValueFormat;
  readonly stringQualifiers?: SupStringQualifiers;
  readonly numberQualifiers?: SupNumberQualifiers;
  readonly dateQualifiers?: SupDateQualifiers;
}

const SUP_STRING_QUALIFIERS: SupStringQualifiers = Object.freeze({
  length: 0,
  allowedLength: "Variable",
});

// SUP v8:ValueStorage constants are represented at runtime only by opaque
// M-005 references. Their serialized source values are never imported.
export const SUP_SETTING_DEFINITIONS = Object.freeze({
  "АдресатыПолученияОтчетаПоЖурналуРегистрации": Object.freeze({
    metadataType: "Constant",
    metadataName: "АдресатыПолученияОтчетаПоЖурналуРегистрации",
    valueType: "xs:string",
    runtimeValueType: "string",
    valueFormat: "text",
    stringQualifiers: SUP_STRING_QUALIFIERS,
  }),
  "ДобавлятьРуководителямДоступПодчиненных": Object.freeze({
    metadataType: "Constant",
    metadataName: "ДобавлятьРуководителямДоступПодчиненных",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "ЗаголовокСистемы": Object.freeze({
    metadataType: "Constant",
    metadataName: "ЗаголовокСистемы",
    valueType: "xs:string",
    runtimeValueType: "string",
    valueFormat: "text",
    stringQualifiers: SUP_STRING_QUALIFIERS,
  }),
  "ИспользоватьВнешнихПользователей": Object.freeze({
    metadataType: "Constant",
    metadataName: "ИспользоватьВнешнихПользователей",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "ИспользоватьГруппыПользователей": Object.freeze({
    metadataType: "Constant",
    metadataName: "ИспользоватьГруппыПользователей",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "ИспользоватьДополнительныеРеквизитыИСведения": Object.freeze({
    metadataType: "Constant",
    metadataName: "ИспользоватьДополнительныеРеквизитыИСведения",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "ИспользоватьЗаметки": Object.freeze({
    metadataType: "Constant",
    metadataName: "ИспользоватьЗаметки",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "ИспользоватьНапоминанияПользователя": Object.freeze({
    metadataType: "Constant",
    metadataName: "ИспользоватьНапоминанияПользователя",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "ИспользоватьПолнотекстовыйПоиск": Object.freeze({
    metadataType: "Constant",
    metadataName: "ИспользоватьПолнотекстовыйПоиск",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "НастройкиВыполненияРегламентныхЗаданий": Object.freeze({
    metadataType: "Constant",
    metadataName: "НастройкиВыполненияРегламентныхЗаданий",
    valueType: "v8:ValueStorage",
    runtimeValueType: "secretRef",
    valueFormat: "secret-ref",
  }),
  "ОграничиватьДоступНаУровнеЗаписей": Object.freeze({
    metadataType: "Constant",
    metadataName: "ОграничиватьДоступНаУровнеЗаписей",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "ПараметрыАдминистрированияИБ": Object.freeze({
    metadataType: "Constant",
    metadataName: "ПараметрыАдминистрированияИБ",
    valueType: "v8:ValueStorage",
    runtimeValueType: "secretRef",
    valueFormat: "secret-ref",
  }),
  "ОтпускныеДни": Object.freeze({
    metadataType: "Constant",
    metadataName: "ОтпускныеДни",
    valueType: "xs:decimal",
    runtimeValueType: "integer",
    valueFormat: "text",
    numberQualifiers: Object.freeze({
      digits: 10,
      fractionDigits: 0,
      allowedSign: "Nonnegative",
    }),
  }),
  "СпособХраненияФайлов": Object.freeze({
    metadataType: "Constant",
    metadataName: "СпособХраненияФайлов",
    valueType: "cfg:EnumRef.СпособыХраненияФайлов",
    runtimeValueType: "string",
    valueFormat: "enum-ref",
  }),
  "КаталогХраненияФайлов": Object.freeze({
    metadataType: "Constant",
    metadataName: "КаталогХраненияФайлов",
    valueType: "xs:string",
    runtimeValueType: "string",
    valueFormat: "text",
    stringQualifiers: SUP_STRING_QUALIFIERS,
  }),
  "РассылкаОНезаполненномГрафикеСотрудникам": Object.freeze({
    metadataType: "Constant",
    metadataName: "РассылкаОНезаполненномГрафикеСотрудникам",
    valueType: "xs:boolean",
    runtimeValueType: "boolean",
    valueFormat: "text",
  }),
  "СтавкаСтажера": Object.freeze({
    metadataType: "Constant",
    metadataName: "СтавкаСтажера",
    valueType: "xs:decimal",
    runtimeValueType: "number",
    valueFormat: "text",
    numberQualifiers: Object.freeze({
      digits: 12,
      fractionDigits: 2,
      allowedSign: "Nonnegative",
    }),
  }),
  "ДатаПереходаОписанияДляРелизаВРФС": Object.freeze({
    metadataType: "Constant",
    metadataName: "ДатаПереходаОписанияДляРелизаВРФС",
    valueType: "xs:dateTime",
    runtimeValueType: "string",
    valueFormat: "date",
    dateQualifiers: Object.freeze({ dateFractions: "Date" }),
  }),
  "КоэфицентБонуса1": Object.freeze({
    metadataType: "Constant",
    metadataName: "КоэфицентБонуса1",
    valueType: "xs:decimal",
    runtimeValueType: "number",
    valueFormat: "text",
    numberQualifiers: Object.freeze({
      digits: 5,
      fractionDigits: 3,
      allowedSign: "Nonnegative",
    }),
  }),
  "КоэфицентБонуса2": Object.freeze({
    metadataType: "Constant",
    metadataName: "КоэфицентБонуса2",
    valueType: "xs:decimal",
    runtimeValueType: "number",
    valueFormat: "text",
    numberQualifiers: Object.freeze({
      digits: 5,
      fractionDigits: 3,
      allowedSign: "Nonnegative",
    }),
  }),
  "КоэфицентБонуса3": Object.freeze({
    metadataType: "Constant",
    metadataName: "КоэфицентБонуса3",
    valueType: "xs:decimal",
    runtimeValueType: "number",
    valueFormat: "text",
    numberQualifiers: Object.freeze({
      digits: 5,
      fractionDigits: 3,
      allowedSign: "Nonnegative",
    }),
  }),
  "ГраницаБонусовНижняя": Object.freeze({
    metadataType: "Constant",
    metadataName: "ГраницаБонусовНижняя",
    valueType: "xs:decimal",
    runtimeValueType: "integer",
    valueFormat: "text",
    numberQualifiers: Object.freeze({
      digits: 3,
      fractionDigits: 0,
      allowedSign: "Nonnegative",
    }),
  }),
  "ГраницаБонусовВерхняя": Object.freeze({
    metadataType: "Constant",
    metadataName: "ГраницаБонусовВерхняя",
    valueType: "xs:decimal",
    runtimeValueType: "integer",
    valueFormat: "text",
    numberQualifiers: Object.freeze({
      digits: 3,
      fractionDigits: 0,
      allowedSign: "Nonnegative",
    }),
  }),
  "ПолучателиУведомленияОтпускОтозван": Object.freeze({
    metadataType: "Constant",
    metadataName: "ПолучателиУведомленияОтпускОтозван",
    valueType: "v8:ValueStorage",
    runtimeValueType: "secretRef",
    valueFormat: "secret-ref",
  }),
  "РедактируемаяСправкаЛУВР": Object.freeze({
    metadataType: "Constant",
    metadataName: "РедактируемаяСправкаЛУВР",
    valueType: "v8:ValueStorage",
    runtimeValueType: "secretRef",
    valueFormat: "secret-ref",
  }),
} satisfies Readonly<Record<string, SupSettingDefinition>>);

export type SettingKey = keyof typeof SUP_SETTING_DEFINITIONS;

export interface SupFeatureFlagDefinition {
  readonly metadataType: "FunctionalOption";
  readonly metadataName: string;
}

export const SUP_FEATURE_FLAG_DEFINITIONS = Object.freeze({
  "ИспользоватьВнешнихПользователей": Object.freeze({
    metadataType: "FunctionalOption",
    metadataName: "ИспользоватьВнешнихПользователей",
  }),
  "ИспользоватьГруппыПользователей": Object.freeze({
    metadataType: "FunctionalOption",
    metadataName: "ИспользоватьГруппыПользователей",
  }),
  "ИспользоватьДополнительныеРеквизитыИСведения": Object.freeze({
    metadataType: "FunctionalOption",
    metadataName: "ИспользоватьДополнительныеРеквизитыИСведения",
  }),
  "ИспользоватьЗаметки": Object.freeze({
    metadataType: "FunctionalOption",
    metadataName: "ИспользоватьЗаметки",
  }),
  "ИспользоватьНапоминанияПользователя": Object.freeze({
    metadataType: "FunctionalOption",
    metadataName: "ИспользоватьНапоминанияПользователя",
  }),
  "ИспользоватьПолнотекстовыйПоиск": Object.freeze({
    metadataType: "FunctionalOption",
    metadataName: "ИспользоватьПолнотекстовыйПоиск",
  }),
  "ОграничиватьДоступНаУровнеЗаписей": Object.freeze({
    metadataType: "FunctionalOption",
    metadataName: "ОграничиватьДоступНаУровнеЗаписей",
  }),
} satisfies Readonly<Record<string, SupFeatureFlagDefinition>>);

export type FeatureFlagKey = keyof typeof SUP_FEATURE_FLAG_DEFINITIONS;

export type SupMetadataType = "Constant" | "FunctionalOption";

export type SupMetadataMapping =
  | { readonly kind: "setting"; readonly key: SettingKey }
  | { readonly kind: "featureFlag"; readonly key: FeatureFlagKey };

export interface SettingRecord {
  readonly tenantId: string;
  readonly key: SettingKey;
  readonly value: SettingValue;
  readonly version: bigint;
  readonly source: SupMetadataReference;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface FeatureFlagRecord {
  readonly tenantId: string;
  readonly key: FeatureFlagKey;
  readonly enabled: boolean;
  readonly version: bigint;
  readonly source: SupFeatureFlagDefinition;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

export interface SettingUpdateInput {
  readonly tenantId: string;
  readonly key: SettingKey;
  readonly expectedVersion: bigint;
  readonly value: SettingValue;
}

export interface FeatureFlagUpdateInput {
  readonly tenantId: string;
  readonly key: FeatureFlagKey;
  readonly expectedVersion: bigint;
  readonly enabled: boolean;
}

export interface SettingReadInput {
  readonly tenantId: string;
  readonly key: SettingKey;
}

export interface FeatureFlagReadInput {
  readonly tenantId: string;
  readonly key: FeatureFlagKey;
}

export interface SettingsService {
  readonly getSetting: (
    input: SettingReadInput,
    context: ConfigurationContext,
  ) => Promise<SettingRecord>;
  readonly updateSetting: (
    input: SettingUpdateInput,
    context: ConfigurationContext,
  ) => Promise<SettingRecord>;
}

export interface FeatureFlagService {
  readonly getFeatureFlag: (
    input: FeatureFlagReadInput,
    context: ConfigurationContext,
  ) => Promise<FeatureFlagRecord>;
  readonly updateFeatureFlag: (
    input: FeatureFlagUpdateInput,
    context: ConfigurationContext,
  ) => Promise<FeatureFlagRecord>;
}

export type AuditAction =
  | "setting.update"
  | "feature_flag.update";
export type AuditEntityType = "setting" | "feature_flag";
export type AuditOutcome = "success" | "denied" | "conflict" | "failure";
export type AuditMetadata = Readonly<Record<string, unknown>>;

interface AuditEvidenceFields {
  readonly entityId: string;
  readonly before?: AuditMetadata;
  readonly after?: AuditMetadata;
  readonly outcome: AuditOutcome;
}

export type AuditEvidence =
  | (AuditEvidenceFields & {
      readonly action: "setting.update";
      readonly entityType: "setting";
    })
  | (AuditEvidenceFields & {
      readonly action: "feature_flag.update";
      readonly entityType: "feature_flag";
    });

export type AuditEventInput = AuditEvidence & {
  readonly tenantId: string;
  readonly actorId: string;
  readonly actorType: ActorType;
  readonly correlationId: string;
};

export type AuditEvent = AuditEventInput & {
  readonly id: string;
  readonly occurredAt: string;
};

export type AuditEventDraft = Omit<AuditEvent, "id">;

export interface AuditQuery {
  readonly tenantId?: string;
  readonly correlationId?: string;
  readonly entityType?: AuditEntityType;
  readonly entityId?: string;
}

/** Persistence port deliberately exposes no audit update or delete operation. */
export interface AuditRepository {
  readonly append: (event: AuditEventDraft) => Promise<AuditEvent>;
  readonly list: (query?: AuditQuery) => Promise<readonly AuditEvent[]>;
}

export interface AuditSink {
  readonly append: (
    input: AuditEvidence,
    context: ConfigurationContext,
  ) => Promise<AuditEvent>;
  readonly query: (
    query: Omit<AuditQuery, "tenantId">,
    context: ConfigurationContext,
  ) => Promise<readonly AuditEvent[]>;
  readonly update: (eventId: string) => never;
  readonly delete: (eventId: string) => never;
}

export interface SettingsStore {
  readonly getSetting: (
    tenantId: string,
    key: SettingKey,
  ) => Promise<SettingRecord | undefined>;
  readonly saveSetting: (
    record: SettingRecord,
    expectedVersion: bigint,
  ) => Promise<boolean>;
}

export interface FeatureFlagStore {
  readonly getFeatureFlag: (
    tenantId: string,
    key: FeatureFlagKey,
  ) => Promise<FeatureFlagRecord | undefined>;
  readonly saveFeatureFlag: (
    record: FeatureFlagRecord,
    expectedVersion: bigint,
  ) => Promise<boolean>;
}

export interface ConfigurationWriteUnit {
  readonly settings: SettingsStore;
  readonly featureFlags: FeatureFlagStore;
  readonly audit: AuditRepository;
}

/**
 * A PostgreSQL implementation can open one transaction here and bind both stores
 * to it. Conflict evidence is collected in memory and appended through the outer
 * audit repository after rollback; denial evidence never starts a transaction.
 * The in-memory implementation rolls its own state back on failure.
 */
export interface SettingsRepository extends SettingsStore, FeatureFlagStore {
  readonly transaction: <T>(
    auditRepository: AuditRepository,
    operation: (unit: ConfigurationWriteUnit) => Promise<T>,
  ) => Promise<T>;
}

export interface BusinessCalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly dayOfWeek: number;
}

export interface BusinessClock {
  readonly timeZone: string;
  readonly businessTimeZone: string;
  readonly now: () => string;
  readonly instant: (value: Date | string) => string;
  readonly calendarDate: (value: Date | string) => BusinessCalendarDate;
  readonly addCalendarDays: (
    date: BusinessCalendarDate,
    days: number,
  ) => BusinessCalendarDate;
  readonly isBusinessDay: (date: BusinessCalendarDate) => boolean;
  readonly addBusinessDays: (
    date: BusinessCalendarDate,
    days: number,
  ) => BusinessCalendarDate;
}

export interface CreateBusinessClockOptions {
  readonly clock: Clock;
  readonly businessTimeZone: string;
  readonly holidays?: readonly string[];
}

export interface CreateConfigurationAuditOptions {
  readonly settingsRepository: SettingsRepository;
  readonly auditRepository: AuditRepository;
  readonly clock: Clock;
  readonly logger?: ConfigurationLogger;
  readonly businessTimeZone?: string;
}

export interface ConfigurationAudit {
  readonly settingsService: SettingsService;
  readonly featureFlagService: FeatureFlagService;
  readonly auditSink: AuditSink;
  readonly businessClock: BusinessClock;
}

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-\u0400-\u04FF]{0,127}$/u;
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const SECRET_REFERENCE_PATTERN = /^secretref_[a-f0-9]{64}$/;
const CANONICAL_UTC_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ACTOR_TYPES: ReadonlySet<string> = new Set(["user", "service", "system"]);
const AUDIT_ACTIONS: ReadonlySet<string> = new Set([
  "setting.update",
  "feature_flag.update",
]);
const AUDIT_ENTITY_TYPES: ReadonlySet<string> = new Set([
  "setting",
  "feature_flag",
]);
const AUDIT_OUTCOMES: ReadonlySet<string> = new Set([
  "success",
  "denied",
  "conflict",
  "failure",
]);
const SUP_METADATA_TYPES: ReadonlySet<string> = new Set([
  "Constant",
  "FunctionalOption",
]);
const CONFIGURATION_PERMISSIONS: ReadonlySet<string> = new Set([
  "configuration.read",
  "configuration.write",
  "audit.read",
  "audit.write",
]);
const ALL_CONFIGURATION_PERMISSIONS: readonly ConfigurationPermission[] = Object.freeze([
  "configuration.read",
  "configuration.write",
  "audit.read",
  "audit.write",
]);
const FILE_STORAGE_ENUM_REFERENCE_VALUES: ReadonlySet<string> = new Set(
  FILE_STORAGE_ENUM_REFERENCES,
);
const REDACTED = "[REDACTED]";
const TRUNCATED = "[TRUNCATED]";
const MAX_METADATA_DEPTH = 6;
const MAX_METADATA_ENTRIES = 64;

const SENSITIVE_KEY_PARTS = [
  "password",
  "passwd",
  "token",
  "secret",
  "credential",
  "privatekey",
  "apikey",
  "authorization",
  "cookie",
  "taxid",
  "taxnumber",
  "taxpayer",
  "payroll",
  "salary",
  "wage",
  "earnings",
  "deduction",
  "payslip",
  "payload",
  "requestbody",
  "responsebody",
  "rawdata",
  "documentbody",
  "xml",
  "dump",
  "exception",
  "stacktrace",
  "errormessage",
  "парол",
  "токен",
  "секрет",
  "учетныеданные",
  "учётныеданные",
  "зарплат",
  "оклад",
  "ставк",
  "преми",
  "бонус",
  "внутреннийкомментарий",
  "внутренниекомментарии",
  "внутренняязаметка",
  "внутренниезаметки",
] as const;
const SENSITIVE_EXACT_KEYS: ReadonlySet<string> = new Set([
  "pwd",
  "tin",
  "inn",
  "кпп",
  "инн",
  "налог",
  "налоги",
  "raw",
  "body",
  "content",
  "error",
  "cause",
  "stack",
]);
const SENSITIVE_VALUE_PATTERNS = [
  /\bbearer\s+[A-Za-z0-9._~+/=-]+/iu,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/u,
  /\bsecretref_[a-f0-9]{16,}\b/iu,
  /\b\d{5,16}:[A-Za-z0-9_-]{30,}\b/u,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|AKIA[0-9A-Z]{16})\b/u,
  /-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/u,
  /\b(?:password|passwd|token|secret|taxid|payroll)\s*[:=]\s*\S+/iu,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s/@]+:[^\s/@]+@/iu,
  /^\s*(?:<\?xml|<[A-Za-z!][^>]*>|\{[\s\S]*\}|\[[\s\S]*\])\s*$/u,
] as const;

function failInvalid(field: string, requirement: string): never {
  throw new InvalidConfigurationInputError(field, requirement);
}

function failPolicy(field: string, requirement: string): never {
  throw new ConfigurationPolicyViolationError(field, requirement);
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function requireAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    failInvalid(field, "contains unsupported fields.");
  }
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength = 512,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.length > maxLength
  ) {
    failInvalid(
      field,
      "must be a non-empty bounded string without surrounding whitespace or control characters.",
    );
  }
  return value;
}

function requireId(value: unknown, field: string): string {
  const id = requireBoundedString(value, field, 128);
  if (!ID_PATTERN.test(id)) {
    failInvalid(field, "must be a bounded identifier using Latin/Cyrillic letters, numbers, dots, underscores, colons, or hyphens.");
  }
  return id;
}

function requireCorrelationId(
  value: unknown,
  field = "context.correlationId",
): string {
  const correlationId = requireBoundedString(value, field, 128);
  if (!CORRELATION_ID_PATTERN.test(correlationId)) {
    failInvalid(
      field,
      "must use 1-128 letters, numbers, dots, underscores, colons, or hyphens.",
    );
  }
  return correlationId;
}

function requireVersion(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 0n) {
    failInvalid("expectedVersion", "must be a non-negative bigint version.");
  }
  return value;
}

function requireDateOnly(value: string, field: string): string {
  if (!DATE_ONLY_PATTERN.test(value)) {
    failInvalid(field, "must be a canonical YYYY-MM-DD date.");
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    failInvalid(field, "must be a real calendar date.");
  }
  return value;
}

function requireClock(value: unknown): Clock {
  const clock = requireRecord(value, "clock");
  if (typeof clock.now !== "function") {
    failInvalid("clock", "must provide a now() function.");
  }
  return value as Clock;
}

function requireCanonicalUtc(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !CANONICAL_UTC_PATTERN.test(value) ||
    Number.isNaN(new Date(value).getTime()) ||
    new Date(value).toISOString() !== value
  ) {
    failInvalid(
      field,
      "must be a canonical ISO UTC timestamp ending in Z with millisecond precision.",
    );
  }
  return value;
}

function currentUtcTimestamp(clock: Clock): string {
  try {
    const value = clock.now();
    if (value instanceof Date) {
      if (!Number.isFinite(value.getTime())) {
        failInvalid("clock.now", "must return a valid Date or canonical UTC timestamp.");
      }
      return requireCanonicalUtc(value.toISOString(), "clock.now");
    }
    return requireCanonicalUtc(value, "clock.now");
  } catch (error) {
    if (error instanceof ConfigurationAuditError) {
      throw error;
    }
    failInvalid("clock.now", "must return a valid Date or canonical UTC timestamp.");
  }
}

function requireTimeZone(value: unknown): string {
  const timeZone = requireBoundedString(value, "businessTimeZone", 128);
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
  } catch {
    failInvalid("businessTimeZone", "must be a valid IANA time zone.");
  }
  return timeZone;
}

function logSafely(
  logger: ConfigurationLogger | undefined,
  level: "info" | "warn" | "error",
  marker: string,
  outcome?: AuditOutcome,
): void {
  if (logger === undefined) {
    return;
  }
  const message = outcome === undefined ? marker : `${marker} outcome=${outcome}`;
  try {
    if (level === "info") {
      logger.info(message);
    } else {
      const method = logger[level];
      if (method !== undefined) {
        method(message);
      } else {
        logger.info(message);
      }
    }
  } catch {
    // Logging cannot change domain state and injected errors are never serialized.
  }
}

function validateContext(value: unknown): AuthenticatedConfigurationContext {
  const context = requireRecord(value, "context");
  requireAllowedKeys(
    context,
    ["tenantId", "actorId", "actorType", "roles", "permissions", "correlationId"],
    "context",
  );
  const tenantId = requireId(context.tenantId, "context.tenantId");
  const actorId = requireId(context.actorId, "context.actorId");
  const actorType = requireBoundedString(context.actorType, "context.actorType", 32);
  if (!ACTOR_TYPES.has(actorType)) {
    failInvalid("context.actorType", "must be user, service, or system.");
  }
  if (!Array.isArray(context.roles)) {
    failInvalid("context.roles", "must be an array of bounded role names.");
  }
  const roles = context.roles.map((role, index) =>
    requireBoundedString(role, `context.roles[${index}]`, 64),
  );
  if (context.permissions !== undefined) {
    if (!Array.isArray(context.permissions)) {
      failInvalid("context.permissions", "must be an array of bounded permission names.");
    }
    for (const [index, permission] of context.permissions.entries()) {
      const name = requireBoundedString(permission, `context.permissions[${index}]`, 64);
      if (!CONFIGURATION_PERMISSIONS.has(name)) {
        failInvalid("context.permissions", "contains an unsupported permission.");
      }
    }
  }
  const correlationId = requireCorrelationId(context.correlationId);
  const grantedPermissions: ConfigurationPermission[] =
    context.permissions === undefined
      ? context.roles.includes("administrator")
        ? [...ALL_CONFIGURATION_PERMISSIONS]
        : context.roles.length === 0
          ? []
          : ["configuration.read"]
      : context.permissions.map((permission) => permission as ConfigurationPermission);
  const permissions: readonly ConfigurationPermission[] = Object.freeze(grantedPermissions);
  const validatedContext: AuthenticatedConfigurationContext = Object.freeze({
    tenantId,
    actorId,
    actorType: actorType as ActorType,
    roles: Object.freeze(roles),
    permissions,
    correlationId,
  });
  return validatedContext;
}

type AuthenticatedConfigurationContext = ConfigurationContext & {
  readonly permissions: readonly ConfigurationPermission[];
};

function isAdministrator(context: AuthenticatedConfigurationContext): boolean {
  return context.permissions.includes("configuration.write");
}

function requireConfigurationPermission(
  context: AuthenticatedConfigurationContext,
  permission: ConfigurationPermission,
): void {
  if (!context.permissions.includes(permission)) {
    failPolicy(
      "context.permissions",
      `requires the ${permission} permission.`,
    );
  }
}

function requireTenantScope(
  tenantId: string,
  context: AuthenticatedConfigurationContext,
): void {
  if (tenantId !== context.tenantId) {
    throw new ConfigurationScopeViolationError(
      "tenant",
      "input.tenantId must match the authenticated tenant context.",
    );
  }
}

function requireSettingKey(value: unknown): SettingKey {
  if (typeof value !== "string" || !Object.hasOwn(SUP_SETTING_DEFINITIONS, value)) {
    failInvalid("key", "must name an allowlisted SUP setting.");
  }
  return value as SettingKey;
}

function requireFeatureFlagKey(value: unknown): FeatureFlagKey {
  if (
    typeof value !== "string" ||
    !Object.hasOwn(SUP_FEATURE_FLAG_DEFINITIONS, value)
  ) {
    failInvalid("key", "must name an allowlisted SUP feature flag.");
  }
  return value as FeatureFlagKey;
}

function validateSettingValue(key: SettingKey, value: unknown): SettingValue {
  const definition: SupSettingDefinition = SUP_SETTING_DEFINITIONS[key];
  if (definition.runtimeValueType === "boolean") {
    if (typeof value !== "boolean") {
      failInvalid("value", "must be a boolean for this setting.");
    }
    return value;
  }
  if (
    definition.runtimeValueType === "integer" ||
    definition.runtimeValueType === "number"
  ) {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0 ||
      (definition.runtimeValueType === "integer" &&
        !Number.isSafeInteger(value))
    ) {
      failInvalid(
        "value",
        definition.runtimeValueType === "integer"
          ? "must be a non-negative safe integer for this setting."
          : "must be a finite non-negative number for this setting.",
      );
    }
    const qualifiers = definition.numberQualifiers;
    if (qualifiers !== undefined) {
      const maximum =
        10 ** (qualifiers.digits - qualifiers.fractionDigits) -
        10 ** -qualifiers.fractionDigits;
      if (value > maximum) {
        failInvalid("value", "exceeds the SUP decimal digit precision.");
      }
      if (
        definition.runtimeValueType === "number" &&
        Number(value.toFixed(qualifiers.fractionDigits)) !== value
      ) {
        failInvalid("value", "exceeds the SUP decimal fraction precision.");
      }
    }
    return value;
  }
  if (typeof value !== "string") {
    failInvalid("value", "must be a string for this setting.");
  }
  const text = requireBoundedString(value, "value", 512);
  if (definition.valueFormat === "date") {
    requireDateOnly(text, "value");
  } else if (definition.valueFormat === "enum-ref") {
    if (!FILE_STORAGE_ENUM_REFERENCE_VALUES.has(text)) {
      failInvalid(
        "value",
        "must be a canonical EnumRef.СпособыХраненияФайлов value (НаДиске or ВБазе).",
      );
    }
  } else if (
    definition.valueFormat === "secret-ref" &&
    !SECRET_REFERENCE_PATTERN.test(text)
  ) {
    failInvalid(
      "value",
      "must be an opaque secretref_ identifier, never a credential value.",
    );
  }
  return text;
}

function settingMetadata(key: SettingKey): SupMetadataReference {
  const definition = SUP_SETTING_DEFINITIONS[key];
  return Object.freeze({
    metadataType: definition.metadataType,
    metadataName: definition.metadataName,
  });
}

function featureMetadata(key: FeatureFlagKey): SupFeatureFlagDefinition {
  return SUP_FEATURE_FLAG_DEFINITIONS[key];
}

function assertMetadataMatches(
  key: SettingKey,
  source: SupMetadataReference,
): void {
  const expected = settingMetadata(key);
  if (
    source.metadataType !== expected.metadataType ||
    source.metadataName !== expected.metadataName
  ) {
    failInvalid("source", "must match the allowlisted SUP metadata-name mapping.");
  }
}

function assertFeatureMetadataMatches(
  key: FeatureFlagKey,
  source: SupFeatureFlagDefinition,
): void {
  const expected = featureMetadata(key);
  if (
    source.metadataType !== expected.metadataType ||
    source.metadataName !== expected.metadataName
  ) {
    failInvalid("source", "must match the allowlisted SUP metadata-name mapping.");
  }
}

function assertSettingRecord(value: unknown): SettingRecord {
  const record = requireRecord(value, "setting");
  requireAllowedKeys(
    record,
    ["tenantId", "key", "value", "version", "source", "updatedAt", "updatedBy"],
    "setting",
  );
  const tenantId = requireId(record.tenantId, "setting.tenantId");
  const key = requireSettingKey(record.key);
  const settingValue = validateSettingValue(key, record.value);
  if (typeof record.version !== "bigint" || record.version < 0n) {
    failInvalid("setting.version", "must be a non-negative bigint.");
  }
  const sourceRecord = requireRecord(record.source, "setting.source");
  requireAllowedKeys(sourceRecord, ["metadataType", "metadataName"], "setting.source");
  const source = Object.freeze({
    metadataType: sourceRecord.metadataType,
    metadataName: sourceRecord.metadataName,
  }) as SupMetadataReference;
  assertMetadataMatches(key, source);
  const updatedAt = requireCanonicalUtc(record.updatedAt, "setting.updatedAt");
  const updatedBy = requireId(record.updatedBy, "setting.updatedBy");
  return Object.freeze({
    tenantId,
    key,
    value: settingValue,
    version: record.version,
    source,
    updatedAt,
    updatedBy,
  });
}

function assertFeatureFlagRecord(value: unknown): FeatureFlagRecord {
  const record = requireRecord(value, "featureFlag");
  requireAllowedKeys(
    record,
    ["tenantId", "key", "enabled", "version", "source", "updatedAt", "updatedBy"],
    "featureFlag",
  );
  const tenantId = requireId(record.tenantId, "featureFlag.tenantId");
  const key = requireFeatureFlagKey(record.key);
  if (typeof record.enabled !== "boolean") {
    failInvalid("featureFlag.enabled", "must be a boolean.");
  }
  if (typeof record.version !== "bigint" || record.version < 0n) {
    failInvalid("featureFlag.version", "must be a non-negative bigint.");
  }
  const sourceRecord = requireRecord(record.source, "featureFlag.source");
  requireAllowedKeys(
    sourceRecord,
    ["metadataType", "metadataName"],
    "featureFlag.source",
  );
  const source = Object.freeze({
    metadataType: sourceRecord.metadataType,
    metadataName: sourceRecord.metadataName,
  }) as SupFeatureFlagDefinition;
  assertFeatureMetadataMatches(key, source);
  const updatedAt = requireCanonicalUtc(record.updatedAt, "featureFlag.updatedAt");
  const updatedBy = requireId(record.updatedBy, "featureFlag.updatedBy");
  return Object.freeze({
    tenantId,
    key,
    enabled: record.enabled,
    version: record.version,
    source,
    updatedAt,
    updatedBy,
  });
}

// START_CONTRACT: mapSupMetadataName
// INPUTS: A SUP metadata type and exact metadata name; no configuration dump or value is accepted.
// OUTPUTS: A typed canonical setting/feature key, or undefined for an unknown name.
// ERRORS: CONFIGURATIONAUDIT_INVALID_INPUT for unsupported metadata types/names; unknown canonical names fail closed and secret-bearing source values are never read.
// END_CONTRACT: mapSupMetadataName
export function mapSupMetadataName(
  metadataType: SupMetadataType,
  metadataName: string,
): SupMetadataMapping | undefined {
  if (typeof metadataType !== "string" || !SUP_METADATA_TYPES.has(metadataType)) {
    failInvalid("metadataType", "must be Constant or FunctionalOption.");
  }
  if (typeof metadataName !== "string") {
    failInvalid("metadataName", "must be an exact SUP metadata name.");
  }
  if (metadataType === "Constant") {
    for (const key of Object.keys(SUP_SETTING_DEFINITIONS) as SettingKey[]) {
      if (SUP_SETTING_DEFINITIONS[key].metadataName === metadataName) {
        return Object.freeze({ kind: "setting", key });
      }
    }
    return undefined;
  }
  for (const key of Object.keys(SUP_FEATURE_FLAG_DEFINITIONS) as FeatureFlagKey[]) {
    if (SUP_FEATURE_FLAG_DEFINITIONS[key].metadataName === metadataName) {
      return Object.freeze({ kind: "featureFlag", key });
    }
  }
  return undefined;
}

function normalizeMetadataKey(key: string): string {
  return key.toLowerCase().replace(/[^a-zа-яё0-9]+/giu, "");
}

function isSensitiveMetadataKey(key: string): boolean {
  const normalized = normalizeMetadataKey(key);
  return (
    SENSITIVE_EXACT_KEYS.has(normalized) ||
    SENSITIVE_KEY_PARTS.some((part) => normalized.includes(part))
  );
}

function isSensitiveMetadataValue(value: string): boolean {
  return SENSITIVE_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function isSafeMetadataKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= 128 &&
    !/[\u0000-\u001f\u007f]/.test(key) &&
    !isSensitiveMetadataValue(key)
  );
}

// START_CONTRACT: redactAuditMetadata
// INPUTS: Untrusted before/after metadata of bounded depth and width.
// OUTPUTS: Deterministically key-sorted, deeply frozen metadata with sensitive values replaced by fixed markers.
// ERRORS: CONFIGURATIONAUDIT_INVALID_INPUT when the top-level metadata value is not a record.
// END_CONTRACT: redactAuditMetadata
// START_BLOCK_REDACT_METADATA
export function redactAuditMetadata(value: unknown): AuditMetadata {
  const record = requireRecord(value, "auditMetadata");
  return redactMetadataValue(record, new WeakSet<object>(), 0) as AuditMetadata;
}

function redactMetadataValue(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (depth > MAX_METADATA_DEPTH) {
    return TRUNCATED;
  }
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : REDACTED;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "string") {
    return isSensitiveMetadataValue(value) ? REDACTED : value;
  }
  if (typeof value !== "object") {
    return REDACTED;
  }
  if (seen.has(value)) {
    return REDACTED;
  }
  seen.add(value);
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : REDACTED;
  }
  if (value instanceof Error) {
    return REDACTED;
  }
  if (Array.isArray(value)) {
    const entries = value
      .slice(0, MAX_METADATA_ENTRIES)
      .map((entry) => redactMetadataValue(entry, seen, depth + 1));
    if (value.length > MAX_METADATA_ENTRIES) {
      entries.push(TRUNCATED);
    }
    return Object.freeze(entries);
  }
  const source = value as Record<string, unknown>;
  const entries = Object.keys(source)
    .sort((left, right) => left.localeCompare(right, "en"))
    .slice(0, MAX_METADATA_ENTRIES)
    .map((key): readonly [string, unknown] => {
      const safeKey = isSafeMetadataKey(key) ? key : REDACTED;
      const child = isSensitiveMetadataKey(key)
        ? REDACTED
        : redactMetadataValue(source[key], seen, depth + 1);
      return Object.freeze([safeKey, child]);
    });
  if (Object.keys(source).length > MAX_METADATA_ENTRIES) {
    entries.push(Object.freeze([TRUNCATED, true]));
  }
  return Object.freeze(Object.fromEntries(entries));
}
// END_BLOCK_REDACT_METADATA

function safeSettingMetadata(record: SettingRecord | undefined): AuditMetadata {
  return record === undefined
    ? Object.freeze({ present: false })
    : Object.freeze({
        present: true,
        version: record.version.toString(),
        valueType: SUP_SETTING_DEFINITIONS[record.key].runtimeValueType,
      });
}

function safeFeatureMetadata(record: FeatureFlagRecord | undefined): AuditMetadata {
  return record === undefined
    ? Object.freeze({ present: false })
    : Object.freeze({
        present: true,
        version: record.version.toString(),
        enabled: record.enabled,
      });
}

function validateAuditEvidence(value: unknown): AuditEvidence {
  const input = requireRecord(value, "auditEvent");
  requireAllowedKeys(
    input,
    ["action", "entityType", "entityId", "before", "after", "outcome"],
    "auditEvent",
  );
  const action = requireBoundedString(input.action, "auditEvent.action", 64);
  if (!AUDIT_ACTIONS.has(action)) {
    failInvalid("auditEvent.action", "must be an allowlisted configuration action.");
  }
  const entityType = requireBoundedString(input.entityType, "auditEvent.entityType", 64);
  if (!AUDIT_ENTITY_TYPES.has(entityType)) {
    failInvalid("auditEvent.entityType", "must be setting or feature_flag.");
  }
  if (
    (action === "setting.update" && entityType !== "setting") ||
    (action === "feature_flag.update" && entityType !== "feature_flag")
  ) {
    failInvalid("auditEvent.entityType", "must match auditEvent.action.");
  }
  const entityId = requireBoundedString(input.entityId, "auditEvent.entityId", 128);
  const outcome = requireBoundedString(input.outcome, "auditEvent.outcome", 32);
  if (!AUDIT_OUTCOMES.has(outcome)) {
    failInvalid("auditEvent.outcome", "must be an allowlisted audit outcome.");
  }
  const base: AuditEvidence = action === "setting.update"
    ? {
        action: "setting.update",
        entityType: "setting",
        entityId,
        outcome: outcome as AuditOutcome,
      }
    : {
        action: "feature_flag.update",
        entityType: "feature_flag",
        entityId,
        outcome: outcome as AuditOutcome,
      };
  const before =
    input.before === undefined ? {} : { before: redactAuditMetadata(input.before) };
  const after =
    input.after === undefined ? {} : { after: redactAuditMetadata(input.after) };
  return Object.freeze({ ...base, ...before, ...after });
}

function validateAuditInput(value: unknown): AuditEventInput {
  const input = requireRecord(value, "auditEvent");
  requireAllowedKeys(
    input,
    [
      "tenantId",
      "actorId",
      "actorType",
      "correlationId",
      "action",
      "entityType",
      "entityId",
      "before",
      "after",
      "outcome",
    ],
    "auditEvent",
  );
  const tenantId = requireId(input.tenantId, "auditEvent.tenantId");
  const actorId = requireId(input.actorId, "auditEvent.actorId");
  const actorType = requireBoundedString(input.actorType, "auditEvent.actorType", 32);
  if (!ACTOR_TYPES.has(actorType)) {
    failInvalid("auditEvent.actorType", "must be user, service, or system.");
  }
  const correlationId = requireCorrelationId(
    input.correlationId,
    "auditEvent.correlationId",
  );
  const evidence = validateAuditEvidence({
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    before: input.before,
    after: input.after,
    outcome: input.outcome,
  });
  return Object.freeze({
    tenantId,
    actorId,
    actorType: actorType as ActorType,
    correlationId,
    ...evidence,
  });
}

function validateAuditStoredEvent(value: unknown): AuditEvent {
  const event = requireRecord(value, "auditEvent");
  const { id, occurredAt, ...draft } = event;
  const input = validateAuditInput(draft);
  const eventId = requireBoundedString(id, "auditEvent.id", 256);
  const timestamp = requireCanonicalUtc(occurredAt, "auditEvent.occurredAt");
  return Object.freeze({ ...input, id: eventId, occurredAt: timestamp });
}

function validateAuditQuery(value: unknown): AuditQuery | undefined {
  if (value === undefined) {
    return undefined;
  }
  const query = requireRecord(value, "query");
  requireAllowedKeys(
    query,
    ["correlationId", "entityType", "entityId"],
    "query",
  );
  const correlationId =
    query.correlationId === undefined
      ? {}
      : {
          correlationId: requireCorrelationId(
            query.correlationId,
            "query.correlationId",
          ),
        };
  const entityId =
    query.entityId === undefined
      ? {}
      : { entityId: requireBoundedString(query.entityId, "query.entityId", 128) };
  let entityType: { entityType: AuditEntityType } | {} = {};
  if (query.entityType !== undefined) {
    const candidate = requireBoundedString(query.entityType, "query.entityType", 64);
    if (!AUDIT_ENTITY_TYPES.has(candidate)) {
      failInvalid("query.entityType", "must be setting or feature_flag.");
    }
    entityType = { entityType: candidate as AuditEntityType };
  }
  return Object.freeze({ ...correlationId, ...entityId, ...entityType });
}

class AppendOnlyAuditSink implements AuditSink {
  readonly #repository: AuditRepository;
  readonly #clock: Clock;
  readonly #logger: ConfigurationLogger | undefined;

  constructor(
    repository: AuditRepository,
    clock: Clock,
    logger: ConfigurationLogger | undefined,
  ) {
    this.#repository = repository;
    this.#clock = clock;
    this.#logger = logger;
  }

  // START_CONTRACT: AuditSink.append
  // INPUTS: Trusted action/entity/outcome plus untrusted metadata and an authenticated audit.write context; caller-supplied actor/tenant evidence is rejected.
  // OUTPUTS: One immutable, deeply redacted audit event whose actor, tenant and correlation come only from the context.
  // ERRORS: Typed validation, permission or repository errors; no payload or raw error is ever logged.
  // END_CONTRACT: AuditSink.append
  // START_BLOCK_APPEND_EVENT
  async append(
    input: AuditEvidence,
    contextValue: ConfigurationContext,
  ): Promise<AuditEvent> {
    return this.appendValidated(input, contextValue, true);
  }

  async appendInternal(
    input: AuditEvidence,
    contextValue: ConfigurationContext,
  ): Promise<AuditEvent> {
    return this.appendValidated(input, contextValue, false);
  }

  private async appendValidated(
    input: AuditEvidence,
    contextValue: ConfigurationContext,
    requireWritePermission: boolean,
  ): Promise<AuditEvent> {
    const context = validateContext(contextValue);
    if (requireWritePermission) {
      requireConfigurationPermission(context, "audit.write");
    }
    const evidence = validateAuditEvidence(input);
    const validated: AuditEventInput = Object.freeze({
      tenantId: context.tenantId,
      actorId: context.actorId,
      actorType: context.actorType,
      correlationId: context.correlationId,
      ...evidence,
    });
    const draft: AuditEventDraft = Object.freeze({
      ...validated,
      occurredAt: currentUtcTimestamp(this.#clock),
    });
    const stored = validateAuditStoredEvent(await this.#repository.append(draft));
    logSafely(
      this.#logger,
      validated.outcome === "success" ? "info" : "warn",
      CONFIGURATION_AUDIT_LOG_MARKERS.appendEvent,
      validated.outcome,
    );
    return stored;
  }
  // END_BLOCK_APPEND_EVENT

  bind(repository: AuditRepository): AppendOnlyAuditSink {
    return new AppendOnlyAuditSink(repository, this.#clock, this.#logger);
  }

  async query(
    query: Omit<AuditQuery, "tenantId"> = Object.freeze({}),
    contextValue: ConfigurationContext,
  ): Promise<readonly AuditEvent[]> {
    const context = validateContext(contextValue);
    requireConfigurationPermission(context, "audit.read");
    const validatedQuery = Object.freeze({
      ...validateAuditQuery(query),
      tenantId: context.tenantId,
    });
    const events = await this.#repository.list(validatedQuery);
    return Object.freeze(
      events
        .filter((event) => event.tenantId === context.tenantId)
        .map(validateAuditStoredEvent),
    );
  }

  update(eventId: string): never {
    requireBoundedString(eventId, "auditEvent.id", 256);
    throw new AuditMutationForbiddenError("update");
  }

  delete(eventId: string): never {
    requireBoundedString(eventId, "auditEvent.id", 256);
    throw new AuditMutationForbiddenError("delete");
  }
}

function requireRepository(value: unknown, field: string): Record<string, unknown> {
  const repository = requireRecord(value, field);
  return repository;
}

function validateSettingsRepository(value: unknown): SettingsRepository {
  const repository = requireRepository(value, "settingsRepository");
  const required = [
    "getSetting",
    "saveSetting",
    "getFeatureFlag",
    "saveFeatureFlag",
    "transaction",
  ] as const;
  if (required.some((method) => typeof repository[method] !== "function")) {
    failInvalid("settingsRepository", "must implement the complete configuration persistence port.");
  }
  return value as SettingsRepository;
}

function validateAuditRepository(value: unknown): AuditRepository {
  const repository = requireRepository(value, "auditRepository");
  if (
    typeof repository.append !== "function" ||
    typeof repository.list !== "function"
  ) {
    failInvalid("auditRepository", "must implement append and list only.");
  }
  return value as AuditRepository;
}

function validateLogger(value: unknown): ConfigurationLogger | undefined {
  if (value === undefined) {
    return undefined;
  }
  const logger = requireRecord(value, "logger");
  if (typeof logger.info !== "function") {
    failInvalid("logger", "must provide an info(message) function.");
  }
  if (logger.warn !== undefined && typeof logger.warn !== "function") {
    failInvalid("logger.warn", "must be a function when provided.");
  }
  if (logger.error !== undefined && typeof logger.error !== "function") {
    failInvalid("logger.error", "must be a function when provided.");
  }
  return value as ConfigurationLogger;
}

class DefaultSettingsService implements SettingsService {
  readonly #repository: SettingsRepository;
  readonly #auditRepository: AuditRepository;
  readonly #audit: AppendOnlyAuditSink;
  readonly #clock: Clock;
  readonly #logger: ConfigurationLogger | undefined;

  constructor(
    repository: SettingsRepository,
    auditRepository: AuditRepository,
    audit: AppendOnlyAuditSink,
    clock: Clock,
    logger: ConfigurationLogger | undefined,
  ) {
    this.#repository = repository;
    this.#auditRepository = auditRepository;
    this.#audit = audit;
    this.#clock = clock;
    this.#logger = logger;
  }

  async getSetting(
    input: SettingReadInput,
    contextValue: ConfigurationContext,
  ): Promise<SettingRecord> {
    const command = requireRecord(input, "input");
    requireAllowedKeys(command, ["tenantId", "key"], "input");
    const tenantId = requireId(command.tenantId, "input.tenantId");
    const key = requireSettingKey(command.key);
    const context = validateContext(contextValue);
    requireTenantScope(tenantId, context);
    requireConfigurationPermission(context, "configuration.read");
    const record = await this.#repository.getSetting(tenantId, key);
    if (record === undefined) {
      failInvalid("key", "does not identify an existing setting.");
    }
    return assertSettingRecord(record);
  }

  // START_CONTRACT: SettingsService.updateSetting
  // INPUTS: Tenant-bound setting key, non-negative expected bigint version, typed value and authenticated context.
  // OUTPUTS: The committed incremented version, or a typed denial/conflict; conflict evidence is appended through the outer repository only after rollback completes.
  // ERRORS: CONFIGURATIONAUDIT_INVALID_INPUT, CONFIGURATIONAUDIT_POLICY_VIOLATION or VERSION_CONFLICT.
  // END_CONTRACT: SettingsService.updateSetting
  // START_BLOCK_UPDATE_SETTING
  async updateSetting(
    input: SettingUpdateInput,
    contextValue: ConfigurationContext,
  ): Promise<SettingRecord> {
    const command = requireRecord(input, "input");
    requireAllowedKeys(
      command,
      ["tenantId", "key", "expectedVersion", "value"],
      "input",
    );
    const tenantId = requireId(command.tenantId, "input.tenantId");
    const key = requireSettingKey(command.key);
    const expectedVersion = requireVersion(command.expectedVersion);
    const value = validateSettingValue(key, command.value);
    const context = validateContext(contextValue);
    requireTenantScope(tenantId, context);
    if (!isAdministrator(context)) {
      const current = await this.#repository.getSetting(tenantId, key);
      await this.#appendDenied(
        context,
        "setting.update",
        "setting",
        key,
        safeSettingMetadata(current),
      );
    }
    let conflictEvidence: AuditEvidence | undefined;
    const updated = await this.#repository.transaction(
      this.#auditRepository,
      async (unit) => {
        const audit = this.#audit.bind(unit.audit);
        const current = await unit.settings.getSetting(tenantId, key);
        if (current === undefined) {
          failInvalid("key", "does not identify an existing setting.");
        }
        const safeCurrent = assertSettingRecord(current);
        if (safeCurrent.version !== expectedVersion) {
          conflictEvidence = Object.freeze({
            action: "setting.update",
            entityType: "setting",
            entityId: key,
            before: safeSettingMetadata(safeCurrent),
            after: Object.freeze({ applied: false }),
            outcome: "conflict",
          });
          throw new ConfigurationVersionConflictError(
            tenantId,
            "setting",
            key,
            expectedVersion,
          );
        }
        const next: SettingRecord = Object.freeze({
          tenantId,
          key,
          value,
          version: expectedVersion + 1n,
          source: settingMetadata(key),
          updatedAt: currentUtcTimestamp(this.#clock),
          updatedBy: context.actorId,
        });
        const saved = await unit.settings.saveSetting(next, expectedVersion);
        if (!saved) {
          const latest = await unit.settings.getSetting(tenantId, key);
          conflictEvidence = Object.freeze({
            action: "setting.update",
            entityType: "setting",
            entityId: key,
            before: safeSettingMetadata(latest ?? safeCurrent),
            after: Object.freeze({ applied: false }),
            outcome: "conflict",
          });
          throw new ConfigurationVersionConflictError(
            tenantId,
            "setting",
            key,
            expectedVersion,
          );
        }
        await audit.append(
          {
            action: "setting.update",
            entityType: "setting",
            entityId: key,
            before: safeSettingMetadata(safeCurrent),
            after: safeSettingMetadata(next),
            outcome: "success",
          },
          context,
        );
        return next;
      },
    ).catch(async (error: unknown) => {
      if (conflictEvidence !== undefined) {
        await this.#audit.append(conflictEvidence, context);
        logSafely(
          this.#logger,
          "warn",
          CONFIGURATION_AUDIT_LOG_MARKERS.updateSetting,
          "conflict",
        );
      }
      throw error;
    });
    logSafely(
      this.#logger,
      "info",
      CONFIGURATION_AUDIT_LOG_MARKERS.updateSetting,
      "success",
    );
    return assertSettingRecord(updated);
  }
  // END_BLOCK_UPDATE_SETTING

  async #appendDenied(
    context: ConfigurationContext,
    action: "setting.update",
    entityType: "setting",
    entityId: string,
    before: AuditMetadata = Object.freeze({ present: false }),
  ): Promise<never> {
    await this.#audit.appendInternal(
      {
        action,
        entityType,
        entityId,
        before,
        after: Object.freeze({ applied: false }),
        outcome: "denied",
      },
      context,
    );
    logSafely(
      this.#logger,
      "warn",
      CONFIGURATION_AUDIT_LOG_MARKERS.updateSetting,
      "denied",
    );
    return failPolicy("context.permissions", "requires the configuration.write permission.");
  }
}

class DefaultFeatureFlagService implements FeatureFlagService {
  readonly #repository: SettingsRepository;
  readonly #audit: AppendOnlyAuditSink;
  readonly #auditRepository: AuditRepository;
  readonly #clock: Clock;
  readonly #logger: ConfigurationLogger | undefined;

  constructor(
    repository: SettingsRepository,
    auditRepository: AuditRepository,
    audit: AppendOnlyAuditSink,
    clock: Clock,
    logger: ConfigurationLogger | undefined,
  ) {
    this.#repository = repository;
    this.#auditRepository = auditRepository;
    this.#audit = audit;
    this.#clock = clock;
    this.#logger = logger;
  }

  async getFeatureFlag(
    input: FeatureFlagReadInput,
    contextValue: ConfigurationContext,
  ): Promise<FeatureFlagRecord> {
    const command = requireRecord(input, "input");
    requireAllowedKeys(command, ["tenantId", "key"], "input");
    const tenantId = requireId(command.tenantId, "input.tenantId");
    const key = requireFeatureFlagKey(command.key);
    const context = validateContext(contextValue);
    requireTenantScope(tenantId, context);
    requireConfigurationPermission(context, "configuration.read");
    const record = await this.#repository.getFeatureFlag(tenantId, key);
    if (record === undefined) {
      failInvalid("key", "does not identify an existing feature flag.");
    }
    return assertFeatureFlagRecord(record);
  }

  // START_CONTRACT: FeatureFlagService.updateFeatureFlag
  // INPUTS: Tenant-bound allowlisted feature key, expected bigint version, boolean value and authenticated context.
  // OUTPUTS: Committed incremented feature version, or typed denial/conflict; conflict evidence is appended through the outer repository only after rollback completes.
  // ERRORS: CONFIGURATIONAUDIT_INVALID_INPUT, CONFIGURATIONAUDIT_POLICY_VIOLATION or VERSION_CONFLICT.
  // END_CONTRACT: FeatureFlagService.updateFeatureFlag
  // START_BLOCK_UPDATE_FEATURE_FLAG
  async updateFeatureFlag(
    input: FeatureFlagUpdateInput,
    contextValue: ConfigurationContext,
  ): Promise<FeatureFlagRecord> {
    const command = requireRecord(input, "input");
    requireAllowedKeys(
      command,
      ["tenantId", "key", "expectedVersion", "enabled"],
      "input",
    );
    const tenantId = requireId(command.tenantId, "input.tenantId");
    const key = requireFeatureFlagKey(command.key);
    const expectedVersion = requireVersion(command.expectedVersion);
    if (typeof command.enabled !== "boolean") {
      failInvalid("enabled", "must be a boolean.");
    }
    const enabled = command.enabled;
    const context = validateContext(contextValue);
    requireTenantScope(tenantId, context);
    if (!isAdministrator(context)) {
      const current = await this.#repository.getFeatureFlag(tenantId, key);
      await appendDeniedFeature(
        this.#audit,
        this.#logger,
        context,
        key,
        safeFeatureMetadata(current),
      );
    }
    let conflictEvidence: AuditEvidence | undefined;
    const updated = await this.#repository.transaction(
      this.#auditRepository,
      async (unit) => {
        const audit = this.#audit.bind(unit.audit);
        const current = await unit.featureFlags.getFeatureFlag(tenantId, key);
        if (current === undefined) {
          failInvalid("key", "does not identify an existing feature flag.");
        }
        const safeCurrent = assertFeatureFlagRecord(current);
        if (safeCurrent.version !== expectedVersion) {
          conflictEvidence = Object.freeze({
            action: "feature_flag.update",
            entityType: "feature_flag",
            entityId: key,
            before: safeFeatureMetadata(safeCurrent),
            after: Object.freeze({ applied: false }),
            outcome: "conflict",
          });
          throw new ConfigurationVersionConflictError(
            tenantId,
            "feature_flag",
            key,
            expectedVersion,
          );
        }
        const next: FeatureFlagRecord = Object.freeze({
          tenantId,
          key,
          enabled,
          version: expectedVersion + 1n,
          source: featureMetadata(key),
          updatedAt: currentUtcTimestamp(this.#clock),
          updatedBy: context.actorId,
        });
        const saved = await unit.featureFlags.saveFeatureFlag(next, expectedVersion);
        if (!saved) {
          const latest = await unit.featureFlags.getFeatureFlag(tenantId, key);
          conflictEvidence = Object.freeze({
            action: "feature_flag.update",
            entityType: "feature_flag",
            entityId: key,
            before: safeFeatureMetadata(latest ?? safeCurrent),
            after: Object.freeze({ applied: false }),
            outcome: "conflict",
          });
          throw new ConfigurationVersionConflictError(
            tenantId,
            "feature_flag",
            key,
            expectedVersion,
          );
        }
        await audit.append(
          {
            action: "feature_flag.update",
            entityType: "feature_flag",
            entityId: key,
            before: safeFeatureMetadata(safeCurrent),
            after: safeFeatureMetadata(next),
            outcome: "success",
          },
          context,
        );
        return next;
      },
    ).catch(async (error: unknown) => {
      if (conflictEvidence !== undefined) {
        await this.#audit.append(conflictEvidence, context);
        logSafely(
          this.#logger,
          "warn",
          CONFIGURATION_AUDIT_LOG_MARKERS.updateFeatureFlag,
          "conflict",
        );
      }
      throw error;
    });
    logSafely(
      this.#logger,
      "info",
      CONFIGURATION_AUDIT_LOG_MARKERS.updateFeatureFlag,
      "success",
    );
    return assertFeatureFlagRecord(updated);
  }
  // END_BLOCK_UPDATE_FEATURE_FLAG
}

async function appendDeniedFeature(
  audit: AppendOnlyAuditSink,
  logger: ConfigurationLogger | undefined,
  context: ConfigurationContext,
  key: FeatureFlagKey,
  before: AuditMetadata = Object.freeze({ present: false }),
): Promise<never> {
  await audit.appendInternal(
    {
      action: "feature_flag.update",
      entityType: "feature_flag",
      entityId: key,
      before,
      after: Object.freeze({ applied: false }),
      outcome: "denied",
    },
    context,
  );
  logSafely(
    logger,
    "warn",
    CONFIGURATION_AUDIT_LOG_MARKERS.updateFeatureFlag,
    "denied",
  );
  return failPolicy("context.permissions", "requires the configuration.write permission.");
}

function requireCalendarDate(value: unknown): BusinessCalendarDate {
  const date = requireRecord(value, "date");
  requireAllowedKeys(date, ["year", "month", "day", "dayOfWeek"], "date");
  const values = [date.year, date.month, date.day, date.dayOfWeek];
  if (values.some((entry) => typeof entry !== "number" || !Number.isInteger(entry))) {
    failInvalid("date", "must contain integer calendar fields.");
  }
  const year = date.year as number;
  const month = date.month as number;
  const day = date.day as number;
  const dayOfWeek = date.dayOfWeek as number;
  if (
    year < 0 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    dayOfWeek < 1 ||
    dayOfWeek > 7
  ) {
    failInvalid("date", "contains out-of-range calendar fields.");
  }
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    (probe.getUTCDay() || 7) !== dayOfWeek
  ) {
    failInvalid("date", "must be a real calendar date with a matching ISO weekday.");
  }
  return Object.freeze({ year, month, day, dayOfWeek });
}

function calendarDateFromParts(
  year: number,
  month: number,
  day: number,
): BusinessCalendarDate {
  if (year < 0 || year > 9999) {
    failInvalid("date", "must remain within years 0000 through 9999.");
  }
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  return Object.freeze({
    year: probe.getUTCFullYear(),
    month: probe.getUTCMonth() + 1,
    day: probe.getUTCDate(),
    dayOfWeek: probe.getUTCDay() || 7,
  });
}

function parseDateOnly(value: string): BusinessCalendarDate {
  if (!DATE_ONLY_PATTERN.test(value)) {
    failInvalid("holidays", "must contain canonical YYYY-MM-DD dates.");
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    failInvalid("holidays", "must contain real calendar dates.");
  }
  return calendarDateFromParts(year, month, day);
}

function formatCalendarDate(date: BusinessCalendarDate): string {
  const year = date.year.toString().padStart(4, "0");
  const month = date.month.toString().padStart(2, "0");
  const day = date.day.toString().padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// START_CONTRACT: createBusinessClock
// INPUTS: Injected M-002 Clock, validated IANA business timezone and optional date-only holidays.
// OUTPUTS: UTC-preserving instant facade and deterministic business-calendar operations using UTC date fields only.
// ERRORS: CONFIGURATIONAUDIT_INVALID_INPUT for malformed clocks, time zones, dates or day counts.
// END_CONTRACT: createBusinessClock
// START_BLOCK_BUSINESS_CALENDAR
export function createBusinessClock(
  options: CreateBusinessClockOptions,
): BusinessClock {
  const input = requireRecord(options, "options");
  requireAllowedKeys(input, ["clock", "businessTimeZone", "holidays"], "options");
  const clock = requireClock(input.clock);
  const timeZone = requireTimeZone(input.businessTimeZone);
  if (input.holidays !== undefined && !Array.isArray(input.holidays)) {
    failInvalid("holidays", "must be an array of YYYY-MM-DD dates when provided.");
  }
  const holidays = new Set(
    (input.holidays ?? []).map((holiday) => {
      const date = parseDateOnly(requireBoundedString(holiday, "holidays", 10));
      return formatCalendarDate(date);
    }),
  );
  const formatter = new Intl.DateTimeFormat("en-US-u-ca-iso8601", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const instant = (value: Date | string): string => {
    if (value instanceof Date) {
      if (!Number.isFinite(value.getTime())) {
        failInvalid("instant", "must be a valid Date or canonical UTC timestamp.");
      }
      return requireCanonicalUtc(value.toISOString(), "instant");
    }
    return requireCanonicalUtc(value, "instant");
  };
  const calendarDate = (value: Date | string): BusinessCalendarDate => {
    const timestamp = instant(value);
    const parts = formatter.formatToParts(new Date(timestamp));
    const values = new Map(
      parts
        .filter((part) => part.type === "year" || part.type === "month" || part.type === "day")
        .map((part) => [part.type, Number(part.value)]),
    );
    const year = values.get("year");
    const month = values.get("month");
    const day = values.get("day");
    if (year === undefined || month === undefined || day === undefined) {
      failInvalid("instant", "cannot be projected into the configured business time zone.");
    }
    return calendarDateFromParts(year, month, day);
  };
  const addCalendarDays = (
    value: BusinessCalendarDate,
    days: number,
  ): BusinessCalendarDate => {
    const date = requireCalendarDate(value);
    if (!Number.isSafeInteger(days) || Math.abs(days) > 1_000_000) {
      failInvalid("days", "must be a safe integer with absolute value at most 1000000.");
    }
    const shifted = new Date(0);
    shifted.setUTCFullYear(date.year, date.month - 1, date.day);
    shifted.setUTCDate(shifted.getUTCDate() + days);
    return calendarDateFromParts(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth() + 1,
      shifted.getUTCDate(),
    );
  };
  const isBusinessDay = (value: BusinessCalendarDate): boolean => {
    const date = requireCalendarDate(value);
    return date.dayOfWeek <= 5 && !holidays.has(formatCalendarDate(date));
  };
  const addBusinessDays = (
    value: BusinessCalendarDate,
    days: number,
  ): BusinessCalendarDate => {
    let date = requireCalendarDate(value);
    if (!Number.isSafeInteger(days) || Math.abs(days) > 1_000_000) {
      failInvalid("days", "must be a safe integer with absolute value at most 1000000.");
    }
    if (days === 0) {
      return date;
    }
    const direction = days > 0 ? 1 : -1;
    let remaining = Math.abs(days);
    while (remaining > 0) {
      date = addCalendarDays(date, direction);
      if (isBusinessDay(date)) {
        remaining -= 1;
      }
    }
    return date;
  };
  return Object.freeze({
    timeZone,
    businessTimeZone: timeZone,
    now: () => currentUtcTimestamp(clock),
    instant,
    calendarDate,
    addCalendarDays,
    isBusinessDay,
    addBusinessDays,
  });
}
// END_BLOCK_BUSINESS_CALENDAR

class InMemorySettingsRepositoryAdapter implements SettingsRepository {
  readonly #settings = new Map<string, SettingRecord>();
  readonly #featureFlags = new Map<string, FeatureFlagRecord>();

  seedSetting(value: SettingRecord): void {
    const setting = assertSettingRecord(value);
    this.#settings.set(`${setting.tenantId}\u0000${setting.key}`, setting);
  }

  seedFeatureFlag(value: FeatureFlagRecord): void {
    const featureFlag = assertFeatureFlagRecord(value);
    this.#featureFlags.set(
      `${featureFlag.tenantId}\u0000${featureFlag.key}`,
      featureFlag,
    );
  }

  async getSetting(
    tenantId: string,
    key: SettingKey,
  ): Promise<SettingRecord | undefined> {
    return this.#settings.get(`${tenantId}\u0000${key}`);
  }

  async saveSetting(
    value: SettingRecord,
    expectedVersion: bigint,
  ): Promise<boolean> {
    const record = assertSettingRecord(value);
    requireVersion(expectedVersion);
    const rowKey = `${record.tenantId}\u0000${record.key}`;
    const current = this.#settings.get(rowKey);
    if (
      current === undefined ||
      current.version !== expectedVersion ||
      record.version !== expectedVersion + 1n
    ) {
      return false;
    }
    this.#settings.set(rowKey, record);
    return true;
  }

  async getFeatureFlag(
    tenantId: string,
    key: FeatureFlagKey,
  ): Promise<FeatureFlagRecord | undefined> {
    return this.#featureFlags.get(`${tenantId}\u0000${key}`);
  }

  async saveFeatureFlag(
    value: FeatureFlagRecord,
    expectedVersion: bigint,
  ): Promise<boolean> {
    const record = assertFeatureFlagRecord(value);
    requireVersion(expectedVersion);
    const rowKey = `${record.tenantId}\u0000${record.key}`;
    const current = this.#featureFlags.get(rowKey);
    if (
      current === undefined ||
      current.version !== expectedVersion ||
      record.version !== expectedVersion + 1n
    ) {
      return false;
    }
    this.#featureFlags.set(rowKey, record);
    return true;
  }

  async transaction<T>(
    auditRepository: AuditRepository,
    operation: (unit: ConfigurationWriteUnit) => Promise<T>,
  ): Promise<T> {
    const settingsBefore = new Map(this.#settings);
    const featureFlagsBefore = new Map(this.#featureFlags);
    const stagedAuditEvents: AuditEventDraft[] = [];
    const transactionAudit: AuditRepository = Object.freeze({
      append: async (draft: AuditEventDraft): Promise<AuditEvent> => {
        const event = validateAuditStoredEvent({
          ...draft,
          id: `audit_pending_${(stagedAuditEvents.length + 1).toString().padStart(12, "0")}`,
        });
        stagedAuditEvents.push(draft);
        return event;
      },
      list: async (): Promise<readonly AuditEvent[]> => Object.freeze([]),
    });
    const settings: SettingsStore = Object.freeze({
      getSetting: this.getSetting.bind(this),
      saveSetting: this.saveSetting.bind(this),
    });
    const featureFlags: FeatureFlagStore = Object.freeze({
      getFeatureFlag: this.getFeatureFlag.bind(this),
      saveFeatureFlag: this.saveFeatureFlag.bind(this),
    });
    try {
      const result = await operation(
        Object.freeze({
          settings,
          featureFlags,
          audit: transactionAudit,
        }),
      );
      for (const draft of stagedAuditEvents) {
        await auditRepository.append(draft);
      }
      return result;
    } catch (error) {
      this.#settings.clear();
      settingsBefore.forEach((record, key) => this.#settings.set(key, record));
      this.#featureFlags.clear();
      featureFlagsBefore.forEach((record, key) =>
        this.#featureFlags.set(key, record),
      );
      throw error;
    }
  }
}

class InMemoryAuditRepository implements AuditRepository {
  readonly #events: AuditEvent[] = [];
  #nextId = 1;

  async append(value: AuditEventDraft): Promise<AuditEvent> {
    const input = requireRecord(value, "auditEvent");
    const event = validateAuditStoredEvent({
      ...input,
      id: `audit_${this.#nextId.toString().padStart(12, "0")}`,
    });
    this.#nextId += 1;
    this.#events.push(event);
    return event;
  }

  async list(query?: AuditQuery): Promise<readonly AuditEvent[]> {
    const filter = query ?? {};
    return Object.freeze(
      this.#events.filter((event) =>
        (filter.tenantId === undefined || event.tenantId === filter.tenantId) &&
        (filter.correlationId === undefined ||
          event.correlationId === filter.correlationId) &&
        (filter.entityType === undefined || event.entityType === filter.entityType) &&
        (filter.entityId === undefined || event.entityId === filter.entityId),
      ),
    );
  }
}

export interface InMemorySettingsRepository extends SettingsRepository {
  readonly seedSetting: (record: SettingRecord) => void;
  readonly seedFeatureFlag: (record: FeatureFlagRecord) => void;
}

// START_CONTRACT: createInMemorySettingsRepository
// INPUTS: None; every instance owns isolated maps and no process-global state.
// OUTPUTS: Deterministic optimistic settings/feature repository with rollback-capable transaction adapter.
// ERRORS: Typed validation errors for malformed seed records or persistence operations.
// END_CONTRACT: createInMemorySettingsRepository
export function createInMemorySettingsRepository(): InMemorySettingsRepository {
  return new InMemorySettingsRepositoryAdapter() as InMemorySettingsRepository;
}

// START_CONTRACT: createInMemoryAuditRepository
// INPUTS: None; every instance owns an isolated append-only event sequence.
// OUTPUTS: Deterministic append/list audit repository with generated immutable event identifiers.
// ERRORS: Typed validation errors for malformed audit events; no update/delete surface exists.
// END_CONTRACT: createInMemoryAuditRepository
export function createInMemoryAuditRepository(): AuditRepository {
  return new InMemoryAuditRepository();
}

// START_CONTRACT: createConfigurationAudit
// INPUTS: Injected settings/audit repositories, M-002 Clock, optional safe logger and IANA business timezone.
// OUTPUTS: Frozen composition of typed services, append-only audit sink and UTC-preserving business clock.
// ERRORS: CONFIGURATIONAUDIT_INVALID_INPUT for incomplete ports, clocks, loggers or time zones.
// END_CONTRACT: createConfigurationAudit
// START_BLOCK_CREATE_CONFIGURATION_AUDIT
export function createConfigurationAudit(
  options: CreateConfigurationAuditOptions,
): ConfigurationAudit {
  const input = requireRecord(options, "options");
  requireAllowedKeys(
    input,
    [
      "settingsRepository",
      "auditRepository",
      "clock",
      "logger",
      "businessTimeZone",
    ],
    "options",
  );
  const settingsRepository = validateSettingsRepository(input.settingsRepository);
  const auditRepository = validateAuditRepository(input.auditRepository);
  const clock = requireClock(input.clock);
  const logger = validateLogger(input.logger);
  const businessTimeZone =
    input.businessTimeZone === undefined
      ? "UTC"
      : requireTimeZone(input.businessTimeZone);
  const auditSink = new AppendOnlyAuditSink(
    auditRepository,
    clock,
    logger,
  );
  const settingsService: SettingsService = new DefaultSettingsService(
    settingsRepository,
    auditRepository,
    auditSink,
    clock,
    logger,
  );
  const featureFlagService: FeatureFlagService = new DefaultFeatureFlagService(
    settingsRepository,
    auditRepository,
    auditSink,
    clock,
    logger,
  );
  const businessClock = createBusinessClock({ clock, businessTimeZone });
  return Object.freeze({
    settingsService,
    featureFlagService,
    auditSink,
    businessClock,
  });
}
// END_BLOCK_CREATE_CONFIGURATION_AUDIT
