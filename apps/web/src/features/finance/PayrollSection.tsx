/**
 * Payroll section for M-070. It is only reachable with payroll:read (the container gates it
 * before rendering), shows per-employee cost grouped by period, and never writes identities or
 * amounts to logs.
 */
import { useQuery } from "@tanstack/react-query";
import type { CostGroup, CostView, FinanceApi, FinancePeriod } from "./api";
import { FinanceErrorState, FinanceNote, FinanceStatus } from "./AsyncState";
import { FinanceTable, type FinanceTableColumn } from "./FinanceTable";
import { EMPTY_CELL, formatCount, formatMoney } from "./model";

export interface PayrollSectionProps {
  readonly api: FinanceApi;
  readonly period: FinancePeriod;
}

const PAYROLL_ERROR = "Не удалось загрузить себестоимость по сотрудникам.";

const PAYROLL_COLUMNS: readonly FinanceTableColumn<CostGroup>[] = [
  {
    id: "employee",
    title: "Сотрудник",
    // M-074: ФИО when the server resolved it, otherwise the raw id; never a fabricated label.
    value: (row) => row.employeeName ?? row.employeeId ?? EMPTY_CELL,
  },
  { id: "period", title: "Период", value: (row) => row.period ?? EMPTY_CELL },
  { id: "project", title: "Проект", value: (row) => row.projectName ?? row.projectId ?? EMPTY_CELL },
  { id: "amount", title: "Сумма", align: "end", value: (row) => formatMoney(row.amount) },
  { id: "lines", title: "Строк", align: "end", value: (row) => formatCount(row.lineCount) },
];

function payrollTotals(view: CostView | undefined): Readonly<Record<string, string>> | undefined {
  if (view === undefined) return undefined;
  return {
    amount: formatMoney(view.totals.amount),
    lines: formatCount(view.totals.lineCount),
  };
}

// START_CONTRACT: PayrollSection
export function PayrollSection({ api, period }: PayrollSectionProps) {
  const payroll = useQuery({
    queryKey: ["finance", "payroll", period.from, period.to],
    queryFn: () => api.payrollCost({ from: period.from, to: period.to }),
  });

  return (
    <section className="sup-finance__section" aria-labelledby="finance-payroll-title">
      <header className="sup-finance__section-header">
        <h2 id="finance-payroll-title" className="sup-finance__section-title">
          Зарплаты
        </h2>
        <p className="sup-finance__section-description">
          Себестоимость по сотрудникам и периодам. Раздел доступен только с разрешением payroll:read.
        </p>
      </header>

      {payroll.isPending ? (
        <FinanceStatus>Загрузка себестоимости по сотрудникам…</FinanceStatus>
      ) : payroll.isError ? (
        <FinanceErrorState
          message={PAYROLL_ERROR}
          onRetry={() => {
            void payroll.refetch();
          }}
        />
      ) : (
        <>
          <FinanceNote>
            Если справочник сотрудников недоступен, API возвращает идентификаторы сотрудников, а не имена;
            при наличии ФИО показывается оно. Суммы и идентификаторы не попадают в аудит-маркеры.
          </FinanceNote>
          <FinanceTable
            caption="Себестоимость по сотрудникам за период"
            columns={PAYROLL_COLUMNS}
            rows={payroll.data.groups}
            rowKey={(row) => `${row.employeeId ?? "none"}:${row.period ?? "none"}:${row.projectId ?? "none"}`}
            totals={payrollTotals(payroll.data)}
            emptyMessage="Нет строк себестоимости за период."
          />
        </>
      )}
    </section>
  );
}
// END_CONTRACT: PayrollSection
