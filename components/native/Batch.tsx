'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { captureAnalytics } from '../../lib/analytics';
import { BatchCanvas } from './BatchCanvas';
import { usePhotoDrop } from './usePhotoDrop';
import { StudioIcon } from './StudioIcon';
import {
  acceptPhotos, decodePhoto, decodePhotoWithFormat, DEFAULT_QUALITY, exportCanvasBlob,
  inpaintBoxAsync, mapBox, paintFirst, readPhotoFormat,
  sourceSize, type Box, type ExportFormat, type PhotoSource,
} from './photo';
import type { BatchRepair } from './batchZip';
import { BatchMaskEditor, type EditedMask } from './BatchMaskEditor';
import { detectOnPhoto, repairStrokes, type Mark } from './markRepair';

type Method = 'strokes' | 'classic';

type Shot = {
  id: number;
  file: File;
  thumbnail: string;
  past: (Box | null)[];
  future: (Box | null)[];
  format: ExportFormat;
  naturalWidth: number;
  naturalHeight: number;
  box: Box | null;
  // Comparison and approval belong to a specific result. A promoted photo
  // can approve a new batch without acquiring a split view of its own.
  repair: (BatchRepair & { thumbnail: string; sample: boolean; confirmed: boolean }) | null;
  error?: string;
  review?: string;
  method?: Method;
  mark?: Mark;
  custom?: EditedMask;
};

function thumbnail(image: PhotoSource) {
  const { w: width, h: height } = sourceSize(image);
  const canvas = document.createElement('canvas');
  canvas.width = 100;
  canvas.height = 80;
  const scale = Math.max(100 / width, 80 / height);
  const w = width * scale;
  const h = height * scale;
  canvas.getContext('2d')?.drawImage(image, (100 - w) / 2, (80 - h) / 2, w, h);
  return canvas.toDataURL('image/jpeg', .78);
}

