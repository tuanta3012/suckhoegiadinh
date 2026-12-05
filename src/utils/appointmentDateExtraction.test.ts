import { describe, expect, it } from 'vitest';
import { extractLabeledFollowUpDates, hasFollowUpMention } from './appointmentDateExtraction';

describe('appointmentDateExtraction', () => {
  it('extracts and validates explicit appointment dates in common Vietnamese formats', () => {
    expect(
      extractLabeledFollowUpDates(
        'Tái khám: 03.12.2026. Hẹn khám lại ngày 5 tháng 12 năm 2026.',
      ),
    ).toEqual(['2026-12-03', '2026-12-05']);
  });

  it('does not treat a result-return date as an appointment date', () => {
    expect(
      extractLabeledFollowUpDates('Tái khám sau khi có kết quả, dự kiến trả kết quả ngày 05/12/2026.'),
    ).toEqual([]);
  });

  it('recognizes follow-up wording without accents', () => {
    expect(hasFollowUpMention('Hen tai kham sau 2 tuan')).toBe(true);
  });
});
