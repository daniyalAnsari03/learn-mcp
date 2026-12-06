// OrdersTable: shows the result of list_orders as a table.
// "Next page" calls list_orders again FROM the widget (app.callServerTool),
// with the same filters the model used and the next_cursor. The call goes
// through the host to our /mcp endpoint with the user's own token, so the
// server checks the company again on every page.

import { useState } from "react";
import { mount, money, Styles, textOf, useWidget, type ToolResult } from "./shared";

type Order = { order_id: string; order_date: string; customer: string; city: string; lines: number; units: number; total: number };
type Page = { orders: Order[]; next_cursor: string | null; matching: { orders: number; revenue: number } };

function OrdersTable() {
  const { app, input, data, error } = useWidget<Page>("OrdersTable");
  // Pages loaded by the widget itself replace the model's first page.
  const [page, setPage] = useState<Page | null>(null);
  const [pageNo, setPageNo] = useState(1);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  const shown = page ?? data;

  async function nextPage() {
    if (!app || !shown?.next_cursor) return;
    setBusy(true);
    setMoreError(null);
    try {
      // Same filters as the model's call, plus the cursor. Never a company id:
      // the server takes the company from the verified token.
      const args = { ...(input ?? {}), cursor: shown.next_cursor };
      const result = (await app.callServerTool({ name: "list_orders", arguments: args })) as ToolResult;
      if (result.isError) setMoreError(textOf(result));
      else {
        setPage(result.structuredContent as Page);
        setPageNo((n) => n + 1);
      }
    } catch (e) {
      setMoreError(`Could not load the next page: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  if (error) return <div className="wrap"><Styles /><div className="error" role="alert">{error}</div></div>;
  if (!shown) return <div className="wrap"><Styles /><div className="muted">Loading orders…</div></div>;

  return (
    <div className="wrap">
      <Styles />
      <h2>Orders</h2>
      <div className="muted">
        {shown.matching.orders} matching orders, total {money(shown.matching.revenue)} · page {pageNo}
      </div>
      {shown.orders.length === 0 ? (
        <p className="muted">No orders match these filters.</p>
      ) : (
        <table>
          <caption className="muted" style={{ textAlign: "left" }}>Newest first</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Order</th>
              <th scope="col">Customer</th>
              <th scope="col" className="num">Units</th>
              <th scope="col" className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {shown.orders.map((o) => (
              <tr key={o.order_id}>
                <td>{o.order_date}</td>
                <td>{o.order_id}</td>
                {/* Rendered as text by React: safe even if the name holds HTML. */}
                <td>{o.customer}<div className="muted">{o.city}</div></td>
                <td className="num">{o.units}</td>
                <td className="num">{money(o.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row">
        {shown.next_cursor && (
          <button onClick={nextPage} disabled={busy || !app}>{busy ? "Loading…" : "Next page"}</button>
        )}
        {moreError && <span className="error" role="alert">{moreError}</span>}
      </div>
    </div>
  );
}

mount(<OrdersTable />);
