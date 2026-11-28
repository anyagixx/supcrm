// START_CONTRACT: createSecuritySuite / runSecuritySelfTest
// INPUTS: Typed adversarial security checks plus an injected probe over real identity logic.
// OUTPUTS: Fail-closed results with secret-free diagnostics, and a self-test proving that an
//         injected deliberate regression makes the suite fail.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed checks or probe observations.
// INVARIANT: A leak or an unexpected allow is a failure; diagnostic text never repeats a secret.
// END_CONTRACT: createSecuritySuite / runSecuritySelfTest

import {
  compareText,
  failInvalid,
  logParityMarker,
  PARITY_LOG_MARKERS,
  requireArray,
  requireRecord,
  requireString,
  resolveParityLogger,
  type ParityLogger,
} from "./contract";

export type SecurityCheckKind =
  | "cross-tenant"
  | "client-internal-entity"
  | "secret-leak-log"
  | "secret-leak-dto"
  | "payload-redaction"
  | "permission-vocabulary";

export interface SecurityProbeInput {
  readonly operation: "authorize" | "project-dto" | "authenticate";
  readonly permission?: string;
  readonly actor?: Readonly<Record<string, unknown>>;
  readonly resource?: Readonly<Record<string, unknown>>;
  readonly payload?: unknown;
}

export interface SecurityProbeObservation {
  readonly decision?: "allow" | "deny";
  readonly reason?: string;
  readonly dto?: unknown;
  readonly logs?: readonly string[];
  readonly errorCode?: string;
  readonly errorField?: string;
}

export interface SecurityProbe {
  readonly id: string;
  readonly probe: (input: SecurityProbeInput) => Promise<SecurityProbeObservation>;
}

export type SecurityExpectation =
  | {
      readonly mode: "deny";
      readonly reason: string;
      readonly acceptErrorCode?: string;
    }
  | {
      readonly mode: "redact";
      readonly forbiddenKeys: readonly string[];
      readonly forbiddenLiterals: readonly string[];
      readonly requiredKeys: readonly string[];
    }
  | {
      readonly mode: "log-hygiene";
      readonly forbiddenLiterals: readonly string[];
      readonly requiredMarkers?: readonly string[];
    };

export interface SecurityCase {
  readonly id: string;
  readonly kind: SecurityCheckKind;
  readonly title: string;
  readonly input: SecurityProbeInput;
  readonly expect: SecurityExpectation;
}

export type SecurityFailureCode =
  | "unexpected-allow"
  | "unexpected-deny"
  | "wrong-reason"
  | "wrong-error-code"
  | "secret-in-dto"
  | "secret-in-log"
  | "missing-required-field"
  | "missing-marker";

export interface SecurityFailure {
  readonly code: SecurityFailureCode;
  readonly field: string | undefined;
  /** Secret-free diagnostic text. */
  readonly message: string;
}

export interface SecurityCaseResult {
  readonly caseId: string;
  readonly kind: SecurityCheckKind;
  readonly title: string;
  readonly passed: boolean;
  readonly failures: readonly SecurityFailure[];
}

export interface SecuritySuiteResult {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly ok: boolean;
  readonly cases: readonly SecurityCaseResult[];
  readonly marker: string;
}

export interface SecuritySuite {
  readonly run: (options?: {
    readonly probe?: SecurityProbe;
  }) => Promise<SecuritySuiteResult>;
}

export interface CreateSecuritySuiteOptions {
  readonly probe: SecurityProbe;
  readonly cases?: readonly SecurityCase[];
  readonly logger?: ParityLogger;
}

export interface SecuritySelfTestResult {
  readonly baselinePassed: boolean;
  readonly regressionDetected: boolean;
  readonly regressedFailureIds: readonly string[];
  readonly passed: boolean;
}

function failure(
  code: SecurityFailureCode,
  message: string,
  field?: string,
): SecurityFailure {
  return Object.freeze({ code, message, field });
}

