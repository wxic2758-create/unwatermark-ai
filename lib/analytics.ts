'use client';

export type FunnelEventName =
  | 'page_view'
  | 'task_start'
  | 'task_complete'
  | 'export'
  | 'upgrade_click'
  | 'checkout';

type EventProps = Record<string, string | number | boolean | null | undefined>;

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    plausible?: (eventName: string, options?: { props?: EventProps }) => void;
  }
}

/**
 * Fire-and-forget first-party funnel event reporting to POST /api/_site/events.
 * Silently swallows any network or serialization error so UI interactions are never blocked.
 */
export function trackEvent(event: FunnelEventName, props: EventProps = {}): void {
  if (typeof window === 'undefined') return;

  const path = `${window.location.pathname}${window.location.search || ''}` || '/';
  const cleanProps: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(props)) {
    if (v !== undefined && v !== null) {
      cleanProps[k] = v;
    }
  }

  try {
    void fetch('/api/_site/events', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        event,
        path: window.location.pathname || '/',
        props: cleanProps,
        referrer: typeof document !== 'undefined' ? document.referrer || '' : '',
      }),
    }).catch(() => {});
  } catch {
    // Ignore client-side telemetry failures
  }

  // Mirror conversion events into GA4 & Plausible if loaded (skip redundant page_view)
  if (event !== 'page_view') {
    try {
      window.gtag?.('event', event, { ...cleanProps, page_path: path });
    } catch {
      // Ignore GA4 errors
    }
    try {
      window.plausible?.(event, { props: cleanProps });
    } catch {
      // Ignore Plausible errors
    }
  }
}
