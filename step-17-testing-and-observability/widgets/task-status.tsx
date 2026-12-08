// TaskStatus: the screen for generate_sales_report and get_report_status.
// While the report runs it shows the current stage and asks get_report_status
// again every 3 seconds ITSELF (app.callServerTool), through the host, with the
// user's own token: the server re-checks company and ownership on every call.
// When the report is computed it shows the totals and the best months.
// The widget never sends a company or user id, only the report_id it was given.

import { useEffect, useState } from "react";
import { mount, money, Styles, textOf, useWidget, type ToolResult } from "./shared";

type Summary = {
  orders: number;
  units: number;
  revenue: number;
  months: { month: string; orders: number; revenue: number }[];
  top_products: { name: string; revenue: number }[];
  top_customers: { name: string; revenue: number }[];
};
type Status = {
  report_id: string;
  year: number;
  first_year: number;
  status: string;
  finished: boolean;
  stage: string;
  error: string | null;
  size_lines: number | null;
  summary: Summary | null;
};
type Started = { report_id: string; status: "running"; year: number; first_year: number };

const POLL_MS = 3000;
/** Stop checking after 10 minutes, so a forgotten page does not poll forever. */
const MAX_POLLS = 200;

function TaskStatus() {
  const { app, data, error } = useWidget<Status | Started>("TaskStatus");
  const [status, setStatus] = useState<Status | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  // The first result: generate_sales_report gives only the id; get_report_status gives the status.
  useEffect(() => {
    if (data && "stage" in data) setStatus(data);
  }, [data]);

  const id = data?.report_id ?? null;
  const going = !status || status.status === "running" || status.status === "confirming";
  useEffect(() => {
    if (!app || !id || !going) return;
    let polls = 0;
    const timer = setInterval(async () => {
      if (++polls > MAX_POLLS) return clearInterval(timer);
      try {
        const r = (await app.callServerTool({ name: "get_report_status", arguments: { report_id: id } })) as ToolResult;
        if (r.isError) setPollError(textOf(r));
        else setStatus(r.structuredContent as Status);
      } catch (e) {
        setPollError(`Could not check the report: ${(e as Error).message}`);
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [app, id, going]);

  if (error) return <div className="wrap"><Styles /><div className="error" role="alert">{error}</div></div>;
  if (!data) return <div className="wrap"><Styles /><div className="muted">Starting the report…</div></div>;
  const s = status;
  const period = s ? (s.first_year === s.year ? `${s.year}` : `${s.first_year}–${s.year}`) : "";
  return (
    <div className="wrap">
      <Styles />
      <h2>Sales report {data.report_id} {period}</h2>
      {!s ? (
        <div className="muted" aria-live="polite">Started. Checking progress…</div>
      ) : (
        <div className="muted" aria-live="polite">
          {s.status} · {s.stage}
          {s.status === "confirming" && s.size_lines !== null ? ` · ${s.size_lines} order lines to read` : ""}
        </div>
      )}
      {s?.error && <div className="error" role="alert">{s.error}</div>}
      {pollError && <div className="error" role="alert">{pollError}</div>}
      {s?.summary && (
        <>
          <p>
            Revenue <strong>{money(s.summary.revenue)}</strong> from {s.summary.orders} orders ({s.summary.units} units).
            {s.status === "awaiting_approval" ? " Waiting for a company admin to approve it." : ""}
          </p>
          <table>
            <thead>
              <tr><th scope="col">Month</th><th scope="col" className="num">Orders</th><th scope="col" className="num">Revenue</th></tr>
            </thead>
            <tbody>
              {s.summary.months.map((m) => (
                <tr key={m.month}><td>{m.month}</td><td className="num">{m.orders}</td><td className="num">{money(m.revenue)}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="muted">
            Top product: {s.summary.top_products[0]?.name ?? "none"} · Top customer: {s.summary.top_customers[0]?.name ?? "none"}
          </p>
        </>
      )}
    </div>
  );
}

mount(<TaskStatus />);
