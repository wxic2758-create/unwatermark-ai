'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { refreshAccount, useAccount } from '../AccountArea';
import { captureAnalytics, trackEvent } from '../../lib/analytics';
import { formatMessage, formatNumber, type UiStrings } from '../../lib/ui-strings';
import { lazy, Suspense } from 'react';
import { usePhotoDrop } from './usePhotoDrop';
import { StudioCover } from './StudioCover';
import { StudioIcon } from './StudioIcon';
import { boxToMask } from './inpaint';
import { selectionFocus, expandMask, fitLettering, demos, demoType, type Focus, type Demo } from './selection';
import examples from './studio-examples.json';
import { discardSample, samplePhoto } from './samplePhoto';
import { EditorCanvas, type EditorTool } from './PhotoView';
import {
  acceptPhotos,
  clamp,
  cloneMask,
  countMaskPixels,
  createMask,
  decodePhoto,
  decodePhotoWithFormat,
  exportCanvasBlob,
  imageToCanvas,
  imageToSizedCanvas,
  inpaintCanvasAsync,
  paintFirst,
  prepareAiImageDataUrl,
  type ExportFormat,
} from './photo';

const RepairReview = lazy(() => import('./RepairReview'));

type Phase = 'empty' | 'loading' | 'ready' | 'invalid' | 'running' | 'success';
type AiTier = 'standard' | 'pro_hd';
type StudioTab = 'ai' | 'manual';

function editorMode(tab: StudioTab, tier: AiTier) {
  return tab === 'manual' ? 'local' : tier === 'standard' ? 'ai_standard' : 'ai_pro_hd';
}
type RunMode = 'local' | 'ai_standard' | 'ai_pro_hd' | 'ai_upscale' | null;
type ProHdStage = 'queued' | 'removing' | 'upscaling';
type AiRunOptions = {
  mode: 'ai_standard' | 'ai_pro_hd' | 'ai_upscale';
  endpoint: string;
  tier?: AiTier;
  maxSide: number;
  requiredCredits: number;
  actionLabel: string;
  preserveHdDimensions: boolean;
  confirmedUpscale?: boolean;
};
type PendingAiJob = { report: ReturnType<typeof captureAnalytics>; jobId: string; generation: number; options: AiRunOptions };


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

export type SamplePhoto = {
  id: string;
  label: string;
  tag: string;
  src: string;
  thumb: string;
  hint: string;
  attribution?: boolean;
  area?: typeof examples.coast;
  patch?: string;
  description?: string;
};

const SAMPLE_PHOTOS: SamplePhoto[] = [
  {
    id: 'coast', label: 'Text', tag: 'Selected watermark',
    src: '/studio/coast.webp', thumb: '/studio/coast-thumb.webp', area: examples.coast,
    patch: '/studio/coast-patch.webp', description: 'A traveler above a sunlit bay with SAMPLE on the water',
    hint: 'The sample mark is selected. Choose Repair Selection to try it.',
  },
  {
    id: 'cat', label: 'Date', tag: 'Selected date stamp',
    src: '/studio/cat.webp', thumb: '/studio/cat-thumb.webp', area: examples.cat,
    patch: '/studio/cat-patch.webp', description: 'An orange cat in the sun with a date on the left',
    hint: 'The sample date is selected. Choose Repair Selection to try it.',
  },
  {
    id: 'coffee',
    label: 'Logo',
    tag: 'Corner mark',
    src: '/images/coffee-example.jpg',
    thumb: '/images/sample-coffee-thumb.webp',
    patch: '/studio/coffee-patch.webp', description: 'A white coffee cup on a wooden table with a diamond in the upper left',
    area: examples.coffee,
    hint: 'The diamond is selected. Choose Repair Selection to remove it.',
    attribution: true,
  },
  {
    id: 'bag',
    label: 'Product Bag',
    tag: 'Text stamp',
    src: '/images/sample-bag.webp',
    thumb: '/images/sample-bag-thumb.webp',
    hint: 'In Manual, brush or box the sample stamp.',
  },
  {
    id: 'pottery',
    label: 'Ceramic Mugs',
    tag: 'Date stamp',
    src: '/images/sample-pottery.webp',
    thumb: '/images/sample-pottery-thumb.webp',
    hint: 'In Manual, box the orange date stamp in the bottom right.',
  },
];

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
  selectedPixels: number;
  repairCount: number;
  lastCompletedMode: string;
  hasAiProvenance: boolean;
};

const EMPTY_ERASE_MESSAGE =
  'No mask to erase yet — use Brush or Rectangle to mark a watermark first.';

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

