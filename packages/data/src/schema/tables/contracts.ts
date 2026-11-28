// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define contracts and effective-dated client, employee, partner and cloud rates.
// SCOPE: Contracts context tables only; rates are append-only history ordered by effective date.
// DEPENDS: conventions.ts, seeds.ts, clients, workforce.
// LINKS: docs/modules/M-013.xml
// END_MODULE_CONTRACT

import { index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  dateColumn,
  enumCheck,
  instantColumn,
  moneyColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import { CONTRACT_TYPES } from "../../../../domain/src/contracts/index";
import { counterparties, organizations } from "./clients";
import { employees } from "./workforce";

export const contracts = pgTable(
  "contracts",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    organizationId: uuid("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    contractType: text("contract_type").notNull(),
    number: text("number").notNull(),
    name: text("name").notNull(),
    signedOn: dateColumn("signed_on"),
    startsAt: instantColumn("starts_at"),
    endsAt: instantColumn("ends_at"),
    status: text("status").notNull(),
    currency: text("currency").notNull(),
    rate: moneyColumn("rate"),
    comment: text("comment"),
  },
  (table) => [
    uniqueIndex("ux_contracts_tenant_number").on(table.tenantId, table.number),
    index("ix_contracts_tenant_client").on(table.tenantId, table.clientId),
    index("ix_contracts_tenant_starts").on(table.tenantId, table.startsAt),
    enumCheck("contracts", table.contractType, CONTRACT_TYPES),
  ],
);

export const clientHourRates = pgTable(
  "client_hour_rates",
  {
    ...baseColumns(),
    contractId: uuid("contract_id")
      .notNull()
      .references(() => contracts.id, { onDelete: "cascade" }),
    effectiveDate: dateColumn("effective_date").notNull(),
    rate: moneyColumn("rate").notNull(),
    currency: text("currency").notNull(),
    comment: text("comment"),
  },
  (table) => [
    uniqueIndex("ux_client_hour_rates_contract_date").on(
      table.tenantId,
      table.contractId,
      table.effectiveDate,
    ),
    index("ix_client_hour_rates_effective").on(table.tenantId, table.effectiveDate),
  ],
);

export const employeeRates = pgTable(
  "employee_rates",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    effectiveDate: dateColumn("effective_date").notNull(),
    rate: moneyColumn("rate").notNull(),
    currency: text("currency").notNull(),
    comment: text("comment"),
  },
  (table) => [
    uniqueIndex("ux_employee_rates_employee_date").on(
      table.tenantId,
      table.employeeId,
      table.effectiveDate,
    ),
    index("ix_employee_rates_effective").on(table.tenantId, table.effectiveDate),
  ],
);

export const partnerRates = pgTable(
  "partner_rates",
  {
    ...baseColumns(),
    partnerId: uuid("partner_id").references(() => counterparties.id, { onDelete: "set null" }),
    partnerName: text("partner_name").notNull(),
    effectiveDate: dateColumn("effective_date").notNull(),
    rate: moneyColumn("rate").notNull(),
    currency: text("currency").notNull(),
    comment: text("comment"),
  },
  (table) => [
    index("ix_partner_rates_effective").on(table.tenantId, table.effectiveDate),
    index("ix_partner_rates_partner").on(table.tenantId, table.partnerId),
  ],
);

export const cloudPrices = pgTable(
  "cloud_prices",
  {
    ...baseColumns(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "cascade" }),
    effectiveDate: dateColumn("effective_date").notNull(),
    currency: text("currency").notNull(),
    cloudUserCost: moneyColumn("cloud_user_cost").notNull(),
    cloudWithinLimitCost: moneyColumn("cloud_within_limit_cost").notNull(),
    cloudOverLimitCost: moneyColumn("cloud_over_limit_cost").notNull(),
  },
  (table) => [
    uniqueIndex("ux_cloud_prices_client_date").on(
      table.tenantId,
      table.clientId,
      table.effectiveDate,
    ),
  ],
);
