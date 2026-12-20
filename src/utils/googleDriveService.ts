import { getApps, getApp, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInAnonymously,
  signInWithPopup,
  signOut,
  setPersistence,
  browserLocalPersistence,
  type User,
} from 'firebase/auth';
import { Capacitor } from '@capacitor/core';
import { GoogleAuth } from '@codetrix-studio/capacitor-google-auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  getAuthSecureItem,
  removeAuthSecureItem,
  setAuthSecureItem,
} from './secureStorage';

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export function getSignedInGoogleEmail(): string | null {
  return auth.currentUser?.email?.trim().toLowerCase() || null;
}
const isNative = Capacitor.isNativePlatform();
const provider = new GoogleAuthProvider();
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
provider.addScope(GOOGLE_DRIVE_SCOPE);
provider.addScope(GOOGLE_CALENDAR_SCOPE);
provider.setCustomParameters({ prompt: 'select_account' });

const ACCESS_TOKEN_KEY = 'health_google_drive_access_token';
const ACCESS_TOKEN_EXPIRY_KEY = 'health_google_drive_access_token_expiry';
const ACCESS_TOKEN_LIFETIME_MS = 55 * 60 * 1000;
const REFRESH_TIMEOUT_MS = 15_000;
const PROACTIVE_REFRESH_RETRY_MS = 15_000;

let cachedAccessToken: string | null = null;
let cachedTokenExpiresAt: number | null = null;
let tokenExpiryTimer: ReturnType<typeof setTimeout> | null = null;
let googleAuthInitialization: Promise<void> | null = null;
let googleAuthInitialized = false;
let silentRefreshInFlight: Promise<string | null> | null = null;

function notifyDriveTokenStateChanged(): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('google-drive-token-changed', {
      detail: { authorized: isGoogleTokenValid() },
    }),
  );
}

function clearTokenExpiryTimer(): void {
  if (tokenExpiryTimer !== null) {
    clearTimeout(tokenExpiryTimer);
    tokenExpiryTimer = null;
  }
}

function scheduleTokenExpiryCheck(expiresAt: number): void {
  clearTokenExpiryTimer();
  if (typeof window === 'undefined' || !Number.isFinite(expiresAt)) return;
  const delayMs = Math.max(1000, Math.min(expiresAt - Date.now() - 60_000, 2_147_483_647));
  tokenExpiryTimer = setTimeout(() => {
    tokenExpiryTimer = null;
    if (isNative) {
      if (typeof navigator === 'undefined' || navigator.onLine) {
        void trySilentRefresh(true).then((refreshed) => {
          if (refreshed) return;
          if (cachedAccessToken && cachedTokenExpiresAt && Date.now() < cachedTokenExpiresAt) {
            const retryInMs = Math.min(
              PROACTIVE_REFRESH_RETRY_MS,
              Math.max(1000, cachedTokenExpiresAt - Date.now()),
            );
            tokenExpiryTimer = setTimeout(() => {
              tokenExpiryTimer = null;
              if (cachedTokenExpiresAt && Date.now() >= cachedTokenExpiresAt) {
                void clearAccessToken().catch(() => undefined);
              } else {
                notifyDriveTokenStateChanged();
              }
            }, retryInMs);
            return;
          }
          notifyDriveTokenStateChanged();
        });
      } else {
        notifyDriveTokenStateChanged();
      }
      return;
    }
    notifyDriveTokenStateChanged();
  }, delayMs);
}

const firebasePersistenceReady = setPersistence(auth, browserLocalPersistence).catch((error: unknown) => {
  console.error('[Firebase Auth] Could not configure local persistence.', error);
});
let anonymousSignInInFlight: Promise<User> | null = null;

export async function ensureGeminiAuthUser(): Promise<User | null> {
  await firebasePersistenceReady;
  if (auth.currentUser) return auth.currentUser;
  try {
    if (!anonymousSignInInFlight) {
      anonymousSignInInFlight = signInAnonymously(auth)
        .then(({ user }) => user)
        .finally(() => {
          anonymousSignInInFlight = null;
        });
    }
    return await anonymousSignInInFlight;
  } catch (error) {
    console.warn('[Firebase Auth] Anonymous sign in unavailable, continuing with guest access:', error);
    return null;
  }
}

