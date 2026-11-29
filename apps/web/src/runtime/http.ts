// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Bind the M-050/M-051/M-052/M-068/M-069/M-070/M-071 UI adapters to the M-065 HTTP transport and implement the M-066 login exchange.
// SCOPE: Session-aware transport wrapper, adapter bundle and POST /api/v1/session/login client; no React and no fetch call.
// DEPENDS: M-065 adapters/DomainHttpTransportError, M-066 session model, the feature API contracts (type-only) and the bounded token guard.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: Requests are built only by M-065 adapters/this binder; the bearer/CSRF pair is read from the injected session;
//             every mutation carries an idempotency key (and If-Match where the feature declares an expected version);
//             the password only travels in the login request body and never appears in an error or audit event.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// RuntimeLoginError -> typed login failure code without server detail or credentials
// createRuntimeTransport -> M-065 transport bound to the session token with 401/unreachable notification
// createRuntimeAdapters -> seven feature APIs over that transport
// createHttpWorkbenchApi/createHttpEntityApi/createHttpClientPortalApi -> M-050/M-051/M-052 bindings
// createHttpProjectsApi -> M-068 project/RFC reads and versioned writes with typed ProjectsApiError
// createHttpServiceDeskApi -> M-069 binder over the feature's own transport-bound adapter
// createHttpFinanceApi -> M-070 binder over the feature's own transport-bound adapter
// createHttpAdminApi -> M-071 admin reads, idempotent job operations and the typed audit refusal
// createRuntimeLoginClient -> POST /api/v1/session/login exchange + DTO/actor validation
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add a thin session-aware transport: M-065 createFetchTransport stays the only request builder and the injected
//   fetch-like client is never called by a component.
// - Classify 401/DOMAINHTTP_UNAUTHENTICATED as an expired session and status 0/TRANSPORT_FAILED as unavailable.
// - Add the demo login client for the documented M-007 LoginRequest/IssuedSessionDto shapes, with a generic
//   credential error so the panel cannot be used to enumerate accounts.
// - Emit the HttpAdapters marker when the feature adapters are mapped onto the transport.
// - Add the M-068 projects adapter over /api/v1/projects and /api/v1/rfcs with If-Match + idempotency-key on writes
//   and a stable ProjectsApiError mapping (never a raw server message).
// - Add M-069/M-070 binders that reuse the features' own transport-bound adapters over the same session transport.
// - Add the M-071 admin adapter: /api/v1/admin users/access/jobs/runs reads, POST rerun and POST enabled operations,
//   and listAudit refused as ADMINWORKSPACE_UNAVAILABLE because M-054 exposes no audit read model.
// END_CHANGE_SUMMARY

import type { WorkbenchApi } from "../features/dashboard/index";
import type { EntityApi } from "../features/editors/index";
import type { ClientPortalApi } from "../features/client-portal/index";
import {
  createFinanceApi as createFeatureFinanceApi,
  type FinanceApi,
  type FinanceTransport,
  type FinanceTransportRequest,
} from "../features/finance/index";
import {
  createServiceDeskApi as createFeatureServiceDeskApi,
  type ServiceDeskApi,
  type ServiceDeskTransport,
  type ServiceDeskTransportRequest,
} from "../features/support-desk/index";
import {
  ProjectsApiError,
  type ChangeProjectStatusRequest,
  type ChangeRfcStatusRequest,
  type CreateProjectRequest,
  type CreateRfcRequest,
  type ProjectRecord,
  type ProjectsApi,
  type ProjectsErrorCode,
  type ProjectsRefusalReason,
  type RfcRecord,
} from "../features/projects/index";
import {
  AdminApiError,
  type AdminAccessReport,
  type AdminAccessRequest,
  type AdminApi,
  type AdminApiErrorCode,
  type AdminAuditEntry,
  type AdminAuditFilter,
  type AdminJobEnableRequest,
  type AdminJobInspectionView,
  type AdminJobRerunResult,
  type AdminJobRunRequest,
  type AdminJobRunView,
  type AdminJobScheduleView,
  type AdminJobsRequest,
  type AdminUserRow,
  type AdminUsersRequest,
} from "../features/admin/index";
import {
  DomainHttpTransportError,
  createFetchTransport,
  toClientPortalApi,
  toEntityApi,
  toWorkbenchApi,
  type DomainHttpTransport,
  type DomainHttpTransportRequest,
} from "../../../api/src/domain-http/adapters";
import { parseActorDto } from "../shell/index";
import { isRuntimeToken } from "./guards";
import type {
  IssuedRuntimeSession,
  RuntimeAdapters,
  RuntimeFetch,
  RuntimeLoginClient,
  RuntimeLoginFailureCode,
  RuntimeLoginInput,
  RuntimeSession,
  RuntimeTokens,
} from "./model";

