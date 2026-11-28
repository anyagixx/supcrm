// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage counterparties, organizations, contacts and client employees with tenant/ownership scope, optimistic versioning and field-level protection.
// SCOPE: Counterparty hierarchy and soft deletion, counterparty-owned organizations, counterparty-scoped contacts and client employees, transactional bundle creation, async repository ports with an in-memory adapter, redacted read models, canonical-permission validation and typed errors.
// DEPENDS: M-002 Clock/IdGenerator/DatabaseLogger and canonical UTC timestamp primitives; M-003 canonical 13-permission identity vocabulary and redaction model (structurally mirrored, never imported and never extended, to avoid a data->domain package cycle); M-014-owned dictionaries are referenced as opaque identifiers, not redefined.
// POLICY: Actor permission strings are limited to M-003's canonical 13-permission set; any other string fails closed with a typed error. Tax IDs (ИНН/КПП/ОГРН/ОКПО) are visible only to internal actors holding canonical taxId:read. Personal data (passport, phones, mailbox/email, legal/actual/postal addresses and person full names of contacts and client employees) is never disclosed to a client actor and requires no extra permission for internal actors. Directory operations are authorized by canonical M-003 role names, not by invented operation permissions.
// LINKS: docs/modules/M-010.xml; docs/verification/V-M-010.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ClientService -> counterparty create/read/update/soft-delete and atomic counterparty + contacts + client-employee bundles
// ContactService -> counterparty-scoped contact creation and reads with field-level redaction
// ClientEmployeeService -> counterparty-scoped employee creation and reads with contact/user reference validation
// OrganizationService -> counterparty-owned organization creation and reads
// CounterpartyRepository/OrganizationRepository/ContactRepository/ClientEmployeeRepository -> async PostgreSQL-ready persistence ports
// ClientDirectoryTransactionManager -> all-or-nothing unit of work; the in-memory adapter clones and swaps state
// createInMemoryClientDirectoryStore -> deterministic test adapter with commit/rollback snapshots
// projectCounterparty/projectContact/projectClientEmployee/projectOrganization -> narrow explicit sensitive-field projection
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-010 client directory aggregate: hierarchical counterparties, owned organizations, scoped contacts and client employees.
// - Add async repository ports plus an all-or-nothing in-memory transaction adapter with optimistic version checks.
// - Add unique tenant-scoped source codes, deletion marks with attribution, and dependency-listing delete refusal.
// - Add default-deny role-operation checks, tenant/ownership isolation and field redaction for tax IDs, passport, phones, email/mailbox, addresses and person full names.
// - Limit accepted authority vocabulary to M-003's canonical 13 permissions and fail closed with a typed error for unknown or ad-hoc permission strings (for example the removed personalData:read); no module-local permission is invented. The vocabulary is structurally mirrored because @sup/domain already depends on @sup/data and a reverse import would create a package cycle outside this write scope.
// - Gate tax IDs on internal actors holding canonical taxId:read; withhold personal data from every client actor unconditionally and expose it to internal actors without an extra permission.
// - Add fixed log markers without secrets, tax IDs, passport data or contact payloads.
// - Dump evidence: Контрагенты attributes (ИНН, КПП, ОКПО, ЮрАдрес, ФактАдрес, ПочтовыйАдрес, Паспорт, ГенДиректор, Должность, Банк, БИК, РасчетныйСчет, КоррСчет, Комментарий, Покупатель/Поставщик/Дилер), Организации attributes (Префикс, ИНН, КПП, ОГРН, ПолноеНаименование, bank accounts, ГенДиректор, КонтактнаяИнформация), КонтактныеЛица attributes (Фамилия, Имя, Отчество, НомерТелефона, ПочтовыйЯщик, Комментарий), СотрудникиКлиента owner Catalog.Контрагенты and ВнешниеПользователи identity reference.
// - Deliberately deferred dump fields (documented, never invented): Контрагенты ДатаРождения, КемВыдан, МестоРегистрации, Юрлицо, ОплатаПоRFC, МенеджерПоСогласованиюБюджетаRFC, ИННЮрЛица, КППЮрЛица, ФактическийАдресЮрЛица, ЮрАдресЮрЛица, НомерТелефонаЮрЛица, EMailЮрЛица, РодГенДиректор, РодДолжность, Подписант, ОтветственныеМенеджеры; Организации ЗначенияПолей, ДоменноеИмяСервера, НомерТелефонаБезКодов, standard Code; КонтактныеЛица standard Code/Description; СотрудникиКлиента Фото, Заместитель, notification flags/times, ДатаРождения, Добавочный, Оповещения* tabular sections and standard Code.
// END_CHANGE_SUMMARY

// Dump length evidence used for validation: Контрагенты CodeLength=9, DescriptionLength=100;
// Организации DescriptionLength=150, Префикс=2, ИНН/КПП=12, ОГРН=13, БИК=10, счета=20;
// КонтактныеЛица ФИО/телефон/комментарий=250; СотрудникиКлиента ФИО/телефон=20.
// Организации has <Owners/> empty in the dump (a top-level catalog); M-010's brief requires
// counterparty ownership, so counterpartyId is mandatory here and migration must attach
// organizations to their owning counterparty. This deviation is reported to the controller.

import type {
  Clock,
  DatabaseLogger,
  IdGenerator,
  UtcTimestamp,
} from "../foundation/index";
import { SYSTEM_CLOCK, toUtcTimestamp } from "../foundation/index";

export type ClientDirectoryErrorCode =
  | "CLIENTDIRECTORY_INVALID_INPUT"
  | "CLIENTDIRECTORY_POLICY_VIOLATION"
  | "CLIENTDIRECTORY_NOT_FOUND"
  | "CLIENTDIRECTORY_DUPLICATE_SOURCE_CODE"
  | "CLIENTDIRECTORY_VERSION_CONFLICT"
  | "CLIENTDIRECTORY_DEPENDENCY_EXISTS"
  | "CLIENTDIRECTORY_UNKNOWN_REFERENCE"
  | "CLIENTDIRECTORY_TRANSACTION_FAILED";

export type ClientDirectoryDependencyKind =
  | "counterparty"
  | "organization"
  | "contact"
  | "clientEmployee";

export interface ClientDirectoryDependency {
  readonly entity: ClientDirectoryDependencyKind;
  /** Stable identifier only; contact/client-employee names and payloads are never exposed here. */
  readonly id: string;
  readonly label: string;
}

export interface ClientDirectoryErrorOptions {
  readonly field?: string;
  readonly entity?: string;
  readonly reason?: string;
  readonly dependencies?: readonly ClientDirectoryDependency[];
  readonly expectedVersion?: bigint;
  readonly actualVersion?: bigint;
  readonly cause?: unknown;
}

export class ClientDirectoryError extends Error {
  readonly code: ClientDirectoryErrorCode;
  readonly field: string | undefined;
  readonly entity: string | undefined;
  readonly reason: string | undefined;
  readonly dependencies: readonly ClientDirectoryDependency[];
  readonly expectedVersion: bigint | undefined;
  readonly actualVersion: bigint | undefined;
  override readonly cause: unknown;

  constructor(
    code: ClientDirectoryErrorCode,
    message: string,
    options: ClientDirectoryErrorOptions = {},
  ) {
    super(message);
    this.name = "ClientDirectoryError";
    this.code = code;
    this.field = options.field;
    this.entity = options.entity;
    this.reason = options.reason;
    this.dependencies = options.dependencies ?? Object.freeze([]);
    this.expectedVersion = options.expectedVersion;
    this.actualVersion = options.actualVersion;
    this.cause = options.cause;
  }
}

export const CLIENT_DIRECTORY_LOG_MARKERS = Object.freeze({
  validateOwner: "[ClientDirectory][ClientService][BLOCK_VALIDATE_OWNER]",
  redactFields: "[ClientDirectory][ContactService][BLOCK_REDACT_FIELDS]",
  commit: "[ClientDirectory][ClientDirectoryUnitOfWork][BLOCK_COMMIT]",
  rollback: "[ClientDirectory][ClientDirectoryUnitOfWork][BLOCK_ROLLBACK]",
  createCounterparty: "[ClientDirectory][ClientService][BLOCK_CREATE_COUNTERPARTY]",
  createBundle: "[ClientDirectory][ClientService][BLOCK_CREATE_BUNDLE]",
  updateCounterparty: "[ClientDirectory][ClientService][BLOCK_UPDATE_COUNTERPARTY]",
  deleteCounterparty: "[ClientDirectory][ClientService][BLOCK_DELETE_COUNTERPARTY]",
  createContact: "[ClientDirectory][ContactService][BLOCK_CREATE_CONTACT]",
  createClientEmployee:
    "[ClientDirectory][ClientEmployeeService][BLOCK_CREATE_CLIENT_EMPLOYEE]",
  createOrganization:
    "[ClientDirectory][OrganizationService][BLOCK_CREATE_ORGANIZATION]",
});

/**
 * Canonical M-003 identity permission vocabulary, structurally mirrored here
 * because @sup/domain already depends on @sup/data (a reverse import would
 * create a package cycle). This module accepts no other permission string:
 * unknown or ad-hoc values (for example the removed personalData:read) fail
 * closed with CLIENTDIRECTORY_POLICY_VIOLATION.
 */
export const CLIENT_DIRECTORY_PERMISSIONS = Object.freeze([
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

export type ClientDirectoryPermission =
  (typeof CLIENT_DIRECTORY_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(CLIENT_DIRECTORY_PERMISSIONS);

/**
 * Canonical role grants mirror M-003 exactly so a role cannot acquire authority
 * that M-003 does not grant (notably manager has no taxId:read). Only taxId:read
 * is consulted for readable fields; the other canonical permissions stay
 * mirrored for parity and future use.
 */
const ROLE_PERMISSIONS: Readonly<
  Record<string, readonly ClientDirectoryPermission[]>
> = Object.freeze({
  administrator: CLIENT_DIRECTORY_PERMISSIONS,
  manager: Object.freeze([
    "task:read",
    "task:create",
    "task:update",
    "task:comment",
    "task:assign",
    "project:read",
    "project:update",
    "rate:read",
    "internalComment:read",
  ] as const),
  responsible: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
  ] as const),
  executor: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
  ] as const),
  initiator: Object.freeze(["task:read", "task:comment"] as const),
  curator: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
    "internalComment:read",
  ] as const),
  auditor: Object.freeze([
    "task:read",
    "project:read",
    "payroll:read",
    "rate:read",
    "taxId:read",
    "internalComment:read",
  ] as const),
  viewer: Object.freeze(["task:read", "project:read"] as const),
  client_administrator: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_manager: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_member: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_viewer: Object.freeze(["task:read", "project:read"] as const),
});

/**
 * Directory operations are authorized by canonical M-003 role names, never by
 * invented operation-permission strings. An absent role grants nothing
 * (default deny); client roles may only read, and counterparty ownership is
 * still enforced for every record.
 */
export type ClientDirectoryOperation = "read" | "create" | "update" | "delete";

const ALL_OPERATIONS: readonly ClientDirectoryOperation[] = Object.freeze([
  "read",
  "create",
  "update",
  "delete",
]);
const READ_ONLY: readonly ClientDirectoryOperation[] = Object.freeze(["read"]);

const ROLE_OPERATIONS: Readonly<
  Record<string, readonly ClientDirectoryOperation[]>
> = Object.freeze({
  administrator: ALL_OPERATIONS,
  manager: ALL_OPERATIONS,
  auditor: READ_ONLY,
  viewer: READ_ONLY,
  client_administrator: READ_ONLY,
  client_manager: READ_ONLY,
  client_member: READ_ONLY,
  client_viewer: READ_ONLY,
});

