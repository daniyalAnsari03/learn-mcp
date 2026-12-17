import { z } from "zod";
import { listOrdersOutput, salesSummaryOutput } from "./orders";
import { orderFormOutput } from "./order-form";
import { reportStatusOutput } from "./reports";

const panels = z.array(z.enum(["kpi", "chart", "table", "form", "draft", "import", "report"]))
  .min(1).max(4).refine(items => new Set(items).size === items.length, "Choose each panel once.");
const range = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });

export const dashboardInput = z.strictObject({
  ...range.shape,
  panels: panels.describe("One to four approved panels in display order. Use kpi for headline figures, chart for rankings or trends, table for recent orders."),
  group_by: z.enum(["month", "customer", "product"]).default("month"),
}).refine(args => !args.from || !args.to || args.from <= args.to, "Start date must precede or equal end date.");

export const dashboardOutput = z.object({
  panels,
  range,
  totals: salesSummaryOutput.shape.totals.optional(),
  chart: salesSummaryOutput.optional(),
  table: listOrdersOutput.optional(),
  form: orderFormOutput.optional(),
  draft: z.string().optional(),
  import: z.string().optional(),
  report: reportStatusOutput.optional(),
});
export type Dashboard = z.output<typeof dashboardOutput>;
