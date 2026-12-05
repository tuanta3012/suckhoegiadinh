/**
 * Date and Vietnamese person-name normalization utilities.
 */

const VIETNAM_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const VIETNAM_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatVietnamDateParts(date: Date, padZeros: boolean): string {
  const parts = VIETNAM_DATE_FORMATTER.formatToParts(date);
  const day = parts.find((part) => part.type === 'day')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const year = parts.find((part) => part.type === 'year')?.value;
  if (!day || !month || !year) return '';

  return `${padZeros ? day : String(Number(day))}/${padZeros ? month : String(Number(month))}/${year}`;
}

export function formatDateVN(dateStr?: string | null, padZeros: boolean = true): string {
  if (!dateStr || !dateStr.trim()) return '';
  const trimmed = dateStr.trim();

  const slashDateMatch = trimmed.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:$|[ T])/);
  if (slashDateMatch) {
    const [, day, month, year] = slashDateMatch;
    return `${padZeros ? day.padStart(2, '0') : String(Number(day))}/${padZeros ? month.padStart(2, '0') : String(Number(month))}/${year}`;
  }

  const isoDateMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateMatch) {
    const [, year, month, day] = isoDateMatch;
    return padZeros
      ? `${day.padStart(2, '0')}/${month.padStart(2, '0')}/${year}`
      : `${parseInt(day, 10)}/${parseInt(month, 10)}/${year}`;
  }

  const isoLocalDateTimeMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})(?:T|\s)/);
  if (isoLocalDateTimeMatch && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    return formatDateVN(isoLocalDateTimeMatch[1], padZeros);
  }

  const date = new Date(trimmed);
  if (!Number.isNaN(date.getTime())) return formatVietnamDateParts(date, padZeros);

  return trimmed;
}

export function formatTimeVN(value?: string | Date | null): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : VIETNAM_TIME_FORMATTER.format(value);
  }
  if (!value || !value.trim()) return '';

  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    const date = new Date(trimmed);
    if (!Number.isNaN(date.getTime())) return VIETNAM_TIME_FORMATTER.format(date);
  }

  const timeMatch = trimmed.match(/(^|[^\d])(\d{1,2})(?:\s*(?::|h|giờ)\s*)(\d{2})(?::\d{2})?\s*(AM|PM)?\b/i);
  if (!timeMatch) return trimmed;

  const [, prefix, rawHour, minute, meridiem] = timeMatch;
  let hour = Number(rawHour);
  if (minute.length !== 2 || hour > 23) return trimmed;
  if (meridiem) {
    if (hour < 1 || hour > 12) return trimmed;
    hour = hour % 12 + (meridiem.toUpperCase() === 'PM' ? 12 : 0);
  }

  const normalized = `${prefix}${String(hour).padStart(2, '0')}:${minute}`;
  return trimmed.replace(timeMatch[0], normalized);
}

/**
 * Chuẩn hóa chuỗi tiếng Việt: loại bỏ dấu, khoảng trắng thừa và ký tự đặc biệt.
 */
export function normalizeVietnamese(str?: string | null): string {
  if (!str) return '';
  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSamePersonName(name1?: string | null, name2?: string | null): boolean {
  if (!name1 || !name2) return false;
  const n1 = normalizeVietnamese(name1);
  const n2 = normalizeVietnamese(name2);
  if (!n1 || !n2) return false;
  if (n1 === n2) return true;

  const cleanPrefixes = (s: string) =>
    s
      .replace(/^(ho va ten|ho ten|ten bn|ten benh nhan|benh nhan|bn|khach hang|nguoi benh|ong|ba|anh|chi|chau|em)\s+/i, '')
      .replace(/\s+(nam|nu|tuoi|\d+\s*t|\d+\s*tuoi)$/i, '')
      .trim();

  const c1 = cleanPrefixes(n1);
  const c2 = cleanPrefixes(n2);
  if (c1 === c2) return true;

  if (c1.length >= 4 && c2.length >= 4) {
    if (c1.includes(c2) || c2.includes(c1)) return true;
  }

  const t1 = c1.split(' ').filter(Boolean);
  const t2 = c2.split(' ').filter(Boolean);
  if (t1.length >= 2 && t2.length >= 2) {
    const first1 = t1[t1.length - 1];
    const last1 = t1[0];
    const first2 = t2[t2.length - 1];
    const last2 = t2[0];
    if (first1 === first2 && last1 === last2) return true;
  }

  return false;
}

/**
 * Tự động chuẩn hóa tên thành viên khi tiếp nhận tài liệu.
 */
export function normalizeVietnameseProperName(
  extractedName?: string | null,
  existingMembers: Array<{ id: string; name: string }> = []
): string {
  if (!extractedName || !extractedName.trim()) return '';
  const cleanName = extractedName
    .replace(/^(ho va ten|ho ten|ten bn|ten benh nhan|benh nhan|bn|khach hang|nguoi benh|ong|ba|anh|chi|chau|em)\s+/i, '')
    .trim();

  for (const m of existingMembers) {
    if (m.name && isSamePersonName(cleanName, m.name)) {
      return m.name;
    }
  }

  return cleanName
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}
