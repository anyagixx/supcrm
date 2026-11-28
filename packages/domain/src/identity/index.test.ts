import { beforeAll, describe, expect, test } from "bun:test";
import { argon2d, argon2i, hash } from "argon2";
import { createHash } from "node:crypto";
import { toUtcTimestamp } from "../../../data/src/foundation/index";
import {
  IDENTITY_ACCESS_LOG_MARKERS,
  InvalidCredentialsError,
  PolicyViolationError,
  createIdentityAccess,
  createInMemoryIdentityRepository,
  hashPassword,
  verifyPassword,
  type AuthenticatedSession,
  type AuthorizeInput,
  type AuthorizationResource,
  type IdentityPermission,
  type IdentityRepository,
  type IdentityUserSeed,
  type InMemoryIdentityRepositoryOptions,
  type SessionService,
} from "./index";

// Importing the class as a value also proves the public SessionService facade is usable.
import { SessionService as IdentitySessionService } from "./index";

const PASSWORD = "correct horse battery staple 🡒 77";
const WRONG_PASSWORD = "definitely-not-the-password";
const INTERNAL_EMPLOYER = "employer-internal";
const CLIENT_A = "client-a";
const CLIENT_B = "client-b";
const PROJECT_A = "project-a";
const PROJECT_B = "project-b";
const PROJECT_INTERNAL = "project-internal";

let sharedPasswordHash: string;
let users: readonly IdentityUserSeed[];

beforeAll(async () => {
  sharedPasswordHash = await hashPassword(PASSWORD);
  users = createUsers();
});

function mutableClock(initial = "2026-11-28T00:00:00.000Z") {
  let current = new Date(initial).getTime();
  return {
    clock: Object.freeze({ now: () => new Date(current) }),
    advance: (seconds: number) => {
      current += seconds * 1_000;
    },
  };
}

function captureLogger() {
  const messages: string[] = [];
  return {
    messages,
    logger: Object.freeze({
      info: (message: string) => messages.push(message),
      warn: (message: string) => messages.push(message),
      error: (message: string) => messages.push(message),
    }),
  };
}

function frozenList<const TValue extends string>(
  ...values: TValue[]
): readonly TValue[] {
  return Object.freeze(values);
}

function createUsers(): readonly IdentityUserSeed[] {
  return Object.freeze([
  Object.freeze({
    id: "admin-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "admin",
    passwordHash: sharedPasswordHash,
    roles: frozenList("administrator"),
    projectAssignments: Object.freeze([]),
  }),
  Object.freeze({
    id: "manager-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "manager",
    passwordHash: sharedPasswordHash,
    roles: frozenList("manager"),
    permissions: Object.freeze([]),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_INTERNAL, scopes: frozenList("manager") }),
    ]),
  }),
  Object.freeze({
    id: "manager-member-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "manager-member",
    passwordHash: sharedPasswordHash,
    roles: frozenList("manager"),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_INTERNAL, scopes: frozenList("member") }),
    ]),
  }),
  Object.freeze({
    id: "explicit-permission-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "explicit-permission",
    passwordHash: sharedPasswordHash,
    roles: frozenList("viewer"),
    permissions: frozenList("user:manage"),
    projectAssignments: Object.freeze([]),
  }),
  Object.freeze({
    id: "responsible-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "responsible",
    passwordHash: sharedPasswordHash,
    roles: frozenList("responsible"),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_INTERNAL, scopes: frozenList("responsible") }),
    ]),
  }),
  Object.freeze({
    id: "executor-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "executor",
    passwordHash: sharedPasswordHash,
    roles: frozenList("executor"),
    permissions: Object.freeze([]),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_INTERNAL, scopes: frozenList("executor") }),
    ]),
  }),
  Object.freeze({
    id: "initiator-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "initiator",
    passwordHash: sharedPasswordHash,
    roles: frozenList("initiator"),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_INTERNAL, scopes: frozenList("initiator") }),
    ]),
  }),
  Object.freeze({
    id: "curator-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "curator",
    passwordHash: sharedPasswordHash,
    roles: frozenList("curator"),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_INTERNAL, scopes: frozenList("curator") }),
    ]),
  }),
  Object.freeze({
    id: "auditor-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "auditor",
    passwordHash: sharedPasswordHash,
    roles: frozenList("auditor"),
    permissions: Object.freeze([]),
    projectAssignments: Object.freeze([]),
  }),
  Object.freeze({
    id: "client-a-user",
    kind: "client",
    employerId: CLIENT_A,
    login: "client-a-user",
    passwordHash: sharedPasswordHash,
    roles: frozenList("client_member"),
    permissions: Object.freeze([]),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_A, scopes: frozenList("member") }),
    ]),
  }),
  Object.freeze({
    id: "client-a-admin",
    kind: "client",
    employerId: CLIENT_A,
    login: "client-a-admin",
    passwordHash: sharedPasswordHash,
    roles: frozenList("client_administrator"),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_A, scopes: frozenList("member") }),
    ]),
  }),
  Object.freeze({
    id: "client-b-user",
    kind: "client",
    employerId: CLIENT_B,
    login: "client-b-user",
    passwordHash: sharedPasswordHash,
    roles: frozenList("client_member"),
    projectAssignments: Object.freeze([
      Object.freeze({ projectId: PROJECT_B, scopes: frozenList("member") }),
    ]),
  }),
  Object.freeze({
    id: "disabled-user",
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login: "disabled",
    passwordHash: sharedPasswordHash,
    roles: frozenList("viewer"),
    disabled: true,
    projectAssignments: Object.freeze([]),
  }),
  ] satisfies readonly IdentityUserSeed[]);
}

