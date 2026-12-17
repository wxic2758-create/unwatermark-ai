'use client';

import { campaignProps, cleanEvent, consentHeader, consentKey, consentValue, productionOrigin, referralSource } from './analytics-policy.mjs';
import { plausibleEvent } from './analytics-external.mjs';

export type FunnelEventName = 'page_view' | 'image_selected' | 'mode_selected' | 'task_start' |
  'task_complete' | 'repair_failed' | 'export_requested' | 'export' | 'upgrade_click' | 'checkout' | 'paywall_shown' | 'cta_click';
type EventProps = Record<string, string | number | boolean>;
type Preference = 'page-off' | 'allowed' | 'denied' | 'unset' | 'unavailable' | 'signal';
const endpoint = '/api/_site/events';
let generation = 0;
let storageFailed = false;
// Lives only in this document, including while it is in the back/forward cache.
let pageBlocked = false;
export const analyticsStatusChange = 'dwn-analytics-status';

function blockPage() {
  if (pageBlocked) return;
  pageBlocked = true;
  invalidateAnalytics();
  window.dispatchEvent(new Event(analyticsStatusChange));
}
let pendingCheck: Promise<boolean> | undefined;
let controller: AbortController | undefined;

export function analyticsPreference(): Preference {
  try {
    if (navigator.doNotTrack === '1' || (navigator as Navigator & {globalPrivacyControl?: boolean}).globalPrivacyControl) return 'signal';
    if (storageFailed) return 'unavailable';
    const value = localStorage.getItem(consentKey);
    if (value === consentValue) return pageBlocked ? 'page-off' : 'allowed';
    return value === 'deny-v1' ? 'denied' : 'unset';
  } catch { return 'unavailable'; }
}

export function invalidateAnalytics() {
  generation++;
  controller?.abort();
  controller = undefined;
  pendingCheck = undefined;
}

export function chooseAnalytics(allow: boolean) {
  invalidateAnalytics();
  try {
    localStorage.setItem(consentKey, allow ? consentValue : 'deny-v1');
    storageFailed = false;
  } catch {
    storageFailed = true;
    try { localStorage.removeItem(consentKey); } catch { /* Storage can be disabled. */ }
  }
}

export function conversionHeaders(): Record<string, string> {
  if (!allowed()) return {};
  return { [consentHeader]: consentValue, ...(navigator.webdriver ? { 'X-Shipsite-Probe': '1' } : {}) };
}

function allowed() {
  return typeof window !== 'undefined' && process.env.NEXT_PUBLIC_BUILD_ENV === 'production' &&
    location.origin === productionOrigin && analyticsPreference() === 'allowed';
}

// Hold this function for a decode, repair (including recovery), or export.
// A later opt-in cannot authorize an operation started while collection was off.
export function captureAnalytics() {
  const epoch = generation;
  const eligible = allowed();
  return (event: FunnelEventName, props: EventProps = {}) => {
    if (!eligible || epoch !== generation || !allowed()) return;
    void deliver(event, props, epoch).catch(() => {});
  };
}

async function deliver(event: FunnelEventName, props: EventProps, epoch: number) {
  const clean = cleanEvent({
    event, path: location.pathname,
    ...(event === 'page_view' ? { referrer: referralSource(document.referrer) } : {}),
    props: event === 'page_view' ? { ...campaignProps(location.search), ...props } : props,
  });
  if (!clean) return;
  controller ??= new AbortController();
  const options: RequestInit = {
    credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', cache: 'no-store', signal: controller.signal,
  };
  const consent = conversionHeaders();
  // The browser cannot read outgoing HTTP privacy headers. A body-free check
  // lets the Worker apply those signals before an event leaves the page. Concurrent events can share a check.
  const check = pendingCheck ??= fetch(endpoint, { ...options, method: 'HEAD', headers: consent })
    .then(response => {
      const permitted = response.status === 204 && response.headers.get(consentHeader) === consentValue;
      if (response.status === 204 && !permitted) blockPage();
      return permitted;
    }).catch(() => false);
  const permitted = await check;
  if (pendingCheck === check) pendingCheck = undefined;
  if (!permitted || epoch !== generation || !allowed()) return;
  const response = await fetch(endpoint, { ...options, method: 'POST', keepalive: true,
    headers: { ...consent, 'Content-Type': 'application/json' }, body: JSON.stringify(clean) });
  if (response.status === 403) {
    if ((await response.json()).error === 'analytics_disabled') blockPage();
    return;
  }
  if (!response.ok || response.headers.get('X-Analytics-Plausible') !== 'enabled-v1' ||
      epoch !== generation || !allowed() || navigator.webdriver || localStorage.getItem('plausible_ignore') === 'true') return;
  const external = plausibleEvent(clean, true);
  if (external) await fetch('https://plausible.shipsolo.io/api/event', { ...options, method: 'POST',
    keepalive: true, headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(external) });
}

export function trackEvent(event: FunnelEventName, props: EventProps = {}) {
  captureAnalytics()(event, props);
}
