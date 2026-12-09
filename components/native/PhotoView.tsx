'use client';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  clamp,
  countMaskPixels,
  paintBrushStroke,
  paintMaskRect,
  type Box,
} from './photo';

export type EditorTool = 'brush' | 'eraser' | 'rect' | 'pan';

/**
 * Legacy-compatible rectangle selector used by Batch.tsx.
 */
type BatchPhotoViewProps = {
  image: HTMLImageElement;
  box: Box | null;
  result: HTMLCanvasElement | null;
  compare: number;
  onCompare: (v: number) => void;
  onSelect: (v: Box) => void;
  locked?: boolean;
  batch?: boolean;
};

export function PhotoView({
  image,
  box,
  result,
  compare,
  onCompare,
  onSelect,
  locked,
  batch,
}: BatchPhotoViewProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [draft, setDraft] = useState<Box | null>(null);
  const W = image.naturalWidth;
  const H = image.naturalHeight;
  const shown = draft ?? box;

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, W, H);
    g.drawImage(image, 0, 0);
    if (result && !draft) {
      g.save();
      g.beginPath();
      g.rect(0, 0, (W * compare) / 100, H);
      g.clip();
      g.clearRect(0, 0, W, H);
      g.drawImage(result, 0, 0);
      g.restore();
      if (compare > 0 && compare < 100) {
        const splitX = (W * compare) / 100;
        g.save();
        g.strokeStyle = '#ffffff';
        g.lineWidth = Math.max(2, W / 450);
        g.beginPath();
        g.moveTo(splitX, 0);
        g.lineTo(splitX, H);
        g.stroke();
        g.restore();
      }
    } else if (shown) {
      g.save();
      g.fillStyle = 'rgba(225, 68, 52, 0.24)';
      g.fillRect(shown.x, shown.y, shown.w, shown.h);
      g.strokeStyle = '#e14434';
      g.lineWidth = Math.max(1.5, W / 420);
      g.strokeRect(shown.x, shown.y, shown.w, shown.h);
      g.restore();
    }
  }, [image, shown, result, compare, draft, W, H]);

  function point(e: ReactPointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return {
      x: clamp(Math.floor(((e.clientX - r.left) * W) / r.width), 0, W - 1),
      y: clamp(Math.floor(((e.clientY - r.top) * H) / r.height), 0, H - 1),
    };
  }

  function area(a: { x: number; y: number }, b: { x: number; y: number }): Box {
    if (a.x !== b.x || a.y !== b.y) {
      return {
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        w: Math.abs(a.x - b.x) + 1,
        h: Math.abs(a.y - b.y) + 1,
      };
    }
    const side = Math.max(1, Math.round(Math.min(W, H) / 10));
    const w = box?.w ?? side;
    const h = box?.h ?? side;
    return {
      w,
      h,
      x: clamp(a.x - Math.floor(w / 2), 0, W - w),
      y: clamp(a.y - Math.floor(h / 2), 0, H - h),
    };
  }

  return (
    <>
      <p className="editor-meta">
        Photo: {W} × {H} px ·{' '}
        {shown ? `Selection: ${shown.w} × ${shown.h} px` : 'No selection yet'}
      </p>
      <canvas
        ref={ref}
        width={W}
        height={H}
        data-selection-canvas={batch ? undefined : ''}
        data-batch-selection={batch ? '' : undefined}
        tabIndex={0}
        aria-label="Photo selection"
        style={{ touchAction: 'none' }}
        onPointerDown={(e) => {
          if (locked || !e.isPrimary) return;
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = point(e);
        }}
        onPointerMove={(e) => {
          if (start.current && e.isPrimary) setDraft(area(start.current, point(e)));
        }}
        onPointerUp={(e) => {
          if (!start.current || !e.isPrimary) return;
          const next = area(start.current, point(e));
          start.current = null;
          setDraft(null);
          if (!locked) onSelect(next);
        }}
        onPointerCancel={() => {
          start.current = null;
          setDraft(null);
        }}
        onKeyDown={(e) => {
          if (locked || !e.key.startsWith('Arrow')) return;
          e.preventDefault();
          const b =
            box ??
            area(
              { x: Math.floor(W / 2), y: Math.floor(H / 2) },
              { x: Math.floor(W / 2), y: Math.floor(H / 2) },
            );
          const dx = +(e.key === 'ArrowRight') - +(e.key === 'ArrowLeft');
          const dy = +(e.key === 'ArrowDown') - +(e.key === 'ArrowUp');
          onSelect(
            e.shiftKey
              ? { ...b, w: clamp(b.w + dx, 1, W - b.x), h: clamp(b.h + dy, 1, H - b.y) }
              : { ...b, x: clamp(b.x + dx, 0, W - b.w), y: clamp(b.y + dy, 0, H - b.h) },
          );
        }}
      />
      {result ? (
        <label className="compare-control">
          <span>Compare original and repair ({compare}% repaired)</span>
          <input
            data-compare=""
            type="range"
            min="0"
            max="100"
            value={compare}
            aria-valuetext={`${compare}% repaired view`}
            onChange={(e) => onCompare(+e.target.value)}
          />
        </label>
      ) : (
        <p className="editor-hint">
          Tap to place or drag to size. Arrow keys move; Shift + arrows resize.
        </p>
      )}
    </>
  );
}

