# Step 00: Readiness check — NOTES

Done when Node, npm, git aur wrangler chal rahe hain, aur saat checks ka natija yahan likha hai.

## Tool versions

| Tool | Version |
| --- | --- |
| node | v24.19.0 |
| npm | 11.17.0 |
| git | 2.55.0.windows.3 |
| npx wrangler | 4.170.0 |

Note: README Node 24.22.1 ya naya maangta hai. Meri version 24.19.0 hai. Ab tak sab steps isi par chale, lekin MCP Inspector na chale to Node update karna hai.

## The seven checks

| Check | Result | Simple words mein |
| --- | --- | --- |
| 1. Git and GitHub | Pass | Fork bana kar clone kiya. Changes GitHub Desktop mein dekh kar commit kiye, tag lagaya aur push kiya. Steps 01 se 08 isi tareeqe se hue. |
| 2. The terminal | Pass | Versions chale. `$env:STOCKROOM_ENV = "dev"` set kiya to `dev` print hua. Naye window mein kuch nahi aaya, kyun ke variable sirf usi window ka hota hai jahan set kiya. Naya window khaali shuru hota hai. |
| 3. Reading TypeScript | Pass | `quantity: 2.5` par `{ ok: false, message: "sku and a positive whole quantity are required" }` aata hai, kyun ke quantity poora number (`int`) chahiye. `await` isliye ke `fetch` promise deta hai, jawab aane tak ruko. 404 par `ok: false` aur "Stock service answered 404" aata hai. |
| 4. HTTP, JSON and APIs | Pass | `curl.exe -i` chalaya: status 200, content-type `application/json`, `default_branch` `main`. Repo na ho to 404. |
| 5. SQL basics | Pass | Sirf ek row: Karachi Foods, 500. `WHERE` pehle order 12 (total 50) hata deta hai, is liye Lahore Traders nahi aata. 300 + 200 = 500. |
| 6. Keeping secrets safe | Pass | `.gitignore` mein `.dev.vars` hai. Local par key `.dev.vars` se aati hai, production mein `wrangler secret put` se. Key push ho jaye to sab se pehle key rotate karo (nayi banao, purani band karo). Commit delete karna kaafi nahi. |
| 7. Working with Claude in a Claude project | Pass | Project mein local `learn-mcp` folder aur fork linked hai. Claude pehle plan batata hai, commit ya push nahi karta; wo main GitHub Desktop se khud karta hoon. |

## Reflection

- Seekha: terminal ka variable sirf us window ka hota hai, aur secret kabhi git mein nahi jaata.
- Mushkil: Node ka version aur naye terminal mein variable ka na milna. Samajh aaya ke har window alag hota hai.
- Aage khud seekhna hai: SQL ke `JOIN` aur `GROUP BY` aur practice karna.
