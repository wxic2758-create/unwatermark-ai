'use client';

import { ClarityVisit } from './OptionalClarity';

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { analyticsPreference, analyticsStatusChange, chooseAnalytics, invalidateAnalytics, trackEvent } from '../lib/analytics';
import { consentKey, productionOrigin } from '../lib/analytics-policy.mjs';
import './analytics-preferences.css';

type Preference = ReturnType<typeof analyticsPreference>;
const AnalyticsContext = createContext<{
  preference: Preference | null;
  choose: (allow: boolean) => Preference;
  sync: () => void;
} | null>(null);

export function AnalyticsTracker({ children }: { children: ReactNode }) {
  // Only offer a choice once we know there isn't one (or a privacy override).
  const [preference, setPreference] = useState<Preference | null>(null);
  const entered = useRef(false);
  const googleEntered = useRef(false);
  function sync() { setPreference(analyticsPreference()); }
  useEffect(() => {
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === consentKey) { invalidateAnalytics(); sync(); }
    };
    sync();
    if (!entered.current && analyticsPreference() === 'allowed') {
      entered.current = true;
      trackEvent('page_view', document.referrer.startsWith(location.origin + '/') ? {} : { entrance: true });
    }
    window.addEventListener(analyticsStatusChange, sync);
    window.addEventListener('storage', storage);
    const restore = (event: PageTransitionEvent) => { if (event.persisted) invalidateAnalytics(); sync(); };
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener(analyticsStatusChange, sync);
      window.removeEventListener('storage', storage);
      window.removeEventListener('pageshow', restore);
    };
  }, []);

  useEffect(() => {
    if (process.env.NEXT_PUBLIC_BUILD_ENV !== 'production' || location.origin !== productionOrigin) return;
    const path = location.pathname;
    if (!['/', '/about/', '/pricing/', '/guides/', '/guides/browser-manual-repair-vs-cloud-ai-watermark-removal/', '/guides/clean-up-product-photos-and-upscale-for-ecommerce/', '/terms/', '/refunds/'].includes(path) ||
        location.search || location.hash || navigator.webdriver) return;
    const allowed = () => {
      const value = analyticsPreference();
      return (value === 'allowed' || value === 'page-off' || value === 'unset') &&
        !/^(1|yes)$/i.test(navigator.doNotTrack || '') &&
        location.pathname === path && !location.search && !location.hash &&
        !document.cookie.split(';').some(cookie => cookie.trim().startsWith('shipsite_session_hint='));
    };
    if (!allowed() || googleEntered.current) return;
    const saved = analyticsPreference();
    const optedIn = saved === 'allowed' || saved === 'page-off';
    const controller = new AbortController();
    let frame: HTMLIFrameElement | undefined;
    void fetch('/api/ga4-view', {
      method: 'HEAD', cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
      redirect: 'error', signal: controller.signal,
    }).then(response => {
      if (controller.signal.aborted || !allowed() || googleEntered.current || response.status !== 204 ||
          response.headers.get('X-GA4-Available') !== '1' ||
          (!optedIn && response.headers.get('X-GA4-Default') !== '1')) return;
      googleEntered.current = true;
      frame = document.createElement('iframe');
      frame.hidden = true;
      frame.title = 'Site measurement';
      frame.sandbox.add('allow-scripts', 'allow-same-origin');
      frame.referrerPolicy = 'no-referrer';
      const params = new URLSearchParams({ page: path });
      if (optedIn) params.set('consent', '1');
      frame.src = '/api/ga4-view?' + params;
      document.body.append(frame);
    }).catch(() => {});
    const stop = () => {
      controller.abort();
      frame?.remove();
    };
    const syncGoogle = () => { if (!allowed()) stop(); };
    window.addEventListener(analyticsStatusChange, syncGoogle);
    window.addEventListener('storage', syncGoogle);
    window.addEventListener('popstate', syncGoogle);
    window.addEventListener('hashchange', syncGoogle);
    window.addEventListener('pagehide', stop);
    return () => {
      stop();
      window.removeEventListener(analyticsStatusChange, syncGoogle);
      window.removeEventListener('storage', syncGoogle);
      window.removeEventListener('popstate', syncGoogle);
      window.removeEventListener('hashchange', syncGoogle);
      window.removeEventListener('pagehide', stop);
    };
  }, []);

  function choose(allow: boolean) {
    chooseAnalytics(allow);
    try { localStorage.setItem('dwn.replay.v2', allow ? 'grant' : 'deny'); } catch { /* Storage may be disabled. */ }
    window.dispatchEvent(new Event('de-replay-choice'));
    const next = analyticsPreference();
    setPreference(next);
    window.dispatchEvent(new Event(analyticsStatusChange));
    return next;
  }
  return <AnalyticsContext.Provider value={{ preference, choose, sync }}>
    {preference === 'unset' && <AnalyticsInvite />}
    <ClarityVisit />
    {children}
  </AnalyticsContext.Provider>;
}