export default function Batch({ title, initialFiles, onImport, children, picker }: {
  title: string; initialFiles?: File[]; onImport?: () => void;
  children?: React.ReactNode; picker?: { title: string; body: string };
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [index, at] = useState(0);
  const [running, setRunning] = useState(-1);
  const [notice, setNotice] = useState('');
  const [progressLabel, setProgressLabel] = useState('');
  const serial = useRef(0);
  const job = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState<Set<number> | null>(null);
  const managing = selection !== null;
  const [discard, setDiscard] = useState<'batch' | 'photo' | 'selected'>('batch');
  const [guard, setGuard] = useState(false);
  useEffect(() => {
    if (!guard) return;
    // The next step occupies the same spot. Don't treat a double tap on Preview
    // as consent to run the entire queue (or to start a download).
    const timer = window.setTimeout(() => setGuard(false), 400);
    return () => clearTimeout(timer);
  }, [guard]);
  const noticeTimer = useRef<number | undefined>(undefined);
  function hint(value: string) {
    clearTimeout(noticeTimer.current);
    setNotice(value);
    if (value) noticeTimer.current = window.setTimeout(() => setNotice(''), 2400);
  }
  const [busy, setBusy] = useState(false);
  const [source, setSource] = useState<HTMLImageElement | null>(null);
  const [preview, show] = useState<PhotoSource | null>(null);
  const [editing, setEditing] = useState<EditedMask | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const queue = useRef<HTMLOListElement>(null);
  const [msg, say] = useState('');
  const revision = useRef(0);
  const current = shots[index];
  const locked = busy && running < 0;
  const chosen = shots.filter(s => selection?.has(s.id));
  const targets = discard === 'batch' ? shots : discard === 'photo' ? [current] : chosen;
  const lost = targets.filter(s => s?.repair).length;
  const repairs = shots.flatMap((p) => p.repair ? [p.repair] : []);
  const ready = repairs.length;
  const pending = shots.length - ready;
  const failed = shots.filter(s => s.error).length;
  const review = shots.filter(s => s.review).length;
  const remaining = pending - review;
  const template = shots[0]?.repair ? shots[0] : undefined;
  const approved = !!template?.repair?.confirmed;
  const method = current?.method ?? template?.method ?? 'strokes';
  const box = useMemo(() => current?.box ?? (current && !current.past.length && template?.box
    ? mapBox(template.box, template, current) : null), [current, template]);
  const downloadLockUntil = useRef(0);
  useEffect(() => { downloadLockUntil.current = 0; }, [shots]);
  useEffect(() => () => { revision.current++; job.current?.abort(); clearTimeout(noticeTimer.current); }, []);
  useEffect(() => () => {
    // Release the full-size backing store when advancing on memory-limited devices.
    if (preview instanceof HTMLCanvasElement) preview.width = 0;
  }, [preview]);

  const confirmDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const list = queue.current;
    const item = list?.children[running >= 0 ? running : index] as HTMLElement | undefined;
    if (!list || !item) return;
    const outer = list.getBoundingClientRect(), inner = item.getBoundingClientRect();
    list.scrollBy({
      left: Math.min(0, inner.left - outer.left) + Math.max(0, inner.right - outer.right),
      top: Math.min(0, inner.top - outer.top) + Math.max(0, inner.bottom - outer.bottom),
    });
  }, [index, current?.file, running]);

  // A changed queue invalidates even non-cancellable decodes and encodes.
  // Already committed blobs and boxes stay in the last rendered snapshot.
  const pause = useCallback(() => {
    revision.current++;
    job.current?.abort();
    job.current = null;
    setGuard(false);
    setRunning(-1);
    setProgress(null);
    setBusy(false);
  }, []);

  const load = useCallback(async (files: File[]) => {
    pause();
    setSelection(null);
    const report = captureAnalytics();
    const id = ++revision.current;
    setBusy(true);

    say('Opening photos…');
    try {
      const next: Shot[] = [];
      // Read oriented dimensions one file at a time. Keep only the active photo decoded.
      for (const [i, file] of files.entries()) {
        say(`Opening photo ${i + 1} of ${files.length}…`);
        const decoded = await decodePhotoWithFormat(file).catch(() => null);
        if (id !== revision.current) return;
        if (!decoded) continue;
        const { image, format } = decoded;
        const { naturalWidth, naturalHeight } = image;
        const shot: Shot = { id: ++serial.current, file, format, naturalWidth, naturalHeight, thumbnail: thumbnail(image),
          box: null, repair: null, past: [], future: [] };
        if (!current && !next.length) setSource(image);
        else image.removeAttribute('src');
        next.push(shot);
      }
      if (!next.length) {
        say('Could not read these photos. Choose JPEG, PNG or WebP photos.');
        return;
      }
      setShots([...shots, ...next]);
      if (!current) window.scrollTo({ top: 0, behavior: 'instant' });
      for (const { format } of next) {
        report('image_selected', { workspace: 'batch', source: 'picker', mode: 'local', format });
      }
      const skipped = files.length - next.length;
      say(skipped ? `Skipped ${skipped} unreadable file${skipped === 1 ? '' : 's'}.` :
        current ? 'Photos added. Your edits are unchanged.' : 'Tap the watermark or draw a box around it.');
    } catch {
      if (id === revision.current) {
        say('Could not read the batch. Choose JPEG, PNG or WebP photos.');
      }
    } finally {
      if (id === revision.current) setBusy(false);
    }
  }, [current, shots, pause]);
  useEffect(() => {
    if (!initialFiles?.length) return;
    void load(initialFiles);
    onImport?.(); // Drop the handoff so removing photos also releases the Files.
  }, [initialFiles, load, onImport]);
  const drag = usePhotoDrop(!current, locked, load);
  useEffect(() => {
    if (locked) return;
    function paste(event: ClipboardEvent) {
      if (event.defaultPrevented || document.querySelector('dialog[open]') ||
        (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable]'))) return;
      const files = Array.from(event.clipboardData?.files ?? []).filter(f => f.type.startsWith('image/'));
      if (!files.length) return;
      event.preventDefault();
      void load(files);
    }
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [locked, load]);

  function manage(enabled: boolean) {
    if (job.current) pause();
    setSelection(enabled ? new Set() : null);
    hint('');
    say(enabled ? 'Select photos to remove. Your originals stay on this device.' :
      current.review ?? current.error ?? (current.repair ? 'Drag the divider to check the repair.' : 'Tap the watermark or draw a box.'));
  }

  function select(box: Box | null, history?: 'undo' | 'redo') {
    if (busy || managing) return;
    const old = current.box;
    if (!history && !current.repair && old && box &&
      old.x === box.x && old.y === box.y && old.w === box.w && old.h === box.h) {
      hint('Drag the box to move it or a corner to resize.');
      return;
    }
    show(null);
    // A new selection can only start a one-photo repair. The previous
    // sample's confirmation debounce no longer applies.
    setGuard(false);
    hint('');
    const past = history === 'undo' ? current.past.slice(0, -1) : [...current.past, current.box].slice(-30);
    const future = history === 'redo' ? current.future.slice(0, -1) : history === 'undo' ? [...current.future, current.box] : [];
    setShots(shots.map((item, i) => i === index ? { ...item, box, repair: null, error: undefined, review: undefined,
      custom: box === old ? item.custom : undefined, mark: undefined, past, future } : item));
    say(box ? 'Drag the box to move it or a corner to resize.' : 'Tap the watermark to place a box.');
  }

  function refine() {
    if (!source || !box || busy) return;
    if (box.w * box.h > 1_000_000) {
      hint('Draw a smaller box to refine the mask.');
      return;
    }
    try {
      const initial = current.custom ?? detectOnPhoto(source,box,current.box ? undefined : template?.mark);
      setEditing(initial ?? { area:{ box, mask:new Uint8Array(box.w*box.h) } });
    } catch {
      hint('Could not read this area. Try a smaller box.');
    }
  }

  function updateMethod(method: Method, custom?: EditedMask) {
    setShots(shots.map((item,i) => i === index ? {
      ...item, method, custom, box:custom?.area.box ?? item.box, review:undefined, error:undefined,
    } : item));
    say(method === 'classic' ? 'Whole box fills every pixel in the rectangle.' : custom
      ? 'Custom mask saved for this photo.' : 'Match the strokes inside the box.');
  }

  async function openPhoto(list: Shot[], i: number) {
    if (busy) return;
    const id = ++revision.current;
    const shot = list[i];
    setBusy(true);
    at(i);
    hint('');
    setSource(null);
    show(null);
    say(`Opening photo ${i + 1}…`);
    try {
      const image = await decodePhoto(shot.file);
      if (id !== revision.current) return;
      setSource(image);
      if (shot.repair) {
        const saved = await decodePhoto(shot.repair.blob);
        if (id !== revision.current) return;
        show(saved);
        say(shot.repair.sample && list.some(s => !s.repair) ? 'Check the first photo. Repair again or confirm to continue.' :
          `Photo ${i + 1} is ready. Repair again to change just this photo.`);
      } else {
        say(shot.review ?? shot.error ?? (i !== 0 && !approved ? 'Confirm the first repair to process the batch.' : !shot.box && (!template || shot.past.length) ? 'Tap the watermark to place a box.' :
          'Adjust the box or keep the sample selection.'));
      }
    } catch {
      if (id === revision.current) {
        const error = 'Could not open this photo. Switch photos and retry.';
        // A temporary preview decode failure must not discard previously encoded bytes.
        if (!shot.repair) setShots(list.map((s, j) => j === i ? { ...s, error } : s));
        say(error);
      }
    } finally {
      if (id === revision.current) setBusy(false);
    }
  }

  function switchPhoto(i: number) {
    if (selection) {
      const next = new Set(selection);
      const id = shots[i].id;
      if (!next.delete(id)) next.add(id);
      setSelection(next);
    } else if (i === index) {
      hint(`Viewing photo ${i + 1} of ${shots.length}`);
    } else {
      void openPhoto(shots, i);
    }
  }

  function confirmFirst(item: Shot): Shot {
    return item.repair ? { ...item, repair:{ ...item.repair, confirmed:true } } : item;
  }

  // Each entry owns a full-size encoded result. Never re-encode a successful
  // repair when retrying a different file or downloading a partial archive.
  async function processPhotos(indices: number[], confirmSample = false) {
    // A later photo cannot start the batch, or reuse an invalidated first result.
    if (confirmSample && (index !== 0 || !template || !preview)) return;
    if (!confirmSample && index !== 0 && !approved) return;
    if (busy || job.current || guard || !indices.length) return;
    setGuard(true);
    const controller = new AbortController();
    job.current = controller;
    setBusy(true);
    hint('');
    const report = captureAnalytics();
    const id = ++revision.current;
    const next = [...shots];
    if (confirmSample) {
      next[0] = confirmFirst(next[0]);
      setShots([...next]);
    }
    try {
      for (const [step, i] of indices.entries()) {
        const item = next[i];
        const area = item.box ?? (template?.box ? mapBox(template.box, template, item) : null);
        const choice = item.method ?? template?.method ?? 'strokes';
        if (!area || item.repair) continue;
        const label = `Repairing photo ${i + 1} of ${shots.length}`;
        setRunning(i);
        setProgressLabel(label);
        setProgress(step / indices.length);
        say(label);
        await paintFirst();
        if (revision.current !== id) return;
        let image: HTMLImageElement | null = null;
        let repaired: HTMLCanvasElement | null = null;
        try {
          image = i === index && source ? source : await decodePhoto(item.file);
          if (revision.current !== id) return;
          const match = choice === 'strokes' && !item.box && !!template;
          // Never use a broad box as an implicit fallback. An uncertain photo
          // stays out of the archive and the next automatic pass until reviewed.
          const detected = choice === 'strokes' ? item.custom ??
            (match && !template?.mark ? null : detectOnPhoto(image, area, match ? template?.mark : undefined)) : null;
          if ((choice === 'strokes' && !detected) || (!item.box && item.past.length)) {
            const review = 'Check the mark. Adjust the box, paint a mask or choose Whole box.';
            next[i] = { ...item, box:area, method:choice, repair:null, error:undefined, review };
            setShots([...next]);
            setProgress((step+1)/indices.length);
            continue;
          }
          report('task_start', { workspace: 'batch', mode: 'local' });
          repaired = detected ? repairStrokes(image,detected.area) : await inpaintBoxAsync(image,area,{
            signal: controller.signal,
            onProgress: p => {
              if (revision.current === id) setProgress((step + .9 * p) / indices.length);
            },
          });
          if (revision.current !== id) return;
          const blob = await exportCanvasBlob(repaired, item.format, DEFAULT_QUALITY[item.format] / 100);
          const repair = { name: item.file.name, blob, format: await readPhotoFormat(blob),
            thumbnail: thumbnail(repaired), sample:i === 0, confirmed:false };
          if (revision.current !== id) return;
          if (i === index) {
            setSource(image);
            show(repaired);
            repaired = null; // The visible preview owns this canvas until the next edit.
          }
          next[i] = { ...item, box: detected?.area.box ?? area, method:choice, mark:detected?.mark,
            repair, error: undefined, review: undefined };
          report('task_complete', { workspace: 'batch', mode: 'local' });
        } catch {
          if (revision.current !== id) return;
          const error = 'Repair failed. Retry, adjust the box or use Whole box.';
          next[i] = { ...item, method:choice, repair:null, error, review:undefined };
          report('repair_failed', { workspace: 'batch', mode: 'local', reason: 'local' });
        } finally {
          if (repaired) repaired.width = 0;
          if (image && i !== index) image.removeAttribute('src');
        }
        setShots([...next]);
        setProgress((step + 1) / indices.length);
      }
      const count = next.filter(s => s.repair).length;
      const errors = next.filter(s => s.error).length;
      const checks = next.filter(s => s.review).length;
      if (checks) {
        setGuard(false);
        say(next[index]?.review ?? `${count} ready · ${checks} need review${errors ? ` · ${errors} failed` : ''}. ZIP includes ready photos only.`);
      } else if (errors) {
        setGuard(false);
        say(`${count} ready · ${errors} failed. Adjust or retry.`);
      } else if (count === next.length) {
        say(count === 1 ? 'Your photo is ready to download.' : `All ${count} photos ready to download.`);
        hint(`${count} of ${count} ready`);
      } else {
        say(index !== 0 ? 'This photo is ready. Return to the first photo to continue.' :
          next[index]?.method === 'classic' ? 'Whole box fills the same relative area on the remaining photos.' :
          !next[index]?.mark ? 'This mask applies here only. Check the other photos individually.' :
          'Check the first photo. Repair again or confirm to continue.');
      }
    } finally {
      if (revision.current === id) {
        job.current = null;
        setRunning(-1);
        setProgress(null);
        setBusy(false);
      }
    }
  }

  function remove(items: Shot[]) {
    const removeIds = new Set(items.map(s => s.id));
    const next = shots.filter(s => !removeIds.has(s.id)).map(s =>
      s === current && !s.box && box && template && removeIds.has(template.id) ? { ...s, box } : s);
    const before = shots.slice(0, index).filter(s => !removeIds.has(s.id)).length;
    pause();
    setSelection(null);
    setShots(next);
    hint('');
    if (!next.length) {
      show(null);
      setSource(null);
      at(0);
      say('');
    } else if (removeIds.has(current.id)) {
      void openPhoto(next, Math.min(before, next.length - 1));
    } else {
      // Keep the visible photo mounted, including zoom, divider and its undo stack.
      at(before);
      say(`Removed ${items.length} from this batch. Your other edits are unchanged.`);
    }
  }

  async function download() {
    if (!ready) {
      hint('Repair a photo before downloading.');
      return;
    }
    if (busy || (guard && !pending) || performance.now() < downloadLockUntil.current) return;
    downloadLockUntil.current = Infinity;
    const id = ++revision.current;
    setBusy(true);
    say('Preparing ZIP… 0%');
    try {
      await paintFirst();
      const { buildBatchZip } = await import('./batchZip');
      const zip = await buildBatchZip(repairs, percent => {
        if (id !== revision.current) throw Error('Batch changed');
        say(`Preparing ZIP… ${percent}%`);
      });
      if (id !== revision.current) return;
      const a = document.createElement('a');
      const url = URL.createObjectURL(zip);
      try {
        a.href = url;
        a.download = 'dewatermarknow-repaired.zip';
        document.body.append(a);
        a.click();
        // A touch retry after an error can also have click.detail === 2.
        // Only debounce successful downloads of this unchanged selection.
        downloadLockUntil.current = performance.now() + 500;
        say('ZIP download started.');
        hint(`Downloading ${ready} repaired photo${ready === 1 ? '' : 's'}`);
      } finally {
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch {
      downloadLockUntil.current = 0;
      if (id === revision.current) say('Could not create the ZIP. Try again or use a smaller batch.');
    } finally {
      if (id === revision.current) setBusy(false);
    }
  }

  function requestDiscard(action: typeof discard) {
    const items = action === 'photo' ? [current] : action === 'selected' ? chosen : shots;
    if (!items.length || busy) return;
    if (action !== 'photo' || current.repair) {
      setDiscard(action);
      confirmDialog.current?.showModal();
    } else remove(items);
  }

  const runRest = index === 0 && !!template && pending > 0;
  const returnToFirst = index !== 0 && (!approved || !!current?.repair);
  const action = returnToFirst ? 'Go to first photo' : runRest
    ? !remaining ? approved ? `Review next (${review})` : `Confirm & review (${review})` :
      `${failed === remaining && approved ? 'Retry' : 'Confirm & process'} ${remaining} photo${remaining === 1 ? '' : 's'}`
    : current?.error ? 'Retry repair' : index !== 0 ? 'Repair this photo' : 'Repair and preview';
  function startRepair() {
    if (returnToFirst) {
      void openPhoto(shots,0);
      return;
    }
    if (!box && !runRest) {
      hint('Tap the watermark or drag to draw a box.');
      return;
    }
    if (runRest && !remaining) {
      const next = shots.map((s,i) => i ? s : confirmFirst(s));
      setShots(next);
      void openPhoto(next,next.findIndex(s => s.review));
      return;
    }
    void processPhotos(runRest ? shots.flatMap((s, i) => s.repair || s.review ? [] : [i]) : [index], runRest);
  }
  return (
    <>
    <section id="batch-workspace" className="studio-shell batch-page is-workspace-active"
      data-tool="review-batch" data-operation="review-batch" data-capability="review-batch"
      data-state={busy ? 'running' : !current ? 'empty' : pending ? 'ready' : 'success'}
      data-drag-active={drag || undefined}>
      <input ref={inputRef} id="batch-photo-input" className="sr-only" type="file" tabIndex={-1}
        name="photos" data-tool-input="photos" multiple disabled={locked} accept={acceptPhotos}
        aria-label="Open batch photos" onChange={e => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) void load(files);
        }}/>
      <div className="studio-workspace" data-studio-workspace="active" data-step={!current ? 'empty' : preview ? 'result' : 'select'}
          tabIndex={-1} role="region" aria-label="Batch photo editor">
          {(current || !children) && <h1 className="sr-only">{title}</h1>}
          <div className="studio-topbar">
            <div className="studio-topbar-left">
              {current ? <button type="button" className="studio-ghost-btn" disabled={busy || managing} onClick={() => requestDiscard('batch')}>
                <StudioIcon name="arrow-left" size={19}/>New batch
              </button> : <a className="studio-ghost-btn" href="/"><StudioIcon name="arrow-left" size={19}/>Home</a>}
              <button type="button" className="studio-ghost-btn" disabled={locked} onClick={() => inputRef.current?.click()}>
                <StudioIcon name="image-plus" size={18}/>Add photos
              </button>
            </div>
            <div className="studio-topbar-center" aria-label="Photo details">
              {current ? <><span className="batch-file">{current.file.name}</span>
              <span className="studio-dims-chip">{current.naturalWidth} × {current.naturalHeight} px</span></> : <span className="studio-dims-chip">Batch editor</span>}
            </div>
            <div className="studio-topbar-right"><span className="studio-dims-chip">On this device</span></div>
          </div>
          <div className="studio-split">
            <div className="studio-canvas-col" style={current ? { '--batch-height': `${100 * current.naturalHeight / current.naturalWidth}vw` } as React.CSSProperties : undefined}>
              {!current ? (
                <>
                  <div className="editor-stage batch-empty">
                    <div className="batch-drop">
                      <StudioIcon name="image-plus" size={44}/>
                      <h2>{drag ? 'Drop to add photos' : 'Drop photos here'}</h2>
                      <p>JPEG, PNG or WebP · You can also paste</p>
                      <button type="button" disabled={busy} onClick={() => inputRef.current?.click()}>
                        <StudioIcon name="plus" size={20}/>{busy ? 'Opening photos…' : 'Choose photos'}
                      </button>
                      {msg && <p className={busy ? '' : 'dropzone-error'} role="status">{msg}</p>}
                    </div>
                  </div>
                  <div className="photo-finish-bar"><StudioIcon name="lock" size={16}/>Your photos stay in this browser.</div>
                </>
              ) : source ? (
                <BatchCanvas key={current.id + (preview ? '-result' : '-edit')} image={source} result={preview}
                  sample={index === 0 && !!current.repair?.sample} box={box} notice={notice}
                  label={progressLabel} hint={hint}
                  busy={busy || managing} progress={progress} select={select}
                  undo={current.past.length ? () => select(current.past[current.past.length - 1], 'undo') : undefined}
                  redo={current.future.length ? () => select(current.future[current.future.length - 1], 'redo') : undefined}/>
              ) : <div className="editor-stage">{msg}</div>}
            </div>
            <aside className="studio-sidebar batch-panel" aria-label="Batch controls">
              <div className="batch-heading"><StudioIcon name="image-plus" size={19}/>Batch repair</div>
              {!current ? (
                <div className="batch-guide">
                  <h2 className="edit-step-title">Start with one photo</h2>
                  <p>Choose photos you have permission to edit. They stay on this device.</p>
                  <ol>
                    <li><StudioIcon name="square-dashed"/>Mark the watermark on the first photo.</li>
                    <li><StudioIcon name="split-square-horizontal"/>Check the full photo. Repair again or confirm to process the rest.</li>
                    <li><StudioIcon name="download"/>Download all successful repairs in a ZIP.</li>
                  </ol>
                  <div><strong>Photos · 0</strong><p>Add photos with the mark in a similar position. You can adjust or remove photos here.</p></div>
                </div>
              ) : <>
              <p className="studio-feedback batch-status-line" role="status" id="batch-summary">
                <span className="sr-only">{ready} ready · {pending} pending. </span>{msg}
              </p>
              <div className="studio-panel-body batch-inspector">
                <h2 className="edit-step-title">{preview ? pending ? index === 0 ? 'Check the first photo' : 'Photo ready' :
                  'Your photos are ready' : index ? 'Adjust this photo' : 'Select the watermark'}</h2>
                <div className="manual-free-pill"><StudioIcon name="square-dashed" size={17}/>
                  {box ? `${current.custom ? 'Custom mask' : method === 'classic' ? 'Whole box' : 'Match strokes'} · ${box.w} × ${box.h} px` : 'Rectangle · Tap or drag on the photo'}
                </div>
              </div>
              {!current.repair && !managing && (
                <div className="batch-method">
                  <label>Repair
                    <select aria-label="Repair method" disabled={busy} value={method}
                      onChange={e => updateMethod(e.target.value as Method)}>
                      <option value="strokes">Match strokes</option>
                      <option value="classic">Whole box</option>
                    </select>
                  </label>
                  <button type="button" disabled={busy || !box || !source} onClick={refine}>
                    <StudioIcon name="brush" size={16}/>{current.custom ? 'Edit mask' : 'Refine mask'}
                  </button>
                </div>
              )}
              <div className="batch-queue">
                <div className="batch-queue-info">
                  <strong>{managing ? 'Editing' : 'Photo'} {index + 1} of {shots.length}</strong>
                  <span>{ready} ready · {review ? `${review} review` : failed && failed === pending ? `${failed} failed` : `${pending} left`}</span>
                </div>
                <progress value={ready} max={shots.length} aria-label="Ready repairs"/>
                <ol ref={queue} aria-label="Batch photos">
                  {shots.map((s,i) => (
                    <li key={s.id}>
                      <button type="button" disabled={busy} aria-current={index === i ? 'true' : undefined} title={s.file.name}
                        aria-pressed={selection?.has(s.id)}
                        aria-label={`Photo ${i+1}, ${s.file.name}, ${s.repair ? 'ready' : s.review ? 'review' : s.error ? 'failed' : 'pending'}`}
                        data-status={running === i ? 'working' : s.repair ? 'ready' : s.review ? 'review' : s.error ? 'failed' : 'pending'}
                        onClick={() => switchPhoto(i)}>
                        {selection && <em>{selection.has(s.id) && <StudioIcon name="check" size={14}/>}</em>}
                        <b>{i + 1}</b>
                        <img src={s.repair?.thumbnail ?? s.thumbnail} width={50} height={40} alt=""/>
                        <span>{s.file.name}</span>
                        {running === i ? <i>…</i> : s.repair ? <StudioIcon name="check" size={17}/> : s.review ? <i>?</i> : s.error ? <i>!</i> : null}
                      </button>
                    </li>
                  ))}
                </ol>
              </div>
              {selection ? (
                <div className="batch-manage">
                  <button type="button" onClick={() => setSelection(selection.size === shots.length
                    ? new Set() : new Set(shots.map(s => s.id)))}>{selection.size === shots.length ? 'Deselect all' : 'Select all'}</button>
                  <button type="button" onClick={() => manage(false)}>Cancel</button>
                  <button className="batch-discard" type="button" disabled={!chosen.length} onClick={() => requestDiscard('selected')}>
                    Remove selected ({chosen.length})
                  </button>
                </div>
              ) : <>
              <div className="batch-manage">
                <button type="button" disabled={locked} onClick={() => manage(true)}>
                  <StudioIcon name="check" size={16}/>{running >= 0 ? 'Pause & select' : 'Select photos'}
                </button>
                <button className="batch-remove" type="button" aria-label="Remove photo" disabled={busy} title="Remove photo"
                  onClick={() => requestDiscard('photo')}>
                  <StudioIcon name="x" size={16}/><span>Remove current</span>
                </button>
              </div>
              <div className="batch-actions" data-confirm={runRest || undefined}>
                {pending > 0 && (
                  <button type="button" className="primary-cta" disabled={busy || guard || (runRest && !preview)} data-batch-repair=""
                    onClick={startRepair}>
                    {running >= 0 ? `Processing ${Math.round((progress ?? 0) * 100)}%` : action}
                  </button>
                )}
                <button type="button" className={pending ? 'batch-download' : 'primary-cta'}
                  data-download-zip="" disabled={busy || (guard && !pending)} aria-describedby="batch-summary" onClick={download}>
                  <StudioIcon name="download" size={18}/>Download ZIP ({ready})
                </button>
              </div>
              </>}
              </>}
            </aside>
          </div>
          {editing && source && <BatchMaskEditor image={source} initial={editing} onClose={custom => {
            setEditing(null);
            if (custom) updateMethod('strokes',custom);
          }}/>}
          <dialog className="batch-confirm" ref={confirmDialog} aria-labelledby="batch-discard-title">
            <h2 id="batch-discard-title">{discard === 'batch' ? 'Start a new batch?' : discard === 'photo' ? 'Remove this photo?' :
              `Remove ${targets.length} photo${targets.length === 1 ? '' : 's'}?`}</h2>
            <p>Only this batch will change. Your original files stay on your device.
              {lost > 0 && ` You’ll lose ${lost} repair${lost === 1 ? '' : 's'} from this batch and its ZIP.`}</p>
            <div>
              <button type="button" onClick={() => confirmDialog.current?.close()}>Cancel</button>
              <button type="button" onClick={() => {
                confirmDialog.current?.close();
                remove(targets);
              }}>{discard === 'batch' ? 'Start new batch' : discard === 'photo' ? 'Remove repair' : `Remove (${targets.length})`}</button>
            </div>
          </dialog>
      </div>
    </section>
    {!current && children && (
      <article className="batch-notes">
        <h1>{title}</h1>
        {children}
        {picker && (
          <section className="batch-notes-picker">
            <h2>
              <button type="button" className="batch-picker" disabled={busy} onClick={() => inputRef.current?.click()}>
                <StudioIcon name="plus" size={20}/>{picker.title}
              </button>
            </h2>
            <p>{picker.body}</p>
          </section>
        )}
      </article>
    )}
    </>
  );
}
