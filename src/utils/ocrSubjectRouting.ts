import type { FamilyMember, HealthProfile } from '../types';
import { formatDateVN, normalizeVietnamese } from './formatters';

const UNKNOWN_SUBJECT_LABELS = new Set([
  'na',
  'n a',
  'n v',
  'unknown',
  'not identified',
  'chua ro',
  'chua ro ho ten',
  'khong ro',
  'khong ro ten',
  'khong xac dinh',
  'khong xac dinh duoc',
  'chua xac dinh',
  'khong doc duoc',
  'khong co thong tin',
  'benh nhan',
  'ten benh nhan',
  'nguoi benh',
  'nguoi kham',
  'khach hang',
  'nguoi lao dong',
  'ho ten',
  'ho va ten',
  'tre em',
  'em be',
  'patient',
  'patient name',
  'full name',
  'name',
]);

export function sanitizeOcrPatientName(value?: string): string {
  if (!value || typeof value !== 'string') return '';
  let cleaned = value
    .normalize('NFD')
    .replace(/[\u0900-\u097F\u0980-\u0EFF\u200B-\u200F\uFEFF]/g, '')
    .normalize('NFC')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip leading form labels / employee codes (including accented Vietnamese and ASCII forms)
  cleaned = cleaned
    .replace(
      /^(?:họ\s*(?:và\s*)?tên|ho\s*(?:va\s*)?ten|tên\s*(?:bệnh\s*nhân|bn|khách\s*hàng|người\s*(?:bệnh|khám|được\s*khám))|ten\s*(?:benh\s*nhan|bn|khach\s*hang|nguoi\s*(?:benh|kham))|bệnh\s*nhân|benh\s*nhan|người\s*(?:bệnh|khám|được\s*khám|lao\s*động)|nguoi\s*(?:benh|kham|lao\s*dong)|khách\s*hàng|khach\s*hang|nhân\s*viên|nhan\s*vien|nlđ|nld|bn|patient\s*name|full\s*name|patient|name)\s*[:\-–.]?\s*/i,
      '',
    )
    .replace(/^(?:mã\s*(?:nv|bn|kh)?\s*[:\-–]?\s*)?[a-z0-9_-]{2,12}\s*[-–|:]\s+/i, '')
    .trim();

  // Strip parenthetical / hyphenated demographic annotations anywhere in the name: "(Nam)", "(Nữ)", "(1986)", "(45 tuổi)", "(38t)", "(45)"
  cleaned = cleaned
    .replace(/\s*\([^)]*(?:tuổi|tuoi|năm|nam|nữ|nu|male|female|sinh|\b\d{2,4}\b|\b\d{1,3}\s*t\b)[^)]*\)/gi, ' ')
    .replace(/\s*\(\s*\d{1,3}\s*\)/g, ' ')
    .replace(/\s*[-–|/]\s*(?:nam|nữ|nu|male|female|\d{2,4}|\d{1,3}\s*(?:tuổi|tuoi|t))\b/gi, ' ')
    .trim();

  // Stop before inline medical / administrative labels and secondary metadata fields on the same line
  const metadataSplitMatch = cleaned.search(
    /(?:[\s,;|/]+)(?:giới\s*tính|gioi\s*tinh|gender|sex|ngày\s*sinh|ngay\s*sinh|năm\s*sinh|nam\s*sinh|namsinh|dob|date\s*of\s*birth|birth\s*date|tuổi|tuoi|age|cân\s*nặng(?:\/weight)?|can\s*nang|weight|chiều\s*cao(?:\/height)?|chieu\s*cao|height|huyết\s*áp|huyet\s*ap|blood\s*pressure|điện\s*thoại|dien\s*thoai|sđt|sdt|phone|tel|mobile|số\s*định\s*danh|so\s*dinh\s*danh|định\s*danh|dinh\s*danh|cccd|cmnd|căn\s*cước|can\s*cuoc|hộ\s*chiếu|passport|địa\s*chỉ|dia\s*chi|address|nơi\s*ở|thường\s*trú|mã\s*(?:hồ\s*sơ|hs|bn|nb|y\s*tế|người\s*bệnh|kh|nv|thẻ)|ma\s*(?:ho\s*so|hs|bn|nb|y\s*te|kh|nv|the)|(?:file|patient)\s*id|pid|mrn|tên\s*đơn\s*vị|ten\s*don\s*vi|đơn\s*vị|don\s*vi|công\s*ty|cong\s*ty|cơ\s*quan|walkin|walk-in|mã\s*thẻ(?:\s*bhyt)?|bhyt|medicare(?:\s*code)?|chẩn\s*đoán(?:\/diagnos(?:e|is))?|chan\s*doan|diagnos(?:e|is)|icd|thuốc(?:\s*điều\s*trị)?|thuoc|toa\s*thuốc|đơn\s*thuốc|bác\s*sĩ(?:\s*điều\s*trị)?|bac\s*si|doctor|dr\b|bs\b|bsck|khoa(?:\s*khám)?|phòng\s*khám|phòng|lời\s*dặn(?:\/remarks)?|loi\s*dan|remarks|hẹn\s*tái\s*khám|tái\s*khám|tên\s*(?:bố|mẹ|ba|phụ\s*huynh)|người\s*(?:nhà|thân|đưa\s*trẻ|giám\s*hộ)|ngày\s*(?:khám|lấy\s*mẫu|vào|ra|ký|in))\b/i,
  );
  if (metadataSplitMatch !== -1) {
    const candidatePrefix = cleaned.slice(0, metadataSplitMatch).trim();
    if (candidatePrefix.split(/\s+/).length >= 2) {
      cleaned = candidatePrefix;
    }
  }

  // Strip Vietnamese/English honorifics only when at least 2 words remain after stripping
  const honorificMatch = cleaned.match(
    /^(?:ông|ong|bà|ba|anh|chị|chi|em|cháu|chau|bé|be|cô|co|chú|chu|bác|bac|trẻ\s*em|tre\s*em|trẻ|tre|mr\.?|mrs\.?|ms\.?|miss)\s+(.+)$/i,
  );
  if (honorificMatch && honorificMatch[1].trim().split(/\s+/).length >= 2) {
    cleaned = honorificMatch[1].trim();
  }

  // Final trailing cleanup if colon/brackets/slashes remain
  cleaned = cleaned.replace(/^[:\-–.,;/|()\s]+|[:\-–.,;/|()\s]+$/g, '').trim();
  return cleaned.replace(/\s+/g, ' ');
}

