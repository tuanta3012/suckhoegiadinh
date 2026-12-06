import { describe, expect, it } from 'vitest';
import {
  parseAssistantMessageBlocks,
  sanitizeAssistantResponseText,
} from './assistantMessageFormatting';

describe('parseAssistantMessageBlocks', () => {
  it('turns headings, markdown lists, and paragraphs into readable blocks', () => {
    expect(parseAssistantMessageBlocks(
      '## Lịch uống thuốc\n\nUống theo đơn hiện tại.\n\n1. Buổi sáng\n2. Sau bữa tối',
    )).toEqual([
      { type: 'heading', text: 'Lịch uống thuốc' },
      { type: 'paragraph', text: 'Uống theo đơn hiện tại.' },
      { type: 'ordered-list', items: ['Buổi sáng', 'Sau bữa tối'] },
    ]);
  });

  it('normalizes decorative separators, code fences, and common bullet styles', () => {
    expect(parseAssistantMessageBlocks(
      '```markdown\n**Lưu ý:**\n\n• Theo dõi triệu chứng.\n▪ Liên hệ bác sĩ nếu nặng.\n---\n```',
    )).toEqual([
      { type: 'heading', text: 'Lưu ý:' },
      { type: 'unordered-list', items: ['Theo dõi triệu chứng.', 'Liên hệ bác sĩ nếu nặng.'] },
    ]);
  });

  it('strips meaningless UUIDs and internal event IDs while preserving citations, dates, and URLs', () => {
    expect(sanitizeAssistantResponseText(
      'BS.CKII Vũ Ngọc Lâm kê đơn bao gồm [f25b3622-b83c-4290-85d6-6e07917afb53]:\n• Esomeprazol trước ăn 30 phút [f25b3622-b83c-4290-85d6-6e07917afb53].\n• Tham khảo WHO [1] ngày 05/12/2026 tại https://www.who.int/item/f25b3622-b83c-4290-85d6-6e07917afb53',
    )).toBe(
      'BS.CKII Vũ Ngọc Lâm kê đơn bao gồm:\n• Esomeprazol trước ăn 30 phút.\n• Tham khảo WHO [1] ngày 05/12/2026 tại https://www.who.int/item/f25b3622-b83c-4290-85d6-6e07917afb53',
    );

    expect(sanitizeAssistantResponseText(
      'Kết quả ngày 2026-12-05 (event_12ab34cd) và thuốc uống trước ăn 30 phút [f25b3622-b83c-',
    )).toBe('Kết quả ngày 2026-12-05 và thuốc uống trước ăn 30 phút');
  });
});
