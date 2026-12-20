import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  initialize: vi.fn().mockResolvedValue(undefined),
  signIn: vi.fn(),
  signOut: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => false,
    getPlatform: () => 'web',
  },
}));

vi.mock('@codetrix-studio/capacitor-google-auth', () => ({
  GoogleAuth: mocks,
}));

vi.mock('firebase/app', () => ({
  getApps: () => [{}],
  getApp: () => ({}),
  initializeApp: () => ({}),
}));

vi.mock('firebase/auth', () => ({
  getAuth: () => ({ currentUser: null }),
  GoogleAuthProvider: class {
    addScope() {}
    setCustomParameters() {}
    static credential() { return {}; }
    static credentialFromResult() { return null; }
  },
  onAuthStateChanged: () => () => {},
  signInWithCredential: vi.fn(),
  signInAnonymously: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
  setPersistence: vi.fn().mockResolvedValue(undefined),
  browserLocalPersistence: {},
}));

import {
  clearAccessToken,
  getGoogleAccessToken,
  getValidGoogleAccessToken,
  isGoogleTokenValid,
  restoreGoogleAuthSession,
  trySilentRefresh,
} from './googleDriveService';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe('googleDriveService token lifecycle', () => {
  beforeEach(async () => {
    const session = createMemoryStorage();
    const local = createMemoryStorage();
    vi.stubGlobal('window', {
      dispatchEvent: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('sessionStorage', session);
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('CustomEvent', class MockCustomEvent {
      type: string;
      detail: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    });
    await clearAccessToken();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects and clears expired stored tokens instead of caching dead credentials', async () => {
    sessionStorage.setItem('health_google_drive_access_token', 'expired-token');
    sessionStorage.setItem(
      'health_google_drive_access_token_expiry',
      String(Date.now() - 5 * 60_000),
    );

    const restored = await restoreGoogleAuthSession();
    expect(restored).toBe(false);
    expect(isGoogleTokenValid()).toBe(false);
    expect(getGoogleAccessToken()).toBeNull();
    expect(sessionStorage.getItem('health_google_drive_access_token')).toBeNull();
    await expect(getValidGoogleAccessToken()).rejects.toThrow(/Phiên Google Drive đã hết hạn/);
  });

  it('restores a valid unexpired token and clears it when rejected via trySilentRefresh', async () => {
    sessionStorage.setItem('health_google_drive_access_token', 'valid-token');
    sessionStorage.setItem(
      'health_google_drive_access_token_expiry',
      String(Date.now() + 30 * 60_000),
    );

    const restored = await restoreGoogleAuthSession();
    expect(restored).toBe(true);
    expect(isGoogleTokenValid()).toBe(true);
    await expect(getValidGoogleAccessToken()).resolves.toBe('valid-token');

    const refreshed = await trySilentRefresh(true, 'valid-token');
    expect(refreshed).toBeNull();
    expect(isGoogleTokenValid()).toBe(false);
    expect(getGoogleAccessToken()).toBeNull();
    expect(sessionStorage.getItem('health_google_drive_access_token')).toBeNull();
  });

  it('preserves a still-unexpired token when proactive trySilentRefresh(true) fails without a rejectedToken', async () => {
    sessionStorage.setItem('health_google_drive_access_token', 'still-valid-token');
    sessionStorage.setItem(
      'health_google_drive_access_token_expiry',
      String(Date.now() + 30 * 60_000),
    );

    const restored = await restoreGoogleAuthSession();
    expect(restored).toBe(true);

    const refreshed = await trySilentRefresh(true);
    expect(refreshed).toBeNull();
    expect(isGoogleTokenValid()).toBe(true);
    expect(getGoogleAccessToken()).toBe('still-valid-token');
  });
});