export function isRecognizablePatientName(value?: string): value is string {
  const sanitized = sanitizeOcrPatientName(value);
  if (!sanitized || sanitized.length < 3) return false;
  const normalized = sanitized
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!normalized || UNKNOWN_SUBJECT_LABELS.has(normalized)) return false;
  // Require at least two alphabetic characters (avoid pure codes/numbers)
  return /[a-z]{2,}/.test(normalized);
}

export const OCR_BUFFER_MEMBER_NAME = 'Hồ sơ đệm OCR';

const OCR_BUFFER_MEMBER_NAMES = new Set([
  'ho so dem ocr',
  'ho so cho phan loai',
  'thanh vien dem ocr',
  'thanh vien dem',
  'thanh vien moi',
  'gia dinh',
  'cho phan loai',
]);

export function isOcrBufferMemberName(name?: string): boolean {
  const normalized = normalizeVietnamese(name || '');
  if (!normalized) return false;
  return (
    OCR_BUFFER_MEMBER_NAMES.has(normalized) ||
    normalized.startsWith('ho so dem') ||
    normalized.startsWith('thanh vien dem') ||
    normalized.startsWith('cho phan loai') ||
    normalized.includes('thanh vien moi')
  );
}

export function isOcrBufferMember(
  member?: Pick<FamilyMember, 'name' | 'email'> | null,
): boolean {
  if (!member) return false;
  if (member.email && member.email.trim()) return false;
  return isOcrBufferMemberName(member.name);
}

export function excludeOcrBufferMembers(members: FamilyMember[]): FamilyMember[] {
  return members.filter((member) => !isOcrBufferMember(member));
}

export function findOcrBufferMember(members: FamilyMember[]): FamilyMember | undefined {
  return (
    members.find(
      (member) =>
        isOcrBufferMember(member) &&
        normalizeVietnamese(member.name) === normalizeVietnamese(OCR_BUFFER_MEMBER_NAME),
    ) || members.find((member) => isOcrBufferMember(member))
  );
}

