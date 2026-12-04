import { describe, expect, it } from 'vitest';
import {
  compareDocumentContainment,
  createDocumentContentIndex,
  hasCompleteDocumentPageCoverage,
  isDocumentSafelyContained,
} from './documentContainment';

const pageA = 'Kết quả khám tổng quát bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. ' +
  'Bạch cầu hồng cầu tiểu cầu đường huyết cholesterol creatinine men gan huyết áp nhịp tim. ' +
  'Bác sĩ kết luận sức khỏe ổn định và hướng dẫn tái khám định kỳ sau ba tháng. ' +
  'Tài liệu ghi rõ thông tin cơ sở y tế, thời điểm lấy mẫu, kết quả xét nghiệm máu, nước tiểu, ' +
  'khoảng tham chiếu của các chỉ số, tình trạng sức khỏe hiện tại, lời dặn bác sĩ và ngày hẹn.';
const pageB = 'Kết quả khám tổng quát bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. ' +
  'Bạch cầu hồng cầu tiểu cầu đường huyết cholesterol creatinine men gan huyết áp nhịp tim. ' +
  'Bác sĩ kết luận sức khỏe ổn định và hướng dẫn tái khám định kỳ sau ba tháng. ' +
  'Tài liệu ghi rõ thông tin cơ sở y tế, thời điểm lấy mẫu, kết quả xét nghiệm máu, nước tiểu, ' +
  'khoảng tham chiếu của các chỉ số, tình trạng sức khỏe hiện tại, lời dặn bác sĩ và ngày hẹn. ' +
  'Đơn thuốc bổ sung vitamin và hướng dẫn uống sau khi ăn sáng.';

describe('document containment', () => {
  it('identifies a complete document that includes every page of another', () => {
    const result = compareDocumentContainment(
      createDocumentContentIndex([pageA]),
      createDocumentContentIndex([pageA, pageB]),
    );

    expect(result.relation).toBe('right_contains_left');
  });

  it('detects equivalent documents even with minor OCR formatting differences', () => {
    const variant = pageA.replace('ba tháng', '3 tháng');
    const result = compareDocumentContainment(
      createDocumentContentIndex([pageA]),
      createDocumentContentIndex([variant]),
    );

    expect(result.relation).toBe('equivalent');
  });

  it('only treats a source as safe to remove when all its pages are strongly covered', () => {
    const contained = createDocumentContentIndex([pageA]);
    const parent = createDocumentContentIndex([pageA, pageB]);
    const partiallyOverlapping = createDocumentContentIndex([
      `${pageA} Biên bản bổ sung: kết quả mô bệnh học chưa có, hẹn trả kết quả sau.`,
    ]);

    expect(isDocumentSafelyContained(contained, parent)).toBe(true);
    expect(isDocumentSafelyContained(partiallyOverlapping, contained)).toBe(false);
    expect(isDocumentSafelyContained({ pages: [], complete: false }, contained)).toBe(false);
  });

  it('rejects indexes whose OCR page counts do not cover the whole source', () => {
    const onePageIndex = createDocumentContentIndex([pageA]);

    expect(hasCompleteDocumentPageCoverage(onePageIndex, 2, 2)).toBe(false);
    expect(hasCompleteDocumentPageCoverage(onePageIndex, 1, 0)).toBe(false);
    expect(hasCompleteDocumentPageCoverage(onePageIndex, 1, 1)).toBe(true);
  });

  it('detects containment on concise single-page lab reports', () => {
    const shortLab = 'Phiếu kết quả xét nghiệm sinh hóa máu bệnh nhân Trương Anh Tuấn ngày 10 tháng 08 năm 2026 Glucose 5.2 Creatinin 78 Cholesterol 4.9 HDL 1.4 Medical Diag Center';
    const fullCheckup = `${shortLab} Kết quả siêu âm ổ bụng tổng quát gan nhiễm mỡ nhẹ độ 1 bác sĩ khuyến nghị giảm tinh bột và tái khám định kỳ sau sáu tháng`;
    const result = compareDocumentContainment(
      createDocumentContentIndex([shortLab]),
      createDocumentContentIndex([fullCheckup]),
    );

    expect(result.relation).toBe('right_contains_left');
  });

  it('does not claim containment when documents only overlap partially', () => {
    const result = compareDocumentContainment(
      createDocumentContentIndex([pageA]),
      createDocumentContentIndex([pageA, 'Chỉ số nước tiểu và nội dung xét nghiệm bổ sung khác hoàn toàn']),
    );

    expect(result.relation).not.toBe('left_contains_right');
  });

  it('returns unknown for incomplete OCR indexes', () => {
    const result = compareDocumentContainment(
      createDocumentContentIndex([pageA]),
      { pages: [], complete: false },
    );

    expect(result.relation).toBe('unknown');
  });

  it('marks empty or oversized OCR indexes incomplete', () => {
    expect(createDocumentContentIndex(['']).complete).toBe(false);
    expect(createDocumentContentIndex(['x'.repeat(120_001)]).complete).toBe(false);
  });
});
