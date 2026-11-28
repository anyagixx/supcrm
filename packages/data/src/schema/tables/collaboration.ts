// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define comments, notes, reminders and read receipts for the collaboration context.
// SCOPE: Collaboration tables only; author names are personal data and never logged.
// DEPENDS: conventions.ts, seeds.ts, identity, workforce, delivery.
// LINKS: docs/modules/M-023.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  enumCheck,
  instantColumn,
  integerColumn,
  minutesColumn,
  softDeleteColumns,
} from "../conventions";
import {
  COMMENT_SUBJECT_KINDS,
  COMMENT_VISIBILITIES,
  NOTE_COLORS,
  READ_RECEIPT_ENTITY_KINDS,
  READER_ROLES,
  REMINDER_MODES,
  REMINDER_STATUSES,
} from "../../../../domain/src/collaboration/index";
import { employees } from "./workforce";
import { identityUsers } from "./identity";

export const COLLABORATION_ACTOR_KINDS = Object.freeze(["internal", "client"] as const);
/** The dump register is keyed by one user; the audience kind distinguishes owner from system reminders. */
export const REMINDER_AUDIENCE_KINDS = Object.freeze(["owner", "system"] as const);

export const comments = pgTable(
  "comments",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    visibility: text("visibility").notNull(),
    subjectKind: text("subject_kind").notNull(),
    subjectId: uuid("subject_id").notNull(),
    parentId: uuid("parent_id"),
    depth: integerColumn("depth").notNull(),
    commentedAt: instantColumn("commented_at").notNull(),
    authorActorId: uuid("author_actor_id").notNull(),
    authorKind: text("author_kind").notNull(),
    authorEmployeeId: uuid("author_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    authorName: text("author_name").notNull(),
    bodyText: text("body_text").notNull(),
    richTextRef: text("rich_text_ref"),
    responsibleReadAt: instantColumn("responsible_read_at"),
    important: booleanColumn("important").notNull(),
    authorIsExecutor: booleanColumn("author_is_executor").notNull(),
    authorIsClient: booleanColumn("author_is_client").notNull(),
    executorReadAt: instantColumn("executor_read_at"),
    clientReadAt: instantColumn("client_read_at"),
    images: jsonb("images").notNull(),
    sourceKey: text("source_key"),
  },
  (table) => [
    index("ix_comments_subject").on(
      table.tenantId,
      table.subjectKind,
      table.subjectId,
      table.commentedAt,
    ),
    index("ix_comments_parent").on(table.tenantId, table.parentId),
    uniqueIndex("ux_comments_source_key").on(table.tenantId, table.sourceKey),
    enumCheck("comments", table.visibility, COMMENT_VISIBILITIES),
    enumCheck("comments", table.subjectKind, COMMENT_SUBJECT_KINDS),
  ],
);

export const notes = pgTable(
  "notes",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => identityUsers.id, { onDelete: "cascade" }),
    ownerEmployeeId: uuid("owner_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    parentId: uuid("parent_id"),
    isFolder: booleanColumn("is_folder").notNull(),
    subjectKind: text("subject_kind"),
    subjectId: uuid("subject_id"),
    subjectPresentation: text("subject_presentation"),
    text: text("text").notNull(),
    richTextRef: text("rich_text_ref"),
    shared: booleanColumn("shared").notNull(),
    onDesktop: booleanColumn("on_desktop").notNull(),
    color: text("color"),
    presentation: text("presentation").notNull(),
    changedAt: instantColumn("changed_at").notNull(),
    sourceKey: text("source_key"),
  },
  (table) => [
    index("ix_notes_owner").on(table.tenantId, table.ownerUserId, table.changedAt),
    index("ix_notes_subject").on(table.tenantId, table.subjectKind, table.subjectId),
    enumCheck("notes", table.color, NOTE_COLORS),
  ],
);

export const reminders = pgTable(
  "reminders",
  {
    ...baseColumns(),
    ownerUserId: uuid("owner_user_id")
      .notNull()
      .references(() => identityUsers.id, { onDelete: "cascade" }),
    audienceKind: text("audience_kind").notNull(),
    audienceUserId: uuid("audience_user_id")
      .notNull()
      .references(() => identityUsers.id, { onDelete: "cascade" }),
    subjectKind: text("subject_kind"),
    subjectId: uuid("subject_id"),
    subjectPresentation: text("subject_presentation"),
    description: text("description").notNull(),
    dueAt: instantColumn("due_at"),
    eventAt: instantColumn("event_at").notNull(),
    mode: text("mode").notNull(),
    intervalMinutes: minutesColumn("interval_minutes"),
    sourceAttributeName: text("source_attribute_name"),
    scheduleRef: text("schedule_ref"),
    letterRef: text("letter_ref"),
    isSystem: booleanColumn("is_system").notNull(),
    status: text("status").notNull(),
    sentAt: instantColumn("sent_at"),
    cancelledAt: instantColumn("cancelled_at"),
    cancelledByActorId: uuid("cancelled_by_actor_id"),
    sourceKey: text("source_key"),
  },
  (table) => [
    index("ix_reminders_owner_due").on(table.tenantId, table.ownerUserId, table.dueAt),
    index("ix_reminders_status").on(table.tenantId, table.status, table.dueAt),
    enumCheck("reminders", table.audienceKind, REMINDER_AUDIENCE_KINDS),
    enumCheck("reminders", table.status, REMINDER_STATUSES),
    enumCheck("reminders", table.mode, REMINDER_MODES),
  ],
);

export const readReceipts = pgTable(
  "read_receipts",
  {
    ...baseColumns(),
    entityKind: text("entity_kind").notNull(),
    entityId: uuid("entity_id").notNull(),
    readerActorId: uuid("reader_actor_id").notNull(),
    readerKind: text("reader_kind").notNull(),
    readerRole: text("reader_role").notNull(),
    readAt: instantColumn("read_at").notNull(),
    sourceKey: text("source_key").notNull(),
  },
  (table) => [
    uniqueIndex("ux_read_receipts_entity_reader").on(
      table.tenantId,
      table.entityKind,
      table.entityId,
      table.readerActorId,
    ),
    index("ix_read_receipts_reader").on(table.tenantId, table.readerActorId, table.readAt),
    enumCheck("read_receipts", table.entityKind, READ_RECEIPT_ENTITY_KINDS),
    enumCheck("read_receipts", table.readerKind, COLLABORATION_ACTOR_KINDS),
    enumCheck("read_receipts", table.readerRole, READER_ROLES),
  ],
);