/** Typed login refusal: carries a stable code and a generic message, never a credential or server payload. */
export class RuntimeLoginError extends Error {
  readonly code: RuntimeLoginFailureCode;

  constructor(code: RuntimeLoginFailureCode, message: string) {
    super(message);
    this.name = "RuntimeLoginError";
    this.code = code;
  }
}

function newRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `runtime-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface CreateRuntimeTransportOptions {
  readonly session: RuntimeSession;
  readonly http?: RuntimeFetch | undefined;
  readonly transport?: DomainHttpTransport | undefined;
  readonly baseUrl?: string | undefined;
  readonly onAuthExpired?: (() => void) | undefined;
  readonly onUnavailable?: (() => void) | undefined;
}

// START_CONTRACT: createRuntimeTransport
// INPUTS: Session seam, optional injected fetch/transport and failure callbacks.
// OUTPUTS: A DomainHttpTransport whose requests are produced by the M-065 adapter contract.
// ERRORS: Transport errors are rethrown unchanged; 401 and unreachable states only notify the runtime.
// END_CONTRACT: createRuntimeTransport
export function createRuntimeTransport(options: CreateRuntimeTransportOptions): DomainHttpTransport {
  const token = options.session.getToken();
  const csrfToken = options.session.getCsrfToken();
  const base =
    options.transport ??
    createFetchTransport({
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      token: token ?? "",
      ...(csrfToken === null || csrfToken.length === 0 ? {} : { csrfToken }),
      ...(options.http === undefined ? {} : { fetch: options.http as unknown as typeof fetch }),
    });

  const onAuthExpired = options.onAuthExpired;
  const onUnavailable = options.onUnavailable;
  if (onAuthExpired === undefined && onUnavailable === undefined) return base;
  return {
    request: async <T>(request: DomainHttpTransportRequest): Promise<T> => {
      try {
        return await base.request<T>(request);
      } catch (cause) {
        if (cause instanceof DomainHttpTransportError) {
          if (cause.status === 401 || cause.code === "DOMAINHTTP_UNAUTHENTICATED") {
            onAuthExpired?.();
          } else if (cause.status === 0 || cause.code === "DOMAINHTTP_TRANSPORT_FAILED") {
            onUnavailable?.();
          }
        }
        throw cause;
      }
    },
  };
}

export interface CreateRuntimeAdapterOptions {
  readonly session: RuntimeSession;
  readonly http?: RuntimeFetch | undefined;
  readonly transport?: DomainHttpTransport | undefined;
  readonly baseUrl?: string | undefined;
}

function adapterTransport(options: CreateRuntimeAdapterOptions): DomainHttpTransport {
  return createRuntimeTransport({
    session: options.session,
    ...(options.http === undefined ? {} : { http: options.http }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
  });
}

// START_CONTRACT: createHttpWorkbenchApi
// [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Bind the M-050 WorkbenchApi to the HTTP transport.
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-050 WorkbenchApi backed by the M-065 transport.
// END_CONTRACT: createHttpWorkbenchApi
export function createHttpWorkbenchApi(options: CreateRuntimeAdapterOptions): WorkbenchApi {
  return toWorkbenchApi(adapterTransport(options));
}

// START_CONTRACT: createHttpEntityApi
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-051 EntityApi; mode/version/idempotency behaviour stays in M-065.
// ERRORS: EntityApiRequestError/EditorSaveOutcome preservation is M-065's.
// END_CONTRACT: createHttpEntityApi
export function createHttpEntityApi(options: CreateRuntimeAdapterOptions): EntityApi {
  return toEntityApi(adapterTransport(options));
}

// START_CONTRACT: createHttpClientPortalApi
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-052 ClientPortalApi; employer scoping is derived server-side, never from query values.
// ERRORS: Typed ClientEntityState/ClientTaskCreateOutcome preservation is M-065's.
// END_CONTRACT: createHttpClientPortalApi
export function createHttpClientPortalApi(options: CreateRuntimeAdapterOptions): ClientPortalApi {
  return toClientPortalApi(adapterTransport(options));
}

// START_CONTRACT: projectsError
// [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Map a domain transport refusal to the two M-068 contract codes.
// INPUTS: Any thrown transport value.
// OUTPUTS: A ProjectsApiError carrying only a stable code/reason (never a server message or payload).
// ERRORS: Rethrows non-transport values unchanged so real programming faults stay visible.
// END_CONTRACT: projectsError
function projectsError(cause: unknown): unknown {
  if (!(cause instanceof DomainHttpTransportError)) return cause;
  let code: ProjectsErrorCode = "PROJECTSWORKSPACE_POLICY_VIOLATION";
  let reason: ProjectsRefusalReason = "server";
  if (cause.status === 401 || cause.code === "DOMAINHTTP_UNAUTHENTICATED") {
    reason = "unauthenticated";
  } else if (cause.status === 403 || cause.code === "DOMAINHTTP_POLICY_VIOLATION") {
    reason = "forbidden";
  } else if (cause.status === 404 || cause.code === "DOMAINHTTP_NOT_FOUND") {
    reason = "not-found";
  } else if (cause.status === 409 || cause.code === "DOMAINHTTP_VERSION_CONFLICT") {
    code = "PROJECTSWORKSPACE_INVALID_INPUT";
    reason = "version-conflict";
  } else if (cause.status === 400 || cause.code === "DOMAINHTTP_INVALID_INPUT") {
    code = "PROJECTSWORKSPACE_INVALID_INPUT";
    reason = "validation";
  }
  return new ProjectsApiError(code, reason);
}

async function projectsRead<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (cause) {
    throw projectsError(cause);
  }
}

function commandHeaders(expectedVersion: string, idempotencyKey: string): Record<string, string> {
  return { "if-match": expectedVersion, "idempotency-key": idempotencyKey };
}

function projectPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}`;
}