export interface ClientDirectoryActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their own counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

export interface Counterparty {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly sourceCode: string;
  readonly sourceNumber: string | null;
  readonly sourceUuid: string | null;
  readonly parentId: string | null;
  readonly ownerId: string;
  readonly name: string;
  readonly fullName: string | null;
  readonly isFolder: boolean;
  readonly inn: string | null;
  readonly kpp: string | null;
  readonly ogrn: string | null;
  readonly okpo: string | null;
  readonly legalAddress: string | null;
  readonly actualAddress: string | null;
  readonly postalAddress: string | null;
  readonly passport: string | null;
  readonly generalDirector: string | null;
  readonly positionRef: string | null;
  readonly bankName: string | null;
  readonly bik: string | null;
  readonly settlementAccount: string | null;
  readonly correspondentAccount: string | null;
  readonly comment: string | null;
  readonly isBuyer: boolean;
  readonly isSupplier: boolean;
  readonly isDealer: boolean;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface OrganizationContactInformation {
  readonly type: string | null;
  readonly kind: string | null;
  readonly presentation: string | null;
  readonly country: string | null;
  readonly region: string | null;
  readonly city: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

export interface Organization {
  readonly id: string;
  readonly tenantId: string;
  readonly counterpartyId: string;
  readonly version: bigint;
  readonly sourceCode: string | null;
  readonly sourceNumber: string | null;
  readonly sourceUuid: string | null;
  readonly prefix: string | null;
  readonly name: string;
  readonly fullName: string | null;
  readonly inn: string | null;
  readonly kpp: string | null;
  readonly ogrn: string | null;
  readonly generalDirector: string | null;
  readonly positionRef: string | null;
  readonly bankName: string | null;
  readonly bik: string | null;
  readonly settlementAccount: string | null;
  readonly correspondentAccount: string | null;
  readonly contactInformation: readonly OrganizationContactInformation[];
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface Contact {
  readonly id: string;
  readonly tenantId: string;
  readonly counterpartyId: string;
  readonly version: bigint;
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly phone: string | null;
  readonly mailboxRef: string | null;
  readonly comment: string | null;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface ClientEmployee {
  readonly id: string;
  readonly tenantId: string;
  readonly counterpartyId: string;
  readonly version: bigint;
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly phone: string | null;
  readonly mobilePhone: string | null;
  readonly mailboxRef: string | null;
  readonly positionRef: string | null;
  readonly contactId: string | null;
  readonly userId: string | null;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export type CounterpartySensitiveField =
  | "inn"
  | "kpp"
  | "ogrn"
  | "okpo"
  | "passport"
  | "legalAddress"
  | "actualAddress"
  | "postalAddress";

export interface CounterpartyView extends Omit<Counterparty, CounterpartySensitiveField> {
  readonly inn?: string | null;
  readonly kpp?: string | null;
  readonly ogrn?: string | null;
  readonly okpo?: string | null;
  readonly passport?: string | null;
  readonly legalAddress?: string | null;
  readonly actualAddress?: string | null;
  readonly postalAddress?: string | null;
  readonly redactedFields: readonly string[];
}

export interface ContactView
  extends Omit<
    Contact,
    "lastName" | "firstName" | "middleName" | "phone" | "mailboxRef"
  > {
  readonly lastName?: string;
  readonly firstName?: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mailboxRef?: string | null;
  readonly redactedFields: readonly string[];
}

export interface ClientEmployeeView
  extends Omit<
    ClientEmployee,
    | "lastName"
    | "firstName"
    | "middleName"
    | "phone"
    | "mobilePhone"
    | "mailboxRef"
  > {
  readonly lastName?: string;
  readonly firstName?: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mobilePhone?: string | null;
  readonly mailboxRef?: string | null;
  readonly redactedFields: readonly string[];
}

export interface OrganizationContactInformationView {
  readonly type: string | null;
  readonly kind: string | null;
  readonly presentation: string | null;
  readonly country: string | null;
  readonly region: string | null;
  readonly city: string | null;
  readonly email?: string | null;
  readonly phone?: string | null;
}

export interface OrganizationView
  extends Omit<
    Organization,
    "inn" | "kpp" | "ogrn" | "contactInformation"
  > {
  readonly inn?: string | null;
  readonly kpp?: string | null;
  readonly ogrn?: string | null;
  readonly contactInformation: readonly OrganizationContactInformationView[];
  readonly redactedFields: readonly string[];
}

export interface CounterpartyBundleView {
  readonly counterparty: CounterpartyView;
  readonly contacts: readonly ContactView[];
  readonly clientEmployees: readonly ClientEmployeeView[];
}

export interface CreateCounterpartyInput {
  readonly sourceCode: string;
  readonly sourceNumber?: string | null;
  readonly sourceUuid?: string | null;
  readonly parentId?: string | null;
  readonly ownerId?: string | null;
  readonly name: string;
  readonly fullName?: string | null;
  readonly isFolder?: boolean;
  readonly inn?: string | null;
  readonly kpp?: string | null;
  readonly ogrn?: string | null;
  readonly okpo?: string | null;
  readonly legalAddress?: string | null;
  readonly actualAddress?: string | null;
  readonly postalAddress?: string | null;
  readonly passport?: string | null;
  readonly generalDirector?: string | null;
  readonly positionRef?: string | null;
  readonly bankName?: string | null;
  readonly bik?: string | null;
  readonly settlementAccount?: string | null;
  readonly correspondentAccount?: string | null;
  readonly comment?: string | null;
  readonly isBuyer?: boolean;
  readonly isSupplier?: boolean;
  readonly isDealer?: boolean;
}

export interface CounterpartyPatch {
  readonly sourceCode?: string;
  readonly sourceNumber?: string | null;
  readonly sourceUuid?: string | null;
  readonly parentId?: string | null;
  readonly ownerId?: string;
  readonly name?: string;
  readonly fullName?: string | null;
  readonly isFolder?: boolean;
  readonly inn?: string | null;
  readonly kpp?: string | null;
  readonly ogrn?: string | null;
  readonly okpo?: string | null;
  readonly legalAddress?: string | null;
  readonly actualAddress?: string | null;
  readonly postalAddress?: string | null;
  readonly passport?: string | null;
  readonly generalDirector?: string | null;
  readonly positionRef?: string | null;
  readonly bankName?: string | null;
  readonly bik?: string | null;
  readonly settlementAccount?: string | null;
  readonly correspondentAccount?: string | null;
  readonly comment?: string | null;
  readonly isBuyer?: boolean;
  readonly isSupplier?: boolean;
  readonly isDealer?: boolean;
}

export interface CreateContactInput {
  readonly counterpartyId: string;
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mailboxRef?: string | null;
  readonly comment?: string | null;
}

export interface CreateClientEmployeeInput {
  readonly counterpartyId: string;
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mobilePhone?: string | null;
  readonly mailboxRef?: string | null;
  readonly positionRef?: string | null;
  readonly contactId?: string | null;
  readonly userId?: string | null;
}

export interface OrganizationContactInformationInput {
  readonly type?: string | null;
  readonly kind?: string | null;
  readonly presentation?: string | null;
  readonly country?: string | null;
  readonly region?: string | null;
  readonly city?: string | null;
  readonly email?: string | null;
  readonly phone?: string | null;
}

export interface CreateOrganizationInput {
  readonly counterpartyId: string;
  readonly name: string;
  readonly fullName?: string | null;
  readonly prefix?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceNumber?: string | null;
  readonly sourceUuid?: string | null;
  readonly inn?: string | null;
  readonly kpp?: string | null;
  readonly ogrn?: string | null;
  readonly generalDirector?: string | null;
  readonly positionRef?: string | null;
  readonly bankName?: string | null;
  readonly bik?: string | null;
  readonly settlementAccount?: string | null;
  readonly correspondentAccount?: string | null;
  readonly contactInformation?: readonly OrganizationContactInformationInput[];
}

export interface BundleClientEmployeeInput {
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mobilePhone?: string | null;
  readonly mailboxRef?: string | null;
  readonly positionRef?: string | null;
  readonly contactIndex?: number;
  readonly userId?: string | null;
}

export interface CreateCounterpartyBundleInput {
  readonly counterparty: CreateCounterpartyInput;
  readonly contacts?: readonly CreateContactInputForBundle[];
  readonly clientEmployees?: readonly BundleClientEmployeeInput[];
}

export interface CreateContactInputForBundle {
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mailboxRef?: string | null;
  readonly comment?: string | null;
}

export interface UpdateCounterpartyInput {
  readonly id: string;
  readonly expectedVersion: bigint;
  readonly patch: CounterpartyPatch;
}

export interface DeleteCounterpartyInput {
  readonly id: string;
  readonly expectedVersion: bigint;
}

export interface ListCounterpartiesOptions {
  readonly includeDeleted?: boolean;
  readonly parentId?: string | null;
}

export interface CounterpartyRepository {
  readonly findById: (id: string) => Promise<Counterparty | null>;
  readonly findBySourceCode: (
    tenantId: string,
    sourceCode: string,
  ) => Promise<Counterparty | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Counterparty[]>;
  readonly listByParent: (
    tenantId: string,
    parentId: string,
  ) => Promise<readonly Counterparty[]>;
  readonly insert: (record: Counterparty) => Promise<void>;
  readonly save: (
    record: Counterparty,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface OrganizationRepository {
  readonly findById: (id: string) => Promise<Organization | null>;
  readonly findBySourceCode: (
    tenantId: string,
    sourceCode: string,
  ) => Promise<Organization | null>;
  readonly listByCounterparty: (
    counterpartyId: string,
  ) => Promise<readonly Organization[]>;
  readonly insert: (record: Organization) => Promise<void>;
  readonly save: (record: Organization, expectedVersion: bigint) => Promise<void>;
}

export interface ContactRepository {
  readonly findById: (id: string) => Promise<Contact | null>;
  readonly listByCounterparty: (
    counterpartyId: string,
  ) => Promise<readonly Contact[]>;
  readonly insert: (record: Contact) => Promise<void>;
  readonly save: (record: Contact, expectedVersion: bigint) => Promise<void>;
}

export interface ClientEmployeeRepository {
  readonly findById: (id: string) => Promise<ClientEmployee | null>;
  readonly listByCounterparty: (
    counterpartyId: string,
  ) => Promise<readonly ClientEmployee[]>;
  readonly insert: (record: ClientEmployee) => Promise<void>;
  readonly save: (
    record: ClientEmployee,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface ClientDirectoryRepositories {
  readonly counterparties: CounterpartyRepository;
  readonly organizations: OrganizationRepository;
  readonly contacts: ContactRepository;
  readonly clientEmployees: ClientEmployeeRepository;
}

export interface ClientDirectoryTransaction extends ClientDirectoryRepositories {
  readonly id: string;
}

/**
 * PostgreSQL-ready unit-of-work port. An adapter owns BEGIN/COMMIT/ROLLBACK and
 * exposes only transaction-bound repositories; services never hold a pool.
 */
export interface ClientDirectoryTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: ClientDirectoryTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

export interface ExternalUserReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly counterpartyId: string;
    readonly userId: string;
  }) => Promise<boolean>;
}

export function createInMemoryExternalUserReferencePort(
  userIds: readonly string[],
): ExternalUserReferencePort {
  if (!Array.isArray(userIds)) {
    failInvalid("userIds", "must be an array of external user ids.");
  }
  const known = new Set<string>();
  for (const userId of userIds) {
    if (typeof userId !== "string" || userId.length === 0) {
      failInvalid("userIds", "must contain non-empty strings.");
    }
    known.add(userId);
  }
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly counterpartyId: string;
      readonly userId: string;
    }): Promise<boolean> => known.has(input.userId),
  });
}

export interface ClientService {
  readonly createCounterparty: (
    actor: ClientDirectoryActor,
    input: CreateCounterpartyInput,
  ) => Promise<CounterpartyView>;
  readonly createCounterpartyBundle: (
    actor: ClientDirectoryActor,
    input: CreateCounterpartyBundleInput,
  ) => Promise<CounterpartyBundleView>;
  readonly getCounterparty: (
    actor: ClientDirectoryActor,
    counterpartyId: string,
  ) => Promise<CounterpartyView>;
  readonly listCounterparties: (
    actor: ClientDirectoryActor,
    options?: ListCounterpartiesOptions,
  ) => Promise<readonly CounterpartyView[]>;
  readonly updateCounterparty: (
    actor: ClientDirectoryActor,
    input: UpdateCounterpartyInput,
  ) => Promise<CounterpartyView>;
  readonly deleteCounterparty: (
    actor: ClientDirectoryActor,
    input: DeleteCounterpartyInput,
  ) => Promise<CounterpartyView>;
}

export interface ContactService {
  readonly createContact: (
    actor: ClientDirectoryActor,
    input: CreateContactInput,
  ) => Promise<ContactView>;
  readonly getContact: (
    actor: ClientDirectoryActor,
    contactId: string,
  ) => Promise<ContactView>;
  readonly listContacts: (
    actor: ClientDirectoryActor,
    counterpartyId: string,
  ) => Promise<readonly ContactView[]>;
}

export interface ClientEmployeeService {
  readonly createClientEmployee: (
    actor: ClientDirectoryActor,
    input: CreateClientEmployeeInput,
  ) => Promise<ClientEmployeeView>;
  readonly getClientEmployee: (
    actor: ClientDirectoryActor,
    clientEmployeeId: string,
  ) => Promise<ClientEmployeeView>;
  readonly listClientEmployees: (
    actor: ClientDirectoryActor,
    counterpartyId: string,
  ) => Promise<readonly ClientEmployeeView[]>;
}

export interface OrganizationService {
  readonly createOrganization: (
    actor: ClientDirectoryActor,
    input: CreateOrganizationInput,
  ) => Promise<OrganizationView>;
  readonly getOrganization: (
    actor: ClientDirectoryActor,
    organizationId: string,
  ) => Promise<OrganizationView>;
  readonly listOrganizations: (
    actor: ClientDirectoryActor,
    counterpartyId: string,
  ) => Promise<readonly OrganizationView[]>;
}

export interface ClientDirectory {
  readonly clients: ClientService;
  readonly contacts: ContactService;
  readonly clientEmployees: ClientEmployeeService;
  readonly organizations: OrganizationService;
}

export interface CreateClientDirectoryOptions {
  readonly transactions: ClientDirectoryTransactionManager;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly externalUsers?: ExternalUserReferencePort;
}

export interface InMemoryClientDirectoryStoreOptions {
  readonly logger?: DatabaseLogger;
}

export interface ClientDirectorySnapshot {
  readonly counterparties: readonly Counterparty[];
  readonly organizations: readonly Organization[];
  readonly contacts: readonly Contact[];
  readonly clientEmployees: readonly ClientEmployee[];
}

interface ClientDirectoryState {
  counterparties: Map<string, Counterparty>;
  organizations: Map<string, Organization>;
  contacts: Map<string, Contact>;
  clientEmployees: Map<string, ClientEmployee>;
}

function emptyState(): ClientDirectoryState {
  return {
    counterparties: new Map(),
    organizations: new Map(),
    contacts: new Map(),
    clientEmployees: new Map(),
  };
}

function cloneState(state: ClientDirectoryState): ClientDirectoryState {
  return {
    counterparties: new Map(state.counterparties),
    organizations: new Map(state.organizations),
    contacts: new Map(state.contacts),
    clientEmployees: new Map(state.clientEmployees),
  };
}

function failInvalid(field: string, requirement: string): never {
  throw new ClientDirectoryError(
    "CLIENTDIRECTORY_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field: string,
  reason: string,
): never {
  throw new ClientDirectoryError(
    "CLIENTDIRECTORY_POLICY_VIOLATION",
    message,
    { field, reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new ClientDirectoryError(
    "CLIENTDIRECTORY_NOT_FOUND",
    `The ${entity} does not exist.`,
    { field, entity },
  );
}

function failDuplicateSourceCode(entity: string): never {
  throw new ClientDirectoryError(
    "CLIENTDIRECTORY_DUPLICATE_SOURCE_CODE",
    "The source code already exists for this tenant.",
    { field: "sourceCode", entity },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new ClientDirectoryError(
    "CLIENTDIRECTORY_UNKNOWN_REFERENCE",
    `${field} does not reference a known active ${entity}.`,
    { field, entity },
  );
}

function failVersionConflict(
  entity: string,
  expectedVersion: bigint,
  actualVersion: bigint,
): never {
  throw new ClientDirectoryError(
    "CLIENTDIRECTORY_VERSION_CONFLICT",
    "The record changed before the expected version.",
    { field: "expectedVersion", entity, expectedVersion, actualVersion },
  );
}

function requirementRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    failInvalid(field, "must not be empty.");
  }
  if (trimmed.length > maxLength) {
    failInvalid(field, `must be no longer than ${maxLength} characters.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    failInvalid(field, "must not contain control characters.");
  }
  return trimmed;
}

function optionalString(
  record: Record<string, unknown>,
  field: string,
  maxLength: number,
): string | null {
  const value = record[field];
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoundedString(value, field, maxLength);
}

function requiredString(
  record: Record<string, unknown>,
  field: string,
  maxLength: number,
): string {
  const value = optionalString(record, field, maxLength);
  if (value === null) {
    failInvalid(field, "is required.");
  }
  return value;
}

function optionalRef(
  record: Record<string, unknown>,
  field: string,
): string | null {
  return optionalString(record, field, 256);
}

function requiredRef(
  record: Record<string, unknown>,
  field: string,
): string {
  const value = optionalRef(record, field);
  if (value === null) {
    failInvalid(field, "is required.");
  }
  return value;
}

function optionalBoolean(
  record: Record<string, unknown>,
  field: string,
  fallback: boolean,
): boolean {
  const value = record[field];
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireExpectedVersion(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 0n) {
    failInvalid("expectedVersion", "must be a non-negative bigint.");
  }
  return value;
}

function optionalUuid(
  record: Record<string, unknown>,
  field: string,
): string | null {
  const value = optionalString(record, field, 64);
  if (value === null) {
    return null;
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    failInvalid(field, "must be a canonical UUID when provided.");
  }
  return value;
}

function hasOwn(record: object, key: string): boolean {
  return Object.hasOwn(record, key);
}

function logSafely(
  logger: DatabaseLogger,
  level: "info" | "warn" | "error",
  message: string,
): void {
  try {
    logger[level]?.(message);
  } catch {
    // Logging must never change transaction state.
  }
}

function requireActor(value: unknown): ClientDirectoryActor {
  const record = requirementRecord(value, "actor");
  const id = requireBoundedString(record.id, "actor.id", 256);
  const employerId = requireBoundedString(
    record.employerId,
    "actor.employerId",
    256,
  );
  const kind = record.kind;
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  if (!Array.isArray(record.roles)) {
    failInvalid("actor.roles", "must be an array.");
  }
  if (!Array.isArray(record.permissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const roles: string[] = [];
  for (const role of record.roles) {
    roles.push(requireBoundedString(role, "actor.roles", 64));
  }
  const permissions: string[] = [];
  for (const permission of record.permissions) {
    const validated = requireBoundedString(
      permission,
      "actor.permissions",
      64,
    );
    if (!PERMISSION_SET.has(validated)) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission",
      );
    }
    permissions.push(validated);
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
  });
}

function actorHasPermission(
  actor: ClientDirectoryActor,
  permission: ClientDirectoryPermission,
): boolean {
  if (!PERMISSION_SET.has(permission)) {
    return false;
  }
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function actorHasOperation(
  actor: ClientDirectoryActor,
  operation: ClientDirectoryOperation,
): boolean {
  return actor.roles.some(
    (role) => ROLE_OPERATIONS[role]?.includes(operation) === true,
  );
}

function assertOperation(
  actor: ClientDirectoryActor,
  operation: ClientDirectoryOperation,
): void {
  if (!actorHasOperation(actor, operation)) {
    failPolicy(
      "The actor is not permitted to perform this operation.",
      "actor.roles",
      "permission",
    );
  }
}

function requireInternalActor(actor: ClientDirectoryActor): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client users cannot mutate client-directory master data.",
      "actor.kind",
      "permission",
    );
  }
}

/** Tax IDs are permission-controlled: only internal actors holding canonical taxId:read. */
function canReadTaxIds(actor: ClientDirectoryActor): boolean {
  return actor.kind === "internal" && actorHasPermission(actor, "taxId:read");
}

/**
 * Personal data never depends on an invented permission and is never granted to
 * a client actor. Internal actors see it unconditionally; tenant and ownership
 * checks still scope the record first.
 */
function canReadPersonalData(actor: ClientDirectoryActor): boolean {
  return actor.kind === "internal";
}

// START_CONTRACT: assertCounterpartyAccess
// INPUTS: A validated actor, a repository-loaded counterparty, one directory operation and the safe logger.
// OUTPUTS: Returns only after default-deny role-operation, tenant and client-ownership checks pass; logs a fixed marker.
// ERRORS: CLIENTDIRECTORY_POLICY_VIOLATION with permission, tenant or ownership reason.
// END_CONTRACT: assertCounterpartyAccess
// START_BLOCK_VALIDATE_OWNER
function assertCounterpartyAccess(
  actor: ClientDirectoryActor,
  counterparty: Counterparty,
  operation: ClientDirectoryOperation,
  logger: DatabaseLogger,
  logMarker: boolean,
): void {
  if (logMarker) {
    logSafely(
      logger,
      "info",
      `${CLIENT_DIRECTORY_LOG_MARKERS.validateOwner} Counterparty access evaluated.`,
    );
  }
  if (!actorHasOperation(actor, operation)) {
    failPolicy(
      "The actor is not permitted to access this counterparty.",
      "actor.roles",
      "permission",
    );
  }
  if (actor.kind === "internal") {
    if (actor.employerId !== counterparty.tenantId) {
      failPolicy(
        "The counterparty belongs to a different tenant.",
        "counterparty.tenantId",
        "tenant",
      );
    }
    return;
  }
  if (actor.employerId !== counterparty.id) {
    failPolicy(
      "Client users may only access their own counterparty.",
      "counterparty.id",
      "ownership",
    );
  }
}
// END_BLOCK_VALIDATE_OWNER

function assertOwnedRecordAccess(
  actor: ClientDirectoryActor,
  record: { readonly tenantId: string; readonly counterpartyId: string },
  operation: ClientDirectoryOperation,
): void {
  if (!actorHasOperation(actor, operation)) {
    failPolicy(
      "The actor is not permitted to access this record.",
      "actor.roles",
      "permission",
    );
  }
  if (actor.kind === "internal") {
    if (actor.employerId !== record.tenantId) {
      failPolicy(
        "The record belongs to a different tenant.",
        "tenantId",
        "tenant",
      );
    }
    return;
  }
  if (actor.employerId !== record.counterpartyId) {
    failPolicy(
      "Client users may only access records of their own counterparty.",
      "counterpartyId",
      "ownership",
    );
  }
}

function resolveClock(clock: Clock | undefined): Clock {
  if (clock === undefined) {
    return SYSTEM_CLOCK;
  }
  if (clock === null || typeof clock !== "object" || typeof clock.now !== "function") {
    failInvalid("clock", "must provide a now() function.");
  }
  return Object.freeze({ now: clock.now.bind(clock) });
}

function resolveLogger(logger: DatabaseLogger | undefined): DatabaseLogger {
  if (logger === undefined) {
    return Object.freeze({ info: () => undefined });
  }
  if (logger === null || typeof logger !== "object" || typeof logger.info !== "function") {
    failInvalid("logger", "must provide an info() function.");
  }
  return logger;
}

function defaultIdGenerator(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi === undefined || typeof cryptoApi.randomUUID !== "function") {
    throw new ClientDirectoryError(
      "CLIENTDIRECTORY_INVALID_INPUT",
      "A secure UUID generator is required.",
      { field: "idGenerator" },
    );
  }
  return cryptoApi.randomUUID();
}

function resolveIdGenerator(idGenerator: IdGenerator | undefined): IdGenerator {
  if (idGenerator === undefined) {
    return defaultIdGenerator;
  }
  if (typeof idGenerator !== "function") {
    failInvalid("idGenerator", "must be a function.");
  }
  return idGenerator;
}

function resolveExternalUsers(
  externalUsers: ExternalUserReferencePort | undefined,
): ExternalUserReferencePort {
  if (externalUsers === undefined) {
    return Object.freeze({
      exists: async (): Promise<boolean> => false,
    });
  }
  if (
    externalUsers === null ||
    typeof externalUsers !== "object" ||
    typeof externalUsers.exists !== "function"
  ) {
    failInvalid("externalUsers", "must provide an exists() function.");
  }
  return externalUsers;
}

function currentTimestamp(clock: Clock): UtcTimestamp {
  try {
    return toUtcTimestamp(clock.now());
  } catch {
    throw new ClientDirectoryError(
      "CLIENTDIRECTORY_INVALID_INPUT",
      "The injected clock returned an invalid timestamp.",
      { field: "clock" },
    );
  }
}

function nextId(idGenerator: IdGenerator): string {
  let generated: unknown;
  try {
    generated = idGenerator();
  } catch {
    throw new ClientDirectoryError(
      "CLIENTDIRECTORY_INVALID_INPUT",
      "The injected id generator failed.",
      { field: "idGenerator" },
    );
  }
  return requireBoundedString(generated, "id", 256);
}

function requireId(value: unknown, field: string): string {
  return requireBoundedString(value, field, 256);
}

function normalizeCounterpartyCreate(input: unknown): {
  sourceCode: string;
  sourceNumber: string | null;
  sourceUuid: string | null;
  parentId: string | null;
  ownerId: string | null;
  name: string;
  fullName: string | null;
  isFolder: boolean;
  inn: string | null;
  kpp: string | null;
  ogrn: string | null;
  okpo: string | null;
  legalAddress: string | null;
  actualAddress: string | null;
  postalAddress: string | null;
  passport: string | null;
  generalDirector: string | null;
  positionRef: string | null;
  bankName: string | null;
  bik: string | null;
  settlementAccount: string | null;
  correspondentAccount: string | null;
  comment: string | null;
  isBuyer: boolean;
  isSupplier: boolean;
  isDealer: boolean;
} {
  const record = requirementRecord(input, "counterparty");
  return {
    sourceCode: requiredString(record, "sourceCode", 9),
    sourceNumber: optionalString(record, "sourceNumber", 64),
    sourceUuid: optionalUuid(record, "sourceUuid"),
    parentId: optionalRef(record, "parentId"),
    ownerId: optionalRef(record, "ownerId"),
    name: requiredString(record, "name", 100),
    fullName: optionalString(record, "fullName", 250),
    isFolder: optionalBoolean(record, "isFolder", false),
    inn: optionalString(record, "inn", 12),
    kpp: optionalString(record, "kpp", 12),
    ogrn: optionalString(record, "ogrn", 13),
    okpo: optionalString(record, "okpo", 10),
    legalAddress: optionalString(record, "legalAddress", 250),
    actualAddress: optionalString(record, "actualAddress", 250),
    postalAddress: optionalString(record, "postalAddress", 250),
    passport: optionalString(record, "passport", 250),
    generalDirector: optionalString(record, "generalDirector", 250),
    positionRef: optionalRef(record, "positionRef"),
    bankName: optionalString(record, "bankName", 250),
    bik: optionalString(record, "bik", 10),
    settlementAccount: optionalString(record, "settlementAccount", 20),
    correspondentAccount: optionalString(record, "correspondentAccount", 20),
    comment: optionalString(record, "comment", 250),
    isBuyer: optionalBoolean(record, "isBuyer", false),
    isSupplier: optionalBoolean(record, "isSupplier", false),
    isDealer: optionalBoolean(record, "isDealer", false),
  };
}

function buildCounterparty(
  actor: ClientDirectoryActor,
  input: ReturnType<typeof normalizeCounterpartyCreate>,
  id: string,
  now: UtcTimestamp,
): Counterparty {
  return Object.freeze({
    id,
    tenantId: actor.employerId,
    version: 1n,
    sourceCode: input.sourceCode,
    sourceNumber: input.sourceNumber,
    sourceUuid: input.sourceUuid,
    parentId: input.parentId,
    ownerId: input.ownerId ?? actor.id,
    name: input.name,
    fullName: input.fullName,
    isFolder: input.isFolder,
    inn: input.inn,
    kpp: input.kpp,
    ogrn: input.ogrn,
    okpo: input.okpo,
    legalAddress: input.legalAddress,
    actualAddress: input.actualAddress,
    postalAddress: input.postalAddress,
    passport: input.passport,
    generalDirector: input.generalDirector,
    positionRef: input.positionRef,
    bankName: input.bankName,
    bik: input.bik,
    settlementAccount: input.settlementAccount,
    correspondentAccount: input.correspondentAccount,
    comment: input.comment,
    isBuyer: input.isBuyer,
    isSupplier: input.isSupplier,
    isDealer: input.isDealer,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: now,
    updatedAt: now,
  });
}

interface ContactFields {
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly phone: string | null;
  readonly mailboxRef: string | null;
  readonly comment: string | null;
}

function normalizeContactFields(input: unknown): ContactFields {
  const record = requirementRecord(input, "contact");
  return {
    lastName: requiredString(record, "lastName", 250),
    firstName: requiredString(record, "firstName", 250),
    middleName: optionalString(record, "middleName", 250),
    phone: optionalString(record, "phone", 250),
    mailboxRef: optionalRef(record, "mailboxRef"),
    comment: optionalString(record, "comment", 250),
  };
}

function normalizeContactCreate(input: unknown): ContactFields & {
  readonly counterpartyId: string;
} {
  const record = requirementRecord(input, "contact");
  return {
    counterpartyId: requiredRef(record, "counterpartyId"),
    ...normalizeContactFields(record),
  };
}

function buildContact(
  counterparty: Counterparty,
  input: ContactFields,
  id: string,
  now: UtcTimestamp,
): Contact {
  return Object.freeze({
    id,
    tenantId: counterparty.tenantId,
    counterpartyId: counterparty.id,
    version: 1n,
    lastName: input.lastName,
    firstName: input.firstName,
    middleName: input.middleName,
    phone: input.phone,
    mailboxRef: input.mailboxRef,
    comment: input.comment,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: now,
    updatedAt: now,
  });
}

interface EmployeeFields {
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly phone: string | null;
  readonly mobilePhone: string | null;
  readonly mailboxRef: string | null;
  readonly positionRef: string | null;
  readonly userId: string | null;
}

function normalizeEmployeeFields(input: unknown): EmployeeFields {
  const record = requirementRecord(input, "clientEmployee");
  return {
    lastName: requiredString(record, "lastName", 20),
    firstName: requiredString(record, "firstName", 20),
    middleName: optionalString(record, "middleName", 20),
    phone: optionalString(record, "phone", 20),
    mobilePhone: optionalString(record, "mobilePhone", 20),
    mailboxRef: optionalRef(record, "mailboxRef"),
    positionRef: optionalRef(record, "positionRef"),
    userId: optionalRef(record, "userId"),
  };
}

function buildClientEmployee(
  counterparty: Counterparty,
  input: EmployeeFields,
  contactId: string | null,
  id: string,
  now: UtcTimestamp,
): ClientEmployee {
  return Object.freeze({
    id,
    tenantId: counterparty.tenantId,
    counterpartyId: counterparty.id,
    version: 1n,
    lastName: input.lastName,
    firstName: input.firstName,
    middleName: input.middleName,
    phone: input.phone,
    mobilePhone: input.mobilePhone,
    mailboxRef: input.mailboxRef,
    positionRef: input.positionRef,
    contactId,
    userId: input.userId,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: now,
    updatedAt: now,
  });
}

interface OrganizationFields {
  readonly name: string;
  readonly fullName: string | null;
  readonly prefix: string | null;
  readonly sourceCode: string | null;
  readonly sourceNumber: string | null;
  readonly sourceUuid: string | null;
  readonly inn: string | null;
  readonly kpp: string | null;
  readonly ogrn: string | null;
  readonly generalDirector: string | null;
  readonly positionRef: string | null;
  readonly bankName: string | null;
  readonly bik: string | null;
  readonly settlementAccount: string | null;
  readonly correspondentAccount: string | null;
  readonly contactInformation: readonly OrganizationContactInformation[];
}

function normalizeOrganizationContactInformation(
  input: unknown,
): OrganizationContactInformation {
  const record = requirementRecord(input, "contactInformation");
  return Object.freeze({
    type: optionalRef(record, "type"),
    kind: optionalRef(record, "kind"),
    presentation: optionalString(record, "presentation", 500),
    country: optionalString(record, "country", 100),
    region: optionalString(record, "region", 50),
    city: optionalString(record, "city", 50),
    email: optionalString(record, "email", 100),
    phone: optionalString(record, "phone", 20),
  });
}

function normalizeOrganizationCreate(input: unknown): OrganizationFields & {
  readonly counterpartyId: string;
} {
  const record = requirementRecord(input, "organization");
  const rawContactInformation = record.contactInformation;
  if (
    rawContactInformation !== undefined &&
    !Array.isArray(rawContactInformation)
  ) {
    failInvalid("contactInformation", "must be an array.");
  }
  const contactInformation = (rawContactInformation ?? []).map((entry) =>
    normalizeOrganizationContactInformation(entry));
  if (contactInformation.length > 50) {
    failInvalid("contactInformation", "must not contain more than 50 entries.");
  }
  return {
    counterpartyId: requiredRef(record, "counterpartyId"),
    name: requiredString(record, "name", 150),
    fullName: optionalString(record, "fullName", 250),
    prefix: optionalString(record, "prefix", 2),
    sourceCode: optionalString(record, "sourceCode", 9),
    sourceNumber: optionalString(record, "sourceNumber", 64),
    sourceUuid: optionalUuid(record, "sourceUuid"),
    inn: optionalString(record, "inn", 12),
    kpp: optionalString(record, "kpp", 12),
    ogrn: optionalString(record, "ogrn", 13),
    generalDirector: optionalString(record, "generalDirector", 250),
    positionRef: optionalRef(record, "positionRef"),
    bankName: optionalString(record, "bankName", 250),
    bik: optionalString(record, "bik", 10),
    settlementAccount: optionalString(record, "settlementAccount", 20),
    correspondentAccount: optionalString(record, "correspondentAccount", 20),
    contactInformation: Object.freeze(contactInformation),
  };
}

function buildOrganization(
  counterparty: Counterparty,
  input: ReturnType<typeof normalizeOrganizationCreate>,
  id: string,
  now: UtcTimestamp,
): Organization {
  return Object.freeze({
    id,
    tenantId: counterparty.tenantId,
    counterpartyId: counterparty.id,
    version: 1n,
    sourceCode: input.sourceCode,
    sourceNumber: input.sourceNumber,
    sourceUuid: input.sourceUuid,
    prefix: input.prefix,
    name: input.name,
    fullName: input.fullName,
    inn: input.inn,
    kpp: input.kpp,
    ogrn: input.ogrn,
    generalDirector: input.generalDirector,
    positionRef: input.positionRef,
    bankName: input.bankName,
    bik: input.bik,
    settlementAccount: input.settlementAccount,
    correspondentAccount: input.correspondentAccount,
    contactInformation: input.contactInformation,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: now,
    updatedAt: now,
  });
}

function normalizeCounterpartyPatch(input: unknown): CounterpartyPatch {
  const record = requirementRecord(input, "patch");
  const patch: Record<string, unknown> = {};
  if (hasOwn(record, "sourceCode")) {
    patch.sourceCode = requiredString(record, "sourceCode", 9);
  }
  if (hasOwn(record, "sourceNumber")) {
    patch.sourceNumber = optionalString(record, "sourceNumber", 64);
  }
  if (hasOwn(record, "sourceUuid")) {
    patch.sourceUuid = optionalUuid(record, "sourceUuid");
  }
  if (hasOwn(record, "parentId")) {
    patch.parentId = optionalRef(record, "parentId");
  }
  if (hasOwn(record, "ownerId")) {
    patch.ownerId = requiredRef(record, "ownerId");
  }
  if (hasOwn(record, "name")) {
    patch.name = requiredString(record, "name", 100);
  }
  if (hasOwn(record, "fullName")) {
    patch.fullName = optionalString(record, "fullName", 250);
  }
  if (hasOwn(record, "isFolder")) {
    patch.isFolder = optionalBoolean(record, "isFolder", false);
  }
  if (hasOwn(record, "inn")) {
    patch.inn = optionalString(record, "inn", 12);
  }
  if (hasOwn(record, "kpp")) {
    patch.kpp = optionalString(record, "kpp", 12);
  }
  if (hasOwn(record, "ogrn")) {
    patch.ogrn = optionalString(record, "ogrn", 13);
  }
  if (hasOwn(record, "okpo")) {
    patch.okpo = optionalString(record, "okpo", 10);
  }
  if (hasOwn(record, "legalAddress")) {
    patch.legalAddress = optionalString(record, "legalAddress", 250);
  }
  if (hasOwn(record, "actualAddress")) {
    patch.actualAddress = optionalString(record, "actualAddress", 250);
  }
  if (hasOwn(record, "postalAddress")) {
    patch.postalAddress = optionalString(record, "postalAddress", 250);
  }
  if (hasOwn(record, "passport")) {
    patch.passport = optionalString(record, "passport", 250);
  }
  if (hasOwn(record, "generalDirector")) {
    patch.generalDirector = optionalString(record, "generalDirector", 250);
  }
  if (hasOwn(record, "positionRef")) {
    patch.positionRef = optionalRef(record, "positionRef");
  }
  if (hasOwn(record, "bankName")) {
    patch.bankName = optionalString(record, "bankName", 250);
  }
  if (hasOwn(record, "bik")) {
    patch.bik = optionalString(record, "bik", 10);
  }
  if (hasOwn(record, "settlementAccount")) {
    patch.settlementAccount = optionalString(record, "settlementAccount", 20);
  }
  if (hasOwn(record, "correspondentAccount")) {
    patch.correspondentAccount = optionalString(
      record,
      "correspondentAccount",
      20,
    );
  }
  if (hasOwn(record, "comment")) {
    patch.comment = optionalString(record, "comment", 250);
  }
  if (hasOwn(record, "isBuyer")) {
    patch.isBuyer = optionalBoolean(record, "isBuyer", false);
  }
  if (hasOwn(record, "isSupplier")) {
    patch.isSupplier = optionalBoolean(record, "isSupplier", false);
  }
  if (hasOwn(record, "isDealer")) {
    patch.isDealer = optionalBoolean(record, "isDealer", false);
  }
  return Object.freeze(patch) as CounterpartyPatch;
}

function applyCounterpartyPatch(
  record: Counterparty,
  patch: CounterpartyPatch,
  now: UtcTimestamp,
): Counterparty {
  const draft: {
    -readonly [K in keyof Counterparty]: Counterparty[K];
  } = { ...record };
  if (hasOwn(patch, "sourceCode")) {
    draft.sourceCode = patch.sourceCode as string;
  }
  if (hasOwn(patch, "sourceNumber")) {
    draft.sourceNumber = patch.sourceNumber ?? null;
  }
  if (hasOwn(patch, "sourceUuid")) {
    draft.sourceUuid = patch.sourceUuid ?? null;
  }
  if (hasOwn(patch, "parentId")) {
    draft.parentId = patch.parentId ?? null;
  }
  if (hasOwn(patch, "ownerId")) {
    draft.ownerId = patch.ownerId as string;
  }
  if (hasOwn(patch, "name")) {
    draft.name = patch.name as string;
  }
  if (hasOwn(patch, "fullName")) {
    draft.fullName = patch.fullName ?? null;
  }
  if (hasOwn(patch, "isFolder")) {
    draft.isFolder = patch.isFolder as boolean;
  }
  if (hasOwn(patch, "inn")) {
    draft.inn = patch.inn ?? null;
  }
  if (hasOwn(patch, "kpp")) {
    draft.kpp = patch.kpp ?? null;
  }
  if (hasOwn(patch, "ogrn")) {
    draft.ogrn = patch.ogrn ?? null;
  }
  if (hasOwn(patch, "okpo")) {
    draft.okpo = patch.okpo ?? null;
  }
  if (hasOwn(patch, "legalAddress")) {
    draft.legalAddress = patch.legalAddress ?? null;
  }
  if (hasOwn(patch, "actualAddress")) {
    draft.actualAddress = patch.actualAddress ?? null;
  }
  if (hasOwn(patch, "postalAddress")) {
    draft.postalAddress = patch.postalAddress ?? null;
  }
  if (hasOwn(patch, "passport")) {
    draft.passport = patch.passport ?? null;
  }
  if (hasOwn(patch, "generalDirector")) {
    draft.generalDirector = patch.generalDirector ?? null;
  }
  if (hasOwn(patch, "positionRef")) {
    draft.positionRef = patch.positionRef ?? null;
  }
  if (hasOwn(patch, "bankName")) {
    draft.bankName = patch.bankName ?? null;
  }
  if (hasOwn(patch, "bik")) {
    draft.bik = patch.bik ?? null;
  }
  if (hasOwn(patch, "settlementAccount")) {
    draft.settlementAccount = patch.settlementAccount ?? null;
  }
  if (hasOwn(patch, "correspondentAccount")) {
    draft.correspondentAccount = patch.correspondentAccount ?? null;
  }
  if (hasOwn(patch, "comment")) {
    draft.comment = patch.comment ?? null;
  }
  if (hasOwn(patch, "isBuyer")) {
    draft.isBuyer = patch.isBuyer as boolean;
  }
  if (hasOwn(patch, "isSupplier")) {
    draft.isSupplier = patch.isSupplier as boolean;
  }
  if (hasOwn(patch, "isDealer")) {
    draft.isDealer = patch.isDealer as boolean;
  }
  draft.version = record.version + 1n;
  draft.updatedAt = now;
  return Object.freeze(draft) as Counterparty;
}

async function ensureUniqueSourceCode(
  repositories: ClientDirectoryRepositories,
  tenantId: string,
  sourceCode: string,
  excludeId: string | null,
): Promise<void> {
  const existing = await repositories.counterparties.findBySourceCode(
    tenantId,
    sourceCode,
  );
  if (existing !== null && existing.id !== excludeId) {
    failDuplicateSourceCode("counterparty");
  }
}

async function ensureUniqueOrganizationSourceCode(
  repositories: ClientDirectoryRepositories,
  tenantId: string,
  sourceCode: string | null,
): Promise<void> {
  if (sourceCode === null) {
    return;
  }
  const existing = await repositories.organizations.findBySourceCode(
    tenantId,
    sourceCode,
  );
  if (existing !== null) {
    failDuplicateSourceCode("organization");
  }
}

async function assertParentHierarchy(
  repositories: ClientDirectoryRepositories,
  tenantId: string,
  id: string | null,
  parentId: string | null,
): Promise<void> {
  if (parentId === null) {
    return;
  }
  if (id !== null && parentId === id) {
    failInvalid("parentId", "must not reference the record itself.");
  }
  const seen = new Set<string>();
  let cursor: string | null = parentId;
  while (cursor !== null) {
    if (id !== null && cursor === id) {
      failInvalid("parentId", "must not create a hierarchy cycle.");
    }
    if (seen.has(cursor)) {
      failInvalid("parentId", "must not create a hierarchy cycle.");
    }
    seen.add(cursor);
    const parent = await repositories.counterparties.findById(cursor);
    if (parent === null || parent.tenantId !== tenantId) {
      failUnknownReference("parentId", "counterparty");
    }
    if (parent.isDeleted) {
      failInvalid("parentId", "must reference an active counterparty.");
    }
    cursor = parent.parentId;
  }
}

async function assertExternalUser(
  externalUsers: ExternalUserReferencePort,
  tenantId: string,
  counterpartyId: string,
  userId: string | null,
): Promise<void> {
  if (userId === null) {
    return;
  }
  const exists = await externalUsers.exists({
    tenantId,
    counterpartyId,
    userId,
  });
  if (!exists) {
    failUnknownReference("userId", "externalUser");
  }
}

interface Runtime {
  readonly transactions: ClientDirectoryTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly externalUsers: ExternalUserReferencePort;
  readonly projector: ViewProjector;
}

async function runInTransaction<TResult>(
  runtime: Runtime,
  operation: (transaction: ClientDirectoryTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (error instanceof ClientDirectoryError) {
      throw error;
    }
    throw new ClientDirectoryError(
      "CLIENTDIRECTORY_TRANSACTION_FAILED",
      "The client directory transaction could not be completed.",
      { cause: error },
    );
  }
}

class ViewProjector {
  constructor(private readonly logger: DatabaseLogger) {}

  counterparty(
    actor: ClientDirectoryActor,
    record: Counterparty,
  ): CounterpartyView {
    const view: Record<string, unknown> = {
      id: record.id,
      tenantId: record.tenantId,
      version: record.version,
      sourceCode: record.sourceCode,
      sourceNumber: record.sourceNumber,
      sourceUuid: record.sourceUuid,
      parentId: record.parentId,
      ownerId: record.ownerId,
      name: record.name,
      fullName: record.fullName,
      isFolder: record.isFolder,
      generalDirector: record.generalDirector,
      positionRef: record.positionRef,
      bankName: record.bankName,
      bik: record.bik,
      settlementAccount: record.settlementAccount,
      correspondentAccount: record.correspondentAccount,
      comment: record.comment,
      isBuyer: record.isBuyer,
      isSupplier: record.isSupplier,
      isDealer: record.isDealer,
      isDeleted: record.isDeleted,
      deletedAt: record.deletedAt,
      deletedBy: record.deletedBy,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    const redacted: string[] = [];
    if (canReadTaxIds(actor)) {
      view.inn = record.inn;
      view.kpp = record.kpp;
      view.ogrn = record.ogrn;
      view.okpo = record.okpo;
    } else {
      redacted.push("inn", "kpp", "ogrn", "okpo");
    }
    if (canReadPersonalData(actor)) {
      view.passport = record.passport;
      view.legalAddress = record.legalAddress;
      view.actualAddress = record.actualAddress;
      view.postalAddress = record.postalAddress;
    } else {
      redacted.push(
        "passport",
        "legalAddress",
        "actualAddress",
        "postalAddress",
      );
    }
    view.redactedFields = Object.freeze(redacted);
    return Object.freeze(view) as unknown as CounterpartyView;
  }

  // START_CONTRACT: projectContact
  // INPUTS: A validated actor and a repository-loaded contact; the logger receives only a fixed marker.
  // OUTPUTS: A contact view with phone, mailbox and full-name fields withheld from every client actor; internal actors see them without an extra permission.
  // ERRORS: None; projection never throws and never logs field values.
  // END_CONTRACT: projectContact
  // START_BLOCK_REDACT_FIELDS
  contact(actor: ClientDirectoryActor, record: Contact): ContactView {
    logSafely(
      this.logger,
      "info",
      `${CLIENT_DIRECTORY_LOG_MARKERS.redactFields} Contact fields projected.`,
    );
    const view: Record<string, unknown> = {
      id: record.id,
      tenantId: record.tenantId,
      counterpartyId: record.counterpartyId,
      version: record.version,
      comment: record.comment,
      isDeleted: record.isDeleted,
      deletedAt: record.deletedAt,
      deletedBy: record.deletedBy,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    const redacted: string[] = [];
    if (canReadPersonalData(actor)) {
      view.lastName = record.lastName;
      view.firstName = record.firstName;
      view.middleName = record.middleName;
      view.phone = record.phone;
      view.mailboxRef = record.mailboxRef;
    } else {
      redacted.push(
        "lastName",
        "firstName",
        "middleName",
        "phone",
        "mailboxRef",
      );
    }
    view.redactedFields = Object.freeze(redacted);
    return Object.freeze(view) as unknown as ContactView;
  }
  // END_BLOCK_REDACT_FIELDS

  clientEmployee(
    actor: ClientDirectoryActor,
    record: ClientEmployee,
  ): ClientEmployeeView {
    const view: Record<string, unknown> = {
      id: record.id,
      tenantId: record.tenantId,
      counterpartyId: record.counterpartyId,
      version: record.version,
      positionRef: record.positionRef,
      contactId: record.contactId,
      userId: record.userId,
      isDeleted: record.isDeleted,
      deletedAt: record.deletedAt,
      deletedBy: record.deletedBy,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    const redacted: string[] = [];
    if (canReadPersonalData(actor)) {
      view.lastName = record.lastName;
      view.firstName = record.firstName;
      view.middleName = record.middleName;
      view.phone = record.phone;
      view.mobilePhone = record.mobilePhone;
      view.mailboxRef = record.mailboxRef;
    } else {
      redacted.push(
        "lastName",
        "firstName",
        "middleName",
        "phone",
        "mobilePhone",
        "mailboxRef",
      );
    }
    view.redactedFields = Object.freeze(redacted);
    return Object.freeze(view) as unknown as ClientEmployeeView;
  }

  organization(
    actor: ClientDirectoryActor,
    record: Organization,
  ): OrganizationView {
    const view: Record<string, unknown> = {
      id: record.id,
      tenantId: record.tenantId,
      counterpartyId: record.counterpartyId,
      version: record.version,
      sourceCode: record.sourceCode,
      sourceNumber: record.sourceNumber,
      sourceUuid: record.sourceUuid,
      prefix: record.prefix,
      name: record.name,
      fullName: record.fullName,
      generalDirector: record.generalDirector,
      positionRef: record.positionRef,
      bankName: record.bankName,
      bik: record.bik,
      settlementAccount: record.settlementAccount,
      correspondentAccount: record.correspondentAccount,
      isDeleted: record.isDeleted,
      deletedAt: record.deletedAt,
      deletedBy: record.deletedBy,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
    const redacted: string[] = [];
    if (canReadTaxIds(actor)) {
      view.inn = record.inn;
      view.kpp = record.kpp;
      view.ogrn = record.ogrn;
    } else {
      redacted.push("inn", "kpp", "ogrn");
    }
    const canReadContacts = canReadPersonalData(actor);
    const contactInformation = record.contactInformation.map((entry) => {
      const entryView: Record<string, unknown> = {
        type: entry.type,
        kind: entry.kind,
        presentation: entry.presentation,
        country: entry.country,
        region: entry.region,
        city: entry.city,
      };
      if (canReadContacts) {
        entryView.email = entry.email;
        entryView.phone = entry.phone;
      } else {
        redacted.push("contactInformation.email", "contactInformation.phone");
      }
      return Object.freeze(entryView);
    });
    view.contactInformation = Object.freeze(contactInformation);
    view.redactedFields = Object.freeze([...new Set(redacted)]);
    return Object.freeze(view) as unknown as OrganizationView;
  }
}

class DefaultClientService implements ClientService {
  constructor(private readonly runtime: Runtime) {}

  createCounterparty = async (
    actorInput: ClientDirectoryActor,
    input: CreateCounterpartyInput,
  ): Promise<CounterpartyView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertOperation(actor, "create");
    const normalized = normalizeCounterpartyCreate(input);
    const view = await runInTransaction(this.runtime, async (transaction) => {
      await ensureUniqueSourceCode(
        transaction,
        actor.employerId,
        normalized.sourceCode,
        null,
      );
      await assertParentHierarchy(
        transaction,
        actor.employerId,
        null,
        normalized.parentId,
      );
      const now = currentTimestamp(this.runtime.clock);
      const record = buildCounterparty(
        actor,
        normalized,
        nextId(this.runtime.idGenerator),
        now,
      );
      await transaction.counterparties.insert(record);
      logSafely(
        this.runtime.logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.createCounterparty} Counterparty created.`,
      );
      return this.runtime.projector.counterparty(actor, record);
    });
    return view;
  };

  // START_CONTRACT: createCounterpartyBundle
  // INPUTS: An internal actor plus one new counterparty, optional contacts and optional client employees with contactIndex/userId.
  // OUTPUTS: Committed counterparty, contact and client-employee views from one all-or-nothing transaction.
  // ERRORS: Typed invalid-input, duplicate-source-code, unknown-reference and transaction-failed errors; nothing is persisted on failure.
  // END_CONTRACT: createCounterpartyBundle
  createCounterpartyBundle = async (
    actorInput: ClientDirectoryActor,
    input: CreateCounterpartyBundleInput,
  ): Promise<CounterpartyBundleView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertOperation(actor, "create");
    const record = requirementRecord(input, "input");
    const counterpartyInput = normalizeCounterpartyCreate(record.counterparty);
    const rawContacts = record.contacts;
    if (rawContacts !== undefined && !Array.isArray(rawContacts)) {
      failInvalid("contacts", "must be an array.");
    }
    const contacts = (rawContacts ?? []).map((entry) =>
      normalizeContactFields(entry));
    if (contacts.length > 100) {
      failInvalid("contacts", "must not contain more than 100 entries.");
    }
    const rawEmployees = record.clientEmployees;
    if (rawEmployees !== undefined && !Array.isArray(rawEmployees)) {
      failInvalid("clientEmployees", "must be an array.");
    }
    const employees = (rawEmployees ?? []).map((entry) => {
      const employeeRecord = requirementRecord(entry, "clientEmployee");
      if (hasOwn(employeeRecord, "contactId")) {
        failInvalid(
          "clientEmployee.contactId",
          "must use contactIndex inside a counterparty bundle.",
        );
      }
      const fields = normalizeEmployeeFields(employeeRecord);
      const rawIndex = employeeRecord.contactIndex;
      let contactIndex: number | null = null;
      if (rawIndex !== undefined && rawIndex !== null) {
        if (
          typeof rawIndex !== "number" ||
          !Number.isSafeInteger(rawIndex) ||
          rawIndex < 0
        ) {
          failInvalid(
            "clientEmployee.contactIndex",
            "must be a non-negative integer.",
          );
        }
        if (rawIndex >= contacts.length) {
          failInvalid(
            "clientEmployee.contactIndex",
            "must reference an existing contact in the bundle.",
          );
        }
        contactIndex = rawIndex;
      }
      return { fields, contactIndex };
    });
    if (employees.length > 100) {
      failInvalid("clientEmployees", "must not contain more than 100 entries.");
    }
    const view = await runInTransaction(this.runtime, async (transaction) => {
      await ensureUniqueSourceCode(
        transaction,
        actor.employerId,
        counterpartyInput.sourceCode,
        null,
      );
      await assertParentHierarchy(
        transaction,
        actor.employerId,
        null,
        counterpartyInput.parentId,
      );
      const now = currentTimestamp(this.runtime.clock);
      const counterparty = buildCounterparty(
        actor,
        counterpartyInput,
        nextId(this.runtime.idGenerator),
        now,
      );
      await transaction.counterparties.insert(counterparty);
      const createdContacts: Contact[] = [];
      for (const contactInput of contacts) {
        const contact = buildContact(
          counterparty,
          contactInput,
          nextId(this.runtime.idGenerator),
          now,
        );
        await transaction.contacts.insert(contact);
        createdContacts.push(contact);
      }
      const createdEmployees: ClientEmployee[] = [];
      for (const employee of employees) {
        let contactId: string | null = null;
        if (employee.contactIndex !== null) {
          const selected = createdContacts[employee.contactIndex];
          if (selected === undefined) {
            failInvalid(
              "clientEmployee.contactIndex",
              "must reference an existing contact in the bundle.",
            );
          }
          contactId = selected.id;
        }
        await assertExternalUser(
          this.runtime.externalUsers,
          counterparty.tenantId,
          counterparty.id,
          employee.fields.userId,
        );
        const clientEmployee = buildClientEmployee(
          counterparty,
          employee.fields,
          contactId,
          nextId(this.runtime.idGenerator),
          now,
        );
        await transaction.clientEmployees.insert(clientEmployee);
        createdEmployees.push(clientEmployee);
      }
      logSafely(
        this.runtime.logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.createBundle} Counterparty bundle created.`,
      );
      return Object.freeze({
        counterparty: this.runtime.projector.counterparty(actor, counterparty),
        contacts: Object.freeze(
          createdContacts.map((contact) =>
            this.runtime.projector.contact(actor, contact)),
        ),
        clientEmployees: Object.freeze(
          createdEmployees.map((employee) =>
            this.runtime.projector.clientEmployee(actor, employee)),
        ),
      });
    });
    return view;
  };

  getCounterparty = async (
    actorInput: ClientDirectoryActor,
    counterpartyId: string,
  ): Promise<CounterpartyView> => {
    const actor = requireActor(actorInput);
    const id = requireId(counterpartyId, "counterpartyId");
    return runInTransaction(this.runtime, async (transaction) => {
      const record = await transaction.counterparties.findById(id);
      if (record === null) {
        failNotFound("counterparty");
      }
      assertCounterpartyAccess(
        actor,
        record,
        "read",
        this.runtime.logger,
        true,
      );
      return this.runtime.projector.counterparty(actor, record);
    });
  };

  listCounterparties = async (
    actorInput: ClientDirectoryActor,
    options: ListCounterpartiesOptions = {},
  ): Promise<readonly CounterpartyView[]> => {
    const actor = requireActor(actorInput);
    const optionRecord = requirementRecord(options, "options");
    const includeDeleted = optionalBoolean(
      optionRecord,
      "includeDeleted",
      false,
    );
    const parentId = options.parentId === undefined || options.parentId === null
      ? null
      : requireId(options.parentId, "parentId");
    return runInTransaction(this.runtime, async (transaction) => {
      if (actor.kind === "client") {
        const own = await transaction.counterparties.findById(actor.employerId);
        if (own === null) {
          failPolicy(
            "Client users may only access their own counterparty.",
            "actor.employerId",
            "ownership",
          );
        }
        assertCounterpartyAccess(
          actor,
          own,
          "read",
          this.runtime.logger,
          true,
        );
        if (!includeDeleted && own.isDeleted) {
          return Object.freeze([]);
        }
        return Object.freeze([
          this.runtime.projector.counterparty(actor, own),
        ]);
      }
      assertOperation(actor, "read");
      const records = await transaction.counterparties.listByTenant(
        actor.employerId,
      );
      const filtered = records.filter((record) => {
        if (!includeDeleted && record.isDeleted) {
          return false;
        }
        if (parentId !== null && record.parentId !== parentId) {
          return false;
        }
        return true;
      });
      return Object.freeze(
        filtered.map((record) =>
          this.runtime.projector.counterparty(actor, record)),
      );
    });
  };

  updateCounterparty = async (
    actorInput: ClientDirectoryActor,
    input: UpdateCounterpartyInput,
  ): Promise<CounterpartyView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertOperation(actor, "update");
    const id = requireId(input.id, "id");
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    const patch = normalizeCounterpartyPatch(input.patch);
    return runInTransaction(this.runtime, async (transaction) => {
      const existing = await transaction.counterparties.findById(id);
      if (existing === null) {
        failNotFound("counterparty");
      }
      if (existing.tenantId !== actor.employerId) {
        failPolicy(
          "The counterparty belongs to a different tenant.",
          "counterparty.tenantId",
          "tenant",
        );
      }
      if (existing.isDeleted) {
        failPolicy(
          "A soft-deleted counterparty cannot be updated.",
          "counterparty.isDeleted",
          "deleted",
        );
      }
      if (patch.sourceCode !== undefined && patch.sourceCode !== existing.sourceCode) {
        await ensureUniqueSourceCode(
          transaction,
          actor.employerId,
          patch.sourceCode,
          existing.id,
        );
      }
      if (hasOwn(patch, "parentId")) {
        await assertParentHierarchy(
          transaction,
          actor.employerId,
          existing.id,
          patch.parentId ?? null,
        );
      }
      const now = currentTimestamp(this.runtime.clock);
      const updated = applyCounterpartyPatch(existing, patch, now);
      await transaction.counterparties.save(updated, expectedVersion);
      logSafely(
        this.runtime.logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.updateCounterparty} Counterparty updated.`,
      );
      return this.runtime.projector.counterparty(actor, updated);
    });
  };

