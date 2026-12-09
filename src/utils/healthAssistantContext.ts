import { sanitizeAssistantResponseText } from './assistantMessageFormatting';
import { normalizeVietnamese } from './formatters';

export interface HealthAssistantHistoryMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface HealthAssistantCitation {
  title: string;
  url: string;
}

const MAX_HISTORY_MESSAGES = 10;
const MAX_HISTORY_MESSAGE_LENGTH = 1_200;
const MAX_REFERENCED_MEMBERS = 4;
const MEDICAL_SOURCE_DOMAINS = [
  'who.int',
  'moh.gov.vn',
  'cdc.gov',
  'nhs.uk',
  'medlineplus.gov',
  'pubmed.ncbi.nlm.nih.gov',
  'ncbi.nlm.nih.gov',
  'nih.gov',
  'fda.gov',
  'ema.europa.eu',
  'cancer.gov',
  'mayoclinic.org',
  'clevelandclinic.org',
  'heart.org',
  'msdmanuals.com',
  'merckmanuals.com',
  'uptodate.com',
  'drugs.com',
  'diabetes.org',
  'kidney.org',
  'endocrine.org',
  'webmd.com',
  'healthline.com',
  'medscape.com',
  'bmj.com',
  'nejm.org',
  'thelancet.com',
  'cochrane.org',
  'vinmec.com',
  'tamanhhospital.vn',
  'bachmai.gov.vn',
  'benhvien108.vn',
  'medlatec.vn',
  'suckhoedoisong.vn',
  'bvnguyentriphuong.com.vn',
  'nhidong.org.vn',
  'bvdaihoc.com.vn',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isSelfReferenceQuery(normalizedQuestion: string): boolean {
  return /\b(?:cua toi|cua minh|ban than|ho so toi|ho so minh|toi dang|toi bi|toi co|toi uong|toi kham|minh dang|minh bi|minh co)\b/.test(
    normalizedQuestion,
  );
}

function hasSingleTokenPersonContext(
  originalText: string,
  normalizedText: string,
  normalizedToken: string,
  originalLastWord: string,
): boolean {
  if (!normalizedToken || normalizedToken.length < 2) return false;
  const escapedToken = escapeRegExp(normalizedToken);
  const haystack = ` ${normalizedText} `;
  if (!haystack.includes(` ${normalizedToken} `)) return false;

  // Exclude obvious common Vietnamese phrases that collide with given names (e.g., "binh thuong", "an uong", "ăn")
  if (
    normalizedToken === 'binh' &&
    /(?:^|\s)binh\s+thuong(?:\s|$)/i.test(normalizedText) &&
    !new RegExp(`(?:^|\\s)(?:cua|cho|ho so|suc khoe|ket qua)\\s+${escapedToken}(?:\\s|$)`, 'i').test(normalizedText)
  ) {
    return false;
  }
  if (
    normalizedToken === 'an' &&
    (/(?<!\p{L})ăn(?!\p{L})/iu.test(originalText) || /(?:^|\s)an\s+uong(?:\s|$)/i.test(normalizedText)) &&
    !new RegExp(`(?:^|\\s)(?:cua|cho|ho so|suc khoe|ket qua)\\s+${escapedToken}(?:\\s|$)`, 'i').test(normalizedText)
  ) {
    return false;
  }

  // If the member's original last word has no 'ă'/'â', reject when the matched word in originalText uses 'ă'/'â' (e.g. "ăn" != "An")
  if (!/[ăâ]/i.test(originalLastWord)) {
    const wordsInOriginal = originalText.trim().split(/[^\p{L}\p{M}0-9]+/u).filter(Boolean);
    const matchingOriginalWords = wordsInOriginal.filter(
      (word) => normalizeVietnamese(word) === normalizedToken,
    );
    if (
      matchingOriginalWords.length > 0 &&
      matchingOriginalWords.every((word) => /[ăâ]/i.test(word))
    ) {
      return false;
    }
  }

  const precededPattern = new RegExp(
    `(?:^|\\s)(?:cua|cho|ve|ho so(?: cua)?|ket qua(?: cua)?|suc khoe(?: cua)?|benh an(?: cua)?|don thuoc(?: cua)?|chi so(?: cua)?|huyet ap(?: cua)?|duong huyet(?: cua)?|bo|me|vo|chong|con|anh|chi|em|ong|ba|co|chu|bac|be|chau)\\s+${escapedToken}(?:\\s|$)`,
    'i',
  );
  if (precededPattern.test(normalizedText)) return true;

  const followedPattern = new RegExp(
    `(?:^|\\s)${escapedToken}\\s+(?:co|bi|dang|da|vua|se|uong|kham|xet nghiem|thi sao|the nao|nhu the nao|bao nhieu|la bao nhieu|khong)(?:\\s|$)`,
    'i',
  );
  if (followedPattern.test(normalizedText)) return true;

  // Check mid-sentence capitalized exact token (with or without diacritics)
  const words = originalText.trim().split(/[^\p{L}\p{M}0-9]+/u).filter(Boolean);
  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    const firstChar = word.charAt(0);
    if (
      firstChar === firstChar.toLocaleUpperCase() &&
      firstChar !== firstChar.toLocaleLowerCase() &&
      (normalizeVietnamese(word) === normalizedToken ||
        word.toLocaleLowerCase() === originalLastWord.toLocaleLowerCase())
    ) {
      return true;
    }
  }

  return false;
}

