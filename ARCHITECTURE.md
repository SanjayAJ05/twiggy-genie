# Architecture

One TypeScript service (Express and React) on Cloud Run, with Postgres on Neon.

```mermaid
flowchart LR
  A[MCP client] -->|Bearer token| M[MCP server /mcp]
  B[Genie web chat] -->|session cookie| G[Genie agent]
  G -->|in-memory MCP client| M
  G <--> L[Gemini API]
  M --> S[Order service: all safety rules]
  R[REST /api] --> S
  S --> D[(Postgres)]
  R --> Q[Search and menus] --> D
```

## Main files

| File | Role |
|---|---|
| `server/orderService.ts` | Cart, preview, place, track, cancel and safety rules |
| `server/mcp.ts` | The eight MCP tools and their schemas |
| `server/chatAgent.ts` | Genie loop, confirmation gate, price limit, model fallback |
| `server/authRoutes.ts` | Sign up, log in, sessions, tokens, eval token |
| `server/search.ts`, `geo.ts`, `openHours.ts` | Search, ETA, opening hours |
| `server/seed.ts` | Schema and one-time seeding |

## Data model

| Table | Holds |
|---|---|
| `users`, `profiles` | Login; city, address, diet, allergens, budget |
| `sessions`, `api_tokens` | SHA-256 hashes of session and MCP tokens |
| `restaurants`, `dishes` | The dataset, with original ids |
| `cart_items` | One cart per user, one restaurant at a time |
| `order_confirmations` | Single-use ids with a cart hash and expiry |
| `orders` | Placed orders |
| `chat_messages` | History, tool trace, tokens, latency |
| `chat_pending_confirmations`, `chat_price_limits` | Genie's state between messages |

## Safety design

**Rules live in code.** Restaurant open status, city, allergens and diet are checked in `add_to_cart`, `preview_order` and `place_order`. Tool inputs cannot loosen the profile.

**Confirmation id.** `preview_order` creates a random id bound to the user, a hash of the cart and the total. It expires after 5 minutes and works once. `place_order` locks the row, checks all of this and re-runs the rules. A per-user lock stops two ids from creating two orders for one cart.

**High value.** Over ₹2,000 or over budget needs `confirm_high_value=true`. In Genie it needs a second separate "yes".

**Genie cannot place orders by itself.** The model is not given `place_order`. Server code calls it only after "yes", "haan", "confirm" or the Confirm button.

**Prompt injection.** Restaurant descriptions are stored but never returned by search, menu or MCP tools, so they do not reach the model.

**Secrets.** Passwords are hashed with scrypt and a salt. Tokens are stored as hashes.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| Status derived from elapsed time | No background worker; survives restarts and scale to zero | Demo timings only (delivered in 5 minutes) |
| `is_open` decides ordering; opening hours optional | Tests run at any hour would otherwise find most places closed | Hours are not enforced by default |
| Price limit enforced only in Genie | It comes from the user's words; MCP has only the tools' inputs | Other MCP clients must respect it themselves |
| One service for web, REST and MCP | One deployment, one set of rules | Parts cannot scale separately |
| Stateless MCP requests | Works across instances | No server-initiated messages |

**What the server cannot prove.** Over MCP, the server can require a preview and a flag, but it cannot prove that a human said yes. That depends on the client. Genie adds its own check.

## With more time

Push live order status to the chat, learn preferences from past orders, use real addresses and road travel time, and move rate limits to shared storage.
