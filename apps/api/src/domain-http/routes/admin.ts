// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Expose administration routes for users, effective-access explanations, job inspection and the
//          M-071 job operations (idempotent rerun and enabled toggle), plus the explicitly unimplemented audit read.
// SCOPE: Thin delegation to the M-054 console with the request-fresh admin actor and the M-065 envelope.
// DEPENDS: M-054 AdminConsoleApi (users/accessReports/jobs) and the M-065 routing/error contracts.
// LINKS: docs/modules/M-054.xml; docs/modules/M-065.xml; docs/modules/M-071.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// registerAdminRoutes -> users list, access explanation, job inspection, job run list, rerun, enabled toggle, audit
// toAdminActor -> M-003 actor -> M-054 internal administrator claim (M-054 still enforces the policy)
// adminAuditQuery/adminJobEnabledBody -> local request schemas for the M-071 operation routes
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Keep the admin reads (users/access/jobs); all authorization remains in M-054 normalizeAdminActor.
// - Map access/job responses through the JSON-safe exact-value adapter.
// - Add the M-071 job operation routes over the M-054 jobs service: POST rerun (idempotent, client key) and
//   POST enabled (enableJob/disableJob), both audited by M-054 and never exposing handler internals.
// - Add GET /api/v1/admin/audit returning a typed DOMAINHTTP_NOT_FOUND envelope: M-054 exposes an append-only
//   AdminAuditSink with no read model, so the client surfaces ADMINWORKSPACE_UNAVAILABLE instead of fake rows.
// END_CHANGE_SUMMARY

import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import type { ApiEnv, ServerLogger } from "../../api/http-types";
import type { AdminActor } from "../../admin/index";
import type { DomainHttpActor, DomainHttpContext } from "../contract";
import { jsonSafe } from "../dto";
import { DomainHttpError } from "../errors";
import {
  adminAccessQuery,
  adminJobsQuery,
  adminUsersQuery,
} from "../schemas";
import { registerRoutes, type DomainRouteSpec, type InMemoryDomainIdempotencyStore } from "../routing";

const adminAuditQuery = z.object({
  action: z.string().max(120).optional(),
  outcome: z.enum(["success", "unchanged", "dry-run", "failure"]).optional(),
  targetKind: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const adminJobEnabledBody = z.object({ enabled: z.boolean() });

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
    {
      method: "post",
      path: "/api/v1/admin/jobs/runs/{runId}/rerun",
      tag: "admin",
      summary: "Rerun one job run idempotently through the M-054 audited service",
      idempotent: true,
      handler: async (input) =>
        jsonSafe(
          await context.services.admin.jobs.rerunJob(
            toAdminActor(input.actor),
            { runId: input.params.runId ?? "" },
            { correlationId: input.correlationId, reason: "admin-rerun" },
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/admin/jobs/{jobId}/enabled",
      tag: "admin",
      summary: "Enable or disable one scheduled job through the M-054 audited service",
      body: adminJobEnabledBody,
      idempotent: true,
      handler: async (input) => {
        const actor = toAdminActor(input.actor);
        const jobId = input.params.jobId ?? "";
        const commandContext = {
          correlationId: input.correlationId,
          reason: "admin-job-toggle",
        };
        const body = input.body as { readonly enabled: boolean };
        return jsonSafe(
          body.enabled
            ? await context.services.admin.jobs.enableJob(actor, jobId, commandContext)
            : await context.services.admin.jobs.disableJob(actor, jobId, commandContext),
        );
      },
    },
    {
      method: "get",
      path: "/api/v1/admin/audit",
      tag: "admin",
      summary: "Audit read model (not exposed by M-054: append-only sink)",
      query: adminAuditQuery,
      handler: async () => {
        // M-054 exposes an append-only AdminAuditSink; there is no read model to query yet.
        throw new DomainHttpError("DOMAINHTTP_NOT_FOUND", {
          message: "The audit read model is not exposed by M-054.",
          field: "audit",
        });
      },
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