function matchMemberPhraseInText<T extends { id: string; name: string }>(
  text: string,
  member: T,
): { score: number; matchedNormalizedPhrase?: string } {
  const normalizedText = normalizeVietnamese(text);
  if (!normalizedText) return { score: 0 };
  const haystack = ` ${normalizedText} `;

  const rawName = (member.name || '').trim();
  const normalizedFull = normalizeVietnamese(rawName);
  if (!normalizedFull) return { score: 0 };

  const tokens = normalizedFull.split(' ').filter(Boolean);
  const originalTokens = rawName.split(/\s+/).filter(Boolean);
  const originalLastWord = originalTokens[originalTokens.length - 1] || '';

  if (haystack.includes(` ${normalizedFull} `)) {
    return { score: 100 + tokens.length * 5, matchedNormalizedPhrase: normalizedFull };
  }

  // Trailing multi-word given names (e.g. "Vũ Thị Tú Anh" -> "Thị Tú Anh", "Tú Anh")
  for (let len = tokens.length - 1; len >= 2; len--) {
    const suffix = tokens.slice(-len).join(' ');
    if (suffix.length >= 3 && haystack.includes(` ${suffix} `)) {
      return { score: 70 + len * 5, matchedNormalizedPhrase: suffix };
    }
  }

  // First + last name (e.g. "Vũ Anh" for "Vũ Thị Tú Anh")
  if (tokens.length >= 3) {
    const firstAndLast = `${tokens[0]} ${tokens[tokens.length - 1]}`;
    if (haystack.includes(` ${firstAndLast} `)) {
      return { score: 65, matchedNormalizedPhrase: firstAndLast };
    }
  }

  // Single given name (last token) with person-reference disambiguation
  const lastToken = tokens[tokens.length - 1];
  if (
    lastToken &&
    hasSingleTokenPersonContext(text, normalizedText, lastToken, originalLastWord)
  ) {
    return { score: 45, matchedNormalizedPhrase: lastToken };
  }

  return { score: 0 };
}

function stripNormalizedPhraseFromText(text: string, normalizedPhrase: string): string {
  const phraseTokens = normalizedPhrase.split(' ').filter(Boolean);
  if (phraseTokens.length === 0) return text;
  const words = text.split(/\s+/).filter(Boolean);
  const normWords = words.map((w) => normalizeVietnamese(w));
  const kept: string[] = [];
  for (let i = 0; i < words.length; i++) {
    let matches = true;
    if (i + phraseTokens.length <= words.length) {
      for (let j = 0; j < phraseTokens.length; j++) {
        if (normWords[i + j] !== phraseTokens[j]) {
          matches = false;
          break;
        }
      }
    } else {
      matches = false;
    }
    if (matches) {
      i += phraseTokens.length - 1;
    } else {
      kept.push(words[i]);
    }
  }
  return kept.join(' ');
}

