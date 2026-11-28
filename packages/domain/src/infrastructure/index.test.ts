import { describe, expect, test } from "bun:test";
import {
  CANONICAL_IDENTITY_PERMISSIONS,
  INFRASTRUCTURE_LOG_MARKERS,
  InfrastructureDirectoryError,
  createInfrastructureDirectory,
  createInMemoryDirectoryLookups,
  createInMemoryInfrastructureRepository,
  createInMemorySecretReferenceResolver,
  isSecretReference,
  parseSecretReference,
} from "./index";
import type {
  ClientSystemCreateInput,
  ClientSystemView,
  CloudAccountCreateInput,
  DatabaseCreateInput,
  DatabaseLogRetention,
  DatabaseRecord,
  DatabaseUserInput,
  DatabaseView,
  DirectoryLookupPort,
  InfrastructureActor,
  InfrastructureDirectory,
  InfrastructureDirectoryErrorCode,
  InfrastructureRepository,
  MailboxCreateInput,
  MailboxView,
  MutableDirectoryLookups,
  MutableSecretReferenceResolver,
  SecretReference,
  ServerCreateInput,
  ServerOwnerKind,
  ServerRight,
  ServerView,
  ServiceCreateInput,
  SystemDeliveryTeamInput,
} from "./index";

const TENANT = "tenant-1";
const OTHER_TENANT = "tenant-2";

/** Independent copy of the canonical M-003 13-permission vocabulary; order is significant. */
const IDENTITY_PERMISSIONS = [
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
] as const;

/** Build a variant with one optional key absent (exercises "omitted" command semantics). */
function omitKey<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  delete copy[key as string];
  return copy as Omit<T, K>;
}

const IMAP_REF = parseSecretReference("vault://sup/mailboxes/mb-1/imap");
const POP3_REF = parseSecretReference("vault://sup/mailboxes/mb-1/pop3");
const SMTP_REF = parseSecretReference("vault://sup/mailboxes/mb-1/smtp");
const DB_REF = parseSecretReference("vault://sup/databases/db-1/user");
const DB_STORAGE_REF = parseSecretReference("vault://sup/databases/db-1/storage");
const SERVER_REF = parseSecretReference("vault://sup/servers/srv-1/account");
const CLOUD_REF = parseSecretReference("vault://sup/cloud/acc-1/login");
const SERVICE_REF = parseSecretReference("vault://sup/services/svc-1/password");
const UNRESOLVED_REF = "vault://sup/mailboxes/mb-missing/smtp";

const SYSTEM_TEAM: SystemDeliveryTeamInput = {
  managerId: "e-1",
  programmerId: "e-2",
  analystId: "e-3",
  initiatorId: "ce-1",
  curatorId: "e-4",
  rfcApprovalManagerId: "ce-1",
};

const SYSTEM_INPUT: ClientSystemCreateInput = {
  clientId: "c-1",
  name: "SUP клиента 1",
  description: "Основная система клиента",
  sourceCode: "000001",
  releasePolicy: true,
  storageLocation: "\\\\storage\\sup",
  deliveryTeam: SYSTEM_TEAM,
  executorIds: ["e-2"],
  managerIds: ["e-1"],
};

const DB_USER: DatabaseUserInput = {
  employeeId: "e-2",
  databaseLogin: "sup_user",
  storageLogin: "sup_storage",
  databasePasswordRef: DB_REF,
  storagePasswordRef: DB_STORAGE_REF,
};

const SERVER_INPUT: ServerCreateInput = {
  name: "srv-sup-01",
  description: "Боевой сервер",
  sourceCode: "000100",
  ipAddress: "10.0.0.10",
  test: false,
  administratorId: "e-5",
  ownerKind: "Наш",
  cost: "1500.00",
  maxUsers: "25",
  potentialRevenue: "0",
  accounts: [
    {
      userId: "ce-1",
      clientEmployeeLabel: "Сотрудник клиента 1",
      login: "client-one",
      passwordRef: SERVER_REF,
      active: true,
      right: "Клиент",
      startsAt: "2026-01-01T00:00:00.000Z",
    },
  ],
};

const SERVICE_INPUT: ServiceCreateInput = {
  clientId: "c-1",
  name: "Портал самообслуживания",
  description: "Внешний сервис",
  sourceCode: "000200",
  address: "https://portal.example.test",
  login: "svc-portal",
  passwordRef: SERVICE_REF,
  administratorId: "e-5",
};

const MAILBOX = {
  name: "Главный ящик",
  description: "Ящик поддержки",
  sourceCode: "000300",
  email: "support@example.test",
  internetMailTimeout: "30",
} as const;

function mailboxInput(
  overrides: {
    imapPasswordRef?: string | null;
    pop3PasswordRef?: string | null;
    smtpPasswordRef?: string | null;
    sourceCode?: string;
  } = {},
): MailboxCreateInput {
  return {
    ...MAILBOX,
    sourceCode: overrides.sourceCode ?? "000300",
    imap: {
      enabled: true,
      ssl: true,
      port: "993",
      serverAddress: "imap.example.test",
      user: "support",
      passwordRef: overrides.imapPasswordRef === undefined ? IMAP_REF : overrides.imapPasswordRef,
      incomingFolder: "INBOX",
      outgoingFolder: "Sent",
    },
    pop3: {
      port: "995",
      serverAddress: "pop3.example.test",
      user: "support",
      passwordRef: overrides.pop3PasswordRef === undefined ? POP3_REF : overrides.pop3PasswordRef,
    },
    smtp: {
      port: "465",
      serverAddress: "smtp.example.test",
      user: "support",
      passwordRef: overrides.smtpPasswordRef === undefined ? SMTP_REF : overrides.smtpPasswordRef,
      authentication: "РучнаяНастройка",
    },
  };
}

function databaseInput(
  systemId: string,
  serverId: string,
  overrides: { clientId?: string; users?: readonly DatabaseUserInput[]; name?: string } = {},
): DatabaseCreateInput {
  const input: DatabaseCreateInput = {
    systemId,
    serverId,
    name: overrides.name ?? "SUP_BUCH",
    description: "Рабочая база",
    sourceCode: "000010",
    databasePath: "\\\\srv\\base\\sup_buh",
    lastDataLoadAt: "2026-01-15T00:00:00.000Z",
    production: true,
    fileBased: false,
    serverName: "srv-sup-01",
    databaseNameOnServer: "sup_buh",
    webPublicationAddress: "https://sup.example.test/buh",
    logRetention: "Год",
    users: overrides.users ?? [DB_USER],
  };
  return overrides.clientId === undefined ? input : { ...input, clientId: overrides.clientId };
}

function cloudAccountInput(
  serverId: string,
  clientId: string,
  overrides: {
    userId?: string;
    paidByOtherAccountId?: string;
    sourceCode?: string;
    name?: string;
    passwordRef?: string;
  } = {},
): CloudAccountCreateInput {
  const input: CloudAccountCreateInput = {
    serverId,
    clientId,
    name: overrides.name ?? "Облачная учётная запись",
    description: "Облако клиента",
    sourceCode: overrides.sourceCode ?? "000400",
    clientEmployeeLabel: "Сотрудник клиента 1",
    userId: overrides.userId ?? "ce-1",
    login: "cloud-client-one",
    passwordRef: overrides.passwordRef ?? CLOUD_REF,
    active: true,
    right: "Клиент",
    rights: ["Клиент"],
    startsAt: "2026-01-01T00:00:00.000Z",
    technical: false,
  };
  return overrides.paidByOtherAccountId === undefined
    ? input
    : { ...input, paidByOtherAccountId: overrides.paidByOtherAccountId };
}

function internalActor(
  options: { tenantId?: string; permissions?: readonly string[] } = {},
): InfrastructureActor {
  return {
    id: "actor-internal",
    kind: "internal",
    tenantId: options.tenantId ?? TENANT,
    employerId: "employer-internal",
    permissions: options.permissions ?? [...CANONICAL_IDENTITY_PERMISSIONS],
  };
}

function clientActor(
  clientId: string,
  options: { tenantId?: string; permissions?: readonly string[] } = {},
): InfrastructureActor {
  return {
    id: `actor-${clientId}`,
    kind: "client",
    tenantId: options.tenantId ?? TENANT,
    employerId: clientId,
    permissions: options.permissions ?? ["project:read"],
  };
}