export async function getFirebaseIdToken(): Promise<string | null> {
  const user = await ensureGeminiAuthUser();
  return user ? user.getIdToken() : null;
}

export function getGoogleAccessToken(): string | null {
  if (cachedAccessToken) {
    if (cachedTokenExpiresAt && Date.now() >= cachedTokenExpiresAt) {
      return null;
    }
    return cachedAccessToken;
  }
  if (typeof window !== 'undefined') {
    const token = sessionStorage.getItem(ACCESS_TOKEN_KEY);
    if (!token) return null;
    const expiry = Number(sessionStorage.getItem(ACCESS_TOKEN_EXPIRY_KEY));
    if (Number.isFinite(expiry) && Date.now() >= expiry) {
      return null;
    }
    return token;
  }
  return null;
}

export function isGoogleTokenValid(): boolean {
  return Boolean(
    cachedAccessToken &&
      cachedTokenExpiresAt &&
      Date.now() < cachedTokenExpiresAt - 60_000,
  );
}

async function storeAccessToken(token: string, expiresAt = Date.now() + ACCESS_TOKEN_LIFETIME_MS): Promise<void> {
  if (!token) throw new Error('Google không trả về Drive access token.');

  if (isNative) {
    await Promise.all([
      setAuthSecureItem(ACCESS_TOKEN_KEY, token),
      setAuthSecureItem(ACCESS_TOKEN_EXPIRY_KEY, String(expiresAt)),
    ]);
  } else if (typeof window !== 'undefined') {
    sessionStorage.setItem(ACCESS_TOKEN_KEY, token);
    sessionStorage.setItem(ACCESS_TOKEN_EXPIRY_KEY, String(expiresAt));
  }
  cachedAccessToken = token;
  cachedTokenExpiresAt = expiresAt;
  scheduleTokenExpiryCheck(expiresAt);
  notifyDriveTokenStateChanged();
}

export async function clearAccessToken(): Promise<void> {
  clearTokenExpiryTimer();
  cachedAccessToken = null;
  cachedTokenExpiresAt = null;
  if (isNative) {
    await Promise.all([
      removeAuthSecureItem(ACCESS_TOKEN_KEY),
      removeAuthSecureItem(ACCESS_TOKEN_EXPIRY_KEY),
    ]);
  } else if (typeof window !== 'undefined') {
    sessionStorage.removeItem(ACCESS_TOKEN_KEY);
    sessionStorage.removeItem(ACCESS_TOKEN_EXPIRY_KEY);
    localStorage.removeItem(ACCESS_TOKEN_KEY);
    localStorage.removeItem(ACCESS_TOKEN_EXPIRY_KEY);
  }
  notifyDriveTokenStateChanged();
}

export async function restoreGoogleAuthSession(): Promise<boolean> {
  try {
    const [token, expiry] = isNative
      ? await Promise.all([
          getAuthSecureItem(ACCESS_TOKEN_KEY),
          getAuthSecureItem(ACCESS_TOKEN_EXPIRY_KEY),
        ])
      : [
          sessionStorage.getItem(ACCESS_TOKEN_KEY),
          sessionStorage.getItem(ACCESS_TOKEN_EXPIRY_KEY),
        ];
    if (!token) {
      cachedAccessToken = null;
      cachedTokenExpiresAt = null;
      return false;
    }

    const expiresAt = expiry ? Number(expiry) : NaN;
    if (Number.isFinite(expiresAt) && Date.now() >= expiresAt) {
      await clearAccessToken();
      return false;
    }
    cachedAccessToken = token;
    cachedTokenExpiresAt = Number.isFinite(expiresAt) ? expiresAt : Date.now() + ACCESS_TOKEN_LIFETIME_MS;
    scheduleTokenExpiryCheck(cachedTokenExpiresAt);
    notifyDriveTokenStateChanged();
    return true;
  } catch (error) {
    console.error('[Google Auth] Could not restore the Drive session.', error);
    return false;
  }
}

export async function ensureGoogleAuthInitialized(): Promise<void> {
  if (!isNative || googleAuthInitialized) {
    return;
  }
  if (googleAuthInitialization) {
    await googleAuthInitialization;
    return;
  }

  googleAuthInitialization = GoogleAuth.initialize({
    clientId: firebaseConfig.oAuthClientId,
    scopes: ['profile', 'email', 'openid', GOOGLE_DRIVE_SCOPE, GOOGLE_CALENDAR_SCOPE],
    grantOfflineAccess: false,
  })
    .then(() => {
      googleAuthInitialized = true;
    })
    .finally(() => {
      googleAuthInitialization = null;
    });
  await googleAuthInitialization;
}

