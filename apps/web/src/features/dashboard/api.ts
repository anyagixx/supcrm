// START_CONTRACT: Workbench API boundary
/**
 * Injected transport for M-050. Components never call fetch; the container receives these
 * typed functions as props and the server owns authorization, row scoping and transition
 * policy. Results use the canonical WORKBENCHUI_* error codes only.
 */
import type {
  ClientTaskRow,
  ExecutorScope,
  KanbanColumnId,
  KpiReading,
  TaskSort,
  TaskStatus,
  WorkbenchErrorCode,
  WorkbenchRole,
  WorkbenchTaskRow,
} from "./model";

export interface TaskListRequest {
  readonly role: WorkbenchRole;
  readonly employeeId: string | null;
  /** "current" scopes to employeeId; "all" asks the server for every permitted executor, never widening tenant scope. */
  readonly executorScope: ExecutorScope;
  readonly statuses: readonly TaskStatus[];
  readonly search: string;
  readonly sort: TaskSort;
  readonly page: number;
  readonly pageSize: number;
}

export interface ClientTaskListRequest {
  readonly page: number;
  readonly pageSize: number;
  readonly sort: TaskSort;
}

export interface TaskPage<TRow> {
  readonly rows: readonly TRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type WorkbenchTaskPage = TaskPage<WorkbenchTaskRow>;
export type ClientTaskPage = TaskPage<ClientTaskRow>;

export interface KpiRequest {
  readonly role: WorkbenchRole;
  readonly employeeId: string | null;
  readonly statuses: readonly TaskStatus[];
  readonly search: string;
}

export interface KanbanTransitionRequest {
  readonly taskId: string;
  readonly columnId: KanbanColumnId;
  readonly fromStatus: TaskStatus;
  readonly toStatus: TaskStatus;
  readonly expectedVersion: string;
}

export type KanbanTransitionOutcome =
  | { readonly ok: true; readonly task: WorkbenchTaskRow }
  | { readonly ok: false; readonly code: WorkbenchErrorCode; readonly message: string };

export interface WorkbenchApi {
  readonly listTasks: (request: TaskListRequest) => Promise<WorkbenchTaskPage>;
  readonly listBoardTasks: (request: TaskListRequest) => Promise<readonly WorkbenchTaskRow[]>;
  readonly listTimelineTasks: (request: TaskListRequest) => Promise<readonly WorkbenchTaskRow[]>;
  readonly loadKpis: (request: KpiRequest) => Promise<readonly KpiReading[]>;
  readonly listClientTasks: (request: ClientTaskListRequest) => Promise<ClientTaskPage>;
  readonly requestTransition: (request: KanbanTransitionRequest) => Promise<KanbanTransitionOutcome>;
}

// START_CONTRACT: WorkbenchTransitionError
/** Typed refusal raised from a non-ok transport outcome so React Query can roll back. */
export class WorkbenchTransitionError extends Error {
  readonly code: WorkbenchErrorCode;

  constructor(code: WorkbenchErrorCode, message: string) {
    super(message);
    this.name = "WorkbenchTransitionError";
    this.code = code;
  }
}
// END_CONTRACT: WorkbenchTransitionError

export function isWorkbenchTransitionError(value: unknown): value is WorkbenchTransitionError {
  return value instanceof WorkbenchTransitionError;
}