function rfcPath(rfcId: string): string {
  return `/api/v1/rfcs/${encodeURIComponent(rfcId)}`;
}

// START_CONTRACT: createHttpProjectsApi
// [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Bind the M-068 ProjectsApi to the session transport.
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-068 ProjectsApi over GET /api/v1/projects|rfcs and the versioned create/status routes.
// ERRORS: Transport refusals become ProjectsApiError; every write carries If-Match and an idempotency key.
// END_CONTRACT: createHttpProjectsApi
export function createHttpProjectsApi(options: CreateRuntimeAdapterOptions): ProjectsApi {
  return projectsApiOverTransport(adapterTransport(options));
}

function projectsApiOverTransport(transport: DomainHttpTransport): ProjectsApi {
  return Object.freeze({
    listProjects: () =>
      projectsRead(() => transport.request<readonly ProjectRecord[]>({
        method: "GET",
        path: "/api/v1/projects",
      })),
    getProject: (projectId: string) =>
      projectsRead(() => transport.request<ProjectRecord>({
        method: "GET",
        path: projectPath(projectId),
      })),
    listRfcs: () =>
      projectsRead(() => transport.request<readonly RfcRecord[]>({
        method: "GET",
        path: "/api/v1/rfcs",
      })),
    createProject: (request: CreateProjectRequest) =>
      projectsRead(() => transport.request<ProjectRecord>({
        method: "POST",
        path: "/api/v1/projects",
        headers: { "idempotency-key": request.idempotencyKey },
        body: request.body,
      })),
    changeProjectStatus: (request: ChangeProjectStatusRequest) =>
      projectsRead(() => transport.request<ProjectRecord>({
        method: "POST",
        path: `${projectPath(request.projectId)}/status`,
        headers: commandHeaders(request.expectedVersion, request.idempotencyKey),
        body: request.body,
      })),
    createRfc: (request: CreateRfcRequest) =>
      projectsRead(() => transport.request<RfcRecord>({
        method: "POST",
        path: "/api/v1/rfcs",
        headers: { "idempotency-key": request.idempotencyKey },
        body: request.body,
      })),
    changeRfcStatus: (request: ChangeRfcStatusRequest) =>
      projectsRead(() => transport.request<RfcRecord>({
        method: "POST",
        path: `${rfcPath(request.rfcId)}/status`,
        headers: commandHeaders(request.expectedVersion, request.idempotencyKey),
        body: request.body,
      })),
  });
}

