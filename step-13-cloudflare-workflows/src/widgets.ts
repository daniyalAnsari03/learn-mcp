// The MCP Apps widgets: three fixed screens the model can pick from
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
  ordersTable: "ui://learn-mcp/orders-table.html",
  salesChart: "ui://learn-mcp/sales-chart.html",
  orderForm: "ui://learn-mcp/order-form.html",
} as const;

const SOURCES: Record<keyof typeof WIDGETS, { file: keyof typeof pages; title: string; description: string }> = {
  ordersTable: { file: "orders-table", title: "Orders table", description: "A table of the company's orders, with a Next page button. Shown with list_orders." },
  salesChart: { file: "sales-chart", title: "Sales chart", description: "A bar chart of sales totals by month, product or customer. Shown with get_sales_summary." },
  orderForm: { file: "order-form", title: "Order form", description: "A form to create a new order. Shown with show_order_form; it calls create_order." },
};

/** `_meta` for a tool whose result is shown in a widget. */
export function widgetMeta(uri: string) {
  return { ui: { resourceUri: uri } };
}

/** Registers the three ui:// resources on this request's server. */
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