export function shouldReuseEmptyOcrPlaceholder(
  isWorkspaceAdmin: boolean,
  placeholderAvailable: boolean,
  hasNameConflict = false,
): boolean {
  return isWorkspaceAdmin && placeholderAvailable && !hasNameConflict;
}

function normalizePatientName(value: string): string {
  const sanitized = sanitizeOcrPatientName(value);
  let normalized = normalizeVietnamese(sanitized)
    .replace(/^(ho va ten|ho ten|ten bn|ten benh nhan|benh nhan|bn|nguoi benh|nguoi kham|khach hang|nguoi lao dong|nld)\s+/, '')
    .trim();
  const honorificStripped = normalized
    .replace(/^(ong|ba|anh|chi|em|chau|be|co|chu|bac|tre em|tre)\s+/, '')
    .trim();
  if (honorificStripped.split(/\s+/).length >= 2) {
    normalized = honorificStripped;
  }
  return normalized;
}

function normalizeExactPatientName(value: string): string {
  return sanitizeOcrPatientName(value)
    .normalize('NFC')
    .toLocaleLowerCase('vi-VN')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeNameTokens(value?: string): string[] {
  if (!value) return [];
  const normalized = normalizePatientName(value);
  if (!normalized) return [];
  return normalized.split(/\s+/).filter(Boolean);
}

export function extractPatientNameFallbackFromText(
  extracted: Record<string, unknown>,
  rawPageTexts: string[] = [],
): string | undefined {
  const candidates: string[] = [];

  // 1. Check structured extractedData fields first
  const extractedData = extracted.extractedData;
  if (extractedData && typeof extractedData === 'object' && !Array.isArray(extractedData)) {
    for (const [key, val] of Object.entries(extractedData as Record<string, unknown>)) {
      if (typeof val !== 'string') continue;
      if (/patient|name|ho.?ten|benh.?nhan|khach.?hang|nguoi.?kham/i.test(key)) {
        candidates.push(val);
      }
    }
  }

  // 2. Scan notes, title, and OCR pageTexts for explicit Vietnamese/English patient-name labels
  const textSources: string[] = [];
  if (typeof extracted.notes === 'string') textSources.push(extracted.notes);
  if (typeof extracted.title === 'string') textSources.push(extracted.title);
  for (const page of rawPageTexts) {
    if (typeof page === 'string' && page.trim()) textSources.push(page);
  }

  const labelPattern =
    /(?:họ\s*(?:và\s*)?tên|họ\s*tên|tên\s*(?:bệnh\s*nhân|bn|khách\s*hàng|người\s*khám)|bệnh\s*nhân|khách\s*hàng|người\s*(?:được\s*khám|lao\s*động)|patient\s*name|full\s*name)\s*[:\-–]\s*([^\n\r,;(|/]{3,65})/gi;

  for (const sourceText of textSources) {
    for (const match of sourceText.matchAll(labelPattern)) {
      const rawCandidate = match[1]
        // Stop before inline secondary labels on the same line
        .split(/\s+(?:giới\s*tính|ngày\s*sinh|năm\s*sinh|namsinh|tuổi|mã\s*(?:bn|nv|hs|y\s*tế)|địa\s*chỉ|sđt|điện\s*thoại|dob|age|gender|sex)\b/i)[0]
        .trim();
      if (rawCandidate) candidates.push(rawCandidate);
    }
  }

  for (const candidate of candidates) {
    const sanitized = sanitizeOcrPatientName(candidate);
    if (isRecognizablePatientName(sanitized) && sanitized.split(/\s+/).length >= 2) {
      return sanitized;
    }
  }

  return undefined;
}

export function normalizeBirthDate(value?: string): string | undefined {
  if (!value) return undefined;
  const iso = value.trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  const vietnamese = value.trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:\s.*)?$/);
  if (vietnamese) {
    return `${vietnamese[3]}-${vietnamese[2].padStart(2, '0')}-${vietnamese[1].padStart(2, '0')}`;
  }
  return undefined;
}

