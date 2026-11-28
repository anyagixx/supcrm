// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Parse the SUP metadata dump and build a complete, traceable, secret-free crosswalk.
// SCOPE: Direct ConfigVersions/Metadata children, configuration identity, ordered rules, validation, and deterministic serialization.
// DEPENDS: M-001 runtime conventions; fast-xml-parser; docs/graph-index.xml; read-only sup_conf_xml evidence.
// LINKS: docs/modules/M-005.xml; docs/verification/V-M-005.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// parseSupDump -> direct 621-object inventory plus opaque secret references
// buildCoverageManifest -> classified, module-validated, deterministically ordered manifest
// validateCrosswalk -> coverage, uniqueness, policy, module, and source-path validation
// serializeCoverageManifest -> byte-stable JSON output
// buildSecretReferenceSidecar -> restricted secret-reference-only output
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Parse only direct ConfigVersions/Metadata children with exactly one name separator.
// - Preserve configuration identity and repository-relative source paths for all 621 objects.
// - Apply fail-closed ordered mappings and validate every target against the governed graph.
// - Keep credential values and raw XML payloads out of manifests, sidecars, errors, and logs.
// - Emit opaque deterministic secretRef identifiers only in a restricted sidecar.
// - Enforce exact coverage, uniqueness, summary totals, and byte-identical serialization.
// - Reject unsupported validation fields and require exact approved-rule ownership.
// - Serialize only allowlisted manifest and sidecar properties in canonical order.
// END_CHANGE_SUMMARY

import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import {
  resolveCrosswalkRule,
  type MetadataClassification,
} from "./rules";

export const METADATA_CROSSWALK_SCHEMA_VERSION = "1.0.0" as const;
export const SUP_METADATA_OBJECT_COUNT = 621;

export const METADATA_CROSSWALK_LOG_MARKERS = Object.freeze({
  parseSupDump:
    "[MetadataCrosswalk][parseSupDump][BLOCK_PARSE_METADATA]",
  validateCrosswalk:
    "[MetadataCrosswalk][validateCrosswalk][BLOCK_VALIDATE_COVERAGE]",
});

export type MetadataCrosswalkErrorCode =
  | "METADATACROSSWALK_INVALID_INPUT"
  | "METADATACROSSWALK_POLICY_VIOLATION";

export class MetadataCrosswalkError extends Error {
  readonly code: MetadataCrosswalkErrorCode;
  readonly field: string | undefined;

  constructor(
    code: MetadataCrosswalkErrorCode,
    message: string,
    field?: string,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = field;
  }
}

export class InvalidMetadataCrosswalkInputError extends MetadataCrosswalkError {
  constructor(field: string, message: string) {
    super("METADATACROSSWALK_INVALID_INPUT", message, field);
  }
}

export class MetadataCrosswalkPolicyViolationError extends MetadataCrosswalkError {
  constructor(field: string, message: string) {
    super("METADATACROSSWALK_POLICY_VIOLATION", message, field);
  }
}

export interface MetadataCrosswalkLogger {
  readonly info: (message: string) => void;
}

export interface SupConfigurationIdentity {
  readonly name: string;
  readonly uuid: string;
  readonly version: string;
}

export interface SupMetadataObject {
  readonly metadataType: string;
  readonly nameRu: string;
  readonly uuid: string;
  readonly sourcePath: string;
}

export interface MetadataSecretReference {
  readonly sourcePath: string;
  readonly secretRef: string;
}

export interface ParsedSupDump {
  readonly configuration: SupConfigurationIdentity;
  readonly objects: readonly SupMetadataObject[];
  readonly secretRefs: readonly MetadataSecretReference[];
}

export interface ParseSupDumpInput {
  readonly configDumpXml: string;
  readonly configurationXml: string;
  readonly logger?: MetadataCrosswalkLogger;
}

export interface MetadataCrosswalkObject {
  readonly metadataType: string;
  readonly nameRu: string;
  readonly uuid: string;
  readonly sourcePath: string;
  readonly targetModule: string;
  readonly classification: MetadataClassification;
  readonly ruleId: string;
  readonly approvalRef?: string;
}

export interface MetadataCrosswalkSummary {
  readonly total: number;
  readonly unclassified: number;
  readonly approvedExclusions: number;
}

