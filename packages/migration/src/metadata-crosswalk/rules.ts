// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define deterministic, fail-closed metadata-to-module crosswalk rules.
// SCOPE: Ordered exact-name rules, bounded prefix rules, and safe metadata-type defaults.
// DEPENDS: docs/graph-index.xml module identifiers; no source payload or credential values.
// LINKS: docs/modules/M-005.xml; docs/verification/V-M-005.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// resolveCrosswalkRule -> first exact-name match, then first prefix match, then a safe type default
// exact/prefix/type rule tables -> approved M-005 parity mappings with no initial exclusions
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Encode the corrected RFC, task, billing, timesheet, payroll, and infrastructure mappings.
// - Keep Catalog and Report mappings exhaustive and exact so unknown names fail closed.
// - Apply exact names before ordered prefixes and reserve type defaults for known platform types.
// - Produce no approved-exclusion rules for the initial SUP 2.05 baseline.
// END_CHANGE_SUMMARY

export type MetadataClassification =
  | "port"
  | "platform-replacement"
  | "approved-exclusion";

export interface MetadataCrosswalkRule {
  readonly id: string;
  readonly metadataType: string;
  readonly exactNames?: readonly string[];
  readonly prefix?: string;
  readonly targetModule: string;
  readonly classification: MetadataClassification;
  readonly approvalRef?: string;
}

function exact(
  id: string,
  metadataType: string,
  exactNames: string | readonly string[],
  targetModule: string,
  classification: MetadataClassification = "port",
): MetadataCrosswalkRule {
  return {
    id,
    metadataType,
    exactNames: typeof exactNames === "string" ? [exactNames] : exactNames,
    targetModule,
    classification,
  };
}

function prefix(
  id: string,
  metadataType: string,
  prefixValue: string,
  targetModule: string,
  classification: MetadataClassification = "port",
): MetadataCrosswalkRule {
  return {
    id,
    metadataType,
    prefix: prefixValue,
    targetModule,
    classification,
  };
}

function metadataTypeDefault(
  id: string,
  metadataType: string,
  targetModule: string,
  classification: MetadataClassification = "port",
): MetadataCrosswalkRule {
  return {
    id,
    metadataType,
    targetModule,
    classification,
  };
}

