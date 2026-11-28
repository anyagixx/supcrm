// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement the M-050 WorkbenchApi, M-051 EntityApi and M-052 ClientPortalApi over the M-065 HTTP routes.
// SCOPE: Transport abstraction, fetch transport, exact request construction and typed outcome/error projection.
// DEPENDS: M-065 DTO types and the fixed browser interfaces; adapters never import web components or React.
// LINKS: docs/modules/M-050.xml; docs/modules/M-051.xml; docs/modules/M-052.xml; docs/modules/M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// DomainHttpTransport/createFetchTransport -> injectable transport with bearer, CSRF, idempotency and stable error parsing
// toWorkbenchApi -> listTasks/listBoardTasks/listTimelineTasks/loadKpis/listClientTasks/requestTransition
// toEntityApi -> loadEditor/saveEditor with typed EntityApi errors and field errors
// toClientPortalApi -> scoped lists/details/comments/options/createTask
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the exact request shapes for the three UI adapters, including If-Match and Idempotency-Key.
// - Add a fetch transport that parses the DOMAINHTTP_* envelope into a typed error.
// - Keep client portal scope out of adapter authorization decisions; the server derives it from the session.
// - Map server refusals to the UI's typed outcomes instead of throwing untyped errors.
// END_CHANGE_SUMMARY

import type {
  ClientComment,
  ClientCommentRequest,
  ClientCommentSubject,
  ClientEntityState,
  ClientLuvrRow,
  ClientPortalApi,
  ClientPortalErrorCode,
  ClientPortalScope,
  ClientProblemRow,
  ClientProjectBundle,
  ClientProjectRow,
  ClientRfcBundle,
  ClientRfcRow,
  ClientScopeRequest,
  ClientTaskCreateInput,
  ClientTaskCreateOutcome,
  ClientTaskCreationOptions,
  ClientTaskListRequest,
  WorkbenchClientTaskListRequest,
  ClientTaskPage,
  EditorEntityType,
  EditorErrorCode,
  EditorFieldError,
  EditorLoadRequest,
  EditorMode,
  EditorRecord,
  EditorSaveOutcome,
  EditorSaveRequest,
  EntityApi,
  KanbanTransitionRequest,
  KanbanTransitionOutcome,
  KpiReading,
  KpiRequest,
  TaskListRequest,
  TaskSort,
  WorkbenchApi,
  WorkbenchClientTaskPage,
  WorkbenchTaskPage,
  WorkbenchTaskRow,
} from "./dto";

export interface DomainHttpTransportRequest {
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly path: string;
  readonly query?: Readonly<
    Record<string, string | number | boolean | readonly string[] | null | undefined>
  >;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface DomainHttpTransport {
  request<T = unknown>(request: DomainHttpTransportRequest): Promise<T>;
}

export class DomainHttpTransportError extends Error {
  readonly status: number;
  readonly code: string;
  readonly field: string | undefined;
  readonly details: readonly EditorFieldError[];

  constructor(
    status: number,
    code: string,
    message: string,
    options: { readonly field?: string; readonly details?: readonly EditorFieldError[] } = {},
  ) {
    super(message);
    this.name = "DomainHttpTransportError";
    this.status = status;
    this.code = code;
    this.field = options.field;
    this.details = options.details ?? [];
  }
}

function buildQuery(
  query: DomainHttpTransportRequest["query"],
): string {
  if (query === undefined) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.set(key, Array.isArray(value) ? value.join(",") : String(value));
  }
  const text = params.toString();
  return text.length === 0 ? "" : `?${text}`;
}

export interface FetchTransportOptions {
  readonly baseUrl?: string;
  readonly token: string;
  readonly csrfToken?: string;
  readonly fetch?: typeof fetch;
}