/**
 * Computes effective brush radius in image pixels so 8-80px UI brush sizes
 * remain practical across both 600px web photos and 4000px DSLR images,
 * while clamping safely on tiny images (such as 5x5 test sprites).
 */
export function effectiveBrushRadius(brushSize: number, w: number, h: number): number {
  const minDim = Math.min(w, h);
  if (minDim < 32) {
    return Math.max(0.6, Math.min(brushSize / 2, minDim * 0.22));
  }
  const hiResScale = minDim > 1200 ? minDim / 1000 : 1;
  return clamp((brushSize / 2) * hiResScale, 1, Math.max(1, minDim * 0.35));
}

type EditorCanvasProps = {
  originalImage: HTMLImageElement;
  repairedCanvas: HTMLCanvasElement | null;
  mask: Uint8Array;
  maskRevision: number;
  tool: EditorTool;
  brushSize: number;
  zoom: number;
  pan: { x: number; y: number };
  compare: number;
  holdingOriginal: boolean;
  locked: boolean;
  progress: number;
  progressLabel: string;
  onCancelRepair: () => void;
  onStrokeStart: () => void;
  onMaskCommit: (selectedPixels: number) => void;
  onCompareChange: (v: number) => void;
  onZoomChange: (nextZoom: number, nextPan?: { x: number; y: number }) => void;
  onPanChange: (nextPan: { x: number; y: number }) => void;
};

