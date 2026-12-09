// OrderForm: the screen for show_order_form. The tool sends this company's
// customers and products; the user picks a customer, products and quantities,
// and the widget calls create_order ITSELF through the host
// (app.callServerTool). The model is not in the loop for that call, but the
// server is: the call carries the user's token, and the server takes the
// company from it, re-checks membership and validates every id again.
// The widget never sends a company id or a price.

import { useState } from "react";
import { mount, money, Styles, textOf, useWidget, type ToolResult } from "./shared";

type Choices = {
  customers: { customer_id: number; name: string; city: string }[];
  products: { product_id: number; name: string; price: number }[];
};
type Created = { order_id: string; total: number; customer: { name: string } };
type Line = { product_id: number; quantity: number };

const MAX_LINES = 20; // create_order accepts 1 to 20 lines

function OrderForm() {
  const { app, data, error } = useWidget<Choices>("OrderForm");
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[]>([{ product_id: 0, quantity: 1 }]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: true; order: Created } | { ok: false; text: string } | null>(null);

  if (error) return <div className="wrap"><Styles /><div className="error" role="alert">{error}</div></div>;
  if (!data) return <div className="wrap"><Styles /><div className="muted">Loading the form…</div></div>;

  const priceOf = (id: number) => data.products.find((p) => p.product_id === id)?.price ?? 0;
  const filled = lines.filter((l) => l.product_id > 0 && l.quantity >= 1);
  const estimate = filled.reduce((sum, l) => sum + priceOf(l.product_id) * l.quantity, 0);
  const canSubmit = !!app && !busy && customerId !== null && filled.length > 0 && result?.ok !== true;

  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function submit() {
    if (!app || customerId === null) return;
    setBusy(true);
    setResult(null);
    try {
      const r = (await app.callServerTool({
        name: "create_order",
        arguments: { customer_id: customerId, items: filled },
      })) as ToolResult;
      if (r.isError) setResult({ ok: false, text: textOf(r) });
      else {
        const order = r.structuredContent as Created;
        setResult({ ok: true, order });
        // Tell the model quietly, so it knows the order exists if the user asks about it.
        void app.updateModelContext({ content: [{ type: "text", text: `The user created order ${order.order_id} for ${order.customer.name} (total ${order.total}) using the order form.` }] }).catch(() => {});
      }
    } catch (e) {
      setResult({ ok: false, text: `The order was not sent: ${(e as Error).message}` });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="wrap">
      <Styles />
      <h2>New order</h2>
      <div className="muted">Prices are today's catalog prices; the server sets them.</div>
      <div className="row">
        <label htmlFor="customer">Customer</label>
        <select id="customer" value={customerId ?? ""} onChange={(e) => setCustomerId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">Choose a customer…</option>
          {data.customers.map((c) => (
            <option key={c.customer_id} value={c.customer_id}>{c.name} ({c.city})</option>
          ))}
        </select>
      </div>
      {lines.map((line, i) => (
        <div className="row" key={i}>
          <select aria-label={`Product ${i + 1}`} value={line.product_id || ""} onChange={(e) => setLine(i, { product_id: Number(e.target.value) || 0 })}>
            <option value="">Choose a product…</option>
            {data.products.map((p) => (
              <option key={p.product_id} value={p.product_id}>{p.name} ({money(p.price)})</option>
            ))}
          </select>
          <input
            aria-label={`Quantity ${i + 1}`}
            type="number"
            min={1}
            max={10000}
            value={line.quantity}
            style={{ width: 90 }}
            onChange={(e) => setLine(i, { quantity: Math.max(1, Math.min(10000, Math.floor(Number(e.target.value) || 1))) })}
          />
          {lines.length > 1 && <button onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>Remove</button>}
        </div>
      ))}
      <div className="row">
        <button onClick={() => setLines((ls) => [...ls, { product_id: 0, quantity: 1 }])} disabled={lines.length >= MAX_LINES}>Add product</button>
        <span className="muted">Estimated total: {money(estimate)}</span>
      </div>
      <div className="row">
        <button className="primary" onClick={submit} disabled={!canSubmit}>{busy ? "Creating…" : "Create order"}</button>
      </div>
      <div aria-live="polite">
        {result?.ok === true && <div className="ok">Created order {result.order.order_id} for {result.order.customer.name}, total {money(result.order.total)}.</div>}
        {result?.ok === false && <div className="error" role="alert">{result.text}</div>}
      </div>
    </div>
  );
}

mount(<OrderForm />);
