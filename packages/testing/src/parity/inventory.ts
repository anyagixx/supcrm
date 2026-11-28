// START_CONTRACT: buildMetadataInventory
// INPUTS: A read-only dump tree plus the optional parsed configuration identity.
// OUTPUTS: Deterministic per-kind object counts, every metadata object node and tree totals.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for unknown top-level directories, stray kind files or
//         duplicated object nodes.
// INVARIANT: The inventory is pure data: no filesystem writes, no payload reads, stable ordering.
// END_CONTRACT: buildMetadataInventory

import {
  compareText,
  failInvalid,
  requireRecord,
  requireString,
} from "./contract";
import { PARITY_SCHEMA_VERSION } from "./contract";
import type { DumpTree } from "./dump-tree";

export interface MetadataKindDefinition {
  readonly metadataType: string;
  readonly directory: string;
}

/** Canonical SUP 2.05 metadata kinds, including declared-but-absent kinds. */
export const METADATA_KINDS: readonly MetadataKindDefinition[] = Object.freeze([
  Object.freeze({ metadataType: "AccumulationRegister", directory: "AccumulationRegisters" }),
  Object.freeze({ metadataType: "Catalog", directory: "Catalogs" }),
  Object.freeze({ metadataType: "ChartOfCharacteristicTypes", directory: "ChartsOfCharacteristicTypes" }),
  Object.freeze({ metadataType: "CommandGroup", directory: "CommandGroups" }),
  Object.freeze({ metadataType: "CommonCommand", directory: "CommonCommands" }),
  Object.freeze({ metadataType: "CommonForm", directory: "CommonForms" }),
  Object.freeze({ metadataType: "CommonModule", directory: "CommonModules" }),
  Object.freeze({ metadataType: "CommonPicture", directory: "CommonPictures" }),
  Object.freeze({ metadataType: "CommonTemplate", directory: "CommonTemplates" }),
  Object.freeze({ metadataType: "Constant", directory: "Constants" }),
  Object.freeze({ metadataType: "DataProcessor", directory: "DataProcessors" }),
  Object.freeze({ metadataType: "Document", directory: "Documents" }),
  Object.freeze({ metadataType: "DocumentJournal", directory: "DocumentJournals" }),
  Object.freeze({ metadataType: "Enum", directory: "Enums" }),
  Object.freeze({ metadataType: "EventSubscription", directory: "EventSubscriptions" }),
  Object.freeze({ metadataType: "ExchangePlan", directory: "ExchangePlans" }),
  Object.freeze({ metadataType: "FilterCriterion", directory: "FilterCriteria" }),
  Object.freeze({ metadataType: "FunctionalOption", directory: "FunctionalOptions" }),
  Object.freeze({ metadataType: "InformationRegister", directory: "InformationRegisters" }),
  Object.freeze({ metadataType: "Language", directory: "Languages" }),
  Object.freeze({ metadataType: "Report", directory: "Reports" }),
  Object.freeze({ metadataType: "Role", directory: "Roles" }),
  Object.freeze({ metadataType: "ScheduledJob", directory: "ScheduledJobs" }),
  Object.freeze({ metadataType: "SessionParameter", directory: "SessionParameters" }),
  Object.freeze({ metadataType: "Style", directory: "Styles" }),
  Object.freeze({ metadataType: "StyleItem", directory: "StyleItems" }),
  Object.freeze({ metadataType: "Subsystem", directory: "Subsystems" }),
]);

/** Directories that are part of the dump but never own a metadata object. */
export const DEFAULT_IGNORED_DUMP_DIRECTORIES: readonly string[] = Object.freeze([
  "Ext",
]);

const CONFIGURATION_SOURCE_PATH = "sup_conf_xml/Configuration.xml";
const CONFIG_DUMP_FILE = "ConfigDumpInfo.xml";
const CONFIGURATION_FILE = "Configuration.xml";

export interface ConfigurationIdentityInput {
  readonly name: string;
  readonly uuid: string;
  readonly version: string;
}

