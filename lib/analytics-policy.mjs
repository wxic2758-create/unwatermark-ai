const routes = new Set(['/', '/about/', '/pricing/', '/contact/', '/privacy/', '/terms/', '/refunds/']);
const referrers = new Set(['dewatermarknow.com', 'google.com', 'www.google.com', 'bing.com', 'www.bing.com', 'duckduckgo.com']);
const oneOf = (...values) => value => values.includes(value);
const integer = (low, high) => value => Number.isSafeInteger(value) && value >= low && value <= high;
const mode = oneOf('local', 'ai_standard', 'ai_pro_hd', 'ai_upscale');
const tier = oneOf('standard', 'pro_hd', 'upscale');
const format = oneOf('png', 'jpeg', 'webp');
const pack = oneOf('starter', 'value', 'pro');
const workspace = oneOf('single', 'batch');
const marketing = { utm_source: oneOf('google', 'bing'), utm_medium: oneOf('organic', 'cpc', 'referral') };

export function publicPath(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const raw = value.split(/[?#]/, 1)[0];
  if (!raw.startsWith('/')) return null;
  const path = raw.endsWith('/') ? raw : raw + '/';
  return routes.has(path) ? path : null;
}

export function referrerDomain(value) {
  if (referrers.has(value)) return value;
  if (typeof value !== 'string' || value.length > 2048) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && referrers.has(url.hostname) ? url.hostname : '';
  } catch { return ''; }
}

export function campaignProps(search) {
  const result = {};
  if (typeof search !== 'string' || search.length > 2048) return result;
  const params = new URLSearchParams(search);
  for (const [key, valid] of Object.entries(marketing)) {
    const values = params.getAll(key);
    if (values.length === 1 && valid(values[0])) result[key] = values[0];
  }
  return result;
}

const schemas = {
  page_view: { entrance: oneOf(true), path: value => Boolean(publicPath(value)), ...marketing },
  image_selected: { source: oneOf('picker','drop','paste','sample'), workspace, mode, format },
  mode_selected: { mode: oneOf('local','ai_standard','ai_pro_hd') },
  task_start: { mode, workspace, tier, selectedPixels: integer(1, 268435456) },
  task_complete: { mode, workspace, tier, hdFallback: oneOf(true,false), durationMs: integer(0,86400000) },
  repair_failed: { mode, workspace, reason: oneOf('local','cloud','moderation','expired') },
  export_requested: { mode, workspace, format },
  export: { mode, format, width: integer(1,65535), height: integer(1,65535) },
  upgrade_click: { source: oneOf('account_menu','studio_topbar','low_credits_banner','pricing_page','pricing_coming_soon'), pack },
  checkout: { pack, credits: oneOf(50,150,500), priceUsd: oneOf(4.99,9.99,24.99) },
};
const required = {
  page_view: [], task_start: ['mode'], task_complete: ['mode'], export: ['format'],
  upgrade_click: ['source'], checkout: ['pack'], image_selected: ['source','workspace','mode','format'],
  mode_selected: ['mode'], repair_failed: ['workspace','mode','reason'], export_requested: ['workspace','mode','format'],
};
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export function clientEventAllowed(name) {
  return typeof name === 'string' && Object.hasOwn(schemas, name);
}

export function cleanEvent(input) {
  if (!record(input) || !clientEventAllowed(input.event) ||
      Object.keys(input).some(key => !['event','path','props','referrer'].includes(key))) return null;
  const path = publicPath(input.path);
  const fields = input.props === undefined ? {} : input.props;
  if (!path || !record(fields) || (input.referrer !== undefined && typeof input.referrer !== 'string')) return null;
  const schema = schemas[input.event];
  const props = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!Object.hasOwn(schema, key) || !schema[key](value)) return null;
    if (key === 'path' && publicPath(value) !== path) return null;
    props[key] = key === 'path' ? path : value;
  }
  if (required[input.event].some(key => !Object.hasOwn(props, key))) return null;
  return { event: input.event, path, props, referrer: referrerDomain(input.referrer) };
}
