// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define the injected typed ServiceDeskApi, its M-024 problem DTOs, request/outcome shapes and the
//          transport-bound adapter that mirrors the M-065 /api/v1/problems routes.
// SCOPE: Types plus one pure adapter over an injected transport; no fetch, no React and no server import.
// DEPENDS: M-024 canonical problem statuses/link kinds; M-065 route shapes (list, get, create, status, links)
//          including If-Match expectedVersion and Idempotency-Key headers.
// LINKS: docs/modules/M-069.xml; docs/verification/V-M-069.xml; apps/web/src/features/support-desk/index.test.tsx.
// INVARIANTS: Components receive this interface as a prop and never build URLs; expectedVersion travels as the
//             If-Match value; every mutation carries an Idempotency-Key; transport failures become the two
//             canonical SERVICEDESKWORKSPACE_* codes without leaking server detail.
// END_MODULE_CONTRACT

import {
  SERVICE_DESK_ERROR_CODES,
  type ProblemLinkKind,
  type ProblemLinkObjectKind,
  type ProblemStatus,
  type ServiceDeskErrorCode,
} from "./model";

// ---------------------------------------------------------------------------
// M-024 ProblemView projection
// ---------------------------------------------------------------------------

export interface ProblemLinkView {
  readonly objectKind: ProblemLinkObjectKind;
  readonly objectId: string;
  readonly linkedAt: string;
  readonly linkedBy: string;
}

export interface ServiceDeskProblem {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly description: string;
  readonly solutionDescription: string;
  readonly comment: string;
  readonly status: ProblemStatus;
  readonly classId: string;
  readonly systemId: string;
  readonly ownerEmployeeId: string;
  readonly ownerOrganizationId: string | null;
  readonly createdAt: string;
  readonly redactedFields: readonly string[];
  readonly clientId?: string | undefined;
  readonly source?: ProblemLinkView | undefined;
  readonly solution?: ProblemLinkView | undefined;
  readonly version?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly isDeleted?: boolean | undefined;
}

// ---------------------------------------------------------------------------
// Commands and outcomes
// ---------------------------------------------------------------------------

export interface CreateProblemRequest {
  readonly number: string;
  readonly name: string;
  readonly description: string;
  readonly solutionDescription: string;
  readonly comment: string;
  readonly systemId: string;
  readonly ownerEmployeeId: string;
  readonly clientId: string;
  readonly classId: string;
  readonly status: ProblemStatus;
  readonly idempotencyKey: string;
}

export interface ChangeProblemStatusRequest {
  readonly problemId: string;
  readonly status: ProblemStatus;
  /** Serialized problem version sent as If-Match. */
  readonly expectedVersion: string;
  readonly idempotencyKey: string;
}

export interface LinkProblemRequest {
  readonly problemId: string;
  readonly objectKind: ProblemLinkObjectKind;
  readonly objectId: string;
  readonly expectedVersion: string;
  readonly idempotencyKey: string;
}

export interface ServiceDeskWriteSuccess {
  readonly ok: true;
  readonly problem: ServiceDeskProblem;
}

export interface ServiceDeskWriteFailure {
  readonly ok: false;
  readonly code: ServiceDeskErrorCode;
  readonly message: string;
}

export type ServiceDeskWriteOutcome = ServiceDeskWriteSuccess | ServiceDeskWriteFailure;

export interface ServiceDeskApi {
  readonly listProblems: () => Promise<readonly ServiceDeskProblem[]>;
  readonly getProblem: (problemId: string) => Promise<ServiceDeskProblem>;
  readonly createProblem: (request: CreateProblemRequest) => Promise<ServiceDeskWriteOutcome>;
  readonly changeProblemStatus: (
    request: ChangeProblemStatusRequest,
  ) => Promise<ServiceDeskWriteOutcome>;
  readonly linkSource: (request: LinkProblemRequest) => Promise<ServiceDeskWriteOutcome>;
  readonly linkSolution: (request: LinkProblemRequest) => Promise<ServiceDeskWriteOutcome>;
}

/** Typed refusal raised from a non-ok outcome so TanStack Query rolls the optimistic change back. */
export class ServiceDeskRequestError extends Error {
  readonly code: ServiceDeskErrorCode;

  constructor(code: ServiceDeskErrorCode, message: string) {
    super(message);
    this.name = "ServiceDeskRequestError";
    this.code = code;
  }
}

export function isServiceDeskRequestError(value: unknown): value is ServiceDeskRequestError {
  return value instanceof ServiceDeskRequestError;
}

// ---------------------------------------------------------------------------
// Transport seam (the runtime binds M-065; this module never calls fetch)
// ---------------------------------------------------------------------------