// Exact rules are evaluated before every prefix rule. Within each table, array order is
// authoritative first-match order. Catalog and Report intentionally have no catch-all rule.
const EXACT_RULES: readonly MetadataCrosswalkRule[] = Object.freeze([
  exact(
    "configuration.sup",
    "Configuration",
    "SUP",
    "M-005",
    "platform-replacement",
  ),

  // Accumulation registers: billing, LUVr losses, leave, and payroll.
  exact(
    "accumulation-register.luvr-losses",
    "AccumulationRegister",
    ["ПотериПоЛУВР", "ПотериПоЛУВРДетали", "ОплатаПоRFC"],
    "M-031",
  ),
  exact(
    "accumulation-register.leave-days",
    "AccumulationRegister",
    "РасчетОтпускныхДней",
    "M-028",
  ),
  exact(
    "accumulation-register.payroll",
    "AccumulationRegister",
    "РасчетныйЛист",
    "M-032",
  ),

  // Catalogs: exhaustive SUP 2.05 inventory.
  exact(
    "catalog.infrastructure",
    "Catalog",
    ["Базы", "Сервера", "УчетныеЗаписиОблаков"],
    "M-012",
  ),
  exact(
    "catalog.telegram",
    "Catalog",
    "Telegram_КомандыСистемы",
    "M-042",
  ),
  exact(
    "catalog.workforce-documents",
    "Catalog",
    "ВидыДокументовФизическихЛиц",
    "M-011",
  ),
  exact(
    "catalog.contact-information",
    "Catalog",
    "ВидыКонтактнойИнформации",
    "M-010",
  ),
  exact(
    "catalog.identity",
    "Catalog",
    [
      "ВнешниеПользователи",
      "ГруппыВнешнихПользователей",
      "ГруппыДоступа",
      "ГруппыПользователей",
      "Пользователи",
      "ПрофилиГруппДоступа",
    ],
    "M-003",
  ),
  exact("catalog.contracts", "Catalog", "Договоры", "M-013"),
  exact("catalog.workforce", "Catalog", "Должности", "M-011"),
  exact("catalog.notes", "Catalog", "Заметки", "M-023"),
  exact(
    "catalog.custom-properties",
    "Catalog",
    ["ЗначенияСвойствОбъектов", "НаборыДополнительныхРеквизитовИСведений"],
    "M-014",
  ),
  exact("catalog.problem-classes", "Catalog", "КлассыПроблем", "M-024"),
  exact(
    "catalog.comments",
    "Catalog",
    ["КомментарииИсполнителя", "КомментарииКлиента"],
    "M-023",
  ),
  exact(
    "catalog.client-contacts",
    "Catalog",
    ["КонтактныеЛица", "Контрагенты"],
    "M-010",
  ),
  exact("catalog.attendance-places", "Catalog", "МестаПребывания", "M-027"),
  exact("catalog.organizations", "Catalog", "Организации", "M-011"),
  exact("catalog.mailboxes", "Catalog", "ПочтовыеЯщики", "M-041"),
  exact(
    "catalog.infrastructure-services",
    "Catalog",
    ["Сервисы", "Системы"],
    "M-012",
  ),
  exact(
    "catalog.workforce-people",
    "Catalog",
    ["Сотрудники", "СотрудникиКлиента", "ФизическиеЛица"],
    "M-011",
  ),
  exact(
    "catalog.administration-work-types",
    "Catalog",
    "ТипыРаботАдминистрирования",
    "M-014",
  ),

  // Characteristic types and command surfaces.
  exact(
    "characteristic.access",
    "ChartOfCharacteristicTypes",
    "ВидыДоступа",
    "M-003",
  ),
  exact(
    "characteristic.custom-properties",
    "ChartOfCharacteristicTypes",
    "ДополнительныеРеквизитыИСведения",
    "M-014",
  ),
  exact(
    "command-group.organizer",
    "CommandGroup",
    "Органайзер",
    "M-008",
    "platform-replacement",
  ),
  exact(
    "command-group.reports",
    "CommandGroup",
    "Отчеты",
    "M-053",
    "platform-replacement",
  ),
  exact(
    "command-group.print",
    "CommandGroup",
    "Печать",
    "M-044",
    "platform-replacement",
  ),
  exact(
    "common-command.notes",
    "CommonCommand",
    ["ЗаметкиПоПредмету", "СоздатьЗаметкуПоПредмету"],
    "M-023",
    "platform-replacement",
  ),
  exact(
    "common-command.mail",
    "CommonCommand",
    "ОтправкаПисем",
    "M-041",
    "platform-replacement",
  ),
  exact(
    "common-command.access",
    "CommonCommand",
    ["ПраваДоступа", "ПраваПоЗначениямДоступа"],
    "M-003",
    "platform-replacement",
  ),
  exact(
    "common-command.files",
    "CommonCommand",
    ["ПрикрепленныеФайлы", "УстановитьРасширениеРаботыСФайлами"],
    "M-044",
    "platform-replacement",
  ),
  exact(
    "common-command.related-documents",
    "CommonCommand",
    "СвязанныеДокументы",
    "M-023",
    "platform-replacement",
  ),
  exact(
    "common-command.reminders",
    "CommonCommand",
    "УстановитьНапоминаниеПоПредмету",
    "M-023",
    "platform-replacement",
  ),
  exact(
    "common-command.hierarchy",
    "CommonCommand",
    "СтруктураПодчиненности",
    "M-011",
    "platform-replacement",
  ),

  // Common forms are implemented by the web shell or their domain owner.
  exact(
    "common-form.contacts",
    "CommonForm",
    ["ВводАдреса", "ВводТелефона"],
    "M-010",
    "platform-replacement",
  ),
  exact(
    "common-form.audit-admin",
    "CommonForm",
    [
      "ВключениеЖурналаРегистрации",
      "ВыборОбъектовМетаданных",
      "ИсторияИзмененияРеквизита",
      "НерекомендуемаяВерсияПлатформы",
      "ПараметрыАдминистрированияСервернойИБ",
      "ФормаКонстант",
    ],
    "M-004",
    "platform-replacement",
  ),
  exact(
    "common-form.shell",
    "CommonForm",
    [
      "Вопрос",
      "ВыборСтандартногоПериодаДень",
      "ПредупрежденияПриЗавершенииРаботы",
    ],
    "M-008",
    "platform-replacement",
  ),
  exact(
    "common-form.files",
    "CommonForm",
    ["ВопросОбУстановкеРасширенияРаботыСФайлами", "ПоискПоИндексу"],
    "M-044",
    "platform-replacement",
  ),
  exact(
    "common-form.exchange",
    "CommonForm",
    "ВыборУзловПлановОбмена",
    "M-006",
    "platform-replacement",
  ),
  exact(
    "common-form.tasks",
    "CommonForm",
    "ПоискЗадач",
    "M-022",
    "platform-replacement",
  ),
  exact(
    "common-form.access",
    "CommonForm",
    ["ПраваДоступа", "ПраваДоступаУпрощенно", "ПраваПоЗначениямДоступа"],
    "M-003",
    "platform-replacement",
  ),
  exact(
    "common-form.properties",
    "CommonForm",
    "РедактированиеЗначенийСвойств",
    "M-014",
    "platform-replacement",
  ),
  exact(
    "common-form.collaboration",
    "CommonForm",
    "СвязанныеДокументы",
    "M-023",
    "platform-replacement",
  ),
  exact(
    "common-form.hierarchy",
    "CommonForm",
    "СтруктураПодчиненности",
    "M-011",
    "platform-replacement",
  ),

  // Common modules with names that do not belong to a bounded prefix family.
  exact("common-module.line-input", "CommonModule", "ВводПоСтроке", "M-008"),
  exact("common-module.shared-functions", "CommonModule", "ОбщиеФункции", "M-004"),
  exact(
    "common-module.legacy-shared-functions",
    "CommonModule",
    "ут13_ОбщегоНазначенияКлиентСервер",
    "M-004",
  ),

  exact(
    "common-template.clipboard-picture",
    "CommonTemplate",
    "КомпонентаПолученияКартинкиИзБуфера",
    "M-044",
    "platform-replacement",
  ),
  exact(
    "common-template.hierarchy",
    "CommonTemplate",
    "СтруктураПодчиненности",
    "M-011",
    "platform-replacement",
  ),

  // Constants and feature options retain their domain owner.
  exact(
    "constant.audit-recipients",
    "Constant",
    "АдресатыПолученияОтчетаПоЖурналуРегистрации",
    "M-004",
  ),
  exact(
    "constant.payroll-bonus-limits",
    "Constant",
    ["ГраницаБонусовВерхняя", "ГраницаБонусовНижняя"],
    "M-032",
  ),
  exact(
    "constant.release-rfs-transition",
    "Constant",
    "ДатаПереходаОписанияДляРелизаВРФС",
    "M-025",
  ),
  exact(
    "constant.access",
    "Constant",
    [
      "ДобавлятьРуководителямДоступПодчиненных",
      "ИспользоватьВнешнихПользователей",
      "ИспользоватьГруппыПользователей",
      "ОграничиватьДоступНаУровнеЗаписей",
    ],
    "M-003",
  ),
  exact("constant.shell-title", "Constant", "ЗаголовокСистемы", "M-008"),
  exact(
    "constant.custom-properties",
    "Constant",
    "ИспользоватьДополнительныеРеквизитыИСведения",
    "M-014",
  ),
  exact(
    "constant.collaboration",
    "Constant",
    ["ИспользоватьЗаметки", "ИспользоватьНапоминанияПользователя"],
    "M-023",
  ),
  exact(
    "constant.search",
    "Constant",
    "ИспользоватьПолнотекстовыйПоиск",
    "M-044",
  ),
  exact(
    "constant.file-storage",
    "Constant",
    ["КаталогХраненияФайлов", "СпособХраненияФайлов"],
    "M-044",
  ),
  exact(
    "constant.payroll-bonus-coefficients",
    "Constant",
    ["КоэфицентБонуса1", "КоэфицентБонуса2", "КоэфицентБонуса3"],
    "M-032",
  ),
  exact(
    "constant.background-jobs",
    "Constant",
    "НастройкиВыполненияРегламентныхЗаданий",
    "M-055",
  ),
  exact("constant.leave-days", "Constant", "ОтпускныеДни", "M-028"),
  exact(
    "constant.infobase-administration",
    "Constant",
    "ПараметрыАдминистрированияИБ",
    "M-054",
  ),
  exact(
    "constant.leave-notifications",
    "Constant",
    "ПолучателиУведомленияОтпускОтозван",
    "M-028",
  ),
  exact(
    "constant.schedule-notifications",
    "Constant",
    "РассылкаОНезаполненномГрафикеСотрудникам",
    "M-027",
  ),
  exact("constant.luvr-help", "Constant", "РедактируемаяСправкаЛУВР", "M-031"),
  exact("constant.trainee-rate", "Constant", "СтавкаСтажера", "M-032"),

  // Data processors: domain tools, portal views, workbenches, and administration.
  exact("processor.web-communicator", "DataProcessor", "WEBКоммуникатор", "M-052"),
  exact("processor.active-users", "DataProcessor", "АктивныеПользователи", "M-003"),
  exact(
    "processor.block-connections",
    "DataProcessor",
    "БлокировкаСоединенийСИнформационнойБазой",
    "M-054",
  ),
  exact(
    "processor.task-transfer",
    "DataProcessor",
    "ГрупповойПереносЗадачМеждуПроектами",
    "M-022",
  ),
  exact(
    "processor.task-journals",
    "DataProcessor",
    ["ЖурналЗадач", "ЖурналЗадачКлиент"],
    "M-022",
  ),
  exact("processor.comment-journal", "DataProcessor", "ЖурналКомментариев", "M-023"),
  exact("processor.rfc-journal", "DataProcessor", "ЖурналНезакрытыхRFC", "M-021"),
  exact("processor.mail-journal", "DataProcessor", "ЖурналПисем", "M-041"),
  exact("processor.work-journal", "DataProcessor", "ЖурналРабот", "M-026"),
  exact("processor.audit-journal", "DataProcessor", "ЖурналРегистрации", "M-004"),
  exact("processor.portal-rfc-tasks", "DataProcessor", "ЗадачиRFCДляСайта", "M-052"),
  exact("processor.portal-client-tasks", "DataProcessor", "ЗадачиКлиента", "M-052"),
  exact("processor.manager-workbench", "DataProcessor", "ЗадачиМенеджера", "M-050"),
  exact(
    "processor.developer-workbench",
    "DataProcessor",
    ["ЗадачиРазработчика", "ЗадачиРазработчикаNew", "ЗадачиРазработчикаТакси"],
    "M-050",
  ),
  exact(
    "processor.personal-data",
    "DataProcessor",
    "ЗащитаПерсональныхДанных",
    "M-004",
  ),
  exact("processor.database-repair", "DataProcessor", "ИсправлениеОшибокБД", "M-054"),
  exact(
    "processor.audit-control",
    "DataProcessor",
    "КонтрольЖурналаРегистрации",
    "M-004",
  ),
  exact(
    "processor.backup-settings",
    "DataProcessor",
    "НастройкаРезервногоКопированияИБ",
    "M-054",
  ),
  exact("processor.luvr-print", "DataProcessor", "ПечатьЛУВРаПодпроекты", "M-031"),
  exact(
    "processor.full-text-search",
    "DataProcessor",
    "ПолнотекстовыйПоискВДанных",
    "M-044",
  ),
  exact(
    "processor.background-jobs",
    "DataProcessor",
    "РегламентныеИФоновыеЗадания",
    "M-055",
  ),
  exact("processor.backup", "DataProcessor", "РезервноеКопированиеИБ", "M-054"),
  exact(
    "processor.password-change",
    "DataProcessor",
    "СменаПароляПользователем",
    "M-003",
  ),
  exact(
    "processor.custom-help",
    "DataProcessor",
    "СобственныеСправкиРедактируемые",
    "M-014",
  ),
  exact(
    "processor.delete-marked",
    "DataProcessor",
    "УдалениеПомеченныхОбъектов",
    "M-054",
  ),
  exact(
    "processor.object-access",
    "DataProcessor",
    "УправлениеДоступомКОбъектам",
    "M-003",
  ),
  exact("processor.contacts", "DataProcessor", "УправлениеКонтактами", "M-010"),
  exact(
    "processor.form-settings",
    "DataProcessor",
    "УправлениеНастройкамиФорм",
    "M-050",
  ),
  exact(
    "processor.search-administration",
    "DataProcessor",
    "УправлениеПолнотекстовымПоиском",
    "M-044",
  ),
  exact("processor.mail", "DataProcessor", "ЭлектроннаяПочта", "M-041"),

  // Documents: critical corrected ownership is explicit.
  exact(
    "document.mail",
    "Document",
    ["ВходящиеПисьма", "ИсходящиеПисьма"],
    "M-041",
  ),
  exact("document.work-schedule", "Document", "ГрафикРабочегоВремени", "M-027"),
  exact(
    "document.daily-task-snapshot",
    "Document",
    "ЕжедневныйСрезПоЗадачам",
    "M-055",
  ),
  exact("document.rfc-task", "Document", "Задание", "M-021"),
  exact("document.task", "Document", "Задача", "M-022"),
  exact(
    "document.leave",
    "Document",
    ["ЗаявлениеНаОтпуск", "ОтпускнойЛист"],
    "M-028",
  ),
  exact("document.incident", "Document", "Инцидент", "M-021"),
  exact("document.comment", "Document", "Комментарий", "M-023"),
  exact("document.timesheet", "Document", "ЛистУчета", "M-031"),
  exact("document.work-report", "Document", "ОтчетОРаботе", "M-026"),
  exact("document.problem", "Document", "Проблема", "M-024"),
  exact("document.project", "Document", "Проект", "M-020"),
  exact("document.payroll", "Document", "РасчетныйЛист", "M-032"),
  exact("document.release", "Document", "Релиз", "M-025"),
  exact("document.attendance", "Document", "ТабельПриходаУхода", "M-027"),
  exact("document.call", "Document", "ТелефонныйЗвонок", "M-043"),

  exact("document-journal.rfc", "DocumentJournal", "ЖурналRFC", "M-021"),
  exact("document-journal.tasks", "DocumentJournal", "ЖурналЗадач", "M-022"),
  exact("document-journal.projects", "DocumentJournal", "ЖурналПроектов", "M-020"),
  exact("document-journal.comments", "DocumentJournal", "Комментарии", "M-023"),

  // Enums remain with the domain that gives them meaning.
  exact(
    "enum.mail",
    "Enum",
    ["ВидНастройкиАутентификацииSMTP", "ВидСодержимогоВходящегоПисьма"],
    "M-041",
  ),
  exact(
    "enum.schedules",
    "Enum",
    [
      "ВидыВстреч",
      "ВидыДнейПроизводственногоКалендаря",
      "ВидыЯвокНаРабочемМесте",
      "ТипыПребывания",
    ],
    "M-027",
  ),
  exact("enum.leave", "Enum", "ВидыОтпусков", "M-028"),
  exact("enum.meeting-protocols", "Enum", "ВидыПротоколовВстречи", "M-023"),
  exact(
    "enum.infrastructure",
    "Enum",
    ["ВладельцыСервера", "ПраваНаСервере"],
    "M-012",
  ),
  exact(
    "enum.reference-data",
    "Enum",
    ["Периодичность", "ПоддержкаРазработка", "ТипыКонсультаций"],
    "M-014",
  ),
  exact("enum.workforce", "Enum", "ПолФизическогоЛица", "M-011"),
  exact(
    "enum.tasks",
    "Enum",
    [
      "ПриоритетыЗадач",
      "ПричиныАннулированияЗадачи",
      "СтатусыЗадач",
      "ТипыЗадач",
      "ТипыУчастияВЗадаче",
    ],
    "M-022",
  ),
  exact("enum.report-output", "Enum", "СпособыВыводаОтчета", "M-053"),
  exact(
    "enum.reminders",
    "Enum",
    "СпособыУстановкиВремениНапоминания",
    "M-023",
  ),
  exact("enum.file-storage", "Enum", "СпособыХраненияФайлов", "M-044"),
  exact(
    "enum.audit-retention",
    "Enum",
    "СрокиХраненияЖурналовРегистрации",
    "M-004",
  ),
  exact(
    "enum.rfc-statuses",
    "Enum",
    ["СтатусыЗадания", "СтатусыИнцидента"],
    "M-021",
  ),
  exact("enum.leave-statuses", "Enum", "СтатусыЗаявленияНаОтпуск", "M-028"),
  exact("enum.problem-statuses", "Enum", "СтатусыПроблемы", "M-024"),
  exact("enum.project-statuses", "Enum", "СтатусыПроекта", "M-020"),
  exact(
    "enum.payroll-statuses",
    "Enum",
    ["СтатусыРасчетов", "СтатусыРасчетовСотр"],
    "M-032",
  ),
  exact("enum.release-statuses", "Enum", "СтатусыРелизов", "M-025"),
  exact("enum.contract-types", "Enum", "ТипыДоговора", "M-013"),
  exact("enum.contact-types", "Enum", "ТипыКонтактнойИнформации", "M-010"),
  exact("enum.timesheet-types", "Enum", "ТипыЛистовУчета", "M-031"),
  exact("enum.file-types", "Enum", "ТипыПрикрепленныхФайлов", "M-044"),
  exact("enum.note-colors", "Enum", "ЦветаЗаметок", "M-023"),

  // Event subscriptions and filter criteria.
  exact(
    "event-subscription.access",
    "EventSubscription",
    [
      "ЗаписатьГруппыИВидыДоступа",
      "ЗаписатьЗависимыеНаборыЗначенийДоступа",
      "ЗаписатьНаборыЗначенийДоступа",
      "ОбновитьПредставлениеВнешнегоПользователя",
    ],
    "M-003",
  ),
  exact(
    "event-subscription.contacts",
    "EventSubscription",
    "ЗаполнитьКонтактнуюИнформацию",
    "M-010",
  ),
  exact(
    "event-subscription.tasks",
    "EventSubscription",
    [
      "ОтправкаУведомленияОСтатусеЗадачи",
      "ПередЗаписьюЗадачи",
      "ПроверитьИзмененияДатВПредмете",
    ],
    "M-022",
  ),
  exact(
    "event-subscription.comments",
    "EventSubscription",
    ["ПередЗаписьюКомментария", "ПриСозданииКомментария"],
    "M-023",
  ),
  exact(
    "event-subscription.rfc",
    "EventSubscription",
    ["ПослеЗаписиИнцидента", "ПриЗаписиRFC"],
    "M-021",
  ),
  exact(
    "filter-criterion.related-documents",
    "FilterCriterion",
    "СвязанныеДокументы",
    "M-023",
  ),

  // Functional options mirror their corresponding constants.
  exact(
    "functional-option.identity",
    "FunctionalOption",
    ["ИспользоватьВнешнихПользователей", "ИспользоватьГруппыПользователей"],
    "M-003",
  ),
  exact(
    "functional-option.custom-properties",
    "FunctionalOption",
    "ИспользоватьДополнительныеРеквизитыИСведения",
    "M-014",
  ),
  exact(
    "functional-option.collaboration",
    "FunctionalOption",
    ["ИспользоватьЗаметки", "ИспользоватьНапоминанияПользователя"],
    "M-023",
  ),
  exact(
    "functional-option.search",
    "FunctionalOption",
    "ИспользоватьПолнотекстовыйПоиск",
    "M-044",
  ),
  exact(
    "functional-option.access",
    "FunctionalOption",
    "ОграничиватьДоступНаУровнеЗаписей",
    "M-003",
  ),

  // Information registers: billing, audit, access, domain history, and integrations.
  exact(
    "register.payment",
    "InformationRegister",
    ["RFCДляОплаты", "ЗадачиДляОплаты"],
    "M-030",
  ),
  exact("register.address-book", "InformationRegister", "АдреснаяКнига", "M-010"),
  exact(
    "register.access",
    "InformationRegister",
    [
      "ГруппыЗначенийДоступа",
      "ДоступКОбъектам",
      "ЗависимостиПравДоступа",
      "ЗначенияГруппДоступа",
      "НаборыЗначенийДоступа",
      "ПодчиненныеПользователи",
      "ПраваПоЗначениямДоступа",
      "СоставыГруппПользователей",
      "ТаблицыГруппДоступа",
    ],
    "M-003",
  ),
  exact(
    "register.workforce-documents",
    "InformationRegister",
    "ДокументыФизическихЛиц",
    "M-011",
  ),
  exact(
    "register.custom-properties",
    "InformationRegister",
    "ДополнительныеСведения",
    "M-014",
  ),
  exact(
    "register.daily-task-snapshots",
    "InformationRegister",
    ["ЕжедневныйСрезПоЗадачам", "СуточныйСрезЗадач"],
    "M-055",
  ),
  exact(
    "register.employee-load",
    "InformationRegister",
    "ЗагруженностьСотрудников",
    "M-026",
  ),
  exact("register.rfc-task-history", "InformationRegister", "ЗаданиеИстория", "M-021"),
  exact(
    "register.tasks",
    "InformationRegister",
    [
      "Задачи",
      "ЗадачиИстория",
      "НормыВремениДляСтатусовЗадач",
      "СтатусыДокументов",
      "СтатусыЗадач",
    ],
    "M-022",
  ),
  exact("register.release-tasks", "InformationRegister", "ЗадачиВРелизах", "M-025"),
  exact(
    "register.schedule-overlaps",
    "InformationRegister",
    "ЗапрещенныеПересеченияСотрудников",
    "M-027",
  ),
  exact(
    "register.audit",
    "InformationRegister",
    ["ИсторияИзмененияДанных", "МенеджерИзменилДокумент"],
    "M-004",
  ),
  exact("register.comments", "InformationRegister", "Комментарии", "M-023"),
  exact(
    "register.timesheet",
    "InformationRegister",
    ["ЛистУчета", "ОписаниеЛУВРаИстория"],
    "M-031",
  ),
  exact(
    "register.reminders",
    "InformationRegister",
    "НапоминанияПользователя",
    "M-023",
  ),
  exact(
    "register.schedule-controllers",
    "InformationRegister",
    "ОтветственныеЗаКонтрольГрафикаРабочегоВемени",
    "M-027",
  ),
  exact(
    "register.rates",
    "InformationRegister",
    ["ПартнерскаяСтавка", "СтавкиСотрудников", "СтоимостьКлиентскогоЧаса"],
    "M-013",
  ),
  exact("register.exchange-rules", "InformationRegister", "ПравилаОбмена", "M-006"),
  exact("register.attachments", "InformationRegister", "ПрисоединенныеФайлы", "M-044"),
  exact(
    "register.exchange-attachments",
    "InformationRegister",
    "ПрисоединенныеФайлыПравилОбмена",
    "M-006",
  ),
  exact(
    "register.problems",
    "InformationRegister",
    ["ПроблемыОснования", "ПроблемыРешения"],
    "M-024",
  ),
  exact("register.project-history", "InformationRegister", "ПроектИстория", "M-020"),
  exact(
    "register.schedules",
    "InformationRegister",
    ["ПроизводственныйКалендарь", "РабочееВремя", "ТабельПосещений"],
    "M-027",
  ),
  exact("register.work", "InformationRegister", "Работы", "M-026"),
  exact(
    "register.payroll",
    "InformationRegister",
    "РасчетныйЛистПоЗадачам",
    "M-032",
  ),
  exact("register.rfc-task-statuses", "InformationRegister", "СтатусыЗаданий", "M-021"),
  exact("register.releases", "InformationRegister", "УправлениеРелизами", "M-025"),

  // Reports are intentionally enumerated: an unknown report must fail closed.
  exact(
    "report.analytics",
    "Report",
    [
      "RFC",
      "АнализЗадачМенеджераПоБилингу",
      "АнализЗадачПоБилингу",
      "АнализФактическогоВремени",
      "АналитикаТрудозатрат",
      "ДвиженияДокумента",
      "ДебетПоСотрудникам",
      "ДинамикаПлановыхЧасов",
      "ДлительностьСтатусовЗадач",
      "ДоходыИРасходы",
      "ЗагруженностьРазработчикаДинамика",
      "ЗагруженностьРазработчикаСтатика",
      "ЗадачиБезСогласованныхЧасов",
      "ЗаработокСотрудников",
      "ЗвонкиОтНеизвестногоАбонента",
      "КалендарьОтпусков",
      "КредитПоКлиентам",
      "НеактивныеRFC",
      "НезакрытыеRFC",
      "НеоплаченныеRFC",
      "ОплаченныеRFCДляЗакрытия",
      "ОтработанныеЧасы",
      "ОтчетПоЗадачам",
      "ОтчетПоОблакам",
      "ОтчетПоОтпускам",
      "ОтчетПоПроектам",
      "ПланФактныйАнализЗадач",
      "ПотериПоЛУВР",
      "ПотериПоОценкеЗадач",
      "ПотериПоОценкеЗадачРФС",
      "ПраваДоступа",
      "ПребываниеНаРабочемМесте",
      "ПроизводственныйОбъем",
      "РабочееВремяСотрудников",
      "СервисМенеджерыПоСистемам",
      "СистемыВСУП",
      "СреднееКоличествоЧасовВЗадаче",
      "СтатусОплатЗадач",
      "СтруктураПодчиненности",
      "СуммаПереходов",
      "ТекущиеСтатусыRFC",
      "ТопЗависшихRFCПоСтатусам",
      "ТопЗависшихЗадачПоСтатусам",
      "Трудозатраты",
      "ФинансовыйОтчет",
    ],
    "M-053",
  ),

  exact(
    "role.access",
    "Role",
    [
      "АдминистраторБаз",
      "АдминистраторСервисов",
      "ДобавлениеРегистраРаботы",
      "Клиент",
      "Менеджер",
      "Новичок",
      "ПерваяЛинияПоддержки",
      "ПолныеПрава",
      "ПомощникДиректора",
      "ПростыеЗвонки",
      "Разработчик",
      "РазработчикТакси",
      "РедактированиеСтатусовВRFC",
      "РедакторВидовРабот",
      "ТехПоддержка",
      "Финансы",
    ],
    "M-003",
  ),

  // Subsystems are replaced by targeted web navigation surfaces.
  exact("subsystem.rfc-portal", "Subsystem", "RFCКлиент", "M-052", "platform-replacement"),
  exact("subsystem.administration", "Subsystem", "Администрирование", "M-054", "platform-replacement"),
  exact("subsystem.analytics", "Subsystem", "АналитическиеОтчеты", "M-053", "platform-replacement"),
  exact("subsystem.tasks", "Subsystem", "Задачи", "M-022", "platform-replacement"),
  exact("subsystem.luvr-portal", "Subsystem", "ЛУВРыКлиент", "M-052", "platform-replacement"),
  exact("subsystem.enterprise", "Subsystem", "Предприятие", "M-050", "platform-replacement"),
  exact("subsystem.projects", "Subsystem", "Проекты", "M-020", "platform-replacement"),
  exact("subsystem.projects-portal", "Subsystem", "ПроектыКлиент", "M-052", "platform-replacement"),
  exact("subsystem.calls", "Subsystem", "ПростыеЗвонки", "M-043", "platform-replacement"),
  exact("subsystem.project-administration", "Subsystem", "УправлениеПроектами", "M-020", "platform-replacement"),
]);

