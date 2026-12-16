// npm run dev: starts `cf dev` with the HYPERDRIVE binding pointed at
// your DEV branch, logged in as stockroom_worker (the same least-privilege
// role as production, so row-level security behaves the same locally).
//
// The local runtime reads the local connection string from the environment variable
// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE. We build it here
// from .dev.vars, so the password is never written in cloudflare.config.ts, never
// typed on the command line and never saved in shell history.
import { spawn } from "node:child_process";
import { WORKER_ROLE, connectionAs, readDevVar } from "./migrate-lib.ts";

const ownerUrl = readDevVar("DATABASE_URL");
const enterpriseUrl = readDevVar("ENTERPRISE_DATABASE_URL");
const password = readDevVar("WORKER_DB_PASSWORD");
if (!ownerUrl || !enterpriseUrl || !password) {
  console.error("DATABASE_URL, ENTERPRISE_DATABASE_URL and WORKER_DB_PASSWORD must be set in .dev.vars. Then run: npm run create-worker-role");
  process.exit(1);
}
const child = spawn(process.execPath, ["node_modules/cf/bin/cf", "dev", ...process.argv.slice(2)], {
  stdio: "inherit",

  env: {
    ...process.env,
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: connectionAs(ownerUrl, WORKER_ROLE, password),
    CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_ENTERPRISE: connectionAs(enterpriseUrl, WORKER_ROLE, password),
  },
});
child.on("exit", (code) => process.exit(code ?? 0));
