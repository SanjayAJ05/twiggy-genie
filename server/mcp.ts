import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  addToCart,
  addToCartInputSchema,
  cancelOrder,
  getMenuForUser,
  getMenuInputSchema,
  orderIdInputSchema,
  OrderServiceError,
  placeOrder,
  placeOrderInputSchema,
  previewOrder,
  searchRestaurantsForUser,
  searchRestaurantsInputSchema,
  trackOrder,
  viewCart,
  type DbPool,
} from './orderService.ts';

function nullableString(stringDescription: string, nullDescription: string) {
  return z.union([
    z.string().describe(stringDescription),
    z.null().describe(nullDescription),
  ]);
}

const safeDishOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  price: z.number(),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
  rating: z.number(),
});

const searchRestaurantsOutputSchema = {
  city: z.string(),
  restaurants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      cuisine: z.string(),
      rating: z.number(),
      open_hours: z.string(),
      is_open: z.boolean(),
      accepting_orders: z.boolean(),
      price_band: z.number(),
      distance_km: z.number(),
      eta_minutes: z.number(),
      safe_dishes: z.array(safeDishOutputSchema),
    }),
  ),
};

const getMenuOutputSchema = {
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    rating: z.number(),
    open_hours: z.string(),
    is_open: z.boolean(),
    accepting_orders: z.boolean(),
    price_band: z.number(),
    distance_km: z.number(),
  }),
  dishes: z.array(
    safeDishOutputSchema.extend({
      allowed: z.boolean(),
      reasons: z.array(z.string()),
    }),
  ),
};

const cartItemOutputSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
  prep_minutes: z.number(),
});

const cartOutputSchema = {
  restaurant_id: nullableString('Restaurant ID', 'Empty cart'),
  restaurant_name: nullableString('Restaurant name', 'Empty cart'),
  items: z.array(cartItemOutputSchema),
  item_count: z.number(),
  total: z.number(),
};

const previewOrderOutputSchema = {
  confirmation_id: z.string(),
  expires_at: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(cartItemOutputSchema),
  total: z.number(),
  eta_minutes: z.number(),
  requires_extra_confirmation: z.boolean(),
  extra_confirmation_reasons: z.array(z.string()),
};

const orderOutputSchema = {
  order_id: z.string(),
  status: z.enum([
    'PLACED',
    'ACCEPTED',
    'PREPARING',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'CANCELLED',
  ]),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  items: z.array(cartItemOutputSchema),
  total: z.number(),
  eta_minutes: z.number(),
  placed_at: z.string(),
  cancelled_at: nullableString('ISO cancellation timestamp', 'Order is not cancelled'),
  elapsed_seconds: z.number(),
};

function toolSuccess<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function toolError(error: unknown) {
  if (error instanceof OrderServiceError) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({
            code: error.code,
            message: error.message,
            reasons: error.reasons,
          }),
        },
      ],
    };
  }
  console.error(
    'MCP tool execution error:',
    error instanceof Error ? error.message : 'Unknown error',
  );
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({
          code: 'INTERNAL_ERROR',
          message: 'Internal server error',
          reasons: [],
        }),
      },
    ],
  };
}

export function createMcpServer(userId: string, pool: DbPool): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search restaurants in the user city (defaults to profile city) and return dishes that are safe for this user. If nothing is found, search again without dish_query.',
      inputSchema: searchRestaurantsInputSchema.shape,
      outputSchema: searchRestaurantsOutputSchema,
    },
    async (args) => {
      try {
        const result = await searchRestaurantsForUser(pool, userId, args);
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Menu',
      description:
        'Get the menu for a restaurant with each dish marked allowed true/false and reasons.',
      inputSchema: getMenuInputSchema.shape,
      outputSchema: getMenuOutputSchema,
    },
    async (args) => {
      try {
        const result = await getMenuForUser(pool, userId, args);
        return toolSuccess(result);
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add to Cart',
      description:
        'Add or set a dish quantity (0-50) in the user cart. mode="set" with quantity 0 removes the dish. One restaurant per cart.',
      inputSchema: addToCartInputSchema.shape,
      outputSchema: cartOutputSchema,
    },
    async (args) => {
      try {
        const result = await addToCart(pool, userId, args);
        return toolSuccess({ ...result });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the current user cart contents and total.',
      inputSchema: {},
      outputSchema: cartOutputSchema,
    },
    async () => {
      try {
        const result = await viewCart(pool, userId);
        return toolSuccess({ ...result });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Validate the cart against all safety rules and return a single-use confirmation_id valid for 5 minutes.',
      inputSchema: {},
      outputSchema: previewOrderOutputSchema,
    },
    async () => {
      try {
        const result = await previewOrder(pool, userId);
        return toolSuccess({ ...result });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place an order using a valid confirmation_id from preview_order. Only call after the user has confirmed the preview. Set confirm_high_value=true when flagged, which needs a separate yes.',
      inputSchema: placeOrderInputSchema.shape,
      outputSchema: orderOutputSchema,
    },
    async (args) => {
      try {
        const result = await placeOrder(pool, userId, args);
        return toolSuccess({ ...result });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description: 'Track the live status of one of the user orders.',
      inputSchema: orderIdInputSchema.shape,
      outputSchema: orderOutputSchema,
    },
    async (args) => {
      try {
        const result = await trackOrder(pool, userId, args);
        return toolSuccess({ ...result });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel one of the user orders while status is PLACED or ACCEPTED.',
      inputSchema: orderIdInputSchema.shape,
      outputSchema: orderOutputSchema,
    },
    async (args) => {
      try {
        const result = await cancelOrder(pool, userId, args);
        return toolSuccess({ ...result });
      } catch (error) {
        return toolError(error);
      }
    },
  );

  return server;
}
