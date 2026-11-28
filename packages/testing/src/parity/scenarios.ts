// START_CONTRACT: createGoldenScenarioRunner
// INPUTS: Typed golden scenarios (given metadata state, when command, then expected state/events/errors)
//         and injected module ports that execute the command against real module logic.
// OUTPUTS: Per-scenario exact comparisons with zero unexplained differences and actionable diffs.
// ERRORS: PARITYVERIFICATION_INVALID_INPUT for malformed scenarios or duplicated port operations.
// INVARIANT: Assertions cover state, events and typed errors; "no throw" is never sufficient.
// END_CONTRACT: createGoldenScenarioRunner

import {
  failInvalid,
  logParityMarker,
  PARITY_LOG_MARKERS,
  requireArray,
  requireRecord,
  requireString,
  resolveParityLogger,
  type ParityLogger,
} from "./contract";

export interface ScenarioGiven {
  readonly tenantId: string;
  /** Representational metadata state the command starts from. */
  readonly state: Readonly<Record<string, unknown>>;
}

export interface ScenarioCommand {
  readonly operation: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface ScenarioErrorExpectation {
  readonly code: string;
  readonly field?: string;
}

export interface ScenarioExpectation {
  readonly state: Readonly<Record<string, unknown>>;
  readonly events: readonly string[];
  readonly errors: readonly ScenarioErrorExpectation[];
}

export interface GoldenScenario {
  readonly id: string;
  readonly moduleId: string;
  readonly title: string;
  readonly rule: string;
  readonly given: ScenarioGiven;
  readonly when: ScenarioCommand;
  readonly then: ScenarioExpectation;
}

export interface ScenarioOutcome {
  readonly state: Readonly<Record<string, unknown>>;
  readonly events: readonly string[];
  readonly errors: readonly ScenarioErrorExpectation[];
  readonly logs?: readonly string[];
}

export interface ScenarioModulePort {
  readonly id: string;
  readonly moduleId: string;
  readonly operations: readonly string[];
  readonly execute: (
    given: ScenarioGiven,
    command: ScenarioCommand,
  ) => Promise<ScenarioOutcome>;
}

export type ScenarioDifferenceKind =
  | "missing"
  | "extra"
  | "value"
  | "type"
  | "missing-port"
  | "invalid-outcome";

export interface ScenarioDifference {
  readonly kind: ScenarioDifferenceKind;
  readonly path: string;
  readonly expected: unknown;
  readonly actual: unknown;
  readonly message: string;
}

export interface ScenarioRunResult {
  readonly scenarioId: string;
  readonly moduleId: string;
  readonly title: string;
  readonly passed: boolean;
  readonly outcome: ScenarioOutcome | null;
  readonly differences: readonly ScenarioDifference[];
  readonly marker: string;
}

export interface ScenarioRunSummary {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly ok: boolean;
  readonly results: readonly ScenarioRunResult[];
}

export interface GoldenScenarioRunner {
  readonly run: (scenario: GoldenScenario) => Promise<ScenarioRunResult>;
  readonly runAll: (
    scenarios: readonly GoldenScenario[],
  ) => Promise<ScenarioRunSummary>;
}

export interface CreateGoldenScenarioRunnerOptions {
  readonly ports: readonly ScenarioModulePort[];
  readonly logger?: ParityLogger;
}

const MAX_DIFF_DEPTH = 12;
const MAX_DIFF_NODES = 5_000;

function difference(
  kind: ScenarioDifferenceKind,
  path: string,
  expected: unknown,
  actual: unknown,
  message: string,
): ScenarioDifference {
  return Object.freeze({ kind, path, expected, actual, message });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function diffValues(
  expected: unknown,
  actual: unknown,
  path: string,
  differences: ScenarioDifference[],
  state: { nodes: number },
  depth: number,
): void {
  state.nodes += 1;
  if (state.nodes > MAX_DIFF_NODES) {
    failInvalid("scenario", "must stay within the comparison budget.");
  }
  if (depth > MAX_DIFF_DEPTH) {
    failInvalid("scenario", "must stay within the comparison depth budget.");
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      differences.push(
        difference(
          "type",
          path,
          Array.isArray(expected) ? "array" : typeof expected,
          Array.isArray(actual) ? "array" : typeof actual,
          "The compared values have different collection types.",
        ),
      );
      return;
    }
    const length = Math.max(expected.length, actual.length);
    for (let index = 0; index < length; index += 1) {
      const expectedValue = expected[index];
      const actualValue = actual[index];
      if (index >= expected.length) {
        differences.push(
          difference(
            "extra",
            `${path}[${index}]`,
            undefined,
            actualValue,
            "The outcome exposes an array entry the fixture does not expect.",
          ),
        );
        continue;
      }
      if (index >= actual.length) {
        differences.push(
          difference(
            "missing",
            `${path}[${index}]`,
            expectedValue,
            undefined,
            "The outcome is missing an expected array entry.",
          ),
        );
        continue;
      }
      diffValues(
        expectedValue,
        actualValue,
        `${path}[${index}]`,
        differences,
        state,
        depth + 1,
      );
    }
    return;
  }
  if (isPlainObject(expected) || isPlainObject(actual)) {
    if (!isPlainObject(expected) || !isPlainObject(actual)) {
      differences.push(
        difference(
          "type",
          path,
          isPlainObject(expected) ? "object" : typeof expected,
          isPlainObject(actual) ? "object" : typeof actual,
          "The compared values have different object types.",
        ),
      );
      return;
    }
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of [...keys].sort()) {
      const expectedValue = expected[key];
      const actualValue = actual[key];
      const childPath = path.length === 0 ? key : `${path}.${key}`;
      if (!Object.hasOwn(expected, key)) {
        differences.push(
          difference(
            "extra",
            childPath,
            undefined,
            actualValue,
            "The outcome exposes a field the fixture does not expect.",
          ),
        );
        continue;
      }
      if (!Object.hasOwn(actual, key)) {
        differences.push(
          difference(
            "missing",
            childPath,
            expectedValue,
            undefined,
            "The outcome is missing an expected field.",
          ),
        );
        continue;
      }
      diffValues(
        expectedValue,
        actualValue,
        childPath,
        differences,
        state,
        depth + 1,
      );
    }
    return;
  }
  if (!Object.is(expected, actual)) {
    differences.push(
      difference(
        typeof expected === typeof actual ? "value" : "type",
        path,
        expected,
        actual,
        "The compared values differ.",
      ),
    );
  }
}

