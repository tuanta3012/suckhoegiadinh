import React, { createContext, useCallback, useContext, type ReactNode } from 'react';
import { digitizationLogger } from '../utils/digitizationLogger';

export type ToastType = 'success' | 'info' | 'error';

interface ToastContextType {
  showToast: (message: string, type?: ToastType, duration?: number) => void;
}

export function isDuplicateInlineError(
  message: string,
  visibleAlerts: Iterable<string>,
): boolean {
  const normalize = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  const normalizedMessage = normalize(message);
  if (!normalizedMessage) return false;
  for (const alertText of visibleAlerts) {
    if (normalize(alertText).includes(normalizedMessage)) return true;
  }
  return false;
}

export function isOfflineToastMessage(message: string): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return /client is offline|failed to fetch|networkerror|load failed|network request failed|\boffline\b/i.test(
    message,
  );
}

export function isUpstreamQuotaOrTransientNotice(message: string): boolean {
  return /429|RESOURCE_EXHAUSTED|503|504|DEADLINE_EXCEEDED|vượt hạn mức|hết quota|quá tải|giới hạn tần suất/i.test(
    message,
  );
}

export function isDriveAuthExpiredNotice(message: string): boolean {
  return /phiên google drive đã hết hạn|google drive từ chối phiên hiện tại|cấp quyền drive|kết nối lại (?:google )?drive/i.test(
    message,
  );
}

export function recordToastToLog(message: string, type: ToastType = 'info'): void {
  const trimmed = String(message || '').trim();
  if (!trimmed) return;

  if (isOfflineToastMessage(trimmed)) {
    digitizationLogger.log('warn', 'offline_notice', trimmed, { type });
    return;
  }

  if (isDriveAuthExpiredNotice(trimmed)) {
    digitizationLogger.log('warn', 'drive_auth_notice', trimmed, { type });
    return;
  }

  if (isUpstreamQuotaOrTransientNotice(trimmed)) {
    digitizationLogger.log('info', 'upstream_quota_notice', trimmed, { type, upstreamTransient: true });
    return;
  }

  digitizationLogger.log(
    type === 'error' ? 'error' : 'info',
    'ui_toast',
    trimmed,
    type !== 'error' ? { type } : undefined,
  );
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

export const ToastProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const showToast = useCallback((message: string, type: ToastType = 'info') => {
    recordToastToLog(message, type);
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
    </ToastContext.Provider>
  );
};

export const useToast = (): ToastContextType => {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used within ToastProvider');
  return context;
};
