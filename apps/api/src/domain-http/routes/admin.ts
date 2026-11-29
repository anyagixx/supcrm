// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Expose administration routes for users, effective-access explanations, job inspection and the
//          M-071 job operations (idempotent rerun and enabled toggle), plus the M-072 payload-free audit read model.
// SCOPE: Thin delegation to the M-054 console with the request-fresh admin actor and the M-065 envelope; the audit
//        read model validates bounded filters and projects persisted rows, while SQL stays in the composition root.
// DEPENDS: M-054 AdminConsoleApi (users/accessReports/jobs), M-072 AdminAuditQueryPort and the M-065 routing/error contracts.
// LINKS: docs/modules/M-054.xml; docs/modules/M-065.xml; docs/modules/M-071.xml; docs/modules/M-072.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// registerAdminRoutes -> users list, access explanation, job inspection, job run list, rerun, enabled toggle, audit read
// toAdminActor -> M-003 actor -> M-054 internal administrator claim (M-054 still enforces the policy)
// normalizeAdminActor -> canonical M-054 administrator gate reused by the audit read (internal + user:manage)
// registerAuditRead -> documented GET /api/v1/admin/audit spec (bounded query, 200 page, 403/400/500 envelope)
// createAuditReadModel -> bounded, tenant-scoped audit query over the injected port with payload-free projection
// toAdminAuditView -> persisted audit row -> payload-free DTO (no before/after, reason text, secret or hash)
// adminJobEnabledBody -> local request schema for the M-071 enabled toggle
// ADMIN_AUDIT_READ_LOG_MARKERS -> the required V-M-072 BLOCK_QUERY marker
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Keep the admin reads (users/access/jobs); all authorization remains in M-054 normalizeAdminActor.
// - Map access/job responses through the JSON-safe exact-value adapter.
// - Add the M-071 job operation routes over the M-054 jobs service: POST rerun (idempotent, client key) and
//   POST enabled (enableJob/disableJob), both audited by M-054 and never exposing handler internals.
// - M-072: GET /api/v1/admin/audit now reads the persisted platform.audit_entries trail instead of returning the
//   former typed 404. The route reuses the canonical M-054 normalizeAdminActor gate, validates the zod query
//   (action/outcome/target/actor/date/limit/offset), delegates to the composition-injected audit query port and
//   returns {rows,total,limit,offset} in deterministic occurred_at DESC, id DESC order.
// - M-072: every row is projected by toAdminAuditView; before/after payloads, reason text, secrets and hashes are
//   never selected or serialized. Empty tables return an empty page, never fabricated rows.
// END_CHANGE_SUMMARY

import type { OpenAPIHono } from "@hono/zod-openapi";
import { z } from "zod";
import type { ApiEnv, ServerLogger } from "../../api/http-types";
import {
  normalizeAdminActor,
  type AdminActor,
  type AdminConsoleApi,
} from "../../admin/index";
import type { DomainHttpActor, DomainHttpContext } from "../contract";
import {
  ADMIN_AUDIT_READ_LIMIT_MAX,
  ADMIN_AUDIT_READ_OFFSET_MAX,
  ADMIN_AUDIT_READ_OUTCOMES,
  type AdminAuditQueryPort,
  type AdminAuditReadFilter,
  type AdminAuditReadOutcome,
  type AdminAuditReadPage,
  type AdminAuditReadRow,
  type AdminAuditStoredRow,
  jsonSafe,
} from "../dto";
import { DomainHttpError } from "../errors";
import {
  adminAccessQuery,
  adminAuditPage,
  adminAuditQuery,
  adminJobsQuery,
  adminUsersQuery,
} from "../schemas";
import { registerRoutes, type DomainRouteSpec, type InMemoryDomainIdempotencyStore } from "../routing";

/** Required V-M-072 marker: fixed text only, never an id, actor or row content. */
export const ADMIN_AUDIT_READ_LOG_MARKERS = Object.freeze({
  query: "[AdminAuditRead][AuditReadModel][BLOCK_QUERY]",
});

export type AdminAuditReadErrorCode =
  | "ADMINAUDITREAD_INVALID_INPUT"
  | "ADMINAUDITREAD_POLICY_VIOLATION";

/**
 * Typed M-072 input/mapping failure. The M-065 envelope maps the `_INVALID_INPUT` suffix to 400 and
 * `_POLICY_VIOLATION` to 403; stored-row corruption is reported as a bounded invalid-input error.
 */
export class AdminAuditReadError extends Error {
  readonly code: AdminAuditReadErrorCode;
  readonly field: string | undefined;

  constructor(code: AdminAuditReadErrorCode, message: string, field?: string) {
    super(message);
    this.name = "AdminAuditReadError";
    this.code = code;
    this.field = field;
  }
}

export interface AdminAuditReadModel {
  readonly list: (input: {
    readonly tenantId: string;
    readonly filter: AdminAuditReadFilter;
  }) => Promise<AdminAuditReadPage>;
}

