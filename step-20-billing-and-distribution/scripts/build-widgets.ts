// Builds the React widgets into self-contained HTML pages the server serves
// as ui:// resources.
//
//   npm run build:widgets
//
// For each widget in widgets/, esbuild bundles the .tsx file together with
// React and the ext-apps SDK into ONE minified script, and we put that script
// inline in a small HTML page. Nothing is loaded from a CDN: the host's
// sandboxed iframe blocks outside scripts by default, so everything the page
// needs must be inside it.
//
// The pages are written to dist/widgets.json ({ "orders-table": "<!doctype html>..." }).
// src/widgets.ts imports that file, so Vite bundles the pages into the
// Worker. dist/ is git-ignored (it is build output); `npm run deploy`,
// `npm test`, `npm run dev` and `npm run typecheck` run this script first.

import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");

/** The widgets: file name in widgets/ -> the page title. Keep in sync with WIDGETS in src/widgets.ts. */
const WIDGETS = {
  dashboard: "Sales dashboard",
  "orders-table": "Orders",
  "sales-chart": "Sales chart",
  "order-form": "New order",
  "task-status": "Report status",
  "my-plan": "My plan",
} as const;

// A page is about 0.9 MB before compression: React DOM (~210 KB) plus the
// ext-apps SDK with its MCP client and Zod (~630 KB); our own code is ~5 KB.
// The SDK's own prebuilt "with-deps" bundle is the same size. The host loads
// a page once per conversation, not with every tool result, and tool RESULTS
// stay small (see payload budgeting). This budget catches an accidental
// extra library.
const MAX_PAGE_BYTES = 1_000_000;

function page(title: string, script: string): string {
  // "</script" inside the bundle would end the <script> tag early.
  const safe = script.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
</head>
<body>
<div id="root"></div>
<script type="module">${safe}</script>
</body>
</html>
`;
}

const out: Record<string, string> = {};
for (const [name, title] of Object.entries(WIDGETS)) {
  const result = await build({
    entryPoints: [path.join(root, "widgets", `${name}.tsx`)],
    bundle: true,
    minify: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    jsx: "automatic",
    write: false,
    legalComments: "none",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  });
  const html = page(title, result.outputFiles[0]!.text);
  const bytes = Buffer.byteLength(html);
  if (bytes > MAX_PAGE_BYTES) throw new Error(`${name} is ${bytes} bytes, over the ${MAX_PAGE_BYTES} budget`);
  out[name] = html;
  console.log(`${name}: ${(bytes / 1024).toFixed(0)} KB`);
}

await mkdir(path.join(root, "dist"), { recursive: true });
await writeFile(path.join(root, "dist", "widgets.json"), JSON.stringify(out));
console.log("wrote dist/widgets.json");
