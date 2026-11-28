// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the tabbed task, RFC, project, finance/LUVr and workforce editors with dynamic
//          fields, policy-driven field state, comments, files, history, work and print views for M-051.
// SCOPE: Browser-side dynamic form schema derived from the dump forms; server-provided per-field policy
//        ({visible,required,editable,reason}); posted/closed status lock floor; client projection that
//        drops internal comments, payroll and rate fields; typed ENTITYEDITORS_* error mapping; optimistic
//        version save/cancel with a dirty-state guard; accessible tabs/controls; read-only print views.
// DEPENDS: M-020/M-021/M-022/M-023/M-024/M-025/M-026/M-031/M-032/M-044 public behaviour through the injected
//          typed EntityApi only; M-008 shell design system (Button) and the canonical enum vocabularies mirrored
//          from the public module APIs. React 19, TanStack Query and @sup/web/shell only; no fetch, server,
//          database or persistence import in this feature.
// LINKS: docs/modules/M-051.xml; docs/verification/V-M-051.xml; apps/web/src/features/editors/index.test.tsx.
// INVARIANTS: A field is rendered only when the server policy marks it visible; editability can only be
//             narrowed by the dump read-only flags and the posted/closed status lock; client mode never
//             renders or stores internal comments, payroll, rate or margin fields; history is read-only;
//             rich text is rendered as text only (no dangerouslySetInnerHTML); audit markers contain fixed
//             marker/outcome pairs and never payloads, names or personal data.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// Container <- EntityEditors.tsx::{TaskEditor,RfcEditor,ProjectEditor,LuvrEditor,WorkforceEditor,EntityEditorFactory}
//              [BLOCK_LOAD_EDITOR] TanStack Query load + optimistic-version save mutation
// Tabbed shell <- EntityEditorShell.tsx::EntityEditorShell [BLOCK_RENDER_SHELL]
// Field renderer <- FieldRenderer.tsx::FieldRenderer [BLOCK_RENDER_POLICY]
// Comments split <- panels.tsx::CommentsPanel [BLOCK_SPLIT_COMMENTS]
// History -> HistoryTimeline.tsx::HistoryTimeline [BLOCK_RENDER_HISTORY]
// Print -> PrintDocumentView.tsx::PrintDocumentView [BLOCK_RENDER_DOCUMENT]
// Files/work/release/related/tables -> panels.tsx::{FilesPanel,WorkPanel,WorkJournal,ReleasePanel,RelatedDocumentsPanel,TablePanel}
// Dynamic form schema -> model.ts::{DynamicFormSchema,buildEditorSchema,resolveEditorField,resolveTabFields}
// Canonical enums -> model.ts::{TASK_STATUS_OPTIONS,RFC_STATUS_OPTIONS,PROJECT_STATUS_OPTIONS,TASK_PRIORITY_OPTIONS,
//   TASK_TYPE_OPTIONS,CONSULTATION_TYPE_OPTIONS,CANCELLATION_REASON_OPTIONS,LUVR_STATUS_OPTIONS,LUVR_TYPE_OPTIONS}
// Status lock floor -> model.ts::deriveStatusLock
// Client boundary -> model.ts::{projectClientRecord,CLIENT_FORBIDDEN_FIELD_KEYS,isForbiddenClientKey}
// Draft validation/formatting -> model.ts::{validateEditorDraft,collectSaveValues,formatDecimal,formatMinutes,formatDate}
// Transport seam -> api.ts::{EntityApi,EditorSaveError,EditorApiError,presentEditorError}
// Visual delivery -> styles.ts::EDITOR_STYLES
// Verification -> index.test.tsx (jsdom + @testing-library/react)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-051 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Document.Задача forms (Documents/Задача/Forms/ФормаДокументаОтвественный, ФормаДокументаКлиент):
//   tabs Основная (with nested СтраницыОписаний: Описание проблемы / Описание для исполнителя /
//   Описание для клиента / Описание для релиза and СтраницыКомментарии: Итоговый комментарий (для клиента) /
//   Итоговый комментарий (внутренний) / Комментарий для обновления), Финансы (Расчётный лист, Лист учёта),
//   Коммент исполнителя, Коммент клиента, Ключевые даты, Работы, Телефонные звонки, Напоминания, Лог,
//   Протокол (meeting), Работы ответственного, Работы исполнителя. Visibility/lock handler
//   (Module.bsl:1392-1463): Причина visible only when Статус=Аннулирована; Релиз visible only when the system
//   has a release policy; СтраницаКомментарийДляОбновления visible only when РаботаПослеОбновления;
//   ТипКонсультации visible/enabled only when ТипЗадачи=Консультация; ГруппаТелефонныеЗвонки only for a call
//   consultation; ГруппаРаботы enabled only for Администрирование; ГруппаПротокол only for Встреча/Интервью;
//   ОписаниеДляРелиза visible only for Разработка and enabled only when Релиз is filled; Номер/Лог read-only
//   without full rights; ПервоначальнаяТребуемаяДата read-only once saved; the form is read-only when the task is
//   posted and its status is Сделано/Аннулирована (Module.bsl:1581).
// - Document.Задание forms (ФормаДокумента, ФормаДокументаКлиент): tabs Перечень работ, Описание, Задачи,
//   Ответственные, Комментарии, Трудозатраты, Лог, Дополнительно; header fields include the ten-value
//   СтатусыИнцидента status, ОплатаПоRFC, КонтрольБюджета, ТипRFC, Внутренний, agreed/prepaid hours and the
//   ДокументОснование/Зависимость links; the "Связанные документы" command builds the related-document chain.
//   Lock handler (Module.bsl:340-406, 966-970): Закрыт locks every control except Статус for full rights;
//   closed RFCs lock the task list and client comments; Ответственный/КоличествоЧасов/Исполнители are read-only
//   outside full rights/assistant director/responsible/executor; Внутренний only for full-rights/manager.
// - Document.Проект forms (ФормаДокумента, ФормаДокументаКлиент): tabs Проект, RFC, Задачи (Журнал,
//   Диаграмма ганта), Ответственные, Системы, Лог, Коммент клиента; posted projects are entirely read-only
//   (Module.bsl:413-421); Финконтролер/ОдобреноФинконтролем/Договор/Внутренний/Номер are full-rights-gated.
// - Document.ЛистУчета forms (ФормаДокумента; the configuration defines no client form for ЛУВР): tabs Основная,
//   Справка, RFC, Проекты, Работы, Облака and the four non-billable tabs; posting locks the tabular parts
//   (Module.bsl:253-257); Заработано/ПроцентПрибыли/СтоимостьОблака/Справка/Клиент are hidden without full rights.
// - Catalog.Сотрудники ФормаЭлемента: tabs Основная, Рабочее время, Почтовые оповещения, Запрещенные,
//   Запрещенные пересечения, Настройки интерфейса, Партнерство; no payroll/rate attribute exists in the catalog.
// - InformationRegister.ПрисоединенныеФайлы owners include Задание, Проект and Задача (but not ЛистУчета), and the
//   three document forms expose a ПрикрепленныеФайлы command; this grounds the Файлы tab for task/RFC/project and
//   its absence for LUVr/workforce payroll data.
// Implementation: per-entity DynamicFormSchema with exact dump labels; server policy drives visible/required/editable;
// read-only flags and the posted/closed status lock can only narrow editability; typed field renderers (text,
// textarea, number with scale, date/time/datetime, canonical-enum select, entity-link picker, checklist, computed);
// comments tab split into client and internal streams; history tab renders immutable revisions only; files, work,
// release, related and table panels; client projection drops internal comments and every payroll/rate/margin field
// and is asserted against the DOM; optimistic-version save with typed validation/conflict/forbidden mapping and a
// dirty-state guard; keyboard tab navigation with focus handoff; loading/error/empty states; accessible print views.
// Deferred with reasons: meeting protocol, telephone-call and reminder tabs (M-022/M-043 deferrals; protocol print is
// a separate approved artifact), the КомментарийДляОбновления rich-text page and other ValueStorage rich-text attributes
// (M-022 defers rich-text storage; text is rendered as text only), tabular line editing and 1C numbering (M-020/M-021
// deferrals), the client ЛУВР editor (no client form exists in the dump), workforce print (no print artifact), the
// project Gantt (M-050 owns GanttView and the project form's period formation), saved filters, live updates and print
// templates. Authored labels are preserved verbatim, including the dump label "НВСС", "Тр.дата(статус)" and the
// priority synonyms 1–4. Documentation, indexes, statuses, manifests, shell files, dashboard feature and
// sup_conf_xml were not modified.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export {
  EntityEditorFactory,
  LuvrEditor,
  ProjectEditor,
  RfcEditor,
  TaskEditor,
  WorkforceEditor,
  EDITOR_QUERY_ROOT,
  type EntityEditorFactoryProps,
  type EntityEditorProps,
} from "./EntityEditors";
export { EntityEditorShell, type EntityEditorShellProps } from "./EntityEditorShell";
export { FieldRenderer, type FieldRendererProps } from "./FieldRenderer";
export { HistoryTimeline, type HistoryTimelineProps } from "./HistoryTimeline";
export { PrintDocumentView, type PrintDocumentViewProps } from "./PrintDocumentView";
export {
  CommentsPanel,
  EmptyState,
  FilesPanel,
  RelatedDocumentsPanel,
  ReleasePanel,
  TablePanel,
  WorkJournal,
  WorkPanel,
  type CommentsPanelProps,
  type EmptyStateProps,
  type FilesPanelProps,
  type RelatedDocumentsPanelProps,
  type ReleasePanelProps,
  type TablePanelProps,
  type WorkJournalProps,
  type WorkPanelProps,
} from "./panels";
export { EDITOR_STYLES } from "./styles";
export {
  EDITOR_ERROR_CODES,
  EditorApiError,
  EditorSaveError,
  isEditorApiError,
  isEditorErrorCode,
  isEditorSaveError,
  presentEditorError,
  type EditorErrorCategory,
  type EditorErrorCode,
  type EditorErrorPresentation,
  type EditorLoadRequest,
  type EditorSaveOutcome,
  type EditorSaveRequest,
  type EntityApi,
} from "./api";
export {
  CANCELLATION_REASON_OPTIONS,
  CLIENT_FORBIDDEN_FIELD_KEYS,
  CONSULTATION_TYPE_OPTIONS,
  EDITOR_AUDIT_MARKERS,
  LUVR_STATUS_OPTIONS,
  LUVR_TYPE_OPTIONS,
  LUVR_UNPAID_MODE_OPTIONS,
  MEETING_PROTOCOL_OPTIONS,
  PROJECT_CLOSED_STATUS,
  PROJECT_STATUS_OPTIONS,
  RFC_CANCELLED_STATUS,
  RFC_CLOSED_STATUS,
  RFC_STATUS_OPTIONS,
  TASK_CANCELLED_STATUS,
  TASK_POSTED_STATUSES,
  TASK_PRIORITY_OPTIONS,
  TASK_STATUS_OPTIONS,
  TASK_TYPE_OPTIONS,
  buildEditorSchema,
  collectSaveValues,
  decimalScaleOf,
  deriveStatusLock,
  formatDate,
  formatDecimal,
  formatFieldValue,
  formatMinutes,
  isClientVisibleComment,
  isEditorTabVisible,
  isForbiddenClientKey,
  projectClientRecord,
  resolveEditorField,
  resolveTabFields,
  validateEditorDraft,
} from "./model";
export type {
  DynamicFormSchema,
  EditorAuditEvent,
  EditorAuditMarker,
  EditorAuditOutcome,
  EditorCommentRecord,
  EditorEntityType,
  EditorFieldDefinition,
  EditorFieldError,
  EditorFieldKind,
  EditorFieldPolicy,
  EditorFieldValue,
  EditorFileRecord,
  EditorHistoryChange,
  EditorHistoryRevision,
  EditorLinkOption,
  EditorLinkOptions,
  EditorMode,
  EditorOption,
  EditorPolicyMap,
  EditorRecord,
  EditorRelatedRecord,
  EditorReleaseRecord,
  EditorResolvedField,
  EditorStatusLock,
  EditorStatusSource,
  EditorTabDefinition,
  EditorTabId,
  EditorTabKind,
  EditorTable,
  EditorTables,
  EditorTableRow,
  EditorValues,
  EditorVisibilityRule,
  EditorWorkRecord,
} from "./model";

import { EntityEditorFactory as DefaultEntityEditorFactory } from "./EntityEditors";
export default DefaultEntityEditorFactory;
// END_BLOCK_PUBLIC_API
