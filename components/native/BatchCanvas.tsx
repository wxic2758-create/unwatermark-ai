'use client';
import { useEffect, useState } from 'react';
import { CanvasToolbar } from './CanvasToolbar';
import { EditorCanvas } from './PhotoView';
import { StudioIcon } from './StudioIcon';
import type { Box, PhotoSource } from './photo';

type Props = {
  image: HTMLImageElement;
  sample: boolean;
  result: PhotoSource | null;
  box: Box | null;
  busy: boolean;
  progress: number | null;
  label: string;
  notice: string;
  hint: (reason: string) => void;
  select: (box: Box | null) => void;
  undo?: () => void;
  redo?: () => void;
};

const noBrushMask = new Uint8Array(0);
const noop = () => {};

export function BatchCanvas({ image, sample, result, box, busy, progress, label, notice, hint, select, undo, redo }: Props) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  // The parent mounts a fresh fitted view for each photo and each result.
  // Only a repair made as the sample can ever expose the comparison controls.
  const canCompare = sample && !!result;
  const [compare, setCompare] = useState(canCompare ? 50 : 100);
  const [original, hold] = useState(false);
  useEffect(() => {
    if (progress !== null) { setCompare(100); hold(false); }
  }, [progress]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (busy || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z' ||
        document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (e.shiftKey) redo?.();
      else undo?.();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [busy, undo, redo]);
  return (
    <>
      <EditorCanvas
        originalImage={image} repairedCanvas={result} batch={{ box, select,
          onMiss: () => hint(result ? 'Use Repair again to change this repair.' : 'Tap inside the photo to place a box.') }}
        mask={noBrushMask} maskRevision={0} selectedPixels={0} brushSize={0}
        tool="rect"
        onStrokeStart={noop} onMaskCommit={noop}
        zoom={zoom} pan={pan} compare={canCompare ? compare : 100} holdingOriginal={canCompare && original}
        onZoomChange={(next, position) => { setZoom(next); if (position) setPan(position); }}
        onPanChange={setPan} onCompareChange={canCompare ? setCompare : noop}
        locked={progress !== null} selectionLocked={busy} stageNotice={notice}
        progress={progress ?? 0} progressLabel={label}
        canCancel={false} cloudWaitMessage="" onCancelRepair={noop}
        topControls={
          <CanvasToolbar
            zoom={zoom} setZoom={setZoom} pan={pan} setPan={setPan}
            hasResult={canCompare} isRunning={busy}
            compare={compare} setCompare={setCompare} onUnavailable={hint}
            holdingOriginal={original} setHoldingOriginal={hold}
            canUndo={!busy && !!undo} canRedo={!busy && !!redo} canReset={!busy && !!box}
            handleUndo={undo ?? noop} handleRedo={redo ?? noop} handleResetOriginal={() => select(null)}
          />
        }
      />
      <div className="photo-finish-bar">
        {box ? (
          <button type="button" disabled={busy} onClick={() => select(result ? box : null)}>
            <StudioIcon name={result ? 'rotate-ccw' : 'eraser'} size={18}/>{result ? 'Repair again' : 'Clear selection'}
          </button>
        ) : (
          <span className="mark-hint">Tap or drag to mark the photo. Use the arrow keys to move the box or Shift + arrows to resize.</span>
        )}
      </div>
    </>
  );
}