export interface MetadataObjectNode {
  /** `sup_conf_xml/<directory>/<name>.xml` mirroring the M-005 source-path convention. */
  readonly sourcePath: string;
  readonly metadataType: string;
  readonly nameRu: string;
  readonly directoryBacked: boolean;
  readonly fileBacked: boolean;
}

export interface MetadataConfigurationObject {
  readonly sourcePath: typeof CONFIGURATION_SOURCE_PATH;
  readonly metadataType: "Configuration";
  /** Null when the caller did not supply the parsed Configuration.xml identity. */
  readonly nameRu: string | null;
}

export interface IgnoredDumpDirectory {
  readonly path: string;
  readonly reason: "ignored-directory";
  readonly nestedDirectoryCount: number;
  readonly fileCount: number;
}

export interface MetadataKindInventory {
  readonly metadataType: string;
  readonly directory: string;
  readonly present: boolean;
  readonly objectCount: number;
  readonly directoryBackedObjectCount: number;
  readonly fileBackedObjectCount: number;
  /** Every directory below the kind directory, including nested object folders. */
  readonly nestedDirectoryCount: number;
  readonly fileCount: number;
  readonly objects: readonly MetadataObjectNode[];
}

export interface MetadataInventory {
  readonly schemaVersion: typeof PARITY_SCHEMA_VERSION;
  readonly kinds: readonly MetadataKindInventory[];
  readonly objects: readonly MetadataObjectNode[];
  readonly configurationObject: MetadataConfigurationObject | null;
  readonly configuration: ConfigurationIdentityInput | null;
  /** Metadata objects (excluding Configuration). */
  readonly metadataObjectTotal: number;
  /** Metadata objects including Configuration; the SUP 2.05 universe is 621. */
  readonly objectTotal: number;
  /** Every directory below sup_conf_xml including the root itself. */
  readonly directoryTotal: number;
  readonly fileTotal: number;
  readonly ignoredDirectories: readonly IgnoredDumpDirectory[];
  readonly ignoredRootFiles: readonly string[];
}

export interface BuildMetadataInventoryInput {
  readonly tree: DumpTree;
  readonly configuration?: ConfigurationIdentityInput | null;
  readonly ignoredDirectories?: readonly string[];
  readonly ignoredRootFiles?: readonly string[];
}

function topLevelDirectories(tree: DumpTree): readonly string[] {
  const result = new Set<string>();
  for (const directory of tree.directories) {
    const index = directory.indexOf("/");
    if (index < 0) {
      result.add(directory);
    }
  }
  return Object.freeze([...result].sort());
}

function childDirectories(tree: DumpTree, directory: string): readonly string[] {
  const prefix = `${directory}/`;
  return tree.directories.filter(
    (entry) => entry.startsWith(prefix) && !entry.slice(prefix.length).includes("/"),
  );
}

function nestedDirectories(tree: DumpTree, directory: string): readonly string[] {
  const prefix = `${directory}/`;
  return tree.directories.filter((entry) => entry.startsWith(prefix));
}

function filesUnder(tree: DumpTree, directory: string): readonly string[] {
  const prefix = `${directory}/`;
  return tree.files.filter((entry) => entry.startsWith(prefix));
}

function objectNameOfNode(
  tree: DumpTree,
  directory: string,
): readonly string[] {
  const names: string[] = [];
  for (const child of childDirectories(tree, directory)) {
    names.push(child.slice(directory.length + 1));
  }
  for (const file of filesUnder(tree, directory)) {
    const rest = file.slice(directory.length + 1);
    if (rest.includes("/")) {
      continue;
    }
    if (!rest.endsWith(".xml")) {
      failInvalid(
        "tree.files",
        `must only contain .xml metadata objects directly under ${directory}.`,
      );
    }
    names.push(rest.slice(0, -".xml".length));
  }
  return names;
}

