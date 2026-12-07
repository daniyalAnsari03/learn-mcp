// SalesChart: draws the result of get_sales_summary as a bar chart (plain
// SVG, no chart library, so the page stays small). Months are drawn oldest to
// newest, left to right; products and customers as horizontal bars, biggest
// first. A table under the chart gives the same numbers for screen readers.

import { mount, money, Styles, useWidget } from "./shared";

type Group = { key: string; id: number | null; orders: number; units: number; revenue: number };
type Summary = { group_by: "month" | "product" | "customer"; groups: Group[]; totals: { orders: number; units: number; revenue: number }; more_groups: number };

const TITLES = { month: "Revenue by month", product: "Revenue by product", customer: "Revenue by customer" } as const;

function MonthBars({ groups }: { groups: Group[] }) {
  const bars = [...groups].reverse(); // the tool gives newest first; a chart reads left to right
  const max = Math.max(1, ...bars.map((g) => g.revenue));
  const w = 560, h = 220, pad = 28, gap = 6;
  const bw = Math.max(4, (w - pad * 2) / bars.length - gap);
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label="Revenue by month bar chart">
      {bars.map((g, i) => {
        const bh = ((h - pad * 2) * g.revenue) / max;
        const x = pad + i * (bw + gap);
        return (
          <g key={g.key}>
            <rect className="bar" x={x} y={h - pad - bh} width={bw} height={bh} rx={2}>
              <title>{`${g.key}: ${money(g.revenue)}`}</title>
            </rect>
            <text className="axis" x={x + bw / 2} y={h - pad + 14} textAnchor="middle">{g.key.slice(2)}</text>
          </g>
        );
      })}
      <text className="axis" x={pad} y={pad - 10}>max {money(max)}</text>
    </svg>
  );
}

function RankBars({ groups }: { groups: Group[] }) {
  const max = Math.max(1, ...groups.map((g) => g.revenue));
  const row = 24, label = 170, w = 560;
  return (
    <svg viewBox={`0 0 ${w} ${groups.length * row + 4}`} width="100%" role="img" aria-label="Revenue ranking bar chart">
      {groups.map((g, i) => {
        const bw = ((w - label - 80) * g.revenue) / max;
        return (
          <g key={`${g.key}-${i}`} transform={`translate(0 ${i * row})`}>
            {/* SVG <text> content is text, never HTML. */}
            <text className="axis" x={label - 6} y={16} textAnchor="end">{g.key.length > 26 ? `${g.key.slice(0, 25)}…` : g.key}</text>
            <rect className="bar" x={label} y={4} width={bw} height={16} rx={2} />
            <text className="axis" x={label + bw + 6} y={16}>{money(g.revenue)}</text>
          </g>
        );
      })}
    </svg>
  );
}

function SalesChart() {
  const { data, error } = useWidget<Summary>("SalesChart");
  if (error) return <div className="wrap"><Styles /><div className="error" role="alert">{error}</div></div>;
  if (!data) return <div className="wrap"><Styles /><div className="muted">Loading sales…</div></div>;
  return (
    <div className="wrap">
      <Styles />
      <h2>{TITLES[data.group_by]}</h2>
      <div className="muted">
        Total {money(data.totals.revenue)} from {data.totals.orders} orders
        {data.more_groups > 0 ? ` · ${data.more_groups} more not shown` : ""}
      </div>
      {data.groups.length === 0 ? (
        <p className="muted">No sales in this period.</p>
      ) : data.group_by === "month" ? (
        <MonthBars groups={data.groups} />
      ) : (
        <RankBars groups={data.groups} />
      )}
      <details>
        <summary className="muted">Show the numbers</summary>
        <table>
          <thead>
            <tr><th scope="col">{data.group_by}</th><th scope="col" className="num">Orders</th><th scope="col" className="num">Units</th><th scope="col" className="num">Revenue</th></tr>
          </thead>
          <tbody>
            {data.groups.map((g, i) => (
              <tr key={`${g.key}-${i}`}><td>{g.key}</td><td className="num">{g.orders}</td><td className="num">{g.units}</td><td className="num">{money(g.revenue)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

mount(<SalesChart />);
