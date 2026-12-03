import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ToastProvider,
  isDuplicateInlineError,
  isOfflineToastMessage,
  recordToastToLog,
} from './ToastContext';
import { digitizationLogger } from '../utils/digitizationLogger';

describe('isDuplicateInlineError', () => {
  it('detects the same inline error despite whitespace and letter-case differences', () => {
    expect(isDuplicateInlineError('Hồ sơ tiếp tục thay đổi trong lúc tạo tóm tắt.', [
      'Cảnh báo Hồ sơ tiếp tục thay đổi trong lúc tạo tóm tắt. Vui lòng thử lại.',
    ])).toBe(true);
  });

  it('keeps global errors when no matching inline alert exists', () => {
    expect(isDuplicateInlineError('Không thể kết nối Drive.', [
      'Vui lòng thử lại sau.',
    ])).toBe(false);
  });
});

describe('Toast notification suppression & log redirection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders children without any floating alert or status toast markup', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement('div', { id: 'app-child' }, 'Dashboard'),
      ),
    );
    expect(html).toBe('<div id="app-child">Dashboard</div>');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('role="status"');
  });

  it('logs error and info notifications into digitizationLogger', () => {
    const logSpy = vi.spyOn(digitizationLogger, 'log').mockImplementation(() => {});

    recordToastToLog('Không thể kết nối Drive.', 'error');
    recordToastToLog('Đã lưu hồ sơ.', 'success');
    recordToastToLog('   ', 'error');

    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(logSpy).toHaveBeenNthCalledWith(1, 'error', 'ui_toast', 'Không thể kết nối Drive.', undefined);
    expect(logSpy).toHaveBeenNthCalledWith(2, 'info', 'ui_toast', 'Đã lưu hồ sơ.', { type: 'success' });
  });

  it('routes offline error messages to offline_notice warnings instead of error toasts', () => {
    const logSpy = vi.spyOn(digitizationLogger, 'log').mockImplementation(() => {});

    expect(isOfflineToastMessage('Failed to get document because the client is offline.')).toBe(true);
    recordToastToLog('Failed to get document because the client is offline.', 'error');

    expect(logSpy).toHaveBeenCalledWith(
      'warn',
      'offline_notice',
      'Failed to get document because the client is offline.',
      { type: 'error' },
    );
  });
});