function buildKind(
  tree: DumpTree,
  definition: MetadataKindDefinition,
): MetadataKindInventory {
  const present = tree.directories.includes(definition.directory);
  if (!present) {
    return Object.freeze({
      metadataType: definition.metadataType,
      directory: definition.directory,
      present: false,
      objectCount: 0,
      directoryBackedObjectCount: 0,
      fileBackedObjectCount: 0,
      nestedDirectoryCount: 0,
      fileCount: 0,
      objects: Object.freeze([]),
    });
  }
  const directoryNames = new Set(
    childDirectories(tree, definition.directory).map((entry) =>
      entry.slice(definition.directory.length + 1),
    ),
  );
  const fileNames = new Set(
    filesUnder(tree, definition.directory)
      .filter((entry) => {
        const rest = entry.slice(definition.directory.length + 1);
        return !rest.includes("/") && rest.endsWith(".xml");
      })
      .map((entry) =>
        entry.slice(definition.directory.length + 1, -".xml".length),
      ),
  );
  const names = new Set([...objectNameOfNode(tree, definition.directory)]);
  if (names.size === 0) {
    // A present directory must still expose its (empty) object list.
    return Object.freeze({
      metadataType: definition.metadataType,
      directory: definition.directory,
      present: true,
      objectCount: 0,
      directoryBackedObjectCount: 0,
      fileBackedObjectCount: 0,
      nestedDirectoryCount: nestedDirectories(tree, definition.directory).length,
      fileCount: filesUnder(tree, definition.directory).length,
      objects: Object.freeze([]),
    });
  }
  const objects: MetadataObjectNode[] = [];
  for (const name of names) {
    if (name.trim() !== name || name.length === 0) {
      failInvalid("tree.directories", "must expose safe metadata object names.");
    }
    const directoryBacked = directoryNames.has(name);
    const fileBacked = fileNames.has(name);
    if (!directoryBacked && !fileBacked) {
      failInvalid(
        "tree",
        "must not expose an object node without a directory or .xml file.",
      );
    }
    objects.push(
      Object.freeze({
        sourcePath: `sup_conf_xml/${definition.directory}/${name}.xml`,
        metadataType: definition.metadataType,
        nameRu: name,
        directoryBacked,
        fileBacked,
      }),
    );
  }
  objects.sort(
    (left, right) => compareText(left.nameRu, right.nameRu),
  );
  return Object.freeze({
    metadataType: definition.metadataType,
    directory: definition.directory,
    present: true,
    objectCount: objects.length,
    directoryBackedObjectCount: objects.filter((object) => object.directoryBacked)
      .length,
    fileBackedObjectCount: objects.filter((object) => object.fileBacked).length,
    nestedDirectoryCount: nestedDirectories(tree, definition.directory).length,
    fileCount: filesUnder(tree, definition.directory).length,
    objects: Object.freeze(objects),
  });
}

function readConfiguration(
  value: unknown,
): ConfigurationIdentityInput | null {
  if (value === undefined || value === null) {
    return null;
  }
  const record = requireRecord(value, "configuration");
  return Object.freeze({
    name: requireString(record["name"], "configuration.name"),
    uuid: requireString(record["uuid"], "configuration.uuid"),
    version: requireString(record["version"], "configuration.version"),
  });
}