// START_CONTRACT: createHttpServiceDeskApi
// [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Bind the M-069 ServiceDeskApi to the session transport.
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-069 ServiceDeskApi; the feature owns /api/v1/problems request construction and typed outcomes.
// ERRORS: ServiceDeskWriteOutcome/ServiceDeskRequestError preservation is the feature's.
// END_CONTRACT: createHttpServiceDeskApi
export function createHttpServiceDeskApi(options: CreateRuntimeAdapterOptions): ServiceDeskApi {
  return createFeatureServiceDeskApi(serviceDeskTransportOver(adapterTransport(options)));
}

function serviceDeskTransportOver(transport: DomainHttpTransport): ServiceDeskTransport {
  return {
    request: <T,>(request: ServiceDeskTransportRequest): Promise<T> =>
      transport.request<T>({
        method: request.method,
        path: request.path,
        ...(request.body === undefined ? {} : { body: request.body }),
        ...(request.headers === undefined ? {} : { headers: request.headers }),
      }),
  };
}

// START_CONTRACT: createHttpFinanceApi
// [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Bind the M-070 FinanceApi to the session transport.
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-070 FinanceApi; exact-decimal DTOs and the payroll gate stay in the feature/API.
// ERRORS: Transport errors propagate to TanStack Query; the feature renders typed bounded messages.
// END_CONTRACT: createHttpFinanceApi
export function createHttpFinanceApi(options: CreateRuntimeAdapterOptions): FinanceApi {
  return createFeatureFinanceApi(financeTransportOver(adapterTransport(options)));
}

function financeTransportOver(transport: DomainHttpTransport): FinanceTransport {
  return {
    request: <T,>(request: FinanceTransportRequest): Promise<T> =>
      transport.request<T>({
        method: request.method,
        path: request.path,
        ...(request.query === undefined ? {} : { query: request.query }),
        ...(request.body === undefined ? {} : { body: request.body }),
        ...(request.headers === undefined ? {} : { headers: request.headers }),
      }),
  };
}

function adminErrorCodeFor(cause: DomainHttpTransportError): AdminApiErrorCode {
  if (cause.status === 401 || cause.code === "DOMAINHTTP_UNAUTHENTICATED") {
    return "ADMINWORKSPACE_POLICY_VIOLATION";
  }
  if (cause.status === 403 || cause.code === "DOMAINHTTP_POLICY_VIOLATION") {
    return "ADMINWORKSPACE_POLICY_VIOLATION";
  }
  if (cause.status === 404 || cause.code === "DOMAINHTTP_NOT_FOUND") {
    return "ADMINWORKSPACE_NOT_FOUND";
  }
  if (cause.status === 409 || cause.code === "DOMAINHTTP_VERSION_CONFLICT") {
    return "ADMINWORKSPACE_CONFLICT";
  }
  if (cause.status === 400 || cause.code === "DOMAINHTTP_INVALID_INPUT") {
    return "ADMINWORKSPACE_INVALID_INPUT";
  }
  return "ADMINWORKSPACE_UNAVAILABLE";
}

async function adminCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (cause) {
    if (cause instanceof DomainHttpTransportError) {
      throw new AdminApiError(
        adminErrorCodeFor(cause),
        "The administration request was refused.",
      );
    }
    throw cause;
  }
}

/** Audit is not exposed by M-054 at all, so every transport refusal is the same typed unavailability. */
async function adminAuditCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (cause) {
    if (cause instanceof DomainHttpTransportError) {
      throw new AdminApiError(
        "ADMINWORKSPACE_UNAVAILABLE",
        "The audit read model is unavailable.",
      );
    }
    throw cause;
  }
}

export interface CreateHttpAdminApiOptions extends CreateRuntimeAdapterOptions {
  /** Optional deterministic idempotency keys for job operations (tests/stand composition). */
  readonly newIdempotencyKey?: (() => string) | undefined;
}

