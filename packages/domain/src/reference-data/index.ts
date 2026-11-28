// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage SUP enumerations, dictionaries, predefined values, custom properties and status metadata.
// SCOPE: Canonical 38-enum catalogue transcribed from the read-only SUP 2.05 dump (ordered values,
//        Russian labels, source UUIDs); strict enum/value lookup; five separate status dictionaries;
//        hierarchical dictionaries with cycle rejection; owner-isolated predefined value registry;
//        typed schema-less custom property sets. All persistence, clock and logging are injected.
// DEPENDS: M-002 (data primitives/conventions), M-004 (clock and safe-logger conventions),
//          M-005 (source UUID crosswalk evidence). No direct PostgreSQL, filesystem or Node-only
//          imports; the module is browser/server neutral.
// LINKS: docs/modules/M-014.xml, docs/verification/V-M-014.xml, UC-002, UC-018, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ReferenceDataError/ReferenceDataErrorCode — typed, closed, runtime-frozen failure surface.
// EnumValueDefinition/EnumDefinition/EnumCatalog — immutable canonical enum catalogue and strict lookup.
// CANONICAL_ENUM_COUNT/CANONICAL_ENUM_VALUE_COUNT — enforced 38-enum/174-value source parity constants.
// createEnumCatalog — build the exact 38-enum catalogue; fail closed on unknown enum/value ids.
// StatusDictionaryKind/StatusDictionaryService — five distinct task/RFC/project/release/calculation dictionaries.
// createStatusDictionaryService — resolve a status only inside its own source enum.
// DictionaryRecord/DictionaryNode/DictionaryRepository/HierarchicalDictionaryService — ordered hierarchies.
// createHierarchicalDictionaryService — parent/child ordering, path/descendant traversal, cycle rejection.
// PredefinedValueRecord/PredefinedValueRepository/PredefinedValueRegistry — owner-scoped preset registry.
// createPredefinedValueRegistry — resolve/remove presets; reject unknown or removed references.
// CustomPropertyDefinitionRecord/CustomPropertyValueRecord — typed schema-less custom property set.
// CustomPropertyRepository/CustomPropertyService — define/validate/store values isolated by owner.
// createCustomPropertyService — string/number/boolean/date/enumRef validation with typed errors.
// ReferenceCatalogService/createReferenceCatalogService — composition root for a ReferenceData instance.
// createInMemory*Repository — adapter-neutral in-memory stores used by tests and local composition.
// createSystemClock/createNoopReferenceDataLogger — safe default wiring (no secrets are logged).
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-014 initial implementation. Transcribed all 38 SUP enums / 174 ordered values with
//            Russian synonyms and 1C source UUIDs from sup_conf_xml/Configuration.xml and
//            sup_conf_xml/Enums/*.xml; added status dictionaries, hierarchies, predefined values,
//            typed custom properties, required markers and parity tests (index.test.ts, V-M-014).
// 2026-11-28 | M-014 review remediation: predefined list() now shares the targetStillExists rule so
//            stale targets never surface; error-code and custom-property-type exports are frozen;
//            CANONICAL_ENUM_VALUE_COUNT is enforced during source indexing; marker tests clear the
//            construction log and assert exact success/rejection messages.
// END_CHANGE_SUMMARY

/** Exact number of enums declared by the SUP 2.05 configuration dump. */
export const CANONICAL_ENUM_COUNT = 38;

/** Exact number of enum values declared by the SUP 2.05 configuration dump. */
export const CANONICAL_ENUM_VALUE_COUNT = 174;

/** Fixed, secret-free log marker required by V-M-014 for enum validation. */
export const ENUM_VALIDATE_MARKER = '[ReferenceData][EnumCatalog][BLOCK_VALIDATE_ENUM]';

/** Fixed, secret-free log marker required by V-M-014 for predefined value resolution. */
export const PREDEFINED_RESOLVE_MARKER =
  '[ReferenceData][PredefinedValueRegistry][BLOCK_RESOLVE_VALUE]';

/** Additional secret-free marker for custom property validation branches. */
export const CUSTOM_PROPERTY_VALIDATE_MARKER =
  '[ReferenceData][CustomPropertyService][BLOCK_VALIDATE_PROPERTY]';

export const REFERENCE_DATA_ERROR_CODES = Object.freeze([
  'REFERENCEDATA_INVALID_INPUT',
  'REFERENCEDATA_POLICY_VIOLATION',
  'UNKNOWN_ENUM',
  'UNKNOWN_ENUM_VALUE',
  'UNKNOWN_STATUS_DICTIONARY',
  'STATUS_VALUE_NOT_IN_DICTIONARY',
  'DICTIONARY_NOT_FOUND',
  'DICTIONARY_ALREADY_EXISTS',
  'DICTIONARY_NODE_NOT_FOUND',
  'DICTIONARY_NODE_EXISTS',
  'DICTIONARY_PARENT_NOT_FOUND',
  'DICTIONARY_CYCLE',
  'PREDEFINED_OWNER_NOT_FOUND',
  'PREDEFINED_VALUE_NOT_FOUND',
  'PREDEFINED_VALUE_EXISTS',
  'PREDEFINED_VALUE_REMOVED',
  'CUSTOM_PROPERTY_DEFINITION_NOT_FOUND',
  'CUSTOM_PROPERTY_DEFINITION_EXISTS',
  'CUSTOM_PROPERTY_TYPE_MISMATCH',
  'CUSTOM_PROPERTY_ENUM_REF_NOT_FOUND',
  'CUSTOM_PROPERTY_VALUE_NOT_FOUND',
  'CUSTOM_PROPERTY_REQUIRED_MISSING',
] as const);

export type ReferenceDataErrorCode = (typeof REFERENCE_DATA_ERROR_CODES)[number];

/** Typed ReferenceData failure. Details carry metadata only (names/codes), never payload values. */
export class ReferenceDataError extends Error {
  readonly code: ReferenceDataErrorCode;
  readonly details: Readonly<Record<string, string>>;

