// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify complete, deterministic, fail-closed, and secret-free M-005 crosswalk behavior.
// SCOPE: Scoped Bun tests for parsing, mappings, validation, artifacts, and security boundaries.
// DEPENDS: M-005 implementation; read-only SUP XML evidence; governed graph index.
// LINKS: docs/modules/M-005.xml; docs/verification/V-M-005.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// baseline tests -> 621 unique direct objects, safe sources, valid modules, and deterministic artifacts
// mapping tests -> corrected critical ownership and representative domain mappings
// failure tests -> unknown Catalog/Report, invalid modules, and malformed input fail closed
// security tests -> opaque secretRefs with no sentinel values in manifests, sidecars, or logs
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Assert exact direct-child coverage and nested-metadata exclusion.
// - Assert critical corrected mappings and fail-closed unknown Catalog/Report handling.
// - Assert byte-identical canonical output for reordered valid manifests.
// - Assert committed generated artifact parity and restricted secret sidecars.
// - Assert secret sentinels never cross the metadata-name/ID boundary.
// - Assert fixed 621 coverage, exact approved rules, and strict allowlisted fields.
// - Skip the dump-dependent suites explicitly when the local-only sup_conf_xml dump is absent.
// END_CHANGE_SUMMARY

import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  METADATA_CROSSWALK_LOG_MARKERS,
  MetadataCrosswalkError,
  buildCoverageManifest,
  buildSecretReferenceSidecar,
  parseSupDump,
  serializeCoverageManifest,
  serializeSecretReferenceSidecar,
  validateCrosswalk,
  type MetadataCrosswalkManifest,
  type MetadataCrosswalkObject,
  type ParsedSupDump,
} from "./index";

const WORKSPACE_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const CONFIG_DUMP_PATH = resolve(WORKSPACE_ROOT, "sup_conf_xml/ConfigDumpInfo.xml");
const CONFIGURATION_PATH = resolve(WORKSPACE_ROOT, "sup_conf_xml/Configuration.xml");
const GRAPH_INDEX_PATH = resolve(WORKSPACE_ROOT, "docs/graph-index.xml");
const MANIFEST_PATH = resolve(
  WORKSPACE_ROOT,
  "packages/migration/generated/sup-metadata-crosswalk.json",
);
const SECRET_REFERENCE_PATH = resolve(
  WORKSPACE_ROOT,
  "packages/migration/generated/sup-metadata-crosswalk-secret-refs.json",
);

// Two-mode suite (M-005). The proprietary `sup_conf_xml/` 1C dump is deliberately excluded from the
// public repository, so every dump-derived value is loaded once in `beforeAll` and only when
// `sup_conf_xml/ConfigDumpInfo.xml` (plus its Configuration.xml sibling) is present:
//   - dump present (local / private CI): all 26 tests execute with the real dump and unchanged
//     assertions (621 direct objects, exact mappings, canonical artifacts, secret boundary);
//   - dump absent (public repository): every dump-dependent suite skips with an explicit reason
//     and one dedicated skipped test names the missing private dump.
// Nothing is read from the dump at import time, so a missing dump can never crash module loading.
const DUMP_PRESENT =
  existsSync(CONFIG_DUMP_PATH) && existsSync(CONFIGURATION_PATH);

/** Exact, machine-visible reason used by the dedicated skipped test in the public repository. */
const DUMP_UNAVAILABLE_REASON =
  "sup_conf_xml dump unavailable — M-005 metadata crosswalk requires the private 1C dump";

let configDumpXml: string;
let configurationXml: string;
let graphIndexXml: string;
let parsed: ParsedSupDump;
let manifest: MetadataCrosswalkManifest;

