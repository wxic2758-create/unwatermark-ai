(() => {
  const origin = 'https://dewatermarknow.com';
  const project = 'zq8dp6oajd';
  const choiceV3 = 'dwn.replay.v2';
  const privacySignal = () => navigator.globalPrivacyControl === true ||
    [navigator.doNotTrack, window.doNotTrack, navigator.msDoNotTrack].some(value => value === '1' || value === 'yes');
  if (window !== window.top || location.origin !== origin || !/^[a-z0-9]+$/.test(project || '')) return;
  let availability;
  let started = false;
  let enabled = false;

  function decision() {
    try {
      if (localStorage.getItem('dwn.analytics.v1') === 'deny-v1') return 'deny';
      return localStorage.getItem(choiceV3);
    } catch { return 'deny'; }
  }

  function allowed() {
    if (privacySignal() || !availability) return false;
    // The OAuth callback and account return URLs carry actual visit tokens.
    // Test keys before the login handler can remove them.
    if ([...new URLSearchParams(location.search)].some(([key]) =>
      /^(?:code|state|access_token|id_token|refresh_token|session|token|receipt|email)$/i.test(key)) ||
        /(?:code|token|receipt)=/i.test(location.hash)) return false;
    const value = decision();
    return value !== 'deny' && (availability === 'default' || value !== null);
  }

  function consent(value) {
    window.clarity?.('consentv2', {analytics_Storage:value, ad_Storage:'denied'});
  }

  function sync() {
    if (!allowed()) {
      if (enabled) {
        enabled = false;
        consent('denied');
        window.clarity?.('stop');
      }
      return;
    }
    if (enabled) {
      if (decision() === 'grant') consent('granted');
      return;
    }
    if (started) {
      window.clarity?.('start');
      enabled = true;
      if (decision() === 'grant') consent('granted');
      return;
    }
    started = enabled = true;
    const queue = function () { (queue.q ||= []).push(arguments); };
    window.clarity = queue;
    consent(decision() === 'grant' ? 'granted' : 'denied');
    const tag = document.createElement('script');
    tag.async = true;
    tag.referrerPolicy = 'no-referrer';
    tag.src = 'https://www.clarity.ms/tag/' + project;
    document.head.append(tag);
  }

  for (const event of ['storage','de-replay-choice','dwn-analytics-status','hashchange','popstate','pageshow']) window.addEventListener(event, sync);
  if (!privacySignal()) {
    void fetch('/api/clarity-permission', { method:'HEAD', cache:'no-store', referrerPolicy:'no-referrer', redirect:'error' })
      .then(response => {
        const status = response.headers.get('X-Clarity-Region');
        if (response.status === 204 && ['default','consent'].includes(status)) {
          availability = status;
          document.documentElement.dataset.siteReplayRegion = availability;
          window.dispatchEvent(new Event('tunebpmkey-replay-ready'));
        }
        sync();
      }).catch(() => {});
  }
})();
