// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Expose read-only administration routes for users, effective-access explanations and job inspection.
// SCOPE: Thin delegation to the M-054 console with the request-fresh admin actor and the M-065 envelope.
// DEPENDS: M-054 AdminConsoleApi and the M-065 routing/error contracts.
// LINKS: docs/modules/M-054.xml; docs/modules/M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// registerAdminRoutes -> users list, access explanation, job inspection and job run list
// toAdminActor -> M-003 actor -> M-054 internal administrator claim (M-054 still enforces the policy)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add read-only admin routes; all authorization remains in M-054 normalizeAdminActor.
// - Map access/job responses through the JSON-safe exact-value adapter.
// - Keep admin mutation routes out of M-065 (not required by the UI adapters).
// END_CHANGE_SUMMARY

import type { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv, ServerLogger } from "../../api/http-types";
import type { AdminActor } from "../../admin/index";
import type { DomainHttpActor, DomainHttpContext } from "../contract";
import { jsonSafe } from "../dto";
import {
  adminAccessQuery,
  adminJobsQuery,
  adminUsersQuery,
} from "../schemas";
import { registerRoutes, type DomainRouteSpec, type InMemoryDomainIdempotencyStore } from "../routing";

function toAdminActor(actor: DomainHttpActor): AdminActor {
  return {
    id: actor.id,
    kind: actor.kind,
    tenantId: actor.employerId,
    roles: actor.roles as never,
    permissions: actor.permissions as never,
  };
}

function adminSpecs(context: DomainHttpContext): readonly DomainRouteSpec[] {
  return [
    {
      method: "get",
      path: "/api/v1/admin/users",
      tag: "admin",
      summary: "List administration users with bounded filters",
      query: adminUsersQuery,
      handler: async (input) =>
        (
          await context.services.admin.users.listUsers(
            toAdminActor(input.actor),
            input.query as never,
          )
        ).map((user) => jsonSafe(user)),
    },
    {
      method: "get",
      path: "/api/v1/admin/access",
      tag: "admin",
      summary: "Explain effective permissions and row scopes for one user",
      query: adminAccessQuery,
      handler: async (input) => {
        const query = input.query as { userId: string; subjectKind?: string; subjectId?: string };
        const subject =
          query.subjectKind === undefined || query.subjectId === undefined
            ? null
            : {
                kind: query.subjectKind,
                id: query.subjectId,
                tenantId: input.actor.employerId,
              };
        return jsonSafe(
          await context.services.admin.accessReports.explainAccess(
            toAdminActor(input.actor),
            {
              userId: query.userId,
              ...(subject === null ? {} : { subject }),
            } as never,
            { correlationId: input.correlationId, reason: "access-review" },
          ),
        );
      },
    },
    {
      method: "get",
      path: "/api/v1/admin/jobs",
      tag: "admin",
      summary: "Inspect scheduled jobs and their latest runs",
      query: adminJobsQuery,
      handler: async (input) => {
        const inspection = await context.services.admin.jobs.inspectJobs(toAdminActor(input.actor));
        const runs = await context.services.admin.jobs.listJobRuns(
          toAdminActor(input.actor),
          input.query as never,
        );
        return {
          inspection: jsonSafe(inspection),
          runs: runs.map((run) => jsonSafe(run)),
        };
      },
    },
    {
      method: "get",
      path: "/api/v1/admin/jobs/runs",
      tag: "admin",
      summary: "List administration job runs",
      query: adminJobsQuery,
      handler: async (input) =>
        (
          await context.services.admin.jobs.listJobRuns(
            toAdminActor(input.actor),
            input.query as never,
          )
        ).map((run) => jsonSafe(run)),
    },
  ];
}

export function registerAdminRoutes(
  app: OpenAPIHono<ApiEnv>,
  context: DomainHttpContext,
  options: { readonly store: InMemoryDomainIdempotencyStore; readonly logger?: ServerLogger },
): void {
  registerRoutes(app, adminSpecs(context), options);
}
