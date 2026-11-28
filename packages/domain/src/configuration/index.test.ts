import { describe, expect, test } from "bun:test";
import type { Clock } from "../../../data/src/foundation/index";
import {
  CONFIGURATION_AUDIT_LOG_MARKERS,
  SUP_FEATURE_FLAG_DEFINITIONS,
  SUP_SETTING_DEFINITIONS,
  AuditMutationForbiddenError,
  ConfigurationAuditError,
  ConfigurationPolicyViolationError,
  ConfigurationVersionConflictError,
  InvalidConfigurationInputError,
  createBusinessClock,
  createConfigurationAudit,
  createInMemoryAuditRepository,
  createInMemorySettingsRepository,
  mapSupMetadataName,
  type AuditRepository,
  type ConfigurationContext,
  type ConfigurationWriteUnit,
  type SettingsRepository,
} from "./index";

const NOW = "2026-11-28T00:00:00.000Z";
const FIXED_CLOCK: Clock = Object.freeze({ now: () => new Date(NOW) });
const TENANT_ID = "tenant-a";
const OTHER_TENANT_ID = "tenant-b";
const OPAQUE_SECRET_REF_A = `secretref_${"a".repeat(64)}`;
const OPAQUE_SECRET_REF_B = `secretref_${"b".repeat(64)}`;
const FILE_STORAGE_ON_DISK = "EnumRef.СпособыХраненияФайлов.НаДиске";
const FILE_STORAGE_IN_DATABASE = "EnumRef.СпособыХраненияФайлов.ВБазе";

const ADMIN_CONTEXT: ConfigurationContext = Object.freeze({
  tenantId: TENANT_ID,
  actorId: "admin-1",
  actorType: "user",
  roles: Object.freeze(["administrator"]),
  correlationId: "correlation-admin",
});

const USER_CONTEXT: ConfigurationContext = Object.freeze({
  tenantId: TENANT_ID,
  actorId: "user-1",
  actorType: "user",
  roles: Object.freeze(["user"]),
  correlationId: "correlation-user",
});

const OTHER_TENANT_ADMIN_CONTEXT: ConfigurationContext = Object.freeze({
  tenantId: OTHER_TENANT_ID,
  actorId: "admin-2",
  actorType: "user",
  roles: Object.freeze(["administrator"]),
  correlationId: "correlation-other-tenant",
});

const DENIAL_AUDIT_CONTEXT: ConfigurationContext = Object.freeze({
  ...USER_CONTEXT,
});

const SUP_CONSTANT_NAMES = [
  "АдресатыПолученияОтчетаПоЖурналуРегистрации",
  "ДобавлятьРуководителямДоступПодчиненных",
  "ЗаголовокСистемы",
  "ИспользоватьВнешнихПользователей",
  "ИспользоватьГруппыПользователей",
  "ИспользоватьДополнительныеРеквизитыИСведения",
  "ИспользоватьЗаметки",
  "ИспользоватьНапоминанияПользователя",
  "ИспользоватьПолнотекстовыйПоиск",
  "НастройкиВыполненияРегламентныхЗаданий",
  "ОграничиватьДоступНаУровнеЗаписей",
  "ПараметрыАдминистрированияИБ",
  "ОтпускныеДни",
  "СпособХраненияФайлов",
  "КаталогХраненияФайлов",
  "РассылкаОНезаполненномГрафикеСотрудникам",
  "СтавкаСтажера",
  "ДатаПереходаОписанияДляРелизаВРФС",
  "КоэфицентБонуса1",
  "КоэфицентБонуса2",
  "КоэфицентБонуса3",
  "ГраницаБонусовНижняя",
  "ГраницаБонусовВерхняя",
  "ПолучателиУведомленияОтпускОтозван",
  "РедактируемаяСправкаЛУВР",
] as const;

const SUP_FUNCTIONAL_OPTION_NAMES = [
  "ИспользоватьВнешнихПользователей",
  "ИспользоватьГруппыПользователей",
  "ИспользоватьДополнительныеРеквизитыИСведения",
  "ИспользоватьЗаметки",
  "ИспользоватьНапоминанияПользователя",
  "ИспользоватьПолнотекстовыйПоиск",
  "ОграничиватьДоступНаУровнеЗаписей",
] as const;

const FILE_STORAGE_ENUM_NAMES = ["НаДиске", "ВБазе"] as const;

const SUP_CONSTANT_TYPES = [
  ["АдресатыПолученияОтчетаПоЖурналуРегистрации", "xs:string"],
  ["ДобавлятьРуководителямДоступПодчиненных", "xs:boolean"],
  ["ЗаголовокСистемы", "xs:string"],
  ["ИспользоватьВнешнихПользователей", "xs:boolean"],
  ["ИспользоватьГруппыПользователей", "xs:boolean"],
  ["ИспользоватьДополнительныеРеквизитыИСведения", "xs:boolean"],
  ["ИспользоватьЗаметки", "xs:boolean"],
  ["ИспользоватьНапоминанияПользователя", "xs:boolean"],
  ["ИспользоватьПолнотекстовыйПоиск", "xs:boolean"],
  ["НастройкиВыполненияРегламентныхЗаданий", "v8:ValueStorage"],
  ["ОграничиватьДоступНаУровнеЗаписей", "xs:boolean"],
  ["ПараметрыАдминистрированияИБ", "v8:ValueStorage"],
  ["ОтпускныеДни", "xs:decimal"],
  ["СпособХраненияФайлов", "cfg:EnumRef.СпособыХраненияФайлов"],
  ["КаталогХраненияФайлов", "xs:string"],
  ["РассылкаОНезаполненномГрафикеСотрудникам", "xs:boolean"],
  ["СтавкаСтажера", "xs:decimal"],
  ["ДатаПереходаОписанияДляРелизаВРФС", "xs:dateTime"],
  ["КоэфицентБонуса1", "xs:decimal"],
  ["КоэфицентБонуса2", "xs:decimal"],
  ["КоэфицентБонуса3", "xs:decimal"],
  ["ГраницаБонусовНижняя", "xs:decimal"],
  ["ГраницаБонусовВерхняя", "xs:decimal"],
  ["ПолучателиУведомленияОтпускОтозван", "v8:ValueStorage"],
  ["РедактируемаяСправкаЛУВР", "v8:ValueStorage"],
] as const;

