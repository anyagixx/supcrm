// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define tenants, platform ledgers, jobs, notifications, audit, idempotency, report settings and aggregate history tables.
// SCOPE: Platform context tables only; foundation-managed ledgers are declared read-only for registry/metadata completeness.
// DEPENDS: conventions.ts, seeds.ts, identity/workforce tables, M-002 ledger and outbox DDL constants.
// LINKS: docs/modules/M-060.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  countColumn,
  enumCheck,
  instantColumn,
  integerColumn,
} from "../conventions";
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_KINDS,
  NOTIFICATION_MESSAGE_STATES,
} from "../../../../domain/src/notifications/index";
import { employees } from "./workforce";
import { identityUsers } from "./identity";

/** Tenant lifecycle is platform infrastructure, owned by M-054 administration. */
export const TENANT_STATUSES = Object.freeze(["active", "suspended", "archived"] as const);
export const AUDIT_ACTOR_KINDS = Object.freeze(["user", "client", "system", "migration"] as const);
export const AUDIT_OUTCOMES = Object.freeze(["success", "failure", "denied"] as const);
/** Aggregates that keep append-only revision snapshots in platform.history_entries. */
export const HISTORY_ENTITY_KINDS = Object.freeze([
  "project",
  "rfc",
  "task",
  "problem",
  "problemLink",
  "release",
  "releaseAssignment",
  "workEntry",
  "timesheet",
  "payslip",
  "leaveRequest",
] as const);

