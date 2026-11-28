// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Serve the M-051 EntityApi load/save contract over versioned editor routes.
// SCOPE: Entity-type dispatch, policy/redaction mapping, If-Match save and domain update calls.
// DEPENDS: M-020/M-021/M-022/M-031 services, M-065 DTO/routing contracts.
// LINKS: docs/modules/M-051.xml; docs/modules/M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// registerEditorRoutes -> load and save routes for task/rfc/project/luvr editors
// loadEditorRecord -> fetch one entity and project it into the exact EditorRecord
// saveEditorRecord -> dispatch mapped values to the matching domain update command
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-051 editor load/save routes with If-Match optimistic concurrency.
// - Keep client mode on the strict client field allowlist; never leak payroll/rate/internal fields.
// - Treat status changes as a separate command so one save cannot silently rewrite lifecycle state.
// END_CHANGE_SUMMARY

import type { OpenAPIHono } from "@hono/zod-openapi";
import type { ApiEnv, ServerLogger } from "../../api/http-types";
import {
  billingActor,
  projectsActor,
  rfcActor,
  taskActor,
  type DomainHttpActor,
  type DomainHttpContext,
} from "../contract";
import {
  buildEditorSaveMapping,
  isForbiddenClientKey,
  toEditorRecord,
  type EditorEntityType,
  type EditorMode,
  type EditorRecord,
  type EditorValues,
} from "../dto";
import { invalidInput, notFound } from "../errors";
import { editorLoadQuery, editorSaveBody } from "../schemas";
import { registerRoutes, type DomainRouteSpec, type InMemoryDomainIdempotencyStore } from "../routing";

const ENTITY_TYPES = new Set(["task", "rfc", "project", "luvr", "workforce"]);

function readEntityType(value: string | undefined): EditorEntityType {
  if (value === undefined || !ENTITY_TYPES.has(value)) {
    throw invalidInput("entityType", "Unsupported editor entity type.");
  }
  return value as EditorEntityType;
}

function readMode(value: unknown): EditorMode {
  return value === "client" ? "client" : "internal";
}

function canEdit(actor: DomainHttpActor, entityType: EditorEntityType): boolean {
  const permission =
    entityType === "task"
      ? "task:update"
      : entityType === "rfc"
        ? "rfc:update"
        : entityType === "project"
          ? "project:update"
          : entityType === "luvr"
            ? "luvr:update"
            : "";
  return permission.length > 0 && actor.permissions.includes(permission as never);
}

async function loadEditorRecord(
  context: DomainHttpContext,
  actor: DomainHttpActor,
  entityType: EditorEntityType,
  entityId: string,
  mode: EditorMode,
): Promise<EditorRecord> {
  if (entityType === "task") {
    const view = await context.services.tasks.tasks.getTask(taskActor(actor), entityId);
    return toEditorRecord("task", mode, view as unknown as Record<string, unknown>, {
      canEdit: canEdit(actor, "task"),
      actor,
    });
  }
  if (entityType === "rfc") {
    const view = await context.services.rfcs.rfcs.getRfc(rfcActor(actor), entityId);
    return toEditorRecord("rfc", mode, view as unknown as Record<string, unknown>, {
      canEdit: canEdit(actor, "rfc"),
      actor,
    });
  }
  if (entityType === "project") {
    const view = await context.services.projects.projects.getProject(projectsActor(actor), entityId);
    return toEditorRecord("project", mode, view as unknown as Record<string, unknown>, {
      canEdit: canEdit(actor, "project"),
      actor,
    });
  }
  if (entityType === "luvr") {
    const view = await context.services.billing.timeSheets.getTimeSheet(
      billingActor(actor),
      entityId,
    );
    return toEditorRecord("luvr", mode, view as unknown as Record<string, unknown>, {
      canEdit: canEdit(actor, "luvr"),
      actor,
    });
  }
  throw notFound("Workforce editing is not exposed by the M-065 dependency set.");
}

function luvrPatch(values: EditorValues): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const mapping: Readonly<Record<string, string>> = {
    name: "name",
    receiptOrder: "incomingOrder",
    invoiceAccount: "account",
    approvalDate: "approvalDate",
    invoiceDate: "invoiceDate",
    paymentDate: "paymentDate",
    luvrType: "type",
    status: "status",
    period: "name",
  };
  for (const [key, value] of Object.entries(values)) {
    if (isForbiddenClientKey(key)) continue;
    const target = mapping[key];
    if (target !== undefined && (typeof value === "string" || typeof value === "boolean")) {
      patch[target] = value;
    }
  }
  return patch;
}

