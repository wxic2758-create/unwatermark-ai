'use client';
import { useState, useEffect, type CSSProperties } from 'react';
import examples from './studio-examples.json';
import { StudioIcon } from './StudioIcon';

const { width, height, x, y, w, h } = examples.coast;

export function HeroBeforeAfter() {
  const [chosen, setValue] = useState<number>();
  const [start, setStart] = useState(48);
  const value = chosen ?? start;
  useEffect(() => {
    // Keep the handle clear of the final letter on both sides of the tablet breakpoint.
    const place = () => setStart(window.innerWidth <= 480 ? 64 :
      window.innerWidth <= 740 ? 73 : window.innerWidth <= 900 ? 55 : 48);
    place();
    window.addEventListener('resize',place);
    return () => window.removeEventListener('resize',place);
  }, []);
  // Same image plane on both sides. Only the rectangle actually returned by Manual is overlaid.
  return (
    <div className="coast-compare" data-hero-compare="" style={{ '--position': value + '%', '--progress': value / 100 } as CSSProperties}>
      <div className="coast-view">
        <div className="coast-plane">
          <img src="/studio/coast.webp" width={width} height={height} className="coast-image"
            alt="A traveler above a sunlit bay, with a sample watermark on the water"
            fetchPriority="high" draggable={false} />
        </div>
        <div className="coast-after" aria-hidden="true">
          <div className="coast-plane">
            <img src="/studio/coast-patch.webp" alt="" width={w} height={h} draggable={false}
              style={{ left: x / width * 100 + '%', top: y / height * 100 + '%',
                width: w / width * 100 + '%', height: h / height * 100 + '%' }} />
          </div>
        </div>
      </div>
      <div className="coast-controls">
        <input className="hero-compare-range" type="range" min="0" max="100" value={value}
          aria-label="Compare the sample before and after manual repair"
          aria-valuetext={value === 0 ? 'Repaired' : value === 100 ? 'Original' : value + '% of comparison area before repair'}
          onChange={(e) => setValue(Number(e.currentTarget.value))} />
        <span className="coast-divider" aria-hidden="true">
          <span><StudioIcon name="chevrons-left-right" size={24}/></span>
        </span>
        <div className="coast-labels">
          <button type="button" onClick={() => setValue(value === 100 ? 50 : 100)}
            aria-pressed={value === 100}>Before</button>
          <button type="button" onClick={() => setValue(value === 0 ? 50 : 0)}
            aria-pressed={value === 0}>After</button>
        </div>
      </div>
    </div>
  );
}