beforeAll(async () => {
  if (!DUMP_PRESENT) {
    return;
  }
  [configDumpXml, configurationXml, graphIndexXml] = await Promise.all([
    readFile(CONFIG_DUMP_PATH, "utf8"),
    readFile(CONFIGURATION_PATH, "utf8"),
    readFile(GRAPH_INDEX_PATH, "utf8"),
  ]);
  parsed = parseSupDump({ configDumpXml, configurationXml });
  manifest = buildCoverageManifest({ parsed, graphIndexXml });
});

function captureError(action: () => unknown): MetadataCrosswalkError {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(MetadataCrosswalkError);
    return error as MetadataCrosswalkError;
  }
  throw new Error("Expected a MetadataCrosswalkError.");
}

function replaceOnce(
  source: string,
  search: string,
  replacement: string,
): string {
  expect(source).toContain(search);
  return source.replace(search, replacement);
}

function targetFor(metadataType: string, nameRu: string): string {
  const object = manifest.objects.find(
    (candidate) =>
      candidate.metadataType === metadataType && candidate.nameRu === nameRu,
  );
  expect(object).toBeDefined();
  return object?.targetModule ?? "missing";
}

function replaceObject(
  source: MetadataCrosswalkManifest,
  metadataType: string,
  nameRu: string,
  changes: Partial<MetadataCrosswalkObject>,
): MetadataCrosswalkManifest {
  let replaced = false;
  const objects = source.objects.map((object) => {
    if (object.metadataType !== metadataType || object.nameRu !== nameRu) {
      return object;
    }
    replaced = true;
    return { ...object, ...changes };
  });
  expect(replaced).toBe(true);
  return { ...source, objects };
}

describe.skipIf(!DUMP_PRESENT)("M-005 direct metadata coverage", () => {
  test("accounts for exactly 621 unique direct objects including Configuration.SUP", () => {
    expect(parsed.objects).toHaveLength(621);
    expect(manifest.objects).toHaveLength(621);
    expect(new Set(parsed.objects.map((object) => `${object.metadataType}.${object.nameRu}`)).size).toBe(621);
    expect(new Set(parsed.objects.map((object) => object.uuid)).size).toBe(621);
    expect(new Set(manifest.objects.map((object) => `${object.metadataType}.${object.nameRu}`)).size).toBe(621);
    expect(new Set(manifest.objects.map((object) => object.uuid)).size).toBe(621);
    expect(
      manifest.objects.filter(
        (object) =>
          object.metadataType === "Configuration" && object.nameRu === "SUP",
      ),
    ).toHaveLength(1);
    expect(manifest.summary).toEqual({
      total: 621,
      unclassified: 0,
      approvedExclusions: 0,
    });
  });

  test("does not count nested one-dot metadata names", () => {
    const nestedName = "Catalog.ВложенныйЛожныйОбъект";
    const injected = replaceOnce(
      configDumpXml,
      "</Metadata>",
      `\t\t\t<Metadata name="${nestedName}" id="11111111-1111-4111-8111-111111111111"/>\n\t\t</Metadata>`,
    );
    const candidate = parseSupDump({
      configDumpXml: injected,
      configurationXml,
    });

    expect(candidate.objects).toHaveLength(621);
    expect(
      candidate.objects.some(
        (object) => `${object.metadataType}.${object.nameRu}` === nestedName,
      ),
    ).toBe(false);
  });

  test("all source paths are safe repository-relative files", async () => {
    for (const object of manifest.objects) {
      expect(isAbsolute(object.sourcePath)).toBe(false);
      expect(object.sourcePath.startsWith("sup_conf_xml/")).toBe(true);
      expect(object.sourcePath.split("/")).not.toContain("..");
      expect(object.sourcePath.split("/")).not.toContain("");
    }

    const existence = await Promise.all(
      manifest.objects.map((object) =>
        Bun.file(resolve(WORKSPACE_ROOT, object.sourcePath)).exists(),
      ),
    );
    const missing = manifest.objects
      .filter((_object, index) => !existence[index])
      .map((object) => object.sourcePath);
    expect(missing).toEqual([]);
  });

  test("all target modules exist and coverage validates", () => {
    const validation = validateCrosswalk({ manifest, graphIndexXml });
    expect(validation).toEqual({
      valid: true,
      total: 621,
      unclassified: 0,
      approvedExclusions: 0,
    });
    for (const object of manifest.objects) {
      expect(graphIndexXml).toContain(`<${object.targetModule} `);
    }
  });

  test("uses only supported classifications and no initial exclusions", () => {
    expect(
      manifest.objects.every((object) =>
        ["port", "platform-replacement", "approved-exclusion"].includes(
          object.classification,
        ),
      ),
    ).toBe(true);
    expect(
      manifest.objects.filter(
        (object) => object.classification === "approved-exclusion",
      ),
    ).toHaveLength(0);
    expect(manifest.objects.every((object) => object.approvalRef === undefined)).toBe(true);
  });
});

