import { removeVietnameseAccents } from './deduplicationService';

const FOLLOW_UP_LABEL =
  /(?:tai\s*kham|hen\s*(?:tai\s*)?kham|kham\s*lai|tai\s*kiem\s*tra|kiem\s*tra\s*lai|quay\s*lai|follow[\s-]?up|appointment)/g;
const LABELED_DATE =
  /\b(?:(\d{4})[./-](\d{1,2})[./-](\d{1,2})|(\d{1,2})[./-](\d{1,2})[./-](\d{4})|ngay\s+(\d{1,2})\s+thang\s+(\d{1,2})\s+nam\s+(\d{4}))\b/g;
const RESULT_LABEL = /\b(?:tra\s*ket\s*qua|ket\s*qua|sinh\s*thiet|giai\s*phau\s*benh|expected\s*result)\b/;

function toIsoDate(year: string, month: string, day: string): string | undefined {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    !Number.isInteger(y) ||
    !Number.isInteger(m) ||
    !Number.isInteger(d) ||
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return undefined;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeDateMatch(match: RegExpExecArray): string | undefined {
  if (match[1]) return toIsoDate(match[1], match[2], match[3]);
  if (match[4]) return toIsoDate(match[6], match[5], match[4]);
  return toIsoDate(match[9], match[8], match[7]);
}

export function hasFollowUpMention(text: string): boolean {
  FOLLOW_UP_LABEL.lastIndex = 0;
  return FOLLOW_UP_LABEL.test(removeVietnameseAccents(text).toLowerCase());
}

export function extractLabeledFollowUpDates(text: string): string[] {
  const normalized = removeVietnameseAccents(text).toLowerCase();
  const dates = new Set<string>();
  FOLLOW_UP_LABEL.lastIndex = 0;

  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = FOLLOW_UP_LABEL.exec(normalized))) {
    const textStart = labelMatch.index + labelMatch[0].length;
    const afterLabel = normalized.slice(textStart, textStart + 120);
    const boundedText = afterLabel.split(/[;\n]/, 1)[0];
    LABELED_DATE.lastIndex = 0;

    let dateMatch: RegExpExecArray | null;
    while ((dateMatch = LABELED_DATE.exec(boundedText))) {
      if (RESULT_LABEL.test(boundedText.slice(0, dateMatch.index))) continue;
      const isoDate = normalizeDateMatch(dateMatch);
      if (isoDate) dates.add(isoDate);
      break;
    }
  }

  return [...dates];
}
