// The static cover can be tapped before React has attached its handlers.
// Remember only the last intent in this document. A file stays on its native
// input and is validated by the editor. Only the built-in sample is fetched.
export const beforeEditor = `(() => {
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  let sample, preselect, firstPhoto;
  const input = () => document.getElementById('dewatermarknow-photo-input');
  // Warm the first example only if a visitor has already reached it.
  document.addEventListener('load', event => {
    if (!(event.target instanceof HTMLImageElement) || !event.target.matches('.dune-image')) return;
    if (!scrollY || (document.getElementById('practice')?.getBoundingClientRect().top ?? innerHeight) >= innerHeight) return;
    if (firstPhoto || sample || input()?.files?.length) return;
    firstPhoto = fetch('/studio/practice/portrait.webp', { priority: 'low' });
    void firstPhoto.catch(() => { firstPhoto = undefined; });
  }, options);
  function busy(active) {
    for (const node of document.querySelectorAll('.studio-dropzone,.try-sample')) {
      node.setAttribute('aria-busy', String(node === active));
    }
  }
  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-try-sample],button[data-studio-action]');
    if (!button || !input()) return;
    event.stopPropagation();
    const data = button.dataset;
    if (data.studioAction === 'open') {
      input().click();
      return;
    }
    sample = data.trySample;
    preselect = document.getElementById('practice-select')?.checked !== false;
    busy(button);
  }, options);
  document.addEventListener('change', event => {
    if (event.target !== input() || !event.target.files.length) return;
    event.stopPropagation();
    sample = undefined;
    busy(document.querySelector('.studio-dropzone'));
  }, options);
  document.addEventListener('studio-ready', event => {
    events.abort();
    Object.assign(event.detail, { sample, preselect, firstPhoto });
  }, { once: true });
})();`;
