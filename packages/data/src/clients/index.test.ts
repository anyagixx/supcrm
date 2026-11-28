import { describe, expect, test } from "bun:test";
import { toUtcTimestamp } from "../foundation/index";
import {
  CLIENT_DIRECTORY_LOG_MARKERS,
  CLIENT_DIRECTORY_PERMISSIONS,
  ClientDirectoryError,
  createClientDirectory,
  createInMemoryClientDirectoryStore,
  createInMemoryExternalUserReferencePort,
  type ClientDirectory,
  type ClientDirectoryActor,
  type ExternalUserReferencePort,
  type InMemoryClientDirectoryStore,
} from "./index";

const FIXED_NOW = toUtcTimestamp("2026-11-28T00:00:00.000Z");

/** M-003 canonical identity permission set; M-010 must mirror it exactly. */
const CANONICAL_PERMISSIONS = Object.freeze([
  "task:read",
  "task:create",
  "task:update",
  "task:comment",
  "task:assign",
  "project:read",
  "project:create",
  "project:update",
  "user:manage",
  "payroll:read",
  "rate:read",
  "taxId:read",
  "internalComment:read",
] as const);


const SENSITIVE = Object.freeze({
  inn: "770000000001",
  kpp: "770000001",
  ogrn: "1027700000000",
  okpo: "00000000",
  passport: "45 00 000000",
  legalAddress: "г. Москва, ул. Примерная, д. 1",
  actualAddress: "г. Москва, ул. Фактическая, д. 2",
  postalAddress: "г. Москва, а/я 3",
  phone: "+7 900 000-00-00",
  mobilePhone: "+7 901 000-00-00",
  email: "contact@example.test",
  mailboxRef: "mailbox-1",
  lastName: "Контактов",
  firstName: "Иван",
});

interface Harness {
  readonly directory: ClientDirectory;
  readonly store: InMemoryClientDirectoryStore;
  readonly logs: string[];
}

function createHarness(
  options: {
    readonly knownUsers?: readonly string[];
    readonly externalUsers?: ExternalUserReferencePort;
  } = {},
): Harness {
  const logs: string[] = [];
  const logger = {
    info: (message: string) => logs.push(message),
    warn: (message: string) => logs.push(message),
    error: (message: string) => logs.push(message),
  };
  let sequence = 0;
  const store = createInMemoryClientDirectoryStore({ logger });
  const directory = createClientDirectory({
    transactions: store,
    clock: { now: () => FIXED_NOW },
    logger,
    idGenerator: () => `id-${++sequence}`,
    externalUsers:
      options.externalUsers ??
      createInMemoryExternalUserReferencePort(
        options.knownUsers ?? ["ext-user-1"],
      ),
  });
  return { directory, store, logs };
}

const manager: ClientDirectoryActor = Object.freeze({
  id: "user-manager",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
});

const viewer: ClientDirectoryActor = Object.freeze({
  id: "user-viewer",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze([]),
});

/** Canonical M-003 auditor grants taxId:read but no directory mutation operation. */
const auditor: ClientDirectoryActor = Object.freeze({
  id: "user-auditor",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
});

/** Explicit canonical grant; no module-local permission is needed or accepted. */
const explicitTaxReader: ClientDirectoryActor = Object.freeze({
  id: "user-tax-reader",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze(["taxId:read"]),
});


function clientActor(counterpartyId: string): ClientDirectoryActor {
  return Object.freeze({
    id: "user-client",
    kind: "client",
    employerId: counterpartyId,
    roles: Object.freeze(["client_member"]),
    permissions: Object.freeze([]),
  });
}

function counterpartyInput(sourceCode: string) {
  return {
    sourceCode,
    sourceNumber: `Н-${sourceCode}`,
    sourceUuid: "11111111-1111-4111-8111-111111111111",
    name: `Контрагент ${sourceCode}`,
    fullName: `Общество ${sourceCode}`,
    inn: SENSITIVE.inn,
    kpp: SENSITIVE.kpp,
    ogrn: SENSITIVE.ogrn,
    okpo: SENSITIVE.okpo,
    legalAddress: SENSITIVE.legalAddress,
    actualAddress: SENSITIVE.actualAddress,
    postalAddress: SENSITIVE.postalAddress,
    passport: SENSITIVE.passport,
    generalDirector: "Директоров Пётр",
    positionRef: "position-1",
    bankName: "Банк",
    bik: "044525225",
    settlementAccount: "40702810000000000001",
    correspondentAccount: "30101810000000000001",
    comment: "Комментарий",
    isBuyer: true,
    isSupplier: true,
    isDealer: false,
  };
}

