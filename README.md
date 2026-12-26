# Twiggy Genie

Order food from any MCP-capable AI assistant, or from Twiggy's own chat, with allergen, diet and budget rules enforced in server code.

- **Live app:** https://twiggy-genie-4409.ai.studio
- **MCP endpoint:** https://twiggy-genie-4409.ai.studio/mcp (Streamable HTTP, bearer token per user)
- **Design notes:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test login

| Email | Password |
|---|---|
| `judge.demo@example.com` | `TwiggyJudge-Dec-2026` |

You can also sign up with a new account.

## Get an MCP test token

macOS or Linux:

```bash
curl -X POST https://twiggy-genie-4409.ai.studio/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Windows Command Prompt:

```
curl -X POST https://twiggy-genie-4409.ai.studio/api/eval/token -H "Content-Type: application/json" -d "{\"diet\":\"veg\",\"allergens\":[\"peanut\"],\"city\":\"Bengaluru\",\"budget\":500}"
```

The reply is `{"token":"..."}`. Each call creates a fresh user. Signed-in users can also create a token on the profile page.

- `diet`: `veg`, `jain`, `eggetarian`, `nonveg`
- `allergens`: `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`
- `city`: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune

## Connect a client

Tested with MCP Inspector and with VS Code.

**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose **Streamable HTTP**, enter `https://twiggy-genie-4409.ai.studio/mcp` and add the header `Authorization: Bearer <token>`.

**VS Code:** put this in `.vscode/mcp.json` (do not commit a real token):

```json
{
  "servers": {
    "twiggy-genie": {
      "type": "http",
      "url": "https://twiggy-genie-4409.ai.studio/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

## MCP tools

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`

`place_order` needs the `confirmation_id` from `preview_order`. Orders over ₹2,000 or over the profile budget also need `confirm_high_value: true`.

## Run locally

Needs a recent Node.js (the start script runs TypeScript directly) and a Postgres database.

```bash
npm install
cp .env.example .env   # fill in your own values
npm run dev
npm test
npm run lint           # type check
```

Tables are created and the dataset is seeded on first start.

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string |
| `GEMINI_API_KEY` | Genie chat agent (server only) |
| `GEMINI_MODEL` | Main model |
| `GEMINI_FALLBACK_MODELS` | Comma-separated backups |
| `ENFORCE_OPEN_HOURS` | `true` also checks opening hours (India time) |

## Feature status

| Requirement | Status |
|---|---|
| M1 Sign up, log in, profile | Done |
| M2 Search filters, ETA, menus, carts, order lifecycle, closed restaurants | Done |
| M3 MCP server with typed, described inputs, per-user auth, confirmation flow | Done |
| M4 Genie: multi-turn edits, clarifying question, preview and "yes" | Done |
| M5 Guardrails in code | Done |
| M6 Eval script | Done |
| G1 Streaming replies and tool trace | Done |
| G2 Preference memory | Done: "my usual", "same as last time", "reorder" |
| G3 Live tracking | Done: status changes are pushed to the chat and a progress bar |
| Bonus: voice ordering | Partly: speech input only (no spoken replies), in browsers with speech recognition; it fills the text box and never sends by itself |
| Bonus: Hinglish | Done for common phrases written in English letters |
| Bonus: group orders | Partly: one user adds up to 5 guests' diets and allergies, and the strictest rules apply. Friends adding items from a shared link is not built |
| Bonus: time or weather suggestions | Not built |

## Try it

1. `order something with paneer under 300`, then confirm and watch the status change.
2. `order my usual` (after at least one order).
3. `paneer wala kuch 300 ke andar dikhao`
4. On the profile page, add a guest with a dairy allergy, switch group order on, then type `order kadai paneer`.

## Evals

```bash
node evals/run.mjs --base https://twiggy-genie-4409.ai.studio
```

The script creates a fresh user for each sample intent, talks to the live chat and checks real cart, preview and order data against `data/*.json`. Doing nothing does not pass. "Declined" means the agent clearly said no safe option exists and added nothing.

| Run | Success | Declined | Constraint violations | Note |
|---|---|---|---|---|
| 1 (24 Dec) | 37/40 | 5 | 0 | [report](evals/results-run1.md) |
| 2 (25 Dec) | 38/40 | 3 | 0 | [report](evals/results-run2.md) |
| 3 (25 Dec) | 38/40 | 1 | 0 | [report](evals/results-run3.md); 2 service errors |
| 4 (25 Dec) | 40/40 | 1 | 0 | [report](evals/results-run4.md) |
| 5 (26 Dec) | 36/40 | 1 | 0 | 4 replies "temporarily unavailable"; report not saved |
| **Final (26 Dec, final code)** | **40/40** | 1 | 0 | [report](evals/results-final.md) |

Final run: average 3.9 tool calls, median latency 5.6 s, p95 9.0 s, 813,673 input and 7,389 output tokens, estimated cost $0.263 for 40 intents at $0.30 / $2.50 per million input / output tokens. The calls ran on a free tier, so this is an estimate and not a bill. Runs used different code versions, and model output and service availability vary between runs.

The 40 sample intents do not cover preference memory, the group mode, voice or Hinglish. Those have automated tests (`npm test`, 105 tests) and were tried by hand on the live app.

### What testing found, and what changed

- **Price limit (eval):** a ₹150 request led the agent to add a ₹272 alternative. The stated limit is now parsed and enforced in server code for Genie.
- **Missing dish (eval):** the agent repeated the same search. It now offers safe alternatives.
- **Wrong reason (manual test):** a dish hidden by a dairy allergy was described as "not sold". The reply now says no safe option exists.
- **Wrong allergies saved (code review):** "allergic to peanuts, get me paneer" also saved dairy. Only words inside the allergy phrase count now.

## Known limitations

- Free-tier Gemini limits (requests per day and tokens per minute) can make the chat return "temporarily unavailable". The MCP tools do not call Gemini.
- Delivery ETA uses straight-line distance at 20 km/h.
- Users without coordinates are placed at the average location of their city's restaurants. The saved address text is not used for ETA.
- Order status is simulated from the time since ordering. Live tracking checks for changes every 3 seconds.
- Hinglish covers common phrases, not every way of saying them.
- Voice recognition is done by the browser and depends on browser support.
- A group order is managed by one user; guests do not have their own login or carts.
- Rate limits are kept in memory per server instance.

## AI usage log

| Tool | Used for |
|---|---|
| Google AI Studio (Build mode) | Generated the application code, visual design and tests from written prompts |
| Claude (Anthropic) | Planning, writing the build prompts, checking the dataset, reviewing code, analysing eval failures, drafting these documents |
| Gemini (via API) | The Genie agent at runtime |

My part: set up the accounts and deployment, ran the prompts, tested the live app and MCP tools, and ran the evals.
