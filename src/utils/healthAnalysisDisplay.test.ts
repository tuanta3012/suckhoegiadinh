import { describe, expect, it } from 'vitest';
import { removeScoreDisclaimer } from './healthAnalysisDisplay';

describe('health analysis display text', () => {
  it('removes legacy healthScore disclaimers without removing surrounding assessment text', () => {
    expect(removeScoreDisclaimer(
      'Tình trạng hiện ổn định. Lưu ý healthScore (0-100) chỉ là chỉ số tham khảo của ứng dụng, không thay thế đánh giá chẩn đoán hay tiên lượng y khoa. Tiếp tục theo dõi theo lịch.',
    )).toBe('Tình trạng hiện ổn định. Tiếp tục theo dõi theo lịch.');
    expect(removeScoreDisclaimer(
      'Điểm tham khảo của ứng dụng, không phải thang điểm y khoa đã thẩm định. Cần đối chiếu kết quả.',
    )).toBe('Cần đối chiếu kết quả.');
  });

  it('returns an empty string when the content contains only a disclaimer', () => {
    expect(removeScoreDisclaimer(
      'Lưu ý healthScore chỉ là chỉ số tham khảo của ứng dụng, không thay thế đánh giá y khoa.',
    )).toBe('');
  });
});