interface Fixture {
  readonly directory: InfrastructureDirectory;
  readonly log: string[];
  readonly repository: InfrastructureRepository;
  readonly lookups: MutableDirectoryLookups;
  readonly secrets: MutableSecretReferenceResolver;
}

interface FixtureOptions {
  readonly requireResolvedSecrets?: boolean;
  readonly lookups?: DirectoryLookupPort;
}

function createFixture(options: FixtureOptions = {}): Fixture {
  const log: string[] = [];
  let tick = Date.parse("2026-11-28T09:00:00.000Z");
  let sequence = 0;
  const lookups: MutableDirectoryLookups = createInMemoryDirectoryLookups({
    clients: [
      { id: "c-1", tenantId: TENANT, name: "Клиент 1", active: true },
      { id: "c-2", tenantId: TENANT, name: "Клиент 2", active: true },
      { id: "c-9", tenantId: OTHER_TENANT, name: "Клиент 9", active: true },
    ],
    employees: [
      { id: "e-1", tenantId: TENANT, active: true },
      { id: "e-2", tenantId: TENANT, active: true },
      { id: "e-3", tenantId: TENANT, active: true },
      { id: "e-4", tenantId: TENANT, active: true },
      { id: "e-5", tenantId: TENANT, active: true },
      { id: "e-9", tenantId: OTHER_TENANT, active: true },
    ],
    clientEmployees: [
      { id: "ce-1", tenantId: TENANT, clientId: "c-1", active: true },
      { id: "ce-2", tenantId: TENANT, clientId: "c-2", active: true },
      { id: "ce-9", tenantId: OTHER_TENANT, clientId: "c-9", active: true },
    ],
  });
  const secrets = createInMemorySecretReferenceResolver([
    { reference: IMAP_REF, provider: "vault", available: true },
    { reference: POP3_REF, provider: "vault", available: true },
    { reference: SMTP_REF, provider: "vault", available: true },
    { reference: DB_REF, provider: "vault", available: true },
    { reference: DB_STORAGE_REF, provider: "vault", available: true },
    { reference: SERVER_REF, provider: "vault", available: true },
    { reference: CLOUD_REF, provider: "vault", available: true },
    { reference: SERVICE_REF, provider: "vault", available: true },
  ]);
  const repository = createInMemoryInfrastructureRepository();
  const directory = createInfrastructureDirectory({
    repository,
    lookups: options.lookups ?? lookups,
    secrets,
    clock: { now: () => new Date((tick += 1_000)) },
    ids: () => `id-${(sequence += 1)}`,
    logger: {
      info: (message: string) => {
        log.push(message);
      },
    },
    ...(options.requireResolvedSecrets === undefined
      ? {}
      : { requireResolvedSecrets: options.requireResolvedSecrets }),
  });
  return { directory, log, repository, lookups, secrets };
}

async function expectRejection(
  promise: Promise<unknown>,
  code: InfrastructureDirectoryErrorCode,
  reason?: string,
  field?: string,
): Promise<InfrastructureDirectoryError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(InfrastructureDirectoryError);
    const typed = error as InfrastructureDirectoryError;
    expect(typed.code).toBe(code);
    if (reason !== undefined) expect(typed.details["reason"]).toBe(reason);
    if (field !== undefined) expect(typed.field).toBe(field);
    return typed;
  }
  throw new Error(`Expected a typed rejection with code ${code}.`);
}

async function seedSystem(
  fixture: Fixture,
  input: ClientSystemCreateInput = SYSTEM_INPUT,
): Promise<ClientSystemView> {
  return fixture.directory.systems.create(internalActor(), input);
}

async function seedServer(fixture: Fixture, sourceCode = "000100"): Promise<ServerView> {
  return fixture.directory.servers.create(internalActor(), { ...SERVER_INPUT, sourceCode });
}

async function seedDatabase(
  fixture: Fixture,
  systemId: string,
  serverId: string,
): Promise<DatabaseView> {
  return fixture.directory.databases.create(
    internalActor(),
    databaseInput(systemId, serverId),
  );
}

describe("InfrastructureDirectory client systems", () => {
  test("assigns a system to its owning client with the dump delivery team", async () => {
    const fixture = createFixture();
    const view = await seedSystem(fixture);

    expect(view.kind).toBe("clientSystem");
    expect(view.clientId).toBe("c-1");
    expect(view.name).toBe("SUP клиента 1");
    expect(view.releasePolicy).toBe(true);
    expect(view.storageLocation).toBe("\\\\storage\\sup");
    expect(view.deliveryTeam).toEqual({
      managerId: "e-1",
      programmerId: "e-2",
      analystId: "e-3",
      initiatorId: "ce-1",
      curatorId: "e-4",
      rfcApprovalManagerId: "ce-1",
    });
    expect(view.executorIds).toEqual(["e-2"]);
    expect(view.managerIds).toEqual(["e-1"]);
    expect(view.version).toBe(1);
    expect(view.redactedFields).toEqual([]);
    expect(fixture.log).toContain(INFRASTRUCTURE_LOG_MARKERS.validateOwner);
    expect(await fixture.directory.systems.list(internalActor())).toHaveLength(1);
  });

  test("rejects an initiator that belongs to another client", async () => {
    const fixture = createFixture();
    const error = await expectRejection(
      fixture.directory.systems.create(internalActor(), {
        ...SYSTEM_INPUT,
        deliveryTeam: { ...SYSTEM_TEAM, initiatorId: "ce-2" },
      }),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
    );
    expect(error.field).toBe("ownership");
    expect(await fixture.directory.systems.list(internalActor())).toHaveLength(0);
  });

  test("rejects delivery-team ids and clients that the injected ports cannot resolve", async () => {
    const fixture = createFixture();
    await expectRejection(
      fixture.directory.systems.create(internalActor(), {
        ...SYSTEM_INPUT,
        deliveryTeam: { ...SYSTEM_TEAM, managerId: "e-404" },
      }),
      "INFRASTRUCTUREDIRECTORY_UNKNOWN_ASSIGNEE",
      "missing",
      "deliveryTeam.managerId",
    );
    const clientError = await expectRejection(
      fixture.directory.systems.create(internalActor(), {
        ...SYSTEM_INPUT,
        clientId: "c-404",
      }),
      "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
    );
    expect(clientError.details["id"]).toBe("c-404");
  });

  test("refuses to move a system to another client", async () => {
    const fixture = createFixture();
    const view = await seedSystem(fixture);
    await expectRejection(
      fixture.directory.systems.update(internalActor(), {
        id: view.id,
        expectedVersion: view.version,
        clientId: "c-2",
      }),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
      undefined,
      "ownership",
    );
  });
});

