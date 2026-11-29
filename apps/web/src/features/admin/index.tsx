// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the M-071 administration console: users, access explanation, scheduled jobs and the audit trail.
// SCOPE: Browser-safe admin view models, an injected typed AdminApi boundary, TanStack Query access, the users table
//        with an access-derivation drawer, job definitions/runs with an audited enable toggle and an idempotent
//        manual rerun, the read-only filtered audit trail, explicit permission gating and accessible async states.
// DEPENDS: M-054/M-055 public behaviour through the injected typed AdminApi only; M-008 shell ActorDto,
//          user:manage permission check, Badge/Button primitives and design tokens. React 19 and TanStack Query;
//          no fetch, server, database or persistence import in this feature.
// LINKS: docs/modules/M-071.xml; docs/verification/V-M-071.xml; apps/web/src/features/admin/index.test.tsx.
// INVARIANTS: Every read and operation crosses the injected AdminApi; passwords, tokens, hashes and vault values are
//             never rendered (only the existence of a reference); a non-administrator sees a neutral denial with no
//             user payloads; job operations are idempotent and refusals stay typed; audit markers are fixed,
//             payload-free marker/outcome pairs.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// AdminWorkspace <- AdminWorkspace.tsx::AdminWorkspace [BLOCK_MOUNT_USERS]
// UsersPanel <- UsersPanel.tsx::UsersPanel (filters, table, access entry point)
// AccessDrawer <- AccessDrawer.tsx::AccessDrawer (role grants, group grants, row scope, chain)
// JobsPanel <- JobsPanel.tsx::JobsPanel [BLOCK_RUN_JOB_OP] (enable toggle + idempotent rerun)
// AuditPanel <- AuditPanel.tsx::AuditPanel (filters + read-only detail, payload withheld)
// Transport seam -> api.ts::{AdminApi, AdminApiError, presentAdminError}
// View models -> model.ts::{ADMIN_AUDIT_MARKERS, ADMIN_TAB_LABELS, buildAccessDerivation, buildRerunRequest,
//   createRerunIdempotencyKey, validateAuditFilter, formatAdminDateTime, describeSecretReferences}
// Visual delivery -> styles.ts::ADMIN_STYLES
// Verification -> index.test.tsx (jsdom + @testing-library/react)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-071 initial implementation.
// Added the injected AdminApi (listUsers, explainAccess, listJobs, listJobRuns, runJob, setJobEnabled, listAudit) with
// shapes mirrored from M-054: AdminUserView + optional server-projected roleNames/lastActivityAt, AdminAccessReport,
// AdminJobInspectionView/AdminJobRunView/AdminJobScheduleView, AdminJobRerunResult and AdminAuditEntry. No component
// calls fetch; every query and mutation goes through the injected client and the injected QueryClient.
// Added the users table (login, display name, kind, roles, active state, last activity, secret-reference presence) and
// the access drawer that renders the derivation chain: role grants, access-group grants, row scope and explanations for
// an optional subject (task/project/user/payroll/rate).
// Added the jobs panel: definitions with cadence/enabled state, an audited enable toggle, run history with state,
// attempt/maxAttempts and bounded error codes, and a manual rerun. The rerun key is stable per run, so a second rerun
// reuses it and the panel displays the prior result (`created: false`) instead of duplicating the effect.
// Added the audit panel with action/outcome/target/actor/date filters, deterministic pagination and a read-only
// detail over the payload-free M-072 rows; before/after payloads, reason text, secrets and hashes are never part of
// the boundary. Credential references are rendered only as "ссылка на хранилище"; values never enter the DOM.
// Gated the console on M-008 checkPermissionAccess(actor, "user:manage", "admin"); a denied actor receives a neutral
// 403 without a data request, and panel actions defensively refuse without an API call.
// Accessibility: section landmarks with headings, tablist/tab/tabpanel semantics with arrow/Home/End navigation,
// table captions and scoped headers, dialog semantics with Escape/focus return/focus trap, and aria-live status text.
// Verification: jsdom + Testing Library with a fake AdminApi covering users, access chain, rerun idempotency, audited
// enable toggle, audit list/filter/payload withholding, non-admin denial, empty/error/loading, accessibility, markers
// and the no-fetch source guard.
// Deferred with reasons: user creation/editing and role/group administration are M-054 workflows not required by
// the M-071 screens; live refresh, CSV export and deep-link route mounting belong to M-066/M-071 wiring. The M-072
// audit route is consumed through the injected AdminApi; the browser transport adapter is wired by M-066.
// Documentation, indexes, manifests, runtime, shell, other features and sup_conf_xml were not modified.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export { AdminWorkspace, type AdminWorkspaceProps } from "./AdminWorkspace";
export { UsersPanel, type UsersPanelProps } from "./UsersPanel";
export { AccessDrawer, type AccessDrawerProps } from "./AccessDrawer";
export { JobsPanel, type JobsPanelProps } from "./JobsPanel";
export { AuditPanel, type AuditPanelProps } from "./AuditPanel";
export { ADMIN_STYLES } from "./styles";
export {
  ADMIN_AUDIT_MARKERS,
  ADMIN_AUDIT_ACTION_LABELS,
  ADMIN_AUDIT_OUTCOME_LABELS,
  ADMIN_AUDIT_TARGET_LABELS,
  ADMIN_DENIED_TEXT,
  ADMIN_ERROR_CODES,
  ADMIN_JOB_RUN_STATE_LABELS,
  ADMIN_JOB_TRIGGER_LABELS,
  ADMIN_PERMISSION,
  ADMIN_QUERY_ROOT,
  ADMIN_ROW_SCOPE_LABELS,
  ADMIN_SUBJECT_KIND_LABELS,
  ADMIN_SUBJECT_OPTIONS,
  ADMIN_TAB_LABELS,
  ADMIN_USER_KIND_LABELS,
  ADMIN_WORKSPACE_TABS,
  auditActionLabel,
  auditTargetLabel,
  buildAccessDerivation,
  buildAccessRequest,
  buildRerunRequest,
  canManageAdministration,
  countRunStates,
  createAdminQueryClient,
  createRerunIdempotencyKey,
  describeAuditEntry,
  describeRowScope,
  describeSecretReferences,
  describeSources,
  describeUserRoles,
  formatAdminDateTime,
  formatAttempt,
  isBoundedErrorCode,
  isPriorRerunResult,
  validateAuditFilter,
} from "./model";
export {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_MAX_LIMIT,
  ADMIN_AUDIT_OUTCOMES,
  ADMIN_AUDIT_PAGE_SIZE,
  ADMIN_AUDIT_TARGET_KINDS,
  ADMIN_JOB_RUN_STATES,
  ADMIN_SUBJECT_KINDS,
  AdminApiError,
  isAdminApiError,
  presentAdminError,
  type AdminAccessReport,
  type AdminAccessRequest,
  type AdminApi,
  type AdminApiErrorCode,
  type AdminAuditAction,
  type AdminAuditEntry,
  type AdminAuditFilter,
  type AdminAuditOutcome,
  type AdminAuditPage,
  type AdminAuditTargetKind,
  type AdminCredentialReferences,
  type AdminErrorPresentation,
  type AdminJobEnableRequest,
  type AdminJobInspectionJob,
  type AdminJobInspectionView,
  type AdminJobRerunResult,
  type AdminJobRunRequest,
  type AdminJobRunState,
  type AdminJobRunView,
  type AdminJobScheduleView,
  type AdminJobsRequest,
  type AdminPermission,
  type AdminPermissionExplanation,
  type AdminPermissionSource,
  type AdminRowScope,
  type AdminRowScopeClaim,
  type AdminSubjectKind,
  type AdminUserRow,
  type AdminUserView,
  type AdminUsersRequest,
} from "./api";
export type {
  AdminAccessDerivationRow,
  AdminAuditEvent,
  AdminAuditMarker,
  AdminAuditOutcomeName,
  AdminSubjectOption,
  AdminWorkspaceTab,
} from "./model";

import { AdminWorkspace as DefaultAdminWorkspace } from "./AdminWorkspace";
export default DefaultAdminWorkspace;
// END_BLOCK_PUBLIC_API
