'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {PhotoView} from './PhotoView';
import {decodePhoto,patchPhoto,paintFirst,type Box,acceptPhotos} from './photo';

type Phase='empty'|'loading'|'ready'|'invalid'|'running'|'success';
export default function Editor(){
  const [phase,setPhase]=useState<Phase>('empty'),[message,say]=useState('No photo loaded.');
  const [image,setImage]=useState<HTMLImageElement|null>(null),[box,setBox]=useState<Box|null>(null);
  const [result,setResult]=useState<HTMLCanvasElement|null>(null),[compare,setCompare]=useState(100);
  const [history,setHistory]=useState<(Box|null)[]>([]),[example,setExample]=useState(false),[saved,setSaved]=useState(false);
  const generation=useRef(0);
  const load=useCallback(async(file?:File,demo=false)=>{
    const id=++generation.current;
    setImage(null);setResult(null);setBox(null);setHistory([]);setExample(demo);
    if(!file&&!demo){setPhase('empty');say('No photo loaded.');return;}
    setPhase('loading');say('Opening photo…');
    try{
      let blob:Blob|undefined=file;
      if(demo){const r=await fetch('/images/coffee-example.jpg');if(!r.ok)throw Error();blob=await r.blob();}
      const img=await decodePhoto(blob!);if(id!==generation.current)return;
      setImage(img);setPhase('ready');say(demo?'Select the small diamond in the upper left.':'Click a mark or drag a rectangle around it.');
    }catch{if(id===generation.current){setPhase('invalid');say('Could not read this photo. Try a JPEG, PNG or WebP.');}}
  },[]);
  useEffect(()=>{const paste=(event:ClipboardEvent)=>{const f=event.clipboardData?.files[0];if(f){event.preventDefault();void load(f);}};window.addEventListener('paste',paste);return()=>window.removeEventListener('paste',paste);},[load]);
  function select(next:Box|null,undo=false){if(phase==='running')return;setHistory(prev=>undo?prev.slice(0,-1):[...prev.slice(-49),box]);setBox(next);setResult(null);setPhase('ready');say(next?'Selection ready to repair.':'Selection cleared.');}
  async function repair(){if(!image||!box||phase==='running')return;const id=generation.current;setPhase('running');say('Repairing selected pixels…');await paintFirst();if(id!==generation.current)return;
    try{setResult(patchPhoto(image,box));setCompare(100);setPhase('success');say('Repair ready.');}
    catch{setPhase('ready');say('Cannot repair this area. Select a smaller rectangle with pixels around it.');}}
  function save(){if(!result)return;const id=generation.current;result.toBlob(blob=>{if(id!==generation.current)return;if(!blob){say('Could not create the PNG. Please retry.');return;}const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='repaired-photo.png';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);setSaved(true);say('PNG download started.');},'image/png');}
  return <section id="tool" className="workspace" data-capability="repair-photo" data-operation="repair-photo" data-tool="repair-photo" data-state={phase} onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void load(e.dataTransfer.files[0]);}}>
    <label>Open a photo<input data-tool-input="photo" name="photo" type="file" accept={acceptPhotos} onChange={e=>{const f=e.target.files?.[0];if(f)void load(f);}}/></label>
    {!image&&<><p>Choose, drop or paste a JPEG, PNG or WebP to repair and save a PNG.</p><button className="quiet" onClick={()=>void load(undefined,true)}>Try an example</button></>}
    {example&&<p className="credit">Example: <a href="https://commons.wikimedia.org/wiki/File:Coffee_cup.jpg">Coffee cup by Egien</a> · <a href="https://creativecommons.org/licenses/by/2.5/">CC BY 2.5</a>. Resized with a practice mark added.</p>}
    {image&&<><PhotoView image={image} box={box} result={result} compare={compare} onCompare={setCompare} onSelect={select} locked={phase==='running'}/>
      <div className="actions">{!result&&<button disabled={!box||phase==='running'} onClick={repair}>{phase==='running'?'Repairing…':'Repair selection'}</button>}{result&&<button onClick={save}>Save PNG</button>}{history.length>0&&<button className="quiet" disabled={phase==='running'} onClick={()=>select(history[history.length-1],true)}>Undo selection</button>}</div></>}
    <p role="status">{message}</p>{saved&&<p>More photos with the same mark? <a href="#batch-workspace">Review a batch</a> or compare <a href="/pricing/">batch plan limits</a>.</p>}
  </section>;
}
