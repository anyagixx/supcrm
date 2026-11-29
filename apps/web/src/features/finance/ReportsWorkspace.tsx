/**
 * Reports workspace for M-070: server-filtered catalogue, one executed query and two honest
 * outcomes — ported reports render exact rows, structured deferrals render their reason and
 * blockers and never an empty success table. M-074 adds an extra name column only when the
 * server row carries a resolved `<columnId>Name` value.
 */
import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@sup/web/shell";
import type {
  FinanceApi,
  FinancePeriod,
  ReportDefinitionSummary,
  ReportQueryDeferred,
  ReportQueryRequest,
  ReportQueryResult,
  ReportQuerySuccess,
  ReportRow,
} from "./api";
import { FinanceErrorState, FinanceNote, FinanceStatus } from "./AsyncState";
import { FinanceTable, type FinanceTableColumn } from "./FinanceTable";
import {
  EMPTY_CELL,
  FINANCE_AUDIT_MARKERS,
  formatCount,
  formatDateOnly,
  formatReportCell,
  formatReportTotal,
  isDeferredReportResult,
  reportAvailabilityLabel,
  type FinanceAuditEvent,
} from "./model";

export interface ReportsWorkspaceProps {
  readonly api: FinanceApi;
  readonly period: FinancePeriod;
  readonly onAudit?: ((event: FinanceAuditEvent) => void) | undefined;
}

const CATALOGUE_ERROR = "Не удалось загрузить каталог отчётов.";
const RUN_ERROR = "Не удалось выполнить отчёт.";

// START_CONTRACT: ReportsWorkspace
export function ReportsWorkspace({ api, period, onAudit }: ReportsWorkspaceProps) {
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;

  const [requestedId, setRequestedId] = useState("");
  const [result, setResult] = useState<ReportQueryResult | null>(null);
  const [resultReportId, setResultReportId] = useState("");

  const catalogue = useQuery({
    queryKey: ["finance", "reports", "catalogue"],
    queryFn: () => api.listReports(),
  });

  const reports: readonly ReportDefinitionSummary[] = useMemo(
    () => catalogue.data ?? [],
    [catalogue.data],
  );
  const selectedId = requestedId !== "" ? requestedId : (reports[0]?.id ?? "");
  const selected = reports.find((report) => report.id === selectedId) ?? null;

  const run = useMutation({
    mutationFn: (request: ReportQueryRequest) => api.runReport(request),
    onSuccess: (response) => {
      setResult(response);
      setResultReportId(response.reportId);
      const outcome = isDeferredReportResult(response)
        ? "deferred"
        : response.rows.length === 0
          ? "empty"
          : "succeeded";
      auditRef.current?.({ marker: FINANCE_AUDIT_MARKERS.runReport, outcome });
    },
    onError: () => {
      setResult(null);
      setResultReportId("");
      auditRef.current?.({ marker: FINANCE_AUDIT_MARKERS.runReport, outcome: "failed" });
    },
  });

  function changeReport(nextId: string) {
    setRequestedId(nextId);
    setResult(null);
    setResultReportId("");
    run.reset();
  }

  function executeReport() {
    if (selected === null || run.isPending) return;
    setResult(null);
    setResultReportId("");
    auditRef.current?.({ marker: FINANCE_AUDIT_MARKERS.runReport, outcome: "requested" });
    run.mutate({ reportId: selected.id, period: { from: period.from, to: period.to } });
  }

  const visibleResult = result !== null && resultReportId === selectedId ? result : null;

  return (
    <section className="sup-finance__section" aria-labelledby="finance-reports-title">
      <header className="sup-finance__section-header">
        <h2 id="finance-reports-title" className="sup-finance__section-title">
          Отчёты
        </h2>
        <p className="sup-finance__section-description">
          Каталог M-053 уже отфильтрован сервером по вашим правам. Перенесённые отчёты возвращают строки,
          неперенесённые — явное состояние отсрочки.
        </p>
      </header>

      {catalogue.isPending ? (
        <FinanceStatus>Загрузка каталога отчётов…</FinanceStatus>
      ) : catalogue.isError ? (
        <FinanceErrorState
          message={CATALOGUE_ERROR}
          onRetry={() => {
            void catalogue.refetch();
          }}
        />
      ) : reports.length === 0 ? (
        <FinanceStatus>Нет доступных отчётов.</FinanceStatus>
      ) : (
        <>
          <div className="sup-finance__report-toolbar">
            <div className="sup-finance__field">
              <label className="sup-finance__label" htmlFor="finance-report-select">
                Отчёт
              </label>
              <select
                id="finance-report-select"
                className="sup-finance__select"
                value={selectedId}
                onChange={(event) => changeReport(event.target.value)}
              >
                {reports.map((report) => (
                  <option key={report.id} value={report.id}>
                    {report.title} — {reportAvailabilityLabel(report.availability)}
                  </option>
                ))}
              </select>
            </div>
            <div className="sup-finance__actions">
              <Button
                variant="primary"
                onClick={executeReport}
                disabled={selected === null || run.isPending}
              >
                {run.isPending ? "Выполняется…" : "Выполнить отчёт"}
              </Button>
            </div>
          </div>

          {selected === null ? null : (
            <p className="sup-finance__report-meta">
              Состояние: {reportAvailabilityLabel(selected.availability)} · Колонок:{" "}
              {formatCount(selected.columnCount)} · Группировок: {formatCount(selected.groupingCount)}
            </p>
          )}

          {selected !== null && selected.availability === "structured-deferral" ? (
            <FinanceNote>
              Отчёт зарегистрирован, но не перенесён: выполнение вернёт явное состояние отсрочки без строк.
            </FinanceNote>
          ) : null}

          {run.isError ? <FinanceErrorState message={RUN_ERROR} onRetry={executeReport} /> : null}

          {visibleResult === null ? null : isDeferredReportResult(visibleResult) ? (
            <DeferredResult result={visibleResult} />
          ) : (
            <PortedResult result={visibleResult} />
          )}
        </>
      )}
    </section>
  );
}
// END_CONTRACT: ReportsWorkspace

