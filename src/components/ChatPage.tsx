import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Mic,
  Receipt,
  RefreshCw,
  Send,
  ShoppingBag,
  Square,
  Users,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  Wrench,
  XCircle,
} from 'lucide-react';
import {
  cancelOrder,
  confirmChatOrder,
  getCart,
  getChatHistory,
  getGroup,
  listOrders,
  sendChatMessage,
  type CartView,
  type ChatStreamEvent,
  type ChatToolTraceEntry,
  type GroupOrderState,
  type OrderStatus,
  type OrderView,
  type PendingConfirmationState,
  type StoredChatMessage,
} from '../lib/api.ts';
import { getTimeOfDaySuggestions } from '../lib/timeSuggestions.ts';

interface LiveToolTrace extends ChatToolTraceEntry {
  pending?: boolean;
}

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

function pickIndianEnglishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const normalized = voices.map((voice) => ({
    voice,
    lang: (voice.lang || '').trim().toLowerCase().replaceAll('_', '-'),
    name: (voice.name || '').toLowerCase(),
  }));
  return (
    normalized.find((v) => v.lang === 'en-in')?.voice ??
    normalized.find((v) => v.lang.startsWith('en-in'))?.voice ??
    normalized.find((v) => v.lang.startsWith('en') && v.name.includes('india'))?.voice ??
    null
  );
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

const EXAMPLE_PROMPTS = [
  'Something spicy under ₹300',
  'A light vegetarian lunch',
  'Order something with paneer',
  'A dessert under ₹200',
] as const;

const ORDER_PROGRESS_STEPS: ReadonlyArray<{ status: OrderStatus; label: string }> = [
  { status: 'PLACED', label: 'Placed' },
  { status: 'ACCEPTED', label: 'Accepted' },
  { status: 'PREPARING', label: 'Preparing' },
  { status: 'OUT_FOR_DELIVERY', label: 'On the way' },
  { status: 'DELIVERED', label: 'Delivered' },
];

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
      return 'bg-red-50 text-red-800 border-red-200';
    case 'OUT_FOR_DELIVERY':
      return 'bg-orange-50 text-orange-800 border-orange-200';
    default:
      return 'bg-white text-stone-700 border-[#e7dfd5]';
  }
}