describe.skipIf(!DUMP_PRESENT)("M-005 corrected and representative mappings", () => {
  test("preserves every critical corrected mapping", () => {
    const criticalMappings: ReadonlyArray<readonly [string, string, string]> = [
      ["Document", "Задание", "M-021"],
      ["Document", "Инцидент", "M-021"],
      ["Document", "ЕжедневныйСрезПоЗадачам", "M-055"],
      ["Catalog", "Базы", "M-012"],
      ["Catalog", "Сервера", "M-012"],
      ["Catalog", "УчетныеЗаписиОблаков", "M-012"],
      ["Catalog", "ТипыРаботАдминистрирования", "M-014"],
      ["InformationRegister", "ЗадачиДляОплаты", "M-030"],
      ["InformationRegister", "RFCДляОплаты", "M-030"],
      ["InformationRegister", "ЛистУчета", "M-031"],
      ["InformationRegister", "ЗагруженностьСотрудников", "M-026"],
      ["InformationRegister", "РабочееВремя", "M-027"],
      ["InformationRegister", "ПроизводственныйКалендарь", "M-027"],
      ["InformationRegister", "ТабельПосещений", "M-027"],
      ["InformationRegister", "ИсторияИзмененияДанных", "M-004"],
      ["InformationRegister", "МенеджерИзменилДокумент", "M-004"],
      ["AccumulationRegister", "ПотериПоЛУВР", "M-031"],
      ["AccumulationRegister", "ПотериПоЛУВРДетали", "M-031"],
      ["AccumulationRegister", "ОплатаПоRFC", "M-031"],
      ["AccumulationRegister", "РасчетныйЛист", "M-032"],
      ["AccumulationRegister", "РасчетОтпускныхДней", "M-028"],
    ];

    for (const [metadataType, nameRu, targetModule] of criticalMappings) {
      expect(targetFor(metadataType, nameRu)).toBe(targetModule);
    }
  });

  test("maps the remaining required domains to their owners", () => {
    const mappings: ReadonlyArray<readonly [string, string, string]> = [
      ["Document", "Проект", "M-020"],
      ["Document", "Задача", "M-022"],
      ["InformationRegister", "ЗадачиИстория", "M-022"],
      ["InformationRegister", "СтатусыЗадач", "M-022"],
      ["Catalog", "Заметки", "M-023"],
      ["Document", "Проблема", "M-024"],
      ["Document", "Релиз", "M-025"],
      ["Document", "ОтчетОРаботе", "M-026"],
      ["Document", "ГрафикРабочегоВремени", "M-027"],
      ["Document", "ЗаявлениеНаОтпуск", "M-028"],
      ["Document", "ЛистУчета", "M-031"],
      ["Document", "РасчетныйЛист", "M-032"],
      ["Report", "RFC", "M-053"],
      ["ScheduledJob", "ПочтовыйКлиент", "M-055"],
      ["Role", "ПолныеПрава", "M-003"],
      ["SessionParameter", "ТекущийПользователь", "M-003"],
      ["Constant", "ЗаголовокСистемы", "M-008"],
      ["FunctionalOption", "ИспользоватьЗаметки", "M-023"],
      ["Catalog", "ПочтовыеЯщики", "M-041"],
      ["Catalog", "Telegram_КомандыСистемы", "M-042"],
      ["Document", "ТелефонныйЗвонок", "M-043"],
      ["InformationRegister", "ПрисоединенныеФайлы", "M-044"],
      ["DataProcessor", "WEBКоммуникатор", "M-052"],
      ["DataProcessor", "ЗадачиМенеджера", "M-050"],
      ["DataProcessor", "ЗадачиРазработчика", "M-050"],
      ["DataProcessor", "ИсправлениеОшибокБД", "M-054"],
      ["CommonPicture", "Органайзер", "M-008"],
      ["Enum", "ТипыКонсультаций", "M-014"],
      ["Catalog", "Договоры", "M-013"],
      ["Catalog", "КонтактныеЛица", "M-010"],
      ["Catalog", "Сотрудники", "M-011"],
      ["Catalog", "Системы", "M-012"],
      ["InformationRegister", "ПравилаОбмена", "M-006"],
    ];

    for (const [metadataType, nameRu, targetModule] of mappings) {
      expect(targetFor(metadataType, nameRu)).toBe(targetModule);
    }
    expect(targetFor("Constant", "ЗаголовокСистемы")).toBe("M-008");
  });
});

