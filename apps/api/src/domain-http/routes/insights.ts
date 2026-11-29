// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Expose finance views, the exact M-030 ledger reconciliation, payroll-gated reads and reporting catalog/query/export routes.
// SCOPE: Thin delegation to M-033/M-053 (+ M-028 payroll projection), JSON-safe Decimal mapping and permission gates.
// DEPENDS: M-028/M-033/M-053 services and the M-065 routing/DTO/error contracts.
// LINKS: docs/modules/M-033.xml; docs/modules/M-053.xml; docs/modules/M-065.xml; docs/modules/M-073.xml; docs/modules/M-074.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// registerInsightRoutes -> finance revenue/cost/margin/credit/payment/reconcile, payroll reads and report catalog/query/export
// registerReconcileRoute spec -> exact-decimal reconciliation gated by payroll:read with a 409 mismatch diagnostic
// requirePayrollRead -> explicit payroll:read gate in addition to the domain service check
// decorateDirectoryView/decorateReportResult -> additive M-074 employee/client/project names; totals untouched
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add finance view routes over the M-033 read-only queries with JSON-safe exact decimals.
// - Add payroll:read-only reads backed by the M-028 payroll projection and M-033 cost view.
// - Add the M-053 report catalog, execute and export descriptor routes.
// - Add POST /api/v1/finance/reconcile over the M-033 ledger reconciliation, gated by payroll:read.
// - Return the stable exact-decimal reconciliation DTO; map a typed mismatch to a 409 envelope carrying
//   only the view/ledger totals, difference and zero tolerance the actor may already read.
// - M-074: resolve optional directory names for finance cost/revenue/client-credit, payroll cost and report
//   rows; absent ports or rows yield null and totals/ordering stay exactly as the services returned them.
// END_CHANGE_SUMMARY

import type { OpenAPIHono } from "@hono/zod-openapi";
import { isFinanceViewsError } from "@sup/domain/finance-views";
import type { ApiEnv, ServerLogger } from "../../api/http-types";
import { financeActor, leaveActor, reportingActor, type DomainHttpActor, type DomainHttpContext } from "../contract";
import {
  createDirectoryNameResolver,
  jsonSafe,
  toReconciliationMismatch,
  toReconciliationView,
  withDirectoryNames,
  withReportDirectoryNames,
  type DirectoryNameFieldMapping,
  type DirectoryNameResolver,
  type DirectoryReportRow,
} from "../dto";
import { DomainHttpError, policyViolation } from "../errors";
import { leaveRangeQuery } from "../schemas";
import {
  financeClientCreditBody,
  financeCostBody,
  financePaymentStatusBody,
  financeReconcileBody,
  financeRevenueBody,
  reportQueryBody,
} from "../schemas";
import { registerRoutes, type DomainRouteSpec } from "../routing";
import type { InMemoryDomainIdempotencyStore } from "../routing";

/** V-M-073 canonical marker: fixed text only, never amounts, identities or dates. */
const RECONCILE_LOG_MARKER = "[FinanceReconciliation][ReconcileRoute][BLOCK_RECONCILE]";

const COST_DIRECTORY_FIELDS: readonly DirectoryNameFieldMapping[] = Object.freeze([
  Object.freeze({ idField: "employeeId", nameField: "employeeName", kind: "employee" as const }),
  Object.freeze({ idField: "projectId", nameField: "projectName", kind: "project" as const }),
]);

const REVENUE_DIRECTORY_FIELDS: readonly DirectoryNameFieldMapping[] = Object.freeze([
  Object.freeze({ idField: "clientId", nameField: "clientName", kind: "client" as const }),
  Object.freeze({ idField: "projectId", nameField: "projectName", kind: "project" as const }),
]);