function DeferredResult({ result }: { readonly result: ReportQueryDeferred }) {
  return (
    <>
      <p className="sup-finance__report-meta" role="status" aria-live="polite">
        Отчёт не перенесён: строки не выводятся.
      </p>
      <article className="sup-finance__deferred" aria-labelledby="finance-report-deferred-title">
        <h3 id="finance-report-deferred-title" className="sup-finance__deferred-title">
          Отчёт не перенесён
        </h3>
        <p>{result.reason}</p>
        {result.blockedBy.length === 0 ? null : (
          <div>
            <p>Блокирующие условия:</p>
            <ul className="sup-finance__blocked">
              {result.blockedBy.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          </div>
        )}
        <p className="sup-finance__report-meta">
          Состояние: <code>structured-deferral</code> · Источник: <code>{result.sourcePath}</code>
        </p>
      </article>
    </>
  );
}

function PortedResult({ result }: { readonly result: ReportQuerySuccess }) {
  // M-074: dynamic report columns never change, but a resolved `<columnId>Name` value renders an
  // additional name column right after its source; rows without a name keep the exact server columns.
  const columns: FinanceTableColumn<ReportRow>[] = [];
  for (const column of result.columns) {
    columns.push({
      id: column.id,
      title: column.title,
      align: column.alignment === "right" ? "end" : "start",
      value: (row: ReportRow) => formatReportCell(column, row.values[column.id] ?? null),
    });
    const nameId = `${column.id}Name`;
    const hasName = result.rows.some((row) => typeof row.values[nameId] === "string");
    if (hasName) {
      columns.push({
        id: nameId,
        title: `${column.title} (наименование)`,
        align: "start",
        value: (row: ReportRow) => row.values[nameId] ?? EMPTY_CELL,
      });
    }
  }

  const totals: Record<string, string> = {};
  for (const column of result.columns) {
    const raw = result.totals[column.id];
    if (raw === undefined) continue;
    totals[column.id] = formatReportTotal(column, raw);
  }

  const expected = formatCount(result.page.totalRows);
  const summary =
    result.rows.length === 0
      ? "Нет строк за выбранный период."
      : `Отчёт выполнен: строк ${formatCount(result.rows.length)} из ${expected}.`;

  return (
    <>
      <p className="sup-finance__report-meta" role="status" aria-live="polite">
        {summary}
      </p>
      <p className="sup-finance__report-meta">
        Период: {formatDateOnly(result.period.fromDate)} — {formatDateOnly(result.period.toDate)} · Источник:{" "}
        <code>{result.sourcePath}</code>
      </p>
      {result.rows.length === 0 ? null : (
        <FinanceTable
          caption={result.title}
          columns={columns}
          rows={result.rows}
          rowKey={(row) => row.key.join("\u0000")}
          totals={Object.keys(totals).length === 0 ? undefined : totals}
          emptyMessage="Нет строк за выбранный период."
        />
      )}
      {result.page.hasMore ? (
        <p className="sup-finance__report-meta">
          Показаны первые {formatCount(result.rows.length)} строк; лимит страницы {formatCount(result.page.limit)}.
        </p>
      ) : null}
    </>
  );
}
