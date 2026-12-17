// The MCP Apps widgets: approved panels and screens the model can pick from
// (book lesson 20.10). Each one is a ui:// resource holding a self-contained
// HTML page (React + the ext-apps SDK, inlined by scripts/build-widgets.ts).
// A tool points to its screen with _meta.ui.resourceUri; hosts without
// MCP Apps ignore that and use the tool's text answer instead.
//
// The pages hold NO data. Data reaches a page only as a tool result, through
// the host, from a tool that took the company from the verified token.

import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Built by `npm run build:widgets` (git-ignored build output).
import pages from "../dist/widgets.json";

/** The ui:// address of each widget. */
export const WIDGETS = {
  dashboard: "ui://learn-mcp/dashboard.html",
  ordersTable: "ui://learn-mcp/orders-table.html",
  salesChart: "ui://learn-mcp/sales-chart.html",
  orderForm: "ui://learn-mcp/order-form.html",
  // Step 14: progress of a sales report, then the finished report.
  taskStatus: "ui://learn-mcp/task-status.html",
  // Step 20: plan and usage, with an upgrade button that opens OUTSIDE the chat.
  myPlan: "ui://learn-mcp/my-plan.html",
} as const;

const SOURCES: Record<keyof typeof WIDGETS, { file: keyof typeof pages; title: string; description: string }> = {
  dashboard: { file: "dashboard", title: "Sales dashboard", description: "Sales metrics, charts, orders, form and personal work selected for the request." },
  ordersTable: { file: "orders-table", title: "Orders table", description: "A table of the company's orders, with a Next page button. Shown with list_orders." },
  salesChart: { file: "sales-chart", title: "Sales chart", description: "A bar chart of sales totals by month, product or customer. Shown with get_sales_summary." },
  orderForm: { file: "order-form", title: "Order form", description: "A form to create a new order. Shown with show_order_form; it calls create_order." },
  taskStatus: { file: "task-status", title: "Report status", description: "Progress of a sales report, then its totals. Shown with generate_sales_report and get_report_status; it checks get_report_status itself while the report runs." },
  myPlan: { file: "my-plan", title: "My plan", description: "The company's plan and this month's usage. Shown with get_my_plan. No checkout: an upgrade opens outside the chat." },
};

/** `_meta` for a tool whose result is shown in a widget. */
export function widgetMeta(uri: string) {
  return { ui: { resourceUri: uri } };
}

/** Registers the ui:// resources on this request's server. */
export function registerWidgets(server: McpServer): void {
  for (const [key, w] of Object.entries(SOURCES) as [keyof typeof WIDGETS, (typeof SOURCES)[keyof typeof WIDGETS]][]) {
    const uri = WIDGETS[key];
    registerAppResource(server, w.title, uri, { description: w.description }, async () => ({
      contents: [
        {
          uri,
          mimeType: RESOURCE_MIME_TYPE,
          text: pages[w.file],
          _meta: {
            ui: {
              // Empty lists: the page may load nothing from outside and call
              // no outside server. Everything it needs is inline, and live
              // data comes only through tool calls via the host.
              csp: { connectDomains: [], resourceDomains: [] },
              prefersBorder: true,
            },
          },
        },
      ],
    }));
  }
}
