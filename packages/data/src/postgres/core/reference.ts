// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Bind the M-014 hierarchical-dictionary, predefined-value and custom-property repositories to PostgreSQL.
// SCOPE: dictionaries/dictionary_nodes, predefined_values, custom_property_definitions/values and read-only canonical
//        enum/code lookups returning canonical identifiers. Catalogue validation stays in M-014.
// DEPENDS: M-002 PgClient/PgExecutor; M-014 repository ports and record shapes; node:crypto for deterministic owner ids.
// LINKS: docs/modules/M-061.xml; docs/modules/M-014.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createReferenceRepositories -> DictionaryRepository + PredefinedValueRepository + CustomPropertyRepository
// createCanonicalReferenceReader -> read-only canonical_enums/canonical_enum_values/canonical_codes queries
// dictionaryNameToId/readDictionary -> code<->name mapping used by M-014's string dictionary names
// predefinedOwnerId -> deterministic uuid mapping for M-014's textual owner names (M-060 owner_id is uuid)
// encodePredefinedLabel/decodePredefinedLabel -> valueId/valueName round-trip because predefined_values has no such columns
// KIND_DEFINITION_OWNER_ID -> sentinel owner_id for kind-wide custom-property definitions
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Adapt the three M-014 async ports without changing them.
// - dictionaries.code stores the M-014 dictionary name and dictionaries.name stores its label; nodes keep parent/order.
// - predefined_values has no value_id/value_name columns, so the adapter persists the pair inside the label with an
//   information-separator encoding (documented deferral: a schema column would be the clean fix). ownerKind/owner maps
//   to owner_kind plus a deterministic name-based uuid because owner_id is a uuid column.
// - custom_property_definitions are kind-wide in M-014 while the table requires owner_id; a fixed sentinel uuid marks
//   kind-level definitions, enumName lives in the options JSONB and values are keyed by entity kind/id.
// - Canonical enum/code reads return the canonical names, labels, ordinals and source UUIDs unchanged.
// - All statements are tenant-scoped, exact values are validated and logs stay marker-only.
// END_CHANGE_SUMMARY

import { createHash } from "node:crypto";
import {
  CUSTOM_PROPERTY_TYPES,
} from "../../../../domain/src/reference-data/index";
import type {
  CustomPropertyDefinitionRecord,
  CustomPropertyRepository,
  CustomPropertyType,
  CustomPropertyValueRecord,
  DictionaryNode,
  DictionaryRecord,
  DictionaryRepository,
  PredefinedOwnerKind,
  PredefinedValueRecord,
  PredefinedValueRepository,
} from "../../../../domain/src/reference-data/index";
import type { PgRow } from "../../foundation/index";
import { PostgresCoreInputError } from "./errors";
import {
  type CoreConnection,
  type CoreRepositoryOptions,
  type ResolvedCoreOptions,
  assertUuid,
  isUuid,
  optionalBoundedString,
  queryScoped,
  requireBoundedString,
  resolveCoreOptions,
  runScoped,
  toBoolean,
  toJsonValue,
  toTimestamp,
  toStringValue,
} from "./scope";

const CUSTOM_PROPERTY_TYPE_SET: ReadonlySet<string> = new Set(CUSTOM_PROPERTY_TYPES);
const LABEL_SEPARATOR = "\u001f";
/** Kind-level custom-property definitions carry no owner instance; M-060 requires an owner_id uuid. */
const KIND_DEFINITION_OWNER_ID = "00000000-0000-4000-8000-000000000000";

function requirePredefinedOwnerKind(value: unknown): PredefinedOwnerKind {
  if (value !== "enum" && value !== "dictionary") {
    throw new PostgresCoreInputError("The predefined owner kind is invalid.", {
      field: "ownerKind",
    });
  }
  return value;
}

