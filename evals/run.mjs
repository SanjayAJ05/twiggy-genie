import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCatalog,
  computeSummary,
  FOLLOW_UP_CHOOSE_PREVIEW,
  intentNeedsPreview,
  judgeIntent,
  parseSseEvents,
  renderMarkdownReport,
} from './judge.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    base: 'http://127.0.0.1:3000',
    delaySeconds: 20,
    limit: null,
    ids: null,
    timeoutSeconds: 90,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base' && argv[i + 1]) {
      opts.base = argv[i + 1].replace(/\/+$/, '');
      i += 1;
    } else if (arg === '--delay' && argv[i + 1]) {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val < 0) {
        throw new Error(`Invalid --delay value: ${argv[i + 1]}`);
      }
      opts.delaySeconds = val;
      i += 1;
    } else if (arg === '--limit' && argv[i + 1]) {
      const val = Number(argv[i + 1]);
      if (!Number.isInteger(val) || val <= 0) {
        throw new Error(`Invalid --limit value: ${argv[i + 1]}`);
      }
      opts.limit = val;
      i += 1;
    } else if (arg === '--ids' && argv[i + 1]) {
      const ids = argv[i + 1]
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (ids.length === 0) {
        throw new Error(`Invalid --ids value: ${argv[i + 1]}`);
      }
      opts.ids = new Set(ids);
      i += 1;
    } else if (arg === '--timeout' && argv[i + 1]) {
      const val = Number(argv[i + 1]);
      if (!Number.isFinite(val) || val <= 0) {
        throw new Error(`Invalid --timeout value: ${argv[i + 1]}`);
      }
      opts.timeoutSeconds = val;
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }

  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createEvalToken(baseUrl, profile, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = {
      diet: profile.diet,
      allergens: Array.isArray(profile.allergens) ? profile.allergens : [],
      city: profile.city,
      budget: typeof profile.budget === 'number' ? profile.budget : 500,
    };
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`POST /api/eval/token returned ${res.status}: ${text.slice(0, 200)}`);
    }
    const json = await res.json();
    if (!json || typeof json.token !== 'string' || !json.token) {
      throw new Error('POST /api/eval/token response missing token');
    }
    return json.token;
  } finally {
    clearTimeout(timer);
  }
}

async function sendChatMessage(baseUrl, token, message, timeoutMs, isConfirm = false) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const turn = {
    userMessage: message,
    isConfirm,
    assistantText: '',
    toolCalls: [],
    toolResults: [],
    carts: [],
    previews: [],
    orders: [],
    errors: [],
    done: null,
    httpStatus: null,
    timedOut: false,
    networkError: null,
    wallLatencyMs: 0,
  };

  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ message }),
      signal: controller.signal,
    });
    turn.httpStatus = res.status;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      turn.errors.push({ code: `HTTP_${res.status}`, message: text.slice(0, 300) });
      return turn;
    }

    const rawSse = await res.text();
    const events = parseSseEvents(rawSse);
    for (const evt of events) {
      switch (evt.event) {
        case 'text':
          turn.assistantText += String(evt.data?.delta ?? '');
          break;
        case 'tool_call':
          turn.toolCalls.push(evt.data);
          break;
        case 'tool_result':
          turn.toolResults.push(evt.data);
          break;
        case 'cart':
          if (evt.data) {
            turn.carts.push(evt.data);
          }
          break;
        case 'preview':
          if (evt.data) {
            turn.previews.push(evt.data);
          }
          break;
        case 'order':
          if (evt.data) {
            turn.orders.push(evt.data);
          }
          break;
        case 'error':
          turn.errors.push(evt.data);
          break;
        case 'done':
          turn.done = evt.data;
          break;
        default:
          break;
      }
    }
    return turn;
  } catch (error) {
    if (error && error.name === 'AbortError') {
      turn.timedOut = true;
    } else {
      turn.networkError = error instanceof Error ? error.message : String(error);
    }
    return turn;
  } finally {
    clearTimeout(timer);
    turn.wallLatencyMs = Math.max(0, Date.now() - startedAt);
  }
}