// START_CONTRACT: createFetchTransport
// INPUTS: Base URL, current bearer/CSRF tokens and an optional fetch implementation.
// OUTPUTS: A transport that parses JSON responses and throws DomainHttpTransportError on the stable envelope.
// ERRORS: Network/parse failures become typed transport errors without leaking request payloads.
// END_CONTRACT: createFetchTransport
export function createFetchTransport(options: FetchTransportOptions): DomainHttpTransport {
  const baseUrl = options.baseUrl ?? "";
  const fetchImpl = options.fetch ?? fetch;
  return {
    request: async <T>(request: DomainHttpTransportRequest): Promise<T> => {
      const url = `${baseUrl}${request.path}${buildQuery(request.query)}`;
      const headers: Record<string, string> = {
        accept: "application/json",
        authorization: `Bearer ${options.token}`,
        ...(request.headers ?? {}),
      };
      if (options.csrfToken !== undefined) {
        headers["x-csrf-token"] = options.csrfToken;
      }
      if (request.body !== undefined) {
        headers["content-type"] = "application/json";
      }
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: request.method,
          headers,
          ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        });
      } catch {
        throw new DomainHttpTransportError(0, "DOMAINHTTP_TRANSPORT_FAILED", "The API is unreachable.");
      }
      const text = await response.text();
      let payload: unknown;
      try {
        payload = text.length === 0 ? null : (JSON.parse(text) as unknown);
      } catch {
        throw new DomainHttpTransportError(
          response.status,
          "DOMAINHTTP_INVALID_RESPONSE",
          "The API returned an invalid response.",
        );
      }
      if (!response.ok) {
        const envelope =
          typeof payload === "object" && payload !== null && "error" in payload
            ? (payload as { readonly error?: Record<string, unknown> }).error
            : undefined;
        const code = typeof envelope?.code === "string" ? envelope.code : "DOMAINHTTP_INTERNAL";
        const message =
          typeof envelope?.message === "string" ? envelope.message : "The request could not be completed.";
        const field = typeof envelope?.field === "string" ? envelope.field : undefined;
        const details = Array.isArray(envelope?.details)
          ? envelope.details.flatMap((entry) => {
              if (typeof entry !== "object" || entry === null) return [];
              const path = (entry as { readonly path?: unknown }).path;
              const detail = (entry as { readonly message?: unknown }).message;
              if (typeof path !== "string" || typeof detail !== "string") return [];
              return [{ field: path.replace(/^\//u, ""), message: detail }];
            })
          : [];
        throw new DomainHttpTransportError(response.status, code, message, {
          ...(field === undefined ? {} : { field }),
          details,
        });
      }
      return payload as T;
    },
  };
}

function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function taskQuery(request: TaskListRequest): Readonly<Record<string, string | number | readonly string[] | null | undefined>> {
  return {
    role: request.role,
    employeeId: request.employeeId,
    executorScope: request.executorScope,
    statuses: request.statuses,
    search: request.search,
    sortColumn: request.sort.columnId,
    sortDirection: request.sort.direction,
    page: request.page,
    pageSize: request.pageSize,
  };
}

function sortQuery(sort: TaskSort): Readonly<Record<string, string>> {
  return { sortColumn: sort.columnId, sortDirection: sort.direction };
}

function transitionError(error: DomainHttpTransportError): KanbanTransitionOutcome {
  const code =
    error.status === 400 || error.code === "DOMAINHTTP_INVALID_INPUT"
      ? "WORKBENCHUI_INVALID_INPUT"
      : "WORKBENCHUI_POLICY_VIOLATION";
  return { ok: false, code, message: error.message };
}

// START_CONTRACT: toWorkbenchApi
// INPUTS: A domain transport (or fetch transport options) plus an optional idempotency-key generator.
// OUTPUTS: The exact M-050 WorkbenchApi implementation over /api/v1.
// ERRORS: Transition refusals become the typed Kanban outcome; other reads reject with the transport error.
// END_CONTRACT: toWorkbenchApi
export function toWorkbenchApi(
  transport: DomainHttpTransport,
  options: { readonly newIdempotencyKey?: () => string } = {},
): WorkbenchApi {
  const key = options.newIdempotencyKey ?? newIdempotencyKey;
  return {
    listTasks: (request) =>
      transport.request<WorkbenchTaskPage>({
        method: "GET",
        path: "/api/v1/tasks",
        query: taskQuery(request),
      }),
    listBoardTasks: (request) =>
      transport.request<readonly WorkbenchTaskRow[]>({
        method: "GET",
        path: "/api/v1/tasks/board",
        query: taskQuery(request),
      }),
    listTimelineTasks: (request) =>
      transport.request<readonly WorkbenchTaskRow[]>({
        method: "GET",
        path: "/api/v1/tasks/timeline",
        query: taskQuery(request),
      }),
    loadKpis: (request: KpiRequest) =>
      transport.request<readonly KpiReading[]>({
        method: "GET",
        path: "/api/v1/tasks/kpis",
        query: {
          role: request.role,
          employeeId: request.employeeId,
          statuses: request.statuses,
          search: request.search,
        },
      }),
    listClientTasks: (request: WorkbenchClientTaskListRequest) =>
      transport.request<WorkbenchClientTaskPage>({
        method: "GET",
        path: "/api/v1/client/tasks",
        query: {
          ...sortQuery(request.sort),
          page: request.page,
          pageSize: request.pageSize,
        },
      }),
    requestTransition: async (request: KanbanTransitionRequest) => {
      try {
        const response = await transport.request<{ readonly ok: true; readonly task: WorkbenchTaskRow }>({
          method: "POST",
          path: `/api/v1/tasks/${encodeURIComponent(request.taskId)}/transition`,
          headers: {
            "if-match": request.expectedVersion,
            "idempotency-key": key(),
          },
          body: {
            columnId: request.columnId,
            fromStatus: request.fromStatus,
            toStatus: request.toStatus,
          },
        });
        return { ok: true, task: response.task };
      } catch (error) {
        if (error instanceof DomainHttpTransportError) {
          return transitionError(error);
        }
        throw error;
      }
    },
  };
}