const resources: readonly AuthorizationResource[] = Object.freeze([
  Object.freeze({
    kind: "task",
    id: "task-a-1",
    employerId: CLIENT_A,
    projectId: PROJECT_A,
  }),
  Object.freeze({
    kind: "task",
    id: "task-a-unassigned",
    employerId: CLIENT_A,
    projectId: PROJECT_B,
  }),
  Object.freeze({
    kind: "task",
    id: "task-b-1",
    employerId: CLIENT_B,
    projectId: PROJECT_B,
  }),
  Object.freeze({
    kind: "task",
    id: "task-internal",
    employerId: INTERNAL_EMPLOYER,
    projectId: PROJECT_INTERNAL,
    responsibleId: "responsible-user",
    executorIds: Object.freeze(["executor-user"]),
    initiatorId: "initiator-user",
    curatorIds: Object.freeze(["curator-user"]),
  }),
  Object.freeze({
    kind: "task",
    id: "task-internal-other",
    employerId: INTERNAL_EMPLOYER,
    projectId: PROJECT_INTERNAL,
    responsibleId: "another-user",
    executorIds: Object.freeze([]),
    initiatorId: "another-user",
    curatorIds: Object.freeze([]),
  }),
  Object.freeze({
    kind: "project",
    id: PROJECT_A,
    employerId: CLIENT_A,
    projectId: PROJECT_A,
  }),
  Object.freeze({
    kind: "project",
    id: PROJECT_B,
    employerId: CLIENT_A,
    projectId: PROJECT_B,
  }),
  Object.freeze({
    kind: "project",
    id: PROJECT_INTERNAL,
    employerId: INTERNAL_EMPLOYER,
    projectId: PROJECT_INTERNAL,
  }),
  Object.freeze({
    kind: "user",
    id: "admin-user",
    employerId: INTERNAL_EMPLOYER,
  }),
  Object.freeze({
    kind: "payroll",
    id: "payroll-internal",
    employerId: INTERNAL_EMPLOYER,
    employeeId: "admin-user",
  }),
]);

function createHarness(options: InMemoryIdentityRepositoryOptions = {}) {
  const time = mutableClock();
  const logs = captureLogger();
  const repository = createInMemoryIdentityRepository({
    users: options.users ?? users,
    resources: options.resources ?? resources,
    ...(options.sessions === undefined ? {} : { sessions: options.sessions }),
  });
  const access = createIdentityAccess({
    repository,
    clock: time.clock,
    logger: logs.logger,
  });
  const sessions: SessionService = new IdentitySessionService(access);
  return { access, repository, sessions, logs: logs.messages, time };
}

async function loginClientA(sessions: SessionService): Promise<AuthenticatedSession> {
  return sessions.create({
    kind: "client",
    employerId: CLIENT_A,
    login: "client-a-user",
    password: PASSWORD,
  });
}