  constructor(
    code: ReferenceDataErrorCode,
    message: string,
    details: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = 'ReferenceDataError';
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

export function isReferenceDataError(value: unknown): value is ReferenceDataError {
  return value instanceof ReferenceDataError;
}

export interface ReferenceDataClock {
  now(): Date;
}

export interface ReferenceDataLogger {
  info(message: string): void;
  warn(message: string): void;
}

export function createSystemClock(): ReferenceDataClock {
  return Object.freeze({ now: (): Date => new Date() });
}

export function createNoopReferenceDataLogger(): ReferenceDataLogger {
  return Object.freeze({
    info: (_message: string): void => {},
    warn: (_message: string): void => {},
  });
}

function fail(
  code: ReferenceDataErrorCode,
  message: string,
  details: Readonly<Record<string, string>> = {},
): ReferenceDataError {
  return new ReferenceDataError(code, message, details);
}

function assertNonEmpty(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw fail('REFERENCEDATA_INVALID_INPUT', `Reference data field "${field}" must be a non-empty string.`, {
      field,
    });
  }
  return value;
}

function compareCodes(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

// ---------------------------------------------------------------------------
// Canonical enum catalogue
// ---------------------------------------------------------------------------

/** Raw source shape of one enum value as transcribed from the 1C dump. */
export interface RawEnumValueDefinition {
  readonly name: string;
  readonly label: string;
  readonly sourceUuid: string;
}

/** Raw source shape of one enum as transcribed from the 1C dump. */
export interface RawEnumDefinition {
  readonly name: string;
  readonly label: string;
  readonly sourceUuid: string;
  readonly values: readonly RawEnumValueDefinition[];
}

const SUP_ENUM_SOURCE: readonly RawEnumDefinition[] = [
  {
    name: "ВидНастройкиАутентификацииSMTP",
    label: "Вид настройки аутентификации SMTP",
    sourceUuid: "62d1ded0-fc4a-4c5e-a59c-b565f382fb73",
    values: [
      { name: "Нет", label: "Нет", sourceUuid: "e6bb92b8-d11d-4d15-9d22-c6ee18e4c929" },
      { name: "ПолучатьССервера", label: "Получать с сервера", sourceUuid: "dcc72ba4-4733-4965-85b4-fb70d7d54685" },
      { name: "РучнаяНастройка", label: "Ручная настройка", sourceUuid: "637ce4ad-bca6-4448-b9ef-7e7b444bc3b6" },
    ],
  },
  {
    name: "ВидСодержимогоВходящегоПисьма",
    label: "Вид содержимого входящего письма",
    sourceUuid: "c8176eec-4418-4d27-9493-4ba74d0a4b83",
    values: [
      { name: "Текст", label: "Текст", sourceUuid: "c13ead4d-94a8-47a3-98df-06c62d3dbb1c" },
      { name: "HTML", label: "HTML", sourceUuid: "565765e8-be8e-487c-88a8-c3ab8d801a3c" },
    ],
  },
  {
    name: "ПоддержкаРазработка",
    label: "Поддержка разработка",
    sourceUuid: "86453da1-6943-4232-9db0-0e5b43957181",
    values: [
      { name: "Поддержка", label: "Поддержка", sourceUuid: "babb2bbc-5184-4751-9e0a-0af7ea33eddb" },
      { name: "Разработка", label: "Разработка", sourceUuid: "679eb496-30d9-4918-becf-7ce377980c56" },
    ],
  },
  {
    name: "ПолФизическогоЛица",
    label: "Пол физического лица",
    sourceUuid: "c35904cf-4954-434e-96fd-5ca537a88c66",
    values: [
      { name: "Мужской", label: "Мужской", sourceUuid: "5545798f-72dc-4630-a5ba-88039f4bfe3c" },
      { name: "Женский", label: "Женский", sourceUuid: "f293ac4b-91ed-4c97-90b3-bfe98c983a0f" },
    ],
  },
  {
    name: "ПраваНаСервере",
    label: "Права на сервере",
    sourceUuid: "7a7cbc3c-0722-49d3-8a38-b3ddf5a48bb5",
    values: [
      { name: "Администратор", label: "Администратор", sourceUuid: "b4ad609d-a0c5-491b-9cb0-6a2d1f01ba65" },
      { name: "Пользователь", label: "Пользователь", sourceUuid: "5164fe17-9e2e-4ca3-86f1-5e83795aa981" },
      { name: "Клиент", label: "Клиент", sourceUuid: "57d8edc6-f8ce-417d-90c1-d2b0b766e8d7" },
    ],
  },
  {
    name: "ПриоритетыЗадач",
    label: "Приоритеты задач",
    sourceUuid: "1c9a6dff-ec08-4b44-9e07-59a032d53026",
    values: [
      { name: "Высокий", label: "1", sourceUuid: "72631e14-ed36-43f1-9298-34d292c20f2b" },
      { name: "Нормальный", label: "2", sourceUuid: "ee173931-2d86-4b10-974f-9bf9812d3f67" },
      { name: "Низкий", label: "3", sourceUuid: "a860fbd1-b961-4029-9711-ec27d8b0eb2f" },
      { name: "Отложено", label: "4", sourceUuid: "6b71c84e-b02a-4eaa-b7bc-dfb0d4978ab1" },
    ],
  },
  {
    name: "ПричиныАннулированияЗадачи",
    label: "Причины аннулирования задачи",
    sourceUuid: "1203674a-fc90-45cc-84d7-9c74ffb3fbb5",
    values: [
      { name: "ОшибкаПроекта", label: "Ошибка проекта", sourceUuid: "545bbcbf-bd8f-4736-9216-62c345eb3bd8" },
      { name: "ОтказКлиента", label: "Отказ клиента", sourceUuid: "6feeb217-b778-4919-bad0-2cb8f93f9be5" },
      { name: "Дубль", label: "Дубль", sourceUuid: "1bac60eb-cdd4-4296-8b1d-5f0f936dec61" },
      { name: "ТехническиНевозможно", label: "Технически невозможно", sourceUuid: "85d8e922-6e1a-4e9a-a925-14da28e63df0" },
      { name: "МоральноУстарела", label: "Морально устарела", sourceUuid: "d27f6960-b2cc-40e6-8dbe-917438785c32" },
      { name: "НайденаАльтернатива", label: "Найдена альтернатива", sourceUuid: "0843e7b3-9ad0-4193-9f23-eef5c86bbabd" },
    ],
  },
  {
    name: "СпособыУстановкиВремениНапоминания",
    label: "Способы установки времени напоминания",
    sourceUuid: "1b27eb77-d535-43a5-8ae1-fa2fec15d92c",
    values: [
      { name: "ВУказанноеВремя", label: "В указанное время", sourceUuid: "7743fe24-b941-4dad-bc76-05fb6b26b1d7" },
      { name: "ОтносительноТекущегоВремени", label: "Относительно текущего времени", sourceUuid: "5bf2da0d-f318-4036-9234-8a3a6eca88b2" },
      { name: "ОтносительноВремениПредмета", label: "Относительно времени предмета", sourceUuid: "288525fc-d3fa-4c8e-a1d7-d2d1ef4cd0ef" },
      { name: "Периодически", label: "Периодически", sourceUuid: "c3634571-6fe5-45ab-9362-161305eef661" },
    ],
  },
  {
    name: "СтатусыЗадания",
    label: "Статусы задания",
    sourceUuid: "ff6a4cd6-4938-49d7-951c-0bc77d79b6fb",
    values: [
      { name: "Новый", label: "Новый", sourceUuid: "a97592f8-2dca-4f82-bc6e-a6f008dd6fec" },
      { name: "ВРаботе", label: "В работе", sourceUuid: "498760fe-b21b-46b0-91d5-b46a1a2b119d" },
      { name: "Выполнен", label: "Выполнен", sourceUuid: "984547ca-5ab8-44f6-9adb-f47a9130dfe5" },
      { name: "Просрочен", label: "Просрочен", sourceUuid: "3dc88a25-4f9b-4384-a159-82850393cd43" },
      { name: "Удален", label: "Удален", sourceUuid: "203fd06c-2b8b-44c3-84fb-8fba2912e952" },
      { name: "Возвращен", label: "Возвращен", sourceUuid: "7e52ee73-ea48-4efa-acb4-c30a1df05048" },
    ],
  },
  {
    name: "СтатусыЗадач",
    label: "Статусы задач",
    sourceUuid: "08998a56-4454-4c80-a865-4703ba70eff9",
    values: [
      { name: "Черновик", label: "Черновик", sourceUuid: "d5898e25-ea2f-44e4-aa31-a98ec6347273" },
      { name: "ПостановкаЗадачи", label: "Постановка задачи", sourceUuid: "c9a75f88-f5bd-4047-976f-28dc7d230609" },
      { name: "ТребуютсяУточнения", label: "Требуются уточнения", sourceUuid: "dac1fcfd-0f75-43f4-a767-f61e9a29c4be" },
      { name: "ВРаботе", label: "В работе", sourceUuid: "d169ed83-d2b6-4ef5-a554-0c519aafd752" },
      { name: "Тестирование", label: "Тестирование", sourceUuid: "2d54ee48-e7f3-40b0-bb01-f46e52476fd2" },
      { name: "Выполняется", label: "Выполняется", sourceUuid: "c3460f26-5661-4dfd-b21c-cfabde36434d" },
      { name: "Проверена", label: "Проверена", sourceUuid: "1510c577-0d60-450e-8db8-a06664c3f246" },
      { name: "УКлиента", label: "У клиента", sourceUuid: "68f5e986-5320-4957-b88b-d4398fa4dbba" },
      { name: "ОдобреннаНаТесте", label: "Одобрена на тесте", sourceUuid: "d276228d-c8c5-450b-8e19-e54fc7d4ba7b" },
      { name: "Сделано", label: "Сделано", sourceUuid: "cad5212b-0265-49c8-8c20-55358f6b3f90" },
      { name: "Закрыто", label: "Закрыто", sourceUuid: "92cd3b26-562a-48fe-b1bf-71d0a7cbae71" },
      { name: "Аннулирована", label: "Аннулирована", sourceUuid: "cdf317fa-2f5d-4719-a4e5-f9669b9bdbf3" },
    ],
  },
  {
    name: "СтатусыИнцидента",
    label: "Новые статусы RFC",
    sourceUuid: "27abf02c-9efc-4496-bd11-d85eeacb33b9",
    values: [
      { name: "ВПостановке", label: "Черновик", sourceUuid: "e1f309aa-7342-4f79-9862-583a3af2c1ae" },
      { name: "НаСогласованииМС", label: "На согласовании у МС", sourceUuid: "0060c76a-c8a6-4c42-8009-4a8f96010314" },
      { name: "НаОценке", label: "На оценке", sourceUuid: "3b3219d6-71ab-4c84-a596-f83a4bf5337d" },
      { name: "СогласованиеБюджета", label: "Согласование бюджета", sourceUuid: "34d467bb-ad17-4b0e-810f-19881c709d0e" },
      { name: "ВРаботе", label: "Исполнение", sourceUuid: "7bedb0fd-09c1-47cc-94c6-082c81a82df0" },
      { name: "ОжидаетРелиз", label: "Ожидает релиз", sourceUuid: "be0dcc20-fcdc-4aa9-925e-cb9a477161a0" },
      { name: "Сделан", label: "Ожидается оплата", sourceUuid: "db4494b2-5006-4313-b776-5a9f15b8548c" },
      { name: "Закрыт", label: "Закрыт", sourceUuid: "7f09b29a-4e0f-4d96-b084-4146de0a737f" },
      { name: "Аннулирован", label: "Отклонен", sourceUuid: "3947af3d-08f7-44a9-851c-69b24a3dbad9" },
      { name: "Отложен", label: "Отложен", sourceUuid: "c3eb613f-551f-4018-afa8-e36ce07e62b2" },
    ],
  },
  {
    name: "СтатусыПроблемы",
    label: "Статусы проблемы",
    sourceUuid: "40f6b76c-677e-47f4-b284-8c9648fbdc89",
    values: [
      { name: "Формализация", label: "Формализация", sourceUuid: "2b0808ca-b29d-4c02-9e33-4149ba47ed09" },
      { name: "ОжиданиеРешения", label: "Ожидание решения", sourceUuid: "1dca2118-df0a-407e-bdfd-50eb9f63fa88" },
      { name: "Устраняется", label: "Устраняется", sourceUuid: "cec2d6a2-d153-4cc4-b0f3-b0bbcb3e0c5f" },
      { name: "Решена", label: "Решена", sourceUuid: "546d2fbf-f281-4a05-a987-de6237566f30" },
    ],
  },
  {
    name: "СтатусыПроекта",
    label: "Статусы проекта",
    sourceUuid: "263adcae-5398-4d63-b32b-809325ec9795",
    values: [
      { name: "Новый", label: "Первый контакт", sourceUuid: "36844e90-3a86-4b2e-8485-70fb9864f48d" },
      { name: "Презентация", label: "Презентация", sourceUuid: "e7dd516a-9c1a-4d2c-8cba-6ce1ec49d4cc" },
      { name: "ВРаботе", label: "В работе", sourceUuid: "700804ac-05fa-4e47-9fc9-3463fc28af28" },
      { name: "ЖдемОплату", label: "Ждем оплату", sourceUuid: "411ed16d-52e2-4a6d-8f97-76adbeacfcea" },
      { name: "Сдан", label: "Сдан", sourceUuid: "726efa29-d60f-4605-a31e-45d6c2cc4841" },
      { name: "Закрыт", label: "Закрыт", sourceUuid: "15c2f868-5f8b-42c2-9a73-b10412c71778" },
      { name: "Расторгнут", label: "Расторгнут", sourceUuid: "99ffbd00-78bc-4c2c-a970-1da462245b25" },
    ],
  },
  {
    name: "СтатусыРасчетов",
    label: "Статусы расчетов",
    sourceUuid: "ab796b2f-85fb-4a05-bfc3-741b96d4bbee",
    values: [
      { name: "Черновик", label: "Черновик", sourceUuid: "7ae1ae6b-b8e4-48dd-b571-c00ed26faba8" },
      { name: "Согласование", label: "Согласование", sourceUuid: "26db6ad1-68fb-42c7-8fd5-6732ba899365" },
      { name: "Согласован", label: "Согласован", sourceUuid: "66fb230d-1c73-4595-9d41-6881ddbdc50a" },
      { name: "ВыставленСчет", label: "Выставлен счет", sourceUuid: "517f5a4d-e1ba-489b-8031-8d8007b84afa" },
      { name: "Оплачен", label: "Оплачен", sourceUuid: "f44f0a08-2e5b-4813-a69a-5589f8234b3d" },
      { name: "НеОплачен", label: "Не оплачен", sourceUuid: "25b7c9bf-7231-472a-836f-7c1e6fe2ca4a" },
    ],
  },
  {
    name: "СтатусыРасчетовСотр",
    label: "Статусы расчетов сотр",
    sourceUuid: "1b184e0c-b28e-4fb3-b31e-e3057e550e1d",
    values: [
      { name: "НаПроверке", label: "На проверке", sourceUuid: "9a8dd758-2474-4b1c-8b69-206c0488b8cf" },
      { name: "Согласование", label: "Согласование", sourceUuid: "da4d4205-2643-4e6a-b003-d22dc0295b89" },
      { name: "Согласован", label: "Согласован", sourceUuid: "4941a1df-f353-4845-b125-ba05910a8c3b" },
      { name: "ДеньгиПереведены", label: "Деньги переведены", sourceUuid: "07ae39ec-b338-4dcf-a063-cbd2b91ba8d5" },
      { name: "ОплатаПодтверждена", label: "Оплата подтверждена", sourceUuid: "22aa68d5-0df7-434d-9c5f-6f0b8286b5bc" },
    ],
  },
  {
    name: "СтатусыРелизов",
    label: "Статусы релизов",
    sourceUuid: "5f98da16-9506-4f0d-ac42-2c99f071e4b0",
    values: [
      { name: "Планируется", label: "Планируется", sourceUuid: "6d86487f-5410-42ee-a9db-0afdef340cee" },
      { name: "Аналитика", label: "Аналитика", sourceUuid: "26aea95b-a12e-4128-8db6-493eb0b48377" },
      { name: "ВРаботе", label: "В работе", sourceUuid: "cb16eec4-df6a-4279-861e-c12d4e7fb157" },
      { name: "ВИнтегральномТестировании", label: "В интегральном тестировании", sourceUuid: "27f8fc93-8009-4bf0-a799-c21bf20c9329" },
      { name: "НаРабочей", label: "На рабочей", sourceUuid: "e0d9fd8f-99fe-4306-a234-f18c98529dab" },
    ],
  },
  {
    name: "ТипыДоговора",
    label: "Типы договора",
    sourceUuid: "992b22ec-93d7-4751-9476-497b230b55eb",
    values: [
      { name: "Разработка1С", label: "Разработка 1С", sourceUuid: "6bf113ee-9ef6-45b3-92aa-70bb07447509" },
      { name: "РазработкаСайта", label: "Разработка сайта", sourceUuid: "58e05662-a90a-414b-912e-e175e3993bb6" },
      { name: "ПродвижениеSEO", label: "Продвижение SEO", sourceUuid: "b41fe865-7083-4ccd-9257-eab62daf04fe" },
      { name: "Консультация", label: "Консультация", sourceUuid: "17883c73-6cf4-49d1-b20e-8b574975339f" },
      { name: "Дизайн", label: "Дизайн", sourceUuid: "1c356a13-ce13-44c6-9daa-b839ba6d204b" },
      { name: "Прочее", label: "Прочее", sourceUuid: "a15f0d1b-8993-4693-8a6d-f6173500b3b8" },
      { name: "Техподдержка", label: "Техподдержка", sourceUuid: "ad01e22a-ced2-42f0-8b6c-ee04367c50f0" },
    ],
  },
  {
    name: "ТипыЗадач",
    label: "Типы задач",
    sourceUuid: "20a23556-b84f-4112-b52d-bc8d1d736421",
    values: [
      { name: "Разработка", label: "Разработка", sourceUuid: "6826f682-1a49-43f5-bf44-8e3e2cc4f5f5" },
      { name: "Баг", label: "Инцидент", sourceUuid: "bfcc7cea-f7f6-4747-9cba-39370071e929" },
      { name: "Администрирование", label: "Администрирование", sourceUuid: "1eb2a116-9f85-4ec0-bfde-9ce8f834bcfd" },
      { name: "Консультация", label: "Консультация", sourceUuid: "0a686409-c7c6-4eea-9c88-211fc44e53eb" },
      { name: "Аналитика", label: "Аналитика", sourceUuid: "c4f8175b-e137-475d-8cbe-d6a6d42165e7" },
      { name: "СистемноеАдминистрирование", label: "Системное администрирование", sourceUuid: "0e616d0e-8bc5-4f8d-b9cf-3e7e734799de" },
      { name: "Встреча", label: "Встреча", sourceUuid: "58cfd65d-189c-4514-be07-8747cde3ca68" },
      { name: "Интервью", label: "Интервью", sourceUuid: "d826ec10-1ec5-403b-b00b-9fe454cae7a3" },
      { name: "Другое", label: "Другое", sourceUuid: "651a9a41-5077-445e-b7e9-2d89db0720a0" },
    ],
  },
  {
    name: "ТипыКонсультаций",
    label: "Типы консультаций",
    sourceUuid: "b0796ef9-ce64-4165-bc0f-15108aa48683",
    values: [
      { name: "Звонок", label: "Звонок", sourceUuid: "9d215cf7-6859-4170-b8b1-d6ad7c328069" },
      { name: "Письмо", label: "Письмо", sourceUuid: "53b2fbad-a1e9-40ac-a416-81a46a643b1e" },
      { name: "Мессенджер", label: "Мессенджер", sourceUuid: "aa38554f-f430-42f7-a07b-22d7b6a0ec22" },
    ],
  },
  {
    name: "ТипыКонтактнойИнформации",
    label: "Типы контактной информации",
    sourceUuid: "8d080f3c-06ed-48bf-9709-eea73d676741",
    values: [
      { name: "Адрес", label: "Адрес", sourceUuid: "57b31a5d-9fdc-43d2-ae81-67157822c4b6" },
      { name: "Телефон", label: "Телефон", sourceUuid: "d4e2da66-9a70-459f-a873-cb4ad71d17b2" },
      { name: "АдресЭлектроннойПочты", label: "Адрес электронной почты", sourceUuid: "a84a91d2-d326-4bf4-82e6-d573ee35d090" },
      { name: "ВебСтраница", label: "Веб страница", sourceUuid: "39cbda23-db3f-4ddd-8981-8540247406db" },
      { name: "Факс", label: "Факс", sourceUuid: "c8a18d99-62ff-45a4-acb5-48e3310c1b53" },
      { name: "Другое", label: "Другое", sourceUuid: "a6eb0cb1-80f0-4390-80ff-7af53f8e63c3" },
    ],
  },
  {
    name: "ТипыЛистовУчета",
    label: "Типы листов учета",
    sourceUuid: "abe05956-86f7-44eb-bb4f-7406a6a37884",
    values: [
      { name: "Первичка", label: "Первичка", sourceUuid: "4cf6b8fb-a9a3-4275-9326-bec9a69758f7" },
      { name: "Коррекционный", label: "Коррекционный", sourceUuid: "886c0d9c-f88a-4fb9-903d-eb8f6035ec8d" },
      { name: "ДляАкта", label: "Для акта", sourceUuid: "2aa33483-3bb1-4b91-b6cb-f3cea7502146" },
    ],
  },
  {
    name: "ТипыПрикрепленныхФайлов",
    label: "Типы прикрепленных файлов",
    sourceUuid: "dcfc5a6e-a26b-4c0f-9ecd-b68ed3af6427",
    values: [
      { name: "ФайлСообщения", label: "Файл сообщения", sourceUuid: "5c472401-41de-4e77-a648-7eb3cbd8f193" },
      { name: "ФайлКартинкиСообщения", label: "Файл картинки сообщения", sourceUuid: "08b6076c-b744-4a7d-bd84-c41a5534ab54" },
      { name: "ДругойФайл", label: "Другой файл", sourceUuid: "0edd58cd-eebc-48ed-9105-4458afed6799" },
      { name: "ФайлРазговора", label: "Файл разговора", sourceUuid: "3d233dab-889b-4311-8964-8d26414abe23" },
    ],
  },
  {
    name: "ТипыУчастияВЗадаче",
    label: "Типы участия в задаче",
    sourceUuid: "f448c2bd-39c0-4a1d-9e07-f87a981aef24",
    values: [
      { name: "Ответственный", label: "Ответственный", sourceUuid: "6ce9f1f5-de21-44f4-a076-ff32114ab570" },
      { name: "Исполнитель", label: "Исполнитель", sourceUuid: "5400dc95-d1ae-40ba-ab1d-a9747ea9dda8" },
      { name: "Автор", label: "Автор", sourceUuid: "3c4825d7-a07d-42ea-bf17-d19ea3258424" },
      { name: "Куратор", label: "Куратор", sourceUuid: "71fc55eb-de0d-4e4f-b36f-7920f89666a4" },
    ],
  },
  {
    name: "ЦветаЗаметок",
    label: "Цвета заметок",
    sourceUuid: "3734619b-7059-4547-8b97-0b3393389d4d",
    values: [
      { name: "Красный", label: "Красный", sourceUuid: "a30bf95f-aabd-4da0-8287-61e08f9362fb" },
      { name: "Оранжевый", label: "Оранжевый", sourceUuid: "f5a7df18-2ddb-4053-9aeb-57fc37ae557e" },
      { name: "Желтый", label: "Желтый", sourceUuid: "4078867c-2972-47f9-bebd-935a6f1cc667" },
      { name: "Зеленый", label: "Зеленый", sourceUuid: "8502fe39-c241-4be5-a313-fd887bbbdfa1" },
      { name: "Голубой", label: "Голубой", sourceUuid: "67a71201-13e5-42a3-902f-fb3a59710dfb" },
      { name: "Синий", label: "Синий", sourceUuid: "3a79a951-a997-4596-ab62-ba376d67725d" },
      { name: "Фиолетовый", label: "Фиолетовый", sourceUuid: "dd4fe688-c113-4ac5-8114-b89cf1b0eb55" },
    ],
  },
  {
    name: "ТипыПребывания",
    label: "Типы пребывания",
    sourceUuid: "460ce2cb-9f26-4de1-a681-0f4f96e4a7ef",
    values: [
      { name: "Спам", label: "Спам", sourceUuid: "d59a810e-2291-40e6-8d59-477f5ccf996f" },
      { name: "Вход", label: "Вход", sourceUuid: "39a3b969-59ba-45c5-8eb2-504da0f90b78" },
      { name: "Выход", label: "Выход", sourceUuid: "aac2b0bb-9f26-45e3-977e-fa73c890554a" },
    ],
  },
  {
    name: "СпособыХраненияФайлов",
    label: "Способы хранения файлов",
    sourceUuid: "c4190ef6-879c-4546-adb9-6ce13a9a2231",
    values: [
      { name: "НаДиске", label: "На диске", sourceUuid: "dff044a9-8543-465d-a8e6-b8faec1eda3e" },
      { name: "ВБазе", label: "В базе", sourceUuid: "86e5f198-c559-4848-a083-cad67adaaf86" },
    ],
  },
  {
    name: "ВладельцыСервера",
    label: "Владельцы сервера",
    sourceUuid: "3c3f4140-7b01-4403-951f-d28dae66fe65",
    values: [
      { name: "Наш", label: "Наш", sourceUuid: "f9f9b0e3-3aaa-4f07-b1a1-f2b101be5bf4" },
      { name: "Клиентский", label: "Клиентский", sourceUuid: "0ed43ec7-ccd8-4281-8468-e2e18ba5ceb0" },
      { name: "Виртуалка", label: "Виртуалка", sourceUuid: "f7c3d045-a6e4-46c9-b957-73679d8cfb04" },
    ],
  },
  {
    name: "СтатусыЗаявленияНаОтпуск",
    label: "Статусы заявления на отпуск",
    sourceUuid: "3ffa4a43-b321-462a-b387-5092c7b98ffe",
    values: [
      { name: "Черновик", label: "Черновик", sourceUuid: "8d81b566-c03d-4032-9246-24bbaf1794c9" },
      { name: "Согласование", label: "Согласование", sourceUuid: "a7c42abc-6796-42ff-9b6a-200071c97c0c" },
      { name: "Согласован", label: "Согласован", sourceUuid: "28e54162-7c55-4046-a2fb-744bf7136bd9" },
      { name: "Отклонен", label: "Отклонен", sourceUuid: "21b8818c-7202-456e-844f-ff18e6d4595b" },
      { name: "Отозван", label: "Отозван", sourceUuid: "d2bd34f2-3951-45c7-a2a5-7e4d702dadd6" },
    ],
  },
  {
    name: "ВидыДнейПроизводственногоКалендаря",
    label: "Виды дней производственного календаря",
    sourceUuid: "dfbb73b2-1c16-4ed8-b0f7-153e463e861b",
    values: [
      { name: "Рабочий", label: "Рабочий", sourceUuid: "a25d94e2-426e-4ee0-b81e-6061c7db4795" },
      { name: "Суббота", label: "Суббота", sourceUuid: "48e30bc8-fe3d-49e7-b9be-974a8a663f6f" },
      { name: "Воскресенье", label: "Воскресенье", sourceUuid: "4fef2c4d-1469-4940-ba6a-2bc02eab85e1" },
      { name: "Предпраздничный", label: "Предпраздничный", sourceUuid: "050f6601-1d6e-46e3-b94d-c863ad90e022" },
      { name: "Праздник", label: "Праздник", sourceUuid: "5cdf92f5-5311-4795-9b1e-119db43a1b37" },
      { name: "Нерабочий", label: "Нерабочий", sourceUuid: "5456cacd-2fe6-4bbb-898f-f3b9382f78a3" },
    ],
  },
  {
    name: "Telegram_ТипыКоманд",
    label: "Telegram типы команд",
    sourceUuid: "39951d30-ff7f-4928-b0b0-6d6c2c8c63b1",
    values: [
      { name: "Сообщение", label: "Сообщение", sourceUuid: "7e7c133d-b3b9-4ec3-9ff9-d19fd8f66c8d" },
      { name: "Согласование", label: "Согласование", sourceUuid: "d2b5e041-81a7-4528-947b-b3cd22a08642" },
      { name: "Файл", label: "Файл", sourceUuid: "ddfc77f0-275f-484a-838f-f09c431adef6" },
    ],
  },
  {
    name: "Telegram_ВидСообщения",
    label: "Telegram Вид сообщения",
    sourceUuid: "e0c65d9d-6b80-41e4-9cd5-3ed97cde3c09",
    values: [
      { name: "Входящее", label: "Входящее", sourceUuid: "907ecfca-a2ff-4076-bd8f-e2fa046e18e4" },
      { name: "Исходящее", label: "Исходящее", sourceUuid: "31c8c76c-bf69-455f-9808-94a380ea1ed4" },
    ],
  },
  {
    name: "СрокиХраненияЖурналовРегистрации",
    label: "Сроки хранения журналов регистрации",
    sourceUuid: "d0687f70-32b8-494c-ae6f-21e8640fefb0",
    values: [
      { name: "Месяц", label: "1 месяц", sourceUuid: "52af104b-2c6a-4154-b18c-155aca779549" },
      { name: "Квартал", label: "3 месяца", sourceUuid: "81df4ff2-feff-4d5e-b50b-b699dd78d8f8" },
      { name: "Полугодие", label: "6 месяцев", sourceUuid: "a6271281-2445-4e98-b2e4-424e7f4675b5" },
      { name: "Год", label: "12 месяцев", sourceUuid: "4721b164-d0d9-4087-9347-490e549cda3b" },
      { name: "НеТребуется", label: "Не требуется", sourceUuid: "093d9206-f2b2-4cda-aaa9-5f66f56f5f01" },
      { name: "ЖурналОтключен", label: "Журнал отключен", sourceUuid: "6e32a755-1a3b-4f94-97bb-9a06731f0b03" },
    ],
  },
  {
    name: "Периодичность",
    label: "Периодичность",
    sourceUuid: "a5799d5c-a467-4ef0-94b2-4f6ad67b0cce",
    values: [
      { name: "День", label: "День", sourceUuid: "0ed8d1a2-d16f-4d2c-ab9f-c59a6e53a038" },
      { name: "Неделя", label: "Неделя", sourceUuid: "ea73eeb3-b3e2-4bca-9342-67306ffc3fc5" },
      { name: "Декада", label: "Декада", sourceUuid: "6d10baae-63c2-4698-a832-1345174216c9" },
      { name: "Месяц", label: "Месяц", sourceUuid: "ff395557-ff08-414e-a6b0-460d62004786" },
      { name: "Квартал", label: "Квартал", sourceUuid: "ffb44d0c-d560-4c79-b672-168e88eac1bf" },
      { name: "Полугодие", label: "Полугодие", sourceUuid: "6b45e338-ce70-4991-86f8-d6d00a076aaa" },
      { name: "Год", label: "Год", sourceUuid: "d2174dce-c397-4478-8a51-6c7be9df1f3e" },
    ],
  },
  {
    name: "ВидыЯвокНаРабочемМесте",
    label: "Виды явок на рабочем месте",
    sourceUuid: "136a52fb-d7e1-4fad-bc28-ac22571522ad",
    values: [
      { name: "Отпуск", label: "Отпуск", sourceUuid: "a42f5f1b-7608-404f-ab33-a82bda44b7fe" },
      { name: "Удаленно", label: "Удаленно", sourceUuid: "b44b8a13-41a1-4c19-a66e-9be8b2f5d5e1" },
      { name: "Больничный", label: "Больничный", sourceUuid: "77f25ca0-956c-4b6b-aa6c-03976b9da1f8" },
      { name: "Выезд", label: "Выезд", sourceUuid: "fed05bc4-4f0b-4981-ad49-6bb4ddfd4562" },
      { name: "Отгул", label: "Отгул", sourceUuid: "e073ffbd-d833-4be9-b72d-ad9a7312fcce" },
    ],
  },
  {
    name: "СпособыВыводаОтчета",
    label: "Способы вывода отчета",
    sourceUuid: "0e7f7771-83dd-4503-989c-5e3ad3adb323",
    values: [
      { name: "ПоВертикали", label: "По вертикали", sourceUuid: "5b4f032c-b1fa-4c90-b534-548a4a36aa03" },
      { name: "ПоГоризонтали", label: "По горизонтали", sourceUuid: "cde97d3c-481c-4c64-8580-6da24381c351" },
    ],
  },
  {
    name: "ВидыПротоколовВстречи",
    label: "Виды протоколов встречи",
    sourceUuid: "07649600-b771-4561-ab61-2e7a2b89f3d8",
    values: [
      { name: "Интервью", label: "Интервью", sourceUuid: "50f83fd7-c67f-49fb-ae3d-c463b320e62b" },
      { name: "Совещание", label: "Совещание", sourceUuid: "36b79840-b419-4d9c-96d1-0e29a593d662" },
    ],
  },
  {
    name: "ВидыВстреч",
    label: "Виды встреч",
    sourceUuid: "fda3141d-e819-4fe4-8ad5-b6fee5ffbd2f",
    values: [
      { name: "Очная", label: "Очная", sourceUuid: "f00d55ba-79f3-4038-a672-eb1296bf5fb7" },
      { name: "Онлайн", label: "Онлайн", sourceUuid: "26dbb916-3eb7-485f-be94-f2ebfb9186f5" },
    ],
  },
  {
    name: "ВидыОтпусков",
    label: "Виды отпусков",
    sourceUuid: "3848311f-34b0-401f-8b9c-4ae055dfdf9a",
    values: [
      { name: "Оплачиваемый", label: "Оплачиваемый", sourceUuid: "d69162b8-7d8f-44fd-8beb-639294a4ce05" },
      { name: "Неоплачиваемый", label: "Неоплачиваемый", sourceUuid: "668625ea-d92f-4aec-bf6a-fc618657804e" },
    ],
  },
];

/** One ordered, immutable enum value. `id` is the stable `<enum>.<value>` identifier. */
export interface EnumValueDefinition {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly sourceUuid: string;
  readonly enumName: string;
  readonly ordinal: number;
}

/** One ordered, immutable enum with its Russian label and 1C source UUID. */
export interface EnumDefinition {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly sourceUuid: string;
  readonly ordinal: number;
  readonly values: readonly EnumValueDefinition[];
}

export interface EnumCatalogOptions {
  readonly logger?: ReferenceDataLogger | undefined;
}

export interface EnumCatalog {
  readonly count: number;
  list(): readonly EnumDefinition[];
  has(name: string): boolean;
  get(name: string): EnumDefinition;
  valuesOf(name: string): readonly EnumValueDefinition[];
  getValue(enumName: string, valueRef: string): EnumValueDefinition;
  getValueById(valueId: string): EnumValueDefinition;
  getBySourceUuid(sourceUuid: string): EnumDefinition;
  getValueBySourceUuid(sourceUuid: string): EnumValueDefinition;
}

interface EnumCatalogIndex {
  readonly enums: readonly EnumDefinition[];
  readonly enumByName: ReadonlyMap<string, EnumDefinition>;
  readonly enumBySourceUuid: ReadonlyMap<string, EnumDefinition>;
  readonly valueById: ReadonlyMap<string, EnumValueDefinition>;
  readonly valueBySourceUuid: ReadonlyMap<string, EnumValueDefinition>;
}

function indexEnumSource(logger: ReferenceDataLogger): EnumCatalogIndex {
  const enums: EnumDefinition[] = [];
  const enumByName = new Map<string, EnumDefinition>();
  const enumBySourceUuid = new Map<string, EnumDefinition>();
  const valueById = new Map<string, EnumValueDefinition>();
  const valueBySourceUuid = new Map<string, EnumValueDefinition>();

  for (const [enumOrdinal, rawEnum] of SUP_ENUM_SOURCE.entries()) {
    assertNonEmpty(rawEnum.name, 'enum.name');
    assertNonEmpty(rawEnum.sourceUuid, 'enum.sourceUuid');
    if (enumByName.has(rawEnum.name)) {
      throw fail('REFERENCEDATA_INVALID_INPUT', 'Canonical enum source contains a duplicate enum name.', {
        field: 'enum.name',
      });
    }
    if (enumBySourceUuid.has(rawEnum.sourceUuid)) {
      throw fail('REFERENCEDATA_INVALID_INPUT', 'Canonical enum source contains a duplicate enum UUID.', {
        field: 'enum.sourceUuid',
      });
    }

    const seenValueNames = new Set<string>();
    const values: EnumValueDefinition[] = [];
    for (const [valueOrdinal, rawValue] of rawEnum.values.entries()) {
      assertNonEmpty(rawValue.name, 'enum.value.name');
      assertNonEmpty(rawValue.sourceUuid, 'enum.value.sourceUuid');
      if (seenValueNames.has(rawValue.name)) {
        throw fail('REFERENCEDATA_INVALID_INPUT', 'Canonical enum source contains a duplicate value name.', {
          field: 'enum.value.name',
          enumName: rawEnum.name,
        });
      }
      if (valueBySourceUuid.has(rawValue.sourceUuid)) {
        throw fail('REFERENCEDATA_INVALID_INPUT', 'Canonical enum source contains a duplicate value UUID.', {
          field: 'enum.value.sourceUuid',
          enumName: rawEnum.name,
        });
      }
      const id = `${rawEnum.name}.${rawValue.name}`;
      if (valueById.has(id)) {
        throw fail('REFERENCEDATA_INVALID_INPUT', 'Canonical enum source contains a duplicate value id.', {
          field: 'enum.value.id',
          enumName: rawEnum.name,
        });
      }
      const value: EnumValueDefinition = Object.freeze({
        id,
        name: rawValue.name,
        label: rawValue.label.length > 0 ? rawValue.label : rawValue.name,
        sourceUuid: rawValue.sourceUuid,
        enumName: rawEnum.name,
        ordinal: valueOrdinal,
      });
      seenValueNames.add(value.name);
      valueById.set(value.id, value);
      valueBySourceUuid.set(value.sourceUuid, value);
      values.push(value);
    }

    const definition: EnumDefinition = Object.freeze({
      id: rawEnum.name,
      name: rawEnum.name,
      label: rawEnum.label.length > 0 ? rawEnum.label : rawEnum.name,
      sourceUuid: rawEnum.sourceUuid,
      ordinal: enumOrdinal,
      values: Object.freeze(values),
    });
    enumByName.set(definition.name, definition);
    enumBySourceUuid.set(definition.sourceUuid, definition);
    enums.push(definition);
  }

  if (enums.length !== CANONICAL_ENUM_COUNT) {
    throw fail(
      'REFERENCEDATA_INVALID_INPUT',
      `Canonical enum catalogue must contain exactly ${CANONICAL_ENUM_COUNT} enums.`,
      { expected: String(CANONICAL_ENUM_COUNT), actual: String(enums.length) },
    );
  }

  const valueCount = enums.reduce((total, definition) => total + definition.values.length, 0);
  if (valueCount !== CANONICAL_ENUM_VALUE_COUNT) {
    throw fail(
      'REFERENCEDATA_INVALID_INPUT',
      `Canonical enum catalogue must contain exactly ${CANONICAL_ENUM_VALUE_COUNT} enum values.`,
      { expected: String(CANONICAL_ENUM_VALUE_COUNT), actual: String(valueCount) },
    );
  }

  logger.info(`${ENUM_VALIDATE_MARKER} canonical catalogue indexed: ${enums.length} enums`);

  return Object.freeze({
    enums: Object.freeze(enums),
    enumByName,
    enumBySourceUuid,
    valueById,
    valueBySourceUuid,
  });
}

// START_CONTRACT: createEnumCatalog
// Inputs: optional safe logger. Outputs: immutable EnumCatalog over the canonical SUP 2.05 source.
// Errors: REFERENCEDATA_INVALID_INPUT when the embedded source is internally inconsistent.
// Invariants: exactly 38 enums and 174 values, declaration order preserved, every value carries its 1C UUID.
// END_CONTRACT: createEnumCatalog
export function createEnumCatalog(options: EnumCatalogOptions = {}): EnumCatalog {
  const logger = options.logger ?? createNoopReferenceDataLogger();
  const index = indexEnumSource(logger);

  const logValidated = (subject: string): void => {
    logger.info(`${ENUM_VALIDATE_MARKER} validated ${subject}`);
  };
  const logRejected = (): void => {
    logger.warn(`${ENUM_VALIDATE_MARKER} validation rejected`);
  };

  const get = (name: string): EnumDefinition => {
    // START_BLOCK_VALIDATE_ENUM
    const definition = index.enumByName.get(name);
    if (definition === undefined) {
      logRejected();
      throw fail('UNKNOWN_ENUM', 'Unknown SUP enum name.', { field: 'enumName' });
    }
    logValidated(`enum ${definition.name}`);
    return definition;
    // END_BLOCK_VALIDATE_ENUM
  };

  const getValueById = (valueId: string): EnumValueDefinition => {
    // START_BLOCK_VALIDATE_ENUM
    const value = index.valueById.get(valueId);
    if (value === undefined) {
      logRejected();
      throw fail('UNKNOWN_ENUM_VALUE', 'Unknown SUP enum value id.', { field: 'valueId' });
    }
    logValidated(`value ${value.id}`);
    return value;
    // END_BLOCK_VALIDATE_ENUM
  };

  return Object.freeze({
    count: index.enums.length,
    list: (): readonly EnumDefinition[] => index.enums,
    has: (name: string): boolean => index.enumByName.has(name),
    get,
    valuesOf: (name: string): readonly EnumValueDefinition[] => get(name).values,
    getValue: (enumName: string, valueRef: string): EnumValueDefinition => {
      // START_BLOCK_VALIDATE_ENUM
      const definition = get(enumName);
      const directId = index.valueById.get(valueRef);
      const value =
        (directId !== undefined && directId.enumName === definition.name ? directId : undefined) ??
        index.valueById.get(`${definition.name}.${valueRef}`) ??
        definition.values.find((candidate) => candidate.name === valueRef);
      if (value === undefined) {
        logRejected();
        throw fail('UNKNOWN_ENUM_VALUE', 'Unknown SUP enum value for the requested enum.', {
          field: 'value',
          enumName: definition.name,
        });
      }
      logValidated(`value ${value.id}`);
      return value;
      // END_BLOCK_VALIDATE_ENUM
    },
    getValueById,
    getBySourceUuid: (sourceUuid: string): EnumDefinition => {
      const definition = index.enumBySourceUuid.get(sourceUuid);
      if (definition === undefined) {
        logRejected();
        throw fail('UNKNOWN_ENUM', 'Unknown SUP enum source UUID.', { field: 'sourceUuid' });
      }
      logValidated(`enum ${definition.name}`);
      return definition;
    },
    getValueBySourceUuid: (sourceUuid: string): EnumValueDefinition => {
      const value = index.valueBySourceUuid.get(sourceUuid);
      if (value === undefined) {
        logRejected();
        throw fail('UNKNOWN_ENUM_VALUE', 'Unknown SUP enum value source UUID.', { field: 'sourceUuid' });
      }
      logValidated(`value ${value.id}`);
      return value;
    },
  });
}

// ---------------------------------------------------------------------------
// Status dictionaries
// ---------------------------------------------------------------------------

/**
 * The five status dictionaries required as distinct by M-014 parity rule 2.
 * `СтатусыИнцидента` carries the synonym "Новые статусы RFC" and is the RFC lifecycle
 * dictionary; it is intentionally not merged with task, project, release or calculation statuses.
 */
export const STATUS_DICTIONARY_ENUM_NAMES = Object.freeze({
  task: 'СтатусыЗадач',
  rfc: 'СтатусыИнцидента',
  project: 'СтатусыПроекта',
  release: 'СтатусыРелизов',
  calculation: 'СтатусыРасчетов',
} as const);

export type StatusDictionaryKind = keyof typeof STATUS_DICTIONARY_ENUM_NAMES;

export interface StatusDictionaryDefinition {
  readonly kind: StatusDictionaryKind;
  readonly enumName: string;
  readonly label: string;
}

export interface StatusDictionaryService {
  listDictionaries(): readonly StatusDictionaryDefinition[];
  getDictionary(kind: StatusDictionaryKind): StatusDictionaryDefinition;
  listStatuses(kind: StatusDictionaryKind): readonly EnumValueDefinition[];
  resolveStatus(kind: StatusDictionaryKind, statusRef: string): EnumValueDefinition;
  isStatusOf(kind: StatusDictionaryKind, statusRef: string): boolean;
}

const STATUS_DICTIONARY_KINDS: readonly StatusDictionaryKind[] = Object.freeze([
  'task',
  'rfc',
  'project',
  'release',
  'calculation',
]);

function isStatusDictionaryKind(value: string): value is StatusDictionaryKind {
  return STATUS_DICTIONARY_KINDS.includes(value as StatusDictionaryKind);
}

// START_CONTRACT: createStatusDictionaryService
// Inputs: canonical EnumCatalog. Outputs: five isolated status dictionaries resolved from source enums.
// Errors: UNKNOWN_STATUS_DICTIONARY / STATUS_VALUE_NOT_IN_DICTIONARY with typed codes.
// Invariants: a status valid for one lifecycle can never resolve through another dictionary.
// END_CONTRACT: createStatusDictionaryService
export function createStatusDictionaryService(catalog: EnumCatalog): StatusDictionaryService {
  const dictionaries = STATUS_DICTIONARY_KINDS.map((kind): StatusDictionaryDefinition => {
    const enumName = STATUS_DICTIONARY_ENUM_NAMES[kind];
    const definition = catalog.get(enumName);
    return Object.freeze({ kind, enumName, label: definition.label });
  });
  const byKind = new Map<StatusDictionaryKind, StatusDictionaryDefinition>(
    dictionaries.map((dictionary) => [dictionary.kind, dictionary]),
  );
  const frozenDictionaries = Object.freeze(dictionaries);

  const getDictionary = (kind: StatusDictionaryKind): StatusDictionaryDefinition => {
    if (!isStatusDictionaryKind(kind)) {
      throw fail('UNKNOWN_STATUS_DICTIONARY', 'Unknown status dictionary kind.', { field: 'kind' });
    }
    const dictionary = byKind.get(kind);
    if (dictionary === undefined) {
      throw fail('UNKNOWN_STATUS_DICTIONARY', 'Status dictionary is not registered.', { field: 'kind' });
    }
    return dictionary;
  };

  const resolveStatus = (kind: StatusDictionaryKind, statusRef: string): EnumValueDefinition => {
    const dictionary = getDictionary(kind);
    try {
      return catalog.getValue(dictionary.enumName, statusRef);
    } catch (error) {
      if (isReferenceDataError(error) && error.code === 'UNKNOWN_ENUM_VALUE') {
        throw fail(
          'STATUS_VALUE_NOT_IN_DICTIONARY',
          'Status identifier is not part of the requested status dictionary.',
          { kind, enumName: dictionary.enumName },
        );
      }
      throw error;
    }
  };

  return Object.freeze({
    listDictionaries: (): readonly StatusDictionaryDefinition[] => frozenDictionaries,
    getDictionary,
    listStatuses: (kind: StatusDictionaryKind): readonly EnumValueDefinition[] =>
      catalog.valuesOf(getDictionary(kind).enumName),
    resolveStatus,
    isStatusOf: (kind: StatusDictionaryKind, statusRef: string): boolean => {
      try {
        resolveStatus(kind, statusRef);
        return true;
      } catch (error) {
        if (
          isReferenceDataError(error) &&
          (error.code === 'STATUS_VALUE_NOT_IN_DICTIONARY' || error.code === 'UNKNOWN_STATUS_DICTIONARY')
        ) {
          return false;
        }
        throw error;
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Hierarchical dictionaries
// ---------------------------------------------------------------------------

export interface DictionaryRecord {
  readonly name: string;
  readonly label: string;
  readonly createdAt: string;
}

export interface DictionaryNode {
  readonly dictionary: string;
  readonly id: string;
  readonly parentId: string | null;
  readonly label: string;
  readonly order: number;
}

export interface DictionaryRepository {
  getDictionary(name: string): Promise<DictionaryRecord | undefined>;
  listDictionaries(): Promise<readonly DictionaryRecord[]>;
  saveDictionary(record: DictionaryRecord): Promise<void>;
  getNode(dictionary: string, id: string): Promise<DictionaryNode | undefined>;
  listNodes(dictionary: string): Promise<readonly DictionaryNode[]>;
  saveNode(node: DictionaryNode): Promise<void>;
  deleteNode(dictionary: string, id: string): Promise<boolean>;
}

export function createInMemoryDictionaryRepository(): DictionaryRepository {
  const dictionaries = new Map<string, DictionaryRecord>();
  const nodes = new Map<string, Map<string, DictionaryNode>>();

  return Object.freeze({
    getDictionary: async (name: string): Promise<DictionaryRecord | undefined> => dictionaries.get(name),
    listDictionaries: async (): Promise<readonly DictionaryRecord[]> =>
      Object.freeze([...dictionaries.values()]),
    saveDictionary: async (record: DictionaryRecord): Promise<void> => {
      dictionaries.set(record.name, Object.freeze({ ...record }));
    },
    getNode: async (dictionary: string, id: string): Promise<DictionaryNode | undefined> =>
      nodes.get(dictionary)?.get(id),
    listNodes: async (dictionary: string): Promise<readonly DictionaryNode[]> => {
      const stored = nodes.get(dictionary);
      return Object.freeze(stored === undefined ? [] : [...stored.values()]);
    },
    saveNode: async (node: DictionaryNode): Promise<void> => {
      let stored = nodes.get(node.dictionary);
      if (stored === undefined) {
        stored = new Map<string, DictionaryNode>();
        nodes.set(node.dictionary, stored);
      }
      stored.set(node.id, Object.freeze({ ...node }));
    },
    deleteNode: async (dictionary: string, id: string): Promise<boolean> =>
      nodes.get(dictionary)?.delete(id) ?? false,
  });
}

export interface HierarchicalDictionaryOptions {
  readonly repository?: DictionaryRepository | undefined;
  readonly clock?: ReferenceDataClock | undefined;
  readonly logger?: ReferenceDataLogger | undefined;
}

export interface CreateDictionaryInput {
  readonly name: string;
  readonly label?: string | undefined;
}

export interface AddDictionaryNodeInput {
  readonly dictionary: string;
  readonly id: string;
  readonly parentId: string | null;
  readonly label: string;
  readonly order?: number | undefined;
}

export interface MoveDictionaryNodeInput {
  readonly dictionary: string;
  readonly id: string;
  readonly parentId: string | null;
}

export interface RemoveDictionaryNodeInput {
  readonly dictionary: string;
  readonly id: string;
}

export interface HierarchicalDictionaryService {
  listDictionaries(): Promise<readonly DictionaryRecord[]>;
  createDictionary(input: CreateDictionaryInput): Promise<DictionaryRecord>;
  getDictionary(name: string): Promise<DictionaryRecord>;
  addNode(input: AddDictionaryNodeInput): Promise<DictionaryNode>;
  moveNode(input: MoveDictionaryNodeInput): Promise<DictionaryNode>;
  removeNode(input: RemoveDictionaryNodeInput): Promise<void>;
  getNode(dictionary: string, id: string): Promise<DictionaryNode>;
  roots(dictionary: string): Promise<readonly DictionaryNode[]>;
  children(dictionary: string, parentId: string | null): Promise<readonly DictionaryNode[]>;
  path(dictionary: string, id: string): Promise<readonly string[]>;
  descendants(dictionary: string, id: string): Promise<readonly DictionaryNode[]>;
}

function compareDictionaryNodes(left: DictionaryNode, right: DictionaryNode): number {
  if (left.order !== right.order) {
    return left.order - right.order;
  }
  return compareCodes(left.id, right.id);
}

// START_CONTRACT: createHierarchicalDictionaryService
// Inputs: injected repository, clock and logger. Outputs: ordered hierarchy operations.
// Errors: DICTIONARY_* typed errors; cycles are rejected before persistence.
// Invariants: children are ordered by `order` then stable id; a node is never its own ancestor.
// END_CONTRACT: createHierarchicalDictionaryService
export function createHierarchicalDictionaryService(
  options: HierarchicalDictionaryOptions = {},
): HierarchicalDictionaryService {
  const repository = options.repository ?? createInMemoryDictionaryRepository();
  const clock = options.clock ?? createSystemClock();
  const logger = options.logger ?? createNoopReferenceDataLogger();

  const nowIso = (): string => clock.now().toISOString();

  const getDictionary = async (name: string): Promise<DictionaryRecord> => {
    const record = await repository.getDictionary(name);
    if (record === undefined) {
      throw fail('DICTIONARY_NOT_FOUND', 'Dictionary is not registered.', { field: 'dictionary' });
    }
    return record;
  };

  const getNode = async (dictionary: string, id: string): Promise<DictionaryNode> => {
    const node = await repository.getNode(dictionary, id);
    if (node === undefined) {
      throw fail('DICTIONARY_NODE_NOT_FOUND', 'Dictionary node is not registered.', {
        field: 'node',
        dictionary,
      });
    }
    return node;
  };

  const assertOrder = (order: number): number => {
    if (!Number.isSafeInteger(order) || order < 0) {
      throw fail('REFERENCEDATA_INVALID_INPUT', 'Dictionary node order must be a non-negative integer.', {
        field: 'order',
      });
    }
    return order;
  };

  const children = async (
    dictionary: string,
    parentId: string | null,
  ): Promise<readonly DictionaryNode[]> => {
    await getDictionary(dictionary);
    const nodes = await repository.listNodes(dictionary);
    const matching = nodes
      .filter((node) => node.parentId === parentId)
      .sort(compareDictionaryNodes);
    return Object.freeze(matching);
  };

  const path = async (dictionary: string, id: string): Promise<readonly string[]> => {
    await getDictionary(dictionary);
    const trail: string[] = [];
    const seen = new Set<string>();
    let cursor: DictionaryNode | undefined = await getNode(dictionary, id);
    while (cursor !== undefined) {
      if (seen.has(cursor.id)) {
        throw fail('DICTIONARY_CYCLE', 'Hierarchy contains a cycle.', { field: 'dictionary', dictionary });
      }
      seen.add(cursor.id);
      trail.unshift(cursor.id);
      cursor =
        cursor.parentId === null ? undefined : await repository.getNode(dictionary, cursor.parentId);
    }
    return Object.freeze(trail);
  };

  const descendants = async (dictionary: string, id: string): Promise<readonly DictionaryNode[]> => {
    await getNode(dictionary, id);
    const nodes = await repository.listNodes(dictionary);
    const byParent = new Map<string, DictionaryNode[]>();
    for (const node of nodes) {
      if (node.parentId === null) {
        continue;
      }
      const bucket = byParent.get(node.parentId);
      if (bucket === undefined) {
        byParent.set(node.parentId, [node]);
      } else {
        bucket.push(node);
      }
    }
    const ordered: DictionaryNode[] = [];
    const visited = new Set<string>([id]);
    const walk = (parentId: string): void => {
      const bucket = (byParent.get(parentId) ?? []).slice().sort(compareDictionaryNodes);
      for (const node of bucket) {
        if (visited.has(node.id)) {
          throw fail('DICTIONARY_CYCLE', 'Hierarchy contains a cycle.', { field: 'dictionary', dictionary });
        }
        visited.add(node.id);
        ordered.push(node);
        walk(node.id);
      }
    };
    walk(id);
    return Object.freeze(ordered);
  };

  return Object.freeze({
    listDictionaries: async (): Promise<readonly DictionaryRecord[]> =>
      Object.freeze([...(await repository.listDictionaries())].sort((a, b) => compareCodes(a.name, b.name))),
    createDictionary: async (input: CreateDictionaryInput): Promise<DictionaryRecord> => {
      const name = assertNonEmpty(input.name, 'dictionary.name');
      const label = input.label === undefined ? name : assertNonEmpty(input.label, 'dictionary.label');
      if ((await repository.getDictionary(name)) !== undefined) {
        throw fail('DICTIONARY_ALREADY_EXISTS', 'Dictionary already exists.', { field: 'dictionary' });
      }
      const record: DictionaryRecord = Object.freeze({ name, label, createdAt: nowIso() });
      await repository.saveDictionary(record);
      logger.info('[ReferenceData][HierarchicalDictionary][BLOCK_CREATE_DICTIONARY] dictionary created');
      return record;
    },
    getDictionary,
    addNode: async (input: AddDictionaryNodeInput): Promise<DictionaryNode> => {
      const dictionary = assertNonEmpty(input.dictionary, 'node.dictionary');
      const id = assertNonEmpty(input.id, 'node.id');
      const label = assertNonEmpty(input.label, 'node.label');
      const order = assertOrder(input.order ?? 0);
      await getDictionary(dictionary);
      if ((await repository.getNode(dictionary, id)) !== undefined) {
        throw fail('DICTIONARY_NODE_EXISTS', 'Dictionary node already exists.', {
          field: 'node',
          dictionary,
        });
      }
      if (input.parentId !== null) {
        assertNonEmpty(input.parentId, 'node.parentId');
        const parent = await repository.getNode(dictionary, input.parentId);
        if (parent === undefined) {
          throw fail('DICTIONARY_PARENT_NOT_FOUND', 'Dictionary parent node was not found.', {
            field: 'parentId',
            dictionary,
          });
        }
      }
      const node: DictionaryNode = Object.freeze({
        dictionary,
        id,
        parentId: input.parentId,
        label,
        order,
      });
      await repository.saveNode(node);
      return node;
    },
    moveNode: async (input: MoveDictionaryNodeInput): Promise<DictionaryNode> => {
      const dictionary = assertNonEmpty(input.dictionary, 'node.dictionary');
      const id = assertNonEmpty(input.id, 'node.id');
      const node = await getNode(dictionary, id);
      if (input.parentId === id) {
        throw fail('DICTIONARY_CYCLE', 'A dictionary node cannot be its own parent.', {
          field: 'parentId',
          dictionary,
        });
      }
      if (input.parentId !== null) {
        assertNonEmpty(input.parentId, 'node.parentId');
        let cursor = await repository.getNode(dictionary, input.parentId);
        if (cursor === undefined) {
          throw fail('DICTIONARY_PARENT_NOT_FOUND', 'Dictionary parent node was not found.', {
            field: 'parentId',
            dictionary,
          });
        }
        const seen = new Set<string>();
        while (cursor !== undefined) {
          if (cursor.id === id || seen.has(cursor.id)) {
            throw fail('DICTIONARY_CYCLE', 'Moving the node would create a hierarchy cycle.', {
              field: 'parentId',
              dictionary,
            });
          }
          seen.add(cursor.id);
          cursor =
            cursor.parentId === null
              ? undefined
              : await repository.getNode(dictionary, cursor.parentId);
        }
      }
      const moved: DictionaryNode = Object.freeze({ ...node, parentId: input.parentId });
      await repository.saveNode(moved);
      return moved;
    },
    removeNode: async (input: RemoveDictionaryNodeInput): Promise<void> => {
      const dictionary = assertNonEmpty(input.dictionary, 'node.dictionary');
      const id = assertNonEmpty(input.id, 'node.id');
      await getNode(dictionary, id);
      const childrenOfNode = await children(dictionary, id);
      if (childrenOfNode.length > 0) {
        throw fail('REFERENCEDATA_POLICY_VIOLATION', 'Cannot remove a dictionary node that still has children.', {
          field: 'node',
          dictionary,
        });
      }
      const removed = await repository.deleteNode(dictionary, id);
      if (!removed) {
        throw fail('DICTIONARY_NODE_NOT_FOUND', 'Dictionary node is not registered.', {
          field: 'node',
          dictionary,
        });
      }
    },
    getNode,
    roots: (dictionary: string): Promise<readonly DictionaryNode[]> => children(dictionary, null),
    children,
    path,
    descendants,
  });
}

// ---------------------------------------------------------------------------
// Predefined value registry
// ---------------------------------------------------------------------------

export type PredefinedOwnerKind = 'enum' | 'dictionary';

export interface PredefinedValueRecord {
  readonly ownerKind: PredefinedOwnerKind;
  readonly owner: string;
  readonly code: string;
  readonly valueId: string;
  readonly valueName: string;
  readonly label: string;
  readonly createdAt: string;
  readonly removedAt: string | null;
}

export interface PredefinedValueRepository {
  get(ownerKind: PredefinedOwnerKind, owner: string, code: string): Promise<PredefinedValueRecord | undefined>;
  list(ownerKind: PredefinedOwnerKind, owner: string): Promise<readonly PredefinedValueRecord[]>;
  save(record: PredefinedValueRecord): Promise<void>;
}

export function createInMemoryPredefinedValueRepository(): PredefinedValueRepository {
  const records = new Map<string, PredefinedValueRecord>();
  const keyOf = (ownerKind: PredefinedOwnerKind, owner: string, code: string): string =>
    `${ownerKind}\u0000${owner}\u0000${code}`;

  return Object.freeze({
    get: async (
      ownerKind: PredefinedOwnerKind,
      owner: string,
      code: string,
    ): Promise<PredefinedValueRecord | undefined> => records.get(keyOf(ownerKind, owner, code)),
    list: async (
      ownerKind: PredefinedOwnerKind,
      owner: string,
    ): Promise<readonly PredefinedValueRecord[]> =>
      Object.freeze(
        [...records.values()]
          .filter((record) => record.ownerKind === ownerKind && record.owner === owner)
          .sort((left, right) => compareCodes(left.code, right.code)),
      ),
    save: async (record: PredefinedValueRecord): Promise<void> => {
      records.set(keyOf(record.ownerKind, record.owner, record.code), Object.freeze({ ...record }));
    },
  });
}

export interface PredefinedValueRegistryOptions {
  readonly catalog: EnumCatalog;
  readonly dictionaries: HierarchicalDictionaryService;
  readonly repository?: PredefinedValueRepository | undefined;
  readonly clock?: ReferenceDataClock | undefined;
  readonly logger?: ReferenceDataLogger | undefined;
}

export interface RegisterPredefinedValueInput {
  readonly ownerKind: PredefinedOwnerKind;
  readonly owner: string;
  readonly code: string;
  /** Enum value name/id for `enum` owners, or dictionary node id for `dictionary` owners. */
  readonly value: string;
}

export interface PredefinedValueRegistry {
  list(ownerKind: PredefinedOwnerKind, owner: string): Promise<readonly PredefinedValueRecord[]>;
  resolve(ownerKind: PredefinedOwnerKind, owner: string, code: string): Promise<PredefinedValueRecord>;
  register(input: RegisterPredefinedValueInput): Promise<PredefinedValueRecord>;
  remove(ownerKind: PredefinedOwnerKind, owner: string, code: string): Promise<PredefinedValueRecord>;
  has(ownerKind: PredefinedOwnerKind, owner: string, code: string): Promise<boolean>;
}

function isPredefinedOwnerKind(value: string): value is PredefinedOwnerKind {
  return value === 'enum' || value === 'dictionary';
}

// START_CONTRACT: createPredefinedValueRegistry
// Inputs: canonical catalogue, dictionary service, injected repository/clock/logger.
// Outputs: presets resolvable only by their owning enum/dictionary and code.
// Errors: PREDEFINED_* typed errors for unknown owners, unknown values, duplicates and removals.
// Invariants: identical codes under different owners never collide; removed or stale-target presets
//             stay rejected and never appear in list().
// END_CONTRACT: createPredefinedValueRegistry
export function createPredefinedValueRegistry(
  options: PredefinedValueRegistryOptions,
): PredefinedValueRegistry {
  const { catalog, dictionaries } = options;
  const repository = options.repository ?? createInMemoryPredefinedValueRepository();
  const clock = options.clock ?? createSystemClock();
  const logger = options.logger ?? createNoopReferenceDataLogger();

  const nowIso = (): string => clock.now().toISOString();

  const assertOwnerKind = (ownerKind: PredefinedOwnerKind): PredefinedOwnerKind => {
    if (!isPredefinedOwnerKind(ownerKind)) {
      throw fail('REFERENCEDATA_INVALID_INPUT', 'Unknown predefined value owner kind.', {
        field: 'ownerKind',
      });
    }
    return ownerKind;
  };

  const assertOwnerExists = async (ownerKind: PredefinedOwnerKind, owner: string): Promise<void> => {
    if (ownerKind === 'enum') {
      if (!catalog.has(owner)) {
        throw fail('PREDEFINED_OWNER_NOT_FOUND', 'Predefined enum owner is not part of the canonical catalogue.', {
          field: 'owner',
          ownerKind,
        });
      }
      return;
    }
    try {
      await dictionaries.getDictionary(owner);
    } catch (error) {
      if (isReferenceDataError(error) && error.code === 'DICTIONARY_NOT_FOUND') {
        throw fail('PREDEFINED_OWNER_NOT_FOUND', 'Predefined dictionary owner is not registered.', {
          field: 'owner',
          ownerKind,
        });
      }
      throw error;
    }
  };

  const resolveTarget = async (
    ownerKind: PredefinedOwnerKind,
    owner: string,
    valueRef: string,
  ): Promise<{ readonly valueId: string; readonly valueName: string; readonly label: string }> => {
    if (ownerKind === 'enum') {
      try {
        const value = catalog.getValue(owner, valueRef);
        return { valueId: value.id, valueName: value.name, label: value.label };
      } catch (error) {
        if (isReferenceDataError(error) && error.code === 'UNKNOWN_ENUM_VALUE') {
          throw fail('PREDEFINED_VALUE_NOT_FOUND', 'Predefined value is not part of the owning enum.', {
            field: 'value',
            ownerKind,
          });
        }
        throw error;
      }
    }
    try {
      const node = await dictionaries.getNode(owner, valueRef);
      return { valueId: node.id, valueName: node.id, label: node.label };
    } catch (error) {
      if (isReferenceDataError(error) && error.code === 'DICTIONARY_NODE_NOT_FOUND') {
        throw fail('PREDEFINED_VALUE_NOT_FOUND', 'Predefined value is not part of the owning dictionary.', {
          field: 'value',
          ownerKind,
        });
      }
      throw error;
    }
  };

  const targetStillExists = async (record: PredefinedValueRecord): Promise<boolean> => {
    if (record.ownerKind === 'enum') {
      return catalog.has(record.owner) && catalog.valuesOf(record.owner).some((value) => value.id === record.valueId);
    }
    try {
      await dictionaries.getNode(record.owner, record.valueId);
      return true;
    } catch {
      return false;
    }
  };

  const resolve = async (
    ownerKind: PredefinedOwnerKind,
    owner: string,
    code: string,
  ): Promise<PredefinedValueRecord> => {
    const kind = assertOwnerKind(ownerKind);
    // START_BLOCK_RESOLVE_VALUE
    const record = await repository.get(kind, owner, code);
    if (record === undefined) {
      logger.warn(`${PREDEFINED_RESOLVE_MARKER} resolution rejected: unknown predefined value`);
      throw fail('PREDEFINED_VALUE_NOT_FOUND', 'Predefined value is not registered for this owner.', {
        field: 'code',
        ownerKind: kind,
      });
    }
    if (record.removedAt !== null) {
      logger.warn(`${PREDEFINED_RESOLVE_MARKER} resolution rejected: predefined value was removed`);
      throw fail('PREDEFINED_VALUE_REMOVED', 'Predefined value was removed and can no longer be resolved.', {
        field: 'code',
        ownerKind: kind,
      });
    }
    if (!(await targetStillExists(record))) {
      logger.warn(`${PREDEFINED_RESOLVE_MARKER} resolution rejected: target no longer exists`);
      throw fail('PREDEFINED_VALUE_REMOVED', 'Predefined value target was removed and can no longer be resolved.', {
        field: 'code',
        ownerKind: kind,
      });
    }
    logger.info(`${PREDEFINED_RESOLVE_MARKER} resolved ${kind}/${record.owner}/${record.code}`);
    return record;
    // END_BLOCK_RESOLVE_VALUE
  };

  return Object.freeze({
    list: async (
      ownerKind: PredefinedOwnerKind,
      owner: string,
    ): Promise<readonly PredefinedValueRecord[]> => {
      const kind = assertOwnerKind(ownerKind);
      const records = await repository.list(kind, owner);
      const visible: PredefinedValueRecord[] = [];
      for (const record of records) {
        if (record.removedAt !== null) {
          continue;
        }
        if (await targetStillExists(record)) {
          visible.push(record);
        }
      }
      return Object.freeze(visible);
    },
    resolve,
    register: async (input: RegisterPredefinedValueInput): Promise<PredefinedValueRecord> => {
      const ownerKind = assertOwnerKind(input.ownerKind);
      const owner = assertNonEmpty(input.owner, 'predefined.owner');
      const code = assertNonEmpty(input.code, 'predefined.code');
      const valueRef = assertNonEmpty(input.value, 'predefined.value');
      await assertOwnerExists(ownerKind, owner);
      const target = await resolveTarget(ownerKind, owner, valueRef);
      if ((await repository.get(ownerKind, owner, code)) !== undefined) {
        throw fail('PREDEFINED_VALUE_EXISTS', 'Predefined code is already registered for this owner.', {
          field: 'code',
          ownerKind,
        });
      }
      const record: PredefinedValueRecord = Object.freeze({
        ownerKind,
        owner,
        code,
        valueId: target.valueId,
        valueName: target.valueName,
        label: target.label,
        createdAt: nowIso(),
        removedAt: null,
      });
      await repository.save(record);
      return record;
    },
    remove: async (
      ownerKind: PredefinedOwnerKind,
      owner: string,
      code: string,
    ): Promise<PredefinedValueRecord> => {
      const kind = assertOwnerKind(ownerKind);
      const record = await repository.get(kind, owner, code);
      if (record === undefined) {
        throw fail('PREDEFINED_VALUE_NOT_FOUND', 'Predefined value is not registered for this owner.', {
          field: 'code',
          ownerKind: kind,
        });
      }
      if (record.removedAt !== null) {
        throw fail('PREDEFINED_VALUE_REMOVED', 'Predefined value was already removed.', {
          field: 'code',
          ownerKind: kind,
        });
      }
      const removed: PredefinedValueRecord = Object.freeze({ ...record, removedAt: nowIso() });
      await repository.save(removed);
      return removed;
    },
    has: async (ownerKind: PredefinedOwnerKind, owner: string, code: string): Promise<boolean> => {
      const kind = assertOwnerKind(ownerKind);
      const record = await repository.get(kind, owner, code);
      if (record === undefined || record.removedAt !== null) {
        return false;
      }
      return targetStillExists(record);
    },
  });
}

// ---------------------------------------------------------------------------
// Custom property sets
// ---------------------------------------------------------------------------

export const CUSTOM_PROPERTY_TYPES = Object.freeze([
  'string',
  'number',
  'boolean',
  'date',
  'enumRef',
] as const);

export type CustomPropertyType = (typeof CUSTOM_PROPERTY_TYPES)[number];

export interface CustomPropertyDefinitionRecord {
  readonly ownerKind: string;
  readonly code: string;
  readonly label: string;
  readonly type: CustomPropertyType;
  readonly required: boolean;
  readonly enumName: string | null;
  readonly createdAt: string;
}

/** Stored as a schema-less key/value row: no per-property columns are ever added. */
export interface CustomPropertyValueRecord {
  readonly ownerKind: string;
  readonly ownerId: string;
  readonly code: string;
  readonly type: CustomPropertyType;
  /** ISO `YYYY-MM-DD` for date, stable `<enum>.<value>` id for enumRef, raw scalar otherwise. */
  readonly value: string | number | boolean;
  readonly updatedAt: string;
}

export interface CustomPropertyDefinitionInput {
  readonly ownerKind: string;
  readonly code: string;
  readonly label: string;
  readonly type: CustomPropertyType;
  readonly required?: boolean | undefined;
  readonly enumName?: string | undefined;
}

export interface CustomPropertyValueInput {
  readonly ownerKind: string;
  readonly ownerId: string;
  readonly code: string;
  readonly value: string | number | boolean;
}

export interface CustomPropertyRepository {
  getDefinition(ownerKind: string, code: string): Promise<CustomPropertyDefinitionRecord | undefined>;
  listDefinitions(ownerKind: string): Promise<readonly CustomPropertyDefinitionRecord[]>;
  saveDefinition(definition: CustomPropertyDefinitionRecord): Promise<void>;
  deleteDefinition(ownerKind: string, code: string): Promise<boolean>;
  getValue(ownerKind: string, ownerId: string, code: string): Promise<CustomPropertyValueRecord | undefined>;
  listValues(ownerKind: string, ownerId: string): Promise<readonly CustomPropertyValueRecord[]>;
  saveValue(value: CustomPropertyValueRecord): Promise<void>;
  deleteValuesForDefinition(ownerKind: string, code: string): Promise<number>;
  deleteValuesForOwner(ownerKind: string, ownerId: string): Promise<number>;
}

export function createInMemoryCustomPropertyRepository(): CustomPropertyRepository {
  const definitions = new Map<string, Map<string, CustomPropertyDefinitionRecord>>();
  const values = new Map<string, Map<string, Map<string, CustomPropertyValueRecord>>>();

  const definitionBucket = (ownerKind: string): Map<string, CustomPropertyDefinitionRecord> => {
    let bucket = definitions.get(ownerKind);
    if (bucket === undefined) {
      bucket = new Map<string, CustomPropertyDefinitionRecord>();
      definitions.set(ownerKind, bucket);
    }
    return bucket;
  };

  const valueBucket = (ownerKind: string): Map<string, Map<string, CustomPropertyValueRecord>> => {
    let bucket = values.get(ownerKind);
    if (bucket === undefined) {
      bucket = new Map<string, Map<string, CustomPropertyValueRecord>>();
      values.set(ownerKind, bucket);
    }
    return bucket;
  };

  return Object.freeze({
    getDefinition: async (
      ownerKind: string,
      code: string,
    ): Promise<CustomPropertyDefinitionRecord | undefined> => definitions.get(ownerKind)?.get(code),
    listDefinitions: async (ownerKind: string): Promise<readonly CustomPropertyDefinitionRecord[]> => {
      const bucket = definitions.get(ownerKind);
      return Object.freeze(bucket === undefined ? [] : [...bucket.values()]);
    },
    saveDefinition: async (definition: CustomPropertyDefinitionRecord): Promise<void> => {
      definitionBucket(definition.ownerKind).set(definition.code, Object.freeze({ ...definition }));
    },
    deleteDefinition: async (ownerKind: string, code: string): Promise<boolean> =>
      definitions.get(ownerKind)?.delete(code) ?? false,
    getValue: async (
      ownerKind: string,
      ownerId: string,
      code: string,
    ): Promise<CustomPropertyValueRecord | undefined> => values.get(ownerKind)?.get(ownerId)?.get(code),
    listValues: async (
      ownerKind: string,
      ownerId: string,
    ): Promise<readonly CustomPropertyValueRecord[]> => {
      const bucket = values.get(ownerKind)?.get(ownerId);
      return Object.freeze(bucket === undefined ? [] : [...bucket.values()]);
    },
    saveValue: async (value: CustomPropertyValueRecord): Promise<void> => {
      const owners = valueBucket(value.ownerKind);
      let ownerValues = owners.get(value.ownerId);
      if (ownerValues === undefined) {
        ownerValues = new Map<string, CustomPropertyValueRecord>();
        owners.set(value.ownerId, ownerValues);
      }
      ownerValues.set(value.code, Object.freeze({ ...value }));
    },
    deleteValuesForDefinition: async (ownerKind: string, code: string): Promise<number> => {
      const owners = values.get(ownerKind);
      if (owners === undefined) {
        return 0;
      }
      let removed = 0;
      for (const ownerValues of owners.values()) {
        if (ownerValues.delete(code)) {
          removed += 1;
        }
      }
      return removed;
    },
    deleteValuesForOwner: async (ownerKind: string, ownerId: string): Promise<number> => {
      const ownerValues = values.get(ownerKind)?.get(ownerId);
      if (ownerValues === undefined) {
        return 0;
      }
      const removed = ownerValues.size;
      values.get(ownerKind)?.delete(ownerId);
      return removed;
    },
  });
}

export interface CustomPropertyServiceOptions {
  readonly catalog: EnumCatalog;
  readonly repository?: CustomPropertyRepository | undefined;
  readonly clock?: ReferenceDataClock | undefined;
  readonly logger?: ReferenceDataLogger | undefined;
}

export interface CustomPropertyService {
  defineProperty(input: CustomPropertyDefinitionInput): Promise<CustomPropertyDefinitionRecord>;
  listDefinitions(ownerKind: string): Promise<readonly CustomPropertyDefinitionRecord[]>;
  getDefinition(ownerKind: string, code: string): Promise<CustomPropertyDefinitionRecord>;
  removeDefinition(ownerKind: string, code: string): Promise<number>;
  setValue(input: CustomPropertyValueInput): Promise<CustomPropertyValueRecord>;
  getValue(ownerKind: string, ownerId: string, code: string): Promise<CustomPropertyValueRecord>;
  listValues(ownerKind: string, ownerId: string): Promise<readonly CustomPropertyValueRecord[]>;
  clearValues(ownerKind: string, ownerId: string): Promise<number>;
  assertRequiredValues(ownerKind: string, ownerId: string): Promise<void>;
}

function isCustomPropertyType(value: string): value is CustomPropertyType {
  return CUSTOM_PROPERTY_TYPES.includes(value as CustomPropertyType);
}

function isCanonicalIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) {
    return false;
  }
  const yearText = match[1];
  const monthText = match[2];
  const dayText = match[3];
  if (yearText === undefined || monthText === undefined || dayText === undefined) {
    return false;
  }
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

// START_CONTRACT: createCustomPropertyService
// Inputs: canonical catalogue, injected repository/clock/logger.
// Outputs: typed definitions and values stored as key/value rows (no per-property columns).
// Errors: CUSTOM_PROPERTY_* typed errors; no value payload is ever logged.
// Invariants: values are isolated by owner kind + owner id + definition; removed definitions reject access.
// END_CONTRACT: createCustomPropertyService
export function createCustomPropertyService(
  options: CustomPropertyServiceOptions,
): CustomPropertyService {
  const { catalog } = options;
  const repository = options.repository ?? createInMemoryCustomPropertyRepository();
  const clock = options.clock ?? createSystemClock();
  const logger = options.logger ?? createNoopReferenceDataLogger();

  const nowIso = (): string => clock.now().toISOString();

  const getDefinition = async (
    ownerKind: string,
    code: string,
  ): Promise<CustomPropertyDefinitionRecord> => {
    assertNonEmpty(ownerKind, 'property.ownerKind');
    assertNonEmpty(code, 'property.code');
    const definition = await repository.getDefinition(ownerKind, code);
    if (definition === undefined) {
      throw fail('CUSTOM_PROPERTY_DEFINITION_NOT_FOUND', 'Custom property definition was not found.', {
        field: 'code',
        ownerKind,
      });
    }
    return definition;
  };

  const logValidation = (accepted: boolean, definition: CustomPropertyDefinitionRecord): void => {
    const suffix = `${definition.code}/${definition.type}`;
    if (accepted) {
      logger.info(`${CUSTOM_PROPERTY_VALIDATE_MARKER} value validated ${suffix}`);
    } else {
      logger.warn(`${CUSTOM_PROPERTY_VALIDATE_MARKER} value rejected ${suffix}`);
    }
  };

  const normalizeValue = (
    definition: CustomPropertyDefinitionRecord,
    raw: string | number | boolean,
  ): string | number | boolean => {
    switch (definition.type) {
      case 'string':
        if (typeof raw !== 'string') {
          logValidation(false, definition);
          throw fail('CUSTOM_PROPERTY_TYPE_MISMATCH', 'Custom property expects a string value.', {
            field: 'value',
            code: definition.code,
            expected: definition.type,
            received: typeof raw,
          });
        }
        return raw;
      case 'number':
        if (typeof raw !== 'number' || !Number.isFinite(raw)) {
          logValidation(false, definition);
          throw fail('CUSTOM_PROPERTY_TYPE_MISMATCH', 'Custom property expects a finite number value.', {
            field: 'value',
            code: definition.code,
            expected: definition.type,
            received: typeof raw,
          });
        }
        return raw;
      case 'boolean':
        if (typeof raw !== 'boolean') {
          logValidation(false, definition);
          throw fail('CUSTOM_PROPERTY_TYPE_MISMATCH', 'Custom property expects a boolean value.', {
            field: 'value',
            code: definition.code,
            expected: definition.type,
            received: typeof raw,
          });
        }
        return raw;
      case 'date':
        if (typeof raw !== 'string' || !isCanonicalIsoDate(raw)) {
          logValidation(false, definition);
          throw fail('CUSTOM_PROPERTY_TYPE_MISMATCH', 'Custom property expects a canonical YYYY-MM-DD date.', {
            field: 'value',
            code: definition.code,
            expected: definition.type,
            received: typeof raw,
          });
        }
        return raw;
      case 'enumRef': {
        if (typeof raw !== 'string') {
          logValidation(false, definition);
          throw fail('CUSTOM_PROPERTY_TYPE_MISMATCH', 'Custom property expects an enum value reference.', {
            field: 'value',
            code: definition.code,
            expected: definition.type,
            received: typeof raw,
          });
        }
        const enumName = definition.enumName;
        if (enumName === null) {
          logValidation(false, definition);
          throw fail('CUSTOM_PROPERTY_ENUM_REF_NOT_FOUND', 'Custom property has no enum reference configured.', {
            field: 'enumName',
            code: definition.code,
          });
        }
        try {
          const value = catalog.getValue(enumName, raw);
          return value.id;
        } catch (error) {
          if (isReferenceDataError(error) && error.code === 'UNKNOWN_ENUM_VALUE') {
            logValidation(false, definition);
            throw fail('CUSTOM_PROPERTY_ENUM_REF_NOT_FOUND', 'Custom property enum reference is unknown.', {
              field: 'value',
              code: definition.code,
              enumName,
            });
          }
          throw error;
        }
      }
    }
  };

  return Object.freeze({
    defineProperty: async (
      input: CustomPropertyDefinitionInput,
    ): Promise<CustomPropertyDefinitionRecord> => {
      const ownerKind = assertNonEmpty(input.ownerKind, 'property.ownerKind');
      const code = assertNonEmpty(input.code, 'property.code');
      const label = assertNonEmpty(input.label, 'property.label');
      if (!isCustomPropertyType(input.type)) {
        throw fail('REFERENCEDATA_INVALID_INPUT', 'Unknown custom property type.', { field: 'type' });
      }
      const required = input.required ?? false;
      if (typeof required !== 'boolean') {
        throw fail('REFERENCEDATA_INVALID_INPUT', 'Custom property required flag must be boolean.', {
          field: 'required',
        });
      }
      let enumName: string | null = null;
      if (input.type === 'enumRef') {
        enumName = assertNonEmpty(input.enumName ?? '', 'property.enumName');
        if (!catalog.has(enumName)) {
          throw fail('CUSTOM_PROPERTY_ENUM_REF_NOT_FOUND', 'Custom property references an unknown enum.', {
            field: 'enumName',
            code,
          });
        }
      } else if (input.enumName !== undefined) {
        throw fail('REFERENCEDATA_INVALID_INPUT', 'Only enumRef custom properties may declare an enumName.', {
          field: 'enumName',
          code,
        });
      }
      if ((await repository.getDefinition(ownerKind, code)) !== undefined) {
        throw fail('CUSTOM_PROPERTY_DEFINITION_EXISTS', 'Custom property definition already exists.', {
          field: 'code',
          ownerKind,
        });
      }
      const definition: CustomPropertyDefinitionRecord = Object.freeze({
        ownerKind,
        code,
        label,
        type: input.type,
        required,
        enumName,
        createdAt: nowIso(),
      });
      await repository.saveDefinition(definition);
      return definition;
    },
    listDefinitions: async (ownerKind: string): Promise<readonly CustomPropertyDefinitionRecord[]> => {
      assertNonEmpty(ownerKind, 'property.ownerKind');
      const definitions = await repository.listDefinitions(ownerKind);
      return Object.freeze([...definitions].sort((left, right) => compareCodes(left.code, right.code)));
    },
    getDefinition,
    removeDefinition: async (ownerKind: string, code: string): Promise<number> => {
      await getDefinition(ownerKind, code);
      const removedValues = await repository.deleteValuesForDefinition(ownerKind, code);
      const removedDefinition = await repository.deleteDefinition(ownerKind, code);
      if (!removedDefinition) {
        throw fail('CUSTOM_PROPERTY_DEFINITION_NOT_FOUND', 'Custom property definition was not found.', {
          field: 'code',
          ownerKind,
        });
      }
      return removedValues;
    },
    setValue: async (input: CustomPropertyValueInput): Promise<CustomPropertyValueRecord> => {
      const ownerId = assertNonEmpty(input.ownerId, 'property.ownerId');
      const definition = await getDefinition(input.ownerKind, input.code);
      const value = normalizeValue(definition, input.value);
      const record: CustomPropertyValueRecord = Object.freeze({
        ownerKind: definition.ownerKind,
        ownerId,
        code: definition.code,
        type: definition.type,
        value,
        updatedAt: nowIso(),
      });
      await repository.saveValue(record);
      logValidation(true, definition);
      return record;
    },
    getValue: async (ownerKind: string, ownerId: string, code: string): Promise<CustomPropertyValueRecord> => {
      await getDefinition(ownerKind, code);
      assertNonEmpty(ownerId, 'property.ownerId');
      const value = await repository.getValue(ownerKind, ownerId, code);
      if (value === undefined) {
        throw fail('CUSTOM_PROPERTY_VALUE_NOT_FOUND', 'Custom property value is not set for this owner.', {
          field: 'code',
          ownerKind,
        });
      }
      return value;
    },
    listValues: async (ownerKind: string, ownerId: string): Promise<readonly CustomPropertyValueRecord[]> => {
      assertNonEmpty(ownerKind, 'property.ownerKind');
      assertNonEmpty(ownerId, 'property.ownerId');
      const definitions = await repository.listDefinitions(ownerKind);
      const definedCodes = new Set(definitions.map((definition) => definition.code));
      const stored = await repository.listValues(ownerKind, ownerId);
      const visible = stored
        .filter((value) => definedCodes.has(value.code))
        .sort((left, right) => compareCodes(left.code, right.code));
      return Object.freeze(visible);
    },
    clearValues: async (ownerKind: string, ownerId: string): Promise<number> => {
      assertNonEmpty(ownerKind, 'property.ownerKind');
      assertNonEmpty(ownerId, 'property.ownerId');
      return repository.deleteValuesForOwner(ownerKind, ownerId);
    },
    assertRequiredValues: async (ownerKind: string, ownerId: string): Promise<void> => {
      assertNonEmpty(ownerKind, 'property.ownerKind');
      assertNonEmpty(ownerId, 'property.ownerId');
      const definitions = await repository.listDefinitions(ownerKind);
      const required = definitions.filter((definition) => definition.required);
      if (required.length === 0) {
        return;
      }
      const stored = await repository.listValues(ownerKind, ownerId);
      const present = new Set(stored.map((value) => value.code));
      const missing = required
        .filter((definition) => !present.has(definition.code))
        .map((definition) => definition.code)
        .sort(compareCodes);
      if (missing.length > 0) {
        throw fail('CUSTOM_PROPERTY_REQUIRED_MISSING', 'Required custom property values are missing.', {
          field: 'code',
          ownerKind,
          codes: missing.join(','),
        });
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

export interface ReferenceDataDependencies {
  readonly clock?: ReferenceDataClock | undefined;
  readonly logger?: ReferenceDataLogger | undefined;
  readonly dictionaryRepository?: DictionaryRepository | undefined;
  readonly predefinedValueRepository?: PredefinedValueRepository | undefined;
  readonly customPropertyRepository?: CustomPropertyRepository | undefined;
}

export interface ReferenceCatalogService {
  readonly catalog: EnumCatalog;
  readonly statuses: StatusDictionaryService;
  readonly dictionaries: HierarchicalDictionaryService;
  readonly predefined: PredefinedValueRegistry;
  readonly customProperties: CustomPropertyService;
}

// START_CONTRACT: createReferenceCatalogService
// Inputs: optional injected clock, logger and repositories. Outputs: one wired ReferenceData instance.
// Errors: construction fails closed when the canonical source violates its own invariants.
// Invariants: every service shares the same catalogue and secret-free logger; no global state.
// END_CONTRACT: createReferenceCatalogService
export function createReferenceCatalogService(
  dependencies: ReferenceDataDependencies = {},
): ReferenceCatalogService {
  const clock = dependencies.clock ?? createSystemClock();
  const logger = dependencies.logger ?? createNoopReferenceDataLogger();
  const catalog = createEnumCatalog({ logger });
  const statuses = createStatusDictionaryService(catalog);
  const dictionaries = createHierarchicalDictionaryService({
    repository: dependencies.dictionaryRepository,
    clock,
    logger,
  });
  const predefined = createPredefinedValueRegistry({
    catalog,
    dictionaries,
    repository: dependencies.predefinedValueRepository,
    clock,
    logger,
  });
  const customProperties = createCustomPropertyService({
    catalog,
    repository: dependencies.customPropertyRepository,
    clock,
    logger,
  });

  return Object.freeze({ catalog, statuses, dictionaries, predefined, customProperties });
}