function collectKeys(value: unknown, keys: Set<string>, depth = 0): void {
  if (depth > 12 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const entry of value) collectKeys(entry, keys, depth + 1);
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    keys.add(key);
    collectKeys(entry, keys, depth + 1);
  }
}

function containsLiteral(value: unknown, literal: string): boolean {
  if (literal.length === 0) return false;
  if (typeof value === "string") return value.includes(literal);
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some((entry) => containsLiteral(entry, literal));
  return Object.values(value as Record<string, unknown>).some((entry) =>
    containsLiteral(entry, literal),
  );
}

function readStringArray(value: unknown, field: string): readonly string[] {
  return requireArray(value, field).map((entry, index) =>
    requireString(entry, `${field}[${index}]`),
  );
}

function readProbeInput(value: unknown, field: string): SecurityProbeInput {
  const record = requireRecord(value, field);
  const operation = requireString(record["operation"], `${field}.operation`);
  if (
    operation !== "authorize" &&
    operation !== "project-dto" &&
    operation !== "authenticate"
  ) {
    failInvalid(`${field}.operation`, "must be authorize, project-dto or authenticate.");
  }
  const permission = record["permission"];
  if (permission !== undefined && typeof permission !== "string") {
    failInvalid(`${field}.permission`, "must be a string when present.");
  }
  const actor =
    record["actor"] === undefined
      ? undefined
      : Object.freeze(requireRecord(record["actor"], `${field}.actor`));
  const resource =
    record["resource"] === undefined
      ? undefined
      : Object.freeze(requireRecord(record["resource"], `${field}.resource`));
  return Object.freeze({
    operation,
    ...(permission === undefined ? {} : { permission }),
    ...(actor === undefined ? {} : { actor }),
    ...(resource === undefined ? {} : { resource }),
    ...(record["payload"] === undefined ? {} : { payload: record["payload"] }),
  });
}

function readExpectation(value: unknown, field: string): SecurityExpectation {
  const record = requireRecord(value, field);
  const mode = requireString(record["mode"], `${field}.mode`);
  if (mode === "deny") {
    const acceptErrorCode = record["acceptErrorCode"];
    if (acceptErrorCode !== undefined && typeof acceptErrorCode !== "string") {
      failInvalid(`${field}.acceptErrorCode`, "must be a string when present.");
    }
    return Object.freeze({
      mode: "deny",
      reason: requireString(record["reason"], `${field}.reason`),
      ...(acceptErrorCode === undefined ? {} : { acceptErrorCode }),
    });
  }
  if (mode === "redact") {
    return Object.freeze({
      mode: "redact",
      forbiddenKeys: readStringArray(record["forbiddenKeys"], `${field}.forbiddenKeys`),
      forbiddenLiterals: readStringArray(
        record["forbiddenLiterals"],
        `${field}.forbiddenLiterals`,
      ),
      requiredKeys: readStringArray(record["requiredKeys"], `${field}.requiredKeys`),
    });
  }
  if (mode === "log-hygiene") {
    const requiredMarkers = record["requiredMarkers"];
    return Object.freeze({
      mode: "log-hygiene",
      forbiddenLiterals: readStringArray(
        record["forbiddenLiterals"],
        `${field}.forbiddenLiterals`,
      ),
      ...(requiredMarkers === undefined
        ? {}
        : { requiredMarkers: readStringArray(requiredMarkers, `${field}.requiredMarkers`) }),
    });
  }
  failInvalid(`${field}.mode`, "must be deny, redact or log-hygiene.");
}

