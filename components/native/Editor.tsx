'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAccount } from '../AccountArea';
import { EditorCanvas, type EditorTool } from './PhotoView';
import {
  acceptPhotos,
  clamp,
  cloneMask,
  countMaskPixels,
  createMask,
  decodePhoto,
  exportCanvasBlob,
  imageToCanvas,
  imageToSizedCanvas,
  inpaintCanvasAsync,
  paintFirst,
  prepareAiImageDataUrl,
  type ExportFormat,
} from './photo';

type Phase = 'empty' | 'loading' | 'ready' | 'invalid' | 'running' | 'success';
type AiTier = 'standard' | 'pro_hd';
type RunMode = 'local' | 'ai_standard' | 'ai_pro_hd' | 'ai_upscale' | null;
type ProHdStage = 'queued' | 'removing' | 'upscaling';

type AiTierConfig = {
  credits: number;
  model: string;
  includesHd?: boolean;
};

type CreditPack = {
  id: string;
  name: string;
  credits: number;
  priceUsd: number;
};

type AiStatus = {
  configured: boolean;
  signedIn: boolean;
  balance: number;
  signupCredits: number;
  tiers: {
    standard: AiTierConfig;
    pro_hd: AiTierConfig;
    upscale: AiTierConfig;
  };
  packs: CreditPack[];
  globalLimited: boolean;
};

const DEFAULT_TIERS: AiStatus['tiers'] = {
  standard: { credits: 1, model: 'fal-ai/flux-2/turbo/edit' },
  pro_hd: { credits: 3, model: 'fal-ai/flux-pro/kontext', includesHd: true },
  upscale: { credits: 1, model: 'fal-ai/recraft/upscale/crisp' },
};

const DEFAULT_PACKS: CreditPack[] = [
  { id: 'starter', name: 'Starter', credits: 50, priceUsd: 4.99 },
  { id: 'value', name: 'Value', credits: 150, priceUsd: 9.99 },
  { id: 'pro', name: 'Pro Pack', credits: 500, priceUsd: 24.99 },
];

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

type HistorySnapshot = {
  canvas: HTMLCanvasElement | null;
  mask: Uint8Array;
  repairCount: number;
};

const DEFAULT_QUALITY: Record<ExportFormat, number> = {
  png: 100,
  jpeg: 92,
  webp: 90,
};

function maxHistoryForImage(w: number, h: number): number {
  const mp = (w * h) / 1_000_000;
  if (mp > 10) return 8;
  if (mp > 4) return 14;
  return 24;
}

function formatCredits(n: number): string {
  return `${n} ${n === 1 ? 'credit' : 'credits'}`;
}

