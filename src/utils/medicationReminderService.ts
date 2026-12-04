import type {
  HealthEvent,
  HealthProfile,
  Medication,
  MedicationDoseLog,
  MedicationOverride,
  MedicationScheduleSettings,
  MedicationSlotId,
} from '../types';
import { cleanAndDeduplicateMedications } from './deduplicationService';
import { addDaysToIso, diffDaysIso, formatToIsoDate } from './menstrualCycleService';

export const DEFAULT_MEDICATION_SLOT_TIMES: Record<MedicationSlotId, string> = {
  morning: '07:00',
  noon: '11:30',
  afternoon: '17:30',
  evening: '21:00',
};

export const MEDICATION_SLOTS: ReadonlyArray<{
  id: MedicationSlotId;
  label: string;
  defaultTime: string;
}> = [
  { id: 'morning', label: 'Sáng', defaultTime: DEFAULT_MEDICATION_SLOT_TIMES.morning },
  { id: 'noon', label: 'Trưa', defaultTime: DEFAULT_MEDICATION_SLOT_TIMES.noon },
  { id: 'afternoon', label: 'Chiều', defaultTime: DEFAULT_MEDICATION_SLOT_TIMES.afternoon },
  { id: 'evening', label: 'Tối', defaultTime: DEFAULT_MEDICATION_SLOT_TIMES.evening },
];

export interface ParsedMedicationPlan {
  medicationKey: string;
  eventId: string;
  eventDate: string;
  eventTitle: string;
  name: string;
  dosage?: string;
  quantity?: string;
  durationText?: string;
  slots: MedicationSlotId[];
  slotDoses: Partial<Record<MedicationSlotId, string>>;
  slotInstructions?: Partial<Record<MedicationSlotId, string>>;
  defaultDosePerIntake: string;
  instructions?: string;
  durationDays?: number;
  startDate?: string;
  endDate?: string;
  daysRemaining?: number;
  autoMaintenance: boolean;
  isWithinActiveWindow: boolean;
}

export interface TrackedMedicationItem extends ParsedMedicationPlan {
  isMaintenance: boolean;
  isPaused: boolean;
  isUpcoming: boolean;
  isActiveToday: boolean;
  isExpired: boolean;
  effectiveStartDate: string;
  effectiveEndDate?: string;
  effectiveSlots: MedicationSlotId[];
  effectiveDosePerIntake: string;
  effectiveInstructions?: string;
  override?: MedicationOverride;
}

export interface ScheduledDoseItem {
  doseKey: string;
  medicationKey: string;
  slotId: MedicationSlotId;
  eventId: string;
  eventDate: string;
  eventTitle: string;
  name: string;
  dosage?: string;
  dosePerIntake: string;
  instructions?: string;
  isMaintenance: boolean;
  daysRemaining?: number;
  taken: boolean;
  takenAt?: string;
}

export interface MedicationSlotGroup {
  id: MedicationSlotId;
  label: string;
  time: string;
  doses: ScheduledDoseItem[];
  takenCount: number;
  totalCount: number;
  allTaken: boolean;
  isPastTime: boolean;
  isDefaultExpanded: boolean;
}

export interface DailyMedicationSchedule {
  dateIso: string;
  settings: MedicationScheduleSettings;
  slots: MedicationSlotGroup[];
  activeMedications: TrackedMedicationItem[];
  trackedMedications: TrackedMedicationItem[];
  totalDoses: number;
  takenDoses: number;
  allCompleted: boolean;
}

function normalizeAsciiText(input?: string): string {
  if (!input) return '';
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildMedicationKey(eventId: string, medicationName: string): string {
  const normName = normalizeAsciiText(medicationName).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `${eventId}::${normName || 'med'}`;
}

export function buildDoseKey(medicationKey: string, slotId: MedicationSlotId): string {
  return `${medicationKey}::${slotId}`;
}

export function resolveMedicationSettings(
  settings?: MedicationScheduleSettings,
): MedicationScheduleSettings {
  const rawTimes = settings?.slotTimes;
  const isHHmm = (v: unknown): v is string =>
    typeof v === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.trim());
  return {
    reminderEnabled: settings?.reminderEnabled !== false,
    slotTimes: {
      morning: isHHmm(rawTimes?.morning) ? rawTimes.morning.trim() : DEFAULT_MEDICATION_SLOT_TIMES.morning,
      noon: isHHmm(rawTimes?.noon) ? rawTimes.noon.trim() : DEFAULT_MEDICATION_SLOT_TIMES.noon,
      afternoon: isHHmm(rawTimes?.afternoon) ? rawTimes.afternoon.trim() : DEFAULT_MEDICATION_SLOT_TIMES.afternoon,
      evening: isHHmm(rawTimes?.evening) ? rawTimes.evening.trim() : DEFAULT_MEDICATION_SLOT_TIMES.evening,
    },
    updatedAt: settings?.updatedAt || new Date().toISOString(),
  };
}