const CLIENT_CREDIT_DIRECTORY_FIELDS: readonly DirectoryNameFieldMapping[] = Object.freeze([
  Object.freeze({ idField: "clientId", nameField: "clientName", kind: "client" as const }),
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One resolver per request: memoization is therefore bounded by the ids of this response. */
function requestDirectoryResolver(
  context: DomainHttpContext,
  logger: ServerLogger | undefined,
): DirectoryNameResolver {
  return createDirectoryNameResolver({
    ...(context.directories === undefined ? {} : { directories: context.directories }),
    ...(logger === undefined ? {} : { logger }),
  });
}

async function decorateDirectoryView(
  view: unknown,
  rowsField: "groups" | "rows",
  mappings: readonly DirectoryNameFieldMapping[],
  context: DomainHttpContext,
  logger: ServerLogger | undefined,
): Promise<unknown> {
  if (!isRecord(view)) return view;
  const rows = view[rowsField];
  if (!Array.isArray(rows)) return view;
  const resolver = requestDirectoryResolver(context, logger);
  const decorated = await withDirectoryNames(
    rows as readonly Record<string, unknown>[],
    mappings,
    resolver,
  );
  return { ...view, [rowsField]: decorated };
}

async function decorateReportResult(
  result: unknown,
  context: DomainHttpContext,
  logger: ServerLogger | undefined,
): Promise<unknown> {
  if (!isRecord(result)) return result;
  const rows = result["rows"];
  const columns = result["columns"];
  if (!Array.isArray(rows) || !Array.isArray(columns)) return result;
  const columnIds = columns.flatMap((column) =>
    isRecord(column) && typeof column["id"] === "string" ? [column["id"]] : [],
  );
  const resolver = requestDirectoryResolver(context, logger);
  const decoratedRows = await withReportDirectoryNames(
    rows as readonly DirectoryReportRow[],
    columnIds,
    resolver,
  );
  return { ...result, rows: decoratedRows };
}

function requirePayrollRead(actor: DomainHttpActor): void {
  if (!actor.permissions.includes("payroll:read")) {
    throw policyViolation();
  }
}

function logMarker(logger: ServerLogger | undefined, message: string): void {
  try {
    logger?.info(message);
  } catch {
    // Observability must never change the response.
  }
}

/**
 * M-033 expects a nested period (`period.from/to`); the documented HTTP body is flat (`from`/`to`).
 * Wrap it here so the wire contract stays stable for clients.
 */
function financeQueryBody(body: unknown): unknown {
  const record = (body ?? {}) as Record<string, unknown>;
  const from = record["from"];
  const to = record["to"];
  if (typeof from !== "string" || typeof to !== "string") return record;
  const nested: Record<string, unknown> = { period: { from, to } };
  for (const key of ["groupBy", "clientId", "projectId", "employeeId", "includeZero", "statuses"]) {
    if (record[key] !== undefined) nested[key] = record[key];
  }
  return nested;
}

function insightSpecs(
  context: DomainHttpContext,
  logger: ServerLogger | undefined,
): readonly DomainRouteSpec[] {
  return [
    {
      method: "post",
      path: "/api/v1/finance/revenue",
      tag: "finance",
      summary: "Read revenue groups for a business-date period",
      body: financeRevenueBody,
      handler: async (input) => {
        const view = await context.services.finance.queries.revenue(
          financeActor(input.actor),
          financeQueryBody(input.body) as never,
        );
        return jsonSafe(
          await decorateDirectoryView(
            view,
            "groups",
            REVENUE_DIRECTORY_FIELDS,
            context,
            logger,
          ),
        );
      },
    },
    {
      method: "post",
      path: "/api/v1/finance/cost",
      tag: "finance",
      summary: "Read cost groups for a business-date period",
      body: financeCostBody,
      handler: async (input) => {
        const view = await context.services.finance.queries.cost(
          financeActor(input.actor),
          financeQueryBody(input.body) as never,
        );
        return jsonSafe(
          await decorateDirectoryView(view, "groups", COST_DIRECTORY_FIELDS, context, logger),
        );
      },
    },
    {
      method: "post",
      path: "/api/v1/finance/margin",
      tag: "finance",
      summary: "Read profit and margin groups",
      body: financeRevenueBody,
      handler: async (input) =>
        jsonSafe(
          await context.services.finance.margin.calculateMargin(
            financeActor(input.actor),
            financeQueryBody(input.body) as never,
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/finance/client-credit",
      tag: "finance",
      summary: "Read client credit rows",
      body: financeClientCreditBody,
      handler: async (input) => {
        const view = await context.services.finance.clientCredit.clientCredit(
          financeActor(input.actor),
          financeQueryBody(input.body) as never,
        );
        return jsonSafe(
          await decorateDirectoryView(
            view,
            "rows",
            CLIENT_CREDIT_DIRECTORY_FIELDS,
            context,
            logger,
          ),
        );
      },
    },
    {
      method: "post",
      path: "/api/v1/finance/payment-status",
      tag: "finance",
      summary: "Read unpaid / paid-for-closure / status payment views",
      body: financePaymentStatusBody,
      handler: async (input) =>
        jsonSafe(
          await context.services.finance.paymentStatus.byStatus(
            financeActor(input.actor),
            financeQueryBody(input.body) as never,
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/finance/reconcile",
      tag: "finance",
      summary: "Reconcile finance view totals with posted M-030 ledger movements (payroll:read only)",
      body: financeReconcileBody,
      handler: async (input) => {
        requirePayrollRead(input.actor);
        const body = input.body as { readonly from: string; readonly to: string };
        logMarker(logger, RECONCILE_LOG_MARKER);
        try {
          const view = await context.services.finance.queries.reconcile(
            financeActor(input.actor),
            { period: { from: body.from, to: body.to } },
          );
          return toReconciliationView(view);
        } catch (error) {
          if (
            isFinanceViewsError(error) &&
            error.code === "FINANCEVIEWS_RECONCILIATION_MISMATCH" &&
            error.diagnostic !== undefined
          ) {
            const mismatch = toReconciliationMismatch(error.diagnostic);
            throw new DomainHttpError("DOMAINHTTP_VERSION_CONFLICT", {
              message: `Reconciliation mismatch: ${error.message}`,
              field: mismatch.field,
              details: mismatch.details,
            });
          }
          throw error;
        }
      },
    },
    {
      method: "get",
      path: "/api/v1/payroll/leave-projection",
      tag: "payroll",
      summary: "Read the payroll-gated leave projection (payroll:read only)",
      query: leaveRangeQuery,
      handler: async (input) => {
        requirePayrollRead(input.actor);
        return jsonSafe(
          await context.services.leave.sheets.payrollProjection(
            leaveActor(input.actor),
            input.query as never,
          ),
        );
      },
    },
    {
      method: "get",
      path: "/api/v1/payroll/cost",
      tag: "payroll",
      summary: "Read the payroll cost view (payroll:read only)",
      query: leaveRangeQuery,
      handler: async (input) => {
        requirePayrollRead(input.actor);
        const view = await context.services.finance.queries.cost(financeActor(input.actor), {
          period: input.query as never,
          groupBy: ["period", "employee"],
        });
        return jsonSafe(
          await decorateDirectoryView(view, "groups", COST_DIRECTORY_FIELDS, context, logger),
        );
      },
    },
    {
      method: "get",
      path: "/api/v1/reports",
      tag: "reports",
      summary: "List the reports visible to the caller",
      handler: async (input) =>
        context.services.reporting.catalog
          .listForActor(reportingActor(input.actor))
          .map((definition) => jsonSafe(definition)),
    },
    {
      method: "get",
      path: "/api/v1/reports/catalog",
      tag: "reports",
      summary: "Read report registry statistics and coverage",
      handler: async () => ({
        stats: jsonSafe(context.services.reporting.catalog.stats()),
        coverage: jsonSafe(context.services.reporting.catalog.checkCoverage()),
      }),
    },
    {
      method: "post",
      path: "/api/v1/reports/query",
      tag: "reports",
      summary: "Execute a report query",
      body: reportQueryBody,
      idempotent: true,
      handler: async (input) => {
        const result = await context.services.reporting.queries.execute(
          reportingActor(input.actor),
          input.body as never,
        );
        return jsonSafe(await decorateReportResult(result, context, logger));
      },
    },
    {
      method: "post",
      path: "/api/v1/reports/export",
      tag: "reports",
      summary: "Describe the deterministic CSV export for a report query",
      body: reportQueryBody,
      idempotent: true,
      handler: async (input) =>
        jsonSafe(
          await context.services.reporting.exports.describe(
            reportingActor(input.actor),
            input.body as never,
          ),
        ),
    },
  ];
}

export function registerInsightRoutes(
  app: OpenAPIHono<ApiEnv>,
  context: DomainHttpContext,
  options: { readonly store: InMemoryDomainIdempotencyStore; readonly logger?: ServerLogger },
): void {
  registerRoutes(app, insightSpecs(context, options.logger), options);
}
