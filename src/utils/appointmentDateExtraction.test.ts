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

  it('does not associate a document issue date with nearby advice to return when symptoms worsen', () => {
    const text = [
      'Cấp toa cho về. Hẹn tái khám sau 14 ngày.',
      'Tái khám ngay khi đau bụng nhiều hơn, sốt hoặc nôn ói.',
      'Ngày hẹn khám lại: 18/12/2026.',
      'Follow-up appointment on',
      'Ghi chú: Đến khám lại ngay khi có dấu hiệu bất thường.',
      'Ngày 04 tháng 12 năm 2026.',
    ].join('\n');

    expect(extractLabeledFollowUpDates(text)).toEqual(['2026-12-18']);
  });

  it('does not infer an appointment date from a relative reminder followed by the visit date', () => {
    expect(
      extractLabeledFollowUpDates('Hẹn tái khám sau 14 ngày. Ngày khám: 04/12/2026.'),
    ).toEqual([]);
  });

  it('infers a yearless appointment date from the document date when it follows the appointment label', () => {
    const text =
      'Hẹn tái khám/Revisit Appointment: Sáng 09/05 tại phòng PK Nội 1 - Tầng 2, khoa Khám bệnh.';

    expect(extractLabeledFollowUpDates(text, '2026-02-09')).toEqual(['2026-05-09']);
    expect(extractLabeledFollowUpDates(text)).toEqual([]);
  });

  it('rolls a yearless appointment into the next valid future year', () => {
    expect(extractLabeledFollowUpDates('Hẹn tái khám ngày 09/05.', '2026-12-01'))
      .toEqual(['2027-05-09']);
  });

  it('recognizes follow-up wording without accents', () => {
    expect(hasFollowUpMention('Hen tai kham sau 2 tuan')).toBe(true);
  });
});
