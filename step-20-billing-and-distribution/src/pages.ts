// The three small pages of the sign-in flow. They are plain HTML served by
// the Worker: no framework, no build step. Every value that comes from
// outside (a client's name, a company name) is escaped before it is shown.

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

// Shared by all pages: rebuild the signed OAuth query from the page URL (the
// same rule Better Auth's own client plugin uses), and POST JSON to our API.
const SHARED_JS = `
function oauthQuery() {
  const params = new URLSearchParams(location.search);
  if (!params.has("sig")) return undefined;
  const signed = new Set(params.getAll("ba_param"));
  const out = new URLSearchParams();
  for (const [k, v] of params) if (k === "sig" || k === "ba_param" || signed.has(k)) out.append(k, v);
  return out.toString();
}
async function post(path, body) {
  const res = await fetch("/api/auth" + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ ...body, oauth_query: oauthQuery() }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}
function go(data) {
  if (data && data.url && (data.redirect || data.url)) { location.href = data.url; return true; }
  return false;
}
function say(id, text) { document.getElementById(id).textContent = text; }
`;

const STYLE = `
body{font-family:system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem;color:#1a1a1a}
h1{font-size:1.4rem}label{display:block;margin:.8rem 0 .2rem;font-size:.9rem}
input{width:100%;padding:.5rem;box-sizing:border-box;font-size:1rem}
button{margin:1rem .5rem 0 0;padding:.55rem 1rem;font-size:1rem;cursor:pointer}
.err{color:#b00020;min-height:1.2rem}.muted{color:#555;font-size:.9rem}
`;

export function renderPage(title: string, body: string, script: string, nonce: string): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style nonce="${nonce}">${STYLE}</style></head><body>${body}<script nonce="${nonce}">${SHARED_JS}${script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
    },
  });
}

export function signInPage(nonce: string): Response {
  const body = `<h1>Stockroom sales</h1>
<p class="muted">Sign in to connect your sales data to your AI app.</p>
<form id="f">
<label for="name" id="nameLabel" hidden>Your name</label><input id="name" autocomplete="name" hidden>
<label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
<label for="password">Password (at least 10 characters)</label><input id="password" type="password" autocomplete="current-password" required minlength="10">
<p class="err" id="err" role="alert"></p>
<button type="submit" id="submit">Sign in</button><button type="button" id="toggle">Create an account</button>
</form>`;
  const script = `
let creating = false;
document.getElementById("toggle").onclick = () => {
  creating = !creating;
  for (const id of ["name", "nameLabel"]) document.getElementById(id).hidden = !creating;
  document.getElementById("submit").textContent = creating ? "Create account" : "Sign in";
  document.getElementById("toggle").textContent = creating ? "I already have an account" : "Create an account";
};
document.getElementById("f").onsubmit = async (e) => {
  e.preventDefault();
  say("err", "");
  const email = document.getElementById("email").value;
  const password = document.getElementById("password").value;
  const name = document.getElementById("name").value || email;
  const r = creating ? await post("/sign-up/email", { name, email, password }) : await post("/sign-in/email", { email, password });
  if (!r.ok) return say("err", r.data.message || "That did not work. Check your details and try again.");
  if (!go(r.data)) say("err", "Signed in, but there is no connection request to finish. Start again from your AI app.");
};`;
  return renderPage("Sign in", body, script, nonce);
}

export function consentPage(nonce: string, clientName: string, companyName: string, scopes: string[]): Response {
  const list = scopes.map((s) => `<li>${escapeHtml(s)}</li>`).join("");
  const body = `<h1>Allow access?</h1>
<p><strong>${escapeHtml(clientName)}</strong> wants to read your Stockroom sales data on your behalf, for the company <strong>${escapeHtml(companyName)}</strong>.</p>
<p class="muted">It will be able to:</p><ul>${list}</ul>
<p class="err" id="err" role="alert"></p>
<button id="allow">Allow</button><button id="deny">Deny</button>`;
  const script = `
async function decide(accept) {
  const r = await post("/oauth2/consent", { accept });
  if (!r.ok || !go(r.data)) say("err", r.data.message || "Something went wrong. Start again from your AI app.");
}
document.getElementById("allow").onclick = () => decide(true);
document.getElementById("deny").onclick = () => decide(false);`;
  return renderPage("Allow access", body, script, nonce);
}

export function selectCompanyPage(nonce: string, companies: { id: string; name: string }[]): Response {
  const buttons = companies
    .map((c) => `<button data-id="${escapeHtml(c.id)}">${escapeHtml(c.name)}</button>`)
    .join("");
  const body = `<h1>Which company?</h1><p class="muted">Choose the company this connection is for.</p>${buttons}<p class="err" id="err" role="alert"></p>`;
  const script = `
for (const b of document.querySelectorAll("button[data-id]")) {
  b.onclick = async () => {
    const set = await post("/organization/set-active", { organizationId: b.dataset.id });
    if (!set.ok) return say("err", "Could not choose that company.");
    const r = await post("/oauth2/continue", { postLogin: true });
    if (!r.ok || !go(r.data)) say("err", r.data.message || "Something went wrong. Start again from your AI app.");
  };
}`;
  return renderPage("Choose company", body, script, nonce);
}

/**
 * Step 7: the page an invited person opens. It shows nothing about the
 * company until they press the button; Better Auth's own endpoint then checks
 * that the signed-in user's VERIFIED email matches the invitation, and adds
 * the membership. The invitation id comes from the URL and is only ever sent
 * back to that endpoint as data.
 */
export function acceptInvitationPage(nonce: string, invitationId: string): Response {
  const body = `<h1>Join a company</h1>
<p class="muted">You were invited to a company on Stockroom sales. You must be signed in with the email the invitation was sent to, and that email must be verified.</p>
<p class="err" id="err" role="alert"></p>
<button id="accept" data-id="${escapeHtml(invitationId)}">Accept invitation</button>`;
  const script = `
document.getElementById("accept").onclick = async (e) => {
  const r = await post("/organization/accept-invitation", { invitationId: e.target.dataset.id });
  if (!r.ok) return say("err", r.data.message || "This invitation could not be accepted.");
  say("err", "Done. Now connect (or reconnect) the server in your AI app and choose this company.");
};`;
  return renderPage("Join a company", body, script, nonce);
}

/** Step 20: the plain upgrade page (outside the chat). Links only; Stripe's own page takes the payment. */
export function upgradePage(nonce: string, companyName: string): Response {
  const body = `<h1>Upgrade ${escapeHtml(companyName)}</h1>
<p class="muted">Payment happens on Stripe's own secure page. Only a company owner or admin can upgrade.</p>
<p><a href="/billing/upgrade?plan=pro">Pro: 3,000 units a month, $19</a></p>
<p><a href="/billing/upgrade?plan=team">Team: 15,000 units a month, $49</a></p>
<p class="muted">Your plan changes when Stripe confirms the payment. Then ask your AI app for your plan.</p>`;
  return renderPage("Upgrade your plan", body, "", nonce);
}