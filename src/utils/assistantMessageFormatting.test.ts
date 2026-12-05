import { describe, expect, it } from 'vitest';
import { parseAssistantMessageBlocks } from './assistantMessageFormatting';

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
});
