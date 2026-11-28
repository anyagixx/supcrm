import { randomUUID } from "node:crypto";
import {
  IDENTITY_PERMISSIONS,
  type AuthorizationResourceKind,
  type AuthorizationResult,
  type IdentityPermission,
} from "@sup/domain/identity";
import { ApiRealtimeError, logSafely } from "./errors";
import type { ServerLogger } from "./http-types";

const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_.:-]{0,127}$/;
const EVENT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const RESOURCE_KINDS: readonly AuthorizationResourceKind[] = [
  "task",
  "project",
  "user",
  "payroll",
  "rate",
];

interface SseChannel {
  readonly tenantId: string;
  readonly objectKind: AuthorizationResourceKind;
  readonly objectId: string;
  readonly permission: IdentityPermission;
}

export interface SseEventInput {
  readonly id?: string;
  readonly type: string;
  readonly permission: IdentityPermission;
  readonly tenantId: string;
  readonly objectKind: AuthorizationResourceKind;
  readonly objectId: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface SseSubscription {
  readonly id: string;
  readonly close: () => void;
}

export interface SseSubscribeInput {
  readonly decision: AuthorizationResult;
  readonly write: (frame: string) => Promise<void>;
  /** Re-authorizes and projects through M-003 for this subscriber before every delivery. */
  readonly project: (
    data: Readonly<Record<string, unknown>>,
  ) => Promise<Readonly<Record<string, unknown>>>;
  readonly close?: () => void | Promise<void>;
}

export interface SsePublishInput {
  /** An already-allowed M-003 decision for the object receiving the event. */
  readonly decision: AuthorizationResult;
  readonly event: SseEventInput;
}

interface Subscriber {
  readonly id: string;
  readonly channel: SseChannel;
  readonly decision: AuthorizationResult;
  readonly write: SseSubscribeInput["write"];
  readonly project: SseSubscribeInput["project"];
  readonly close: SseSubscribeInput["close"];
}

function channelKey(channel: SseChannel): string {
  return JSON.stringify([
    channel.tenantId,
    channel.objectKind,
    channel.objectId,
    channel.permission,
  ]);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireBoundedString(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 256 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      `The ${field} is invalid.`,
      400,
      { field },
    );
  }
  return value;
}

function decisionScope(decision: AuthorizationResult): SseChannel {
  if (
    decision === null ||
    typeof decision !== "object" ||
    decision.allowed !== true ||
    !isRecord(decision.resource) ||
    !isRecord(decision.actor)
  ) {
    throw new ApiRealtimeError(
      "APIREALTIME_POLICY_VIOLATION",
      "An explicit allowed authorization decision is required.",
      403,
    );
  }
  const tenantId = requireBoundedString(decision.resource.employerId, "tenantId");
  const objectKind = requireBoundedString(
    decision.resource.kind,
    "objectKind",
  ) as AuthorizationResourceKind;
  const objectId = requireBoundedString(decision.resource.id, "objectId");
  const permission = requireBoundedString(decision.permission, "permission") as IdentityPermission;
  if (
    !(RESOURCE_KINDS as readonly string[]).includes(objectKind) ||
    !(IDENTITY_PERMISSIONS as readonly string[]).includes(permission)
  ) {
    throw new ApiRealtimeError(
      "APIREALTIME_POLICY_VIOLATION",
      "The authorization decision contains an unknown resource or permission.",
      403,
    );
  }
  if (decision.actor.employerId !== tenantId) {
    throw new ApiRealtimeError(
      "APIREALTIME_POLICY_VIOLATION",
      "The authorization decision tenant does not match the actor.",
      403,
    );
  }
  return { tenantId, objectKind, objectId, permission };
}

function decisionChannel(decision: AuthorizationResult): SseChannel {
  const channel = decisionScope(decision);
  if (!channel.permission.endsWith(":read")) {
    throw new ApiRealtimeError(
      "APIREALTIME_POLICY_VIOLATION",
      "SSE channels require an allowed read permission.",
      403,
    );
  }
  return channel;
}

function validateEvent(
  decision: AuthorizationResult,
  event: SseEventInput,
): SseChannel {
  const authorizedScope = decisionScope(decision);
  if (
    event === null ||
    typeof event !== "object" ||
    !isRecord(event.data) ||
    typeof event.type !== "string" ||
    !EVENT_TYPE_PATTERN.test(event.type) ||
    (event.id !== undefined &&
      (typeof event.id !== "string" || !EVENT_ID_PATTERN.test(event.id))) ||
    typeof event.permission !== "string" ||
    !(IDENTITY_PERMISSIONS as readonly string[]).includes(event.permission) ||
    !event.permission.endsWith(":read") ||
    event.tenantId !== authorizedScope.tenantId ||
    event.objectKind !== authorizedScope.objectKind ||
    event.objectId !== authorizedScope.objectId
  ) {
    throw new ApiRealtimeError(
      "APIREALTIME_POLICY_VIOLATION",
      "The event does not match the authorized tenant, object and read permission.",
      403,
    );
  }
  return {
    tenantId: event.tenantId,
    objectKind: event.objectKind,
    objectId: event.objectId,
    permission: event.permission,
  };
}

function formatEventFrame(event: SseEventInput, data: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(data);
  } catch {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "The event data must be JSON serializable.",
      400,
    );
  }
  if (serialized === undefined) {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "The event data must be a JSON object.",
      400,
      { field: "data" },
    );
  }
  const lines = [
    ...(event.id === undefined ? [] : [`id: ${event.id}`]),
    `event: ${event.type}`,
    `data: ${serialized}`,
    "",
    "",
  ];
  return lines.join("\n");
}