export const tenants = pgTable(
  "tenants",
  {
    ...baseColumns(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull(),
    businessTimezone: text("business_timezone").notNull(),
    settings: jsonb("settings").notNull(),
  },
  (table) => [
    uniqueIndex("ux_tenants_slug").on(table.slug),
    index("ix_tenants_tenant").on(table.tenantId),
    enumCheck("tenants", table.status, TENANT_STATUSES),
  ],
);

/** M-002 MigrationRunner owns this ledger; declared for registry and metadata only. */
export const databaseMigrations = pgTable("database_migrations", {
  id: text("id").primaryKey(),
  checksum: text("checksum").notNull(),
  appliedAt: instantColumn("applied_at").notNull(),
});

/** M-002 OutboxStore owns this table; declared for registry and metadata only. */
export const outboxMessages = pgTable(
  "outbox_messages",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    eventType: text("event_type").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: instantColumn("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("outbox_messages_tenant_dedupe_key_unique").on(table.tenantId, table.dedupeKey),
    index("ix_outbox_messages_tenant_created").on(table.tenantId, table.createdAt),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    ...baseColumns(),
    idempotencyKey: text("idempotency_key").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    requestHash: text("request_hash").notNull(),
    responseStatus: integerColumn("response_status").notNull(),
    responseBody: jsonb("response_body").notNull(),
    expiresAt: instantColumn("expires_at").notNull(),
  },
  (table) => [
    uniqueIndex("ux_idempotency_keys_tenant_key").on(table.tenantId, table.idempotencyKey),
    index("ix_idempotency_keys_tenant_expires").on(table.tenantId, table.expiresAt),
  ],
);

export const auditEntries = pgTable(
  "audit_entries",
  {
    ...baseColumns(),
    actorId: uuid("actor_id"),
    actorKind: text("actor_kind").notNull(),
    action: text("action").notNull(),
    entityKind: text("entity_kind").notNull(),
    entityId: uuid("entity_id"),
    correlationId: text("correlation_id").notNull(),
    outcome: text("outcome").notNull(),
    redactedPayload: jsonb("redacted_payload").notNull(),
    occurredAt: instantColumn("occurred_at").notNull(),
  },
  (table) => [
    index("ix_audit_entries_tenant_occurred").on(table.tenantId, table.occurredAt),
    index("ix_audit_entries_tenant_entity").on(table.tenantId, table.entityKind, table.entityId),
    enumCheck("audit_entries", table.actorKind, AUDIT_ACTOR_KINDS),
    enumCheck("audit_entries", table.outcome, AUDIT_OUTCOMES),
  ],
);

export const historyEntries = pgTable(
  "history_entries",
  {
    ...baseColumns(),
    entityKind: text("entity_kind").notNull(),
    entityId: uuid("entity_id").notNull(),
    revision: countColumn("revision").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    changedBy: uuid("changed_by"),
    changedAt: instantColumn("changed_at").notNull(),
    changeReason: text("change_reason"),
  },
  (table) => [
    uniqueIndex("ux_history_entries_revision").on(
      table.tenantId,
      table.entityKind,
      table.entityId,
      table.revision,
    ),
    index("ix_history_entries_tenant_kind_entity").on(
      table.tenantId,
      table.entityKind,
      table.entityId,
      table.revision,
    ),
    enumCheck("history_entries", table.entityKind, HISTORY_ENTITY_KINDS),
  ],
);

export const jobDefinitions = pgTable(
  "job_definitions",
  {
    ...baseColumns(),
    jobId: text("job_id").notNull(),
    displayName: text("display_name").notNull(),
    handlerId: text("handler_id").notNull(),
    cadence: text("cadence").notNull(),
    timezone: text("timezone").notNull(),
    enabled: booleanColumn("enabled").notNull(),
    timeoutMs: countColumn("timeout_ms").notNull(),
    maxAttempts: integerColumn("max_attempts").notNull(),
    retryBackoffMs: countColumn("retry_backoff_ms").notNull(),
    leaseMs: countColumn("lease_ms").notNull(),
    lockingMode: text("locking_mode").notNull(),
    idempotencyStrategy: text("idempotency_strategy").notNull(),
    schedulePath: text("schedule_path"),
    metadata: jsonb("metadata").notNull(),
  },
  (table) => [uniqueIndex("ux_job_definitions_tenant_job").on(table.tenantId, table.jobId)],
);

export const jobRuns = pgTable(
  "job_runs",
  {
    ...baseColumns(),
    jobDefinitionId: uuid("job_definition_id")
      .notNull()
      .references(() => jobDefinitions.id, { onDelete: "restrict" }),
    jobId: text("job_id").notNull(),
    trigger: text("trigger").notNull(),
    scheduledAt: instantColumn("scheduled_at"),
    state: text("state").notNull(),
    attempt: integerColumn("attempt").notNull(),
    maxAttempts: integerColumn("max_attempts").notNull(),
    workerId: text("worker_id"),
    leaseExpiresAt: instantColumn("lease_expires_at"),
    startedAt: instantColumn("started_at"),
    finishedAt: instantColumn("finished_at"),
    nextAttemptAt: instantColumn("next_attempt_at"),
    errorCode: text("error_code"),
    idempotencyKey: text("idempotency_key").notNull(),
    cancelRequested: booleanColumn("cancel_requested").notNull(),
    history: jsonb("history").notNull(),
  },
  (table) => [
    uniqueIndex("ux_job_runs_tenant_idempotency").on(table.tenantId, table.idempotencyKey),
    index("ix_job_runs_tenant_state").on(table.tenantId, table.state, table.scheduledAt),
    index("ix_job_runs_lease").on(table.leaseExpiresAt),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    ...baseColumns(),
    kind: text("kind").notNull(),
    subjectKind: text("subject_kind").notNull(),
    subjectId: uuid("subject_id"),
    recipientEmployeeId: uuid("recipient_employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    recipientRoles: jsonb("recipient_roles").notNull(),
    channel: text("channel").notNull(),
    payload: jsonb("payload").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    scheduledAt: instantColumn("scheduled_at").notNull(),
    state: text("state").notNull(),
    attempts: integerColumn("attempts").notNull(),
    lastErrorCode: text("last_error_code"),
    history: jsonb("history").notNull(),
  },
  (table) => [
    uniqueIndex("ux_notifications_tenant_dedupe").on(table.tenantId, table.dedupeKey),
    index("ix_notifications_tenant_state_scheduled").on(
      table.tenantId,
      table.state,
      table.scheduledAt,
    ),
    index("ix_notifications_recipient").on(table.tenantId, table.recipientEmployeeId),
    enumCheck("notifications", table.kind, NOTIFICATION_KINDS),
    enumCheck("notifications", table.channel, NOTIFICATION_CHANNELS),
    enumCheck("notifications", table.state, NOTIFICATION_MESSAGE_STATES),
  ],
);

export const reportSettings = pgTable(
  "report_settings",
  {
    ...baseColumns(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => identityUsers.id, { onDelete: "restrict" }),
    reportId: text("report_id").notNull(),
    name: text("name").notNull(),
    isShared: booleanColumn("is_shared").notNull(),
    settings: jsonb("settings").notNull(),
  },
  (table) => [
    uniqueIndex("ux_report_settings_owner_report").on(
      table.tenantId,
      table.ownerUserId,
      table.reportId,
      table.name,
    ),
    index("ix_report_settings_tenant_report").on(table.tenantId, table.reportId),
  ],
);