function createFixture() {
  const settingsRepository = createInMemorySettingsRepository();
  const auditRepository = createInMemoryAuditRepository();
  const messages: string[] = [];
  settingsRepository.seedFeatureFlag({
    tenantId: TENANT_ID,
    key: "ИспользоватьПолнотекстовыйПоиск",
    enabled: false,
    version: 0n,
    source: SUP_FEATURE_FLAG_DEFINITIONS["ИспользоватьПолнотекстовыйПоиск"],
    updatedAt: NOW,
    updatedBy: "system",
  });
  settingsRepository.seedSetting({
    tenantId: TENANT_ID,
    key: "ЗаголовокСистемы",
    value: "SUP",
    version: 0n,
    source: {
      metadataType: SUP_SETTING_DEFINITIONS["ЗаголовокСистемы"].metadataType,
      metadataName: SUP_SETTING_DEFINITIONS["ЗаголовокСистемы"].metadataName,
    },
    updatedAt: NOW,
    updatedBy: "system",
  });
  settingsRepository.seedSetting({
    tenantId: TENANT_ID,
    key: "ПараметрыАдминистрированияИБ",
    value: OPAQUE_SECRET_REF_A,
    version: 0n,
    source: {
      metadataType: SUP_SETTING_DEFINITIONS["ПараметрыАдминистрированияИБ"].metadataType,
      metadataName: SUP_SETTING_DEFINITIONS["ПараметрыАдминистрированияИБ"].metadataName,
    },
    updatedAt: NOW,
    updatedBy: "system",
  });
  const configuration = createConfigurationAudit({
    settingsRepository,
    auditRepository,
    clock: FIXED_CLOCK,
    businessTimeZone: "Europe/Moscow",
    logger: {
      info: (message) => messages.push(message),
      warn: (message) => messages.push(message),
    },
  });
  return {
    configuration,
    settingsRepository,
    auditRepository,
    messages,
  };
}

async function captureConfigurationError(
  operation: () => Promise<unknown>,
): Promise<ConfigurationAuditError> {
  try {
    await operation();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigurationAuditError);
    return error as ConfigurationAuditError;
  }
  throw new Error("Expected a typed configuration error.");
}