async function loginInternal(
  sessions: SessionService,
  login: string,
): Promise<AuthenticatedSession> {
  return sessions.create({
    kind: "internal",
    employerId: INTERNAL_EMPLOYER,
    login,
    password: PASSWORD,
  });
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

describe("M-003 Argon2id authentication", () => {
  test("hashes with Argon2id and verifies only the correct password", async () => {
    const encoded = await hashPassword(PASSWORD);
    expect(encoded.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(encoded, PASSWORD)).toBe(true);
    expect(await verifyPassword(encoded, WRONG_PASSWORD)).toBe(false);
    expect(await verifyPassword("not-an-argon2-hash", PASSWORD)).toBe(false);
    expect(encoded).not.toContain(PASSWORD);
  });

  test("authenticates both internal employees and client employees", async () => {
    const { sessions } = createHarness();
    const internal = await loginInternal(sessions, "admin");
    const client = await loginClientA(sessions);
    expect(internal.actor.kind).toBe("internal");
    expect(client.actor.kind).toBe("client");
    expect(client.actor.employerId).toBe(CLIENT_A);
    expect(internal.token).not.toBe(client.token);
    expect(internal.csrfToken).not.toBe(client.csrfToken);
  });

  test("uses one generic invalid-credential error for unknown, wrong password, wrong tenant and disabled users", async () => {
    const { sessions } = createHarness();
    const attempts = [
      { kind: "client" as const, employerId: CLIENT_A, login: "missing", password: PASSWORD },
      { kind: "client" as const, employerId: CLIENT_A, login: "client-a-user", password: WRONG_PASSWORD },
      { kind: "client" as const, employerId: CLIENT_B, login: "client-a-user", password: PASSWORD },
      { kind: "internal" as const, employerId: INTERNAL_EMPLOYER, login: "disabled", password: PASSWORD },
    ];
    for (const attempt of attempts) {
      let error: unknown;
      try {
        await sessions.create(attempt);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(InvalidCredentialsError);
      expect(error).toMatchObject({
        code: "IDENTITYACCESS_INVALID_CREDENTIALS",
        message: "Invalid credentials.",
        field: "credentials",
      });
    }
  });

  test("performs dummy Argon2id verification for unknown and disabled users", async () => {
    const verificationCalls: Array<{ encodedHash: unknown; password: unknown }> = [];
    const { repository, time } = createHarness();
    const access = createIdentityAccess({
      repository,
      clock: time.clock,
      passwordVerifier: async (encodedHash, password) => {
        verificationCalls.push({ encodedHash, password });
        return verifyPassword(encodedHash, password);
      },
    });
    const sessions: SessionService = new IdentitySessionService(access);
    const attempts = [
      { kind: "client" as const, employerId: CLIENT_A, login: "missing", password: PASSWORD },
      { kind: "internal" as const, employerId: INTERNAL_EMPLOYER, login: "disabled", password: PASSWORD },
      { kind: "client" as const, employerId: CLIENT_A, login: "client-a-user", password: WRONG_PASSWORD },
    ];
    for (const attempt of attempts) {
      await expect(sessions.create(attempt)).rejects.toBeInstanceOf(InvalidCredentialsError);
    }
    expect(verificationCalls).toHaveLength(attempts.length);
    expect(verificationCalls[0]?.encodedHash).toBe(verificationCalls[1]?.encodedHash);
    expect(verificationCalls[2]?.encodedHash).toBe(sharedPasswordHash);
    for (const [index, call] of verificationCalls.entries()) {
      expect(typeof call.encodedHash).toBe("string");
      expect((call.encodedHash as string).startsWith("$argon2id$")).toBe(true);
      expect(call.password).toBe(attempts[index]?.password);
    }
  });

  test("rejects Argon2i and Argon2d stored hashes with generic credential failures", async () => {
    for (const type of [argon2i, argon2d] as const) {
      const encoded = await hash(PASSWORD, {
        type,
        memoryCost: 19_456,
        timeCost: 2,
        parallelism: 1,
      });
      expect(encoded.startsWith("$argon2")).toBe(true);
      expect(await verifyPassword(encoded, PASSWORD)).toBe(false);
      const variantUser: IdentityUserSeed = Object.freeze({
        id: "variant-user",
        kind: "internal",
        employerId: INTERNAL_EMPLOYER,
        login: "variant",
        passwordHash: encoded,
        roles: frozenList("viewer"),
        projectAssignments: Object.freeze([]),
      });
      const { repository, time } = createHarness({ users: [variantUser] });
      const verificationCalls: unknown[] = [];
      const access = createIdentityAccess({
        repository,
        clock: time.clock,
        passwordVerifier: async (encodedHash, password) => {
          verificationCalls.push(encodedHash);
          return verifyPassword(encodedHash, password);
        },
      });
      const sessions: SessionService = new IdentitySessionService(access);
      await expect(loginInternal(sessions, "variant")).rejects.toMatchObject({
        code: "IDENTITYACCESS_INVALID_CREDENTIALS",
        message: "Invalid credentials.",
        field: "credentials",
      });
      expect(verificationCalls).toHaveLength(1);
      expect(verificationCalls[0]).not.toBe(encoded);
      expect((verificationCalls[0] as string).startsWith("$argon2id$")).toBe(true);
    }
  });
});

describe("M-003 effective permission DTO boundary", () => {
  test("includes canonical role grants when explicit permissions are empty", async () => {
    const cases = [
      {
        kind: "internal",
        employerId: INTERNAL_EMPLOYER,
        login: "manager",
        expected: [
          "task:read",
          "task:create",
          "task:update",
          "task:comment",
          "task:assign",
          "project:read",
          "project:update",
          "rate:read",
          "internalComment:read",
        ],
      },
      {
        kind: "internal",
        employerId: INTERNAL_EMPLOYER,
        login: "executor",
        expected: ["task:read", "task:update", "task:comment"],
      },
      {
        kind: "internal",
        employerId: INTERNAL_EMPLOYER,
        login: "auditor",
        expected: [
          "task:read",
          "project:read",
          "payroll:read",
          "rate:read",
          "taxId:read",
          "internalComment:read",
        ],
      },
      {
        kind: "client",
        employerId: CLIENT_A,
        login: "client-a-user",
        expected: [
          "task:read",
          "task:create",
          "task:comment",
          "project:read",
        ],
      },
    ] as const;
    const { repository, sessions } = createHarness();

    for (const { kind, employerId, login, expected } of cases) {
      const stored = await repository.findUserByLogin({ kind, employerId, login });
      expect(stored?.permissions).toEqual([]);
      const session = await sessions.create({ kind, employerId, login, password: PASSWORD });
      expect(session.actor.permissions).toEqual(expected);
      expect(session.actor.permissions).toHaveLength(
        new Set(session.actor.permissions).size,
      );
      expect(Object.isFrozen(session.actor.permissions)).toBe(true);
    }
  });

  test("deduplicates overlapping explicit and role grants in canonical order", async () => {
    const { repository, sessions, time } = createHarness();
    await repository.updateUserAccess({
      userId: "executor-user",
      roles: ["executor", "manager"],
      permissions: ["project:create", "task:read"],
      changedAt: toUtcTimestamp(time.clock.now()),
    });

    const session = await loginInternal(sessions, "executor");
    expect(session.actor.permissions).toEqual([
      "task:read",
      "task:create",
      "task:update",
      "task:comment",
      "task:assign",
      "project:read",
      "project:create",
      "project:update",
      "rate:read",
      "internalComment:read",
    ]);
    expect(session.actor.permissions).toHaveLength(10);
    expect(new Set(session.actor.permissions).size).toBe(10);
  });
});

describe("M-003 server-side sessions", () => {
  test("stores only token hashes and never exposes stored hashes in session DTOs", async () => {
    const { repository, sessions } = createHarness();
    const session = await loginClientA(sessions);
    const stored = await repository.findSessionByTokenHash(sha256(session.token));
    expect(stored?.tokenHash).toBe(sha256(session.token));
    expect(stored?.csrfTokenHash).toBe(sha256(session.csrfToken));
    expect(stored?.tokenHash).not.toBe(session.token);
    expect(JSON.stringify(stored)).not.toContain(session.token);
    expect(JSON.stringify(stored)).not.toContain(session.csrfToken);
    expect(Object.keys(session).sort()).toEqual([
      "actor",
      "csrfToken",
      "expiresAt",
      "token",
    ]);
    expect(JSON.stringify(session)).not.toContain("tokenHash");
    expect(JSON.stringify(session)).not.toContain("csrfTokenHash");
  });

  test("persists rotated CSRF state, rejects the old CSRF and authorizes with the new CSRF", async () => {
    const { repository, sessions } = createHarness();
    const original = await loginClientA(sessions);
    await expect(sessions.rotate({
      token: original.token,
      csrfToken: "wrong-csrf-token",
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_CSRF_INVALID" });

    const rotated = await sessions.rotate({
      token: original.token,
      csrfToken: original.csrfToken,
    });
    expect(rotated.token).not.toBe(original.token);
    expect(rotated.csrfToken).not.toBe(original.csrfToken);
    const stored = await repository.findSessionByTokenHash(sha256(rotated.token));
    expect(stored?.csrfTokenHash).toBe(sha256(rotated.csrfToken));
    expect(stored?.csrfTokenHash).not.toBe(sha256(original.csrfToken));
    await expect(sessions.verifyCsrf({
      token: rotated.token,
      csrfToken: original.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_CSRF_INVALID" });
    await expect(sessions.authorize({
      token: rotated.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
    })).resolves.toMatchObject({ allowed: true });
    await expect(sessions.authorize({
      token: rotated.token,
      permission: "task:comment",
      resource: { kind: "task", id: "task-a-1" },
      csrfToken: original.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_CSRF_INVALID" });
    await expect(sessions.authorize({
      token: rotated.token,
      permission: "task:comment",
      resource: { kind: "task", id: "task-a-1" },
      csrfToken: rotated.csrfToken,
    })).resolves.toMatchObject({ allowed: true });
    await expect(sessions.authorize({
      token: original.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_SESSION_INVALID" });
    await expect(sessions.rotate({
      token: original.token,
      csrfToken: original.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_SESSION_INVALID" });
  });

  test("allows only one of two concurrent rotations and rejects the replay", async () => {
    const { repository, sessions } = createHarness();
    const original = await loginClientA(sessions);
    const attempts = await Promise.allSettled([
      sessions.rotate({ token: original.token, csrfToken: original.csrfToken }),
      sessions.rotate({ token: original.token, csrfToken: original.csrfToken }),
    ]);
    let winner: AuthenticatedSession | undefined;
    const failures: PromiseRejectedResult[] = [];
    for (const attempt of attempts) {
      if (attempt.status === "fulfilled") {
        expect(winner).toBeUndefined();
        winner = attempt.value;
      } else {
        failures.push(attempt);
      }
    }
    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason).toMatchObject({ code: "IDENTITYACCESS_SESSION_INVALID" });
    if (winner === undefined) {
      throw new Error("Expected one concurrent rotation to succeed.");
    }
    const storedOriginal = await repository.findSessionByTokenHash(sha256(original.token));
    expect(storedOriginal?.rotatedAt).not.toBeNull();
    expect(storedOriginal?.revokedAt).toBe(storedOriginal?.rotatedAt);
    const storedWinner = await repository.findSessionByTokenHash(sha256(winner.token));
    expect(storedWinner?.csrfTokenHash).toBe(sha256(winner.csrfToken));
    await expect(sessions.authorize({
      token: winner.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
    })).resolves.toMatchObject({ allowed: true });
    await expect(sessions.rotate({
      token: original.token,
      csrfToken: original.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_SESSION_INVALID" });
  });

  test("rejects revoked sessions", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    await sessions.revoke({ token: session.token, csrfToken: session.csrfToken });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_SESSION_INVALID" });
  });

  test("rejects expired sessions at the expiry boundary", async () => {
    const time = mutableClock();
    const logs = captureLogger();
    const repository = createInMemoryIdentityRepository({ users, resources });
    const access = createIdentityAccess({
      repository,
      clock: time.clock,
      sessionTtl: 5,
      logger: logs.logger,
    });
    const sessions: SessionService = new IdentitySessionService(access);
    const session = await loginClientA(sessions);
    time.advance(5);
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_SESSION_INVALID" });
  });

  test("rejects a session when its user is disabled after login", async () => {
    const { repository, sessions, time } = createHarness();
    const session = await loginClientA(sessions);
    await repository.updateUserAccess({
      userId: "client-a-user",
      disabled: true,
      changedAt: toUtcTimestamp(time.clock.now()),
    });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_SESSION_INVALID" });
  });

  test("role changes revoke old access on the next request and browser actor claims are ignored", async () => {
    const { repository, sessions, time } = createHarness();
    const admin = await loginInternal(sessions, "admin");
    await repository.updateUserAccess({
      userId: "admin-user",
      roles: ["viewer"],
      changedAt: toUtcTimestamp(time.clock.now()),
    });
    await expect(sessions.authorize({
      token: admin.token,
      permission: "user:manage",
      resource: { kind: "user", id: "admin-user" },
      csrfToken: admin.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_SESSION_INVALID" });

    const viewer = await loginInternal(sessions, "admin");
    const forgedInput = {
      token: viewer.token,
      permission: "user:manage",
      resource: { kind: "user", id: "admin-user" },
      csrfToken: viewer.csrfToken,
      actor: {
        id: "admin-user",
        kind: "internal",
        employerId: INTERNAL_EMPLOYER,
        roles: ["administrator"],
        permissions: ["user:manage"],
        projectAssignments: [],
      },
    };
    await expect(
      sessions.authorize(forgedInput as unknown as AuthorizeInput),
    ).rejects.toBeInstanceOf(PolicyViolationError);
  });

  test("removing an explicit-only permission invalidates access and denies after re-authentication", async () => {
    const { repository, sessions, time } = createHarness();
    const initial = await loginInternal(sessions, "explicit-permission");
    const request = {
      token: initial.token,
      permission: "user:manage" as const,
      resource: { kind: "user" as const, id: "admin-user" },
      csrfToken: initial.csrfToken,
    };
    expect(initial.actor.roles).toEqual(["viewer"]);
    expect(initial.actor.permissions).toEqual([
      "task:read",
      "project:read",
      "user:manage",
    ]);
    await expect(sessions.authorize(request)).resolves.toMatchObject({ allowed: true });

    await repository.updateUserAccess({
      userId: "explicit-permission-user",
      permissions: [],
      changedAt: toUtcTimestamp(time.clock.now()),
    });
    await expect(sessions.authorize(request)).rejects.toMatchObject({
      code: "IDENTITYACCESS_SESSION_INVALID",
    });

    const reauthenticated = await loginInternal(sessions, "explicit-permission");
    expect(reauthenticated.actor.permissions).toEqual(["task:read", "project:read"]);
    expect(reauthenticated.actor.permissions).not.toContain("user:manage");
    await expect(sessions.authorize({
      ...request,
      token: reauthenticated.token,
      csrfToken: reauthenticated.csrfToken,
    })).rejects.toBeInstanceOf(PolicyViolationError);
  });
});

describe("M-003 authorization policy", () => {
  test("allows a client only within its employer and assigned project", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
    })).resolves.toMatchObject({
      allowed: true,
      actor: { id: "client-a-user", employerId: CLIENT_A },
      resource: { id: "task-a-1", employerId: CLIENT_A, projectId: PROJECT_A },
    });
  });

  test("denies a cross-client task by known id and ignores caller-supplied scope claims", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    const forgedResource = {
      kind: "task" as const,
      id: "task-b-1",
      employerId: CLIENT_A,
      projectId: PROJECT_A,
      responsibleId: "client-a-user",
    };
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: forgedResource,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });
  });

  test("denies an unassigned project even inside the same employer", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-unassigned" },
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });
  });

  test("does not let client_administrator bypass employer/project scope", async () => {
    const { sessions } = createHarness();
    const session = await sessions.create({
      kind: "client",
      employerId: CLIENT_A,
      login: "client-a-admin",
      password: PASSWORD,
    });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-b-1" },
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-unassigned" },
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });
  });

  test("enforces responsible, executor, initiator and curator record scopes", async () => {
    const { sessions } = createHarness();
    for (const login of ["responsible", "executor", "initiator", "curator"]) {
      const session = await loginInternal(sessions, login);
      await expect(sessions.authorize({
        token: session.token,
        permission: "task:read",
        resource: { kind: "task", id: "task-internal" },
      })).resolves.toMatchObject({ allowed: true });
      await expect(sessions.authorize({
        token: session.token,
        permission: "task:read",
        resource: { kind: "task", id: "task-internal-other" },
      })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });
    }
  });

  test("defaults to deny for unknown permissions and missing resources", async () => {
    const { access, sessions } = createHarness();
    const session = await loginClientA(sessions);
    const decision = access.policyEngine.authorize({
      actor: session.actor,
      permission: "task:delete" as IdentityPermission,
      resource: {
        kind: "task",
        id: "task-a-1",
        employerId: CLIENT_A,
        projectId: PROJECT_A,
      },
    });
    expect(decision).toEqual({ allowed: false, reason: "default-deny" });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "missing-task" },
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });
  });

  test("requires CSRF for mutations but not reads", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    const resource = { kind: "task" as const, id: "task-a-1" };
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource,
    })).resolves.toMatchObject({ allowed: true });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:comment",
      resource,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_CSRF_INVALID" });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:comment",
      resource,
      csrfToken: "wrong-csrf-token",
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_CSRF_INVALID" });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:comment",
      resource,
      csrfToken: session.csrfToken,
    })).resolves.toMatchObject({ allowed: true });
  });

  test("allows task creation only in an assigned client project with CSRF", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:create",
      resource: { kind: "project", id: PROJECT_A },
      csrfToken: session.csrfToken,
    })).resolves.toMatchObject({ allowed: true });
    await expect(sessions.authorize({
      token: session.token,
      permission: "task:create",
      resource: { kind: "project", id: PROJECT_B },
      csrfToken: session.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });
  });

  test("requires internal manager project scope for task creation with an explicit administrator exception", async () => {
    const { access, repository, sessions, time } = createHarness();
    await repository.updateUserAccess({
      userId: "executor-user",
      permissions: ["task:create"],
      changedAt: toUtcTimestamp(time.clock.now()),
    });
    const resource = { kind: "project" as const, id: PROJECT_INTERNAL };

    const manager = await loginInternal(sessions, "manager");
    await expect(sessions.authorize({
      token: manager.token,
      permission: "task:create",
      resource,
      csrfToken: manager.csrfToken,
    })).resolves.toMatchObject({ allowed: true });

    const membershipOnlyManager = await loginInternal(sessions, "manager-member");
    await expect(sessions.authorize({
      token: membershipOnlyManager.token,
      permission: "task:create",
      resource,
      csrfToken: membershipOnlyManager.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });

    const executor = await loginInternal(sessions, "executor");
    expect(executor.actor.permissions).toContain("task:create");
    expect(access.policyEngine.authorize({
      actor: executor.actor,
      permission: "task:create",
      resource: { ...resource, employerId: INTERNAL_EMPLOYER },
    })).toEqual({ allowed: false, reason: "scope" });
    await expect(sessions.authorize({
      token: executor.token,
      permission: "task:create",
      resource,
      csrfToken: executor.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });

    const administrator = await loginInternal(sessions, "admin");
    expect(administrator.actor.projectAssignments).toEqual([]);
    await expect(sessions.authorize({
      token: administrator.token,
      permission: "task:create",
      resource,
      csrfToken: administrator.csrfToken,
    })).resolves.toMatchObject({ allowed: true });

    await expect(sessions.authorize({
      token: manager.token,
      permission: "task:create",
      resource: { kind: "project", id: PROJECT_A },
      csrfToken: manager.csrfToken,
    })).rejects.toMatchObject({ code: "IDENTITYACCESS_POLICY_VIOLATION" });

    expect(access.policyEngine.authorize({
      actor: administrator.actor,
      permission: "task:create",
      resource: { kind: "project", id: PROJECT_B, employerId: CLIENT_B },
    })).toMatchObject({ allowed: false });
  });
});