export interface MetadataCrosswalkManifest {
  readonly schemaVersion: typeof METADATA_CROSSWALK_SCHEMA_VERSION;
  readonly configuration: SupConfigurationIdentity;
  readonly objects: readonly MetadataCrosswalkObject[];
  readonly summary: MetadataCrosswalkSummary;
}

export interface BuildCoverageManifestInput {
  readonly parsed: ParsedSupDump;
  readonly graphIndexXml: string;
}

export interface ValidateCrosswalkInput {
  readonly manifest: MetadataCrosswalkManifest;
  readonly graphIndexXml: string;
}

export interface MetadataCrosswalkValidation {
  readonly valid: true;
  readonly total: number;
  readonly unclassified: number;
  readonly approvedExclusions: number;
}

export interface MetadataSecretReferenceSidecar {
  readonly schemaVersion: typeof METADATA_CROSSWALK_SCHEMA_VERSION;
  readonly configuration: SupConfigurationIdentity;
  readonly secretRefs: readonly MetadataSecretReference[];
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODULE_ID_PATTERN = /^M-[A-Za-z0-9][A-Za-z0-9_-]*$/;
const SECRET_ATTRIBUTE_NAME_PATTERN =
  /password|passwd|pwd|token|secret|парол|токен|секрет/iu;
const CLASSIFICATIONS: ReadonlySet<string> = new Set([
  "port",
  "platform-replacement",
  "approved-exclusion",
]);

const SOURCE_DIRECTORIES: Readonly<Record<string, string>> = Object.freeze({
  AccumulationRegister: "AccumulationRegisters",
  Catalog: "Catalogs",
  ChartOfCharacteristicTypes: "ChartsOfCharacteristicTypes",
  CommandGroup: "CommandGroups",
  CommonCommand: "CommonCommands",
  CommonForm: "CommonForms",
  CommonModule: "CommonModules",
  CommonPicture: "CommonPictures",
  CommonTemplate: "CommonTemplates",
  Constant: "Constants",
  DataProcessor: "DataProcessors",
  Document: "Documents",
  DocumentJournal: "DocumentJournals",
  Enum: "Enums",
  EventSubscription: "EventSubscriptions",
  FilterCriterion: "FilterCriteria",
  FunctionalOption: "FunctionalOptions",
  InformationRegister: "InformationRegisters",
  Language: "Languages",
  Report: "Reports",
  Role: "Roles",
  ScheduledJob: "ScheduledJobs",
  SessionParameter: "SessionParameters",
  Style: "Styles",
  StyleItem: "StyleItems",
  Subsystem: "Subsystems",
});

const XML_PARSER_OPTIONS = Object.freeze({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSTags: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: false,
  htmlEntities: false,
});

function failInvalid(field: string, requirement: string): never {
  throw new InvalidMetadataCrosswalkInputError(
    field,
    `${field} ${requirement}`,
  );
}

function failPolicy(field: string, requirement: string): never {
  throw new MetadataCrosswalkPolicyViolationError(
    field,
    `${field} ${requirement}`,
  );
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function requireAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  if (Object.keys(record).some((key) => !allowed.includes(key))) {
    failInvalid(field, "contains unsupported fields.");
  }
}

function requireArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  return value;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    failInvalid(field, "must be a non-empty string.");
  }
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function requireUuid(value: unknown, field: string): string {
  const uuid = requireString(value, field);
  if (!UUID_PATTERN.test(uuid)) {
    failInvalid(field, "must be a canonical UUID.");
  }
  return uuid;
}

function requireAttribute(
  record: Record<string, unknown>,
  attribute: string,
  field: string,
): string {
  return requireString(record[`@_${attribute}`], `${field}.${attribute}`);
}

function requireSafeMetadataName(value: unknown, field: string): string {
  const name = requireString(value, field);
  if (
    name.trim() !== name ||
    name.includes(".") ||
    name.includes("/") ||
    name.includes("\\") ||
    /[\u0000-\u001f\u007f]/u.test(name)
  ) {
    failInvalid(field, "must be a safe metadata name without path separators.");
  }
  return name;
}

