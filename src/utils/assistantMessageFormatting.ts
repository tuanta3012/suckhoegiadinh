export type AssistantMessageBlock =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'unordered-list' | 'ordered-list'; items: string[] };

const UUID_CORE_PATTERN =
  '[0-9a-f]{8}\\s*-\\s*[0-9a-f]{4}\\s*-\\s*[0-9a-f]{4}\\s*-\\s*[0-9a-f]{4}\\s*-\\s*[0-9a-f]{12}';
const TRUNCATED_UUID_CORE_PATTERN =
  '[0-9a-f]{8}\\s*-\\s*[0-9a-f]{4}(?:\\s*-\\s*[0-9a-f]{4}){0,2}\\s*-\\s*(?:\\.{3}|…)';
const PREFIXED_ID_CORE_PATTERN =
  '(?:event|evt|member|local|source|drive|profile)_[a-z0-9_-]{6,}';
const TECH_ID_TOKEN_PATTERN = `(?:${UUID_CORE_PATTERN}|${TRUNCATED_UUID_CORE_PATTERN}|${PREFIXED_ID_CORE_PATTERN})`;

const BRACKETED_TECH_IDS_REGEX = new RegExp(
  `[ \\t]*(?:\\[(?:\\s*(?:id|source|sourceFileId|ref|event|file)\\s*[:=]\\s*)?${TECH_ID_TOKEN_PATTERN}(?:\\s*[,;]\\s*${TECH_ID_TOKEN_PATTERN})*\\s*\\]|\\((?:\\s*(?:id|source|sourceFileId|ref|event|file)\\s*[:=]\\s*)?${TECH_ID_TOKEN_PATTERN}(?:\\s*[,;]\\s*${TECH_ID_TOKEN_PATTERN})*\\s*\\))`,
  'gi',
);

const TRAILING_PARTIAL_TECH_ID_REGEX = new RegExp(
  `[ \\t]*(?:\\[(?:\\s*(?:id|source|sourceFileId|ref|event|file)\\s*[:=]\\s*)?(?:${PREFIXED_ID_CORE_PATTERN}|[0-9a-f]{8}\\s*-\\s*[0-9a-f\\s-]*(?:\\.{3}|…)?)|\\((?:\\s*(?:id|source|sourceFileId|ref|event|file)\\s*[:=]\\s*)?(?:${PREFIXED_ID_CORE_PATTERN}|[0-9a-f]{8}\\s*-\\s*[0-9a-f\\s-]*(?:\\.{3}|…)?))$`,
  'gi',
);

const STANDALONE_TECH_ID_REGEX = new RegExp(
  `[ \\t]*(?:\\b${UUID_CORE_PATTERN}\\b|\\b${PREFIXED_ID_CORE_PATTERN}\\b)`,
  'gi',
);

export function sanitizeAssistantResponseText(text: string): string {
  if (!text) return '';

  const urlPlaceholders: string[] = [];
  let cleaned = text.replace(/(?:https?:\/\/|www\.)[^\s<>"']+/gi, (match) => {
    const token = `__ASSIST_URL_${urlPlaceholders.length}__`;
    urlPlaceholders.push(match);
    return token;
  });

  cleaned = cleaned
    .replace(BRACKETED_TECH_IDS_REGEX, '')
    .replace(TRAILING_PARTIAL_TECH_ID_REGEX, '')
    .replace(STANDALONE_TECH_ID_REGEX, '')
    .replace(/[ \t]*(?:\[\s*\]|\(\s*\))/g, '');

  cleaned = cleaned
    .split('\n')
    .map((line) =>
      line
        .replace(/[ \t]+([,.;:!?])/g, '$1')
        .replace(/(\S)[ \t]{2,}/g, '$1 ')
        .replace(/[ \t]+$/, ''),
    )
    .join('\n');

  return cleaned.replace(/__ASSIST_URL_(\d+)__/g, (_match, index) => urlPlaceholders[Number(index)] ?? '');
}

export function parseAssistantMessageBlocks(text: string): AssistantMessageBlock[] {
  const lines = sanitizeAssistantResponseText(text)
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
