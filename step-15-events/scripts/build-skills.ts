// Bundles the shared skills in skills/ into dist/skills.json, so Wrangler
// puts them inside the Worker (a Worker has no file system to read at run time).
//
//   npm run build:skills
//
// skills/<skill-name>/SKILL.md (+ any other files in that folder) becomes
//   { "<skill-name>": { "SKILL.md": "...", "references/widgets.md": "..." } }
// src/skills.ts imports that file. dist/ is git-ignored build output; the
// skills/ folder is the versioned source, kept next to the tools it describes.
//
// The build also checks every skill the way a client would (frontmatter name
// and description, name = folder name), so a broken SKILL.md fails here, not
// in a user's chat.

import { readdir, readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { skillEntry } from "@modelcontextprotocol/server/ext/skills";

const root = path.join(import.meta.dirname, "..");
const skillsDir = path.join(root, "skills");

async function filesUnder(dir: string, prefix = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, await filesUnder(path.join(dir, entry.name), rel));
    else if (entry.isFile()) out[rel] = (await readFile(path.join(dir, entry.name), "utf8")).replaceAll("\r\n", "\n");
  }
  return out;
}

const bundle: Record<string, Record<string, string>> = {};
for (const entry of await readdir(skillsDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const files = await filesUnder(path.join(skillsDir, entry.name));
  // Throws with a clear message if the skill would be rejected by a client.
  await skillEntry(entry.name, files, { baseUri: "skill://stockroom/" });
  bundle[entry.name] = files;
}

await mkdir(path.join(root, "dist"), { recursive: true });
await writeFile(path.join(root, "dist", "skills.json"), JSON.stringify(bundle, null, 2));
console.log(`Built ${Object.keys(bundle).length} shared skill(s): ${Object.keys(bundle).join(", ")}`);
