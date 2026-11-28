// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide role-specific dashboards, task grids, the eleven-column Kanban, Gantt and KPI cards for M-050.
// SCOPE: Browser-safe workbench view models, injected typed API boundary, Developer → Manager → Client → First-line precedence,
//        dump-derived status filters/columns/KPIs, optimistic transitions with rollback, client field projection and accessible views.
// DEPENDS: M-020/M-021/M-022/M-023/M-026 public behaviour via the injected API; M-008 shell design system and actor DTO.
//        React 19, TanStack Query and the shell's public API only; no server, database or persistence import.
// LINKS: docs/modules/M-050.xml; docs/verification/V-M-050.xml; apps/web/src/features/dashboard/index.test.tsx.
// INVARIANTS: One dashboard per actor by explicit precedence; the browser never mutates task state; only server-projected
//             permissions and transition targets enable actions; client views receive exactly the client journal fields;
//             audit markers contain fixed marker/outcome pairs only.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// Workspace <- WorkbenchViewModel.tsx::WorkbenchViewModel [BLOCK_BUILD_KPI]
// TaskGrid <- TaskGrid.tsx::TaskGrid
// KanbanBoard <- KanbanBoard.tsx::KanbanBoard [BLOCK_REQUEST_TRANSITION]
// GanttView <- GanttView.tsx::GanttView
// KpiCard <- KpiCard.tsx::KpiCard
// Role resolver <- model.ts::resolveWorkbenchRole [BLOCK_RESOLVE_ROLE]
// Statuses/filters/columns <- model.ts::{TASK_STATUS_NAMES,MANAGER_STATUS_FILTERS,DEVELOPER_STATUS_FILTERS,
//   DEVELOPER_TASK_COLUMNS,MANAGER_TASK_COLUMNS,CLIENT_TASK_COLUMNS}
// Kanban order <- model.ts::{KANBAN_COLUMNS,groupTasksByKanban,evaluateDropTarget,computeKanbanTimeMinutes}
// KPI <- model.ts::{MANAGER_KPI_METRICS,buildKpiCards}; formatting <- model.ts::{formatDecimal,formatMinutes,formatDate}
// Client boundary <- model.ts::{projectClientTask,CLIENT_TASK_FIELD_NAMES}
// Transport seam <- api.ts::{WorkbenchApi,WorkbenchTransitionError}
// Visual delivery <- styles.ts::WORKBENCH_STYLES
// Verification -> index.test.tsx (jsdom + @testing-library/react)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// Added the M-050 workbench container with an injected typed API and TanStack Query data access.
// Derived all twelve canonical task statuses, the manager's eleven flat status filters, the developer's five
// grouped filters and the exact eleven manager Kanban columns (Черновик → Постановка → Требуются уточнения →
// В работе → Тестирование → Проверена → У клиента → Одобрена на тесте → Сделано → Закрыто → Аннулирована).
// Added the manager (31) and developer (17) grid columns in form order and the client journal's five columns.
// Added the manager KPI set (20 authored metrics with exact labels, tooltips as hints and NumberQualifiers scales);
// developer and client workstations define no KPI block in the dump, so none was invented.
// Added the Developer → Manager → Client → First-line resolver with explicit permission and employee-crosswalk failure states.
// Added optimistic Kanban transitions with snapshot rollback on typed refusal, local pre-check rejection and fixed audit markers.
// Added a read-only Gantt with day/week/month zoom, authored lifecycle milestones and a details/summary accessible table.
// Added client projection to exactly six serialized fields (id, number, name, clientTimeMinutes, initiatorName, status).
// Parity notes: authored labels are preserved verbatim, including legacy spellings ("Врема", "эффектиности",
// "ОписаниеПроблемы") and compact manager titles ("!", "t (исп)", "t (клиент)"); normalising them needs separate approval.
// The form's DefaultPicture decoration columns and the duplicate Основание.Наименование column are deferred (no distinct
// authored title); manager/developer date-range and employee pickers, saved filter/column settings, live updates and
// print/templates are deferred; project/RFC/problem/LUVR client pages belong to M-020/M-021/M-024/M-031.
// The Gantt follows the Проект form's period-formation Gantt pattern; the task workbench renders a read-only timeline and
// the client Gantt is deferred. First-line intentionally reuses the manager form with its pinned placement filter.
// Documentation, indexes, manifests, shell files and sup_conf_xml were not modified.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export { WorkbenchViewModel, type WorkbenchViewModelProps } from "./WorkbenchViewModel";
export { TaskGrid, type TaskGridProps, type TaskGridSearchControl, type TaskGridStatusFilterControl } from "./TaskGrid";
export { KanbanBoard, type KanbanBoardProps, type KanbanRejection } from "./KanbanBoard";
export { GanttView, type GanttViewProps } from "./GanttView";
export { KpiCard, type KpiCardProps } from "./KpiCard";
export { WORKBENCH_STYLES } from "./styles";
export {
  WorkbenchTransitionError,
  isWorkbenchTransitionError,
  type ClientTaskListRequest,
  type ClientTaskPage,
  type KanbanTransitionOutcome,
  type KanbanTransitionRequest,
  type KpiRequest,
  type TaskListRequest,
  type TaskPage,
  type WorkbenchApi,
  type WorkbenchTaskPage,
} from "./api";
export {
  CLIENT_TASK_COLUMNS,
  CLIENT_TASK_FIELD_NAMES,
  CLIENT_WORKBENCH_CONFIG,
  DEFAULT_PAGE_SIZE,
  DEFAULT_TASK_SORT,
  DEVELOPER_STATUS_FILTERS,
  DEVELOPER_TASK_COLUMNS,
  FIRST_LINE_FIXED_FILTER,
  GANTT_MILESTONES,
  GANTT_ZOOM_LEVELS,
  KANBAN_COLUMNS,
  KANBAN_COLUMN_IDS,
  MANAGER_KPI_METRICS,
  MANAGER_STATUS_FILTERS,
  MANAGER_TASK_COLUMNS,
  TASK_PRIORITY_NAMES,
  TASK_STATUS_LABELS,
  TASK_STATUS_NAMES,
  WORKBENCH_AUDIT_MARKERS,
  WORKBENCH_ERROR_CODES,
  WORKBENCH_ROLE_PRECEDENCE,
  buildGanttModel,
  buildKpiCards,
  canStartDrag,
  computeGanttRange,
  computeKanbanTimeMinutes,
  createInitialGridState,
  evaluateDropTarget,
  findKanbanColumn,
  formatDate,
  formatDecimal,
  formatMinutes,
  getInternalRoleConfig,
  getKpiMetrics,
  groupTasksByKanban,
  isTaskStatus,
  nextSort,
  projectClientTask,
  resolveSelectedStatuses,
  resolveWorkbenchRole,
  toggleFilterSelection,
} from "./model";
export type {
  ClientTaskColumn,
  ClientTaskRow,
  ExecutorScope,
  FilterMode,
  GanttMilestoneDefinition,
  GanttRange,
  GanttTaskModel,
  GanttZoom,
  InternalRoleConfig,
  KanbanColumnDefinition,
  KanbanColumnId,
  KanbanColumnView,
  KpiCardModel,
  KpiMetricDefinition,
  KpiReading,
  SortDirection,
  StatusFilterGroupDefinition,
  TaskActionPermissions,
  TaskGridColumn,
  TaskPriority,
  TaskSort,
  TaskStatus,
  TransitionDecision,
  WorkbenchAuditEvent,
  WorkbenchAuditMarker,
  WorkbenchAuditOutcome,
  WorkbenchErrorCode,
  WorkbenchGridState,
  WorkbenchRole,
  WorkbenchRoleFailureReason,
  WorkbenchRoleInput,
  WorkbenchRoleResolution,
  WorkbenchTab,
  WorkbenchTaskColumn,
  WorkbenchTaskRow,
} from "./model";

import { WorkbenchViewModel as DefaultWorkbenchViewModel } from "./WorkbenchViewModel";
export default DefaultWorkbenchViewModel;
// END_BLOCK_PUBLIC_API
