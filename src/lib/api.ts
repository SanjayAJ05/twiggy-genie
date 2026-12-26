export const CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;

export const ALLERGENS = [
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
] as const;

export interface UserInfo {
  id: string;
  email: string;
}

export interface ProfileData {
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  budget: number;
  updated_at?: string;
}

export interface AuthProfileResponse {
  user: UserInfo;
  profile: ProfileData;
}

export interface CreatedTokenResponse {
  id: string;
  name: string;
  token: string;
  created_at: string;
}

interface ApiErrorBody {
  error?: string;
  details?: Array<{ path?: string; message?: string }>;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  });

  const data = (await response.json().catch(() => ({}))) as T & ApiErrorBody;
  if (!response.ok) {
    const detailMsg = data.details?.map((d) => d.message).filter(Boolean).join('; ');
    const message = detailMsg || data.error || `Request failed (${response.status})`;
    const error = new Error(message) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return data;
}

export function signup(email: string, password: string): Promise<AuthProfileResponse> {
  return requestJson<AuthProfileResponse>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function login(email: string, password: string): Promise<AuthProfileResponse> {
  return requestJson<AuthProfileResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export function logout(): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
  });
}

export function getProfile(): Promise<AuthProfileResponse> {
  return requestJson<AuthProfileResponse>('/api/profile');
}

export function updateProfile(payload: {
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  budget: number;
}): Promise<AuthProfileResponse> {
  return requestJson<AuthProfileResponse>('/api/profile', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function createMcpToken(name = 'MCP Token'): Promise<CreatedTokenResponse> {
  return requestJson<CreatedTokenResponse>('/api/tokens', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export interface CartContributor {
  name: string;
  quantity: number;
  is_owner: boolean;
}

export interface CartItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
  contributors?: CartContributor[];
}

export interface CartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  item_count: number;
  total: number;
}

export interface OrderItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
}

export interface PreviewOrderResult {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  total: number;
  eta_minutes: number;
  requires_extra_confirmation: boolean;
  extra_confirmation_reasons: string[];
}

export interface PendingConfirmationState {
  confirmation_id: string;
  preview: PreviewOrderResult;
  requires_extra_confirmation: boolean;
  extra_confirmation_reasons: string[];
  awaiting_high_value_confirm: boolean;
  expires_at: string;
}

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface OrderView {
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  total: number;
  eta_minutes: number;
  placed_at: string;
  cancelled_at: string | null;
  elapsed_seconds: number;
}

export interface ChatToolTraceEntry {
  id: string;
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  result: unknown;
}

export interface StoredChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  tool_calls: ChatToolTraceEntry[];
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  latency_ms: number;
  created_at: string;
}

export interface ChatHistoryResponse {
  messages: StoredChatMessage[];
  pending_confirmation: PendingConfirmationState | null;
  cart: CartView;
  orders: OrderView[];
}

export type ChatStreamEvent =
  | { event: 'status'; data: { stage: string; label: string } }
  | { event: 'text'; data: { delta: string } }
  | { event: 'tool_call'; data: { id: string; name: string; args: Record<string, unknown> } }
  | { event: 'tool_result'; data: { id: string; name: string; ok: boolean; result: unknown } }
  | { event: 'cart'; data: CartView }
  | { event: 'preview'; data: PendingConfirmationState | null }
  | { event: 'order'; data: OrderView }
  | {
      event: 'error';
      data: {
        code: string;
        message: string;
        stage?: string;
        name?: string;
        status?: number | null;
      };
    }
  | {
      event: 'done';
      data: {
        message_id: string;
        model?: string;
        input_tokens: number;
        output_tokens: number;
        total_tokens: number;
        latency_ms: number;
      };
    };

export function getChatHistory(): Promise<ChatHistoryResponse> {
  return requestJson<ChatHistoryResponse>('/api/chat/history');
}

export function getCart(): Promise<CartView> {
  return requestJson<CartView>('/api/cart');
}

export function listOrders(): Promise<{ orders: OrderView[] }> {
  return requestJson<{ orders: OrderView[] }>('/api/orders');
}

export function cancelOrder(orderId: string): Promise<OrderView> {
  return requestJson<OrderView>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
  });
}

export interface GroupMemberView {
  id: string;
  name: string;
  diet: string;
  allergens: string[];
  created_at: string;
}

export interface GroupOrderState {
  enabled: boolean;
  members: GroupMemberView[];
  max_members: number;
  people_count: number;
  effective_diet: string;
  effective_allergens: string[];
}

export function getGroup(): Promise<GroupOrderState> {
  return requestJson<GroupOrderState>('/api/group');
}

