// START_CONTRACT: KpiCard
/**
 * Role-specific KPI card. The metric set, label, hint and scale come from the dump's form
 * definitions in model.ts; the value is formatted exactly and is never recomputed here.
 */
import { formatDecimal, type KpiCardModel } from "./model";

export interface KpiCardProps {
  readonly metric: KpiCardModel;
}

export function KpiCard({ metric }: KpiCardProps) {
  const value = formatDecimal(metric.value, metric.scale);
  return (
    <article className="sup-card sup-kpi" aria-label={metric.label}>
      <h3 className="sup-kpi__label">{metric.label}</h3>
      <p className="sup-kpi__value">{value}</p>
      {metric.hint.length > 0 ? <p className="sup-kpi__hint">{metric.hint}</p> : null}
    </article>
  );
}
// END_CONTRACT: KpiCard
