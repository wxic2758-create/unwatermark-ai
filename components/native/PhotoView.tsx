'use client';
import {useEffect,useRef,useState,type PointerEvent} from 'react';
import {clamp,type Box} from './photo';
type Props={image:HTMLImageElement;box:Box|null;result:HTMLCanvasElement|null;compare:number;onCompare:(v:number)=>void;onSelect:(v:Box)=>void;locked?:boolean;batch?:boolean};
export function PhotoView({image,box,result,compare,onCompare,onSelect,locked,batch}:Props){
  const ref=useRef<HTMLCanvasElement>(null),start=useRef<{x:number;y:number}|null>(null);
  const [draft,setDraft]=useState<Box|null>(null),W=image.naturalWidth,H=image.naturalHeight;
  const shown=draft??box;
  useEffect(()=>{const c=ref.current;if(!c)return;const g=c.getContext('2d');if(!g)return;
    g.clearRect(0,0,W,H);g.drawImage(image,0,0);
    if(result&&!draft){g.save();g.beginPath();g.rect(0,0,W*compare/100,H);g.clip();g.clearRect(0,0,W,H);g.drawImage(result,0,0);g.restore();}
    else if(shown){g.strokeStyle='#ffce33';g.lineWidth=Math.max(1,W/500);g.strokeRect(shown.x,shown.y,shown.w,shown.h);}
  },[image,shown,result,compare,draft,W,H]);
  function point(e:PointerEvent<HTMLCanvasElement>){const r=e.currentTarget.getBoundingClientRect();return {x:clamp(Math.floor((e.clientX-r.left)*W/r.width),0,W-1),y:clamp(Math.floor((e.clientY-r.top)*H/r.height),0,H-1)};}
  function area(a:{x:number;y:number},b:{x:number;y:number}):Box{
    if(a.x!==b.x||a.y!==b.y)return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x)+1,h:Math.abs(a.y-b.y)+1};
    const side=Math.max(1,Math.round(Math.min(W,H)/10)),w=box?.w??side,h=box?.h??side;
    return {w,h,x:clamp(a.x-Math.floor(w/2),0,W-w),y:clamp(a.y-Math.floor(h/2),0,H-h)};
  }
  return <><p>Photo: {W} × {H} px · {shown?`Selection: ${shown.w} × ${shown.h} px`:'No selection yet'}</p>
    <canvas ref={ref} width={W} height={H} data-selection-canvas={batch?undefined:''} data-batch-selection={batch?'':undefined} tabIndex={0} aria-label="Photo selection" style={{touchAction:'none'}}
      onPointerDown={e=>{if(locked||!e.isPrimary)return;e.currentTarget.focus();e.currentTarget.setPointerCapture(e.pointerId);start.current=point(e);}}
      onPointerMove={e=>{if(start.current&&e.isPrimary)setDraft(area(start.current,point(e)));}}
      onPointerUp={e=>{if(!start.current||!e.isPrimary)return;const next=area(start.current,point(e));start.current=null;setDraft(null);if(!locked)onSelect(next);}}
      onPointerCancel={()=>{start.current=null;setDraft(null);}}
      onKeyDown={e=>{if(locked||!e.key.startsWith('Arrow'))return;e.preventDefault();const b=box??area({x:Math.floor(W/2),y:Math.floor(H/2)},{x:Math.floor(W/2),y:Math.floor(H/2)}),dx=+(e.key==='ArrowRight')-+(e.key==='ArrowLeft'),dy=+(e.key==='ArrowDown')-+(e.key==='ArrowUp');onSelect(e.shiftKey?{...b,w:clamp(b.w+dx,1,W-b.x),h:clamp(b.h+dy,1,H-b.y)}:{...b,x:clamp(b.x+dx,0,W-b.w),y:clamp(b.y+dy,0,H-b.h)});}}/>
    {result?<label>Compare original and repair<input data-compare="" type="range" min="0" max="100" value={compare} aria-valuetext={`${compare}% repaired view`} onChange={e=>onCompare(+e.target.value)}/></label>:<p>Tap to place or drag to size. Arrow keys move; Shift + arrows resize.</p>}</>;
}
