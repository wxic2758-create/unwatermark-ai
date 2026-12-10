'use client';

import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

export function HeroBeforeAfter() {
  const [split, setSplit] = useState(52);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const updateFromClientX = (clientX: number) => {
    const el = frameRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(4, Math.min(96, Math.round(((clientX - rect.left) / rect.width) * 100)));
    setSplit(pct);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary) return;
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateFromClientX(e.clientX);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current || !e.isPrimary) return;
    updateFromClientX(e.clientX);
  };

  const onPointerUp = () => {
    dragging.current = false;
  };

  return (
    <div className="hero-showcase-card" data-hero-compare="">
      <div
        ref={frameRef}
        className="hero-compare-frame"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <img
          src="/images/hero-demo-after.webp"
          alt="Clean product photograph after watermark removal"
          width={840}
          height={560}
          className="hero-compare-img"
          draggable={false}
          decoding="async"
          fetchPriority="high"
        />
        <img
          src="/images/hero-demo-before.webp"
          alt="Original product photograph with diagonal sample watermark"
          width={840}
          height={560}
          className="hero-compare-img hero-compare-before"
          style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
          draggable={false}
          decoding="async"
          fetchPriority="high"
        />

        <span className="hero-compare-pill hero-compare-pill-left">Before</span>
        <span className="hero-compare-pill hero-compare-pill-right">After</span>

        <div
          className="hero-compare-line"
          style={{ left: `${split}%` }}
          aria-hidden="true"
        >
          <span className="hero-compare-knob">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
              <path d="M9 18l-6-6 6-6M15 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
        </div>

        <input
          type="range"
          min={4}
          max={96}
          value={split}
          onChange={(e) => setSplit(Number(e.target.value))}
          aria-label="Compare watermarked before and cleaned after preview"
          className="hero-compare-range"
          onPointerDown={(e) => e.stopPropagation()}
        />
      </div>

      <div className="hero-showcase-caption">
        <span className="hero-caption-dot" aria-hidden="true" />
        <span>Drag slider to compare · Preserves textures outside the removed mark</span>
      </div>
    </div>
  );
}
