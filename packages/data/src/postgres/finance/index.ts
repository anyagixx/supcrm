// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement PostgreSQL adapters for billing, payroll, finance views, reporting, files, notifications, jobs and outbox ports.
// SCOPE: Transaction-bound repositories for M-031/M-032/M-033/M-040/M-044/M-053/M-055 and the M-030 LedgerStore;
//        injected M-002 PgClient/PgExecutor only, no connection strings, no environment reads, no value logging.
// DEPENDS: M-002 foundation; M-030 ledger; M-031/M-032 domain ports; M-033/M-053 read ports; M-040 outbox;
//          M-044 files; M-055 jobs; M-060 schema tables.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createFinanceRepositories -> aggregate FinanceRepositories bound to one injected client/executor
// createBillingPayrollRepositories -> LUVr repository, RFC/time ports, payslip repository/history, RFC links, LedgerStore
// createReportingFinanceReadPorts -> M-033 finance view ports plus M-053 ReportingPorts
// createPlatformStores -> attachment/search stores, notification outbox, job store, audit store, transactional outbox
// PostgresFinanceError / POSTGRES_FINANCE_LOG_MARKERS -> bounded errors and marker-only logging
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-063 PostgreSQL adapter module with exact decimal strings, bigint minutes and version guards.
// - Bind tenant/client RLS scope with parameterized set_config inside the caller or a short owned transaction.
// - Implement the deferred M-030 LedgerStore and M-044 FTS storage with explicit read-only projections.
// - Implement FOR UPDATE SKIP LOCKED job claims with leases and the idempotent notification/outbox stores.
// - Emit only the required marker logs; no amounts, names, payroll payloads or credentials are logged.
// END_CHANGE_SUMMARY

import type { BillingRfcPort, BillingTimePort, TimeSheetRepository } from "../../../../domain/src/billing/index";
import type { FinanceBillingPort, FinanceLedgerPort, FinancePayrollPort, FinanceRatePort } from "../../../../domain/src/finance-views/index";
import type { AttachmentRepository } from "../../../../domain/src/files/index";
import type { NotificationOutboxRepository } from "../../../../domain/src/notifications/index";
import type { PayslipHistoryRepository, PayslipRepository, PayrollRfcPaymentPort } from "../../../../domain/src/payroll/index";
import type { ReportingPorts } from "../../../../domain/src/reporting/index";
import type { JobStore } from "../../../../../apps/api/src/jobs/index";
import type { LedgerStore } from "../../ledger/index";
import { createBillingRfcPort, createBillingTimePort, createTimeSheetRepository } from "./billing";
import { createLedgerStore } from "./ledger";
import {
  createPayslipHistoryRepository,
  createPayslipRepository,
  createPayrollRfcPaymentPort,
} from "./payroll";
import { createFinanceViewReadPorts, createReportingReadPorts } from "./reporting";
import { createAttachmentRepository, createSearchRepository, type PostgresSearchRepository } from "./files";
import { createNotificationOutboxRepository } from "./notifications";
import { createJobStore } from "./jobs";
import { createAuditStore, createOutboxStore, type AuditStore, type FinanceOutboxStore } from "./platform";
import type { FinanceRepositoryOptions } from "./options";
import {
  logFinanceMarker,
  POSTGRES_FINANCE_LOG_MARKERS,
} from "./errors";
import { resolveFinanceOptions } from "./options";

export {
  POSTGRES_FINANCE_LOG_MARKERS,
  PostgresFinanceError,
  type PostgresFinanceErrorCode,
} from "./errors";
export type { FinanceRepositoryOptions, TenantScope } from "./options";
export type { AuditEntry, AuditEntryInput, AuditStore, FinanceOutboxStore } from "./platform";
export type { PostgresSearchRepository } from "./files";

export interface BillingPayrollRepositories {
  readonly timeSheets: TimeSheetRepository;
  readonly billingRfcs: BillingRfcPort;
  readonly billingTime: BillingTimePort;
  readonly payslips: PayslipRepository;
  readonly payslipHistory: PayslipHistoryRepository;
  readonly rfcPayments: PayrollRfcPaymentPort;
  readonly ledgerStore: LedgerStore;
}