  // START_CONTRACT: deleteCounterparty
  // INPUTS: An internal actor authorized for the delete operation, the counterparty id and its expected version.
  // OUTPUTS: The soft-deleted view with attribution, or an idempotent already-deleted view.
  // ERRORS: CLIENTDIRECTORY_DEPENDENCY_EXISTS with the active owned-record list; tenant, version and policy errors are typed.
  // END_CONTRACT: deleteCounterparty
  deleteCounterparty = async (
    actorInput: ClientDirectoryActor,
    input: DeleteCounterpartyInput,
  ): Promise<CounterpartyView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertOperation(actor, "delete");
    const id = requireId(input.id, "id");
    const expectedVersion = requireExpectedVersion(input.expectedVersion);
    return runInTransaction(this.runtime, async (transaction) => {
      const existing = await transaction.counterparties.findById(id);
      if (existing === null) {
        failNotFound("counterparty");
      }
      if (existing.tenantId !== actor.employerId) {
        failPolicy(
          "The counterparty belongs to a different tenant.",
          "counterparty.tenantId",
          "tenant",
        );
      }
      if (existing.isDeleted) {
        return this.runtime.projector.counterparty(actor, existing);
      }
      const dependencies = await collectDependencies(transaction, existing);
      if (dependencies.length > 0) {
        throw new ClientDirectoryError(
          "CLIENTDIRECTORY_DEPENDENCY_EXISTS",
          "The counterparty has active owned records and cannot be deleted.",
          {
            field: "id",
            entity: "counterparty",
            dependencies,
          },
        );
      }
      const now = currentTimestamp(this.runtime.clock);
      const deleted: Counterparty = Object.freeze({
        ...existing,
        version: existing.version + 1n,
        isDeleted: true,
        deletedAt: now,
        deletedBy: actor.id,
        updatedAt: now,
      });
      await transaction.counterparties.save(deleted, expectedVersion);
      logSafely(
        this.runtime.logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.deleteCounterparty} Counterparty soft-deleted.`,
      );
      return this.runtime.projector.counterparty(actor, deleted);
    });
  };
}

async function collectDependencies(
  transaction: ClientDirectoryTransaction,
  counterparty: Counterparty,
): Promise<readonly ClientDirectoryDependency[]> {
  const [children, organizations, contacts, clientEmployees] = await Promise.all([
    transaction.counterparties.listByParent(
      counterparty.tenantId,
      counterparty.id,
    ),
    transaction.organizations.listByCounterparty(counterparty.id),
    transaction.contacts.listByCounterparty(counterparty.id),
    transaction.clientEmployees.listByCounterparty(counterparty.id),
  ]);
  const dependencies: ClientDirectoryDependency[] = [];
  for (const child of children) {
    if (!child.isDeleted) {
      dependencies.push({
        entity: "counterparty",
        id: child.id,
        label: child.sourceCode,
      });
    }
  }
  for (const organization of organizations) {
    if (!organization.isDeleted) {
      dependencies.push({
        entity: "organization",
        id: organization.id,
        label: organization.sourceCode ?? organization.name,
      });
    }
  }
  for (const contact of contacts) {
    if (!contact.isDeleted) {
      dependencies.push({
        entity: "contact",
        id: contact.id,
        label: contact.id,
      });
    }
  }
  for (const employee of clientEmployees) {
    if (!employee.isDeleted) {
      dependencies.push({
        entity: "clientEmployee",
        id: employee.id,
        label: employee.id,
      });
    }
  }
  return Object.freeze(dependencies);
}

class DefaultContactService implements ContactService {
  constructor(private readonly runtime: Runtime) {}

  createContact = async (
    actorInput: ClientDirectoryActor,
    input: CreateContactInput,
  ): Promise<ContactView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertOperation(actor, "create");
    const normalized = normalizeContactCreate(input);
    return runInTransaction(this.runtime, async (transaction) => {
      const counterparty = await transaction.counterparties.findById(
        normalized.counterpartyId,
      );
      if (counterparty === null) {
        failNotFound("counterparty", "counterpartyId");
      }
      if (counterparty.isDeleted) {
        failPolicy(
          "A contact cannot be added to a soft-deleted counterparty.",
          "counterparty.isDeleted",
          "deleted",
        );
      }
      if (counterparty.tenantId !== actor.employerId) {
        failPolicy(
          "The counterparty belongs to a different tenant.",
          "counterparty.tenantId",
          "tenant",
        );
      }
      const now = currentTimestamp(this.runtime.clock);
      const record = buildContact(
        counterparty,
        normalized,
        nextId(this.runtime.idGenerator),
        now,
      );
      await transaction.contacts.insert(record);
      logSafely(
        this.runtime.logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.createContact} Contact created.`,
      );
      return this.runtime.projector.contact(actor, record);
    });
  };

  getContact = async (
    actorInput: ClientDirectoryActor,
    contactId: string,
  ): Promise<ContactView> => {
    const actor = requireActor(actorInput);
    const id = requireId(contactId, "contactId");
    return runInTransaction(this.runtime, async (transaction) => {
      const record = await transaction.contacts.findById(id);
      if (record === null) {
        failNotFound("contact");
      }
      assertOwnedRecordAccess(actor, record, "read");
      return this.runtime.projector.contact(actor, record);
    });
  };

  listContacts = async (
    actorInput: ClientDirectoryActor,
    counterpartyId: string,
  ): Promise<readonly ContactView[]> => {
    const actor = requireActor(actorInput);
    const id = requireId(counterpartyId, "counterpartyId");
    return runInTransaction(this.runtime, async (transaction) => {
      const counterparty = await transaction.counterparties.findById(id);
      if (counterparty === null) {
        failNotFound("counterparty", "counterpartyId");
      }
      assertCounterpartyAccess(
        actor,
        counterparty,
        "read",
        this.runtime.logger,
        false,
      );
      const records = await transaction.contacts.listByCounterparty(id);
      return Object.freeze(
        records
          .filter((record) => !record.isDeleted)
          .map((record) => this.runtime.projector.contact(actor, record)),
      );
    });
  };
}

