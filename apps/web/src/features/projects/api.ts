// START_CONTRACT: Projects API boundary
/**
 * Injected transport for M-068. Components never call fetch; the workspace receives these typed
 * functions as props. Shapes mirror the M-065 HTTP DTOs produced by routes/delivery.ts:
 * ProjectView/RfcView with BigInt versions serialised as strings, the create bodies of
 * createProjectBody/createRfcBody, the status bodies of projectStatusBody/rfcStatusBody, and the
 * If-Match expected version plus idempotency key that every mutation carries.
 */
import type { ProjectStatus, RfcStatus } from "./model";

export type ProjectTeamRole = "manager" | "programmer" | "analyst" | "curator" | "initiator";

export interface ProjectBudgetView {
  readonly agreedHours: string;
  readonly prepaidHours: string;
  readonly controlEnabled: boolean;
}

export interface ProjectFinancialApprovalView {
  readonly approved: boolean;
  readonly approvedAt: string | null;
  readonly finControllerEmployeeId: string | null;
}

export interface ProjectTeamAssignmentView {
  readonly role: ProjectTeamRole;
  readonly employeeId: string;
  readonly source: "project" | "system";
  readonly systemId: string | null;
}

export interface ProjectTeamView {
  readonly projectId: string;
  readonly assignments: readonly ProjectTeamAssignmentView[];
  readonly managerEmployeeId: string | null;
  readonly initiatorClientEmployeeId: string | null;
  readonly executorEmployeeIds: readonly string[];
}

/** HTTP projection of M-020 ProjectView. `version` is the jsonSafe string form of the domain bigint. */
export interface ProjectRecord {
  readonly id: string;
  readonly clientId: string;
  readonly name: string;
  readonly description: string | null;
  readonly status: ProjectStatus;
  readonly statusDate: string;
  readonly posted: boolean;
  readonly requiredDate: string;
  readonly initialRequiredDate: string | null;
  readonly signingDate: string | null;
  readonly nextContactDate: string | null;
  readonly contractId: string | null;
  readonly contactPersonId: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: string;
  readonly isDeleted: boolean;
  readonly deletedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly isInternal?: boolean | undefined;
  readonly organizationId?: string | null | undefined;
  readonly authorEmployeeId?: string | null | undefined;
  readonly responsibleEmployeeId?: string | null | undefined;
  readonly comment?: string | null | undefined;
  readonly sourceDocumentId?: string | null | undefined;
  readonly executorEmployeeIds?: readonly string[] | undefined;
  readonly systemIds?: readonly string[] | undefined;
  readonly budget?: ProjectBudgetView | undefined;
  readonly financialApproval?: ProjectFinancialApprovalView | undefined;
  readonly team?: ProjectTeamView | undefined;
  readonly redactedFields: readonly string[];
}

export interface RfcWorkLineView {
  readonly lineNumber: number;
  readonly shortDescription: string;
}

/** HTTP projection of M-021 RfcView. `version` is the jsonSafe string form of the domain bigint. */
export interface RfcRecord {
  readonly id: string;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly systemId: string;
  readonly name: string;
  readonly description: string;
  readonly status: RfcStatus;
  readonly statusDate: string;
  readonly requiredDate: string | null;
  readonly plannedDate: string | null;
  readonly typeRfc: string | null;
  readonly clientApproved: boolean;
  readonly agreedHours: string;
  readonly workLines: readonly RfcWorkLineView[];
  readonly version: string;
  readonly isDeleted: boolean;
  readonly deletedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly basisDocumentId?: string | null | undefined;
  readonly contractId?: string | null | undefined;
  readonly organizationId?: string | null | undefined;
  readonly responsibleEmployeeId?: string | null | undefined;
  readonly authorId?: string | null | undefined;
  readonly initiatorId?: string | null | undefined;
  readonly executorEmployeeIds?: readonly string[] | undefined;
  readonly prepaidHours?: string | undefined;
  readonly paymentByRfc?: boolean | undefined;
  readonly budgetControlEnabled?: boolean | undefined;
  readonly isInternal?: boolean | undefined;
  readonly useForSite?: boolean | undefined;
  readonly cause?: string | null | undefined;
  readonly comment?: string | null | undefined;
  readonly clientComment?: string | null | undefined;
  readonly descriptionForLuvr?: string | null | undefined;
  readonly descriptionForRelease?: string | null | undefined;
  readonly dependency?: string | null | undefined;
  readonly bitrixTaskNumber?: string | null | undefined;
  readonly bitrixUrl?: string | null | undefined;
  readonly sourceUrl?: string | null | undefined;
  readonly userId?: string | null | undefined;
  readonly initialRequiredDate?: string | null | undefined;
  readonly executionTermDays?: string | null | undefined;
  readonly additionalAgreementNumber?: string | null | undefined;
  readonly additionalAgreementDate?: string | null | undefined;
  readonly billingCloseDate?: string | null | undefined;
  readonly sourceCode?: string | null | undefined;
  readonly sourceUuid?: string | null | undefined;
  readonly redactedFields: readonly string[];
}