function viewOf(result: unknown): Record<string, unknown> {
  if (typeof result !== "object" || result === null) {
    return {};
  }
  const record = result as Record<string, unknown>;
  for (const key of ["task", "rfc", "project", "request"]) {
    const nested = record[key];
    if (typeof nested === "object" && nested !== null) {
      return nested as Record<string, unknown>;
    }
  }
  return record;
}

function editorSpecs(context: DomainHttpContext): readonly DomainRouteSpec[] {
  return [
    {
      method: "get",
      path: "/api/v1/editor/{entityType}/{entityId}",
      tag: "editor",
      summary: "Load one editor record with server-provided field policy",
      query: editorLoadQuery,
      handler: async (input) => {
        const mode = readMode((input.query as { mode?: string } | undefined)?.mode);
        return loadEditorRecord(
          context,
          input.actor,
          readEntityType(input.params.entityType),
          input.params.entityId ?? "",
          mode,
        );
      },
    },
    {
      method: "put",
      path: "/api/v1/editor/{entityType}/{entityId}",
      tag: "editor",
      summary: "Save editor values with an If-Match version",
      body: editorSaveBody,
      versioned: true,
      idempotent: true,
      handler: async (input) => {
        const entityType = readEntityType(input.params.entityType);
        const entityId = input.params.entityId ?? "";
        const body = input.body as {
          mode: EditorMode;
          expectedVersion: string;
          values: EditorValues;
        };
        const expectedVersion = input.expectedVersion ?? BigInt(body.expectedVersion);
        const mode = readMode(body.mode);
        if (entityType === "workforce") {
          throw notFound("Workforce editing is not exposed by the M-065 dependency set.");
        }
        if (entityType === "luvr") {
          const patch = luvrPatch(body.values);
          if (Object.keys(patch).length === 0) {
            throw invalidInput("values", "No editable LUVr field was supplied.");
          }
          const updated = await context.services.billing.timeSheets.updateTimeSheet(
            billingActor(input.actor),
            { ...(patch as Record<string, unknown>), documentId: entityId, expectedVersion },
          );
          return toEditorRecord("luvr", mode, updated as unknown as Record<string, unknown>, {
            canEdit: canEdit(input.actor, "luvr"),
            actor: input.actor,
          });
        }
        const mapping = buildEditorSaveMapping(
          entityType,
          mode,
          body.values,
          expectedVersion,
        );
        const patchKeys = Object.keys(mapping.patch);
        if (mapping.status !== null) {
          if (patchKeys.length > 0) {
            throw invalidInput(
              "status",
              "Save all other fields before changing status through the separate transition route.",
            );
          }
          const changed =
            entityType === "task"
              ? await context.services.tasks.tasks.changeStatus(taskActor(input.actor), {
                  taskId: entityId,
                  expectedVersion,
                  status: mapping.status as never,
                })
              : entityType === "rfc"
                ? await context.services.rfcs.rfcs.changeStatus(rfcActor(input.actor), {
                    rfcId: entityId,
                    expectedVersion,
                    status: mapping.status as never,
                  })
                : await context.services.projects.projects.changeStatus(projectsActor(input.actor), {
                    projectId: entityId,
                    expectedVersion,
                    status: mapping.status as never,
                  });
          return toEditorRecord(
            entityType,
            mode,
            viewOf(changed),
            { canEdit: canEdit(input.actor, entityType), actor: input.actor },
          );
        }
        if (patchKeys.length === 0) {
          throw invalidInput("values", "No editable field was supplied.");
        }
        const updated =
          entityType === "task"
            ? await context.services.tasks.tasks.updateTask(taskActor(input.actor), {
                ...(mapping.patch as Record<string, unknown>),
                taskId: entityId,
                expectedVersion,
              })
            : entityType === "rfc"
              ? await context.services.rfcs.rfcs.updateRfc(rfcActor(input.actor), {
                  ...(mapping.patch as Record<string, unknown>),
                  rfcId: entityId,
                  expectedVersion,
                })
              : await context.services.projects.projects.updateProject(projectsActor(input.actor), {
                  ...(mapping.patch as Record<string, unknown>),
                  projectId: entityId,
                  expectedVersion,
                });
        return toEditorRecord(
          entityType,
          mode,
          viewOf(updated),
          { canEdit: canEdit(input.actor, entityType), actor: input.actor },
        );
      },
    },
  ];
}

export function registerEditorRoutes(
  app: OpenAPIHono<ApiEnv>,
  context: DomainHttpContext,
  options: { readonly store: InMemoryDomainIdempotencyStore; readonly logger?: ServerLogger },
): void {
  registerRoutes(app, editorSpecs(context), options);
}