// This is a sibling of the entire site, including its clipping and stacking
// contexts. Only the floating element moves when the available space changes.
function AnalyticsInvite() {
  const { choose } = useContext(AnalyticsContext)!;
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const card = panel.current!;
    // Keep the invitation fixed until the visitor scrolls into the page.
    function scroll() {
      const away = window.scrollY > 8;
      if (away !== card.hidden) card.hidden = away;
    }
    scroll();
    window.addEventListener('scroll', scroll, { passive: true });

    // The cover reserves its corner in CSS, including before hydration and
    // on return visits. Showing the invitation must never reframe the photo.
    if (document.querySelector('.studio-cover')) {
      return () => window.removeEventListener('scroll', scroll);
    }
    function place() {
      if (!card.offsetHeight) return;
      // On information pages leave room for links and form fields.
      const nav = document.querySelector('.site-header')!.getBoundingClientRect().bottom + scrollY;
      const rect = card.getBoundingClientRect();
      let bottom = innerHeight - 18;
      const controls = document.querySelectorAll('main :is(a, button, input, textarea, select, summary)');
      const boxes = Array.from(controls, el => el.getBoundingClientRect()).sort((a, b) => b.top - a.top);
      for (const box of boxes) {
        if (box.right > rect.left && box.left < rect.right && box.top + scrollY < bottom &&
            box.bottom + scrollY > bottom - rect.height && box.top + scrollY > nav + rect.height + 16) {
          bottom = box.top + scrollY - 12;
        }
      }
      card.style.bottom = `max(var(--edge-y), ${innerHeight - bottom}px)`;
    }
    place();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    });
    observer.observe(card);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', scroll);
    };
  }, []);
  return <aside ref={panel} className="analytics-invite" aria-labelledby="analytics-title" aria-describedby="analytics-description">
    <div className="analytics-copy">
      <strong id="analytics-title">Help improve the editor</strong>
      <p id="analytics-description"><span>Optional analytics show which tools you use.<br />Your photos are never included.</span>
        <span>Share tool usage. Photos are excluded.</span></p>
    </div>
    <div className="analytics-choices">
      <button type="button" onClick={() => choose(false)}>No thanks</button>
      <button type="button" className="analytics-allow" onClick={() => choose(true)}>Allow analytics</button>
    </div>
  </aside>;
}

export function AnalyticsPreferences() {
  const { preference, choose, sync } = useContext(AnalyticsContext)!;
  const [open, setOpen] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (open) options.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  function close() { setOpen(false); launcher.current?.focus(); }
  function save(allow: boolean) { if (choose(allow) !== 'unavailable') close(); }
  return <div id="analytics-preferences" className="analytics-preferences" onKeyDown={e => {
    if (open && e.key === 'Escape') { e.stopPropagation(); close(); }
  }}>
    <button type="button" ref={launcher} aria-expanded={open} aria-controls="analytics-options"
      onClick={() => { sync(); setOpen(!open); }}>Analytics preferences</button>
    {open && <section ref={options} id="analytics-options" aria-label="Analytics preferences">
      <strong>Analytics preferences</strong>
      <p role="status">{preference === 'page-off' ? 'Your saved choice allows analytics. Collection is off for this page.' :
        preference === 'allowed' ? 'Your saved choice allows analytics. Browser privacy signals can override it.' :
        preference === 'signal' ? 'Off because your browser requests privacy.' :
        preference === 'unavailable' ? 'Off because your preference could not be stored.' :
        preference === 'denied' ? 'Off on this browser.' : 'Google Analytics counts eligible page visits where prior consent is not required.'}</p>
      <p>Accepting enables optional site analytics and Clarity. Rejecting stops both. In eligible regions, Clarity can record masked interactions without analytics cookies before you choose.</p>
      <div><button type="button" disabled={preference === 'signal'} onClick={() => save(true)}>Accept analytics</button>
        <button type="button" onClick={() => save(false)}>{preference === 'allowed' || preference === 'page-off' ? 'Withdraw consent' : 'Reject analytics'}</button></div>
      <a href="/privacy/#cookies" target="_blank" rel="noopener noreferrer">Privacy policy (opens in a new tab)</a>
    </section>}
  </div>;
}