/** Mirrors createProjectBody; only permitted fields are ever populated by the form. */
export interface CreateProjectBody {
  readonly clientId: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly status?: ProjectStatus | undefined;
  readonly statusDate?: string | undefined;
  readonly contractId?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly contactPersonId?: string | undefined;
  readonly authorEmployeeId?: string | undefined;
  readonly responsibleEmployeeId?: string | undefined;
  readonly finControllerEmployeeId?: string | undefined;
  readonly initiatorClientEmployeeId?: string | undefined;
  readonly executorEmployeeIds?: readonly string[] | undefined;
  readonly systemIds?: readonly string[] | undefined;
  readonly isInternal?: boolean | undefined;
  readonly approvedByFinControl?: boolean | undefined;
  readonly financialApprovalAt?: string | undefined;
  readonly agreedHours?: string | undefined;
  readonly prepaidHours?: string | undefined;
  readonly budgetControlEnabled?: boolean | undefined;
  readonly requiredDate: string;
  readonly initialRequiredDate?: string | undefined;
  readonly signingDate?: string | undefined;
  readonly nextContactDate?: string | undefined;
  readonly sourceDocumentId?: string | undefined;
  readonly sourceCode?: string | null | undefined;
  readonly sourceUuid?: string | null | undefined;
  readonly comment?: string | undefined;
}

/** Mirrors projectStatusBody. */
export interface ProjectStatusBody {
  readonly status: ProjectStatus;
  readonly statusDate?: string | undefined;
}

/** Mirrors createRfcBody. */
export interface CreateRfcBody {
  readonly clientId: string;
  readonly projectId?: string | undefined;
  readonly basisDocumentId?: string | undefined;
  readonly systemId: string;
  readonly typeRfc?: string | null | undefined;
  readonly name: string;
  readonly description: string;
  readonly status?: RfcStatus | undefined;
  readonly statusDate?: string | undefined;
  readonly requiredDate?: string | undefined;
  readonly plannedDate?: string | undefined;
  readonly initialRequiredDate?: string | undefined;
  readonly responsibleEmployeeId?: string | undefined;
  readonly authorId?: string | undefined;
  readonly initiatorId?: string | undefined;
  readonly executorEmployeeIds?: readonly string[] | undefined;
  readonly contractId?: string | undefined;
  readonly organizationId?: string | undefined;
  readonly comment?: string | undefined;
  readonly clientComment?: string | undefined;
  readonly descriptionForLuvr?: string | undefined;
  readonly descriptionForRelease?: string | undefined;
  readonly paymentByRfc?: boolean | undefined;
  readonly budgetControlEnabled?: boolean | undefined;
  readonly clientApproved?: boolean | undefined;
  readonly isInternal?: boolean | undefined;
  readonly useForSite?: boolean | undefined;
  readonly cause?: string | undefined;
  readonly dependency?: string | undefined;
  readonly bitrixTaskNumber?: string | null | undefined;
}

/** Mirrors rfcStatusBody. */
export interface RfcStatusBody {
  readonly status: RfcStatus;
  readonly statusDate?: string | undefined;
  readonly cause?: string | undefined;
}

/**
 * Every write carries the same two HTTP headers the routes require: the If-Match expected
 * version and an idempotency key. The injected adapter is responsible for sending them.
 */
export interface CreateProjectRequest {
  readonly body: CreateProjectBody;
  readonly idempotencyKey: string;
}

export interface ChangeProjectStatusRequest {
  readonly projectId: string;
  readonly body: ProjectStatusBody;
  readonly expectedVersion: string;
  readonly idempotencyKey: string;
}

export interface CreateRfcRequest {
  readonly body: CreateRfcBody;
  readonly idempotencyKey: string;
}

export interface ChangeRfcStatusRequest {
  readonly rfcId: string;
  readonly body: RfcStatusBody;
  readonly expectedVersion: string;
  readonly idempotencyKey: string;
}

export interface ProjectsApi {
  readonly listProjects: () => Promise<readonly ProjectRecord[]>;
  readonly getProject: (projectId: string) => Promise<ProjectRecord>;
  readonly listRfcs: () => Promise<readonly RfcRecord[]>;
  readonly createProject: (request: CreateProjectRequest) => Promise<ProjectRecord>;
  readonly changeProjectStatus: (request: ChangeProjectStatusRequest) => Promise<ProjectRecord>;
  readonly createRfc: (request: CreateRfcRequest) => Promise<RfcRecord>;
  readonly changeRfcStatus: (request: ChangeRfcStatusRequest) => Promise<RfcRecord>;
}

/** Only the two M-068 contract error codes exist; the reason narrows the refusal. */
export type ProjectsErrorCode = "PROJECTSWORKSPACE_INVALID_INPUT" | "PROJECTSWORKSPACE_POLICY_VIOLATION";

export type ProjectsRefusalReason =
  | "unauthenticated"
  | "invalid-actor"
  | "unknown-permission"
  | "audience-mismatch"
  | "missing-permission"
  | "version-conflict"
  | "forbidden"
  | "not-found"
  | "validation"
  | "unknown-reference"
  | "server";

// START_CONTRACT: ProjectsApiError
/** Typed refusal raised from a non-ok transport outcome so TanStack Query can roll back. */
export class ProjectsApiError extends Error {
  readonly code: ProjectsErrorCode;
  readonly reason: ProjectsRefusalReason;

  constructor(code: ProjectsErrorCode, reason: ProjectsRefusalReason, message?: string) {
    super(message ?? "Запрос к серверу проектов отклонён.");
    this.name = "ProjectsApiError";
    this.code = code;
    this.reason = reason;
  }
}
// END_CONTRACT: ProjectsApiError

export function isProjectsApiError(value: unknown): value is ProjectsApiError {
  return value instanceof ProjectsApiError;
}
// END_CONTRACT: Projects API boundary
