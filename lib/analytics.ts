'use client';

import { campaignProps, cleanEvent } from './analytics-policy.mjs';
import config from './site-config.json';

export type FunnelEventName = 'page_view' | 'image_selected' | 'mode_selected' | 'task_start' |
  'task_complete' | 'repair_failed' | 'export_requested' | 'export' | 'upgrade_click' | 'checkout';

type EventProps = Record<string, string | number | boolean>;

function post(url: string, body: unknown, contentType: string) {
  try {
    void fetch(url, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
      redirect: 'error', headers: { 'Content-Type': contentType }, body: JSON.stringify(body),
    }).catch(() => {});
  } catch { /* Analytics is best effort, including synchronous transport failures. */ }
}

export function trackEvent(event: FunnelEventName, props: EventProps = {}): void {
  try {
    if (typeof window === 'undefined' || navigator.doNotTrack === '1' ||
        (navigator as Navigator & {globalPrivacyControl?: boolean}).globalPrivacyControl) return;
    const clean = cleanEvent({
      event, path: location.pathname, referrer: document.referrer,
      props: event === 'page_view' ? { ...campaignProps(location.search), ...props } : props,
    });
    if (!clean) return;
    post('/api/_site/events', clean, 'application/json');

    // Every route shares the interactive account menu. Keep automatic GA
    // measurement and Clarity replay out of that document. The existing
    // Plausible endpoint accepts explicit events without loading a DOM tracker.
    const plausible = config.analyticsTags?.plausible;
    if (process.env.NEXT_PUBLIC_BUILD_ENV !== 'production' || !plausible ||
        location.origin !== 'https://' + plausible.domain || navigator.webdriver ||
        localStorage.getItem('plausible_ignore') === 'true') return;
    post(new URL('/api/event', plausible.src).href, {
      name: event === 'page_view' ? 'pageview' : event, domain: plausible.domain,
      url: location.origin + clean.path, props: clean.props,
      ...(clean.referrer ? { referrer: 'https://' + clean.referrer } : {}),
    }, 'text/plain');
  } catch { /* Browser privacy controls can also deny access to storage. */ }
}
