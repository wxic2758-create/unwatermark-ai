'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
  const [dismissed, setDismissed] = useState(false);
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
  return <AnalyticsContext.Provider value={{ preference, choose, sync }}>
    {preference === 'unset' && !dismissed && <AnalyticsInvite dismiss={() => setDismissed(true)} />}
    {children}
  </AnalyticsContext.Provider>;
}

// This is a sibling of the entire site, including its clipping and stacking
// contexts. Only the floating element moves when the available space changes.
function AnalyticsInvite({ dismiss }: { dismiss: () => void }) {
  const { choose } = useContext(AnalyticsContext)!;
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const card = panel.current!;
    let hideAfter = 64;
    function scroll() {
      const away = window.scrollY > hideAfter;
      if (away !== card.hidden) card.hidden = away;
    }
    function place() {
      const cover = document.querySelector<HTMLElement>('.studio-cover');
      const picker = cover?.querySelector('.studio-dropzone');
      if (!cover || !picker || !card.offsetHeight) return;
      const h = card.offsetHeight;
      const w = card.offsetWidth;
      const header = document.querySelector('.site-header')!.getBoundingClientRect();
      const action = picker.getBoundingClientRect();
      const compare = cover.querySelector('.dune-compare')?.getBoundingClientRect();
      const floor = cover.querySelector('.cover-message')!.getBoundingClientRect().bottom + scrollY;
      const navBottom = header.bottom + scrollY;
      const sampleTop = compare ? compare.top + scrollY : innerHeight;
      const sampleLeft = compare?.left ?? innerWidth;
      let x = 24;
      let y;
      if (innerWidth <= innerHeight) {
        // Keep both the sample and the upload action below the card.
        y = navBottom + Math.max(4, Math.min(12, (sampleTop - navBottom - h) / 2));
      } else if (innerHeight - floor >= h + 12) {
        y = innerHeight - h - Math.min(24, (innerHeight - floor - h) / 2);
      } else if (sampleLeft - action.right >= w + 76) {
        x = action.right + 60;
        y = innerHeight - h - 14;
      } else {
        x = document.documentElement.clientWidth - w - 14;
        y = navBottom + 6;
      }
      card.style.setProperty('--invite-x', `min(${Math.round(x)}px, 100% - ${w}px - var(--edge-x))`);
      card.style.setProperty('--invite-y', `min(${Math.round(y)}px, 100dvh - ${h}px - var(--edge-y))`);
      // Yield before a sample scrolls under the fixed buttons.
      const obstacle = y < sampleTop && x + w > sampleLeft ? sampleTop : cover.offsetHeight;
      hideAfter = Math.max(0, obstacle - y - h - 4);
      scroll();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && card.offsetHeight) dismiss();
    }
    place();
    scroll();
    const observer = new ResizeObserver(place);
    observer.observe(card);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', scroll, { passive: true });
    window.addEventListener('keydown', escape);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', scroll);
      window.removeEventListener('keydown', escape);
    };
  }, [dismiss]);
  return <aside ref={panel} className="analytics-invite" aria-labelledby="analytics-title" aria-describedby="analytics-description">
    <div className="analytics-copy">
      <strong id="analytics-title"><StudioIcon name="shield-check" size={19} />Your privacy, your choice</strong>
      <p id="analytics-description">Optional analytics help us improve our tools. They never include your photos.</p>
    </div>
    <button className="analytics-dismiss" type="button" aria-label="Dismiss for now" onClick={dismiss}>
      <StudioIcon name="x" size={17} />
    </button>
    <div className="analytics-choices">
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