function requireNonNegativeInteger(
  value: unknown,
  field: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    failInvalid(field, "must be a non-negative safe integer.");
  }
  return value;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareMetadataObjects(
  left: SupMetadataObject,
  right: SupMetadataObject,
): number {
  return (
    compareText(left.metadataType, right.metadataType) ||
    compareText(left.nameRu, right.nameRu) ||
    compareText(left.uuid, right.uuid)
  );
}

function compareCrosswalkObjects(
  left: MetadataCrosswalkObject,
  right: MetadataCrosswalkObject,
): number {
  return (
    compareText(left.metadataType, right.metadataType) ||
    compareText(left.nameRu, right.nameRu) ||
    compareText(left.uuid, right.uuid)
  );
}

function compareSecretReferences(
  left: MetadataSecretReference,
  right: MetadataSecretReference,
): number {
  return (
    compareText(left.sourcePath, right.sourcePath) ||
    compareText(left.secretRef, right.secretRef)
  );
}

function parseXml(xml: string, field: string): Record<string, unknown> {
  if (typeof xml !== "string" || xml.trim().length === 0) {
    failInvalid(field, "must be a non-empty XML document.");
  }

  try {
    const parser = new XMLParser(XML_PARSER_OPTIONS);
    return requireRecord(parser.parse(xml), field);
  } catch (error) {
    if (error instanceof MetadataCrosswalkError) {
      throw error;
    }
    // Deliberately omit parser messages: they can contain source snippets or values.
    failInvalid(field, "must be well-formed XML.");
  }
}

function parseConfigurationIdentity(
  configurationXml: string,
): SupConfigurationIdentity {
  const root = parseXml(configurationXml, "configurationXml");
  const metadataObject = requireRecord(root.MetaDataObject, "configurationXml.MetaDataObject");
  const configuration = requireRecord(
    metadataObject.Configuration,
    "configurationXml.MetaDataObject.Configuration",
  );
  const properties = requireRecord(
    configuration.Properties,
    "configurationXml.MetaDataObject.Configuration.Properties",
  );

  return {
    name: requireString(
      properties.Name,
      "configurationXml.MetaDataObject.Configuration.Properties.Name",
    ),
    uuid: requireUuid(
      requireAttribute(
        configuration,
        "uuid",
        "configurationXml.MetaDataObject.Configuration",
      ),
      "configurationXml.MetaDataObject.Configuration.uuid",
    ),
    version: requireString(
      properties.Version,
      "configurationXml.MetaDataObject.Configuration.Properties.Version",
    ),
  };
}

function sourcePathFor(metadataType: string, nameRu: string): string {
  if (metadataType === "Configuration") {
    if (nameRu !== "SUP") {
      failInvalid("objects.Configuration", "must name the SUP configuration.");
    }
    return "sup_conf_xml/Configuration.xml";
  }

  const directory = SOURCE_DIRECTORIES[metadataType];
  if (directory === undefined) {
    failInvalid("objects.metadataType", `has no source directory for ${metadataType}.`);
  }
  return `sup_conf_xml/${directory}/${nameRu}.xml`;
}

function isSafeRepositoryRelativePath(path: string): boolean {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.startsWith("\\") ||
    /^[A-Za-z]:[\\/]/u.test(path) ||
    path.includes("\\") ||
    /[\u0000-\u001f\u007f]/u.test(path)
  ) {
    return false;
  }

  const segments = path.split("/");
  return segments.every(
    (segment) => segment.length > 0 && segment !== "." && segment !== "..",
  );
}

