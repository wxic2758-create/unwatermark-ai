'use client';

import { useEffect, useState } from 'react';

const origin = 'https://dewatermarknow.com';
const preference = 'clarity.optional.v1';
const publicPaths = new Set(['/', '/terms/', '/about/', '/refunds/']);
const changed = 'clarity-preference';
const choice = 'allow-v1';
const project = 'zq8dp6oajd';
type Queue = ((...args: unknown[]) => void) & { q?: IArguments[] };
const tracker = () => window as unknown as { clarity?: Queue };

function permitted() {
  try {
    return location.origin === origin && window.self === window.top &&
      navigator.doNotTrack !== '1' && !(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl &&
      localStorage.getItem(preference) === choice && localStorage.getItem('dwn.analytics.v1') === choice;
  } catch { return false; }
}

// Never send a private route, query, fragment or referring URL to a replay provider.
function eligible() {
  try {
    if (!permitted() || !publicPaths.has(location.pathname) || location.search || location.hash ||
        /(?:^|;\s*)(?:shipsite|fbs)_session_hint=/.test(document.cookie)) return false;
    if (document.referrer) {
      const ref = new URL(document.referrer);
      if (ref.origin !== origin || ref.hash || ref.search ||
          !(publicPaths.has(ref.pathname) || ref.pathname === '/privacy/')) return false;
    }
    if (sessionStorage.getItem('dwn.editor.mode')) return false;
    return true;
  } catch { return false; }
}

function watch() {
  if (!eligible() || tracker().clarity) return;
  const scope = new AbortController();
  const opts = { capture: true, signal: scope.signal };
  let started = false;
  function stop() {
    if (scope.signal.aborted) return;
    scope.abort();
    if (started) tracker().clarity?.('stop');
  }
  // Stop before any editor, account or upload action, including during the async tag load.
  function guard(event: Event) {
    if ((event.target as Element | null)?.closest?.('input,textarea,select,button,a,[role="button"],[contenteditable],canvas,video,audio,label,summary,form')) stop();
  }
  for (const key of ['pointerdown', 'focusin', 'click']) window.addEventListener(key, guard, opts);
  for (const key of ['keydown', 'paste', 'cut', 'drop', 'dragenter', 'beforeinput', 'input', 'change',
    'submit', 'pagehide', 'hashchange', 'popstate', changed, 'dwn-analytics-status']) window.addEventListener(key, stop, opts);
  window.addEventListener('storage', () => { if (!eligible()) stop(); }, opts);
  window.addEventListener('visibilitychange', () => { if (!eligible()) stop(); }, opts);

  // The Worker also checks HTTP-only session cookies and privacy headers invisible to JS.
  void fetch('/api/clarity-permission', {
    method: 'HEAD', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    credentials: 'same-origin', signal: scope.signal,
  }).then(response => {
    const w = tracker();
    if (scope.signal.aborted || response.status !== 204 || response.headers.get('X-Clarity-Allowed') !== '1' ||
        !eligible() || w.clarity) return stop();
    document.documentElement.setAttribute('data-clarity-mask', 'true');
    const queue: Queue = function () { (queue.q ||= []).push(arguments); };
    w.clarity = queue;
    started = true;
    queue('consentv2', { ad_Storage: 'denied', analytics_Storage: 'denied' });
    const tag = document.createElement('script');
    tag.async = true;
    tag.referrerPolicy = 'no-referrer';
    tag.src = 'https://www.clarity.ms/tag/' + project;
    tag.onerror = stop;
    document.head.appendChild(tag);
  }).catch(stop);
  return stop;
}

export function ClarityVisit() {
  useEffect(() => watch(), []);
  return null;
}

export function ClarityChoice() {
  const [active, setActive] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => {
    function sync() { setActive(permitted()); }
    sync();
    window.addEventListener('storage', sync);
    window.addEventListener('pageshow', sync);
    window.addEventListener(changed, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('pageshow', sync);
      window.removeEventListener(changed, sync);
    };
  }, []);
  function toggle() {
    try {
      if (active) localStorage.removeItem(preference);
      else {
        if (navigator.doNotTrack === '1' || (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl) {
          setNote('Your browser asks us not to track. Clarity stays off.');
          return;
        }
        if (localStorage.getItem('dwn.analytics.v1') !== choice) {
          setNote('Enable site analytics in Analytics preferences first. Clarity remains optional.');
          return;
        }
        localStorage.setItem(preference, choice);
      }
      window.dispatchEvent(new Event(changed));
      setNote(permitted() ? 'On for future eligible visits.' : 'Off on this browser.');
    } catch { setNote('Preferences unavailable. Clarity stays off.'); }
  }
  return <details style={{ maxWidth: '38rem', margin: '0 auto', padding: '0 1rem', fontSize: '0.875rem', lineHeight: 1.55, textAlign: 'left' }}>
    <summary style={{ cursor: 'pointer', padding: '0.75rem 0' }}>Optional analytics</summary>
    <p>Help improve this site with Microsoft Clarity. If you opt in, Microsoft receives masked visit replays, clicks, scrolls and device information on public pages. Recording stops when you start editing. No advertising or analytics cookies are requested. Your choice is saved on this browser. You can turn it off here at any time. <a href="https://privacy.microsoft.com/privacystatement" rel="noreferrer" target="_blank" style={{textDecoration:'underline'}}>Microsoft privacy statement</a></p>
    <button type="button" aria-pressed={active} onClick={toggle} style={{ minHeight: 44, border: '1px solid currentColor', borderRadius: '0.5rem', background: 'transparent', color: 'inherit', padding: '0.5rem 1rem', margin: '0.75rem 0', cursor: 'pointer' }}>
      {active ? 'Turn off Microsoft Clarity' : 'Allow Microsoft Clarity'}
    </button>
    <p role="status">{note}</p>
  </details>;
}