function readCase(value: unknown, field: string): SecurityCase {
  const record = requireRecord(value, field);
  const kind = requireString(record["kind"], `${field}.kind`);
  const kinds: readonly string[] = [
    "cross-tenant",
    "client-internal-entity",
    "secret-leak-log",
    "secret-leak-dto",
    "payload-redaction",
    "permission-vocabulary",
  ];
  if (!kinds.includes(kind)) {
    failInvalid(`${field}.kind`, "must be a supported security check kind.");
  }
  return Object.freeze({
    id: requireString(record["id"], `${field}.id`),
    kind: kind as SecurityCheckKind,
    title: requireString(record["title"], `${field}.title`),
    input: readProbeInput(record["input"], `${field}.input`),
    expect: readExpectation(record["expect"], `${field}.expect`),
  });
}

function evaluateCase(
  securityCase: SecurityCase,
  observation: SecurityProbeObservation,
): readonly SecurityFailure[] {
  const failures: SecurityFailure[] = [];
  const expectation = securityCase.expect;
  if (expectation.mode === "deny") {
    const acceptedByError =
      expectation.acceptErrorCode !== undefined &&
      observation.errorCode === expectation.acceptErrorCode;
    if (observation.decision !== "deny" && !acceptedByError) {
      failures.push(
        failure(
          "unexpected-allow",
          "The adversarial request was not denied.",
          "decision",
        ),
      );
    } else if (
      !acceptedByError &&
      observation.reason !== expectation.reason
    ) {
      failures.push(
        failure(
          "wrong-reason",
          "The request was denied for a different policy reason than the approved one.",
          "reason",
        ),
      );
    }
    return Object.freeze(failures);
  }
  if (expectation.mode === "redact") {
    if (observation.dto === undefined) {
      failures.push(
        failure("missing-required-field", "The probe returned no projected DTO.", "dto"),
      );
      return Object.freeze(failures);
    }
    const keys = new Set<string>();
    collectKeys(observation.dto, keys);
    for (const forbidden of expectation.forbiddenKeys) {
      if (keys.has(forbidden)) {
        failures.push(
          failure(
            "secret-in-dto",
            "A sensitive field survived the API projection.",
            forbidden,
          ),
        );
      }
    }
    for (const literal of expectation.forbiddenLiterals) {
      if (containsLiteral(observation.dto, literal)) {
        failures.push(
          failure(
            "secret-in-dto",
            "A secret value survived the API projection.",
            "dto",
          ),
        );
      }
    }
    for (const required of expectation.requiredKeys) {
      if (!keys.has(required)) {
        failures.push(
          failure(
            "missing-required-field",
            "A public field the client is entitled to was dropped.",
            required,
          ),
        );
      }
    }
    return Object.freeze(failures);
  }
  const logs = observation.logs ?? [];
  for (const literal of expectation.forbiddenLiterals) {
    if (logs.some((line) => line.includes(literal))) {
      failures.push(
        failure(
          "secret-in-log",
          "A log line contains a secret value.",
          "logs",
        ),
      );
      break;
    }
  }
  for (const marker of expectation.requiredMarkers ?? []) {
    if (!logs.some((line) => line.startsWith(marker))) {
      failures.push(
        failure(
          "missing-marker",
          "A required marker-free log line is missing.",
          "logs",
        ),
      );
    }
  }
  return Object.freeze(failures);
}