// START_CONTRACT: parseSupDump
// INPUT: ConfigDumpInfo XML, Configuration XML, and an optional count-only logger.
// OUTPUT: configuration identity, exactly 621 unique direct objects, and opaque secret references.
// ERROR: METADATACROSSWALK_INVALID_INPUT for malformed, incomplete, duplicate, or mismatched input.
// INVARIANT: Nested Attribute/Form/TabularSection/Predefined/ObjectModule records never become objects.
// START_BLOCK_PARSE_METADATA
export function parseSupDump(input: ParseSupDumpInput): ParsedSupDump {
  const inputRecord = requireRecord(input, "input");
  const configDumpXml = requireString(inputRecord.configDumpXml, "input.configDumpXml");
  const configurationXml = requireString(
    inputRecord.configurationXml,
    "input.configurationXml",
  );
  const loggerValue = inputRecord.logger;
  const logger = loggerValue === undefined
    ? undefined
    : requireRecord(loggerValue, "input.logger") as unknown as MetadataCrosswalkLogger;

  const configuration = parseConfigurationIdentity(configurationXml);
  const root = parseXml(configDumpXml, "configDumpXml");
  const configDumpInfo = requireRecord(root.ConfigDumpInfo, "configDumpXml.ConfigDumpInfo");
  const configVersions = requireRecord(
    configDumpInfo.ConfigVersions,
    "configDumpXml.ConfigDumpInfo.ConfigVersions",
  );
  const metadataValue = configVersions.Metadata;
  const directMetadata = Array.isArray(metadataValue)
    ? metadataValue
    : metadataValue === undefined
      ? []
      : [metadataValue];
  const rawMetadata: Record<string, unknown>[] = [];

  for (const [index, rawValue] of directMetadata.entries()) {
    const field = `configDumpXml.ConfigVersions.Metadata[${index}]`;
    const raw = requireRecord(rawValue, field);
    const fullName = requireAttribute(raw, "name", field);
    if (fullName.split(".").length === 2) {
      rawMetadata.push(raw);
    }
  }

  if (rawMetadata.length !== SUP_METADATA_OBJECT_COUNT) {
    failInvalid(
      "configDumpXml.ConfigVersions.Metadata",
      `must contain exactly ${SUP_METADATA_OBJECT_COUNT} eligible direct children; received ${rawMetadata.length}.`,
    );
  }

  const objects: SupMetadataObject[] = [];
  const secretRefs: MetadataSecretReference[] = [];
  const names = new Set<string>();
  const uuids = new Set<string>();
  let configurationObjects = 0;

  for (const [index, rawValue] of rawMetadata.entries()) {
    const field = `configDumpXml.ConfigVersions.Metadata[${index}]`;
    const raw = requireRecord(rawValue, field);
    const fullName = requireAttribute(raw, "name", field);
    const parts = fullName.split(".");
    if (parts.length !== 2) {
      failInvalid(`${field}.name`, "must contain exactly one dot.");
    }

    const metadataType = requireString(parts[0], `${field}.name.metadataType`);
    const nameRu = requireSafeMetadataName(parts[1], `${field}.name.nameRu`);
    const uuid = requireUuid(requireAttribute(raw, "id", field), `${field}.id`);
    const sourcePath = sourcePathFor(metadataType, nameRu);

    if (names.has(fullName)) {
      failInvalid(`${field}.name`, `duplicates metadata object ${fullName}.`);
    }
    if (uuids.has(uuid)) {
      failInvalid(`${field}.id`, `duplicates metadata UUID ${uuid}.`);
    }
    names.add(fullName);
    uuids.add(uuid);

    const object: SupMetadataObject = {
      metadataType,
      nameRu,
      uuid,
      sourcePath,
    };
    objects.push(object);
    secretRefs.push(...collectSecretReferences(raw, object, configuration.uuid));

    if (metadataType === "Configuration") {
      configurationObjects += 1;
      if (nameRu !== configuration.name || uuid !== configuration.uuid) {
        failInvalid(
          field,
          "must match the Configuration.xml name and UUID.",
        );
      }
    }
  }

  if (configurationObjects !== 1) {
    failInvalid(
      "configDumpXml.ConfigVersions.Metadata",
      "must contain exactly one Configuration.SUP object.",
    );
  }

  const uniqueSecretRefs = new Map<string, MetadataSecretReference>();
  for (const reference of secretRefs) {
    uniqueSecretRefs.set(
      `${reference.sourcePath}\u0000${reference.secretRef}`,
      reference,
    );
  }

  const result: ParsedSupDump = {
    configuration,
    objects: [...objects].sort(compareMetadataObjects),
    secretRefs: [...uniqueSecretRefs.values()].sort(compareSecretReferences),
  };

  if (logger !== undefined && typeof logger.info !== "function") {
    failInvalid("input.logger.info", "must be a function when a logger is supplied.");
  }
  logger?.info(
    `${METADATA_CROSSWALK_LOG_MARKERS.parseSupDump} direct=${objects.length} secretRefs=${result.secretRefs.length}`,
  );

  return result;
}
// END_BLOCK_PARSE_METADATA
// END_CONTRACT: parseSupDump

