// START_CONTRACT: readSupDumpTree
// INPUTS: Absolute or workspace-relative read-only dump root (for example sup_conf_xml).
// OUTPUTS: Deterministic, sorted relative file and directory paths with forward slashes.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for a missing root, unreadable entry or unsafe path.
// INVARIANT: Read-only access; file contents are never read and no path escapes the root.
// END_CONTRACT: readSupDumpTree

import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { failInvalid, requireRecord, requireString } from "./contract";

export interface DumpTree {
  /** Every directory below the root, relative and forward-slash separated. */
  readonly directories: readonly string[];
  /** Every file below the root, relative and forward-slash separated. */
  readonly files: readonly string[];
}

function normalizeEntryPath(value: unknown, field: string): string {
  const path = requireString(value, field);
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((segment) => segment === "" || segment === ".." || segment === ".")
  ) {
    failInvalid(field, "must be a safe root-relative path.");
  }
  return path;
}

/** Builds a deterministic tree from caller-supplied entries (fixtures and fakes). */
export function createDumpTree(entries: {
  readonly directories?: readonly string[];
  readonly files?: readonly string[];
}): DumpTree {
  const record = requireRecord(entries, "entries");
  const rawDirectories = record["directories"] ?? [];
  const rawFiles = record["files"] ?? [];
  if (!Array.isArray(rawDirectories)) {
    failInvalid("directories", "must be an array.");
  }
  if (!Array.isArray(rawFiles)) {
    failInvalid("files", "must be an array.");
  }
  const directories = rawDirectories.map((value, index) =>
    normalizeEntryPath(value, `directories[${index}]`),
  );
  const files = rawFiles.map((value, index) =>
    normalizeEntryPath(value, `files[${index}]`),
  );
  assertUnique(directories, "directories");
  assertUnique(files, "files");
  return Object.freeze({
    directories: Object.freeze([...directories].sort()),
    files: Object.freeze([...files].sort()),
  });
}

function assertUnique(values: readonly string[], field: string): void {
  if (new Set(values).size !== values.length) {
    failInvalid(field, "must not contain duplicates.");
  }
}

export function readSupDumpTree(rootDir: string): DumpTree {
  const root = requireString(rootDir, "rootDir");
  let rootStat;
  try {
    rootStat = statSync(root);
  } catch {
    failInvalid("rootDir", "must point at a readable dump directory.");
  }
  if (!rootStat.isDirectory()) {
    failInvalid("rootDir", "must point at a readable dump directory.");
  }
  const directories: string[] = [];
  const files: string[] = [];
  const pending: string[] = [root];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) break;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      failInvalid("rootDir", "must contain only readable directories.");
    }
    for (const entry of entries) {
      const absolute = join(current, entry.name);
      const relativePath = relative(root, absolute).split(sep).join("/");
      if (relativePath.length === 0 || relativePath.startsWith("../")) {
        failInvalid("rootDir", "must only contain entries inside the root.");
      }
      if (entry.isSymbolicLink()) {
        failInvalid("rootDir", "must not contain symbolic links.");
      }
      if (entry.isDirectory()) {
        directories.push(relativePath);
        pending.push(absolute);
      } else if (entry.isFile()) {
        files.push(relativePath);
      } else {
        failInvalid("rootDir", "must not contain special files.");
      }
    }
  }
  return Object.freeze({
    directories: Object.freeze(directories.sort()),
    files: Object.freeze(files.sort()),
  });
}
