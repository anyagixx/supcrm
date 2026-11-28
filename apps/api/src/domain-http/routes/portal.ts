// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Serve the M-052 client portal contract with server-derived client scope and strictly redacted projections.
// SCOPE: Scoped lists/detail/create-task/comments/options, employer derivation, client employee crosswalk.
// DEPENDS: M-020/M-021/M-022/M-024/M-031 services, M-065 DTO/routing/error contracts and an optional comments/systems seam.
// LINKS: docs/modules/M-052.xml; docs/modules/M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// registerClientPortalRoutes -> scoped project/RFC/problem/LUVr/task lists, detail bundles, options, comments and create-task
// resolvePortalScope -> employer and client employee derived only from the authenticated actor (never the body)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-052 client portal routes with actor-only employer/counterparty derivation.
// - Project every row through the strict client allowlist: no payroll, rates, budgets or internal comments.
// - Log only the required BLOCK_SCOPE_CLIENT marker when scope is derived.
// - Keep comments/systems/crosswalk data behind an optional composition-root seam instead of inventing it.
// END_CHANGE_SUMMARY

import type { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv, ServerLogger } from "../../api/http-types";
import type { DomainHttpActor, DomainHttpContext } from "../contract";
import {
  billingActor,
  problemActor,
  projectsActor,
  rfcActor,
  taskActor,
  type DomainHttpClientSupportPort,
} from "../contract";
import {
  toClientLuvrRow,
  toClientPortalTaskRow,
  toClientProblemRow,
  toClientProjectDetail,
  toClientProjectRow,
  toClientRfcDetail,
  toClientRfcRow,
  type ClientComment,
  type ClientTaskCreationOptions,
} from "../dto";
import { DOMAIN_HTTP_LOG_MARKERS, policyViolation } from "../errors";
import {
  clientCommentQuery,
  clientListQuery,
  clientTaskCreateBody,
} from "../schemas";
import {
  paginate,
  registerRoutes,
  type DomainRouteSpec,
  type DomainRouteInput,
  type InMemoryDomainIdempotencyStore,
} from "../routing";

interface PortalScope {
  readonly employerId: string;
  readonly clientEmployeeId: string | null;
  readonly canCreateTask: boolean;
}

function hasReadPermissions(actor: DomainHttpActor): boolean {
  return actor.permissions.includes("project:read") && actor.permissions.includes("task:read");
}

async function resolvePortalScope(
  context: DomainHttpContext,
  input: DomainRouteInput,
  logger: ServerLogger | undefined,
  requireEmployee: boolean,
): Promise<PortalScope> {
  if (input.actor.kind !== "client") {
    throw policyViolation();
  }
  if (!hasReadPermissions(input.actor)) {
    throw policyViolation();
  }
  const employerId = input.actor.employerId;
  const support = context.clientSupport;
  const clientEmployeeId =
    input.actor.clientEmployeeId ??
    (support === undefined ? null : await support.resolveClientEmployeeId(input.actor));
  if (requireEmployee && clientEmployeeId === null) {
    throw policyViolation();
  }
  try {
    logger?.info(DOMAIN_HTTP_LOG_MARKERS.scopeClient);
  } catch {
    // Marker logging must never change the response.
  }
  return {
    employerId,
    clientEmployeeId,
    canCreateTask:
      input.actor.permissions.includes("task:create") && clientEmployeeId !== null,
  };
}

function paginationOf(input: DomainRouteInput): { page: number; pageSize: number } {
  const query = input.query as { page?: number; pageSize?: number } | undefined;
  return { page: query?.page ?? 1, pageSize: query?.pageSize ?? 20 };
}

function support(context: DomainHttpContext): DomainHttpClientSupportPort | undefined {
  return context.clientSupport;
}

function commentRows(
  context: DomainHttpContext,
  rows: readonly ClientComment[],
  employerId: string,
): readonly ClientComment[] {
  void context;
  return rows
    .filter((row) => row.employerId === employerId)
    .map((row) => ({
      id: row.id,
      employerId,
      authorLabel: row.authorLabel,
      body: row.body,
      createdAt: row.createdAt,
    }));
}

