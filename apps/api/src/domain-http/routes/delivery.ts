// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Register thin task/project/RFC/problem/release/time/leave/timesheet routes over composed domain services.
// SCOPE: Validation handoff, actor projection, DTO mapping, If-Match/idempotency guards and marker-only logging.
// DEPENDS: M-020/M-021/M-022/M-024/M-025/M-026/M-028/M-031 and the M-065 routing/DTO contracts.
// LINKS: docs/modules/M-065.xml; docs/verification/V-M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// registerDeliveryRoutes -> tasks, board/timeline/KPIs, projects, RFCs, problems, releases, work entries, leave and timesheets
// filterTaskViews/sortTaskViews -> server-owned filter/sort before pagination
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the versioned delivery routes with validated bodies/queries and If-Match on every mutation.
// - Log only the required BLOCK_COMMIT_TRANSITION marker after a successful Kanban transition.
// - Map domain views into UI-shaped task rows while returning exact domain DTOs elsewhere.
// END_CHANGE_SUMMARY

import type { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv, ServerLogger } from "../../api/http-types";
import type { DomainHttpActor, DomainHttpContext } from "../contract";
import {
  billingActor,
  leaveActor,
  problemActor,
  projectsActor,
  releaseActor,
  rfcActor,
  taskActor,
  timeTrackingActor,
} from "../contract";
import {
  jsonSafe,
  taskPage,
  toWorkbenchTaskRow,
  type TaskStatus,
  type WorkbenchTaskRow,
} from "../dto";
import { DOMAIN_HTTP_LOG_MARKERS, invalidInput, policyViolation } from "../errors";
import {
  commaList,
  paginate,
  registerRoutes,
  type DomainRouteSpec,
  type DomainRouteInput,
} from "../routing";
import {
  createLeaveBody,
  createProblemBody,
  createProjectBody,
  createReleaseBody,
  createRfcBody,
  createTaskBody,
  createTimeSheetBody,
  createWorkEntryBody,
  leaveBalanceQuery,
  leaveListQuery,
  leaveRangeQuery,
  problemLinkBody,
  problemStatusBody,
  projectStatusBody,
  releaseAssignBody,
  releaseStatusBody,
  updateReleaseBody,
  rfcStatusBody,
  taskListQuery,
  kpiQuery,
  timeSheetListQuery,
  transitionBody,
  updateProblemBody,
  updateProjectBody,
  updateRfcBody,
  updateTaskBody,
  updateWorkEntryBody,
} from "../schemas";
import type { TaskView } from "@sup/domain/tasks";

function safeLog(logger: ServerLogger | undefined, message: string): void {
  try {
    logger?.info(message);
  } catch {
    // Marker logging must never change the response.
  }
}

function requiredVersion(value: bigint | undefined): bigint {
  if (value === undefined) {
    throw invalidInput("if-match", "A valid If-Match expected version is required.");
  }
  return value;
}

function taskSearchText(task: TaskView): string {
  return `${task.sourceNumber ?? ""} ${task.name} ${task.description}`.toLowerCase();
}

function filterTaskViews(
  tasks: readonly TaskView[],
  query: { readonly statuses?: string | undefined; readonly search?: string | undefined },
): TaskView[] {
  const statuses = commaList(query.statuses);
  const search = (query.search ?? "").trim().toLowerCase();
  return tasks.filter((task) => {
    if (statuses.length > 0 && !statuses.includes(task.status)) return false;
    if (search.length > 0 && !taskSearchText(task).includes(search)) return false;
    return true;
  });
}

function sortTaskViews(
  tasks: readonly TaskView[],
  column: string,
  direction: "asc" | "desc",
): TaskView[] {
  const factor = direction === "asc" ? 1 : -1;
  return [...tasks].sort((left, right) => {
    const leftValue = (left as unknown as Record<string, unknown>)[column];
    const rightValue = (right as unknown as Record<string, unknown>)[column];
    const leftText = leftValue === null || leftValue === undefined ? "" : String(leftValue);
    const rightText = rightValue === null || rightValue === undefined ? "" : String(rightValue);
    return leftText.localeCompare(rightText, "ru") * factor;
  });
}

