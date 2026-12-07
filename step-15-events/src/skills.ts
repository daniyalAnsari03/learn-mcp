// Skills over MCP (step 10, book lessons 20.11 and 20.12).
//
// The SDK's SkillsExtension (@modelcontextprotocol/server/ext/skills) does the
// protocol work for us: it answers skills/list and skills/get, serves every
// skill file through resources/read (a skill://stockroom/{+path} resource
// template), declares the io.modelcontextprotocol/skills capability, checks
// each entry (name = folder, description length, digests) and adds the cache
// fields (ttlMs, cacheScope) to every answer.
//
// What WE decide, here and in server.ts:
//   1. WHICH skills this caller sees. This source is built per request, for
//      ONE verified company: the shared monthly-sales-review skill (the same
//      bytes for everyone, no company data) plus that company's own
//      company-playbook skill. There is no company in any URI and no way to
//      ask for another company's playbook: the only playbook this source can
//      ever render is the caller's.
//   2. The CACHE SCOPE: "private" (server.ts), because the playbook and the
//      list depend on who is asking.
//
// The extension has no version field. A client notices new content because
// each file's sha256 digest changes, and then asks the user to approve the
// skill again. skillEntry() works the digests out from the bytes we serve,
// so a playbook edit changes the digest automatically.

import { skillEntry, type Skill, type SkillReadResult, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
// Built by `npm run build:skills` from the skills/ folder (git-ignored build output).
import sharedSkills from "../dist/skills.json";

export const SKILL_BASE = "skill://stockroom/";
export const PLAYBOOK_SKILL = "company-playbook";
export const SKILL_URIS = {
  monthlySalesReview: `${SKILL_BASE}monthly-sales-review/SKILL.md`,
  companyPlaybook: `${SKILL_BASE}${PLAYBOOK_SKILL}/SKILL.md`,
} as const;

type Loaded = { entry: Skill; files: Map<string, string> };

/** One skill's entry (with digests) and its files by URI. */
async function load(name: string, files: Record<string, string>): Promise<Loaded> {
  const entry = await skillEntry(name, files, { baseUri: SKILL_BASE });
  return { entry, files: new Map(Object.entries(files).map(([path, text]) => [`${SKILL_BASE}${name}/${path}`, text])) };
}

/**
 * The skills for ONE request. `renderPlaybook` returns the caller's
 * company-playbook SKILL.md; it is only called when a request actually needs
 * the playbook (a list, or a get or read of it), and at most once.
 */
export function stockroomSkills(renderPlaybook: () => Promise<string>): SkillSource {
  let shared: Promise<Loaded[]> | undefined;
  let playbook: Promise<Loaded> | undefined;
  const loadShared = () => (shared ??= Promise.all(Object.entries(sharedSkills as Record<string, Record<string, string>>).map(([n, f]) => load(n, f))));
  const loadPlaybook = () => (playbook ??= renderPlaybook().then((md) => load(PLAYBOOK_SKILL, { "SKILL.md": md })));
  const isPlaybook = (uri: string) => uri.startsWith(`${SKILL_BASE}${PLAYBOOK_SKILL}/`);
  const candidates = async (uri: string) => (isPlaybook(uri) ? [await loadPlaybook()] : await loadShared());

  return {
    async list() {
      return { skills: [...(await loadShared()).map((s) => s.entry), (await loadPlaybook()).entry] };
    },
    async get(uri) {
      return (await candidates(uri)).find((s) => s.entry.uri === uri)?.entry;
    },
    async read(uri): Promise<SkillReadResult | undefined> {
      for (const s of await candidates(uri)) {
        const text = s.files.get(uri);
        if (text !== undefined) return { text, mimeType: "text/markdown" };
      }
      return undefined;
    },
  };
}
