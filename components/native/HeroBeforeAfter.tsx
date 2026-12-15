'use client';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { discardSample, samplePhoto } from './samplePhoto';
import { StudioIcon } from './StudioIcon';
import type { SamplePhoto } from './Editor';

export function HeroBeforeAfter({ sample }: { sample: SamplePhoto }) {
  const split = sample.area?.split ?? 50;
  const [value, setValue] = useState(split);
  const [zoom, setZoom] = useState(false);
  const patch = useRef<HTMLImageElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  const areaRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [nativeScale, setNativeScale] = useState(1);
  useEffect(() => {
    const area = areaRef.current;
    if (!area || !sample.area || !('ResizeObserver' in window)) return;
    const width = sample.area.width;
    const resize = new ResizeObserver(([entry]) => {
      const physicalWidth = entry.contentRect.width * window.devicePixelRatio;
      setNativeScale(Math.max(1, width / Math.max(1, physicalWidth)));
    });
    resize.observe(area);
    return () => resize.disconnect();
  }, [sample]);
  useEffect(() => {
    const area = areaRef.current;
    if (!area || !('IntersectionObserver' in window)) {
      setNear(true);
      return;
    }
    // Keep the cover request independent. Load each pair as its row approaches.
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setNear(true);
        observer.disconnect();
      }
    }, { rootMargin: '96px' });
    observer.observe(area);
    return () => observer.disconnect();
  }, [sample]);

  const [photo, setPhoto] = useState<string | null>();
  const [photoReady, setPhotoReady] = useState(false);
  useEffect(() => {
    if (!near) return;
    let disposed = false;
    let url: string | undefined;
    void samplePhoto(sample, 'low').then(blob => {
      if (disposed) return;
      url = URL.createObjectURL(blob);
      setPhoto(url);
    }, () => { if (!disposed) setPhoto(null); });
    return () => {
      disposed = true;
      const previous = url;
      if (previous) requestAnimationFrame(() => URL.revokeObjectURL(previous));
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
  // The patch can arrive before the larger WebP. WebKit can otherwise paint
  // the late original over the repaired side until the first slider drag.
  const ready = photo && photoReady && state === 'ready';
  // Never enlarge a low-resolution crop. Zoom once toward the mark,
  // bounded by the available source pixels on this display.
  const scale = Math.min(2.4, nativeScale);
  const zoomed = zoom && scale > 1.1;
  const center = (fraction: number) => (100 * Math.min(1 - .5 / scale, Math.max(.5 / scale, fraction))) + '%';
  // Both layers use the same crop. Only the pixels changed by Manual are overlaid.
  return (
    <div ref={areaRef} className="coast-compare" data-hero-compare={sample.id}
      data-zoomed={zoomed} style={{
        '--position': value + '%', '--ratio': width / height,
        '--scale': zoomed ? scale : 1,
        '--focus': zoomed ? center((x + w / 2) / width) : '50%',
        '--vertical': zoomed ? center((y + h / 2) / height) : '50%',
      } as CSSProperties}>
      <div className="coast-view">
        <div className="coast-plane">
          {photo && <img src={photo} width={width} height={height} className="coast-image"
            alt={sample.description} draggable={false} onLoad={() => setPhotoReady(true)}
            onError={() => { discardSample(sample); setPhoto(null); }} />}
          <noscript><img src={sample.src} width={width} height={height} className="coast-image"
            alt={sample.description} loading="lazy" draggable={false} /></noscript>
        </div>
        <div className="coast-after" aria-hidden="true" style={{ clipPath: ready ? undefined : 'inset(0 0 0 100%)' }}>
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
        {scale > 1.1 && <button type="button" className="sample-zoom" aria-pressed={zoom}
          aria-label={zoom ? 'Full photo' : 'Zoom in on watermark'} onClick={() => setZoom(!zoom)}>
          <StudioIcon name={zoom ? 'minus' : 'plus'} size={18}/>{zoom ? 'Full photo' : 'Zoom in'}
        </button>}
        <div className="coast-labels">
          <button type="button" onClick={() => setValue(value === 100 ? split : 100)}
            aria-pressed={value === 100}>Before</button>
          <button type="button" onClick={() => setValue(value === 0 ? split : 0)}
            aria-pressed={value === 0}>After</button>
        </div>
      </div>}
    </div>
  );
}
