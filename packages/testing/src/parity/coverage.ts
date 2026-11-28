// START_CONTRACT: buildCoverageRegistry / evaluateCoverage
// INPUTS: An M-005 coverage manifest, explicit approved exclusions, the dump inventory and the
//         expected SUP metadata object total.
// OUTPUTS: A registry mapping every object to one owning module or one approved exclusion, plus a
//         hardened coverage report proving N/N coverage with zero unexplained objects.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed registry input; the report carries
//         actionable diagnostics instead of throwing for incomplete coverage.
// INVARIANT: An object is covered exactly once; every exclusion has a reason and approval reference.
// END_CONTRACT: buildCoverageRegistry / evaluateCoverage

import type { MetadataCrosswalkManifest } from "../../../migration/src/metadata-crosswalk/index";
import {
  failInvalid,
  requireArray,
  requireRecord,
  requireString,
} from "./contract";
import type { MetadataInventory } from "./inventory";

const MODULE_ID_PATTERN = /^M-[A-Za-z0-9][A-Za-z0-9_-]*$/;

export type CoverageClassification = "port" | "platform-replacement";

export interface CoverageObjectRef {
  readonly metadataType: string;
  readonly nameRu: string;
  readonly sourcePath: string;
}

export interface CoverageAssignment extends CoverageObjectRef {
  readonly targetModule: string;
  readonly classification: CoverageClassification;
}

export interface ApprovedCoverageExclusion extends CoverageObjectRef {
  readonly reason: string;
  /** Approval record identifier (ADR, ticket or approved parity note). */
  readonly approvalRef: string;
}

export interface CoverageRegistry {
  readonly assignments: readonly CoverageAssignment[];
  readonly exclusions: readonly ApprovedCoverageExclusion[];
  /** Manifest objects classified as approved exclusions that still need explicit approval. */
  readonly unapprovedManifestExclusions: readonly CoverageObjectRef[];
}

export interface BuildCoverageRegistryInput {
  readonly manifest: MetadataCrosswalkManifest;
  readonly exclusions?: readonly ApprovedCoverageExclusion[];
}

export type CoverageDiagnosticCode =
  | "uncovered"
  | "duplicate-coverage"
  | "unknown-object"
  | "invalid-exclusion"
  | "missing-approval-reference"
  | "total-mismatch"
  | "unidentified-configuration";

export interface CoverageDiagnostic {
  readonly code: CoverageDiagnosticCode;
  readonly message: string;
  readonly object: CoverageObjectRef | undefined;
}

export interface CoverageModuleCount {
  readonly moduleId: string;
  readonly count: number;
}

export interface CoverageReport {
  readonly total: number;
  readonly covered: number;
  readonly excluded: number;
  readonly explained: number;
  readonly unexplained: number;
  readonly coverageText: string;
  readonly perModule: readonly CoverageModuleCount[];
  readonly passed: boolean;
  readonly uncovered: readonly CoverageObjectRef[];
  readonly diagnostics: readonly CoverageDiagnostic[];
}

export interface EvaluateCoverageInput {
  readonly inventory: MetadataInventory;
  readonly registry: CoverageRegistry;
  /** Expected SUP metadata object total, for example the M-005 621. */
  readonly expectedTotal: number;
}

export function coverageObjectKey(object: CoverageObjectRef): string {
  return `${object.metadataType}\u0000${object.nameRu}`;
}

function readObjectRef(value: unknown, field: string): CoverageObjectRef {
  const record = requireRecord(value, field);
  return Object.freeze({
    metadataType: requireString(record["metadataType"], `${field}.metadataType`),
    nameRu: requireString(record["nameRu"], `${field}.nameRu`),
    sourcePath: requireString(record["sourcePath"], `${field}.sourcePath`),
  });
}

function readExclusion(
  value: unknown,
  field: string,
): ApprovedCoverageExclusion {
  const record = requireRecord(value, field);
  const reason = record["reason"];
  const approvalRef = record["approvalRef"];
  if (typeof reason !== "string" || typeof approvalRef !== "string") {
    failInvalid(field, "must carry string reason and approvalRef fields.");
  }
  return Object.freeze({
    ...readObjectRef(record, field),
    reason,
    approvalRef,
  });
}

