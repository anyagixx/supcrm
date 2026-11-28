// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement append-only audit persistence and the transactional outbox store used by M-063 adapters.
// SCOPE: audit_entries append/list and outbox_messages idempotent enqueue/stable pending reads; no business logic.
// DEPENDS: M-002 OutboxStore/OutboxMessage; M-060 audit_entries/outbox_messages.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createAuditStore -> append-only audit log with bounded actor kinds/outcomes and redacted payloads
// createOutboxStore -> M-002 OutboxStore plus a stable listPending cursor read
// canonicalEnvelope -> event type plus canonical payload for idempotent replay comparison
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add append-only audit persistence with typed actor/outcome vocabularies.
// - Add an idempotent transactional outbox adapter that never commits on its own.
// - Pending reads use a (created_at, id) cursor so dispatch order is deterministic across retries.
// END_CHANGE_SUMMARY

import type {
  OutboxMessage,
  OutboxMessageInput,
  OutboxStore,
  UtcTimestamp,
} from "../../foundation/index";
import { toUtcTimestamp } from "../../foundation/index";
import {
  financePolicyViolation,
  invalidFinanceInput,
  logFinanceMarker,
  POSTGRES_FINANCE_LOG_MARKERS,
} from "./errors";
import {
  canonicalJson,
  rowJson,
  rowString,
  rowStringOrNull,
  rowTimestamp,
  type SqlRow,
} from "./mapping";
import {
  requireRecordId,
  resolveFinanceOptions,
  resolveScope,
  runInScope,
  type FinanceRepositoryOptions,
} from "./options";

const AUDIT_ACTOR_KINDS = Object.freeze(["user", "client", "system", "migration"] as const);
const AUDIT_OUTCOMES = Object.freeze(["success", "failure", "denied"] as const);

export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export interface AuditEntryInput {
  readonly id: string;
  readonly tenantId: string;
  readonly actorId: string | null;
  readonly actorKind: AuditActorKind;
  readonly action: string;
  readonly entityKind: string;
  readonly entityId: string | null;
  readonly correlationId: string;
  readonly outcome: AuditOutcome;
  readonly redactedPayload: Readonly<Record<string, unknown>>;
  readonly occurredAt: UtcTimestamp;
}

export interface AuditEntry extends AuditEntryInput {
  readonly createdAt: UtcTimestamp;
}

export interface AuditStore {
  readonly append: (entry: AuditEntryInput) => Promise<void>;
  readonly listByEntity: (
    tenantId: string,
    entityKind: string,
    entityId: string,
  ) => Promise<readonly AuditEntry[]>;
}

export interface FinanceOutboxStore extends OutboxStore {
  readonly listPending: (input: {
    readonly tenantId: string;
    readonly after?: { readonly createdAt: UtcTimestamp; readonly id: string } | undefined;
    readonly limit: number;
  }) => Promise<readonly OutboxMessage[]>;
}

function requireActorKind(value: unknown): AuditActorKind {
  if (!AUDIT_ACTOR_KINDS.includes(value as AuditActorKind)) {
    invalidFinanceInput("actorKind", "must be user, client, system or migration.");
  }
  return value as AuditActorKind;
}

function requireOutcome(value: unknown): AuditOutcome {
  if (!AUDIT_OUTCOMES.includes(value as AuditOutcome)) {
    invalidFinanceInput("outcome", "must be success, failure or denied.");
  }
  return value as AuditOutcome;
}

function mapAuditRow(row: SqlRow): AuditEntry {
  return {
    id: rowString(row, "id"),
    tenantId: rowString(row, "tenant_id"),
    actorId: rowStringOrNull(row, "actor_id"),
    actorKind: requireActorKind(rowString(row, "actor_kind")),
    action: rowString(row, "action"),
    entityKind: rowString(row, "entity_kind"),
    entityId: rowStringOrNull(row, "entity_id"),
    correlationId: rowString(row, "correlation_id"),
    outcome: requireOutcome(rowString(row, "outcome")),
    redactedPayload: rowJson(row, "redacted_payload") as Readonly<Record<string, unknown>>,
    occurredAt: rowTimestamp(row, "occurred_at"),
    createdAt: rowTimestamp(row, "created_at"),
  };
}

