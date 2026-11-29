// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the M-068 project and RFC workspace: permitted project list, create flow, master
//          detail with team, "Проект"/"RFC" tabs, RFC actions and a versioned status action.
// SCOPE: Browser-safe React 19 screens over an injected typed ProjectsApi; shell-helper permission gates
//        with typed accessible refusals; list status/client filters, sortable columns and pagination;
//        optimistic status commit with If-Match/idempotency and snapshot rollback; payload-free markers.
// DEPENDS: M-008 shell design system, actor DTO and permission helpers; M-020 project and M-021 RFC
//          DTO/permission semantics through the injected API only. React 19 and TanStack Query; no
//          server, database, persistence, credential or network primitive import in this feature.
// LINKS: docs/modules/M-068.xml; docs/verification/V-M-068.xml; apps/web/src/features/projects/index.test.tsx.
// INVARIANTS: Every mutation goes through the injected API with the record version as If-Match and an
//             idempotency key; a denied action performs no call and renders a typed refusal; only the
//             two PROJECTSWORKSPACE_* contract codes are emitted; audit events carry marker/outcome only;
//             client-rendered values come from the server projection, so redacted fields stay hidden.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// Workspace <- ProjectsWorkspace.tsx::ProjectsWorkspace [BLOCK_MOUNT_LIST] permission gate, list/create/detail state
// List <- ProjectList.tsx::ProjectList filters, sortable columns, pagination, loading/empty/error
// Detail <- ProjectDetail.tsx::ProjectDetail [BLOCK_COMMIT_STATUS] fields, team, tabs, timeline, status mutation
// RFC tab <- RfcPanel.tsx::RfcPanel linked RFC list, RFC create and RFC status change
// Create <- ProjectCreateForm.tsx::ProjectCreateForm permitted createProjectBody fields and injected pickers
// Refusal <- ui.tsx::ProjectsRefusal accessible typed refusal surface
// Status vocabulary/model <- model.ts::{PROJECT_STATUS_DEFINITIONS,RFC_STATUS_DEFINITIONS,...}
// Permissions/refusals <- model.ts::{resolveActionAccess,resolveRfcActionAccess,resolveProjectsViewer,presentProjectsError,presentAccessRefusal}
// List derivation <- model.ts::{filterProjects,sortProjects,paginateProjects,collectClientOptions,nextProjectSort}
// Detail derivation <- model.ts::{collectTeamMembers,buildProjectTimeline,formatDate,formatHours,optionLabel}
// Create bodies <- model.ts::{validateProjectDraft,buildCreateProjectBody,validateRfcDraft,buildCreateRfcBody}
// Markers/idempotency <- model.ts::{PROJECTS_AUDIT_MARKERS,createIdempotencyKey}
// Transport seam <- api.ts::{ProjectsApi,ProjectsApiError,isProjectsApiError}
// Visual delivery <- styles.ts::PROJECTS_STYLES
// Verification -> index.test.tsx (jsdom + @testing-library/react)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-068 initial implementation over the M-065 project/RFC routes.
// - Workspace gate: project:read through M-008 checkPermissionAccess; a denied actor sees a neutral
//   typed 403 and no project/RFC request is issued. Every action re-checks the shell helper at click time.
// - List: status and client filters, sortable name/client/status/requiredDate columns (canonical status
//   ordinal, Russian locale), client-side pagination with clamped page bounds, loading/empty/error states.
// - Detail: master fields, team from ProjectTeamView with responsible/initiator/executor fallbacks, the
//   "Проект"/"RFC" tabs with arrow/Home/End keyboard navigation, and a canonical status timeline built from
//   PROJECT_STATUS_NAMES plus the single server statusDate (history register is not exposed by the routes).
// - Create: only permitted fields; client/system/employee/contract/organization pickers come from props;
//   finance/contract/internal fields require full rights (user:manage, the demo mapping for the dump's
//   full-rights gate). The payload is exactly createProjectBody with empty optional fields dropped.
// - Status: POST /projects/{id}/status semantics with expectedVersion from the loaded record (If-Match) and an
//   opaque idempotency key; optimistic cache patch with snapshot rollback on a typed ProjectsApiError.
// - RFC tab: RFCs linked to the project, createRfc with task:create and changeRfcStatus with task:update,
//   both carrying expectedVersion and an idempotency key; client actors are refused for RFC writes, matching
//   the M-021 internal-only rule.
// - Markers: [ProjectsWorkspace][ProjectsWorkspace][BLOCK_MOUNT_LIST] once per mount and
//   [ProjectsWorkspace][ProjectDetail][BLOCK_COMMIT_STATUS] on committed/rolled-back/denied status commits,
//   each payload-free (marker + outcome only).
// Deferrals: the project/RFC history registers have no HTTP route here, so the timeline shows only the current
// server status date; server-side list filtering/paging is deferred because GET /api/v1/projects returns the
// permitted array without list query parameters; full RFC editing, project update/close/reopen, attachments,
// the project Gantt and saved views remain in M-020/M-021/M-050/M-051 scope. Documentation, indexes, manifests,
// shell, runtime and other features were not modified. The @sup/web "./features/projects" export entry and the
// /projects runtime mount are owned by the shell/runtime owners.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export { ProjectsWorkspace, type ProjectsWorkspaceProps } from "./ProjectsWorkspace";
export { ProjectList, type ProjectListProps } from "./ProjectList";
export { ProjectCreateForm, type ProjectCreateFormProps } from "./ProjectCreateForm";
export { ProjectDetail, type ProjectDetailProps, type ProjectDetailTab } from "./ProjectDetail";
export { RfcPanel, type RfcPanelProps } from "./RfcPanel";
export { ProjectsRefusal, type ProjectsRefusalProps } from "./ui";
export { PROJECTS_STYLES } from "./styles";
export {
  ProjectsApiError,
  isProjectsApiError,
  type ChangeProjectStatusRequest,
  type ChangeRfcStatusRequest,
  type CreateProjectBody,
  type CreateProjectRequest,
  type CreateRfcBody,
  type CreateRfcRequest,
  type ProjectBudgetView,
  type ProjectFinancialApprovalView,
  type ProjectRecord,
  type ProjectStatusBody,
  type ProjectTeamAssignmentView,
  type ProjectTeamRole,
  type ProjectTeamView,
  type ProjectsApi,
  type ProjectsErrorCode,
  type ProjectsRefusalReason,
  type RfcRecord,
  type RfcStatusBody,
  type RfcWorkLineView,
} from "./api";
export {
  DEFAULT_PROJECT_FILTERS,
  DEFAULT_PROJECT_PAGE_SIZE,
  DEFAULT_PROJECT_SORT,
  EMPTY_PROJECT_DRAFT,
  EMPTY_RFC_DRAFT,
  PROJECTS_AUDIT_MARKERS,
  PROJECT_COLUMNS,
  PROJECT_STATUS_DEFINITIONS,
  PROJECT_STATUS_NAMES,
  RFC_STATUS_DEFINITIONS,
  RFC_STATUS_NAMES,
  buildCreateProjectBody,
  buildCreateRfcBody,
  buildProjectTimeline,
  collectClientOptions,
  collectTeamMembers,
  createIdempotencyKey,
  filterProjects,
  formatDate,
  formatHours,
  invalidInputRefusal,
  isProjectSortColumn,
  isProjectStatus,
  nextProjectSort,
  optionLabel,
  paginateProjects,
  presentAccessRefusal,
  presentProjectsError,
  projectStatusLabel,
  resolveActionAccess,
  resolveProjectsViewer,
  resolveRfcActionAccess,
  rfcStatusLabel,
  sortProjects,
  teamRoleLabel,
  validateProjectDraft,
  validateRfcDraft,
  type ProjectColumnDefinition,
  type ProjectColumnId,
  type ProjectCreateDraft,
  type ProjectDraftValidation,
  type ProjectListFilters,
  type ProjectPage,
  type ProjectSort,
  type ProjectSortColumn,
  type ProjectStatus,
  type ProjectStatusDefinition,
  type ProjectTimelineState,
  type ProjectTimelineStep,
  type ProjectsActionAccess,
  type ProjectsActionPermission,
  type ProjectsAuditEvent,
  type ProjectsAuditMarker,
  type ProjectsAuditOutcome,
  type ProjectsErrorPresentation,
  type ProjectsOption,
  type ProjectsOptions,
  type ProjectsViewer,
  type RfcCreateDraft,
  type RfcDraftValidation,
  type RfcStatus,
  type RfcStatusDefinition,
  type SortDirection,
  type TeamMemberView,
} from "./model";

import { ProjectsWorkspace as DefaultProjectsWorkspace } from "./ProjectsWorkspace";
export default DefaultProjectsWorkspace;
// END_BLOCK_PUBLIC_API
