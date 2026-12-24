// Tool arguments as a small model really sends them. The 9B model (and any MCP caller) uses near-miss names and values:
// web_search {q} searched the word "undefined" and returned a dictionary page; weather {city}, directions {start, end},
// places {query} and recall {q} failed or searched nothing; deal_search kind "flights" and job level "junior" were
// refused (2026-11-19 tool tour). Before a tool runs (and before its approval check), a missing parameter is filled from
// a common alias, an enum value is matched ignoring case, plurals and well-known synonyms, and a required parameter
// that is still missing is a plain "Give <name>" error instead of a run with undefined.

import { guardApproval } from './injectionguard.js';

// parameter -> names a model uses for it (only used when the tool has the parameter and it wasn't given).
const ALIASES = {
  location: ['city', 'place', 'where', 'loc', 'area', 'zip', 'zipcode', 'address', 'near'],
  where: ['location', 'city', 'place', 'destination', 'near'],
  query: ['q', 'search', 'term', 'terms', 'keywords', 'keyword', 'text', 'question', 'topic', 'name'],
  question: ['query', 'q', 'prompt', 'topic', 'text'],
  what: ['query', 'q', 'type', 'category', 'name', 'place', 'kind_of_place', 'business'],
  from: ['start', 'origin', 'source', 'departure', 'from_city', 'origin_city'],
  to: ['end', 'destination', 'dest', 'arrival', 'to_city', 'destination_city'],
  url: ['link', 'href', 'page', 'website', 'site'],
  path: ['file', 'filepath', 'file_path', 'filename', 'folder', 'dir', 'directory'],
  id: ['cve', 'cve_id', 'message_id', 'identifier'],
  target: ['domain', 'host', 'hostname', 'site', 'url'],
  fact: ['note', 'text', 'memory'],
  need: ['what', 'tool', 'description'],
  items: ['path', 'files', 'folder', 'file', 'urls', 'links', 'source', 'over', 'input'],
  instruction: ['task', 'question', 'prompt', 'query', 'what', 'goal'],
  fields: ['columns', 'extract', 'output', 'values', 'schema'],
  save_as: ['output_file', 'save', 'out', 'output_path'],
};
// enum value synonyms (after lowercasing): { param: { synonym: value } }
const VALUE_SYNONYMS = {
  level: { junior: 'entry', 'entry-level': 'entry', 'entry level': 'entry', beginner: 'entry', intern: 'entry', graduate: 'entry', 'mid-level': 'mid', intermediate: 'mid', all: 'any', senior: 'any' },
  kind: { explore: 'anywhere', destinations: 'anywhere', destination: 'anywhere', trips: 'trip', vacation: 'trip', getaway: 'trip', package: 'trip', 'flight and hotel': 'trip', 'flight+hotel': 'trip', flights: 'flight', airfare: 'flight', plane: 'flight', hotels: 'hotel', lodging: 'hotel', cars: 'car', 'car rental': 'car', 'rental car': 'car', 'vacation rental': 'rental', airbnb: 'rental', groceries: 'grocery', food: 'grocery', gasoline: 'gas', fuel: 'gas', products: 'product', item: 'product' },
};

// One tool's arguments for its schema: { args, missing } (missing: required names still absent).
export function normalizeArgs(schema, input) {
  const params = schema?.function?.parameters || schema?.parameters || {};
  const props = params.properties || {};
  const args = input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : {};
  const empty = (v) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
  for (const [name, names] of Object.entries(ALIASES)) {
    if (!(name in props) || !empty(args[name])) continue;
    const alias = names.find((n) => !(n in props) && !empty(args[n]));
    if (alias) { args[name] = args[alias]; delete args[alias]; }
  }
  for (const [name, spec] of Object.entries(props)) {
    const v = args[name];
    if (empty(v)) continue;
    if (Array.isArray(spec.enum) && typeof v === 'string' && !spec.enum.includes(v)) {
      const low = v.trim().toLowerCase();
      const hit = spec.enum.find((e) => String(e).toLowerCase() === low)
        ?? spec.enum.find((e) => String(e).toLowerCase() === low.replace(/(ies)$/, 'y').replace(/s$/, ''))
        ?? (VALUE_SYNONYMS[name]?.[low] && spec.enum.includes(VALUE_SYNONYMS[name][low]) ? VALUE_SYNONYMS[name][low] : undefined);
      if (hit !== undefined) args[name] = hit;
    }
    // A number sent as text ("3", "10 miles"): the leading number. Money-like text is left to the tool ("$25,000").
    if (spec.type === 'number' && typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*[a-z]*\s*$/i.test(v)) args[name] = Number(v.match(/-?\d+(\.\d+)?/)[0]);
  }
  const missing = (params.required || []).filter((r) => empty(args[r]));
  return { args, missing };
}

