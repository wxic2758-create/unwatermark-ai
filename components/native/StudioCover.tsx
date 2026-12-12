'use client';
import { HeroBeforeAfter } from './HeroBeforeAfter';
import { StudioIcon } from './StudioIcon';
import type { SamplePhoto } from './Editor';

type CoverProps = {
  title: string;
  description: string;
  drag: boolean;
  error?: string;
  samples: SamplePhoto[];
  onChoose: () => void;
  onSample: (sample: SamplePhoto) => void;
};

export function StudioCover({ title, description, drag, error, samples, onChoose, onSample }: CoverProps) {
  const [heading, ending] = title.split(' from ');
  return (
    <>
      <div className={'studio-dropzone' + (drag ? ' is-drag-over' : '')}
        role="region" aria-label="Watermark remover">
        <HeroBeforeAfter />
        <div className="cover-message">
          <div className="cover-kicker"><span aria-hidden="true"/>Free watermark remover</div>
          <h1>{heading}{ending && <> <em>from {ending}</em></>}</h1>
          <p>{description}</p>
          <div className="cover-action">
            <button type="button" className="dropzone-upload-btn" onClick={onChoose}>
              <StudioIcon name="image-plus" size={23}/>Choose a photo
            </button>
            <span className="cover-drop">Drag &amp; drop or paste</span>
          </div>
          <div className="cover-details"><StudioIcon name="lock" size={14} /> No sign-up <span>·</span> JPEG, PNG, WebP</div>
          {error && <p className="dropzone-error" role="alert">{error}</p>}
        </div>
        {drag && <div className="drop-active"><StudioIcon name="image-up" size={30}/>Drop to open your photo</div>}
      </div>
      <div className="sample-tray">
        <div className="try-begin">
          <strong>Try a sample</strong>
          <span>Text, dates or logos</span>
        </div>
        <div className="sample-rail" role="group" aria-label="Open a practice photo">
          {samples.map((sample) => (
            <button type="button" key={sample.id} className="film-frame" data-sample-id={sample.id}
              onClick={() => onSample(sample)} aria-label={'Try ' + sample.label + ' · ' + sample.tag}>
              <img src={sample.thumb} alt="" width={136} height={100} decoding="async" />
              <span>{sample.id==='bag'?'Bag':sample.id==='pottery'?'Mugs':sample.label}</span>
            </button>
          ))}
        </div>
        <div className="tray-privacy">
          <StudioIcon name="shield-check" size={24} />
          <div><strong>Manual edits stay on your device</strong><a href="/pricing/">Optional Cloud AI uses credits <StudioIcon name="arrow-up-right" size={14} /></a></div>
        </div>
      </div>
    </>
  );
}