describe("InfrastructureDirectory databases", () => {
  test("creates a database owned by a same-client system with vault references only", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const view = await seedDatabase(fixture, system.id, server.id);

    expect(view.clientId).toBe("c-1");
    expect(view.systemId).toBe(system.id);
    expect(view.serverId).toBe(server.id);
    expect(view.production).toBe(true);
    expect(view.logRetention).toBe("Год");
    expect(view.users).toHaveLength(1);
    expect(view.users[0]?.databasePasswordRef).toBe(DB_REF);
    expect(fixture.log).toContain(INFRASTRUCTURE_LOG_MARKERS.validateDatabaseOwner);
  });

  test("cannot link a database to a system owned by another client", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);

    await expectRejection(
      fixture.directory.databases.create(
        internalActor(),
        databaseInput(system.id, server.id, { clientId: "c-2" }),
      ),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
      undefined,
      "ownership",
    );

    const otherClientSystem = await seedSystem(fixture, {
      ...SYSTEM_INPUT,
      clientId: "c-2",
      sourceCode: "000002",
      deliveryTeam: { ...SYSTEM_TEAM, initiatorId: "ce-2", rfcApprovalManagerId: "ce-2" },
    });
    await expectRejection(
      fixture.directory.databases.create(
        internalActor(),
        databaseInput(otherClientSystem.id, server.id, { clientId: "c-1" }),
      ),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
      undefined,
      "ownership",
    );

    expect(await fixture.directory.databases.list(internalActor())).toHaveLength(0);
  });

  test("refuses to move a database onto another client's system", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const database = await seedDatabase(fixture, system.id, server.id);
    const otherClientSystem = await seedSystem(fixture, {
      ...SYSTEM_INPUT,
      clientId: "c-2",
      sourceCode: "000002",
      deliveryTeam: { ...SYSTEM_TEAM, initiatorId: "ce-2", rfcApprovalManagerId: "ce-2" },
    });

    await expectRejection(
      fixture.directory.databases.update(internalActor(), {
        id: database.id,
        expectedVersion: database.version,
        systemId: otherClientSystem.id,
      }),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
      undefined,
      "ownership",
    );
  });

  test("detects a stored database whose client diverged from its owning system", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const database = await seedDatabase(fixture, system.id, server.id);

    const stored = await fixture.repository.find("database", TENANT, database.id);
    if (stored === null || stored.kind !== "database") throw new Error("fixture database missing");
    await fixture.repository.replace(
      { ...stored, clientId: "c-2", version: stored.version + 1 },
      stored.version,
    );

    await expectRejection(
      fixture.directory.databases.get(internalActor(), database.id),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
      undefined,
      "ownership",
    );
  });

  test("rejects raw database passwords while accepting vault references", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);

    await expectRejection(
      fixture.directory.databases.create(
        internalActor(),
        databaseInput(system.id, server.id, {
          users: [{ ...DB_USER, databasePasswordRef: "Password=Sup3rS3cret" }],
        }),
      ),
      "INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED",
      "raw_value",
      "users[].databasePasswordRef",
    );
  });
});

describe("InfrastructureDirectory access control", () => {
  test("denies cross-tenant and cross-client reads", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);

    await expectRejection(
      fixture.directory.systems.get(clientActor("c-2"), system.id),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_employer_scope",
    );
    const own = await fixture.directory.systems.get(clientActor("c-1"), system.id);
    expect(own.id).toBe(system.id);
    expect(own.redactedFields).toContain("deliveryTeam");
    expect(own.deliveryTeam).toBeNull();

    await expectRejection(
      fixture.directory.systems.get(internalActor({ tenantId: OTHER_TENANT }), system.id),
      "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
    );
  });

  test("scopes client lists to the employer and hides internal infrastructure", async () => {
    const fixture = createFixture();
    await seedSystem(fixture);
    await seedSystem(fixture, {
      ...SYSTEM_INPUT,
      clientId: "c-2",
      sourceCode: "000002",
      deliveryTeam: { ...SYSTEM_TEAM, initiatorId: "ce-2", rfcApprovalManagerId: "ce-2" },
    });

    const own = await fixture.directory.systems.list(clientActor("c-1"));
    expect(own).toHaveLength(1);
    expect(own[0]?.clientId).toBe("c-1");

    await expectRejection(
      fixture.directory.systems.list(clientActor("c-1"), { clientId: "c-2" }),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_employer_scope",
    );

    await fixture.directory.servers.create(internalActor(), SERVER_INPUT);
    await expectRejection(
      fixture.directory.servers.list(clientActor("c-1")),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "internal_only",
    );
  });

  test("rejects ad-hoc permissions and every client write", async () => {
    const fixture = createFixture();
    await expectRejection(
      fixture.directory.systems.create(
        internalActor({ permissions: ["infrastructure:read"] }),
        SYSTEM_INPUT,
      ),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "non_canonical_permission",
    );
    await expectRejection(
      fixture.directory.systems.create(internalActor({ permissions: ["project:read"] }), SYSTEM_INPUT),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "missing_permission",
    );
    await expectRejection(
      fixture.directory.systems.create(
        clientActor("c-1", { permissions: ["user:manage", "project:read"] }),
        SYSTEM_INPUT,
      ),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_write_denied",
    );
    expect(await fixture.directory.systems.list(internalActor())).toHaveLength(0);
  });

  test("keeps mailbox configuration internal-only", async () => {
    const fixture = createFixture();
    const mailbox = await fixture.directory.mailboxes.create(
      internalActor(),
      mailboxInput(),
    );
    await expectRejection(
      fixture.directory.mailboxes.get(clientActor("c-1"), mailbox.id),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "internal_only",
    );
    expect("clientId" in mailbox).toBe(false);
  });
});

interface SecretPathCase {
  readonly field: string;
  readonly run: (value: string) => Promise<unknown>;
}

/** Every command path that carries a credential, exercised with the same rejection matrix. */
async function createSecretPathCases(): Promise<{
  fixture: Fixture;
  cases: readonly SecretPathCase[];
}> {
  const fixture = createFixture();
  const system = await seedSystem(fixture);
  const server = await seedServer(fixture);
  await seedDatabase(fixture, system.id, server.id);
  await fixture.directory.services.create(internalActor(), SERVICE_INPUT);
  await fixture.directory.cloudAccounts.create(
    internalActor(),
    cloudAccountInput(server.id, "c-1"),
  );
  await fixture.directory.mailboxes.create(internalActor(), mailboxInput());
  const cases: readonly SecretPathCase[] = [
    {
      field: "passwordRef",
      run: (value) =>
        fixture.directory.services.create(internalActor(), {
          ...SERVICE_INPUT,
          passwordRef: value,
        }),
    },
    {
      field: "accounts[].passwordRef",
      run: (value) => {
        const account = SERVER_INPUT.accounts?.[0];
        if (account === undefined) throw new Error("fixture server account missing");
        return fixture.directory.servers.create(internalActor(), {
          ...SERVER_INPUT,
          accounts: [{ ...account, passwordRef: value }],
        });
      },
    },
    {
      field: "passwordRef",
      run: (value) =>
        fixture.directory.cloudAccounts.create(
          internalActor(),
          cloudAccountInput(server.id, "c-1", { passwordRef: value }),
        ),
    },
    {
      field: "users[].databasePasswordRef",
      run: (value) =>
        fixture.directory.databases.create(
          internalActor(),
          databaseInput(system.id, server.id, {
            users: [{ ...DB_USER, databasePasswordRef: value }],
          }),
        ),
    },
    {
      field: "smtp.passwordRef",
      run: (value) =>
        fixture.directory.mailboxes.create(
          internalActor(),
          mailboxInput({ smtpPasswordRef: value }),
        ),
    },
  ];
  return { fixture, cases };
}