export function predefinedOwnerId(ownerKind: PredefinedOwnerKind, owner: string): string {
  if (isUuid(owner)) {
    return owner;
  }
  const digest = createHash("sha256")
    .update(`${ownerKind}:${owner}`, "utf8")
    .digest("hex");
  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `4${digest.slice(13, 16)}`,
    `8${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join("-");
}

function encodePredefinedLabel(
  label: string,
  valueId: string,
  valueName: string,
): string {
  if (label.includes(LABEL_SEPARATOR) || valueId.includes(LABEL_SEPARATOR) ||
    valueName.includes(LABEL_SEPARATOR)) {
    throw new PostgresCoreInputError("A predefined value contains an unsupported separator.", {
      field: "label",
    });
  }
  return `${label}${LABEL_SEPARATOR}${valueId}${LABEL_SEPARATOR}${valueName}`;
}

function decodePredefinedLabel(raw: unknown): {
  readonly label: string;
  readonly valueId: string;
  readonly valueName: string;
} {
  const text = toStringValue(raw, "label");
  const parts = text.split(LABEL_SEPARATOR);
  if (parts.length === 3) {
    return {
      label: parts[0] ?? "",
      valueId: parts[1] ?? "",
      valueName: parts[2] ?? "",
    };
  }
  // A row written outside this adapter still round-trips its label; the target cannot be resolved.
  return { label: text, valueId: "", valueName: "" };
}

function requireCustomPropertyType(value: unknown): CustomPropertyType {
  if (typeof value !== "string" || !CUSTOM_PROPERTY_TYPE_SET.has(value)) {
    throw new PostgresCoreInputError("The custom property type is invalid.", {
      field: "property_type",
    });
  }
  return value as CustomPropertyType;
}

function mapPredefinedValue(row: PgRow): PredefinedValueRecord {
  const decoded = decodePredefinedLabel(row.label);
  const removed = toBoolean(row.is_removed, "is_removed");
  return Object.freeze({
    ownerKind: requirePredefinedOwnerKind(row.owner_kind),
    owner: toStringValue(row.owner_key, "owner_key"),
    code: requireBoundedString(row.code, "code", 128),
    valueId: decoded.valueId,
    valueName: decoded.valueName,
    label: decoded.label,
    createdAt: toTimestamp(row.created_at, "created_at"),
    removedAt: removed ? toTimestamp(row.updated_at, "updated_at") : null,
  });
}

function mapDefinition(row: PgRow): CustomPropertyDefinitionRecord {
  const options = toJsonValue(row.options, "options");
  const enumName = options !== null && typeof options === "object" && !Array.isArray(options)
    ? optionalBoundedString((options as Record<string, unknown>).enumName, "options.enumName", 128)
    : null;
  return Object.freeze({
    ownerKind: requireBoundedString(row.owner_kind, "owner_kind", 64),
    code: requireBoundedString(row.code, "code", 128),
    label: requireBoundedString(row.label, "label", 256),
    type: requireCustomPropertyType(row.property_type),
    required: toBoolean(row.is_required, "is_required"),
    enumName,
    createdAt: toTimestamp(row.created_at, "created_at"),
  });
}

function mapValue(row: PgRow): CustomPropertyValueRecord {
  const parsed = toJsonValue(row.value, "value");
  if (
    parsed !== null &&
    typeof parsed !== "string" &&
    typeof parsed !== "number" &&
    typeof parsed !== "boolean"
  ) {
    throw new PostgresCoreInputError("The stored custom property value is invalid.", {
      field: "value",
    });
  }
  return Object.freeze({
    ownerKind: requireBoundedString(row.owner_kind, "owner_kind", 64),
    ownerId: assertUuid(row.entity_id, "entity_id"),
    code: requireBoundedString(row.code, "code", 128),
    type: requireCustomPropertyType(row.property_type),
    value: parsed as string | number | boolean,
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

const VALUE_SELECT = `SELECT d.owner_kind, d.code, d.property_type, v.entity_id, v.value, v.updated_at
    FROM custom_property_values v
    JOIN custom_property_definitions d
      ON d.id = v.definition_id AND d.tenant_id = v.tenant_id`;

export interface ReferenceRepositories {
  readonly dictionaries: DictionaryRepository;
  readonly predefinedValues: PredefinedValueRepository;
  readonly customProperties: CustomPropertyRepository;
}

// START_BLOCK_REFERENCE_REPOSITORIES
export function createReferenceRepositories(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): ReferenceRepositories {
  const resolved = resolveCoreOptions(options);

  const dictionaries: DictionaryRepository = Object.freeze({
    getDictionary: async (name: string): Promise<DictionaryRecord | undefined> => {
      const code = requireBoundedString(name, "name", 128);
      return runScoped(connection, resolved, "dictionary", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, code, name, created_at FROM dictionaries
            WHERE tenant_id = $1 AND code = $2 AND is_deleted = false LIMIT 1`,
          [resolved.scope.tenantId, code],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return undefined;
        }
        return Object.freeze({
          name: toStringValue(row.code, "code"),
          label: requireBoundedString(row.name, "name", 256),
          createdAt: toTimestamp(row.created_at, "created_at"),
        });
      });
    },

    listDictionaries: async (): Promise<readonly DictionaryRecord[]> => {
      return runScoped(connection, resolved, "dictionary", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT code, name, created_at FROM dictionaries
            WHERE tenant_id = $1 AND is_deleted = false ORDER BY code`,
          [resolved.scope.tenantId],
        );
        return Object.freeze(
          result.rows.map((row) =>
            Object.freeze({
              name: toStringValue(row.code, "code"),
              label: requireBoundedString(row.name, "name", 256),
              createdAt: toTimestamp(row.created_at, "created_at"),
            })
          ),
        );
      });
    },

    saveDictionary: async (record: DictionaryRecord): Promise<void> => {
      const code = requireBoundedString(record.name, "name", 128);
      const label = requireBoundedString(record.label, "label", 256);
      await runScoped(connection, resolved, "dictionary", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO dictionaries (id, tenant_id, version, created_at, updated_at, code, name, is_deleted)
           VALUES ($1, $2, 1, $3, $4, $5, $6, false)
           ON CONFLICT (tenant_id, code)
           DO UPDATE SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at`,
          [
            assertUuid(resolved.ids(), "dictionary.id"),
            resolved.scope.tenantId,
            record.createdAt,
            record.createdAt,
            code,
            label,
          ],
        );
      });
    },

    getNode: async (
      dictionary: string,
      id: string,
    ): Promise<DictionaryNode | undefined> => {
      const code = requireBoundedString(dictionary, "dictionary", 128);
      const nodeId = assertUuid(id, "id");
      return runScoped(connection, resolved, "dictionaryNode", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT d.code AS dictionary_code, n.id, n.parent_id, n.label, n.sort_order
             FROM dictionary_nodes n
             JOIN dictionaries d ON d.id = n.dictionary_id AND d.tenant_id = n.tenant_id
            WHERE n.tenant_id = $1 AND d.code = $2 AND n.id = $3 AND n.is_removed = false
            LIMIT 1`,
          [resolved.scope.tenantId, code, nodeId],
        );
        const row = result.rows[0];
        return row === undefined ? undefined : mapNode(row);
      });
    },

    listNodes: async (dictionary: string): Promise<readonly DictionaryNode[]> => {
      const code = requireBoundedString(dictionary, "dictionary", 128);
      return runScoped(connection, resolved, "dictionaryNode", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT d.code AS dictionary_code, n.id, n.parent_id, n.label, n.sort_order
             FROM dictionary_nodes n
             JOIN dictionaries d ON d.id = n.dictionary_id AND d.tenant_id = n.tenant_id
            WHERE n.tenant_id = $1 AND d.code = $2 AND n.is_removed = false
            ORDER BY n.sort_order, n.id`,
          [resolved.scope.tenantId, code],
        );
        return Object.freeze(result.rows.map(mapNode));
      });
    },

    saveNode: async (node: DictionaryNode): Promise<void> => {
      const code = requireBoundedString(node.dictionary, "dictionary", 128);
      const nodeId = assertUuid(node.id, "id");
      const label = requireBoundedString(node.label, "label", 256);
      if (!Number.isSafeInteger(node.order)) {
        throw new PostgresCoreInputError("The node order is invalid.", { field: "order" });
      }
      await runScoped(connection, resolved, "dictionaryNode", async (executor) => {
        const dictionary = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id FROM dictionaries WHERE tenant_id = $1 AND code = $2 AND is_deleted = false LIMIT 1`,
          [resolved.scope.tenantId, code],
        );
        const dictionaryId = dictionary.rows[0]?.id;
        if (!isUuid(dictionaryId)) {
          throw new PostgresCoreInputError("The dictionary is not registered.", {
            entity: "dictionary",
            field: "dictionary",
          });
        }
        const parentId = node.parentId === null ? null : assertUuid(node.parentId, "parentId");
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO dictionary_nodes
             (id, tenant_id, version, created_at, updated_at, dictionary_id, parent_id, code, name, label, sort_order, is_removed)
           VALUES ($1, $2, 1, $3, $3, $4, $5, $6, $7, $8, $9, false)
           ON CONFLICT (id)
           DO UPDATE SET dictionary_id = EXCLUDED.dictionary_id, parent_id = EXCLUDED.parent_id,
                         code = EXCLUDED.code, name = EXCLUDED.name, label = EXCLUDED.label,
                         sort_order = EXCLUDED.sort_order, is_removed = false,
                         version = dictionary_nodes.version + 1, updated_at = EXCLUDED.updated_at`,
          [
            nodeId,
            resolved.scope.tenantId,
            nowIso(resolved),
            dictionaryId,
            parentId,
            nodeId,
            label,
            label,
            node.order,
          ],
        );
      });
    },

    deleteNode: async (dictionary: string, id: string): Promise<boolean> => {
      const code = requireBoundedString(dictionary, "dictionary", 128);
      const nodeId = assertUuid(id, "id");
      return runScoped(connection, resolved, "dictionaryNode", async (executor) => {
        const result = await executor.query(
          `DELETE FROM dictionary_nodes n
            USING dictionaries d
            WHERE n.tenant_id = $1 AND n.id = $2 AND d.id = n.dictionary_id
              AND d.tenant_id = n.tenant_id AND d.code = $3
            RETURNING n.id`,
          [resolved.scope.tenantId, nodeId, code],
        );
        return result.rows.length > 0;
      });
    },
  });

  const predefinedValues: PredefinedValueRepository = Object.freeze({
    get: async (
      ownerKind: PredefinedOwnerKind,
      owner: string,
      code: string,
    ): Promise<PredefinedValueRecord | undefined> => {
      const kind = requirePredefinedOwnerKind(ownerKind);
      const ownerId = predefinedOwnerId(kind, requireBoundedString(owner, "owner", 128));
      const presetCode = requireBoundedString(code, "code", 128);
      return runScoped(connection, resolved, "predefinedValue", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT owner_kind, code, label, is_removed, created_at, updated_at, $3::text AS owner_key
             FROM predefined_values
            WHERE tenant_id = $1 AND owner_kind = $2 AND owner_id = $3 AND code = $4
            LIMIT 1`,
          [resolved.scope.tenantId, kind, ownerId, presetCode],
        );
        const row = result.rows[0];
        return row === undefined ? undefined : mapPredefinedValue({ ...row, owner_key: owner });
      });
    },

    list: async (
      ownerKind: PredefinedOwnerKind,
      owner: string,
    ): Promise<readonly PredefinedValueRecord[]> => {
      const kind = requirePredefinedOwnerKind(ownerKind);
      const ownerName = requireBoundedString(owner, "owner", 128);
      const ownerId = predefinedOwnerId(kind, ownerName);
      return runScoped(connection, resolved, "predefinedValue", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT owner_kind, code, label, is_removed, created_at, updated_at
             FROM predefined_values
            WHERE tenant_id = $1 AND owner_kind = $2 AND owner_id = $3
            ORDER BY code`,
          [resolved.scope.tenantId, kind, ownerId],
        );
        return Object.freeze(
          result.rows.map((row) => mapPredefinedValue({ ...row, owner_key: ownerName })),
        );
      });
    },

    save: async (record: PredefinedValueRecord): Promise<void> => {
      const kind = requirePredefinedOwnerKind(record.ownerKind);
      const owner = requireBoundedString(record.owner, "owner", 128);
      const code = requireBoundedString(record.code, "code", 128);
      const label = requireBoundedString(record.label, "label", 256);
      const valueId = requireBoundedString(record.valueId, "valueId", 256);
      const valueName = requireBoundedString(record.valueName, "valueName", 256);
      const ownerId = predefinedOwnerId(kind, owner);
      const storedLabel = encodePredefinedLabel(label, valueId, valueName);
      const removed = record.removedAt !== null;
      await runScoped(connection, resolved, "predefinedValue", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO predefined_values
             (id, tenant_id, version, created_at, updated_at, owner_kind, owner_id, code, label, is_removed, sort_order)
           VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, 0)
           ON CONFLICT (tenant_id, owner_kind, owner_id, code)
           DO UPDATE SET label = EXCLUDED.label, is_removed = EXCLUDED.is_removed,
                         updated_at = EXCLUDED.updated_at, version = predefined_values.version + 1`,
          [
            assertUuid(resolved.ids(), "predefinedValue.id"),
            resolved.scope.tenantId,
            record.createdAt,
            record.removedAt ?? record.createdAt,
            kind,
            ownerId,
            code,
            storedLabel,
            removed,
          ],
        );
      });
    },
  });

  const customProperties: CustomPropertyRepository = Object.freeze({
    getDefinition: async (
      ownerKind: string,
      code: string,
    ): Promise<CustomPropertyDefinitionRecord | undefined> => {
      const kind = requireBoundedString(ownerKind, "ownerKind", 64);
      const propertyCode = requireBoundedString(code, "code", 128);
      return runScoped(connection, resolved, "customProperty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT owner_kind, code, label, property_type, is_required, options, created_at
             FROM custom_property_definitions
            WHERE tenant_id = $1 AND owner_kind = $2 AND owner_id = $3 AND code = $4
            LIMIT 1`,
          [resolved.scope.tenantId, kind, KIND_DEFINITION_OWNER_ID, propertyCode],
        );
        const row = result.rows[0];
        return row === undefined ? undefined : mapDefinition(row);
      });
    },

    listDefinitions: async (
      ownerKind: string,
    ): Promise<readonly CustomPropertyDefinitionRecord[]> => {
      const kind = requireBoundedString(ownerKind, "ownerKind", 64);
      return runScoped(connection, resolved, "customProperty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT owner_kind, code, label, property_type, is_required, options, created_at
             FROM custom_property_definitions
            WHERE tenant_id = $1 AND owner_kind = $2 AND owner_id = $3
            ORDER BY code`,
          [resolved.scope.tenantId, kind, KIND_DEFINITION_OWNER_ID],
        );
        return Object.freeze(result.rows.map(mapDefinition));
      });
    },

    saveDefinition: async (definition: CustomPropertyDefinitionRecord): Promise<void> => {
      const kind = requireBoundedString(definition.ownerKind, "ownerKind", 64);
      const code = requireBoundedString(definition.code, "code", 128);
      const label = requireBoundedString(definition.label, "label", 256);
      const type = requireCustomPropertyType(definition.type);
      const options = definition.enumName === null
        ? null
        : JSON.stringify({ enumName: definition.enumName });
      await runScoped(connection, resolved, "customProperty", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO custom_property_definitions
             (id, tenant_id, version, created_at, updated_at, owner_kind, owner_id, code, label, property_type, is_required, options)
           VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (tenant_id, owner_kind, owner_id, code)
           DO UPDATE SET label = EXCLUDED.label, property_type = EXCLUDED.property_type,
                         is_required = EXCLUDED.is_required, options = EXCLUDED.options,
                         updated_at = EXCLUDED.updated_at, version = custom_property_definitions.version + 1`,
          [
            assertUuid(resolved.ids(), "customPropertyDefinition.id"),
            resolved.scope.tenantId,
            definition.createdAt,
            definition.createdAt,
            kind,
            KIND_DEFINITION_OWNER_ID,
            code,
            label,
            type,
            definition.required,
            options,
          ],
        );
      });
    },

    deleteDefinition: async (ownerKind: string, code: string): Promise<boolean> => {
      const kind = requireBoundedString(ownerKind, "ownerKind", 64);
      const propertyCode = requireBoundedString(code, "code", 128);
      return runScoped(connection, resolved, "customProperty", async (executor) => {
        const result = await executor.query(
          `DELETE FROM custom_property_definitions
            WHERE tenant_id = $1 AND owner_kind = $2 AND owner_id = $3 AND code = $4
            RETURNING id`,
          [resolved.scope.tenantId, kind, KIND_DEFINITION_OWNER_ID, propertyCode],
        );
        return result.rows.length > 0;
      });
    },

    getValue: async (
      ownerKind: string,
      ownerId: string,
      code: string,
    ): Promise<CustomPropertyValueRecord | undefined> => {
      const kind = requireBoundedString(ownerKind, "ownerKind", 64);
      const entityId = assertUuid(ownerId, "ownerId");
      const propertyCode = requireBoundedString(code, "code", 128);
      return runScoped(connection, resolved, "customProperty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${VALUE_SELECT}
            WHERE v.tenant_id = $1 AND d.owner_kind = $2 AND v.entity_kind = $2
              AND v.entity_id = $3 AND d.code = $4
            LIMIT 1`,
          [resolved.scope.tenantId, kind, entityId, propertyCode],
        );
        const row = result.rows[0];
        return row === undefined ? undefined : mapValue(row);
      });
    },

    listValues: async (
      ownerKind: string,
      ownerId: string,
    ): Promise<readonly CustomPropertyValueRecord[]> => {
      const kind = requireBoundedString(ownerKind, "ownerKind", 64);
      const entityId = assertUuid(ownerId, "ownerId");
      return runScoped(connection, resolved, "customProperty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${VALUE_SELECT}
            WHERE v.tenant_id = $1 AND v.entity_kind = $2 AND v.entity_id = $3
            ORDER BY d.code`,
          [resolved.scope.tenantId, kind, entityId],
        );
        return Object.freeze(result.rows.map(mapValue));
      });
    },

    saveValue: async (value: CustomPropertyValueRecord): Promise<void> => {
      const kind = requireBoundedString(value.ownerKind, "ownerKind", 64);
      const entityId = assertUuid(value.ownerId, "ownerId");
      const code = requireBoundedString(value.code, "code", 128);
      if (
        typeof value.value !== "string" &&
        typeof value.value !== "boolean" &&
        !(typeof value.value === "number" && Number.isFinite(value.value))
      ) {
        throw new PostgresCoreInputError("The custom property value is invalid.", {
          field: "value",
        });
      }
      await runScoped(connection, resolved, "customProperty", async (executor) => {
        const definitionRows = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id FROM custom_property_definitions
            WHERE tenant_id = $1 AND owner_kind = $2 AND owner_id = $3 AND code = $4
            LIMIT 1`,
          [resolved.scope.tenantId, kind, KIND_DEFINITION_OWNER_ID, code],
        );
        const definition = definitionRows.rows[0]?.id;
        if (!isUuid(definition)) {
          throw new PostgresCoreInputError("The custom property definition is not registered.", {
            entity: "customPropertyDefinition",
            field: "code",
          });
        }
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO custom_property_values
             (id, tenant_id, version, created_at, updated_at, definition_id, entity_kind, entity_id, value)
           VALUES ($1, $2, 1, $3, $3, $4, $5, $6, $7)
           ON CONFLICT (tenant_id, definition_id, entity_kind, entity_id)
           DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at,
                         version = custom_property_values.version + 1`,
          [
            assertUuid(resolved.ids(), "customPropertyValue.id"),
            resolved.scope.tenantId,
            value.updatedAt,
            definition,
            kind,
            entityId,
            JSON.stringify(value.value),
          ],
        );
      });
    },

    deleteValuesForDefinition: async (ownerKind: string, code: string): Promise<number> => {
      const kind = requireBoundedString(ownerKind, "ownerKind", 64);
      const propertyCode = requireBoundedString(code, "code", 128);
      return runScoped(connection, resolved, "customProperty", async (executor) => {
        const result = await executor.query(
          `DELETE FROM custom_property_values v
            USING custom_property_definitions d
            WHERE v.tenant_id = $1 AND d.id = v.definition_id AND d.tenant_id = v.tenant_id
              AND d.owner_kind = $2 AND d.owner_id = $3 AND d.code = $4`,
          [resolved.scope.tenantId, kind, KIND_DEFINITION_OWNER_ID, propertyCode],
        );
        return result.rowCount ?? 0;
      });
    },

    deleteValuesForOwner: async (ownerKind: string, ownerId: string): Promise<number> => {
      const kind = requireBoundedString(ownerKind, "ownerKind", 64);
      const entityId = assertUuid(ownerId, "ownerId");
      return runScoped(connection, resolved, "customProperty", async (executor) => {
        const result = await executor.query(
          `DELETE FROM custom_property_values
            WHERE tenant_id = $1 AND entity_kind = $2 AND entity_id = $3`,
          [resolved.scope.tenantId, kind, entityId],
        );
        return result.rowCount ?? 0;
      });
    },
  });

  return Object.freeze({ dictionaries, predefinedValues, customProperties });
}
// END_BLOCK_REFERENCE_REPOSITORIES

