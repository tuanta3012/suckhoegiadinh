import { Capacitor } from '@capacitor/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenWake } from '../plugins/screenWake';
import {
  acquireScreenWakeLock,
  resetScreenWakeLockForTests,
  shouldKeepScreenAwakeForTasks,
} from './screenWakeLock';

vi.mock('../plugins/screenWake', () => ({
  ScreenWake: {
    setKeepScreenOn: vi.fn().mockResolvedValue({ enabled: true }),
  },
}));

describe('screenWakeLock', () => {
  beforeEach(() => {
    resetScreenWakeLockForTests();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps the screen awake for voice, analysis, OCR, loading, and sync work only', () => {
    const idle = {
      voiceActive: false,
      chatActive: false,
      deepAnalysisActive: false,
      documentOcrActive: false,
      dataLoading: false,
      dataSyncing: false,
    };

    expect(shouldKeepScreenAwakeForTasks(idle)).toBe(false);
    for (const task of [
      'voiceActive',
      'chatActive',
      'deepAnalysisActive',
      'documentOcrActive',
      'dataLoading',
      'dataSyncing',
    ] as const) {
      expect(shouldKeepScreenAwakeForTasks({ ...idle, [task]: true })).toBe(true);
    }
  });

  it('enables native ScreenWake on Capacitor Android and releases when all holders release', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);

    const releaseFirst = acquireScreenWakeLock();
    const releaseSecond = acquireScreenWakeLock();
    await Promise.resolve();

    expect(ScreenWake.setKeepScreenOn).toHaveBeenCalledTimes(1);
    expect(ScreenWake.setKeepScreenOn).toHaveBeenCalledWith({ enabled: true });

    releaseFirst();
    await Promise.resolve();
    expect(ScreenWake.setKeepScreenOn).toHaveBeenCalledTimes(1);

    // Idempotent duplicate release must not drop below second holder
    releaseFirst();
    await Promise.resolve();
    expect(ScreenWake.setKeepScreenOn).toHaveBeenCalledTimes(1);

    releaseSecond();
    await Promise.resolve();
    expect(ScreenWake.setKeepScreenOn).toHaveBeenLastCalledWith({ enabled: false });
  });

  it('acquires Web Wake Lock fallback and re-acquires when returning to foreground visibility', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    const sentinelRelease = vi.fn().mockResolvedValue(undefined);
    const sentinelListeners = new Map<string, () => void>();
    const documentListeners = new Map<string, () => void>();
    const fakeDocument = {
      visibilityState: 'visible',
      addEventListener: vi.fn((event: string, cb: () => void) => {
        documentListeners.set(event, cb);
      }),
      removeEventListener: vi.fn((event: string) => {
        documentListeners.delete(event);
      }),
    };
    const requestMock = vi.fn().mockImplementation(async () => ({
      released: false,
      release: sentinelRelease,
      addEventListener: (event: string, cb: () => void) => {
        sentinelListeners.set(event, cb);
      },
    }));

    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('navigator', { wakeLock: { request: requestMock } });

    const release = acquireScreenWakeLock();
    await Promise.resolve();
    await Promise.resolve();

    expect(requestMock).toHaveBeenCalledWith('screen');
    expect(ScreenWake.setKeepScreenOn).not.toHaveBeenCalled();

    // Simulate OS releasing wake lock while backgrounded, then returning visible
    sentinelListeners.get('release')?.();
    fakeDocument.visibilityState = 'visible';
    documentListeners.get('visibilitychange')?.();
    await Promise.resolve();

    expect(requestMock).toHaveBeenCalledTimes(2);

    release();
    await Promise.resolve();
    expect(sentinelRelease).toHaveBeenCalled();
    expect(fakeDocument.removeEventListener).toHaveBeenCalledWith(
      'visibilitychange',
      expect.any(Function),
    );
  });
});