describe("InfrastructureDirectory secrets", () => {
  test("rejects raw credential values on every secret-bearing path", async () => {
    const { fixture, cases } = await createSecretPathCases();

    for (const secretPath of cases) {
      const error = await expectRejection(
        secretPath.run("Password=Sup3rS3cret"),
        "INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED",
        "raw_value",
        secretPath.field,
      );
      expect(error.field).toBe(secretPath.field);
    }
    await expectRejection(
      cases[4]!.run("postgres://sup:Pa55w0rd@db.example/sup"),
      "INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED",
      "raw_value",
      "smtp.passwordRef",
    );
    await expectRejection(
      cases[4]!.run("hunter2"),
      "INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED",
      "raw_value",
      "smtp.passwordRef",
    );
    expect(fixture.log).toContain(INFRASTRUCTURE_LOG_MARKERS.resolveSecretRef);
  });

  test("rejects malformed and unsupported references with the reference code", async () => {
    const { cases } = await createSecretPathCases();

    for (const secretPath of cases) {
      await expectRejection(
        secretPath.run("https://vault.example.test/sup"),
        "INFRASTRUCTUREDIRECTORY_SECRET_REFERENCE_INVALID",
        "unsupported_scheme",
        secretPath.field,
      );
    }
    await expectRejection(
      cases[4]!.run("vault://sup"),
      "INFRASTRUCTUREDIRECTORY_SECRET_REFERENCE_INVALID",
      "malformed",
      "smtp.passwordRef",
    );
  });

  test("accepts resolved vault references and rejects unresolved ones", async () => {
    const fixture = createFixture();
    const accepted = await fixture.directory.mailboxes.create(internalActor(), mailboxInput());
    expect(accepted.smtp?.passwordRef).toBe(SMTP_REF);
    await expectRejection(
      fixture.directory.mailboxes.create(
        internalActor(),
        mailboxInput({ smtpPasswordRef: UNRESOLVED_REF }),
      ),
      "INFRASTRUCTUREDIRECTORY_SECRET_REFERENCE_INVALID",
      "unresolved",
      "smtp.passwordRef",
    );
    expect(fixture.log).toContain(INFRASTRUCTURE_LOG_MARKERS.resolveSecretRef);
    expect(await fixture.directory.mailboxes.list(internalActor())).toHaveLength(1);
  });

  test("skips resolution entirely when requireResolvedSecrets is false", async () => {
    const fixture = createFixture({ requireResolvedSecrets: false });
    const mailbox = await fixture.directory.mailboxes.create(
      internalActor(),
      mailboxInput({ smtpPasswordRef: UNRESOLVED_REF }),
    );
    expect(mailbox.smtp?.passwordRef === UNRESOLVED_REF).toBe(true);
    await expectRejection(
      fixture.directory.mailboxes.create(
        internalActor(),
        mailboxInput({ smtpPasswordRef: "hunter2" }),
      ),
      "INFRASTRUCTUREDIRECTORY_SECRET_VALUE_REJECTED",
      "raw_value",
      "smtp.passwordRef",
    );
  });

  test("projects reference ids only and never credential values", async () => {
    const fixture = createFixture();
    const mailbox: MailboxView = await fixture.directory.mailboxes.create(
      internalActor(),
      mailboxInput(),
    );
    const serialized = JSON.stringify(mailbox);
    expect(mailbox.smtp?.passwordRef).toBe(SMTP_REF);
    expect(mailbox.imap?.passwordRef).toBe(IMAP_REF);
    expect(serialized).toContain(SMTP_REF);
    expect(serialized).not.toContain("Password=");
    expect(Object.values(mailbox.smtp ?? {})).toContain(SMTP_REF);
    expect(Object.values(mailbox.imap ?? {})).toContain(IMAP_REF);

    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const database = await seedDatabase(fixture, system.id, server.id);
    const databaseView = await fixture.directory.databases.get(clientActor("c-1"), database.id);
    expect(databaseView.users).toEqual([]);
    expect(databaseView.redactedFields).toContain("users");
    expect(databaseView.redactedFields).toContain("serverId");
    expect(JSON.stringify(databaseView)).not.toContain(DB_REF);
    expect(JSON.stringify(databaseView)).not.toContain("sup_user");

    const cloud = await fixture.directory.cloudAccounts.create(
      internalActor(),
      cloudAccountInput(server.id, "c-1"),
    );
    const cloudView = await fixture.directory.cloudAccounts.get(clientActor("c-1"), cloud.id);
    expect(cloudView.passwordRef).toBeNull();
    expect(cloudView.login).toBeNull();
    expect(cloudView.redactedFields).toContain("passwordRef");
    expect(JSON.stringify(cloudView)).not.toContain(CLOUD_REF);
  });

  test("keeps secret references, values and payloads out of every log line", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    await seedDatabase(fixture, system.id, server.id);
    await fixture.directory.mailboxes.create(internalActor(), mailboxInput());
    await fixture.directory.services.create(internalActor(), SERVICE_INPUT);
    await fixture.directory.cloudAccounts.create(
      internalActor(),
      cloudAccountInput(server.id, "c-1"),
    );

    expect(fixture.log).toContain(INFRASTRUCTURE_LOG_MARKERS.validateOwner);
    expect(fixture.log).toContain(INFRASTRUCTURE_LOG_MARKERS.resolveSecretRef);
    for (const line of fixture.log) {
      expect(line.startsWith("[InfrastructureDirectory]")).toBe(true);
      expect(line).not.toContain("vault://");
      expect(line).not.toContain("Pa55w0rd");
      expect(line).not.toContain("sup_user");
      expect(line).not.toContain("client-one");
      expect(line).not.toContain("support@example.test");
      expect(line).not.toContain("{");
    }
  });
});

describe("InfrastructureDirectory versioning and deletion", () => {
  test("enforces optimistic versioning on update and soft deletion", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);

    await expectRejection(
      fixture.directory.systems.update(internalActor(), {
        id: system.id,
        expectedVersion: 0,
        name: "Другое имя",
      }),
      "INFRASTRUCTUREDIRECTORY_VERSION_CONFLICT",
    );

    const updated = await fixture.directory.systems.update(internalActor(), {
      id: system.id,
      expectedVersion: 1,
      name: "Обновлённое имя",
    });
    expect(updated.version).toBe(2);
    expect(updated.name).toBe("Обновлённое имя");

    await expectRejection(
      fixture.directory.systems.update(internalActor(), {
        id: system.id,
        expectedVersion: 1,
        name: "Устаревшая правка",
      }),
      "INFRASTRUCTUREDIRECTORY_VERSION_CONFLICT",
    );
    await expectRejection(
      fixture.directory.systems.softDelete(internalActor(), {
        id: system.id,
        expectedVersion: 1,
      }),
      "INFRASTRUCTUREDIRECTORY_VERSION_CONFLICT",
    );
  });

  test("refuses soft deletion while active dependencies remain and lists them", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const database = await seedDatabase(fixture, system.id, server.id);
    const cloud = await fixture.directory.cloudAccounts.create(
      internalActor(),
      cloudAccountInput(server.id, "c-1"),
    );

    const systemError = await expectRejection(
      fixture.directory.systems.softDelete(internalActor(), {
        id: system.id,
        expectedVersion: system.version,
      }),
      "INFRASTRUCTUREDIRECTORY_DEPENDENCY_EXISTS",
    );
    expect(systemError.details["dependencies"]).toContain(`database:${database.id}`);
    expect(fixture.log).toContain(INFRASTRUCTURE_LOG_MARKERS.checkDependency);

    const serverError = await expectRejection(
      fixture.directory.servers.softDelete(internalActor(), {
        id: server.id,
        expectedVersion: server.version,
      }),
      "INFRASTRUCTUREDIRECTORY_DEPENDENCY_EXISTS",
    );
    expect(serverError.details["dependencies"]).toContain(`database:${database.id}`);
    expect(serverError.details["dependencies"]).toContain(`cloudAccount:${cloud.id}`);

    const deletedDatabase = await fixture.directory.databases.softDelete(internalActor(), {
      id: database.id,
      expectedVersion: database.version,
    });
    expect(deletedDatabase.version).toBe(2);
    await expectRejection(
      fixture.directory.databases.get(internalActor(), database.id),
      "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
    );

    await fixture.directory.cloudAccounts.softDelete(internalActor(), {
      id: cloud.id,
      expectedVersion: cloud.version,
    });
    const deletedServer = await fixture.directory.servers.softDelete(internalActor(), {
      id: server.id,
      expectedVersion: server.version,
    });
    expect(deletedServer.version).toBe(2);
    const deletedSystem = await fixture.directory.systems.softDelete(internalActor(), {
      id: system.id,
      expectedVersion: system.version,
    });
    expect(deletedSystem.id).toBe(system.id);
    expect(await fixture.directory.systems.list(internalActor())).toHaveLength(0);
  });

  test("protects a database referenced as a system's primary base", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const database = await seedDatabase(fixture, system.id, server.id);
    await fixture.directory.systems.update(internalActor(), {
      id: system.id,
      expectedVersion: system.version,
      primaryDatabaseId: database.id,
    });

    const error = await expectRejection(
      fixture.directory.databases.softDelete(internalActor(), {
        id: database.id,
        expectedVersion: database.version,
      }),
      "INFRASTRUCTUREDIRECTORY_DEPENDENCY_EXISTS",
    );
    expect(error.details["dependencies"]).toContain(`clientSystem:${system.id}`);
  });
});

