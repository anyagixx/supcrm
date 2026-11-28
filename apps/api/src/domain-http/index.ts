// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Expose validated versioned REST routes and DTOs for the domain services used by the web client.
// SCOPE: OpenAPI Hono factory, injected service/auth seams, route registration, stable errors and UI adapters.
// DEPENDS: M-003/M-007/M-020/M-021/M-022/M-024/M-025/M-026/M-028/M-031/M-033/M-050/M-051/M-052/M-053/M-054 public APIs.
// LINKS: docs/modules/M-065.xml; docs/verification/V-M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createDomainRoutes -> OpenAPIHono app with auth, correlation, If-Match, idempotency and all versioned route groups
// createDomainHttpContext -> composes the injected service factories once and exposes the auth/insight seams
// toWorkbenchApi/toEntityApi/toClientPortalApi -> transport adapters implementing the M-050/M-051/M-052 interfaces
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-065 OpenAPI app factory mounted at /api/v1 over already-composed domain services.
// - Add bearer/CSRF authentication delegation, If-Match versioning, idempotent replay and stable errors.
// - Register task/project/RFC/problem/release/work/leave/timesheet/finance/payroll/report/client/admin/editor routes.
// - Export UI adapters whose request/response shapes mirror M-050/M-051/M-052 exactly.
// END_CHANGE_SUMMARY

import { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv, ServerLogger } from "../api/http-types";
import { createDomainHttpContext, type CreateDomainHttpContextOptions } from "./contract";
import { domainErrorFromZod } from "./errors";
import {
  domainAuthMiddleware,
  domainCorrelationMiddleware,
  domainErrorHandler,
  domainNotFoundHandler,
  InMemoryDomainIdempotencyStore,
} from "./routing";
import { registerAdminRoutes } from "./routes/admin";
import { registerDeliveryRoutes } from "./routes/delivery";
import { registerEditorRoutes } from "./routes/editor";
import { registerInsightRoutes } from "./routes/insights";
import { registerClientPortalRoutes } from "./routes/portal";

export interface CreateDomainRoutesOptions extends CreateDomainHttpContextOptions {
  readonly logger?: ServerLogger;
  readonly idempotencyStore?: InMemoryDomainIdempotencyStore;
}

// START_CONTRACT: createDomainRoutes
// INPUTS: Composed services or composition-root factories, the M-007 auth seam and optional logger/idempotency/display ports.
// OUTPUTS: A documented OpenAPIHono app for /api/v1 ready to mount into the M-007 Hono app.
// ERRORS: Invalid DI fails at construction; request failures use the stable DOMAINHTTP_* envelope.
// END_CONTRACT: createDomainRoutes
export function createDomainRoutes(options: CreateDomainRoutesOptions): OpenAPIHono<ApiEnv> {
  const context = createDomainHttpContext(options);
  const logger = options.logger;
  const store = options.idempotencyStore ?? new InMemoryDomainIdempotencyStore();
  const app = new OpenAPIHono<ApiEnv>({
    defaultHook: (result) => {
      if (!result.success) {
        throw domainErrorFromZod(result.error);
      }
    },
  });

  app.use("*", domainCorrelationMiddleware());
  // Session routes are owned by M-007 and mounted before this app; the domain middleware must not shadow them.
  const authMiddleware = domainAuthMiddleware(context.auth);
  app.use("/api/v1/*", async (context, next) => {
    const path = context.req.path;
    if (path === "/api/v1/session/login" || path === "/api/v1/session/logout" || path === "/api/v1/session/rotate") {
      await next();
      return;
    }
    return authMiddleware(context, next);
  });
  app.onError(domainErrorHandler(logger));
  app.notFound(domainNotFoundHandler(logger));

  const routeOptions = {
    store,
    ...(logger === undefined ? {} : { logger }),
  };
  registerDeliveryRoutes(app, context, routeOptions);
  registerInsightRoutes(app, context, routeOptions);
  registerEditorRoutes(app, context, routeOptions);
  registerClientPortalRoutes(app, context, routeOptions);
  registerAdminRoutes(app, context, routeOptions);

  app.doc("/api/v1/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "SUP Domain API",
      version: "1.0.0",
      description: "Validated, authorized and versioned domain HTTP API for the SUP web client.",
    },
    tags: [
      { name: "tasks", description: "Task workbench, board, timeline and transitions." },
      { name: "projects", description: "Project lifecycle and read models." },
      { name: "rfcs", description: "RFC lifecycle and read models." },
      { name: "problems", description: "Problem lifecycle and links." },
      { name: "releases", description: "Release lifecycle and assignment." },
      { name: "time", description: "Work entries." },
      { name: "leave", description: "Leave requests, balances and sheets." },
      { name: "timesheets", description: "LUVr documents, posting and payment." },
      { name: "finance", description: "Finance read views." },
      { name: "payroll", description: "Payroll-gated reads." },
      { name: "reports", description: "Report catalog, execution and export descriptors." },
      { name: "client-portal", description: "Actor-scoped client workspace." },
      { name: "admin", description: "Read-only administration." },
      { name: "editor", description: "Entity editor load and save." },
    ],
  });

  return app;
}

export {
  createDomainHttpContext,
  type CreateDomainHttpContextOptions,
  type DomainHttpActor,
  type DomainHttpAuthPort,
  type DomainHttpClientSupportPort,
  type DomainHttpContext,
  type DomainHttpInsightsPort,
  type DomainServiceFactories,
  type DomainServices,
} from "./contract";
export * from "./dto";
export * from "./errors";
export * from "./routing";
export * from "./schemas";
export * from "./adapters";