function portalSpecs(
  context: DomainHttpContext,
  logger: ServerLogger | undefined,
): readonly DomainRouteSpec[] {
  return [
    {
      method: "get",
      path: "/api/v1/client/projects",
      tag: "client-portal",
      summary: "List the authenticated client's projects",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const rows = await context.services.projects.projects.listProjects(projectsActor(input.actor));
        return rows
          .filter((project) => project.clientId === portal.employerId)
          .map((project) => toClientProjectRow(project, portal.employerId));
      },
    },
    {
      method: "get",
      path: "/api/v1/client/projects/{projectId}",
      tag: "client-portal",
      summary: "Load one client project with its RFC list",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const project = await context.services.projects.projects.getProject(
          projectsActor(input.actor),
          input.params.projectId ?? "",
        );
        if (project.clientId !== portal.employerId) {
          throw policyViolation();
        }
        const rfcs = await context.services.rfcs.rfcs.listRfcs(rfcActor(input.actor));
        return {
          project: toClientProjectDetail(project, portal.employerId),
          rfcs: rfcs
            .filter(
              (rfc) =>
                rfc.clientId === portal.employerId &&
                rfc.projectId === project.id,
            )
            .map((rfc) => toClientRfcRow(rfc, portal.employerId)),
        };
      },
    },
    {
      method: "get",
      path: "/api/v1/client/rfcs",
      tag: "client-portal",
      summary: "List the authenticated client's RFCs",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const rows = await context.services.rfcs.rfcs.listRfcs(rfcActor(input.actor));
        return rows
          .filter((rfc) => rfc.clientId === portal.employerId)
          .map((rfc) => toClientRfcRow(rfc, portal.employerId));
      },
    },
    {
      method: "get",
      path: "/api/v1/client/rfcs/{rfcId}",
      tag: "client-portal",
      summary: "Load one client RFC with its task list",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const rfc = await context.services.rfcs.rfcs.getRfc(
          rfcActor(input.actor),
          input.params.rfcId ?? "",
        );
        if (rfc.clientId !== portal.employerId) {
          throw policyViolation();
        }
        const tasks = await context.services.tasks.tasks.listTasks(taskActor(input.actor), {});
        return {
          rfc: toClientRfcDetail(rfc, portal.employerId),
          tasks: tasks
            .filter(
              (task) =>
                task.clientId === portal.employerId &&
                task.rfcId === rfc.id,
            )
            .map((task) => toClientPortalTaskRow(task, portal.employerId)),
        };
      },
    },
    {
      method: "get",
      path: "/api/v1/client/problems",
      tag: "client-portal",
      summary: "List the authenticated client's problems",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const rows = await context.services.problems.problems.listProblems(problemActor(input.actor));
        return rows
          .filter((problem) => problem.clientId === portal.employerId)
          .map((problem) => toClientProblemRow(problem, portal.employerId));
      },
    },
    {
      method: "get",
      path: "/api/v1/client/problems/{problemId}",
      tag: "client-portal",
      summary: "Load one client problem",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const problem = await context.services.problems.problems.getProblem(
          problemActor(input.actor),
          input.params.problemId ?? "",
        );
        if (problem.clientId !== portal.employerId) {
          throw policyViolation();
        }
        return toClientProblemRow(problem, portal.employerId);
      },
    },
    {
      method: "get",
      path: "/api/v1/client/luvr",
      tag: "client-portal",
      summary: "List the authenticated client's LUVr documents",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const rows = await context.services.billing.timeSheets.listTimeSheets(billingActor(input.actor), {
          clientId: portal.employerId,
        });
        return rows
          .filter((document) => document.clientId === portal.employerId)
          .map((document) => toClientLuvrRow(document, portal.employerId));
      },
    },
    {
      method: "get",
      path: "/api/v1/client/luvr/{documentId}",
      tag: "client-portal",
      summary: "Load one client LUVr document",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const document = await context.services.billing.timeSheets.getTimeSheet(
          billingActor(input.actor),
          input.params.documentId ?? "",
        );
        if (document.clientId !== portal.employerId) {
          throw policyViolation();
        }
        return toClientLuvrRow(document, portal.employerId);
      },
    },
    {
      method: "get",
      path: "/api/v1/client/tasks",
      tag: "client-portal",
      summary: "List the authenticated client's task journal",
      query: clientListQuery,
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const { page, pageSize } = paginationOf(input);
        const tasks = await context.services.tasks.tasks.listTasks(taskActor(input.actor), {});
        const rows = tasks
          .filter((task) => task.clientId === portal.employerId)
          .map((task) => toClientPortalTaskRow(task, portal.employerId));
        const paged = paginate(rows, page, pageSize);
        return { rows: paged.rows, total: paged.total, page, pageSize };
      },
    },
    {
      method: "get",
      path: "/api/v1/client/tasks/options",
      tag: "client-portal",
      summary: "Read server-issued client task creation defaults",
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, true);
        if (!portal.canCreateTask || portal.clientEmployeeId === null) {
          throw policyViolation();
        }
        const supportPort = support(context);
        const systems = supportPort === undefined ? [] : await supportPort.listSystems(input.actor);
        const options: ClientTaskCreationOptions = {
          employerId: portal.employerId,
          clientEmployeeId: portal.clientEmployeeId,
          authorId: portal.clientEmployeeId,
          initiatorId: portal.clientEmployeeId,
          defaultStatus: "Черновик",
          systems,
        };
        return options;
      },
    },
    {
      method: "get",
      path: "/api/v1/client/comments",
      tag: "client-portal",
      summary: "List client-visible comments for one subject",
      query: clientCommentQuery,
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, false);
        const query = input.query as { subjectType: "project" | "rfc" | "problem" | "task"; id: string };
        const supportPort = support(context);
        if (supportPort === undefined) {
          return [];
        }
        const rows = await supportPort.listComments(input.actor, query.subjectType, query.id);
        return commentRows(context, rows, portal.employerId);
      },
    },
    {
      method: "post",
      path: "/api/v1/client/tasks",
      tag: "client-portal",
      summary: "Create a client task; employer and client employee come from the session only",
      body: clientTaskCreateBody,
      status: 201,
      idempotent: true,
      handler: async (input) => {
        const portal = await resolvePortalScope(context, input, logger, true);
        if (!portal.canCreateTask || portal.clientEmployeeId === null) {
          throw policyViolation();
        }
        const body = input.body as {
          systemId?: string | null;
          projectId?: string | null;
          name: string;
          description: string;
          requiredDate?: string | null;
          sourceLink?: string | null;
        };
        const result = await context.services.tasks.tasks.createTask(taskActor(input.actor), {
          clientId: portal.employerId,
          systemId: body.systemId ?? null,
          projectId: body.projectId ?? null,
          name: body.name,
          description: body.description,
          authorId: portal.clientEmployeeId,
          initiatorId: portal.clientEmployeeId,
          status: "Черновик",
          requiredDate: body.requiredDate ?? null,
          sourceUrl: body.sourceLink ?? null,
          clientTimeMinutes: 0n,
          plannedResponsibleMinutes: 0n,
          plannedExecutorMinutes: 0n,
          actualResponsibleMinutes: 0n,
          actualExecutorMinutes: 0n,
          actualAuthorMinutes: 0n,
        } as never);
        return { ok: true as const, task: toClientPortalTaskRow(result.task, portal.employerId) };
      },
    },
  ];
}

export function registerClientPortalRoutes(
  app: OpenAPIHono<ApiEnv>,
  context: DomainHttpContext,
  options: { readonly store: InMemoryDomainIdempotencyStore; readonly logger?: ServerLogger },
): void {
  registerRoutes(app, portalSpecs(context, options.logger), options);
}
