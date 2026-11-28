// START_CONTRACT: Client portal API boundary
/**
 * Injected transport for M-052. Components never call fetch; the container receives these typed
 * functions and the server owns authorization, row scoping and field projection. Every request
 * carries the resolved scope as a display hint only — the server must re-authorize it.
 */
import type {
  ClientComment,
  ClientLuvrRow,
  ClientPortalErrorCode,
  ClientPortalScope,
  ClientProblemRow,
  ClientProjectDetail,
  ClientProjectRow,
  ClientRfcDetail,
  ClientRfcRow,
  ClientTaskCreateInput,
  ClientTaskCreationOptions,
  ClientTaskDraftErrors,
  ClientTaskRow,
  ClientTaskStatus,
} from "./model";

export interface ClientScopeRequest {
  readonly scope: ClientPortalScope;
}

export interface ClientEntityRequest extends ClientScopeRequest {
  readonly id: string;
}

export interface ClientTaskListRequest extends ClientScopeRequest {
  readonly page: number;
  readonly pageSize: number;
}

export type ClientCommentSubject = "project" | "rfc" | "problem" | "task";

export interface ClientCommentRequest extends ClientEntityRequest {
  readonly subjectType: ClientCommentSubject;
}

export type ClientEntityState<TEntity> =
  | { readonly kind: "ok"; readonly entity: TEntity }
  | { readonly kind: "not-found" }
  | { readonly kind: "forbidden" };

export interface ClientProjectBundle {
  readonly project: ClientProjectDetail;
  readonly rfcs: readonly ClientRfcRow[];
}

export interface ClientRfcBundle {
  readonly rfc: ClientRfcDetail;
  readonly tasks: readonly ClientTaskRow[];
}

export interface ClientTaskPage {
  readonly rows: readonly ClientTaskRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type ClientTaskCreateOutcome =
  | { readonly ok: true; readonly task: ClientTaskRow }
  | {
      readonly ok: false;
      readonly code: ClientPortalErrorCode;
      readonly message: string;
      readonly status?: ClientTaskStatus | undefined;
      readonly fieldErrors?: ClientTaskDraftErrors | undefined;
    };

export interface ClientPortalApi {
  readonly listProjects: (request: ClientScopeRequest) => Promise<readonly ClientProjectRow[]>;
  readonly loadProject: (request: ClientEntityRequest) => Promise<ClientEntityState<ClientProjectBundle>>;
  readonly listRfcs: (request: ClientScopeRequest) => Promise<readonly ClientRfcRow[]>;
  readonly loadRfc: (request: ClientEntityRequest) => Promise<ClientEntityState<ClientRfcBundle>>;
  readonly listProblems: (request: ClientScopeRequest) => Promise<readonly ClientProblemRow[]>;
  readonly loadProblem: (request: ClientEntityRequest) => Promise<ClientEntityState<ClientProblemRow>>;
  readonly listLuvrDocuments: (request: ClientScopeRequest) => Promise<readonly ClientLuvrRow[]>;
  readonly loadLuvrDocument: (request: ClientEntityRequest) => Promise<ClientEntityState<ClientLuvrRow>>;
  readonly listTasks: (request: ClientTaskListRequest) => Promise<ClientTaskPage>;
  readonly listComments: (request: ClientCommentRequest) => Promise<readonly ClientComment[]>;
  readonly loadTaskCreationOptions: (
    request: ClientScopeRequest,
  ) => Promise<ClientEntityState<ClientTaskCreationOptions>>;
  readonly createTask: (request: ClientTaskCreateInput) => Promise<ClientTaskCreateOutcome>;
}

// START_CONTRACT: ClientPortalRequestError
/** Typed refusal raised from a rejected transport so React Query can surface an actionable state. */
export class ClientPortalRequestError extends Error {
  readonly code: ClientPortalErrorCode;

  constructor(code: ClientPortalErrorCode, message: string) {
    super(message);
    this.name = "ClientPortalRequestError";
    this.code = code;
  }
}
// END_CONTRACT: ClientPortalRequestError

export function isClientPortalRequestError(value: unknown): value is ClientPortalRequestError {
  return value instanceof ClientPortalRequestError;
}
