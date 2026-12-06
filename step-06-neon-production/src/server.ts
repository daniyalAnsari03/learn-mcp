import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { forTenant } from "./db";
import { compareDesigns, compareDesignsInput, compareDesignsOutput, comparisonAsText } from "./designs";
import {
  BadCursorError,
  OrderInputError,
  createOrder,
  createOrderInput,
  createOrderOutput,
  createdAsText,
  listOrders,
  listOrdersInput,
  listOrdersOutput,
  ordersAsText,
  salesSummary,
  salesSummaryInput,
  salesSummaryOutput,
  summaryAsText,
} from "./orders";
import { answerAsText, answerBusinessQuestion, businessAnswerOutput, businessQuestionInput } from "./sales";
import { describeSchema, describeSchemaOutput, schemaAsText } from "./schema-info";
import { isAdmin, orgPrefix, type MembershipStore, type Principal } from "./tenant";

/** A tool error the model can read and act on (isError), instead of a crash. */
function toolError(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

/**
 * Runs a tool's work and turns an unexpected database failure into a short,
 * safe message. Only the company prefix, the tool name and the Postgres error
 * CODE go to the Worker logs: never the error message, SQL or rows, because a
 * Postgres message can quote row values (for example a key that clashed).
 * Errors the user can fix (a bad cursor, an unknown customer) are shown as
 * they are, because we wrote those messages ourselves and they hold no rows.
 */
export async function guard<T>(orgId: string, tool: string, work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof OrderInputError) return toolError(error.message);
    if (error instanceof BadCursorError) return toolError(`${error.message} Leave cursor out to start from the first page, or pass next_cursor exactly as it was returned.`);
    const code = (error as { code?: unknown }).code;
    console.error(`[${orgPrefix(orgId)}tool:${tool}] database error`, { code: typeof code === "string" ? code : "unknown" });
    return toolError(`The sales database could not be reached, so ${tool} returned nothing. Try again in a moment.`);
  }
}

/** What the factory is told for ONE request. */
export type ServerOptions = {
  /** Who is calling and for which company: from the verified token, never from tool input. */
  principal: Principal;
  /** Where company memberships are read (D1 in production). */
  members: MembershipStore;
};

// Most tools only read, and return the same answer for the same data.
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
// create_order adds a new order: it changes data (not read-only) but never
// overwrites or deletes anything (not destructive). Calling it twice makes
// two orders (not idempotent).
const ADDS_DATA = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

/**
 * Factory: builds a brand-new MCP server for ONE request, for ONE signed-in
 * user. createMcpHandler calls this on every request, so nothing here
 * outlives the request. Sales data lives in Neon Postgres, reached through
 * Hyperdrive. EVERY database call goes through forTenant(ctx, fn), which sets
 * the caller's company for one transaction, so row-level security applies.
 * Every query is also fixed SQL filtered by the caller's company (principal.orgId).
 */