function formatStatusLabel(status: OrderStatus): string {
  if (status === 'OUT_FOR_DELIVERY') {
    return 'On the way';
  }
  const lower = status.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function OrderProgressBar({ status }: { status: OrderStatus }) {
  if (status === 'CANCELLED') {
    return (
      <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
        <XCircle className="h-4 w-4 shrink-0 text-red-700" aria-hidden="true" />
        <span>Order cancelled</span>
      </div>
    );
  }

  const currentIndex = ORDER_PROGRESS_STEPS.findIndex((step) => step.status === status);
  const safeIndex = currentIndex === -1 ? 0 : currentIndex;

  return (
    <div className="mt-3" aria-label={`Order progress: ${formatStatusLabel(status)}`}>
      <ol className="grid grid-cols-5 gap-1.5">
        {ORDER_PROGRESS_STEPS.map((step, idx) => {
          const isReached = idx <= safeIndex;
          const isCurrent = idx === safeIndex;
          return (
            <li key={step.status} className="min-w-0">
              <div
                className={`h-1.5 w-full rounded-full transition-colors ${
                  isReached ? 'bg-[#c2410c]' : 'bg-[#e7dfd5]'
                }`}
              />
              <span
                className={`mt-1.5 block text-center text-[10px] leading-tight sm:text-[11px] ${
                  isCurrent
                    ? 'font-semibold text-[#9a3412]'
                    : isReached
                      ? 'font-medium text-stone-800'
                      : 'text-stone-500'
                }`}
              >
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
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
    <div className="mb-2 overflow-hidden rounded-xl border border-[#e7dfd5] bg-[#fcf9f5] text-xs">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-stone-700 transition-colors hover:bg-[#f4eee5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-600"
      >
        <span className="flex min-w-0 items-center gap-1.5 font-medium">
          <Wrench className="h-3.5 w-3.5 shrink-0 text-stone-500" aria-hidden="true" />
          <span className="shrink-0">
            {traces.length} tool {traces.length === 1 ? 'step' : 'steps'}
          </span>
          <span className="truncate font-normal text-stone-600">
            ({traces.map((t) => t.name).join(', ')})
          </span>
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-stone-500" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-stone-500" aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="divide-y divide-[#e7dfd5] border-t border-[#e7dfd5]">
          {traces.map((trace) => (
            <div key={trace.id} className="space-y-1.5 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-medium text-[#1f1a17]">{trace.name}</span>
                {trace.pending ? (
                  <span className="text-stone-600">running…</span>
                ) : trace.ok ? (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-800">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> ok
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-red-800">
                    <XCircle className="h-3 w-3" aria-hidden="true" /> error
                  </span>
                )}
              </div>
              {Object.keys(trace.args ?? {}).length > 0 && (
                <pre className="overflow-x-auto rounded-lg border border-[#e7dfd5] bg-white p-2 text-[11px] text-stone-700">
                  {formatJsonCompact(trace.args)}
                </pre>
              )}
              {!trace.pending && trace.result !== undefined && (
                <pre className="overflow-x-auto rounded-lg border border-[#e7dfd5] bg-white p-2 text-[11px] text-stone-700">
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
  const [refreshingCart, setRefreshingCart] = useState(false);
  const [refreshingOrders, setRefreshingOrders] = useState(false);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [speechSupported] = useState<boolean>(() => getSpeechRecognitionConstructor() !== null);
  const [listening, setListening] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState<string | null>(null);
  const [ttsSupported] = useState<boolean>(() => isSpeechSynthesisSupported());
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [groupOrder, setGroupOrder] = useState<GroupOrderState | null>(null);
  const [timeSuggestions, setTimeSuggestions] = useState(() => getTimeOfDaySuggestions());
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const knownOrderStatusesRef = useRef<Map<string, OrderStatus>>(new Map());
  const seenTransitionsRef = useRef<Set<string>>(new Set());
  const eventSourceRef = useRef<EventSource | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voiceBaseInputRef = useRef<string>('');
  const ttsEnabledRef = useRef(false);
  const spokenMessageIdsRef = useRef<Set<string>>(new Set());

  function stopSpeaking() {
    if (!isSpeechSynthesisSupported()) {
      return;
    }
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore speech synthesis cancel errors
    }
  }

  function speakReplyOnce(messageKey: string, text: string) {
    if (!ttsEnabledRef.current || !isSpeechSynthesisSupported()) {
      return;
    }
    const cleaned = text.trim();
    if (!cleaned || spokenMessageIdsRef.current.has(messageKey)) {
      return;
    }
    spokenMessageIdsRef.current.add(messageKey);
    try {
      window.speechSynthesis.cancel();
      const utterance = new window.SpeechSynthesisUtterance(cleaned);
      utterance.lang = 'en-IN';
      const voice = pickIndianEnglishVoice(window.speechSynthesis.getVoices());
      if (voice) {
        utterance.voice = voice;
      }
      window.speechSynthesis.speak(utterance);
    } catch {
      // Ignore speech synthesis errors so chat stays usable
    }
  }

  useEffect(() => {
    ttsEnabledRef.current = ttsEnabled;
    if (!ttsEnabled) {
      stopSpeaking();
    }
  }, [ttsEnabled]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setTimeSuggestions(getTimeOfDaySuggestions());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const handleLeave = () => {
      stopSpeaking();
    };
    window.addEventListener('pagehide', handleLeave);
    window.addEventListener('beforeunload', handleLeave);
    window.addEventListener('tg-logout', handleLeave);
    return () => {
      window.removeEventListener('pagehide', handleLeave);
      window.removeEventListener('beforeunload', handleLeave);
      window.removeEventListener('tg-logout', handleLeave);
      stopSpeaking();
      if (recognitionRef.current) {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore abort errors during cleanup
        }
        recognitionRef.current = null;
      }
    };
  }, []);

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

    getGroup()
      .then((state) => {
        if (active) {
          setGroupOrder(state);
        }
      })
      .catch(() => {
        // Keep chat usable if group settings fail to load.
      });

    getCart()
      .then((enrichedCart) => {
        if (active) {
          setCart(enrichedCart);
        }
      })
      .catch(() => {
        // Chat history already populated the cart fallback.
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
    stopSpeaking();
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
    let assistantReplyText = '';

    const handleEvent = (evt: ChatStreamEvent) => {
      if (evt.event === 'status') {
        setStatusLabel(evt.data.label || `${evt.data.stage}…`);
      } else if (evt.event === 'text') {
        receivedStreamContent = true;
        assistantReplyText += evt.data.delta;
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
        void getCart()
          .then((enrichedCart) => setCart(enrichedCart))
          .catch(() => {});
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
        const finalId = evt.data.message_id || tempAssistantId;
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
        if (!streamErrored) {
          speakReplyOnce(finalId, assistantReplyText);
        }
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

  function stopVoiceInput() {
    const recognition = recognitionRef.current;
    if (!recognition) {
      setListening(false);
      return;
    }
    try {
      recognition.stop();
    } catch {
      recognitionRef.current = null;
      setListening(false);
    }
  }

  function handleToggleVoiceInput() {
    if (listening) {
      stopVoiceInput();
      return;
    }
    const RecognitionCtor = getSpeechRecognitionConstructor();
    if (!RecognitionCtor || sending) {
      return;
    }

    stopSpeaking();
    setVoiceMessage(null);
    const base = input.trim();
    voiceBaseInputRef.current = base;

    const recognition = new RecognitionCtor();
    recognition.lang = 'en-IN';
    recognition.continuous = false;
    recognition.interimResults = true;

    recognition.onresult = (event) => {
      const parts: string[] = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const transcript = event.results[i]?.[0]?.transcript ?? '';
        if (transcript) {
          parts.push(transcript);
        }
      }
      const spoken = parts.join(' ').trim();
      const prefix = voiceBaseInputRef.current;
      // Only update the input box; never auto-send or auto-confirm.
      setInput(prefix ? (spoken ? `${prefix} ${spoken}` : prefix) : spoken);
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setVoiceMessage(
          'Microphone permission denied. Please allow microphone access to use voice input.',
        );
      } else if (event.error === 'audio-capture') {
        setVoiceMessage('No microphone was found on this device.');
      } else if (event.error === 'no-speech') {
        setVoiceMessage('No speech heard. Please try again.');
      } else if (event.error !== 'aborted') {
        setVoiceMessage('Voice input stopped. Please try again.');
      }
      recognitionRef.current = null;
      setListening(false);
    };

    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };

    recognitionRef.current = recognition;
    try {
      setListening(true);
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setVoiceMessage('Could not start voice input. Please try again.');
    }
  }

  function handleToggleSpokenReplies() {
    setTtsEnabled((prev) => {
      const next = !prev;
      if (!next) {
        stopSpeaking();
      }
      return next;
    });
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending) {
      return;
    }
    if (listening) {
      stopVoiceInput();
    }
    setVoiceMessage(null);
    setInput('');
    void runStream(trimmed, (onEvent) => sendChatMessage(trimmed, onEvent));
  }

  function handleExamplePrompt(prompt: string) {
    if (sending) {
      return;
    }
    void runStream(prompt, (onEvent) => sendChatMessage(prompt, onEvent));
  }

  function handleConfirm() {
    if (!pending || sending) {
      return;
    }
    void runStream('Confirm', (onEvent) => confirmChatOrder(onEvent));
  }

  async function handleRefreshCart() {
    setRefreshingCart(true);
    setError(null);
    try {
      const enriched = await getCart();
      setCart(enriched);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh cart.');
    } finally {
      setRefreshingCart(false);
    }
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
      <div className="w-full py-12 text-center text-sm text-stone-600">
        Loading Genie chat…
      </div>
    );
  }

  return (
    <div className="grid w-full grid-cols-1 gap-4 lg:grid-cols-3 lg:gap-5">
      {/* Main chat column */}
      <section className="flex h-[calc(100dvh-5.5rem)] min-h-[480px] flex-col overflow-hidden rounded-2xl border border-[#e7dfd5] bg-white shadow-sm sm:h-[calc(100dvh-5.75rem)] lg:col-span-2">
        <div className="border-b border-[#efe9e0] bg-white px-4 py-3.5 sm:px-5">
          <h1 className="text-base font-bold tracking-tight text-[#1f1a17]">Order Chat</h1>
          <p className="mt-0.5 text-xs text-stone-600">
            Search menus, edit your cart, update allergies, and preview orders before confirming.
          </p>
        </div>

        {groupOrder?.enabled && (
          <div
            role="status"
            className="flex flex-wrap items-center gap-2 border-b border-orange-200 bg-orange-50 px-4 py-2.5 text-xs text-orange-950 sm:px-5"
          >
            <Users className="h-4 w-4 shrink-0 text-[#c2410c]" aria-hidden="true" />
            <span className="font-semibold">
              Group order on: safe for {groupOrder.people_count} people
            </span>
            <span className="text-orange-900">
              Diet: {groupOrder.effective_diet} · Avoid:{' '}
              {groupOrder.effective_allergens.length > 0
                ? groupOrder.effective_allergens.join(', ')
                : 'none'}
            </span>
          </div>
        )}

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-5 sm:px-5">
          {messages.length === 0 && (
            <div className="mx-auto flex h-full max-w-lg flex-col items-center justify-center py-6 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-50 text-[#c2410c]">
                <UtensilsCrossed className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 className="mt-4 text-xl font-bold tracking-tight text-[#1f1a17]">
                What are you craving today?
              </h2>
              <p className="mt-1.5 text-sm text-stone-600">
                Tell Genie what you want to eat. We check your diet and allergy preferences automatically.
              </p>
              <div className="mt-6 grid w-full grid-cols-1 gap-2.5 sm:grid-cols-2">
                {EXAMPLE_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => handleExamplePrompt(prompt)}
                    className="min-h-[44px] rounded-xl border border-[#e7dfd5] bg-[#fcf9f5] px-4 py-3 text-left text-sm font-medium text-stone-800 transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg, msgIdx) => {
            if (msg.role === 'system') {
              return (
                <div key={msg.id} className="flex justify-center py-0.5">
                  <p className="rounded-xl border border-[#e7dfd5] bg-[#faf6f0] px-3 py-1.5 text-center text-xs font-medium text-stone-700">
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
                <div className="w-full max-w-[90%] sm:max-w-[85%]">
                  {hasTools && <ToolTraceList traces={msg.tool_calls} />}
                  {(hasContent || msg.isError || isActiveStream) && (
                    <div
                      className={
                        msg.role === 'user'
                          ? 'ml-auto w-fit max-w-full whitespace-pre-wrap rounded-2xl rounded-br-sm bg-[#c2410c] px-4 py-2.5 text-sm leading-relaxed text-white shadow-xs'
                          : msg.isError
                            ? 'whitespace-pre-wrap rounded-2xl rounded-bl-sm border border-red-200 bg-red-50 px-4 py-3 text-sm leading-relaxed text-red-800'
                            : 'whitespace-pre-wrap rounded-2xl rounded-bl-sm border border-[#e7dfd5] bg-[#fcf9f5] px-4 py-3 text-sm leading-relaxed text-[#1f1a17]'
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
            <div className="rounded-2xl border border-orange-200 bg-[#fffaf5] p-4 shadow-sm sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-[#c2410c]">
                    Order preview
                  </p>
                  <h2 className="mt-0.5 text-base font-bold text-[#1f1a17]">
                    {pending.preview.restaurant_name}
                  </h2>
                  <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-stone-600 tabular-nums">
                    <Clock className="h-3.5 w-3.5 text-stone-500" aria-hidden="true" />
                    Estimated delivery: {pending.preview.eta_minutes} min
                  </p>
                </div>
                <div className="rounded-xl bg-white px-3 py-1.5 text-right border border-orange-200">
                  <span className="block text-[11px] font-medium text-stone-600">Total</span>
                  <span className="text-lg font-bold tabular-nums text-[#1f1a17]">
                    {formatCurrency(pending.preview.total)}
                  </span>
                </div>
              </div>

              <ul className="mt-4 divide-y divide-[#efe4d8] border-y border-[#efe4d8] text-sm">
                {pending.preview.items.map((item) => (
                  <li key={item.dish_id} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="text-stone-800">
                      <span className="font-semibold tabular-nums text-[#1f1a17]">{item.quantity} ×</span>{' '}
                      {item.name}
                    </span>
                    <span className="shrink-0 font-medium tabular-nums text-stone-800">
                      {formatCurrency(item.line_total)}
                    </span>
                  </li>
                ))}
              </ul>

              <div className="mt-3 flex items-center justify-between text-base font-bold text-[#1f1a17]">
                <span>Total to pay</span>
                <span className="tabular-nums">{formatCurrency(pending.preview.total)}</span>
              </div>

              {pending.requires_extra_confirmation && (
                <div className="mt-3.5 flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                  <div className="space-y-1">
                    <p className="font-semibold">Extra confirmation required</p>
                    <ul className="list-disc space-y-0.5 pl-4">
                      {pending.extra_confirmation_reasons.map((reason, idx) => (
                        <li key={idx}>{reason}</li>
                      ))}
                    </ul>
                    <p className="text-amber-900">
                      {pending.awaiting_high_value_confirm
                        ? 'Confirm a second time below (or reply "yes") to place this high-value order.'
                        : 'A second separate confirmation will be requested before placing this order.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-stone-600">
                  Any other message cancels this preview.
                </p>
                <button
                  type="button"
                  disabled={sending}
                  onClick={handleConfirm}
                  className={
                    pending.awaiting_high_value_confirm
                      ? 'min-h-[44px] w-full rounded-xl bg-amber-800 px-6 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-amber-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-700 focus-visible:ring-offset-2 disabled:opacity-50 sm:w-auto'
                      : 'min-h-[44px] w-full rounded-xl bg-[#c2410c] px-6 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50 sm:w-auto'
                  }
                >
                  {pending.awaiting_high_value_confirm ? 'Confirm High-Value Order' : 'Confirm Order'}
                </button>
              </div>
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>

        {error && (
          <div className="mx-4 mb-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-800 sm:mx-5" role="alert">
            {error}
          </div>
        )}

        {listening && (
          <div
            className="mx-4 mb-2 flex items-center justify-between gap-2 rounded-xl border border-orange-200 bg-orange-50 px-3.5 py-2 text-xs font-medium text-orange-900 sm:mx-5"
            role="status"
            aria-live="polite"
          >
            <span>Listening… check the words in the box and press Send when ready.</span>
            <button
              type="button"
              onClick={stopVoiceInput}
              className="shrink-0 rounded-lg border border-orange-300 bg-white px-2.5 py-1 text-xs font-semibold text-orange-900 transition-colors hover:bg-orange-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-1"
            >
              Stop
            </button>
          </div>
        )}

        {!listening && voiceMessage && (
          <div
            className="mx-4 mb-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 sm:mx-5"
            role="alert"
          >
            {voiceMessage}
          </div>
        )}

        <section
          aria-label="Suggested for this time"
          className="flex flex-wrap items-center gap-2 border-t border-[#efe9e0] bg-[#fcf9f5] px-3 py-2.5 sm:px-4"
        >
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-700">
            <Clock className="h-3.5 w-3.5 shrink-0 text-[#c2410c]" aria-hidden="true" />
            <span>
              <strong className="font-semibold text-[#1f1a17]">{timeSuggestions.heading}</strong>
              <span className="text-stone-600"> · Suggested for this time</span>
            </span>
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {timeSuggestions.suggestions.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={sending}
                onClick={() => handleExamplePrompt(prompt)}
                className="min-h-[32px] rounded-full border border-[#e7dfd5] bg-white px-3 py-1 text-xs font-medium text-stone-800 transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-1 disabled:opacity-50"
              >
                {prompt}
              </button>
            ))}
          </div>
        </section>

        <form onSubmit={handleSubmit} className="flex gap-2 border-t border-[#efe9e0] bg-white p-3 sm:p-4">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-label="Message Twiggy Genie"
            placeholder={
              pending
                ? 'Type "yes" to confirm, or another message to edit/cancel…'
                : 'Ask Genie for dishes, edits, or checkout…'
            }
            disabled={sending}
            className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3.5 py-2.5 text-sm text-[#1f1a17] transition-colors placeholder:text-stone-500 focus:border-[#c2410c] focus:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:bg-stone-100"
          />
          {speechSupported && (
            <button
              type="button"
              onClick={handleToggleVoiceInput}
              disabled={sending}
              aria-pressed={listening}
              aria-label={listening ? 'Stop voice input' : 'Start voice input'}
              title={listening ? 'Stop listening' : 'Speak your message (en-IN)'}
              className={
                listening
                  ? 'inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-orange-300 bg-orange-50 px-3 py-2.5 text-sm font-semibold text-orange-900 transition-colors hover:bg-orange-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50'
                  : 'inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3 py-2.5 text-sm font-medium text-stone-800 transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50'
              }
            >
              {listening ? (
                <>
                  <Square className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  <span className="hidden sm:inline">Stop</span>
                </>
              ) : (
                <Mic className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          {ttsSupported && (
            <button
              type="button"
              onClick={handleToggleSpokenReplies}
              aria-pressed={ttsEnabled}
              aria-label={ttsEnabled ? 'Turn off spoken replies' : 'Turn on spoken replies'}
              title={ttsEnabled ? 'Spoken replies on (click to turn off)' : 'Spoken replies off (click to turn on)'}
              className={
                ttsEnabled
                  ? 'inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-orange-300 bg-orange-50 px-3 py-2.5 text-sm font-semibold text-orange-900 transition-colors hover:bg-orange-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2'
                  : 'inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl border border-[#d6cbc0] bg-[#fcf9f5] px-3 py-2.5 text-sm font-medium text-stone-800 transition-colors hover:border-orange-300 hover:bg-orange-50 hover:text-orange-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2'
              }
            >
              {ttsEnabled ? (
                <Volume2 className="h-4 w-4" aria-hidden="true" />
              ) : (
                <VolumeX className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="submit"
            disabled={sending || !input.trim()}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-[#c2410c] px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-[#9a3412] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-2 disabled:opacity-50 sm:px-5"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            <span>Send</span>
          </button>
        </form>
      </section>

      {/* Cart + Orders: below chat on phone screens, right column on desktop */}
      <aside className="space-y-4 lg:sticky lg:top-19 lg:max-h-[calc(100dvh-5.75rem)] lg:overflow-y-auto lg:pr-0.5">
        <div className="rounded-2xl border border-[#e7dfd5] bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 border-b border-[#efe9e0] pb-3">
            <ShoppingBag className="h-4 w-4 text-[#c2410c]" aria-hidden="true" />
            <h2 className="text-sm font-bold text-[#1f1a17]">Cart</h2>
            <span className="ml-auto text-xs font-medium tabular-nums text-stone-600">
              {cart.item_count} {cart.item_count === 1 ? 'item' : 'items'}
            </span>
            <button
              type="button"
              onClick={() => void handleRefreshCart()}
              disabled={refreshingCart}
              aria-label="Refresh cart"
              className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium text-stone-700 transition-colors hover:bg-[#faf6f0] hover:text-[#1f1a17] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingCart ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>

          {cart.items.length === 0 ? (
            <p className="mt-3.5 text-sm text-stone-600">Your cart is empty.</p>
          ) : (
            <div className="mt-3.5 space-y-2.5">
              {cart.restaurant_name && (
                <p className="text-xs font-semibold text-stone-800">{cart.restaurant_name}</p>
              )}
              <ul className="divide-y divide-[#f2ece4] text-sm">
                {cart.items.map((item) => (
                  <li key={item.dish_id} className="py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-stone-800">
                        <span className="font-medium tabular-nums text-[#1f1a17]">{item.quantity} ×</span>{' '}
                        {item.name}
                      </span>
                      <span className="shrink-0 tabular-nums text-stone-800">
                        {formatCurrency(item.line_total)}
                      </span>
                    </div>
                    {item.contributors && item.contributors.length > 0 && (
                      <p className="mt-0.5 text-[11px] text-stone-600">
                        Added by:{' '}
                        {item.contributors
                          .map((c) => `${c.is_owner ? 'You' : c.name} (${c.quantity})`)
                          .join(', ')}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between border-t border-[#e7dfd5] pt-3 text-sm font-bold text-[#1f1a17]">
                <span>Total</span>
                <span className="tabular-nums">{formatCurrency(cart.total)}</span>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-[#e7dfd5] bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between border-b border-[#efe9e0] pb-3">
            <div className="flex items-center gap-2">
              <Receipt className="h-4 w-4 text-[#c2410c]" aria-hidden="true" />
              <h2 className="text-sm font-bold text-[#1f1a17]">Orders</h2>
            </div>
            <button
              type="button"
              onClick={() => void handleRefreshOrders()}
              disabled={refreshingOrders}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-stone-700 transition-colors hover:bg-[#faf6f0] hover:text-[#1f1a17] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange-600 focus-visible:ring-offset-1 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingOrders ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              Refresh
            </button>
          </div>

          {orders.length === 0 ? (
            <p className="mt-3.5 text-sm text-stone-600">No orders placed yet.</p>
          ) : (
            <ul className="mt-3.5 space-y-3">
              {orders.map((order) => {
                const canCancel = order.status === 'PLACED' || order.status === 'ACCEPTED';
                return (
                  <li
                    key={order.order_id}
                    className="rounded-xl border border-[#e7dfd5] bg-[#fcf9f5] p-3.5 text-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-[#1f1a17]">
                          {order.restaurant_name}
                        </p>
                        <p
                          className="font-mono text-xs tabular-nums text-stone-600"
                          title={order.order_id}
                        >
                          #{order.order_id.slice(0, 8)}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-lg border px-2 py-0.5 text-[11px] font-semibold ${statusClasses(order.status)}`}
                      >
                        {formatStatusLabel(order.status)}
                      </span>
                    </div>

                    <OrderProgressBar status={order.status} />

                    <div className="mt-3 flex items-center justify-between text-xs font-medium text-stone-700 tabular-nums">
                      <span>{formatCurrency(order.total)}</span>
                      <span>ETA {order.eta_minutes} min</span>
                    </div>

                    {canCancel && (
                      <button
                        type="button"
                        disabled={cancellingId === order.order_id}
                        onClick={() => void handleCancelOrder(order.order_id)}
                        className="mt-3 min-h-[36px] w-full rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-800 transition-colors hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-1 disabled:opacity-50"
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