export async function trySilentRefresh(
  force = false,
  rejectedToken?: string,
): Promise<string | null> {
  if (
    rejectedToken &&
    cachedAccessToken &&
    cachedAccessToken !== rejectedToken &&
    isGoogleTokenValid()
  ) {
    return cachedAccessToken;
  }
  if (!force && isGoogleTokenValid()) return cachedAccessToken;
  if (!isNative) {
    if (
      (rejectedToken && rejectedToken === cachedAccessToken) ||
      (cachedTokenExpiresAt !== null && Date.now() >= cachedTokenExpiresAt)
    ) {
      await clearAccessToken().catch(() => undefined);
    }
    return null;
  }
  if (silentRefreshInFlight) return silentRefreshInFlight;

  silentRefreshInFlight = (async () => {
    try {
      await ensureGoogleAuthInitialized();
      const refreshed = await Promise.race([
        GoogleAuth.refresh(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Hết thời gian gia hạn phiên Google.')), REFRESH_TIMEOUT_MS),
        ),
      ]);
      const refreshedRecord = refreshed as {
        accessToken?: string;
        expiresIn?: number;
        expires_in?: number;
        expires?: number;
      };
      if (!refreshedRecord.accessToken || refreshedRecord.accessToken === rejectedToken) {
        const isHardExpired = cachedTokenExpiresAt === null || Date.now() >= cachedTokenExpiresAt;
        if (rejectedToken || isHardExpired) {
          await clearAccessToken().catch(() => undefined);
        }
        return null;
      }
      const rawExpiresInSec = refreshedRecord.expiresIn ?? refreshedRecord.expires_in;
      const computedExpiresAt =
        typeof rawExpiresInSec === 'number' && Number.isFinite(rawExpiresInSec) && rawExpiresInSec > 120
          ? Math.min(Date.now() + rawExpiresInSec * 1000, Date.now() + ACCESS_TOKEN_LIFETIME_MS)
          : Date.now() + ACCESS_TOKEN_LIFETIME_MS;
      await storeAccessToken(refreshedRecord.accessToken, computedExpiresAt);
      return refreshedRecord.accessToken;
    } catch (error) {
      console.warn('[Google Auth] Silent token refresh failed; interactive sign-in is required.', error);
      const isHardExpired = cachedTokenExpiresAt === null || Date.now() >= cachedTokenExpiresAt;
      if (rejectedToken || isHardExpired) {
        await clearAccessToken().catch(() => undefined);
      }
      return null;
    } finally {
      silentRefreshInFlight = null;
    }
  })();
  return silentRefreshInFlight;
}

export async function getValidGoogleAccessToken(): Promise<string> {
  if (cachedAccessToken && isGoogleTokenValid()) return cachedAccessToken;

  if (!cachedAccessToken) {
    await restoreGoogleAuthSession().catch(() => false);
    if (cachedAccessToken && isGoogleTokenValid()) return cachedAccessToken;
  }

  const refreshed = await trySilentRefresh();
  if (refreshed) return refreshed;

  // Allow using a near-expiry (<60s buffer) token only if its hard expiration timestamp has not passed.
  const isHardExpired = cachedTokenExpiresAt !== null && Date.now() >= cachedTokenExpiresAt;
  if (isHardExpired) {
    await clearAccessToken().catch(() => undefined);
    throw new Error('Phiên Google Drive đã hết hạn. Hãy đăng nhập lại để cấp quyền Drive.');
  }

  const candidate = getGoogleAccessToken();
  if (candidate) {
    cachedAccessToken = candidate;
    return candidate;
  }

  throw new Error('Phiên Google Drive đã hết hạn. Hãy đăng nhập lại để cấp quyền Drive.');
}