// Node's fetch says only "fetch failed"; the reason is in e.cause (2026-11-19 tool tour: security site on an HTTP-only
// site and a weather call failed with nothing else, so the agent couldn't tell a timeout from a wrong address).
const NET = {
  UND_ERR_CONNECT_TIMEOUT: 'the site didn\'t answer within the time limit (it may be down or blocking automated visits); try again once, or use another source',
  ENOTFOUND: 'that address doesn\'t exist (check the spelling of the site name)',
  EAI_AGAIN: 'the name lookup failed (the internet connection or DNS may be down); try again in a minute',
  ECONNREFUSED: 'the site refused the connection',
  ECONNRESET: 'the connection was cut off; try again once',
  CERT_HAS_EXPIRED: 'the site\'s security certificate has expired',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'the site\'s security certificate couldn\'t be verified',
  UND_ERR_HEADERS_TIMEOUT: 'the site connected but didn\'t send an answer in time; try again once',
};
export function explainFetchError(e) {
  if (!(e instanceof Error) || !/^fetch failed$/i.test(e.message) || !e.cause) return e;
  const code = e.cause.code || e.cause.cause?.code || '';
  const where = String(e.cause.message || '').match(/attempted address: ([^,)]+)/)?.[1] || e.cause.hostname || '';
  const why = NET[code] || String(e.cause.message || code || 'unknown network error').slice(0, 160);
  const out = new Error(`fetch failed${where ? ` (${where})` : ''}: ${why}${code && !NET[code] ? '' : code ? ` [${code}]` : ''}`);
  out.cause = e.cause;
  return out;
}
// Wraps every tool's run (and approval) in place with normalizeArgs. Returns the same tools object.
// agent: when given, the prompt-injection guard (injectionguard.js) makes risky calls always ask; it only ever makes an
// approval stricter (a tool's own critical approval is kept as it is).
export function withArgAliases(tools, agent = null) {
  for (const [name, tool] of Object.entries(tools || {})) {
    if (!tool || typeof tool.run !== 'function' || tool.__aliased) continue;
    const run = tool.run.bind(tool);
    const approval = typeof tool.approval === 'function' ? tool.approval.bind(tool) : null;
    tool.run = async (input, ...rest) => {
      const { args, missing } = normalizeArgs(tool.schema, input);
      if (missing.length) throw new Error(`${name} needs ${missing.join(' and ')}: give ${missing.map((m) => `"${m}"`).join(', ')} (the parameter name${missing.length > 1 ? 's' : ''} exactly as listed).`);
      try { return await run(args, ...rest); } catch (e) { throw explainFetchError(e); }
    };
    if (approval || agent) {
      // Synchronous when the tool's own check is (callers and tests read the result directly); a Promise when it is.
      tool.approval = (input, ...rest) => {
        const args = normalizeArgs(tool.schema, input).args;
        const combine = (own) => {
          if (own && typeof own === 'object' && own.critical) return own;
          const strict = agent ? guardApproval(name, args, agent) : null;
          return strict || own;
        };
        const own = approval ? approval(args, ...rest) : null;
        return own && typeof own.then === 'function' ? own.then(combine) : combine(own);
      };
    }
    tool.__aliased = true;
  }
  return tools;
}
