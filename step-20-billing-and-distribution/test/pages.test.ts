import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { escapeHtml, selectCompanyPage } from "../src/pages";
import { BASE } from "./helpers";

describe("pages", () => {
  it("serves the sign-in page with a locked-down Content-Security-Policy", async () => {
    const res = await exports.default.fetch(`${BASE}/sign-in`);
    expect(res.status).toBe(200);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });

  it("refuses a consent page whose signed query was changed or is missing", async () => {
    const res = await exports.default.fetch(`${BASE}/consent?client_id=x&scope=openid&sig=fake&ba_param=client_id&ba_param=scope&ba_param=sig`);
    expect(res.status).toBe(400);
    expect((await exports.default.fetch(`${BASE}/consent`)).status).toBe(400);
  });

  it("asks for sign-in before choosing a company", async () => {
    expect((await exports.default.fetch(`${BASE}/select-company`)).status).toBe(401);
  });

  it("escapes names that come from outside", async () => {
    expect(escapeHtml(`<img src=x onerror="alert(1)">`)).toBe("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    const html = await selectCompanyPage("n", [{ id: `a"><script>`, name: "<b>Evil</b>" }]).text();
    expect(html).not.toContain("<b>Evil</b>");
    expect(html).not.toContain(`"><script>`);
  });
});
