// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Expose finance views, payroll-gated reads and reporting catalog/query/export routes.
// SCOPE: Thin delegation to M-033/M-053 (+ M-028 payroll projection), JSON-safe Decimal mapping and permission gates.
// DEPENDS: M-028/M-033/M-053 services and the M-065 routing/DTO/error contracts.
// LINKS: docs/modules/M-033.xml; docs/modules/M-053.xml; docs/modules/M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// registerInsightRoutes -> finance revenue/cost/margin/credit/payment, payroll reads and report catalog/query/export
// requirePayrollRead -> explicit payroll:read gate in addition to the domain service check
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add finance view routes over the M-033 read-only queries with JSON-safe exact decimals.
// - Add payroll:read-only reads backed by the M-028 payroll projection and M-033 cost view.
// - Add the M-053 report catalog, execute and export descriptor routes.
// END_CHANGE_SUMMARY

import type { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv, ServerLogger } from "../../api/http-types";
import { financeActor, leaveActor, reportingActor, type DomainHttpActor, type DomainHttpContext } from "../contract";
import { jsonSafe } from "../dto";
import { policyViolation } from "../errors";
import { leaveRangeQuery } from "../schemas";
import {
  financeClientCreditBody,
  financeCostBody,
  financePaymentStatusBody,
  financeRevenueBody,
  reportQueryBody,
} from "../schemas";
import { registerRoutes, type DomainRouteSpec } from "../routing";
import type { InMemoryDomainIdempotencyStore } from "../routing";

function requirePayrollRead(actor: DomainHttpActor): void {
  if (!actor.permissions.includes("payroll:read")) {
    throw policyViolation();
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

function insightSpecs(context: DomainHttpContext): readonly DomainRouteSpec[] {
  return [
    {
      method: "post",
      path: "/api/v1/finance/revenue",
      tag: "finance",
      summary: "Read revenue groups for a business-date period",
      body: financeRevenueBody,
      handler: async (input) =>
        jsonSafe(
          await context.services.finance.queries.revenue(
            financeActor(input.actor),
            financeQueryBody(input.body) as never,
          ),
        ),
    },
    {
      method: "post",
      path: "/api/v1/finance/cost",
      tag: "finance",
      summary: "Read cost groups for a business-date period",
      body: financeCostBody,
      handler: async (input) =>
        jsonSafe(
          await context.services.finance.queries.cost(
            financeActor(input.actor),
            financeQueryBody(input.body) as never,
          ),
        ),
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
      handler: async (input) =>
        jsonSafe(
          await context.services.finance.clientCredit.clientCredit(
            financeActor(input.actor),
            financeQueryBody(input.body) as never,
          ),
        ),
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
        return jsonSafe(
          await context.services.finance.queries.cost(financeActor(input.actor), {
            period: input.query as never,
            groupBy: ["period", "employee"],
          }),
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
      handler: async (input) =>
        jsonSafe(
          await context.services.reporting.queries.execute(
            reportingActor(input.actor),
            input.body as never,
          ),
        ),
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
  registerRoutes(app, insightSpecs(context), options);
}
