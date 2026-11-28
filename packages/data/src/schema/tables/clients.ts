// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define counterparties, organizations, contact information, contacts and client employees.
// SCOPE: Client directory tables only; tax identifiers and personal data are stored, never logged.
// DEPENDS: conventions.ts, workforce and identity tables.
// LINKS: docs/modules/M-010.xml
// END_MODULE_CONTRACT

import { index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  integerColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import { employees } from "./workforce";
import { identityUsers } from "./identity";

export const counterparties = pgTable(
  "counterparties",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    sourceCode: text("source_code"),
    sourceNumber: text("source_number"),
    parentId: uuid("parent_id"),
    ownerId: uuid("owner_id").references(() => employees.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    fullName: text("full_name"),
    isFolder: booleanColumn("is_folder").notNull(),
    inn: text("inn"),
    kpp: text("kpp"),
    ogrn: text("ogrn"),
    okpo: text("okpo"),
    legalAddress: text("legal_address"),
    actualAddress: text("actual_address"),
    postalAddress: text("postal_address"),
    passport: text("passport"),
    generalDirector: text("general_director"),
    positionRef: text("position_ref"),
    bankName: text("bank_name"),
    bik: text("bik"),
    settlementAccount: text("settlement_account"),
    correspondentAccount: text("correspondent_account"),
    comment: text("comment"),
    isBuyer: booleanColumn("is_buyer").notNull(),
    isSupplier: booleanColumn("is_supplier").notNull(),
    isDealer: booleanColumn("is_dealer").notNull(),
  },
  (table) => [
    uniqueIndex("ux_counterparties_tenant_source_code").on(table.tenantId, table.sourceCode),
    index("ix_counterparties_tenant_parent").on(table.tenantId, table.parentId),
    index("ix_counterparties_tenant_name").on(table.tenantId, table.name),
    index("ix_counterparties_owner").on(table.tenantId, table.ownerId),
  ],
);

export const organizations = pgTable(
  "organizations",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    counterpartyId: uuid("counterparty_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "cascade" }),
    sourceCode: text("source_code"),
    prefix: text("prefix"),
    name: text("name").notNull(),
    fullName: text("full_name"),
    inn: text("inn"),
    kpp: text("kpp"),
    ogrn: text("ogrn"),
    generalDirector: text("general_director"),
    positionRef: text("position_ref"),
    bankName: text("bank_name"),
    bik: text("bik"),
    settlementAccount: text("settlement_account"),
    correspondentAccount: text("correspondent_account"),
  },
  (table) => [
    index("ix_organizations_tenant_counterparty").on(table.tenantId, table.counterpartyId),
    index("ix_organizations_tenant_name").on(table.tenantId, table.name),
  ],
);

export const organizationContactInformation = pgTable(
  "organization_contact_information",
  {
    ...baseColumns(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    value: text("value").notNull(),
    label: text("label"),
    isPrimary: booleanColumn("is_primary").notNull(),
    sortOrder: integerColumn("sort_order").notNull(),
  },
  (table) => [
    index("ix_organization_contact_information_org").on(table.tenantId, table.organizationId),
  ],
);

export const contacts = pgTable(
  "contacts",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    counterpartyId: uuid("counterparty_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "cascade" }),
    lastName: text("last_name").notNull(),
    firstName: text("first_name").notNull(),
    middleName: text("middle_name"),
    phone: text("phone"),
    mailboxRef: text("mailbox_ref"),
    comment: text("comment"),
  },
  (table) => [
    index("ix_contacts_tenant_counterparty").on(table.tenantId, table.counterpartyId),
  ],
);

export const clientEmployees = pgTable(
  "client_employees",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    counterpartyId: uuid("counterparty_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => identityUsers.id, { onDelete: "set null" }),
    lastName: text("last_name").notNull(),
    firstName: text("first_name").notNull(),
    middleName: text("middle_name"),
    phone: text("phone"),
    mobilePhone: text("mobile_phone"),
    mailboxRef: text("mailbox_ref"),
    positionRef: text("position_ref"),
  },
  (table) => [
    index("ix_client_employees_tenant_counterparty").on(table.tenantId, table.counterpartyId),
    index("ix_client_employees_user").on(table.tenantId, table.userId),
  ],
);