// START_CONTRACT: SseHub
// INPUTS: Allowed M-003 decisions for subscription/publication plus per-subscriber M-003 DTO projection.
// OUTPUTS: Tenant/object/permission-keyed single-flight SSE delivery, heartbeat support and deterministic cleanup.
// ERRORS: Missing/mismatched authorization is denied before delivery; failed projection/writes silently evict the stale subscriber.
// END_CONTRACT: SseHub
export class SseHub {
  private readonly channels = new Map<string, Map<string, Subscriber>>();
  private readonly subscribers = new Map<string, Subscriber>();

  constructor(private readonly logger?: ServerLogger) {}

  get size(): number {
    return this.subscribers.size;
  }

  channelSize(input: {
    readonly tenantId: string;
    readonly objectKind: AuthorizationResourceKind;
    readonly objectId: string;
    readonly permission: IdentityPermission;
  }): number {
    return this.channels.get(channelKey(input))?.size ?? 0;
  }

  // START_CONTRACT: SseHub.subscribe
  // INPUTS: An allowed read decision, a stream writer, a close callback and an M-003-backed projector.
  // OUTPUTS: A removable subscription stored under tenant/object/permission, never under caller-supplied tenant claims.
  // ERRORS: Invalid or non-read decisions are rejected before a channel is allocated.
  // END_CONTRACT: SseHub.subscribe
  subscribe(input: SseSubscribeInput): SseSubscription {
    const channel = decisionChannel(input.decision);
    if (typeof input.write !== "function" || typeof input.project !== "function") {
      throw new ApiRealtimeError(
        "APIREALTIME_INVALID_INPUT",
        "An SSE writer and DTO projector are required.",
        400,
      );
    }
    const id = randomUUID();
    const subscriber: Subscriber = {
      id,
      channel,
      decision: input.decision,
      write: input.write,
      project: input.project,
      close: input.close,
    };
    const key = channelKey(channel);
    let channelSubscribers = this.channels.get(key);
    if (channelSubscribers === undefined) {
      channelSubscribers = new Map<string, Subscriber>();
      this.channels.set(key, channelSubscribers);
    }
    channelSubscribers.set(id, subscriber);
    this.subscribers.set(id, subscriber);

    return Object.freeze({
      id,
      close: () => this.remove(subscriber),
    });
  }

  private remove(subscriber: Subscriber): void {
    if (this.subscribers.get(subscriber.id) !== subscriber) {
      return;
    }
    this.subscribers.delete(subscriber.id);
    const key = channelKey(subscriber.channel);
    const channelSubscribers = this.channels.get(key);
    channelSubscribers?.delete(subscriber.id);
    if (channelSubscribers?.size === 0) {
      this.channels.delete(key);
    }
  }

  // START_CONTRACT: SseHub.publish
  // INPUTS: An already-allowed publication decision and an event whose tenant/object/read scope exactly matches it.
  // OUTPUTS: Per-subscriber M-003 reauthorization/redaction followed by delivery only to the matching channel.
  // ERRORS: Authorization mismatch is rejected before publication; stale subscribers are evicted without exposing raw errors.
  // END_CONTRACT: SseHub.publish
  // START_BLOCK_PUBLISH_EVENT
  async publish(input: SsePublishInput): Promise<number> {
    const channel = validateEvent(input.decision, input.event);
    const targets = Array.from(
      this.channels.get(channelKey(channel))?.values() ?? [],
    );
    logSafely(
      this.logger,
      "[ApiRealtime][SseHub][BLOCK_PUBLISH_EVENT] Authorized event publication evaluated.",
    );

    const results = await Promise.all(targets.map(async (subscriber) => {
      try {
        const projected = await subscriber.project(input.event.data);
        if (!isRecord(projected)) {
          this.remove(subscriber);
          return false;
        }
        await subscriber.write(formatEventFrame(input.event, projected));
        return true;
      } catch {
        this.remove(subscriber);
        return false;
      }
    }));
    return results.filter(Boolean).length;
  }
  // END_BLOCK_PUBLISH_EVENT

  // START_CONTRACT: SseHub.heartbeat
  // INPUTS: Optional subscription; omission targets every active subscriber.
  // OUTPUTS: Fixed SSE comment heartbeats written without event data, credentials or payloads.
  // ERRORS: Failed heartbeat writes evict only the stale subscriber.
  // END_CONTRACT: SseHub.heartbeat
  async heartbeat(subscription?: SseSubscription): Promise<number> {
    const targets = subscription === undefined
      ? Array.from(this.subscribers.values())
      : [this.subscribers.get(subscription.id)].filter(
        (subscriber): subscriber is Subscriber => subscriber !== undefined,
      );
    const results = await Promise.all(targets.map(async (subscriber) => {
      try {
        await subscriber.write(": heartbeat\n\n");
        return true;
      } catch {
        this.remove(subscriber);
        return false;
      }
    }));
    return results.filter(Boolean).length;
  }

  // START_CONTRACT: SseHub.close
  // INPUTS: No arguments.
  // OUTPUTS: All channel maps cleared and stream close callbacks awaited exactly once.
  // ERRORS: Close callback failures are isolated so shutdown continues and raw errors are not logged.
  // END_CONTRACT: SseHub.close
  async close(): Promise<void> {
    const subscribers = Array.from(this.subscribers.values());
    this.channels.clear();
    this.subscribers.clear();
    await Promise.all(subscribers.map(async (subscriber) => {
      try {
        await subscriber.close?.();
      } catch {
        // Shutdown is best-effort per stream and must not expose callback errors.
      }
    }));
  }
}
