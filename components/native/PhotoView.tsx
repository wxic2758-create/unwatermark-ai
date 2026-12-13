'use client';
import { StudioIcon } from './StudioIcon';
import { selectionBounds, type Focus } from './selection';
import {
  useImperativeHandle,
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  clamp,
  cloneMask,
  paintBrushStroke,
  paintMaskRect,
  type Box,
} from './photo';

export type EditorTool = 'brush' | 'eraser' | 'rect';
type EffectiveEditorTool = EditorTool | 'pan';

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
  showMark?: Ref<(region: Focus) => void>;
  originalImage: HTMLImageElement;
  repairedCanvas: HTMLCanvasElement | null;
  mask: Uint8Array;
  maskRevision: number;
  selectedPixels: number;
  tool: EditorTool;
  brushSize: number;
  zoom: number;
  pan: { x: number; y: number };
  compare: number;
  holdingOriginal: boolean;
  locked: boolean;
  selectionLocked: boolean;
  progress: number;
  progressLabel: string;
  canCancel: boolean;
  cloudWaitMessage: string;
  stageNotice?: string | null;
  topControls?: ReactNode;
  onCancelRepair: () => void;
  onStrokeStart: (maskSnapshot?: Uint8Array) => void;
  onMaskCommit: (selectedPixels: number, sourceTool: EditorTool) => void;
  onEmptyEraseAttempt?: () => void;
  onCompareChange: (v: number) => void;
  onZoomChange: (nextZoom: number, nextPan?: { x: number; y: number }) => void;
  onPanChange: (nextPan: { x: number; y: number }) => void;
};

