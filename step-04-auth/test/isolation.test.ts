import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callTool, newUser, rpcRaw, tokenFor, type TestUser } from "./helpers";

/** Puts `user` into `orgId` as a member (what an invitation would do). */
async function addMember(user: TestUser, orgId: string, role = "member") {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), orgId, user.id, role, new Date().toISOString())
    .run();
}

const create = async (u: TestUser, account: string, text: string) =>
  (await callTool(u, "create_note", { account, kind: "call", text })).result!.structuredContent as { id: string };

describe("tenant isolation", () => {
  it("a user in company B cannot list, read or delete company A's note", async () => {
    const alice = await newUser("alice"); // company A
    const bob = await newUser("bob"); // company B
    const secret = await create(alice, "Alice Account", "Alice only: price floor is 40.");

    const listed = await callTool(bob, "list_notes", {});
    expect(listed.result!.structuredContent.notes).toEqual([]);

    const read = await callTool(bob, "get_note", { id: secret.id });
    expect(read.result!.isError).toBe(true);
    expect(JSON.stringify(read)).not.toContain("price floor");

    const del = await callTool(bob, "delete_note", { id: secret.id });
    expect(del.result!.isError).toBe(true);

    // Alice's note is untouched.
    const still = await callTool(alice, "get_note", { id: secret.id });
    expect(still.result!.structuredContent.text).toContain("price floor");
  });

  it("two users in the SAME company still see only their own notes", async () => {
    const alice = await newUser("alice");
    const carol = await newUser("carol");
    await addMember(carol, alice.orgId); // carol joins alice's company
    const carolInA: TestUser = { ...carol, orgId: alice.orgId, token: await tokenFor(carol.id, alice.orgId) };

    const aliceNote = await create(alice, "A", "alice note");
    const carolNote = await create(carolInA, "C", "carol note");

    const carolList = (await callTool(carolInA, "list_notes", {})).result!.structuredContent.notes as { id: string }[];
    expect(carolList.map((n) => n.id)).toEqual([carolNote.id]);
    expect((await callTool(carolInA, "get_note", { id: aliceNote.id })).result!.isError).toBe(true);
  });

  it("the same person in two companies sees different notes in each", async () => {
    const alice = await newUser("alice");
    const bob = await newUser("bob");
    await addMember(alice, bob.orgId); // alice also belongs to bob's company
    const aliceInB: TestUser = { ...alice, orgId: bob.orgId, token: await tokenFor(alice.id, bob.orgId) };

    const home = await create(alice, "Home", "in company A");
    const away = await create(aliceInB, "Away", "in company B");
    expect(((await callTool(alice, "list_notes", {})).result!.structuredContent.notes as { id: string }[]).map((n) => n.id)).toEqual([home.id]);
    expect(((await callTool(aliceInB, "list_notes", {})).result!.structuredContent.notes as { id: string }[]).map((n) => n.id)).toEqual([away.id]);
  });

  it("a signed token that names a company the user is NOT in is refused", async () => {
    const alice = await newUser("alice");
    const bob = await newUser("bob");
    const forged = await tokenFor(bob.id, alice.orgId); // valid signature, wrong company
    const r = await rpcRaw("tools/call", { name: "list_notes", arguments: {} }, forged, "list_notes");
    expect(r.status).toBe(403);
  });

  it("tool inputs cannot carry a company or user: extra fields do not change whose notes are read", async () => {
    const alice = await newUser("alice");
    const bob = await newUser("bob");
    const secret = await create(alice, "A", "alice secret");
    const r = await callTool(bob, "get_note", { id: secret.id, orgId: alice.orgId, userId: alice.id });
    expect(r.result!.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("alice secret");
  });

  it("no tool, resource or prompt declares a company or user input", async () => {
    const u = await newUser("alice");
    const tools = (await rpcRaw("tools/list", {}, u.token)).body.result!.tools as { inputSchema: { properties?: Record<string, unknown> } }[];
    for (const t of tools) {
      const keys = Object.keys(t.inputSchema.properties ?? {}).map((k) => k.toLowerCase());
      expect(keys.some((k) => k.includes("org") || k.includes("user") || k.includes("tenant") || k.includes("company"))).toBe(false);
    }
  });

  it("note resources are listed and read per user, and marked private", async () => {
    const alice = await newUser("alice");
    const bob = await newUser("bob");
    const note = await create(alice, "Quetta", "Wants 20 cartons.");
    const mine = await rpcRaw("resources/list", {}, alice.token);
    expect((mine.body.result!.resources as { uri: string }[]).map((r) => r.uri)).toContain(`note://${note.id}`);
    expect(mine.body.result!.cacheScope).toBe("private");

    const theirs = await rpcRaw("resources/list", {}, bob.token);
    expect(theirs.body.result!.resources).toEqual([]);
    const read = await rpcRaw("resources/read", { uri: `note://${note.id}` }, bob.token);
    expect(read.body.error?.message).toContain("deleted"); // not found, same as a missing note
  });
});

describe("memberships", () => {
  it("the database refuses a second membership for the same person in the same company", async () => {
    const u = await newUser("alice");
    await expect(addMember(u, u.orgId, "member")).rejects.toThrow(/UNIQUE/i);
  });
});

describe("roles", () => {
  it("an admin can list company members; a member gets a clear 403-style error", async () => {
    const admin = await newUser("admin");
    const dana = await newUser("dana");
    await addMember(dana, admin.orgId, "member");
    const danaInA: TestUser = { ...dana, orgId: admin.orgId, token: await tokenFor(dana.id, admin.orgId) };

    const ok = await callTool(admin, "list_company_members", {});
    const members = ok.result!.structuredContent.members as { userId: string; role: string }[];
    expect(members.map((m) => m.userId).sort()).toEqual([admin.id, dana.id].sort());

    const no = await callTool(danaInA, "list_company_members", {});
    expect(no.result!.isError).toBe(true);
    expect(no.result!.content![0]!.text).toContain("403");
  });

  it("list_company_members only ever shows the caller's own company", async () => {
    const a = await newUser("a");
    const b = await newUser("b");
    const members = (await callTool(a, "list_company_members", {})).result!.structuredContent.members as { userId: string }[];
    expect(members.map((m) => m.userId)).toEqual([a.id]);
    expect(JSON.stringify(members)).not.toContain(b.id);
  });

  it("a demotion takes effect on the very next call, with the same token", async () => {
    const admin = await newUser("admin");
    expect((await callTool(admin, "list_company_members", {})).result!.isError).toBeUndefined();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(admin.id, admin.orgId).run();
    expect((await callTool(admin, "list_company_members", {})).result!.isError).toBe(true);
  });

  it("removing a member locks them out on the very next call, with the same token", async () => {
    const admin = await newUser("admin");
    const erin = await newUser("erin");
    await addMember(erin, admin.orgId);
    const erinInA: TestUser = { ...erin, orgId: admin.orgId, token: await tokenFor(erin.id, admin.orgId) };
    expect((await rpcRaw("tools/list", {}, erinInA.token)).status).toBe(200);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(erin.id, admin.orgId).run();
    expect((await rpcRaw("tools/list", {}, erinInA.token)).status).toBe(403);
  });
});

describe("tools keep working for the signed-in user", () => {
  it("keeps 10 notes created at once, each readable by a separate request (nothing in memory)", async () => {
    const u = await newUser("alice");
    const accounts = Array.from({ length: 10 }, (_, i) => `Account ${i}`);
    const created = await Promise.all(accounts.map((account) => create(u, account, `Note for ${account}`)));
    for (const [i, note] of created.entries()) {
      const read = await callTool(u, "get_note", { id: note.id });
      expect(read.result!.structuredContent).toMatchObject({ account: accounts[i] });
    }
  });

  it("explains recoverable errors", async () => {
    const u = await newUser("alice");
    const bad = await callTool(u, "create_note", { account: "", text: "hi", kind: "fax" });
    expect(bad.result!.isError).toBe(true);
    expect(bad.result!.content![0]!.text).toContain("account");
    const missing = "3f2b8c1e-1111-4111-8111-111111111111";
    const nf = await callTool(u, "get_note", { id: missing });
    expect(nf.result!.content![0]!.text).toContain("list_notes");
  });

  it("marks read tools read-only and delete_note destructive", async () => {
    const u = await newUser("alice");
    const tools = (await rpcRaw("tools/list", {}, u.token)).body.result!.tools as { name: string; annotations: Record<string, boolean>; outputSchema?: unknown }[];
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(by.list_notes!.annotations.readOnlyHint).toBe(true);
    expect(by.list_company_members!.annotations.readOnlyHint).toBe(true);
    expect(by.delete_note!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const t of tools) expect(t.outputSchema).toBeDefined();
  });

  it("offers the summarize_notes prompt", async () => {
    const u = await newUser("alice");
    const r = await rpcRaw("prompts/get", { name: "summarize_notes", arguments: { tag: "Karachi Foods" } }, u.token, "summarize_notes");
    expect(r.body.result!.messages[0].content.text).toContain("list_notes");
  });
});