function isIsoDate(value?: string): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

function extractSlotDoseAmount(rawSegment: string): string | undefined {
  const match = rawSegment.match(
    /(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?)\s*(viên|v\b|ống|gói|nhát|giọt|lần|ml|mg|ui|đơn\s*vị)/i,
  );
  if (!match) return undefined;
  const unit = match[2].toLowerCase() === 'v' ? 'viên' : match[2].trim();
  return `${match[1].replace(/\s+/g, '')} ${unit}`;
}

function parseGenericDosePerIntake(rawText: string, asciiText: string): string {
  // Prefer explicit "mỗi lần X viên" or "lần uống X viên"
  const perTimeMatch = rawText.match(
    /(?:mỗi\s*lần|lần\s*uống|lần|uống|nhỏ|xịt|bôi)\s*(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?)\s*(viên|ống|gói|nhát|giọt|ml)/i,
  );
  if (perTimeMatch) {
    return `${perTimeMatch[1].replace(/\s+/g, '')} ${perTimeMatch[2].toLowerCase()}`;
  }

  const slotAmount = extractSlotDoseAmount(rawText);
  if (slotAmount) return slotAmount;

  if (asciiText.includes('nho mat')) return '1-2 giọt';
  if (asciiText.includes('xit')) return '1-2 nhát';
  if (asciiText.includes('goi')) return '1 gói';
  if (asciiText.includes('ong')) return '1 ống';
  return '1 liều';
}

export function parseMedicationSlotsAndDoses(med: Medication): {
  slots: MedicationSlotId[];
  slotDoses: Partial<Record<MedicationSlotId, string>>;
  slotInstructions: Partial<Record<MedicationSlotId, string>>;
  defaultDosePerIntake: string;
} {
  const scheduleTexts = [med.frequency, med.timing, med.instructions]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
  const combinedRaw = scheduleTexts.join(', ');
  const combinedWithDosageRaw = [...scheduleTexts, med.dosage]
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .join(', ');
  const ascii = normalizeAsciiText(combinedWithDosageRaw);

  const slotKeywords: Array<{ id: MedicationSlotId; regex: RegExp; asciiTokens: RegExp }> = [
    {
      id: 'morning',
      regex: /(?:buổi\s*)?sáng\s*[:\-]?\s*([^,;.\n]*)/i,
      asciiTokens: /\b(?:buoi\s*)?sang\b/,
    },
    {
      id: 'noon',
      regex: /(?:buổi\s*)?trưa\s*[:\-]?\s*([^,;.\n]*)/i,
      asciiTokens: /\b(?:buoi\s*)?trua\b/,
    },
    {
      id: 'afternoon',
      regex: /(?:buổi\s*)?chiều\s*[:\-]?\s*([^,;.\n]*)/i,
      asciiTokens: /\b(?:buoi\s*)?chieu\b/,
    },
    {
      id: 'evening',
      regex: /(?:buổi\s*tối|tối|ban\s*đêm|đêm|trước\s*(?:khi\s*)?(?:đi\s*)?ngủ)\s*[:\-]?\s*([^,;.\n]*)/i,
      asciiTokens: /\b(?:buoi\s*)?toi\b|\bban\s*dem\b|\bdem\b|\btruoc\s*(?:khi\s*)?(?:di\s*)?ngu\b/,
    },
  ];

  const foundSlots: MedicationSlotId[] = [];
  const slotDoses: Partial<Record<MedicationSlotId, string>> = {};
  const slotInstructions: Partial<Record<MedicationSlotId, string>> = {};

  for (const spec of slotKeywords) {
    if (spec.asciiTokens.test(ascii)) {
      foundSlots.push(spec.id);
      const segmentMatch = combinedWithDosageRaw.match(spec.regex);
      if (segmentMatch?.[1]) {
        const amt = extractSlotDoseAmount(segmentMatch[1]);
        if (amt) slotDoses[spec.id] = amt;
        const mealCue = extractMealTimingNote(segmentMatch[1]);
        if (mealCue) slotInstructions[spec.id] = mealCue;
      }
    }
  }

  const defaultDosePerIntake = parseGenericDosePerIntake(
    combinedRaw || combinedWithDosageRaw,
    normalizeAsciiText(combinedRaw || combinedWithDosageRaw),
  );

  if (foundSlots.length > 0) {
    return { slots: foundSlots, slotDoses, slotInstructions, defaultDosePerIntake };
  }

  // Fallback by daily frequency count (e.g. "2 lần/ngày", "ngày 3 lần", "mỗi 12 giờ")
  const freqMatch =
    ascii.match(/(\d)\s*lan\s*(?:\/|\s*moi\s*)?\s*ngay/) ||
    ascii.match(/ngay\s*(?:uong|nho|dung|xit)?\s*(\d)\s*lan/);
  const freqCount = freqMatch ? Number(freqMatch[1]) : undefined;

  if (freqCount === 4 || /\bmoi\s*6\s*(?:h|gio)\b/.test(ascii)) {
    return {
      slots: ['morning', 'noon', 'afternoon', 'evening'],
      slotDoses,
      slotInstructions,
      defaultDosePerIntake,
    };
  }
  if (freqCount === 3 || /\bmoi\s*8\s*(?:h|gio)\b/.test(ascii)) {
    return {
      slots: ['morning', 'noon', 'evening'],
      slotDoses,
      slotInstructions,
      defaultDosePerIntake,
    };
  }
  if (freqCount === 2 || /\bmoi\s*12\s*(?:h|gio)\b/.test(ascii)) {
    return {
      slots: ['morning', 'evening'],
      slotDoses,
      slotInstructions,
      defaultDosePerIntake,
    };
  }

  return {
    slots: ['morning'],
    slotDoses,
    slotInstructions,
    defaultDosePerIntake,
  };
}