export default function Editor({
  heroTitle = 'Remove Watermarks from Photos',
  heroText = 'Remove unwanted marks with free, private photo repair directly in your browser.',
  t,
  language = 'en',
}: {
  heroTitle?: string;
  heroText?: string;
  t: UiStrings;
  language?: string;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [phase, setPhase] = useState<Phase>('empty');
  const [message, say] = useState('Ready to edit.');
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [review, setReview] = useState<'detail' | 'share' | null>(null);
  const focusAreas = useRef(new WeakMap<HTMLCanvasElement, Focus>());
  const photoRequest = useRef(0);
  const [activeSample, setActiveSample] = useState<SamplePhoto | null>(null);


  // Apply the default once, at successful decode. A mask-driven tab change
  // only applies to that image; an explicit choice follows the editor tab.
  const [activeTab, setActiveTab] = useState<StudioTab>('manual');
  const initializedMode = useRef(false);
  const chosenMode = useRef<StudioTab | null>(null);
  const [lastCompletedMode, setLastCompletedMode] = useState<string>('local');
  // Provenance belongs to the current image, not just its most recent edit.
  // A local repair of AI-edited pixels must retain the AI disclosure.
  const [hasAiProvenance, setHasAiProvenance] = useState(false);

  // Working repair canvas & mask state
  const [repairedCanvas, setRepairedCanvas] = useState<HTMLCanvasElement | null>(null);
  const [repairCount, setRepairCount] = useState(0);
  const maskRef = useRef<Uint8Array>(new Uint8Array(0));
  const [maskRevision, setMaskRevision] = useState(0);
  const [selectedPixels, setSelectedPixels] = useState(0);

  // Undo / Redo stacks (refs stay synchronously up-to-date for rapid Undo/Redo)
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const undoStackRef = useRef<HistorySnapshot[]>([]);
  const redoStackRef = useRef<HistorySnapshot[]>([]);

  // Tool & viewport controls
  const [tool, setTool] = useState<EditorTool>('brush');
  const [brushSize, setBrushSize] = useState(28);
  const showMark = useRef<((region: Focus) => void) | null>(null);
  const [zoom, setZoom] = useState(1);
  const [mobileZoom, showZoom] = useState(false);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [stageNotice, setStageNotice] = useState<string | null>(null);
  const stageNoticeTimerRef = useRef<number | null>(null);

  // Comparison controls
  const [compare, setCompare] = useState(100);
  const [holdingOriginal, setHoldingOriginal] = useState(false);

  // Export controls
  const [exportFormat, setExportFormat] = useState<ExportFormat>('png');
  const [exportQuality, setExportQuality] = useState<number>(92);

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
  const [aiStatusFailed, setAiStatusFailed] = useState(false);
  const [pendingAiJob, setPendingAiJob] = useState<PendingAiJob | null>(null);
  const pendingAiJobRef = useRef<PendingAiJob | null>(null);
  const cloudDispatchedRef = useRef(false);
  const [cloudDispatched, setCloudDispatched] = useState(false);
  const sidebarRef = useRef<HTMLElement>(null);
  const canvasColRef = useRef<HTMLDivElement>(null);
  const setPendingJob = useCallback((job: PendingAiJob | null) => {
    pendingAiJobRef.current = job;
    setPendingAiJob(job);
  }, []);
  const [aiTier, setAiTier] = useState<AiTier>('standard');
  const [aiRightsConfirmed, setAiRightsConfirmed] = useState(false);
  const [lastAiJobId, setLastAiJobId] = useState<string | null>(null);
  const upscaleDialogRef = useRef<HTMLDialogElement>(null);
  const removeButtonRef = useRef<HTMLButtonElement>(null);
  const pendingUpscaleRef = useRef<{ generation: number; source: HTMLCanvasElement | HTMLImageElement; credits: number } | null>(null);
  const [showAiSignIn, setShowAiSignIn] = useState(false);
  const [insufficientNotice, setInsufficientNotice] = useState<{
    required: number;
    balance: number;
    actionLabel: string;
  } | null>(null);
  const [paymentBanner, setPaymentBanner] = useState<{
    status: 'confirming' | 'ready';
    creditsAdded?: number;
  } | null>(null);
  const [returnPath, setReturnPath] = useState('/');

  const fetchAiStatus = useCallback(async (): Promise<AiStatus | null> => {
    try {
      const res = await fetch('/api/ai/status', {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`status_${res.status}`);
      const data = (await res.json()) as Partial<AiStatus>;
      const balance = typeof data.balance === 'number' ? data.balance : 0;
      const nextStatus: AiStatus = {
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
      };
      setAiStatus(nextStatus);
      setAiStatusFailed(false);
      if (data.signedIn) {
        setShowAiSignIn(false);
      }
      setInsufficientNotice((prev) => (prev && balance >= prev.required ? null : prev));
      return nextStatus;
    } catch {
      setAiStatusFailed(true);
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
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const url = new URL(window.location.href);
    const paymentResult = url.searchParams.get('payment');

    if (paymentResult === 'success') {
      url.searchParams.delete('payment');
      url.searchParams.delete('pack');
      url.searchParams.delete('order');
      const cleanedPath = `${url.pathname}${url.search}${url.hash}` || '/';
      window.history.replaceState({}, '', cleanedPath);
      setReturnPath(`${url.pathname}${url.search}` || '/');
      setPaymentBanner({ status: 'confirming' });

      void (async () => {
        const first = await fetchAiStatus();
        if (cancelled) return;
        const baseline = first?.balance ?? 0;
        let finalAdded = 0;

        // Short-poll /api/ai/status for a few seconds in case the webhook finishes right after redirect
        for (let attempt = 0; attempt < 6; attempt += 1) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 1200));
          if (cancelled) return;
          const next = await fetchAiStatus();
          if (cancelled) return;
          if (next && next.balance > baseline) {
            finalAdded = next.balance - baseline;
            break;
          }
        }

        if (!cancelled) {
          setPaymentBanner({
            status: 'ready',
            creditsAdded: finalAdded > 0 ? finalAdded : undefined,
          });
        }
      })();
    } else {
      setReturnPath(`${window.location.pathname}${window.location.search}` || '/');
      void fetchAiStatus();
    }

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void fetchAiStatus();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => {
      cancelled = true;
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [fetchAiStatus]);

  useEffect(() => {
    if (account.status !== 'loading') {
      void fetchAiStatus();
    }
  }, [account.status, fetchAiStatus]);

  useEffect(() => {
    if (!image) return;
    const onReturn = () => {
      if (document.visibilityState !== 'visible' || abortRef.current) return;
      void refreshAccount();
      void fetchAiStatus();
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [image, fetchAiStatus]);

  // Do not silently abandon an acknowledged or already-sent paid job when
  // the user accidentally reloads/navigates. The browser owns this warning.
  useEffect(() => {
    if (!cloudDispatched && !pendingAiJob) return;
    const warnOnExit = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnOnExit);
    return () => window.removeEventListener('beforeunload', warnOnExit);
  }, [cloudDispatched, pendingAiJob]);

  const showTools = useCallback(() => {
    sidebarRef.current?.scrollIntoView({ block: 'start', behavior: 'auto' });
    sidebarRef.current?.focus({ preventScroll: true });
  }, []);

  const showCanvasOnMobile = useCallback(() => {
    if (window.matchMedia('(max-width: 1024px)').matches) {
      canvasColRef.current?.closest('.studio-workspace')?.scrollIntoView({ block: 'start', behavior: 'auto' });
    }
  }, []);

  const showStageNotice = useCallback((text: string) => {
    setStageNotice(text);
    if (stageNoticeTimerRef.current !== null) {
      window.clearTimeout(stageNoticeTimerRef.current);
    }
    stageNoticeTimerRef.current = window.setTimeout(() => {
      setStageNotice(null);
      stageNoticeTimerRef.current = null;
    }, 3600);
  }, []);

  const clearStageNotice = useCallback(() => {
    if (stageNoticeTimerRef.current !== null) {
      window.clearTimeout(stageNoticeTimerRef.current);
      stageNoticeTimerRef.current = null;
    }
    setStageNotice(null);
  }, []);

  useEffect(() => {
    return () => {
      if (stageNoticeTimerRef.current !== null) {
        window.clearTimeout(stageNoticeTimerRef.current);
      }
    };
  }, []);

  const stateRef = useRef({
    phase,
    activeTab,
    aiTier,
    image,
    repairedCanvas,
    repairCount,
    lastCompletedMode,
    hasAiProvenance,
    selectedPixels,
    tool,
    brushSize,
  });
  stateRef.current = {
    phase,
    activeTab,
    aiTier,
    image,
    repairedCanvas,
    repairCount,
    lastCompletedMode,
    hasAiProvenance,
    selectedPixels,
    tool,
    brushSize,
  };

  const chooseMode = useCallback((mode: StudioTab) => {
    const current = stateRef.current;
    if (mode !== current.activeTab) trackEvent('mode_selected', { mode: editorMode(mode, current.aiTier) });
    chosenMode.current = mode;
    try { sessionStorage.setItem('dwn.editor.mode', mode); } catch { /* In-memory choice still applies. */ }
    setActiveTab(mode);
    if (mode !== current.activeTab && current.phase !== 'running' && !pendingAiJobRef.current) {
      say(mode === 'ai' ? 'Cloud AI requires sign-in and credits. Review the options before you send a photo.'
        : current.selectedPixels ? 'Selection ready. Repair it here on your device.' : 'Brush or box the mark, then choose Repair Selection.');
    }
  }, []);
  const chooseTier = (tier: AiTier) => {
    if (activeTab === 'ai' && tier !== aiTier) trackEvent('mode_selected', { mode: editorMode(activeTab, tier) });
    setAiTier(tier);
  };

  const commitHistory = useCallback((nextUndo: HistorySnapshot[], nextRedo: HistorySnapshot[]) => {
    undoStackRef.current = nextUndo;
    redoStackRef.current = nextRedo;
    setUndoStack(nextUndo);
    setRedoStack(nextRedo);
  }, []);

  const pushUndoSnapshot = useCallback(
    (maskOverride?: Uint8Array) => {
      const s = stateRef.current;
      if (!s.image) return;
      const limit = maxHistoryForImage(s.image.naturalWidth, s.image.naturalHeight);
      const snap: HistorySnapshot = {
        canvas: s.repairedCanvas,
        // The canvas hands over its own pre-stroke copy and drops its reference.
        mask: maskOverride ?? cloneMask(maskRef.current),
        selectedPixels: s.selectedPixels,
        repairCount: s.repairCount,
        lastCompletedMode: s.lastCompletedMode,
        hasAiProvenance: s.hasAiProvenance,
      };
      const nextUndo = [...undoStackRef.current.slice(-(limit - 1)), snap];
      commitHistory(nextUndo, []);
    },
    [commitHistory],
  );

  const selectTool = useCallback(
    (nextTool: EditorTool, switchToManual = false) => {
      setTool(nextTool);
      if (switchToManual) {
        chooseMode('manual');
      }
      if (nextTool === 'eraser' && stateRef.current.selectedPixels === 0) {
        say(EMPTY_ERASE_MESSAGE);
      } else {
        clearStageNotice();
      }
    },
    [chooseMode, clearStageNotice],
  );

  const handleEmptyEraseAttempt = useCallback(() => {
    say(EMPTY_ERASE_MESSAGE);
    showStageNotice(EMPTY_ERASE_MESSAGE);
  }, [showStageNotice]);

  const loadPhoto = useCallback(async (file?: File, sample?: SamplePhoto, source: 'picker' | 'drop' | 'paste' = 'picker') => {
    if (stateRef.current.phase === 'running' || abortRef.current || pendingAiJobRef.current) return;
    const request = ++photoRequest.current;
    const report = captureAnalytics();
    if (fileInputRef.current) fileInputRef.current.value = '';
    const replace = !!stateRef.current.image;
    const resetPhoto = () => {
      ++generation.current;
      pendingUpscaleRef.current = null;
      if (upscaleDialogRef.current?.open) upscaleDialogRef.current.close();
      setImage(null);
      setRepairedCanvas(null);
      setRepairCount(0);
      setLastCompletedMode('local');
      setHasAiProvenance(false);
      stateRef.current.repairedCanvas = null;
      stateRef.current.repairCount = 0;
      stateRef.current.lastCompletedMode = 'local';
      stateRef.current.hasAiProvenance = false;
      stateRef.current.selectedPixels = 0;
      commitHistory([], []);
      clearStageNotice();
      setSelectedPixels(0);
      setCompare(100);
      setHoldingOriginal(false);
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setShowAiSignIn(false);
      setAiRightsConfirmed(false);
      setLastAiJobId(null);
      setInsufficientNotice(null);
      setRunMode(null);
      setActiveSample(sample ?? null);
      showZoom(false);
      setTool('brush');
      setReview(null);
      maskRef.current = new Uint8Array(0);
    };

    if (!file && !sample) {
      resetPhoto();
      setPhase('empty');
      if (demoType(location.hash)) history.replaceState(history.state, '', location.href.split('#')[0]);
      say('Ready to edit.');
      requestAnimationFrame(() => {
        const tool = fileInputRef.current?.closest('#tool');
        tool?.scrollIntoView({ block: 'start' });
        tool?.querySelector<HTMLElement>('.studio-dropzone')?.focus({ preventScroll: true });
      });
      return;
    }

    // Validate a replacement before touching the current photo, mask or undo history.
    if (!replace) setPhase('loading');
    say('Opening photo…');
    const interrupted = () => request !== photoRequest.current || stateRef.current.phase === 'running' ||
      !!abortRef.current || !!pendingAiJobRef.current;
    try {
      const { image: img, format } = await decodePhotoWithFormat(sample ? await samplePhoto(sample) : file!);
      if (interrupted()) return;
      const area = sample?.area && img.naturalWidth === sample.area.width && img.naturalHeight === sample.area.height
        ? sample.area : undefined;
      if (!initializedMode.current) {
        try {
          const saved = sessionStorage.getItem('dwn.editor.mode');
          if (saved === 'manual' || saved === 'ai') chosenMode.current = saved;
        } catch { /* Storage may be unavailable. */ }
        initializedMode.current = true;
      }
      // Sign-in and credit status are independent of the user's chosen editing mode.
      const tab = chosenMode.current ?? 'manual';
      const initialMask = area && tab === 'manual' ? boxToMask(area.width, area.height, area)
        : createMask(img.naturalWidth, img.naturalHeight);
      resetPhoto();
      const id = generation.current;
      maskRef.current = initialMask;
      setMaskRevision((r) => r + 1);
      setActiveTab(tab);
      if (area && tab === 'manual') {
        stateRef.current.selectedPixels = area.w * area.h;
        setSelectedPixels(area.w * area.h);
      }
      setImage(img);
      requestAnimationFrame(() => {
        if (id !== generation.current) return;
        const tool = fileInputRef.current?.closest('#tool');
        tool?.scrollIntoView({ block: 'start' });
        tool?.querySelector<HTMLElement>('.studio-workspace')?.focus({ preventScroll: true });
      });
      setPhase('ready');
      report('image_selected', {
        source: sample ? 'sample' : source, workspace: 'single', format,
        mode: editorMode(tab, stateRef.current.aiTier),
      });
      say(
        sample && tab === 'manual'
          ? sample.hint
          : tab === 'ai'
            ? 'Choose a cloud option or switch to Manual for a free edit.'
            : 'Brush or box the mark, then choose Repair Selection.',
      );
    } catch {
      if (interrupted()) return;
      if (sample) discardSample(sample);
      if (replace) {
        say('Could not open that file. Your current photo and edits are still here.');
        showStageNotice('Unable to open this file. Your edits are safe.');
        return;
      }
      setPhase('invalid');
      say(sample ? 'Sample unavailable. Try another photo.' :
        'Can’t open this file. Try a JPEG, PNG or WebP.');
      fileInputRef.current?.closest('#tool')?.scrollIntoView({ block: 'start' });
    }
  }, [clearStageNotice, commitHistory, showStageNotice]);

  const dropPhoto = useCallback((file: File) => { void loadPhoto(file, undefined, 'drop'); }, [loadPhoto]);
  const dragActive = usePhotoDrop(!image, !!review || phase === 'running' || !!pendingAiJob, dropPhoto);

  // A public demonstration link selects an included fixture only. It cannot
  // carry a file, select a URL to fetch, overwrite an edit or start a cloud job.
  useLayoutEffect(() => {
    function open(action?: Demo | 'open' | 'bag' | 'pottery' | 'coffee') {
      if (!action) return;
      const s = stateRef.current;
      if (s.image || s.phase === 'running' || s.phase === 'loading' || pendingAiJobRef.current) {
        fileInputRef.current?.closest('#tool')?.scrollIntoView();
        return;
      }
      if (action === 'open') fileInputRef.current?.click();
      else {
        const id = action === 'bag' || action === 'pottery' || action === 'coffee' ? action : demos[action];
        const sample = SAMPLE_PHOTOS.find(item => item.id === id);
        if (sample) void loadPhoto(undefined, action === 'coffee' ? {
          ...sample, area: undefined, hint: 'Brush or box the diamond at the upper left.',
        } : sample);
      }
    }
    function shortcut(event: Event) { open((event as CustomEvent).detail?.action); }
    function openDemo() { open(demoType(location.hash)); }
    const early: { coast?: Promise<Response>; preview?: string; sample?: string; shortcut?: Parameters<typeof open>[0] } = {};
    document.dispatchEvent(new CustomEvent('studio-ready', { detail: early }));
    const input = fileInputRef.current;
    const coast = SAMPLE_PHOTOS.find(item => item.id === 'coast');
    if (early.coast && coast) void samplePhoto(coast, early.coast).catch(() => {});
    const preview = SAMPLE_PHOTOS.find(item => item.id === early.preview);
    if (preview) document.querySelector<HTMLButtonElement>(`[data-preview-id="${preview.id}"]`)?.click();
    const sample = SAMPLE_PHOTOS.find(item => item.id === early.sample);
    if (sample) void loadPhoto(undefined, sample);
    else if (early.shortcut) open(early.shortcut);
    else if (input?.files?.[0]) void loadPhoto(input.files[0]);
    else openDemo();
    window.addEventListener('hashchange', openDemo);
    window.addEventListener('studio-open', shortcut);
    return () => {
      window.removeEventListener('hashchange', openDemo);
      window.removeEventListener('studio-open', shortcut);
    };
  }, [loadPhoto]);

  // Clipboard paste support
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (review || (event.target instanceof Element && event.target.closest('input:not([type=range]), textarea, [contenteditable], dialog'))) return;
      const f = event.clipboardData?.files[0];
      if (f) {
        event.preventDefault();
        void loadPhoto(f, undefined, 'paste');
      }
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [loadPhoto, review]);

  const handleUndo = useCallback(() => {
    const s = stateRef.current;
    const currentUndo = undoStackRef.current;
    if (!s.image || s.phase === 'running' || pendingAiJobRef.current || currentUndo.length === 0) return;
    const limit = maxHistoryForImage(s.image.naturalWidth, s.image.naturalHeight);
    const prevSnap = currentUndo[currentUndo.length - 1];
    const currentSnap: HistorySnapshot = {
      canvas: s.repairedCanvas,
      mask: cloneMask(maskRef.current),
      selectedPixels: s.selectedPixels,
      repairCount: s.repairCount,
      lastCompletedMode: s.lastCompletedMode,
      hasAiProvenance: s.hasAiProvenance,
    };
    const nextUndo = currentUndo.slice(0, -1);
    const nextRedo = [...redoStackRef.current.slice(-(limit - 1)), currentSnap];
    commitHistory(nextUndo, nextRedo);

    const restoredMask = cloneMask(prevSnap.mask);
    const restoredPixels = prevSnap.selectedPixels;
    maskRef.current = restoredMask;
    stateRef.current.repairedCanvas = prevSnap.canvas;
    stateRef.current.repairCount = prevSnap.repairCount;
    stateRef.current.lastCompletedMode = prevSnap.lastCompletedMode;
    stateRef.current.hasAiProvenance = prevSnap.hasAiProvenance;
    stateRef.current.selectedPixels = restoredPixels;
    stateRef.current.phase = prevSnap.canvas ? 'success' : 'ready';

    clearStageNotice();
    setHoldingOriginal(false);
    setRepairedCanvas(prevSnap.canvas);
    setRepairCount(prevSnap.repairCount);
    setLastCompletedMode(prevSnap.lastCompletedMode);
    setHasAiProvenance(prevSnap.hasAiProvenance);
    setSelectedPixels(restoredPixels);
    setMaskRevision((r) => r + 1);
    setCompare(100);
    setPhase(prevSnap.canvas ? 'success' : 'ready');
    say('Undid last step.');
  }, [commitHistory, clearStageNotice]);

  const handleRedo = useCallback(() => {
    const s = stateRef.current;
    const currentRedo = redoStackRef.current;
    if (!s.image || s.phase === 'running' || pendingAiJobRef.current || currentRedo.length === 0) return;
    const limit = maxHistoryForImage(s.image.naturalWidth, s.image.naturalHeight);
    const nextSnap = currentRedo[currentRedo.length - 1];
    const currentSnap: HistorySnapshot = {
      canvas: s.repairedCanvas,
      mask: cloneMask(maskRef.current),
      selectedPixels: s.selectedPixels,
      repairCount: s.repairCount,
      lastCompletedMode: s.lastCompletedMode,
      hasAiProvenance: s.hasAiProvenance,
    };
    const nextRedo = currentRedo.slice(0, -1);
    const nextUndo = [...undoStackRef.current.slice(-(limit - 1)), currentSnap];
    commitHistory(nextUndo, nextRedo);

    const restoredMask = cloneMask(nextSnap.mask);
    const restoredPixels = nextSnap.selectedPixels;
    maskRef.current = restoredMask;
    stateRef.current.repairedCanvas = nextSnap.canvas;
    stateRef.current.repairCount = nextSnap.repairCount;
    stateRef.current.lastCompletedMode = nextSnap.lastCompletedMode;
    stateRef.current.hasAiProvenance = nextSnap.hasAiProvenance;
    stateRef.current.selectedPixels = restoredPixels;
    stateRef.current.phase = nextSnap.canvas ? 'success' : 'ready';

    clearStageNotice();
    setHoldingOriginal(false);
    setRepairedCanvas(nextSnap.canvas);
    setRepairCount(nextSnap.repairCount);
    setLastCompletedMode(nextSnap.lastCompletedMode);
    setHasAiProvenance(nextSnap.hasAiProvenance);
    setSelectedPixels(restoredPixels);
    setMaskRevision((r) => r + 1);
    setCompare(100);
    setPhase(nextSnap.canvas ? 'success' : 'ready');
    say('Redid step.');
  }, [commitHistory, clearStageNotice]);

  // Keyboard shortcuts
  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const s = stateRef.current;
      if (!s.image || s.phase === 'running' || pendingAiJobRef.current || upscaleDialogRef.current?.open || (e.target instanceof Element && e.target.closest('dialog')) || isEditable(e.target)) return;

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

      if (mod || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'b') {
        selectTool('brush', true);
      } else if (key === 'e') {
        selectTool('eraser', true);
      } else if (key === 'r') {
        selectTool('rect', true);
      } else if (e.key === '[') {
        setBrushSize((prev) => clamp(prev - 4, 8, 80));
      } else if (e.key === ']') {
        setBrushSize((prev) => clamp(prev + 4, 8, 80));
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, selectTool]);

  const handleClearSelection = useCallback(() => {
    if (!image || phase === 'running' || pendingAiJobRef.current || selectedPixels === 0) return;
    pushUndoSnapshot();
    maskRef.current = createMask(image.naturalWidth, image.naturalHeight);
    stateRef.current.selectedPixels = 0;
    setSelectedPixels(0);
    setMaskRevision((r) => r + 1);
    say('Selection cleared.');
  }, [image, phase, selectedPixels, pushUndoSnapshot]);

  const handleResetOriginal = useCallback(() => {
    if (!image || phase === 'running' || pendingAiJobRef.current || (!repairedCanvas && selectedPixels === 0)) return;
    pushUndoSnapshot();
    maskRef.current = createMask(image.naturalWidth, image.naturalHeight);
    stateRef.current.repairedCanvas = null;
    stateRef.current.repairCount = 0;
    stateRef.current.lastCompletedMode = 'local';
    stateRef.current.hasAiProvenance = false;
    stateRef.current.selectedPixels = 0;
    stateRef.current.phase = 'ready';
    clearStageNotice();
    setRepairedCanvas(null);
    setRepairCount(0);
    setLastCompletedMode('local');
    setHasAiProvenance(false);
    setSelectedPixels(0);
    setCompare(100);
    setHoldingOriginal(false);
    setMaskRevision((r) => r + 1);
    setPhase('ready');
    say('Reset to original photo.');
  }, [image, phase, repairedCanvas, selectedPixels, pushUndoSnapshot, clearStageNotice]);

  const handleRepair = useCallback(async () => {
    if (!image || phase === 'running' || pendingAiJobRef.current || selectedPixels === 0) return;
    const id = generation.current;
    const report = captureAnalytics();
    const maskCopy = cloneMask(maskRef.current);
    const source = repairedCanvas ?? image;
    const previousUndo = undoStackRef.current;
    const previousRedo = redoStackRef.current;

    report('task_start', { workspace: 'single', mode: 'local' });
    pushUndoSnapshot();
    const controller = new AbortController();
    abortRef.current = controller;

    clearStageNotice();
    setPhase('running');
    setRunMode('local');
    setProgress(0.02);
    setProgressLabel('Analyzing surrounding texture…');
    say('Repairing selected pixels…');
    showCanvasOnMobile();

    try {
      await paintFirst();
      if (id !== generation.current) return;
      if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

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
      const nextCount = stateRef.current.repairCount + 1;
      const focus = selectionFocus(maskCopy, image.naturalWidth, image.naturalHeight);
      if (focus) focusAreas.current.set(nextCanvas, focus);
      stateRef.current.repairedCanvas = nextCanvas;
      stateRef.current.repairCount = nextCount;
      stateRef.current.lastCompletedMode = 'local';
      stateRef.current.selectedPixels = 0;
      stateRef.current.phase = 'success';
      setRepairedCanvas(nextCanvas);
      setRepairCount(nextCount);
      setSelectedPixels(0);
      setMaskRevision((r) => r + 1);
      setCompare(100);
      setHoldingOriginal(false);
      setProgress(1);
      setLastCompletedMode('local');
      setPhase('success');
      report('task_complete', {
        workspace: 'single',
        mode: 'local',
      });
      say('Repair complete. Toggle Split Compare or use Check detail to inspect the edges.');
    } catch (err) {
      if (id !== generation.current) return;
      abortRef.current = null;
      setRunMode(null);
      commitHistory(previousUndo, previousRedo);
      setPhase(repairedCanvas ? 'success' : 'ready');
      if (err instanceof DOMException && err.name === 'AbortError') {
        say('Repair cancelled.');
      } else {
        report('repair_failed', { workspace: 'single', mode: 'local', reason: 'local' });
        say('Cannot repair this area. Leave surrounding unmasked pixels visible.');
      }
    }
  }, [image, phase, selectedPixels, repairedCanvas, pushUndoSnapshot, commitHistory, clearStageNotice, showCanvasOnMobile]);

  const runAiTask = useCallback(
    async (opts: AiRunOptions, resumeExisting = false) => {
      if (!image || phase === 'running' || abortRef.current) return;
      const existing = resumeExisting ? pendingAiJobRef.current : null;
      if (resumeExisting && (!existing || existing.generation !== generation.current)) return;
      if (!resumeExisting && pendingAiJobRef.current) return;
      if (existing && !aiStatus?.signedIn) {
        setShowAiSignIn(true);
        say(t.uxSignInPreserve);
        return;
      }
      if (!existing) {
        if (!aiRightsConfirmed) {
          say('Confirm your rights to this photo and permission from the people shown before using cloud AI.');
          return;
        }

        if (aiStatusFailed || !aiStatus?.configured) {
          say('Cloud AI is not enabled yet. Switch to Manual (Free) to repair on-device right now.');
          return;
        }

        if (!aiStatus.signedIn) {
          setShowAiSignIn(true);
          say(
            `Sign in for Cloud AI, or switch to Manual (Free).`,
          );
          return;
        }

        if (aiStatus.globalLimited) {
          say('Daily AI capacity has been reached. Try again tomorrow, or use Manual (Free).');
          return;
        }

        if (aiStatus.balance < opts.requiredCredits) {
          setInsufficientNotice({
            required: opts.requiredCredits,
            balance: aiStatus.balance,
            actionLabel: opts.actionLabel,
          });
          say(
            `${opts.actionLabel} needs ${formatCredits(opts.requiredCredits)} (${formatCredits(aiStatus.balance)} left).`,
          );
          return;
        }
      }
      const source = repairedCanvas ?? image;
      // A standalone upscale is a separate paid action. The first click
      // only opens the confirmation; no history, tracking or API call occurs.
      if (!existing && opts.mode === 'ai_upscale') {
        if (!opts.confirmedUpscale) {
          const dialog = upscaleDialogRef.current;
          if (!dialog || dialog.open) return;
          pendingUpscaleRef.current = { generation: generation.current, source, credits: opts.requiredCredits };
          dialog.showModal();
          return;
        }
        const pending = pendingUpscaleRef.current;
        pendingUpscaleRef.current = null;
        if (!pending || pending.generation !== generation.current || pending.source !== source || pending.credits !== opts.requiredCredits) return;
      }
      const id = generation.current;
      const report = existing?.report ?? captureAnalytics();
      const previousUndo = undoStackRef.current;
      const previousRedo = redoStackRef.current;
      if (!existing) report('task_start', { workspace: 'single', mode: opts.mode, tier: opts.tier ?? 'upscale' });
      pushUndoSnapshot();
      const controller = new AbortController();
      abortRef.current = controller;
      let failureReason: 'local' | 'cloud' | 'expired' | 'moderation' = 'local';
      let cancelled = false;
      let jobId = existing?.jobId ?? '';
      let submitted = Boolean(existing);
      cloudDispatchedRef.current = submitted;
      setCloudDispatched(submitted);

      setShowAiSignIn(false);
      if (!existing) setLastAiJobId(null);
      setInsufficientNotice(null);
      setPhase('running');
      setRunMode(opts.mode);
      setProHdStage('queued');
      setProgress(0.08);
      setProgressLabel(
        existing ? t.uxResumeChecking : opts.mode === 'ai_upscale' ? 'Preparing image for HD Upscale…' : 'Preparing image for AI…',
      );
      say(existing ? t.uxResumeChecking : `Preparing image for ${opts.actionLabel}…`);
      showCanvasOnMobile();

      try {
        if (!existing) {
          await paintFirst();
          if (id !== generation.current) return;
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

          const imageDataUrl = prepareAiImageDataUrl(source, opts.maxSide);
          if (id !== generation.current) return;
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

          setProgress(0.16);
          setProgressLabel('Checking image safety…');

          const payloadBody = opts.tier ? { imageDataUrl, tier: opts.tier, rightsConfirmed: aiRightsConfirmed } : { imageDataUrl, rightsConfirmed: aiRightsConfirmed };
          // The provider has no server-side cancellation contract. Once sent,
          // do not present a Cancel button that would only abandon the browser.
          failureReason = 'cloud';
          submitted = true;
          cloudDispatchedRef.current = true;
          setCloudDispatched(true);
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
            refunded?: boolean;
          };

          if (!submitRes.ok || !submitData.jobId) {
            // A gateway can return JSON as well as HTML after a request has
            // already reached the server. Only recognized rejections or a
            // confirmed refund justify a normal retry message.
            const knownRejection = [
              'invalid_tier', 'invalid_request', 'invalid_image', 'image_too_large',
              'unsupported_media_type', 'rights_confirmation_required',
              'sign_in_required', 'ai_access_restricted', 'insufficient_credits',
              'daily_limit_reached', 'content_policy_violation', 'unsupported_safety_image',
              'safety_capacity_reached',
            ].includes(submitData.error ?? '');
            if (!submitRes.ok && (
              submitData.refunded === true ||
              (submitRes.status >= 400 && submitRes.status < 500 && knownRejection) ||
              (submitRes.status === 503 && !submitData.jobId &&
                (submitData.error === 'ai_not_configured' || submitData.error === 'safety_unavailable'))
            )) submitted = false;
            if (typeof submitData.jobId === 'string') setLastAiJobId(submitData.jobId);
            if (typeof submitData.balance === 'number') {
              setAiStatus((prev) => (prev ? { ...prev, balance: submitData.balance! } : prev));
            }
            if (submitData.error === 'content_policy_violation') {
              failureReason = 'moderation';
              void fetchAiStatus();
              throw new Error('This request could not pass our content safety checks. No AI result was released. See our Acceptable Use Policy.');
            }
            if (submitData.error === 'ai_access_restricted') {
              throw new Error('Cloud AI access is restricted for this account. Contact support if you believe this is a mistake.');
            }
            if (submitData.error === 'rights_confirmation_required') {
              throw new Error('Please confirm that you have permission to edit this image.');
            }
            if (submitData.error === 'unsupported_safety_image') {
              void fetchAiStatus();
              throw new Error('This image format or size cannot be checked by cloud AI. Try an eligible photo or use local manual editing.');
            }
            if (submitData.error === 'safety_unavailable') {
              void fetchAiStatus();
              throw new Error('Image safety checks are temporarily unavailable. No unchecked image will be processed. Please retry later.');
            }
            if (submitRes.status === 401) {
              setShowAiSignIn(true);
              void fetchAiStatus();
              throw new Error('Please sign in with Google to use AI watermark removal and HD upscale.');
            }
            if (submitRes.status === 402 || submitData.error === 'insufficient_credits') {
              const nextBal = typeof submitData.balance === 'number' ? submitData.balance : aiStatus?.balance ?? 0;
              const req = typeof submitData.required === 'number' ? submitData.required : opts.requiredCredits;
              setAiStatus((prev) => (prev ? { ...prev, balance: nextBal } : prev));
              setInsufficientNotice({ required: req, balance: nextBal, actionLabel: opts.actionLabel });
              throw new Error(
                `${opts.actionLabel} needs ${formatCredits(req)}, and you have ${formatCredits(nextBal)} left.`,
              );
            }
            if (submitRes.status === 503 && submitData.error === 'ai_not_configured') {
              void fetchAiStatus();
              throw new Error('Cloud AI tools are not enabled yet. Manual (Free) is ready right now.');
            }
            if (submitRes.status === 429) {
              void fetchAiStatus();
              throw new Error('Daily AI capacity reached. Try again tomorrow or use Manual (Free).');
            }
            if (submitRes.status === 413) {
              throw new Error('Image is too large for AI upload. Try a smaller photo or Manual (Free).');
            }
            throw new Error(`Could not start ${opts.actionLabel} right now. Please retry or use Manual (Free).`);
          }

          if (typeof submitData.balance === 'number') {
            setAiStatus((prev) => (prev ? { ...prev, balance: submitData.balance! } : prev));
          }

          jobId = submitData.jobId;
          setLastAiJobId(jobId);
          setPendingJob({ report, jobId, generation: id, options: opts });
        }
        let progressVal = 0.22;
        setProgress(progressVal);
        setProgressLabel(existing ? t.uxResumeChecking : 'Queued…');
        say(existing ? t.uxResumeChecking : `Queued for ${opts.actionLabel}…`);

        let transientErrors = 0;
        let completedImageUrl = '';
        let hdFallback = false;

        const maxPolls = opts.mode === 'ai_pro_hd' ? 140 : 90;
        for (let attempt = 0; attempt < maxPolls; attempt += 1) {
          await sleepWithSignal(1400, controller.signal);
          if (id !== generation.current) return;
          if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

          let pollRes: Response;
          try {
            pollRes = await fetch(`/api/ai/jobs/${encodeURIComponent(jobId)}`, {
              credentials: 'same-origin',
              headers: { accept: 'application/json' },
              cache: 'no-store',
              signal: controller.signal,
            });
          } catch (error) {
            if (controller.signal.aborted || transientErrors >= 3) throw error;
            transientErrors += 1;
            continue;
          }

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
            throw new Error('Could not check AI processing status. Check your credit balance or try again later.');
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
            cancelled = status === 'CANCELLED';
            failureReason = pollData.error === 'result_expired' ? 'expired' :
              pollData.error === 'content_policy_violation' ? 'moderation' : 'cloud';
            setPendingJob(null);
            submitted = false;
            void fetchAiStatus();
            if (pollData.error === 'result_expired') {
              throw new Error(t.uxResultExpired);
            }
            if (pollData.error === 'content_policy_violation') {
              throw new Error('The AI result did not pass our content safety checks and was withheld. Check your credit balance.');
            }
            if (pollData.error === 'safety_unavailable' || pollData.error === 'unsupported_safety_image') {
              throw new Error('The AI result could not be safety-checked and was withheld. Check your credit balance and try again later.');
            }
            throw new Error(
              pollData.refunded
                ? `${opts.actionLabel} did not complete, and the deducted credits were automatically restored to your balance.`
                : `${opts.actionLabel} did not complete. Please retry or use Manual (Free).`,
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
          throw new Error(`${opts.actionLabel} timed out. Please retry or use Manual (Free).`);
        }

        setProgress(0.94);
        setProgressLabel('Loading finished photo…');

        const imgRes = await fetch(completedImageUrl, {
          credentials: 'same-origin',
          signal: controller.signal,
        });
        if (!imgRes.ok) {
          if (imgRes.status === 410) {
            failureReason = 'expired';
            setPendingJob(null);
            submitted = false;
            void fetchAiStatus();
            throw new Error(t.uxResultExpired);
          }
          throw new Error('Could not load the processed AI image. Please retry.');
        }
        const blob = await imgRes.blob();
        const decoded = await decodePhoto(blob);
        if (id !== generation.current) return;
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');

        const nextCanvas =
          opts.preserveHdDimensions && !hdFallback
            ? imageToCanvas(decoded)
            : decoded.naturalWidth > image.naturalWidth || decoded.naturalHeight > image.naturalHeight
              ? imageToCanvas(decoded)
              : imageToSizedCanvas(decoded, image.naturalWidth, image.naturalHeight);

        abortRef.current = null;
        setRunMode(null);
        setPendingJob(null);
        cloudDispatchedRef.current = false;
        setCloudDispatched(false);
        maskRef.current = createMask(image.naturalWidth, image.naturalHeight);
        const nextCount = stateRef.current.repairCount + 1;
        stateRef.current.repairedCanvas = nextCanvas;
        stateRef.current.repairCount = nextCount;
        stateRef.current.lastCompletedMode = opts.mode;
        stateRef.current.hasAiProvenance = true;
        stateRef.current.selectedPixels = 0;
        stateRef.current.phase = 'success';
        setRepairedCanvas(nextCanvas);
        setRepairCount(nextCount);
        setSelectedPixels(0);
        setMaskRevision((r) => r + 1);
        setCompare(100);
        setHoldingOriginal(false);
        setProgress(1);
        setLastCompletedMode(opts.mode);
        setHasAiProvenance(true);
        setPhase('success');

        report('task_complete', {
          workspace: 'single',
          mode: opts.mode,
          tier: opts.tier ?? 'upscale',
          hdFallback,
        });

        if (hdFallback) {
          say('Watermark removed. HD upscale was unavailable, so 1 credit was restored to your balance automatically.');
        } else if (opts.mode === 'ai_pro_hd') {
          say(`AI-edited Pro HD result ready (${nextCanvas.width} × ${nextCanvas.height} px). Review or download.`);
        } else if (opts.mode === 'ai_upscale') {
          say(`AI-upscaled result ready (${nextCanvas.width} × ${nextCanvas.height} px). Review or download.`);
        } else {
          say('AI-edited result ready. Review before and after or download.');
        }
        void fetchAiStatus();
      } catch (err) {
        if (id !== generation.current) return;
        abortRef.current = null;
        setRunMode(null);
        cloudDispatchedRef.current = false;
        setCloudDispatched(false);
        commitHistory(previousUndo, previousRedo);
        setPhase(repairedCanvas ? 'success' : 'ready');
        if (!submitted && !cancelled && !controller.signal.aborted) {
          report('repair_failed', { workspace: 'single', mode: opts.mode, reason: failureReason });
        }
        if (jobId && pendingAiJobRef.current?.jobId === jobId) {
          say(t.uxPendingDescription);
          void fetchAiStatus();
        } else if (!jobId && submitted) {
          say(t.uxUnknownSubmission);
          void fetchAiStatus();
        } else if (err instanceof DOMException && err.name === 'AbortError') {
          say(`${opts.actionLabel} cancelled.`);
          void fetchAiStatus();
        } else if (err instanceof Error && err.message) {
          say(err.message);
        } else {
          say(`${opts.actionLabel} could not finish. Please retry or use Manual (Free).`);
        }
      }
    },
    [image, phase, aiStatus, aiStatusFailed, aiRightsConfirmed, repairedCanvas, pushUndoSnapshot, commitHistory, fetchAiStatus, setPendingJob, showCanvasOnMobile, t],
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

  const requestAiUpscale = useCallback((confirmedUpscale = false) => {
    const upscaleCost = aiStatus?.tiers.upscale.credits ?? 1;
    void runAiTask({
      mode: 'ai_upscale',
      endpoint: '/api/ai/upscale',
      maxSide: 2048,
      requiredCredits: upscaleCost,
      actionLabel: 'HD Upscale',
      preserveHdDimensions: true,
      confirmedUpscale,
    });
  }, [aiStatus, runAiTask]);

  const cancelUpscale = useCallback((focusRemove = false) => {
    pendingUpscaleRef.current = null;
    if (upscaleDialogRef.current?.open) upscaleDialogRef.current.close();
    if (focusRemove) removeButtonRef.current?.focus();
  }, []);

  const confirmUpscale = useCallback(() => {
    const dialog = upscaleDialogRef.current;
    if (!dialog?.open || !pendingUpscaleRef.current) return;
    // Closing immediately ensures even a rapid double-click can submit once.
    dialog.close();
    requestAiUpscale(true);
  }, [requestAiUpscale]);

  const handleCancelRepair = useCallback(() => {
    if (cloudDispatchedRef.current) return;
    abortRef.current?.abort();
  }, []);

  const resumePendingJob = useCallback(() => {
    const job = pendingAiJobRef.current;
    if (job) void runAiTask(job.options, true);
  }, [runAiTask]);

  const handleFormatChange = (next: ExportFormat) => {
    setExportFormat(next);
    if (next === 'jpeg') setExportQuality(DEFAULT_QUALITY.jpeg);
    else if (next === 'webp') setExportQuality(DEFAULT_QUALITY.webp);
  };

  const handleDownload = async () => {
    if (!repairedCanvas || !image) return;
    const id = generation.current;
    const report = captureAnalytics();
    const ext = exportFormat === 'jpeg' ? 'jpg' : exportFormat;
    const quality = exportFormat === 'png' ? 1 : exportQuality / 100;
    try {
      report('export_requested', { workspace: 'single', mode: lastCompletedMode, format: exportFormat });
      const blob = await exportCanvasBlob(repairedCanvas, exportFormat, quality);
      if (id !== generation.current) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dewatermarknow-repaired.${ext}`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      report('export', {
        format: exportFormat,
        mode: lastCompletedMode,
      });
      showStageNotice('Download started');
      say(
        `Download started for dewatermarknow-repaired.${ext} (${repairedCanvas.width} × ${repairedCanvas.height} px).`,
      );
    } catch {
      if (id !== generation.current) return;
      const error = `Could not create the ${exportFormat.toUpperCase()} file. Please retry.`;
      showStageNotice(error);
      say(error);
    }
  };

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

  const handleZoomChange = useCallback((nextZoom: number, nextPan?: { x: number; y: number }) => {
    setZoom(nextZoom);
    if (nextPan) setPan(nextPan);
  }, []);

  const handleMaskCommit = useCallback(
    (count: number, sourceTool: EditorTool) => {
      stateRef.current.selectedPixels = count;
      setSelectedPixels(count);
      clearStageNotice();
      if (count > 0) {
        setActiveTab('manual');
        if (sourceTool === 'eraser') {
          say('Mask refined. Erase more, add strokes, or click Repair Selection.');
        } else {
          say('Area marked. Paint more or click Repair Selection.');
        }
      } else {
        say(
          sourceTool === 'eraser'
            ? 'Mask completely erased. Use Brush or Rectangle to mark a watermark.'
            : 'Selection cleared.',
        );
      }
    },
    [clearStageNotice],
  );

  function zoomToMark(mask: Uint8Array) {
    if (!image) return;
    const region = selectionFocus(mask, image.naturalWidth, image.naturalHeight);
    if (region) showMark.current?.(region);
  }

  function adjustMask(kind: 'letters' | 'grow') {
    if (!image || phase === 'running' || pendingAiJobRef.current || !selectedPixels || activeTab !== 'manual') return;
    const w=image.naturalWidth, h=image.naturalHeight;
    const next = kind === 'letters'
      ? fitLettering(repairedCanvas ?? image, maskRef.current, w, h)
      : expandMask(maskRef.current, w, h, 2);
    if (!next) {
      say('No clear lettering found. Keep this selection or draw a closer box around the text.');
      showStageNotice('No clear lettering. Your selection is unchanged.');
      return;
    }
    const pixels = countMaskPixels(next);
    if (!pixels || pixels === selectedPixels || pixels >= w * h) {
      say('Leave some background around the watermark.');
      return;
    }
    pushUndoSnapshot();
    maskRef.current = next;
    stateRef.current.selectedPixels = pixels;
    setSelectedPixels(pixels);
    setMaskRevision(r => r+1);
    setCompare(100);
    if (kind === 'letters') zoomToMark(next);
    const message = kind === 'grow'
      ? 'Selection expanded by 2 px. Check the edges before repairing.'
      : 'Check the highlighted letters. Brush over any gaps or undo for the full selection.';
    say(message);
    showStageNotice(kind === 'grow' ? 'Selection expanded by 2 px' : 'Check the letters before repairing');
  }

  // Restore the exact source for the last free repair, never paint over a failed result.
  // Preserve the redo entry until the user decides to repair again.
  const lastStep = undoStack[undoStack.length-1];
  const canRetry = Boolean(repairedCanvas && lastCompletedMode === 'local' && activeTab === 'manual'
    && !pendingAiJob && !selectedPixels && lastStep && lastStep.repairCount === repairCount-1);
  function retryEdges() {
    if (!image || !canRetry || !lastStep || phase === 'running' || pendingAiJobRef.current) return;
    const { naturalWidth: w, naturalHeight: h } = image;
    const bigger = expandMask(lastStep.mask, w, h, 2);
    const pixels = countMaskPixels(bigger);
    setReview(null);
    handleUndo();
    if (pixels && pixels < w*h) {
      maskRef.current = bigger;
      stateRef.current.selectedPixels = pixels;
      setSelectedPixels(pixels);
      setMaskRevision(r=>r+1);
      zoomToMark(bigger);
      say('Previous photo restored. Check the wider selection and repair again, or Redo to keep your result.');
      showStageNotice('Edges widened by 2 px. Ready to repair.');
    }
  }

  const triggerFilePicker = () => fileInputRef.current?.click();

  const isRunning = phase === 'running';
  const isAiRemoving = isRunning && (runMode === 'ai_standard' || runMode === 'ai_pro_hd');
  const isAiUpscaling = isRunning && runMode === 'ai_upscale';
  const isLocalRunning = isRunning && runMode === 'local';
  const canUndo = undoStack.length > 0 && !isRunning && !pendingAiJob;
  const canRedo = redoStack.length > 0 && !isRunning && !pendingAiJob;
  const canReset = (Boolean(repairedCanvas) || selectedPixels > 0) && !isRunning && !pendingAiJob;

  const outputW = repairedCanvas ? repairedCanvas.width : image?.naturalWidth ?? 0;
  const outputH = repairedCanvas ? repairedCanvas.height : image?.naturalHeight ?? 0;
  const isHdOutput = Boolean(
    image &&
      repairedCanvas &&
      (repairedCanvas.width > image.naturalWidth || repairedCanvas.height > image.naturalHeight),
  );
  const dimsText = image ? `${outputW} × ${outputH} px${isHdOutput ? ' · HD' : ''}` : '';

  const aiConfigured = Boolean(aiStatus?.configured);
  const aiSignedIn = Boolean(aiStatus?.signedIn);
  const aiBalance = aiStatus?.balance ?? 0;
  const signupCredits = aiStatus?.signupCredits ?? 3;
  const standardCost = aiStatus?.tiers.standard.credits ?? 1;
  const proCost = aiStatus?.tiers.pro_hd.credits ?? 3;
  const upscaleCost = aiStatus?.tiers.upscale.credits ?? 1;
  const selectedTierCost = aiTier === 'pro_hd' ? proCost : standardCost;
  const aiGlobalLimited = Boolean(aiStatus?.globalLimited);

  const aiControlsLocked = isRunning || Boolean(pendingAiJob) || !aiStatus || aiStatusFailed || !aiConfigured || aiGlobalLimited || !aiRightsConfirmed;
  const showLowCreditBanner =
    aiConfigured &&
    aiSignedIn &&
    !aiGlobalLimited &&
    (Boolean(insufficientNotice) || aiBalance < selectedTierCost);
  const googleSignInHref = `/api/auth/google/start?returnTo=${encodeURIComponent(returnPath || '/')}`;
  const editingStep = selectedPixels ? 'marked' : repairedCanvas ? 'result' : 'select';
  const isSplitCompareOn = Boolean(repairedCanvas) && compare < 100;

  return (
    <section
      id="tool"
      className={`studio-shell ${image ? 'is-workspace-active' : 'is-landing'}`}
      data-capability="repair-photo"
      data-operation="repair-photo"
      data-tool="repair-photo"
      data-state={phase}
      data-drag-active={dragActive || undefined}
    >
      {/* Visually hidden native file input — preserves keyboard a11y & automation hooks with zero raw browser chrome */}
      <input
        ref={fileInputRef}
        id="dewatermarknow-photo-input"
        className="sr-only"
        data-tool-input="photo"
        name="photo"
        tabIndex={-1}
        type="file"
        accept={acceptPhotos}
        aria-label="Upload a JPEG, PNG, or WebP photo"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadPhoto(f);
        }}
      />

      <dialog
        ref={upscaleDialogRef}
        className="hd-upscale-dialog"
        data-ai-upscale-confirmation=""
        aria-labelledby="hd-upscale-dialog-title"
        aria-describedby="hd-upscale-dialog-description"
        onCancel={() => { pendingUpscaleRef.current = null; }}
        onClose={() => { if (!upscaleDialogRef.current?.open) pendingUpscaleRef.current = null; }}
      >
        <div className="hd-upscale-dialog-body" data-upscale-original={String(!repairedCanvas)}>
          <div className="hd-upscale-dialog-icon" aria-hidden="true">
            <StudioIcon name="maximize-2" size={24}/>
          </div>
          <h2 id="hd-upscale-dialog-title">{repairedCanvas ? t.hdUpscaleTitle : t.hdUpscaleOriginalTitle}</h2>
          <div id="hd-upscale-dialog-description" className="hd-upscale-dialog-copy">
            <p>{t.hdUpscaleDescription}</p>
            {!repairedCanvas && <p className="hd-upscale-original-note">{t.hdUpscaleOriginalNote}</p>}
          </div>
          <p className="hd-upscale-credit-cost">{formatMessage(t.hdUpscaleCreditCost, { count: formatNumber(upscaleCost, language) })}</p>
          <div className="hd-upscale-dialog-actions">
            <button type="button" className="ai-cta" data-ai-upscale-cancel="" autoFocus onClick={() => cancelUpscale(!repairedCanvas)}>
              {repairedCanvas ? t.hdUpscaleCancel : t.hdUpscaleRemoveFirst}
            </button>
            <button type="button" className="studio-secondary-btn" data-ai-upscale-accept="" onClick={confirmUpscale}>
              {t.hdUpscaleConfirm}
            </button>
          </div>
        </div>
      </dialog>

      {/* ===== PAYMENT SUCCESS RETURN BANNER ===== */}
      {paymentBanner && (
        <div
          className="payment-success-banner"
          role="status"
          aria-live="polite"
          data-payment-success-banner=""
        >
          <div className="payment-success-icon" aria-hidden="true">
            <StudioIcon name="check" size={18}/>
          </div>
          <div className="payment-success-copy">
            <strong>
              {paymentBanner.status === 'confirming'
                ? 'Payment received! Confirming your AI credits…'
                : 'Payment received! Your AI credits are ready to use.'}
            </strong>
            <span>
              {paymentBanner.creditsAdded
                ? `+${formatCredits(paymentBanner.creditsAdded)} added · Current balance: ${formatCredits(aiBalance)}.`
                : aiSignedIn
                  ? `Current balance: ${formatCredits(aiBalance)}. Upload a photo or pick a sample below to get started.`
                  : 'Upload a photo or pick a sample below to start removing watermarks.'}
            </span>
          </div>
          <button
            type="button"
            className="payment-success-dismiss"
            aria-label="Dismiss payment confirmation"
            onClick={() => setPaymentBanner(null)}
          >
            ×
          </button>
        </div>
      )}

      {/* ===== EMPTY / LANDING STATE ===== */}
      {!image && (
        <StudioCover title={heroTitle} description={heroText} drag={dragActive}
          samples={SAMPLE_PHOTOS.filter(item => item.patch)} loading={phase === 'loading'}
          onChoose={triggerFilePicker} error={phase === 'invalid' ? message : undefined}
          onSample={sample => void loadPhoto(undefined, sample)}
        />
      )}

      {/* ===== ACTIVE STUDIO WORKSPACE MODE ===== */}
      {image && (
        <div className="studio-workspace" data-studio-workspace="active" data-step={editingStep} data-mode={activeTab} tabIndex={-1} aria-label="Photo editor" role="region">
          <h1 className="sr-only">{heroTitle}</h1>

          {/* Compact Studio Top Bar */}
          <div className="studio-topbar">
            <div className="studio-topbar-left">
              <button
                type="button"
                className="studio-ghost-btn"
                disabled={isRunning || Boolean(pendingAiJob)}
                onClick={() => void loadPhoto()}
              >
                <StudioIcon name="arrow-left" size={19}/>New photo
              </button>
              <button
                type="button"
                className="studio-ghost-btn"
                disabled={isRunning || Boolean(pendingAiJob)}
                onClick={triggerFilePicker}
                data-use-own={activeSample && repairedCanvas ? '' : undefined}
              >
                <StudioIcon name="image-plus" size={18}/>{activeSample && repairedCanvas ? 'Try my photo' : 'Replace'}
              </button>
            </div>

            <div className="studio-topbar-center" aria-label="Photo details">
              <span className="studio-dims-chip">{dimsText}</span>
              {repairCount > 0 && (
                <span className="pill-badge">
                  {repairCount} {repairCount === 1 ? 'edit' : 'edits'}
                </span>
              )}
              {repairCount > 0 && hasAiProvenance && (
                <span className="pill-badge" data-ai-output-disclosure="">AI-edited</span>
              )}

            </div>

            <div className="studio-topbar-right">
              {aiStatus === null ? (
                <span className="pill-badge ai-pill-muted" data-ai-credits-badge="">
                  Checking credits…
                </span>
              ) : !aiConfigured ? (
                <span className="pill-badge ai-pill-muted" data-ai-credits-badge="">
                  Local Free Mode
                </span>
              ) : !aiSignedIn ? (
                <a
                  href={googleSignInHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="studio-credits-cta"
                  data-ai-google-signin=""
                  data-ai-credits-badge=""
                >
                  Sign in for Cloud AI
                </a>
              ) : (
                <div className="studio-balance-wrap">
                  <span
                    className={`pill-badge ${aiBalance <= 0 ? 'ai-pill-warn' : ''}`}
                    data-ai-credits-badge=""
                  >
                    {formatCredits(aiBalance)}
                  </span>
                  <a
                    href="/pricing/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="studio-topup-link"
                    onClick={() => trackEvent('upgrade_click', { source: 'studio_topbar' })}
                  >
                    Get credits
                  </a>
                </div>
              )}
            </div>
          </div>

          {pendingAiJob && !isRunning && (
            <div className="studio-task-recovery" role="status" data-ai-task-recovery="">
              <div>
                <strong>{t.uxPendingTitle}</strong>
                <p>{t.uxPendingDescription}</p>
              </div>
              <div className="studio-recovery-actions">
                {aiSignedIn ? (
                  <button type="button" className="ai-cta" data-ai-resume="" onClick={resumePendingJob}>{t.uxResumeJob}</button>
                ) : (
                  <a className="studio-credits-cta" href={googleSignInHref} target="_blank" rel="noopener noreferrer">{t.uxSignInPreserve}</a>
                )}
                <button type="button" className="studio-secondary-btn" onClick={() => {
                  if (!window.confirm(t.uxDismissWarning)) return;
                  setPendingJob(null);
                  say(t.uxDismissed);
                }}>{t.uxDismissJob}</button>
              </div>
            </div>
          )}
          {/* Two-Column Desktop Split: Canvas Left (~70%) + Fixed Sidebar Right (340px) */}
          <div className="studio-split">
            {/* LEFT: Main Canvas with Seamless Integrated Top Controls */}
            <div ref={canvasColRef} className="studio-canvas-col">
              <EditorCanvas
                key={generation.current}
                originalImage={image}
                repairedCanvas={repairedCanvas}
                mask={maskRef.current}
                maskRevision={maskRevision}
                selectedPixels={selectedPixels}
                showMark={showMark}
                tool={tool}
                brushSize={brushSize}
                zoom={zoom}
                pan={pan}
                compare={compare}
                holdingOriginal={holdingOriginal}
                locked={isRunning}
                selectionLocked={Boolean(pendingAiJob)}
                progress={progress}
                progressLabel={progressLabel}
                canCancel={!cloudDispatched}
                cloudWaitMessage={t.uxCloudWait}
                stageNotice={stageNotice}
                topControls={
                  <div
                    className="studio-canvas-bar"
                    role="toolbar"
                    aria-label="Canvas view and history"
                  >
                    {repairedCanvas && <button type="button" className="tool-btn zoom-toggle"
                      onClick={() => showZoom(value => !value)} aria-label="Zoom controls" aria-expanded={mobileZoom}>
                      <StudioIcon name="zoom-in" size={19}/>
                    </button>}
                    <div className="tool-group zoom-group" data-open={mobileZoom} role="group" aria-label="Zoom controls">
                      <button
                        type="button"
                        className="tool-btn icon-only"
                        disabled={zoom <= 0.501 || isRunning}
                        onClick={() => handleZoomStep(-0.25)}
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
                        disabled={zoom >= 3.999 || isRunning}
                        onClick={() => handleZoomStep(0.25)}
                        aria-label="Zoom in"
                        title="Zoom in"
                      >
                        <StudioIcon name="plus" size={19}/>
                      </button>
                      <button
                        type="button"
                        className="tool-btn"
                        disabled={
                          isRunning ||
                          (Math.abs(zoom - 1) < 0.005 &&
                            Math.abs(pan.x) < 0.5 &&
                            Math.abs(pan.y) < 0.5)
                        }
                        onClick={handleFit}
                        title="Fit to screen"
                      >
                        Fit
                      </button>
                    </div>

                    {repairedCanvas && (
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
                          onClick={() => setCompare(isSplitCompareOn ? 100 : 50)}
                        >
                          <StudioIcon name="split-square-horizontal" size={18}/><span>Split compare</span>
                        </button>
                        {isSplitCompareOn && (
                          <input
                            data-compare=""
                            type="range"
                            min="0"
                            max="100"
                            value={compare}
                            disabled={isRunning}
                            aria-label="Before and after split position"
                            aria-valuetext={`${compare}% repaired view`}
                            className="compact-compare-slider"
                            onChange={(e) => setCompare(+e.target.value)}
                          />
                        )}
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
                        disabled={!canUndo}
                        onClick={handleUndo}
                        aria-label="Undo" title="Undo (Cmd/Ctrl+Z)"
                      >
                        <StudioIcon name="undo-2" size={18}/><span>Undo</span>
                      </button>
                      <button
                        type="button"
                        className="tool-btn"
                        disabled={!canRedo}
                        onClick={handleRedo}
                        aria-label="Redo" title="Redo (Cmd/Ctrl+Shift+Z)"
                      >
                        <StudioIcon name="redo-2" size={18}/><span>Redo</span>
                      </button>
                      <button
                        type="button"
                        className="tool-btn"
                        disabled={!canReset}
                        onClick={handleResetOriginal}
                        aria-label="Reset" title="Reset to original photo"
                      >
                        <StudioIcon name="rotate-ccw" size={17}/><span>Reset</span>
                      </button>
                    </div>
                  </div>
                }
                onCancelRepair={handleCancelRepair}
                onStrokeStart={pushUndoSnapshot}
                onMaskCommit={handleMaskCommit}
                onEmptyEraseAttempt={handleEmptyEraseAttempt}
                onCompareChange={setCompare}
                onZoomChange={handleZoomChange}
                onPanChange={setPan}
              />
              {!isRunning && !pendingAiJob && (
                <div className="photo-finish-bar" role="group" aria-label="Watermark tools">
                  {activeTab === 'manual' && selectedPixels > 0 ? <>
                    <button type="button" data-zoom-mark="" onClick={()=>zoomToMark(maskRef.current)}>
                      <StudioIcon name="zoom-in" size={18}/>Zoom to mark
                    </button>
                    <button type="button" data-fit-letters="" onClick={() => adjustMask('letters')}>
                      <StudioIcon name="scan-text" size={18}/>Fit to text
                    </button>
                    <button type="button" data-grow-mask="" onClick={() => adjustMask('grow')}>
                      <StudioIcon name="expand" size={17}/>Expand 2 px
                    </button>
                  </> : repairedCanvas ? <>
                    <button type="button" data-finish="detail" onClick={() => setReview('detail')}>
                      <StudioIcon name="scan-search" size={18}/>Check detail
                    </button>
                    {canRetry && <button type="button" data-retry-edges="" onClick={retryEdges}>
                      <StudioIcon name="rotate-ccw" size={17}/>Retry wider
                    </button>}
                    <button type="button" data-finish="share" onClick={() => setReview('share')}>
                      <StudioIcon name="share-2" size={17}/>Share result
                    </button>
                  </> : activeTab === 'manual' ? <>
                    <span className="mark-hint">Brush over the watermark or draw a box around it.</span>
                    <button type="button" data-quick-mask="" onClick={()=>selectTool(tool==='rect'?'brush':'rect')}>
                      <StudioIcon name={tool==='rect'?'brush':'square-dashed'} size={17}/>
                      {tool==='rect' ? 'Use brush' : 'Draw a box'}
                    </button>
                  </> : <span className="mark-hint">Cloud AI uses credits. Switch to Manual for free removal.</span>}
                </div>
              )}

              <div className="studio-mobile-actions">
                <button type="button" className="studio-secondary-btn" onClick={showTools}><StudioIcon name="sliders-horizontal" size={17}/>{t.uxEditingTools}</button>
                {activeTab === 'manual' && selectedPixels > 0 && !isRunning && !pendingAiJob ? (
                  <button type="button" className="ai-cta" data-quick-repair="" onClick={() => void handleRepair()}>Repair Selection</button>
                ) : repairedCanvas && !isRunning && (
                  <button type="button" className="ai-cta" onClick={() => void handleDownload()}><StudioIcon name="download" size={17}/>{t.uxDownloadResult}</button>
                )}
              </div>
            </div>

            {/* Editing controls and export */}
            <aside ref={sidebarRef} tabIndex={-1} className="studio-sidebar" aria-label="Watermark removal controls">
              {/* Two-Tab Segmented Switcher */}
              <button type="button" className="back-to-photo" onClick={showCanvasOnMobile}>
                <StudioIcon name="arrow-left" size={17}/>Back to photo
              </button>
              <div className="studio-tabs" role="tablist" aria-label="Removal mode">
                <button
                  type="button"
                  role="tab"
                  id="tab-manual-free"
                  aria-selected={activeTab === 'manual'}
                  aria-controls="panel-manual-free"
                  className={`studio-tab ${activeTab === 'manual' ? 'is-active' : ''}`}
                  onClick={() => chooseMode('manual')}
                >
                  <span>Manual</span>
                  <span className="tab-free-tag">Free</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  id="tab-ai-auto"
                  aria-selected={activeTab === 'ai'}
                  aria-controls="panel-ai-auto"
                  className={`studio-tab ${activeTab === 'ai' ? 'is-active' : ''}`}
                  onClick={() => chooseMode('ai')}
                >
                  <span>Cloud AI</span>
                </button>
              </div>

              {!(pendingAiJob && !isRunning) && <div className="studio-feedback" role="status" aria-live="polite">{message}</div>}
              <div className="studio-panel-body">
                {/* TAB 1: AI AUTO */}
                {activeTab === 'ai' && (
                  <div
                    id="panel-ai-auto"
                    role="tabpanel"
                    aria-labelledby="tab-ai-auto"
                    className="studio-panel-stack"
                    data-ai-auto-panel=""
                    data-ai-configured={String(aiConfigured)}
                  >
                    {aiStatusFailed ? (
                      <div className="studio-ai-prerequisite" role="status">
                        <p>{t.uxStatusUnavailable}</p>
                        <button type="button" className="quiet" onClick={() => void fetchAiStatus()}>{t.uxRetryStatus}</button>
                      </div>
                    ) : aiStatus && !aiConfigured ? (
                      <p className="studio-ai-prerequisite">{t.uxAiUnavailable}</p>
                    ) : aiGlobalLimited ? (
                      <p className="studio-ai-prerequisite">{t.uxAiCapacity}</p>
                    ) : aiStatus && !aiSignedIn ? (
                      <div className="studio-ai-prerequisite">
                        <a className="studio-credits-cta" href={googleSignInHref} target="_blank" rel="noopener noreferrer">{t.uxSignInPreserve}</a>
                        <p>{t.uxSignInNote}</p>
                      </div>
                    ) : null}
                    <div
                      className="ai-tier-stack"
                      role="radiogroup"
                      aria-label="AI removal tier"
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
                          chooseTier('standard');
                          setInsufficientNotice(null);
                        }}
                      >
                        <span className="ai-tier-top">
                          <strong>Standard</strong>
                          <span className="ai-tier-cost">{formatCredits(standardCost)}</span>
                        </span>
                        <span className="ai-tier-desc">
                          Fast one-click watermark removal (up to 1024 px)
                        </span>
                      </button>

                      <button
                        type="button"
                        role="radio"
                        aria-checked={aiTier === 'pro_hd'}
                        data-ai-tier="pro_hd"
                        disabled={isRunning}
                        className={`ai-tier-option ${aiTier === 'pro_hd' ? 'is-selected' : ''}`}
                        onClick={() => {
                          chooseTier('pro_hd');
                          setInsufficientNotice(null);
                        }}
                      >
                        <span className="ai-tier-top">
                          <strong>Pro HD</strong>
                          <span className="ai-tier-cost">{formatCredits(proCost)} · +HD</span>
                        </span>
                        <span className="ai-tier-desc">
                          Complex overlays + crisp 2× HD upscale (up to 2048 px)
                        </span>
                      </button>
                    </div>

                    <div className="ai-rights-confirmation">
                      <label className="ai-rights-label">
                        <input
                          type="checkbox"
                          data-ai-rights-confirmation=""
                          checked={aiRightsConfirmed}
                          disabled={isRunning}
                          onChange={(event) => setAiRightsConfirmed(event.target.checked)}
                        />
                        <span>I own this photo or have permission to edit it, and have permission from any other identifiable people shown.</span>
                      </label>
                      <p className="ai-privacy-note">
                        Cloud AI requests and results undergo automated safety checks. Only permitted content may be processed.
                        {' '}<a href="/terms/#acceptable-use" target="_blank" rel="noreferrer">Acceptable Use Policy</a>
                        {' · '}<a href="/privacy/" target="_blank" rel="noreferrer">Privacy</a>
                      </p>
                    </div>

                    {!aiRightsConfirmed && aiConfigured && !isRunning && (
                      <p className="studio-ai-rights-hint">{t.uxConfirmRights}</p>
                    )}
                    <div className="studio-cta-stack">
                      <button
                        type="button"
                        className="ai-cta studio-full-btn"
                        ref={removeButtonRef}
                        data-ai-auto-remove=""
                        disabled={aiControlsLocked}
                        onClick={handleAiAutoRemove}
                      >
                        <StudioIcon name="sparkles" size={16}/>
                        <span>
                          {isAiRemoving
                            ? `${progressLabel || 'Working…'} ${Math.round(progress * 100)}%`
                            : !aiConfigured && aiStatus !== null
                              ? 'AI Auto Remove (Coming soon)'
                              : `Remove Watermark · ${formatCredits(selectedTierCost)}`}
                        </span>
                      </button>

                      <button
                        type="button"
                        className="ai-upscale-cta studio-full-btn"
                        data-ai-upscale=""
                        disabled={aiControlsLocked}
                        onClick={() => requestAiUpscale()}
                        aria-haspopup="dialog"
                        aria-describedby="hd-upscale-hint"
                        title={t.hdUpscaleHint}
                      >
                        <StudioIcon name="maximize-2" size={16}/>
                        <span>
                          {isAiUpscaling
                            ? `Enhancing to HD… ${Math.round(progress * 100)}%`
                            : `HD Upscale (${formatCredits(upscaleCost)})`}
                        </span>
                      </button>
                      <p className="hd-upscale-hint" id="hd-upscale-hint">{t.hdUpscaleHint}</p>
                    </div>

                    {runMode === 'ai_pro_hd' && isRunning && (
                      <div className="ai-stage-stepper" role="status" aria-live="polite" data-pro-hd-stages="">
                        <span className={`ai-stage-step ${proHdStage === 'queued' ? 'is-current' : 'is-done'}`}>
                          1. Queued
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
                          2. Removing
                        </span>
                        <span className="ai-stage-arrow" aria-hidden="true">→</span>
                        <span className={`ai-stage-step ${proHdStage === 'upscaling' ? 'is-current' : ''}`}>
                          3. HD Upscale
                        </span>
                      </div>
                    )}

                    {showAiSignIn && aiConfigured && !aiSignedIn && (
                      <div className="ai-signin-box" role="region" aria-label="Sign in for AI credits">
                        <p>
                          Eligible accounts receive <strong>{formatCredits(signupCredits)}</strong> on first Google sign-in.
                          For browser-based repair, choose <strong>Manual (Free)</strong>.
                        </p>
                        <div className="studio-inline-actions">
                          <a href={googleSignInHref} target="_blank" rel="noopener noreferrer" className="ai-signin-link" data-ai-google-signin="">
                            Sign in with Google
                          </a>
                          <button
                            type="button"
                            className="quiet"
                            onClick={() => {
                              setShowAiSignIn(false);
                              chooseMode('manual');
                            }}
                          >
                            Use Manual (Free)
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
                          Needs {formatCredits(insufficientNotice?.required ?? selectedTierCost)}; you
                          have {formatCredits(insufficientNotice?.balance ?? aiBalance)} left.
                        </p>
                        <div className="studio-inline-actions">
                          <a
                            href="/pricing/"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="ai-signin-link"
                            onClick={() => trackEvent('upgrade_click', { source: 'low_credits_banner' })}
                          >
                            Get credit packs
                          </a>
                          {aiTier === 'pro_hd' && aiBalance >= standardCost && (
                            <button
                              type="button"
                              className="quiet"
                              onClick={() => {
                                chooseTier('standard');
                                setInsufficientNotice(null);
                              }}
                            >
                              Use Standard ({formatCredits(standardCost)})
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    <p className="ai-privacy-note">
                      Requesting cloud AI removal or HD Upscale sends the selected photo for processing and safety checks.
                      AI-generated or AI-edited results may be inaccurate. Failed AI jobs automatically restore deducted credits.
                      {' '}{t.uxResultWindow}
                    </p>
                    {lastAiJobId && (
                      <p className="ai-privacy-note ai-job-reference" data-clarity-mask="true">
                        Job reference: <code>{lastAiJobId}</code>
                        {' · '}<a href="/contact/" target="_blank" rel="noreferrer">Report a result or request review</a>
                      </p>
                    )}
                  </div>
                )}

                {/* TAB 2: MANUAL (FREE) */}
                {activeTab === 'manual' && (
                  <div
                    id="panel-manual-free"
                    role="tabpanel"
                    aria-labelledby="tab-manual-free"
                    className="studio-panel-stack"
                  >
                    <h2 className="edit-step-title">{editingStep === 'result' ? 'Review your photo' :
                      editingStep === 'marked' ? 'Refine the selection' : 'Select the watermark'}</h2>
                    <div className="manual-free-pill">
                      <StudioIcon name="lock" size={14}/><span>On this device · No credits</span>
                    </div>

                    <div className="manual-tools-grid" role="group" aria-label="Selection tools">
                      <button
                        type="button"
                        className={`manual-tool-card ${tool === 'brush' ? 'is-active' : ''}`}
                        aria-pressed={tool === 'brush'}
                        disabled={isRunning || Boolean(pendingAiJob)}
                        onClick={() => selectTool('brush')}
                        title="Brush tool (B) — paint over a watermark"
                      >
                        <StudioIcon name="brush" size={20}/>
                        <span>Brush</span>
                      </button>

                      <button
                        type="button"
                        className={`manual-tool-card ${tool === 'eraser' ? 'is-active' : ''}`}
                        aria-pressed={tool === 'eraser'}
                        disabled={isRunning || Boolean(pendingAiJob)}
                        onClick={() => selectTool('eraser')}
                        title="Erase mask (E) — remove painted or boxed selection areas"
                      >
                        <StudioIcon name="eraser" size={20}/>
                        <span>Erase mask</span>
                      </button>

                      <button
                        type="button"
                        className={`manual-tool-card ${tool === 'rect' ? 'is-active' : ''}`}
                        aria-pressed={tool === 'rect'}
                        disabled={isRunning || Boolean(pendingAiJob)}
                        onClick={() => { selectTool('rect'); showCanvasOnMobile(); }}
                        title="Rectangle selection (R) — box a logo or stamp"
                      >
                        <StudioIcon name="square-dashed" size={20}/>
                        <span>Rectangle</span>
                      </button>
                    </div>

                    {tool === 'eraser' && selectedPixels === 0 && (
                      <p className="eraser-empty-hint" role="status" data-eraser-empty-hint="">
                        {EMPTY_ERASE_MESSAGE}
                      </p>
                    )}

                    {(tool === 'brush' || tool === 'eraser') && (
                      <div className="sidebar-slider-block">
                        <div className="sidebar-slider-head">
                          <label htmlFor="studio-brush-size">
                            {tool === 'eraser' ? 'Eraser size' : 'Brush size'}
                          </label>
                          <span className="control-value">{brushSize} px</span>
                        </div>
                        <input
                          id="studio-brush-size"
                          type="range"
                          min={8}
                          max={80}
                          step={1}
                          value={brushSize}
                          disabled={isRunning || Boolean(pendingAiJob)}
                          aria-label={tool === 'eraser' ? 'Eraser size in pixels' : 'Brush size in pixels'}
                          onChange={(e) => setBrushSize(Number(e.target.value))}
                        />
                      </div>
                    )}

                    <div className="manual-selection-row">
                      <span className="manual-selection-count" data-mask-active={selectedPixels > 0 || undefined}>
                        {selectedPixels > 0
                          ? `${selectedPixels.toLocaleString('en-US')} px selected`
                          : 'Paint or box over a mark on the photo'}
                      </span>
                      <button
                        type="button"
                        className="studio-clear-btn"
                        disabled={selectedPixels === 0 || isRunning || Boolean(pendingAiJob)}
                        onClick={handleClearSelection}
                      >
                        Clear selection
                      </button>
                    </div>

                    <button
                      type="button"
                      className="primary-cta studio-full-btn"
                      data-manual-repair=""
                      disabled={selectedPixels === 0 || isRunning || Boolean(pendingAiJob)}
                      onClick={() => void handleRepair()}
                    >
                      {isLocalRunning
                        ? `Repairing… ${Math.round(progress * 100)}%`
                        : 'Repair Selection'}
                    </button>

                    <details className="studio-tips">
                      <summary>Zoom and shortcuts <StudioIcon name="chevron-down" size={16}/></summary>
                      <p>Pinch or use ⌘/Ctrl + scroll to zoom. Pan with two fingers or hold Space and drag. Use ⌘/Ctrl + Z to undo.</p>
                    </details>
                  </div>
                )}
              </div>

              {repairedCanvas && <div className="studio-export-footer" aria-label="Export options">
                <div className="export-row-head">
                  <span className="export-label">Export</span>
                  <div className="format-segmented" role="group" aria-label="Export format">
                    {(['png', 'jpeg', 'webp'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        className={`format-pill ${exportFormat === fmt ? 'is-active' : ''}`}
                        aria-pressed={exportFormat === fmt}
                        disabled={isRunning}
                        onClick={() => handleFormatChange(fmt)}
                      >
                        {fmt.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>

                {exportFormat !== 'png' && (
                  <div className="sidebar-slider-block is-compact">
                    <div className="sidebar-slider-head">
                      <label htmlFor="studio-export-quality">Quality</label>
                      <span className="control-value">{exportQuality}%</span>
                    </div>
                    <input
                      id="studio-export-quality"
                      type="range"
                      min={50}
                      max={100}
                      step={1}
                      value={exportQuality}
                      disabled={isRunning}
                      aria-label={`${exportFormat.toUpperCase()} export quality`}
                      onChange={(e) => setExportQuality(Number(e.target.value))}
                    />
                  </div>
                )}

                <button
                  type="button"
                  className="primary-cta download-cta studio-full-btn"
                  data-download-photo=""
                  disabled={!repairedCanvas || isRunning}
                  onClick={() => void handleDownload()}
                >
                  <StudioIcon name="download" size={20}/>
                  <span>Download Photo ({exportFormat.toUpperCase()})</span>
                </button>

              </div>}
            </aside>
          </div>

          {review && repairedCanvas && <Suspense fallback={<p role="status">Opening comparison…</p>}>
            <RepairReview photo={image} result={repairedCanvas} attributed={!!activeSample?.attribution}
              aiEdited={hasAiProvenance} tab={review} onTab={setReview}
              demo={activeSample?.id === 'cat' ? 'date' : activeSample?.id === 'coffee' ? 'logo' : 'text'}
              focus={focusAreas.current.get(repairedCanvas)} onRetry={canRetry ? retryEdges : undefined}/>
          </Suspense>}
          {(activeSample?.id === 'coast' || activeSample?.id === 'cat') && (
            <p className="credit studio-sample-credit">AI-generated practice photo with a test mark added.</p>
          )}
          {activeSample?.attribution && (
            <p className="credit studio-sample-credit">
              Example photo:{' '}
              <a href="https://commons.wikimedia.org/wiki/File:Coffee_cup.jpg">Coffee cup by Egien</a> ·{' '}
              <a href="https://creativecommons.org/licenses/by/2.5/">CC BY 2.5</a> (resized with a
              practice mark added).
            </p>
          )}
        </div>
      )}
    </section>
  );
}