export function buildCoverageRegistry(
  input: BuildCoverageRegistryInput,
): CoverageRegistry {
  const record = requireRecord(input, "registry");
  const manifestRecord = requireRecord(record["manifest"], "manifest");
  const objects = requireArray(manifestRecord["objects"], "manifest.objects");
  const exclusions =
    record["exclusions"] === undefined
      ? ([] as readonly ApprovedCoverageExclusion[])
      : requireArray(record["exclusions"], "exclusions").map(
          (value, index) => readExclusion(value, `exclusions[${index}]`),
        );

  const assignments: CoverageAssignment[] = [];
  const unapprovedManifestExclusions: CoverageObjectRef[] = [];
  for (const [index, value] of objects.entries()) {
    const object = requireRecord(value, `manifest.objects[${index}]`);
    const classification = requireString(
      object["classification"],
      `manifest.objects[${index}].classification`,
    );
    const ref = readObjectRef(object, `manifest.objects[${index}]`);
    if (classification === "approved-exclusion") {
      unapprovedManifestExclusions.push(ref);
      continue;
    }
    if (classification !== "port" && classification !== "platform-replacement") {
      failInvalid(
        `manifest.objects[${index}].classification`,
        "must be port, platform-replacement or approved-exclusion.",
      );
    }
    const targetModule = requireString(
      object["targetModule"],
      `manifest.objects[${index}].targetModule`,
    );
    if (!MODULE_ID_PATTERN.test(targetModule)) {
      failInvalid(
        `manifest.objects[${index}].targetModule`,
        "must be a canonical M-XXX module id.",
      );
    }
    assignments.push(
      Object.freeze({ ...ref, targetModule, classification }),
    );
  }

  assignments.sort(
    (left, right) =>
      (left.metadataType < right.metadataType ? -1 : left.metadataType > right.metadataType ? 1 : 0) ||
      (left.nameRu < right.nameRu ? -1 : left.nameRu > right.nameRu ? 1 : 0),
  );
  return Object.freeze({
    assignments: Object.freeze(assignments),
    exclusions: Object.freeze([...exclusions]),
    unapprovedManifestExclusions: Object.freeze(unapprovedManifestExclusions),
  });
}

function refOf(object: CoverageObjectRef): CoverageObjectRef {
  return Object.freeze({
    metadataType: object.metadataType,
    nameRu: object.nameRu,
    sourcePath: object.sourcePath,
  });
}

function diagnostic(
  code: CoverageDiagnosticCode,
  message: string,
  object?: CoverageObjectRef,
): CoverageDiagnostic {
  return Object.freeze({ code, message, object });
}

