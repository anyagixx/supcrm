// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement the M-040 durable notification outbox repository over the notifications table.
// SCOPE: Idempotent insert by dedupe key, deterministic due selection, version-guarded state transitions and
//        bounded error codes only.
// DEPENDS: M-002 PgExecutor/UtcTimestamp; M-040 NotificationOutboxRepository; M-060 notifications table.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createNotificationOutboxRepository -> NotificationOutboxRepository
// mapNotification -> bounded state/attempt projection, never a provider message
// listDue -> pending/scheduled/failed rows ordered by scheduled_at, created_at, id
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the transactional notification outbox adapter with ON CONFLICT dedupe idempotency.
// - Due selection is deterministic and tenant-scoped; transitions are guarded by the row version.
// - Reject any error code that is not a bounded machine code (no raw provider messages persist).
// END_CHANGE_SUMMARY

import type {
  NotificationAttempt,
  NotificationChannel,
  NotificationKind,
  NotificationMessage,
  NotificationMessageState,
  NotificationOutboxRepository,
  NotificationParticipationRole,
  NotificationPayload,
  NotificationSubjectKind,
} from "../../../../domain/src/notifications/index";
import {
  financeNotFound,
  financeVersionConflict,
  invalidFinanceInput,
  logFinanceMarker,
  POSTGRES_FINANCE_LOG_MARKERS,
} from "./errors";
import {
  rowInteger,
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

const NOTIFICATION_COLUMNS = `id, tenant_id, version, created_at, updated_at, kind, subject_kind,
  subject_id, recipient_employee_id, recipient_roles, channel, payload, dedupe_key, scheduled_at,
  state, attempts, last_error_code, history`;

const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{2,63}$/;
const DUE_STATES = Object.freeze(["pending", "scheduled", "failed"] as const);

function boundedErrorCode(value: string | null, field: string): string | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "string" || !ERROR_CODE_PATTERN.test(value)) {
    invalidFinanceInput(field, "must be a bounded machine error code, never a raw message.");
  }
  return value;
}

function mapHistory(row: SqlRow): readonly NotificationAttempt[] {
  const raw = rowJson(row, "history");
  if (!Array.isArray(raw)) {
    invalidFinanceInput("history", "must be a JSON attempt array.");
  }
  return Object.freeze(
    raw.map((entry) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        invalidFinanceInput("history", "must contain attempt objects.");
      }
      const record = entry as Record<string, unknown>;
      const errorCode = record["errorCode"];
      return Object.freeze({
        sequence: Number(record["sequence"]),
        at: rowTimestamp({ at: record["at"] }, "at"),
        state: record["state"] as NotificationMessageState,
        attempt: Number(record["attempt"]),
        errorCode:
          errorCode === null || errorCode === undefined
            ? null
            : boundedErrorCode(String(errorCode), "history.errorCode"),
      });
    }),
  );
}

function mapNotification(row: SqlRow): NotificationMessage {
  const recipientRoles = rowJson(row, "recipient_roles");
  if (!Array.isArray(recipientRoles)) {
    invalidFinanceInput("recipient_roles", "must be a JSON role array.");
  }
  const subjectId = rowStringOrNull(row, "subject_id");
  if (subjectId === null) {
    invalidFinanceInput("subject_id", "must be present on a notification row.");
  }
  return {
    id: rowString(row, "id"),
    tenantId: rowString(row, "tenant_id"),
    kind: rowString(row, "kind") as NotificationKind,
    subject: {
      kind: rowString(row, "subject_kind") as NotificationSubjectKind,
      id: subjectId,
      displayNumber: null,
    },
    recipientEmployeeId: rowString(row, "recipient_employee_id"),
    recipientRoles: Object.freeze(
      recipientRoles.map((role) => String(role) as NotificationParticipationRole),
    ),
    channel: rowString(row, "channel") as NotificationChannel,
    payload: rowJson(row, "payload") as NotificationPayload,
    dedupeKey: rowString(row, "dedupe_key"),
    scheduledAt: rowTimestamp(row, "scheduled_at"),
    state: rowString(row, "state") as NotificationMessageState,
    attempts: rowInteger(row, "attempts"),
    lastErrorCode: boundedErrorCode(rowStringOrNull(row, "last_error_code"), "last_error_code"),
    version: BigInt(rowInteger(row, "version")),
    createdAt: rowTimestamp(row, "created_at"),
    updatedAt: rowTimestamp(row, "updated_at"),
    history: mapHistory(row),
  };
}

