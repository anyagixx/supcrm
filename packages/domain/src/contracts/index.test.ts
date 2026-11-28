import { describe, expect, test } from "bun:test";
import {
  formatDecimal,
  parseDecimal,
  toUtcTimestamp,
} from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  CONTRACTS_RATES_LOG_MARKERS,
  CONTRACTS_RATES_PERMISSIONS,
  ContractsRatesError,
  applyPercentage,
  calculateClientBill,
  computeHourAmount,
  createContractsBusinessTimePort,
  createContractsRates,
  createInMemoryContractsRatesStore,
  createInMemoryCounterpartyReferencePort,
  createInMemoryEmployeeReferencePort,
  createInMemoryOrganizationReferencePort,
  roundDecimal,
  type ContractsRates,
  type ContractsRatesActor,
  type InMemoryContractsRatesStore,
} from "./index";

const FIXED_NOW = toUtcTimestamp("2026-11-28T09:00:00.000Z");

const adminActor: ContractsRatesActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

const managerActor: ContractsRatesActor = Object.freeze({
  id: "user-manager",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
});

const auditorActor: ContractsRatesActor = Object.freeze({
  id: "user-auditor",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
});

const clientActor: ContractsRatesActor = Object.freeze({
  id: "user-client",
  kind: "client",
  employerId: "client-1",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
});

interface Fixture {
  readonly store: InMemoryContractsRatesStore;
  readonly directory: ContractsRates;
  readonly messages: string[];
}

function createFixture(
  now: () => Date = () => new Date(FIXED_NOW),
): Fixture {
  const messages: string[] = [];
  let sequence = 0;
  const store = createInMemoryContractsRatesStore();
  const clock = { now };
  const directory = createContractsRates({
    transactions: store,
    clock,
    logger: { info: (message: string) => messages.push(message) },
    idGenerator: () => `id-${++sequence}`,
    businessTime: createContractsBusinessTimePort({
      timeZone: "Europe/Moscow",
      clock,
    }),
    counterparties: createInMemoryCounterpartyReferencePort([
      "client-1",
      "client-2",
      "partner-1",
    ]),
    employees: createInMemoryEmployeeReferencePort(["employee-1", "signer-1"]),
    organizations: createInMemoryOrganizationReferencePort(["org-1"]),
  });
  return { store, directory, messages };
}

function contractInput(overrides: Record<string, unknown> = {}) {
  return {
    counterpartyId: "client-1",
    description: "Договор на техническую поддержку",
    number: "Д-001",
    type: "Техподдержка" as const,
    validityStart: "2025-01-01",
    validityEnd: "2027-12-31",
    billManagerHours: true,
    managerPercentage: "12.5",
    subscriptionHours: "100.00",
    signerRef: "signer-1",
    organizationRef: "org-1",
    sourceCode: "000001",
    ...overrides,
  };
}

async function seedContract(
  directory: ContractsRates,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const view = await directory.contracts.createContract(
    adminActor,
    contractInput(overrides),
  );
  return view.id;
}

async function seedClientRate(
  directory: ContractsRates,
  contractId: string,
  effectiveDate: string,
  hourRate: string,
  cloudUserCost: string | null = null,
): Promise<void> {
  await directory.clientRates.upsertClientHourRate(adminActor, {
    contractId,
    effectiveDate,
    hourRate,
    cloudUserCost,
  });
}