// START_CONTRACT: createHttpAdminApi
// [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Bind the M-071 AdminApi to the session transport.
// INPUTS: Session seam, optional transport/base URL and an optional idempotency-key generator.
// OUTPUTS: The exact M-071 AdminApi over the documented admin routes and the M-071 job operation routes.
// ERRORS: Every refusal is an AdminApiError; listAudit fails as ADMINWORKSPACE_UNAVAILABLE because M-054 has no
//         audit read model (the route answers DOMAINHTTP_NOT_FOUND and no rows are fabricated).
// END_CONTRACT: createHttpAdminApi
export function createHttpAdminApi(options: CreateHttpAdminApiOptions): AdminApi {
  const newIdempotencyKey = options.newIdempotencyKey ?? newRequestId;
  return adminApiOverTransport(adapterTransport(options), newIdempotencyKey);
}

function adminApiOverTransport(
  transport: DomainHttpTransport,
  newIdempotencyKey: () => string,
): AdminApi {
  return Object.freeze({
    listUsers: (request: AdminUsersRequest = {}) =>
      adminCall(() => transport.request<readonly AdminUserRow[]>({
        method: "GET",
        path: "/api/v1/admin/users",
        query: { ...request },
      })),
    explainAccess: (request: AdminAccessRequest) =>
      adminCall(() => transport.request<AdminAccessReport>({
        method: "GET",
        path: "/api/v1/admin/access",
        query: {
          userId: request.userId,
          ...(request.subjectKind === undefined ? {} : { subjectKind: request.subjectKind }),
          ...(request.subjectId === undefined ? {} : { subjectId: request.subjectId }),
        },
      })),
    listJobs: () =>
      adminCall(async () => {
        const response = await transport.request<{
          readonly inspection?: AdminJobInspectionView;
        }>({ method: "GET", path: "/api/v1/admin/jobs" });
        if (response.inspection === undefined) {
          throw new AdminApiError(
            "ADMINWORKSPACE_UNAVAILABLE",
            "The job inspection payload is invalid.",
          );
        }
        return response.inspection;
      }),
    listJobRuns: (request: AdminJobsRequest = {}) =>
      adminCall(() => transport.request<readonly AdminJobRunView[]>({
        method: "GET",
        path: "/api/v1/admin/jobs/runs",
        query: { ...request },
      })),
    runJob: (request: AdminJobRunRequest) =>
      adminCall(() => transport.request<AdminJobRerunResult>({
        method: "POST",
        path: `/api/v1/admin/jobs/runs/${encodeURIComponent(request.runId)}/rerun`,
        headers: { "idempotency-key": request.idempotencyKey },
      })),
    setJobEnabled: (request: AdminJobEnableRequest) =>
      adminCall(() => transport.request<AdminJobScheduleView>({
        method: "POST",
        path: `/api/v1/admin/jobs/${encodeURIComponent(request.jobId)}/enabled`,
        headers: { "idempotency-key": newIdempotencyKey() },
        body: { enabled: request.enabled },
      })),
    listAudit: (filter: AdminAuditFilter = {}) =>
      adminAuditCall(async () => {
        const entries = await transport.request<readonly AdminAuditEntry[]>({
          method: "GET",
          path: "/api/v1/admin/audit",
          query: { ...filter },
        });
        if (!Array.isArray(entries)) {
          throw new AdminApiError(
            "ADMINWORKSPACE_UNAVAILABLE",
            "The audit read model is unavailable.",
          );
        }
        return entries;
      }),
  });
}

// START_CONTRACT: createRuntimeAdapters
// INPUTS: One M-065 transport.
// OUTPUTS: The seven fixed feature APIs, each bound to the same injected transport.
// ERRORS: Adapter-specific typed outcomes are preserved; this function adds no policy of its own.
// END_CONTRACT: createRuntimeAdapters
export function createRuntimeAdapters(transport: DomainHttpTransport): RuntimeAdapters {
  return {
    workbench: toWorkbenchApi(transport),
    entity: toEntityApi(transport),
    clientPortal: toClientPortalApi(transport),
    projects: projectsApiOverTransport(transport),
    serviceDesk: createFeatureServiceDeskApi(serviceDeskTransportOver(transport)),
    finance: createFeatureFinanceApi(financeTransportOver(transport)),
    admin: adminApiOverTransport(transport, newRequestId),
  };
}

