// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define users, roles, grants and revocable server-side sessions for the identity bounded context.
// SCOPE: Identity tables only; password hashes and CSRF hashes are stored as opaque digests, never raw secrets.
// DEPENDS: conventions.ts.
// LINKS: docs/modules/M-003.xml
// END_MODULE_CONTRACT

import { index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  countColumn,
  enumCheck,
  instantColumn,
} from "../conventions";

export const IDENTITY_GRANT_SUBJECT_KINDS = Object.freeze(["user", "role"] as const);
export const IDENTITY_GRANT_EFFECTS = Object.freeze(["allow", "deny"] as const);

export const identityRoles = pgTable(
  "identity_roles",
  {
    ...baseColumns(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    isSystem: booleanColumn("is_system").notNull(),
  },
  (table) => [uniqueIndex("ux_identity_roles_tenant_code").on(table.tenantId, table.code)],
);

export const identityUsers = pgTable(
  "identity_users",
  {
    ...baseColumns(),
    kind: text("kind").notNull(),
    employerId: uuid("employer_id"),
    login: text("login").notNull(),
    passwordHash: text("password_hash").notNull(),
    disabled: booleanColumn("disabled").notNull(),
    accessVersion: countColumn("access_version").notNull(),
    lastLoginAt: instantColumn("last_login_at"),
  },
  (table) => [
    uniqueIndex("ux_identity_users_tenant_login").on(table.tenantId, table.login),
    index("ix_identity_users_tenant_kind").on(table.tenantId, table.kind),
  ],
);

export const identityUserRoles = pgTable(
  "identity_user_roles",
  {
    ...baseColumns(),
    userId: uuid("user_id")
      .notNull()
      .references(() => identityUsers.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => identityRoles.id, { onDelete: "restrict" }),
    assignedAt: instantColumn("assigned_at").notNull(),
  },
  (table) => [
    uniqueIndex("ux_identity_user_roles").on(table.tenantId, table.userId, table.roleId),
    index("ix_identity_user_roles_role").on(table.tenantId, table.roleId),
  ],
);

export const identityGrants = pgTable(
  "identity_grants",
  {
    ...baseColumns(),
    subjectKind: text("subject_kind").notNull(),
    subjectId: uuid("subject_id").notNull(),
    permission: text("permission").notNull(),
    effect: text("effect").notNull(),
  },
  (table) => [
    uniqueIndex("ux_identity_grants_subject_permission").on(
      table.tenantId,
      table.subjectKind,
      table.subjectId,
      table.permission,
    ),
    enumCheck("identity_grants", table.subjectKind, IDENTITY_GRANT_SUBJECT_KINDS),
    enumCheck("identity_grants", table.effect, IDENTITY_GRANT_EFFECTS),
  ],
);

export const identitySessions = pgTable(
  "identity_sessions",
  {
    ...baseColumns(),
    tokenHash: text("token_hash").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => identityUsers.id, { onDelete: "cascade" }),
    csrfTokenHash: text("csrf_token_hash").notNull(),
    accessVersion: countColumn("access_version").notNull(),
    expiresAt: instantColumn("expires_at").notNull(),
    revokedAt: instantColumn("revoked_at"),
    rotatedAt: instantColumn("rotated_at"),
    rotatedFromTokenHash: text("rotated_from_token_hash"),
  },
  (table) => [
    uniqueIndex("ux_identity_sessions_token").on(table.tenantId, table.tokenHash),
    index("ix_identity_sessions_user").on(table.tenantId, table.userId, table.expiresAt),
  ],
);
