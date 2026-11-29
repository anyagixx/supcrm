// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Mount the workbench, editors, client portal, projects, service desk, finance and admin workspaces in the shell with HTTP-backed adapters and demo auth for M-066.
// SCOPE: Runtime composition only — route catalogue, shell-mounted component, session seam, login panel, HTTP adapter wiring,
//        fail-closed guards/error surfaces, focus/landmark behaviour and payload-free audit markers.
// DEPENDS: M-008 shell public API, M-050/M-051/M-052/M-068/M-069/M-070/M-071 feature public APIs, M-065 DomainHttpTransport/adapters, React 19
//          and TanStack Query. No server package, database or persistence import.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml; apps/web/src/runtime/index.test.tsx.
// INVARIANTS: Components never call fetch; adapters are the M-065 ones bound to /api/v1; routes are deny-by-default;
//             client mounts are prop-asserted against payroll/rate/internal data; tokens never render or enter audit events;
//             no credential is embedded and localStorage is never used.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// RuntimeRoutes -> RuntimeRoutes.tsx::RuntimeRoutes [BLOCK_MOUNT_ROUTE] shell-mounted session gate + deny-by-default routing
// createRuntimeRoutes -> wiring.ts::createRuntimeRoutes [BLOCK_MAP_DTO] routes + M-065 HTTP adapters + login client
// buildRuntimeRoutes -> routes.tsx::buildRuntimeRoutes path/audience -> WorkbenchViewModel | EntityEditorFactory | ClientPortal | Projects/ServiceDesk/Finance/Admin
// createRuntimeSession -> session.ts::createRuntimeSession memory default / sessionStorage opt-in token seam
// createRuntimeAdapters/createRuntimeTransport -> http.ts::{createRuntimeAdapters,createRuntimeTransport}
// createHttpWorkbenchApi/createHttpEntityApi/createHttpClientPortalApi -> http.ts M-050/M-051/M-052 bindings
// createHttpProjectsApi/createHttpServiceDeskApi/createHttpFinanceApi/createHttpAdminApi -> http.ts M-068/M-069/M-070/M-071 bindings
// createRuntimeLoginClient -> http.ts::createRuntimeLoginClient POST /api/v1/session/login
// resolveRuntimePath/matchRuntimePath/assertClientSurfaceProps -> guards.ts deny-by-default + client-surface assertion
// RuntimeAuthPanel/RuntimeUnavailablePanel/RuntimeDeniedPanel/RuntimeNotFoundPanel/RuntimeUnavailableFeature -> surfaces.tsx
// Markers -> model.ts::RUNTIME_AUDIT_MARKERS ([BLOCK_MOUNT_ROUTE], [BLOCK_MAP_DTO])
// Verification -> index.test.tsx (jsdom + @testing-library/react)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// Mounts the real M-050 workbench on /workspace/{manager,developer,support} and /tasks; /editor/<type>/<id> mounts the
// real M-051 factory (task, rfc, project, luvr, workforce) with a per-entity permission; /workspace/client and
// /client[/requests] mount the real M-052 portal. The former placeholders are now real mounts: /projects (M-068),
// /service-desk (M-069), /workspace/finance + /finance/billing + /finance/payroll (M-070, initialSection) and
// /workspace/admin + /admin/users + /admin/audit (M-071, initialTab). No "not yet available" route remains.
// Adds the RuntimeSession seam (token + CSRF provider) with an in-memory default and an opt-in per-tab sessionStorage copy;
// localStorage is never used and no credentials are embedded. The demo login panel posts the documented M-007
// LoginRequest to /api/v1/session/login through the injected fetch-like client and stores only the issued opaque tokens.
// Reuses M-065 createFetchTransport/toWorkbenchApi/toEntityApi/toClientPortalApi plus the feature-owned M-069/M-070
// adapters; the M-068 projects and M-071 admin adapters are constructed here over the same session transport, with
// If-Match + idempotency-key on writes and typed feature errors. Admin listAudit stays typed-unavailable because M-054
// exposes no audit read model. A session-aware wrapper turns 401 into an accessible re-login panel and transport
// failures into a retry surface. Route audiences/permissions are delegated to M-008 checkPermissionAccess with a
// deny-by-default catalogue; 403 is neutral (no route label) and unknown paths are 404.
// Client routes assert their props recursively (payroll, rate, internal comment, secret keys are rejected) before mounting.
// Injects focus on route/state change inside AppShell's main landmark; AppShell owns the skip link and landmarks.
// Emits only [WebRuntimeWiring][RuntimeRoutes][BLOCK_MOUNT_ROUTE] and [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] with
// payload-free outcomes. Documentation, indexes, shell files, feature modules and sup_conf_xml were not modified.
// Deferred: client editor deep links, multi-tab session synchronisation and saved/nav settings. The web package export
// entry for "./runtime" must be added by the owner.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export { RuntimeRoutes, type RuntimeRoutesProps } from "./RuntimeRoutes";
export { createRuntimeRoutes, type CreateRuntimeOptions, type RuntimeWiring } from "./wiring";
export {
  createRuntimeSession,
  type CreateRuntimeSessionOptions,
  type RuntimeSessionStorage,
  type RuntimeSessionStore,
} from "./session";
export {
  createHttpAdminApi,
  createHttpClientPortalApi,
  createHttpEntityApi,
  createHttpFinanceApi,
  createHttpProjectsApi,
  createHttpServiceDeskApi,
  createHttpWorkbenchApi,
  createRuntimeAdapters,
  createRuntimeLoginClient,
  createRuntimeTransport,
  RuntimeLoginError,
  type CreateHttpAdminApiOptions,
  type CreateRuntimeAdapterOptions,
  type CreateRuntimeLoginOptions,
  type CreateRuntimeTransportOptions,
} from "./http";
export {
  assertClientSurfaceProps,
  CLIENT_SURFACE_PROP_KEYS,
  isRuntimeToken,
  matchRuntimePath,
  resolveRuntimePath,
  RuntimeConfigurationError,
  RuntimePolicyError,
  type RuntimeResolution,
} from "./guards";
export { buildRuntimeRoutes } from "./routes";
export {
  RuntimeAuthPanel,
  RuntimeDeniedPanel,
  RuntimeNotFoundPanel,
  RuntimeUnavailableFeature,
  RuntimeUnavailablePanel,
  RUNTIME_STYLES,
  type RuntimeAuthMode,
  type RuntimeAuthPanelProps,
  type RuntimeUnavailableFeatureProps,
  type RuntimeUnavailablePanelProps,
} from "./surfaces";
export {
  RUNTIME_AUDIT_MARKERS,
  RUNTIME_AUDIT_OUTCOMES,
  type IssuedRuntimeSession,
  type RuntimeAdapters,
  type RuntimeAuditEvent,
  type RuntimeAuditHandler,
  type RuntimeAuditMarker,
  type RuntimeAuditOutcome,
  type RuntimeFetch,
  type RuntimeLoginClient,
  type RuntimeLoginFailureCode,
  type RuntimeLoginInput,
  type RuntimeMountKind,
  type RuntimePathMatch,
  type RuntimeRoute,
  type RuntimeRouteContext,
  type RuntimeSession,
  type RuntimeSessionSnapshot,
  type RuntimeTokens,
} from "./model";
export type { DomainHttpTransport, DomainHttpTransportRequest } from "./model";
export { DomainHttpTransportError } from "../../../api/src/domain-http/adapters";

import { RuntimeRoutes as DefaultRuntimeRoutes } from "./RuntimeRoutes";
export default DefaultRuntimeRoutes;
// END_BLOCK_PUBLIC_API