export interface CreateRuntimeLoginOptions {
  readonly http?: RuntimeFetch | undefined;
  readonly loginPath?: string | undefined;
  readonly newIdempotencyKey?: (() => string) | undefined;
}

const LOGIN_FIELD_MAXIMUM = 256;
const PASSWORD_MAXIMUM = 1_024;

function requireLoginField(value: string, field: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length < 1 || trimmed.length > LOGIN_FIELD_MAXIMUM) {
    throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", `The ${field} field is invalid.`);
  }
  return trimmed;
}

function validateLoginInput(input: RuntimeLoginInput): RuntimeLoginInput {
  if (typeof input !== "object" || input === null) {
    throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "Login input is invalid.");
  }
  if (input.kind !== "internal" && input.kind !== "client") {
    throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The account kind is invalid.");
  }
  const employerId = requireLoginField(input.employerId, "employerId");
  const login = requireLoginField(input.login, "login");
  const password = typeof input.password === "string" ? input.password : "";
  if (password.length < 1 || password.length > PASSWORD_MAXIMUM) {
    throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The password field is invalid.");
  }
  return { kind: input.kind, employerId, login, password };
}

function isFailureStatus(status: number): boolean {
  return status === 401 || status === 403;
}

// START_CONTRACT: createRuntimeLoginClient
// INPUTS: Optional injected fetch-like transport, login path (default /api/v1/session/login) and idempotency generator.
// OUTPUTS: A client that validates the LoginRequest, exchanges it and returns validated opaque tokens + actor.
// ERRORS: WEBRUNTIME_AUTH_FAILED for generic credential refusal, WEBRUNTIME_UNAVAILABLE for transport/server faults,
//         WEBRUNTIME_INVALID_INPUT for malformed input or an invalid issued-session DTO.
// END_CONTRACT: createRuntimeLoginClient
export function createRuntimeLoginClient(options: CreateRuntimeLoginOptions = {}): RuntimeLoginClient {
  const loginPath = options.loginPath ?? "/api/v1/session/login";
  const newIdempotencyKey = options.newIdempotencyKey ?? newRequestId;
  return async (input) => {
    const http = options.http;
    if (http === undefined) {
      throw new RuntimeLoginError(
        "WEBRUNTIME_UNAVAILABLE",
        "The demo stand did not inject a login transport.",
      );
    }
    const payload = validateLoginInput(input);
    let response: Response;
    try {
      response = await http(loginPath, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "idempotency-key": newIdempotencyKey(),
        },
        body: JSON.stringify(payload),
      });
    } catch {
      throw new RuntimeLoginError("WEBRUNTIME_UNAVAILABLE", "The API is unreachable.");
    }
    if (!response.ok) {
      if (isFailureStatus(response.status)) {
        throw new RuntimeLoginError("WEBRUNTIME_AUTH_FAILED", "The credentials were not accepted.");
      }
      if (response.status === 400 || response.status === 422) {
        throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The login data was rejected.");
      }
      throw new RuntimeLoginError("WEBRUNTIME_UNAVAILABLE", "The API is unavailable.");
    }
    let payloadValue: unknown;
    try {
      payloadValue = JSON.parse(await response.text()) as unknown;
    } catch {
      throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The issued session is invalid.");
    }
    if (typeof payloadValue !== "object" || payloadValue === null || Array.isArray(payloadValue)) {
      throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The issued session is invalid.");
    }
    const record = payloadValue as Record<string, unknown>;
    const tokenValue = record.token;
    const csrfValue = record.csrfToken;
    if (!isRuntimeToken(tokenValue) || !isRuntimeToken(csrfValue)) {
      throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The issued session is invalid.");
    }
    const tokens: RuntimeTokens = { token: tokenValue, csrfToken: csrfValue };
    const actor = parseActorDto(record.actor);
    if (!actor.ok) {
      throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The issued session is invalid.");
    }
    const expiresAt = typeof record.expiresAt === "string" ? record.expiresAt : null;
    return {
      tokens,
      actor: actor.value,
      expiresAt,
    } satisfies IssuedRuntimeSession;
  };
}
