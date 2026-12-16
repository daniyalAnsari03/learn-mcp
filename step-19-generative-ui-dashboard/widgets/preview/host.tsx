// A tiny TEST HOST for the widgets (book: MCP Apps field guide F1, "Testing a
// page"). It plays the part of Claude or ChatGPT: it puts each widget page in
// a sandboxed iframe, talks to it with the standard AppBridge, sends sample
// tool results, answers the widget's tool calls with fake data, and can switch
// light/dark theme and send an error. No server, no sign-in, no real data.
//
//   npm run preview:widgets   then open http://localhost:8790
//
// Dev only: this file is never served by the Worker.

import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";

declare const PAGES: Record<string, string>; // injected by scripts/preview-widgets.ts

const orders = (start: number) =>
  Array.from({ length: 5 }, (_, i) => ({
    order_id: `SO-${start + i}`,
    order_date: `2026-11-${String(28 - i).padStart(2, "0")}`,
    customer_id: i + 1,
    // A hostile name: must show as text, never run.
    customer: i === 0 ? `<img src=x onerror="document.body.dataset.xss='ran'">` : `Ayesha Traders ${i}`,
    city: "Karachi",
    lines: 2,
    units: 10 + i,
    total: 12500 + i * 1000,
  }));

const SAMPLES: Record<string, { input: Record<string, unknown>; result: unknown }> = {
  "orders-table": { input: { from: "2026-11-01" }, result: { orders: orders(1001), next_cursor: "page-2", matching: { orders: 10, revenue: 140000 } } },
  "sales-chart": {
    input: { group_by: "month" },
    result: {
      group_by: "month",
      groups: ["2026-11", "2026-10", "2026-09", "2026-08", "2026-07", "2026-06"].map((key, i) => ({ key, id: null, orders: 20 - i, units: 200 - i * 10, revenue: 300000 - i * 25000 })),
      totals: { orders: 105, units: 1050, revenue: 1425000 },
      more_groups: 0,
    },
  },
  "order-form": {
    input: {},
    result: {
      customers: [{ customer_id: 1, name: "Ayesha Traders", city: "Karachi" }, { customer_id: 2, name: "Bilal Stores", city: "Lahore" }],
      products: [{ product_id: 1, name: "Basmati Rice 5kg", price: 2400 }, { product_id: 2, name: "Cooking Oil 1L", price: 650 }],
    },
  },
};

SAMPLES.dashboard = {
  input: { panels: ["kpi", "chart", "table", "form"] },
  result: {
    panels: ["kpi", "chart", "table", "form"],
    range: { from: "2026-06-01", to: "2026-11-30" },
    totals: { orders: 105, units: 1050, revenue: 1425000 },
    chart: SAMPLES["sales-chart"]!.result,
    table: { orders: orders(1001), next_cursor: "page-2", matching: { orders: 105, revenue: 1425000 } },
    form: SAMPLES["order-form"]!.result,
  },
};

const log = (line: string) => {
  const el = document.getElementById("log")!;
  el.textContent = `${new Date().toLocaleTimeString()} ${line}\n${el.textContent}`;
};

let theme: "light" | "dark" = "light";
const bridges: AppBridge[] = [];

async function fakeTool(name: string, args: Record<string, unknown>) {
  log(`widget called ${name} ${JSON.stringify(args)}`);
  if (name === "list_orders") {
    return { content: [{ type: "text" as const, text: "page 2" }], structuredContent: { orders: orders(1006), next_cursor: null, matching: { orders: 10, revenue: 140000 } } };
  }
  if (name === "create_order") {
    if (args.customer_id === 2) return { content: [{ type: "text" as const, text: "Customer 2 was not found. (sample error)" }], isError: true };
    return { content: [{ type: "text" as const, text: "Created SO-TEST" }], structuredContent: { order_id: "SO-TEST", order_date: "2026-12-06", customer: { customer_id: 1, name: "Ayesha Traders", city: "Karachi" }, lines: [], total: 4800 } };
  }
  return { content: [{ type: "text" as const, text: `Unknown tool ${name}` }], isError: true };
}

async function show(name: string, mode: "ok" | "error") {
  const frame = document.createElement("iframe");
  // The same kind of sandbox the real hosts use: scripts yes, same-origin no.
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.srcdoc = PAGES[name]!;
  frame.title = name;
  frame.dataset.widget = name;
  const box = document.createElement("section");
  box.innerHTML = `<h3></h3>`;
  box.querySelector("h3")!.textContent = `${name} (${mode})`;
  box.append(frame);
  document.getElementById("frames")!.append(box);
  await new Promise((r) => frame.addEventListener("load", r, { once: true }));

  const bridge = new AppBridge(null, { name: "test-host", version: "1.0.0" }, { serverTools: {}, updateModelContext: { text: {} }, message: { text: {} } }, { hostContext: { theme } });
  bridge.oncalltool = async (params) => fakeTool(params.name, (params.arguments ?? {}) as Record<string, unknown>);
  bridge.onupdatemodelcontext = async (params) => (log(`model context: ${JSON.stringify(params)}`), {});
  bridge.onsizechange = ({ height }) => { if (height) frame.style.height = `${height}px`; };
  const sample = SAMPLES[name]!;
  bridge.oninitialized = () => {
    void bridge.sendToolInput({ arguments: sample.input });
    void bridge.sendToolResult(
      mode === "ok"
        ? { content: [{ type: "text", text: "sample" }], structuredContent: sample.result as Record<string, unknown> }
        : { content: [{ type: "text", text: "The sales database could not be reached, so the tool returned nothing. Try again in a moment." }], isError: true },
    );
    log(`${name}: sent ${mode} result`);
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
  bridges.push(bridge);
}

document.getElementById("theme")!.addEventListener("click", () => {
  theme = theme === "light" ? "dark" : "light";
  document.documentElement.style.colorScheme = theme;
  for (const b of bridges) void b.sendHostContextChange({ theme });
  log(`theme -> ${theme}`);
});

for (const name of Object.keys(SAMPLES)) await show(name, "ok");
await show("orders-table", "error");