function contactInput() {
  return {
    lastName: SENSITIVE.lastName,
    firstName: SENSITIVE.firstName,
    middleName: "Иванович",
    phone: SENSITIVE.phone,
    mailboxRef: SENSITIVE.mailboxRef,
    comment: "Комментарий",
  };
}

async function captureError(
  operation: Promise<unknown>,
): Promise<ClientDirectoryError> {
  try {
    await operation;
  } catch (error) {
    expect(error).toBeInstanceOf(ClientDirectoryError);
    return error as ClientDirectoryError;
  }
  throw new Error("Expected the operation to fail.");
}

async function createBareCounterparty(
  harness: Harness,
  sourceCode: string,
): Promise<Awaited<ReturnType<ClientDirectory["clients"]["createCounterparty"]>>> {
  return harness.directory.clients.createCounterparty(
    manager,
    counterpartyInput(sourceCode),
  );
}

describe("ClientDirectory transactional bundle", () => {
  test("manager creates counterparty, contact and client employee under one transaction", async () => {
    const harness = createHarness({ knownUsers: ["ext-user-1"] });
    const result = await harness.directory.clients.createCounterpartyBundle(
      manager,
      {
        counterparty: counterpartyInput("000000001"),
        contacts: [contactInput()],
        clientEmployees: [
          {
            lastName: "Сотрудников",
            firstName: "Пётр",
            middleName: "Петрович",
            phone: SENSITIVE.phone,
            mobilePhone: SENSITIVE.mobilePhone,
            mailboxRef: SENSITIVE.mailboxRef,
            positionRef: "position-1",
            contactIndex: 0,
            userId: "ext-user-1",
          },
        ],
      },
    );

    expect(result.counterparty.name).toBe("Контрагент 000000001");
    expect(result.counterparty.sourceCode).toBe("000000001");
    expect(result.counterparty.sourceNumber).toBe("Н-000000001");
    expect(result.counterparty.version).toBe(1n);
    expect(result.counterparty.ownerId).toBe(manager.id);
    // The canonical M-003 manager role grants no taxId:read, so tax IDs stay redacted...
    expect("inn" in result.counterparty).toBe(false);
    expect("kpp" in result.counterparty).toBe(false);
    expect(result.counterparty.redactedFields).toEqual(
      expect.arrayContaining(["inn", "kpp", "ogrn", "okpo"]),
    );
    // ...while personal data is visible to every internal actor without a permission.
    expect(result.counterparty.passport).toBe(SENSITIVE.passport);
    expect(result.counterparty.legalAddress).toBe(SENSITIVE.legalAddress);
    expect(result.contacts).toHaveLength(1);
    expect(result.contacts[0]?.lastName).toBe(SENSITIVE.lastName);
    expect(result.contacts[0]?.phone).toBe(SENSITIVE.phone);
    expect(result.clientEmployees).toHaveLength(1);
    expect(result.clientEmployees[0]?.contactId).toBe(result.contacts[0]?.id);
    expect(result.clientEmployees[0]?.userId).toBe("ext-user-1");
    expect(result.clientEmployees[0]?.mobilePhone).toBe(SENSITIVE.mobilePhone);

    const snapshot = harness.store.snapshot();
    expect(snapshot.counterparties).toHaveLength(1);
    expect(snapshot.contacts).toHaveLength(1);
    expect(snapshot.clientEmployees).toHaveLength(1);
    expect(snapshot.counterparties[0]?.tenantId).toBe(manager.employerId);
    expect(snapshot.contacts[0]?.counterpartyId).toBe(
      result.counterparty.id,
    );
    expect(snapshot.clientEmployees[0]?.counterpartyId).toBe(
      result.counterparty.id,
    );
    expect(
      harness.logs.some((line) =>
        line.startsWith(CLIENT_DIRECTORY_LOG_MARKERS.commit)),
    ).toBe(true);
    expect(
      harness.logs.some((line) =>
        line.startsWith(CLIENT_DIRECTORY_LOG_MARKERS.createBundle)),
    ).toBe(true);
  });

  test("rolls back every inserted record when an injected dependency fails", async () => {
    const injection = new Error("injected external directory failure");
    const harness = createHarness({
      externalUsers: {
        exists: async () => {
          throw injection;
        },
      },
    });

    const error = await captureError(
      harness.directory.clients.createCounterpartyBundle(manager, {
        counterparty: counterpartyInput("000000001"),
        contacts: [contactInput()],
        clientEmployees: [
          {
            lastName: "Сотрудников",
            firstName: "Пётр",
            contactIndex: 0,
            userId: "ext-user-1",
          },
        ],
      }),
    );

    expect(error.code).toBe("CLIENTDIRECTORY_TRANSACTION_FAILED");
    const snapshot = harness.store.snapshot();
    expect(snapshot.counterparties).toHaveLength(0);
    expect(snapshot.contacts).toHaveLength(0);
    expect(snapshot.clientEmployees).toHaveLength(0);
    expect(
      harness.logs.some((line) =>
        line.startsWith(CLIENT_DIRECTORY_LOG_MARKERS.rollback)),
    ).toBe(true);
    expect(JSON.stringify(harness.logs)).not.toContain(injection.message);
  });
});