class DefaultClientEmployeeService implements ClientEmployeeService {
  constructor(private readonly runtime: Runtime) {}

  createClientEmployee = async (
    actorInput: ClientDirectoryActor,
    input: CreateClientEmployeeInput,
  ): Promise<ClientEmployeeView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertOperation(actor, "create");
    const normalized = normalizeEmployeeFields(input);
    const record = requirementRecord(input, "clientEmployee");
    const counterpartyId = requiredRef(record, "counterpartyId");
    const contactId = optionalRef(record, "contactId");
    return runInTransaction(this.runtime, async (transaction) => {
      const counterparty = await transaction.counterparties.findById(
        counterpartyId,
      );
      if (counterparty === null) {
        failNotFound("counterparty", "counterpartyId");
      }
      if (counterparty.isDeleted) {
        failPolicy(
          "A client employee cannot be added to a soft-deleted counterparty.",
          "counterparty.isDeleted",
          "deleted",
        );
      }
      if (counterparty.tenantId !== actor.employerId) {
        failPolicy(
          "The counterparty belongs to a different tenant.",
          "counterparty.tenantId",
          "tenant",
        );
      }
      if (contactId !== null) {
        const contact = await transaction.contacts.findById(contactId);
        if (
          contact === null ||
          contact.counterpartyId !== counterparty.id ||
          contact.isDeleted
        ) {
          failUnknownReference("contactId", "contact");
        }
      }
      await assertExternalUser(
        this.runtime.externalUsers,
        counterparty.tenantId,
        counterparty.id,
        normalized.userId,
      );
      const now = currentTimestamp(this.runtime.clock);
      const employee = buildClientEmployee(
        counterparty,
        normalized,
        contactId,
        nextId(this.runtime.idGenerator),
        now,
      );
      await transaction.clientEmployees.insert(employee);
      logSafely(
        this.runtime.logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.createClientEmployee} Client employee created.`,
      );
      return this.runtime.projector.clientEmployee(actor, employee);
    });
  };

  getClientEmployee = async (
    actorInput: ClientDirectoryActor,
    clientEmployeeId: string,
  ): Promise<ClientEmployeeView> => {
    const actor = requireActor(actorInput);
    const id = requireId(clientEmployeeId, "clientEmployeeId");
    return runInTransaction(this.runtime, async (transaction) => {
      const record = await transaction.clientEmployees.findById(id);
      if (record === null) {
        failNotFound("clientEmployee");
      }
      assertOwnedRecordAccess(actor, record, "read");
      return this.runtime.projector.clientEmployee(actor, record);
    });
  };

  listClientEmployees = async (
    actorInput: ClientDirectoryActor,
    counterpartyId: string,
  ): Promise<readonly ClientEmployeeView[]> => {
    const actor = requireActor(actorInput);
    const id = requireId(counterpartyId, "counterpartyId");
    return runInTransaction(this.runtime, async (transaction) => {
      const counterparty = await transaction.counterparties.findById(id);
      if (counterparty === null) {
        failNotFound("counterparty", "counterpartyId");
      }
      assertCounterpartyAccess(
        actor,
        counterparty,
        "read",
        this.runtime.logger,
        false,
      );
      const records = await transaction.clientEmployees.listByCounterparty(id);
      return Object.freeze(
        records
          .filter((record) => !record.isDeleted)
          .map((record) =>
            this.runtime.projector.clientEmployee(actor, record)),
      );
    });
  };
}

class DefaultOrganizationService implements OrganizationService {
  constructor(private readonly runtime: Runtime) {}

  createOrganization = async (
    actorInput: ClientDirectoryActor,
    input: CreateOrganizationInput,
  ): Promise<OrganizationView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertOperation(actor, "create");
    const normalized = normalizeOrganizationCreate(input);
    return runInTransaction(this.runtime, async (transaction) => {
      const counterparty = await transaction.counterparties.findById(
        normalized.counterpartyId,
      );
      if (counterparty === null) {
        failNotFound("counterparty", "counterpartyId");
      }
      if (counterparty.isDeleted) {
        failPolicy(
          "An organization cannot be added to a soft-deleted counterparty.",
          "counterparty.isDeleted",
          "deleted",
        );
      }
      if (counterparty.tenantId !== actor.employerId) {
        failPolicy(
          "The counterparty belongs to a different tenant.",
          "counterparty.tenantId",
          "tenant",
        );
      }
      await ensureUniqueOrganizationSourceCode(
        transaction,
        counterparty.tenantId,
        normalized.sourceCode,
      );
      const now = currentTimestamp(this.runtime.clock);
      const record = buildOrganization(
        counterparty,
        normalized,
        nextId(this.runtime.idGenerator),
        now,
      );
      await transaction.organizations.insert(record);
      logSafely(
        this.runtime.logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.createOrganization} Organization created.`,
      );
      return this.runtime.projector.organization(actor, record);
    });
  };

  getOrganization = async (
    actorInput: ClientDirectoryActor,
    organizationId: string,
  ): Promise<OrganizationView> => {
    const actor = requireActor(actorInput);
    const id = requireId(organizationId, "organizationId");
    return runInTransaction(this.runtime, async (transaction) => {
      const record = await transaction.organizations.findById(id);
      if (record === null) {
        failNotFound("organization");
      }
      assertOwnedRecordAccess(actor, record, "read");
      return this.runtime.projector.organization(actor, record);
    });
  };

  listOrganizations = async (
    actorInput: ClientDirectoryActor,
    counterpartyId: string,
  ): Promise<readonly OrganizationView[]> => {
    const actor = requireActor(actorInput);
    const id = requireId(counterpartyId, "counterpartyId");
    return runInTransaction(this.runtime, async (transaction) => {
      const counterparty = await transaction.counterparties.findById(id);
      if (counterparty === null) {
        failNotFound("counterparty", "counterpartyId");
      }
      assertCounterpartyAccess(
        actor,
        counterparty,
        "read",
        this.runtime.logger,
        false,
      );
      const records = await transaction.organizations.listByCounterparty(id);
      return Object.freeze(
        records
          .filter((record) => !record.isDeleted)
          .map((record) => this.runtime.projector.organization(actor, record)),
      );
    });
  };
}