function normalizeGender(value?: string): 'male' | 'female' | undefined {
  const normalized = normalizeVietnamese(value);
  if (['male', 'nam', 'm'].includes(normalized)) return 'male';
  if (['female', 'nu', 'f'].includes(normalized)) return 'female';
  return undefined;
}

export function areGendersCompatible(left?: string, right?: string): boolean {
  const normLeft = normalizeGender(left);
  const normRight = normalizeGender(right);
  if (!normLeft || !normRight) return true;
  return normLeft === normRight;
}

function tokensSubsetMatch(
  shorter: string[],
  longer: string[],
  allowInitials: boolean,
): boolean {
  if (shorter.length < 2 || longer.length < shorter.length) return false;
  const used = new Array<boolean>(longer.length).fill(false);
  let fullTokenMatches = 0;

  // Match exact full tokens first so initials cannot greedily consume a full token
  for (const token of shorter) {
    if (token.length < 2) continue;
    const exactIdx = longer.findIndex((candidate, idx) => !used[idx] && candidate === token);
    if (exactIdx === -1) return false;
    used[exactIdx] = true;
    fullTokenMatches++;
  }

  for (const token of shorter) {
    if (token.length >= 2) continue;
    if (!allowInitials) return false;
    const initialIdx = longer.findIndex(
      (candidate, idx) => !used[idx] && candidate.startsWith(token),
    );
    if (initialIdx === -1) return false;
    used[initialIdx] = true;
  }

  return fullTokenMatches >= 2;
}

function levenshteinDistance(left: string, right: string): number {
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex++) {
    const current = [leftIndex];
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex++) {
      const insertion = current[rightIndex - 1] + 1;
      const deletion = previous[rightIndex] + 1;
      const substitution = previous[rightIndex - 1] + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1);
      current[rightIndex] = Math.min(insertion, deletion, substitution);
    }
    for (let index = 0; index <= right.length; index++) previous[index] = current[index];
  }
  return previous[right.length];
}

function nameSimilarity(nameA: string, nameB: string): number {
  const tokensA = normalizeNameTokens(nameA);
  const tokensB = normalizeNameTokens(nameB);
  if (tokensA.length === 0 || tokensB.length === 0) return 0;
  const fullA = tokensA.join(' ');
  const fullB = tokensB.join(' ');
  const fullDistance = levenshteinDistance(fullA, fullB);
  const fullSimilarity = 1 - fullDistance / Math.max(fullA.length, fullB.length, 1);

  const shorter = tokensA.length <= tokensB.length ? tokensA : tokensB;
  const longer = tokensA.length <= tokensB.length ? tokensB : tokensA;
  const used = new Array<boolean>(longer.length).fill(false);
  let matchedTokens = 0;
  let tokenDistanceScore = 0;
  for (const shortToken of shorter) {
    let bestIndex = -1;
    let bestSimilarity = 0;
    longer.forEach((longToken, index) => {
      if (used[index]) return;
      const distance = levenshteinDistance(shortToken, longToken);
      const similarity = 1 - distance / Math.max(shortToken.length, longToken.length, 1);
      if (similarity > bestSimilarity) {
        bestSimilarity = similarity;
        bestIndex = index;
      }
    });
    if (bestSimilarity >= 0.72) {
      used[bestIndex] = true;
      matchedTokens++;
      tokenDistanceScore += bestSimilarity;
    }
  }
  const tokenSimilarity =
    matchedTokens > 0
      ? (tokenDistanceScore / shorter.length) * (matchedTokens / longer.length)
      : 0;
  return Math.max(fullSimilarity, tokenSimilarity);
}

function rankOcrSubjectCandidates(
  patientName: string,
  candidates: FamilyMember[],
  patientBirthDate?: string,
): FamilyMember[] {
  const birthDate = normalizeBirthDate(patientBirthDate);
  const uniqueCandidates = [...new Map(candidates.map((candidate) => [candidate.id, candidate])).values()];
  return uniqueCandidates.sort((left, right) => {
    const similarityDifference =
      nameSimilarity(patientName, right.name) - nameSimilarity(patientName, left.name);
    if (similarityDifference !== 0) return similarityDifference;
    const leftBirthMatches = Number(Boolean(birthDate && normalizeBirthDate(left.birthDate) === birthDate));
    const rightBirthMatches = Number(Boolean(birthDate && normalizeBirthDate(right.birthDate) === birthDate));
    return rightBirthMatches - leftBirthMatches;
  });
}

