'use client';

import { useEffect, useRef, useState } from 'react';
import { StudioIcon } from './StudioIcon';

// These lossless crops come from Manual downloads of the two marked images.
// The photo, patch and hit area share a single coordinate system as the viewport changes.
export function DuneCompare() {
  const [held, hold] = useState(false);
  const [pinned, pin] = useState(false);
  const [failed, fail] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const scene = useRef<HTMLDivElement>(null);
  const touch = useRef(false);
  const result = held || pinned;

  useEffect(() => {
    // A cached image (including an error) can finish before hydration attaches onError.
    const images = Array.from(scene.current!.querySelectorAll('img'));
    function check() {
      if (images.some(image => image.complete && !image.naturalWidth)) fail(true);
      else setLoaded(images.every(image => image.complete && image.naturalWidth > 0));
    }
    check();
    images.forEach(image => image.addEventListener('load', check));
    return () => images.forEach(image => image.removeEventListener('load', check));
  }, []);

  useEffect(() => {
    const reset = () => hold(false);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', reset);
    return () => {
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', reset);
    };
  }, []);

  return <div className="dune-scene" ref={scene} hidden={failed}>
    <div className="dune-plane">
      <picture>
        <source media="(max-aspect-ratio: 1/1)" srcSet="/studio/dune-portrait.webp" />
        <img className="dune-image" src="/studio/dune-wide.webp" alt="" draggable={false}
          fetchPriority="high" width="1585" height="992" onError={() => fail(true)} />
      </picture>
      {!failed && <button type="button" className="dune-compare"
        style={{ visibility: loaded ? 'visible' : 'hidden' }}
        aria-pressed={result} aria-describedby="comparison-help"
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          touch.current = event.pointerType !== 'mouse' || matchMedia('(pointer:coarse), (max-aspect-ratio:1/1)').matches;
          if (!touch.current) {
            pin(false);
            event.currentTarget.setPointerCapture(event.pointerId);
            hold(true);
          }
        }}
        onPointerUp={() => hold(false)}
        onLostPointerCapture={() => hold(false)}
        onPointerCancel={() => hold(false)}
        onBlur={() => hold(false)}
        onContextMenu={event => event.preventDefault()}
        onKeyDown={event => {
          if (event.key === 'Escape') { pin(false); hold(false); }
          if (event.key !== ' ' && event.key !== 'Enter') return;
          event.preventDefault();
          if (!event.repeat) hold(true);
        }}
        onKeyUp={event => {
          if (event.key !== ' ' && event.key !== 'Enter') return;
          event.preventDefault();
          hold(false);
        }}
        onClick={event => {
          if (touch.current || event.detail === 0) pin(v => !v);
          touch.current = false;
        }}>
        <picture>
          <source media="(max-aspect-ratio: 1/1)" srcSet="/studio/dune-portrait-patch.webp" />
          <img className="dune-patch" src="/studio/dune-wide-patch.webp" width="296" height="98"
            alt="" draggable={false} onError={() => fail(true)} />
        </picture>
        <span className="compare-invite">
          <StudioIcon name="eye" size={32} />
          <span className="mouse-inspect">{held ? 'Release for original' : 'Hold to compare'}</span>
          <span className="tap-inspect">{result ? 'See original' : 'See result'}</span>
        </span>
      </button>}
      <span id="comparison-help" className="sr-only">Hold Space or Enter to see the repaired dune. Release to see the SAMPLE mark. On a touchscreen, tap to switch views.</span>
    </div>
  </div>;
}
