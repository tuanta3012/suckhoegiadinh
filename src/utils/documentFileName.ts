import { normalizeVietnamese } from './formatters';

function isValidDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

function normalizeIssueDate(value?: string): string | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;

  const isoMatch = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/);
  if (isoMatch) {
    const [, yearText, monthText, dayText] = isoMatch;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    if (isValidDate(year, month, day)) {
      return `${yearText}-${monthText.padStart(2, '0')}-${dayText.padStart(2, '0')}`;
    }
  }

  const vietnameseDateMatch = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?!\d)/);
  if (!vietnameseDateMatch) return undefined;

  const [, dayText, monthText, yearText] = vietnameseDateMatch;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  if (!isValidDate(year, month, day)) return undefined;

  return `${yearText}-${monthText.padStart(2, '0')}-${dayText.padStart(2, '0')}`;
}

export function createOcrDocumentFileName(
  originalFileName: string,
  title?: string,
  documentIssuedDate?: string,
  reportTime?: string,
): string {
  const normalizedTitle = normalizeVietnamese(title)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '');
  const issueDate = normalizeIssueDate(documentIssuedDate) || normalizeIssueDate(reportTime);
  if (!normalizedTitle || !issueDate) return originalFileName;

  const extensionIndex = originalFileName.lastIndexOf('.');
  const hasExtension = extensionIndex > 0;
  const extension = hasExtension ? originalFileName.slice(extensionIndex) : '';

  return `${normalizedTitle}-${issueDate}${extension}`;
}