export function EditorCanvas({
  showMark,
  originalImage,
  repairedCanvas,
  mask,
  maskRevision,
  selectedPixels,
  tool,
  brushSize,
  zoom,
  pan,
  compare,
  holdingOriginal,
  locked,
  selectionLocked,
  progress,
  progressLabel,
  canCancel,
  cloudWaitMessage,
  stageNotice,
  topControls,
  onCancelRepair,
  onStrokeStart,
  onMaskCommit,
  onEmptyEraseAttempt,
  onCompareChange,
  onZoomChange,
  onPanChange,
}: EditorCanvasProps) {
  const W = originalImage.naturalWidth;
  const H = originalImage.naturalHeight;

  const stageRef = useRef<HTMLDivElement>(null);
  const topControlsRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loupeRef = useRef<HTMLCanvasElement>(null);
  const maskLayerRef = useRef<HTMLCanvasElement | null>(null);
  const layerVisible = useRef(false);
  const strokeDelta = useRef(0);

  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 800, h: 480 });
  const [topInset, setTopInset] = useState<number>(topControls ? 62 : 16);
  const [spacePressed, setSpacePressed] = useState(false);
  const spacePanRef = useRef(false);
  const pointerOverStageRef = useRef(false);
  const pointerFocusedControlRef = useRef<Element | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [draftRect, setDraftRect] = useState<Box | null>(null);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; visible: boolean }>({
    x: 0,
    y: 0,
    visible: false,
  });

  // Active gesture refs
  const strokeActive = useRef(false);
  const strokeModeRef = useRef<'brush' | 'eraser'>('brush');
  const strokeSnapshotted = useRef(false);
  const preStrokeMaskRef = useRef<Uint8Array | null>(null);
  const lastImgPt = useRef<{ x: number; y: number } | null>(null);
  const rectStart = useRef<{ x: number; y: number } | null>(null);
  const panStart = useRef<{ clientX: number; clientY: number; panX: number; panY: number } | null>(
    null,
  );
  const splitDragging = useRef(false);

  // Track active touch pointers for two-finger pinch-zoom on mobile
  const activeTouches = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStart = useRef<{ dist: number; zoom: number } | null>(null);

  const effectiveTool: EffectiveEditorTool = spacePressed ? 'pan' : tool;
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

  // Measure embedded top control bar height so Fit view never collides with top controls.
  useEffect(() => {
    const el = topControlsRef.current;
    if (!el) {
      setTopInset(16);
      return;
    }
    const update = () => {
      const h = el.getBoundingClientRect().height;
      setTopInset(Math.max(58, Math.ceil(h) + 12));
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(update);
      obs.observe(el);
      return () => obs.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [Boolean(topControls), Boolean(repairedCanvas)]);

  // Spacebar temporary Hand/Pan shortcut. Every repeat must be cancelled,
  // otherwise holding Space triggers the browser's native page scrolling.
  useEffect(() => {
    const release = () => { spacePanRef.current = false; setSpacePressed(false); };
    const controlFor = (target: EventTarget | null) =>
      target instanceof Element ? target.closest('button,a,[role="button"],[role="tab"]') : null;
    const onPointerDown = (e: PointerEvent) => {
      pointerFocusedControlRef.current = controlFor(e.target);
    };
    const onFocusIn = (e: FocusEvent) => {
      if (e.target !== pointerFocusedControlRef.current) pointerFocusedControlRef.current = null;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Tab') pointerFocusedControlRef.current = null;
      if (e.code !== 'Space') return;
      if (spacePanRef.current) {
        e.preventDefault();
        return;
      }
      if (locked || document.querySelector('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const textInput = target?.closest('input,textarea,select,[contenteditable="true"]');
      const control = controlFor(target);
      // Preserve native keyboard activation. Chromium switches :focus-visible
      // on the first Space keydown, so use actual pointer focus origin instead.
      if (textInput || (control && (!pointerOverStageRef.current || pointerFocusedControlRef.current !== control))) return;
      if (target !== canvasRef.current && !pointerOverStageRef.current) return;
      e.preventDefault();
      spacePanRef.current = true;
      setSpacePressed(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && spacePanRef.current) {
        e.preventDefault();
        release();
      }
    };
    if (locked) release();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', release);
    };
  }, [locked]);

  const padSide = stageSize.w <= 640 ? 0 : 12;
  const padBottom = 12;

  // Compute displayed canvas dimensions for current fitScale * zoom
  const fitScale = useMemo(() => {
    const availW = Math.max(120, stageSize.w - padSide * 2);
    const availH = Math.max(120, stageSize.h - topInset - padBottom);
    const raw = Math.min(availW / W, availH / H);
    // Avoid blowing up tiny sprites unreasonably while still keeping them clickable
    return Math.min(raw, Math.max(1, 240 / Math.max(W, H)));
  }, [stageSize.w, stageSize.h, topInset, W, H]);

  const dispW = Math.max(1, W * fitScale * zoom);
  const dispH = Math.max(1, H * fitScale * zoom);
  const cursorDiameter = Math.max(8, Math.max(1, radiusPx) * 2 * (dispW / W));

  // Keep pan smoothly bounded inside the stage so zoomed canvas stays reachable
  const clampPan = useCallback(
    (nextPan: { x: number; y: number }, targetZoom: number) => {
      if (targetZoom <= 1.001) {
        return { x: 0, y: 0 };
      }
      const targetDispW = Math.max(1, W * fitScale * targetZoom);
      const targetDispH = Math.max(1, H * fitScale * targetZoom);
      const viewW = Math.max(120, stageSize.w - padSide * 2);
      const viewH = Math.max(120, stageSize.h - topInset - padBottom);
      const marginX = Math.min(48, targetDispW * 0.25);
      const marginY = Math.min(48, targetDispH * 0.25);
      const maxPanX = Math.max(0, (targetDispW - viewW) / 2) + marginX;
      const maxPanY = Math.max(0, (targetDispH - viewH) / 2) + marginY;
      return {
        x: clamp(nextPan.x, -maxPanX, maxPanX),
        y: clamp(nextPan.y, -maxPanY, maxPanY),
      };
    },
    [W, H, fitScale, stageSize.w, stageSize.h, topInset],
  );

  useImperativeHandle(showMark, () => (region: Focus) => {
    const availableWidth = Math.max(120, stageSize.w - 2 * padSide);
    const availableHeight = Math.max(120, stageSize.h - topInset - padBottom);
    const scale = Math.min(availableWidth / (region.w * W), availableHeight / (region.h * H));
    const target = clamp(Math.round(76 * scale / fitScale) / 100, 1, 4);
    onZoomChange(target, clampPan({
      x: (0.5 - region.x) * W * fitScale * target,
      y: (0.5 - region.y) * H * fitScale * target,
    }, target));
  }, [W,H,stageSize,fitScale,topInset,clampPan,onZoomChange]);

  // Synchronized ref for high-frequency wheel events (trackpad pinch & 2-finger pan)
  const viewRef = useRef({
    zoom,
    pan,
    topInset,
    stageH: stageSize.h,
    clampPan,
    onZoomChange,
    onPanChange,
  });
  viewRef.current = {
    zoom,
    pan,
    topInset,
    stageH: stageSize.h,
    clampPan,
    onZoomChange,
    onPanChange,
  };

  // Leave a blank photo uncomposited. Only materialize RGBA for the selected
  // region and cap scratch space for marks that span a full-size photo.
  const rebuildMaskLayer = useCallback(() => {
    let layer = maskLayerRef.current;
    if (!layer || layer.width !== W || layer.height !== H) {
      layer = document.createElement('canvas');
      layer.width = W;
      layer.height = H;
      maskLayerRef.current = layer;
    }
    const box = selectionBounds(mask, W, H);
    if (!box && !layerVisible.current) return;
    const ctx = layer.getContext('2d');
    if (!ctx) return;
    if (layerVisible.current) ctx.clearRect(0, 0, W, H);
    layerVisible.current = !!box;
    if (!box) return;
    const { x, y, w, h } = box;
    const rows = Math.min(h, Math.max(1, Math.floor(1_048_576 / w)));
    const imgData = ctx.createImageData(w, rows);
    const data32 = new Uint32Array(imgData.data.buffer);
    // Little-endian ABGR for rgba(225, 68, 52, 138) => vivid translucent coral-red
    const tint = (138 << 24) | (52 << 16) | (68 << 8) | 225;
    for (let offset = 0; offset < h; offset += rows) {
      const size = Math.min(rows, h - offset);
      for (let row = 0; row < size; row++) {
        const start = (y + offset + row) * W + x;
        for (let i = 0; i < w; i++) data32[row * w + i] = mask[start + i] ? tint : 0;
      }
      ctx.putImageData(imgData, x, y + offset, 0, 0, w, size);
    }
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
        g.clearRect(0, 0, W, H);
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

    if (!holdingOriginal && layerVisible.current && maskLayerRef.current) {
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
  }, [rebuildMaskLayer, maskRevision]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas, maskRevision]);

  // Attach non-passive wheel listener to stage:
  // - Trackpad pinch (ctrlKey) or Cmd/Ctrl + wheel -> preventDefault & smooth cursor-centered zoom (50%-400%)
  // - Regular two-finger scroll when zoomed in (zoom > 1) -> preventDefault & smooth pan (never zoom)
  // - Regular scroll at default Fit / zoom <= 1 -> do NOT preventDefault so the page scrolls naturally
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const v = viewRef.current;
      const isPinchOrZoom = e.ctrlKey || e.metaKey;
      const lineScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? v.stageH : 1;
      const deltaX = e.deltaX * lineScale;
      const deltaY = e.deltaY * lineScale;

      if (isPinchOrZoom) {
        e.preventDefault();
        if (deltaY === 0) return;
        const sensitivity = Math.abs(deltaY) < 40 ? 0.01 : 0.0018;
        const step = clamp(-deltaY * sensitivity, -0.25, 0.25);
        const nextZoom = clamp(v.zoom * Math.exp(step), 0.5, 4);
        if (Math.abs(nextZoom - v.zoom) < 0.0005) return;

        const rect = el.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + v.topInset + (rect.height - v.topInset - padBottom) / 2;
        const mx = e.clientX - centerX;
        const my = e.clientY - centerY;
        const ratio = nextZoom / v.zoom;
        const nextPan =
          nextZoom <= 1.001
            ? { x: 0, y: 0 }
            : v.clampPan(
                {
                  x: mx - (mx - v.pan.x) * ratio,
                  y: my - (my - v.pan.y) * ratio,
                },
                nextZoom,
              );
        v.zoom = nextZoom;
        v.pan = nextPan;
        v.onZoomChange(nextZoom, nextPan);
        return;
      }

      if (e.target instanceof Element && e.target.closest('[data-canvas-controls]')) {
        return;
      }

      if (v.zoom > 1.001) {
        e.preventDefault();
        const nextPan = v.clampPan(
          {
            x: v.pan.x - deltaX,
            y: v.pan.y - deltaY,
          },
          v.zoom,
        );
        v.pan = nextPan;
        v.onPanChange(nextPan);
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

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
    const r = Math.max(1, radiusPx);
    layerVisible.current = true;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = r * 2;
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
      ctx.arc(x0, y0, r, 0, Math.PI * 2);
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

  // The loupe is a small, transient crop of the on-screen canvas. It is never
  // copied to the repair mask, exported, persisted or sent to a service.
  function showLoupe(pt: { x: number; y: number }) {
    const loupe = loupeRef.current;
    const source = canvasRef.current;
    const stage = stageRef.current;
    if (!loupe || !source || !stage) return;
    const g = loupe.getContext('2d');
    if (!g) return;
    const side = loupe.width;
    const area = Math.max(14, 44 * W / dispW);
    const screenX = (stage.clientWidth - dispW) / 2 + pan.x + pt.x * dispW / W;
    loupe.style.left = screenX > stage.clientWidth * 0.5 ? '12px' : 'auto';
    loupe.style.right = screenX > stage.clientWidth * 0.5 ? 'auto' : '12px';
    loupe.style.top = (topInset + 5) + 'px';
    g.fillStyle = '#233931';
    g.fillRect(0, 0, side, side);
    g.drawImage(source, pt.x - area/2, pt.y - area/2, area, area, 0, 0, side, side);
    g.beginPath();
    g.arc(side/2, side/2, effectiveTool === 'rect' ? 6 : Math.min(side/2-4, radiusPx*side/area), 0, Math.PI*2);
    g.strokeStyle = '#102e23';
    g.lineWidth = 5;
    g.stroke();
    g.lineWidth = 2.5;
    g.strokeStyle = '#fff';
    g.stroke();
    loupe.hidden = false;
  }

  function cancelTouchMark() {
    if (loupeRef.current) loupeRef.current.hidden = true;
    const previous = preStrokeMaskRef.current;
    if (strokeActive.current && previous && previous.length === mask.length) {
      mask.set(previous);
      rebuildMaskLayer();
      renderCanvas();
    }
    strokeActive.current = false;
    strokeSnapshotted.current = false;
    preStrokeMaskRef.current = null;
    lastImgPt.current = null;
    rectStart.current = null;
    setDraftRect(null);
  }

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (locked || splitDragging.current) return;
    if (e.target instanceof Element && e.target.closest('[data-canvas-controls]')) return;

    // Track multi-touch pinch gestures
    if (e.pointerType === 'touch') {
      activeTouches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activeTouches.current.size === 2) {
        // A first touch can become a pinch. Restore the pixels and leave undo/redo unchanged.
        cancelTouchMark();
        const pts = Array.from(activeTouches.current.values());
        pinchStart.current = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y),
          zoom,
        };
        return;
      }
    }

    if (!e.isPrimary) return;

    // Middle mouse button or Spacebar -> pan canvas
    if (e.button === 1 || spacePanRef.current || effectiveTool === 'pan') {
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

    // A pending paid job owns the current photo until recovered/dismissed.
    // Viewing, split comparison and pan remain available, but no new marks.
    if (selectionLocked || e.target !== canvasRef.current) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    // If user attempts to erase when no mask exists yet, show helpful hint and avoid no-op history
    if (effectiveTool === 'eraser' && !selectedPixels) {
      onEmptyEraseAttempt?.();
      return;
    }

    // If user starts marking while viewing split comparison, jump to repaired view so mask aligns clearly
    if (repairedCanvas && compare < 100) {
      onCompareChange(100);
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = clientToImage(e.clientX, e.clientY);

    if (effectiveTool === 'rect') {
      rectStart.current = pt;
      if (e.pointerType === 'touch') showLoupe(pt);
      setDraftRect(boxFromPoints(pt, pt));
      return;
    }

    // Brush or Eraser
    const mode: 'brush' | 'eraser' = effectiveTool === 'eraser' ? 'eraser' : 'brush';
    strokeActive.current = true;
    strokeModeRef.current = mode;
    strokeSnapshotted.current = false;
    lastImgPt.current = pt;

    if (mode === 'eraser') {
      preStrokeMaskRef.current = cloneMask(mask);
      const changed = paintBrushStroke(mask, W, H, pt.x, pt.y, pt.x, pt.y, radiusPx, 0);
      strokeDelta.current = -changed;
      if (changed > 0) {
        if (e.pointerType !== 'touch') {
          onStrokeStart(preStrokeMaskRef.current);
          preStrokeMaskRef.current = null;
        }
        strokeSnapshotted.current = true;
        paintLayerSegment(pt.x, pt.y, pt.x, pt.y, 'eraser');
        renderCanvas();
      }
    } else {
      const touch = e.pointerType === 'touch';
      preStrokeMaskRef.current = touch ? cloneMask(mask) : null;
      if (!touch) onStrokeStart();
      strokeSnapshotted.current = true;
      strokeDelta.current = paintBrushStroke(mask, W, H, pt.x, pt.y, pt.x, pt.y, radiusPx, 1);
      paintLayerSegment(pt.x, pt.y, pt.x, pt.y, 'brush');
      renderCanvas();
    }
    if (e.pointerType === 'touch') showLoupe(pt);
  };

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
      if (e.target instanceof Element && e.target.closest('[data-canvas-controls]')) {
        setCursorPos((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      } else {
        updateCursorOverlay(e.clientX, e.clientY);
      }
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
          onZoomChange(nextZoom, nextZoom <= 1.001 ? { x: 0, y: 0 } : clampPan(pan, nextZoom));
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
      onPanChange(clampPan({ x: panStart.current.panX + dx, y: panStart.current.panY + dy }, zoom));
      return;
    }

    if (!e.isPrimary || locked) return;

    if (rectStart.current) {
      const pt = clientToImage(e.clientX, e.clientY);
      if (e.pointerType === 'touch') showLoupe(pt);
      setDraftRect(boxFromPoints(rectStart.current, pt));
      return;
    }

    if (strokeActive.current && lastImgPt.current) {
      const pt = clientToImage(e.clientX, e.clientY);
      const mode = strokeModeRef.current;
      const val: 0 | 1 = mode === 'eraser' ? 0 : 1;
      const changed = paintBrushStroke(
        mask,
        W,
        H,
        lastImgPt.current.x,
        lastImgPt.current.y,
        pt.x,
        pt.y,
        radiusPx,
        val,
      );
      strokeDelta.current += val ? changed : -changed;
      if (mode === 'eraser') {
        if (changed > 0) {
          if (!strokeSnapshotted.current) {
            if (e.pointerType !== 'touch') {
              onStrokeStart(preStrokeMaskRef.current ?? undefined);
              preStrokeMaskRef.current = null;
            }
            strokeSnapshotted.current = true;
          }
          paintLayerSegment(lastImgPt.current.x, lastImgPt.current.y, pt.x, pt.y, 'eraser');
          renderCanvas();
        }
      } else {
        paintLayerSegment(lastImgPt.current.x, lastImgPt.current.y, pt.x, pt.y, 'brush');
        renderCanvas();
      }
      lastImgPt.current = pt;
      if (e.pointerType === 'touch') showLoupe(pt);
    }
  };

  const finishInteraction = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'touch') {
      if (loupeRef.current) loupeRef.current.hidden = true;
      if (e.type === 'pointercancel') cancelTouchMark();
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
        const changed = paintMaskRect(mask, W, H, box, 1);
        rebuildMaskLayer();
        renderCanvas();
        onMaskCommit(selectedPixels + changed, 'rect');
      }
      return;
    }

    if (strokeActive.current) {
      const mode = strokeModeRef.current;
      strokeActive.current = false;
      lastImgPt.current = null;
      if (strokeSnapshotted.current && preStrokeMaskRef.current && e.pointerType === 'touch') {
        onStrokeStart(preStrokeMaskRef.current);
      }
      preStrokeMaskRef.current = null;
      if (strokeSnapshotted.current) {
        strokeSnapshotted.current = false;
        rebuildMaskLayer();
        renderCanvas();
        onMaskCommit(selectedPixels + strokeDelta.current, mode);
      }
    }
  };

  const showBrushRing =
    !locked &&
    !selectionLocked &&
    cursorPos.visible &&
    (effectiveTool === 'brush' || effectiveTool === 'eraser') &&
    !isPanning;

  const stageCursor = locked
    ? 'wait'
    : effectiveTool === 'pan'
      ? isPanning
        ? 'grabbing'
        : 'grab'
      : selectionLocked
        ? 'default'
        : effectiveTool === 'rect'
          ? 'crosshair'
          : 'none';

  const showSplitOverlay = Boolean(repairedCanvas) && !holdingOriginal && compare < 100 && compare > 0;

  return (
    <div
      ref={stageRef}
      className="editor-stage"
      style={{
        cursor: stageCursor,
        touchAction: 'none',
        paddingTop: `${topInset}px`,
        paddingRight: `${padSide}px`,
        paddingBottom: `${padBottom}px`,
        paddingLeft: `${padSide}px`,
      }}
      onPointerDown={handleStagePointerDown}
      onPointerEnter={(e) => { pointerOverStageRef.current = !(e.target instanceof Element && e.target.closest('[data-canvas-controls]')); }}
      onPointerMove={(e) => {
        pointerOverStageRef.current = !(e.target instanceof Element && e.target.closest('[data-canvas-controls]'));
        handleStagePointerMove(e);
      }}
      onPointerUp={finishInteraction}
      onPointerCancel={finishInteraction}
      onPointerLeave={() => {
        pointerOverStageRef.current = false;
        setCursorPos((prev) => ({ ...prev, visible: false }));
      }}
    >
      {topControls && (
        <div
          ref={topControlsRef}
          className="editor-stage-topbar"
          data-canvas-controls=""
          onPointerDown={(e) => e.stopPropagation()}
          onPointerMove={(e) => {
            e.stopPropagation();
            pointerOverStageRef.current = false;
            setCursorPos((prev) => (prev.visible ? { ...prev, visible: false } : prev));
          }}
          onPointerUp={(e) => e.stopPropagation()}
          onPointerCancel={(e) => e.stopPropagation()}
        >
          {topControls}
        </div>
      )}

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
              <StudioIcon name="chevrons-left-right" size={18}/>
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

      {stageNotice && !locked && (
        <div
          className="editor-stage-toast"
          role="status"
          aria-live="polite"
          data-stage-notice=""
          onPointerDown={(e) => e.stopPropagation()}
        >
          {stageNotice}
        </div>
      )}

      <canvas ref={loupeRef} className="touch-loupe" width={208} height={208} hidden aria-hidden="true" />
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
            {canCancel ? (
              <button type="button" className="quiet" onClick={onCancelRepair}>Cancel</button>
            ) : (
              <p className="editor-cloud-wait">{cloudWaitMessage}</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