export class EntityApiRequestError extends Error {
  readonly code: EditorErrorCode;
  readonly fieldErrors: readonly EditorFieldError[];

  constructor(code: EditorErrorCode, message: string, fieldErrors: readonly EditorFieldError[] = []) {
    super(message);
    this.name = "EntityApiRequestError";
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

function editorCodeFor(error: DomainHttpTransportError): EditorErrorCode {
  if (error.status === 409 || error.code === "DOMAINHTTP_VERSION_CONFLICT") {
    return "ENTITYEDITORS_VERSION_CONFLICT";
  }
  if (error.status === 404 || error.code === "DOMAINHTTP_NOT_FOUND") {
    return "ENTITYEDITORS_NOT_FOUND";
  }
  if (error.status === 403 || error.code === "DOMAINHTTP_POLICY_VIOLATION") {
    return "ENTITYEDITORS_FORBIDDEN";
  }
  if (error.code === "DOMAINHTTP_INVALID_INPUT") {
    return "ENTITYEDITORS_INVALID_INPUT";
  }
  return "ENTITYEDITORS_TRANSACTION_FAILED";
}

// START_CONTRACT: toEntityApi
// INPUTS: A domain transport.
// OUTPUTS: The exact M-051 EntityApi implementation over /api/v1/editor.
// ERRORS: Load throws EntityApiRequestError; save returns the typed EditorSaveOutcome.
// END_CONTRACT: toEntityApi
export function toEntityApi(transport: DomainHttpTransport): EntityApi {
  return {
    loadEditor: async (request: EditorLoadRequest) => {
      try {
        return await transport.request<EditorRecord>({
          method: "GET",
          path: `/api/v1/editor/${request.entityType}/${encodeURIComponent(request.entityId)}`,
          query: { mode: request.mode },
        });
      } catch (error) {
        if (error instanceof DomainHttpTransportError) {
          throw new EntityApiRequestError(editorCodeFor(error), error.message, error.details);
        }
        throw error;
      }
    },
    saveEditor: async (request: EditorSaveRequest): Promise<EditorSaveOutcome> => {
      try {
        const record = await transport.request<EditorRecord>({
          method: "PUT",
          path: `/api/v1/editor/${request.entityType}/${encodeURIComponent(request.entityId)}`,
          headers: {
            "if-match": request.expectedVersion,
            "idempotency-key": newIdempotencyKey(),
          },
          body: {
            mode: request.mode,
            expectedVersion: request.expectedVersion,
            values: request.values,
          },
        });
        return { ok: true, record };
      } catch (error) {
        if (error instanceof DomainHttpTransportError) {
          return {
            ok: false,
            code: editorCodeFor(error),
            message: error.message,
            ...(error.details.length === 0 ? {} : { fieldErrors: error.details }),
          };
        }
        throw error;
      }
    },
  };
}

function portalCode(error: DomainHttpTransportError): ClientPortalErrorCode {
  return error.status === 403 || error.code === "DOMAINHTTP_POLICY_VIOLATION"
    ? "CLIENTPORTAL_POLICY_VIOLATION"
    : "CLIENTPORTAL_INVALID_INPUT";
}

function entityState<T>(
  error: DomainHttpTransportError,
): ClientEntityState<T> {
  if (error.status === 404 || error.code === "DOMAINHTTP_NOT_FOUND") {
    return { kind: "not-found" };
  }
  if (error.status === 403 || error.code === "DOMAINHTTP_POLICY_VIOLATION") {
    return { kind: "forbidden" };
  }
  throw error;
}

// START_CONTRACT: toClientPortalApi
// INPUTS: A domain transport.
// OUTPUTS: The exact M-052 ClientPortalApi implementation; scope fields are display hints and never authorization.
// ERRORS: Detail loads map 404/403 to typed states; create/options map to typed outcomes.
// END_CONTRACT: toClientPortalApi
export function toClientPortalApi(transport: DomainHttpTransport): ClientPortalApi {
  const list = <T>(path: string, query?: DomainHttpTransportRequest["query"]) =>
    transport.request<readonly T[]>({
      method: "GET",
      path,
      ...(query === undefined ? {} : { query }),
    });
  const detail = async <T>(
    path: string,
    query?: DomainHttpTransportRequest["query"],
  ): Promise<ClientEntityState<T>> => {
    try {
      return { kind: "ok", entity: await transport.request<T>({ method: "GET", path, ...(query === undefined ? {} : { query }) }) };
    } catch (error) {
      if (error instanceof DomainHttpTransportError) {
        return entityState<T>(error);
      }
      throw error;
    }
  };
  return {
    listProjects: (_request: ClientScopeRequest) =>
      list<ClientProjectRow>("/api/v1/client/projects"),
    loadProject: (request) =>
      detail<ClientProjectBundle>(
        `/api/v1/client/projects/${encodeURIComponent(request.id)}`,
      ),
    listRfcs: (_request: ClientScopeRequest) => list<ClientRfcRow>("/api/v1/client/rfcs"),
    loadRfc: (request) =>
      detail<ClientRfcBundle>(`/api/v1/client/rfcs/${encodeURIComponent(request.id)}`),
    listProblems: (_request: ClientScopeRequest) =>
      list<ClientProblemRow>("/api/v1/client/problems"),
    loadProblem: (request) =>
      detail<ClientProblemRow>(
        `/api/v1/client/problems/${encodeURIComponent(request.id)}`,
      ),
    listLuvrDocuments: (_request: ClientScopeRequest) =>
      list<ClientLuvrRow>("/api/v1/client/luvr"),
    loadLuvrDocument: (request) =>
      detail<ClientLuvrRow>(`/api/v1/client/luvr/${encodeURIComponent(request.id)}`),
    listTasks: (request: ClientTaskListRequest) =>
      transport.request<ClientTaskPage>({
        method: "GET",
        path: "/api/v1/client/tasks",
        query: {
          page: request.page,
          pageSize: request.pageSize,
        },
      }),
    listComments: (request: ClientCommentRequest) =>
      list<ClientComment>("/api/v1/client/comments", {
        subjectType: request.subjectType,
        id: request.id,
      }),
    loadTaskCreationOptions: (_request: ClientScopeRequest) =>
      detail<ClientTaskCreationOptions>("/api/v1/client/tasks/options"),
    createTask: async (request: ClientTaskCreateInput): Promise<ClientTaskCreateOutcome> => {
      try {
        return await transport.request<ClientTaskCreateOutcome>({
          method: "POST",
          path: "/api/v1/client/tasks",
          headers: { "idempotency-key": newIdempotencyKey() },
          body: request,
        });
      } catch (error) {
        if (error instanceof DomainHttpTransportError) {
          return {
            ok: false,
            code: portalCode(error),
            message: error.message,
            ...(error.details.length === 0
              ? {}
              : {
                  fieldErrors: Object.fromEntries(
                    error.details.map((detail) => [detail.field, detail.message]),
                  ),
                }),
          };
        }
        throw error;
      }
    },
  };
}

/** Scope helper for M-066 containers; the value is a display hint, never an authorization decision. */
export function toClientScope(
  employerId: string,
  clientEmployeeId: string,
  canCreateTask: boolean,
): ClientPortalScope {
  return { employerId, clientEmployeeId, canCreateTask };
}

export type {
  ClientCommentSubject,
  EditorMode,
  EditorEntityType,
};
