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
  F[Friend with shared link] -->|guest token| H[Share API /api/share]
  H --> S
```

## Main files

| File | Role |
|---|---|
| `server/orderService.ts` | Cart, preview, place, track, cancel and safety rules |
| `server/mcp.ts` | The eight MCP tools and their schemas |
| `server/chatAgent.ts` | Genie loop, confirmation gate, price limit, model fallback |
| `server/authRoutes.ts` | Sign up, log in, sessions, tokens, eval token |
| `server/search.ts`, `geo.ts`, `openHours.ts` | Search, ETA, opening hours |
| `server/orderRoutes.ts` | Cart, order and group endpoints, live status stream |
| `server/shareRoutes.ts`, `shareService.ts` | Shared-link group orders and guest access |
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
| `group_members`, `group_order_settings` | Guests' diet and allergies, and the on/off switch |
| `group_share_links`, `group_guest_sessions` | Hashed link and guest tokens, expiry, revocation |
| `group_cart_contributions` | Who added which dish, and how many |

## Safety design

**Rules live in code.** Restaurant open status, city, allergens and diet are checked in `add_to_cart`, `preview_order` and `place_order`. Tool inputs cannot loosen the profile.

**Confirmation id.** `preview_order` creates a random id bound to the user, a hash of the cart and the total. It expires after 5 minutes and works once. `place_order` locks the row, checks all of this and re-runs the rules. A per-user lock stops two ids from creating two orders for one cart.

**High value.** Over ₹2,000 or over budget needs `confirm_high_value=true`. In Genie it needs a second separate "yes".

**Genie cannot place orders by itself.** The model is not given `place_order`. Server code calls it only after the Confirm button or a whole message such as "yes", "haan", "confirm", "haan kar do" or "confirm kar do". Messages with changes or "nahi" do not confirm.

**Prompt injection.** Restaurant descriptions are stored but never returned by search, menu or MCP tools, so they do not reach the model.

**Group orders.** When switched on, the profile that the order rules load uses the union of everyone's allergies and the strictest diet (jain, veg, eggetarian, nonveg). It can only tighten rules, applies to Genie and MCP, and a preview made before a change is checked again when the order is placed.

**Shared-link guests.** The host creates a link that lasts 2 hours; only one is active at a time and the host can revoke it. A friend joins without an account by giving a name, diet and allergies, which turns group mode on. The guest token works only on `/api/share` for that link. Guests can see safe dishes, add to the host's cart and remove only what they added. They cannot see the host's profile, address or orders, chat, preview or place an order. Every guest add goes through the same `add_to_cart` rules, and any change by a guest cancels the host's pending preview. Join and guest requests are rate limited.

**Allergies stated in chat** are only ever added, never removed, and only from words inside the allergy phrase.

**Secrets.** Passwords are hashed with scrypt and a salt. Tokens are stored as hashes.

## Live tracking and memory

`GET /api/orders/stream` is a Server-Sent Events stream for the signed-in user. Every 3 seconds it derives each order's status and sends only changes. The status lines shown in chat are not sent to the model.

Preference memory is read from the user's own past orders (cancelled ones ignored); the top three dishes are summarised for the model. A reorder goes through the same cart, safety checks, preview and confirmation.

## Voice

Speech input and spoken replies use the browser's own speech features. Spoken replies are off until the user turns them on. Dictated text goes into the message box and is never sent by itself.

## Trade-offs

| Choice | Why | Cost |
|---|---|---|
| Status derived from elapsed time | No background worker; survives restarts and scale to zero | Demo timings only (delivered in 5 minutes) |
| `is_open` decides ordering; opening hours optional | Tests run at any hour would otherwise find most places closed | Hours are not enforced by default |
| Price limit enforced only in Genie | It comes from the user's words; MCP has only the tools' inputs | Other MCP clients must respect it themselves |
| One service for web, REST and MCP | One deployment, one set of rules | Parts cannot scale separately |
| Stateless MCP requests | Works across instances | No server-initiated messages |
| Tracking polls the database | No message broker needed | One query loop per open chat page |
| Memory from order history | No separate preference store | Learns only what was ordered |
| Group shares the host's cart | One set of rules, one confirmation by the host | No separate carts or bill splitting |
| Friends join by link without an account | Quick to join | Anyone holding the link can join and add dishes until it expires or is revoked |
| Revoking a link keeps group members | Their allergies stay protected for the current order | The host removes them by hand |

**What the server cannot prove.** Over MCP, the server can require a preview and a flag, but it cannot prove that a human said yes. That depends on the client. Genie adds its own check.

## With more time

Use real addresses and road travel time, move rate limits to shared storage, and add separate bills for group members.
