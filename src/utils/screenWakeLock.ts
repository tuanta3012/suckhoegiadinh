import { Capacitor } from '@capacitor/core';
import { ScreenWake } from '../plugins/screenWake';

interface BrowserWakeLockSentinel {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
}

interface WakeLockCapableNavigator {
  wakeLock?: {
    request?: (type: 'screen') => Promise<BrowserWakeLockSentinel>;
  };
}

let activeDemandCount = 0;
let browserSentinel: BrowserWakeLockSentinel | null = null;
let visibilityListenerAttached = false;

async function applyNativeScreenWake(enabled: boolean): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  try {
    await ScreenWake.setKeepScreenOn({ enabled });
  } catch {
    // Gracefully ignore when native plugin is unavailable (e.g. web preview)
  }
}

async function acquireBrowserWakeLock(): Promise<void> {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as unknown as WakeLockCapableNavigator;
  if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  if (browserSentinel && !browserSentinel.released) return;

  try {
    const sentinel = await nav.wakeLock.request('screen');
    if (activeDemandCount <= 0) {
      await sentinel.release().catch(() => {});
      return;
    }
    browserSentinel = sentinel;
    sentinel.addEventListener?.('release', () => {
      if (browserSentinel === sentinel) {
        browserSentinel = null;
      }
    });
  } catch {
    // Ignore browser wake lock rejections (e.g. battery saver or unsupported browser)
  }
}

async function releaseBrowserWakeLock(): Promise<void> {
  const current = browserSentinel;
  browserSentinel = null;
  if (!current) return;
  try {
    await current.release();
  } catch {
    // Ignore release errors
  }
}

function handleVisibilityChange(): void {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
  if (activeDemandCount <= 0) return;
  void applyNativeScreenWake(true);
  void acquireBrowserWakeLock();
}

function ensureVisibilityListener(): void {
  if (visibilityListenerAttached || typeof document === 'undefined') return;
  document.addEventListener('visibilitychange', handleVisibilityChange);
  visibilityListenerAttached = true;
}

function maybeDetachVisibilityListener(): void {
  if (!visibilityListenerAttached || activeDemandCount > 0 || typeof document === 'undefined') return;
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  visibilityListenerAttached = false;
}

export function acquireScreenWakeLock(): () => void {
  activeDemandCount += 1;
  let released = false;

  if (activeDemandCount === 1) {
    ensureVisibilityListener();
    void applyNativeScreenWake(true);
    void acquireBrowserWakeLock();
  }

  return () => {
    if (released) return;
    released = true;
    activeDemandCount = Math.max(0, activeDemandCount - 1);
    if (activeDemandCount === 0) {
      maybeDetachVisibilityListener();
      void applyNativeScreenWake(false);
      void releaseBrowserWakeLock();
    }
  };
}

export function resetScreenWakeLockForTests(): void {
  activeDemandCount = 0;
  if (visibilityListenerAttached && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    visibilityListenerAttached = false;
  }
  browserSentinel = null;
}