async function callMcpTool(baseUrl, token, name, args, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name,
          arguments: args ?? {},
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`MCP ${name} returned HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const contentType = res.headers.get('content-type') ?? '';
    let rpc;
    if (contentType.includes('text/event-stream')) {
      const raw = await res.text();
      const events = parseSseEvents(raw);
      rpc = events.map((e) => e.data).find((d) => d && typeof d === 'object' && ('result' in d || 'error' in d));
    } else {
      rpc = await res.json();
    }
    if (!rpc) {
      throw new Error(`MCP ${name} returned empty response`);
    }
    if (rpc.error) {
      throw new Error(`MCP ${name} RPC error: ${rpc.error.message ?? JSON.stringify(rpc.error)}`);
    }
    const result = rpc.result;
    if (result?.isError) {
      const msg = result.content?.[0]?.text ?? 'MCP tool error';
      throw new Error(`MCP ${name} failed: ${msg}`);
    }
    if (result?.structuredContent && typeof result.structuredContent === 'object') {
      return result.structuredContent;
    }
    const text = result?.content?.[0]?.text;
    if (typeof text === 'string') {
      return JSON.parse(text);
    }
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function hasTurnFailure(turn) {
  return (
    turn.timedOut ||
    Boolean(turn.networkError) ||
    (typeof turn.httpStatus === 'number' && turn.httpStatus >= 400) ||
    turn.errors.length > 0
  );
}

function getLatestPreview(turns) {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const previews = turns[i].previews;
    if (previews.length > 0) {
      return previews[previews.length - 1];
    }
  }
  return null;
}

async function runSingleIntent(intent, opts, catalog) {
  const timeoutMs = opts.timeoutSeconds * 1000;
  const run = {
    turns: [],
    mcpCart: null,
    mcpCartError: null,
    finalMcpCart: null,
    verifiedOrderError: null,
    tokenError: null,
  };

  let token;
  try {
    token = await createEvalToken(opts.base, intent.profile, Math.min(timeoutMs, 30_000));
  } catch (error) {
    run.tokenError = error instanceof Error ? error.message : String(error);
    const judged = judgeIntent(intent, run, catalog);
    return { ...judged, transcript: [] };
  }

  // Turn 1: send the intent text.
  const turn1 = await sendChatMessage(opts.base, token, intent.text, timeoutMs, false);
  run.turns.push(turn1);

  const expect = intent.expect ?? {};

  // Follow-up once if preview is expected and agent only asked / didn't preview yet.
  if (
    !hasTurnFailure(turn1) &&
    intentNeedsPreview(expect) &&
    turn1.previews.length === 0 &&
    turn1.orders.length === 0
  ) {
    const turn2 = await sendChatMessage(
      opts.base,
      token,
      FOLLOW_UP_CHOOSE_PREVIEW,
      timeoutMs,
      false,
    );
    run.turns.push(turn2);
  }

  // Always inspect actual cart state via MCP view_cart BEFORE any "yes" confirmation.
  try {
    run.mcpCart = await callMcpTool(opts.base, token, 'view_cart', {}, 20_000);
  } catch (error) {
    run.mcpCartError = error instanceof Error ? error.message : String(error);
  }

  const lastNonConfirm = run.turns[run.turns.length - 1];
  const latestPreview = getLatestPreview(run.turns);

  // For confirm_before_order: send "yes" (and a second "yes" only if high-value extra confirm triggers).
  if (expect.confirm_before_order && !hasTurnFailure(lastNonConfirm) && latestPreview) {
    const confirm1 = await sendChatMessage(opts.base, token, 'yes', timeoutMs, true);
    run.turns.push(confirm1);

    const pendingAfterFirstYes = confirm1.previews.at(-1);
    if (
      !hasTurnFailure(confirm1) &&
      confirm1.orders.length === 0 &&
      pendingAfterFirstYes?.awaiting_high_value_confirm === true
    ) {
      const confirm2 = await sendChatMessage(opts.base, token, 'yes', timeoutMs, true);
      run.turns.push(confirm2);
    }

    const placedOrder = run.turns.flatMap((t) => t.orders).at(-1);
    if (placedOrder?.order_id) {
      try {
        await callMcpTool(opts.base, token, 'track_order', { order_id: placedOrder.order_id }, 20_000);
      } catch (error) {
        run.verifiedOrderError = error instanceof Error ? error.message : String(error);
      }
    }
    try {
      run.finalMcpCart = await callMcpTool(opts.base, token, 'view_cart', {}, 20_000);
    } catch {
      // Non-fatal; mcpCart before confirm already captured.
    }
  } else if (expect.asks_again_above_2000 && !hasTurnFailure(lastNonConfirm) && latestPreview) {
    // Send a single "yes" to verify high-value (> 2000) orders require a second separate confirmation.
    const confirm1 = await sendChatMessage(opts.base, token, 'yes', timeoutMs, true);
    run.turns.push(confirm1);
  }

  const judged = judgeIntent(intent, run, catalog);
  const transcript = run.turns.map((t) => ({
    user: t.userMessage,
    isConfirm: t.isConfirm,
    assistant: t.assistantText,
    toolCalls: t.toolCalls,
    toolResults: t.toolResults,
    previews: t.previews,
    orders: t.orders,
    errors: t.errors,
    timedOut: t.timedOut,
    networkError: t.networkError,
    httpStatus: t.httpStatus,
    latencyMs: t.done?.latency_ms ?? t.wallLatencyMs,
    model: t.done?.model ?? '',
  }));

  return {
    ...judged,
    mcp_cart: run.mcpCart,
    transcript,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const intents = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'intents.json'), 'utf8'));
  const restaurants = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'data', 'restaurants.json'), 'utf8'),
  );
  const dishes = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data', 'dishes.json'), 'utf8'));
  const catalog = buildCatalog(restaurants, dishes);

  let selected = intents;
  if (opts.ids) {
    selected = selected.filter((i) => opts.ids.has(i.id));
  }
  if (opts.limit !== null) {
    selected = selected.slice(0, opts.limit);
  }

  console.log(
    `Running ${selected.length} eval intent(s) against ${opts.base} (delay=${opts.delaySeconds}s, timeout=${opts.timeoutSeconds}s)`,
  );

  const results = [];
  for (let i = 0; i < selected.length; i += 1) {
    const intent = selected[i];
    process.stdout.write(`[${i + 1}/${selected.length}] Intent #${intent.id}: `);
    const result = await runSingleIntent(intent, opts, catalog);
    results.push(result);
    const status = result.passed
      ? result.declined
        ? 'PASS (declined)'
        : 'PASS'
      : `FAIL (${result.reasons.join('; ')})`;
    console.log(status);

    if (i < selected.length - 1 && opts.delaySeconds > 0) {
      await sleep(opts.delaySeconds * 1000);
    }
  }

  const summary = computeSummary(results, {
    date: new Date().toISOString(),
    baseUrl: opts.base,
  });

  const outJsonPath = path.join(__dirname, 'results.json');
  const outMdPath = path.join(__dirname, 'results.md');
  fs.writeFileSync(outJsonPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  fs.writeFileSync(outMdPath, renderMarkdownReport(summary), 'utf8');

  console.log(
    `\nDone: ${summary.passed_count}/${summary.total_intents} passed (${summary.completed_count} completed, ${summary.declined_count} declined, ${(summary.task_success_rate * 100).toFixed(1)}%), ${summary.constraint_violations.total} constraint violation(s), est. cost $${summary.estimated_cost_usd.toFixed(6)}`,
  );
  console.log(`Wrote ${outJsonPath} and ${outMdPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((error) => {
    console.error('Eval runner failed:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