describe("ClientDirectory tenant and ownership isolation", () => {
  test("a client cannot read another counterparty or its contacts and employees", async () => {
    const harness = createHarness({ knownUsers: ["ext-user-1"] });
    const first = await harness.directory.clients.createCounterpartyBundle(
      manager,
      {
        counterparty: counterpartyInput("000000001"),
        contacts: [contactInput()],
        clientEmployees: [
          {
            lastName: "Сотрудников",
            firstName: "Пётр",
            contactIndex: 0,
            userId: "ext-user-1",
          },
        ],
      },
    );
    const second = await harness.directory.clients.createCounterpartyBundle(
      manager,
      {
        counterparty: counterpartyInput("000000002"),
        contacts: [contactInput()],
        clientEmployees: [
          {
            lastName: "Сотрудников",
            firstName: "Пётр",
            contactIndex: 0,
            userId: "ext-user-1",
          },
        ],
      },
    );
    const own = clientActor(first.counterparty.id);

    const ownView = await harness.directory.clients.getCounterparty(
      own,
      first.counterparty.id,
    );
    expect(ownView.id).toBe(first.counterparty.id);
    expect("inn" in ownView).toBe(false);
    expect(ownView.redactedFields).toContain("inn");

    const ownContact = await harness.directory.contacts.getContact(
      own,
      first.contacts[0]!.id,
    );
    expect(ownContact.id).toBe(first.contacts[0]!.id);
    expect("phone" in ownContact).toBe(false);

    const employee = await harness.directory.clientEmployees.getClientEmployee(
      own,
      first.clientEmployees[0]!.id,
    );
    expect(employee.id).toBe(first.clientEmployees[0]!.id);

    const counterpartyError = await captureError(
      harness.directory.clients.getCounterparty(own, second.counterparty.id),
    );
    expect(counterpartyError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");
    expect(counterpartyError.reason).toBe("ownership");

    const contactError = await captureError(
      harness.directory.contacts.getContact(own, second.contacts[0]!.id),
    );
    expect(contactError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");
    expect(contactError.reason).toBe("ownership");

    const contactListError = await captureError(
      harness.directory.contacts.listContacts(own, second.counterparty.id),
    );
    expect(contactListError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");

    const employeeError = await captureError(
      harness.directory.clientEmployees.getClientEmployee(
        own,
        second.clientEmployees[0]!.id,
      ),
    );
    expect(employeeError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");

    const employeeListError = await captureError(
      harness.directory.clientEmployees.listClientEmployees(
        own,
        second.counterparty.id,
      ),
    );
    expect(employeeListError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");

    const visible = await harness.directory.clients.listCounterparties(own);
    expect(visible.map((entry) => entry.id)).toEqual([first.counterparty.id]);
  });

  test("an internal actor from another tenant is denied", async () => {
    const harness = createHarness();
    const created = await createBareCounterparty(harness, "000000001");
    const otherTenant: ClientDirectoryActor = Object.freeze({
      ...manager,
      id: "user-other-tenant",
      employerId: "tenant-2",
    });
    const error = await captureError(
      harness.directory.clients.getCounterparty(otherTenant, created.id),
    );
    expect(error.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");
    expect(error.reason).toBe("tenant");
  });

  test("rejects ad-hoc permission strings outside the canonical M-003 set", async () => {
    const harness = createHarness();
    const created = await createBareCounterparty(harness, "000000001");

    for (const permission of [
      "personalData:read",
      "client:read",
      "clientDirectory:read",
      "task:delete",
    ] as const) {
      const adHocActor: ClientDirectoryActor = Object.freeze({
        id: "user-adhoc",
        kind: "internal",
        employerId: "tenant-1",
        roles: Object.freeze(["manager"]),
        permissions: Object.freeze([permission]),
      });

      const readError = await captureError(
        harness.directory.clients.getCounterparty(adHocActor, created.id),
      );
      expect(readError).toBeInstanceOf(ClientDirectoryError);
      expect(readError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");
      expect(readError.reason).toBe("permission");
      expect(readError.field).toBe("actor.permissions");
    }

    const adHocClient: ClientDirectoryActor = Object.freeze({
      ...clientActor(created.id),
      permissions: Object.freeze(["personalData:read"]),
    });
    const clientError = await captureError(
      harness.directory.clients.getCounterparty(adHocClient, created.id),
    );
    expect(clientError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");
    expect(clientError.reason).toBe("permission");
    expect(harness.store.snapshot().counterparties).toHaveLength(1);
  });

  test("unknown roles grant no directory operation", async () => {
    const harness = createHarness();
    const created = await createBareCounterparty(harness, "000000001");
    const unknownRoleActor: ClientDirectoryActor = Object.freeze({
      id: "user-unknown",
      kind: "internal",
      employerId: "tenant-1",
      roles: Object.freeze(["superuser"]),
      permissions: Object.freeze([]),
    });

    const readError = await captureError(
      harness.directory.clients.getCounterparty(unknownRoleActor, created.id),
    );
    expect(readError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");
    expect(readError.reason).toBe("permission");

    const createError = await captureError(
      harness.directory.clients.createCounterparty(
        unknownRoleActor,
        counterpartyInput("000000002"),
      ),
    );
    expect(createError.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");
    expect(harness.store.snapshot().counterparties).toHaveLength(1);
  });
});

describe("ClientDirectory permission vocabulary", () => {
  test("exports exactly the canonical M-003 13-permission set", () => {
    expect([...CLIENT_DIRECTORY_PERMISSIONS]).toEqual([
      ...CANONICAL_PERMISSIONS,
    ]);
    expect(CLIENT_DIRECTORY_PERMISSIONS).toHaveLength(13);
    expect(new Set(CLIENT_DIRECTORY_PERMISSIONS).size).toBe(13);
    expect(
      (CLIENT_DIRECTORY_PERMISSIONS as readonly string[]).includes(
        "personalData:read",
      ),
    ).toBe(false);
  });
});

describe("ClientDirectory field-level protection", () => {
  test("clients never see tax IDs or personal data; internal actors see personal data and only taxId:read holders see tax IDs", async () => {
    const harness = createHarness({ knownUsers: ["ext-user-1"] });
    const created = await harness.directory.clients.createCounterpartyBundle(
      manager,
      {
        counterparty: counterpartyInput("000000001"),
        contacts: [contactInput()],
        clientEmployees: [
          {
            lastName: "Сотрудников",
            firstName: "Пётр",
            middleName: "Петрович",
            phone: SENSITIVE.phone,
            mobilePhone: SENSITIVE.mobilePhone,
            mailboxRef: SENSITIVE.mailboxRef,
            positionRef: "position-1",
            contactIndex: 0,
            userId: "ext-user-1",
          },
        ],
      },
    );
    const organization = await harness.directory.organizations.createOrganization(
      manager,
      {
        counterpartyId: created.counterparty.id,
        name: "ООО Пример",
        fullName: "Общество с ограниченной ответственностью Пример",
        prefix: "ПР",
        inn: SENSITIVE.inn,
        kpp: SENSITIVE.kpp,
        ogrn: SENSITIVE.ogrn,
        bankName: "Банк",
        bik: "044525225",
        settlementAccount: "40702810000000000001",
        correspondentAccount: "30101810000000000001",
        generalDirector: "Директоров Пётр",
        contactInformation: [
          {
            type: "Телефон",
            kind: "Рабочий",
            presentation: SENSITIVE.phone,
            country: "Россия",
            region: "Москва",
            city: "Москва",
            phone: SENSITIVE.phone,
            email: SENSITIVE.email,
          },
        ],
      },
    );

    const own = clientActor(created.counterparty.id);

    const clientCounterparty = await harness.directory.clients.getCounterparty(
      own,
      created.counterparty.id,
    );
    for (const field of [
      "inn",
      "kpp",
      "ogrn",
      "okpo",
      "passport",
      "legalAddress",
      "actualAddress",
      "postalAddress",
    ]) {
      expect(field in clientCounterparty).toBe(false);
    }
    expect(clientCounterparty.redactedFields).toEqual([
      "inn",
      "kpp",
      "ogrn",
      "okpo",
      "passport",
      "legalAddress",
      "actualAddress",
      "postalAddress",
    ]);

    const clientContact = await harness.directory.contacts.getContact(
      own,
      created.contacts[0]!.id,
    );
    for (const field of [
      "lastName",
      "firstName",
      "middleName",
      "phone",
      "mailboxRef",
    ]) {
      expect(field in clientContact).toBe(false);
    }
    expect(clientContact.redactedFields).toEqual([
      "lastName",
      "firstName",
      "middleName",
      "phone",
      "mailboxRef",
    ]);
    expect(clientContact.comment).toBe("Комментарий");

    const clientEmployee =
      await harness.directory.clientEmployees.getClientEmployee(
        own,
        created.clientEmployees[0]!.id,
      );
    for (const field of [
      "lastName",
      "firstName",
      "middleName",
      "phone",
      "mobilePhone",
      "mailboxRef",
    ]) {
      expect(field in clientEmployee).toBe(false);
    }
    expect(clientEmployee.redactedFields).toEqual([
      "lastName",
      "firstName",
      "middleName",
      "phone",
      "mobilePhone",
      "mailboxRef",
    ]);
    expect(clientEmployee.positionRef).toBe("position-1");

    const clientOrganization =
      await harness.directory.organizations.getOrganization(
        own,
        organization.id,
      );
    for (const field of ["inn", "kpp", "ogrn"]) {
      expect(field in clientOrganization).toBe(false);
    }
    expect(clientOrganization.redactedFields).toEqual([
      "inn",
      "kpp",
      "ogrn",
      "contactInformation.email",
      "contactInformation.phone",
    ]);
    const clientContactInformation = clientOrganization.contactInformation[0]!;
    expect("phone" in clientContactInformation).toBe(false);
    expect("email" in clientContactInformation).toBe(false);
    expect(clientContactInformation.presentation).toBe(SENSITIVE.phone);

    // A canonical taxId:read grant still cannot lift client withholding.
    const clientWithTaxIdRead: ClientDirectoryActor = Object.freeze({
      ...own,
      permissions: Object.freeze(["taxId:read"]),
    });
    const clientWithGrant = await harness.directory.clients.getCounterparty(
      clientWithTaxIdRead,
      created.counterparty.id,
    );
    expect("inn" in clientWithGrant).toBe(false);
    expect("passport" in clientWithGrant).toBe(false);

    // Internal viewer holds no canonical taxId:read: tax IDs redacted, personal data visible.
    const viewerCounterparty = await harness.directory.clients.getCounterparty(
      viewer,
      created.counterparty.id,
    );
    for (const field of ["inn", "kpp", "ogrn", "okpo"]) {
      expect(field in viewerCounterparty).toBe(false);
    }
    expect(viewerCounterparty.redactedFields).toEqual([
      "inn",
      "kpp",
      "ogrn",
      "okpo",
    ]);
    expect(viewerCounterparty.passport).toBe(SENSITIVE.passport);
    expect(viewerCounterparty.legalAddress).toBe(SENSITIVE.legalAddress);
    expect(viewerCounterparty.actualAddress).toBe(SENSITIVE.actualAddress);
    expect(viewerCounterparty.postalAddress).toBe(SENSITIVE.postalAddress);

    const viewerContact = await harness.directory.contacts.getContact(
      viewer,
      created.contacts[0]!.id,
    );
    expect(viewerContact.lastName).toBe(SENSITIVE.lastName);
    expect(viewerContact.firstName).toBe(SENSITIVE.firstName);
    expect(viewerContact.middleName).toBe("Иванович");
    expect(viewerContact.phone).toBe(SENSITIVE.phone);
    expect(viewerContact.mailboxRef).toBe(SENSITIVE.mailboxRef);
    expect(viewerContact.redactedFields).toEqual([]);

    const viewerEmployee =
      await harness.directory.clientEmployees.getClientEmployee(
        viewer,
        created.clientEmployees[0]!.id,
      );
    expect(viewerEmployee.lastName).toBe("Сотрудников");
    expect(viewerEmployee.firstName).toBe("Пётр");
    expect(viewerEmployee.phone).toBe(SENSITIVE.phone);
    expect(viewerEmployee.mobilePhone).toBe(SENSITIVE.mobilePhone);
    expect(viewerEmployee.mailboxRef).toBe(SENSITIVE.mailboxRef);
    expect(viewerEmployee.redactedFields).toEqual([]);

    const viewerOrganization =
      await harness.directory.organizations.getOrganization(
        viewer,
        organization.id,
      );
    expect("inn" in viewerOrganization).toBe(false);
    expect(viewerOrganization.redactedFields).toEqual(["inn", "kpp", "ogrn"]);
    expect(viewerOrganization.contactInformation[0]?.phone).toBe(
      SENSITIVE.phone,
    );
    expect(viewerOrganization.contactInformation[0]?.email).toBe(
      SENSITIVE.email,
    );

    // Canonical auditor role holds taxId:read.
    const auditorCounterparty = await harness.directory.clients.getCounterparty(
      auditor,
      created.counterparty.id,
    );
    expect(auditorCounterparty.inn).toBe(SENSITIVE.inn);
    expect(auditorCounterparty.kpp).toBe(SENSITIVE.kpp);
    expect(auditorCounterparty.ogrn).toBe(SENSITIVE.ogrn);
    expect(auditorCounterparty.okpo).toBe(SENSITIVE.okpo);
    expect(auditorCounterparty.passport).toBe(SENSITIVE.passport);
    expect(auditorCounterparty.redactedFields).toEqual([]);

    // An explicit canonical grant has the same effect as the role grant.
    const explicitCounterparty =
      await harness.directory.clients.getCounterparty(
        explicitTaxReader,
        created.counterparty.id,
      );
    expect(explicitCounterparty.inn).toBe(SENSITIVE.inn);
    expect(explicitCounterparty.redactedFields).toEqual([]);

    // M-003 parity: manager has no taxId:read, so tax IDs stay redacted.
    const managerCounterparty = await harness.directory.clients.getCounterparty(
      manager,
      created.counterparty.id,
    );
    expect("inn" in managerCounterparty).toBe(false);
    expect(managerCounterparty.passport).toBe(SENSITIVE.passport);
    expect(managerCounterparty.redactedFields).not.toContain("passport");

    expect(
      harness.logs.some((line) =>
        line.startsWith(CLIENT_DIRECTORY_LOG_MARKERS.validateOwner)),
    ).toBe(true);
    expect(
      harness.logs.some((line) =>
        line.startsWith(CLIENT_DIRECTORY_LOG_MARKERS.redactFields)),
    ).toBe(true);
    const serializedLogs = JSON.stringify(harness.logs);
    for (const secret of [
      SENSITIVE.inn,
      SENSITIVE.kpp,
      SENSITIVE.ogrn,
      SENSITIVE.okpo,
      SENSITIVE.passport,
      SENSITIVE.legalAddress,
      SENSITIVE.actualAddress,
      SENSITIVE.postalAddress,
      SENSITIVE.phone,
      SENSITIVE.mobilePhone,
      SENSITIVE.email,
      SENSITIVE.mailboxRef,
      SENSITIVE.lastName,
      SENSITIVE.firstName,
    ]) {
      expect(serializedLogs).not.toContain(secret);
    }
    expect(
      harness.logs.every((line) => line.startsWith("[ClientDirectory]")),
    ).toBe(true);
  });
});

describe("ClientDirectory deletion and versioning", () => {
  test("deleting a counterparty with active owned records is refused with a dependency list", async () => {
    const harness = createHarness({ knownUsers: ["ext-user-1"] });
    const created = await harness.directory.clients.createCounterpartyBundle(
      manager,
      {
        counterparty: counterpartyInput("000000001"),
        contacts: [contactInput(), { ...contactInput(), firstName: "Пётр" }],
        clientEmployees: [
          {
            lastName: "Сотрудников",
            firstName: "Пётр",
            contactIndex: 0,
            userId: "ext-user-1",
          },
        ],
      },
    );
    const organization = await harness.directory.organizations.createOrganization(
      manager,
      {
        counterpartyId: created.counterparty.id,
        name: "ООО Пример",
      },
    );
    const child = await harness.directory.clients.createCounterparty(manager, {
      ...counterpartyInput("000000002"),
      parentId: created.counterparty.id,
    });

    const error = await captureError(
      harness.directory.clients.deleteCounterparty(manager, {
        id: created.counterparty.id,
        expectedVersion: created.counterparty.version,
      }),
    );

    expect(error.code).toBe("CLIENTDIRECTORY_DEPENDENCY_EXISTS");
    expect(error.dependencies).toHaveLength(5);
    expect(error.dependencies.map((entry) => entry.id)).toEqual(
      expect.arrayContaining([
        organization.id,
        created.contacts[0]!.id,
        created.contacts[1]!.id,
        created.clientEmployees[0]!.id,
        child.id,
      ]),
    );
    expect(error.dependencies.map((entry) => entry.entity)).toEqual(
      expect.arrayContaining([
        "organization",
        "contact",
        "clientEmployee",
        "counterparty",
      ]),
    );

    const stillActive = await harness.directory.clients.getCounterparty(
      manager,
      created.counterparty.id,
    );
    expect(stillActive.isDeleted).toBe(false);
    expect(stillActive.version).toBe(1n);
  });

  test("soft deletion records attribution and hides the record from default lists", async () => {
    const harness = createHarness();
    const created = await createBareCounterparty(harness, "000000001");

    const deleted = await harness.directory.clients.deleteCounterparty(manager, {
      id: created.id,
      expectedVersion: created.version,
    });

    expect(deleted.isDeleted).toBe(true);
    expect(deleted.deletedBy).toBe(manager.id);
    expect(deleted.deletedAt).toBe(FIXED_NOW);
    expect(deleted.version).toBe(2n);
    expect(deleted.updatedAt).toBe(FIXED_NOW);

    const stored = harness.store.snapshot().counterparties[0]!;
    expect(stored.isDeleted).toBe(true);
    expect(stored.deletedBy).toBe(manager.id);

    expect(await harness.directory.clients.listCounterparties(manager)).toEqual(
      [],
    );
    const withDeleted = await harness.directory.clients.listCounterparties(
      manager,
      { includeDeleted: true },
    );
    expect(withDeleted.map((entry) => entry.id)).toEqual([created.id]);

    const fetched = await harness.directory.clients.getCounterparty(
      manager,
      created.id,
    );
    expect(fetched.isDeleted).toBe(true);
    expect(fetched.deletedBy).toBe(manager.id);
  });

  test("duplicate source codes are rejected per tenant", async () => {
    const harness = createHarness();
    await createBareCounterparty(harness, "000000001");
    const error = await captureError(
      harness.directory.clients.createCounterparty(
        manager,
        counterpartyInput("000000001"),
      ),
    );
    expect(error.code).toBe("CLIENTDIRECTORY_DUPLICATE_SOURCE_CODE");
    expect(harness.store.snapshot().counterparties).toHaveLength(1);
  });

  test("stale expected versions fail without overwriting the record", async () => {
    const harness = createHarness();
    const created = await createBareCounterparty(harness, "000000001");

    const updated = await harness.directory.clients.updateCounterparty(
      manager,
      {
        id: created.id,
        expectedVersion: 1n,
        patch: { name: "Новое имя" },
      },
    );
    expect(updated.version).toBe(2n);
    expect(updated.name).toBe("Новое имя");

    const error = await captureError(
      harness.directory.clients.updateCounterparty(manager, {
        id: created.id,
        expectedVersion: 1n,
        patch: { name: "Устаревшее имя" },
      }),
    );
    expect(error.code).toBe("CLIENTDIRECTORY_VERSION_CONFLICT");
    expect(error.expectedVersion).toBe(1n);
    expect(error.actualVersion).toBe(2n);

    const stored = harness.store.snapshot().counterparties[0]!;
    expect(stored.version).toBe(2n);
    expect(stored.name).toBe("Новое имя");
  });
});

describe("ClientDirectory hierarchy, organizations and references", () => {
  test("counterparty hierarchy rejects self-parent, cycles and unknown parents", async () => {
    const harness = createHarness();
    const parent = await createBareCounterparty(harness, "000000001");
    const child = await harness.directory.clients.createCounterparty(manager, {
      ...counterpartyInput("000000002"),
      parentId: parent.id,
    });
    expect(child.parentId).toBe(parent.id);

    const unknownParent = await captureError(
      harness.directory.clients.createCounterparty(manager, {
        ...counterpartyInput("000000003"),
        parentId: "missing-parent",
      }),
    );
    expect(unknownParent.code).toBe("CLIENTDIRECTORY_UNKNOWN_REFERENCE");

    const selfParent = await captureError(
      harness.directory.clients.updateCounterparty(manager, {
        id: child.id,
        expectedVersion: child.version,
        patch: { parentId: child.id },
      }),
    );
    expect(selfParent.code).toBe("CLIENTDIRECTORY_INVALID_INPUT");

    const cycle = await captureError(
      harness.directory.clients.updateCounterparty(manager, {
        id: parent.id,
        expectedVersion: parent.version,
        patch: { parentId: child.id },
      }),
    );
    expect(cycle.code).toBe("CLIENTDIRECTORY_INVALID_INPUT");

    const children = await harness.directory.clients.listCounterparties(
      manager,
      { parentId: parent.id },
    );
    expect(children.map((entry) => entry.id)).toEqual([child.id]);
  });

  test("organizations are owned and scoped to their counterparty", async () => {
    const harness = createHarness();
    const first = await createBareCounterparty(harness, "000000001");
    const second = await createBareCounterparty(harness, "000000002");
    const organization = await harness.directory.organizations.createOrganization(
      manager,
      {
        counterpartyId: first.id,
        name: "ООО Первый",
        inn: SENSITIVE.inn,
      },
    );
    expect(organization.counterpartyId).toBe(first.id);

    const listed = await harness.directory.organizations.listOrganizations(
      manager,
      first.id,
    );
    expect(listed.map((entry) => entry.id)).toEqual([organization.id]);
    expect(
      await harness.directory.organizations.listOrganizations(
        manager,
        second.id,
      ),
    ).toEqual([]);

    const clientFirst = clientActor(first.id);
    const own = await harness.directory.organizations.listOrganizations(
      clientFirst,
      first.id,
    );
    expect(own).toHaveLength(1);
    const foreign = await captureError(
      harness.directory.organizations.listOrganizations(
        clientFirst,
        second.id,
      ),
    );
    expect(foreign.code).toBe("CLIENTDIRECTORY_POLICY_VIOLATION");

    const orphan = await captureError(
      harness.directory.organizations.createOrganization(manager, {
        counterpartyId: "missing-counterparty",
        name: "ООО Сирота",
      }),
    );
    expect(orphan.code).toBe("CLIENTDIRECTORY_NOT_FOUND");
  });

  test("client employee contact and user references stay inside their counterparty", async () => {
    const harness = createHarness({ knownUsers: ["ext-user-1"] });
    const first = await harness.directory.clients.createCounterpartyBundle(
      manager,
      {
        counterparty: counterpartyInput("000000001"),
        contacts: [contactInput()],
      },
    );
    const second = await harness.directory.clients.createCounterpartyBundle(
      manager,
      {
        counterparty: counterpartyInput("000000002"),
        contacts: [contactInput()],
      },
    );

    const foreignContact = await captureError(
      harness.directory.clientEmployees.createClientEmployee(manager, {
        counterpartyId: first.counterparty.id,
        lastName: "Сотрудников",
        firstName: "Пётр",
        contactId: second.contacts[0]!.id,
      }),
    );
    expect(foreignContact.code).toBe("CLIENTDIRECTORY_UNKNOWN_REFERENCE");
    expect(foreignContact.field).toBe("contactId");

    const unknownUser = await captureError(
      harness.directory.clientEmployees.createClientEmployee(manager, {
        counterpartyId: first.counterparty.id,
        lastName: "Сотрудников",
        firstName: "Пётр",
        contactId: first.contacts[0]!.id,
        userId: "ghost-user",
      }),
    );
    expect(unknownUser.code).toBe("CLIENTDIRECTORY_UNKNOWN_REFERENCE");
    expect(unknownUser.field).toBe("userId");

    const employee =
      await harness.directory.clientEmployees.createClientEmployee(manager, {
        counterpartyId: first.counterparty.id,
        lastName: "Сотрудников",
        firstName: "Пётр",
        contactId: first.contacts[0]!.id,
        userId: "ext-user-1",
      });
    expect(employee.counterpartyId).toBe(first.counterparty.id);
    expect(employee.contactId).toBe(first.contacts[0]!.id);
    expect(employee.userId).toBe("ext-user-1");
  });
});