const PREFIX_RULES: readonly MetadataCrosswalkRule[] = Object.freeze([
  prefix("common-command.calls", "CommonCommand", "ПростыеЗвонки_", "M-043", "platform-replacement"),
  prefix("common-form.calls", "CommonForm", "ПростыеЗвонки_", "M-043", "platform-replacement"),
  prefix("common-template.calls", "CommonTemplate", "ПростыеЗвонки_", "M-043", "platform-replacement"),

  prefix("common-module.telegram", "CommonModule", "Telegram_", "M-042"),
  prefix("common-module.external-users", "CommonModule", "ВнешниеПользователи", "M-003"),
  prefix("common-module.audit-journal", "CommonModule", "ЖурналРегистрации", "M-004"),
  prefix("common-module.tasks", "CommonModule", "ЗадачиСервер", "M-022"),
  prefix(
    "common-module.read-only-fields",
    "CommonModule",
    "ЗапретРедактированияРеквизитовОбъектов",
    "M-004",
  ),
  prefix(
    "common-module.personal-data",
    "CommonModule",
    "ЗащитаПерсональныхДанных",
    "M-004",
  ),
  prefix("common-module.audit-control", "CommonModule", "КонтрольЖурналаРегистрации", "M-004"),
  prefix("common-module.reminders", "CommonModule", "НапоминанияПользователя", "M-023"),
  prefix("common-module.shared", "CommonModule", "ОбщегоНазначения", "M-004"),
  prefix("common-module.task-shared", "CommonModule", "ОбщийЗадачи", "M-022"),
  prefix("common-module.problem-shared", "CommonModule", "ОбщийПроблемыСервер", "M-024"),
  prefix("common-module.release-shared", "CommonModule", "ОбщийРелизы", "M-025"),
  prefix("common-module.search", "CommonModule", "ПолнотекстовыйПоискСервер", "M-044"),
  prefix("common-module.users", "CommonModule", "Пользователи", "M-003"),
  prefix("common-module.calls", "CommonModule", "ПростыеЗвонки_", "M-043"),
  prefix("common-module.pictures", "CommonModule", "РаботаСКартинкамиКлиент", "M-044"),
  prefix("common-module.mail", "CommonModule", "РаботаСПочтой", "M-041"),
  prefix("common-module.work", "CommonModule", "РаботыСервер", "M-026"),
  prefix("common-module.payroll-data", "CommonModule", "РегламентированныеДанныеКлиентСервер", "M-032"),
  prefix("common-module.background-jobs", "CommonModule", "РегламентныеЗадания", "M-055"),
  prefix("common-module.backup", "CommonModule", "РезервноеКопированиеИБ", "M-054"),
  prefix("common-module.infobase-connections", "CommonModule", "СоединенияИБ", "M-012"),
  prefix("common-module.standard-subsystems", "CommonModule", "СтандартныеПодсистемы", "M-054"),
  prefix("common-module.strings", "CommonModule", "СтроковыеФункции", "M-004"),
  prefix("common-module.hierarchy", "CommonModule", "СтруктураПодчиненностиПереопределяемый", "M-011"),
  prefix("common-module.access", "CommonModule", "УправлениеДоступом", "M-003"),
  prefix("common-module.contact-information", "CommonModule", "УправлениеКонтактнойИнформацией", "M-010"),
  prefix("common-module.print", "CommonModule", "УправлениеПечатью", "M-044"),
  prefix("common-module.properties", "CommonModule", "УправлениеСвойствами", "M-014"),
  prefix("common-module.workforce", "CommonModule", "ФизическиеЛица", "M-011"),

  prefix("enum.telegram", "Enum", "Telegram_", "M-042"),
  prefix("register.telegram", "InformationRegister", "Telegram_", "M-042"),
  prefix("register.calls", "InformationRegister", "ПростыеЗвонки_", "M-043"),
  prefix("subsystem.telegram", "Subsystem", "Telegram", "M-042", "platform-replacement"),
]);

