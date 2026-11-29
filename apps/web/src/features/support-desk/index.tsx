// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the M-069 service-desk workspace: problem queue with filters/search/pagination, problem
//          detail with one-to-one source/solution links, creation and the permission-gated status command.
// SCOPE: Browser-safe React 19 screens over one injected typed ServiceDeskApi; queue/detail/create view model;
//        If-Match + Idempotency-Key commits with optimistic rollback; M-008 permission gates and typed refusals;
//        accessible landmarks/controls/live regions; payload-free audit markers; jsdom coverage.
// DEPENDS: M-024 problem statuses and one-to-one link semantics through the injected API (never re-implemented);
//          M-065 /api/v1/problems route/DTO shapes mirrored by api.ts; M-008 shell actor, permission helpers and
//          design tokens. React 19 and TanStack Query only; no fetch, server, database or persistence import.
// LINKS: docs/modules/M-069.xml; docs/verification/V-M-069.xml; apps/web/src/features/support-desk/index.test.tsx.
// INVARIANTS: Every read and write goes through the injected ServiceDeskApi; the client never re-implements
//             one-to-one link replacement (it displays the server semantics read-only); actions fail closed on
//             M-008 permissions and produce a typed refusal without a call; optimistic status changes always
//             roll back on refusal; audit events contain a fixed marker and outcome only.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// Workspace <- ServiceDeskWorkspace.tsx::ServiceDeskWorkspace [BLOCK_MOUNT_QUEUE] queue/detail/create views + audit
// Queue <- ProblemQueue.tsx::ProblemQueue status/system/client filters, search, pagination, keyboard rows
// Detail <- ProblemDetail.tsx::ProblemDetail [BLOCK_COMMIT_STATUS] If-Match idempotent status + optimistic rollback
// Create <- CreateProblemForm.tsx::CreateProblemForm permitted create fields, local validation, typed refusal
// API boundary -> api.ts::{ServiceDeskApi,ServiceDeskProblem,CreateProblemRequest,ChangeProblemStatusRequest,
//   LinkProblemRequest,ServiceDeskWriteOutcome,ServiceDeskRequestError,createServiceDeskApi}
// View model -> model.ts::{PROBLEM_STATUS_OPTIONS,PROBLEM_LINK_OBJECT_OPTIONS,SERVICE_DESK_AUDIT_MARKERS,
//   SERVICE_DESK_ERROR_CODES,filterProblems,paginateProblems,canReadProblems,canCreateProblem,canUpdateProblem}
// Visual delivery -> styles.ts::SERVICE_DESK_STYLES
// Verification -> index.test.tsx (jsdom + @testing-library/react, fake API, no fetch)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// Added the M-069 service-desk workspace replacing the M-066 /service-desk placeholder contract surface.
// Added the queue with status/system/client filters derived from the caller-scoped list, search, pagination,
// loading/empty/error states, keyboard row navigation (Arrow/Home/End + Enter) and an accessible table.
// Added the detail screen with name, class, description, solution, owner/client, version, read-only one-to-one
// source/solution link cards and a link replacement form that mirrors the M-065 POST /links command.
// Added the create form limited to the M-065 createProblemBody fields (number, name, description,
// solutionDescription, comment, systemId, ownerEmployeeId, clientId, classId, status), local validation and a
// single idempotency key per submit.
// Added the status command with If-Match expectedVersion, Idempotency-Key, TanStack Query optimistic update of
// the detail and queue caches, and full snapshot rollback plus a typed refusal on failure.
// Permission gates use M-008 hasPermission: read = task:read or task:update, create = internal + task:create,
// status/links = internal + task:update; denied actions render a SERVICEDESKWORKSPACE_* refusal without a call.
// Emitted only the required payload-free markers [ServiceDeskWorkspace][ServiceDeskWorkspace][BLOCK_MOUNT_QUEUE]
// and [ServiceDeskWorkspace][ProblemDetail][BLOCK_COMMIT_STATUS] (mounted / committed / rolled-back).
// createServiceDeskApi is a transport-bound adapter (no fetch) mirroring /api/v1/problems, including the
// If-Match and Idempotency-Key headers; the runtime owner binds the session-aware M-065 transport.
// Deferred: class/system/client/employee pickers (M-065 exposes no list endpoints for them, so the form accepts
// the server ids), the legacy sourceUuid create field (import-owned dump identifier, deliberately not user
// entered), problem update of non-status fields, unlink commands, history/log tabs, client-facing service desk
// (client problems belong to M-052) and attachments.
// Controller follow-up: add "./features/service-desk" to apps/web/package.json exports and mount this component
// on /service-desk in the M-066 catalogue; both files are outside this module's write scope.
// Documentation, indexes, manifests, shell, runtime, other features and sup_conf_xml were not modified.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export { ServiceDeskWorkspace, type ServiceDeskWorkspaceProps } from "./ServiceDeskWorkspace";
export { ProblemQueue, type ProblemQueueProps } from "./ProblemQueue";
export { ProblemDetail, type ProblemDetailProps } from "./ProblemDetail";
export { CreateProblemForm, type CreateProblemFormProps } from "./CreateProblemForm";
export { SERVICE_DESK_STYLES } from "./styles";
export {
  ServiceDeskRequestError,
  createServiceDeskApi,
  isServiceDeskRequestError,
  type ChangeProblemStatusRequest,
  type CreateProblemRequest,
  type LinkProblemRequest,
  type ProblemLinkView,
  type ServiceDeskApi,
  type ServiceDeskProblem,
  type ServiceDeskTransport,
  type ServiceDeskTransportRequest,
  type ServiceDeskWriteFailure,
  type ServiceDeskWriteOutcome,
  type ServiceDeskWriteSuccess,
} from "./api";
export {
  DEFAULT_SERVICE_DESK_PAGE_SIZE,
  PROBLEM_LINK_KINDS,
  PROBLEM_LINK_OBJECT_OPTIONS,
  PROBLEM_STATUS_NAMES,
  PROBLEM_STATUS_OPTIONS,
  SERVICE_DESK_AUDIT_MARKERS,
  SERVICE_DESK_ERROR_CODES,
  SERVICE_DESK_MESSAGES,
  SERVICE_DESK_PROBLEMS_QUERY_KEY,
  SERVICE_DESK_QUERY_ROOT,
  canCreateProblem,
  canReadProblems,
  canUpdateProblem,
  collectClientIds,
  collectSystemIds,
  createDefaultIdempotencyKey,
  createQueueFilters,
  displayOrDash,
  filterProblems,
  formatDateTime,
  isInternalActor,
  isProblemLinkObjectKind,
  isProblemStatus,
  linkObjectKindLabel,
  paginateProblems,
  problemQueryKey,
  problemStatusLabel,
  refusalFor,
} from "./model";
export type {
  FilterableProblem,
  ProblemLinkKind,
  ProblemLinkObjectKind,
  ProblemPage,
  ProblemStatus,
  ServiceDeskAuditEvent,
  ServiceDeskAuditMarker,
  ServiceDeskAuditOutcome,
  ServiceDeskErrorCode,
  ServiceDeskQueueFilters,
  ServiceDeskRefusal,
} from "./model";

import { ServiceDeskWorkspace as DefaultServiceDeskWorkspace } from "./ServiceDeskWorkspace";
export default DefaultServiceDeskWorkspace;
// END_BLOCK_PUBLIC_API