export function EditorCanvas({
  originalImage,
  repairedCanvas,
  mask,
  maskRevision,
  tool,
  brushSize,
  zoom,
  pan,
  compare,
  holdingOriginal,
  locked,
  progress,
  progressLabel,
  onCancelRepair,
  onStrokeStart,
  onMaskCommit,
  onCompareChange,
  onZoomChange,
  onPanChange,
}: EditorCanvasProps) {
  const W = originalImage.naturalWidth;
  const H = originalImage.naturalHeight;

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const maskLayerRef = useRef<HTMLCanvasElement | null>(null);

  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 800, h: 460 });
  const [spacePressed, setSpacePressed] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [draftRect, setDraftRect] = useState<Box | null>(null);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; visible: boolean }>({
    x: 0,
    y: 0,
    visible: false,
  });

  // Active gesture refs
  const strokeActive = useRef(false);
  const strokeSnapshotted = useRef(false);
  const lastImgPt = useRef<{ x: number; y: number } | null>(null);
  const rectStart = useRef<{ x: number; y: number } | null>(null);
  const panStart = useRef<{ clientX: number; clientY: number; panX: number; panY: number } | null>(
    null,
  );
  const splitDragging = useRef(false);

  // Track active touch pointers for two-finger pinch-zoom on mobile
  const activeTouches = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStart = useRef<{ dist: number; zoom: number } | null>(null);

  const effectiveTool: EditorTool = spacePressed ? 'pan' : tool;
  const radiusPx = useMemo(() => effectiveBrushRadius(brushSize, W, H), [brushSize, W, H]);

  // Observe stage container dimensions for accurate Fit scaling.
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setStageSize({ w: r.width, h: r.height });
      }
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(update);
      obs.observe(el);
      return () => obs.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  // Spacebar temporary Hand/Pan shortcut
  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        tag === 'BUTTON' ||
        target.isContentEditable
      );
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isEditable(e.target)) {
        e.preventDefault();
        setSpacePressed(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };
    const onBlur = () => setSpacePressed(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // Compute displayed canvas dimensions for current fitScale * zoom
  const fitScale = useMemo(() => {
    const padX = 28;
    const padY = 28;
    const availW = Math.max(120, stageSize.w - padX);
    const availH = Math.max(120, stageSize.h - padY);
    const raw = Math.min(availW / W, availH / H);
    // Avoid blowing up tiny sprites unreasonably while still keeping them clickable
    return Math.min(raw, Math.max(1, 240 / Math.max(W, H)));
  }, [stageSize.w, stageSize.h, W, H]);

  const dispW = Math.max(1, W * fitScale * zoom);
  const dispH = Math.max(1, H * fitScale * zoom);
  const cursorDiameter = Math.max(8, radiusPx * 2 * (dispW / W));

  // Rebuild offscreen mask tint canvas whenever mask is replaced wholesale
  const rebuildMaskLayer = useCallback(() => {
    let layer = maskLayerRef.current;
    if (!layer || layer.width !== W || layer.height !== H) {
      layer = document.createElement('canvas');
      layer.width = W;
      layer.height = H;
      maskLayerRef.current = layer;
    }
    const ctx = layer.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.createImageData(W, H);
    const data32 = new Uint32Array(imgData.data.buffer);
    // Little-endian ABGR for rgba(225, 68, 52, 138) => vivid translucent coral-red
    const tint = (138 << 24) | (52 << 16) | (68 << 8) | 225;
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] > 0) data32[i] = tint;
    }
    ctx.putImageData(imgData, 0, 0);
  }, [W, H, mask]);

  // Composite base image + repaired split + mask overlay + live rectangle draft
  const renderCanvas = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const g = c.getContext('2d');
    if (!g) return;

    g.clearRect(0, 0, W, H);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(originalImage, 0, 0, W, H);

    if (repairedCanvas && !holdingOriginal) {
      const splitPx = (W * compare) / 100;
      if (compare >= 100) {
        g.drawImage(repairedCanvas, 0, 0, W, H);
      } else if (compare > 0) {
        g.save();
        g.beginPath();
        g.rect(0, 0, splitPx, H);
        g.clip();
        g.clearRect(0, 0, splitPx, H);
        g.drawImage(repairedCanvas, 0, 0, W, H);
        g.restore();
      }
    }

    if (!holdingOriginal && maskLayerRef.current) {
      g.drawImage(maskLayerRef.current, 0, 0);
    }

    if (draftRect && !holdingOriginal) {
      g.save();
      g.fillStyle = 'rgba(225, 68, 52, 0.30)';
      g.fillRect(draftRect.x, draftRect.y, draftRect.w, draftRect.h);
      g.strokeStyle = '#ffffff';
      g.lineWidth = Math.max(2, W / 360);
      g.strokeRect(draftRect.x, draftRect.y, draftRect.w, draftRect.h);
      g.strokeStyle = '#e14434';
      g.lineWidth = Math.max(1.2, W / 500);
      g.setLineDash([Math.max(4, W / 120), Math.max(3, W / 160)]);
      g.strokeRect(draftRect.x, draftRect.y, draftRect.w, draftRect.h);
      g.restore();
    }
  }, [W, H, originalImage, repairedCanvas, compare, holdingOriginal, draftRect]);

  useEffect(() => {
    rebuildMaskLayer();
    renderCanvas();
  }, [rebuildMaskLayer, renderCanvas, maskRevision]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas]);

  // Attach non-passive wheel listener to stage for smooth cursor-centered zooming
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - (rect.left + rect.width / 2);
      const my = e.clientY - (rect.top + rect.height / 2);
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextZoom = clamp(Math.round(zoom * factor * 100) / 100, 0.5, 4);
      if (nextZoom === zoom) return;
      const ratio = nextZoom / zoom;
      const nextPan =
        nextZoom <= 1.01
          ? { x: 0, y: 0 }
          : {
              x: mx - (mx - pan.x) * ratio,
              y: my - (my - pan.y) * ratio,
            };
      onZoomChange(nextZoom, nextPan);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoom, pan, onZoomChange]);

  const clientToImage = (clientX: number, clientY: number) => {
    const c = canvasRef.current;
    if (!c) return { x: 0, y: 0 };
    const r = c.getBoundingClientRect();
    return {
      x: clamp(((clientX - r.left) / r.width) * W, 0, W - 1),
      y: clamp(((clientY - r.top) / r.height) * H, 0, H - 1),
    };
  };

  const paintLayerSegment = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    mode: 'brush' | 'eraser',
  ) => {
    const layer = maskLayerRef.current;
    if (!layer) return;
    const ctx = layer.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, radiusPx * 2);
    if (mode === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.fillStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = 'rgba(225, 68, 52, 0.54)';
      ctx.fillStyle = 'rgba(225, 68, 52, 0.54)';
    }
    if (Math.hypot(x1 - x0, y1 - y0) < 0.25) {
      ctx.beginPath();
      ctx.arc(x0, y0, Math.max(0.6, radiusPx), 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.restore();
  };

  const boxFromPoints = (a: { x: number; y: number }, b: { x: number; y: number }): Box => {
    const ax = Math.floor(a.x);
    const ay = Math.floor(a.y);
    const bx = Math.floor(b.x);
    const by = Math.floor(b.y);
    if (ax !== bx || ay !== by) {
      return {
        x: Math.min(ax, bx),
        y: Math.min(ay, by),
        w: Math.abs(ax - bx) + 1,
        h: Math.abs(ay - by) + 1,
      };
    }
    const side = Math.max(1, Math.min(Math.round(Math.min(W, H) / 10), Math.max(1, Math.min(W, H) - 2)));
    return {
      w: side,
      h: side,
      x: clamp(ax - Math.floor(side / 2), 0, W - side),
      y: clamp(ay - Math.floor(side / 2), 0, H - side),
    };
  };

  const updateCursorOverlay = (clientX: number, clientY: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    setCursorPos({ x: clientX - r.left, y: clientY - r.top, visible: true });
  };

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (locked || splitDragging.current) return;

    // Track multi-touch pinch gestures
    if (e.pointerType === 'touch') {
      activeTouches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.current.size === 2) {
        // Cancel any in-progress stroke and enter pinch zoom
        strokeActive.current = false;
        rectStart.current = null;
        setDraftRect(null);
        const pts = Array.from(activeTouches.current.values());
        pinchStart.current = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
          zoom,
        };
        return;
      }
    }

    if (!e.isPrimary) return;

    // Middle mouse button or Pan tool or Spacebar -> pan canvas
    if (e.button === 1 || effectiveTool === 'pan') {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      panStart.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        panX: pan.x,
        panY: pan.y,
      };
      setIsPanning(true);
      return;
    }

    // Only start painting/rect if pointer lands on the canvas
    if (e.target !== canvasRef.current) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    // If user starts marking while viewing split comparison, jump to repaired view so mask aligns clearly
    if (repairedCanvas && compare < 100) {
      onCompareChange(100);
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = clientToImage(e.clientX, e.clientY);

    if (effectiveTool === 'rect') {
      rectStart.current = pt;
      setDraftRect(boxFromPoints(pt, pt));
      return;
    }

    // Brush or Eraser
    strokeActive.current = true;
    strokeSnapshotted.current = false;
    lastImgPt.current = pt;

    onStrokeStart();
    strokeSnapshotted.current = true;

    const val: 0 | 1 = effectiveTool === 'eraser' ? 0 : 1;
    paintBrushStroke(mask, W, H, pt.x, pt.y, pt.x, pt.y, radiusPx, val);
    paintLayerSegment(pt.x, pt.y, pt.x, pt.y, effectiveTool);
    renderCanvas();
  };

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse') {
      updateCursorOverlay(e.clientX, e.clientY);
    }

    if (e.pointerType === 'touch' && activeTouches.current.has(e.pointerId)) {
      activeTouches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.current.size === 2 && pinchStart.current) {
        const pts = Array.from(activeTouches.current.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        if (pinchStart.current.dist > 10) {
          const nextZoom = clamp(
            Math.round(pinchStart.current.zoom * (dist / pinchStart.current.dist) * 100) / 100,
            0.5,
            4,
          );
          onZoomChange(nextZoom, nextZoom <= 1.01 ? { x: 0, y: 0 } : undefined);
        }
        return;
      }
    }

    if (splitDragging.current && canvasRef.current) {
      const r = canvasRef.current.getBoundingClientRect();
      const pct = clamp(Math.round(((e.clientX - r.left) / r.width) * 100), 0, 100);
      onCompareChange(pct);
      return;
    }

    if (panStart.current) {
      const dx = e.clientX - panStart.current.clientX;
      const dy = e.clientY - panStart.current.clientY;
      onPanChange({ x: panStart.current.panX + dx, y: panStart.current.panY + dy });
      return;
    }

    if (!e.isPrimary || locked) return;

    if (rectStart.current) {
      const pt = clientToImage(e.clientX, e.clientY);
      setDraftRect(boxFromPoints(rectStart.current, pt));
      return;
    }

    if (strokeActive.current && lastImgPt.current) {
      const pt = clientToImage(e.clientX, e.clientY);
      const val: 0 | 1 = effectiveTool === 'eraser' ? 0 : 1;
      paintBrushStroke(mask, W, H, lastImgPt.current.x, lastImgPt.current.y, pt.x, pt.y, radiusPx, val);
      paintLayerSegment(lastImgPt.current.x, lastImgPt.current.y, pt.x, pt.y, effectiveTool === 'eraser' ? 'eraser' : 'brush');
      lastImgPt.current = pt;
      renderCanvas();
    }
  };

  const finishInteraction = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') {
      activeTouches.current.delete(e.pointerId);
      if (activeTouches.current.size < 2) {
        pinchStart.current = null;
      }
    }

    if (splitDragging.current) {
      splitDragging.current = false;
      return;
    }

    if (panStart.current) {
      panStart.current = null;
      setIsPanning(false);
      return;
    }

    if (rectStart.current) {
      const pt = clientToImage(e.clientX, e.clientY);
      const box = boxFromPoints(rectStart.current, pt);
      rectStart.current = null;
      setDraftRect(null);
      if (!locked) {
        onStrokeStart();
        paintMaskRect(mask, W, H, box, 1);
        rebuildMaskLayer();
        renderCanvas();
        onMaskCommit(countMaskPixels(mask));
      }
      return;
    }

    if (strokeActive.current) {
      strokeActive.current = false;
      lastImgPt.current = null;
      if (strokeSnapshotted.current) {
        strokeSnapshotted.current = false;
        rebuildMaskLayer();
        renderCanvas();
        onMaskCommit(countMaskPixels(mask));
      }
    }
  };

  const showBrushRing =
    !locked &&
    cursorPos.visible &&
    (effectiveTool === 'brush' || effectiveTool === 'eraser') &&
    !isPanning;

  const stageCursor = locked
    ? 'wait'
    : effectiveTool === 'pan'
      ? isPanning
        ? 'grabbing'
        : 'grab'
      : effectiveTool === 'rect'
        ? 'crosshair'
        : 'none';

  const showSplitOverlay = Boolean(repairedCanvas) && !holdingOriginal && compare < 100 && compare > 0;

  return (
    <div
      ref={stageRef}
      className="editor-stage"
      style={{ cursor: stageCursor, touchAction: 'none' }}
      onPointerDown={handleStagePointerDown}
      onPointerMove={handleStagePointerMove}
      onPointerUp={finishInteraction}
      onPointerCancel={finishInteraction}
      onPointerLeave={() => setCursorPos((prev) => ({ ...prev, visible: false }))}
    >
      <div
        className="editor-canvas-frame"
        style={{
          width: `${dispW}px`,
          height: `${dispH}px`,
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0)`,
        }}
      >
        <canvas
          ref={canvasRef}
          width={W}
          height={H}
          data-selection-canvas=""
          tabIndex={0}
          aria-label="Watermark repair canvas"
          className="editor-canvas"
          style={{ width: `${dispW}px`, height: `${dispH}px`, touchAction: 'none' }}
        />

        {showSplitOverlay && (
          <div
            className="split-divider"
            style={{ left: `${compare}%` }}
            onPointerDown={(e) => {
              e.stopPropagation();
              splitDragging.current = true;
              stageRef.current?.setPointerCapture(e.pointerId);
            }}
            aria-hidden="true"
          >
            <span className="split-handle" title="Drag to compare before and after">
              ↔
            </span>
          </div>
        )}

        {holdingOriginal && (
          <span className="stage-badge stage-badge-original">Original</span>
        )}
        {!holdingOriginal && repairedCanvas && compare < 100 && (
          <>
            {compare > 12 && <span className="stage-badge stage-badge-left">Repaired</span>}
            {compare < 88 && <span className="stage-badge stage-badge-right">Original</span>}
          </>
        )}
      </div>

      {showBrushRing && (
        <div
          aria-hidden="true"
          className={`brush-cursor ${effectiveTool === 'eraser' ? 'brush-cursor-eraser' : ''}`}
          style={{
            width: `${cursorDiameter}px`,
            height: `${cursorDiameter}px`,
            transform: `translate3d(${cursorPos.x - cursorDiameter / 2}px, ${cursorPos.y - cursorDiameter / 2}px, 0)`,
          }}
        />
      )}

      {locked && (
        <div className="editor-progress-overlay" role="status" aria-live="polite">
          <div className="editor-progress-card">
            <div className="editor-progress-head">
              <span>{progressLabel || 'Repairing selected pixels…'}</span>
              <strong>{Math.round(progress * 100)}%</strong>
            </div>
            <div className="editor-progress-track">
              <div
                className="editor-progress-fill"
                style={{ width: `${Math.max(4, Math.round(progress * 100))}%` }}
              />
            </div>
            <button type="button" className="quiet" onClick={onCancelRepair}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