// START_CONTRACT: createAuditStore
// INPUTS: Injected client/executor; append accepts only redacted payloads and bounded vocabularies.
// OUTPUTS: Append-only AuditStore with deterministic entity reads.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT for malformed audit entries.
// END_CONTRACT: createAuditStore
export function createAuditStore(rawOptions: FinanceRepositoryOptions): AuditStore {
  const options = resolveFinanceOptions(rawOptions);
  return Object.freeze({
    append: async (entry: AuditEntryInput): Promise<void> => {
      const scope = resolveScope(options, entry.tenantId);
      const actorKind = requireActorKind(entry.actorKind);
      const outcome = requireOutcome(entry.outcome);
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          `INSERT INTO audit_entries
            (id, tenant_id, version, created_at, updated_at, actor_id, actor_kind, action, entity_kind,
             entity_id, correlation_id, outcome, redacted_payload, occurred_at)
           VALUES ($1,$2,1,$3,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
           ON CONFLICT (id) DO NOTHING`,
          [
            requireRecordId(entry.id, "audit.id"),
            scope.tenantId,
            entry.occurredAt,
            entry.actorId,
            actorKind,
            entry.action,
            entry.entityKind,
            entry.entityId,
            entry.correlationId,
            outcome,
            JSON.stringify(entry.redactedPayload),
            entry.occurredAt,
          ],
        );
      });
    },

    listByEntity: async (
      tenantId: string,
      entityKind: string,
      entityId: string,
    ): Promise<readonly AuditEntry[]> => {
      const scope = resolveScope(options, tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT id, tenant_id, actor_id, actor_kind, action, entity_kind, entity_id, correlation_id,
                  outcome, redacted_payload, occurred_at, created_at
             FROM audit_entries
            WHERE tenant_id = $1 AND entity_kind = $2 AND entity_id = $3
            ORDER BY occurred_at ASC, id ASC`,
          [scope.tenantId, entityKind, entityId],
        );
        return Object.freeze(result.rows.map(mapAuditRow));
      });
    },
  });
}

function canonicalEnvelope(input: OutboxMessageInput): {
  readonly tenantId: string;
  readonly dedupeKey: string;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly json: string;
} {
  if (
    typeof input.eventType !== "string" ||
    input.eventType.length === 0 ||
    input.eventType.length > 200
  ) {
    invalidFinanceInput("eventType", "must be a non-empty bounded string.");
  }
  if (input.payload === null || typeof input.payload !== "object" || Array.isArray(input.payload)) {
    invalidFinanceInput("payload", "must be an object.");
  }
  return Object.freeze({
    tenantId: input.tenantId,
    dedupeKey: input.dedupeKey,
    eventType: input.eventType,
    payload: input.payload,
    json: canonicalJson({ eventType: input.eventType, payload: input.payload }),
  });
}

function mapOutboxRow(row: SqlRow): OutboxMessage {
  return {
    id: rowString(row, "id"),
    tenantId: rowString(row, "tenant_id"),
    dedupeKey: rowString(row, "dedupe_key"),
    eventType: rowString(row, "event_type"),
    payload: rowJson(row, "payload") as Readonly<Record<string, unknown>>,
    createdAt: rowTimestamp(row, "created_at"),
  };
}

// START_CONTRACT: createOutboxStore
// INPUTS: Injected client/executor; enqueue is usable only inside a caller transaction.
// OUTPUTS: FinanceOutboxStore whose insert is idempotent per (tenant, dedupe key).
// ERRORS: POSTGRESFINANCE_POLICY_VIOLATION when a dedupe key is replayed with a different envelope.
// END_CONTRACT: createOutboxStore
export function createOutboxStore(
  rawOptions: FinanceRepositoryOptions,
): FinanceOutboxStore {
  const options = resolveFinanceOptions(rawOptions);
  return Object.freeze({
    enqueue: async (input: OutboxMessageInput): Promise<OutboxMessage> => {
      const envelope = canonicalEnvelope(input);
      const scope = resolveScope(options, envelope.tenantId);
      return runInScope(options, scope, "write", async (executor) => {
        const id = requireRecordId(options.idGenerator(), "outbox.id");
        const createdAt = toUtcTimestamp(options.clock.now());
        const inserted = await executor.query<SqlRow>(
          `INSERT INTO outbox_messages
            (id, tenant_id, dedupe_key, event_type, payload, created_at)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6)
           ON CONFLICT (tenant_id, dedupe_key) DO NOTHING
           RETURNING id, tenant_id, dedupe_key, event_type, payload, created_at`,
          [
            id,
            scope.tenantId,
            envelope.dedupeKey,
            envelope.eventType,
            JSON.stringify(envelope.payload),
            createdAt,
          ],
        );
        logFinanceMarker(
          options.logger,
          POSTGRES_FINANCE_LOG_MARKERS.outboxEnqueue,
          "outbox enqueue attempted",
        );
        const insertedRow = inserted.rows[0];
        if (insertedRow !== undefined) {
          return mapOutboxRow(insertedRow);
        }
        const existing = await executor.query<SqlRow>(
          `SELECT id, tenant_id, dedupe_key, event_type, payload, created_at
             FROM outbox_messages
            WHERE tenant_id = $1 AND dedupe_key = $2`,
          [scope.tenantId, envelope.dedupeKey],
        );
        const existingRow = existing.rows[0];
        if (existingRow === undefined) {
          financePolicyViolation(
            "dedupeKey",
            "The outbox dedupe conflict could not be resolved inside the caller transaction.",
          );
        }
        const message = mapOutboxRow(existingRow);
        const existingJson = canonicalJson({
          eventType: message.eventType,
          payload: message.payload,
        });
        if (existingJson !== envelope.json) {
          financePolicyViolation(
            "dedupeKey",
            "The dedupe key already exists with a different outbox envelope.",
          );
        }
        return message;
      });
    },

    listPending: async (input: {
      readonly tenantId: string;
      readonly after?: { readonly createdAt: UtcTimestamp; readonly id: string } | undefined;
      readonly limit: number;
    }): Promise<readonly OutboxMessage[]> => {
      const scope = resolveScope(options, input.tenantId);
      if (!Number.isInteger(input.limit) || input.limit <= 0 || input.limit > 1_000) {
        invalidFinanceInput("limit", "must be an integer from 1 through 1000.");
      }
      return runInScope(options, scope, "read", async (executor) => {
        const after = input.after;
        const result = await executor.query<SqlRow>(
          `SELECT id, tenant_id, dedupe_key, event_type, payload, created_at
             FROM outbox_messages
            WHERE tenant_id = $1
              AND ($2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::text))
            ORDER BY created_at ASC, id ASC
            LIMIT $4`,
          [scope.tenantId, after?.createdAt ?? null, after?.id ?? null, input.limit],
        );
        return Object.freeze(result.rows.map(mapOutboxRow));
      });
    },
  });
}