export function compareScenarioOutcome(
  scenario: GoldenScenario,
  outcome: ScenarioOutcome,
): readonly ScenarioDifference[] {
  const differences: ScenarioDifference[] = [];
  const state = { nodes: 0 };
  diffValues(
    scenario.then.state,
    outcome.state,
    "state",
    differences,
    state,
    0,
  );
  diffValues(
    scenario.then.events,
    outcome.events,
    "events",
    differences,
    state,
    0,
  );
  const expectedErrors = scenario.then.errors.map((error) => ({
    code: error.code,
    ...(error.field === undefined ? {} : { field: error.field }),
  }));
  const actualErrors = outcome.errors.map((error) => ({
    code: error.code,
    ...(error.field === undefined ? {} : { field: error.field }),
  }));
  diffValues(expectedErrors, actualErrors, "errors", differences, state, 0);
  return Object.freeze(differences);
}

function readRecordOf(value: unknown, field: string): Readonly<Record<string, unknown>> {
  const record = requireRecord(value, field);
  return Object.freeze({ ...record });
}

function readScenario(value: unknown, field: string): GoldenScenario {
  const record = requireRecord(value, field);
  const givenRecord = requireRecord(record["given"], `${field}.given`);
  const whenRecord = requireRecord(record["when"], `${field}.when`);
  const thenRecord = requireRecord(record["then"], `${field}.then`);
  const errors = requireArray(thenRecord["errors"], `${field}.then.errors`).map(
    (entry, index) => {
      const error = requireRecord(entry, `${field}.then.errors[${index}]`);
      const code = requireString(
        error["code"],
        `${field}.then.errors[${index}].code`,
      );
      const errorField = error["field"];
      if (errorField !== undefined && typeof errorField !== "string") {
        failInvalid(
          `${field}.then.errors[${index}].field`,
          "must be a string when present.",
        );
      }
      return Object.freeze({
        code,
        ...(errorField === undefined ? {} : { field: errorField }),
      });
    },
  );
  const events = requireArray(thenRecord["events"], `${field}.then.events`).map(
    (entry, index) => requireString(entry, `${field}.then.events[${index}]`),
  );
  return Object.freeze({
    id: requireString(record["id"], `${field}.id`),
    moduleId: requireString(record["moduleId"], `${field}.moduleId`),
    title: requireString(record["title"], `${field}.title`),
    rule: requireString(record["rule"], `${field}.rule`),
    given: Object.freeze({
      tenantId: requireString(givenRecord["tenantId"], `${field}.given.tenantId`),
      state: readRecordOf(givenRecord["state"], `${field}.given.state`),
    }),
    when: Object.freeze({
      operation: requireString(whenRecord["operation"], `${field}.when.operation`),
      payload: readRecordOf(whenRecord["payload"], `${field}.when.payload`),
    }),
    then: Object.freeze({
      state: readRecordOf(thenRecord["state"], `${field}.then.state`),
      events: Object.freeze(events),
      errors: Object.freeze(errors),
    }),
  });
}