function mapNode(row: PgRow): DictionaryNode {
  const order = Number(toTimestampLikeInteger(row.sort_order));
  return Object.freeze({
    dictionary: toStringValue(row.dictionary_code, "dictionary_code"),
    id: assertUuid(row.id, "id"),
    parentId: isUuid(row.parent_id) ? row.parent_id : null,
    label: requireBoundedString(row.label, "label", 256),
    order,
  });
}

function toTimestampLikeInteger(value: unknown): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new PostgresCoreInputError("The database returned an invalid integer.", {
      field: "sort_order",
    });
  }
  return number;
}

function nowIso(options: ResolvedCoreOptions): string {
  return toTimestamp(options.clock.now(), "now");
}

/* --------------------------------------------------------------------------------------------
 * Read-only canonical reference surface (canonical_enums / values / codes).
 * ------------------------------------------------------------------------------------------ */

export interface CanonicalEnumIdentifier {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly sourceUuid: string;
  readonly ordinal: number;
}

export interface CanonicalEnumValueIdentifier extends CanonicalEnumIdentifier {
  readonly enumName: string;
  readonly code: string;
}

export interface CanonicalCodeIdentifier {
  readonly id: string;
  readonly codeSet: string;
  readonly code: string;
  readonly label: string;
  readonly sortOrder: number;
  readonly sourceUuid: string | null;
}

