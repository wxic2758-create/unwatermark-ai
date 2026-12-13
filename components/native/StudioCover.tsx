'use client';
import { useEffect, useState } from 'react';
import { AnalyticsInvite } from '../AnalyticsTracker';
import { DuneCompare } from './DuneCompare';
import { HeroBeforeAfter } from './HeroBeforeAfter';
import { StudioIcon } from './StudioIcon';
import type { SamplePhoto } from './Editor';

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

export function StudioCover({ title, description, drag, loading, error, samples, onChoose, onSample }: CoverProps) {
  const [heading, ending] = title.split(' from ');
  const [sample, select] = useState(samples[0]);
  // The static cover may already have shown the pending state before hydration.
  const [pending, setPending] = useState(() => typeof document !== 'undefined'
    ? document.querySelector('.studio-dropzone[aria-busy=true],.try-sample[aria-busy=true]')?.className
    : undefined);
  useEffect(() => setPending(undefined), []);
  return (
    <>
      <div className="studio-cover" role="region" aria-label="Watermark remover">
        <DuneCompare />
        <div className="cover-message">
          <h1>{heading}{ending && <> <span>from {ending}</span></>}</h1>
          <p className="cover-lede">{description}</p>
          <div className="cover-action">
            <label className="studio-dropzone" htmlFor="dewatermarknow-photo-input"
              role="button" tabIndex={0} aria-busy={loading || pending === 'studio-dropzone'} aria-describedby="photo-hint"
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
            <p className="cover-details" id="photo-hint">
              <span>Drop a photo anywhere or paste</span>
              <span>JPEG, PNG or WebP</span>
            </p>
            {error && !drag && <p className="dropzone-error" role="alert">{error}</p>}
          </div>
        </div>
        <AnalyticsInvite />
      </div>
      <section className="sample-section" id="practice" aria-labelledby="practice-title">
        <div className="sample-copy">
          <h2 id="practice-title">Try a practice photo</h2>
          <p>Compare the original with the Manual repair. Open a sample to start with the mark selected.</p>
          <p className="practice-note">The dunes, bay and cat are AI-generated practice photos. We added the marks and removed them with the free Manual tool.</p>
        </div>
        <div className="sample-viewer">
          <HeroBeforeAfter key={sample.id} sample={sample} />
        <div className="sample-tray">
          <div className="sample-rail" role="group" aria-label="Preview a sample">
            {samples.map(item =>
              <button type="button" key={item.id} className="film-frame" aria-pressed={item.id === sample.id}
                data-preview-id={item.id} onClick={() => select(item)}>
                <img src={item.thumb} alt="" width="55" height="42" loading="lazy" draggable={false} />
                {item.label}
              </button>
            )}
          </div>
          <button type="button" className="try-sample" aria-busy={loading || pending === 'try-sample'}
            data-try-sample={sample.id} onClick={() => onSample(sample)}>
            <span className="photo-prompt">Try this sample</span>
            <span className="photo-pending">Opening photo…</span>
            <StudioIcon name="arrow-right" size={20} />
          </button>
        </div>
        </div>
      </section>
    </>
  );
}
