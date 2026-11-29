/**
 * Finance overview for M-070/M-073: exact revenue/cost/margin cards plus the authoritative
 * reconciliation panel over the M-033/M-030 ledger result (no derived margin proxy and no
 * client-side money arithmetic).
 */
import { useQuery } from "@tanstack/react-query";
import type { FinanceApi, FinancePeriod } from "./api";
import { FinanceErrorState, FinanceStatus } from "./AsyncState";
import { formatCount, formatMoney, resolveReconciliationPanel } from "./model";

export interface OverviewSectionProps {
  readonly api: FinanceApi;
  readonly period: FinancePeriod;
}

const OVERVIEW_ERROR = "Не удалось загрузить финансовые показатели.";
const RECONCILE_ERROR = "Сверка с реестром M-030 не выполнена.";

interface AmountRow {
  readonly label: string;
  readonly amount: string;
}

function streamRows(
  label: "Доходы" | "Расходы",
  stream: { readonly viewTotal: string; readonly ledgerTotal: string; readonly difference: string },
): readonly AmountRow[] {
  return [
    { label: `${label} · представление`, amount: stream.viewTotal },
    { label: `${label} · реестр M-030`, amount: stream.ledgerTotal },
    { label: `${label} · разница`, amount: stream.difference },
  ];
}

// START_CONTRACT: OverviewSection
export function OverviewSection({ api, period }: OverviewSectionProps) {
  const revenue = useQuery({
    queryKey: ["finance", "revenue", period.from, period.to],
    queryFn: () => api.financeRevenue({ from: period.from, to: period.to, groupBy: ["period"] }),
  });
  const cost = useQuery({
    queryKey: ["finance", "cost", period.from, period.to],
    queryFn: () => api.financeCost({ from: period.from, to: period.to, groupBy: ["period"] }),
  });
  const margin = useQuery({
    queryKey: ["finance", "margin", period.from, period.to],
    queryFn: () => api.financeMargin({ from: period.from, to: period.to, groupBy: ["period"] }),
  });
  const reconcile = useQuery({
    queryKey: ["finance", "reconcile", period.from, period.to],
    queryFn: () => api.reconcile(period),
  });

  const loading = revenue.isPending || cost.isPending || margin.isPending;
  const failed = revenue.isError || cost.isError || margin.isError;
  const reconciliation = resolveReconciliationPanel({
    pending: reconcile.isPending,
    error: reconcile.isError ? reconcile.error : null,
    view: reconcile.data,
  });

  function retryAll() {
    void revenue.refetch();
    void cost.refetch();
    void margin.refetch();
  }

  function retryReconcile() {
    void reconcile.refetch();
  }

  const cards: readonly {
    readonly id: string;
    readonly label: string;
    readonly amount: string | undefined;
    readonly hint: string;
  }[] = [
    {
      id: "billed",
      label: "Выручка · выставлено",
      amount: revenue.data?.totals.billed,
      hint: `Строк: ${formatCount(revenue.data?.totals.lineCount ?? 0)}`,
    },
    {
      id: "earned",
      label: "Выручка · заработано",
      amount: revenue.data?.totals.earned,
      hint: `Строк: ${formatCount(revenue.data?.totals.lineCount ?? 0)}`,
    },
    {
      id: "cost",
      label: "Себестоимость",
      amount: cost.data?.totals.amount,
      hint: `Строк: ${formatCount(cost.data?.totals.lineCount ?? 0)}`,
    },
    {
      id: "margin",
      label: "Маржа (прибыль)",
      amount: margin.data?.totals.profit,
      hint: `Строк: ${formatCount(margin.data?.totals.lineCount ?? 0)}`,
    },
  ];

  const authoritativeRows: readonly AmountRow[] =
    reconcile.data === undefined
      ? []
      : [
          ...streamRows("Доходы", reconcile.data.income),
          ...streamRows("Расходы", reconcile.data.expense),
        ];

  const diagnosticRows: readonly AmountRow[] =
    reconciliation.diagnostic === null
      ? []
      : streamRows(
          reconciliation.diagnostic.stream === "income" ? "Доходы" : "Расходы",
          reconciliation.diagnostic,
        );

  return (
    <section className="sup-finance__section" aria-labelledby="finance-overview-title">
      <header className="sup-finance__section-header">
        <h2 id="finance-overview-title" className="sup-finance__section-title">
          Финансовый обзор
        </h2>
        <p className="sup-finance__section-description">
          Точные десятичные суммы за выбранный период; значения не пересчитываются в браузере.
        </p>
      </header>

      {failed ? (
        <FinanceErrorState message={OVERVIEW_ERROR} onRetry={retryAll} />
      ) : loading ? (
        <FinanceStatus>Загрузка финансовых показателей…</FinanceStatus>
      ) : (
        <ul className="sup-finance__cards">
          {cards.map((card) => (
            <li key={card.id} className="sup-finance__card">
              <h3 className="sup-finance__card-label">{card.label}</h3>
              <p className="sup-finance__amount">{formatMoney(card.amount)}</p>
              <p className="sup-finance__hint">{card.hint}</p>
            </li>
          ))}
        </ul>
      )}

      <section
        className={`sup-finance__reconcile sup-finance__reconcile--${reconciliation.tone}`}
        aria-labelledby="finance-reconcile-title"
      >
        <h3 id="finance-reconcile-title" className="sup-finance__reconcile-title">
          Статус сверки
        </h3>
        <p className="sup-finance__reconcile-label" role="status" aria-live="polite">
          {reconciliation.label}
        </p>
        <p className="sup-finance__reconcile-detail">{reconciliation.detail}</p>

        {authoritativeRows.length === 0 ? null : (
          <dl className="sup-finance__reconcile-diagnostic" aria-label="Сверка с реестром M-030">
            {authoritativeRows.map((row) => (
              <div key={row.label} className="sup-finance__reconcile-row">
                <dt>{row.label}</dt>
                <dd>{formatMoney(row.amount)}</dd>
              </div>
            ))}
            <div className="sup-finance__reconcile-row">
              <dt>Строк реестра</dt>
              <dd>{formatCount(reconcile.data?.ledgerLineCount ?? 0)}</dd>
            </div>
          </dl>
        )}

        {diagnosticRows.length === 0 ? null : (
          <dl className="sup-finance__reconcile-diagnostic" aria-label="Диагностика расхождения">
            {diagnosticRows.map((row) => (
              <div key={row.label} className="sup-finance__reconcile-row">
                <dt>{row.label}</dt>
                <dd>{formatMoney(row.amount)}</dd>
              </div>
            ))}
            <div className="sup-finance__reconcile-row">
              <dt>Допуск</dt>
              <dd>{formatMoney(reconciliation.diagnostic?.tolerance)}</dd>
            </div>
          </dl>
        )}

        {reconciliation.retryable ? (
          <FinanceErrorState message={RECONCILE_ERROR} onRetry={retryReconcile} />
        ) : null}
      </section>
    </section>
  );
}
// END_CONTRACT: OverviewSection
