'use client';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { inspectBox, middle, pixelSize, type Focus, type Photo, type Point } from './selection';
import { StudioIcon } from './StudioIcon';

function Detail({ photo, region, label, canvas }: {
  photo: Photo; region: Focus; label: string; canvas: RefObject<HTMLCanvasElement | null>;
}) {
  const ref = canvas;
  useEffect(() => {
    const g = ref.current?.getContext('2d');
    if (!g) return;
    const { w, h } = pixelSize(photo);
    g.clearRect(0, 0, 600, 600);
    g.imageSmoothingEnabled = region.w * w > 300;
    g.drawImage(photo, region.x * w, region.y * h, region.w * w, region.h * h, 0, 0, 600, 600);
  }, [photo, region]);
  return <figure><canvas width={600} height={600} ref={ref} aria-label={label + ' detail'} /><figcaption>{label}</figcaption></figure>;
}

export function DetailCheck({ original, result, focus, before, after }: {
  original: HTMLImageElement; result: HTMLCanvasElement; focus?: Focus;
  before: RefObject<HTMLCanvasElement | null>; after: RefObject<HTMLCanvasElement | null>;
}) {
  const { w, h } = pixelSize(original);
  const map = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = map.current;
    if (!canvas) return;
    const scale = Math.min(1, 640 / Math.max(w, h));
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    canvas.getContext('2d')?.drawImage(original, 0, 0, canvas.width, canvas.height);
  }, [w, h, original]);
  const start = focus ? Math.min(12, Math.max(1, Math.min(w,h) / Math.max(focus.w*w, focus.h*h) / 1.6)) : 3;
  const [magnification, setMagnification] = useState(Math.round(start * 10) / 10);
  const [point, setPoint] = useState<Point>(focus ?? middle);
  const area = inspectBox(w, h, point, magnification);
  const move = (node: HTMLElement, x: number, y: number) => {
    const r = node.getBoundingClientRect();
    setPoint({ x: Math.max(0, Math.min(1, (x - r.left) / r.width)), y: Math.max(0, Math.min(1, (y - r.top) / r.height)) });
  };
  return (
    <div className="finish-grid inspect-grid">
      <div className="detail-pair">
        <Detail photo={original} region={area} label="Before" canvas={before}/>
        <Detail photo={result} region={area} label="After" canvas={after}/>
      </div>
      <div className="finish-controls">
        <h3>Check the edges</h3>
        <p>Tap a spot or move the box to compare the same area. Watch for a broken line or a patch of repeated texture.</p>
        <button className="inspect-map" aria-label="Choose an area to inspect. Use arrow keys to move the box."
          type="button" style={{ width: 'min(100%, ' + (178 * w / h) + 'px)' }}
          onPointerDown={e => {
            e.currentTarget.setPointerCapture(e.pointerId);
            move(e.currentTarget, e.clientX, e.clientY);
          }}
          onPointerMove={e => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e.currentTarget, e.clientX, e.clientY);
          }}
          onClick={e => { if (e.detail === 0) setPoint(focus ?? middle); }}
          onKeyDown={e => {
            const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
            const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
            if (!dx && !dy) return;
            e.preventDefault();
            setPoint({ x: Math.min(1-area.w/2,Math.max(area.w/2,area.x+area.w*(.5+dx*.2))),
              y: Math.min(1-area.h/2,Math.max(area.h/2,area.y+area.h*(.5+dy*.2))) });
          }}>
          <canvas ref={map} aria-hidden="true" />
          <span style={{left:area.x*100+'%',top:area.y*100+'%',width:area.w*100+'%',height:area.h*100+'%'}} />
        </button>
        <label className="inspect-zoom">
          <StudioIcon name="zoom-out" size={18} />
          <input aria-label="Detail zoom" type="range" min={1} max={16} step={0.1} value={magnification}
            onChange={e=>setMagnification(+e.target.value)} />
          <StudioIcon name="zoom-in" size={18} />
        </label>
        <div className="inspection-foot">
          <span>{Math.round(area.w*result.width)} × {Math.round(area.h*result.height)} px</span>
          <button className="text-action" type="button" onClick={()=>{setPoint(focus ?? middle);setMagnification(Math.round(start*10)/10);}}>
            <StudioIcon name="rotate-ccw" size={15}/>{focus ? 'Last repair' : 'Center'}
          </button>
        </div>
      </div>
    </div>
  );
}
