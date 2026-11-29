/**
 * M-070 container: resolves shell-delegated access, owns the period preset, announces the mount
 * marker once and mounts exactly one gated section. Denied sections render a typed refusal and
 * issue no request; every payload stays inside the injected FinanceApi.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ActorDto } from "@sup/web/shell";
import type { FinanceApi, FinancePeriod } from "./api";
import { FinanceRefusal } from "./AsyncState";
import { BillingSection } from "./BillingSection";
import { FINANCE_STYLES } from "./styles";
import {
  FINANCE_AUDIT_MARKERS,
  FINANCE_PERIOD_PRESETS,
  FINANCE_SECTIONS,
  findFinanceSection,
  formatFinancePeriod,
  isFinancePeriodPreset,
  isFinanceSection,
  resolveFinanceAccess,
  resolveFinancePeriod,
  resolveInvalidPeriodGate,
  todayIsoDate,
  type FinanceAccess,
  type FinanceAuditEvent,
  type FinanceSection,
  type FinancePeriodPreset,
} from "./model";
import { OverviewSection } from "./OverviewSection";
import { PayrollSection } from "./PayrollSection";
import { ReportsWorkspace } from "./ReportsWorkspace";

export interface FinanceWorkspaceProps {
  readonly actor: ActorDto | null;
  readonly api: FinanceApi;
  /** Injected TanStack Query client; a retry-free local client is used only when omitted. */
  readonly queryClient?: QueryClient | undefined;
  readonly onAudit?: ((event: FinanceAuditEvent) => void) | undefined;
  readonly title?: string | undefined;
  /** Route-driven entry section: /workspace/finance, /finance/billing, /finance/payroll. */
  readonly initialSection?: FinanceSection | undefined;
  /** Reference date (YYYY-MM-DD) for the period presets; defaults to the local today. */
  readonly today?: string | undefined;
}

// START_CONTRACT: FinanceWorkspace
export function FinanceWorkspace({
  actor,
  api,
  queryClient,
  onAudit,
  title,
  initialSection,
  today,
}: FinanceWorkspaceProps) {
  const [fallbackClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
      }),
  );
  const client = queryClient ?? fallbackClient;
  const access = useMemo(() => resolveFinanceAccess(actor), [actor]);

  return (
    <div className="sup-page sup-finance">
      <style>{FINANCE_STYLES}</style>
      {access.workspace.allowed ? (
        <QueryClientProvider client={client}>
          <FinanceShell
            api={api}
            access={access}
            title={title}
            initialSection={initialSection}
            today={today}
            onAudit={onAudit}
          />
        </QueryClientProvider>
      ) : (
        <FinanceRefusal
          title="Финансовый раздел недоступен"
          message={access.workspace.message}
          code={access.workspace.code}
          reason={access.workspace.reason}
        />
      )}
    </div>
  );
}
// END_CONTRACT: FinanceWorkspace

interface FinanceShellProps {
  readonly api: FinanceApi;
  readonly access: FinanceAccess;
  readonly title: string | undefined;
  readonly initialSection: FinanceSection | undefined;
  readonly today: string | undefined;
  readonly onAudit: ((event: FinanceAuditEvent) => void) | undefined;
}

function FinanceShell({ api, access, title, initialSection, today, onAudit }: FinanceShellProps) {
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;

  const referenceDate = today ?? todayIsoDate();
  const [preset, setPreset] = useState<FinancePeriodPreset>("current-month");
  const period = useMemo(() => resolveFinancePeriod(preset, referenceDate), [preset, referenceDate]);
  const [section, setSection] = useState<FinanceSection>(() =>
    initialSection !== undefined && isFinanceSection(initialSection) ? initialSection : "overview",
  );

  useEffect(() => {
    // [FinanceWorkspace][FinanceWorkspace][BLOCK_MOUNT_FINANCE] Fixed marker/outcome only.
    auditRef.current?.({ marker: FINANCE_AUDIT_MARKERS.mount, outcome: "mounted" });
  }, []);

  useEffect(() => {
    // A route-driven section change keeps the requested screen without remounting the container.
    if (initialSection !== undefined && isFinanceSection(initialSection)) setSection(initialSection);
  }, [initialSection]);

  if (period === null) {
    const refusal = resolveInvalidPeriodGate();
    return (
      <FinanceRefusal
        title="Период не определён"
        message={refusal.message}
        code={refusal.code}
        reason={refusal.reason}
      />
    );
  }

  const definition = findFinanceSection(section);
  const gate = access.sections[section];
  const permittedSections = FINANCE_SECTIONS.filter(
    (candidate) => access.sections[candidate.id].allowed,
  );

  return (
    <>
      <div className="sup-page__header">
        <p className="sup-eyebrow">M-070 · Финансы</p>
        <h1 className="sup-title">{title ?? "Рабочее место финансов"}</h1>
        <p className="sup-description">
          Выручка, себестоимость, маржа, кредит клиентов и отчёты. Суммы выводятся точными десятичными
          значениями сервера и не пересчитываются в браузере.
        </p>
      </div>

      <div className="sup-finance__toolbar">
        <div className="sup-finance__field">
          <label className="sup-finance__label" htmlFor="finance-period">
            Период
          </label>
          <select
            id="finance-period"
            className="sup-finance__select"
            value={preset}
            onChange={(event) => {
              const next = event.target.value;
              if (isFinancePeriodPreset(next)) setPreset(next);
            }}
          >
            {FINANCE_PERIOD_PRESETS.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}
              </option>
            ))}
          </select>
        </div>
        <p className="sup-finance__period" aria-live="polite">
          Период: {formatFinancePeriod(period)}
        </p>
      </div>

      <nav className="sup-finance__nav" aria-label="Разделы финансов">
        {permittedSections.map((candidate) => (
          <button
            key={candidate.id}
            type="button"
            className={`sup-button ${section === candidate.id ? "sup-button--primary" : "sup-button--secondary"}`}
            aria-pressed={section === candidate.id}
            onClick={() => setSection(candidate.id)}
          >
            {candidate.label}
          </button>
        ))}
      </nav>

      {gate.allowed ? (
        <SectionContent section={section} api={api} period={period} onAudit={onAudit} />
      ) : (
        <FinanceRefusal
          title={`Раздел «${definition.label}» недоступен`}
          message={gate.message}
          code={gate.code}
          reason={gate.reason}
        />
      )}
    </>
  );
}

interface SectionContentProps {
  readonly section: FinanceSection;
  readonly api: FinanceApi;
  readonly period: FinancePeriod;
  readonly onAudit: ((event: FinanceAuditEvent) => void) | undefined;
}

function SectionContent({ section, api, period, onAudit }: SectionContentProps) {
  switch (section) {
    case "overview":
      return <OverviewSection api={api} period={period} />;
    case "billing":
      return <BillingSection api={api} period={period} />;
    case "payroll":
      return <PayrollSection api={api} period={period} />;
    case "reports":
      return <ReportsWorkspace api={api} period={period} onAudit={onAudit} />;
  }
}
