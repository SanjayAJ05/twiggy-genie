# Twiggy Genie

Order food from any MCP-capable AI assistant, or from Twiggy's own chat, with allergen, diet and budget rules enforced in server code.

- **Live app:** https://twiggy-genie-4409.ai.studio
- **MCP endpoint:** https://twiggy-genie-4409.ai.studio/mcp (Streamable HTTP, bearer token per user)
- **Design notes:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Test login

| Email | Password |
|---|---|
| `demo@example.com` | `TwiggyDemo-Judge-26` |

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

## Connect a client (tested with MCP Inspector)

1. `npx @modelcontextprotocol/inspector`
2. Add a server: transport **Streamable HTTP**, URL `https://twiggy-genie-4409.ai.studio/mcp`
3. Add the header `Authorization: Bearer <token>` and connect.

## MCP tools

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`

`place_order` needs the `confirmation_id` from `preview_order`. Orders over ₹2,000 or over the profile budget also need `confirm_high_value: true`.

## Run locally

Needs a recent Node.js (the start script runs TypeScript directly) and a Postgres database.

```bash
npm install --legacy-peer-deps   # plain npm install stops on a peer version conflict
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
| M3 MCP server with typed schemas, per-user auth, confirmation flow | Done, tested with MCP Inspector |
| M4 Genie: multi-turn edits, clarifying question, preview and "yes" | Done |
| M5 Guardrails in code | Done |
| M6 Eval script | Done |
| G1 Streaming replies and tool trace | Done |
| G2 Preference memory from past orders | Not built |
| G3 Live tracking pushed to chat | Not built (order status refreshes on request) |
| Bonus (voice, group orders, etc.) | Not built |

## Evals

```bash
node evals/run.mjs --base https://twiggy-genie-4409.ai.studio
```

The script creates a fresh user for each sample intent, talks to the live chat and checks real cart, preview and order data against `data/*.json`. Doing nothing does not pass. "Declined" means the agent clearly said no safe option exists and added nothing.

| Run | Success | Declined | Constraint violations |
|---|---|---|---|
| 1 (24 Dec) | 37/40 | 5 | 0 |
| 2 (25 Dec) | 38/40 | 3 | 0 |
| Final (25 Dec, final code) | 38/40 | 1 | 0 |

Final run: average 3.63 tool calls, median latency 10.1 s, p95 20.3 s, estimated cost $0.167 for 40 intents at $0.30 / $2.50 per million input / output tokens. The calls ran on a free tier, so this is an estimate and not a bill. The full report, with token counts and transcripts for failures, is in [evals/results-final.md](evals/results-final.md). Model output varies between runs, and the earlier runs used older code.

The two failures in the final run were service errors, and both are counted as failures:

- #6: the Gemini model reported high demand.
- #27: the eval script's request for a test token failed (`fetch failed`), so no chat took place.

### What the evals found, and what changed

- A ₹150 request led the agent to add a ₹272 alternative. The stated price limit is now parsed and enforced in server code for Genie.
- When a dish was not sold in the city, the agent repeated the same search. It now offers safe alternatives.
- A fallback sentence said "no safe option" next to suggested alternatives. It is now added only when there is no alternative.

## Known limitations

- Free-tier Gemini limits (requests per day and tokens per minute) can make the chat return "temporarily unavailable". The MCP tools do not call Gemini.
- Delivery ETA uses straight-line distance at 20 km/h.
- Users without coordinates are placed at the average location of their city's restaurants. The saved address text is not used for ETA.
- Order status is simulated from the time since ordering.
- Rate limits are kept in memory per server instance.

## AI usage log

| Tool | Used for |
|---|---|
| Google AI Studio (Build mode) | Generated the application code and tests from written prompts |
| Claude (Anthropic) | Planning, writing the build prompts, checking the dataset, reviewing code, analysing eval failures, drafting these documents |
| Gemini (via API) | The Genie agent at runtime |

My part: set up the accounts and deployment, ran the prompts, tested the live app and MCP tools, and ran the evals.