function collectSecretReferences(
  rawMetadata: Record<string, unknown>,
  object: SupMetadataObject,
  configurationUuid: string,
): MetadataSecretReference[] {
  const references: MetadataSecretReference[] = [];

  const visit = (value: unknown, field: string): void => {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => visit(entry, `${field}[${index}]`));
      return;
    }
    if (value === null || typeof value !== "object") {
      return;
    }

    const record = value as Record<string, unknown>;
    const nestedName = optionalString(record["@_name"]);
    if (nestedName !== undefined) {
      const parts = nestedName.split(".");
      const attributeName = parts[parts.length - 1];
      if (
        parts.includes("Attribute") &&
        attributeName !== undefined &&
        SECRET_ATTRIBUTE_NAME_PATTERN.test(attributeName)
      ) {
        const nestedId = requireUuid(
          requireAttribute(record, "id", field),
          `${field}.id`,
        );
        const digest = createHash("sha256")
          .update(
            [
              "sup-metadata-crosswalk-secret-ref-v1",
              configurationUuid,
              object.uuid,
              nestedName,
              nestedId,
            ].join("\u0000"),
            "utf8",
          )
          .digest("hex");
        references.push({
          sourcePath: object.sourcePath,
          secretRef: `secretref_${digest}`,
        });
      }
    }

    for (const [key, child] of Object.entries(record)) {
      if (!key.startsWith("@_")) {
        visit(child, `${field}.${key}`);
      }
    }
  };

  for (const [key, value] of Object.entries(rawMetadata)) {
    if (!key.startsWith("@_")) {
      visit(value, `metadata.${key}`);
    }
  }

  return references;
}

function readGraphModuleIds(graphIndexXml: string): ReadonlySet<string> {
  const root = parseXml(graphIndexXml, "graphIndexXml");
  const graphIndex = requireRecord(root.GraphIndex, "graphIndexXml.GraphIndex");
  const moduleIds = new Set<string>();

  for (const [key, value] of Object.entries(graphIndex)) {
    if (!MODULE_ID_PATTERN.test(key)) continue;
    const module = requireRecord(value, `graphIndexXml.GraphIndex.${key}`);
    requireString(module["@_NAME"], `graphIndexXml.GraphIndex.${key}.NAME`);
    moduleIds.add(key);
  }

  if (moduleIds.size === 0) {
    failInvalid("graphIndexXml.GraphIndex", "must contain module identifiers.");
  }
  return moduleIds;
}