describe("M-004 ConfigurationAudit", () => {
  test("authorized feature-flag change commits a new version and audit evidence", async () => {
    const { configuration, messages } = createFixture();

    const updated = await configuration.featureFlagService.updateFeatureFlag(
      {
        tenantId: TENANT_ID,
        key: "ИспользоватьПолнотекстовыйПоиск",
        expectedVersion: 0n,
        enabled: true,
      },
      ADMIN_CONTEXT,
    );

    expect(updated.version).toBe(1n);
    expect(updated.enabled).toBe(true);
    expect(updated.updatedAt).toBe(NOW);
    expect(updated.updatedBy).toBe("admin-1");
    const current = await configuration.featureFlagService.getFeatureFlag(
      { tenantId: TENANT_ID, key: "ИспользоватьПолнотекстовыйПоиск" },
      ADMIN_CONTEXT,
    );
    expect(current).toEqual(updated);

    const events = await configuration.auditSink.query(
      { correlationId: "correlation-admin" },
      ADMIN_CONTEXT,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: "admin-1",
      actorType: "user",
      action: "feature_flag.update",
      entityType: "feature_flag",
      entityId: "ИспользоватьПолнотекстовыйПоиск",
      correlationId: "correlation-admin",
      outcome: "success",
      occurredAt: NOW,
      before: { present: true, version: "0", enabled: false },
      after: { present: true, version: "1", enabled: true },
    });
    expect(messages).toContain(
      `${CONFIGURATION_AUDIT_LOG_MARKERS.updateFeatureFlag} outcome=success`,
    );
    expect(messages).toContain(
      `${CONFIGURATION_AUDIT_LOG_MARKERS.appendEvent} outcome=success`,
    );
  });

  test("unauthorized feature-flag change is denied and audited without changing state", async () => {
    const { configuration, settingsRepository } = createFixture();

    const error = await captureConfigurationError(() =>
      configuration.featureFlagService.updateFeatureFlag(
        {
          tenantId: TENANT_ID,
          key: "ИспользоватьПолнотекстовыйПоиск",
          expectedVersion: 0n,
          enabled: true,
        },
        DENIAL_AUDIT_CONTEXT,
      ),
    );

    expect(error).toBeInstanceOf(ConfigurationPolicyViolationError);
    expect(error.code).toBe("CONFIGURATIONAUDIT_POLICY_VIOLATION");
    expect(error.field).toBe("context.permissions");
    const current = await settingsRepository.getFeatureFlag(TENANT_ID, "ИспользоватьПолнотекстовыйПоиск");
    expect(current?.enabled).toBe(false);
    expect(current?.version).toBe(0n);
    const events = await configuration.auditSink.query(
      { correlationId: "correlation-user" },
      ADMIN_CONTEXT,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: "user-1",
      action: "feature_flag.update",
      entityType: "feature_flag",
      entityId: "ИспользоватьПолнотекстовыйПоиск",
      correlationId: "correlation-user",
      outcome: "denied",
      before: { present: true, version: "0", enabled: false },
      after: { applied: false },
    });
  });

  test("unauthorized settings write is denied and audited without changing state", async () => {
    const { configuration, settingsRepository } = createFixture();

    const error = await captureConfigurationError(() =>
      configuration.settingsService.updateSetting(
        {
          tenantId: TENANT_ID,
          key: "ЗаголовокСистемы",
          expectedVersion: 0n,
          value: "SUP Updated",
        },
        DENIAL_AUDIT_CONTEXT,
      ),
    );

    expect(error.code).toBe("CONFIGURATIONAUDIT_POLICY_VIOLATION");
    const current = await settingsRepository.getSetting(
      TENANT_ID,
      "ЗаголовокСистемы",
    );
    expect(current?.value).toBe("SUP");
    expect(current?.version).toBe(0n);
    const events = await configuration.auditSink.query(
      { entityType: "setting" },
      ADMIN_CONTEXT,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: "user-1",
      action: "setting.update",
      entityId: "ЗаголовокСистемы",
      correlationId: "correlation-user",
      outcome: "denied",
      after: { applied: false },
    });
  });

  test("audit records reject update and delete while preserving appended evidence", async () => {
    const { configuration, auditRepository } = createFixture();
    await configuration.featureFlagService.updateFeatureFlag(
      {
        tenantId: TENANT_ID,
        key: "ИспользоватьПолнотекстовыйПоиск",
        expectedVersion: 0n,
        enabled: true,
      },
      ADMIN_CONTEXT,
    );
    const before = await configuration.auditSink.query({}, ADMIN_CONTEXT);
    expect(before).toHaveLength(1);

    expect(() => configuration.auditSink.update(before[0]!.id)).toThrow(
      AuditMutationForbiddenError,
    );
    expect(() => configuration.auditSink.delete(before[0]!.id)).toThrow(
      AuditMutationForbiddenError,
    );

    const after = await configuration.auditSink.query({}, ADMIN_CONTEXT);
    expect(after).toEqual(before);
    expect(
      (auditRepository as unknown as Record<string, unknown>).update,
    ).toBeUndefined();
    expect(
      (auditRepository as unknown as Record<string, unknown>).delete,
    ).toBeUndefined();
  });

  test("audit metadata redacts passwords, tokens, secret refs, tax IDs, payroll and raw payloads", async () => {
    const { configuration, messages } = createFixture();
    const syntheticValues = {
      password: "synthetic-password-value",
      token: "synthetic-token-value",
      secretRef: OPAQUE_SECRET_REF_B,
      taxId: "synthetic-tax-id-value",
      inn: "synthetic-inn-value",
      salary: "synthetic-salary-value",
      payrollRun: "synthetic-payroll-run-value",
      rawPayload: "synthetic-raw-payload-value",
      bearer: "Bearer synthetic-bearer-value",
      telegramToken: "123456789:abcdefghijklmnopqrstuvwxyz0123456789",
      rawJson: '{"customer":"synthetic-json-payload-value"}',
    };

    const redactionContext = Object.freeze({
      ...ADMIN_CONTEXT,
      correlationId: "correlation-redaction",
    });
    const event = await configuration.auditSink.append(
      {
        action: "setting.update",
        entityType: "setting",
        entityId: "ЗаголовокСистемы",
        outcome: "success",
        before: {
          password: syntheticValues.password,
          nested: {
            accessToken: syntheticValues.token,
            secretRef: syntheticValues.secretRef,
            taxId: syntheticValues.taxId,
            inn: syntheticValues.inn,
            payroll: {
              salary: syntheticValues.salary,
              payrollRun: syntheticValues.payrollRun,
            },
            rawPayload: syntheticValues.rawPayload,
            note: syntheticValues.bearer,
            opaqueValue: syntheticValues.telegramToken,
            telegramToken: syntheticValues.telegramToken,
            rawJson: syntheticValues.rawJson,
            safe: { version: "0", valueType: "string" },
          },
        },
        after: {
          payload: "synthetic-after-payload-value",
          valueType: "string",
        },
      },
      redactionContext,
    );

    expect(event.before).toMatchObject({
      password: "[REDACTED]",
      nested: {
        accessToken: "[REDACTED]",
        secretRef: "[REDACTED]",
        taxId: "[REDACTED]",
        inn: "[REDACTED]",
        payroll: "[REDACTED]",
        rawPayload: "[REDACTED]",
        note: "[REDACTED]",
        opaqueValue: "[REDACTED]",
        telegramToken: "[REDACTED]",
        rawJson: "[REDACTED]",
        safe: { version: "0", valueType: "string" },
      },
    });
    expect(event.after).toEqual({
      payload: "[REDACTED]",
      valueType: "string",
    });
    const serialized = JSON.stringify(event);
    for (const value of Object.values(syntheticValues)) {
      expect(serialized).not.toContain(value);
    }
    expect(serialized).not.toContain("synthetic-after-payload-value");
    expect(messages.join("\n")).not.toContain("synthetic-");
    expect(messages).toContain(
      `${CONFIGURATION_AUDIT_LOG_MARKERS.appendEvent} outcome=success`,
    );
  });

  test("Russian credential, payroll and internal-comment keys redact recursively", async () => {
    const { configuration } = createFixture();
    const syntheticValues = {
      пароль: "synthetic-russian-password-value",
      парольПользователя: "synthetic-russian-password-variant-value",
      токенДоступа: "synthetic-russian-token-value",
      секретХранения: "synthetic-russian-secret-value",
      учетныеДанные: "synthetic-russian-credentials-value",
      учётныеДанные: "synthetic-russian-credentials-accent-value",
      зарплата: "synthetic-russian-salary-value",
      оклад: "synthetic-russian-base-salary-value",
      ставка: "synthetic-russian-rate-value",
      премия: "synthetic-russian-award-value",
      бонус: "synthetic-russian-bonus-value",
      внутреннийКомментарий: "synthetic-russian-comment-value",
      внутренниеКомментарии: "synthetic-russian-comments-value",
      ВНУТРЕННИЙКОММЕНТАРИЙ: "synthetic-russian-uppercase-comment-value",
    };
    const event = await configuration.auditSink.append(
      {
        action: "setting.update",
        entityType: "setting",
        entityId: "ЗаголовокСистемы",
        outcome: "success",
        before: {
          уровень1: {
            массив: [
              { пароль: syntheticValues.пароль },
              {
                уровень3: {
                  токенДоступа: syntheticValues.токенДоступа,
                  секретХранения: syntheticValues.секретХранения,
                  учетныеДанные: syntheticValues.учетныеДанные,
                  учётныеДанные: syntheticValues.учётныеДанные,
                },
              },
            ],
          },
          уровень2: {
            парольПользователя: syntheticValues.парольПользователя,
            зарплата: syntheticValues.зарплата,
            оклад: syntheticValues.оклад,
            ставка: syntheticValues.ставка,
            премия: syntheticValues.премия,
            бонус: syntheticValues.бонус,
            внутреннийКомментарий: syntheticValues.внутреннийКомментарий,
            внутренниеКомментарии: syntheticValues.внутренниеКомментарии,
            ВНУТРЕННИЙКОММЕНТАРИЙ:
              syntheticValues.ВНУТРЕННИЙКОММЕНТАРИЙ,
            безопасное: { версия: "0" },
          },
        },
      },
      Object.freeze({ ...ADMIN_CONTEXT, correlationId: "correlation-russian-redaction" }),
    );

    expect(event.before).toEqual({
      уровень1: {
        массив: [
          { пароль: "[REDACTED]" },
          {
            уровень3: {
              токенДоступа: "[REDACTED]",
              секретХранения: "[REDACTED]",
              учетныеДанные: "[REDACTED]",
              учётныеДанные: "[REDACTED]",
            },
          },
        ],
      },
      уровень2: {
        парольПользователя: "[REDACTED]",
        зарплата: "[REDACTED]",
        оклад: "[REDACTED]",
        ставка: "[REDACTED]",
        премия: "[REDACTED]",
        бонус: "[REDACTED]",
        внутреннийКомментарий: "[REDACTED]",
        внутренниеКомментарии: "[REDACTED]",
        ВНУТРЕННИЙКОММЕНТАРИЙ: "[REDACTED]",
        безопасное: { версия: "0" },
      },
    });
    const serialized = JSON.stringify(event);
    for (const value of Object.values(syntheticValues)) {
      expect(serialized).not.toContain(value);
    }
  });

  test("correlation ID is mandatory, stored and usable as an audit query boundary", async () => {
    const { configuration } = createFixture();
    const context: ConfigurationContext = Object.freeze({
      ...ADMIN_CONTEXT,
      correlationId: "correlation-required-123",
    });
    await configuration.settingsService.updateSetting(
      {
        tenantId: TENANT_ID,
        key: "ЗаголовокСистемы",
        expectedVersion: 0n,
        value: "SUP Updated",
      },
      context,
    );

    const matching = await configuration.auditSink.query(
      { correlationId: "correlation-required-123" },
      context,
    );
    const other = await configuration.auditSink.query(
      { correlationId: "correlation-other" },
      context,
    );
    expect(matching).toHaveLength(1);
    expect(matching[0]?.correlationId).toBe("correlation-required-123");
    expect(other).toHaveLength(0);

    const missingContext = await captureConfigurationError(() =>
      configuration.auditSink.query({} as never, undefined as never),
    );
    expect(missingContext).toBeInstanceOf(InvalidConfigurationInputError);
    expect(missingContext.field).toBe("context");

    const invalidContext = { ...ADMIN_CONTEXT, correlationId: "" };
    const error = await captureConfigurationError(() =>
      configuration.settingsService.updateSetting(
        {
          tenantId: TENANT_ID,
          key: "ЗаголовокСистемы",
          expectedVersion: 1n,
          value: "SUP Pending",
        },
        invalidContext,
      ),
    );
    expect(error).toBeInstanceOf(InvalidConfigurationInputError);
    expect(error.field).toBe("context.correlationId");
  });

  test("optimistic conflict leaves state unchanged and records conflict evidence", async () => {
    const { configuration, settingsRepository, auditRepository } = createFixture();

    const error = await captureConfigurationError(() =>
      configuration.featureFlagService.updateFeatureFlag(
        {
          tenantId: TENANT_ID,
          key: "ИспользоватьПолнотекстовыйПоиск",
          expectedVersion: 7n,
          enabled: true,
        },
        ADMIN_CONTEXT,
      ),
    );

    expect(error).toBeInstanceOf(ConfigurationVersionConflictError);
    expect(error.code).toBe("VERSION_CONFLICT");
    const current = await settingsRepository.getFeatureFlag(TENANT_ID, "ИспользоватьПолнотекстовыйПоиск");
    expect(current?.version).toBe(0n);
    expect(current?.enabled).toBe(false);
    expect(await auditRepository.list()).toHaveLength(1);
    const events = await configuration.auditSink.query(
      { correlationId: "correlation-admin" },
      ADMIN_CONTEXT,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      outcome: "conflict",
      before: { version: "0", enabled: false },
      after: { applied: false },
    });
  });

  test("settings version conflict survives transactional state and audit rollback", async () => {
    const { configuration, settingsRepository, auditRepository } = createFixture();

    const error = await captureConfigurationError(() =>
      configuration.settingsService.updateSetting(
        {
          tenantId: TENANT_ID,
          key: "ЗаголовокСистемы",
          expectedVersion: 9n,
          value: "SUP Conflict",
        },
        ADMIN_CONTEXT,
      ),
    );

    expect(error).toBeInstanceOf(ConfigurationVersionConflictError);
    expect(error.code).toBe("VERSION_CONFLICT");
    expect((error as ConfigurationVersionConflictError).expectedVersion).toBe(9n);
    expect((await settingsRepository.getSetting(TENANT_ID, "ЗаголовокСистемы"))?.version).toBe(0n);
    expect(await auditRepository.list()).toHaveLength(1);
    const events = await configuration.auditSink.query(
      { correlationId: "correlation-admin" },
      ADMIN_CONTEXT,
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      action: "setting.update",
      entityType: "setting",
      entityId: "ЗаголовокСистемы",
      outcome: "conflict",
      before: { present: true, version: "0", valueType: "string" },
      after: { applied: false },
    });
  });

  test("explicit transactional fake rolls back state and audit together but retains post-rollback denial", async () => {
    const baseRepository = createInMemorySettingsRepository();
    const committedAuditRepository = createInMemoryAuditRepository();
    baseRepository.seedSetting({
      tenantId: TENANT_ID,
      key: "ЗаголовокСистемы",
      value: "SUP",
      version: 0n,
      source: {
        metadataType: SUP_SETTING_DEFINITIONS["ЗаголовокСистемы"].metadataType,
        metadataName: SUP_SETTING_DEFINITIONS["ЗаголовокСистемы"].metadataName,
      },
      updatedAt: NOW,
      updatedBy: "system",
    });
    let transactionEvents: Parameters<AuditRepository["append"]>[0][] = [];
    const transactionalSettingsRepository: SettingsRepository = Object.freeze({
      getSetting: baseRepository.getSetting.bind(baseRepository),
      saveSetting: baseRepository.saveSetting.bind(baseRepository),
      getFeatureFlag: baseRepository.getFeatureFlag.bind(baseRepository),
      saveFeatureFlag: baseRepository.saveFeatureFlag.bind(baseRepository),
      transaction: async <T>(
        auditRepository: AuditRepository,
        operation: (unit: ConfigurationWriteUnit) => Promise<T>,
      ): Promise<T> => {
        const committedSetting = await baseRepository.getSetting(TENANT_ID, "ЗаголовокСистемы");
        transactionEvents = [];
        try {
          return await operation({
            settings: {
              getSetting: baseRepository.getSetting.bind(baseRepository),
              saveSetting: baseRepository.saveSetting.bind(baseRepository),
            },
            featureFlags: {
              getFeatureFlag: baseRepository.getFeatureFlag.bind(baseRepository),
              saveFeatureFlag: baseRepository.saveFeatureFlag.bind(baseRepository),
            },
            audit: auditRepository,
          });
        } catch (error) {
          if (committedSetting !== undefined) {
            baseRepository.seedSetting(committedSetting);
          }
          transactionEvents = [];
          throw error;
        }
      },
    });
    const configuration = createConfigurationAudit({
      settingsRepository: transactionalSettingsRepository,
      auditRepository: committedAuditRepository,
      clock: FIXED_CLOCK,
    });

    const conflict = await captureConfigurationError(() =>
      configuration.settingsService.updateSetting(
        {
          tenantId: TENANT_ID,
          key: "ЗаголовокСистемы",
          expectedVersion: 4n,
          value: "SUP Conflict",
        },
        ADMIN_CONTEXT,
      ),
    );
    expect(conflict).toBeInstanceOf(ConfigurationVersionConflictError);
    expect(transactionEvents).toHaveLength(0);
    expect((await baseRepository.getSetting(TENANT_ID, "ЗаголовокСистемы"))?.version).toBe(0n);
    const conflictEvents = await configuration.auditSink.query({}, ADMIN_CONTEXT);
    expect(conflictEvents).toHaveLength(1);
    expect(conflictEvents[0]?.outcome).toBe("conflict");

    const denial = await captureConfigurationError(() =>
      configuration.settingsService.updateSetting(
        {
          tenantId: TENANT_ID,
          key: "ЗаголовокСистемы",
          expectedVersion: 0n,
          value: "SUP Denied",
        },
        DENIAL_AUDIT_CONTEXT,
      ),
    );
    expect(denial).toBeInstanceOf(ConfigurationPolicyViolationError);
    expect(denial.field).toBe("context.permissions");
    expect(transactionEvents).toHaveLength(0);
    expect((await baseRepository.getSetting(TENANT_ID, "ЗаголовокСистемы"))?.value).toBe("SUP");
    const denialEvents = await configuration.auditSink.query(
      { correlationId: "correlation-user" },
      ADMIN_CONTEXT,
    );
    expect(denialEvents).toHaveLength(1);
    expect(denialEvents[0]).toMatchObject({
      actorId: "user-1",
      tenantId: TENANT_ID,
      outcome: "denied",
      after: { applied: false },
    });
  });

  test("business timezone projects calendar dates without shifting stored UTC instants", async () => {
    const { configuration } = createFixture();
    const utcInstant = "2026-01-01T23:30:00.000Z";
    const clock = createBusinessClock({
      clock: FIXED_CLOCK,
      businessTimeZone: "Europe/Moscow",
      holidays: ["2026-01-02"],
    });

    expect(configuration.businessClock.timeZone).toBe("Europe/Moscow");
    expect(configuration.businessClock.businessTimeZone).toBe("Europe/Moscow");
    expect(clock.instant(utcInstant)).toBe(utcInstant);
    expect(clock.now()).toBe(NOW);
    const businessDate = clock.calendarDate(utcInstant);
    expect(businessDate).toEqual({
      year: 2026,
      month: 1,
      day: 2,
      dayOfWeek: 5,
    });
    expect(clock.isBusinessDay(businessDate)).toBe(false);
    expect(clock.addBusinessDays(businessDate, 1)).toEqual({
      year: 2026,
      month: 1,
      day: 5,
      dayOfWeek: 1,
    });
    expect(utcInstant).toBe("2026-01-01T23:30:00.000Z");
  });

  test("settings reject invalid values and logs never contain secret refs or actor metadata", async () => {
    const { configuration, messages } = createFixture();
    const invalid = await captureConfigurationError(() =>
      configuration.settingsService.updateSetting(
        {
          tenantId: TENANT_ID,
          key: "ПараметрыАдминистрированияИБ",
          expectedVersion: 0n,
          value: "synthetic-credential-value",
        },
        ADMIN_CONTEXT,
      ),
    );
    expect(invalid).toBeInstanceOf(InvalidConfigurationInputError);
    expect(invalid.field).toBe("value");
    expect(messages).toHaveLength(0);

    await configuration.settingsService.updateSetting(
      {
        tenantId: TENANT_ID,
        key: "ПараметрыАдминистрированияИБ",
        expectedVersion: 0n,
        value: OPAQUE_SECRET_REF_B,
      },
      ADMIN_CONTEXT,
    );

    const events = await configuration.auditSink.query({}, ADMIN_CONTEXT);
    expect(events).toHaveLength(1);
    expect(events[0]?.after).toEqual({
      present: true,
      version: "1",
      valueType: "secretRef",
    });
    const logs = messages.join("\n");
    expect(logs).not.toContain(OPAQUE_SECRET_REF_A);
    expect(logs).not.toContain(OPAQUE_SECRET_REF_B);
    expect(logs).not.toContain("synthetic-credential-value");
    expect(logs).not.toContain(ADMIN_CONTEXT.actorId);
    expect(logs).not.toContain(TENANT_ID);
    expect(logs).toContain(
      "[ConfigurationAudit][SettingsService][BLOCK_UPDATE_SETTING]",
    );
    expect(logs).toContain(
      "[ConfigurationAudit][AuditSink][BLOCK_APPEND_EVENT]",
    );
  });

  test("feature-flag validation rejects non-boolean values without mutation", async () => {
    const { configuration, settingsRepository } = createFixture();
    const error = await captureConfigurationError(() =>
      configuration.featureFlagService.updateFeatureFlag(
        {
          tenantId: TENANT_ID,
          key: "ИспользоватьПолнотекстовыйПоиск",
          expectedVersion: 0n,
          enabled: "true",
        } as unknown as Parameters<
          typeof configuration.featureFlagService.updateFeatureFlag
        >[0],
        ADMIN_CONTEXT,
      ),
    );
    expect(error).toBeInstanceOf(InvalidConfigurationInputError);
    expect(error.field).toBe("enabled");
    const current = await settingsRepository.getFeatureFlag(TENANT_ID, "ИспользоватьПолнотекстовыйПоиск");
    expect(current?.version).toBe(0n);
    expect(await configuration.auditSink.query({}, ADMIN_CONTEXT)).toHaveLength(0);
  });

  test("SUP 2.05 inventory is exactly 25 Constants and 7 FunctionalOptions without values", () => {
    expect(Object.keys(SUP_SETTING_DEFINITIONS)).toEqual([
      ...SUP_CONSTANT_NAMES,
    ]);
    expect(
      Object.values(SUP_SETTING_DEFINITIONS).map(
        ({ metadataName, valueType }) => [metadataName, valueType],
      ),
    ).toEqual(SUP_CONSTANT_TYPES.map(([name, valueType]) => [name, valueType]));
    expect(Object.keys(SUP_FEATURE_FLAG_DEFINITIONS)).toEqual([
      ...SUP_FUNCTIONAL_OPTION_NAMES,
    ]);

    for (const name of SUP_CONSTANT_NAMES) {
      const definition = SUP_SETTING_DEFINITIONS[name];
      expect(definition.metadataType).toBe("Constant");
      expect(definition.metadataName).toBe(name);
      expect(mapSupMetadataName("Constant", name)).toEqual({
        kind: "setting",
        key: name,
      });
    }
    for (const name of SUP_FUNCTIONAL_OPTION_NAMES) {
      const definition = SUP_FEATURE_FLAG_DEFINITIONS[name];
      expect(definition).toEqual({
        metadataType: "FunctionalOption",
        metadataName: name,
      });
      expect(mapSupMetadataName("FunctionalOption", name)).toEqual({
        kind: "featureFlag",
        key: name,
      });
    }

    expect(mapSupMetadataName("FunctionalOption", "ЗаголовокСистемы")).toBeUndefined();
    expect(mapSupMetadataName("Constant", "UnknownConstant")).toBeUndefined();

    for (const name of [
      "АдресатыПолученияОтчетаПоЖурналуРегистрации",
      "ЗаголовокСистемы",
      "КаталогХраненияФайлов",
    ] as const) {
      expect(SUP_SETTING_DEFINITIONS[name].stringQualifiers).toEqual({
        length: 0,
        allowedLength: "Variable",
      });
    }
    expect(SUP_SETTING_DEFINITIONS["ОтпускныеДни"].numberQualifiers).toEqual({
      digits: 10,
      fractionDigits: 0,
      allowedSign: "Nonnegative",
    });
    expect(SUP_SETTING_DEFINITIONS["СтавкаСтажера"].numberQualifiers).toEqual({
      digits: 12,
      fractionDigits: 2,
      allowedSign: "Nonnegative",
    });
    for (const name of [
      "КоэфицентБонуса1",
      "КоэфицентБонуса2",
      "КоэфицентБонуса3",
    ] as const) {
      expect(SUP_SETTING_DEFINITIONS[name].numberQualifiers).toEqual({
        digits: 5,
        fractionDigits: 3,
        allowedSign: "Nonnegative",
      });
    }
    for (const name of [
      "ГраницаБонусовНижняя",
      "ГраницаБонусовВерхняя",
    ] as const) {
      expect(SUP_SETTING_DEFINITIONS[name].numberQualifiers).toEqual({
        digits: 3,
        fractionDigits: 0,
        allowedSign: "Nonnegative",
      });
    }
    expect(
      SUP_SETTING_DEFINITIONS["ДатаПереходаОписанияДляРелизаВРФС"].dateQualifiers,
    ).toEqual({ dateFractions: "Date" });

    const forbiddenProperties = [
      "value",
      "defaultValue",
      "sourceValue",
      "password",
      "token",
      "credential",
      "credentials",
    ];
    for (const definition of [
      ...Object.values(SUP_SETTING_DEFINITIONS),
      ...Object.values(SUP_FEATURE_FLAG_DEFINITIONS),
    ]) {
      expect(
        Object.keys(definition).some((key) => forbiddenProperties.includes(key)),
      ).toBe(false);
    }
    const serialized = JSON.stringify({
      constants: SUP_SETTING_DEFINITIONS,
      functionalOptions: SUP_FEATURE_FLAG_DEFINITIONS,
    });
    expect(serialized).not.toContain(OPAQUE_SECRET_REF_A);
    expect(serialized).not.toContain(OPAQUE_SECRET_REF_B);
    expect(serialized).not.toMatch(
      /\b\d{5,16}:[A-Za-z0-9_-]{30,}\b|\bbearer\s+\S+/iu,
    );
  });

  test("file-storage enum references match canonical SUP names and invented values fail closed", async () => {
    const { configuration, settingsRepository } = createFixture();
    expect(FILE_STORAGE_ENUM_NAMES).toEqual(["НаДиске", "ВБазе"]);
    for (const [index, value] of [FILE_STORAGE_ON_DISK, FILE_STORAGE_IN_DATABASE].entries()) {
      settingsRepository.seedSetting({
        tenantId: TENANT_ID,
        key: "СпособХраненияФайлов",
        value,
        version: BigInt(index),
        source: {
          metadataType: SUP_SETTING_DEFINITIONS["СпособХраненияФайлов"].metadataType,
          metadataName: SUP_SETTING_DEFINITIONS["СпособХраненияФайлов"].metadataName,
        },
        updatedAt: NOW,
        updatedBy: "system",
      });
      const updated = await configuration.settingsService.updateSetting(
        {
          tenantId: TENANT_ID,
          key: "СпособХраненияФайлов",
          expectedVersion: BigInt(index),
          value: value === FILE_STORAGE_ON_DISK ? FILE_STORAGE_IN_DATABASE : FILE_STORAGE_ON_DISK,
        },
        ADMIN_CONTEXT,
      );
      expect(updated.value).toBe(value === FILE_STORAGE_ON_DISK ? FILE_STORAGE_IN_DATABASE : FILE_STORAGE_ON_DISK);
      expect(updated.version).toBe(BigInt(index + 1));
    }

    for (const inventedValue of [
      "ИзобретенноеХранение",
      "EnumRef.СпособыХраненияФайлов.Изобретенное",
      "ВБазе",
      "НаДиске",
      "EnumRef.ДругойСправочник.ВБазе",
    ]) {
      const error = await captureConfigurationError(() =>
        configuration.settingsService.updateSetting(
          {
            tenantId: TENANT_ID,
            key: "СпособХраненияФайлов",
            expectedVersion: 2n,
            value: inventedValue,
          },
          ADMIN_CONTEXT,
        ),
      );
      expect(error).toBeInstanceOf(InvalidConfigurationInputError);
      expect(error.field).toBe("value");
    }
    expect((await settingsRepository.getSetting(TENANT_ID, "СпособХраненияФайлов"))?.version).toBe(2n);
  });

  test("mapSupMetadataName rejects unsupported metadataType values", async () => {
    for (const invalidType of [
      "Reference",
      "Catalog",
      "Document",
      "constant",
      "",
      null,
      undefined,
      42,
      {},
    ]) {
      const error = await captureConfigurationError(async () =>
        mapSupMetadataName(invalidType as never, "ЗаголовокСистемы"),
      );
      expect(error).toBeInstanceOf(InvalidConfigurationInputError);
      expect(error.field).toBe("metadataType");
    }
  });

  test("audit append requires authenticated audit.write context and rejects forged evidence", async () => {
    const { configuration, auditRepository } = createFixture();
    const evidence = {
      action: "setting.update" as const,
      entityType: "setting" as const,
      entityId: "ЗаголовокСистемы",
      outcome: "success" as const,
      before: { version: "0" },
    };
    const missingContext = await captureConfigurationError(() =>
      configuration.auditSink.append(evidence, undefined as never),
    );
    expect(missingContext).toBeInstanceOf(InvalidConfigurationInputError);
    expect(missingContext.field).toBe("context");

    const forgedEvidence = {
      ...evidence,
      tenantId: OTHER_TENANT_ID,
      actorId: "forged-actor",
      actorType: "service",
      correlationId: "forged-correlation",
    };
    const forged = await captureConfigurationError(() =>
      configuration.auditSink.append(forgedEvidence as never, ADMIN_CONTEXT),
    );
    expect(forged).toBeInstanceOf(InvalidConfigurationInputError);
    expect(forged.field).toBe("auditEvent");

    const writeDenied = await captureConfigurationError(() =>
      configuration.auditSink.append(evidence, USER_CONTEXT),
    );
    expect(writeDenied).toBeInstanceOf(ConfigurationPolicyViolationError);
    expect(writeDenied.field).toBe("context.permissions");
    expect(writeDenied.message).toContain("audit.write");
    expect(await auditRepository.list()).toHaveLength(0);

    const event = await configuration.auditSink.append(evidence, ADMIN_CONTEXT);
    expect(event).toMatchObject({
      tenantId: TENANT_ID,
      actorId: ADMIN_CONTEXT.actorId,
      actorType: ADMIN_CONTEXT.actorType,
      correlationId: ADMIN_CONTEXT.correlationId,
    });
    expect(JSON.stringify(event)).not.toContain(OTHER_TENANT_ID);
    expect(JSON.stringify(event)).not.toContain("forged-actor");
  });

  test("audit append rejects mismatched action and entity pairs", async () => {
    const { configuration, auditRepository } = createFixture();
    const error = await captureConfigurationError(() =>
      configuration.auditSink.append(
        {
          action: "setting.update",
          entityType: "feature_flag",
          entityId: "ИспользоватьПолнотекстовыйПоиск",
          outcome: "success",
        } as never,
        ADMIN_CONTEXT,
      ),
    );
    expect(error).toBeInstanceOf(InvalidConfigurationInputError);
    expect(error.field).toBe("auditEvent.entityType");
    expect(await auditRepository.list()).toHaveLength(0);
  });

  test("audit query requires authenticated audit.read permission and enforces tenant scope", async () => {
    const { configuration, auditRepository } = createFixture();
    await configuration.auditSink.append(
      {
        action: "setting.update",
        entityType: "setting",
        entityId: "ЗаголовокСистемы",
        outcome: "success",
      },
      ADMIN_CONTEXT,
    );
    await auditRepository.append({
      tenantId: OTHER_TENANT_ID,
      actorId: "admin-2",
      actorType: "user",
      action: "setting.update",
      entityType: "setting",
      entityId: "ЗаголовокСистемы",
      correlationId: "correlation-other-tenant",
      outcome: "success",
      occurredAt: NOW,
    });

    const missingContext = await captureConfigurationError(() =>
      configuration.auditSink.query({} as never, undefined as never),
    );
    expect(missingContext).toBeInstanceOf(InvalidConfigurationInputError);
    expect(missingContext.field).toBe("context");

    const readDenied = await captureConfigurationError(() =>
      configuration.auditSink.query({}, USER_CONTEXT),
    );
    expect(readDenied).toBeInstanceOf(ConfigurationPolicyViolationError);
    expect(readDenied.field).toBe("context.permissions");
    expect(readDenied.message).toContain("audit.read");

    const crossTenantFilter = await captureConfigurationError(() =>
      configuration.auditSink.query(
        { tenantId: OTHER_TENANT_ID } as never,
        ADMIN_CONTEXT,
      ),
    );
    expect(crossTenantFilter).toBeInstanceOf(InvalidConfigurationInputError);
    expect(crossTenantFilter.field).toBe("query");

    const tenantAEvents = await configuration.auditSink.query({}, ADMIN_CONTEXT);
    expect(tenantAEvents).toHaveLength(1);
    expect(tenantAEvents[0]?.tenantId).toBe(TENANT_ID);
    const tenantBEvents = await configuration.auditSink.query({}, OTHER_TENANT_ADMIN_CONTEXT);
    expect(tenantBEvents).toHaveLength(1);
    expect(tenantBEvents[0]?.tenantId).toBe(OTHER_TENANT_ID);
  });

  test("cross-tenant settings and feature mutations report tenant scope denial without changing either tenant", async () => {
    const { configuration, settingsRepository, auditRepository } = createFixture();
    settingsRepository.seedSetting({
      tenantId: OTHER_TENANT_ID,
      key: "ЗаголовокСистемы",
      value: "Other Tenant",
      version: 0n,
      source: {
        metadataType: SUP_SETTING_DEFINITIONS["ЗаголовокСистемы"].metadataType,
        metadataName: SUP_SETTING_DEFINITIONS["ЗаголовокСистемы"].metadataName,
      },
      updatedAt: NOW,
      updatedBy: "system",
    });
    settingsRepository.seedFeatureFlag({
      tenantId: OTHER_TENANT_ID,
      key: "ИспользоватьПолнотекстовыйПоиск",
      enabled: false,
      version: 0n,
      source: SUP_FEATURE_FLAG_DEFINITIONS["ИспользоватьПолнотекстовыйПоиск"],
      updatedAt: NOW,
      updatedBy: "system",
    });

    const settingError = await captureConfigurationError(() =>
      configuration.settingsService.updateSetting(
        {
          tenantId: OTHER_TENANT_ID,
          key: "ЗаголовокСистемы",
          expectedVersion: 0n,
          value: "Forged Tenant Value",
        },
        ADMIN_CONTEXT,
      ),
    );
    expect(settingError.code).toBe("CONFIGURATIONAUDIT_POLICY_VIOLATION");
    expect(settingError.field).toBe("tenant");
    expect(settingError.message).toContain("authenticated tenant context");
    expect(settingError.message).not.toContain("administrator role");

    const featureError = await captureConfigurationError(() =>
      configuration.featureFlagService.updateFeatureFlag(
        {
          tenantId: OTHER_TENANT_ID,
          key: "ИспользоватьПолнотекстовыйПоиск",
          expectedVersion: 0n,
          enabled: true,
        },
        ADMIN_CONTEXT,
      ),
    );
    expect(featureError.code).toBe("CONFIGURATIONAUDIT_POLICY_VIOLATION");
    expect(featureError.field).toBe("tenant");
    expect(featureError.message).toContain("authenticated tenant context");
    expect(featureError.message).not.toContain("administrator role");

    expect((await settingsRepository.getSetting(OTHER_TENANT_ID, "ЗаголовокСистемы"))?.value).toBe("Other Tenant");
    expect((await settingsRepository.getFeatureFlag(OTHER_TENANT_ID, "ИспользоватьПолнотекстовыйПоиск"))?.enabled).toBe(false);
    expect(await auditRepository.list()).toHaveLength(0);
  });

  test("state rolls back when audit append fails inside the mutation transaction", async () => {
    const settingsRepository = createInMemorySettingsRepository();
    settingsRepository.seedFeatureFlag({
      tenantId: TENANT_ID,
      key: "ИспользоватьПолнотекстовыйПоиск",
      enabled: false,
      version: 0n,
      source: SUP_FEATURE_FLAG_DEFINITIONS["ИспользоватьПолнотекстовыйПоиск"],
      updatedAt: NOW,
      updatedBy: "system",
    });
    const failingAuditRepository: AuditRepository = Object.freeze({
      append: async () => {
        throw new Error("synthetic-audit-failure");
      },
      list: async () => Object.freeze([]),
    });
    const messages: string[] = [];
    const configuration = createConfigurationAudit({
      settingsRepository,
      auditRepository: failingAuditRepository,
      clock: FIXED_CLOCK,
      logger: { info: (message) => messages.push(message) },
    });

    await expect(
      configuration.featureFlagService.updateFeatureFlag(
        {
          tenantId: TENANT_ID,
          key: "ИспользоватьПолнотекстовыйПоиск",
          expectedVersion: 0n,
          enabled: true,
        },
        ADMIN_CONTEXT,
      ),
    ).rejects.toThrow("synthetic-audit-failure");

    const current = await settingsRepository.getFeatureFlag(TENANT_ID, "ИспользоватьПолнотекстовыйПоиск");
    expect(current?.version).toBe(0n);
    expect(current?.enabled).toBe(false);
    expect(messages).toEqual([
      `${CONFIGURATION_AUDIT_LOG_MARKERS.appendEvent} outcome=success`,
    ]);
  });

  test("feature-flag success audit uses the transaction-bound repository and rolls back with state", async () => {
    const baseRepository = createInMemorySettingsRepository();
    baseRepository.seedFeatureFlag({
      tenantId: TENANT_ID,
      key: "ИспользоватьПолнотекстовыйПоиск",
      enabled: false,
      version: 0n,
      source: SUP_FEATURE_FLAG_DEFINITIONS["ИспользоватьПолнотекстовыйПоиск"],
      updatedAt: NOW,
      updatedBy: "system",
    });
    const committedAuditRepository = createInMemoryAuditRepository();
    const failingUnitAudit: AuditRepository = Object.freeze({
      append: async () => {
        throw new Error("unit-audit-failure");
      },
      list: async () => Object.freeze([]),
    });
    const transactionalRepository: SettingsRepository = Object.freeze({
      getSetting: baseRepository.getSetting.bind(baseRepository),
      saveSetting: baseRepository.saveSetting.bind(baseRepository),
      getFeatureFlag: baseRepository.getFeatureFlag.bind(baseRepository),
      saveFeatureFlag: baseRepository.saveFeatureFlag.bind(baseRepository),
      transaction: async <T>(
        _auditRepository: AuditRepository,
        operation: (unit: ConfigurationWriteUnit) => Promise<T>,
      ): Promise<T> => {
        const before = await baseRepository.getFeatureFlag(
          TENANT_ID,
          "ИспользоватьПолнотекстовыйПоиск",
        );
        try {
          return await operation({
            settings: {
              getSetting: baseRepository.getSetting.bind(baseRepository),
              saveSetting: baseRepository.saveSetting.bind(baseRepository),
            },
            featureFlags: {
              getFeatureFlag: baseRepository.getFeatureFlag.bind(baseRepository),
              saveFeatureFlag: baseRepository.saveFeatureFlag.bind(baseRepository),
            },
            audit: failingUnitAudit,
          });
        } catch (error) {
          if (before !== undefined) {
            baseRepository.seedFeatureFlag(before);
          }
          throw error;
        }
      },
    });
    const configuration = createConfigurationAudit({
      settingsRepository: transactionalRepository,
      auditRepository: committedAuditRepository,
      clock: FIXED_CLOCK,
    });

    await expect(
      configuration.featureFlagService.updateFeatureFlag(
        {
          tenantId: TENANT_ID,
          key: "ИспользоватьПолнотекстовыйПоиск",
          expectedVersion: 0n,
          enabled: true,
        },
        ADMIN_CONTEXT,
      ),
    ).rejects.toThrow("unit-audit-failure");

    const current = await baseRepository.getFeatureFlag(
      TENANT_ID,
      "ИспользоватьПолнотекстовыйПоиск",
    );
    expect(current?.version).toBe(0n);
    expect(current?.enabled).toBe(false);
    expect(await committedAuditRepository.list()).toHaveLength(0);
  });
});
