'use client';

import { useEffect, useRef, useState, type ComponentProps } from 'react';
import Editor from './Editor';
import { StudioIcon } from './StudioIcon';
import { acceptPhotos } from './photo';

type BatchView = { Component: typeof import('./Batch').default; files?: File[] };

export default function HomeStudio(props: ComponentProps<typeof Editor>) {
  const [batch, setBatch] = useState<BatchView>();

  // A native navigation would discard the File objects. Keep them in this
  // document only, never in the history entry, storage or a request.
  useEffect(() => {
    function navigate() {
      if (location.pathname !== '/batch/') setBatch(undefined);
      else if (!batch) location.reload(); // Forward reopens the empty editor.
    }
    window.addEventListener('popstate', navigate);
    return () => window.removeEventListener('popstate', navigate);
  }, [batch]);

  const active = !!batch;
  useEffect(() => {
    if (!active) return;
    const previous = document.title;
    document.title = 'Batch Watermark Review | DeWatermarkNow';
    window.scrollTo({ top: 0, behavior: 'instant' });
    return () => { document.title = previous; };
  }, [active]);

  if (batch) return (
    <>
      <link rel="stylesheet" href="/studio/batch.css" precedence="batch" />
      <batch.Component title="Batch review" initialFiles={batch.files}
        onImport={() => setBatch({ Component: batch.Component })} />
    </>
  );
  return (
    <Editor {...props}>
      <BatchIntro onOpen={next => {
        history.pushState(null, '', '/batch/');
        setBatch(next);
      }} />
    </Editor>
  );
}

function BatchIntro({ onOpen }: { onOpen: (view: BatchView) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const prints = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState(false);

  async function openPhotos() {
    const files = Array.from(input.current?.files ?? []);
    if (!input.current || !files.length) return;
    input.current.value = '';
    setOpening(true);
    setError(false);
    try {
      const { default: Component } = await import('./Batch');
      if (input.current) onOpen({ Component, files });
    } catch {
      setOpening(false);
      setError(true);
    }
  }

  useEffect(() => {
    // The native label works even if someone lands on /#batch before hydration.
    void openPhotos();
    if (!prints.current || !('IntersectionObserver' in window)) {
      setVisible(true);
      return;
    }
    // Native lazy loading alone can start all three prints on the first screen.
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setVisible(true);
      }
    });
    observer.observe(prints.current);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="batch" className="batch-intro" aria-labelledby="batch-heading">
      <div className="batch-card-head">
        <div>
          <h2 id="batch-heading">Batch review</h2>
          <p className="batch-card-sub">Review the first photo in full, then confirm to repair the rest.</p>
        </div>
        <div className="batch-intro-actions">
          <input ref={input} type="file" id="home-batch-input" hidden
            accept={acceptPhotos} multiple tabIndex={-1} disabled={opening} onChange={openPhotos} />
          <label htmlFor="home-batch-input" className="batch-picker" aria-busy={opening}
            role="button" tabIndex={0} onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                input.current?.click();
              }
            }}>
            <StudioIcon name="upload" size={22} />
            {opening ? 'Opening photos…' : 'Select batch photos'}
          </label>
          <p>JPEG, PNG or WebP</p>
        </div>
        <p className="batch-limit" role="status">{error ? 'Could not open the editor. Check your connection and try again.' :
          'Download repaired photos in one ZIP. Photos stay on your device.'}</p>
        <div className="batch-prints" ref={prints} aria-hidden="true">
          {visible && <>
            <img loading="lazy" decoding="async" fetchPriority="low" src="/studio/sky-after.webp" width="428" height="230" alt="" />
            <img loading="lazy" decoding="async" fetchPriority="low" src="/studio/shore-after.webp" width="428" height="230" alt="" />
            <img loading="lazy" decoding="async" fetchPriority="low" src="/studio/dune-wide.webp" width="1585" height="992" alt="" />
          </>}
        </div>
      </div>
      <ol className="batch-guide">
        <li><span aria-hidden="true">01</span><div>
          <h3>Choose similar photos</h3>
          <p>Use photos you have permission to edit, with a watermark in the same position.</p>
        </div></li>
        <li><span aria-hidden="true">02</span><div>
          <h3>Check the first repair</h3>
          <p>Tap or box the mark on the first photo. Compare the full photo and redo the repair if needed.</p>
        </div></li>
        <li><span aria-hidden="true">03</span><div>
          <h3>Confirm and download</h3>
          <p>Confirm to process the rest. Adjust any photo on its own, then download one ZIP.</p>
        </div></li>
      </ol>
    </section>
  );
}
