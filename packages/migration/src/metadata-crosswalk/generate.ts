// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Generate the governed SUP metadata crosswalk artifacts from read-only source evidence.
// SCOPE: packages/migration/generated manifest and restricted secret-reference sidecar only.
// DEPENDS: M-005 parser, manifest builder, validator, graph index, and SUP XML dump.
// LINKS: docs/modules/M-005.xml; docs/verification/V-M-005.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// main -> read bounded source evidence, validate coverage, and write deterministic artifacts
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Generate the required 621-object manifest and an opaque secret-reference sidecar.
// - Keep the sidecar owner-readable only and never log source values or raw payloads.
// END_CHANGE_SUMMARY

import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MetadataCrosswalkError,
  buildSecretReferenceSidecar,
  buildCoverageManifest,
  parseSupDump,
  serializeCoverageManifest,
  serializeSecretReferenceSidecar,
  validateCrosswalk,
} from "./index";

const WORKSPACE_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const GENERATED_DIRECTORY = join(
  WORKSPACE_ROOT,
  "packages/migration/generated",
);
const MANIFEST_PATH = join(
  GENERATED_DIRECTORY,
  "sup-metadata-crosswalk.json",
);
const SECRET_REFERENCE_PATH = join(
  GENERATED_DIRECTORY,
  "sup-metadata-crosswalk-secret-refs.json",
);

async function main(): Promise<void> {
  const [configDumpXml, configurationXml, graphIndexXml] = await Promise.all([
    readFile(join(WORKSPACE_ROOT, "sup_conf_xml/ConfigDumpInfo.xml"), "utf8"),
    readFile(join(WORKSPACE_ROOT, "sup_conf_xml/Configuration.xml"), "utf8"),
    readFile(join(WORKSPACE_ROOT, "docs/graph-index.xml"), "utf8"),
  ]);
  const logger = {
    info: (message: string): void => {
      console.info(message);
    },
  };

  const parsed = parseSupDump({ configDumpXml, configurationXml, logger });
  const manifest = buildCoverageManifest({ parsed, graphIndexXml });
  const validation = validateCrosswalk({ manifest, graphIndexXml }, logger);
  const sidecar = buildSecretReferenceSidecar(parsed);

  await mkdir(GENERATED_DIRECTORY, { recursive: true });
  await writeFile(
    MANIFEST_PATH,
    serializeCoverageManifest(manifest),
    { encoding: "utf8", mode: 0o644 },
  );
  await writeFile(
    SECRET_REFERENCE_PATH,
    serializeSecretReferenceSidecar(sidecar),
    { encoding: "utf8", mode: 0o600 },
  );
  await chmod(SECRET_REFERENCE_PATH, 0o600);

  logger.info(
    `[MetadataCrosswalk][generate][BLOCK_WRITE_ARTIFACTS] total=${validation.total} unclassified=${validation.unclassified} approvedExclusions=${validation.approvedExclusions} secretRefs=${sidecar.secretRefs.length}`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (error instanceof MetadataCrosswalkError) {
      console.error(
        `[MetadataCrosswalk][generate][BLOCK_WRITE_ARTIFACTS] code=${error.code} field=${error.field ?? "unknown"}`,
      );
    } else {
      console.error(
        "[MetadataCrosswalk][generate][BLOCK_WRITE_ARTIFACTS] generation failed",
      );
    }
    process.exitCode = 1;
  }
}
