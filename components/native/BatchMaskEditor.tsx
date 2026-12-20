'use client';

import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { Mark, Strokes } from './markRepair';
import { expandMask } from './selection';
import { StudioIcon } from './StudioIcon';

export type EditedMask = { area: Strokes; mark?: Mark };

type Props = {
  image: HTMLImageElement;
  initial: EditedMask;
  onClose: (changes?: EditedMask) => void;
};

// Crop-only editor. Its binary mask never touches the photo or the saved result.
export function BatchMaskEditor({ image, initial, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { box } = initial.area;
  const { w,h } = box;
  const [mask,setMask] = useState<Uint8Array>(() => initial.area.mask.slice());
  const [undo,history] = useState<Uint8Array[]>([]);
  const [erase,setErase] = useState(false);
  const [size,resize] = useState(Math.max(2,Math.min(16,Math.round(h/10))));
  const last = useRef<{x:number;y:number} | null>(null);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(image,-box.x,-box.y);
    ctx.fillStyle = 'rgba(21,239,174,.58)';
    for (let y=0; y<h; y++) {
      let start=-1;
      for (let x=0; x<=w; x++) {
        if (x<w && mask[y*w+x]) {
          if (start<0) start=x;
        } else if (start>=0) {
          ctx.fillRect(start,y,x-start,1);
          start=-1;
        }
      }
    }
  }, [mask,box,image,w,h]);

  function saveStep() {
    history(previous => [...previous.slice(-11),mask]);
  }
  function draw(e: PointerEvent<HTMLCanvasElement>) {
    if (!e.isPrimary || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX-rect.left)*w/rect.width, y = (e.clientY-rect.top)*h/rect.height;
    const previous = last.current ?? {x,y};
    const steps = Math.max(1,Math.ceil(Math.hypot(x-previous.x,y-previous.y)));
    const radius = size/2;
    setMask(before => {
      const next=before.slice();
      for (let n=1; n<=steps; n++) {
        const cx=previous.x+(x-previous.x)*n/steps, cy=previous.y+(y-previous.y)*n/steps;
        for (let row=Math.max(0,Math.floor(cy-radius)); row<Math.min(h,cy+radius); row++) {
          for (let col=Math.max(0,Math.floor(cx-radius)); col<Math.min(w,cx+radius); col++) {
            if ((col+.5-cx)**2+(row+.5-cy)**2 <= radius*radius) next[row*w+col]=erase?0:1;
          }
        }
      }
      return next;
    });
    last.current = {x,y};
  }

  return (
    <dialog className="batch-mask" ref={dialog} aria-labelledby="mask-title" onCancel={() => onClose()}>
      <h2 id="mask-title">Refine this photo</h2>
      <p>Paint over missed strokes or erase extra green. Only the green area will change.</p>
      <canvas data-clarity-mask="true" width={w} height={h} style={{ maxWidth:48*w/h+'svh', marginInline:'auto' }} ref={canvas} aria-label="Watermark mask"
        onPointerDown={e => {
          if (!e.isPrimary || e.button!==0) return;
          last.current = null;
          e.currentTarget.setPointerCapture(e.pointerId);
          saveStep();
          draw(e);
        }}
        onPointerMove={draw} onLostPointerCapture={() => { last.current=null; }}/>
      <div>
        <button type="button" aria-pressed={!erase} onClick={() => setErase(false)}><StudioIcon name="brush" size={16}/>Paint</button>
        <button type="button" aria-pressed={erase} onClick={() => setErase(true)}><StudioIcon name="eraser" size={16}/>Erase</button>
        <button type="button" onClick={() => {saveStep();setMask(expandMask(mask,w,h,2));}}>Expand 2 px</button>
        <button type="button" disabled={!undo.length} onClick={() => {
          setMask(undo[undo.length-1]);history(undo.slice(0,-1));
        }}>Undo</button>
      </div>
      <label>Brush · {size} px<input type="range" min="2" max={Math.max(10,Math.min(60,h))} value={size}
        onChange={e => resize(Number(e.target.value))}/></label>
      <div>
        <button type="button" onClick={() => onClose()}>Cancel</button>
        <button type="button" className="save-mask" disabled={!mask.includes(1)}
          onClick={() => onClose({area:{box,mask},mark:initial.mark})}>Use mask</button>
      </div>
    </dialog>
  );
}