export function areNamesProbablySamePerson(
  nameA: string,
  nameB: string,
  options?: { sameBirthDate?: boolean },
): boolean {
  const tokensA = normalizeNameTokens(nameA);
  const tokensB = normalizeNameTokens(nameB);
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  if (tokensA.join(' ') === tokensB.join(' ')) return true;

  // Check exact bag-of-words reorder (e.g. "Minh Truong" vs "Truong Minh")
  if (tokensA.length === tokensB.length) {
    const sortedA = [...tokensA].sort().join(' ');
    const sortedB = [...tokensB].sort().join(' ');
    if (sortedA === sortedB && tokensA.length >= 2) {
      return true;
    }
  }

  const similarity = nameSimilarity(nameA, nameB);
  if (similarity >= (options?.sameBirthDate ? 0.72 : 0.88)) return true;

  const shorter = tokensA.length <= tokensB.length ? tokensA : tokensB;
  const longer = tokensA.length <= tokensB.length ? tokensB : tokensA;
  const allowInitials = Boolean(options?.sameBirthDate);

  return tokensSubsetMatch(shorter, longer, allowInitials);
}

export function findProbableDuplicateMembersForInput(
  input: { name: string; birthDate?: string; gender?: string; excludeMemberId?: string },
  members: FamilyMember[],
): FamilyMember[] {
  if (!isRecognizablePatientName(input.name)) return [];
  const realMembers = excludeOcrBufferMembers(members);
  const normalizedInputName = normalizePatientName(input.name);
  const inputBirth = normalizeBirthDate(input.birthDate);
  const inputGender = normalizeGender(input.gender);

  return realMembers.filter((member) => {
    if (input.excludeMemberId && member.id === input.excludeMemberId) return false;
    const memberBirth = normalizeBirthDate(member.birthDate);
    if (!areGendersCompatible(inputGender, member.gender)) return false;

    const normalizedMemberName = normalizePatientName(member.name);
    if (normalizedMemberName === normalizedInputName) return true;
    const sameBirthDate = Boolean(inputBirth && memberBirth && inputBirth === memberBirth);
    if (inputBirth && memberBirth && inputBirth !== memberBirth) {
      const sameYear = inputBirth.slice(0, 4) === memberBirth.slice(0, 4);
      const similarity = nameSimilarity(input.name, member.name);
      if (!sameYear && similarity < 0.95) return false;
      if (sameYear && similarity < 0.82) return false;
    }
    return areNamesProbablySamePerson(input.name, member.name, { sameBirthDate });
  });
}