/** The M-054 admin service decorated by the composition root with the M-072 read model. */
interface AdminAuditReadableConsole extends AdminConsoleApi {
  readonly auditRead?: AdminAuditReadModel | undefined;
}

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

function auditInputError(field: string, message: string): AdminAuditReadError {
  return new AdminAuditReadError("ADMINAUDITREAD_INVALID_INPUT", message, field);
}

function normalizeAuditText(
  value: unknown,
  field: string,
  maximum: number,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw auditInputError(field, `${field} must be a bounded string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > maximum) {
    throw auditInputError(field, `${field} exceeds its bounded length.`);
  }
  return trimmed;
}

function normalizeAuditDate(value: unknown, field: string): string | undefined {
  const text = normalizeAuditText(value, field, 10);
  if (text === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(text)) {
    throw auditInputError(field, `${field} must be an ISO date (YYYY-MM-DD).`);
  }
  const [year, month, day] = text.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw auditInputError(field, `${field} must be a calendar date.`);
  }
  return text;
}

// START_CONTRACT: normalizeAdminAuditFilter
// INPUTS: A query filter with optional bounded values and required limit/offset.
// OUTPUTS: A frozen filter with trimmed values, validated dates, inclusive from <= to and enforced caps.
// ERRORS: ADMINAUDITREAD_INVALID_INPUT for malformed filters, dates or pagination.
// END_CONTRACT: normalizeAdminAuditFilter
export function normalizeAdminAuditFilter(
  filter: AdminAuditReadFilter,
): AdminAuditReadFilter {
  if (
    !Number.isInteger(filter.limit) ||
    filter.limit < 1 ||
    filter.limit > ADMIN_AUDIT_READ_LIMIT_MAX
  ) {
    throw auditInputError(
      "limit",
      `limit must be an integer from 1 through ${String(ADMIN_AUDIT_READ_LIMIT_MAX)}.`,
    );
  }
  if (
    !Number.isInteger(filter.offset) ||
    filter.offset < 0 ||
    filter.offset > ADMIN_AUDIT_READ_OFFSET_MAX
  ) {
    throw auditInputError(
      "offset",
      `offset must be an integer from 0 through ${String(ADMIN_AUDIT_READ_OFFSET_MAX)}.`,
    );
  }
  const outcome = filter.outcome;
  if (
    outcome !== undefined &&
    !(ADMIN_AUDIT_READ_OUTCOMES as readonly string[]).includes(outcome)
  ) {
    throw auditInputError("outcome", "outcome must be success, failure or denied.");
  }
  const action = normalizeAuditText(filter.action, "action", 120);
  const targetKind = normalizeAuditText(filter.targetKind, "targetKind", 120);
  const targetId = normalizeAuditText(filter.targetId, "targetId", 200);
  const actorId = normalizeAuditText(filter.actorId, "actorId", 200);
  const from = normalizeAuditDate(filter.from, "from");
  const to = normalizeAuditDate(filter.to, "to");
  if (from !== undefined && to !== undefined && from > to) {
    throw auditInputError("to", "from must not be after to.");
  }
  return Object.freeze({
    ...(action === undefined ? {} : { action }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(targetKind === undefined ? {} : { targetKind }),
    ...(targetId === undefined ? {} : { targetId }),
    ...(actorId === undefined ? {} : { actorId }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    limit: filter.limit,
    offset: filter.offset,
  });
}
// END_CONTRACT: normalizeAdminAuditFilter

function storedText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new AdminAuditReadError(
      "ADMINAUDITREAD_INVALID_INPUT",
      `The persisted ${field} is malformed.`,
      field,
    );
  }
  return value;
}

function storedNullableText(value: unknown, field: string): string | null {
  if (value === null || value === undefined) return null;
  return storedText(value, field);
}

function storedTimestamp(value: unknown, field: string): string {
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value.toISOString();
  }
  throw new AdminAuditReadError(
    "ADMINAUDITREAD_INVALID_INPUT",
    `The persisted ${field} is malformed.`,
    field,
  );
}

// START_CONTRACT: toAdminAuditView
// INPUTS: One persisted audit_entries row (snake_case projection).
// OUTPUTS: The payload-free DTO: id, occurredAt, actor id, action, outcome, target kind/id and the reason-presence flag.
// ERRORS: ADMINAUDITREAD_INVALID_INPUT for a row that does not match the persisted contract.
// END_CONTRACT: toAdminAuditView
export function toAdminAuditView(row: AdminAuditStoredRow): AdminAuditReadRow {
  const outcome = row.outcome;
  if (
    typeof outcome !== "string" ||
    !(ADMIN_AUDIT_READ_OUTCOMES as readonly string[]).includes(outcome)
  ) {
    throw new AdminAuditReadError(
      "ADMINAUDITREAD_INVALID_INPUT",
      "The persisted outcome is malformed.",
      "outcome",
    );
  }
  return Object.freeze({
    id: storedText(row.id, "audit.id"),
    occurredAt: storedTimestamp(row.occurred_at, "audit.occurred_at"),
    actorId: storedNullableText(row.actor_id, "audit.actor_id"),
    action: storedText(row.action, "audit.action"),
    outcome: outcome as AdminAuditReadOutcome,
    targetKind: storedText(row.entity_kind, "audit.entity_kind"),
    targetId: storedNullableText(row.target_id, "audit.target_id"),
    reasonPresent: row.reason_present === true,
  });
}
// END_CONTRACT: toAdminAuditView

// START_CONTRACT: createAuditReadModel
// INPUTS: An injected tenant-scoped audit query port (composition root owns SQL/RLS).
// OUTPUTS: A read model that enforces caps/dates, maps rows and returns {rows,total,limit,offset}.
// ERRORS: ADMINAUDITREAD_INVALID_INPUT for malformed filters or persisted rows; port failures propagate unchanged.
// END_CONTRACT: createAuditReadModel
export function createAuditReadModel(port: AdminAuditQueryPort): AdminAuditReadModel {
  if (typeof port !== "object" || port === null || typeof port.list !== "function") {
    throw new TypeError("createAuditReadModel requires an audit query port with list().");
  }
  return Object.freeze({
    list: async (input: {
      readonly tenantId: string;
      readonly filter: AdminAuditReadFilter;
    }) => {
      if (typeof input.tenantId !== "string" || input.tenantId.trim().length === 0) {
        throw auditInputError("tenantId", "A tenant id is required.");
      }
      const filter = normalizeAdminAuditFilter(input.filter);
      const result = await port.list({ tenantId: input.tenantId, filter });
      const total = Number(result.total);
      if (!Number.isInteger(total) || total < 0) {
        throw new AdminAuditReadError(
          "ADMINAUDITREAD_INVALID_INPUT",
          "The persisted audit total is malformed.",
          "total",
        );
      }
      return Object.freeze({
        rows: Object.freeze(result.rows.map((row) => toAdminAuditView(row))),
        total,
        limit: filter.limit,
        offset: filter.offset,
      });
    },
  });
}
// END_CONTRACT: createAuditReadModel

function adminAuditReadOf(admin: AdminConsoleApi): AdminAuditReadModel {
  const candidate = (admin as AdminAuditReadableConsole).auditRead;
  if (
    candidate === undefined ||
    typeof candidate !== "object" ||
    candidate === null ||
    typeof candidate.list !== "function"
  ) {
    throw new DomainHttpError("DOMAINHTTP_INTERNAL", {
      message: "The administration audit reader is not composed.",
    });
  }
  return candidate;
}

function safeLog(logger: ServerLogger | undefined, message: string): void {
  try {
    logger?.info(message);
  } catch {
    // Marker logging must never change the response.
  }
}

// START_CONTRACT: registerAuditRead
// INPUTS: The composed M-065 context and the optional server logger.
// OUTPUTS: The documented GET /api/v1/admin/audit route spec returning {rows,total,limit,offset}.
// ERRORS: Canonical M-054 policy denial (403) before the read; bounded M-072 input errors (400); no composed
//         reader is DOMAINHTTP_INTERNAL rather than fabricated rows.
// END_CONTRACT: registerAuditRead
export function registerAuditRead(
  context: DomainHttpContext,
  logger?: ServerLogger,
): DomainRouteSpec {
  return {
    method: "get",
    path: "/api/v1/admin/audit",
    tag: "admin",
    summary: "Read the filtered, payload-free administration audit trail",
    query: adminAuditQuery,
    response: adminAuditPage,
    handler: async (input) => {
      // Reuse the canonical M-054 gate (internal administrator with user:manage); a denial is a typed
      // ADMINOPERATIONS_POLICY_VIOLATION that the M-065 envelope maps to 403 before any audit read.
      const adminActor = normalizeAdminActor(toAdminActor(input.actor));
      const reader = adminAuditReadOf(context.services.admin);
      const page = await reader.list({
        tenantId: adminActor.tenantId,
        filter: input.query as AdminAuditReadFilter,
      });
      safeLog(logger, `${ADMIN_AUDIT_READ_LOG_MARKERS.query} audit page read completed.`);
      return page;
    },
  };
}
// END_CONTRACT: registerAuditRead

function adminSpecs(context: DomainHttpContext, logger?: ServerLogger): readonly DomainRouteSpec[] {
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
    registerAuditRead(context, logger),
  ];
}

export function registerAdminRoutes(
  app: OpenAPIHono<ApiEnv>,
  context: DomainHttpContext,
  options: { readonly store: InMemoryDomainIdempotencyStore; readonly logger?: ServerLogger },
): void {
  registerRoutes(app, adminSpecs(context, options.logger), options);
}
