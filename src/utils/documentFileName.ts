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

  const vietnameseDateMatch = raw.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})(?!\d)/);
  if (!vietnameseDateMatch) return undefined;

  const [, dayText, monthText, rawYear] = vietnameseDateMatch;
  const year = rawYear.length === 2
    ? Number(rawYear) <= 49 ? 2000 + Number(rawYear) : 1900 + Number(rawYear)
    : Number(rawYear);
  const month = Number(monthText);
  const day = Number(dayText);
  if (!isValidDate(year, month, day)) return undefined;

  const yearText = String(year);
  return `${yearText}-${monthText.padStart(2, '0')}-${dayText.padStart(2, '0')}`;
}

function latestDate(values: string[] = []): string | undefined {
  return values
    .map(normalizeIssueDate)
    .filter((date): date is string => Boolean(date))
    .sort()
    .at(-1);
}

function formatCompactDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}${month}${year.slice(-2)}`;
}

export function createOcrDocumentFileName(
  originalFileName: string,
  title?: string,
  documentIssuedDate?: string,
  reportTime?: string,
  latestRecordDates: string[] = [],
  uploadOperationId?: string,
): string {
  const operationSuffix = uploadOperationId
    ? uploadOperationId.replace(/[^a-z0-9]/gi, '').slice(0, 16).toLowerCase()
    : '';
  const normalizedTitle = normalizeVietnamese(title)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, operationSuffix ? 32 : 40)
    .replace(/-+$/g, '');
  const issueDate = normalizeIssueDate(documentIssuedDate) ||
    normalizeIssueDate(reportTime) ||
    latestDate(latestRecordDates);

  const extensionIndex = originalFileName.lastIndexOf('.');
  const hasExtension = extensionIndex > 0;
  const originalBaseName = hasExtension
    ? originalFileName.slice(0, extensionIndex)
    : originalFileName;
  const extension = hasExtension ? originalFileName.slice(extensionIndex) : '';
  const documentBaseName = normalizedTitle && issueDate
    ? `${normalizedTitle}-${formatCompactDate(issueDate)}`
    : normalizedTitle && operationSuffix
      ? normalizedTitle
      : originalBaseName;

  if (!operationSuffix && (!normalizedTitle || !issueDate)) return originalFileName;
  return `${documentBaseName}${operationSuffix ? `-${operationSuffix}` : ''}${extension}`;
}

export function makeUniqueFileName(fileName: string, existingFileNames: string[]): string {
  const existing = new Set(existingFileNames.map((name) => name.toLocaleLowerCase()));
  if (!existing.has(fileName.toLocaleLowerCase())) return fileName;

  const extensionIndex = fileName.lastIndexOf('.');
  const hasExtension = extensionIndex > 0;
  const baseName = hasExtension ? fileName.slice(0, extensionIndex) : fileName;
  const extension = hasExtension ? fileName.slice(extensionIndex) : '';
  let suffix = 2;
  let candidate = `${baseName}-${suffix}${extension}`;
  while (existing.has(candidate.toLocaleLowerCase())) {
    suffix++;
    candidate = `${baseName}-${suffix}${extension}`;
  }
  return candidate;
}