describe("InfrastructureDirectory idempotency and enums", () => {
  test("upserts by source key without duplicating or bumping an unchanged record", async () => {
    const fixture = createFixture();
    const first = await fixture.directory.systems.upsert(internalActor(), SYSTEM_INPUT);
    expect(first.created).toBe(true);
    expect(first.changed).toBe(true);

    const second = await fixture.directory.systems.upsert(internalActor(), SYSTEM_INPUT);
    expect(second.created).toBe(false);
    expect(second.changed).toBe(false);
    expect(second.view.id).toBe(first.view.id);
    expect(second.view.version).toBe(first.view.version);

    const third = await fixture.directory.systems.upsert(internalActor(), {
      ...SYSTEM_INPUT,
      name: "SUP клиента 1 (обновлено)",
    });
    expect(third.created).toBe(false);
    expect(third.changed).toBe(true);
    expect(third.view.id).toBe(first.view.id);
    expect(third.view.version).toBe(2);

    await expectRejection(
      fixture.directory.systems.create(internalActor(), SYSTEM_INPUT),
      "INFRASTRUCTUREDIRECTORY_DUPLICATE_SOURCE_KEY",
    );
    await expectRejection(
      fixture.directory.mailboxes.upsert(internalActor(), { ...mailboxInput(), sourceCode: null }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
    );
  });

  test("upserts by source UUID as well as by source code", async () => {
    const fixture = createFixture();
    const input: ClientSystemCreateInput = {
      ...SYSTEM_INPUT,
      sourceCode: null,
      sourceUuid: "11111111-2222-4333-8444-555555555555",
    };
    const first = await fixture.directory.systems.upsert(internalActor(), input);
    const second = await fixture.directory.systems.upsert(internalActor(), input);
    expect(second.created).toBe(false);
    expect(second.changed).toBe(false);
    expect(second.view.id).toBe(first.view.id);
    expect(second.view.sourceUuid).toBe("11111111-2222-4333-8444-555555555555");
  });

  test("validates dump enums through the canonical M-014 catalogue", async () => {
    const fixture = createFixture();
    await expectRejection(
      fixture.directory.servers.create(internalActor(), {
        ...SERVER_INPUT,
        ownerKind: "Чужой" as ServerOwnerKind,
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      undefined,
      "ownerKind",
    );
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    await expectRejection(
      fixture.directory.databases.create(internalActor(), {
        ...databaseInput(system.id, server.id),
        logRetention: "Вечность" as DatabaseLogRetention,
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      undefined,
      "logRetention",
    );
    await expectRejection(
      fixture.directory.cloudAccounts.create(internalActor(), {
        ...cloudAccountInput(server.id, "c-1"),
        rights: ["Супер"] as unknown as readonly ServerRight[],
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      undefined,
      "rights",
    );
    await expectRejection(
      fixture.directory.mailboxes.create(internalActor(), {
        ...mailboxInput(),
        smtp: {
          ...mailboxInput().smtp,
          authentication: "Отключена" as never,
        },
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      undefined,
      "smtp.authentication",
    );
  });

  test("rejects server account users that no directory port can resolve", async () => {
    const fixture = createFixture();
    await expectRejection(
      fixture.directory.servers.create(internalActor(), {
        ...SERVER_INPUT,
        accounts: [{ ...SERVER_INPUT.accounts?.[0], userId: "u-404" }],
      }),
      "INFRASTRUCTUREDIRECTORY_UNKNOWN_ASSIGNEE",
      "missing",
      "accounts[].userId",
    );
  });

  test("binds a cloud account to its client, server and a same-client paying account", async () => {
    const fixture = createFixture();
    await seedSystem(fixture);
    const server = await seedServer(fixture);
    const primary = await fixture.directory.cloudAccounts.create(
      internalActor(),
      cloudAccountInput(server.id, "c-1"),
    );
    const paidBy = await fixture.directory.cloudAccounts.create(
      internalActor(),
      cloudAccountInput(server.id, "c-1", {
        paidByOtherAccountId: primary.id,
        sourceCode: "000401",
        name: "Облачная учётная запись (оплата по другой)",
      }),
    );
    expect(paidBy.clientId).toBe("c-1");
    expect(paidBy.paidByOtherAccountId).toBe(primary.id);

    const otherClientSystem = await seedSystem(fixture, {
      ...SYSTEM_INPUT,
      clientId: "c-2",
      sourceCode: "000002",
      deliveryTeam: { ...SYSTEM_TEAM, initiatorId: "ce-2", rfcApprovalManagerId: "ce-2" },
    });
    expect(otherClientSystem.clientId).toBe("c-2");
    const otherServer = await seedServer(fixture, "000101");
    await expectRejection(
      fixture.directory.cloudAccounts.create(internalActor(), {
        ...cloudAccountInput(otherServer.id, "c-2", { sourceCode: "000402" }),
        paidByOtherAccountId: primary.id,
      }),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
    );

    const dependencyError = await expectRejection(
      fixture.directory.cloudAccounts.softDelete(internalActor(), {
        id: primary.id,
        expectedVersion: primary.version,
      }),
      "INFRASTRUCTUREDIRECTORY_DEPENDENCY_EXISTS",
    );
    expect(dependencyError.details["dependencies"]).toContain(`cloudAccount:${paidBy.id}`);
  });
});

describe("InfrastructureDirectory module boundaries", () => {
  test("has no PostgreSQL or Node-only imports", async () => {
    const source = await Bun.file(`${import.meta.dir}/index.ts`).text();
    expect(source).not.toContain('from "node:');
    expect(source).not.toContain("require(");
    expect(source).not.toContain('from "pg"');
    expect(source).not.toContain('from "postgres"');
    expect(source).toContain(
      "[InfrastructureDirectory][SystemService][BLOCK_VALIDATE_OWNER]",
    );
    expect(source).toContain(
      "[InfrastructureDirectory][MailboxService][BLOCK_RESOLVE_SECRET_REF]",
    );
  });

  test("composes all six infrastructure services over injected ports", async () => {
    const fixture = createFixture();
    const lookups: DirectoryLookupPort = fixture.lookups;
    expect(await lookups.findClient(TENANT, "c-1")).not.toBeNull();
    expect(await lookups.findEmployee(TENANT, "e-1")).not.toBeNull();
    expect(await lookups.findClientEmployee(TENANT, "ce-1")).not.toBeNull();
    expect(await fixture.secrets.resolve(SMTP_REF)).toMatchObject({ available: true });
    expect(Object.keys(fixture.directory).sort()).toEqual([
      "cloudAccounts",
      "databases",
      "mailboxes",
      "servers",
      "services",
      "systems",
    ]);
    expect(CANONICAL_IDENTITY_PERMISSIONS).toEqual([...IDENTITY_PERMISSIONS]);
    expect(Object.isFrozen(CANONICAL_IDENTITY_PERMISSIONS)).toBe(true);
    expect(IDENTITY_PERMISSIONS).toHaveLength(13);
  });

  test("anchors every log marker in a START/END block pair", async () => {
    const source = await Bun.file(`${import.meta.dir}/index.ts`).text();
    const markers = Object.values(INFRASTRUCTURE_LOG_MARKERS);
    expect(markers).toHaveLength(7);
    for (const marker of markers) {
      const match = /\[(BLOCK_[A-Z_]+)\]/.exec(marker);
      expect(match).not.toBeNull();
      const block = match?.[1] ?? "";
      expect(source).toContain(`START_${block}`);
      expect(source).toContain(`END_${block}`);
      expect(source).toContain(marker);
    }
  });

  test("stores a database record with a client derived from its system", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const database = await seedDatabase(fixture, system.id, server.id);
    const stored = await fixture.repository.find("database", TENANT, database.id);
    if (stored === null || stored.kind !== "database") throw new Error("stored database missing");
    const record: DatabaseRecord = stored;
    expect(record.clientId).toBe(system.clientId);
    expect(record.systemId).toBe(system.id);
    expect(record.deletedAt).toBeNull();
    expect(record.version).toBe(1);

    const views = await fixture.directory.databases.list(internalActor(), { systemId: system.id });
    expect(views.map((view) => view.id)).toEqual([database.id]);
    const otherClientViews = await fixture.directory.databases.list(clientActor("c-2"));
    expect(otherClientViews).toHaveLength(0);
  });
});

describe("InfrastructureDirectory source-key shapes", () => {
  test("indexes both code: and uuid: shapes so a mixed record is found by either", async () => {
    const fixture = createFixture();
    const sourceUuid = "11111111-2222-4333-8444-555555555555";
    const system = await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000500",
      sourceUuid,
    });

    const byCode = await fixture.repository.findBySourceKey("clientSystem", TENANT, {
      sourceCode: "000500",
    });
    const byUuid = await fixture.repository.findBySourceKey("clientSystem", TENANT, {
      sourceUuid,
    });
    expect(byCode?.id).toBe(system.id);
    expect(byUuid?.id).toBe(system.id);

    await expectRejection(
      fixture.directory.systems.create(internalActor(), {
        ...SYSTEM_INPUT,
        sourceCode: "000500",
      }),
      "INFRASTRUCTUREDIRECTORY_DUPLICATE_SOURCE_KEY",
    );
    await expectRejection(
      fixture.directory.systems.create(internalActor(), {
        ...SYSTEM_INPUT,
        sourceCode: null,
        sourceUuid,
      }),
      "INFRASTRUCTUREDIRECTORY_DUPLICATE_SOURCE_KEY",
    );
  });

  test("mixed-shape upserts cannot duplicate in either order", async () => {
    const fixture = createFixture();

    const codeOnly = await fixture.directory.systems.upsert(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000600",
    });
    const codePlusUuid = await fixture.directory.systems.upsert(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000600",
      sourceUuid: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    });
    expect(codePlusUuid.created).toBe(false);
    expect(codePlusUuid.view.id).toBe(codeOnly.view.id);
    expect(
      (
        await fixture.repository.findBySourceKey("clientSystem", TENANT, {
          sourceUuid: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        })
      )?.id,
    ).toBe(codeOnly.view.id);

    // A later code-only upsert must not drop the uuid shape or bump the version.
    const codeOnlyAgain = await fixture.directory.systems.upsert(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000600",
    });
    expect(codeOnlyAgain.changed).toBe(false);
    expect(
      (
        await fixture.repository.findBySourceKey("clientSystem", TENANT, {
          sourceUuid: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        })
      )?.id,
    ).toBe(codeOnly.view.id);

    const uuidOnly = await fixture.directory.systems.upsert(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: null,
      sourceUuid: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
    });
    const uuidPlusCode = await fixture.directory.systems.upsert(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000601",
      sourceUuid: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
    });
    expect(uuidPlusCode.view.id).toBe(uuidOnly.view.id);
    expect(
      (
        await fixture.repository.findBySourceKey("clientSystem", TENANT, {
          sourceCode: "000601",
        })
      )?.id,
    ).toBe(uuidOnly.view.id);
  });

  test("rejects an ambiguous mixed-shape upsert that matches two records", async () => {
    const fixture = createFixture();
    await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000700",
    });
    await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: null,
      sourceUuid: "cccccccc-dddd-4eee-8fff-000000000000",
    });

    await expectRejection(
      fixture.directory.systems.upsert(internalActor(), {
        ...SYSTEM_INPUT,
        sourceCode: "000700",
        sourceUuid: "cccccccc-dddd-4eee-8fff-000000000000",
      }),
      "INFRASTRUCTUREDIRECTORY_DUPLICATE_SOURCE_KEY",
    );
  });
});