export interface ServiceDeskTransportRequest {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface ServiceDeskTransport {
  readonly request: <T = unknown>(request: ServiceDeskTransportRequest) => Promise<T>;
}

function isBlank(value: string | null | undefined): boolean {
  return typeof value !== "string" || value.trim().length === 0;
}

function invalid(message: string): ServiceDeskWriteFailure {
  return { ok: false, code: SERVICE_DESK_ERROR_CODES.invalidInput, message };
}

function classifyTransportFailure(error: unknown): ServiceDeskWriteFailure {
  const candidate = error as { readonly code?: unknown; readonly status?: unknown } | null;
  const code = typeof candidate?.code === "string" ? candidate.code : "";
  if (
    code === "DOMAINHTTP_INVALID_INPUT" ||
    code === "DOMAINHTTP_VERSION_CONFLICT" ||
    code === "PROBLEMMANAGEMENT_INVALID_TRANSITION"
  ) {
    return invalid("Запрос отклонён: проверьте поля и актуальность версии.");
  }
  return {
    ok: false,
    code: SERVICE_DESK_ERROR_CODES.policyViolation,
    message: "Сервер отклонил действие.",
  };
}

function problemPath(problemId: string): string {
  return `/api/v1/problems/${encodeURIComponent(problemId)}`;
}

function commandHeaders(expectedVersion: string, idempotencyKey: string): Record<string, string> {
  return { "If-Match": expectedVersion, "Idempotency-Key": idempotencyKey };
}

// START_CONTRACT: createServiceDeskApi
// INPUTS: An injected transport (the runtime supplies the session-aware M-065 transport).
// OUTPUTS: The exact ServiceDeskApi bound to /api/v1/problems with If-Match and Idempotency-Key on writes.
// ERRORS: Local blank fields return SERVICEDESKWORKSPACE_INVALID_INPUT without a transport call; transport
//         failures become a typed outcome carrying only a safe message.
// END_CONTRACT: createServiceDeskApi
export function createServiceDeskApi(transport: ServiceDeskTransport): ServiceDeskApi {
  async function commit(
    request: ServiceDeskTransportRequest,
  ): Promise<ServiceDeskWriteOutcome> {
    try {
      const problem = await transport.request<ServiceDeskProblem>(request);
      return { ok: true, problem };
    } catch (error) {
      return classifyTransportFailure(error);
    }
  }

  return {
    listProblems: () => transport.request<readonly ServiceDeskProblem[]>({
      method: "GET",
      path: "/api/v1/problems",
    }),
    getProblem: (problemId) => transport.request<ServiceDeskProblem>({
      method: "GET",
      path: problemPath(problemId),
    }),
    createProblem: async (request) => {
      if (
        isBlank(request.number) ||
        isBlank(request.name) ||
        isBlank(request.systemId) ||
        isBlank(request.ownerEmployeeId) ||
        isBlank(request.clientId) ||
        isBlank(request.classId) ||
        isBlank(request.idempotencyKey)
      ) {
        return invalid("Заполните обязательные поля проблемы.");
      }
      return commit({
        method: "POST",
        path: "/api/v1/problems",
        body: {
          number: request.number,
          name: request.name,
          description: request.description,
          solutionDescription: request.solutionDescription,
          comment: request.comment,
          systemId: request.systemId,
          ownerEmployeeId: request.ownerEmployeeId,
          clientId: request.clientId,
          classId: request.classId,
          status: request.status,
        },
        headers: { "Idempotency-Key": request.idempotencyKey },
      });
    },
    changeProblemStatus: async (request) => {
      if (isBlank(request.problemId) || isBlank(request.expectedVersion)) {
        return invalid("Не удалось определить версию проблемы. Обновите данные.");
      }
      if (isBlank(request.idempotencyKey)) return invalid("Не удалось подготовить запрос.");
      return commit({
        method: "POST",
        path: `${problemPath(request.problemId)}/status`,
        body: { status: request.status },
        headers: commandHeaders(request.expectedVersion, request.idempotencyKey),
      });
    },
    linkSource: async (request) => commitLink(transport, "source", request),
    linkSolution: async (request) => commitLink(transport, "solution", request),
  };
}

function commitLink(
  transport: ServiceDeskTransport,
  linkKind: ProblemLinkKind,
  request: LinkProblemRequest,
): Promise<ServiceDeskWriteOutcome> {
  if (
    isBlank(request.problemId) ||
    isBlank(request.expectedVersion) ||
    isBlank(request.objectId) ||
    isBlank(request.idempotencyKey)
  ) {
    return Promise.resolve(invalid("Заполните связь и обновите версию проблемы."));
  }
  return (async () => {
    try {
      const problem = await transport.request<ServiceDeskProblem>({
        method: "POST",
        path: `${problemPath(request.problemId)}/links`,
        body: {
          linkKind,
          objectKind: request.objectKind,
          objectId: request.objectId,
        },
        headers: commandHeaders(request.expectedVersion, request.idempotencyKey),
      });
      return { ok: true, problem };
    } catch (error) {
      return classifyTransportFailure(error);
    }
  })();
}
