import { beforeAll, expect, it } from "vitest";
import cases from "../evals/dashboard.json";
import { callTool, newUserWithSales, rpcRaw, type TestUser } from "./helpers";
import { WIDGETS } from "../src/widgets";

// Replay the expected calls. Only a real client can evaluate model choice.
let user: TestUser;
const links = new Map<string, string>();
beforeAll(async () => {
  user = await newUserWithSales("dashboard-eval");
  const listed = await rpcRaw("tools/list", {}, user.token);
  for (const tool of listed.body.result!.tools) {
    if (tool._meta?.ui) links.set(tool.name, tool._meta.ui.resourceUri);
  }
});

const pages: Record<string, string> = {
  show_sales_dashboard: WIDGETS.dashboard,
  list_orders: WIDGETS.ordersTable,
  get_sales_summary: WIDGETS.salesChart,
  show_order_form: WIDGETS.orderForm,
};

it.each(cases)("$id $prompt", async ({ tool, panels, args }) => {
  expect(links.get(tool)).toBe(pages[tool]);
  const { result, error } = await callTool(user, tool, args);
  expect(error).toBeUndefined();
  expect(result?.isError).toBeUndefined();
  expect(result?.content?.[0]?.text).toBeTruthy();
  expect(JSON.stringify(result).length).toBeLessThan(130_000);
  if (tool === "show_sales_dashboard") {
    const data = result!.structuredContent;
    expect(data.panels).toEqual(panels);
    for (const panel of panels) {
      if (panel === "report") {
        expect(result!.content![0]!.text).toContain("not started any report");
      } else {
        expect(data[panel === "kpi" ? "totals" : panel]).toBeDefined();
      }
    }
    if (args.group_by) expect(data.chart.group_by).toBe(args.group_by);
  }
});