describe("InfrastructureDirectory systems hierarchy", () => {
  test("groups items under a folder and filters roots and children", async () => {
    const fixture = createFixture();
    const folder = await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      name: "Группа систем",
      sourceCode: "000800",
      isFolder: true,
    });
    const item = await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      name: "Система в группе",
      sourceCode: "000801",
      parentId: folder.id,
    });

    expect(folder.isFolder).toBe(true);
    expect(folder.parentId).toBeNull();
    expect(item.isFolder).toBe(false);
    expect(item.parentId).toBe(folder.id);

    const children = await fixture.directory.systems.list(internalActor(), {
      parentId: folder.id,
    });
    expect(children.map((view) => view.id)).toEqual([item.id]);
    const roots = await fixture.directory.systems.list(internalActor(), { parentId: null });
    expect(roots.map((view) => view.id)).toEqual([folder.id]);
    const clientChildren = await fixture.directory.systems.list(clientActor("c-1"), {
      parentId: folder.id,
    });
    expect(clientChildren.map((view) => view.id)).toEqual([item.id]);
    expect(clientChildren[0]?.parentId).toBe(folder.id);

    const upserted = await fixture.directory.systems.upsert(internalActor(), {
      ...SYSTEM_INPUT,
      name: "Система в группе",
      sourceCode: "000801",
    });
    expect(upserted.changed).toBe(false);
    expect(upserted.view.parentId).toBe(folder.id);
  });

  test("rejects self, mutual and over-deep parent chains", async () => {
    const fixture = createFixture();
    const first = await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000810",
    });
    const second = await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000811",
    });
    const third = await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000812",
    });

    await expectRejection(
      fixture.directory.systems.update(internalActor(), {
        id: first.id,
        expectedVersion: first.version,
        parentId: first.id,
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      "self_parent",
      "parentId",
    );

    const linked = await fixture.directory.systems.update(internalActor(), {
      id: first.id,
      expectedVersion: first.version,
      parentId: second.id,
    });
    expect(linked.parentId).toBe(second.id);

    await expectRejection(
      fixture.directory.systems.update(internalActor(), {
        id: second.id,
        expectedVersion: second.version,
        parentId: linked.id,
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      "cycle",
      "parentId",
    );
    await expectRejection(
      fixture.directory.systems.update(internalActor(), {
        id: third.id,
        expectedVersion: third.version,
        parentId: linked.id,
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      "hierarchy_level_exceeded",
      "parentId",
    );
  });

  test("rejects missing and cross-client parents", async () => {
    const fixture = createFixture();
    const folder = await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      sourceCode: "000820",
      isFolder: true,
    });
    const otherClient = await fixture.directory.systems.create(internalActor(), {
      ...SYSTEM_INPUT,
      clientId: "c-2",
      sourceCode: "000821",
      deliveryTeam: { ...SYSTEM_TEAM, initiatorId: "ce-2", rfcApprovalManagerId: "ce-2" },
    });

    await expectRejection(
      fixture.directory.systems.create(internalActor(), {
        ...SYSTEM_INPUT,
        sourceCode: "000822",
        parentId: "missing-parent",
      }),
      "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
    );
    await expectRejection(
      fixture.directory.systems.create(internalActor(), {
        ...SYSTEM_INPUT,
        sourceCode: "000823",
        parentId: otherClient.id,
      }),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
      undefined,
      "ownership",
    );
    expect(folder.isFolder).toBe(true);
  });
});

describe("InfrastructureDirectory database data-load date", () => {
  test("requires ДатаПоследнейЗаливкиДанныхВБазу on create and preserves it on update", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);

    await expectRejection(
      fixture.directory.databases.create(
        internalActor(),
        omitKey(databaseInput(system.id, server.id), "lastDataLoadAt"),
      ),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      undefined,
      "lastDataLoadAt",
    );

    const created = await seedDatabase(fixture, system.id, server.id);
    expect(created.lastDataLoadAt).not.toBeNull();
    const updated = await fixture.directory.databases.update(internalActor(), {
      id: created.id,
      expectedVersion: created.version,
      name: "SUP_BUCH (переименована)",
    });
    expect(updated.lastDataLoadAt).toBe(created.lastDataLoadAt);
    await expectRejection(
      fixture.directory.databases.update(internalActor(), {
        id: created.id,
        expectedVersion: updated.version,
        lastDataLoadAt: null,
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      undefined,
      "lastDataLoadAt",
    );
  });
});

