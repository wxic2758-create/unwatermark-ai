'use client';
import { useEffect, useRef, useState } from 'react';
import { DuneCompare } from './DuneCompare';
import { HeroBeforeAfter } from './HeroBeforeAfter';
import { StudioIcon } from './StudioIcon';
import type { SamplePhoto } from './Editor';
import { openPracticePhoto } from './samplePhoto';

type CoverProps = {
  title: string;
  description: string;
  drag: boolean;
  loading: boolean;
  error?: string;
  samples: SamplePhoto[];
  onChoose: () => void;
  onSample: (sample: SamplePhoto) => void;
};

export function StudioCover({ children, title, description, drag, loading, error, samples, onChoose, onSample }: React.PropsWithChildren<CoverProps>) {
  const [heading, ending] = title.split(' from ');
  const preselect = useRef<HTMLInputElement>(null);
  // Show progress only on the control that initiated a load, including an
  // early click handled by the static page before React hydrated it.
  const [pending, setPending] = useState(() => {
    if (typeof document === 'undefined') return;
    const active = document.querySelector<HTMLElement>('.studio-dropzone[aria-busy=true],.try-sample[aria-busy=true]');
    return active?.dataset.trySample ?? (active ? 'picker' : undefined);
  });
  useEffect(() => { if (!loading) setPending(undefined); }, [loading]);
  return (
    <>
      <div className="studio-cover" role="region" aria-label="Watermark remover">
        <DuneCompare />
        <div className="cover-message">
          <h1>{heading}{ending && <> <span>from {ending}</span></>}</h1>
          <p className="cover-lede">{description}</p>
          <div className="cover-action">
            <div className="cover-buttons">
              <label className="studio-dropzone" htmlFor="dewatermarknow-photo-input"
                role="button" tabIndex={0} aria-busy={pending === 'picker' || (loading && !pending)} aria-describedby="photo-hint"
                onKeyDown={event => {
                  if (event.key === ' ' || event.key === 'Enter') {
                    event.preventDefault();
                    if (!event.repeat) onChoose();
                  }
                }}>
                <span className="dropzone-upload-btn">
                  <StudioIcon name="upload" size={40} />
                  <span className="photo-prompt">{drag ? 'Drop to open' : 'Choose a photo'}</span>
                  <span className="photo-pending">Opening photo…</span>
                </span>
              </label>
              <a className="cover-batch-link" href="/batch/">
                <StudioIcon name="image-plus" size={21} />Batch photos
              </a>
            </div>
            <p className="cover-details" id="photo-hint">
              <span>Drop a photo anywhere or paste</span>
              <span>JPEG, PNG or WebP</span>
            </p>
            {error && !drag && <p className="dropzone-error" role="alert">{error}</p>}
          </div>
        </div>
      </div>
      <section className="sample-section" id="practice" aria-labelledby="practice-title">
        <div className="sample-heading" id="examples-and-limits">
          <div>
            <h2 id="practice-title">Watermark removal examples</h2>
            <p>Drag the line to compare each photo before and after repair.</p>
          </div>
          <label className="practice-option">
            <input type="checkbox" ref={preselect} id="practice-select" defaultChecked />
            Preselect the mark in the editor
          </label>
        </div>
        <div className="sample-grid" id="watermark-types">
          {samples.map(sample => (
            <article className="sample-viewer" key={sample.id} aria-labelledby={'scene-' + sample.id}>
              <HeroBeforeAfter sample={sample} />
              <div className="sample-caption">
                <div>
                  <p>{sample.id}</p>
                  <h3 id={'scene-' + sample.id}>{sample.label}</h3>
                </div>
                <button type="button" className="try-sample" data-try-sample={sample.id}
                  aria-busy={pending === sample.id} aria-label={'Try in editor — ' + sample.label}
                  onClick={() => {
                    setPending(sample.id);
                    onSample(openPracticePhoto(sample, preselect.current?.checked !== false));
                  }}>
                  <span className="photo-prompt">Try in editor</span>
                  <span className="photo-pending">Opening…</span>
                  <StudioIcon name="arrow-up-right" size={17} />
                </button>
              </div>
            </article>
          ))}
        </div>
        <p className="practice-note">We added watermarks to AI-generated photos and repaired them with the free Manual tool.</p>
      </section>
      {children}
    </>
  );
}