function assertUniqueCounterpartyInState(
  state: ClientDirectoryState,
  record: Counterparty,
): void {
  for (const existing of state.counterparties.values()) {
    if (
      existing.tenantId === record.tenantId &&
      existing.sourceCode === record.sourceCode &&
      existing.id !== record.id
    ) {
      failDuplicateSourceCode("counterparty");
    }
  }
}

function assertUniqueOrganizationInState(
  state: ClientDirectoryState,
  record: Organization,
): void {
  if (record.sourceCode === null) {
    return;
  }
  for (const existing of state.organizations.values()) {
    if (
      existing.tenantId === record.tenantId &&
      existing.sourceCode === record.sourceCode &&
      existing.id !== record.id
    ) {
      failDuplicateSourceCode("organization");
    }
  }
}

function requireStoredRecord<TRecord extends { readonly id: string }>(
  map: Map<string, TRecord>,
  record: TRecord,
  entity: string,
): TRecord {
  const existing = map.get(record.id);
  if (existing === undefined) {
    failNotFound(entity);
  }
  return existing;
}

function saveVersioned<TRecord extends {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
}>(
  map: Map<string, TRecord>,
  record: TRecord,
  expectedVersion: bigint,
  entity: string,
  beforeStore?: (existing: TRecord, next: TRecord) => void,
): void {
  const existing = requireStoredRecord(map, record, entity);
  if (existing.tenantId !== record.tenantId) {
    failPolicy(
      "The record belongs to a different tenant.",
      "tenantId",
      "tenant",
    );
  }
  if (existing.version !== expectedVersion) {
    failVersionConflict(entity, expectedVersion, existing.version);
  }
  if (record.version !== existing.version + 1n) {
    failInvalid("version", "must advance exactly one version.");
  }
  beforeStore?.(existing, record);
  map.set(record.id, record);
}