describe("InfrastructureDirectory cloud payment cycles", () => {
  test("rejects self and mutual paid-by cycles", async () => {
    const fixture = createFixture();
    await seedSystem(fixture);
    const server = await seedServer(fixture);
    const primary = await fixture.directory.cloudAccounts.create(
      internalActor(),
      cloudAccountInput(server.id, "c-1"),
    );
    const dependent = await fixture.directory.cloudAccounts.create(
      internalActor(),
      cloudAccountInput(server.id, "c-1", {
        sourceCode: "000401",
        paidByOtherAccountId: primary.id,
      }),
    );

    await expectRejection(
      fixture.directory.cloudAccounts.update(internalActor(), {
        id: primary.id,
        expectedVersion: primary.version,
        paidByOtherAccountId: dependent.id,
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      "payment_cycle",
      "paidByOtherAccountId",
    );
    await expectRejection(
      fixture.directory.cloudAccounts.update(internalActor(), {
        id: primary.id,
        expectedVersion: primary.version,
        paidByOtherAccountId: primary.id,
      }),
      "INFRASTRUCTUREDIRECTORY_INVALID_INPUT",
      "payment_cycle",
      "paidByOtherAccountId",
    );
    expect(
      (await fixture.directory.cloudAccounts.get(internalActor(), primary.id)).paidByOtherAccountId,
    ).toBeNull();
  });
});

describe("InfrastructureDirectory lookup defense in depth", () => {
  test("rejects cross-tenant client, employee and client-employee lookup results", async () => {
    const fixture = createFixture();
    const directoryWith = (lookups: DirectoryLookupPort): InfrastructureDirectory =>
      createInfrastructureDirectory({
        repository: fixture.repository,
        lookups,
        secrets: fixture.secrets,
        clock: { now: () => new Date("2026-11-28T10:00:00.000Z") },
        ids: () => "lookup-defense",
        logger: { info: () => undefined },
      });

    const crossTenantClient = directoryWith({
      findClient: async () => ({
        id: "c-1",
        tenantId: OTHER_TENANT,
        name: "Клиент 9",
        active: true,
      }),
      findEmployee: fixture.lookups.findEmployee,
      findClientEmployee: fixture.lookups.findClientEmployee,
    });
    await expectRejection(
      crossTenantClient.systems.create(internalActor(), SYSTEM_INPUT),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "tenant_mismatch",
      "clientId",
    );

    const crossTenantEmployee = directoryWith({
      findClient: fixture.lookups.findClient,
      findEmployee: async () => ({ id: "e-1", tenantId: OTHER_TENANT, active: true }),
      findClientEmployee: fixture.lookups.findClientEmployee,
    });
    await expectRejection(
      crossTenantEmployee.systems.create(internalActor(), SYSTEM_INPUT),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "tenant_mismatch",
      "deliveryTeam.managerId",
    );

    const crossTenantClientEmployee = directoryWith({
      findClient: fixture.lookups.findClient,
      findEmployee: fixture.lookups.findEmployee,
      findClientEmployee: async () => ({
        id: "ce-1",
        tenantId: OTHER_TENANT,
        clientId: "c-1",
        active: true,
      }),
    });
    await expectRejection(
      crossTenantClientEmployee.systems.create(internalActor(), SYSTEM_INPUT),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "tenant_mismatch",
      "deliveryTeam.initiatorId",
    );

    expect(await fixture.repository.list("clientSystem", TENANT)).toHaveLength(0);
  });
});

describe("InfrastructureDirectory write boundaries", () => {
  test("denies client writes across services, databases, servers, cloud accounts and mailboxes", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const database = await seedDatabase(fixture, system.id, server.id);
    const service = await fixture.directory.services.create(internalActor(), SERVICE_INPUT);
    const cloud = await fixture.directory.cloudAccounts.create(
      internalActor(),
      cloudAccountInput(server.id, "c-1"),
    );
    const denied = clientActor("c-1", { permissions: ["user:manage", "project:read"] });

    await expectRejection(
      fixture.directory.systems.update(denied, {
        id: system.id,
        expectedVersion: system.version,
        name: "Клиентская правка",
      }),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_write_denied",
    );
    await expectRejection(
      fixture.directory.databases.update(denied, {
        id: database.id,
        expectedVersion: database.version,
        name: "Клиентская база",
      }),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_write_denied",
    );
    await expectRejection(
      fixture.directory.servers.update(denied, {
        id: server.id,
        expectedVersion: server.version,
        name: "Клиентский сервер",
      }),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_write_denied",
    );
    await expectRejection(
      fixture.directory.services.update(denied, {
        id: service.id,
        expectedVersion: service.version,
        name: "Клиентский сервис",
      }),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_write_denied",
    );
    await expectRejection(
      fixture.directory.cloudAccounts.update(denied, {
        id: cloud.id,
        expectedVersion: cloud.version,
        name: "Клиентское облако",
      }),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_write_denied",
    );
    await expectRejection(
      fixture.directory.mailboxes.create(denied, mailboxInput()),
      "INFRASTRUCTUREDIRECTORY_POLICY_VIOLATION",
      "client_write_denied",
    );
  });

  test("rejects cross-tenant writes without mutating the owning tenant", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const outsider = internalActor({ tenantId: OTHER_TENANT });

    const createError = await expectRejection(
      fixture.directory.systems.create(outsider, SYSTEM_INPUT),
      "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
    );
    expect(createError.details["id"]).toBe("c-1");
    await expectRejection(
      fixture.directory.systems.update(outsider, {
        id: system.id,
        expectedVersion: system.version,
        name: "Чужая правка",
      }),
      "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
    );
    await expectRejection(
      fixture.directory.systems.softDelete(outsider, {
        id: system.id,
        expectedVersion: system.version,
      }),
      "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
    );
    await expectRejection(
      fixture.directory.services.create(outsider, SERVICE_INPUT),
      "INFRASTRUCTUREDIRECTORY_NOT_FOUND",
    );

    const survivors = await fixture.directory.systems.list(internalActor());
    expect(survivors).toHaveLength(1);
    expect(survivors[0]?.version).toBe(1);
  });
});