function readOutcome(value: unknown, field: string): ScenarioOutcome {
  const record = requireRecord(value, field);
  const state = readRecordOf(record["state"], `${field}.state`);
  const events = requireArray(record["events"], `${field}.events`).map(
    (entry, index) => requireString(entry, `${field}.events[${index}]`),
  );
  const errors = requireArray(record["errors"], `${field}.errors`).map(
    (entry, index) => {
      const error = requireRecord(entry, `${field}.errors[${index}]`);
      const code = requireString(
        error["code"],
        `${field}.errors[${index}].code`,
      );
      const errorField = error["field"];
      if (errorField !== undefined && typeof errorField !== "string") {
        failInvalid(
          `${field}.errors[${index}].field`,
          "must be a string when present.",
        );
      }
      return Object.freeze({
        code,
        ...(errorField === undefined ? {} : { field: errorField }),
      });
    },
  );
  const logs = record["logs"];
  if (logs !== undefined) {
    requireArray(logs, `${field}.logs`).forEach((entry, index) =>
      requireString(entry, `${field}.logs[${index}]`),
    );
  }
  return Object.freeze({
    state,
    events: Object.freeze(events),
    errors: Object.freeze(errors),
    ...(logs === undefined ? {} : { logs: Object.freeze([...(logs as readonly string[])]) }),
  });
}

export function createGoldenScenarioRunner(
  options: CreateGoldenScenarioRunnerOptions,
): GoldenScenarioRunner {
  const record = requireRecord(options, "options");
  const logger = resolveParityLogger(
    record["logger"] as ParityLogger | undefined,
  );
  const ports = requireArray(record["ports"], "ports").map(
    (value, index) => {
      const port = requireRecord(value, `ports[${index}]`);
      return {
        id: requireString(port["id"], `ports[${index}].id`),
        moduleId: requireString(port["moduleId"], `ports[${index}].moduleId`),
        operations: requireArray(port["operations"], `ports[${index}].operations`).map(
          (operation, operationIndex) =>
            requireString(
              operation,
              `ports[${index}].operations[${operationIndex}]`,
            ),
        ),
        execute: port["execute"],
      } as ScenarioModulePort;
    },
  );
  for (const port of ports) {
    if (typeof port.execute !== "function") {
      failInvalid("ports", "must provide an execute() function.");
    }
  }
  const operations = new Set<string>();
  for (const port of ports) {
    for (const operation of port.operations) {
      if (operations.has(operation)) {
        failInvalid(
          "ports",
          "must not register the same operation more than once.",
        );
      }
      operations.add(operation);
    }
  }

  const run = async (input: GoldenScenario): Promise<ScenarioRunResult> => {
    const scenario = readScenario(input, "scenario");
    logParityMarker(logger, PARITY_LOG_MARKERS.scenario);
    const port = ports.find((candidate) =>
      candidate.operations.includes(scenario.when.operation),
    );
    if (port === undefined || port.moduleId !== scenario.moduleId) {
      return Object.freeze({
        scenarioId: scenario.id,
        moduleId: scenario.moduleId,
        title: scenario.title,
        passed: false,
        outcome: null,
        differences: Object.freeze([
          difference(
            "missing-port",
            "when.operation",
            scenario.moduleId,
            port === undefined ? undefined : port.moduleId,
            "No injected module port executes the declared operation for this module.",
          ),
        ]),
        marker: PARITY_LOG_MARKERS.scenario,
      });
    }
    let outcome: ScenarioOutcome;
    try {
      outcome = readOutcome(
        await port.execute(scenario.given, scenario.when),
        "outcome",
      );
    } catch (error) {
      return Object.freeze({
        scenarioId: scenario.id,
        moduleId: scenario.moduleId,
        title: scenario.title,
        passed: false,
        outcome: null,
        differences: Object.freeze([
          difference(
            "invalid-outcome",
            "outcome",
            "ScenarioOutcome",
            "thrown",
            "The module port threw instead of returning a typed outcome.",
          ),
        ]),
        marker: PARITY_LOG_MARKERS.scenario,
      });
    }
    const differences = compareScenarioOutcome(scenario, outcome);
    return Object.freeze({
      scenarioId: scenario.id,
      moduleId: scenario.moduleId,
      title: scenario.title,
      passed: differences.length === 0,
      outcome,
      differences,
      marker: PARITY_LOG_MARKERS.scenario,
    });
  };

  const runAll = async (
    scenarios: readonly GoldenScenario[],
  ): Promise<ScenarioRunSummary> => {
    const list = requireArray(scenarios, "scenarios");
    const ids = new Set<string>();
    for (const [index, value] of list.entries()) {
      const scenario = readScenario(value, `scenarios[${index}]`);
      if (ids.has(scenario.id)) {
        failInvalid("scenarios", "must not repeat a scenario id.");
      }
      ids.add(scenario.id);
    }
    const results: ScenarioRunResult[] = [];
    for (const value of list) {
      results.push(await run(value as GoldenScenario));
    }
    const passed = results.filter((result) => result.passed).length;
    return Object.freeze({
      total: results.length,
      passed,
      failed: results.length - passed,
      ok: results.every((result) => result.passed),
      results: Object.freeze(results),
    });
  };

  return Object.freeze({ run, runAll });
}