export function findMemberByOcrPatientName(
  patientName: string,
  members: FamilyMember[],
  patientBirthDate?: string,
  patientGender?: string,
): { matched?: FamilyMember; candidates: FamilyMember[]; probableMatches: FamilyMember[] } {
  if (!isRecognizablePatientName(patientName)) {
    return { candidates: [], probableMatches: [] };
  }
  const normalizedName = normalizePatientName(patientName);
  if (!normalizedName) {
    return { candidates: [], probableMatches: [] };
  }

  const realMembers = excludeOcrBufferMembers(members);
  const birthDate = normalizeBirthDate(patientBirthDate);
  const gender = normalizeGender(patientGender);

  const probableMatches = rankOcrSubjectCandidates(
    patientName,
    findProbableDuplicateMembersForInput(
      { name: patientName, birthDate: patientBirthDate, gender: patientGender },
      realMembers,
    ),
    birthDate,
  );

  // Exact normalized names plus matching day and month are strong evidence
  // when OCR misreads the birth year, but only if the match is unique.
  if (birthDate) {
    const exactNameMatches = realMembers.filter((member) =>
      normalizeExactPatientName(member.name) === normalizeExactPatientName(patientName) &&
      areGendersCompatible(gender, member.gender),
    );
    const exactNameBirthDate = exactNameMatches.length === 1
      ? normalizeBirthDate(exactNameMatches[0].birthDate)
      : undefined;
    const hasCompetingBirthMatch = Boolean(
      exactNameMatches.length === 1 &&
      realMembers.some((member) => {
        if (
          member.id === exactNameMatches[0].id ||
          !areGendersCompatible(gender, member.gender) ||
          nameSimilarity(patientName, member.name) < 0.72
        ) {
          return false;
        }
        const memberBirthDate = normalizeBirthDate(member.birthDate);
        return Boolean(
          memberBirthDate &&
          memberBirthDate.slice(5) === birthDate.slice(5) &&
          Math.abs(Number(memberBirthDate.slice(0, 4)) - Number(birthDate.slice(0, 4))) <= 2,
        );
      }),
    );
    if (
      exactNameMatches.length === 1 &&
      exactNameBirthDate?.slice(5) === birthDate.slice(5) &&
      Math.abs(Number(exactNameBirthDate.slice(0, 4)) - Number(birthDate.slice(0, 4))) <= 2 &&
      !hasCompetingBirthMatch
    ) {
      return {
        matched: exactNameMatches[0],
        candidates: [exactNameMatches[0]],
        probableMatches: [],
      };
    }
  }

  // If there is a probable duplicate with the exact same birthdate (e.g. "Minh Truong" vs "Trương Quang Minh"),
  // automatically route to the existing profile without requiring manual confirmation.
  if (birthDate) {
    const exactBirthMatches = realMembers.filter(
      (member) =>
        normalizeBirthDate(member.birthDate) === birthDate &&
        areGendersCompatible(gender, member.gender) &&
        nameSimilarity(patientName, member.name) >= 0.72,
    );
    if (exactBirthMatches.length === 1) {
      const exactBirthMatch = exactBirthMatches[0];
      const similarity = nameSimilarity(patientName, exactBirthMatch.name);
      if (similarity >= 0.72) {
        return { matched: exactBirthMatch, candidates: [exactBirthMatch], probableMatches: [] };
      }
    }
  }
  if (probableMatches.length === 1) {
    const single = probableMatches[0];
    const singleTokens = normalizeNameTokens(single.name);
    const ocrTokens = normalizeNameTokens(normalizedName);
    const isMemberFullyContained =
      singleTokens.length >= 2 && tokensSubsetMatch(singleTokens, ocrTokens, false);
    const isExactTokenSet =
      singleTokens.length >= 2 &&
      ocrTokens.length >= 2 &&
      [...singleTokens].sort().join(' ') === [...ocrTokens].sort().join(' ');
    const isBirthDateConfirmed = Boolean(
      birthDate && normalizeBirthDate(single.birthDate) === birthDate,
    );
    const hasCompetingExactBirthMatch = Boolean(
      isBirthDateConfirmed &&
      realMembers.some((member) =>
        member.id !== single.id &&
        normalizeBirthDate(member.birthDate) === birthDate &&
        areGendersCompatible(gender, member.gender) &&
        nameSimilarity(patientName, member.name) >= 0.72,
      ),
    );

    if (
      (isMemberFullyContained || isExactTokenSet || isBirthDateConfirmed) &&
      !hasCompetingExactBirthMatch
    ) {
      const memberBirth = normalizeBirthDate(single.birthDate);
      const birthConflict = Boolean(birthDate && memberBirth && birthDate !== memberBirth);
      const genderConflict = !areGendersCompatible(gender, single.gender);
      if (!birthConflict && !genderConflict) {
        return { matched: single, candidates: [single], probableMatches: [] };
      }
    }
  }

  const ocrTokens = normalizeNameTokens(normalizedName);
  const fuzzyCandidates = realMembers
    .map((member) => ({
      member,
      similarity: nameSimilarity(patientName, member.name),
      memberBirth: normalizeBirthDate(member.birthDate),
      memberTokens: normalizeNameTokens(member.name),
    }))
    .filter(({ member, similarity, memberBirth, memberTokens }) => {
      const conflictingBirthYear = Boolean(
        birthDate && memberBirth && birthDate.slice(0, 4) !== memberBirth.slice(0, 4),
      );
      if (similarity < (conflictingBirthYear ? 0.88 : 0.72)) return false;
      if (!areGendersCompatible(gender, member.gender)) return false;
      if (!birthDate || !memberBirth) {
        const ocrLast = ocrTokens[ocrTokens.length - 1];
        const memberLast = memberTokens[memberTokens.length - 1];
        if (ocrLast && memberLast && ocrLast !== memberLast) {
          return false;
        }
      }
      return true;
    });
  const fuzzyMatches = fuzzyCandidates.filter(({ similarity, memberBirth }) => {
    if (!birthDate || !memberBirth) return similarity >= 0.88;
    if (birthDate === memberBirth) return similarity >= 0.72;
    if (birthDate.slice(0, 4) === memberBirth.slice(0, 4)) {
      return similarity >= 0.82;
    }
    return false;
  });
  const possibleMatches = rankOcrSubjectCandidates(
    patientName,
    [...probableMatches, ...fuzzyCandidates.map(({ member }) => member)],
    birthDate,
  );
  if (fuzzyMatches.length === 1) {
    const fuzzyMatch = fuzzyMatches[0];
    const runnerUp = possibleMatches.find((candidate) => {
      if (candidate.id === fuzzyMatch.member.id) return false;
      const candidateBirth = normalizeBirthDate(candidate.birthDate);
      return !(
        birthDate &&
        candidateBirth &&
        birthDate.slice(0, 4) !== candidateBirth.slice(0, 4)
      );
    });
    const hasClearMargin =
      !runnerUp ||
      fuzzyMatch.similarity - nameSimilarity(patientName, runnerUp.name) >= 0.08;
    if (
      (birthDate && fuzzyMatch.memberBirth
        ? birthDate === fuzzyMatch.memberBirth || birthDate.slice(0, 4) === fuzzyMatch.memberBirth.slice(0, 4)
        : fuzzyMatch.similarity >= 0.88)
      && fuzzyMatch.similarity >= 0.82
      && hasClearMargin
    ) {
      return { matched: fuzzyMatch.member, candidates: [fuzzyMatch.member], probableMatches: [] };
    }
  }

  const nameMatches = realMembers.filter(
    (member) => normalizePatientName(member.name) === normalizedName,
  );
  if (nameMatches.length === 0) {
    return { candidates: [], probableMatches: possibleMatches };
  }

  const candidates = nameMatches.filter((member) => {
    const memberBirthDate = normalizeBirthDate(member.birthDate);
    if (birthDate && memberBirthDate && birthDate !== memberBirthDate) return false;
    const memberGender = normalizeGender(member.gender);
    if (gender && memberGender && gender !== memberGender) return false;
    return true;
  });
  if (
    candidates.length === 1 &&
    possibleMatches.some((candidate) => candidate.id !== candidates[0].id)
  ) {
    return {
      matched: undefined,
      candidates,
      probableMatches: possibleMatches,
    };
  }
  if (candidates.length === 1) {
    return { matched: candidates[0], candidates, probableMatches: [] };
  }

  // When multiple family members share the same name, try same-year + gender disambiguation
  if (candidates.length === 0 && nameMatches.length > 1 && birthDate) {
    const birthYear = birthDate.slice(0, 4);
    const softCandidates = nameMatches.filter((member) => {
      const memberBirthDate = normalizeBirthDate(member.birthDate);
      if (memberBirthDate && memberBirthDate.slice(0, 4) !== birthYear) return false;
      const memberGender = normalizeGender(member.gender);
      if (gender && memberGender && gender !== memberGender) return false;
      return true;
    });
    if (
      softCandidates.length === 1 &&
      possibleMatches.every((candidate) => candidate.id === softCandidates[0].id)
    ) {
      return { matched: softCandidates[0], candidates: softCandidates, probableMatches: [] };
    }
  }

  // If there is exactly ONE family member matching a full (2+ word) name,
  // still auto-assign when OCR/profile has a placeholder DOB (e.g. 01/01/YYYY),
  // a digit typo, or a default/mismatched gender flag.
  if (
    candidates.length === 0 &&
    nameMatches.length === 1 &&
    normalizedName.split(/\s+/).length >= 2
  ) {
    const soleMatch = nameMatches[0];
    const memberBirthDate = normalizeBirthDate(soleMatch.birthDate);
    const birthYearAllowed =
      !birthDate ||
      !memberBirthDate ||
      (
        birthDate.slice(0, 4) === memberBirthDate.slice(0, 4) ||
        Math.abs(Number(birthDate.slice(0, 4)) - Number(memberBirthDate.slice(0, 4))) <= 1
      );
    if (
      birthYearAllowed &&
      possibleMatches.every((candidate) => candidate.id === soleMatch.id)
    ) {
      return { matched: soleMatch, candidates: nameMatches, probableMatches: [] };
    }
  }

  return {
    matched: undefined,
    candidates,
    probableMatches: rankOcrSubjectCandidates(
      patientName,
      [...possibleMatches, ...(candidates.length > 0 ? candidates : nameMatches)],
      birthDate,
    ),
  };
}