describe.skipIf(!DUMP_PRESENT)("M-005 deterministic artifacts", () => {
  test("serializes equal manifests byte-for-byte", () => {
    const first = serializeCoverageManifest(manifest);
    const second = serializeCoverageManifest(manifest);
    const rebuilt = buildCoverageManifest({ parsed, graphIndexXml });

    expect(first).toBe(second);
    expect(serializeCoverageManifest(rebuilt)).toBe(first);
    expect(first.endsWith("\n")).toBe(true);
  });

  test("canonicalizes equivalent reordered valid manifests byte-for-byte", () => {
    const reordered: MetadataCrosswalkManifest = {
      summary: {
        approvedExclusions: manifest.summary.approvedExclusions,
        unclassified: manifest.summary.unclassified,
        total: manifest.summary.total,
      },
      objects: [...manifest.objects].reverse().map((object) => ({
        ruleId: object.ruleId,
        classification: object.classification,
        targetModule: object.targetModule,
        sourcePath: object.sourcePath,
        uuid: object.uuid,
        nameRu: object.nameRu,
        metadataType: object.metadataType,
        ...(object.approvalRef === undefined ? {} : { approvalRef: object.approvalRef }),
      })),
      configuration: {
        version: manifest.configuration.version,
        uuid: manifest.configuration.uuid,
        name: manifest.configuration.name,
      },
      schemaVersion: manifest.schemaVersion,
    };

    expect(validateCrosswalk({ manifest: reordered, graphIndexXml })).toEqual({
      valid: true,
      total: 621,
      unclassified: 0,
      approvedExclusions: 0,
    });
    expect(serializeCoverageManifest(reordered)).toBe(
      serializeCoverageManifest(manifest),
    );
    const last = manifest.objects[manifest.objects.length - 1];
    expect(last).toBeDefined();
    expect(reordered.objects[0]).toMatchObject({
      metadataType: last?.metadataType,
      nameRu: last?.nameRu,
      uuid: last?.uuid,
    });
  });

  test("normalizes summary totals from projected objects without mutating input", () => {
    const staleSummary: MetadataCrosswalkManifest = {
      ...manifest,
      summary: { total: 1, unclassified: 1, approvedExclusions: 1 },
    };
    const before = JSON.stringify(staleSummary);
    const serialized = serializeCoverageManifest(staleSummary);

    expect(JSON.parse(serialized).summary).toEqual(manifest.summary);
    expect(JSON.stringify(staleSummary)).toBe(before);
  });

  test("orders objects deterministically by type, Russian name, and UUID", () => {
    const keys = manifest.objects.map(
      (object) => `${object.metadataType}\u0000${object.nameRu}\u0000${object.uuid}`,
    );
    expect(keys).toEqual([...keys].sort());
  });

  test("committed manifest and restricted sidecar match generated output", async () => {
    const [committedManifest, committedSidecar] = await Promise.all([
      readFile(MANIFEST_PATH, "utf8"),
      readFile(SECRET_REFERENCE_PATH, "utf8"),
    ]);
    expect(committedManifest).toBe(serializeCoverageManifest(manifest));
    expect(committedSidecar).toBe(
      serializeSecretReferenceSidecar(buildSecretReferenceSidecar(parsed)),
    );
    expect(committedManifest).not.toContain("secretRefs");
    expect((await stat(SECRET_REFERENCE_PATH)).mode & 0o777).toBe(0o600);
  });

  test("manifest has the required schema shape", () => {
    expect(Object.keys(manifest)).toEqual([
      "schemaVersion",
      "configuration",
      "objects",
      "summary",
    ]);
    expect(manifest.configuration).toEqual({
      name: "SUP",
      uuid: "5c12b53d-5fe1-44a1-8d1f-1c4f263ba7b6",
      version: "2.05",
    });
    for (const object of manifest.objects) {
      const keys = Object.keys(object);
      expect(keys).toContain("metadataType");
      expect(keys).toContain("nameRu");
      expect(keys).toContain("uuid");
      expect(keys).toContain("sourcePath");
      expect(keys).toContain("targetModule");
      expect(keys).toContain("classification");
      expect(keys).toContain("ruleId");
    }
  });
});

