'use client';
import { useLayoutEffect, useRef, useState } from 'react';
import { DetailCheck } from './DetailCheck';
import { StudioIcon } from './StudioIcon';
import { demoLink, type Demo, type Focus } from './selection';

type Tab = 'detail' | 'share';
type Props = {
  photo: HTMLImageElement;
  result: HTMLCanvasElement;
  focus?: Focus;
  aiEdited: boolean;
  attributed: boolean;
  demo: Demo;
  tab: Tab;
  onTab: (value: Tab | null) => void;
  onRetry?: () => void;
};

// Only the two visible crops are rendered. Do not include the source file,
// metadata, canvas outside the inspected area, filename or any invite token.
async function comparison(before: HTMLCanvasElement, after: HTMLCanvasElement, credit: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 1272;
  canvas.height = credit ? 752 : 712;
  const g = canvas.getContext('2d');
  if (!g) throw Error('Cannot draw comparison');
  g.fillStyle = '#141414';
  g.fillRect(0,0,canvas.width,canvas.height);
  g.font = '600 28px "DM Sans", sans-serif';
  for (const [i,side] of [before,after].entries()) {
    const x = 24 + i*624;
    g.fillStyle = '#e7e9e4';
    g.fillRect(x,24,600,600);
    g.drawImage(side,x,24);
    g.fillStyle = i ? '#f8f7f4' : '#c8c8c6';
    g.fillText(i ? 'After' : 'Before',x,679);
  }
  if (credit) {
    g.font = '500 19px "DM Sans", sans-serif';
    g.fillStyle = '#faf9f5';
    g.fillText(credit,24,724,1224);
  }
  const png = await new Promise<Blob>((resolve,reject) => canvas.toBlob(
    data=>data?.type==='image/png' ? resolve(data) : reject(Error('Cannot encode PNG')), 'image/png'));
  return new File([png], 'watermark-comparison.png', {type:'image/png'});
}

export default function RepairReview({photo,result,focus,aiEdited,attributed,demo,tab,onTab,onRetry}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const before = useRef<HTMLCanvasElement>(null);
  const after = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [fallback, setFallback] = useState('');
  const share = tab==='share';
  const local = location.hostname==='127.0.0.1'||location.hostname==='localhost'||location.protocol==='file:';
  const [chosenDemo, setDemo] = useState(demo);
  const credit = [attributed && 'Coffee cup by Egien · CC BY 2.5 · modified · commons.wikimedia.org/wiki/File:Coffee_cup.jpg',
    aiEdited && 'AI-edited'].filter(Boolean).join('  /  ');

  useLayoutEffect(()=>{
    const el = dialog.current!;
    el.showModal();
    return ()=>{ if (el.open) el.close(); };
  },[]);
  useLayoutEffect(()=>{
    const el = dialog.current;
    if (!el) return;
    el.querySelector<HTMLElement>('.finish-heading button')?.focus({ preventScroll: true });
    el.scrollTop = 0;
    setStatus('');
    setFallback('');
  },[tab]);

  async function invite() {
    if (local) {
      // Never copy a file system path or give someone a loopback URL.
      window.open(location.protocol==='file:' ? '#try='+chosenDemo : demoLink(location.origin,chosenDemo),'_blank','noopener,noreferrer');
      return;
    }
    const link = demoLink(location.origin,chosenDemo);
    try {
      await navigator.clipboard.writeText(link);
      setStatus('Sample link copied. It contains no personal photo.');
    } catch {
      setFallback(link);
      setStatus('Select and copy the sample link.');
    }
  }

  async function send(toDevice: boolean) {
    if (busy || !before.current || !after.current) return;
    setBusy(true);
    setStatus('');
    try {
      const file = await comparison(before.current, after.current, credit);
      if (!dialog.current?.open) return;
      if (toDevice) {
        if (!navigator.canShare?.({files:[file]})) {
          setStatus('This browser cannot share PNGs. Save the comparison instead.');
          return;
        }
        await navigator.share({files:[file]});
        setStatus('Comparison handed to the share sheet.');
      } else {
        const url=URL.createObjectURL(file);
        const a=document.createElement('a');
        a.href=url;
        a.download=file.name;
        document.body.append(a);
        a.click();
        a.remove();
        window.setTimeout(()=>URL.revokeObjectURL(url),60_000);
        setStatus('Comparison download started. Your full photo is unchanged.');
      }
    } catch(error) {
      if ((error as Error).name!=='AbortError') setStatus('Could not share this comparison. Try a PNG download.');
    } finally {setBusy(false);}
  }
  return (
    <dialog ref={dialog} className="finish-room" data-review={tab} aria-labelledby="review-title"
      onCancel={e=>{e.preventDefault(); onTab(null);}}
      onClick={e=>{if(e.target===e.currentTarget) {
        const r=e.currentTarget.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom) onTab(null);
      }}}>
      <div className="finish-heading">
        <h2 id="review-title">{share?'Share a before & after':'Check the watermark area'}</h2>
        <button type="button" aria-label="Back to editor" onClick={()=>onTab(null)}><StudioIcon name="x"/></button>
      </div>
      <DetailCheck original={photo} result={result} focus={focus} before={before} after={after}/>
      {share ? <div className="share-proof">
        <div>
          <div className="share-title">
            <h3>Your two crops</h3>
            <button type="button" className="text-action" onClick={()=>onTab('detail')}>Adjust area</button>
          </div>
          <p>The PNG includes only these two views. Check both for private details before sharing.</p>
          <div className="review-actions">
            <button type="button" className="finish-primary" disabled={busy} onClick={()=>void send(false)}>
              <StudioIcon name="download" size={16}/>Save comparison
            </button>
            {typeof navigator.share==='function' && typeof navigator.canShare==='function' &&
              <button type="button" className="finish-secondary" disabled={busy} onClick={()=>void send(true)}>
                <StudioIcon name="share-2" size={16}/>Share PNG
              </button>}
          </div>
          {credit && <p>{credit}</p>}
        </div>
        <div>
          <h3>Share a practice photo</h3>
          <p>{local ? 'Preview a public example on this device. Your photo stays private.' :
            'Copy a link to a public example. It includes no personal photos or details.'}</p>
          <div className="review-actions">
            <select aria-label="Example for a friend" value={chosenDemo} onChange={e=>{
              setDemo(e.target.value as Demo); setStatus('');setFallback('');
            }}>
              <option value="portrait">Portrait</option><option value="product">Product</option>
              <option value="travel">Travel</option><option value="social">Social</option>
              {demo === 'text' && <option value="text">Text</option>}
              {demo === 'date' && <option value="date">Date</option>}
              {demo === 'logo' && <option value="logo">Logo</option>}
            </select>
            <button type="button" className="finish-secondary" onClick={()=>void invite()}>
              <StudioIcon name="link-2" size={16}/>{local?'Preview example':'Copy sample link'}
            </button>
          </div>
          {fallback && <input aria-label="Sample link" value={fallback} readOnly onFocus={e=>e.target.select()}/>}
        </div>
        <span className="review-status" role="status">{status}</span>
      </div> : <div className="review-bottom">
        <p><StudioIcon name="lock" size={15}/>Compare locally · No credits</p>
        <div className="review-actions">
          {onRetry && <button type="button" className="finish-secondary" onClick={onRetry}>
            <StudioIcon name="rotate-ccw" size={15}/>Retry wider
          </button>}
          <button type="button" className="finish-primary" onClick={()=>onTab('share')}>
            <StudioIcon name="share-2" size={15}/>Share result
          </button>
        </div>
      </div>}
    </dialog>
  );
}