function taskRow(actor: DomainHttpActor, task: TaskView): WorkbenchTaskRow {
  return toWorkbenchTaskRow(task, {
    canTransition: actor.permissions.includes("task:update"),
  });
}

function taskQueryOf(input: DomainRouteInput): {
  page: number;
  pageSize: number;
  sortColumn: string;
  sortDirection: "asc" | "desc";
  statuses?: string;
  search?: string;
} {
  const query = input.query as {
    page: number;
    pageSize: number;
    sortColumn: string;
    sortDirection: "asc" | "desc";
    statuses?: string;
    search?: string;
  };
  return query;
}

async function taskViews(context: DomainHttpContext, input: DomainRouteInput): Promise<readonly TaskView[]> {
  return context.services.tasks.tasks.listTasks(taskActor(input.actor), {});
}

function taskSpecs(
  context: DomainHttpContext,
  logger: ServerLogger | undefined,
): readonly DomainRouteSpec[] {
  return [
    {
      method: "get",
      path: "/api/v1/tasks",
      tag: "tasks",
      summary: "List permitted task rows with workbench filters and pagination",
      query: taskListQuery,
      handler: async (input) => {
        const query = taskQueryOf(input);
        const filtered = sortTaskViews(
          filterTaskViews(await taskViews(context, input), query),
          query.sortColumn,
          query.sortDirection,
        );
        const page = paginate(filtered, query.page, query.pageSize);
        return taskPage(
          page.rows.map((task) => taskRow(input.actor, task)),
          page.total,
          query.page,
          query.pageSize,
        );
      },
    },
    {
      method: "get",
      path: "/api/v1/tasks/board",
      tag: "tasks",
      summary: "List permitted task rows for the canonical Kanban board",
      query: taskListQuery,
      handler: async (input) => {
        const query = taskQueryOf(input);
        return filterTaskViews(await taskViews(context, input), query)
          .sort((left, right) => left.statusDate.localeCompare(right.statusDate))
          .map((task) => taskRow(input.actor, task));
      },
    },
    {
      method: "get",
      path: "/api/v1/tasks/timeline",
      tag: "tasks",
      summary: "List permitted task rows for the Gantt timeline",
      query: taskListQuery,
      handler: async (input) => {
        const query = taskQueryOf(input);
        return filterTaskViews(await taskViews(context, input), query).map((task) =>
          taskRow(input.actor, task),
        );
      },
    },
    {
      method: "get",
      path: "/api/v1/tasks/kpis",
      tag: "tasks",
      summary: "Read role-scoped KPI readings",
      query: kpiQuery,
      handler: async (input) => {
        const query = input.query as {
          role: string;
          employeeId?: string;
          statuses?: string;
          search?: string;
        };
        if (context.insights !== undefined) {
          return context.insights.loadKpis(input.actor, {
            role: query.role,
            employeeId: query.employeeId ?? null,
            statuses: commaList(query.statuses),
            search: query.search ?? "",
          });
        }
        const tasks = filterTaskViews(await taskViews(context, input), query);
        return [
          { metricId: "manager.kanban.totalTasks", value: String(tasks.length) },
          {
            metricId: "manager.kanban.planHours",
            value: String(
              tasks.reduce(
                (sum, task) =>
                  sum +
                  Number(task.plannedResponsibleMinutes ?? "0") +
                  Number(task.plannedExecutorMinutes ?? "0"),
                0,
              ),
            ),
          },
        ];
      },
    },
    {
      method: "get",
      path: "/api/v1/tasks/{taskId}",
      tag: "tasks",
      summary: "Read one task within the caller scope",
      handler: async (input) => {
        const task = await context.services.tasks.tasks.getTask(
          taskActor(input.actor),
          input.params.taskId ?? "",
        );
        return taskRow(input.actor, task);
      },
    },
    {
      method: "post",
      path: "/api/v1/tasks",
      tag: "tasks",
      summary: "Create a task through the server API path",
      body: createTaskBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.tasks.tasks.createTask(
          taskActor(input.actor),
          input.body as never,
        );
        return jsonSafe(result.task);
      },
    },
    {
      method: "patch",
      path: "/api/v1/tasks/{taskId}",
      tag: "tasks",
      summary: "Update a task with an If-Match version",
      body: updateTaskBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const body = input.body as Record<string, unknown>;
        const result = await context.services.tasks.tasks.updateTask(
          taskActor(input.actor),
          {
            ...(body as Record<string, unknown>),
            taskId: input.params.taskId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.task);
      },
    },
    {
      method: "post",
      path: "/api/v1/tasks/{taskId}/transition",
      tag: "tasks",
      summary: "Commit a Kanban transition with an If-Match version",
      body: transitionBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const body = input.body as {
          status?: TaskStatus;
          toStatus?: TaskStatus;
          cancellationReason?: string | null;
        };
        const status = body.status ?? body.toStatus;
        if (status === undefined) {
          throw invalidInput("status", "A target task status is required.");
        }
        const result = await context.services.tasks.tasks.changeStatus(
          taskActor(input.actor),
          {
            taskId: input.params.taskId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
            status,
            ...(body.cancellationReason === undefined
              ? {}
              : { cancellationReason: body.cancellationReason }),
          } as never,
        );
        safeLog(logger, DOMAIN_HTTP_LOG_MARKERS.commitTransition);
        return {
          ok: true as const,
          task: toWorkbenchTaskRow(result.task, {
            canTransition: input.actor.permissions.includes("task:update"),
          }),
        };
      },
    },
    {
      method: "get",
      path: "/api/v1/projects",
      tag: "projects",
      summary: "List projects within the caller scope",
      handler: async (input) =>
        (await context.services.projects.projects.listProjects(projectsActor(input.actor), {})).map(
          (project) => jsonSafe(project),
        ),
    },
    {
      method: "get",
      path: "/api/v1/projects/{projectId}",
      tag: "projects",
      summary: "Read one project within the caller scope",
      handler: async (input) =>
        jsonSafe(
          await context.services.projects.projects.getProject(
            projectsActor(input.actor),
            input.params.projectId ?? "",
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/projects",
      tag: "projects",
      summary: "Create a project",
      body: createProjectBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.projects.projects.createProject(
          projectsActor(input.actor),
          input.body as never,
        );
        return jsonSafe(result.project);
      },
    },
    {
      method: "patch",
      path: "/api/v1/projects/{projectId}",
      tag: "projects",
      summary: "Update a project with an If-Match version",
      body: updateProjectBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.projects.projects.updateProject(
          projectsActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            projectId: input.params.projectId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.project);
      },
    },
    {
      method: "post",
      path: "/api/v1/projects/{projectId}/status",
      tag: "projects",
      summary: "Change a project status with an If-Match version",
      body: projectStatusBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.projects.projects.changeStatus(
          projectsActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            projectId: input.params.projectId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.project);
      },
    },
    {
      method: "post",
      path: "/api/v1/projects/{projectId}/close",
      tag: "projects",
      summary: "Close a project with an If-Match version",
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.projects.projects.closeProject(
          projectsActor(input.actor),
          {
            projectId: input.params.projectId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          },
        );
        return jsonSafe(result.project);
      },
    },
    {
      method: "post",
      path: "/api/v1/projects/{projectId}/reopen",
      tag: "projects",
      summary: "Reopen a closed project with an If-Match version",
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.projects.projects.reopenProject(
          projectsActor(input.actor),
          {
            projectId: input.params.projectId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          },
        );
        return jsonSafe(result.project);
      },
    },
    {
      method: "get",
      path: "/api/v1/rfcs",
      tag: "rfcs",
      summary: "List RFCs within the caller scope",
      handler: async (input) =>
        (await context.services.rfcs.rfcs.listRfcs(rfcActor(input.actor), {})).map((rfc) =>
          jsonSafe(rfc),
        ),
    },
    {
      method: "get",
      path: "/api/v1/rfcs/{rfcId}",
      tag: "rfcs",
      summary: "Read one RFC within the caller scope",
      handler: async (input) =>
        jsonSafe(
          await context.services.rfcs.rfcs.getRfc(
            rfcActor(input.actor),
            input.params.rfcId ?? "",
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/rfcs",
      tag: "rfcs",
      summary: "Create an RFC",
      body: createRfcBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.rfcs.rfcs.createRfc(
          rfcActor(input.actor),
          input.body as never,
        );
        return jsonSafe(result.rfc);
      },
    },
    {
      method: "patch",
      path: "/api/v1/rfcs/{rfcId}",
      tag: "rfcs",
      summary: "Update an RFC with an If-Match version",
      body: updateRfcBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.rfcs.rfcs.updateRfc(
          rfcActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            rfcId: input.params.rfcId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.rfc);
      },
    },
    {
      method: "post",
      path: "/api/v1/rfcs/{rfcId}/status",
      tag: "rfcs",
      summary: "Change an RFC status with an If-Match version",
      body: rfcStatusBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.rfcs.rfcs.changeStatus(
          rfcActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            rfcId: input.params.rfcId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.rfc);
      },
    },
    {
      method: "get",
      path: "/api/v1/problems",
      tag: "problems",
      summary: "List problems within the caller scope",
      handler: async (input) =>
        (await context.services.problems.problems.listProblems(problemActor(input.actor), {})).map(
          (problem) => jsonSafe(problem),
        ),
    },
    {
      method: "get",
      path: "/api/v1/problems/{problemId}",
      tag: "problems",
      summary: "Read one problem within the caller scope",
      handler: async (input) =>
        jsonSafe(
          await context.services.problems.problems.getProblem(
            problemActor(input.actor),
            input.params.problemId ?? "",
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/problems",
      tag: "problems",
      summary: "Create a problem",
      body: createProblemBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.problems.problems.createProblem(
          problemActor(input.actor),
          input.body as never,
        );
        return jsonSafe(result.problem);
      },
    },
    {
      method: "patch",
      path: "/api/v1/problems/{problemId}",
      tag: "problems",
      summary: "Update a problem with an If-Match version",
      body: updateProblemBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.problems.problems.updateProblem(
          problemActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            problemId: input.params.problemId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.problem);
      },
    },
    {
      method: "post",
      path: "/api/v1/problems/{problemId}/status",
      tag: "problems",
      summary: "Change a problem status with an If-Match version",
      body: problemStatusBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.problems.problems.changeStatus(
          problemActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            problemId: input.params.problemId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.problem);
      },
    },
    {
      method: "post",
      path: "/api/v1/problems/{problemId}/links",
      tag: "problems",
      summary: "Replace one source/solution link with an If-Match version",
      body: problemLinkBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const body = input.body as { linkKind: "source" | "solution" };
        const command = {
          ...(input.body as Record<string, unknown>),
          problemId: input.params.problemId ?? "",
          expectedVersion: requiredVersion(input.expectedVersion),
        };
        const result =
          body.linkKind === "source"
            ? await context.services.problems.links.linkSource(problemActor(input.actor), command as never)
            : await context.services.problems.links.linkSolution(problemActor(input.actor), command as never);
        return jsonSafe(result.problem);
      },
    },
    {
      method: "get",
      path: "/api/v1/releases",
      tag: "releases",
      summary: "List releases within the caller scope",
      handler: async (input) =>
        (await context.services.releases.releases.list(releaseActor(input.actor), {})).map(
          (release) => jsonSafe(release),
        ),
    },
    {
      method: "get",
      path: "/api/v1/releases/{releaseId}",
      tag: "releases",
      summary: "Read one release within the caller scope",
      handler: async (input) =>
        jsonSafe(
          await context.services.releases.releases.get(
            releaseActor(input.actor),
            input.params.releaseId ?? "",
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/releases",
      tag: "releases",
      summary: "Create a release",
      body: createReleaseBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.releases.releases.create(
          releaseActor(input.actor),
          input.body as never,
        );
        return jsonSafe(result.release);
      },
    },
    {
      method: "patch",
      path: "/api/v1/releases/{releaseId}",
      tag: "releases",
      summary: "Update a release with an If-Match version",
      body: updateReleaseBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.releases.releases.update(
          releaseActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            releaseId: input.params.releaseId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.release);
      },
    },
    {
      method: "post",
      path: "/api/v1/releases/{releaseId}/status",
      tag: "releases",
      summary: "Change a release status with an If-Match version",
      body: releaseStatusBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.releases.releases.changeStatus(
          releaseActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            releaseId: input.params.releaseId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.release);
      },
    },
    {
      method: "post",
      path: "/api/v1/releases/{releaseId}/assign",
      tag: "releases",
      summary: "Assign a task or RFC to a release",
      body: releaseAssignBody,
      idempotent: true,
      handler: async (input) => {
        const body = input.body as { basisKind: "task" | "rfc"; basisId: string; releaseId: string };
        const result =
          body.basisKind === "task"
            ? await context.services.releases.assignments.assignTask(releaseActor(input.actor), {
                taskId: body.basisId,
                releaseId: body.releaseId,
              })
            : await context.services.releases.assignments.assignRfc(releaseActor(input.actor), {
                rfcId: body.basisId,
                releaseId: body.releaseId,
              });
        return jsonSafe(result);
      },
    },
    {
      method: "get",
      path: "/api/v1/work-entries",
      tag: "time",
      summary: "List work entries within the caller scope",
      handler: async (input) => {
        const query = input.query as {
          employeeId?: string;
          taskId?: string;
          clientId?: string;
          periodStart?: string;
          periodEnd?: string;
        };
        return (
          await context.services.timeTracking.workEntries.list(timeTrackingActor(input.actor), query as never)
        ).map((entry) => jsonSafe(entry));
      },
    },
    {
      method: "post",
      path: "/api/v1/work-entries",
      tag: "time",
      summary: "Create a work entry",
      body: createWorkEntryBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.timeTracking.workEntries.create(
          timeTrackingActor(input.actor),
          input.body as never,
        );
        return jsonSafe(result.workEntry);
      },
    },
    {
      method: "patch",
      path: "/api/v1/work-entries/{workEntryId}",
      tag: "time",
      summary: "Update a work entry with an If-Match version",
      body: updateWorkEntryBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.timeTracking.workEntries.update(
          timeTrackingActor(input.actor),
          {
            ...(input.body as Record<string, unknown>),
            workEntryId: input.params.workEntryId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          } as never,
        );
        return jsonSafe(result.workEntry);
      },
    },
    {
      method: "delete",
      path: "/api/v1/work-entries/{workEntryId}",
      tag: "time",
      summary: "Soft-delete a work entry with an If-Match version",
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.timeTracking.workEntries.softDelete(
          timeTrackingActor(input.actor),
          {
            workEntryId: input.params.workEntryId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          },
        );
        return jsonSafe(result.workEntry);
      },
    },
    {
      method: "get",
      path: "/api/v1/leave/requests",
      tag: "leave",
      summary: "List leave requests within the caller scope",
      query: leaveListQuery,
      handler: async (input) =>
        (await context.services.leave.requests.list(leaveActor(input.actor), input.query as never)).map(
          (request) => jsonSafe(request),
        ),
    },
    {
      method: "post",
      path: "/api/v1/leave/requests",
      tag: "leave",
      summary: "Create a leave request",
      body: createLeaveBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.leave.requests.create(
          leaveActor(input.actor),
          input.body as never,
        );
        return jsonSafe(result.request);
      },
    },
    {
      method: "post",
      path: "/api/v1/leave/requests/{requestId}/approve",
      tag: "leave",
      summary: "Approve a leave request with an If-Match version",
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.leave.requests.approve(leaveActor(input.actor), {
          requestId: input.params.requestId ?? "",
          expectedVersion: requiredVersion(input.expectedVersion),
        });
        return jsonSafe(result.request);
      },
    },
    {
      method: "post",
      path: "/api/v1/leave/requests/{requestId}/reject",
      tag: "leave",
      summary: "Reject a leave request with an If-Match version",
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.leave.requests.reject(leaveActor(input.actor), {
          requestId: input.params.requestId ?? "",
          expectedVersion: requiredVersion(input.expectedVersion),
        });
        return jsonSafe(result.request);
      },
    },
    {
      method: "post",
      path: "/api/v1/leave/requests/{requestId}/revoke",
      tag: "leave",
      summary: "Revoke an approved leave request with an If-Match version",
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.leave.requests.revoke(leaveActor(input.actor), {
          requestId: input.params.requestId ?? "",
          expectedVersion: requiredVersion(input.expectedVersion),
        });
        return jsonSafe(result.request);
      },
    },
    {
      method: "get",
      path: "/api/v1/leave/balance",
      tag: "leave",
      summary: "Read the caller's leave balance",
      query: leaveBalanceQuery,
      handler: async (input) =>
        jsonSafe(
          await context.services.leave.balances.calculate(
            leaveActor(input.actor),
            input.query as never,
          ),
        ),
    },
    {
      method: "get",
      path: "/api/v1/leave/sheet",
      tag: "leave",
      summary: "Read the vacation sheet for a date range",
      query: leaveRangeQuery,
      handler: async (input) =>
        jsonSafe(
          await context.services.leave.sheets.sheet(leaveActor(input.actor), input.query as never),
        ),
    },
    {
      method: "get",
      path: "/api/v1/timesheets",
      tag: "timesheets",
      summary: "List LUVr documents within the caller scope",
      query: timeSheetListQuery,
      handler: async (input) =>
        (
          await context.services.billing.timeSheets.listTimeSheets(
            billingActor(input.actor),
            input.query as never,
          )
        ).map((document) => jsonSafe(document)),
    },
    {
      method: "get",
      path: "/api/v1/timesheets/{documentId}",
      tag: "timesheets",
      summary: "Read one LUVr document within the caller scope",
      handler: async (input) =>
        jsonSafe(
          await context.services.billing.timeSheets.getTimeSheet(
            billingActor(input.actor),
            input.params.documentId ?? "",
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/timesheets",
      tag: "timesheets",
      summary: "Create a LUVr document",
      body: createTimeSheetBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        // The author/responsible default to the caller's employee crosswalk, never to the identity user id:
        // the ledger-side foreign keys reference employees.
        const body = { ...(input.body as Record<string, unknown>) };
        const employeeId = input.actor.employeeId;
        if (employeeId !== null && employeeId !== undefined) {
          if (body["authorId"] === undefined || body["authorId"] === null) body["authorId"] = employeeId;
          if (body["responsibleId"] === undefined || body["responsibleId"] === null) {
            body["responsibleId"] = employeeId;
          }
        }
        return jsonSafe(
          await context.services.billing.timeSheets.createTimeSheet(
            billingActor(input.actor),
            body as never,
          ),
        );
      },
    },
    {
      method: "post",
      path: "/api/v1/timesheets/{documentId}/post",
      tag: "timesheets",
      summary: "Post a LUVr document with an If-Match version",
      versioned: true,
      idempotent: true,
      handler: async (input) =>
        jsonSafe(
          await context.services.billing.posting.post(billingActor(input.actor), {
            documentId: input.params.documentId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          }),
        ),
    },
    {
      method: "post",
      path: "/api/v1/timesheets/{documentId}/unpost",
      tag: "timesheets",
      summary: "Unpost a LUVr document with an If-Match version",
      versioned: true,
      idempotent: true,
      handler: async (input) =>
        jsonSafe(
          await context.services.billing.posting.unpost(billingActor(input.actor), {
            documentId: input.params.documentId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          }),
        ),
    },
    {
      method: "post",
      path: "/api/v1/timesheets/{documentId}/mark-paid",
      tag: "timesheets",
      summary: "Mark a LUVr document paid and close linked RFCs",
      versioned: true,
      idempotent: true,
      handler: async (input) =>
        jsonSafe(
          await context.services.billing.timeSheets.markPaid(billingActor(input.actor), {
            documentId: input.params.documentId ?? "",
            expectedVersion: requiredVersion(input.expectedVersion),
          }),
        ),
    },
  ];
}

export function registerDeliveryRoutes(
  app: OpenAPIHono<ApiEnv>,
  context: DomainHttpContext,
  options: {
    readonly store: import("../routing").InMemoryDomainIdempotencyStore;
    readonly logger?: ServerLogger;
  },
): void {
  registerRoutes(app, taskSpecs(context, options.logger), options);
}

export function requireActorPermission(actor: DomainHttpActor, permission: string): void {
  if (!actor.permissions.includes(permission as never)) {
    throw policyViolation();
  }
}
