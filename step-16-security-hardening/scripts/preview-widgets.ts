// Serves the widget TEST HOST on http://localhost:8790 (dev only).
//
//   npm run preview:widgets
//
// It builds the widgets (dist/widgets.json), bundles widgets/preview/host.tsx
// and serves one page that shows every widget with sample data, a theme
// switch and an error state. Nothing here is deployed.

import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const pages = await readFile(path.join(root, "dist", "widgets.json"), "utf8");
const host = await build({
  entryPoints: [path.join(root, "widgets", "preview", "host.tsx")],
  bundle: true,
  format: "esm",
  target: "es2022",
  platform: "browser",
  write: false,
  define: { PAGES: pages },
  logLevel: "warning",
});

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>Widget test host</title>
<style>
  body { font: 14px system-ui; margin: 16px; color-scheme: light; }
  #frames { display: grid; grid-template-columns: repeat(auto-fill, minmax(560px, 1fr)); gap: 16px; }
  iframe { width: 100%; height: 320px; border: 1px solid #8884; border-radius: 8px; }
  pre { max-height: 160px; overflow: auto; background: #8881; padding: 8px; }
</style></head>
<body>
<h1>Widget test host</h1>
<button id="theme">Switch light / dark</button>
<pre id="log"></pre>
<div id="frames"></div>
<script type="module">${host.outputFiles[0]!.text.replace(/<\/script/gi, "<\\/script")}</script>
</body></html>`;

const port = 8790;
createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
}).listen(port, "127.0.0.1", () => console.log(`Widget test host: http://localhost:${port}`));
