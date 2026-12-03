import { describe, expect, it } from 'vitest';
import { isDuplicateInlineError } from './ToastContext';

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
