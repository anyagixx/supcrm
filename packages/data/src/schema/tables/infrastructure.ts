// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define client systems, delivery teams, databases, servers, server accounts, services, cloud accounts and mailboxes.
// SCOPE: Infrastructure tables only; credentials are stored exclusively as opaque vault references.
// DEPENDS: conventions.ts, seeds.ts, clients, workforce.
// LINKS: docs/modules/M-012.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  enumCheck,
  instantColumn,
  integerColumn,
  moneyColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import { INFRASTRUCTURE_ENUM_VALUES } from "../../../../domain/src/infrastructure/index";
import { counterparties } from "./clients";
import { employees } from "./workforce";

const SYSTEM_TEAM_ROLES = Object.freeze(["deliveryTeam", "executor", "manager"] as const);

export const servers = pgTable(
  "servers",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    name: text("name").notNull(),
    description: text("description"),
    sourceCode: text("source_code"),
    ipAddress: text("ip_address").notNull(),
    isTest: booleanColumn("test").notNull(),
    administratorId: uuid("administrator_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    ownerKind: text("owner_kind"),
    cost: moneyColumn("cost"),
    maxUsers: integerColumn("max_users"),
    potentialRevenue: moneyColumn("potential_revenue"),
  },
  (table) => [
    index("ix_servers_tenant_name").on(table.tenantId, table.name),
    index("ix_servers_administrator").on(table.tenantId, table.administratorId),
    enumCheck("servers", table.ownerKind, INFRASTRUCTURE_ENUM_VALUES.serverOwner),
  ],
);

export const clientSystems = pgTable(
  "client_systems",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    parentId: uuid("parent_id"),
    isFolder: booleanColumn("is_folder").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    sourceCode: text("source_code"),
    releasePolicy: booleanColumn("release_policy").notNull(),
    storageLocation: text("storage_location").notNull(),
    /** Same-client guard is enforced by the M-012 service; the FK is deliberately app-level to avoid a table cycle. */
    primaryDatabaseId: uuid("primary_database_id"),
  },
  (table) => [
    index("ix_client_systems_tenant_client").on(table.tenantId, table.clientId),
    index("ix_client_systems_tenant_parent").on(table.tenantId, table.parentId),
    index("ix_client_systems_primary_database").on(table.tenantId, table.primaryDatabaseId),
  ],
);

export const systemTeamMembers = pgTable(
  "system_team_members",
  {
    ...baseColumns(),
    systemId: uuid("system_id")
      .notNull()
      .references(() => clientSystems.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    role: text("role").notNull(),
  },
  (table) => [
    uniqueIndex("ux_system_team_members").on(
      table.tenantId,
      table.systemId,
      table.employeeId,
      table.role,
    ),
    index("ix_system_team_members_employee").on(table.tenantId, table.employeeId),
    enumCheck("system_team_members", table.role, SYSTEM_TEAM_ROLES),
  ],
);

export const databases = pgTable(
  "databases",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    systemId: uuid("system_id")
      .notNull()
      .references(() => clientSystems.id, { onDelete: "restrict" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description"),
    sourceCode: text("source_code"),
    databasePath: text("database_path"),
    lastDataLoadAt: instantColumn("last_data_load_at"),
    production: booleanColumn("production").notNull(),
    fileBased: booleanColumn("file_based").notNull(),
    serverName: text("server_name"),
    databaseNameOnServer: text("database_name_on_server"),
    webPublicationAddress: text("web_publication_address"),
    logRetention: text("log_retention"),
    /** Opaque per-user credential references; the original dump tabular section is a value object. */
    users: jsonb("users").notNull(),
  },
  (table) => [
    index("ix_databases_tenant_system").on(table.tenantId, table.systemId),
    index("ix_databases_tenant_client").on(table.tenantId, table.clientId),
    index("ix_databases_server").on(table.tenantId, table.serverId),
    enumCheck("databases", table.logRetention, INFRASTRUCTURE_ENUM_VALUES.logRetention),
  ],
);

export const serverAccounts = pgTable(
  "server_accounts",
  {
    ...baseColumns(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "cascade" }),
    login: text("login").notNull(),
    passwordRef: text("password_ref"),
    employeeId: uuid("employee_id").references(() => employees.id, { onDelete: "set null" }),
    role: text("role"),
    startsAt: instantColumn("starts_at"),
    endsAt: instantColumn("ends_at"),
  },
  (table) => [
    uniqueIndex("ux_server_accounts_login").on(table.tenantId, table.serverId, table.login),
    index("ix_server_accounts_employee").on(table.tenantId, table.employeeId),
  ],
);

export const services = pgTable(
  "services",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description"),
    address: text("address").notNull(),
    login: text("login"),
    passwordRef: text("password_ref"),
    administratorId: uuid("administrator_id").references(() => employees.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    index("ix_services_tenant_client").on(table.tenantId, table.clientId),
    index("ix_services_administrator").on(table.tenantId, table.administratorId),
  ],
);

export const cloudAccounts = pgTable(
  "cloud_accounts",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    serverId: uuid("server_id")
      .notNull()
      .references(() => servers.id, { onDelete: "restrict" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description"),
    clientEmployeeLabel: text("client_employee_label"),
    /** Employee or client-employee actor id; polymorphic by design in M-012. */
    userId: uuid("user_id").notNull(),
    login: text("login").notNull(),
    passwordRef: text("password_ref"),
    active: booleanColumn("active").notNull(),
    right: text("right"),
    rights: jsonb("rights").notNull(),
    startsAt: instantColumn("starts_at").notNull(),
    endsAt: instantColumn("ends_at"),
    paidByOtherAccountId: uuid("paid_by_other_account_id"),
    technical: booleanColumn("technical").notNull(),
  },
  (table) => [
    index("ix_cloud_accounts_tenant_client").on(table.tenantId, table.clientId),
    index("ix_cloud_accounts_server").on(table.tenantId, table.serverId),
    enumCheck("cloud_accounts", table.right, INFRASTRUCTURE_ENUM_VALUES.serverRight),
  ],
);

export const mailboxes = pgTable(
  "mailboxes",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    name: text("name").notNull(),
    description: text("description"),
    email: text("email").notNull(),
    internetMailTimeout: integerColumn("internet_mail_timeout"),
    imap: jsonb("imap"),
    pop3: jsonb("pop3"),
    smtp: jsonb("smtp"),
  },
  (table) => [uniqueIndex("ux_mailboxes_tenant_email").on(table.tenantId, table.email)],
);