// START_CONTRACT: buildCoverageManifest
// INPUT: parsed direct-object inventory and governed graph-index XML.
// OUTPUT: deterministic classified manifest with validated target modules and summary totals.
// ERROR: METADATACROSSWALK_INVALID_INPUT for unknown names, absent modules, or incomplete coverage.
// INVARIANT: Exact rules precede prefixes; unknown Catalog/Report names have no fallback; no initial exclusions.
export function buildCoverageManifest(
  input: BuildCoverageManifestInput,
): MetadataCrosswalkManifest {
  const inputRecord = requireRecord(input, "input");
  const parsed = requireRecord(inputRecord.parsed, "input.parsed") as unknown as ParsedSupDump;
  const graphIndexXml = requireString(inputRecord.graphIndexXml, "input.graphIndexXml");
  const moduleIds = readGraphModuleIds(graphIndexXml);
  const configuration = requireRecord(
    parsed.configuration,
    "input.parsed.configuration",
  ) as unknown as SupConfigurationIdentity;
  const rawObjects = requireArray(parsed.objects, "input.parsed.objects");

  if (rawObjects.length !== SUP_METADATA_OBJECT_COUNT) {
    failInvalid(
      "input.parsed.objects",
      `must contain exactly ${SUP_METADATA_OBJECT_COUNT} objects.`,
    );
  }

  const objects: MetadataCrosswalkObject[] = rawObjects.map((value, index) => {
    const field = `input.parsed.objects[${index}]`;
    const object = requireRecord(value, field);
    const metadataType = requireString(object.metadataType, `${field}.metadataType`);
    const nameRu = requireSafeMetadataName(object.nameRu, `${field}.nameRu`);
    const uuid = requireUuid(object.uuid, `${field}.uuid`);
    const sourcePath = requireString(object.sourcePath, `${field}.sourcePath`);
    const expectedSourcePath = sourcePathFor(metadataType, nameRu);
    if (sourcePath !== expectedSourcePath) {
      failInvalid(`${field}.sourcePath`, "does not match the metadata source layout.");
    }

    const rule = resolveCrosswalkRule(metadataType, nameRu);
    if (rule === undefined) {
      failInvalid(
        field,
        `has no approved crosswalk rule for ${metadataType}.${nameRu}.`,
      );
    }
    if (!moduleIds.has(rule.targetModule)) {
      failInvalid(
        `${field}.targetModule`,
        `references missing graph module ${rule.targetModule}.`,
      );
    }
    if (
      rule.classification === "approved-exclusion" &&
      rule.approvalRef === undefined
    ) {
      failPolicy(`${field}.approvalRef`, "is required for an approved exclusion.");
    }

    return {
      metadataType,
      nameRu,
      uuid,
      sourcePath,
      targetModule: rule.targetModule,
      classification: rule.classification,
      ruleId: rule.id,
      ...(rule.approvalRef === undefined ? {} : { approvalRef: rule.approvalRef }),
    };
  });

  objects.sort(compareCrosswalkObjects);
  const approvedExclusions = objects.filter(
    (object) => object.classification === "approved-exclusion",
  ).length;

  return {
    schemaVersion: METADATA_CROSSWALK_SCHEMA_VERSION,
    configuration: {
      name: requireString(configuration.name, "input.parsed.configuration.name"),
      uuid: requireUuid(configuration.uuid, "input.parsed.configuration.uuid"),
      version: requireString(
        configuration.version,
        "input.parsed.configuration.version",
      ),
    },
    objects,
    summary: {
      total: objects.length,
      unclassified: 0,
      approvedExclusions,
    },
  };
}
// END_CONTRACT: buildCoverageManifest