export default function Editor() {
  const [phase, setPhase] = useState<Phase>('empty');
  const [message, say] = useState('No photo loaded.');
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [fileName, setFileName] = useState<string>('repaired-photo');
  const [example, setExample] = useState(false);

  // Working repair canvas & mask state
  const [repairedCanvas, setRepairedCanvas] = useState<HTMLCanvasElement | null>(null);
  const [repairCount, setRepairCount] = useState(0);
  const maskRef = useRef<Uint8Array>(new Uint8Array(0));
  const [maskRevision, setMaskRevision] = useState(0);
  const [selectedPixels, setSelectedPixels] = useState(0);

  // Undo / Redo stacks
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);

  // Tool & viewport controls
  const [tool, setTool] = useState<EditorTool>('brush');
  const [brushSize, setBrushSize] = useState(28);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  // Comparison controls
  const [compare, setCompare] = useState(100);
  const [holdingOriginal, setHoldingOriginal] = useState(false);

  // Export controls
  const [exportFormat, setExportFormat] = useState<ExportFormat>('png');
  const [exportQuality, setExportQuality] = useState<number>(92);
  const [saved, setSaved] = useState(false);

  // Progress & cancellation
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const [runMode, setRunMode] = useState<RunMode>(null);
  const [proHdStage, setProHdStage] = useState<ProHdStage>('queued');
  const abortRef = useRef<AbortController | null>(null);
  const generation = useRef(0);

  // AI Credits, multi-tier selector & prompts
  const account = useAccount();
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const [aiTier, setAiTier] = useState<AiTier>('standard');
  const [showAiSignIn, setShowAiSignIn] = useState(false);
  const [insufficientNotice, setInsufficientNotice] = useState<{
    required: number;
    balance: number;
    actionLabel: string;
  } | null>(null);
  const [returnPath, setReturnPath] = useState('/');

  const fetchAiStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/ai/status', {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`status_${res.status}`);
      const data = (await res.json()) as Partial<AiStatus>;
      const balance = typeof data.balance === 'number' ? data.balance : 0;
      setAiStatus({
        configured: Boolean(data.configured),
        signedIn: Boolean(data.signedIn),
        balance,
        signupCredits:
          typeof data.signupCredits === 'number' && data.signupCredits > 0
            ? data.signupCredits
            : 3,
        tiers: {
          standard: data.tiers?.standard ?? DEFAULT_TIERS.standard,
          pro_hd: data.tiers?.pro_hd ?? DEFAULT_TIERS.pro_hd,
          upscale: data.tiers?.upscale ?? DEFAULT_TIERS.upscale,
        },
        packs: Array.isArray(data.packs) && data.packs.length > 0 ? data.packs : DEFAULT_PACKS,
        globalLimited: Boolean(data.globalLimited),
      });
      if (data.signedIn) {
        setShowAiSignIn(false);
      }
      setInsufficientNotice((prev) => (prev && balance >= prev.required ? null : prev));
    } catch {
      setAiStatus((prev) =>
        prev ?? {
          configured: false,
          signedIn: false,
          balance: 0,
          signupCredits: 3,
          tiers: DEFAULT_TIERS,
          packs: DEFAULT_PACKS,
          globalLimited: false,
        },
      );
    }
  }, []);

  useEffect(() => {
    setReturnPath(`${window.location.pathname}${window.location.search}` || '/');
    void fetchAiStatus();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void fetchAiStatus();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, [fetchAiStatus]);

  useEffect(() => {
    if (account.status !== 'loading') {
      void fetchAiStatus();
    }
  }, [account.status, fetchAiStatus]);

  // Refs to latest mutable state for stable callbacks & keyboard shortcuts
  const stateRef = useRef({
    phase,
    image,
    repairedCanvas,
    repairCount,
    undoStack,
    redoStack,
    tool,
    brushSize,
  });
  stateRef.current = {
    phase,
    image,
    repairedCanvas,
    repairCount,
    undoStack,
    redoStack,
    tool,
    brushSize,
  };

  const pushUndoSnapshot = useCallback(() => {
    const s = stateRef.current;
    if (!s.image) return;
    const limit = maxHistoryForImage(s.image.naturalWidth, s.image.naturalHeight);
    const snap: HistorySnapshot = {
      canvas: s.repairedCanvas,
      mask: cloneMask(maskRef.current),
      repairCount: s.repairCount,
    };
    setUndoStack((prev) => [...prev.slice(-(limit - 1)), snap]);
    setRedoStack([]);
  }, []);

  const load = useCallback(async (file?: File, demo = false) => {
    abortRef.current?.abort();
    abortRef.current = null;
    const id = ++generation.current;
    setImage(null);
    setRepairedCanvas(null);
    setRepairCount(0);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedPixels(0);
    setCompare(100);
    setHoldingOriginal(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSaved(false);
    setShowAiSignIn(false);
    setInsufficientNotice(null);
    setRunMode(null);
    setExample(demo);
    maskRef.current = new Uint8Array(0);

    if (!file && !demo) {
      setPhase('empty');
      say('No photo loaded.');
      return;
    }

    setPhase('loading');
    say('Opening photo…');

    try {
      let blob: Blob | undefined = file;
      if (demo) {
        const r = await fetch('/images/coffee-example.jpg');
        if (!r.ok) throw Error('Example fetch failed');
        blob = await r.blob();
        setFileName('coffee-example-repaired');
      } else if (file) {
        const base = file.name.replace(/\.[^.]+$/, '').trim();
        setFileName(base ? `${base}-repaired` : 'repaired-photo');
      }
      const img = await decodePhoto(blob!);
      if (id !== generation.current) return;
      maskRef.current = createMask(img.naturalWidth, img.naturalHeight);
      setMaskRevision((r) => r + 1);
      setImage(img);
      setPhase('ready');
      say(
        demo
          ? 'Brush over or draw a rectangle around the diamond mark in the upper left, then click Remove watermark — or try one-click AI Auto Remove above.'
          : 'Brush over a watermark for free Local Manual Mode, or use one-click AI Auto Remove & HD Upscale above.',
      );
    } catch {
      if (id === generation.current) {
        setPhase('invalid');
        say('Could not read this photo. Try a JPEG, PNG, or WebP file.');
      }
    }
  }, []);

  // Clipboard paste support
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const f = event.clipboardData?.files[0];
      if (f) {
        event.preventDefault();
        void load(f);
      }
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [load]);

  const handleUndo = useCallback(() => {
    const s = stateRef.current;
    if (!s.image || s.phase === 'running' || s.undoStack.length === 0) return;
    const prevSnap = s.undoStack[s.undoStack.length - 1];
    const currentSnap: HistorySnapshot = {
      canvas: s.repairedCanvas,
      mask: cloneMask(maskRef.current),
      repairCount: s.repairCount,
    };
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-23), currentSnap]);
    maskRef.current = cloneMask(prevSnap.mask);
    setRepairedCanvas(prevSnap.canvas);
    setRepairCount(prevSnap.repairCount);
    setSelectedPixels(countMaskPixels(prevSnap.mask));
    setMaskRevision((r) => r + 1);
    setCompare(100);
    setPhase(prevSnap.canvas ? 'success' : 'ready');
    say('Undid last step.');
  }, []);

  const handleRedo = useCallback(() => {
    const s = stateRef.current;
    if (!s.image || s.phase === 'running' || s.redoStack.length === 0) return;
    const nextSnap = s.redoStack[s.redoStack.length - 1];
    const currentSnap: HistorySnapshot = {
      canvas: s.repairedCanvas,
      mask: cloneMask(maskRef.current),
      repairCount: s.repairCount,
    };
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-23), currentSnap]);
    maskRef.current = cloneMask(nextSnap.mask);
    setRepairedCanvas(nextSnap.canvas);
    setRepairCount(nextSnap.repairCount);
    setSelectedPixels(countMaskPixels(nextSnap.mask));
    setMaskRevision((r) => r + 1);
    setCompare(100);
    setPhase(nextSnap.canvas ? 'success' : 'ready');
    say('Redid step.');
  }, []);

  // Keyboard shortcuts: Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, tool hotkeys B/E/R/H, brush [ / ]
  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const s = stateRef.current;
      if (!s.image || s.phase === 'running') return;

      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (isEditable(e.target) || mod || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'b') setTool('brush');
      else if (key === 'e') setTool('eraser');
      else if (key === 'r') setTool('rect');
      else if (key === 'h') setTool('pan');
      else if (e.key === '[') setBrushSize((prev) => clamp(prev - 4, 8, 80));
      else if (e.key === ']') setBrushSize((prev) => clamp(prev + 4, 8, 80));
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo]);

  const handleClearSelection = useCallback(() => {
    if (!image || phase === 'running' || selectedPixels === 0) return;
    pushUndoSnapshot();
    maskRef.current = createMask(image.naturalWidth, image.naturalHeight);
    setSelectedPixels(0);
    setMaskRevision((r) => r + 1);
    say('Selection cleared.');
  }, [image, phase, selectedPixels, pushUndoSnapshot]);

  const handleResetOriginal = useCallback(() => {
    if (!image || phase === 'running' || (!repairedCanvas && selectedPixels === 0)) return;
    pushUndoSnapshot();
    maskRef.current = createMask(image.naturalWidth, image.naturalHeight);
    setRepairedCanvas(null);
    setRepairCount(0);
    setSelectedPixels(0);
    setCompare(100);
    setHoldingOriginal(false);
    setMaskRevision((r) => r + 1);
    setPhase('ready');
    say('Reset to original photo.');
  }, [image, phase, repairedCanvas, selectedPixels, pushUndoSnapshot]);

  const handleRepair = useCallback(async () => {
    if (!image || phase === 'running' || selectedPixels === 0) return;
    const id = generation.current;
    const maskCopy = cloneMask(maskRef.current);
    const source = repairedCanvas ?? image;

    pushUndoSnapshot();
    const controller = new AbortController();
    abortRef.current = controller;

    setPhase('running');
    setRunMode('local');
    setProgress(0.02);
    setProgressLabel('Analyzing surrounding texture…');
    say('Repairing selected pixels…');

    await paintFirst();
    if (id !== generation.current || controller.signal.aborted) return;

    try {
      const nextCanvas = await inpaintCanvasAsync(source, maskCopy, {
        signal: controller.signal,
        maskSize: { w: image.naturalWidth, h: image.naturalHeight },
        onProgress: (p, stage) => {
          if (id === generation.current) {
            setProgress(p);
            setProgressLabel(stage);
          }
        },
      });
      if (id !== generation.current) return;

      abortRef.current = null;
      setRunMode(null);
      maskRef.current = createMask(image.naturalWidth, image.naturalHeight);
      setRepairedCanvas(nextCanvas);
      setRepairCount((c) => c + 1);
      setSelectedPixels(0);
      setMaskRevision((r) => r + 1);
      setCompare(100);
      setHoldingOriginal(false);
      setProgress(1);
      setPhase('success');
      say('Repair complete. Compare with the original, select another mark to keep editing, or download your photo.');
    } catch (err) {
      if (id !== generation.current) return;
      abortRef.current = null;
      setRunMode(null);
      setUndoStack((prev) => prev.slice(0, -1));
      setPhase(repairedCanvas ? 'success' : 'ready');
      if (err instanceof DOMException && err.name === 'AbortError') {
        say('Repair cancelled.');
      } else {
        say('Cannot repair this area. Make sure surrounding unmasked pixels remain visible.');
      }
    }
  }, [image, phase, selectedPixels, repairedCanvas, pushUndoSnapshot]);

  const runAiTask = useCallback(
    async (opts: {
      mode: 'ai_standard' | 'ai_pro_hd' | 'ai_upscale';
      endpoint: string;
      tier?: AiTier;
      maxSide: number;
      requiredCredits: number;
      actionLabel: string;
      preserveHdDimensions: boolean;
    }) => {
      if (!image || phase === 'running') return;

      if (!aiStatus?.configured) {
        say('Cloud AI tools are not enabled yet. Free Local Manual Mode below is ready right now.');
        return;
      }

      if (!aiStatus.signedIn) {
        setShowAiSignIn(true);
        say(
          `Sign in with Google to claim ${formatCredits(aiStatus.signupCredits)} free, or use unlimited free Local Manual Mode below.`,
        );
        return;
      }

      if (aiStatus.globalLimited) {
        say('Daily AI service capacity has been reached. Try again tomorrow, or use free Local Manual Mode below.');
        return;
      }

      if (aiStatus.balance < opts.requiredCredits) {
        setInsufficientNotice({
          required: opts.requiredCredits,
          balance: aiStatus.balance,
          actionLabel: opts.actionLabel,
        });
        say(
          `${opts.actionLabel} requires ${formatCredits(opts.requiredCredits)}, and you have ${formatCredits(aiStatus.balance)} left. Get more credits on the pricing page or use free Local Manual Mode.`,
        );
        return;
      }

      const id = generation.current;
      const source = repairedCanvas ?? image;
      pushUndoSnapshot();
      const controller = new AbortController();
      abortRef.current = controller;

      setShowAiSignIn(false);
      setInsufficientNotice(null);
      setPhase('running');
      setRunMode(opts.mode);
      setProHdStage('queued');
      setProgress(0.08);
      setProgressLabel(
        opts.mode === 'ai_upscale' ? 'Preparing image for HD Upscale…' : 'Preparing image for AI…',
      );
      say(`Preparing image for ${opts.actionLabel}…`);

      await paintFirst();
      if (id !== generation.current || controller.signal.aborted) return;

      try {
        const imageDataUrl = prepareAiImageDataUrl(source, opts.maxSide);
        if (id !== generation.current || controller.signal.aborted) return;

        setProgress(0.16);
        setProgressLabel('Queued…');

        const payloadBody = opts.tier ? { imageDataUrl, tier: opts.tier } : { imageDataUrl };
        const submitRes = await fetch(opts.endpoint, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(payloadBody),
          signal: controller.signal,
        });

        const submitData = (await submitRes.json().catch(() => ({}))) as {
          jobId?: string;
          status?: string;
          stage?: string;
          balance?: number;
          required?: number;
          error?: string;
          globalLimited?: boolean;
        };

        if (!submitRes.ok || !submitData.jobId) {
          if (submitRes.status === 401) {
            setShowAiSignIn(true);
            void fetchAiStatus();
            throw new Error('Please sign in with Google to use AI watermark removal and HD upscale.');
          }
          if (submitRes.status === 402 || submitData.error === 'insufficient_credits') {
            const nextBal = typeof submitData.balance === 'number' ? submitData.balance : aiStatus.balance;
            const req = typeof submitData.required === 'number' ? submitData.required : opts.requiredCredits;
            setAiStatus((prev) => (prev ? { ...prev, balance: nextBal } : prev));
            setInsufficientNotice({ required: req, balance: nextBal, actionLabel: opts.actionLabel });
            throw new Error(
              `${opts.actionLabel} needs ${formatCredits(req)}, and you have ${formatCredits(nextBal)} left. Visit Pricing for credit packs or use free Local Manual Mode.`,
            );
          }
          if (submitRes.status === 503 && submitData.error === 'ai_not_configured') {
            void fetchAiStatus();
            throw new Error('Cloud AI tools are not enabled yet. Free Local Manual Mode is ready below.');
          }
          if (submitRes.status === 429) {
            void fetchAiStatus();
            throw new Error(
              'Daily AI service capacity has been reached. Try again tomorrow, or use free Local Manual Mode below.',
            );
          }
          if (submitRes.status === 413) {
            throw new Error('Image is too large for AI upload. Try a smaller photo or use Local Manual Mode.');
          }
          throw new Error(`Could not start ${opts.actionLabel} right now. Please retry or use Local Manual Mode.`);
        }

        if (typeof submitData.balance === 'number') {
          setAiStatus((prev) => (prev ? { ...prev, balance: submitData.balance! } : prev));
        }

        const jobId = submitData.jobId;
        let progressVal = 0.22;
        setProgress(progressVal);
        setProgressLabel('Queued…');
        say(`Queued for ${opts.actionLabel}…`);

        let transientErrors = 0;
        let completedImageUrl = '';
        let hdFallback = false;

        const maxPolls = opts.mode === 'ai_pro_hd' ? 140 : 90;
        for (let attempt = 0; attempt < maxPolls; attempt += 1) {
          await sleepWithSignal(1400, controller.signal);
          if (id !== generation.current || controller.signal.aborted) return;

          const pollRes = await fetch(`/api/ai/jobs/${encodeURIComponent(jobId)}`, {
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
            cache: 'no-store',
            signal: controller.signal,
          });

          const pollData = (await pollRes.json().catch(() => ({}))) as {
            status?: string;
            stage?: string;
            imageUrl?: string;
            error?: string;
            refunded?: boolean;
            hdFallback?: boolean;
            balance?: number;
            queuePosition?: number;
          };

          if (typeof pollData.balance === 'number') {
            setAiStatus((prev) => (prev ? { ...prev, balance: pollData.balance! } : prev));
          }

          if (!pollRes.ok) {
            if (pollRes.status >= 500 && transientErrors < 3) {
              transientErrors += 1;
              continue;
            }
            void fetchAiStatus();
            throw new Error('AI processing failed. Any unused credits are refunded automatically.');
          }
          transientErrors = 0;

          const status = String(pollData.status || '').toUpperCase();
          const stage = String(pollData.stage || '').toLowerCase();

          if (status === 'COMPLETED' && pollData.imageUrl) {
            completedImageUrl = pollData.imageUrl;
            hdFallback = Boolean(pollData.hdFallback);
            break;
          }

          if (status === 'FAILED' || status === 'CANCELLED') {
            void fetchAiStatus();
            throw new Error(
              pollData.refunded
                ? `${opts.actionLabel} did not complete, and your credits were automatically refunded. You can retry or use Local Manual Mode.`
                : `${opts.actionLabel} did not complete. Please retry or use Local Manual Mode.`,
            );
          }

          if (status === 'ENHANCING_HD' || stage === 'upscaling') {
            setProHdStage('upscaling');
            progressVal = Math.min(0.91, Math.max(progressVal + 0.05, opts.mode === 'ai_pro_hd' ? 0.65 : 0.45));
            setProgress(progressVal);
            setProgressLabel('Enhancing to HD…');
            say('Enhancing to HD…');
          } else if (status === 'IN_PROGRESS') {
            setProHdStage('removing');
            progressVal = Math.min(
              opts.mode === 'ai_pro_hd' ? 0.6 : 0.88,
              Math.max(progressVal + 0.06, 0.38),
            );
            setProgress(progressVal);
            setProgressLabel('Removing watermark…');
            say('Removing watermark…');
          } else {
            setProHdStage('queued');
            progressVal = Math.min(0.34, progressVal + 0.03);
            setProgress(progressVal);
            setProgressLabel(
              typeof pollData.queuePosition === 'number' && pollData.queuePosition > 0
                ? `Queued (#${pollData.queuePosition + 1})…`
                : 'Queued…',
            );
          }
        }

        if (!completedImageUrl) {
          void fetchAiStatus();
          throw new Error(`${opts.actionLabel} timed out. Please try again or use Local Manual Mode.`);
        }

        setProgress(0.94);
        setProgressLabel('Loading finished photo…');

        const imgRes = await fetch(completedImageUrl, {
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!imgRes.ok) {
          throw new Error('Could not load the processed AI image. Please retry.');
        }
        const blob = await imgRes.blob();
        const decoded = await decodePhoto(blob);
        if (id !== generation.current || controller.signal.aborted) return;

        const nextCanvas =
          opts.preserveHdDimensions && !hdFallback
            ? imageToCanvas(decoded)
            : decoded.naturalWidth > image.naturalWidth || decoded.naturalHeight > image.naturalHeight
              ? imageToCanvas(decoded)
              : imageToSizedCanvas(decoded, image.naturalWidth, image.naturalHeight);

        abortRef.current = null;
        setRunMode(null);
        maskRef.current = createMask(image.naturalWidth, image.naturalHeight);
        setRepairedCanvas(nextCanvas);
        setRepairCount((c) => c + 1);
        setSelectedPixels(0);
        setMaskRevision((r) => r + 1);
        setCompare(100);
        setHoldingOriginal(false);
        setProgress(1);
        setPhase('success');

        if (hdFallback) {
          say(
            'Watermark removed! The HD upscale step was unavailable, so 1 credit was automatically refunded. Compare, touch up locally, or download.',
          );
        } else if (opts.mode === 'ai_pro_hd') {
          say(
            `Pro HD removal and upscale complete (${nextCanvas.width} × ${nextCanvas.height} px). Compare before and after, touch up with the local brush, or download.`,
          );
        } else if (opts.mode === 'ai_upscale') {
          say(
            `HD Upscale complete (${nextCanvas.width} × ${nextCanvas.height} px). Compare before and after or download your HD photo.`,
          );
        } else {
          say(
            'AI Standard removal complete. Compare before and after, touch up any details with the local brush, or download your photo.',
          );
        }
        void fetchAiStatus();
      } catch (err) {
        if (id !== generation.current) return;
        abortRef.current = null;
        setRunMode(null);
        setUndoStack((prev) => prev.slice(0, -1));
        setPhase(repairedCanvas ? 'success' : 'ready');
        if (err instanceof DOMException && err.name === 'AbortError') {
          say(`${opts.actionLabel} cancelled.`);
          void fetchAiStatus();
        } else if (err instanceof Error && err.message) {
          say(err.message);
        } else {
          say(`${opts.actionLabel} could not finish. Please retry or use Local Manual Mode below.`);
        }
      }
    },
    [image, phase, aiStatus, repairedCanvas, pushUndoSnapshot, fetchAiStatus],
  );

  const handleAiAutoRemove = useCallback(() => {
    const standardCost = aiStatus?.tiers.standard.credits ?? 1;
    const proCost = aiStatus?.tiers.pro_hd.credits ?? 3;
    if (aiTier === 'pro_hd') {
      void runAiTask({
        mode: 'ai_pro_hd',
        endpoint: '/api/ai/remove-watermark',
        tier: 'pro_hd',
        maxSide: 2048,
        requiredCredits: proCost,
        actionLabel: 'Pro HD Auto Remove',
        preserveHdDimensions: true,
      });
    } else {
      void runAiTask({
        mode: 'ai_standard',
        endpoint: '/api/ai/remove-watermark',
        tier: 'standard',
        maxSide: 1024,
        requiredCredits: standardCost,
        actionLabel: 'Standard Auto Remove',
        preserveHdDimensions: false,
      });
    }
  }, [aiTier, aiStatus, runAiTask]);

  const handleAiUpscale = useCallback(() => {
    const upscaleCost = aiStatus?.tiers.upscale.credits ?? 1;
    void runAiTask({
      mode: 'ai_upscale',
      endpoint: '/api/ai/upscale',
      maxSide: 2048,
      requiredCredits: upscaleCost,
      actionLabel: 'HD Upscale',
      preserveHdDimensions: true,
    });
  }, [aiStatus, runAiTask]);

  const handleCancelRepair = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const handleFormatChange = (next: ExportFormat) => {
    setExportFormat(next);
    if (next === 'jpeg') setExportQuality(DEFAULT_QUALITY.jpeg);
    else if (next === 'webp') setExportQuality(DEFAULT_QUALITY.webp);
  };

  const handleDownload = async () => {
    if (!repairedCanvas || !image) return;
    const id = generation.current;
    const ext = exportFormat === 'jpeg' ? 'jpg' : exportFormat;
    const quality = exportFormat === 'png' ? 1 : exportQuality / 100;
    try {
      const blob = await exportCanvasBlob(repairedCanvas, exportFormat, quality);
      if (id !== generation.current) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileName}.${ext}`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setSaved(true);
      say(
        `${exportFormat.toUpperCase()} download started (${repairedCanvas.width} × ${repairedCanvas.height} px).`,
      );
    } catch {
      say(`Could not create the ${exportFormat.toUpperCase()} file. Please retry.`);
    }
  };

  const handleZoomStep = (delta: number) => {
    setZoom((prev) => {
      const next = clamp(Math.round((prev + delta) * 100) / 100, 0.5, 4);
      if (next <= 1.01) setPan({ x: 0, y: 0 });
      return next;
    });
  };

  const handleFit = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const handleZoomChange = useCallback((nextZoom: number, nextPan?: { x: number; y: number }) => {
    setZoom(nextZoom);
    if (nextPan) setPan(nextPan);
  }, []);

  const handleMaskCommit = useCallback((count: number) => {
    setSelectedPixels(count);
    say(
      count > 0
        ? 'Selection updated. Add more areas or click Remove watermark.'
        : 'Selection cleared.',
    );
  }, []);

  const isRunning = phase === 'running';
  const isAiRemoving = isRunning && (runMode === 'ai_standard' || runMode === 'ai_pro_hd');
  const isAiUpscaling = isRunning && runMode === 'ai_upscale';
  const isLocalRunning = isRunning && runMode === 'local';
  const canUndo = undoStack.length > 0 && !isRunning;
  const canRedo = redoStack.length > 0 && !isRunning;
  const canReset = (Boolean(repairedCanvas) || selectedPixels > 0) && !isRunning;

  const outputW = repairedCanvas ? repairedCanvas.width : image?.naturalWidth ?? 0;
  const outputH = repairedCanvas ? repairedCanvas.height : image?.naturalHeight ?? 0;
  const isHdOutput = Boolean(
    image &&
      repairedCanvas &&
      (repairedCanvas.width > image.naturalWidth || repairedCanvas.height > image.naturalHeight),
  );
  const dimsText = image ? `${outputW} × ${outputH} px${isHdOutput ? ' (HD)' : ''}` : '';

  const aiConfigured = Boolean(aiStatus?.configured);
  const aiSignedIn = Boolean(aiStatus?.signedIn);
  const aiBalance = aiStatus?.balance ?? 0;
  const signupCredits = aiStatus?.signupCredits ?? 3;
  const standardCost = aiStatus?.tiers.standard.credits ?? 1;
  const proCost = aiStatus?.tiers.pro_hd.credits ?? 3;
  const upscaleCost = aiStatus?.tiers.upscale.credits ?? 1;
  const selectedTierCost = aiTier === 'pro_hd' ? proCost : standardCost;
  const aiGlobalLimited = Boolean(aiStatus?.globalLimited);

  const aiControlsLocked = isRunning || !aiStatus || !aiConfigured || aiGlobalLimited;
  const showLowCreditBanner =
    aiConfigured &&
    aiSignedIn &&
    !aiGlobalLimited &&
    (Boolean(insufficientNotice) || aiBalance < selectedTierCost);
  const googleSignInHref = `/api/auth/google/start?returnTo=${encodeURIComponent(returnPath || '/')}`;

  return (
    <section
      id="tool"
      className="workspace editor-workspace"
      data-capability="repair-photo"
      data-operation="repair-photo"
      data-tool="repair-photo"
      data-state={phase}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const f = e.dataTransfer.files[0];
        if (f) void load(f);
      }}
    >
      <div className="editor-top-row">
        <label className="file-picker-label">
          <span>Open a photo</span>
          <input
            data-tool-input="photo"
            name="photo"
            type="file"
            accept={acceptPhotos}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void load(f);
            }}
          />
        </label>
        {!image && (
          <button type="button" className="quiet" onClick={() => void load(undefined, true)}>
            Try an example
          </button>
        )}
        {image && (
          <div className="editor-dims" aria-label="Photo dimensions">
            <span>{dimsText}</span>
            {repairCount > 0 && (
              <span className="pill-badge">
                {repairCount} {repairCount === 1 ? 'edit' : 'edits'}
              </span>
            )}
            {selectedPixels > 0 && (
              <span className="pill-badge pill-badge-mask">
                {selectedPixels.toLocaleString('en-US')} px selected
              </span>
            )}
          </div>
        )}
      </div>

      {!image && (
        <p className="editor-intro">
          Choose, drop, or paste a JPEG, PNG, or WebP photo. Use unlimited free Local Manual Mode
          (0 credits, on-device) or one-click AI Auto Remove (Standard 1 credit, Pro HD 3 credits)
          and HD Upscale (1 credit).
        </p>
      )}

      {example && (
        <p className="credit">
          Example:{' '}
          <a href="https://commons.wikimedia.org/wiki/File:Coffee_cup.jpg">Coffee cup by Egien</a> ·{' '}
          <a href="https://creativecommons.org/licenses/by/2.5/">CC BY 2.5</a>. Resized with a
          practice mark added.
        </p>
      )}

      {image && (
        <>
          <div className="ai-auto-panel" data-ai-auto-panel="" data-ai-configured={String(aiConfigured)}>
            <div className="ai-auto-header">
              <div className="ai-auto-heading">
                <span className="ai-auto-title">AI Auto Remove &amp; HD</span>
                {aiStatus === null ? (
                  <span className="pill-badge ai-pill-muted" data-ai-credits-badge="">
                    Checking credits…
                  </span>
                ) : !aiConfigured ? (
                  <span className="pill-badge ai-pill-muted" data-ai-credits-badge="">
                    Coming soon
                  </span>
                ) : !aiSignedIn ? (
                  <span className="pill-badge" data-ai-credits-badge="">
                    {formatCredits(signupCredits)} free with Google
                  </span>
                ) : aiGlobalLimited ? (
                  <span className="pill-badge ai-pill-warn" data-ai-credits-badge="">
                    Daily capacity reached
                  </span>
                ) : (
                  <span
                    className={`pill-badge ${aiBalance <= 0 ? 'ai-pill-warn' : ''}`}
                    data-ai-credits-badge=""
                  >
                    {formatCredits(aiBalance)} left
                  </span>
                )}
              </div>

              {aiConfigured && (
                <div className="ai-header-links">
                  {!aiSignedIn ? (
                    <a href={googleSignInHref} className="ai-inline-link" data-ai-google-signin="">
                      Sign in for {signupCredits} free credits
                    </a>
                  ) : (
                    <a href="/pricing/" className="ai-inline-link">
                      Get credit packs
                    </a>
                  )}
                </div>
              )}
            </div>

            <div className="ai-controls-grid">
              <div
                className="ai-tier-selector"
                role="radiogroup"
                aria-label="AI removal quality tier"
                data-ai-tier-selector=""
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={aiTier === 'standard'}
                  data-ai-tier="standard"
                  disabled={isRunning}
                  className={`ai-tier-option ${aiTier === 'standard' ? 'is-selected' : ''}`}
                  onClick={() => {
                    setAiTier('standard');
                    setInsufficientNotice(null);
                  }}
                >
                  <span className="ai-tier-top">
                    <strong>Standard</strong>
                    <span className="ai-tier-cost">{formatCredits(standardCost)}</span>
                  </span>
                  <span className="ai-tier-desc">Fast watermark removal + clarity (up to 1024 px)</span>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={aiTier === 'pro_hd'}
                  data-ai-tier="pro_hd"
                  disabled={isRunning}
                  className={`ai-tier-option ${aiTier === 'pro_hd' ? 'is-selected' : ''}`}
                  onClick={() => {
                    setAiTier('pro_hd');
                    setInsufficientNotice(null);
                  }}
                >
                  <span className="ai-tier-top">
                    <strong>Pro HD</strong>
                    <span className="ai-tier-cost">{formatCredits(proCost)}</span>
                  </span>
                  <span className="ai-tier-desc">
                    Complex watermarks + true HD upscale (up to 2048 px)
                  </span>
                </button>
              </div>

              <div className="ai-auto-actions">
                <button
                  type="button"
                  className="ai-cta"
                  data-ai-auto-remove=""
                  disabled={aiControlsLocked}
                  onClick={handleAiAutoRemove}
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true"
                  >
                    <path d="M12 3 9.5 9.5 3 12l6.5 2.5L12 21l2.5-6.5L21 12l-6.5-2.5L12 3Z" />
                  </svg>
                  <span>
                    {isAiRemoving
                      ? `${progressLabel || 'Working…'} ${Math.round(progress * 100)}%`
                      : !aiConfigured && aiStatus !== null
                        ? 'AI Auto Remove (Coming soon)'
                        : `AI Auto Remove (${formatCredits(selectedTierCost)})`}
                  </span>
                </button>

                <button
                  type="button"
                  className="ai-upscale-cta"
                  data-ai-upscale=""
                  disabled={aiControlsLocked}
                  onClick={handleAiUpscale}
                  title="Upscale the current canvas image to crisp HD resolution"
                >
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true"
                  >
                    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                  </svg>
                  <span>
                    {isAiUpscaling
                      ? `Enhancing to HD… ${Math.round(progress * 100)}%`
                      : `HD Upscale (${formatCredits(upscaleCost)})`}
                  </span>
                </button>
              </div>
            </div>

            {runMode === 'ai_pro_hd' && isRunning && (
              <div className="ai-stage-stepper" role="status" aria-live="polite" data-pro-hd-stages="">
                <span className={`ai-stage-step ${proHdStage === 'queued' ? 'is-current' : 'is-done'}`}>
                  1. Queued…
                </span>
                <span className="ai-stage-arrow" aria-hidden="true">→</span>
                <span
                  className={`ai-stage-step ${
                    proHdStage === 'removing'
                      ? 'is-current'
                      : proHdStage === 'upscaling'
                        ? 'is-done'
                        : ''
                  }`}
                >
                  2. Removing watermark…
                </span>
                <span className="ai-stage-arrow" aria-hidden="true">→</span>
                <span className={`ai-stage-step ${proHdStage === 'upscaling' ? 'is-current' : ''}`}>
                  3. Enhancing to HD…
                </span>
              </div>
            )}

            <p className="ai-privacy-note">
              {!aiConfigured && aiStatus !== null ? (
                <>
                  <strong>Coming soon:</strong> Cloud AI tools are not enabled yet — free Local
                  Manual Mode below is ready right now.{' '}
                </>
              ) : null}
              Local Manual Mode stays 100% on your device (0 credits, unlimited). AI Auto Remove and
              HD Upscale send the image to our cloud AI service only when you click.
            </p>

            {showAiSignIn && aiConfigured && !aiSignedIn && (
              <div className="ai-signin-box" role="region" aria-label="Sign in for AI credits">
                <p>
                  Sign in with Google to receive <strong>{formatCredits(signupCredits)} free</strong>{' '}
                  for one-click AI watermark removal and HD upscale — no brushing needed. Prefer zero
                  uploads? Free Local Manual Mode below requires no sign-in and has no limit.
                </p>
                <div className="actions">
                  <a href={googleSignInHref} className="ai-signin-link" data-ai-google-signin="">
                    Sign in with Google
                  </a>
                  <button
                    type="button"
                    className="quiet"
                    onClick={() => setShowAiSignIn(false)}
                  >
                    Use Local Manual Mode instead
                  </button>
                </div>
              </div>
            )}

            {showLowCreditBanner && (
              <div
                className="ai-signin-box ai-credits-warn-box"
                role="region"
                aria-label="Not enough credits"
                data-ai-insufficient-credits=""
              >
                <p>
                  {insufficientNotice
                    ? `${insufficientNotice.actionLabel} requires ${formatCredits(insufficientNotice.required)}, and you currently have ${formatCredits(insufficientNotice.balance)} left.`
                    : `${aiTier === 'pro_hd' ? 'Pro HD' : 'Standard'} requires ${formatCredits(selectedTierCost)}, and you have ${formatCredits(aiBalance)} left.`}{' '}
                  Credits never expire, and Local Manual Mode below remains free and unlimited.
                </p>
                <div className="actions">
                  <a href="/pricing/" className="ai-signin-link">
                    View credit packs
                  </a>
                  {aiTier === 'pro_hd' && aiBalance >= standardCost && (
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => {
                        setAiTier('standard');
                        setInsufficientNotice(null);
                      }}
                    >
                      Switch to Standard ({formatCredits(standardCost)})
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="local-mode-header">
            <span className="local-mode-title">Local Manual Mode</span>
            <span className="pill-badge">Free · 0 credits · Unlimited · On-device</span>
          </div>

          <div className="editor-toolbar" role="toolbar" aria-label="Editor tools">
            <div className="tool-group" role="group" aria-label="Selection mode">
              <button
                type="button"
                className={`tool-btn ${tool === 'brush' ? 'is-active' : ''}`}
                aria-pressed={tool === 'brush'}
                disabled={isRunning}
                onClick={() => setTool('brush')}
                title="Brush tool (B)"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M18.37 2.63 14 7l-1.59-1.59a2 2 0 0 0-2.82 0L8 7l9 9 1.59-1.59a2 2 0 0 0 0-2.82L17 10l4.37-4.37a2.12 2.12 0 1 0-3-3Z" />
                  <path d="M9 8c-2 3-4 3.5-7 4l8 10c2-1 6-5 6-7" />
                </svg>
                <span>Brush</span>
              </button>
              <button
                type="button"
                className={`tool-btn ${tool === 'eraser' ? 'is-active' : ''}`}
                aria-pressed={tool === 'eraser'}
                disabled={isRunning}
                onClick={() => setTool('eraser')}
                title="Eraser tool (E)"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
                  <path d="M22 21H7" />
                  <path d="m5 11 9 9" />
                </svg>
                <span>Eraser</span>
              </button>
              <button
                type="button"
                className={`tool-btn ${tool === 'rect' ? 'is-active' : ''}`}
                aria-pressed={tool === 'rect'}
                disabled={isRunning}
                onClick={() => setTool('rect')}
                title="Rectangle selection (R)"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <rect x="3" y="5" width="18" height="14" rx="2" strokeDasharray="4 2" />
                </svg>
                <span>Rectangle</span>
              </button>
              <button
                type="button"
                className={`tool-btn ${tool === 'pan' ? 'is-active' : ''}`}
                aria-pressed={tool === 'pan'}
                disabled={isRunning}
                onClick={() => setTool('pan')}
                title="Pan canvas (H or hold Space)"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M18 11V6a2 2 0 0 0-4 0" />
                  <path d="M14 10V4a2 2 0 0 0-4 0v6" />
                  <path d="M10 10.5V6a2 2 0 0 0-4 0v8" />
                  <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
                </svg>
                <span>Pan</span>
              </button>
            </div>

            {(tool === 'brush' || tool === 'eraser') && (
              <label className="brush-size-control">
                <span className="control-label">Size</span>
                <input
                  type="range"
                  min={8}
                  max={80}
                  step={1}
                  value={brushSize}
                  disabled={isRunning}
                  aria-label="Brush size in pixels"
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                />
                <span className="control-value">{brushSize} px</span>
              </label>
            )}

            <div className="tool-group" role="group" aria-label="History and selection">
              <button
                type="button"
                className="tool-btn"
                disabled={selectedPixels === 0 || isRunning}
                onClick={handleClearSelection}
                title="Clear current selection mask"
              >
                Clear
              </button>
              <button
                type="button"
                className="tool-btn"
                disabled={!canUndo}
                onClick={handleUndo}
                title="Undo (Cmd/Ctrl+Z)"
              >
                Undo
              </button>
              <button
                type="button"
                className="tool-btn"
                disabled={!canRedo}
                onClick={handleRedo}
                title="Redo (Cmd/Ctrl+Shift+Z)"
              >
                Redo
              </button>
              <button
                type="button"
                className="tool-btn"
                disabled={!canReset}
                onClick={handleResetOriginal}
                title="Reset photo to original"
              >
                Reset
              </button>
            </div>

            <div className="tool-group zoom-group" role="group" aria-label="Zoom controls">
              <button
                type="button"
                className="tool-btn icon-only"
                disabled={zoom <= 0.5 || isRunning}
                onClick={() => handleZoomStep(-0.25)}
                aria-label="Zoom out"
                title="Zoom out"
              >
                −
              </button>
              <span className="zoom-readout" aria-live="polite">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                className="tool-btn icon-only"
                disabled={zoom >= 4 || isRunning}
                onClick={() => handleZoomStep(0.25)}
                aria-label="Zoom in"
                title="Zoom in"
              >
                +
              </button>
              <button
                type="button"
                className="tool-btn"
                disabled={isRunning || (zoom === 1 && pan.x === 0 && pan.y === 0)}
                onClick={handleFit}
                title="Fit photo to screen"
              >
                Fit
              </button>
            </div>
          </div>

          <EditorCanvas
            originalImage={image}
            repairedCanvas={repairedCanvas}
            mask={maskRef.current}
            maskRevision={maskRevision}
            tool={tool}
            brushSize={brushSize}
            zoom={zoom}
            pan={pan}
            compare={compare}
            holdingOriginal={holdingOriginal}
            locked={isRunning}
            progress={progress}
            progressLabel={progressLabel}
            onCancelRepair={handleCancelRepair}
            onStrokeStart={pushUndoSnapshot}
            onMaskCommit={handleMaskCommit}
            onCompareChange={setCompare}
            onZoomChange={handleZoomChange}
            onPanChange={setPan}
          />

          <p className="editor-hint">
            Tip: Paint or draw multiple areas before clicking Remove watermark. Scroll to zoom, hold
            Space to pan, and press Cmd/Ctrl+Z to undo.
          </p>

          <div className="editor-footer-bar">
            <div className="actions primary-actions">
              <button
                type="button"
                className="primary-cta"
                disabled={selectedPixels === 0 || isRunning}
                onClick={() => void handleRepair()}
              >
                {isLocalRunning ? `Repairing… ${Math.round(progress * 100)}%` : 'Remove watermark'}
              </button>
            </div>

            {repairedCanvas && (
              <div className="compare-bar">
                <label className="compare-slider-label">
                  <span>Before / After</span>
                  <input
                    data-compare=""
                    type="range"
                    min="0"
                    max="100"
                    value={compare}
                    disabled={isRunning}
                    aria-valuetext={`${compare}% repaired view`}
                    onChange={(e) => setCompare(+e.target.value)}
                  />
                  <span className="control-value">{compare}%</span>
                </label>
                <button
                  type="button"
                  className={`tool-btn hold-compare-btn ${holdingOriginal ? 'is-active' : ''}`}
                  disabled={isRunning}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setHoldingOriginal(true);
                  }}
                  onPointerUp={() => setHoldingOriginal(false)}
                  onPointerCancel={() => setHoldingOriginal(false)}
                  onKeyDown={(e) => {
                    if (e.key === ' ' || e.key === 'Enter') setHoldingOriginal(true);
                  }}
                  onKeyUp={() => setHoldingOriginal(false)}
                  onBlur={() => setHoldingOriginal(false)}
                >
                  Hold to compare original
                </button>
              </div>
            )}
          </div>

          {repairedCanvas && (
            <div className="export-bar" aria-label="Export options">
              <div className="export-controls">
                <div className="format-group" role="group" aria-label="Export format">
                  {(['png', 'jpeg', 'webp'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      className={`tool-btn ${exportFormat === fmt ? 'is-active' : ''}`}
                      aria-pressed={exportFormat === fmt}
                      disabled={isRunning}
                      onClick={() => handleFormatChange(fmt)}
                    >
                      {fmt === 'png' ? 'PNG (Lossless)' : fmt.toUpperCase()}
                    </button>
                  ))}
                </div>

                {exportFormat !== 'png' && (
                  <label className="quality-control">
                    <span className="control-label">Quality</span>
                    <input
                      type="range"
                      min={50}
                      max={100}
                      step={1}
                      value={exportQuality}
                      disabled={isRunning}
                      aria-label={`${exportFormat.toUpperCase()} export quality`}
                      onChange={(e) => setExportQuality(Number(e.target.value))}
                    />
                    <span className="control-value">{exportQuality}%</span>
                  </label>
                )}

                <span className="export-dims">{dimsText}</span>
              </div>

              <button
                type="button"
                className="primary-cta download-cta"
                disabled={isRunning}
                onClick={() => void handleDownload()}
              >
                Download {exportFormat.toUpperCase()}
              </button>
            </div>
          )}
        </>
      )}

      <p role="status" className="editor-status">
        {message}
      </p>

      {saved && (
        <p>
          Need one-click AI removal or HD upscaling for more photos?{' '}
          <a href="/pricing/">Compare credit packs</a> or{' '}
          <a href="#batch-workspace">review a local batch</a>.
        </p>
      )}
    </section>
  );
}