export function createServer({ principal, members }: ServerOptions): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "0.1.0",
  });

  // The tenant context for this request: only the verified company.
  const ctx = { orgId: principal.orgId };
  const company = principal.orgId;

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show how the company's sales database is designed: each table, its columns, primary key, foreign keys and constraints, and why it is split this way (third normal form). Use this when the user asks how the data is organised, what tables or columns exist, or how orders, customers and products are linked. Returns no sales figures; for numbers use answer_business_question.",
      inputSchema: z.object({}),
      outputSchema: describeSchemaOutput,
      annotations: READ_ONLY,
    },
    async () =>
      guard(company, "describe_schema", async () => {
        const schema = await forTenant(ctx, (db) => describeSchema(db), { readOnly: true });
        return { content: [{ type: "text", text: schemaAsText(schema) }], structuredContent: schema };
      }),
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer a question about the signed-in user's company sales from the database, such as revenue per month, best-selling products, best customers, revenue by category or city, average order value, repeat or quiet customers, and price changes. Pick the closest named question and, if the user names a period, a year and month. For 'last month' use the calendar month before today. Use this for any numbers about sales; use describe_schema for questions about the design.",
      inputSchema: businessQuestionInput,
      outputSchema: businessAnswerOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guard(company, "answer_business_question", async () => {
        const answer = await forTenant(ctx, (db) => answerBusinessQuestion(db, company, input), { readOnly: true });
        return { content: [{ type: "text", text: answerAsText(answer) }], structuredContent: answer };
      }),
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat spreadsheet with the normalized tables",
      description:
        "Ask the same question of the company's old flat sales spreadsheet and of the normalized (3NF) tables, and list the anomalies the spreadsheet causes, such as a customer with two different cities, a total that leaves rows out, a product with several prices, or a category spelled two ways. Use this when the user asks why the old spreadsheet was wrong, why normalization matters, or why two reports disagree.",
      inputSchema: compareDesignsInput,
      outputSchema: compareDesignsOutput,
      annotations: READ_ONLY,
    },
    async ({ question }) =>
      guard(company, "compare_designs", async () => {
        const result = await forTenant(ctx, (db) => compareDesigns(db, company, question), { readOnly: true });
        return { content: [{ type: "text", text: comparisonAsText(result) }], structuredContent: result };
      }),
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the signed-in user's company orders, newest first, one page at a time, with optional filters: a date range (from, to), a customer (name or email contains), and a product (name contains). Each order shows its date, id, customer, number of lines, units and total, and the answer says how many orders match in all. If next_cursor is not null, call again with the same filters and cursor set to it for the next page. Use this to look up or browse orders; for totals use get_sales_summary.",
      inputSchema: listOrdersInput,
      outputSchema: listOrdersOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guard(company, "list_orders", async () => {
        const result = await forTenant(ctx, (db) => listOrders(db, company, input), { readOnly: true });
        return { content: [{ type: "text", text: ordersAsText(result) }], structuredContent: result };
      }),
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Totals of the signed-in user's company sales (orders, units, revenue) grouped by month, by product or by customer, optionally inside a date range. Returns the top groups (months newest first, products and customers by revenue) plus totals over everything. Product and customer groups include their id, which create_order needs. Use this for 'how much did we sell', 'best products this year' or 'revenue per month'.",
      inputSchema: salesSummaryInput,
      outputSchema: salesSummaryOutput,
      annotations: READ_ONLY,
    },
    async (input) =>
      guard(company, "get_sales_summary", async () => {
        const result = await forTenant(ctx, (db) => salesSummary(db, company, input), { readOnly: true });
        return { content: [{ type: "text", text: summaryAsText(result) }], structuredContent: result };
      }),
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a NEW order for the signed-in user's company: one existing customer and 1 to 20 existing products with quantities. Each line's price is today's catalog price, copied in automatically (you cannot set a price). The order and all its lines are saved together or not at all. Find ids first with get_sales_summary (group_by customer or product). Only call this when the user clearly asks to create or record an order, and confirm the customer, products and quantities with them first; calling it twice creates two orders.",
      inputSchema: createOrderInput,
      outputSchema: createOrderOutput,
      annotations: ADDS_DATA,
    },
    async (input) =>
      guard(company, "create_order", async () => {
        // A read-write transaction: the header and every line commit together, or none do.
        const order = await forTenant(ctx, (db) => createOrder(db, company, input));
        return { content: [{ type: "text", text: createdAsText(order) }], structuredContent: order };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company, with their name, email and role (admin or member). Only company admins may use this; a member gets a clear 'not allowed' error. Takes no input: the company is always the one the user connected with.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            userId: z.string().describe("The person's user ID."),
            name: z.string().describe("The person's name."),
            email: z.string().describe("The person's email."),
            role: z.string().describe("Their role in the company: admin or member."),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async () => {
      // The role was read from the membership table at the start of THIS request.
      if (!isAdmin(principal.role)) {
        return toolError("Not allowed (403): only company admins can list company members. Ask an admin of your company.");
      }
      try {
        const list = await members.listMembers(principal.orgId);
        return {
          content: [{ type: "text" as const, text: `${list.length} member(s).\n${list.map((m) => `- ${m.name} <${m.email}> (${m.role})`).join("\n")}` }],
          structuredContent: { members: list },
        };
      } catch (error) {
        console.error("[list_company_members] auth database error", error);
        return toolError("The member list could not be read. Try again in a moment.");
      }
    },
  );

  return server;
}