function matchMemberRoleInText<T extends { id: string; name: string; role?: string }>(
  text: string,
  member: T,
): boolean {
  const rawRole = typeof member.role === 'string' ? normalizeVietnamese(member.role.trim()) : '';
  if (!rawRole || rawRole.length < 2) return false;
  const normalizedText = normalizeVietnamese(text);
  if (!normalizedText) return false;
  const escapedRole = escapeRegExp(rawRole);
  const rolePatterns = [
    new RegExp(
      `(?:^|\\s)(?:cua|cho|ve|ho so(?: cua)?|suc khoe(?: cua)?|kinh nguyet(?: cua)?|chu ky(?: cua)?|ket qua(?: cua)?|don thuoc(?: cua)?|chi so(?: cua)?|huyet ap(?: cua)?)\\s+${escapedRole}(?:\\s+(?:toi|minh|nha))?(?:\\s|$)`,
      'i',
    ),
    new RegExp(
      `(?:^|\\s)${escapedRole}\\s+(?:toi|minh)\\s+(?:co|bi|dang|da|the nao|ra sao|on khong|kham|uong)(?:\\s|$)`,
      'i',
    ),
  ];
  return rolePatterns.some((pattern) => pattern.test(normalizedText));
}

export function findReferencedFamilyMembers<T extends { id: string; name: string; role?: string }>(
  question: string,
  members: readonly T[],
  history: HealthAssistantHistoryMessage[] = [],
): T[] {
  if (!Array.isArray(members) || members.length === 0 || !question?.trim()) {
    return [];
  }

  const scoreAndSort = (text: string): T[] => {
    const initial = members.map((member) => ({
      member,
      ...matchMemberPhraseInText(text, member),
    }));
    const multiWordMatches = initial
      .filter((entry) => entry.score >= 65)
      .sort((a, b) => b.score - a.score);

    let remainingText = text;
    for (const match of multiWordMatches) {
      if (match.matchedNormalizedPhrase) {
        remainingText = stripNormalizedPhraseFromText(remainingText, match.matchedNormalizedPhrase);
      }
    }

    const matchedIds = new Set(multiWordMatches.map((entry) => entry.member.id));
    const singleTokenMatches = members
      .filter((member) => !matchedIds.has(member.id))
      .map((member) => ({ member, ...matchMemberPhraseInText(remainingText, member) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score);

    const nameMatches = [...multiWordMatches, ...singleTokenMatches]
      .slice(0, MAX_REFERENCED_MEMBERS)
      .map((entry) => entry.member);
    if (nameMatches.length > 0) {
      return nameMatches;
    }

    return members
      .filter((member) => matchMemberRoleInText(text, member))
      .slice(0, MAX_REFERENCED_MEMBERS);
  };

  const directMatches = scoreAndSort(question);
  if (directMatches.length > 0) {
    return directMatches;
  }

  const normalizedQuestion = normalizeVietnamese(question);
  if (isSelfReferenceQuery(normalizedQuestion)) {
    return [];
  }

  // Follow-up carry-over from the most recent user/assistant turn that named a member
  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    if (!msg?.text) continue;
    const historyMatches = scoreAndSort(msg.text);
    if (historyMatches.length > 0) {
      return historyMatches;
    }
  }

  return [];
}

export function isMenstrualHealthQuery(question: string): boolean {
  if (!question || !question.trim()) return false;
  const normalized = normalizeVietnamese(question);
  if (!normalized) return false;
  if (
    /(?:kinh nguyet|chu ky|hanh kinh|ky kinh|co kinh|het kinh|den kinh|luong kinh|rong kinh|rong huyet|tre kinh|cham kinh|mat kinh|dau bung kinh|cuong kinh|thieu kinh|rung trung|cua so thu thai|phu khoa|menstrual|ovulation|period)/.test(
      normalized,
    )
  ) {
    return true;
  }
  return /\bky\b/.test(normalized) && /\b(?:bat dau|gan nhat|den ngay|ngay dau|tiep theo|du kien)\b/.test(normalized);
}

function buildNameAliasesToStrip(memberNames: string[]): string[] {
  const aliases = new Set<string>();
  for (const rawName of memberNames) {
    const trimmed = rawName?.trim();
    if (!trimmed) continue;
    aliases.add(trimmed);
    const normalized = normalizeVietnamese(trimmed);
    if (normalized) {
      aliases.add(normalized);
      const tokens = normalized.split(' ').filter(Boolean);
      for (let len = tokens.length - 1; len >= 2; len--) {
        aliases.add(tokens.slice(-len).join(' '));
      }
      if (tokens.length >= 1 && tokens[tokens.length - 1].length >= 2) {
        aliases.add(tokens[tokens.length - 1]);
      }
    }
    const rawTokens = trimmed.split(/\s+/).filter(Boolean);
    for (let len = rawTokens.length - 1; len >= 2; len--) {
      aliases.add(rawTokens.slice(-len).join(' '));
    }
    if (rawTokens.length >= 1 && rawTokens[rawTokens.length - 1].length >= 2) {
      aliases.add(rawTokens[rawTokens.length - 1]);
    }
  }
  return Array.from(aliases).sort((a, b) => b.length - a.length);
}

export function normalizeHealthAssistantHistory(value: unknown): HealthAssistantHistoryMessage[] {
  if (!Array.isArray(value)) return [];

  return value
    .flatMap((item): HealthAssistantHistoryMessage[] => {
      if (!isRecord(item) || (item.role !== 'user' && item.role !== 'assistant')) return [];
      if (typeof item.text !== 'string' || !item.text.trim()) return [];
      const rawText = item.role === 'assistant'
        ? sanitizeAssistantResponseText(item.text)
        : item.text;
      if (!rawText.trim()) return [];
      return [{
        role: item.role,
        text: rawText.trim().slice(0, MAX_HISTORY_MESSAGE_LENGTH),
      }];
    })
    .slice(-MAX_HISTORY_MESSAGES);
}

export function compactHealthAssistantHistory(
  value: unknown,
  options: { maxMessages?: number; maxMessageLength?: number } = {},
): HealthAssistantHistoryMessage[] {
  const maxMessages = Math.max(2, Math.min(10, options.maxMessages ?? MAX_HISTORY_MESSAGES));
  const maxMessageLength = Math.max(80, Math.min(MAX_HISTORY_MESSAGE_LENGTH, options.maxMessageLength ?? MAX_HISTORY_MESSAGE_LENGTH));
  if (!Array.isArray(value)) return [];

  const messages = value.flatMap((item): HealthAssistantHistoryMessage[] => {
    if (!isRecord(item) || (item.role !== 'user' && item.role !== 'assistant')) return [];
    if (typeof item.text !== 'string' || !item.text.trim()) return [];
    const text = item.role === 'assistant'
      ? sanitizeAssistantResponseText(item.text)
      : item.text;
    return text.trim() ? [{ role: item.role, text: text.trim() }] : [];
  });
  if (messages.length <= maxMessages) {
    return messages.map((message) => ({
      ...message,
      text: message.text.slice(0, maxMessageLength),
    }));
  }

  const recentCount = maxMessages - 1;
  const olderMessages = messages.slice(0, -recentCount);
  const fragments: string[] = [];
  const summaryPrefix = 'Tóm tắt các lượt trao đổi cũ (không thay thế dữ kiện hồ sơ):';
  let summaryLength = summaryPrefix.length;
  for (const message of olderMessages.slice(-12)) {
    const label = message.role === 'user' ? 'Người dùng' : 'Trợ lý';
    const compactText = message.text
      .replace(/[`*_#>\[\]()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const fragment = `${label}: ${compactText.slice(0, 180)}`;
    const separator = fragments.length > 0 ? ' | ' : ' ';
    const remaining = maxMessageLength - summaryLength - separator.length;
    if (remaining <= 24) break;
    const boundedFragment = fragment.slice(0, remaining);
    fragments.push(boundedFragment);
    summaryLength += separator.length + boundedFragment.length;
  }

  const summary: HealthAssistantHistoryMessage = {
    role: 'assistant',
    text: `${summaryPrefix}${fragments.length > 0 ? ` ${fragments.join(' | ')}` : ''}`,
  };
  return [
    summary,
    ...messages.slice(-recentCount).map((message) => ({
      ...message,
      text: message.text.slice(0, maxMessageLength),
    })),
  ];
}

export function isPersonalHealthHistoryQuery(
  question: string,
  extraMemberNames: string[] = [],
): boolean {
  if (!question || !question.trim()) return false;
  const normalized = normalizeVietnamese(question);
  if (!normalized) return false;

  // Strictly personal history / record lookup patterns (visits, dates, clinics, active prescriptions, lab & imaging files)
  const strictlyPersonalRecordPatterns = [
    /lan gan nhat/,
    /moi nhat/,
    /gan day nhat/,
    /vua roi/,
    /truoc day/,
    /lan truoc/,
    /kham khi nao/,
    /kham ngay/,
    /ngay nao/,
    /hom nao/,
    /o dau/,
    /vien nao/,
    /phong kham nao/,
    /bac si nao/,
    /khoa nao/,
    /may lan/,
    /bao nhieu lan/,
    /lich su/,
    /tien su/,
    /ho so/,
    /don thuoc/,
    /thuoc dang uong/,
    /thuoc da ke/,
    /bac si ke/,
    /da duoc ke/,
    /(?:toi|minh)\s+dang\s+uong/,
    /ket qua xet nghiem/,
    /ket qua.{0,35}(?:sieu am|x[\s-]?quang|chup\s*ct|ct\s*scanner|mri|cong huong tu|noi soi|dien tim|ecg|sinh thiet|mo benh hoc|giai phau benh|tiem chung)/,
    /(?:sieu am|x[\s-]?quang|noi soi|dien tim|sinh thiet|mo benh hoc|giai phau benh|tiem chung).{0,35}(?:cua toi|cua minh|ho so|gan nhat|moi nhat)/,
    /ket qua kham/,
    /tai lieu goc/,
    /file goc/,
    /tai lieu.*(?:dinh kem|ho so|su kien)/,
    /file.*(?:dinh kem|ho so|su kien)/,
    /(?:doc|xem|tim|trich xuat).*(?:tai lieu|file|phieu)/,
    /so kham/,
    /benh an/,
    /tai kham/,
    /lan kham/,
    /dot kham/,
    /bac si dan/,
    /dan do/,
    /co ket qua gi/,
    /co benh gi/,
    /bi benh gi/,
  ];

  if (strictlyPersonalRecordPatterns.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  const pseudoMembers = extraMemberNames
    .map((name, index) => ({ id: String(index), name }))
    .filter((entry) => entry.name.trim().length > 0);
  const mentionsFamilyMember = pseudoMembers.some(
    (entry) => matchMemberPhraseInText(question, entry).score > 0,
  );
  const mentionsPersonalRecordSubject =
    mentionsFamilyMember || isSelfReferenceQuery(normalized);

  // Explicit general medical advice, pharmacology, nutrition, or clinical education questions
  // always trigger medical search grounding rather than being treated as closed record lookups.
  const explicitGeneralMedicalAdvicePatterns = [
    /nen an/,
    /kieng/,
    /xu tri/,
    /luu y/,
    /dieu tri/,
    /phong ngua/,
    /nguyen nhan/,
    /trieu chung/,
    /bo sung/,
    /uong thuoc gi/,
    /nen uong/,
    /dung thuoc/,
    /hoat chat/,
    /lieu dung/,
    /ham luong/,
    /tac dung phu/,
    /tuong tac/,
    /chong chi dinh/,
    /cach dung/,
    /cach uong/,
    /binh thuong la bao nhieu/,
    /nguong binh thuong/,
    /muc an toan/,
    /bao nhieu la (?:thieu|du|cao|thap|binh thuong)/,
    /co nguy hiem khong/,
    /nen lam gi/,
    /can lam gi/,
    /uong gi/,
  ];
  if (explicitGeneralMedicalAdvicePatterns.some((pattern) => pattern.test(normalized))) {
    return false;
  }

  // Phrases like "có sao không" indicate general medical advice unless anchored to a named member's / self's specific record/result
  const hasAmbiguousAdvisoryPhrase = /co sao khong/.test(normalized);
  const personalDiagnosticRecordCue =
    /(?:ket qua|xet nghiem|sieu am|x[\s-]?quang|noi soi|dien tim|mri|chup\s*ct|sinh thiet|mo benh hoc|chi so|huyet ap|duong huyet|benh an|ho so)/.test(
      normalized,
    );
  if (hasAmbiguousAdvisoryPhrase && !(mentionsPersonalRecordSubject && personalDiagnosticRecordCue)) {
    return false;
  }

  // First-person self-record queries that did not match advisory/medication guidance
  const selfRecordPatterns = [
    /(?:chi so|ket qua|huyet ap|duong huyet|nhom mau|tiem chung|sieu am|noi soi|x[\s-]?quang)\s+cua\s+(?:toi|minh)/,
    /(?:cua toi|cua minh)\s+(?:la bao nhieu|the nao|ra sao|la gi|on khong|co sao khong|cao khong|thap khong|binh thuong khong)/,
    /^(?:toi|minh)\s+(?:dang|bi|co)\b/,
  ];
  if (selfRecordPatterns.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  // When a specific family member is named AND the question asks about their measurements,
  // blood type, status, imaging/lab results, medications, or visits, treat it as a personal health record query.
  const personalMeasurementOrRecordPatterns = [
    /bao nhieu/,
    /nhom mau/,
    /rhesus/,
    /\brh\b/,
    /huyet ap/,
    /duong huyet/,
    /nhip tim/,
    /can nang/,
    /chieu cao/,
    /\bbmi\b/,
    /mo mau/,
    /cholesterol/,
    /triglycerid/,
    /men gan/,
    /acid uric/,
    /tuyen giap/,
    /xet nghiem/,
    /sieu am/,
    /x[\s-]?quang/,
    /noi soi/,
    /dien tim/,
    /\bmri\b/,
    /sinh thiet/,
    /tiem chung/,
    /chan doan/,
    /ket qua/,
    /thuoc/,
    /kham/,
    /suc khoe/,
    /the nao/,
    /ra sao/,
    /thi sao/,
    /cao khong/,
    /thap khong/,
    /binh thuong khong/,
    /on khong/,
    /co sao khong/,
    /hien tai/,
    /gan day/,
  ];

  if (mentionsFamilyMember && personalMeasurementOrRecordPatterns.some((pattern) => pattern.test(normalized))) {
    return true;
  }

  if (/la gi/.test(normalized)) {
    return false;
  }

  return false;
}

function sanitizeMedicalSearchText(rawText: string, aliasesToStrip: string[]): string {
  let query = rawText;
  for (const alias of aliasesToStrip) {
    const escaped = escapeRegExp(alias);
    query = query.replace(new RegExp(`(?<!\\p{L})${escaped}(?!\\p{L})`, 'giu'), ' ');
    // Also strip normalized ASCII form if original had accents and query omitted accents
    const normAlias = normalizeVietnamese(alias);
    if (normAlias && normAlias !== alias.toLowerCase()) {
      const escapedNorm = escapeRegExp(normAlias);
      query = query.replace(new RegExp(`(?<!\\p{L})${escapedNorm}(?!\\p{L})`, 'giu'), ' ');
    }
  }

  return query
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/\b(?:tôi|mình|em|anh|chị|ông|bà|bố|mẹ|con|của tôi|của mình|bệnh nhân|thành viên)\b/gi, ' ')
    // Strip dates (dd/mm/yyyy, dd-mm-yyyy, yyyy-mm-dd), BP ratios (150/90), and personal dose/age strings (500mg, 35t)
    .replace(/\b\d{1,4}\s*[/-]\s*\d{1,4}(?:\s*[/-]\s*\d{1,4})?\b/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:mg|mcg|ug|g|kg|ml|l|iu|ui|tuoi|tuổi|t|nam|năm|thang|tháng|ngay|ngày|gio|giờ|phut|phút|mmhg|bpm|mmol|ng)\b/giu, ' ')
    // Strip standalone digits (lab readings, ages, IDs, phones) while keeping letter-bound clinical tokens (HbA1c, B12, D3, COVID-19, CA-125, Omega-3)
    .replace(/(?<![\p{L}\d])(?<!\p{L}-)\d+(?![\p{L}\d])/gu, ' ')
    .replace(/\b\d+(?=\p{L})/gu, ' ')
    .replace(/[^\p{L}\p{M}\p{N}\s-]/gu, ' ')
    .replace(/(?<!\p{L})-|-(?![\p{L}\d])/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function createMedicalSearchQuery(
  question: string,
  memberName?: string,
  extraMemberNames: string[] = [],
  history: HealthAssistantHistoryMessage[] = [],
): string {
  const allMemberNames = [
    ...(memberName?.trim() ? [memberName.trim()] : []),
    ...extraMemberNames.map((n) => n?.trim()).filter((n): n is string => Boolean(n)),
  ];
  if (!question || !question.trim() || isPersonalHealthHistoryQuery(question, allMemberNames)) {
    return '';
  }

  const aliasesToStrip = buildNameAliasesToStrip(allMemberNames);
  const sanitizedCurrent = sanitizeMedicalSearchText(question, aliasesToStrip);
  if (!sanitizedCurrent) return '';

  const currentWordCount = sanitizedCurrent.split(/\s+/).filter(Boolean).length;
  const normalizedCurrent = normalizeVietnamese(sanitizedCurrent);
  const looksLikeFollowUp =
    currentWordCount <= 6 ||
    /(?:cu the|loai nao|thuoc gi|the nao|nhu the nao|vay|con|nua|bao lau|lieu|tac dung phu|cach dung)/.test(
      normalizedCurrent,
    );

  if (looksLikeFollowUp && Array.isArray(history) && history.length > 0) {
    const recentUserMessages = [...history]
      .reverse()
      .filter((msg) => msg?.role === 'user' && typeof msg.text === 'string' && msg.text.trim());
    const fallbackMessages = [...history]
      .reverse()
      .filter((msg) => typeof msg?.text === 'string' && msg.text.trim());

    for (const candidate of [...recentUserMessages, ...fallbackMessages]) {
      const sanitizedTopic = sanitizeMedicalSearchText(candidate.text, aliasesToStrip).slice(0, 160).trim();
      if (!sanitizedTopic) continue;
      if (normalizeVietnamese(sanitizedTopic) === normalizedCurrent) continue;
      return `${sanitizedTopic} ${sanitizedCurrent}`.trim().slice(0, 400);
    }
  }

  return sanitizedCurrent.slice(0, 400);
}

export function isExplicitOriginalDocumentRequest(question: string): boolean {
  if (!question?.trim()) return false;
  const normalized = normalizeVietnamese(question);
  const mentionsSource =
    /(?:tai lieu|file|tep|pdf|ban goc|ban scan|van ban|phieu)/.test(normalized);
  const asksToReadSource =
    /(?:doc|xem|trich|noi dung|noi gi|ket luan|ghi|phan tich|kiem tra|tim|tra cuu|ben trong)/.test(
      normalized,
    );
  return mentionsSource && asksToReadSource;
}

function matchesApprovedMedicalDomain(candidateHostOrTitle: string): boolean {
  const cleaned = candidateHostOrTitle.trim().toLowerCase();
  if (!cleaned) return false;
  return MEDICAL_SOURCE_DOMAINS.some((domain) => {
    if (cleaned === domain || cleaned.endsWith(`.${domain}`)) return true;
    // Handle grounding chunk titles like "ods.od.nih.gov - Vitamin D" or "vinmec.com"
    const hostTokenMatch = cleaned.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/);
    if (hostTokenMatch) {
      const token = hostTokenMatch[1];
      return token === domain || token.endsWith(`.${domain}`);
    }
    return false;
  });
}

export function isApprovedMedicalCitationUrl(value: string, title?: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    const hostname = url.hostname.toLowerCase();
    if (matchesApprovedMedicalDomain(hostname)) {
      return true;
    }
    // Google Search grounding with @google/genai returns vertexaisearch redirect URIs where
    // chunk.web.title holds the resolved publisher domain (e.g. "who.int", "ods.od.nih.gov", "vinmec.com").
    if (hostname === 'vertexaisearch.cloud.google.com' && title) {
      return matchesApprovedMedicalDomain(title);
    }
    return false;
  } catch {
    return false;
  }
}

export function filterMedicalAssistantCitations(chunks: unknown): {
  citations: HealthAssistantCitation[];
  trusted: boolean;
} {
  if (!Array.isArray(chunks)) return { citations: [], trusted: false };

  const webChunks = chunks.flatMap((chunk) => {
    if (!isRecord(chunk) || !isRecord(chunk.web)) return [];
    return [chunk.web];
  });
  if (webChunks.length === 0) return { citations: [], trusted: false };

  const citations: HealthAssistantCitation[] = [];
  let allSourcesApproved = true;

  for (const chunk of webChunks) {
    const url = typeof chunk.uri === 'string' ? chunk.uri : '';
    const title = typeof chunk.title === 'string' ? chunk.title.trim() : '';
    if (!url || !isApprovedMedicalCitationUrl(url, title)) {
      allSourcesApproved = false;
      continue;
    }

    if (citations.some((citation) => citation.url === url)) continue;
    citations.push({
      title: title
        ? title.slice(0, 200)
        : new URL(url).hostname,
      url,
    });
  }

  const trusted = allSourcesApproved && citations.length > 0;
  return {
    citations: trusted ? citations.slice(0, 6) : [],
    trusted,
  };
}
