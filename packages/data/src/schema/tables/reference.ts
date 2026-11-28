// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define canonical enum/code catalogues, dictionaries, predefined values and custom properties.
// SCOPE: Reference-data tables only; canonical rows are seeded from the M-014 source constants by the migration planner.
// DEPENDS: conventions.ts, seeds.ts.
// LINKS: docs/modules/M-014.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  enumCheck,
  integerColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import { CUSTOM_PROPERTY_TYPES } from "../../../../domain/src/reference-data/index";

export const REFERENCE_OWNER_KINDS = Object.freeze(["enum", "dictionary"] as const);

export const canonicalEnums = pgTable(
  "canonical_enums",
  {
    ...baseColumns(),
    name: text("name").notNull(),
    label: text("label").notNull(),
    sourceUuid: text("source_uuid").notNull(),
    ordinal: integerColumn("ordinal").notNull(),
  },
  (table) => [uniqueIndex("ux_canonical_enums_tenant_name").on(table.tenantId, table.name)],
);

export const canonicalEnumValues = pgTable(
  "canonical_enum_values",
  {
    ...baseColumns(),
    enumName: text("enum_name").notNull(),
    code: text("code").notNull(),
    label: text("label").notNull(),
    sourceUuid: text("source_uuid").notNull(),
    ordinal: integerColumn("ordinal").notNull(),
  },
  (table) => [
    uniqueIndex("ux_canonical_enum_values_code").on(table.tenantId, table.enumName, table.code),
    index("ix_canonical_enum_values_enum").on(table.tenantId, table.enumName, table.ordinal),
  ],
);

export const canonicalCodes = pgTable(
  "canonical_codes",
  {
    ...baseColumns(),
    codeSet: text("code_set").notNull(),
    code: text("code").notNull(),
    label: text("label").notNull(),
    sortOrder: integerColumn("sort_order").notNull(),
    sourceUuid: text("source_uuid"),
  },
  (table) => [
    uniqueIndex("ux_canonical_codes_code").on(table.tenantId, table.codeSet, table.code),
    index("ix_canonical_codes_set").on(table.tenantId, table.codeSet, table.sortOrder),
  ],
);

export const dictionaries = pgTable(
  "dictionaries",
  {
    ...baseColumns(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    enumName: text("enum_name"),
    ...softDeleteColumns(),
  },
  (table) => [uniqueIndex("ux_dictionaries_tenant_code").on(table.tenantId, table.code)],
);

export const dictionaryNodes = pgTable(
  "dictionary_nodes",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    dictionaryId: uuid("dictionary_id")
      .notNull()
      .references(() => dictionaries.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id"),
    code: text("code"),
    name: text("name").notNull(),
    label: text("label"),
    sortOrder: integerColumn("sort_order").notNull(),
    isRemoved: booleanColumn("is_removed").notNull(),
  },
  (table) => [
    index("ix_dictionary_nodes_dictionary").on(table.tenantId, table.dictionaryId, table.sortOrder),
    index("ix_dictionary_nodes_parent").on(table.tenantId, table.parentId),
  ],
);

export const predefinedValues = pgTable(
  "predefined_values",
  {
    ...baseColumns(),
    ownerKind: text("owner_kind").notNull(),
    ownerId: uuid("owner_id").notNull(),
    code: text("code").notNull(),
    label: text("label").notNull(),
    isRemoved: booleanColumn("is_removed").notNull(),
    sortOrder: integerColumn("sort_order").notNull(),
  },
  (table) => [
    uniqueIndex("ux_predefined_values_code").on(
      table.tenantId,
      table.ownerKind,
      table.ownerId,
      table.code,
    ),
    enumCheck("predefined_values", table.ownerKind, REFERENCE_OWNER_KINDS),
  ],
);

export const customPropertyDefinitions = pgTable(
  "custom_property_definitions",
  {
    ...baseColumns(),
    ownerKind: text("owner_kind").notNull(),
    ownerId: uuid("owner_id").notNull(),
    code: text("code").notNull(),
    label: text("label").notNull(),
    propertyType: text("property_type").notNull(),
    isRequired: booleanColumn("is_required").notNull(),
    options: jsonb("options"),
  },
  (table) => [
    uniqueIndex("ux_custom_property_definitions_code").on(
      table.tenantId,
      table.ownerKind,
      table.ownerId,
      table.code,
    ),
    enumCheck("custom_property_definitions", table.propertyType, CUSTOM_PROPERTY_TYPES),
  ],
);

export const customPropertyValues = pgTable(
  "custom_property_values",
  {
    ...baseColumns(),
    definitionId: uuid("definition_id")
      .notNull()
      .references(() => customPropertyDefinitions.id, { onDelete: "cascade" }),
    entityKind: text("entity_kind").notNull(),
    entityId: uuid("entity_id").notNull(),
    value: jsonb("value").notNull(),
  },
  (table) => [
    uniqueIndex("ux_custom_property_values_entity").on(
      table.tenantId,
      table.definitionId,
      table.entityKind,
      table.entityId,
    ),
    index("ix_custom_property_values_entity").on(table.tenantId, table.entityKind, table.entityId),
  ],
);