// START_CONTRACT: validateCrosswalk
// INPUT: candidate manifest and governed graph-index XML.
// OUTPUT: typed validation evidence with total, unclassified, and approved-exclusion counts.
// ERROR: METADATACROSSWALK_INVALID_INPUT or METADATACROSSWALK_POLICY_VIOLATION.
// INVARIANT: Every object is unique, classified, safely sourced, and owned by an indexed module.
// START_BLOCK_VALIDATE_COVERAGE
export function validateCrosswalk(
  input: ValidateCrosswalkInput,
  logger?: MetadataCrosswalkLogger,
): MetadataCrosswalkValidation {
  const inputRecord = requireRecord(input, "input");
  requireAllowedKeys(inputRecord, ["manifest", "graphIndexXml"], "input");
  const manifestRecord = requireRecord(inputRecord.manifest, "input.manifest");
  requireAllowedKeys(
    manifestRecord,
    ["schemaVersion", "configuration", "objects", "summary"],
    "input.manifest",
  );
  const manifest = manifestRecord as unknown as MetadataCrosswalkManifest;
  const graphIndexXml = requireString(inputRecord.graphIndexXml, "input.graphIndexXml");
  const moduleIds = readGraphModuleIds(graphIndexXml);

  if (manifest.schemaVersion !== METADATA_CROSSWALK_SCHEMA_VERSION) {
    failInvalid("input.manifest.schemaVersion", "is unsupported.");
  }

  const configuration = requireRecord(
    manifest.configuration,
    "input.manifest.configuration",
  );
  requireAllowedKeys(
    configuration,
    ["name", "uuid", "version"],
    "input.manifest.configuration",
  );
  requireString(configuration.name, "input.manifest.configuration.name");
  requireUuid(configuration.uuid, "input.manifest.configuration.uuid");
  requireString(configuration.version, "input.manifest.configuration.version");

  const rawObjects = requireArray(manifest.objects, "input.manifest.objects");
  if (rawObjects.length !== SUP_METADATA_OBJECT_COUNT) {
    failInvalid(
      "input.manifest.objects",
      `must contain exactly ${SUP_METADATA_OBJECT_COUNT} objects; received ${rawObjects.length}.`,
    );
  }

  const names = new Set<string>();
  const uuids = new Set<string>();
  let approvedExclusions = 0;
  let configurationObjects = 0;

  for (const [index, value] of rawObjects.entries()) {
    const field = `input.manifest.objects[${index}]`;
    const object = requireRecord(value, field);
    requireAllowedKeys(
      object,
      [
        "metadataType",
        "nameRu",
        "uuid",
        "sourcePath",
        "targetModule",
        "classification",
        "ruleId",
        "approvalRef",
      ],
      field,
    );
    const metadataType = requireString(object.metadataType, `${field}.metadataType`);
    const nameRu = requireSafeMetadataName(object.nameRu, `${field}.nameRu`);
    const uuid = requireUuid(object.uuid, `${field}.uuid`);
    const sourcePath = requireString(object.sourcePath, `${field}.sourcePath`);
    const targetModule = requireString(object.targetModule, `${field}.targetModule`);
    const classification = requireString(object.classification, `${field}.classification`);
    const ruleId = requireString(object.ruleId, `${field}.ruleId`);
    const approvalRef = object.approvalRef === undefined
      ? undefined
      : requireString(object.approvalRef, `${field}.approvalRef`);
    const fullName = `${metadataType}.${nameRu}`;

    if (!CLASSIFICATIONS.has(classification)) {
      failInvalid(`${field}.classification`, "is not supported.");
    }
    if (!MODULE_ID_PATTERN.test(targetModule) || !moduleIds.has(targetModule)) {
      failInvalid(`${field}.targetModule`, "must exist in docs/graph-index.xml.");
    }
    if (!isSafeRepositoryRelativePath(sourcePath)) {
      failInvalid(`${field}.sourcePath`, "must be a safe repository-relative path.");
    }
    if (sourcePath !== sourcePathFor(metadataType, nameRu)) {
      failInvalid(`${field}.sourcePath`, "does not match the metadata source layout.");
    }
    if (names.has(fullName)) {
      failInvalid(`${field}.nameRu`, `duplicates metadata object ${fullName}.`);
    }
    if (uuids.has(uuid)) {
      failInvalid(`${field}.uuid`, `duplicates metadata UUID ${uuid}.`);
    }
    names.add(fullName);
    uuids.add(uuid);

    if (classification === "approved-exclusion") {
      approvedExclusions += 1;
      if (approvalRef === undefined) {
        failPolicy(`${field}.approvalRef`, "is required for an approved exclusion.");
      }
    } else if (approvalRef !== undefined) {
      failInvalid(
        `${field}.approvalRef`,
        "is only valid for an approved exclusion.",
      );
    }

    const rule = resolveCrosswalkRule(metadataType, nameRu);
    if (rule === undefined) {
      failInvalid(
        field,
        `has no approved crosswalk rule for ${metadataType}.${nameRu}.`,
      );
    }
    if (
      ruleId !== rule.id ||
      targetModule !== rule.targetModule ||
      classification !== rule.classification ||
      approvalRef !== rule.approvalRef
    ) {
      failInvalid(
        field,
        "does not match the approved crosswalk rule.",
      );
    }

    if (metadataType === "Configuration") {
      configurationObjects += 1;
      if (
        nameRu !== configuration.name ||
        uuid !== configuration.uuid
      ) {
        failInvalid(field, "must match the manifest configuration identity.");
      }
    }
  }

  if (configurationObjects !== 1) {
    failInvalid(
      "input.manifest.objects",
      "must contain exactly one Configuration.SUP object.",
    );
  }

  const summary = requireRecord(manifest.summary, "input.manifest.summary");
  requireAllowedKeys(
    summary,
    ["total", "unclassified", "approvedExclusions"],
    "input.manifest.summary",
  );
  const total = requireNonNegativeInteger(summary.total, "input.manifest.summary.total");
  const unclassified = requireNonNegativeInteger(
    summary.unclassified,
    "input.manifest.summary.unclassified",
  );
  const summaryApprovedExclusions = requireNonNegativeInteger(
    summary.approvedExclusions,
    "input.manifest.summary.approvedExclusions",
  );

  if (total !== SUP_METADATA_OBJECT_COUNT || unclassified !== 0) {
    failInvalid(
      "input.manifest.summary",
      "must report every object with zero unclassified entries.",
    );
  }
  if (summaryApprovedExclusions !== approvedExclusions) {
    failInvalid(
      "input.manifest.summary.approvedExclusions",
      "does not match the classified objects.",
    );
  }

  const result: MetadataCrosswalkValidation = {
    valid: true,
    total,
    unclassified,
    approvedExclusions,
  };

  if (logger !== undefined && typeof logger.info !== "function") {
    failInvalid("logger.info", "must be a function when a logger is supplied.");
  }
  logger?.info(
    `${METADATA_CROSSWALK_LOG_MARKERS.validateCrosswalk} total=${total} unclassified=${unclassified} approvedExclusions=${approvedExclusions}`,
  );

  return result;
}
// END_BLOCK_VALIDATE_COVERAGE
// END_CONTRACT: validateCrosswalk