describe.skipIf(!DUMP_PRESENT)("M-005 fail-closed validation", () => {
  test("rejects a truncated Configuration.SUP-only manifest despite a matching summary", () => {
    const configurationObject = manifest.objects.find(
      (object) =>
        object.metadataType === "Configuration" && object.nameRu === "SUP",
    );
    expect(configurationObject).toBeDefined();
    if (configurationObject === undefined) {
      throw new Error("Configuration.SUP is missing from the baseline manifest.");
    }
    const truncated: MetadataCrosswalkManifest = {
      ...manifest,
      objects: [configurationObject],
      summary: { total: 1, unclassified: 0, approvedExclusions: 0 },
    };
    const error = captureError(() =>
      validateCrosswalk({ manifest: truncated, graphIndexXml }),
    );

    expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
    expect(error.field).toBe("input.manifest.objects");
    expect(error.message).toContain("exactly 621 objects");
    expect(error.message).toContain("received 1");
  });

  test("rejects an expectedTotal override as an unsupported input property", () => {
    const configurationObject = manifest.objects.find(
      (object) =>
        object.metadataType === "Configuration" && object.nameRu === "SUP",
    );
    expect(configurationObject).toBeDefined();
    if (configurationObject === undefined) {
      throw new Error("Configuration.SUP is missing from the baseline manifest.");
    }
    const truncated: MetadataCrosswalkManifest = {
      ...manifest,
      objects: [configurationObject],
      summary: { total: 1, unclassified: 0, approvedExclusions: 0 },
    };
    const inputWithOverride = {
      manifest: truncated,
      graphIndexXml,
      expectedTotal: 1,
    };
    const error = captureError(() => validateCrosswalk(inputWithOverride));

    expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
    expect(error.field).toBe("input");
    expect(error.message).toContain("unsupported fields");
  });

  test("rejects sentinel extra fields at every validation layer and cannot serialize them", () => {
    const sentinel = "SUP_UNSUPPORTED_FIELD_SENTINEL_DO_NOT_SERIALIZE_7c31aa";
    const pollutedInput = { manifest, graphIndexXml, unsupportedField: sentinel };
    const pollutedManifest = { ...manifest, unsupportedField: sentinel };
    const pollutedConfiguration = {
      ...manifest.configuration,
      unsupportedField: sentinel,
    };
    const pollutedSummary = { ...manifest.summary, unsupportedField: sentinel };
    const pollutedObjects = manifest.objects.map((object) => ({
      ...object,
      unsupportedField: sentinel,
    }));
    const cases: ReadonlyArray<{
      readonly candidate: {
        readonly manifest: MetadataCrosswalkManifest;
        readonly graphIndexXml: string;
      };
      readonly expectedField: string;
    }> = [
      {
        candidate: pollutedInput,
        expectedField: "input",
      },
      {
        candidate: { manifest: pollutedManifest, graphIndexXml },
        expectedField: "input.manifest",
      },
      {
        candidate: {
          manifest: { ...manifest, configuration: pollutedConfiguration },
          graphIndexXml,
        },
        expectedField: "input.manifest.configuration",
      },
      {
        candidate: {
          manifest: { ...manifest, summary: pollutedSummary },
          graphIndexXml,
        },
        expectedField: "input.manifest.summary",
      },
      {
        candidate: {
          manifest: { ...manifest, objects: pollutedObjects },
          graphIndexXml,
        },
        expectedField: "input.manifest.objects[0]",
      },
    ];

    for (const { candidate, expectedField } of cases) {
      const error = captureError(() => validateCrosswalk(candidate));
      expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
      expect(error.field).toBe(expectedField);
      expect(error.message).not.toContain(sentinel);
      expect(serializeCoverageManifest(candidate.manifest)).not.toContain(sentinel);
    }
  });

  test("rejects unknown Catalog and Report candidates without approved rules", () => {
    const candidates: ReadonlyArray<{
      readonly metadataType: "Catalog" | "Report";
      readonly originalName: string;
      readonly unknownName: string;
      readonly sourcePath: string;
      readonly ruleId: string;
    }> = [
      {
        metadataType: "Catalog",
        originalName: "Базы",
        unknownName: "НовыйНеизвестныйКаталог",
        sourcePath: "sup_conf_xml/Catalogs/НовыйНеизвестныйКаталог.xml",
        ruleId: "catalog.unapproved-candidate",
      },
      {
        metadataType: "Report",
        originalName: "RFC",
        unknownName: "НовыйНеизвестныйОтчет",
        sourcePath: "sup_conf_xml/Reports/НовыйНеизвестныйОтчет.xml",
        ruleId: "report.unapproved-candidate",
      },
    ];

    for (const candidate of candidates) {
      const changed = replaceObject(
        manifest,
        candidate.metadataType,
        candidate.originalName,
        {
          nameRu: candidate.unknownName,
          sourcePath: candidate.sourcePath,
          ruleId: candidate.ruleId,
        },
      );
      const error = captureError(() =>
        validateCrosswalk({ manifest: changed, graphIndexXml }),
      );

      expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
      expect(error.field).toContain("input.manifest.objects");
      expect(error.message).toContain(
        `${candidate.metadataType}.${candidate.unknownName}`,
      );
      expect(error.message).toContain("no approved crosswalk rule");
    }
  });

  test("rejects Document.Задача redirected to another existing module", () => {
    const redirected = replaceObject(manifest, "Document", "Задача", {
      targetModule: "M-020",
    });
    expect(graphIndexXml).toContain("<M-020 ");
    const error = captureError(() =>
      validateCrosswalk({ manifest: redirected, graphIndexXml }),
    );

    expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
    expect(error.field).toContain("input.manifest.objects");
    expect(error.message).toContain("does not match the approved crosswalk rule");
  });

  test("requires exact ruleId, classification, and approvalRef equality", () => {
    const mismatches: ReadonlyArray<Partial<MetadataCrosswalkObject>> = [
      { ruleId: "document.project" },
      { classification: "platform-replacement" },
      { approvalRef: "unapproved-extra-reference" },
      { approvalRef: "" },
    ];

    for (const changes of mismatches) {
      const changed = replaceObject(manifest, "Document", "Задача", changes);
      const error = captureError(() =>
        validateCrosswalk({ manifest: changed, graphIndexXml }),
      );

      expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
      expect(error.field).toContain("input.manifest.objects");
    }
  });

  test("rejects a synthetic unknown Catalog without a default mapping", () => {
    const candidateXml = replaceOnce(
      configDumpXml,
      'name="Catalog.Базы"',
      'name="Catalog.НовыйНеизвестныйКаталог"',
    );
    const candidate = parseSupDump({
      configDumpXml: candidateXml,
      configurationXml,
    });
    const error = captureError(() =>
      buildCoverageManifest({ parsed: candidate, graphIndexXml }),
    );

    expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
    expect(error.field).toContain("input.parsed.objects");
    expect(error.message).toContain("Catalog.НовыйНеизвестныйКаталог");
  });

  test("rejects a synthetic unknown Report without a default mapping", () => {
    const candidateXml = replaceOnce(
      configDumpXml,
      'name="Report.RFC"',
      'name="Report.НовыйНеизвестныйОтчет"',
    );
    const candidate = parseSupDump({
      configDumpXml: candidateXml,
      configurationXml,
    });
    const error = captureError(() =>
      buildCoverageManifest({ parsed: candidate, graphIndexXml }),
    );

    expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
    expect(error.field).toContain("input.parsed.objects");
    expect(error.message).toContain("Report.НовыйНеизвестныйОтчет");
  });

  test("rejects target modules absent from the graph index", () => {
    const invalidManifest: MetadataCrosswalkManifest = {
      ...manifest,
      objects: manifest.objects.map((object, index) =>
        index === 0 ? { ...object, targetModule: "M-999" } : object,
      ),
    };
    const error = captureError(() =>
      validateCrosswalk({ manifest: invalidManifest, graphIndexXml }),
    );

    expect(error.code).toBe("METADATACROSSWALK_INVALID_INPUT");
    expect(error.field).toBe("input.manifest.objects[0].targetModule");
  });

  test("rejects unsafe source paths and inconsistent summaries", () => {
    const unsafeManifest: MetadataCrosswalkManifest = {
      ...manifest,
      objects: manifest.objects.map((object, index) =>
        index === 0 ? { ...object, sourcePath: "../outside.xml" } : object,
      ),
    };
    expect(
      captureError(() =>
        validateCrosswalk({ manifest: unsafeManifest, graphIndexXml }),
      ).code,
    ).toBe("METADATACROSSWALK_INVALID_INPUT");

    const badSummary: MetadataCrosswalkManifest = {
      ...manifest,
      summary: { ...manifest.summary, unclassified: 1 },
    };
    expect(
      captureError(() =>
        validateCrosswalk({ manifest: badSummary, graphIndexXml }),
      ).code,
    ).toBe("METADATACROSSWALK_INVALID_INPUT");
  });

  test("requires an approval reference for an approved exclusion", () => {
    const excludedManifest: MetadataCrosswalkManifest = {
      ...manifest,
      objects: manifest.objects.map((object, index): MetadataCrosswalkObject => {
        if (index !== 0) return object;
        const { approvalRef, ...withoutApproval } = object;
        void approvalRef;
        return {
          ...withoutApproval,
          classification: "approved-exclusion" as const,
        };
      }),
      summary: { ...manifest.summary, approvedExclusions: 1 },
    };
    const error = captureError(() =>
      validateCrosswalk({ manifest: excludedManifest, graphIndexXml }),
    );

    expect(error.code).toBe("METADATACROSSWALK_POLICY_VIOLATION");
    expect(error.field).toBe("input.manifest.objects[0].approvalRef");
  });
});

