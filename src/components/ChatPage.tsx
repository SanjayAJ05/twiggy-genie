import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  RefreshCw,
  Send,
  ShoppingBag,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  cancelOrder,
  confirmChatOrder,
  getChatHistory,
  listOrders,
  sendChatMessage,
  type CartView,
  type ChatStreamEvent,
  type ChatToolTraceEntry,
  type OrderStatus,
  type OrderView,
  type PendingConfirmationState,
  type StoredChatMessage,
} from '../lib/api.ts';

interface LiveToolTrace extends ChatToolTraceEntry {
  pending?: boolean;
}

interface DisplayMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  tool_calls: LiveToolTrace[];
  isError?: boolean;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  latency_ms?: number;
}

const EMPTY_CART: CartView = {
  restaurant_id: null,
  restaurant_name: null,
  items: [],
  item_count: 0,
  total: 0,
};

function formatCurrency(amount: number): string {
  return `₹${Number.isFinite(amount) ? amount.toFixed(0) : '0'}`;
}

function formatJsonCompact(value: unknown): string {
  try {
    const raw = JSON.stringify(value, null, 2);
    if (!raw) {
      return '';
    }
    return raw.length > 1600 ? `${raw.slice(0, 1600)}\n…` : raw;
  } catch {
    return String(value);
  }
}

function statusClasses(status: OrderStatus): string {
  switch (status) {
    case 'DELIVERED':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'CANCELLED':
      return 'bg-red-50 text-red-700 border-red-200';
    case 'OUT_FOR_DELIVERY':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    default:
      return 'bg-neutral-100 text-neutral-800 border-neutral-200';
  }
}

function formatStatusLabel(status: OrderStatus): string {
  return status.replaceAll('_', ' ');
}

function toDisplayMessage(message: StoredChatMessage): DisplayMessage {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    tool_calls: message.tool_calls,
    input_tokens: message.input_tokens,
    output_tokens: message.output_tokens,
    total_tokens: message.total_tokens,
    latency_ms: message.latency_ms,
  };
}

