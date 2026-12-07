import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ToastProvider,
  isDriveAuthExpiredNotice,
  isDuplicateInlineError,
  isOfflineToastMessage,
  isUpstreamQuotaOrTransientNotice,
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

  it('routes Google Drive session expiration prompts to drive_auth_notice warnings', () => {
    const logSpy = vi.spyOn(digitizationLogger, 'log').mockImplementation(() => {});

    const expiredMsg = 'Phiên Google Drive đã hết hạn. Hãy bấm "Cấp quyền Drive" để tiếp tục.';
    const rejectedMsg = 'Google Drive từ chối phiên hiện tại. Hãy đăng nhập lại để cấp quyền Drive.';
    expect(isDriveAuthExpiredNotice(expiredMsg)).toBe(true);
    expect(isDriveAuthExpiredNotice(rejectedMsg)).toBe(true);

    recordToastToLog(expiredMsg, 'info');
    recordToastToLog(rejectedMsg, 'error');

    expect(logSpy).toHaveBeenNthCalledWith(1, 'warn', 'drive_auth_notice', expiredMsg, { type: 'info' });
    expect(logSpy).toHaveBeenNthCalledWith(2, 'warn', 'drive_auth_notice', rejectedMsg, { type: 'error' });
  });

  it('routes upstream 429/503/504 quota notices to info logs instead of error logs', () => {
    const logSpy = vi.spyOn(digitizationLogger, 'log').mockImplementation(() => {});

    const quotaMsg =
      'Gemini API báo vượt hạn mức sử dụng hoặc gói hiện tại (429 RESOURCE_EXHAUSTED). Vui lòng kiểm tra plan/billing trên Google AI Studio hoặc thử lại sau.';
    expect(isUpstreamQuotaOrTransientNotice(quotaMsg)).toBe(true);
    recordToastToLog(quotaMsg, 'error');

    expect(logSpy).toHaveBeenCalledWith(
      'info',
      'upstream_quota_notice',
      quotaMsg,
      { type: 'error', upstreamTransient: true },
    );
  });
});