const TYPE_RULES: readonly MetadataCrosswalkRule[] = Object.freeze([
  metadataTypeDefault("type.common-picture", "CommonPicture", "M-008", "platform-replacement"),
  metadataTypeDefault("type.scheduled-job", "ScheduledJob", "M-055"),
  metadataTypeDefault("type.session-parameter", "SessionParameter", "M-003"),
  metadataTypeDefault("type.style", "Style", "M-008", "platform-replacement"),
  metadataTypeDefault("type.style-item", "StyleItem", "M-008", "platform-replacement"),
  metadataTypeDefault("type.language", "Language", "M-008", "platform-replacement"),
]);

export function resolveCrosswalkRule(
  metadataType: string,
  nameRu: string,
): MetadataCrosswalkRule | undefined {
  for (const rule of EXACT_RULES) {
    if (
      rule.metadataType === metadataType &&
      rule.exactNames?.includes(nameRu) === true
    ) {
      return rule;
    }
  }

  for (const rule of PREFIX_RULES) {
    if (
      rule.metadataType === metadataType &&
      rule.prefix !== undefined &&
      nameRu.startsWith(rule.prefix)
    ) {
      return rule;
    }
  }

  for (const rule of TYPE_RULES) {
    if (rule.metadataType === metadataType) {
      return rule;
    }
  }

  return undefined;
}