export function formatCompactMedicationName(rawName: string, dosage?: string): string {
  const original = rawName.trim();
  if (!original) return '';

  let cleaned = original
    // Strip parenthetical / bracketed notes, e.g. (Esomeprazol), (40mg), [Hộp 30 viên]
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    // Strip trailing formulation / packaging after dash or colon
    .replace(/\s[-–—:]\s.*$/g, '');

  // Strip explicit dosage text if embedded in the drug name
  if (dosage && dosage.trim()) {
    const escapedDosage = dosage.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`(?:^|\\s)${escapedDosage}(?=\\s|$|[,;/+])`, 'gi'), ' ');
  }

  // Strip common strength/concentration units such as 40mg, 500 mg, 1g, 875/125mg, 1000IU, 0.9%, 10mg/ml
  cleaned = cleaned
    .replace(
      /(?:\s|^)\d+(?:[.,]\d+)?(?:\s*\/\s*\d+(?:[.,]\d+)?)?\s*(?:mg|mcg|ug|µg|g|kg|ml|l|iu|ui|%|mmol|meq|đv|đơn\s*vị)(?:\s*\/\s*\d*(?:[.,]\d+)?\s*(?:mg|mcg|ug|µg|g|ml|l|iu|ui|%))?(?=\s|$|[+,;/])/gi,
      ' ',
    )
    .replace(/(?:\s|^)\d+(?:[.,]\d+)?\s*\/\s*\d+(?:[.,]\d+)?(?=\s|$)/g, ' ')
    .replace(/\s*\+\s*(?=$|\+)/g, ' ')
    .replace(/^[\s+,;/-]+|[\s+,;/-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned || original;
}

export function extractMealTimingNote(rawText?: string): string | undefined {
  if (!rawText || typeof rawText !== 'string') return undefined;
  const ascii = normalizeAsciiText(rawText);
  if (!ascii) return undefined;

  if (/\btruoc\s*(?:khi\s*)?(?:bua\s*)?an\b|\bluc\s*doi\b/.test(ascii)) {
    return 'Trước bữa ăn';
  }
  if (/\bsau\s*(?:khi\s*)?(?:bua\s*)?an\b/.test(ascii)) {
    return 'Sau bữa ăn';
  }
  if (/\btrong\s*(?:khi\s*)?(?:bua\s*)?an\b|\bcung\s*(?:bua\s*an|thuc\s*an)\b/.test(ascii)) {
    return 'Trong bữa ăn';
  }
  return undefined;
}

export function extractAdministrationInstructions(med: Medication): string | undefined {
  const combinedSource = [med.timing, med.instructions, med.frequency, med.dosage]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean)
    .join(' · ');
  const mealCue = extractMealTimingNote(combinedSource);

  const explicitParts = [med.timing, med.instructions]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean);

  const isPureSlotOrMealText = (ascii: string) =>
    /^(?:(?:uong\s+|dung\s+)?(?:(?:buoi\s+)?(?:sang|trua|chieu|toi)|truoc\s*(?:khi\s*)?(?:bua\s*)?an(?:\s*(?:sang|trua|chieu|toi))?(?:\s*\d+\s*(?:phut|p|gio|h))?|sau\s*(?:khi\s*)?(?:bua\s*)?an(?:\s*(?:sang|trua|chieu|toi))?(?:\s*no)?|trong\s*(?:khi\s*)?(?:bua\s*)?an|luc\s*doi|khi\s*an)(?:\s*[,;/+-]\s*|\s+)*)+$/.test(
      ascii,
    );

  const result: string[] = [];
  if (mealCue) {
    result.push(mealCue);
  }

  const seen = new Set<string>(mealCue ? [normalizeAsciiText(mealCue)] : []);
  for (const part of explicitParts) {
    const key = normalizeAsciiText(part);
    if (!key || seen.has(key) || isPureSlotOrMealText(key)) continue;
    // Strip redundant meal phrase prefix if mealCue was already prepended
    const strippedPart = mealCue
      ? part
          .replace(
            /(?:uống\s+)?(?:trước|sau|trong)\s*(?:khi\s*)?(?:bữa\s*)?ăn(?:\s*(?:sáng|trưa|chiều|tối|no))?(?:\s*\d+\s*(?:phút|p|giờ|h))?[\s,;·-]*/gi,
            '',
          )
          .trim()
      : part;
    if (!strippedPart) continue;
    const strippedKey = normalizeAsciiText(strippedPart);
    if (!strippedKey || seen.has(strippedKey) || isPureSlotOrMealText(strippedKey)) continue;
    seen.add(strippedKey);
    result.push(strippedPart);
  }

  return result.length > 0 ? result.join(' · ') : undefined;
}

