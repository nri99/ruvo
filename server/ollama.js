// Minimal Ollama client: model discovery and streaming chat with tool calls.
import { Agent as Dispatcher, fetch } from 'undici';

// Ollama sends no response headers until it has processed the whole prompt, which on slower GPUs
// (or while queued behind another agent) can exceed fetch's default 300s timeouts.
const dispatcher = new Dispatcher({ headersTimeout: 0, bodyTimeout: 0 });

export const OLLAMA_URL = (process.env.AGENT_STUDIO_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');

const capsCache = new Map();

async function showModel(name) {
  if (capsCache.has(name)) return capsCache.get(name);
  const res = await fetch(`${OLLAMA_URL}/api/show`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: name }),
  });
  if (!res.ok) throw new Error(`Ollama /api/show failed for ${name}: ${res.status}`);
  const j = await res.json();
  const ctxKey = Object.keys(j.model_info || {}).find((k) => k.endsWith('.context_length'));
  const info = {
    capabilities: j.capabilities || [],
    contextLength: ctxKey ? j.model_info[ctxKey] : null,
  };
  capsCache.set(name, info);
  return info;
}

// Returns [{ name, size, tools, thinking, vision, contextLength }], tool-capable models first.
export async function listModels() {
  const res = await fetch(`${OLLAMA_URL}/api/tags`);
  if (!res.ok) throw new Error(`Ollama /api/tags failed: ${res.status}`);
  const { models = [] } = await res.json();
  const out = await Promise.all(
    models.map(async (m) => {
      const info = await showModel(m.name).catch(() => ({ capabilities: [], contextLength: null }));
      return {
        name: m.name,
        size: m.size,
        tools: info.capabilities.includes('tools'),
        thinking: info.capabilities.includes('thinking'),
        vision: info.capabilities.includes('vision'),
        embedding: info.capabilities.includes('embedding') && !info.capabilities.includes('completion'),
        contextLength: info.contextLength,
      };
    }),
  );
  return out
    .filter((m) => !m.embedding)
    .sort((a, b) => Number(b.tools) - Number(a.tools) || a.name.localeCompare(b.name));
}

export async function modelInfo(name) {
  return showModel(name).catch(() => ({ capabilities: [], contextLength: null }));
}

// Streams one assistant turn. Calls onThinking/onContent with text deltas as they arrive.
// Resolves to { content, thinking, tool_calls, stats }.
export async function chatStream({ model, messages, tools, think, numCtx, options = {}, signal, onThinking, onContent, format }) {
  const body = {
    model,
    messages,
    tools,
    stream: true,
    keep_alive: '30m',
    options: { num_ctx: numCtx, ...options },
    ...(format ? { format } : {}),
  };
  if (think !== undefined) body.think = think;

  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
    dispatcher,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    // Models without thinking support reject the `think` flag; retry without it.
    if (think !== undefined && /think/i.test(text)) {
      return chatStream({ model, messages, tools, think: undefined, numCtx, options, signal, onThinking, onContent, format });
    }
    throw new Error(`Ollama error ${res.status}: ${text.slice(0, 500)}`);
  }

  let content = '';
  let thinking = '';
  const toolCalls = [];
  let stats = null;
  let buf = '';
  const decoder = new TextDecoder();

  const handle = (line) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line);
    if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
    const m = chunk.message || {};
    if (m.thinking) {
      thinking += m.thinking;
      onThinking?.(m.thinking);
    }
    if (m.content) {
      content += m.content;
      onContent?.(m.content);
    }
    if (m.tool_calls) toolCalls.push(...m.tool_calls);
    if (chunk.done) {
      stats = {
        promptTokens: chunk.prompt_eval_count,
        outputTokens: chunk.eval_count,
        tokensPerSec: chunk.eval_duration ? +(chunk.eval_count / (chunk.eval_duration / 1e9)).toFixed(1) : null,
      };
    }
  };

  for await (const part of res.body) {
    buf += decoder.decode(part, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      handle(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  handle(buf);

  return { content, thinking, tool_calls: toolCalls, stats };
}