export async function signOutGoogle(): Promise<void> {
  try {
    await clearAccessToken();
  } catch (error) {
    console.warn('[Google Auth] Error clearing access token:', error);
  }
  if (isNative) {
    try {
      await ensureGoogleAuthInitialized();
      await GoogleAuth.signOut();
    } catch (error) {
      console.warn('[Google Auth] Error in GoogleAuth.signOut:', error);
    }
  }
  try {
    await signOut(auth);
  } catch (error) {
    console.warn('[Google Auth] Error signing out Firebase Auth:', error);
  }
}

export function initGoogleAuth(
  onSuccess?: (user: User, token: string | null) => void,
  onSignedOut?: () => void,
): () => void {
  if (isNative) {
    void ensureGoogleAuthInitialized().catch((error: unknown) => {
      console.warn('[Google Auth] Native initialization deferred:', error);
    });
  }
  return onAuthStateChanged(auth, (user) => {
    void (async () => {
      await firebasePersistenceReady;
      if (!user) {
        onSignedOut?.();
        return;
      }

      const token = isGoogleTokenValid() ? cachedAccessToken : await trySilentRefresh();
      onSuccess?.(user, token);
    })().catch((error: unknown) => {
      console.error('[Google Auth] Failed to restore authenticated session.', error);
      if (user) onSuccess?.(user, null);
    });
  });
}

export async function signInWithGoogle(
  options: { forceConsent?: boolean; loginHintEmail?: string | null } = {},
): Promise<{ user: User; accessToken: string }> {
  await firebasePersistenceReady;
  let user: User;
  let accessToken: string | null;

  if (isNative) {
    await ensureGoogleAuthInitialized();
    if (options.forceConsent) {
      await GoogleAuth.signOut().catch(() => undefined);
    }
    const result = await GoogleAuth.signIn();
    accessToken = result.authentication.accessToken;
    if (!accessToken) throw new Error('Đăng nhập Google thành công nhưng không nhận được quyền Google Drive.');
    if (!result.authentication.idToken) throw new Error('Google không trả về ID token để đăng nhập.');
    await storeAccessToken(accessToken);
    const credential = GoogleAuthProvider.credential(result.authentication.idToken);
    user = (await signInWithCredential(auth, credential)).user;
  } else {
    try {
      const activeProvider = options.forceConsent
        ? (() => {
            const consentProvider = new GoogleAuthProvider();
            consentProvider.addScope(GOOGLE_DRIVE_SCOPE);
            consentProvider.addScope(GOOGLE_CALENDAR_SCOPE);
            const params: Record<string, string> = { prompt: 'consent select_account' };
            if (options.loginHintEmail?.trim()) {
              params.login_hint = options.loginHintEmail.trim().toLowerCase();
            }
            consentProvider.setCustomParameters(params);
            return consentProvider;
          })()
        : provider;
      const result = await signInWithPopup(auth, activeProvider);
      user = result.user;
      accessToken = GoogleAuthProvider.credentialFromResult(result)?.accessToken || null;
    } catch (popupError: unknown) {
      const errorCode = (popupError as { code?: string })?.code || '';
      if (errorCode === 'auth/popup-closed-by-user') {
        throw new Error('Cửa sổ đăng nhập Google đã bị đóng trước khi hoàn tất cấp quyền. Đối với tài khoản thành viên lần đầu đăng nhập, vui lòng bấm "Đăng nhập Google" lại, chọn tài khoản thành viên và nhấn "Tiếp tục / Cho phép" (hoặc mở app trên tab Chrome trực tiếp để không bị ngắt cửa sổ).');
      }
      if (errorCode === 'auth/popup-blocked') {
        throw new Error('Trình duyệt Chrome đã chặn cửa sổ đăng nhập (Pop-up). Vui lòng nhấn vào biểu tượng cửa sổ bị chặn trên thanh địa chỉ và chọn "Luôn cho phép" (Always allow).');
      }
      if (errorCode === 'auth/cancelled-popup-request') {
        throw new Error('Yêu cầu đăng nhập trước đó đã bị hủy. Vui lòng thử lại.');
      }
      if (errorCode === 'auth/network-request-failed') {
        throw new Error('Lỗi kết nối mạng khi mở cửa sổ đăng nhập Google. Vui lòng kiểm tra lại đường truyền mạng.');
      }
      throw popupError;
    }
    if (!accessToken) throw new Error('Đăng nhập Google thành công nhưng không nhận được quyền Google Drive.');
    await storeAccessToken(accessToken);
  }

  return { user, accessToken };
}
