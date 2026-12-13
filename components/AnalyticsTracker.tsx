'use client';

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { analyticsPreference, analyticsStatusChange, chooseAnalytics, invalidateAnalytics, trackEvent } from '../lib/analytics';
import { consentKey } from '../lib/analytics-policy.mjs';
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
  return <AnalyticsContext.Provider value={{ preference, choose, sync }}>
    {preference === 'unset' && <AnalyticsInvite />}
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
    let hideAfter = 8;
    function scroll() {
      const away = window.scrollY > hideAfter;
      if (away !== card.hidden) card.hidden = away;
    }
    function place() {
      const cover = document.querySelector<HTMLElement>('.studio-cover');
      if (!card.offsetHeight) return;
      const portrait = matchMedia('(max-aspect-ratio: 1/1)').matches;
      const nav = document.querySelector('.site-header')!.getBoundingClientRect().bottom + scrollY;
      if (!cover) {
        // On information pages move up only as far as needed to clear links.
        const rect = card.getBoundingClientRect();
        let bottom = innerHeight - 24;
        const controls = document.querySelectorAll('main :is(a, button, input, textarea, select, summary)');
        const boxes = Array.from(controls, el => el.getBoundingClientRect()).sort((a, b) => b.top - a.top);
        for (const box of boxes) {
          if (box.right > rect.left && box.left < rect.right && box.top + scrollY < bottom &&
              box.bottom + scrollY > bottom - rect.height && box.top + scrollY > nav + rect.height + 16) {
            bottom = box.top + scrollY - 12;
          }
        }
        card.style.bottom = `max(var(--edge-y), ${innerHeight - bottom}px)`;
        scroll();
        return;
      }
      const title = cover.querySelector('h1')!;
      // The block spans most of the cover. Only its first line reaches the
      // right column. Measure the actual text before using that column.
      const firstLine = document.createRange();
      firstLine.selectNodeContents(title.firstChild!);
      const besideTitle = innerWidth - firstLine.getBoundingClientRect().right - 12;
      const plane = cover.querySelector('.dune-plane')!.getBoundingClientRect();
      const sample = cover.querySelector('.dune-compare')?.getBoundingClientRect();
      // Match the two source crops in studio.css. Project the walker's bounds
      // through the same plane as SAMPLE, including on a rotated phone.
      const head = plane.top + scrollY + plane.height * (portrait ? 486 / 1896 : 440 / 992);
      const feet = plane.top + scrollY + plane.height * (portrait ? 570 / 1896 : 534 / 992);
      const sampleTop = sample ? sample.top + scrollY : innerHeight;
      const caption = cover.querySelector('.compare-invite')?.getBoundingClientRect();
      const below = caption ? caption.bottom + scrollY : innerHeight;
      let start = nav;
      let end = head;
      let inset = 0;
      let space = innerWidth;
      if (!portrait && innerHeight - below >= 184) {
        start = below;
        end = innerHeight;
      } else if (!portrait && sampleTop - feet >= 144 && besideTitle >= 332 + innerWidth * .0425) {
        start = feet;
        end = sampleTop;
      } else if (sample && end - start < 136) {
        // On short screens share a row with the sample (portrait) or the
        // walker (landscape), keeping both choices on the right of the cover.
        if (portrait) {
          start = Math.max(nav, feet);
          end = title.getBoundingClientRect().top + scrollY;
          space = innerWidth - sample.right - 8;
        } else {
          end = sampleTop;
          inset = innerWidth - (plane.left + plane.width * 1360 / 1585) + 8;
          space = besideTitle;
        }
      }
      card.style.setProperty('--invite-inset', `${inset}px`);
      card.style.setProperty('--invite-space', `${space}px`);
      const available = end - start;
      card.dataset.size = available < 168 || portrait || inset > 0 ? 'trim' : 'regular';
      const width = card.offsetWidth;
      card.toggleAttribute('data-tight', width < 270 && (available < 190 || width < 185));
      const h = card.offsetHeight;
      const gap = Math.max(3, (available - h) / 2);
      const y = start === nav ? start + Math.min(16, gap) : end - h - Math.min(24, gap);
      card.style.setProperty('--invite-y', `min(${Math.round(y)}px, 100dvh - ${h}px - var(--edge-y))`);
      // Yield before the sample, heading or next section reaches the buttons.
      hideAfter = Math.max(0, end - y - h - 3);
      scroll();
    }
    place();
    scroll();
    // Changing the available width can change the observed height. Keep
    // these writes out of ResizeObserver's delivery cycle during rotation.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    });
    observer.observe(card);
    const cover = document.querySelector('.studio-cover');
    if (cover) observer.observe(cover);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', scroll, { passive: true });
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