export function createSecuritySuite(
  options: CreateSecuritySuiteOptions,
): SecuritySuite {
  const record = requireRecord(options, "options");
  const logger = resolveParityLogger(
    record["logger"] as ParityLogger | undefined,
  );
  const defaultProbe = record["probe"] as SecurityProbe | undefined;
  if (
    defaultProbe === undefined ||
    defaultProbe === null ||
    typeof defaultProbe.probe !== "function"
  ) {
    failInvalid("probe", "must provide a probe() function.");
  }
  const cases = requireArray(record["cases"] ?? [], "cases").map(
    (value, index) => readCase(value, `cases[${index}]`),
  );
  const ids = new Set<string>();
  for (const securityCase of cases) {
    if (ids.has(securityCase.id)) {
      failInvalid("cases", "must not repeat a security case id.");
    }
    ids.add(securityCase.id);
  }

  const run = async (runOptions: {
    readonly probe?: SecurityProbe;
  } = {}): Promise<SecuritySuiteResult> => {
    const recordOptions = requireRecord(runOptions, "options");
    const probe = (recordOptions["probe"] ?? defaultProbe) as SecurityProbe;
    if (probe === null || typeof probe !== "object" || typeof probe.probe !== "function") {
      failInvalid("probe", "must provide a probe() function.");
    }
    logParityMarker(logger, PARITY_LOG_MARKERS.security);
    const results: SecurityCaseResult[] = [];
    for (const securityCase of cases) {
      let observation: SecurityProbeObservation;
      try {
        const raw = await probe.probe(securityCase.input);
        const observationRecord = requireRecord(raw, "observation");
        const decision = observationRecord["decision"];
        if (decision !== undefined && decision !== "allow" && decision !== "deny") {
          failInvalid("observation.decision", "must be allow or deny.");
        }
        const logs = observationRecord["logs"];
        if (logs !== undefined) {
          readStringArray(logs, "observation.logs");
        }
        observation = Object.freeze({
          ...(decision === undefined ? {} : { decision }),
          ...(observationRecord["reason"] === undefined
            ? {}
            : { reason: requireString(observationRecord["reason"], "observation.reason") }),
          ...(observationRecord["dto"] === undefined
            ? {}
            : { dto: observationRecord["dto"] }),
          ...(logs === undefined ? {} : { logs: Object.freeze([...(logs as readonly string[])]) }),
          ...(observationRecord["errorCode"] === undefined
            ? {}
            : { errorCode: requireString(observationRecord["errorCode"], "observation.errorCode") }),
          ...(observationRecord["errorField"] === undefined
            ? {}
            : { errorField: requireString(observationRecord["errorField"], "observation.errorField") }),
        });
      } catch {
        observation = Object.freeze({
          logs: Object.freeze([
            "The injected security probe failed to produce a typed observation.",
          ]),
        });
      }
      const failures = evaluateCase(securityCase, observation);
      results.push(
        Object.freeze({
          caseId: securityCase.id,
          kind: securityCase.kind,
          title: securityCase.title,
          passed: failures.length === 0,
          failures,
        }),
      );
    }
    const passed = results.filter((result) => result.passed).length;
    return Object.freeze({
      total: results.length,
      passed,
      failed: results.length - passed,
      ok: results.every((result) => result.passed),
      cases: Object.freeze(results),
      marker: PARITY_LOG_MARKERS.security,
    });
  };

  return Object.freeze({ run });
}

/**
 * Proves the suite is fail-closed: the baseline must pass and the same suite
 * must fail against a deliberately regressed probe.
 */
export async function runSecuritySelfTest(options: {
  readonly suite: SecuritySuite;
  readonly regressedProbe: SecurityProbe;
}): Promise<SecuritySelfTestResult> {
  const record = requireRecord(options, "options");
  const suite = record["suite"] as SecuritySuite | undefined;
  if (suite === undefined || typeof suite.run !== "function") {
    failInvalid("suite", "must provide a run() function.");
  }
  const regressedProbe = record["regressedProbe"] as SecurityProbe | undefined;
  if (regressedProbe === undefined || typeof regressedProbe.probe !== "function") {
    failInvalid("regressedProbe", "must provide a probe() function.");
  }
  const baseline = await suite.run();
  const regressed = await suite.run({ probe: regressedProbe });
  const regressedFailureIds = regressed.cases
    .filter((result) => !result.passed)
    .map((result) => result.caseId)
    .sort(compareText);
  return Object.freeze({
    baselinePassed: baseline.ok,
    regressionDetected: regressed.failed > 0,
    regressedFailureIds: Object.freeze(regressedFailureIds),
    passed: baseline.ok && regressed.failed > 0,
  });
}
