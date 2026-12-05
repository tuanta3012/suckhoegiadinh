import { describe, expect, it } from 'vitest';
import { formatDateVN, formatTimeVN } from './formatters';

describe('Vietnamese date and time formatting', () => {
  it('keeps date-only values stable and formats timestamps in Vietnam time', () => {
    expect(formatDateVN('2026-10-30')).toBe('30/10/2026');
    expect(formatDateVN('2026-10-30T17:00:00.000Z')).toBe('31/10/2026');
    expect(formatDateVN('2026-10-30T16:59:59.999Z', false)).toBe('30/10/2026');
    expect(formatDateVN('2026-10-30 23:30')).toBe('30/10/2026');
    expect(formatDateVN('14/06/2026 08:09 AM')).toBe('14/06/2026');
  });

  it('normalizes OCR times to 24-hour HH:mm', () => {
    expect(formatTimeVN('08:09 AM')).toBe('08:09');
    expect(formatTimeVN('12:05 AM')).toBe('00:05');
    expect(formatTimeVN('12:05 PM')).toBe('12:05');
    expect(formatTimeVN('3:07 PM')).toBe('15:07');
    expect(formatTimeVN('7h05')).toBe('07:05');
  });

  it('formats Date values in Vietnam time regardless of the host timezone', () => {
    expect(formatTimeVN(new Date('2026-10-30T17:05:00.000Z'))).toBe('00:05');
  });
});
