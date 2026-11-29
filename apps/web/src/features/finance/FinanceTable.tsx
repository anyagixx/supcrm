/**
 * Accessible data table for M-070. Every table has a visible caption, column scope headers,
 * a row-scope "Итого" cell in the footer and end-aligned numeric cells with tabular figures.
 */
import { EMPTY_CELL } from "./model";

export interface FinanceTableColumn<TRow> {
  readonly id: string;
  readonly title: string;
  readonly align?: "start" | "end" | undefined;
  readonly value: (row: TRow) => string;
}

export interface FinanceTableProps<TRow> {
  readonly caption: string;
  readonly columns: readonly FinanceTableColumn<TRow>[];
  readonly rows: readonly TRow[];
  readonly rowKey: (row: TRow) => string;
  /** Pre-formatted footer cells keyed by column id; omit for a table without totals. */
  readonly totals?: Readonly<Record<string, string>> | undefined;
  readonly totalsLabel?: string | undefined;
  readonly emptyMessage: string;
}

// START_CONTRACT: FinanceTable
/** Render exact pre-formatted strings; missing values become an em dash, never a zero. */
export function FinanceTable<TRow>({
  caption,
  columns,
  rows,
  rowKey,
  totals,
  totalsLabel = "Итого",
  emptyMessage,
}: FinanceTableProps<TRow>) {
  if (rows.length === 0) {
    return (
      <p className="sup-finance__state" role="status" aria-live="polite">
        {emptyMessage}
      </p>
    );
  }

  return (
    <div className="sup-finance__table-wrapper">
      <table className="sup-finance__table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                className={column.align === "end" ? "sup-finance__cell--end" : undefined}
              >
                {column.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => (
                <td
                  key={column.id}
                  className={column.align === "end" ? "sup-finance__cell--end" : undefined}
                >
                  {column.value(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {totals === undefined ? null : (
          <tfoot>
            <tr>
              {columns.map((column, index) =>
                index === 0 ? (
                  <th key={column.id} scope="row">
                    {totalsLabel}
                  </th>
                ) : (
                  <td
                    key={column.id}
                    className={column.align === "end" ? "sup-finance__cell--end" : undefined}
                  >
                    {totals[column.id] ?? EMPTY_CELL}
                  </td>
                ),
              )}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
// END_CONTRACT: FinanceTable
