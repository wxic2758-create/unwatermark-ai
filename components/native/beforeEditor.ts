// The static cover can be tapped before React has attached its handlers.
// Remember only the last intent in this document. A file stays on its native
// input and is validated by the editor. Only the built-in sample is fetched.
export const beforeEditor = `(() => {
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  let preview, sample, shortcut, coast;
  const input = () => document.getElementById('dewatermarknow-photo-input');
  // If the cover arrives before hydration, use the available bandwidth
  // for the shared practice file. The editor will reuse this exact request.
  document.addEventListener('load', event => {
    if (!(event.target instanceof HTMLImageElement) || !event.target.matches('.dune-image')) return;
    if (coast || sample || shortcut || preview || input()?.files?.length) return;
    coast = fetch('/studio/coast.webp', { priority: 'low' });
    void coast.catch(() => { coast = undefined; });
  }, options);
  function busy(active) {
    for (const node of document.querySelectorAll('.studio-dropzone,.try-sample')) {
      node.setAttribute('aria-busy', String(node.matches(active)));
    }
  }
  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-try-sample],button[data-preview-id],button[data-studio-action],button[data-sample-id]');
    if (!button || !input()) return;
    event.stopPropagation();
    const data = button.dataset;
    if (data.previewId) {
      preview = data.previewId;
      return;
    }
    if (data.studioAction === 'open') {
      input().click();
      return;
    }
    sample = data.trySample && (preview || data.trySample);
    shortcut = data.studioAction || data.sampleId;
    busy('.try-sample');
  }, options);
  document.addEventListener('change', event => {
    if (event.target !== input() || !event.target.files.length) return;
    event.stopPropagation();
    sample = shortcut = undefined;
    busy('.studio-dropzone');
  }, options);
  document.addEventListener('studio-ready', event => {
    events.abort();
    Object.assign(event.detail, { preview, sample, shortcut, coast });
  }, { once: true });
})();`;