export function hasSameNameMemberConflict(
  patientName: string,
  members: FamilyMember[],
): boolean {
  if (!isRecognizablePatientName(patientName)) return false;
  const realMembers = excludeOcrBufferMembers(members);
  const normalizedName = normalizePatientName(patientName);
  if (!normalizedName) return false;
  return realMembers.some((member) => normalizePatientName(member.name) === normalizedName);
}

export function isOcrSubjectMatchedToMember(
  patientName: string | undefined,
  member: FamilyMember,
  members: FamilyMember[],
  patientBirthDate?: string,
  patientGender?: string,
): boolean {
  if (!patientName) return false;
  const sanitized = sanitizeOcrPatientName(patientName);
  if (!sanitized) return false;

  const result = findMemberByOcrPatientName(
    sanitized,
    members,
    patientBirthDate,
    patientGender,
  );
  if (result.probableMatches.length > 1) return false;
  return result.matched?.id === member.id;
}

export interface DuplicateMemberPair {
  id: string;
  primary: FamilyMember;
  duplicate: FamilyMember;
  reason: string;
}

function hasVietnameseDiacritics(value: string): boolean {
  return value.normalize('NFC') !== normalizeVietnamese(value) && /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(value);
}

function scoreMemberCompleteness(
  member: FamilyMember,
  profile: HealthProfile | undefined,
  index: number,
): number {
  let score = 0;
  if (member.email && member.email.trim()) score += 100_000;
  score += (profile?.timeline?.length || 0) * 1_000;
  score += (profile?.sources?.length || 0) * 100;
  if (hasVietnameseDiacritics(member.name)) score += 40;
  score += Math.min(20, normalizeNameTokens(member.name).length * 5);
  if (member.gender === 'male' || member.gender === 'female') score += 10;
  if (normalizeBirthDate(member.birthDate)) score += 10;
  if (!member.driveFolderId.startsWith('local_')) score += 5;
  score -= index * 0.001;
  return score;
}