describe("InfrastructureDirectory non-system update and upsert paths", () => {
  test("updates and upserts servers, services, cloud accounts and mailboxes idempotently", async () => {
    const fixture = createFixture();

    const serverFirst = await fixture.directory.servers.upsert(internalActor(), {
      ...SERVER_INPUT,
      test: true,
    });
    expect(serverFirst.created).toBe(true);
    expect(serverFirst.changed).toBe(true);
    const serverSecond = await fixture.directory.servers.upsert(internalActor(), {
      ...SERVER_INPUT,
      test: true,
    });
    expect(serverSecond.created).toBe(false);
    expect(serverSecond.changed).toBe(false);
    expect(serverSecond.view.version).toBe(serverFirst.view.version);
    const serverChanged = await fixture.directory.servers.upsert(internalActor(), {
      ...SERVER_INPUT,
      test: true,
      name: "srv-sup-renamed",
    });
    expect(serverChanged.changed).toBe(true);
    expect(serverChanged.view.version).toBe(2);
    expect(serverChanged.view.test).toBe(true);
    await expectRejection(
      fixture.directory.servers.update(internalActor(), {
        id: serverChanged.view.id,
        expectedVersion: 0,
        name: "Устаревшая правка",
      }),
      "INFRASTRUCTUREDIRECTORY_VERSION_CONFLICT",
    );
    const serverUpdated = await fixture.directory.servers.update(internalActor(), {
      id: serverChanged.view.id,
      expectedVersion: serverChanged.view.version,
      description: "Обновлённое описание",
    });
    expect(serverUpdated.version).toBe(3);

    const serviceFirst = await fixture.directory.services.upsert(internalActor(), SERVICE_INPUT);
    expect(serviceFirst.created).toBe(true);
    const serviceSecond = await fixture.directory.services.upsert(internalActor(), SERVICE_INPUT);
    expect(serviceSecond.created).toBe(false);
    expect(serviceSecond.changed).toBe(false);
    const serviceChanged = await fixture.directory.services.upsert(internalActor(), {
      ...SERVICE_INPUT,
      name: "Портал (обновлён)",
    });
    expect(serviceChanged.changed).toBe(true);
    expect(serviceChanged.view.version).toBe(2);
    const serviceUpdated = await fixture.directory.services.update(internalActor(), {
      id: serviceChanged.view.id,
      expectedVersion: serviceChanged.view.version,
      description: "Обновлённое описание сервиса",
    });
    expect(serviceUpdated.version).toBe(3);

    const cloudFirst = await fixture.directory.cloudAccounts.upsert(
      internalActor(),
      cloudAccountInput(serverFirst.view.id, "c-1"),
    );
    expect(cloudFirst.created).toBe(true);
    const cloudSecond = await fixture.directory.cloudAccounts.upsert(
      internalActor(),
      cloudAccountInput(serverFirst.view.id, "c-1"),
    );
    expect(cloudSecond.created).toBe(false);
    expect(cloudSecond.changed).toBe(false);
    const cloudChanged = await fixture.directory.cloudAccounts.upsert(
      internalActor(),
      cloudAccountInput(serverFirst.view.id, "c-1", { name: "Облако (обновлено)" }),
    );
    expect(cloudChanged.changed).toBe(true);
    expect(cloudChanged.view.version).toBe(2);
    const cloudUpdated = await fixture.directory.cloudAccounts.update(internalActor(), {
      id: cloudChanged.view.id,
      expectedVersion: cloudChanged.view.version,
      description: "Обновлённое описание облака",
    });
    expect(cloudUpdated.version).toBe(3);

    const mailboxFirst = await fixture.directory.mailboxes.upsert(internalActor(), mailboxInput());
    expect(mailboxFirst.created).toBe(true);
    const mailboxSecond = await fixture.directory.mailboxes.upsert(internalActor(), mailboxInput());
    expect(mailboxSecond.created).toBe(false);
    expect(mailboxSecond.changed).toBe(false);
    const mailboxChanged = await fixture.directory.mailboxes.upsert(internalActor(), {
      ...mailboxInput(),
      name: "Другой ящик",
    });
    expect(mailboxChanged.changed).toBe(true);
    expect(mailboxChanged.view.version).toBe(2);
    const mailboxUpdated = await fixture.directory.mailboxes.update(internalActor(), {
      id: mailboxChanged.view.id,
      expectedVersion: mailboxChanged.view.version,
      description: "Обновлённое описание ящика",
    });
    expect(mailboxUpdated.version).toBe(3);
  });

  test("preserves omitted boolean flags on upsert", async () => {
    const fixture = createFixture();

    const systemFirst = await fixture.directory.systems.upsert(internalActor(), SYSTEM_INPUT);
    expect(systemFirst.view.releasePolicy).toBe(true);
    const systemSecond = await fixture.directory.systems.upsert(
      internalActor(),
      omitKey(SYSTEM_INPUT, "releasePolicy"),
    );
    expect(systemSecond.changed).toBe(false);
    expect(systemSecond.view.releasePolicy).toBe(true);

    const serverFirst = await fixture.directory.servers.upsert(internalActor(), {
      ...SERVER_INPUT,
      test: true,
    });
    expect(serverFirst.view.test).toBe(true);
    const serverSecond = await fixture.directory.servers.upsert(
      internalActor(),
      omitKey({ ...SERVER_INPUT, test: true }, "test"),
    );
    expect(serverSecond.changed).toBe(false);
    expect(serverSecond.view.test).toBe(true);

    const system = await seedSystem(fixture, {
      ...SYSTEM_INPUT,
      sourceCode: "000901",
    });
    const server = await seedServer(fixture, "000902");
    const databaseFirst = await fixture.directory.databases.upsert(internalActor(), {
      ...databaseInput(system.id, server.id),
      sourceCode: "000903",
      fileBased: true,
    });
    expect(databaseFirst.view.production).toBe(true);
    expect(databaseFirst.view.fileBased).toBe(true);
    const databaseSecond = await fixture.directory.databases.upsert(
      internalActor(),
      omitKey(
        omitKey(
          { ...databaseInput(system.id, server.id), sourceCode: "000903", fileBased: true },
          "production",
        ),
        "fileBased",
      ),
    );
    expect(databaseSecond.changed).toBe(false);
    expect(databaseSecond.view.production).toBe(true);
    expect(databaseSecond.view.fileBased).toBe(true);

    const cloudFirst = await fixture.directory.cloudAccounts.upsert(internalActor(), {
      ...cloudAccountInput(server.id, "c-1"),
      sourceCode: "000904",
      technical: true,
    });
    expect(cloudFirst.view.active).toBe(true);
    expect(cloudFirst.view.technical).toBe(true);
    const cloudSecond = await fixture.directory.cloudAccounts.upsert(
      internalActor(),
      omitKey(
        omitKey(
          { ...cloudAccountInput(server.id, "c-1"), sourceCode: "000904", technical: true },
          "active",
        ),
        "technical",
      ),
    );
    expect(cloudSecond.changed).toBe(false);
    expect(cloudSecond.view.active).toBe(true);
    expect(cloudSecond.view.technical).toBe(true);

    const baseImap = mailboxInput().imap;
    if (baseImap === undefined || baseImap === null) {
      throw new Error("fixture mailbox imap missing");
    }
    const imapWithoutFlags = omitKey(omitKey(baseImap, "enabled"), "ssl");
    const mailboxFirst = await fixture.directory.mailboxes.upsert(internalActor(), mailboxInput());
    expect(mailboxFirst.view.imap?.enabled).toBe(true);
    expect(mailboxFirst.view.imap?.ssl).toBe(true);
    const mailboxSecond = await fixture.directory.mailboxes.upsert(internalActor(), {
      ...mailboxInput(),
      imap: imapWithoutFlags,
    });
    expect(mailboxSecond.changed).toBe(false);
    expect(mailboxSecond.view.imap?.enabled).toBe(true);
    expect(mailboxSecond.view.imap?.ssl).toBe(true);
  });

  test("does not revalidate an unchanged delivery team on unrelated updates", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    for (const employeeId of ["e-1", "e-2", "e-3", "e-4"]) {
      fixture.lookups.registerEmployee({ id: employeeId, tenantId: TENANT, active: false });
    }
    fixture.lookups.registerClientEmployee({
      id: "ce-1",
      tenantId: TENANT,
      clientId: "c-1",
      active: false,
    });

    const updated = await fixture.directory.systems.update(internalActor(), {
      id: system.id,
      expectedVersion: system.version,
      name: "SUP клиента 1 (переименована)",
    });
    expect(updated.version).toBe(2);
    expect(updated.name).toBe("SUP клиента 1 (переименована)");

    const upserted = await fixture.directory.systems.upsert(internalActor(), {
      ...SYSTEM_INPUT,
      name: "SUP клиента 1 (переименована)",
    });
    expect(upserted.created).toBe(false);
    expect(upserted.changed).toBe(false);

    await expectRejection(
      fixture.directory.systems.update(internalActor(), {
        id: system.id,
        expectedVersion: updated.version,
        deliveryTeam: { ...SYSTEM_TEAM, managerId: "e-3" },
      }),
      "INFRASTRUCTUREDIRECTORY_UNKNOWN_ASSIGNEE",
      "inactive",
      "deliveryTeam.managerId",
    );
  });
});

describe("InfrastructureDirectory database list ownership", () => {
  test("detects a tampered database on list for internal and client actors", async () => {
    const fixture = createFixture();
    const system = await seedSystem(fixture);
    const server = await seedServer(fixture);
    const database = await seedDatabase(fixture, system.id, server.id);

    const stored = await fixture.repository.find("database", TENANT, database.id);
    if (stored === null || stored.kind !== "database") throw new Error("fixture database missing");
    await fixture.repository.replace(
      { ...stored, clientId: "c-2", version: stored.version + 1 },
      stored.version,
    );

    await expectRejection(
      fixture.directory.databases.list(internalActor()),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
    );
    await expectRejection(
      fixture.directory.databases.list(clientActor("c-2")),
      "INFRASTRUCTUREDIRECTORY_OWNERSHIP_MISMATCH",
    );
  });
});

test("accepts only vault-shaped secret references", () => {
  const accepted = parseSecretReference("vault://sup/mailboxes/mb-1/smtp");
  expect(parseSecretReference("vault://sup/mailboxes/mb-1/smtp")).toBe(accepted);
  expect(() => parseSecretReference("vault://sup")).toThrow(InfrastructureDirectoryError);
  expect(() => parseSecretReference("Subscription-Key: abc123")).toThrow(
    InfrastructureDirectoryError,
  );
  const reference: SecretReference = parseSecretReference("vault://sup/cloud/acc-2/login");
  expect(reference.endsWith("/login")).toBe(true);
  expect(isSecretReference(reference)).toBe(true);
  expect(isSecretReference("hunter2")).toBe(false);
  expect(isSecretReference("postgres://sup:Pa55w0rd@db.example/sup")).toBe(false);
});
