import { describe, expect, it } from 'vitest';
import { createOcrDocumentFileName, makeUniqueFileName } from './documentFileName';

describe('createOcrDocumentFileName', () => {
  it('uses the OCR title without Vietnamese diacritics and prioritizes the issued date', () => {
    expect(createOcrDocumentFileName(
      'scan.PDF',
      'Kết quả xét nghiệm máu',
      '2026-12-04',
      '04/12/2026 10:30',
    )).toBe('ket-qua-xet-nghiem-mau-041226.PDF');
  });

  it('falls back to the report time when no issued date is available', () => {
    expect(createOcrDocumentFileName(
      'scan.pdf',
      'Đơn thuốc',
      undefined,
      '2026-12-04',
    )).toBe('don-thuoc-041226.pdf');
  });

  it('uses the latest recorded date when issue and report dates are missing', () => {
    expect(createOcrDocumentFileName(
      'IMG-20261117-WA0013~2.jpg',
      'Phiếu tiêm chủng',
      undefined,
      undefined,
      ['2024-01-12', '23/02/2024', '22/12/24', '04/11/2007'],
    )).toBe('phieu-tiem-chung-221224.jpg');
  });

  it('always creates a normalized name without inventing an issue date', () => {
    expect(createOcrDocumentFileName('scan.pdf', 'Kết quả xét nghiệm')).toBe('ket-qua-xet-nghiem-khong-ngay.pdf');
    expect(createOcrDocumentFileName('scan.pdf', undefined, undefined, '2026-12-04')).toBe('scan-041226.pdf');
    expect(createOcrDocumentFileName('scan-khong-ngay.pdf')).toBe('scan-khong-ngay.pdf');
    expect(createOcrDocumentFileName('scan-041226.pdf')).toBe('scan-041226.pdf');
    expect(createOcrDocumentFileName('scan-041226-aabbccdd11223344.pdf')).toBe('scan-041226.pdf');
    expect(createOcrDocumentFileName(
      'scan.pdf',
      'Kết quả xét nghiệm',
      undefined,
      '31/02/2026',
      ['31/02/2026'],
    )).toBe('ket-qua-xet-nghiem-khong-ngay.pdf');
  });

  it('adds a parenthesized numeric suffix when a same-title and same-date file already exists', () => {
    expect(makeUniqueFileName(
      'phieu-tiem-chung-221224.jpg',
      ['phieu-tiem-chung-221224.jpg', 'phieu-tiem-chung-221224 (1).jpg'],
    )).toBe('phieu-tiem-chung-221224 (2).jpg');
  });

  it('compares existing names case-insensitively and only counts active names supplied', () => {
    expect(makeUniqueFileName('report-041226.PDF', ['REPORT-041226.pdf'])).toBe('report-041226 (1).PDF');
    expect(makeUniqueFileName('report-041226.PDF', [])).toBe('report-041226.PDF');
  });
});