export function findDuplicateFamilyMemberPairs(
  members: FamilyMember[],
  profiles: Record<string, HealthProfile>,
): DuplicateMemberPair[] {
  const realMembers = excludeOcrBufferMembers(members);
  const pairs: DuplicateMemberPair[] = [];
  for (let i = 0; i < realMembers.length; i++) {
    for (let j = i + 1; j < realMembers.length; j++) {
      const a = realMembers[i];
      const b = realMembers[j];
      if (!areGendersCompatible(a.gender, b.gender)) continue;
      const birthA = normalizeBirthDate(a.birthDate);
      const birthB = normalizeBirthDate(b.birthDate);
      if (birthA && birthB && birthA !== birthB) continue;

      const sameBirthDate = Boolean(birthA && birthB && birthA === birthB);
      const exactSameName = normalizePatientName(a.name) === normalizePatientName(b.name);
      const similarName = areNamesProbablySamePerson(a.name, b.name, { sameBirthDate });
      if (!exactSameName && !similarName) continue;

      const scoreA = scoreMemberCompleteness(a, profiles[a.id], i);
      const scoreB = scoreMemberCompleteness(b, profiles[b.id], j);
      const [primary, duplicate] = scoreA >= scoreB ? [a, b] : [b, a];

      const reasons: string[] = [];
      if (sameBirthDate && birthA) {
        reasons.push(`Cùng ngày sinh ${formatDateVN(birthA) || birthA}`);
      }
      reasons.push(exactSameName ? 'trùng họ tên' : 'tên tương đồng / đảo thứ tự');

      pairs.push({
        id: [a.id, b.id].sort().join('::'),
        primary,
        duplicate,
        reason: reasons.join(' · '),
      });
    }
  }
  return pairs;
}