function parseNumericQuantityUnits(quantity?: string): number | undefined {
  if (!quantity || typeof quantity !== 'string') return undefined;
  const match = quantity.trim().match(/^(\d+(?:[.,]\d+)?)/);
  if (!match) return undefined;
  const value = Number(match[1].replace(',', '.'));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function estimateDailyUnitCount(
  slots: MedicationSlotId[],
  slotDoses: Partial<Record<MedicationSlotId, string>>,
  defaultDosePerIntake: string,
): number {
  let total = 0;
  for (const slot of slots) {
    const text = slotDoses[slot] || defaultDosePerIntake;
    const frac = text.match(/(\d+)\s*\/\s*(\d+)/);
    if (frac) {
      total += Number(frac[1]) / Math.max(1, Number(frac[2]));
      continue;
    }
    const num = text.match(/(\d+(?:[.,]\d+)?)/);
    total += num ? Number(num[1].replace(',', '.')) : 1;
  }
  return total > 0 ? total : slots.length;
}

export function parseDurationDaysFromText(duration?: string): {
  days?: number;
  autoMaintenance: boolean;
} {
  if (!duration || typeof duration !== 'string') {
    return { autoMaintenance: false };
  }
  const ascii = normalizeAsciiText(duration);
  const autoMaintenance =
    /(?:duy\s*tri|lien\s*tuc|hang\s*ngay|moi\s*ngay|lau\s*dai|man\s*tinh|suot\s*doi)/.test(ascii);

  const dayMatch = ascii.match(/(\d+)\s*(?:ngay|ng\b|days?|d\b)/);
  if (dayMatch) {
    const days = Number(dayMatch[1]);
    return { days: days > 0 ? days : undefined, autoMaintenance };
  }

  const weekMatch = ascii.match(/(\d+)\s*(?:tuan|weeks?|w\b)/);
  if (weekMatch) {
    const days = Number(weekMatch[1]) * 7;
    return { days: days > 0 ? days : undefined, autoMaintenance };
  }

  const monthMatch = ascii.match(/(\d+)\s*(?:thang|months?|m\b)/);
  if (monthMatch) {
    const days = Number(monthMatch[1]) * 30;
    return { days: days > 0 ? days : undefined, autoMaintenance };
  }

  return { autoMaintenance };
}

function inferEventDefaultDurationDays(
  event: HealthEvent,
  parsedDurations: Array<number | undefined>,
): number | undefined {
  const validDurations = parsedDurations.filter((d): d is number => typeof d === 'number' && d > 0);
  if (validDurations.length > 0) {
    return Math.max(...validDurations);
  }
  if (isIsoDate(event.date) && isIsoDate(event.nextFollowUp) && event.nextFollowUp > event.date) {
    const diff = diffDaysIso(event.nextFollowUp, event.date);
    if (diff > 0 && diff <= 120) return diff;
  }
  return undefined;
}

export function extractMedicationPlansFromTimeline(
  timeline: HealthEvent[],
  todayIso = formatToIsoDate(new Date()),
): ParsedMedicationPlan[] {
  if (!Array.isArray(timeline) || timeline.length === 0) return [];

  // Process newest events first so recent prescriptions naturally supersede older ones with the same medicine name
  const sortedEvents = [...timeline]
    .filter((evt) => Array.isArray(evt.medications) && evt.medications.length > 0)
    .sort((a, b) => (b.date || b.recordedAt || '').localeCompare(a.date || a.recordedAt || ''));

  const plans: ParsedMedicationPlan[] = [];
  const seenKeySet = new Set<string>();

  for (const event of sortedEvents) {
    const eventDate = isIsoDate(event.date)
      ? event.date.trim()
      : isIsoDate(event.recordedAt?.slice(0, 10))
        ? event.recordedAt.slice(0, 10)
        : '';
    if (!eventDate) continue;

    const cleanedMeds = cleanAndDeduplicateMedications(event.medications || []);
    const parsedMeta = cleanedMeds.map((med) => {
      const slotInfo = parseMedicationSlotsAndDoses(med);
      const durationInfo = parseDurationDaysFromText(med.duration);
      let durationDays = durationInfo.days;
      if (durationDays === undefined) {
        const qtyUnits = parseNumericQuantityUnits(med.quantity);
        if (qtyUnits !== undefined && /\b(?:vien|goi|ong)\b/i.test(normalizeAsciiText(med.quantity))) {
          const perDay = estimateDailyUnitCount(
            slotInfo.slots,
            slotInfo.slotDoses,
            slotInfo.defaultDosePerIntake,
          );
          if (perDay > 0) {
            const estimated = Math.round(qtyUnits / perDay);
            if (estimated >= 1 && estimated <= 180) {
              durationDays = estimated;
            }
          }
        }
      }
      return {
        med,
        slotInfo,
        durationDays,
        autoMaintenance: durationInfo.autoMaintenance,
      };
    });

    const fallbackEventDuration = inferEventDefaultDurationDays(
      event,
      parsedMeta.map((m) => m.durationDays),
    );

    for (const item of parsedMeta) {
      const medicationKey = buildMedicationKey(event.id, item.med.name);
      if (seenKeySet.has(medicationKey)) continue;
      seenKeySet.add(medicationKey);

      const effectiveDurationDays = item.durationDays ?? fallbackEventDuration ?? 7;
      const endDate = addDaysToIso(eventDate, effectiveDurationDays - 1);
      const daysRemaining = diffDaysIso(endDate, todayIso) + 1;
      const isWithinActiveWindow = todayIso >= eventDate && todayIso <= endDate;

      plans.push({
        medicationKey,
        eventId: event.id,
        eventDate,
        eventTitle: event.title,
        name: item.med.name,
        dosage: item.med.dosage,
        quantity: item.med.quantity,
        durationText: item.med.duration,
        slots: item.slotInfo.slots,
        slotDoses: item.slotInfo.slotDoses,
        slotInstructions: item.slotInfo.slotInstructions,
        defaultDosePerIntake: item.slotInfo.defaultDosePerIntake,
        instructions: extractAdministrationInstructions(item.med),
        durationDays: effectiveDurationDays,
        startDate: eventDate,
        endDate,
        daysRemaining,
        autoMaintenance: item.autoMaintenance,
        isWithinActiveWindow,
      });
    }
  }

  return plans;
}

export function buildDailyMedicationSchedule(
  profile: Pick<
    HealthProfile,
    'timeline' | 'medicationSettings' | 'medicationOverrides' | 'medicationLogs'
  > | null | undefined,
  options?: {
    todayIso?: string;
    nowHHmm?: string;
  },
): DailyMedicationSchedule {
  const now = new Date();
  const todayIso = options?.todayIso || formatToIsoDate(now);
  const nowHHmm =
    options?.nowHHmm ||
    `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const settings = resolveMedicationSettings(profile?.medicationSettings);
  const overrides = profile?.medicationOverrides || {};
  const todayLogs: Record<string, MedicationDoseLog> = profile?.medicationLogs?.[todayIso] || {};

  const allPlans = extractMedicationPlansFromTimeline(profile?.timeline || [], todayIso);

  // Deduplicate active/maintenance meds across multiple events by normalized medicine name,
  // keeping the most recent prescription when the same medicine appears in multiple visits.
  const trackedMedications: TrackedMedicationItem[] = [];
  const activeNamesSeen = new Set<string>();

  for (const plan of allPlans) {
    const override = overrides[plan.medicationKey];
    const isPaused = Boolean(override?.paused);
    const isMaintenance = override?.isMaintenance ?? plan.autoMaintenance;

    const effectiveStartDate = isIsoDate(override?.startDate)
      ? override.startDate.trim()
      : plan.startDate || plan.eventDate;
    const effectiveEndDate = plan.durationDays
      ? addDaysToIso(effectiveStartDate, plan.durationDays - 1)
      : plan.endDate;
    const effectiveDaysRemaining = effectiveEndDate
      ? diffDaysIso(effectiveEndDate, todayIso) + 1
      : plan.daysRemaining;
    const isUpcoming = todayIso < effectiveStartDate;
    const isWithinActiveWindow =
      todayIso >= effectiveStartDate && (!effectiveEndDate || todayIso <= effectiveEndDate);
    const isExpired = !isWithinActiveWindow && !isUpcoming && !isMaintenance;

    // Hide expired prescriptions completely instead of showing expired cards/items again
    if (isExpired) continue;

    const effectiveSlots =
      override?.slots && override.slots.length > 0 ? override.slots : plan.slots;
    const effectiveDosePerIntake = override?.dosePerIntake?.trim() || plan.defaultDosePerIntake;
    const effectiveInstructions = override?.instructions?.trim() || plan.instructions;

    const normMedName = normalizeAsciiText(plan.name);
    const rawActiveCandidate = !isPaused && !isUpcoming && (isWithinActiveWindow || isMaintenance);
    const isDuplicateNewerActive = rawActiveCandidate && activeNamesSeen.has(normMedName);
    const isActiveToday = rawActiveCandidate && !isDuplicateNewerActive;
    if (isActiveToday) {
      activeNamesSeen.add(normMedName);
    }

    trackedMedications.push({
      ...plan,
      startDate: effectiveStartDate,
      endDate: effectiveEndDate,
      daysRemaining: effectiveDaysRemaining,
      isWithinActiveWindow,
      isMaintenance,
      isPaused,
      isUpcoming,
      isActiveToday,
      isExpired,
      effectiveStartDate,
      effectiveEndDate,
      effectiveSlots,
      effectiveDosePerIntake,
      effectiveInstructions,
      override,
    });
  }

  const activeMedications = trackedMedications.filter((item) => item.isActiveToday);

  const slots: MedicationSlotGroup[] = MEDICATION_SLOTS.map((slotMeta) => {
    const slotTime = settings.slotTimes[slotMeta.id];
    const doses: ScheduledDoseItem[] = [];

    for (const med of activeMedications) {
      if (!med.effectiveSlots.includes(slotMeta.id)) continue;
      const doseKey = buildDoseKey(med.medicationKey, slotMeta.id);
      const logEntry = todayLogs[doseKey];
      const doseText =
        med.override?.dosePerIntake?.trim() ||
        med.slotDoses[slotMeta.id] ||
        med.effectiveDosePerIntake;
      const doseInstruction =
        med.override?.instructions?.trim() ||
        med.slotInstructions?.[slotMeta.id] ||
        med.effectiveInstructions;

      doses.push({
        doseKey,
        medicationKey: med.medicationKey,
        slotId: slotMeta.id,
        eventId: med.eventId,
        eventDate: med.eventDate,
        eventTitle: med.eventTitle,
        name: med.name,
        dosage: med.dosage,
        dosePerIntake: doseText,
        instructions: doseInstruction,
        isMaintenance: med.isMaintenance,
        daysRemaining: med.isMaintenance ? undefined : med.daysRemaining,
        taken: Boolean(logEntry?.taken),
        takenAt: logEntry?.takenAt,
      });
    }

    const takenCount = doses.filter((d) => d.taken).length;
    const totalCount = doses.length;
    return {
      id: slotMeta.id,
      label: slotMeta.label,
      time: slotTime,
      doses,
      takenCount,
      totalCount,
      allTaken: totalCount > 0 && takenCount === totalCount,
      isPastTime: slotTime < nowHHmm,
      isDefaultExpanded: isSlotWithinPreWindow(slotTime, nowHHmm, 120),
    };
  });

  const totalDoses = slots.reduce((sum, s) => sum + s.totalCount, 0);
  const takenDoses = slots.reduce((sum, s) => sum + s.takenCount, 0);

  return {
    dateIso: todayIso,
    settings,
    slots,
    activeMedications,
    trackedMedications,
    totalDoses,
    takenDoses,
    allCompleted: totalDoses > 0 && takenDoses === totalDoses,
  };
}

function parseHHmmToMinutes(value: string): number | undefined {
  const match = value.match(/^(\d{2}):(\d{2})$/);
  if (!match) return undefined;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function isSlotWithinPreWindow(
  slotTimeHHmm: string,
  nowHHmm: string,
  windowMinutes = 120,
): boolean {
  const slotMins = parseHHmmToMinutes(slotTimeHHmm);
  const nowMins = parseHHmmToMinutes(nowHHmm);
  if (slotMins === undefined || nowMins === undefined) return false;
  const diff = (slotMins - nowMins + 1440) % 1440;
  return diff >= 0 && diff <= windowMinutes;
}

export function applyMedicationOverrideUpdate(options: {
  currentOverrides?: Record<string, MedicationOverride>;
  timeline: HealthEvent[];
  medicationKey: string;
  nextOverride: MedicationOverride;
  syncPrescriptionStartDate?: { eventId: string; startDate: string };
  nowIso?: string;
}): Record<string, MedicationOverride> {
  const nowIso = options.nowIso || options.nextOverride.updatedAt || new Date().toISOString();
  const nextOverrides: Record<string, MedicationOverride> = {
    ...(options.currentOverrides || {}),
  };

  const sync = options.syncPrescriptionStartDate;
  const syncedStartDate =
    sync && isIsoDate(sync.startDate) ? sync.startDate.trim() : undefined;

  if (sync && syncedStartDate) {
    const targetEvent = options.timeline.find((evt) => evt.id === sync.eventId);
    if (targetEvent && Array.isArray(targetEvent.medications)) {
      const cleanedMeds = cleanAndDeduplicateMedications(targetEvent.medications);
      for (const siblingMed of cleanedMeds) {
        const siblingKey = buildMedicationKey(targetEvent.id, siblingMed.name);
        nextOverrides[siblingKey] = {
          ...(nextOverrides[siblingKey] || {}),
          medicationKey: siblingKey,
          startDate: syncedStartDate,
          updatedAt: nowIso,
        };
      }
    }

    const eventKeyPrefix = `${sync.eventId}::`;
    for (const [existingKey, existingOverride] of Object.entries(nextOverrides)) {
      if (existingKey.startsWith(eventKeyPrefix)) {
        nextOverrides[existingKey] = {
          ...existingOverride,
          medicationKey: existingKey,
          startDate: syncedStartDate,
          updatedAt: nowIso,
        };
      }
    }
  }

  nextOverrides[options.medicationKey] = {
    ...(nextOverrides[options.medicationKey] || {}),
    ...options.nextOverride,
    medicationKey: options.medicationKey,
    ...(syncedStartDate ? { startDate: syncedStartDate } : {}),
    updatedAt: nowIso,
  };

  return nextOverrides;
}