export function buildMetadataInventory(
  input: BuildMetadataInventoryInput,
): MetadataInventory {
  const record = requireRecord(input, "inventory");
  const treeRecord = requireRecord(record["tree"], "tree");
  const directories = [...(treeRecord["directories"] as readonly string[])];
  const files = [...(treeRecord["files"] as readonly string[])];
  if (directories.some((entry) => typeof entry !== "string") ||
      files.some((entry) => typeof entry !== "string")) {
    failInvalid("tree", "must contain only string paths.");
  }
  const tree: DumpTree = Object.freeze({
    directories: Object.freeze([...directories].sort()),
    files: Object.freeze([...files].sort()),
  });
  const configuration = readConfiguration(record["configuration"]);

  const ignoredDirectoriesOption = record["ignoredDirectories"];
  const ignoredDirectories =
    ignoredDirectoriesOption === undefined
      ? DEFAULT_IGNORED_DUMP_DIRECTORIES
      : (ignoredDirectoriesOption as readonly string[]);
  if (
    !Array.isArray(ignoredDirectories) ||
    ignoredDirectories.some((entry) => typeof entry !== "string")
  ) {
    failInvalid("ignoredDirectories", "must be an array of directory names.");
  }
  const ignoredRootFilesOption = record["ignoredRootFiles"];
  const ignoredRootFiles =
    ignoredRootFilesOption === undefined
      ? ([] as readonly string[])
      : (ignoredRootFilesOption as readonly string[]);
  if (
    !Array.isArray(ignoredRootFiles) ||
    ignoredRootFiles.some((entry) => typeof entry !== "string")
  ) {
    failInvalid("ignoredRootFiles", "must be an array of file names.");
  }

  const kindDirectories = new Set(
    METADATA_KINDS.map((definition) => definition.directory),
  );
  const rootFiles = files.filter((entry) => !entry.includes("/"));
  for (const file of rootFiles) {
    if (
      file !== CONFIGURATION_FILE &&
      file !== CONFIG_DUMP_FILE &&
      !ignoredRootFiles.includes(file)
    ) {
      failInvalid(
        "tree.files",
        "must not contain unknown top-level dump files.",
      );
    }
  }
  const ignored: IgnoredDumpDirectory[] = [];
  for (const directory of topLevelDirectories(tree)) {
    if (kindDirectories.has(directory)) continue;
    if (!ignoredDirectories.includes(directory)) {
      failInvalid(
        "tree.directories",
        "must not contain unknown top-level dump directories.",
      );
    }
    ignored.push(
      Object.freeze({
        path: directory,
        reason: "ignored-directory",
        nestedDirectoryCount: nestedDirectories(tree, directory).length,
        fileCount: filesUnder(tree, directory).length,
      }),
    );
  }

  const kinds = METADATA_KINDS.map((definition) =>
    buildKind(tree, definition),
  ).sort((left, right) => compareText(left.metadataType, right.metadataType));
  const objects = Object.freeze(
    kinds
      .flatMap((kind) => kind.objects)
      .sort(
        (left, right) =>
          compareText(left.metadataType, right.metadataType) ||
          compareText(left.nameRu, right.nameRu),
      ),
  );
  const metadataObjectTotal = objects.length;
  const configurationObject: MetadataConfigurationObject | null =
    rootFiles.includes(CONFIGURATION_FILE)
      ? Object.freeze({
          sourcePath: CONFIGURATION_SOURCE_PATH,
          metadataType: "Configuration",
          nameRu: configuration === null ? null : configuration.name,
        })
      : null;
  const objectTotal =
    metadataObjectTotal + (configurationObject === null ? 0 : 1);
  const directoryTotal = tree.directories.length + 1;
  const fileTotal = tree.files.length;

  // Self-check: every directory is either the root, a top-level kind/ignored
  // directory, or a nested directory counted by one of them.
  const accountedDirectories =
    kinds.reduce((sum, kind) => sum + kind.nestedDirectoryCount, 0) +
    ignored.reduce((sum, entry) => sum + entry.nestedDirectoryCount, 0);
  const topLevelTotal = topLevelDirectories(tree).length;
  if (1 + topLevelTotal + accountedDirectories !== directoryTotal) {
    failInvalid(
      "tree.directories",
      "must account for every directory exactly once.",
    );
  }

  return Object.freeze({
    schemaVersion: PARITY_SCHEMA_VERSION,
    kinds: Object.freeze(kinds),
    objects,
    configurationObject,
    configuration,
    metadataObjectTotal,
    objectTotal,
    directoryTotal,
    fileTotal,
    ignoredDirectories: Object.freeze(ignored),
    ignoredRootFiles: Object.freeze([...ignoredRootFiles]),
  });
}
