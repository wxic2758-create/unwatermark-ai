'use client';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { discardSample, samplePhoto } from './samplePhoto';
import { StudioIcon } from './StudioIcon';
import type { SamplePhoto } from './Editor';

export function HeroBeforeAfter({ sample }: { sample: SamplePhoto }) {
  const [value, setValue] = useState(56);
  const patch = useRef<HTMLImageElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  const areaRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const area = areaRef.current;
    if (!area || !('IntersectionObserver' in window)) {
      setNear(true);
      return;
    }
    // Start the compressed practice file as its section approaches. Waiting
    // for the image itself made a fast "Try this sample" tap pay for the
    // entire download. Only the closer preview needs a decode and a patch.
    const warm = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        void samplePhoto(sample, 'low').catch(() => {});
        warm.disconnect();
      }
    }, { rootMargin: '160px' });
    warm.observe(area.closest('.sample-section') ?? area);
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setNear(true);
        observer.disconnect();
      }
    }, { rootMargin: '256px' });
    observer.observe(area);
    return () => { warm.disconnect(); observer.disconnect(); };
  }, [sample]);

  const [photo, setPhoto] = useState<string | null>();
  useEffect(() => {
    if (!near) return;
    let disposed = false;
    let url: string | undefined;
    void samplePhoto(sample).then(blob => {
      if (disposed) return;
      url = URL.createObjectURL(blob);
      setPhoto(url);
    }, () => { if (!disposed) setPhoto(null); });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [near, sample]);

  // A clipped patch may never qualify for native lazy loading. Fetch this small
  // asset at low priority and only offer After when there are actual pixels.
  useEffect(() => {
    const image = patch.current;
    if (image?.complete) setState(image.naturalWidth ? 'ready' : 'failed');
  }, [near]);

  if (!sample.area || !sample.patch) return null;
  const { width, height, x, y, w, h } = sample.area;
  const ready = photo && state === 'ready';
  // Both layers use the same crop. Only the pixels changed by Manual are overlaid.
  return (
    <div ref={areaRef} className="coast-compare" data-hero-compare={sample.id}
      style={{ '--position': value + '%', '--ratio': width / height } as CSSProperties}>
      <div className="coast-view">
        <div className="coast-plane">
          {photo && <img src={photo} width={width} height={height} className="coast-image"
            alt={sample.description} draggable={false} onError={() => { discardSample(sample); setPhoto(null); }} />}
          <noscript><img src={sample.src} width={width} height={height} className="coast-image"
            alt={sample.description} loading="lazy" draggable={false} /></noscript>
        </div>
        <div className="coast-after" aria-hidden="true" style={{ visibility: ready ? 'visible' : 'hidden' }}>
          <div className="coast-plane">
            {near && <img ref={patch} src={sample.patch} alt="" width={w} height={h} loading="eager"
              fetchPriority="low" onLoad={() => setState('ready')} onError={() => setState('failed')} draggable={false}
              style={{ left: x / width * 100 + '%', top: y / height * 100 + '%',
                width: w / width * 100 + '%', height: h / height * 100 + '%' }} />}
          </div>
        </div>
      </div>
      {!ready ? <span className="coast-status" role="status">
        {state === 'failed' || photo === null ? 'Comparison unavailable' : 'Loading comparison…'}
      </span> : <div className="coast-controls">
        <input className="hero-compare-range" type="range" min="0" max="100" value={value}
          aria-label={'Compare ' + sample.label.toLowerCase() + ' before and after manual repair'}
          aria-valuetext={value === 0 ? 'Repaired' : value === 100 ? 'Original' : value + '% original, ' + (100-value) + '% repaired'}
          onChange={(e) => setValue(Number(e.currentTarget.value))} />
        <span className="coast-divider" aria-hidden="true">
          <span><StudioIcon name="chevrons-left-right" size={24}/></span>
        </span>
        <div className="coast-labels">
          <button type="button" onClick={() => setValue(value === 100 ? 56 : 100)}
            aria-pressed={value === 100}>Before</button>
          <button type="button" onClick={() => setValue(value === 0 ? 56 : 0)}
            aria-pressed={value === 0}>After</button>
        </div>
      </div>}
    </div>
  );
}
