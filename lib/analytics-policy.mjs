const routes = new Set([
  '/',
  '/batch/',
  '/about/',
  '/pricing/',
  '/compare/',
  '/guides/',
  '/guides/browser-manual-repair-vs-cloud-ai-watermark-removal/',
  '/guides/clean-up-product-photos-and-upscale-for-ecommerce/',
  '/guides/remove-camera-date-stamps-screenshot-text-and-scan-noise/',
  '/guides/ai-watermark-removal-vs-clone-stamp-and-content-aware-fill/',
  '/contact/',
  '/privacy/',
  '/terms/',
  '/refunds/',
]);
export const productionOrigin = 'https://dewatermarknow.com';
export const consentHeader = 'X-Analytics-Consent';
export const consentValue = 'allow-v1';
export const consentKey = 'dwn.analytics.v1';

const referralHosts = new Map(Object.entries({
  'dewatermarknow.com': 'self', 'www.dewatermarknow.com': 'self',
  'google.com': 'google', 'www.google.com': 'google', 'bing.com': 'bing', 'www.bing.com': 'bing',
  'duckduckgo.com': 'duckduckgo', 'chatgpt.com': 'chatgpt', 'chat.openai.com': 'chatgpt',
  'perplexity.ai': 'perplexity', 'www.perplexity.ai': 'perplexity', 'claude.ai': 'claude',
  'gemini.google.com': 'gemini', 'copilot.microsoft.com': 'copilot', 'copilot.com': 'copilot',
  'producthunt.com': 'producthunt', 'www.producthunt.com': 'producthunt',
  'reddit.com': 'reddit', 'www.reddit.com': 'reddit', 'old.reddit.com': 'reddit',
  'news.ycombinator.com': 'hacker_news', 'alternativeto.net': 'alternativeto',
}));
const referralValues = new Set(['unknown', ...referralHosts.values()]);
const oneOf = (...values) => value => values.includes(value);
const integer = (low, high) => value => Number.isSafeInteger(value) && value >= low && value <= high;
const mode = oneOf('local', 'ai_standard', 'ai_pro_hd', 'ai_upscale');
const tier = oneOf('standard', 'pro_hd', 'upscale');
const format = oneOf('png', 'jpeg', 'webp');
const pack = oneOf('starter', 'value', 'pro');
const workspace = oneOf('single', 'batch');
const marketing = { utm_source: value => referralValues.has(value) && value !== 'unknown' && value !== 'self', utm_medium: oneOf('organic', 'cpc', 'referral') };

export function publicPath(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const raw = value.split(/[?#]/, 1)[0];
  if (!raw.startsWith('/')) return null;
  const path = raw.endsWith('/') ? raw : raw + '/';
  return routes.has(path) ? path : null;
}

export function referralSource(value) {
  if (typeof value !== 'string' || value.length > 2048 ||
      !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(value) || /[\\\x00-\x20]/.test(value)) return 'unknown';
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port) return 'unknown';
    return referralHosts.get(url.hostname) ?? 'unknown';
  } catch { return 'unknown'; }
}

export function campaignProps(search) {
  const result = {};
  if (typeof search !== 'string' || search.length > 2048) return result;
  const params = new URLSearchParams(search);
  for (const [key, valid] of Object.entries(marketing)) {
    const values = params.getAll(key);
    if (values.length !== 1) continue;
    const hint = key === 'utm_source' && values[0] === 'chatgpt.com' ? 'chatgpt' : values[0];
    if (valid(hint)) result[key] = hint;
  }
  return result;
}

const legacyDetail = new Set(['selectedPixels','durationMs','width','height']);
const taskTiers = { ai_standard: 'standard', ai_pro_hd: 'pro_hd', ai_upscale: 'upscale' };
const packTerms = { starter: [50,4.99], value: [150,9.99], pro: [500,24.99] };
const schemas = {
  paywall_shown: { pack },
  cta_click: { pack },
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
  paywall_shown: ['pack'], cta_click: ['pack'], page_view: [], task_start: ['mode'], task_complete: ['mode'], export: ['format'],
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
    if (!legacyDetail.has(key)) props[key] = key === 'path' ? path : value;
  }
  if (required[input.event].some(key => !Object.hasOwn(props, key))) return null;
  // The separate workspace only inherits the existing local batch events.
  if (path === '/batch/' && input.event !== 'page_view' && props.workspace !== 'batch') return null;
  if (props.workspace === 'batch' && (props.mode !== 'local' ||
      (input.event === 'image_selected' && props.source !== 'picker') || input.event === 'export_requested')) return null;
  if (fields.selectedPixels !== undefined && props.mode !== 'local') return null;
  if (props.tier !== undefined && props.tier !== taskTiers[props.mode]) return null;
  if (props.mode === 'local' && props.hdFallback !== undefined) return null;
  if (props.hdFallback === true && props.mode !== 'ai_pro_hd') return null;
  if (props.mode === 'local' && props.reason && props.reason !== 'local') return null;
  if (input.event === 'image_selected' && props.mode === 'ai_upscale') return null;
  if (['paywall_shown', 'cta_click'].includes(input.event) && path !== '/pricing/') return null;
  if (input.event === 'upgrade_click' && Boolean(props.pack) !== ['pricing_page','pricing_coming_soon'].includes(props.source)) return null;
  if (input.event === 'checkout') {
    const [credits, price] = packTerms[props.pack];
    if ((props.credits !== undefined && props.credits !== credits) ||
        (props.priceUsd !== undefined && props.priceUsd !== price)) return null;
  }
  if (input.referrer && (input.event !== 'page_view' || !referralValues.has(input.referrer))) return null;
  return { event: input.event, path, props, referrer: input.event === 'page_view' ? input.referrer || 'unknown' : '' };
}
