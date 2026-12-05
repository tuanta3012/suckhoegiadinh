import { removeVietnameseAccents } from './deduplicationService';

const FOLLOW_UP_LABEL =
  /(?:tai\s*kham|hen\s*(?:tai\s*)?kham|kham\s*lai|tai\s*kiem\s*tra|kiem\s*tra\s*lai|quay\s*lai|follow[\s-]?up|appointment)/g;
const FOLLOW_UP_DATE_LABEL =
  /(?:hen\s*(?:(?:tai\s*)?kham(?:\s*lai)?|kham\s*lai)|tai\s*kham|kham\s*lai|tai\s*kiem\s*tra|kiem\s*tra\s*lai|follow[\s-]?up(?:\s+appointment)?|appointment)/g;
const LABELED_DATE =
  /\b(?:(\d{4})[./-](\d{1,2})[./-](\d{1,2})|(\d{1,2})[./-](\d{1,2})[./-](\d{4})|ngay\s+(\d{1,2})\s+thang\s+(\d{1,2})\s+nam\s+(\d{4}))\b/g;
const YEARLESS_LABELED_DATE = /\b(\d{1,2})[./-](\d{1,2})(?![./-]\d)\b/g;
const RESULT_LABEL = /\b(?:tra\s*ket\s*qua|ket\s*qua|sinh\s*thiet|giai\s*phau\s*benh|expected\s*result)\b/;
const DIRECT_DATE_CONNECTOR =
  /^(?:[\s:,-]|(?:vao|luc|ngay|on|du\s+kien|sang|trua|chieu|toi|morning|afternoon|evening)\b)*$/;
const CLAUSE_BOUNDARY = /[;\n!?]|\.(?=\s|$)/;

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

function inferYearlessAppointmentDate(
  dayText: string,
  monthText: string,
  referenceDate?: string,
): string | undefined {
  const referenceMatch = referenceDate?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!referenceMatch) return undefined;
  const referenceYear = Number(referenceMatch[1]);
  const day = Number(dayText);
  const month = Number(monthText);
  if (toIsoDate(referenceMatch[1], referenceMatch[2], referenceMatch[3]) !== referenceDate) {
    return undefined;
  }

  for (let year = referenceYear; year <= referenceYear + 4; year++) {
    const candidate = toIsoDate(String(year), String(month), String(day));
    if (candidate && candidate > referenceDate) return candidate;
  }
  return undefined;
}

export function hasFollowUpMention(text: string): boolean {
  FOLLOW_UP_LABEL.lastIndex = 0;
  return FOLLOW_UP_LABEL.test(removeVietnameseAccents(text).toLowerCase());
}

export function extractLabeledFollowUpDates(text: string, referenceDate?: string): string[] {
  const normalized = removeVietnameseAccents(text).toLowerCase();
  const dates = new Set<string>();
  FOLLOW_UP_DATE_LABEL.lastIndex = 0;

  let labelMatch: RegExpExecArray | null;
  while ((labelMatch = FOLLOW_UP_DATE_LABEL.exec(normalized))) {
    const textStart = labelMatch.index + labelMatch[0].length;
    const afterLabel = normalized.slice(textStart, textStart + 60);
    const boundedText = afterLabel.split(CLAUSE_BOUNDARY, 1)[0];
    LABELED_DATE.lastIndex = 0;

    let dateMatch: RegExpExecArray | null;
    let extractedDate: string | undefined;
    while ((dateMatch = LABELED_DATE.exec(boundedText))) {
      const connector = boundedText.slice(0, dateMatch.index);
      if (!DIRECT_DATE_CONNECTOR.test(connector)) break;
      if (RESULT_LABEL.test(connector)) break;
      extractedDate = normalizeDateMatch(dateMatch);
      break;
    }
    if (!extractedDate) {
      YEARLESS_LABELED_DATE.lastIndex = 0;
      const yearlessMatch = YEARLESS_LABELED_DATE.exec(boundedText);
      if (yearlessMatch) {
        const connector = boundedText.slice(0, yearlessMatch.index);
        if (DIRECT_DATE_CONNECTOR.test(connector) && !RESULT_LABEL.test(connector)) {
          extractedDate = inferYearlessAppointmentDate(
            yearlessMatch[1],
            yearlessMatch[2],
            referenceDate,
          );
        }
      }
    }
    if (extractedDate) dates.add(extractedDate);
  }

  return [...dates];
}
