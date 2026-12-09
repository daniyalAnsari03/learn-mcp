// npm run evals            -> both parts below, results in evals/results-automated.md
// npm run evals -- choice  -> part 1 only
// npm run evals -- live    -> part 2 only
//
// Step 17: the AUTOMATED eval run, through the Claude API. It needs, in the
// git-ignored .dev.vars:
//   ANTHROPIC_API_KEY    a Claude API key (each run costs a little; see evals/README.md)
//   EVALS_SERVER_URL     the deployed (staging) /mcp URL
//   EVALS_ACCESS_TOKEN   an OAuth access token for that server (evals/README.md says how to get one)
//
// PART 1, choice only: reads the tool definitions from the server's real
// tools/list, sends each of the 30 prompts to Claude with those definitions,
// and records WHICH tool and arguments Claude chooses. Nothing is run: the
// tool calls are only read from the response's tool_use blocks.
//
// PART 2, a short live run: the READ-ONLY prompts only, with the server
// attached through the Claude API's MCP connector, so the tools really run
// (as the signed-in user of the token). Write tools are kept out on purpose,
// and the connector shows no widgets: widgets are checked in the manual pass.
//
// Never prints the API key or the access token.
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readDevVar } from "./migrate-lib.ts";
import { grade, resultsTable, type Choice, type EvalFile, type ResultRow } from "./eval-lib.ts";

const MODEL = readDevVar("EVALS_MODEL") || "claude-opus-5-5";
const LIVE_LIMIT = 8; // part 2 runs at most this many read-only prompts (it costs more: real tool results go back to Claude)
const here = import.meta.dirname;
const evalsDir = path.join(here, "..", "evals");
const file = JSON.parse(readFileSync(path.join(evalsDir, "prompts.json"), "utf8")) as EvalFile;

const apiKey = readDevVar("ANTHROPIC_API_KEY");
const serverUrl = readDevVar("EVALS_SERVER_URL");
const accessToken = readDevVar("EVALS_ACCESS_TOKEN");
if (!apiKey || !serverUrl || !accessToken) {
  console.error(
    "npm run evals needs ANTHROPIC_API_KEY, EVALS_SERVER_URL and EVALS_ACCESS_TOKEN in .dev.vars.\n" +
      "Without Claude API credits, do the manual pass instead: evals/results-manual.md (see evals/README.md).",
  );
  process.exit(1);
}
const part = process.argv[2] ?? "all";
if (!["all", "choice", "live"].includes(part)) {
  console.error("Usage: npm run evals [-- choice | live]");
  process.exit(1);
}

const client = new Anthropic({ apiKey });
// Today's date matters ("last month", "this year"), so it is in the system prompt.
const SYSTEM = `You are a sales assistant for a Stockroom customer, connected to the company's Stockroom MCP server. Today is ${file.today}. Use the server's tools to answer.`;

type ListedTool = { name: string; description?: string; inputSchema: Record<string, unknown> };

/** The server's real tools/list, the same request any MCP client sends. */
async function listTools(): Promise<ListedTool[]> {
  const response = await fetch(serverUrl!, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/list",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  if (!response.ok) throw new Error(`tools/list failed with HTTP ${response.status}. Is EVALS_ACCESS_TOKEN still valid?`);
  const body = (await response.json()) as { result?: { tools: ListedTool[] }; error?: { message: string } };
  if (!body.result) throw new Error(`tools/list failed: ${body.error?.message ?? "no result"}`);
  return body.result.tools;
}

/** Part 1: which tool does Claude choose for each prompt? Nothing is executed. */
async function choiceRun(): Promise<string> {
  const listed = await listTools();
  const tools: Anthropic.Tool[] = listed.map((t) => ({
    name: t.name,
    description: t.description ?? "",
    input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
  }));
  const rows: ResultRow[] = [];
  for (const p of file.prompts) {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 4000,
      system: SYSTEM,
      tools,
      tool_choice: { type: "auto" }, // never forced: the point is to see what Claude chooses
      messages: [{ role: "user", content: p.prompt }],
    });
    // The first tool_use block is the model's choice (read from structured content, not from text).
    const block = response.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    const choice: Choice = block ? { name: block.name, input: block.input } : null;
    const g = grade(p, choice);
    rows.push({ id: p.id, prompt: p.prompt, expected: p.expected_tool, chosen: choice ? choice.name : "(none)", grade: g });
    console.log(`${p.id} ${g.pass ? "PASS" : "FAIL"} ${g.reason}`);
  }
  return resultsTable(`Part 1: tool choice (${MODEL}, ${listed.length} tools from tools/list)`, rows);
}

/** Part 2: read-only prompts with the real server attached through the MCP connector. */
async function liveRun(): Promise<string> {
  const rows: ResultRow[] = [];
  for (const p of file.prompts.filter((x) => x.read_only).slice(0, LIVE_LIMIT)) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 8000,
      system: SYSTEM,
      betas: ["mcp-client-2025-11-20"],
      mcp_servers: [{ type: "url", url: serverUrl!, name: "stockroom", authorization_token: accessToken! }],
      tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom" }],
      messages: [{ role: "user", content: p.prompt }],
    });
    const use = response.content.find((b) => b.type === "mcp_tool_use") as { name: string; input: unknown } | undefined;
    const result = response.content.find((b) => b.type === "mcp_tool_result") as { is_error?: boolean } | undefined;
    const choice: Choice = use ? { name: use.name, input: use.input } : null;
    let g = grade(p, choice);
    if (g.pass && result?.is_error) g = { pass: false, reason: "right tool, but the server returned an error" };
    rows.push({ id: p.id, prompt: p.prompt, expected: p.expected_tool, chosen: choice ? choice.name : "(none)", grade: g });
    console.log(`${p.id} ${g.pass ? "PASS" : "FAIL"} ${g.reason}`);
  }
  return resultsTable(`Part 2: live read-only run through the MCP connector (${MODEL})`, rows);
}

const sections: string[] = [`# Automated eval results\n\nRun on ${new Date().toISOString()} against ${new URL(serverUrl).host}.\n`];
if (part !== "live") sections.push(await choiceRun());
if (part !== "choice") sections.push(await liveRun());
const out = path.join(evalsDir, "results-automated.md");
writeFileSync(out, sections.join("\n"));
console.log(`Results written to ${path.relative(process.cwd(), out)}`);