export function evaluateCoverage(
  input: EvaluateCoverageInput,
): CoverageReport {
  const record = requireRecord(input, "coverage");
  const inventory = record["inventory"] as MetadataInventory | undefined;
  if (inventory === undefined || inventory === null) {
    failInvalid("inventory", "must be a metadata inventory.");
  }
  const registry = record["registry"] as CoverageRegistry | undefined;
  if (registry === undefined || registry === null) {
    failInvalid("registry", "must be a coverage registry.");
  }
  const expectedTotal = record["expectedTotal"];
  if (typeof expectedTotal !== "number" || !Number.isSafeInteger(expectedTotal) || expectedTotal <= 0) {
    failInvalid("expectedTotal", "must be a positive safe integer.");
  }

  const diagnostics: CoverageDiagnostic[] = [];
  const universe = new Map<string, CoverageObjectRef>();
  for (const object of inventory.objects) {
    universe.set(coverageObjectKey(object), refOf(object));
  }
  if (inventory.configurationObject !== null) {
    if (inventory.configurationObject.nameRu === null) {
      diagnostics.push(
        diagnostic(
          "unidentified-configuration",
          "Configuration.xml identity was not supplied, so the configuration object cannot be covered.",
        ),
      );
    } else {
      const configurationRef: CoverageObjectRef = Object.freeze({
        metadataType: "Configuration",
        nameRu: inventory.configurationObject.nameRu,
        sourcePath: inventory.configurationObject.sourcePath,
      });
      universe.set(coverageObjectKey(configurationRef), configurationRef);
    }
  }
  const total = universe.size;

  const coveredKeys = new Set<string>();
  const assignmentsByKey = new Map<string, CoverageAssignment[]>();
  for (const assignment of registry.assignments) {
    const key = coverageObjectKey(assignment);
    const list = assignmentsByKey.get(key) ?? [];
    list.push(assignment);
    assignmentsByKey.set(key, list);
    if (!universe.has(key)) {
      diagnostics.push(
        diagnostic(
          "unknown-object",
          `Coverage assignment targets an object that is not in the dump: ${assignment.metadataType}.`,
          refOf(assignment),
        ),
      );
    }
  }
  for (const [key, list] of assignmentsByKey) {
    if (list.length > 1) {
      const first = list[0];
      if (first !== undefined) {
        diagnostics.push(
          diagnostic(
            "duplicate-coverage",
            `The object is assigned to a module ${list.length} times.`,
            refOf(first),
          ),
        );
      }
    }
    coveredKeys.add(key);
  }

  const excludedKeys = new Set<string>();
  for (const exclusion of registry.exclusions) {
    const key = coverageObjectKey(exclusion);
    const ref = refOf(exclusion);
    if (!universe.has(key)) {
      diagnostics.push(
        diagnostic(
          "unknown-object",
          "An approved exclusion targets an object that is not in the dump.",
          ref,
        ),
      );
    }
    if (exclusion.reason.trim().length === 0) {
      diagnostics.push(
        diagnostic(
          "invalid-exclusion",
          "An approved exclusion is missing its reason.",
          ref,
        ),
      );
    }
    if (exclusion.approvalRef.trim().length === 0) {
      diagnostics.push(
        diagnostic(
          "missing-approval-reference",
          "An approved exclusion is missing its approval reference.",
          ref,
        ),
      );
    }
    if (excludedKeys.has(key)) {
      diagnostics.push(
        diagnostic(
          "duplicate-coverage",
          "The object carries more than one approved exclusion.",
          ref,
        ),
      );
    }
    excludedKeys.add(key);
  }

  for (const ref of registry.unapprovedManifestExclusions) {
    diagnostics.push(
      diagnostic(
        "missing-approval-reference",
        "The manifest marks the object as an approved exclusion without an explicit approval record.",
        ref,
      ),
    );
  }

  const uncovered: CoverageObjectRef[] = [];
  for (const [key, ref] of universe) {
    const inAssignments = coveredKeys.has(key);
    const inExclusions = excludedKeys.has(key);
    if (inAssignments && inExclusions) {
      diagnostics.push(
        diagnostic(
          "duplicate-coverage",
          "The object is both assigned to a module and approved as excluded.",
          ref,
        ),
      );
      continue;
    }
    if (!inAssignments && !inExclusions) {
      uncovered.push(ref);
      diagnostics.push(
        diagnostic(
          "uncovered",
          "The dump object has no owning module and no approved exclusion.",
          ref,
        ),
      );
    }
  }
  if (total !== expectedTotal) {
    diagnostics.push(
      diagnostic(
        "total-mismatch",
        `The dump exposes ${total} objects but ${expectedTotal} are expected.`,
      ),
    );
  }

  const perModuleMap = new Map<string, number>();
  const countedObjects = new Set<string>();
  for (const assignment of registry.assignments) {
    const key = coverageObjectKey(assignment);
    if (!universe.has(key) || countedObjects.has(key)) continue;
    countedObjects.add(key);
    perModuleMap.set(
      assignment.targetModule,
      (perModuleMap.get(assignment.targetModule) ?? 0) + 1,
    );
  }
  const perModule = Object.freeze(
    [...perModuleMap.entries()]
      .map(([moduleId, count]) => Object.freeze({ moduleId, count }))
      .sort((left, right) =>
        left.moduleId < right.moduleId ? -1 : left.moduleId > right.moduleId ? 1 : 0,
      ),
  );

  const covered = [...coveredKeys].filter((key) => universe.has(key)).length;
  const excluded = [...excludedKeys].filter((key) => universe.has(key)).length;
  const explained = covered + excluded;
  const unexplained = uncovered.length;
  const passed =
    total === expectedTotal &&
    unexplained === 0 &&
    diagnostics.length === 0;

  return Object.freeze({
    total,
    covered,
    excluded,
    explained,
    unexplained,
    coverageText: `${explained}/${total}`,
    perModule,
    passed,
    uncovered: Object.freeze(uncovered),
    diagnostics: Object.freeze(diagnostics),
  });
}