// START_CONTRACT: createNotificationOutboxRepository
// INPUTS: Injected client/executor and the default tenant scope.
// OUTPUTS: NotificationOutboxRepository with dedupe idempotency, stable due ordering and version guards.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT/NOT_FOUND/VERSION_CONFLICT.
// END_CONTRACT: createNotificationOutboxRepository
// START_BLOCK_NOTIFICATION_OUTBOX
export function createNotificationOutboxRepository(
  rawOptions: FinanceRepositoryOptions,
): NotificationOutboxRepository {
  const options = resolveFinanceOptions(rawOptions);

  const readOne = async (
    executor: import("../../foundation/index").PgExecutor,
    tenantId: string,
    predicate: string,
    params: readonly unknown[],
  ): Promise<NotificationMessage | null> => {
    const result = await executor.query<SqlRow>(
      `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
        WHERE tenant_id = $1 AND ${predicate}
        ORDER BY created_at ASC, id ASC LIMIT 1`,
      [tenantId, ...params],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapNotification(row);
  };

  return Object.freeze({
    findById: async (id: string): Promise<NotificationMessage | null> => {
      const scope = resolveScope(options);
      const notificationId = requireRecordId(id, "id");
      return runInScope(options, scope, "read", (executor) =>
        readOne(executor, scope.tenantId, "id = $2", [notificationId]),
      );
    },

    findByDedupeKey: async (
      tenantId: string,
      dedupeKey: string,
    ): Promise<NotificationMessage | null> => {
      const scope = resolveScope(options, tenantId);
      const key = requireRecordId(dedupeKey, "dedupeKey");
      return runInScope(options, scope, "read", (executor) =>
        readOne(executor, scope.tenantId, "dedupe_key = $2", [key]),
      );
    },

    listBySubject: async (
      tenantId: string,
      subjectKind: NotificationSubjectKind,
      subjectId: string,
    ): Promise<readonly NotificationMessage[]> => {
      const scope = resolveScope(options, tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
            WHERE tenant_id = $1 AND subject_kind = $2 AND subject_id = $3
            ORDER BY scheduled_at ASC, created_at ASC, id ASC`,
          [scope.tenantId, subjectKind, subjectId],
        );
        return Object.freeze(result.rows.map(mapNotification));
      });
    },

    listDue: async (
      at: string,
      limit: number,
    ): Promise<readonly NotificationMessage[]> => {
      const scope = resolveScope(options);
      if (!Number.isInteger(limit) || limit <= 0 || limit > 1_000) {
        invalidFinanceInput("limit", "must be an integer from 1 through 1000.");
      }
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
            WHERE tenant_id = $1 AND state = ANY($2::text[]) AND scheduled_at <= $3
            ORDER BY scheduled_at ASC, created_at ASC, id ASC
            LIMIT $4`,
          [scope.tenantId, [...DUE_STATES], at, limit],
        );
        logFinanceMarker(
          options.logger,
          POSTGRES_FINANCE_LOG_MARKERS.notificationDue,
          "due notifications selected",
        );
        return Object.freeze(result.rows.map(mapNotification));
      });
    },

    insert: async (message: NotificationMessage): Promise<void> => {
      const scope = resolveScope(options, message.tenantId);
      const lastErrorCode = boundedErrorCode(message.lastErrorCode, "lastErrorCode");
      for (const attempt of message.history) {
        boundedErrorCode(attempt.errorCode, "history.errorCode");
      }
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          `INSERT INTO notifications
            (id, tenant_id, version, created_at, updated_at, kind, subject_kind, subject_id,
             recipient_employee_id, recipient_roles, channel, payload, dedupe_key, scheduled_at,
             state, attempts, last_error_code, history)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb,$13,$14,$15,$16,$17,$18::jsonb)
           ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
          [
            requireRecordId(message.id, "message.id"),
            scope.tenantId,
            message.version,
            message.createdAt,
            message.updatedAt,
            message.kind,
            message.subject.kind,
            message.subject.id,
            message.recipientEmployeeId,
            JSON.stringify(message.recipientRoles),
            message.channel,
            JSON.stringify(message.payload),
            message.dedupeKey,
            message.scheduledAt,
            message.state,
            message.attempts,
            lastErrorCode,
            JSON.stringify(message.history),
          ],
        );
      });
    },

    save: async (
      message: NotificationMessage,
      expectedVersion: bigint,
    ): Promise<void> => {
      const scope = resolveScope(options, message.tenantId);
      const notificationId = requireRecordId(message.id, "message.id");
      if (typeof expectedVersion !== "bigint" || expectedVersion < 0n) {
        invalidFinanceInput("expectedVersion", "must be a non-negative bigint.");
      }
      const lastErrorCode = boundedErrorCode(message.lastErrorCode, "lastErrorCode");
      for (const attempt of message.history) {
        boundedErrorCode(attempt.errorCode, "history.errorCode");
      }
      await runInScope(options, scope, "write", async (executor) => {
        const updated = await executor.query(
          `UPDATE notifications SET
             version = $3, updated_at = $4, scheduled_at = $5, state = $6, attempts = $7,
             last_error_code = $8, history = $9::jsonb, recipient_roles = $10::jsonb,
             payload = $11::jsonb
           WHERE tenant_id = $1 AND id = $2 AND version = $12`,
          [
            scope.tenantId,
            notificationId,
            message.version,
            message.updatedAt,
            message.scheduledAt,
            message.state,
            message.attempts,
            lastErrorCode,
            JSON.stringify(message.history),
            JSON.stringify(message.recipientRoles),
            JSON.stringify(message.payload),
            expectedVersion,
          ],
        );
        if ((updated.rowCount ?? 0) === 0) {
          const exists = await executor.query<SqlRow>(
            "SELECT id FROM notifications WHERE tenant_id = $1 AND id = $2",
            [scope.tenantId, notificationId],
          );
          if (exists.rows[0] === undefined) {
            financeNotFound("notification");
          }
          financeVersionConflict("notification");
        }
      });
    },
  });
}
// END_BLOCK_NOTIFICATION_OUTBOX
