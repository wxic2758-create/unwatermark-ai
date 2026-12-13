'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { analyticsPreference, analyticsStatusChange, chooseAnalytics, invalidateAnalytics, trackEvent } from '../lib/analytics';
import { consentKey } from '../lib/analytics-policy.mjs';
import { StudioIcon } from './native/StudioIcon';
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
  function sync() { setPreference(analyticsPreference()); }
  useEffect(() => {
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === consentKey) { invalidateAnalytics(); sync(); }
    };
    sync();
    if (!entered.current) { entered.current = true; trackEvent('page_view', { entrance: true }); }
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

  function choose(allow: boolean) {
    chooseAnalytics(allow);
    const next = analyticsPreference();
    setPreference(next);
    return next;
  }
  return <AnalyticsContext.Provider value={{ preference, choose, sync }}>{children}</AnalyticsContext.Provider>;
}

// Reserve the card's space before first paint so the photo picker can't move
// out from under a tap during hydration. This hint cannot enable analytics.
const reserveSpace = `try {
  if (!navigator.globalPrivacyControl && navigator.doNotTrack !== '1' && !localStorage.getItem('${consentKey}'))
    document.currentScript.parentElement.hidden = false;
} catch {}`;

export function AnalyticsInvite({ floating = false }: { floating?: boolean }) {
  const { preference, choose } = useContext(AnalyticsContext)!;
  const [dismissed, setDismissed] = useState(false);
  const pending = preference === null;
  if (dismissed || (!pending && preference !== 'unset')) return null;
  return <aside key={pending ? 'placeholder' : 'invite'} className="analytics-invite"
    aria-labelledby="analytics-title" aria-describedby="analytics-description"
    suppressHydrationWarning hidden={pending} inert={pending}
    onKeyDown={event => { if (event.key === 'Escape') setDismissed(true); }}>
    {pending && <script dangerouslySetInnerHTML={{ __html: reserveSpace }} />}
    <strong id="analytics-title"><StudioIcon name="shield-check" size={21} />Help us improve your experience</strong>
    {floating && <button className="analytics-dismiss" type="button" aria-label="Dismiss for now"
      onClick={() => setDismissed(true)}><StudioIcon name="x" size={17} /></button>}
    <p id="analytics-description">We use optional analytics to understand which tools are helpful. Your photos are never included in analytics.</p>
    <div>
      <button type="button" onClick={() => choose(true)}>Accept</button>
      <button type="button" onClick={() => choose(false)}>Decline</button>
    </div>
  </aside>;
}

export function AnalyticsPreferences() {
  const { preference, choose, sync } = useContext(AnalyticsContext)!;
  const [open, setOpen] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  function close() { setOpen(false); launcher.current?.focus(); }
  function save(allow: boolean) { if (choose(allow) !== 'unavailable') close(); }
  return <div className="analytics-preferences" onKeyDown={e => {
    if (open && e.key === 'Escape') { e.stopPropagation(); close(); }
  }}>
    <button type="button" ref={launcher} aria-expanded={open} aria-controls="analytics-options"
      onClick={() => { sync(); setOpen(!open); }}>Analytics preferences</button>
    {open && <section id="analytics-options" aria-label="Analytics preferences">
      <strong>Optional site analytics</strong>
      <p role="status">{preference === 'page-off' ? 'Your saved choice allows analytics. Collection is off for this page.' :
        preference === 'allowed' ? 'Your saved choice allows analytics. Browser privacy signals can override it.' :
        preference === 'signal' ? 'Off because your browser requests privacy.' :
        preference === 'unavailable' ? 'Off because your preference could not be stored.' : 'Off on this browser.'}</p>
      <p>Help us count visits and use of editing tools. You can edit without sharing and change your choice here anytime.</p>
      <div><button type="button" disabled={preference === 'signal'} onClick={() => save(true)}>Accept analytics</button>
        <button type="button" onClick={() => save(false)}>{preference === 'allowed' || preference === 'page-off' ? 'Withdraw consent' : 'Reject analytics'}</button></div>
      <a href="/privacy/#cookies" target="_blank" rel="noopener noreferrer">Privacy policy (opens in a new tab)</a>
    </section>}
  </div>;
}
