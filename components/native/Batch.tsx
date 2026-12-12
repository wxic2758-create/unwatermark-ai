'use client';
import { useRef, useState } from 'react';
import { captureAnalytics } from '../../lib/analytics';
import { PhotoView } from './PhotoView';
import { acceptPhotos, decodePhotoWithFormat, inpaintBoxAsync, mapBox, paintFirst, type Box } from './photo';

type Shot = { name: string; image: HTMLImageElement; box: Box | null; approved: boolean };

export default function Batch() {
  const inputRef = useRef<HTMLInputElement>(null);
  const [shots, setShots] = useState<Shot[]>([]);
  const [index, at] = useState(0);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, show] = useState<HTMLCanvasElement | null>(null);
  const [compare, split] = useState(100);
  const [msg, say] = useState('');
  const revision = useRef(0);
  const current = shots[index];
  const approved = shots.filter((p) => p.approved).length;

  async function load(files: File[]) {
    const report = captureAnalytics();
    const id = ++revision.current;
    setBusy(true);
    setReview(false);
    setShots([]);
    at(0);
    show(null);
    say('Opening photos…');
    try {
      const next: Shot[] = [];
      const formats: string[] = [];
      for (const f of files) {
        const { image, format } = await decodePhotoWithFormat(f);
        if (id !== revision.current) return;
        formats.push(format);
        next.push({ name: f.name, image, box: null, approved: false });
      }
      setShots(next);
      for (const format of formats) {
        report('image_selected', { workspace: 'batch', source: 'picker', mode: 'local', format });
      }
      say('Mark the area to reuse across these photos.');
    } catch {
      if (id === revision.current) {
        say('Could not read the batch. Choose JPEG, PNG or WebP photos.');
      }
    } finally {
      if (id === revision.current) setBusy(false);
    }
  }

  function select(box: Box) {
    show(null);
    setShots((p) => p.map((item, i) => (i === index ? { ...item, box, approved: false } : item)));
    say(review ? 'Selection changed. Preview the repair before approving.' : 'Selection ready.');
  }

  async function render(list: Shot[], i: number) {
    const report = captureAnalytics();
    const id = ++revision.current;
    at(i);
    show(null);
    split(100);
    setBusy(true);
    say('Repairing selected pixels…');
    report('task_start', { workspace: 'batch', mode: 'local' });
    await paintFirst();
    if (id !== revision.current) return;
    try {
      const shot = list[i];
      const repaired = await inpaintBoxAsync(shot.image, shot.box!, {
        onProgress: (p) => {
          if (id === revision.current) {
            say(`Repairing selected pixels… ${Math.round(p * 100)}%`);
          }
        },
      });
      if (id !== revision.current) return;
      show(repaired);
      report('task_complete', { workspace: 'batch', mode: 'local' });
      say('Inspect the repair. Drag to adjust the selection if needed.');
    } catch {
      if (id === revision.current) {
        report('repair_failed', { workspace: 'batch', mode: 'local', reason: 'local' });
        say('No surrounding pixels available. Select a smaller area and try again.');
      }
    } finally {
      if (id === revision.current) setBusy(false);
    }
  }

  function apply() {
    if (!current?.box) return;
    const next = shots.map((p) => ({
      ...p,
      box: mapBox(current.box!, current.image, p.image),
      approved: false,
    }));
    setShots(next);
    setReview(true);
    void render(next, 0);
  }

  function approve() {
    if (!preview) return;
    const next = shots.map((p, i) => (i === index ? { ...p, approved: true } : p));
    setShots(next);
    const i = next.findIndex((p) => !p.approved);
    if (i !== -1) void render(next, i);
    else say('All photos reviewed. Batch ZIP export is not available yet.');
  }

  return (
    <section
      className="workspace batch-workspace-card"
      id="batch-workspace"
      data-tool="review-batch"
      data-operation="review-batch"
      data-capability="review-batch"
      data-state={
        busy
          ? 'running'
          : approved && approved === shots.length
            ? 'success'
            : shots.length
              ? 'ready'
              : 'empty'
      }
    >
      <div className="batch-card-head">
        <div>
          <h3>Review a batch locally</h3>
          <p className="batch-card-sub">
            Reuse one corner selection across similarly framed JPEG, PNG, or WebP shots.
          </p>
        </div>
        <div>
          <input
            ref={inputRef}
            className="sr-only"
            type="file"
            name="photos"
            data-tool-input="photos"
            accept={acceptPhotos}
            multiple
            aria-label="Open batch photos"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length) void load(files);
            }}
          />
          <button
            type="button"
            className="studio-secondary-btn"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            Select batch photos
          </button>
        </div>
      </div>

      {current && (
        <div className="batch-active-body">
          <h4>
            Photo {index + 1} of {shots.length} · {current.name}
          </h4>
          {review && (
            <label className="batch-select-label">
              Review photo
              <select
                disabled={busy}
                value={index}
                onChange={(e) => void render(shots, +e.target.value)}
              >
                {shots.map((s, i) => (
                  <option key={i} value={i}>
                    {i + 1}. {s.name}
                    {s.approved ? ' · Approved' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
          <PhotoView
            image={current.image}
            batch
            locked={busy}
            result={preview}
            box={current.box}
            onSelect={select}
            compare={compare}
            onCompare={split}
          />
          <div className="actions">
            {!review ? (
              <button
                type="button"
                className="primary-cta"
                disabled={!current.box || busy}
                onClick={apply}
              >
                Apply selection
              </button>
            ) : preview ? (
              <button
                type="button"
                className="primary-cta"
                disabled={current.approved || busy}
                onClick={approve}
              >
                {current.approved ? 'Approved' : 'Approve and continue'}
              </button>
            ) : (
              <button
                type="button"
                className="primary-cta"
                disabled={busy}
                onClick={() => void render(shots, index)}
              >
                Preview repair
              </button>
            )}
          </div>
        </div>
      )}

      {(shots.length > 0 || msg) && (
        <p role="status" className="batch-status-line">
          {shots.length > 0 && `${approved} approved · `}
          {msg}
        </p>
      )}
      {approved > 0 && (
        <p className="batch-status-line">
          Batch ZIP export is not available yet.
        </p>
      )}
    </section>
  );
}
