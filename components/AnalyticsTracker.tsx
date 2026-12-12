'use client';

import { useEffect, useRef, useState } from 'react';
import { analyticsPreference, analyticsStatusChange, chooseAnalytics, invalidateAnalytics, trackEvent } from '../lib/analytics';
import { consentKey } from '../lib/analytics-policy.mjs';
import './analytics-preferences.css';

export function AnalyticsTracker() {
  const [preference, setPreference] = useState<ReturnType<typeof analyticsPreference>>('unset');
  const [open, setOpen] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const entered = useRef(false);
  useEffect(() => {
    const sync = () => setPreference(analyticsPreference());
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

  function close() { setOpen(false); launcher.current?.focus(); }
  function choose(allow: boolean) {
    chooseAnalytics(allow);
    const next = analyticsPreference();
    setPreference(next);
    if (next !== 'unavailable') close();
  }
  return <div className="analytics-preferences" onKeyDown={e => {
    if (open && e.key === 'Escape') { e.stopPropagation(); close(); }
  }}>
    <button type="button" ref={launcher} aria-expanded={open} aria-controls="analytics-options"
      onClick={() => { setPreference(analyticsPreference()); setOpen(!open); }}>Analytics preferences</button>
    {open && <section id="analytics-options" aria-label="Analytics preferences">
      <strong>Optional site analytics</strong>
      <p role="status">{preference === 'page-off' ? 'Your saved choice allows analytics. Collection is off for this page.' :
        preference === 'allowed' ? 'Your saved choice allows analytics. Browser privacy signals can override it.' :
        preference === 'signal' ? 'Off because your browser requests privacy.' :
        preference === 'unavailable' ? 'Off because your preference could not be stored.' : 'Off on this browser.'}</p>
      <p>Help us count visits and use of editing tools. You can edit without sharing and change your choice here anytime.</p>
      <div><button type="button" disabled={preference === 'signal'} onClick={() => choose(true)}>Accept analytics</button>
        <button type="button" onClick={() => choose(false)}>{preference === 'allowed' || preference === 'page-off' ? 'Withdraw consent' : 'Reject analytics'}</button></div>
      <a href="/privacy/#cookies" target="_blank" rel="noopener noreferrer">Privacy policy (opens in a new tab)</a>
    </section>}
  </div>;
}
