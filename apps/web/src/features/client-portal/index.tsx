// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the M-052 client workspace for projects, RFCs, problems, tasks, LUVr documents and client comments.
// SCOPE: Employer/client-employee scope resolution with typed refusals, hash deep links, four master-detail workspaces,
//        the five-column client task journal, client-permitted task creation and client-safe field projections.
// DEPENDS: M-003 identity DTO/permission vocabulary via the M-008 shell public API; M-020/M-021/M-022/M-023/M-031 public
//          behaviour through the injected ClientPortalApi; React 19 and TanStack Query only. No server import.
// LINKS: docs/modules/M-052.xml; docs/verification/V-M-052.xml; apps/web/src/features/client-portal/index.test.tsx.
// INVARIANTS: The scope is the authenticated client's employer plus the permitted client employee, never a form value;
//             the server supplies scope and rows, while every client-side employer check is a display guard only;
//             only approved client fields are rendered; audit events contain fixed markers and outcomes only.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ClientPortal -> ClientPortalViewModel.tsx::ClientPortal [exports PortalViewModel alias]
// ClientPortalRoutes -> ClientPortalViewModel.tsx::ClientPortalRoutes [hash deep links]
// ClientCommentView -> ClientCommentView.tsx::ClientCommentView [BLOCK_RENDER_VISIBLE_COMMENTS]
// ClientDocumentView -> EntityWorkspaces.tsx::ClientDocumentView (LUVr client columns only)
// Projects/RFCs/Problems/LUVr workspaces -> EntityWorkspaces.tsx::{ProjectsWorkspace,RfcsWorkspace,ProblemsWorkspace,LuvrWorkspace}
// Client task journal and creation -> TasksWorkspace.tsx::{TasksWorkspace,TaskJournal,TaskCreateForm}
// Scope -> model.ts::resolveClientPortalScope [BLOCK_SCOPE_CLIENT]; errors/failure text -> model.ts::CLIENT_PORTAL_ERROR_CODES,CLIENT_SCOPE_FAILURE_TEXT
// Routes -> model.ts::{CLIENT_PORTAL_WORKSPACES,parseClientPortalRoute,clientPortalHash}
// Projections/display guard -> model.ts::{projectClientProject,projectClientProjectDetail,projectClientRfc,projectClientRfcDetail,
//   projectClientProblem,projectClientLuvr,projectClientTaskRow,projectClientComment,projectVisibleRows,projectVisibleComments,projectClientTaskOptions}
// Task creation -> model.ts::{validateClientTaskDraft,buildClientTaskRequest,CLIENT_TASK_REQUEST_FIELDS,defaultTaskSystemId}
// Journal columns -> model.ts::{CLIENT_TASK_COLUMNS,CLIENT_TASK_STATUS_NAMES,CLIENT_TASK_STATUS_LABELS}
// Transport seam -> api.ts::{ClientPortalApi,ClientPortalRequestError}
// Shared UI -> ui.tsx::{MasterTable,ClientTable,ClientDetail,DetailFields,PortalStateMessage,useDetailFocus}
// Visual delivery -> styles.ts::CLIENT_PORTAL_STYLES
// Verification -> index.test.tsx (jsdom + @testing-library/react)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// Added the M-052 client portal container with an injected typed ClientPortalApi and TanStack Query data access; no component fetches.
// Added the pure scope resolver over the authenticated client actor, its employer claim and the permitted client employee, with typed
// refusals for unauthenticated, non-client, missing-permission, missing/ambiguous/invalid/mismatched employer and missing employee.
// Added hash deep links (#/client/<workspace>[/<entity id>|/new]), workspace navigation, breadcrumbs, focus management on detail open/back.
// Added Projects (master + detail with RFCs), RFCs (master + detail with tasks), Problems (master + detail) and LUVr (master + detail)
// workspaces with server-authoritative data re-projected to the approved client fields and cross-employer rows/entities denied without metadata.
// Added the client task journal in the five authored columns (Номер, Клиентское время, Краткое описание, Инициатор, Статус) and the
// client task creation form: employer, client employee, author and initiator are injected defaults; only system, required date, short
// description, problem description and source link are editable; disabled fields are explained through aria-describedby.
// Added client comment rendering for the client stream only, with the V-M-052 marker [ClientPortal][ClientCommentView][BLOCK_RENDER_VISIBLE_COMMENTS].
// Parity notes: project/RFC/problem/LUVr master columns follow ЗадачиКлиента.ФормаРабочийСтол; RFC hours/budget stay hidden per M-021 even though
// the dump client form exposes a fact-time field; the LUVr amount is Выставлено only ("Сумма") and earned/rate/ledger values never render.
// Task creation exposes exactly the fields the пакетный draft path makes editable (система, требуемая дата, краткое описание, описание проблемы,
// ссылка на источник); номер, приоритет, клиентское время and comments stay out pending explicit approval, and author/initiator are locked to the
// permitted client-employee defaults rather than left editable.
// Deferrals: client RFC creation (dump button exists, M-052 implementation scope names task creation only), comments for LUVr documents (the dump has no
// client LUVr comment form), the internal-client problem "Клиент" column (redundant with the signed-in employer), comment posting, files, search
// and saved filters, print/templates, Gantt on client project detail, priority/number selection and multi-employer switching (ambiguous claims are refused, not guessed).
// Documentation, indexes, manifests, shell files and sup_conf_xml were not modified.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export { ClientPortal, ClientPortal as PortalViewModel, type ClientPortalProps } from "./ClientPortalViewModel";
export { ClientPortalRoutes } from "./ClientPortalViewModel";
export { ClientCommentView, type ClientCommentViewProps } from "./ClientCommentView";
export { ClientDocumentView, type ClientDocumentViewProps } from "./EntityWorkspaces";
export { CLIENT_PORTAL_STYLES } from "./styles";
export {
  ClientPortalRequestError,
  isClientPortalRequestError,
  type ClientCommentRequest,
  type ClientCommentSubject,
  type ClientEntityRequest,
  type ClientEntityState,
  type ClientPortalApi,
  type ClientProjectBundle,
  type ClientRfcBundle,
  type ClientScopeRequest,
  type ClientTaskCreateOutcome,
  type ClientTaskListRequest,
  type ClientTaskPage,
} from "./api";
export {
  CLIENT_LUVR_COLUMNS,
  CLIENT_PORTAL_AUDIT_MARKERS,
  CLIENT_PORTAL_ERROR_CODES,
  CLIENT_PORTAL_WORKSPACES,
  CLIENT_PROBLEM_COLUMNS,
  CLIENT_PROJECT_COLUMNS,
  CLIENT_RFC_COLUMNS,
  CLIENT_SCOPE_FAILURE_TEXT,
  CLIENT_TASK_COLUMNS,
  CLIENT_TASK_DESCRIPTION_MAX,
  CLIENT_TASK_JOURNAL_TITLE,
  CLIENT_TASK_NAME_MAX,
  CLIENT_TASK_PAGE_SIZE,
  CLIENT_TASK_REQUEST_FIELDS,
  CLIENT_TASK_SOURCE_LINK_MAX,
  CLIENT_TASK_STATUS_LABELS,
  CLIENT_TASK_STATUS_NAMES,
  DEFAULT_CLIENT_PORTAL_ROUTE,
  EMPTY_CLIENT_TASK_DRAFT,
  buildClientTaskRequest,
  clientPortalHash,
  clientWorkspaceLabel,
  defaultTaskSystemId,
  formatAmount,
  formatDate,
  formatDecimal,
  formatMinutes,
  isBoundedId,
  isClientPortalWorkspace,
  isClientTaskStatus,
  isRowInScope,
  parseClientPortalRoute,
  projectClientComment,
  projectClientLuvr,
  projectClientProblem,
  projectClientProject,
  projectClientProjectDetail,
  projectClientRfc,
  projectClientRfcDetail,
  projectClientTaskOptions,
  projectClientTaskRow,
  projectVisibleComments,
  projectVisibleRows,
  resolveClientPortalScope,
  sameClientPortalRoute,
  validateClientTaskDraft,
} from "./model";
export type {
  ClientComment,
  ClientLuvrRow,
  ClientPortalAuditEvent,
  ClientPortalAuditMarker,
  ClientPortalAuditOutcome,
  ClientPortalErrorCode,
  ClientPortalRoute,
  ClientPortalScope,
  ClientPortalWorkspace,
  ClientProblemRow,
  ClientProjectDetail,
  ClientProjectRow,
  ClientRfcDetail,
  ClientRfcRow,
  ClientScopeFailureReason,
  ClientScopeInput,
  ClientScopeResolution,
  ClientScopedRow,
  ClientTableColumn,
  ClientTaskCreateInput,
  ClientTaskCreationOptions,
  ClientTaskDraft,
  ClientTaskDraftErrors,
  ClientTaskOptionsState,
  ClientTaskRow,
  ClientTaskStatus,
  ClientTaskSystemOption,
} from "./model";

import { ClientPortal as DefaultClientPortal } from "./ClientPortalViewModel";
export default DefaultClientPortal;
// END_BLOCK_PUBLIC_API