describe("M-003 API-safe field projection", () => {
  test("redacts payroll, rates, tax IDs, internal comments and secret references for clients", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    const dto = await sessions.projectApiDto({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
      data: {
        title: "Public task",
        payroll: { amount: "100000" },
        hourlyRate: "9000",
        taxId: "7700000000",
        internalComments: "private discussion",
        secretReference: "vault://payroll/key",
        passwordHash: "stored-hash",
        tokenHash: "stored-token-hash",
        nested: {
          note: "public note",
          salary: "100000",
          salaryAmount: "100000",
          billingRate: "12000",
          hourlyRateValue: "12000",
          employeeTaxId: "7700000000",
          taxIdentifier: "7700000000",
          privateComment: "private",
          internalCommentText: "private",
          clientSecret: "client-secret",
        },
        items: [{ rate: "12000", comment: "public" }],
      },
    });
    expect(dto).toEqual({
      title: "Public task",
      nested: { note: "public note" },
      items: [{ comment: "public" }],
    });
    expect(JSON.stringify(dto)).not.toContain("100000");
    expect(JSON.stringify(dto)).not.toContain("7700000000");
    expect(JSON.stringify(dto)).not.toContain("vault://");
  });

  test("redacts Russian and English sensitive keys recursively without hiding public DTO fields", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    const russianSensitive = {
      ИНН: "ru-inn-marker",
      КПП: "ru-kpp-marker",
      ОГРН: "ru-ogrn-marker",
      Паспорт: "ru-passport-marker",
      Адрес: "ru-address-marker",
      Телефон: "ru-phone-marker",
      Почта: "ru-mail-marker",
      Email: "ru-email-marker",
      Оклад: "ru-salary-marker",
      Зарплата: "ru-payroll-marker",
      Ставка: "ru-rate-marker",
      Бонус: "ru-bonus-marker",
      Премия: "ru-premium-marker",
      Премиальные: "ru-premium-plural-marker",
      Премиальная: "ru-premium-feminine-marker",
      Премиальных: "ru-premium-genitive-plural-marker",
      Бонусные: "ru-bonus-adjective-marker",
      ВнутреннийКомментарий: "ru-internal-comment-marker",
      КомментарийВнутренний: "ru-reverse-internal-comment-marker",
      Секрет: "ru-secret-marker",
      Токен: "ru-token-marker",
      Пароль: "ru-password-marker",
    };
    const englishSensitive = {
      passportNumber: "en-passport-marker",
      postalAddress: "en-address-marker",
      mobilePhone: "en-phone-marker",
      eMail: "en-email-marker",
      salaryAmount: "en-salary-marker",
      hourlyRate: "en-rate-marker",
      annualBonus: "en-bonus-marker",
      performancePremium: "en-premium-marker",
      OGRNNumber: "en-ogrn-marker",
      internalComment: "en-internal-comment-marker",
      commentInternal: "en-reverse-internal-comment-marker",
      clientSecret: "en-secret-marker",
      sessionToken: "en-token-marker",
      passwordHash: "en-password-marker",
    };
    const dto = await sessions.projectApiDto({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
      data: {
        Название: "Публичная задача",
        Описание: "Публичное описание",
        Комментарий: "Публичный комментарий",
        Статус: "Открыта",
        Сумма: 1250,
        Количество: 2,
        НомерДоговора: "ДГ-001",
        ...russianSensitive,
        ...englishSensitive,
        nested: {
          Название: "Вложенная запись",
          Комментарий: "Публичный вложенный комментарий",
          ИНН_Организации: "ru-nested-inn-marker",
          Оклад_за_месяц: "ru-nested-salary-marker",
          Внутренний_комментарий: "ru-nested-internal-comment-marker",
          Пароль: "ru-nested-password-marker",
          deeper: {
            Описание: "Публичное вложенное описание",
            Ставка_в_час: "ru-deep-rate-marker",
            ЭлектроннаяПочта: "ru-deep-email-marker",
          },
        },
        items: [
          {
            Название: "Первая публичная запись",
            Телефон: "ru-item-phone-marker",
            Бонус: "ru-item-bonus-marker",
          },
          {
            Название: "Вторая публичная запись",
            КПП: "ru-item-kpp-marker",
            Премия: "ru-item-premium-marker",
          },
        ],
      },
    });
    expect(dto).toEqual({
      Название: "Публичная задача",
      Описание: "Публичное описание",
      Комментарий: "Публичный комментарий",
      Статус: "Открыта",
      Сумма: 1250,
      Количество: 2,
      НомерДоговора: "ДГ-001",
      nested: {
        Название: "Вложенная запись",
        Комментарий: "Публичный вложенный комментарий",
        deeper: { Описание: "Публичное вложенное описание" },
      },
      items: [
        { Название: "Первая публичная запись" },
        { Название: "Вторая публичная запись" },
      ],
    });
    const serialized = JSON.stringify(dto);
    for (const marker of [
      ...Object.values(russianSensitive),
      ...Object.values(englishSensitive),
      "ru-nested-inn-marker",
      "ru-nested-salary-marker",
      "ru-nested-internal-comment-marker",
      "ru-nested-password-marker",
      "ru-deep-rate-marker",
      "ru-deep-email-marker",
      "ru-item-phone-marker",
      "ru-item-bonus-marker",
      "ru-item-kpp-marker",
      "ru-item-premium-marker",
    ]) {
      expect(serialized).not.toContain(marker);
    }
  });

  test("Russian redaction cannot be overridden by Unicode allowlists or prototype-sensitive keys", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    const data = JSON.parse(`{
      "Название": "Public task",
      "ИНН": "allowlist-inn-marker",
      "Оклад": "allowlist-salary-marker",
      "ВнутреннийКомментарий": "allowlist-internal-marker",
      "Пароль": "allowlist-password-marker",
      "__proto__": {
        "Название": "Nested public task",
        "Комментарий": "Public nested comment",
        "ИНН": "prototype-inn-marker",
        "Оклад": "prototype-salary-marker"
      },
      "constructor": {
        "Описание": "Public constructor payload",
        "Пароль": "constructor-password-marker"
      },
      "prototype": {
        "Статус": "Public prototype payload",
        "ВнутреннийКомментарий": "prototype-internal-marker"
      }
    }`) as Record<string, unknown>;
    const dto = await sessions.projectApiDto({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
      fields: [
        "Название",
        "ИНН",
        "Оклад",
        "ВнутреннийКомментарий",
        "Пароль",
        "__proto__",
        "constructor",
        "prototype",
      ],
      data,
    });
    expect(Object.keys(dto).sort()).toEqual([
      "Название",
      "__proto__",
      "constructor",
      "prototype",
    ].sort());
    for (const field of ["ИНН", "Оклад", "ВнутреннийКомментарий", "Пароль"]) {
      expect(Object.hasOwn(dto, field)).toBe(false);
    }
    expect(dto["__proto__"]).toEqual({
      Название: "Nested public task",
      Комментарий: "Public nested comment",
    });
    expect(dto["constructor"]).toEqual({ Описание: "Public constructor payload" });
    expect(dto["prototype"]).toEqual({ Статус: "Public prototype payload" });
    expect(Object.getPrototypeOf(dto)).toBe(Object.prototype);
    expect(Object.hasOwn(Object.prototype, "Название")).toBe(false);
    expect(Object.hasOwn(Object.prototype, "Оклад")).toBe(false);
    const serialized = JSON.stringify(dto);
    for (const marker of [
      "allowlist-inn-marker",
      "allowlist-salary-marker",
      "allowlist-internal-marker",
      "allowlist-password-marker",
      "prototype-inn-marker",
      "prototype-salary-marker",
      "constructor-password-marker",
      "prototype-internal-marker",
    ]) {
      expect(serialized).not.toContain(marker);
    }
  });

  test("an allowlist or hidden UI field cannot override redaction", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    const dto = await sessions.projectApiDto({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
      fields: ["title", "payroll", "secretReference", "uiHidden"],
      data: {
        title: "Public task",
        payroll: "sensitive",
        secretReference: "vault://secret",
        uiHidden: { taxId: "7700000000" },
      },
    });
    expect(dto).toEqual({ title: "Public task" });
  });

  test("privileged internal actors may receive permitted non-secret fields but never credential/token fields", async () => {
    const { sessions } = createHarness();
    const session = await loginInternal(sessions, "admin");
    const dto = await sessions.projectApiDto({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-internal" },
      data: {
        title: "Internal task",
        payroll: "100000",
        rate: "9000",
        taxId: "7700000000",
        internalComments: "internal note",
        Оклад: "150000",
        Ставка: "9500",
        ИНН: "7700000001",
        ОГРН: "1027700132195",
        ВнутреннийКомментарий: "internal Russian note",
        КомментарийВнутренний: "internal Russian reverse note",
        Паспорт: "must-not-leak-passport",
        Email: "must-not-leak-email",
        Пароль: "must-not-leak-password",
        Токен: "must-not-leak-token",
        Секрет: "must-not-leak-secret",
        passwordHash: "must-not-leak",
        sessionToken: "must-not-leak",
        secretRef: "must-not-leak",
      },
    });
    expect(dto).toEqual({
      title: "Internal task",
      payroll: "100000",
      rate: "9000",
      taxId: "7700000000",
      internalComments: "internal note",
      Оклад: "150000",
      Ставка: "9500",
      ИНН: "7700000001",
      ОГРН: "1027700132195",
      ВнутреннийКомментарий: "internal Russian note",
      КомментарийВнутренний: "internal Russian reverse note",
    });
  });

  test("projects prototype-sensitive keys without mutating Object.prototype", async () => {
    const { sessions } = createHarness();
    const session = await loginClientA(sessions);
    const data = JSON.parse('{"title":"safe","__proto__":{"polluted":true}}') as Record<string, unknown>;
    const dto = await sessions.projectApiDto({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
      data,
    });
    expect(Object.hasOwn(dto, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("M-003 secret-free observability", () => {
  test("emits required fixed markers without passwords, tokens, hashes, logins or payload values", async () => {
    const { sessions, logs } = createHarness();
    const session = await loginClientA(sessions);
    await sessions.authorize({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
    });
    await sessions.projectApiDto({
      token: session.token,
      permission: "task:read",
      resource: { kind: "task", id: "task-a-1" },
      data: { title: "payload-marker", taxId: "tax-marker" },
    });
    try {
      await sessions.create({
        kind: "client",
        employerId: CLIENT_A,
        login: "client-a-user",
        password: WRONG_PASSWORD,
      });
    } catch {
      // Expected generic authentication failure.
    }
    const output = logs.join("\n");
    expect(output).toContain(IDENTITY_ACCESS_LOG_MARKERS.verifyCredentials);
    expect(output).toContain(IDENTITY_ACCESS_LOG_MARKERS.authorize);
    for (const secret of [
      PASSWORD,
      WRONG_PASSWORD,
      session.token,
      session.csrfToken,
      sharedPasswordHash,
      sha256(session.token),
      "client-a-user",
      "payload-marker",
      "tax-marker",
    ]) {
      expect(output).not.toContain(secret);
    }
  });
});

describe("M-003 repository boundary", () => {
  test("keeps the repository injected and mutable without any AppContext database field", async () => {
    const repository: IdentityRepository = createInMemoryIdentityRepository({
      users,
      resources,
    });
    const time = mutableClock();
    const access = createIdentityAccess({ repository, clock: time.clock });
    const sessions: SessionService = new IdentitySessionService(access);
    const session = await loginClientA(sessions);
    expect(session.actor.id).toBe("client-a-user");
    expect(repository.findUserByLogin).toBeFunction();
    expect(access.authorize).toBeFunction();
  });
});