function createInMemoryTransaction(
  state: ClientDirectoryState,
  id: string,
): ClientDirectoryTransaction {
  const counterparties: CounterpartyRepository = Object.freeze({
    findById: async (recordId: string): Promise<Counterparty | null> =>
      state.counterparties.get(recordId) ?? null,
    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Counterparty | null> => {
      for (const record of state.counterparties.values()) {
        if (record.tenantId === tenantId && record.sourceCode === sourceCode) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string): Promise<readonly Counterparty[]> =>
      Object.freeze(
        [...state.counterparties.values()].filter(
          (record) => record.tenantId === tenantId,
        ),
      ),
    listByParent: async (
      tenantId: string,
      parentId: string,
    ): Promise<readonly Counterparty[]> =>
      Object.freeze(
        [...state.counterparties.values()].filter(
          (record) =>
            record.tenantId === tenantId && record.parentId === parentId,
        ),
      ),
    insert: async (record: Counterparty): Promise<void> => {
      if (state.counterparties.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      assertUniqueCounterpartyInState(state, record);
      state.counterparties.set(record.id, record);
    },
    save: async (
      record: Counterparty,
      expectedVersion: bigint,
    ): Promise<void> => {
      saveVersioned(
        state.counterparties,
        record,
        expectedVersion,
        "counterparty",
        () => assertUniqueCounterpartyInState(state, record),
      );
    },
  });

  const organizations: OrganizationRepository = Object.freeze({
    findById: async (recordId: string): Promise<Organization | null> =>
      state.organizations.get(recordId) ?? null,
    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Organization | null> => {
      for (const record of state.organizations.values()) {
        if (record.tenantId === tenantId && record.sourceCode === sourceCode) {
          return record;
        }
      }
      return null;
    },
    listByCounterparty: async (
      counterpartyId: string,
    ): Promise<readonly Organization[]> =>
      Object.freeze(
        [...state.organizations.values()].filter(
          (record) => record.counterpartyId === counterpartyId,
        ),
      ),
    insert: async (record: Organization): Promise<void> => {
      if (state.organizations.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      assertUniqueOrganizationInState(state, record);
      state.organizations.set(record.id, record);
    },
    save: async (
      record: Organization,
      expectedVersion: bigint,
    ): Promise<void> => {
      saveVersioned(
        state.organizations,
        record,
        expectedVersion,
        "organization",
        () => assertUniqueOrganizationInState(state, record),
      );
    },
  });

  const contacts: ContactRepository = Object.freeze({
    findById: async (recordId: string): Promise<Contact | null> =>
      state.contacts.get(recordId) ?? null,
    listByCounterparty: async (
      counterpartyId: string,
    ): Promise<readonly Contact[]> =>
      Object.freeze(
        [...state.contacts.values()].filter(
          (record) => record.counterpartyId === counterpartyId,
        ),
      ),
    insert: async (record: Contact): Promise<void> => {
      if (state.contacts.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      state.contacts.set(record.id, record);
    },
    save: async (record: Contact, expectedVersion: bigint): Promise<void> => {
      saveVersioned(state.contacts, record, expectedVersion, "contact");
    },
  });

  const clientEmployees: ClientEmployeeRepository = Object.freeze({
    findById: async (recordId: string): Promise<ClientEmployee | null> =>
      state.clientEmployees.get(recordId) ?? null,
    listByCounterparty: async (
      counterpartyId: string,
    ): Promise<readonly ClientEmployee[]> =>
      Object.freeze(
        [...state.clientEmployees.values()].filter(
          (record) => record.counterpartyId === counterpartyId,
        ),
      ),
    insert: async (record: ClientEmployee): Promise<void> => {
      if (state.clientEmployees.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      state.clientEmployees.set(record.id, record);
    },
    save: async (
      record: ClientEmployee,
      expectedVersion: bigint,
    ): Promise<void> => {
      saveVersioned(
        state.clientEmployees,
        record,
        expectedVersion,
        "clientEmployee",
      );
    },
  });

  return Object.freeze({
    id,
    counterparties,
    organizations,
    contacts,
    clientEmployees,
  });
}

/**
 * In-memory adapter for tests and local composition. Each run clones the whole
 * state, commits by swapping the clone and rolls back by discarding it. Runs are
 * serialized so concurrent callers cannot lose committed writes.
 */
export class InMemoryClientDirectoryStore
  implements ClientDirectoryTransactionManager {
  #state: ClientDirectoryState = emptyState();
  #tail: Promise<void> = Promise.resolve();
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryClientDirectoryStoreOptions = {}) {
    this.#logger = resolveLogger(options.logger);
  }

  run = async <TResult>(
    operation: (transaction: ClientDirectoryTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function.");
    }
    const previous = this.#tail;
    let release: (() => void) | undefined;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    const draft = cloneState(this.#state);
    this.#transactionCounter += 1;
    try {
      const result = await operation(
        createInMemoryTransaction(draft, `tx-${this.#transactionCounter}`),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${CLIENT_DIRECTORY_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      release?.();
    }
  };

  snapshot = (): ClientDirectorySnapshot => Object.freeze({
    counterparties: Object.freeze([...this.#state.counterparties.values()]),
    organizations: Object.freeze([...this.#state.organizations.values()]),
    contacts: Object.freeze([...this.#state.contacts.values()]),
    clientEmployees: Object.freeze([...this.#state.clientEmployees.values()]),
  });
}

export function createInMemoryClientDirectoryStore(
  options: InMemoryClientDirectoryStoreOptions = {},
): InMemoryClientDirectoryStore {
  return new InMemoryClientDirectoryStore(options);
}

// START_CONTRACT: createClientDirectory
// INPUTS: Injected transaction manager, clock, safe logger, id generator and optional external-user reference port.
// OUTPUTS: A frozen ClientDirectory facade; no global connection, clock or logger is resolved.
// ERRORS: CLIENTDIRECTORY_INVALID_INPUT for missing or malformed injected ports.
// END_CONTRACT: createClientDirectory
export function createClientDirectory(
  options: CreateClientDirectoryOptions,
): ClientDirectory {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must be an object.");
  }
  const transactions = options.transactions;
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof transactions.run !== "function"
  ) {
    failInvalid("transactions", "must provide a run() function.");
  }
  const logger = resolveLogger(options.logger);
  const runtime: Runtime = Object.freeze({
    transactions,
    clock: resolveClock(options.clock),
    logger,
    idGenerator: resolveIdGenerator(options.idGenerator),
    externalUsers: resolveExternalUsers(options.externalUsers),
    projector: new ViewProjector(logger),
  });
  return Object.freeze({
    clients: new DefaultClientService(runtime),
    contacts: new DefaultContactService(runtime),
    clientEmployees: new DefaultClientEmployeeService(runtime),
    organizations: new DefaultOrganizationService(runtime),
  });
}