export interface CanonicalReferenceReader {
  readonly listEnums: () => Promise<readonly CanonicalEnumIdentifier[]>;
  readonly listEnumValues: (enumName: string) => Promise<readonly CanonicalEnumValueIdentifier[]>;
  readonly listCodes: (codeSet: string) => Promise<readonly CanonicalCodeIdentifier[]>;
}

// START_BLOCK_CANONICAL_REFERENCE_READS
export function createCanonicalReferenceReader(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): CanonicalReferenceReader {
  const resolved = resolveCoreOptions(options);
  return Object.freeze({
    listEnums: async (): Promise<readonly CanonicalEnumIdentifier[]> => {
      return runScoped(connection, resolved, "canonicalEnum", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, name, label, source_uuid, ordinal FROM canonical_enums
            WHERE tenant_id = $1 ORDER BY ordinal, name`,
          [resolved.scope.tenantId],
        );
        return Object.freeze(
          result.rows.map((row) =>
            Object.freeze({
              id: assertUuid(row.id, "id"),
              name: toStringValue(row.name, "name"),
              label: requireBoundedString(row.label, "label", 256),
              sourceUuid: toStringValue(row.source_uuid, "source_uuid"),
              ordinal: toTimestampLikeInteger(row.ordinal),
            })
          ),
        );
      });
    },

    listEnumValues: async (
      enumName: string,
    ): Promise<readonly CanonicalEnumValueIdentifier[]> => {
      const name = requireBoundedString(enumName, "enumName", 128);
      return runScoped(connection, resolved, "canonicalEnumValue", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, enum_name, code, label, source_uuid, ordinal FROM canonical_enum_values
            WHERE tenant_id = $1 AND enum_name = $2 ORDER BY ordinal, code`,
          [resolved.scope.tenantId, name],
        );
        return Object.freeze(
          result.rows.map((row) =>
            Object.freeze({
              id: assertUuid(row.id, "id"),
              enumName: toStringValue(row.enum_name, "enum_name"),
              code: toStringValue(row.code, "code"),
              name: toStringValue(row.code, "code"),
              label: requireBoundedString(row.label, "label", 256),
              sourceUuid: toStringValue(row.source_uuid, "source_uuid"),
              ordinal: toTimestampLikeInteger(row.ordinal),
            })
          ),
        );
      });
    },

    listCodes: async (codeSet: string): Promise<readonly CanonicalCodeIdentifier[]> => {
      const set = requireBoundedString(codeSet, "codeSet", 128);
      return runScoped(connection, resolved, "canonicalCode", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, code_set, code, label, sort_order, source_uuid FROM canonical_codes
            WHERE tenant_id = $1 AND code_set = $2 ORDER BY sort_order, code`,
          [resolved.scope.tenantId, set],
        );
        return Object.freeze(
          result.rows.map((row) =>
            Object.freeze({
              id: assertUuid(row.id, "id"),
              codeSet: toStringValue(row.code_set, "code_set"),
              code: toStringValue(row.code, "code"),
              label: requireBoundedString(row.label, "label", 256),
              sortOrder: toTimestampLikeInteger(row.sort_order),
              sourceUuid: optionalBoundedString(row.source_uuid, "source_uuid", 64),
            })
          ),
        );
      });
    },
  });
}
// END_BLOCK_CANONICAL_REFERENCE_READS