describe.skipIf(!DUMP_PRESENT)("M-005 secret boundary and safe logs", () => {
  test("sidecar serialization projects opaque references and cannot leak extra fields", () => {
    const sentinel = "SUP_SIDECAR_FIELD_SENTINEL_DO_NOT_SERIALIZE_2b84ef";
    const sidecar = buildSecretReferenceSidecar(parsed);
    const polluted = {
      ...sidecar,
      unsupportedField: sentinel,
      configuration: { ...sidecar.configuration, unsupportedField: sentinel },
      secretRefs: sidecar.secretRefs.map((reference) => ({
        ...reference,
        unsupportedField: sentinel,
      })),
    };
    const serialized = serializeSecretReferenceSidecar(polluted);
    const projected = JSON.parse(serialized) as {
      secretRefs: Array<Record<string, unknown>>;
    };

    expect(serialized).not.toContain(sentinel);
    expect(
      projected.secretRefs.every((reference) =>
        Object.keys(reference).join(",") === "sourcePath,secretRef",
      ),
    ).toBe(true);
  });

  test("never serializes sentinel credential values and emits only opaque secretRefs", async () => {
    const sentinel = "SUP_SECRET_SENTINEL_DO_NOT_SERIALIZE_9f74c2";
    const secretAttribute =
      '<Metadata name="Catalog.Базы.TabularSection.ПользователиБазы.Attribute.ПарольДляБазы" id="3241786e-2a91-4276-94fb-eb51536403f0"/>';
    const secretAttributeWithValue = secretAttribute.replace(
      "/>",
      ` value="${sentinel}"/>`,
    );
    const catalogOpening =
      '<Metadata name="Catalog.Базы" id="429f3c16-2ec2-4e38-8819-4a0954fe411d" configVersion="f060fdfc5be4224c94e0cb224f0e251a00000000">';
    const candidateXml = replaceOnce(configDumpXml, secretAttribute, secretAttributeWithValue)
      .replace(catalogOpening, `${catalogOpening}<Payload>${sentinel}</Payload>`);
    const logs: string[] = [];
    const logger = {
      info: (message: string): void => {
        logs.push(message);
      },
    };

    const candidate = parseSupDump({
      configDumpXml: candidateXml,
      configurationXml,
      logger,
    });
    const candidateManifest = buildCoverageManifest({
      parsed: candidate,
      graphIndexXml,
    });
    validateCrosswalk({ manifest: candidateManifest, graphIndexXml }, logger);
    const sidecar = buildSecretReferenceSidecar(candidate);
    const manifestJson = serializeCoverageManifest(candidateManifest);
    const sidecarJson = serializeSecretReferenceSidecar(sidecar);

    expect(candidate.secretRefs.length).toBeGreaterThan(0);
    expect(
      candidate.secretRefs.every((reference) =>
        /^secretref_[0-9a-f]{64}$/u.test(reference.secretRef),
      ),
    ).toBe(true);
    expect(manifestJson).not.toContain(sentinel);
    expect(sidecarJson).not.toContain(sentinel);
    expect(logs.join("\n")).not.toContain(sentinel);
    expect(logs.join("\n")).toContain(
      METADATA_CROSSWALK_LOG_MARKERS.parseSupDump,
    );
    expect(logs.join("\n")).toContain(
      METADATA_CROSSWALK_LOG_MARKERS.validateCrosswalk,
    );

    const malformed = `<ConfigDumpInfo>${sentinel}`;
    const parseError = captureError(() =>
      parseSupDump({ configDumpXml: malformed, configurationXml }),
    );
    expect(parseError.code).toBe("METADATACROSSWALK_INVALID_INPUT");
    expect(parseError.message).not.toContain(sentinel);
  });
});

// Public-repository mode: one dedicated skipped test states the exact missing-dump reason so the
// skip is machine-visible instead of an unexplained green run. It is not registered when the dump
// exists, keeping the local suite at exactly the original 26 executing tests.
if (!DUMP_PRESENT) {
  describe("M-005 dump-dependent checks (public repository)", () => {
    test.skip(DUMP_UNAVAILABLE_REASON, () => {
      // Intentionally empty: the skipped test itself is the evidence that dump-backed checks ran nowhere.
    });
  });
}
