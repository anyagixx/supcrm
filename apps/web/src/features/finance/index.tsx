// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the M-070 finance and reporting screens: revenue, cost, margin, client credit,
//          payment status, payroll cost and report runs with exact decimals and typed deferrals.
// SCOPE: Browser-safe view model, shell-delegated permission gates, business-date period presets,
//        exact decimal-string formatting (no JS float money arithmetic), injected typed FinanceApi,
//        TanStack Query data access, accessible tables/refusals and payload-free audit markers.
// DEPENDS: M-008 shell public API (actor DTO, checkPermissionAccess, Button/Badge); M-033 finance
//          views and M-053 reporting shapes through the injected M-065 routes; React 19 and
//          TanStack Query only. No server, database or persistence import.
// LINKS: docs/modules/M-070.xml; docs/verification/V-M-070.xml; AGENTS.md.
// INVARIANTS: Money renders as the API's exact decimal string, never a JavaScript number; payroll
//             detail is unreachable without payroll:read and issues no query; a structured-deferral
//             report renders its reason and blockers instead of an empty success; audit events carry
//             only the two fixed marker/outcome pairs.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// FinanceWorkspace <- FinanceWorkspace.tsx::FinanceWorkspace [BLOCK_MOUNT_FINANCE]
// OverviewSection <- OverviewSection.tsx::OverviewSection
// BillingSection <- BillingSection.tsx::BillingSection
// PayrollSection <- PayrollSection.tsx::PayrollSection
// ReportsWorkspace <- ReportsWorkspace.tsx::ReportsWorkspace [BLOCK_RUN_REPORT]
// Transport seam <- api.ts::{FinanceApi,createFinanceApi,FinanceTransport,ReconciliationView}
// Access/periods/formatting <- model.ts::{resolveFinanceAccess,resolveFinancePeriod,formatMoney,
//   resolveReconciliationPanel,parseReconciliationMismatch,isDeferredReportResult,formatReportCell}
// Visual delivery <- styles.ts::FINANCE_STYLES
// Verification -> index.test.tsx (jsdom + @testing-library/react)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// Added the M-070 finance workspace with an injected typed FinanceApi and TanStack Query data access.
// Added the overview with four exact-decimal cards (billed revenue, earned revenue, cost, profit) and the
// authoritative M-073 reconciliation panel over POST /api/v1/finance/reconcile, with explicit pending, no-data,
// reconciled, mismatch and retryable-error states instead of a derived margin proxy; no money arithmetic runs
// in the browser, so the invariant "exact decimal strings, never floats" holds.
// Added the billing section: revenue by client, client credit and payment status by LUVr status, each with
// captions, column scopes and an "Итого" footer built from pre-formatted server totals.
// Added the payroll section gated by the M-008 shell: without payroll:read it renders a typed
// FINANCEWORKSPACE_POLICY_VIOLATION refusal with its reason and issues no /api/v1/payroll/cost request.
// Payment-status rows report server-side redaction explicitly instead of rendering hidden payroll amounts as zero.
// Added the reports workspace over the server-filtered M-053 catalogue: running a ported report renders its exact
// rows/totals, while a structured deferral renders its reason, blockers, source path and state — never an empty table.
// Period presets (current/previous month and quarter) resolve to inclusive business-date ranges; changing the
// preset changes the query keys and therefore refetches every view. Amounts use a non-breaking-space thousands
// separator and a comma decimal separator and keep the API's scale exactly as sent.
// Refinements under the approved parity policy: M-073 now exposes the exact M-030 ledger reconciliation through
// M-065, so the overview renders that authoritative result and its typed 409 diagnostic; payroll detail is the
// M-033 cost view grouped by period/employee (identifiers only, no names); payment status uses the documented
// payment-status/byStatus route because the unpaid and paid-for-closure views are not exposed by M-065.
// Binding note: the binder follows the documented M-065 flat {from,to} finance view bodies; M-033's own queries take
// {period:{from,to}}, so the controller must keep the route adapter and this client aligned.
// Documentation, indexes, manifests, the shell, runtime, other features and sup_conf_xml were not modified.
// The "@sup/web" package export entry for "./features/finance" must be added by the package owner.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export { FinanceWorkspace, type FinanceWorkspaceProps } from "./FinanceWorkspace";
export { OverviewSection, type OverviewSectionProps } from "./OverviewSection";
export { BillingSection, type BillingSectionProps } from "./BillingSection";
export { PayrollSection, type PayrollSectionProps } from "./PayrollSection";
export { ReportsWorkspace, type ReportsWorkspaceProps } from "./ReportsWorkspace";
export { FinanceTable, type FinanceTableColumn, type FinanceTableProps } from "./FinanceTable";
export {
  FinanceErrorState,
  FinanceNote,
  FinanceRefusal,
  FinanceStatus,
  type FinanceErrorStateProps,
  type FinanceNoteProps,
  type FinanceRefusalProps,
  type FinanceStatusProps,
} from "./AsyncState";
export { FINANCE_STYLES } from "./styles";
export {
  createFinanceApi,
  type ClientCreditRequest,
  type ClientCreditRow,
  type ClientCreditView,
  type CostDimension,
  type CostGroup,
  type CostView,
  type CreateFinanceApiOptions,
  type FinanceApi,
  type FinanceCostRequest,
  type FinanceMarginRequest,
  type FinancePeriod,
  type FinancePeriodWindow,
  type FinanceReconciliationDiagnostic,
  type FinanceRevenueRequest,
  type FinanceTransport,
  type FinanceTransportRequest,
  type FinanceViewStatus,
  type MarginGroup,
  type MarginView,
  type PaymentStatusByStatusView,
  type PaymentStatusGroup,
  type PaymentStatusRequest,
  type ReconciliationStream,
  type ReconciliationView,
  type ReportColumnType,
  type ReportDefinitionSummary,
  type ReportExportDescriptor,
  type ReportPageInfo,
  type ReportPeriodResolution,
  type ReportQueryDeferred,
  type ReportQueryRequest,
  type ReportQueryResult,
  type ReportQuerySuccess,
  type ReportResolvedColumn,
  type ReportRow,
  type ReportSortRequest,
  type RevenueDimension,
  type RevenueGroup,
  type RevenueView,
  type TimeSheetStatus,
} from "./api";
export {
  EMPTY_CELL,
  FINANCE_AUDIT_MARKERS,
  FINANCE_ERROR_CODES,
  FINANCE_PERIOD_PRESETS,
  FINANCE_SECTIONS,
  FINANCE_SECTION_REFUSALS,
  TIMESHEET_STATUS_LABELS,
  findFinanceSection,
  formatCount,
  formatDateOnly,
  formatFinancePeriod,
  formatMoney,
  formatReportCell,
  formatReportTotal,
  isDeferredReportResult,
  isFinancePeriodPreset,
  isFinanceSection,
  isPortedReportResult,
  labelTimeSheetStatus,
  parseReconciliationMismatch,
  reportAvailabilityLabel,
  resolveFinanceAccess,
  resolveFinancePeriod,
  resolveInvalidPeriodGate,
  resolveReconciliationPanel,
  todayIsoDate,
  type FinanceAccess,
  type FinanceAuditEvent,
  type FinanceAuditMarker,
  type FinanceAuditOutcome,
  type FinanceDeniedGate,
  type FinanceErrorCode,
  type FinanceGate,
  type FinancePeriodPreset,
  type FinancePeriodPresetDefinition,
  type FinanceReconciliationPanelState,
  type FinanceReconciliationTone,
  type FinanceRefusalReason,
  type FinanceSection,
  type FinanceSectionDefinition,
  type ReconciliationPanelInput,
} from "./model";

import { FinanceWorkspace as DefaultFinanceWorkspace } from "./FinanceWorkspace";
export default DefaultFinanceWorkspace;
// END_BLOCK_PUBLIC_API
