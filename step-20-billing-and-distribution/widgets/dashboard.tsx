import { mount, money, Styles, useWidget } from "./shared";
import { SalesChart, type Summary } from "./sales-chart-view";
import { OrdersTable, type Page } from "./orders-table-view";
import { OrderForm, type Choices } from "./order-form-view";
import { TaskStatus, type Status } from "./task-status-view";

type Dashboard = {
  panels: ("kpi" | "chart" | "table" | "form" | "draft" | "import" | "report")[];
  range: { from?: string; to?: string };
  totals?: Summary["totals"];
  chart?: Summary;
  table?: Page;
  form?: Choices;
  draft?: string;
  import?: string;
  report?: Status;
};

function KpiCards({ data }: { data: Summary["totals"] }) {
  return <dl className="metrics">
    <div><dt>Revenue · PKR</dt><dd>{money(data.revenue)}</dd></div>
    <div><dt>Orders</dt><dd>{data.orders.toLocaleString()}</dd></div>
    <div><dt>Units sold</dt><dd>{data.units.toLocaleString()}</dd></div>
  </dl>;
}

function DashboardView() {
  const { data, app, error } = useWidget<Dashboard>("Sales dashboard");
  if (error) return <div role="alert">{error}</div>;
  if (!data) return <p role="status">Loading dashboard…</p>;
  const { from, to } = data.range;
  const period = from || to ? [from ?? "First sale", to ?? "Latest sale"].join(" – ") : "All dates";
  const host = { app, error: null, input: null };

  function render(panel: Dashboard["panels"][number], result: Dashboard) {
    switch (panel) {
      case "kpi": return result.totals && <KpiCards data={result.totals} />;
      case "chart": return result.chart && <SalesChart {...host} data={result.chart} />;
      case "table": return result.table && <OrdersTable {...host} data={result.table} input={{ ...result.range, page_size: 5 }} />;
      case "form": return result.form && <OrderForm {...host} data={result.form} />;
      case "report": return result.report
        ? <TaskStatus {...host} data={result.report} />
        : <div className="wrap">No reports started yet.</div>;
      case "draft":
      case "import":
        return <div className="wrap">
          <h2>{panel === "draft" ? "My draft order" : "Latest import"}</h2>
          <div className="detail">{result[panel]}</div>
        </div>;
    }
  }

  return <main className="dashboard">
    <Styles />
    {data.panels.some(p => ["kpi", "chart", "table"].includes(p)) &&
      <header><h2>Sales overview</h2><span className="muted">{period}</span></header>}
    {data.panels.map(panel => <section key={panel + period + (data.report?.report_id ?? "")}>
      {render(panel, data)}
    </section>)}
  </main>;
}

mount(<DashboardView />);
