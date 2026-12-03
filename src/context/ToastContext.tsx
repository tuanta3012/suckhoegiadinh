import React, { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { digitizationLogger } from '../utils/digitizationLogger';

export type ToastType = 'success' | 'info' | 'error';

interface ToastContextType {
  showToast: (message: string, type?: ToastType, duration?: number) => void;
}

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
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

const ToastContext = createContext<ToastContextType | undefined>(undefined);

export const ToastProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [toast, setToast] = useState<ToastItem | null>(null);
  const nextId = useRef(0);

  const dismissToast = useCallback(() => {
    setToast(null);
  }, []);

  const showToast = useCallback((message: string, type: ToastType = 'info') => {
    // Only allow error notifications (red) as requested by user
    if (type !== 'error') return;

    const id = ++nextId.current;
    window.setTimeout(() => {
      const visibleAlerts = Array.from(document.querySelectorAll<HTMLElement>('[role="alert"]'))
        .map((alert) => alert.innerText || alert.textContent || '');
      if (isDuplicateInlineError(message, visibleAlerts)) {
        digitizationLogger.log('info', 'ui_toast_duplicate_suppressed', message);
        return;
      }

      digitizationLogger.log('error', 'ui_toast', message);
      setToast({ id, message, type });
    }, 0);
  }, []);

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      {toast && (
        <div
          role={toast.type === 'error' ? 'alert' : 'status'}
          className={`fixed top-20 left-1/2 z-[100] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 rounded-xl px-4 py-3 text-sm font-semibold shadow-xl flex items-start justify-between gap-3 ${
            toast.type === 'error'
              ? 'bg-rose-700 text-white'
              : toast.type === 'success'
                ? 'bg-emerald-700 text-white'
                : 'bg-slate-900 text-white'
          }`}
        >
          <span className="flex-1 min-w-0 leading-relaxed break-words">{toast.message}</span>
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Đóng thông báo"
            className="h-7 w-7 shrink-0 -mr-1 -mt-0.5 rounded-lg inline-flex items-center justify-center text-white/90 hover:text-white hover:bg-white/15 active:scale-95 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </ToastContext.Provider>
  );
};

export const useToast = (): ToastContextType => {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used within ToastProvider');
  return context;
};