function ToolTraceList({ traces }: { traces: LiveToolTrace[] }) {
  const [expanded, setExpanded] = useState(false);
  if (traces.length === 0) {
    return null;
  }

  return (
    <div className="mb-2 border border-neutral-200 rounded-md bg-neutral-50 text-xs">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-neutral-700 hover:bg-neutral-100"
      >
        <span className="flex items-center gap-1.5 font-medium">
          <Wrench className="h-3.5 w-3.5 text-neutral-500" />
          {traces.length} tool {traces.length === 1 ? 'step' : 'steps'}
          <span className="font-normal text-neutral-500">
            ({traces.map((t) => t.name).join(', ')})
          </span>
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 text-neutral-500 shrink-0" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-neutral-500 shrink-0" />
        )}
      </button>

      {expanded && (
        <div className="divide-y divide-neutral-200 border-t border-neutral-200">
          {traces.map((trace) => (
            <div key={trace.id} className="px-2.5 py-2 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-medium text-neutral-900">{trace.name}</span>
                {trace.pending ? (
                  <span className="text-neutral-500">running…</span>
                ) : trace.ok ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" /> ok
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-red-700">
                    <XCircle className="h-3 w-3" /> error
                  </span>
                )}
              </div>
              {Object.keys(trace.args ?? {}).length > 0 && (
                <pre className="overflow-x-auto rounded bg-white p-1.5 text-[11px] text-neutral-700 border border-neutral-200">
                  {formatJsonCompact(trace.args)}
                </pre>
              )}
              {!trace.pending && trace.result !== undefined && (
                <pre className="overflow-x-auto rounded bg-white p-1.5 text-[11px] text-neutral-600 border border-neutral-200">
                  {formatJsonCompact(trace.result)}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ChatPage() {
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [cart, setCart] = useState<CartView>(EMPTY_CART);
  const [pending, setPending] = useState<PendingConfirmationState | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [statusLabel, setStatusLabel] = useState('Starting…');
  const [refreshingOrders, setRefreshingOrders] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const knownOrderStatusesRef = useRef<Map<string, OrderStatus>>(new Map());
  const seenTransitionsRef = useRef<Set<string>>(new Set());
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    let active = true;
    getChatHistory()
      .then((data) => {
        if (!active) {
          return;
        }
        setMessages(data.messages.map(toDisplayMessage));
        setCart(data.cart);
        setPending(data.pending_confirmation);
        setOrders(data.orders);
        for (const order of data.orders) {
          knownOrderStatusesRef.current.set(order.order_id, order.status);
          seenTransitionsRef.current.add(`${order.order_id}:${order.status}`);
        }
      })
      .catch((err) => {
        if (!active) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Failed to load chat history.');
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (loading || typeof EventSource === 'undefined') {
      return;
    }

    const closeStream = () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
    };

    const source = new EventSource('/api/orders/stream', { withCredentials: true });
    eventSourceRef.current = source;

    source.addEventListener('snapshot', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as {
          orders?: OrderView[];
        };
        if (!Array.isArray(payload.orders)) {
          return;
        }
        setOrders(payload.orders);
        // Seed state on connect and reconnect without adding chat lines.
        for (const order of payload.orders) {
          knownOrderStatusesRef.current.set(order.order_id, order.status);
          seenTransitionsRef.current.add(`${order.order_id}:${order.status}`);
        }
      } catch {
        // Ignore malformed SSE payload
      }
    });

    source.addEventListener('order_status', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as {
          order?: OrderView;
        };
        const updated = payload.order;
        if (!updated || !updated.order_id || !updated.status) {
          return;
        }
        setOrders((prev) => {
          const exists = prev.some((o) => o.order_id === updated.order_id);
          if (exists) {
            return prev.map((o) => (o.order_id === updated.order_id ? updated : o));
          }
          return [updated, ...prev];
        });

        const prevStatus = knownOrderStatusesRef.current.get(updated.order_id);
        const transitionKey = `${updated.order_id}:${updated.status}`;
        knownOrderStatusesRef.current.set(updated.order_id, updated.status);

        if (
          prevStatus !== undefined &&
          prevStatus !== updated.status &&
          !seenTransitionsRef.current.has(transitionKey)
        ) {
          seenTransitionsRef.current.add(transitionKey);
          setMessages((prev) => [
            ...prev,
            {
              id: `order-status-${updated.order_id}-${updated.status}`,
              role: 'system',
              content: `${updated.restaurant_name}: your order is now ${updated.status}`,
              tool_calls: [],
            },
          ]);
        } else {
          seenTransitionsRef.current.add(transitionKey);
        }
      } catch {
        // Ignore malformed SSE payload
      }
    });

    window.addEventListener('pagehide', closeStream);
    window.addEventListener('beforeunload', closeStream);
    window.addEventListener('tg-logout', closeStream);

    return () => {
      window.removeEventListener('pagehide', closeStream);
      window.removeEventListener('beforeunload', closeStream);
      window.removeEventListener('tg-logout', closeStream);
      closeStream();
    };
  }, [loading]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pending]);

  async function runStream(
    userLabel: string,
    starter: (onEvent: (event: ChatStreamEvent) => void) => Promise<void>,
  ) {
    setError(null);
    setSending(true);
    setStatusLabel('Connecting…');

    const tempUserId = `user-${Date.now()}`;
    const tempAssistantId = `assistant-${Date.now()}`;

    setMessages((prev) => [
      ...prev,
      { id: tempUserId, role: 'user', content: userLabel, tool_calls: [] },
      { id: tempAssistantId, role: 'assistant', content: '', tool_calls: [] },
    ]);

    let receivedStreamContent = false;
    let streamErrored = false;

    const handleEvent = (evt: ChatStreamEvent) => {
      if (evt.event === 'status') {
        setStatusLabel(evt.data.label || `${evt.data.stage}…`);
      } else if (evt.event === 'text') {
        receivedStreamContent = true;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId ? { ...m, content: m.content + evt.data.delta } : m,
          ),
        );
      } else if (evt.event === 'tool_call') {
        receivedStreamContent = true;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId
              ? {
                  ...m,
                  tool_calls: [
                    ...m.tool_calls,
                    {
                      id: evt.data.id,
                      name: evt.data.name,
                      args: evt.data.args,
                      ok: true,
                      result: undefined,
                      pending: true,
                    },
                  ],
                }
              : m,
          ),
        );
      } else if (evt.event === 'tool_result') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId
              ? {
                  ...m,
                  tool_calls: m.tool_calls.map((t) =>
                    t.id === evt.data.id
                      ? { ...t, ok: evt.data.ok, result: evt.data.result, pending: false }
                      : t,
                  ),
                }
              : m,
          ),
        );
      } else if (evt.event === 'cart') {
        setCart(evt.data);
      } else if (evt.event === 'preview') {
        setPending(evt.data);
      } else if (evt.event === 'order') {
        knownOrderStatusesRef.current.set(evt.data.order_id, evt.data.status);
        seenTransitionsRef.current.add(`${evt.data.order_id}:${evt.data.status}`);
        setOrders((prev) => {
          const rest = prev.filter((o) => o.order_id !== evt.data.order_id);
          return [evt.data, ...rest];
        });
      } else if (evt.event === 'error') {
        streamErrored = true;
        receivedStreamContent = true;
        const metaParts = [
          evt.data.stage ? `stage: ${evt.data.stage}` : null,
          evt.data.name ? evt.data.name : null,
          typeof evt.data.status === 'number' ? `HTTP ${evt.data.status}` : null,
        ].filter(Boolean);
        const formatted = metaParts.length > 0
          ? `[${metaParts.join(' · ')}] ${evt.data.message}`
          : evt.data.message;
        setError(formatted);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId
              ? {
                  ...m,
                  isError: true,
                  content: m.content ? `${m.content}\n\n${formatted}` : formatted,
                }
              : m,
          ),
        );
      } else if (evt.event === 'done') {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === tempAssistantId
              ? {
                  ...m,
                  id: evt.data.message_id || m.id,
                  input_tokens: evt.data.input_tokens,
                  output_tokens: evt.data.output_tokens,
                  total_tokens: evt.data.total_tokens,
                  latency_ms: evt.data.latency_ms,
                }
              : m,
          ),
        );
      }
    };

    try {
      await starter(handleEvent);
    } catch (err) {
      streamErrored = true;
      setError(err instanceof Error ? err.message : 'Unable to reach Genie right now.');
    } finally {
      if (streamErrored && !receivedStreamContent) {
        setMessages((prev) => prev.filter((m) => m.id !== tempAssistantId));
      }
      setSending(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending) {
      return;
    }
    setInput('');
    void runStream(trimmed, (onEvent) => sendChatMessage(trimmed, onEvent));
  }

  function handleConfirm() {
    if (!pending || sending) {
      return;
    }
    void runStream('Confirm', (onEvent) => confirmChatOrder(onEvent));
  }

  async function handleRefreshOrders() {
    setRefreshingOrders(true);
    setError(null);
    try {
      const res = await listOrders();
      setOrders(res.orders);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh orders.');
    } finally {
      setRefreshingOrders(false);
    }
  }

  async function handleCancelOrder(orderId: string) {
    setCancellingId(orderId);
    setError(null);
    try {
      const updated = await cancelOrder(orderId);
      setOrders((prev) => prev.map((o) => (o.order_id === updated.order_id ? updated : o)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel order.');
    } finally {
      setCancellingId(null);
    }
  }

  if (loading) {
    return (
      <div className="w-full py-12 text-center text-sm text-neutral-600">
        Loading Genie chat…
      </div>
    );
  }

  return (
    <div className="grid w-full grid-cols-1 gap-6 lg:grid-cols-3">
      {/* Main chat column */}
      <section className="flex h-[calc(100vh-140px)] min-h-[520px] flex-col rounded-lg border border-neutral-200 bg-white lg:col-span-2">
        <div className="border-b border-neutral-200 px-4 py-3">
          <h1 className="text-base font-semibold text-neutral-900">Twiggy Genie</h1>
          <p className="text-xs text-neutral-500">
            Search menus, edit your cart, update allergies, and preview orders before confirming.
          </p>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
          {messages.length === 0 && (
            <div className="rounded-md border border-dashed border-neutral-300 bg-neutral-50 p-4 text-sm text-neutral-600">
              Try asking: <span className="font-medium text-neutral-800">&ldquo;Find a spicy veg dinner under ₹400 arriving in 45 minutes&rdquo;</span>
            </div>
          )}

          {messages.map((msg, msgIdx) => {
            if (msg.role === 'system') {
              return (
                <div key={msg.id} className="flex justify-center">
                  <p className="rounded-md bg-neutral-100 px-3 py-1 text-xs text-neutral-600">
                    {msg.content}
                  </p>
                </div>
              );
            }
            const isActiveStream =
              msg.role === 'assistant' && sending && msgIdx === messages.length - 1;
            const hasContent = msg.content.trim().length > 0;
            const hasTools = msg.role === 'assistant' && msg.tool_calls.length > 0;
            if (msg.role === 'assistant' && !hasContent && !hasTools && !msg.isError && !isActiveStream) {
              return null;
            }
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div className="w-full max-w-[88%]">
                  {hasTools && <ToolTraceList traces={msg.tool_calls} />}
                  {(hasContent || msg.isError || isActiveStream) && (
                    <div
                      className={
                        msg.role === 'user'
                          ? 'ml-auto w-fit max-w-full rounded-lg bg-neutral-900 px-3.5 py-2 text-sm text-white whitespace-pre-wrap'
                          : msg.isError
                            ? 'rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800 whitespace-pre-wrap'
                            : 'rounded-lg border border-neutral-200 bg-neutral-50 px-3.5 py-2.5 text-sm text-neutral-900 whitespace-pre-wrap'
                      }
                    >
                      {hasContent ? msg.content : statusLabel}
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {pending && (
            <div className="rounded-lg border border-neutral-300 bg-white p-4 shadow-xs">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-neutral-900">
                    Order Preview — {pending.preview.restaurant_name}
                  </h2>
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-neutral-600">
                    <Clock className="h-3.5 w-3.5" />
                    ETA {pending.preview.eta_minutes} min
                  </p>
                </div>
                <span className="text-sm font-semibold text-neutral-900">
                  {formatCurrency(pending.preview.total)}
                </span>
              </div>

              <ul className="mt-3 divide-y divide-neutral-100 border-y border-neutral-100 text-sm">
                {pending.preview.items.map((item) => (
                  <li key={item.dish_id} className="flex items-center justify-between py-1.5">
                    <span className="text-neutral-800">
                      {item.quantity} × {item.name}
                    </span>
                    <span className="text-neutral-700">{formatCurrency(item.line_total)}</span>
                  </li>
                ))}
              </ul>

              {pending.requires_extra_confirmation && (
                <div className="mt-3 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <div className="space-y-1">
                    <p className="font-medium">Extra confirmation required</p>
                    <ul className="list-disc pl-4 space-y-0.5">
                      {pending.extra_confirmation_reasons.map((reason, idx) => (
                        <li key={idx}>{reason}</li>
                      ))}
                    </ul>
                    <p className="text-amber-800">
                      {pending.awaiting_high_value_confirm
                        ? 'Confirm a second time below (or reply "yes") to place this high-value order.'
                        : 'A second separate confirmation will be requested before placing this order.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="mt-3 flex items-center justify-between gap-3">
                <p className="text-xs text-neutral-500">
                  Any other message cancels this preview.
                </p>
                <button
                  type="button"
                  disabled={sending}
                  onClick={handleConfirm}
                  className={
                    pending.awaiting_high_value_confirm
                      ? 'rounded-md bg-amber-700 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-amber-800 disabled:opacity-50'
                      : 'rounded-md bg-neutral-900 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50'
                  }
                >
                  {pending.awaiting_high_value_confirm ? 'Confirm High-Value Order' : 'Confirm'}
                </button>
              </div>
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>

        {error && (
          <div className="mx-4 mb-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="border-t border-neutral-200 p-3 flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              pending
                ? 'Type "yes" to confirm, or another message to edit/cancel…'
                : 'Ask Genie for dishes, edits, or checkout…'
            }
            disabled={sending}
            className="flex-1 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-neutral-900 focus:outline-none disabled:bg-neutral-100"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex items-center gap-1.5 rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
            Send
          </button>
        </form>
      </section>

      {/* Right sidebar: Cart + Orders */}
      <aside className="space-y-4">
        <div className="rounded-lg border border-neutral-200 bg-white p-4">
          <div className="flex items-center gap-2 border-b border-neutral-200 pb-2.5">
            <ShoppingBag className="h-4 w-4 text-neutral-700" />
            <h2 className="text-sm font-semibold text-neutral-900">Cart</h2>
            <span className="ml-auto text-xs text-neutral-500">
              {cart.item_count} {cart.item_count === 1 ? 'item' : 'items'}
            </span>
          </div>

          {cart.items.length === 0 ? (
            <p className="mt-3 text-sm text-neutral-500">Your cart is empty.</p>
          ) : (
            <div className="mt-3 space-y-2">
              {cart.restaurant_name && (
                <p className="text-xs font-medium text-neutral-700">{cart.restaurant_name}</p>
              )}
              <ul className="divide-y divide-neutral-100 text-sm">
                {cart.items.map((item) => (
                  <li key={item.dish_id} className="flex items-center justify-between py-1.5">
                    <span className="text-neutral-800">
                      {item.quantity} × {item.name}
                    </span>
                    <span className="text-neutral-700">{formatCurrency(item.line_total)}</span>
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between border-t border-neutral-200 pt-2 text-sm font-semibold text-neutral-900">
                <span>Total</span>
                <span>{formatCurrency(cart.total)}</span>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-neutral-200 bg-white p-4">
          <div className="flex items-center justify-between border-b border-neutral-200 pb-2.5">
            <h2 className="text-sm font-semibold text-neutral-900">Orders</h2>
            <button
              type="button"
              onClick={() => void handleRefreshOrders()}
              disabled={refreshingOrders}
              className="inline-flex items-center gap-1 text-xs text-neutral-600 hover:text-neutral-900 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingOrders ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          {orders.length === 0 ? (
            <p className="mt-3 text-sm text-neutral-500">No orders placed yet.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {orders.map((order) => {
                const canCancel = order.status === 'PLACED' || order.status === 'ACCEPTED';
                return (
                  <li
                    key={order.order_id}
                    className="rounded-md border border-neutral-200 bg-neutral-50 p-3 text-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-medium text-neutral-900">{order.restaurant_name}</p>
                        <p className="font-mono text-[11px] text-neutral-500">{order.order_id}</p>
                      </div>
                      <span
                        className={`rounded border px-2 py-0.5 text-[11px] font-medium ${statusClasses(order.status)}`}
                      >
                        {formatStatusLabel(order.status)}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-xs text-neutral-600">
                      <span>{formatCurrency(order.total)}</span>
                      <span>ETA {order.eta_minutes} min</span>
                    </div>
                    {canCancel && (
                      <button
                        type="button"
                        disabled={cancellingId === order.order_id}
                        onClick={() => void handleCancelOrder(order.order_id)}
                        className="mt-2 w-full rounded border border-red-200 bg-white px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                      >
                        {cancellingId === order.order_id ? 'Cancelling…' : 'Cancel order'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
    </div>
  );
}
