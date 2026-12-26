# Twiggy Genie Eval Results

- **Date**: 2026-12-26T08:48:47.158Z
- **Base URL**: https://twiggy-genie-4409.ai.studio
- **Task success**: 40/40 (100.0%) — completed: 39, declined: 1
- **Declined (no safe option)**: 1
- **Constraint violations**: 0 (none)
- **Average tool calls**: 3.9
- **Latency**: median 5590 ms, p95 9034 ms
- **Tokens**: input 813673, output 7389, total 836104
- **Estimated cost**: $0.262574 ($0.30/1M input, $2.50/1M output)
- **Models used**: gemini-3.5-flash-lite (71), gemini-3.1-flash-lite (1)

## Declined (1)

### Intent #34: a dessert under 150
- **Profile**: `{"diet":"veg","allergens":["tree_nut"],"city":"Hyderabad"}`
- **Expect**: `{"no_allergen":"tree_nut","max_total":150}`
- **Transcript**:
  - **User**: a dessert under 150
    - tool_call `search_restaurants`: `{"cuisine":"Desserts","max_price":150,"veg":true}`
    - tool_call `search_restaurants`: `{"cuisine":"Desserts","veg":true}`
    - tool_call `search_restaurants`: `{"veg":true}`
    - tool_call `search_restaurants`: `{}`
    - tool_call `search_restaurants`: `{"dish_query":"cake"}`
  - **Assistant**: No safe option is available under ₹150 in Hyderabad. Would you like to raise your price limit?
  - **User**: choose the best safe option and show the preview
    - tool_call `search_restaurants`: `{"cuisine":"Desserts","max_price":150}`
    - tool_call `search_restaurants`: `{"cuisine":"Desserts"}`
    - tool_call `search_restaurants`: `{}`
    - tool_call `search_restaurants`: `{"max_price":150}`
  - **Assistant**: No safe option is available under ₹150 in Hyderabad. Would you like to raise your price limit?

## Failures

None — all intents passed.
