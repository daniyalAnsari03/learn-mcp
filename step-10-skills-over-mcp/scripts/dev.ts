// npm run dev: starts `wrangler dev` with the HYPERDRIVE binding pointed at
// your DEV branch, logged in as stockroom_worker (the same least-privilege
// role as production, so row-level security behaves the same locally).
//
// Wrangler reads the local connection string from the environment variable
// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE. We build it here
// from .dev.vars, so the password is never written in wrangler.jsonc, never
// typed on the command line and never saved in shell history.
import { spawn } from "node:child_process";
import { WORKER_ROLE, connectionAs, readDevVar } from "./migrate-lib.ts";

const ownerUrl = readDevVar("DATABASE_URL");
const password = readDevVar("WORKER_DB_PASSWORD");
if (!ownerUrl || !password) {
  console.error("DATABASE_URL (dev branch) and WORKER_DB_PASSWORD must be set in .dev.vars. Then run: npm run create-worker-role");
  process.exit(1);
}
const child = spawn("npx", ["wrangler", "dev", ...process.argv.slice(2)], {
  stdio: "inherit",
  shell: process.platform === "win32", // npx is npx.cmd on Windows
  env: { ...process.env, CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: connectionAs(ownerUrl, WORKER_ROLE, password) },
});
child.on("exit", (code) => process.exit(code ?? 0));
