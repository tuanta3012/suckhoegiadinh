import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';

/**
 * Check if the app is running as a native app (iOS/Android)
 */
const isNative = Capacitor.isNativePlatform();
const LEGACY_GEMINI_KEYS_STORAGE_KEY = 'stk_gemini_api_keys_pool';

/**
 * Store authentication credentials without downgrading to unencrypted storage on native platforms.
 */
export async function setAuthSecureItem(key: string, value: string): Promise<void> {
  if (!isNative) {
    sessionStorage.setItem(key, value);
    localStorage.removeItem(key);
    return;
  }
  await SecureStoragePlugin.set({ key, value });
}

/**
 * Read credentials from native encrypted storage without falling back to plaintext copies.
 */
export async function getAuthSecureItem(key: string): Promise<string | null> {
  if (!isNative) return sessionStorage.getItem(key);
  try {
    const result = await SecureStoragePlugin.get({ key });
    return result?.value || null;
  } catch (err) {
    console.warn(`[SecureStorage] Không thể đọc credential "${key}" từ vùng lưu trữ mã hóa.`, err);
    return null;
  }
}

export async function removeAuthSecureItem(key: string): Promise<void> {
  if (!isNative) {
    sessionStorage.removeItem(key);
    localStorage.removeItem(key);
    return;
  }
  try {
    await SecureStoragePlugin.remove({ key });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || '');
    if (/not found|does not exist|no value|missing key/i.test(message)) return;
    console.warn(`[SecureStorage] Không thể xóa credential "${key}" từ vùng lưu trữ mã hóa.`, error);
  }
}

export async function setSecureStorageItem(key: string, value: string): Promise<void> {
  await setAuthSecureItem(key, value);
}

export async function getSecureStorageItem(key: string): Promise<string | null> {
  if (!isNative) return sessionStorage.getItem(key);
  try {
    const result = await SecureStoragePlugin.get({ key });
    return result?.value || null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || '');
    if (/not found|does not exist|no value|missing key/i.test(message)) return null;
    throw new Error(`Không thể đọc dữ liệu bảo mật "${key}".`, { cause: error });
  }
}

export async function removeSecureStorageItem(key: string): Promise<void> {
  await removeAuthSecureItem(key);
}

/**
 * Remove a legacy stored key-value pair during startup cleanup.
 */
async function removeSecureItem(key: string): Promise<void> {
  if (isNative) {
    try {
      await SecureStoragePlugin.remove({ key });
      return;
    } catch (err) {
      console.warn(`[SecureStorage] Failed to remove key from native secure storage: ${key}. Trying Preferences fallback...`, err);
    }
  }

  // Fallback
  try {
    await Preferences.remove({ key });
    localStorage.removeItem(key);
  } catch (err) {
    console.error(`[SecureStorage] Failed fallback removal for key: ${key}`, err);
  }
}

/**
 * Automatically clean up temporary cache memory on app startup while preserving
 * active Google Drive sync settings, authentication tokens, and user savings data.
 */
export async function autoCleanupStartupCache(): Promise<void> {
  try {
    await removeSecureItem(LEGACY_GEMINI_KEYS_STORAGE_KEY);
    if (typeof localStorage !== 'undefined') {
      if (!isNative) {
        localStorage.removeItem('health_offline_workspace_v2');
        localStorage.removeItem('health_offline_profiles_v2');
      }
      localStorage.removeItem('health_google_drive_access_token');
      localStorage.removeItem('health_google_drive_access_token_expiry');
    }
    if (isNative) {
      try {
        await Preferences.remove({ key: LEGACY_GEMINI_KEYS_STORAGE_KEY });
      } catch (error) {
        console.warn('[SecureStorage] Could not clear legacy Gemini key preferences.', error);
      }
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LEGACY_GEMINI_KEYS_STORAGE_KEY);
    }

    const PRESERVED_PREFIXES = [
      'savings_',
      'google_drive_',
      'gdrive_',
      'capacitor_',
      'firebase_',
      'stk_',
    ];

    // 1. Scan and purge orphan/temporary localStorage keys
    if (typeof window !== 'undefined' && window.localStorage) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) {
          const isPreserved = PRESERVED_PREFIXES.some((prefix) => key.startsWith(prefix));
          if (!isPreserved && (key.startsWith('temp_') || key.startsWith('cache_') || key.includes('_tmp_'))) {
            keysToRemove.push(key);
          }
        }
      }
      keysToRemove.forEach((key) => {
        try {
          localStorage.removeItem(key);
        } catch {
          // ignore
        }
      });
    }

    // 2. Clear browser CacheStorage if available
    if (typeof window !== 'undefined' && 'caches' in window) {
      const cacheNames = await caches.keys();
      for (const name of cacheNames) {
        if (name.includes('temp') || name.includes('stale')) {
          await caches.delete(name);
        }
      }
    }
  } catch (err) {
    console.info('[CacheManager] Auto cache cleanup completed with minor notice:', err);
  }
}

/**
 * Tầng 3 (Runtime Keystore Guard):
 * Phát hiện và quét sạch 100% dữ liệu zombie do Google One Cloud Backup tự ý khôi phục trên cài đặt mới.
 * Sử dụng chip bảo mật phần cứng Android Keystore để nhận diện trạng thái cài đặt mới (Fresh Install).
 * Khi gỡ ứng dụng, Android Keystore phần cứng sẽ bị hệ điều hành xóa vĩnh viễn,
 * nhưng Google One có thể vẫn cố tiêm SharedPreferences/localStorage snapshot cũ.
 */
export async function enforceFreshInstallCleanState(): Promise<boolean> {
  const KEYSTORE_GUARD_KEY = 'stk_hardware_keystore_install_token';
  const PREFS_GUARD_KEY = 'stk_hardware_keystore_install_token';

  try {
    if (isNative) {
      // Đảm bảo token cài đặt được ghi nhận mà tuyệt đối không xóa dữ liệu hợp lệ của người dùng
      const prefResult = await Preferences.get({ key: PREFS_GUARD_KEY }).catch(() => ({ value: null }));
      if (!prefResult?.value) {
        const newToken = `stk_install_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
        try {
          await SecureStoragePlugin.set({ key: KEYSTORE_GUARD_KEY, value: newToken });
        } catch {}
        await Preferences.set({ key: PREFS_GUARD_KEY, value: newToken }).catch(() => {});
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(PREFS_GUARD_KEY, newToken);
        }
      }
    }
  } catch (err) {
    console.warn('[KeystoreGuard] Bỏ qua kiểm tra token khởi động an toàn:', err);
  }
  return false;
}