// START_CONTRACT: serializeCoverageManifest
// INPUT: validated manifest with arbitrary own-property and object ordering.
// OUTPUT: deterministic UTF-8 JSON containing only allowlisted properties, sorted objects, normalized summary, and a trailing newline.
// ERROR: None; callers validate manifests through validateCrosswalk before serialization.
// INVARIANT: Equivalent valid manifests serialize byte-identically without leaking unsupported properties.
export function serializeCoverageManifest(
  manifest: MetadataCrosswalkManifest,
): string {
  const objects = manifest.objects
    .map((object): MetadataCrosswalkObject => ({
      metadataType: object.metadataType,
      nameRu: object.nameRu,
      uuid: object.uuid,
      sourcePath: object.sourcePath,
      targetModule: object.targetModule,
      classification: object.classification,
      ruleId: object.ruleId,
      ...(object.approvalRef === undefined ? {} : { approvalRef: object.approvalRef }),
    }))
    .sort(compareCrosswalkObjects);
  const approvedExclusions = objects.filter(
    (object) => object.classification === "approved-exclusion",
  ).length;
  const unclassified = objects.filter(
    (object) => !CLASSIFICATIONS.has(object.classification),
  ).length;
  const projection: MetadataCrosswalkManifest = {
    schemaVersion: manifest.schemaVersion,
    configuration: {
      name: manifest.configuration.name,
      uuid: manifest.configuration.uuid,
      version: manifest.configuration.version,
    },
    objects,
    summary: {
      total: objects.length,
      unclassified,
      approvedExclusions,
    },
  };

  return `${JSON.stringify(projection, null, 2)}\n`;
}
// END_CONTRACT: serializeCoverageManifest

// START_CONTRACT: buildSecretReferenceSidecar
// INPUT: parsed inventory containing only opaque secretRef identifiers and source paths.
// OUTPUT: restricted sidecar schema without attribute values, raw payloads, or credential material.
// ERROR: None; callers validate parsed input through parseSupDump first.
// INVARIANT: Sidecar references are deduplicated and deterministically ordered.
export function buildSecretReferenceSidecar(
  parsed: ParsedSupDump,
): MetadataSecretReferenceSidecar {
  const secretRefs = parsed.secretRefs
    .map((reference): MetadataSecretReference => ({
      sourcePath: reference.sourcePath,
      secretRef: reference.secretRef,
    }))
    .sort(compareSecretReferences);
  return {
    schemaVersion: METADATA_CROSSWALK_SCHEMA_VERSION,
    configuration: {
      name: parsed.configuration.name,
      uuid: parsed.configuration.uuid,
      version: parsed.configuration.version,
    },
    secretRefs,
  };
}

export function serializeSecretReferenceSidecar(
  sidecar: MetadataSecretReferenceSidecar,
): string {
  const projection: MetadataSecretReferenceSidecar = {
    schemaVersion: sidecar.schemaVersion,
    configuration: {
      name: sidecar.configuration.name,
      uuid: sidecar.configuration.uuid,
      version: sidecar.configuration.version,
    },
    secretRefs: sidecar.secretRefs
      .map((reference): MetadataSecretReference => ({
        sourcePath: reference.sourcePath,
        secretRef: reference.secretRef,
      }))
      .sort(compareSecretReferences),
  };
  return `${JSON.stringify(projection, null, 2)}\n`;
}
// END_CONTRACT: buildSecretReferenceSidecar
