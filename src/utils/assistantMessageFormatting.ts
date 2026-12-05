export type AssistantMessageBlock =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'unordered-list' | 'ordered-list'; items: string[] };

export function parseAssistantMessageBlocks(text: string): AssistantMessageBlock[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*```(?:markdown|md|text)?\s*$/gim, '')
    .split('\n');
  const blocks: AssistantMessageBlock[] = [];
  let paragraphLines: string[] = [];
  let listType: 'unordered-list' | 'ordered-list' | null = null;
  let listItems: string[] = [];

  const flushParagraph = () => {
    const paragraph = paragraphLines.join(' ').trim();
    if (paragraph) blocks.push({ type: 'paragraph', text: paragraph });
    paragraphLines = [];
  };
  const flushList = () => {
    if (listType && listItems.length > 0) {
      blocks.push({ type: listType, items: listItems });
    }
    listType = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim().replace(/^>\s?/, '');
    if (!line || /^[-_=*]{3,}$/.test(line)) {
      flushParagraph();
      flushList();
      continue;
    }

    const markdownHeading = line.match(/^#{1,3}\s+(.+)$/);
    const boldHeading = line.match(/^\*\*(.+?)\*\*:?\s*$/);
    const labelHeading = line.match(/^([^:]{1,60}):$/);
    const heading = markdownHeading?.[1] || boldHeading?.[1] || labelHeading?.[0];
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push({ type: 'heading', text: heading });
      continue;
    }

    const unorderedItem = line.match(/^(?:[-*•▪◦])\s+(.+)$/);
    const orderedItem = line.match(/^\d+[.)]\s+(.+)$/);
    const itemType = unorderedItem
      ? 'unordered-list'
      : orderedItem
        ? 'ordered-list'
        : null;
    if (itemType) {
      flushParagraph();
      if (listType && listType !== itemType) flushList();
      listType = itemType;
      listItems.push((unorderedItem || orderedItem)![1]);
      continue;
    }

    flushList();
    paragraphLines.push(line);
  }

  flushParagraph();
  flushList();
  return blocks;
}
