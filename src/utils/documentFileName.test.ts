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

  it('retains the original name if the OCR title or a valid date is missing', () => {
    expect(createOcrDocumentFileName('scan.pdf', 'Kết quả xét nghiệm')).toBe('scan.pdf');
    expect(createOcrDocumentFileName('scan.pdf', undefined, undefined, '2026-12-04')).toBe('scan.pdf');
    expect(createOcrDocumentFileName(
      'scan.pdf',
      'Kết quả xét nghiệm',
      undefined,
      '31/02/2026',
      ['31/02/2026'],
    )).toBe('scan.pdf');
  });

  it('adds a numeric suffix when a same-title and same-date file already exists', () => {
    expect(makeUniqueFileName(
      'phieu-tiem-chung-221224.jpg',
      ['phieu-tiem-chung-221224.jpg', 'phieu-tiem-chung-221224-2.jpg'],
    )).toBe('phieu-tiem-chung-221224-3.jpg');
  });

  it('uses a stable upload operation suffix to avoid races between parallel and cross-device uploads', () => {
    const operationId = 'aabbccdd-1122-3344-5566-77889900aabb';
    const first = createOcrDocumentFileName(
      'scan.pdf',
      'Kết quả siêu âm',
      '2026-09-21',
      undefined,
      [],
      operationId,
    );
    const retry = createOcrDocumentFileName(
      'scan.pdf',
      'Kết quả siêu âm',
      '2026-09-21',
      undefined,
      [],
      operationId,
    );
    const concurrentUpload = createOcrDocumentFileName(
      'scan.pdf',
      'Kết quả siêu âm',
      '2026-09-21',
      undefined,
      [],
      'ffeeddcc-1122-3344-5566-77889900aabb',
    );

    expect(first).toBe('ket-qua-sieu-am-210926-aabbccdd11223344.pdf');
    expect(retry).toBe(first);
    expect(concurrentUpload).not.toBe(first);
  });

  it('keeps the operation suffix when OCR cannot identify a title and issue date', () => {
    expect(createOcrDocumentFileName(
      'scan.pdf',
      undefined,
      undefined,
      undefined,
      [],
      'aabbccdd-1122-3344-5566-77889900aabb',
    )).toBe('scan-aabbccdd11223344.pdf');
  });

  it('compares existing names case-insensitively and only counts active names supplied', () => {
    expect(makeUniqueFileName('report-041226.PDF', ['REPORT-041226.pdf'])).toBe('report-041226-2.PDF');
    expect(makeUniqueFileName('report-041226.PDF', [])).toBe('report-041226.PDF');
  });
});
