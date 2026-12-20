'use client';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { StudioIcon } from './StudioIcon';
import { clamp } from './photo';

type Props = {
  zoom: number;
  setZoom: Dispatch<SetStateAction<number>>;
  pan: { x: number; y: number };
  setPan: (next: { x: number; y: number }) => void;
  hasResult: boolean;
  isRunning: boolean;
  compare: number;
  setCompare: (next: number) => void;
  holdingOriginal: boolean;
  setHoldingOriginal: (hold: boolean) => void;
  canUndo: boolean;
  canRedo: boolean;
  canReset: boolean;
  handleUndo: () => void;
  handleRedo: () => void;
  handleResetOriginal: () => void;
  onUnavailable?: (reason: string) => void;
  splitAt?: number;
};

export function CanvasToolbar({
  zoom, setZoom, pan, setPan, hasResult, isRunning, compare, setCompare,
  holdingOriginal, setHoldingOriginal, canUndo, canRedo, canReset,
  handleUndo, handleRedo, handleResetOriginal, onUnavailable, splitAt = 50,
}: Props) {
  const [mobileZoom, showZoom] = useState(false);
  const isSplitCompareOn = hasResult && compare < 100;
  function action(available: boolean, onClick: () => void, reason: string) {
    if (!available && onUnavailable && !isRunning) {
      return { 'aria-disabled': true, onClick: () => onUnavailable(reason) };
    }
    return { disabled: !available, onClick };
  }
  const handleZoomStep = (delta: number) => {
    setZoom((prev) => {
      const next = clamp(Math.round((prev + delta) * 100) / 100, 0.5, 4);
      if (next <= 1.001) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleFit = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  return (
    <div
      className="studio-canvas-bar"
      role="toolbar"
      aria-label="Canvas view and history"
    >
      {hasResult && <button type="button" className="tool-btn zoom-toggle"
        onClick={() => showZoom(value => !value)} aria-label="Zoom controls" aria-expanded={mobileZoom}>
        <StudioIcon name="zoom-in" size={19}/>
      </button>}
      <div className="tool-group zoom-group" data-open={mobileZoom} role="group" aria-label="Zoom controls">
        <button
          type="button"
          className="tool-btn icon-only"
          {...action(zoom > 0.501 && !isRunning, () => handleZoomStep(-0.25), 'Minimum zoom reached.')}
          aria-label="Zoom out"
          title="Zoom out"
        >
          <StudioIcon name="minus" size={19}/>
        </button>
        <span className="zoom-readout" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          className="tool-btn icon-only"
          {...action(zoom < 3.999 && !isRunning, () => handleZoomStep(0.25), 'Maximum zoom reached.')}
          aria-label="Zoom in"
          title="Zoom in"
        >
          <StudioIcon name="plus" size={19}/>
        </button>
        <button
          type="button"
          className="tool-btn"
          {...action(!isRunning && (Math.abs(zoom - 1) >= 0.005 || Math.abs(pan.x) >= 0.5 || Math.abs(pan.y) >= 0.5),
            handleFit, 'The photo already fits the canvas.')}
          title="Fit to screen"
        >
          Fit
        </button>
      </div>

      {hasResult && (
        <div
          className="tool-group compare-inline-group"
          role="group"
          aria-label="Before and after compare"
        >
          <button
            type="button"
            className={`tool-btn ${isSplitCompareOn ? 'is-active' : ''}`}
            aria-pressed={isSplitCompareOn}
            disabled={isRunning}
            aria-label="Split compare"
            title="Split compare"
            onClick={() => setCompare(isSplitCompareOn ? 100 : splitAt)}
          >
            <StudioIcon name="split-square-horizontal" size={18}/><span>Split compare</span>
          </button>
          <input
            data-compare=""
            data-open={isSplitCompareOn}
            type="range"
            min="0"
            max="100"
            value={compare}
            disabled={isRunning}
            tabIndex={isSplitCompareOn ? 0 : -1}
            aria-label="Before and after split position"
            aria-valuetext={`${compare}% repaired view`}
            className="compact-compare-slider"
            onChange={(e) => setCompare(+e.target.value)}
          />
          <button
            type="button"
            className={`tool-btn ${holdingOriginal ? 'is-active' : ''}`}
            disabled={isRunning}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
              setHoldingOriginal(true);
            }}
            onPointerUp={() => setHoldingOriginal(false)}
            onPointerCancel={() => setHoldingOriginal(false)}
            onLostPointerCapture={() => setHoldingOriginal(false)}
            aria-pressed={holdingOriginal} aria-label="Hold original"
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') setHoldingOriginal(true);
            }}
            onKeyUp={() => setHoldingOriginal(false)}
            onBlur={() => setHoldingOriginal(false)}
          >
            <StudioIcon name="eye" size={19}/><span><span className="hold-verb">Hold </span>original</span>
          </button>
        </div>
      )}

      <div className="tool-group history-group" role="group" aria-label="History">
        <button
          type="button"
          className="tool-btn"
          {...action(canUndo, handleUndo, 'No earlier selection to undo.')}
          aria-label="Undo" title="Undo (Cmd/Ctrl+Z)"
        >
          <StudioIcon name="undo-2" size={18}/><span>Undo</span>
        </button>
        <button
          type="button"
          className="tool-btn"
          {...action(canRedo, handleRedo, 'No selection to redo.')}
          aria-label="Redo" title="Redo (Cmd/Ctrl+Shift+Z)"
        >
          <StudioIcon name="redo-2" size={18}/><span>Redo</span>
        </button>
        <button
          type="button"
          className="tool-btn"
          {...action(canReset, handleResetOriginal, 'Tap the watermark to place a box.')}
          aria-label="Reset" title="Reset to original photo"
        >
          <StudioIcon name="rotate-ccw" size={17}/><span>Reset</span>
        </button>
      </div>
    </div>
  );
}
