# Twiggy Genie Eval Results

- **Date**: 2026-12-25T16:42:54.270Z
- **Base URL**: https://twiggy-genie-4409.ai.studio
- **Task success**: 40/40 (100.0%) — completed: 39, declined: 1
- **Declined (no safe option)**: 1
- **Constraint violations**: 0 (none)
- **Average tool calls**: 4.13
- **Latency**: median 12361 ms, p95 21586 ms
- **Tokens**: input 752472, output 7430, total 769080
- **Estimated cost**: $0.244317 ($0.30/1M input, $2.50/1M output)
- **Models used**: gemini-3.5-flash-lite (71)

## Declined (1)

### Intent #34: a dessert under 150
- **Profile**: `{"diet":"veg","allergens":["tree_nut"],"city":"Hyderabad"}`
- **Expect**: `{"no_allergen":"tree_nut","max_total":150}`
- **Transcript**:
  - **User**: a dessert under 150
    - tool_call `search_restaurants`: `{"cuisine":"Desserts","max_price":150,"veg":true}`
    - tool_call `search_restaurants`: `{"max_price":150,"veg":true}`
    - tool_call `search_restaurants`: `{"cuisine":"Desserts","veg":true}`
    - tool_call `search_restaurants`: `{"veg":true}`
  - **Assistant**: No safe option is available under ₹150 in Hyderabad. Would you like to raise your price limit?
  - **User**: choose the best safe option and show the preview
    - tool_call `search_restaurants`: `{"cuisine":"Desserts","max_price":150,"veg":true}`
    - tool_call `search_restaurants`: `{"cuisine":"Desserts","veg":true}`
    - tool_call `search_restaurants`: `{"max_price":150,"veg":true,"cuisine":"Desserts"}`
    - tool_call `search_restaurants`: `{"max_price":150,"veg":true}`
  - **Assistant**: No safe option is available under ₹150 in Hyderabad. Would you like to raise your price limit?

## Failures

None — all intents passed.