export interface ReportingFinanceReadPorts {
  readonly finance: {
    readonly billing: FinanceBillingPort;
    readonly payroll: FinancePayrollPort;
    readonly rates: FinanceRatePort;
    readonly ledger: FinanceLedgerPort;
  };
  readonly reporting: ReportingPorts;
}

export interface PlatformStores {
  readonly attachments: AttachmentRepository;
  readonly search: PostgresSearchRepository;
  readonly notifications: NotificationOutboxRepository;
  readonly jobs: JobStore;
  readonly audit: AuditStore;
  readonly outbox: FinanceOutboxStore;
}

export interface FinanceRepositories {
  readonly billingPayroll: BillingPayrollRepositories;
  readonly read: ReportingFinanceReadPorts;
  readonly platform: PlatformStores;
}

// START_CONTRACT: createBillingPayrollRepositories
// INPUTS: FinanceRepositoryOptions with an injected PgClient and optional transaction-bound PgExecutor.
// OUTPUTS: LUVr/payslip repositories plus the M-030 ledger store and RFC payment/closure ports.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT/POLICY_VIOLATION at construction or first use.
// END_CONTRACT: createBillingPayrollRepositories
// START_BLOCK_BILLING_PAYROLL
export function createBillingPayrollRepositories(
  options: FinanceRepositoryOptions,
): BillingPayrollRepositories {
  resolveFinanceOptions(options);
  return Object.freeze({
    timeSheets: createTimeSheetRepository(options),
    billingRfcs: createBillingRfcPort(options),
    billingTime: createBillingTimePort(options),
    payslips: createPayslipRepository(options),
    payslipHistory: createPayslipHistoryRepository(options),
    rfcPayments: createPayrollRfcPaymentPort(options),
    ledgerStore: createLedgerStore(options),
  });
}
// END_BLOCK_BILLING_PAYROLL

// START_CONTRACT: createReportingFinanceReadPorts
// INPUTS: FinanceRepositoryOptions with an injected PgClient and default tenant scope.
// OUTPUTS: M-033 finance view ports and M-053 reporting ports, all read-only projections.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT for malformed queries or scope.
// END_CONTRACT: createReportingFinanceReadPorts
// START_BLOCK_READ_PROJECTION_FACTORY
export function createReportingFinanceReadPorts(
  options: FinanceRepositoryOptions,
): ReportingFinanceReadPorts {
  resolveFinanceOptions(options);
  return Object.freeze({
    finance: createFinanceViewReadPorts(options),
    reporting: createReportingReadPorts(options),
  });
}
// END_BLOCK_READ_PROJECTION_FACTORY

// START_CONTRACT: createPlatformStores
// INPUTS: FinanceRepositoryOptions with an injected PgClient, tenant scope and optional executor.
// OUTPUTS: File metadata/search, notification outbox, job store, audit store and transactional outbox.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT/POLICY_VIOLATION/NOT_FOUND/LOCK_UNAVAILABLE.
// END_CONTRACT: createPlatformStores
// START_BLOCK_PLATFORM_STORES
export function createPlatformStores(
  options: FinanceRepositoryOptions,
): PlatformStores {
  resolveFinanceOptions(options);
  return Object.freeze({
    attachments: createAttachmentRepository(options),
    search: createSearchRepository(options),
    notifications: createNotificationOutboxRepository(options),
    jobs: createJobStore(options),
    audit: createAuditStore(options),
    outbox: createOutboxStore(options),
  });
}
// END_BLOCK_PLATFORM_STORES

// START_CONTRACT: createFinanceRepositories
// INPUTS: FinanceRepositoryOptions resolving client/executor, clock, id generator, logger and tenant scope.
// OUTPUTS: FinanceRepositories covering every M-063 port group.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT/POLICY_VIOLATION when the injected options are malformed.
// END_CONTRACT: createFinanceRepositories
// START_BLOCK_COMPOSE
export function createFinanceRepositories(
  options: FinanceRepositoryOptions,
): FinanceRepositories {
  const resolved = resolveFinanceOptions(options);
  logFinanceMarker(
    resolved.logger,
    POSTGRES_FINANCE_LOG_MARKERS.tenantScope,
    "finance repositories composed",
  );
  return Object.freeze({
    billingPayroll: createBillingPayrollRepositories(options),
    read: createReportingFinanceReadPorts(options),
    platform: createPlatformStores(options),
  });
}
// END_BLOCK_COMPOSE