async function captureFailure(
  operation: Promise<unknown>,
): Promise<ContractsRatesError> {
  let failure: unknown = null;
  try {
    await operation;
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(ContractsRatesError);
  return failure as ContractsRatesError;
}

describe("M-013 contracts, dated rates and cloud pricing", () => {
  test("mirrors the canonical 13-permission M-003 vocabulary exactly", () => {
    expect(CONTRACTS_RATES_PERMISSIONS).toHaveLength(13);
    expect([...CONTRACTS_RATES_PERMISSIONS]).toEqual([
      ...IDENTITY_PERMISSIONS,
    ]);
  });

  test("historical billing resolves the rate effective on the billing date, not today's", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);
    await seedClientRate(directory, contractId, "2025-01-01", "1000.00");
    await seedClientRate(directory, contractId, "2026-06-01", "2000.00");

    const historical = await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2025-05-15",
    });
    expect(historical.found).toBe(true);
    if (!historical.found) {
      throw new Error("expected an effective historical rate");
    }
    expect(historical.rate.hourRate).toBe("1000.00");
    expect(historical.rate.effectiveDate).toBe("2025-01-01");
    expect(
      formatDecimal(
        computeHourAmount("10", historical.rate.hourRate, "RUB").amount,
      ),
    ).toBe("10000.00");

    const current = await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-07-01",
    });
    expect(current.found).toBe(true);
    if (!current.found) {
      throw new Error("expected a current rate");
    }
    expect(current.rate.hourRate).toBe("2000.00");
  });

  test("a future-dated rate is never selected before its effective date", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);
    await seedClientRate(directory, contractId, "2027-01-01", "3000.00");

    const resolution = await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-12-31",
    });
    expect(resolution.found).toBe(false);
    if (resolution.found) {
      throw new Error("a future-dated rate must not win");
    }
    expect(resolution.reason).toBe("NO_EFFECTIVE_RATE");
    expect(resolution.businessDate).toBe("2026-12-31");
    expect("rate" in resolution).toBe(false);
  });

  test("missing rate returns an explicit typed result, never zero or today's rate", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);
    expect(contractId.length).toBeGreaterThan(0);

    const resolution = await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-01-01",
    });
    expect(resolution.found).toBe(false);
    if (resolution.found) {
      throw new Error("unexpected rate");
    }
    expect(resolution).toEqual({
      found: false,
      kind: "clientHour",
      businessDate: "2026-01-01",
      scopeId: "client-1",
      reason: "NO_EFFECTIVE_RATE",
    });

    const cloud = await directory.rates.resolveCloudPrice(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-01-01",
    });
    expect(cloud.found).toBe(false);
    if (cloud.found) {
      throw new Error("unexpected cloud price");
    }
    expect(cloud.reason).toBe("NO_EFFECTIVE_RATE");
  });

  test("a rate whose effective date equals the business date is selected", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);
    await seedClientRate(directory, contractId, "2026-03-01", "1500.00");

    const resolution = await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-03-01",
    });
    expect(resolution.found).toBe(true);
    if (!resolution.found) {
      throw new Error("boundary rate must be selected");
    }
    expect(resolution.rate.effectiveDate).toBe("2026-03-01");
    expect(resolution.rate.hourRate).toBe("1500.00");
  });

  test("equal effective dates, versions and timestamps resolve by the documented id tie-break", async () => {
    const { directory } = createFixture();
    const firstContract = await seedContract(directory, {
      number: "Д-001",
      sourceCode: "000001",
    });
    const firstRate = await directory.clientRates.upsertClientHourRate(
      adminActor,
      {
        contractId: firstContract,
        effectiveDate: "2026-01-01",
        hourRate: "111.00",
      },
    );
    const secondContract = await seedContract(directory, {
      number: "Д-002",
      sourceCode: "000002",
    });
    const secondRate = await directory.clientRates.upsertClientHourRate(
      adminActor,
      {
        contractId: secondContract,
        effectiveDate: "2026-01-01",
        hourRate: "222.00",
      },
    );

    const resolutions = await Promise.all(
      Array.from({ length: 5 }, () =>
        directory.rates.resolveClientHourRate(adminActor, {
          scopeId: "client-1",
          businessDate: "2026-02-01",
        }),
      ),
    );
    const chosen = resolutions.map((resolution) => {
      if (!resolution.found) {
        throw new Error("expected a tied effective rate");
      }
      return resolution.rate;
    });
    expect(new Set(chosen.map((rate) => rate.id)).size).toBe(1);
    const expected =
      firstRate.id < secondRate.id ? firstRate : secondRate;
    expect(chosen[0]?.id).toBe(expected.id);
    expect(chosen[0]?.hourRate).toBe(expected.hourRate);
  });

  test("newer createdAt wins when equal effective-date rates share a version", async () => {
    let instant = "2026-01-01T00:00:00.000Z";
    const { directory } = createFixture(() => new Date(instant));
    const olderContract = await seedContract(directory, {
      number: "Д-010",
      sourceCode: "000010",
    });
    await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId: olderContract,
      effectiveDate: "2026-01-01",
      hourRate: "111.00",
    });
    instant = "2026-01-02T00:00:00.000Z";
    const newerContract = await seedContract(directory, {
      number: "Д-011",
      sourceCode: "000011",
    });
    await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId: newerContract,
      effectiveDate: "2026-01-01",
      hourRate: "222.00",
    });

    const resolution = await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-02-01",
    });
    expect(resolution.found).toBe(true);
    if (!resolution.found) {
      throw new Error("expected a tied effective rate");
    }
    expect(resolution.rate.hourRate).toBe("222.00");
  });

  test("a higher version outranks a newer createdAt tie-break", async () => {
    let instant = "2026-01-01T00:00:00.000Z";
    const { directory } = createFixture(() => new Date(instant));
    const firstContract = await seedContract(directory, {
      number: "Д-020",
      sourceCode: "000020",
    });
    await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId: firstContract,
      effectiveDate: "2026-01-01",
      hourRate: "111.00",
    });
    instant = "2026-01-02T00:00:00.000Z";
    const secondContract = await seedContract(directory, {
      number: "Д-021",
      sourceCode: "000021",
    });
    await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId: secondContract,
      effectiveDate: "2026-01-01",
      hourRate: "222.00",
    });
    instant = "2026-01-03T00:00:00.000Z";
    await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId: firstContract,
      effectiveDate: "2026-01-01",
      hourRate: "333.00",
    });

    const resolution = await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-02-01",
    });
    expect(resolution.found).toBe(true);
    if (!resolution.found) {
      throw new Error("expected the versioned rate to win");
    }
    expect(resolution.rate.hourRate).toBe("333.00");
  });

  test("exact decimal money arithmetic never uses binary floats", async () => {
    const bill = calculateClientBill(
      [
        { hours: "0.1", rate: "1.00" },
        { hours: "0.2", rate: "1.00" },
      ],
      "RUB",
    );
    expect(bill.lines.map((line) => formatDecimal(line.amount))).toEqual([
      "0.10",
      "0.20",
    ]);
    expect(formatDecimal(bill.total.amount)).toBe("0.30");
    expect(formatDecimal(bill.total.amount)).not.toBe("0.30000000000000004");

    expect(formatDecimal(roundDecimal(parseDecimal("1.005"), 2))).toBe("1.01");
    expect(formatDecimal(roundDecimal(parseDecimal("-1.005"), 2))).toBe(
      "-1.01",
    );
    expect(
      formatDecimal(computeHourAmount("0.6", "0.5", "RUB").amount),
    ).toBe("0.30");
  });

  test("multi-line bills round each line before summing, never the other way around", () => {
    const bill = calculateClientBill(
      [
        { hours: "1", rate: "0.005" },
        { hours: "1", rate: "0.005" },
      ],
      "RUB",
    );
    expect(bill.lines.map((line) => formatDecimal(line.amount))).toEqual([
      "0.01",
      "0.01",
    ]);
    // Rounding the unrounded sum would produce 0.01; per-line rounding gives 0.02.
    expect(formatDecimal(bill.total.amount)).toBe("0.02");
  });

  test("percentage application rounds once at the documented money point", async () => {
    const amount = computeHourAmount("1", "100.05", "RUB");
    const fee = applyPercentage(amount, "12.5");
    expect(formatDecimal(fee.amount)).toBe("12.51");

    const halfCent = computeHourAmount("1", "0.05", "RUB");
    expect(formatDecimal(applyPercentage(halfCent, "10").amount)).toBe("0.01");

    const zero = applyPercentage(computeHourAmount("1", "0", "RUB"), "12.5");
    expect(formatDecimal(zero.amount)).toBe("0.00");
    expect(() => applyPercentage(amount, "-1")).toThrow(ContractsRatesError);
  });

  test("cloud price resolves from the effective dated client rate row", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);
    await seedClientRate(directory, contractId, "2025-01-01", "1000.00", "500.00");
    await seedClientRate(directory, contractId, "2026-06-01", "1000.00", "700.00");

    const historical = await directory.rates.resolveCloudPrice(managerActor, {
      scopeId: "client-1",
      businessDate: "2025-12-31",
    });
    expect(historical.found).toBe(true);
    if (!historical.found) {
      throw new Error("expected historical cloud price");
    }
    expect(historical.price.userCost).toBe("500.00");
    expect(historical.price.effectiveDate).toBe("2025-01-01");

    const latest = await directory.rates.resolveCloudPrice(managerActor, {
      scopeId: "client-1",
      businessDate: "2026-06-01",
    });
    expect(latest.found).toBe(true);
    if (!latest.found) {
      throw new Error("expected latest cloud price");
    }
    expect(latest.price.userCost).toBe("700.00");
  });

  test("an effective row without a cloud cost reports an explicit cloud-specific miss", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);
    await seedClientRate(directory, contractId, "2026-01-01", "1000.00", null);

    const cloud = await directory.rates.resolveCloudPrice(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-02-01",
    });
    expect(cloud.found).toBe(false);
    if (cloud.found) {
      throw new Error("unexpected cloud price");
    }
    expect(cloud.reason).toBe("NO_CLOUD_PRICE_ON_EFFECTIVE_RATE");
  });

  test("an older row's cloud cost is never substituted for the effective row", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);
    await seedClientRate(directory, contractId, "2025-01-01", "1000.00", "500.00");
    await seedClientRate(directory, contractId, "2026-06-01", "1000.00", null);

    const cloud = await directory.rates.resolveCloudPrice(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-07-01",
    });
    expect(cloud.found).toBe(false);
    if (cloud.found) {
      throw new Error("the older cloud cost must not be substituted");
    }
    expect(cloud.reason).toBe("NO_CLOUD_PRICE_ON_EFFECTIVE_RATE");

    const historical = await directory.rates.resolveCloudPrice(adminActor, {
      scopeId: "client-1",
      businessDate: "2025-12-31",
    });
    expect(historical.found).toBe(true);
    if (!historical.found) {
      throw new Error("expected the older row to be effective historically");
    }
    expect(historical.price.userCost).toBe("500.00");
  });

  test("client contract summary contains no employee, partner or cloud cost values", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory, {
      managerPercentage: "33.33",
    });
    await seedClientRate(directory, contractId, "2026-01-01", "1000.00", "777.77");
    await directory.employeeRates.upsertEmployeeRate(adminActor, {
      employeeId: "employee-1",
      effectiveDate: "2026-01-01",
      executorRate: "888.88",
    });
    await directory.partnerRates.upsertPartnerRate(adminActor, {
      counterpartyId: "partner-1",
      effectiveDate: "2026-01-01",
      rate: "66.66",
    });

    const summary = await directory.contracts.getContractSummary(clientActor, {
      contractId,
      businessDate: "2026-01-01",
    });
    expect(summary.clientHourRate).toBeNull();
    expect(summary.rateFound).toBe(false);
    expect(summary.redactedFields).toContain("clientHourRate");
    expect(summary.redactedFields).toContain("managerPercentage");

    const serialized = JSON.stringify(summary);
    for (const hidden of ["777.77", "888.88", "66.66", "33.33"]) {
      expect(serialized).not.toContain(hidden);
    }
    expect(summary.contract).not.toHaveProperty("managerPercentage");

    for (const operation of [
      directory.rates.resolveClientHourRate(clientActor, {
        scopeId: "client-1",
        businessDate: "2026-01-01",
      }),
      directory.rates.resolveEmployeeRate(clientActor, {
        scopeId: "employee-1",
        businessDate: "2026-01-01",
      }),
      directory.rates.resolvePartnerRate(clientActor, {
        scopeId: "partner-1",
        businessDate: "2026-01-01",
      }),
      directory.rates.resolveCloudPrice(clientActor, {
        scopeId: "client-1",
        businessDate: "2026-01-01",
      }),
    ]) {
      const failure = await captureFailure(operation);
      expect(failure.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");
    }
  });

  test("ad-hoc permissions are rejected instead of being treated as canonical", async () => {
    const { directory } = createFixture();
    const adHocActor: ContractsRatesActor = Object.freeze({
      ...adminActor,
      permissions: Object.freeze(["employeeRate:read"]),
    });
    const failure = await captureFailure(
      directory.contracts.getContract(adHocActor, "id-1"),
    );
    expect(failure.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");

    const adHocRoleActor: ContractsRatesActor = Object.freeze({
      ...managerActor,
      roles: Object.freeze(["finance_director"]),
    });
    const roleFailure = await captureFailure(
      directory.contracts.createContract(adHocRoleActor, contractInput()),
    );
    expect(roleFailure.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");
  });

  test("employee rates stay on the payroll surface and partner rates on finance", async () => {
    const { directory } = createFixture();
    await directory.employeeRates.upsertEmployeeRate(adminActor, {
      employeeId: "employee-1",
      effectiveDate: "2026-01-01",
      executorRate: "500.00",
    });
    await directory.partnerRates.upsertPartnerRate(adminActor, {
      counterpartyId: "partner-1",
      effectiveDate: "2026-01-01",
      rate: "10.00",
    });

    const employee = await directory.rates.resolveEmployeeRate(auditorActor, {
      scopeId: "employee-1",
      businessDate: "2026-01-01",
    });
    expect(employee.found).toBe(true);
    if (!employee.found) {
      throw new Error("auditor with payroll:read must resolve employee rates");
    }
    expect(employee.rate.executorRate).toBe("500.00");

    const managerEmployee = await captureFailure(
      directory.rates.resolveEmployeeRate(managerActor, {
        scopeId: "employee-1",
        businessDate: "2026-01-01",
      }),
    );
    expect(managerEmployee.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");

    const partner = await directory.rates.resolvePartnerRate(managerActor, {
      scopeId: "partner-1",
      businessDate: "2026-01-01",
    });
    expect(partner.found).toBe(true);
    if (!partner.found) {
      throw new Error("manager with rate:read must resolve partner rates");
    }
    expect(partner.rate.rate).toBe("10.00");

    const auditorWrite = await captureFailure(
      directory.employeeRates.upsertEmployeeRate(auditorActor, {
        employeeId: "employee-1",
        effectiveDate: "2026-02-01",
        executorRate: "600.00",
      }),
    );
    expect(auditorWrite.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");
  });

  test("stale optimistic versions are rejected", async () => {
    const { directory } = createFixture();
    const created = await directory.contracts.createContract(
      adminActor,
      contractInput(),
    );
    const updated = await directory.contracts.updateContract(adminActor, {
      contractId: created.id,
      expectedVersion: 1n,
      number: "Д-002",
    });
    expect(updated.number).toBe("Д-002");

    const stale = await captureFailure(
      directory.contracts.updateContract(adminActor, {
        contractId: created.id,
        expectedVersion: 1n,
        number: "Д-003",
      }),
    );
    expect(stale.code).toBe("CONTRACTSRATES_VERSION_CONFLICT");

    const staleDelete = await captureFailure(
      directory.contracts.softDeleteContract(adminActor, {
        contractId: created.id,
        expectedVersion: 1n,
      }),
    );
    expect(staleDelete.code).toBe("CONTRACTSRATES_VERSION_CONFLICT");
  });

  test("upsert by source key is idempotent and versioned", async () => {
    const { directory, store } = createFixture();
    const first = await directory.contracts.upsertContract(
      adminActor,
      contractInput(),
    );
    const second = await directory.contracts.upsertContract(
      adminActor,
      contractInput(),
    );
    expect(second.id).toBe(first.id);
    expect(second.updatedAt).toBe(first.updatedAt);
    expect(store.snapshot().contracts).toHaveLength(1);
    expect(store.snapshot().contracts[0]?.version).toBe(1n);

    const changed = await directory.contracts.upsertContract(
      adminActor,
      contractInput({ number: "Д-009" }),
    );
    expect(changed.id).toBe(first.id);
    expect(changed.number).toBe("Д-009");
    expect(store.snapshot().contracts).toHaveLength(1);
    expect(store.snapshot().contracts[0]?.version).toBe(2n);

    const duplicate = await captureFailure(
      directory.contracts.createContract(adminActor, contractInput()),
    );
    expect(duplicate.code).toBe("CONTRACTSRATES_DUPLICATE_SOURCE");
  });

  test("rate upsert is idempotent on the natural effective-date key", async () => {
    const { directory, store } = createFixture();
    const contractId = await seedContract(directory);
    const first = await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId,
      effectiveDate: "2026-01-01",
      hourRate: "1000.00",
    });
    const second = await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId,
      effectiveDate: "2026-01-01",
      hourRate: "1000.00",
    });
    expect(second.id).toBe(first.id);
    expect(store.snapshot().clientHourRates).toHaveLength(1);
    expect(store.snapshot().clientHourRates[0]?.version).toBe(1n);

    await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId,
      effectiveDate: "2026-01-01",
      hourRate: "1100.00",
    });
    expect(store.snapshot().clientHourRates).toHaveLength(1);
    expect(store.snapshot().clientHourRates[0]?.version).toBe(2n);
    expect(
      formatDecimal(store.snapshot().clientHourRates[0]?.hourRate ?? parseDecimal("0")),
    ).toBe("1100.00");
  });

  test("a contract bundle with duplicate rate dates rolls back atomically", async () => {
    const { directory, store } = createFixture();
    const failure = await captureFailure(
      directory.contracts.createContractWithRates(adminActor, {
        contract: contractInput({ sourceCode: "000010" }),
        clientRates: [
          { effectiveDate: "2026-01-01", hourRate: "1000.00" },
          { effectiveDate: "2026-01-01", hourRate: "1100.00" },
        ],
      }),
    );
    expect(failure.code).toBe("CONTRACTSRATES_INVALID_INPUT");
    expect(store.snapshot().contracts).toHaveLength(0);
    expect(store.snapshot().clientHourRates).toHaveLength(0);
  });

  test("soft deletion is versioned and blocks new rates while history stays readable", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);
    await seedClientRate(directory, contractId, "2026-01-01", "1000.00");
    const deleted = await directory.contracts.softDeleteContract(adminActor, {
      contractId,
      expectedVersion: 1n,
    });
    expect(deleted.isDeleted).toBe(true);
    expect(deleted.deletedAt).not.toBeNull();

    const rateFailure = await captureFailure(
      directory.clientRates.upsertClientHourRate(adminActor, {
        contractId,
        effectiveDate: "2026-02-01",
        hourRate: "1200.00",
      }),
    );
    expect(rateFailure.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");

    const readable = await directory.contracts.getContract(
      adminActor,
      contractId,
    );
    expect(readable.isDeleted).toBe(true);

    const historical = await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-01-15",
    });
    expect(historical.found).toBe(true);
  });

  test("dump decimal qualifiers are enforced without implicit rounding", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory);

    const tooPrecise = await captureFailure(
      directory.clientRates.upsertClientHourRate(adminActor, {
        contractId,
        effectiveDate: "2026-01-01",
        hourRate: "1000.001",
      }),
    );
    expect(tooPrecise.code).toBe("CONTRACTSRATES_INVALID_INPUT");

    const jsNumber = await captureFailure(
      directory.clientRates.upsertClientHourRate(adminActor, {
        contractId,
        effectiveDate: "2026-01-01",
        hourRate: 1000 as unknown as string,
      }),
    );
    expect(jsNumber.code).toBe("CONTRACTSRATES_INVALID_INPUT");

    const partnerOverflow = await captureFailure(
      directory.partnerRates.upsertPartnerRate(adminActor, {
        counterpartyId: "partner-1",
        effectiveDate: "2026-01-01",
        rate: "100.00",
      }),
    );
    expect(partnerOverflow.code).toBe("CONTRACTSRATES_INVALID_INPUT");

    const negativeManager = await captureFailure(
      directory.contracts.createContract(
        adminActor,
        contractInput({ sourceCode: "000099", managerPercentage: "-1.00" }),
      ),
    );
    expect(negativeManager.code).toBe("CONTRACTSRATES_INVALID_INPUT");
  });

  test("unknown references and tenants fail closed", async () => {
    const { directory } = createFixture();
    const unknownCounterparty = await captureFailure(
      directory.contracts.createContract(
        adminActor,
        contractInput({ counterpartyId: "client-unknown", sourceCode: "000020" }),
      ),
    );
    expect(unknownCounterparty.code).toBe("CONTRACTSRATES_UNKNOWN_REFERENCE");

    const contractId = await seedContract(directory);
    const otherTenantActor: ContractsRatesActor = Object.freeze({
      ...adminActor,
      employerId: "tenant-2",
    });
    const tenantFailure = await captureFailure(
      directory.contracts.getContract(otherTenantActor, contractId),
    );
    expect(tenantFailure.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");
  });

  test("required markers are emitted and logs never contain amounts or payloads", async () => {
    const { directory, messages } = createFixture();
    const contractId = await seedContract(directory, {
      managerPercentage: "12.5",
    });
    await seedClientRate(directory, contractId, "2026-01-01", "1000.00", "777.77");
    await directory.rates.resolveClientHourRate(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-01-01",
    });

    expect(messages.length).toBeGreaterThan(0);
    expect(messages).toContain(
      `${CONTRACTS_RATES_LOG_MARKERS.validateContract} Contract input validated.`,
    );
    expect(messages).toContain(
      `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} Effective rate selected.`,
    );
    for (const message of messages) {
      expect(message.startsWith("[ContractsRates]")).toBe(true);
      for (const secret of [
        "1000.00",
        "777.77",
        "12.5",
        "Техподдержка",
        "client-1",
      ]) {
        expect(message).not.toContain(secret);
      }
    }
  });

  test("contract description is the required 75-character catalog identity", async () => {
    const { directory } = createFixture();
    const description = "Д".repeat(75);
    const created = await directory.contracts.createContract(
      adminActor,
      contractInput({ description }),
    );
    expect(created.description).toBe(description);

    const renamed = await directory.contracts.updateContract(adminActor, {
      contractId: created.id,
      expectedVersion: 1n,
      description: "Обновлённое имя договора",
    });
    expect(renamed.description).toBe("Обновлённое имя договора");

    const tooLong = await captureFailure(
      directory.contracts.createContract(
        adminActor,
        contractInput({ description: "Д".repeat(76), sourceCode: "000201" }),
      ),
    );
    expect(tooLong.code).toBe("CONTRACTSRATES_INVALID_INPUT");

    const empty = await captureFailure(
      directory.contracts.createContract(
        adminActor,
        contractInput({ description: "", sourceCode: "000202" }),
      ),
    );
    expect(empty.code).toBe("CONTRACTSRATES_INVALID_INPUT");

    const missing = await captureFailure(
      directory.contracts.createContract(
        adminActor,
        contractInput({ description: undefined, sourceCode: "000203" }),
      ),
    );
    expect(missing.code).toBe("CONTRACTSRATES_INVALID_INPUT");
  });

  test("client contract listing resolves the counterparty scope, not the tenant id", async () => {
    const { directory } = createFixture();
    await seedContract(directory, {
      counterpartyId: "client-1",
      number: "Д-101",
      sourceCode: "000101",
    });
    await seedContract(directory, {
      counterpartyId: "client-2",
      number: "Д-102",
      sourceCode: "000102",
    });

    const own = await directory.contracts.listContracts(clientActor);
    expect(own).toHaveLength(1);
    expect(own[0]?.counterpartyId).toBe("client-1");
    expect(own[0]?.description).toBe("Договор на техническую поддержку");
    expect(own[0]).not.toHaveProperty("managerPercentage");

    const otherClient: ContractsRatesActor = Object.freeze({
      ...clientActor,
      employerId: "client-9",
    });
    expect(await directory.contracts.listContracts(otherClient)).toHaveLength(0);

    const internal = await directory.contracts.listContracts(adminActor);
    expect(internal.map((contract) => contract.counterpartyId).sort()).toEqual([
      "client-1",
      "client-2",
    ]);
  });

  test("client-rate upsert patches omitted cloud costs and clears only explicit null", async () => {
    const { directory, store } = createFixture();
    const contractId = await seedContract(directory);
    await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId,
      effectiveDate: "2026-01-01",
      hourRate: "1000.00",
      cloudUserCost: "500.00",
      cloudWithinLimitCost: "50.00",
      cloudOverLimitCost: "5.00",
      comment: "base",
    });

    const patched = await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId,
      effectiveDate: "2026-01-01",
      hourRate: "1200.00",
    });
    expect(patched.hourRate).toBe("1200.00");
    expect(patched.cloudUserCost).toBe("500.00");
    expect(patched.cloudWithinLimitCost).toBe("50.00");
    expect(patched.cloudOverLimitCost).toBe("5.00");
    expect(patched.comment).toBe("base");
    expect(store.snapshot().clientHourRates[0]?.version).toBe(2n);

    const cleared = await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId,
      effectiveDate: "2026-01-01",
      cloudUserCost: null,
    });
    expect(cleared.hourRate).toBe("1200.00");
    expect(cleared.cloudUserCost).toBeNull();
    expect(cleared.cloudWithinLimitCost).toBe("50.00");
    expect(store.snapshot().clientHourRates[0]?.version).toBe(3n);

    const cloud = await directory.rates.resolveCloudPrice(adminActor, {
      scopeId: "client-1",
      businessDate: "2026-01-01",
    });
    expect(cloud.found).toBe(false);
    if (cloud.found) {
      throw new Error("a cleared cloud cost must not resolve");
    }
    expect(cloud.reason).toBe("NO_CLOUD_PRICE_ON_EFFECTIVE_RATE");

    const scaled = await directory.clientRates.upsertClientHourRate(adminActor, {
      contractId,
      effectiveDate: "2026-02-01",
      hourRate: "12.5",
    });
    const scaledAgain = await directory.clientRates.upsertClientHourRate(
      adminActor,
      {
        contractId,
        effectiveDate: "2026-02-01",
        hourRate: "12.50",
      },
    );
    expect(scaled.hourRate).toBe("12.50");
    expect(scaledAgain.hourRate).toBe("12.50");
    const scaledRow = store
      .snapshot()
      .clientHourRates.find((rate) => rate.effectiveDate === "2026-02-01");
    expect(scaledRow?.version).toBe(1n);

    const missingHourRate = await captureFailure(
      directory.clientRates.upsertClientHourRate(adminActor, {
        contractId,
        effectiveDate: "2026-03-01",
      }),
    );
    expect(missingHourRate.code).toBe("CONTRACTSRATES_INVALID_INPUT");
  });

  test("employee-rate upsert patches omitted resources and preserves untouched values", async () => {
    const { directory, store } = createFixture();
    await directory.employeeRates.upsertEmployeeRate(adminActor, {
      employeeId: "employee-1",
      effectiveDate: "2026-01-01",
      executorRate: "500.00",
      responsibleRate: "250.00",
      traineeRate: "100.00",
      fixedPay: "1000.00",
      rfcRate: "50.00",
      comment: "base",
    });

    const patched = await directory.employeeRates.upsertEmployeeRate(adminActor, {
      employeeId: "employee-1",
      effectiveDate: "2026-01-01",
      executorRate: "600.00",
    });
    expect(patched.executorRate).toBe("600.00");
    expect(patched.responsibleRate).toBe("250.00");
    expect(patched.traineeRate).toBe("100.00");
    expect(patched.fixedPay).toBe("1000.00");
    expect(patched.rfcRate).toBe("50.00");
    expect(patched.comment).toBe("base");
    expect(store.snapshot().employeeRates[0]?.version).toBe(2n);

    const cleared = await directory.employeeRates.upsertEmployeeRate(adminActor, {
      employeeId: "employee-1",
      effectiveDate: "2026-01-01",
      executorRate: "0",
    });
    expect(cleared.executorRate).toBe("0.00");
    expect(cleared.responsibleRate).toBe("250.00");
    expect(store.snapshot().employeeRates[0]?.version).toBe(3n);

    const same = await directory.employeeRates.upsertEmployeeRate(adminActor, {
      employeeId: "employee-1",
      effectiveDate: "2026-01-01",
      executorRate: "0.0",
      responsibleRate: "250.0",
    });
    expect(same.executorRate).toBe("0.00");
    expect(store.snapshot().employeeRates[0]?.version).toBe(3n);

    const defaulted = await directory.employeeRates.upsertEmployeeRate(adminActor, {
      employeeId: "employee-1",
      effectiveDate: "2026-02-01",
      executorRate: "500.00",
    });
    expect(defaulted.executorRate).toBe("500.00");
    expect(defaulted.responsibleRate).toBe("0.00");
    expect(defaulted.traineeRate).toBe("0.00");
    expect(defaulted.fixedPay).toBe("0.00");
    expect(defaulted.rfcRate).toBe("0.00");
  });

  test("partner-rate upsert is idempotent across decimal scales", async () => {
    const { directory, store } = createFixture();
    const first = await directory.partnerRates.upsertPartnerRate(adminActor, {
      counterpartyId: "partner-1",
      effectiveDate: "2026-01-01",
      rate: "10.5",
    });
    const second = await directory.partnerRates.upsertPartnerRate(adminActor, {
      counterpartyId: "partner-1",
      effectiveDate: "2026-01-01",
      rate: "10.50",
    });
    expect(second.id).toBe(first.id);
    expect(second.rate).toBe("10.50");
    expect(store.snapshot().partnerRates[0]?.version).toBe(1n);

    const changed = await directory.partnerRates.upsertPartnerRate(adminActor, {
      counterpartyId: "partner-1",
      effectiveDate: "2026-01-01",
      rate: "11.00",
    });
    expect(changed.rate).toBe("11.00");
    expect(store.snapshot().partnerRates[0]?.version).toBe(2n);
  });

  test("a tax-id-only permission cannot read rates or manager percentage", async () => {
    const { directory } = createFixture();
    const contractId = await seedContract(directory, {
      managerPercentage: "33.33",
    });
    await seedClientRate(directory, contractId, "2026-01-01", "1000.00", "777.77");

    const taxActor: ContractsRatesActor = Object.freeze({
      ...adminActor,
      roles: Object.freeze([]),
      permissions: Object.freeze(["project:read", "taxId:read"]),
    });

    const view = await directory.contracts.getContract(taxActor, contractId);
    expect(view).not.toHaveProperty("managerPercentage");
    expect(view.redactedFields).toContain("managerPercentage");

    const summary = await directory.contracts.getContractSummary(taxActor, {
      contractId,
      businessDate: "2026-01-01",
    });
    expect(summary.clientHourRate).toBeNull();
    expect(summary.rateFound).toBe(false);
    expect(summary.redactedFields).toContain("clientHourRate");
    expect(summary.redactedFields).toContain("managerPercentage");

    const rateFailure = await captureFailure(
      directory.rates.resolveClientHourRate(taxActor, {
        scopeId: "client-1",
        businessDate: "2026-01-01",
      }),
    );
    expect(rateFailure.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");

    const cloudFailure = await captureFailure(
      directory.rates.resolveCloudPrice(taxActor, {
        scopeId: "client-1",
        businessDate: "2026-01-01",
      }),
    );
    expect(cloudFailure.code).toBe("CONTRACTSRATES_POLICY_VIOLATION");
  });

  test("infrastructure transaction failures are wrapped as TRANSACTION_FAILED", async () => {
    const failing = createContractsRates({
      transactions: {
        run: async () => {
          throw new Error("driver down");
        },
      },
    });
    const failure = await captureFailure(
      failing.contracts.createContract(adminActor, contractInput()),
    );
    expect(failure.code).toBe("CONTRACTSRATES_TRANSACTION_FAILED");
    expect(failure.cause).toBeInstanceOf(Error);
    expect(failure.message).not.toContain("driver down");
  });

  test("contract bundle creation commits the contract and every client rate atomically", async () => {
    const { directory, store } = createFixture();
    const result = await directory.contracts.createContractWithRates(adminActor, {
      contract: contractInput({
        sourceCode: "000300",
        description: "Пакет договора",
      }),
      clientRates: [
        {
          effectiveDate: "2026-01-01",
          hourRate: "1000.00",
          cloudUserCost: "500.00",
        },
        { effectiveDate: "2026-02-01", hourRate: "1100.00" },
      ],
    });

    expect(result.contract.description).toBe("Пакет договора");
    expect(result.clientRates).toHaveLength(2);
    expect(result.clientRates.map((rate) => rate.hourRate)).toEqual([
      "1000.00",
      "1100.00",
    ]);
    expect(result.clientRates[0]?.cloudUserCost).toBe("500.00");

    const snapshot = store.snapshot();
    expect(snapshot.contracts).toHaveLength(1);
    expect(snapshot.contracts[0]?.version).toBe(1n);
    expect(snapshot.clientHourRates).toHaveLength(2);
    expect(snapshot.clientHourRates.every((rate) => rate.version === 1n)).toBe(
      true,
    );
  });

  test("business date crosses local midnight in the configured zone", () => {
    const port = createContractsBusinessTimePort({
      timeZone: "Europe/Moscow",
      clock: { now: () => new Date("2026-01-31T21:30:00.000Z") },
    });
    expect(port.toBusinessDate()).toBe("2026-02-01");
    expect(port.toBusinessDate(new Date("2026-01-31T20:59:59.999Z"))).toBe(
      "2026-01-31",
    );
    expect(port.toBusinessDate(new Date("2026-01-31T21:00:00.000Z"))).toBe(
      "2026-02-01",
    );
  });

  test("business date is resolved through the injected business-time port", async () => {
    const { directory } = createFixture();
    expect(directory.contracts.currentBusinessDate()).toBe("2026-11-28");
    expect(directory.currency).toBe("RUB");
  });
});