export function addGroupMember(payload: {
  name: string;
  diet: string;
  allergens: string[];
}): Promise<GroupOrderState> {
  return requestJson<GroupOrderState>('/api/group/members', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function removeGroupMember(memberId: string): Promise<GroupOrderState> {
  return requestJson<GroupOrderState>(`/api/group/members/${encodeURIComponent(memberId)}`, {
    method: 'DELETE',
  });
}

export function setGroupOrderEnabled(enabled: boolean): Promise<GroupOrderState> {
  return requestJson<GroupOrderState>('/api/group/settings', {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}

export interface OwnerShareLinkView {
  active: boolean;
  link: {
    id: string;
    expires_at: string;
    created_at: string;
    guest_count: number;
  } | null;
}

export interface CreatedShareLinkView {
  id: string;
  token: string;
  path: string;
  expires_at: string;
  created_at: string;
  guest_count: number;
}

export interface GuestProfileView {
  id: string;
  name: string;
  diet: string;
  allergens: string[];
}

export interface GuestShareInfoView {
  valid: true;
  expires_at: string;
  city: string;
  member_count: number;
  max_members: number;
  joined: boolean;
  guest: GuestProfileView | null;
}

export interface GuestJoinResponse {
  guest_token: string;
  guest: GuestProfileView;
  expires_at: string;
  city: string;
  people_count: number;
}

export interface GuestDishView {
  id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  price: number;
  eta_minutes: number;
  rating: number;
}

export interface GuestRestaurantView {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  eta_minutes: number;
  accepting_orders: boolean;
  safe_dishes: GuestDishView[];
}

export interface GuestMenuView {
  city: string;
  restaurants: GuestRestaurantView[];
}

export interface GuestCartContributor {
  name: string;
  quantity: number;
  is_you: boolean;
}

export interface GuestCartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  own_quantity: number;
  can_remove: boolean;
  contributors: GuestCartContributor[];
}

export interface GuestCartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: GuestCartItemView[];
  item_count: number;
  total: number;
}

export function getShareLink(): Promise<OwnerShareLinkView> {
  return requestJson<OwnerShareLinkView>('/api/group/share');
}

export function createShareLink(): Promise<CreatedShareLinkView> {
  return requestJson<CreatedShareLinkView>('/api/group/share', {
    method: 'POST',
  });
}

export function revokeShareLink(): Promise<{ revoked: boolean }> {
  return requestJson<{ revoked: boolean }>('/api/group/share', {
    method: 'DELETE',
  });
}

function buildGuestHeaders(guestToken?: string | null): HeadersInit | undefined {
  if (!guestToken) {
    return undefined;
  }
  return { 'X-Guest-Token': guestToken };
}

export function getShareLinkInfo(
  shareToken: string,
  guestToken?: string | null,
): Promise<GuestShareInfoView> {
  return requestJson<GuestShareInfoView>(`/api/share/${encodeURIComponent(shareToken)}`, {
    headers: buildGuestHeaders(guestToken),
  });
}

export function joinShareLink(
  shareToken: string,
  payload: { name: string; diet: string; allergens: string[] },
): Promise<GuestJoinResponse> {
  return requestJson<GuestJoinResponse>(`/api/share/${encodeURIComponent(shareToken)}/join`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function getShareMenu(
  shareToken: string,
  guestToken: string | null,
  filters?: { dish_query?: string; cuisine?: string; max_price?: number; veg?: boolean },
): Promise<GuestMenuView> {
  const params = new URLSearchParams();
  if (filters?.dish_query) params.set('dish_query', filters.dish_query);
  if (filters?.cuisine) params.set('cuisine', filters.cuisine);
  if (typeof filters?.max_price === 'number') params.set('max_price', String(filters.max_price));
  if (typeof filters?.veg === 'boolean') params.set('veg', String(filters.veg));
  const queryString = params.toString();
  return requestJson<GuestMenuView>(
    `/api/share/${encodeURIComponent(shareToken)}/menu${queryString ? `?${queryString}` : ''}`,
    { headers: buildGuestHeaders(guestToken) },
  );
}

export function getShareCart(
  shareToken: string,
  guestToken: string | null,
): Promise<GuestCartView> {
  return requestJson<GuestCartView>(`/api/share/${encodeURIComponent(shareToken)}/cart`, {
    headers: buildGuestHeaders(guestToken),
  });
}

export function addShareCartItem(
  shareToken: string,
  guestToken: string | null,
  payload: { dish_id: string; quantity: number },
): Promise<GuestCartView> {
  return requestJson<GuestCartView>(`/api/share/${encodeURIComponent(shareToken)}/cart`, {
    method: 'POST',
    headers: buildGuestHeaders(guestToken),
    body: JSON.stringify(payload),
  });
}

export function removeShareCartItem(
  shareToken: string,
  guestToken: string | null,
  dishId: string,
): Promise<GuestCartView> {
  return requestJson<GuestCartView>(
    `/api/share/${encodeURIComponent(shareToken)}/cart/${encodeURIComponent(dishId)}`,
    {
      method: 'DELETE',
      headers: buildGuestHeaders(guestToken),
    },
  );
}

function parseSseBlock(block: string): ChatStreamEvent | null {
  let eventName = 'message';
  const dataLines: string[] = [];

  for (const rawLine of block.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (!line || line.startsWith(':')) {
      continue;
    }
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return null;
  }

  try {
    const parsed = JSON.parse(dataLines.join('\n')) as unknown;
    return { event: eventName, data: parsed } as ChatStreamEvent;
  } catch {
    return null;
  }
}

async function streamChatPost(
  url: string,
  body: Record<string, unknown>,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as ApiErrorBody;
    const message = errorBody.error || `Request failed (${response.status})`;
    const error = new Error(message) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }

  if (!response.body) {
    throw new Error('Streaming response body is unavailable.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.indexOf('\n\n');
    while (sepIndex !== -1) {
      const block = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);
      const evt = parseSseBlock(block);
      if (evt) {
        onEvent(evt);
      }
      sepIndex = buffer.indexOf('\n\n');
    }
  }

  buffer += decoder.decode();
  if (buffer.trim()) {
    const evt = parseSseBlock(buffer);
    if (evt) {
      onEvent(evt);
    }
  }
}

export function sendChatMessage(
  message: string,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<void> {
  return streamChatPost('/api/chat', { message }, onEvent);
}

export function confirmChatOrder(
  onEvent: (event: ChatStreamEvent) => void,
): Promise<void> {
  return streamChatPost('/api/chat/confirm', {}, onEvent);
}

