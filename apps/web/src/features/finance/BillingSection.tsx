/**
 * Billing section for M-070: revenue by client, client credit and payment status grouped by
 * LUVr status. Redacted payroll fields are reported explicitly instead of being rendered as zero.
 */
import { useQuery } from "@tanstack/react-query";
import type {
  ClientCreditRow,
  ClientCreditView,
  FinanceApi,
  FinancePeriod,
  PaymentStatusByStatusView,
  PaymentStatusGroup,
  RevenueGroup,
  RevenueView,
} from "./api";
import { FinanceErrorState, FinanceNote, FinanceStatus } from "./AsyncState";
import { FinanceTable, type FinanceTableColumn } from "./FinanceTable";
import { EMPTY_CELL, formatCount, formatMoney, labelTimeSheetStatus } from "./model";

export interface BillingSectionProps {
  readonly api: FinanceApi;
  readonly period: FinancePeriod;
}

const REVENUE_ERROR = "Не удалось загрузить выручку по клиентам.";
const CREDIT_ERROR = "Не удалось загрузить кредит по клиентам.";
const PAYMENT_ERROR = "Не удалось загрузить статусы оплат.";

const REVENUE_COLUMNS: readonly FinanceTableColumn<RevenueGroup>[] = [
  {
    id: "client",
    title: "Клиент",
    // M-074: resolved name when present, raw id otherwise; never a fabricated label.
    value: (row) => row.clientName ?? row.clientId ?? "Без клиента",
  },
  {
    id: "project",
    title: "Проект",
    value: (row) => row.projectName ?? row.projectId ?? EMPTY_CELL,
  },
  { id: "billed", title: "Выставлено", align: "end", value: (row) => formatMoney(row.billed) },
  { id: "earned", title: "Заработано", align: "end", value: (row) => formatMoney(row.earned) },
  { id: "lines", title: "Строк", align: "end", value: (row) => formatCount(row.lineCount) },
];

const CREDIT_COLUMNS: readonly FinanceTableColumn<ClientCreditRow>[] = [
  { id: "client", title: "Клиент", value: (row) => row.clientName ?? row.clientId },
  { id: "billed", title: "Выставлено", align: "end", value: (row) => formatMoney(row.billed) },
  { id: "paid", title: "Оплачено", align: "end", value: (row) => formatMoney(row.paid) },
  { id: "credit", title: "Кредит", align: "end", value: (row) => formatMoney(row.credit) },
  { id: "rows", title: "Строк", align: "end", value: (row) => formatCount(row.rowCount) },
  {
    id: "unrated",
    title: "Без ставки",
    align: "end",
    value: (row) => formatCount(row.unratedRowCount),
  },
];

const PAYMENT_COLUMNS: readonly FinanceTableColumn<PaymentStatusGroup>[] = [
  { id: "status", title: "Статус ЛУВРа", value: (row) => labelTimeSheetStatus(row.status) },
  { id: "rows", title: "Строк", align: "end", value: (row) => formatCount(row.rowCount) },
  { id: "billed", title: "Выставлено", align: "end", value: (row) => formatMoney(row.billed) },
  { id: "paid", title: "Оплачено", align: "end", value: (row) => formatMoney(row.paid) },
];

function revenueTotals(view: RevenueView | undefined): Readonly<Record<string, string>> | undefined {
  if (view === undefined) return undefined;
  return {
    billed: formatMoney(view.totals.billed),
    earned: formatMoney(view.totals.earned),
    lines: formatCount(view.totals.lineCount),
  };
}

function creditTotals(view: ClientCreditView | undefined): Readonly<Record<string, string>> | undefined {
  if (view === undefined) return undefined;
  return {
    billed: formatMoney(view.totals.billed),
    paid: formatMoney(view.totals.paid),
    credit: formatMoney(view.totals.credit),
    rows: formatCount(view.totals.rowCount),
    unrated: formatCount(view.totals.unratedRowCount),
  };
}

function paymentTotals(
  view: PaymentStatusByStatusView | undefined,
): Readonly<Record<string, string>> | undefined {
  if (view === undefined) return undefined;
  return {
    rows: formatCount(view.totals.rowCount),
    billed: formatMoney(view.totals.billed),
    paid: formatMoney(view.totals.paid),
  };
}

// START_CONTRACT: BillingSection
export function BillingSection({ api, period }: BillingSectionProps) {
  const revenue = useQuery({
    queryKey: ["finance", "billing", "revenue", period.from, period.to],
    queryFn: () => api.financeRevenue({ from: period.from, to: period.to, groupBy: ["client"] }),
  });
  const credit = useQuery({
    queryKey: ["finance", "billing", "credit", period.from, period.to],
    queryFn: () => api.clientCredit({ from: period.from, to: period.to }),
  });
  const payment = useQuery({
    queryKey: ["finance", "billing", "payments", period.from, period.to],
    queryFn: () => api.paymentStatus({ from: period.from, to: period.to }),
  });

  return (
    <section className="sup-finance__section" aria-labelledby="finance-billing-title">
      <header className="sup-finance__section-header">
        <h2 id="finance-billing-title" className="sup-finance__section-title">
          Биллинг
        </h2>
        <p className="sup-finance__section-description">
          Выручка по клиентам, кредит клиентов и статусы оплат за выбранный период.
        </p>
      </header>

      <div className="sup-finance__section">
        {revenue.isPending ? (
          <FinanceStatus>Загрузка выручки по клиентам…</FinanceStatus>
        ) : revenue.isError ? (
          <FinanceErrorState
            message={REVENUE_ERROR}
            onRetry={() => {
              void revenue.refetch();
            }}
          />
        ) : (
          <FinanceTable
            caption="Выручка по клиентам за период"
            columns={REVENUE_COLUMNS}
            rows={revenue.data.groups}
            rowKey={(row) => row.clientId ?? "none"}
            totals={revenueTotals(revenue.data)}
            emptyMessage="Нет строк выручки за период."
          />
        )}
      </div>

      <div className="sup-finance__section">
        {credit.isPending ? (
          <FinanceStatus>Загрузка кредита по клиентам…</FinanceStatus>
        ) : credit.isError ? (
          <FinanceErrorState
            message={CREDIT_ERROR}
            onRetry={() => {
              void credit.refetch();
            }}
          />
        ) : (
          <FinanceTable
            caption="Кредит по клиентам за период"
            columns={CREDIT_COLUMNS}
            rows={credit.data.rows}
            rowKey={(row) => row.clientId}
            totals={creditTotals(credit.data)}
            emptyMessage="Нет клиентов с кредитом за период."
          />
        )}
      </div>

      <div className="sup-finance__section">
        {payment.isPending ? (
          <FinanceStatus>Загрузка статусов оплат…</FinanceStatus>
        ) : payment.isError ? (
          <FinanceErrorState
            message={PAYMENT_ERROR}
            onRetry={() => {
              void payment.refetch();
            }}
          />
        ) : (
          <>
            {payment.data.redacted ? (
              <FinanceNote>
                Суммы по сотрудникам скрыты сервером: для детализации зарплат требуется payroll:read.
                Операционные статусы оплат показаны без персональных сумм.
              </FinanceNote>
            ) : null}
            <FinanceTable
              caption="Статусы оплат за период"
              columns={PAYMENT_COLUMNS}
              rows={payment.data.groups}
              rowKey={(row) => row.status ?? "no-timesheet"}
              totals={paymentTotals(payment.data)}
              emptyMessage="Нет строк со статусом оплаты за период."
            />
          </>
        )}
      </div>
    </section>
  );
}
// END_CONTRACT: BillingSection
