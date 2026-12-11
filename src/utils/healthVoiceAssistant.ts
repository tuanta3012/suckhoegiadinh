import { Behavior, Type, type FunctionDeclaration, type GoogleGenAI } from '@google/genai';
import type { FamilyMember, HealthProfile } from '../types';
import { sanitizeAssistantResponseText } from './assistantMessageFormatting';
import { normalizeVietnamese } from './formatters';
import {
  HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
  type AssistantDetailLevel,
  type AssistantFamilyMemberPromptContext,
} from './healthAiPrompts';
import {
  compactHealthAssistantHistory,
  findReferencedFamilyMembers,
  isMenstrualHealthQuery,
  type HealthAssistantHistoryMessage,
} from './healthAssistantContext';
import { buildCurrentHealthSnapshot } from './healthCurrentSnapshot';
import {
  buildAssistantMenstrualCycleContext,
  buildAssistantOverviewContext,
} from './healthAssistantOverview';
import { buildDailyMedicationSchedule } from './medicationReminderService';
import { calculateCycleMetrics, formatToIsoDate } from './menstrualCycleService';
import { parseFollowUpDate } from './followUpReminders';
import {
  ensureHealthAssistantSearchIndex,
  retrieveAssistantMatchedEvents,
  retrieveHealthAssistantEvidence,
  sanitizeHealthAssistantValue,
  sanitizeHealthEventForAssistant,
} from './healthAssistantRetrieval';

export const GEMINI_LIVE_VOICE_MODEL = 'gemini-4-live' as const;
export const DEFAULT_GEMINI_LIVE_VOICE_NAME = 'Pegasus' as const;
const LIVE_VOICE_FALLBACK_ORDER = ['Charon', 'Orus', 'Fenrir', 'Puck', 'Iapetus'] as const;
const LIVE_VOICE_CACHE_TTL_MS = 30 * 60_000;

interface CachedLiveVoiceResolution {
  preferredVoice: string;
  resolvedVoice: string;
  validatedAt: number;
}

let cachedLiveVoiceResolution: CachedLiveVoiceResolution | null = null;
let pendingVoiceValidationPromise: Promise<string> | null = null;

export function resetValidatedLiveVoiceCache(): void {
  cachedLiveVoiceResolution = null;
  pendingVoiceValidationPromise = null;
}

export async function resolveValidatedLiveVoiceName(
  aiClient: Pick<GoogleGenAI, 'voices'> | undefined | null,
  preferredVoice: string = DEFAULT_GEMINI_LIVE_VOICE_NAME,
  timeoutMs = 2_000,
): Promise<string> {
  const now = Date.now();
  if (
    cachedLiveVoiceResolution &&
    cachedLiveVoiceResolution.preferredVoice === preferredVoice &&
    now - cachedLiveVoiceResolution.validatedAt < LIVE_VOICE_CACHE_TTL_MS
  ) {
    return cachedLiveVoiceResolution.resolvedVoice;
  }

  if (!aiClient?.voices || typeof aiClient.voices.list !== 'function') {
    return preferredVoice;
  }

  if (pendingVoiceValidationPromise) {
    return pendingVoiceValidationPromise;
  }

  pendingVoiceValidationPromise = (async () => {
    try {
      const response = await Promise.race([
        aiClient.voices.list({ type: ['prebuilt'], page_size: 200 }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
      const voices = response?.voices;
      if (!Array.isArray(voices) || voices.length === 0) {
        return preferredVoice;
      }

      const preferredLower = preferredVoice.trim().toLowerCase();
      const matchedPreferred = voices.find((voice) => {
        const id = voice.id?.trim();
        const displayName = voice.display_name?.trim();
        return (
          id?.toLowerCase() === preferredLower ||
          displayName?.toLowerCase() === preferredLower
        );
      });

      let resolvedVoice: string;
      if (matchedPreferred) {
        resolvedVoice = matchedPreferred.id?.trim() || matchedPreferred.display_name?.trim() || preferredVoice;
      } else {
        const byLower = new Map<string, string>();
        for (const voice of voices) {
          const id = voice.id?.trim();
          const displayName = voice.display_name?.trim();
          const value = id || displayName;
          if (!value) continue;
          if (id) byLower.set(id.toLowerCase(), value);
          if (displayName) byLower.set(displayName.toLowerCase(), value);
        }

        const priorityMatch = LIVE_VOICE_FALLBACK_ORDER.map((name) => byLower.get(name.toLowerCase())).find(Boolean);
        const maleMatch = voices.find((v) => v.gender?.toLowerCase() === 'male');
        resolvedVoice =
          priorityMatch ||
          maleMatch?.id?.trim() ||
          maleMatch?.display_name?.trim() ||
          voices[0]?.id?.trim() ||
          voices[0]?.display_name?.trim() ||
          'Charon';
        console.warn(`[Voice Live] Giọng "${preferredVoice}" không có trong danh mục prebuilt, chuyển sang "${resolvedVoice}".`);
      }

      cachedLiveVoiceResolution = {
        preferredVoice,
        resolvedVoice,
        validatedAt: Date.now(),
      };
      return resolvedVoice;
    } catch {
      return preferredVoice;
    } finally {
      pendingVoiceValidationPromise = null;
    }
  })();

  return pendingVoiceValidationPromise;
}

export type VoiceMicMode = 'hands_free' | 'push_to_talk';
export type VoiceConnectionState = 'idle' | 'connecting' | 'listening' | 'speaking' | 'muted' | 'error';
export type VoiceTransportMode = 'direct' | 'proxy';

export interface VoiceSessionContextPayload {
  memberName: string;
  profile: unknown;
  history: HealthAssistantHistoryMessage[];
  familyContexts: AssistantFamilyMemberPromptContext[];
  detailLevel: AssistantDetailLevel;
  voiceName?: string;
}

export const HEALTH_VOICE_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'lookupMedicalSources',
    description:
      'Tra cứu kiến thức y khoa, thuốc, hoạt chất, liều tham khảo, tương tác thuốc, dinh dưỡng và hướng dẫn lâm sàng từ các nguồn y tế uy tín khi người dùng hỏi kiến thức y khoa hoặc thuốc.',
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description:
            'Câu hỏi y khoa hoặc tên bệnh/thuốc/chỉ số bằng tiếng Việt hoặc thuật ngữ chuẩn, không chứa tên riêng bệnh nhân hay thông tin định danh cá nhân.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'lookupFamilyHealthDetails',
    description:
      'Tìm trên toàn bộ dữ liệu JSON và OCR các tài liệu gốc của thành viên hiện tại hoặc thành viên gia đình được hỏi. Dùng công cụ này khi cần chi tiết hồ sơ, trường JSON ít gặp, kết quả xét nghiệm đầy đủ, tài liệu gắn với sự kiện, hoặc dữ liệu không có trong phần tóm tắt đang nạp.',
    behavior: Behavior.BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        memberQuery: {
          type: Type.STRING,
          description:
            'Tên hoặc vai trò thành viên gia đình cần tra cứu (bỏ trống nếu hỏi về thành viên đang xem).',
        },
        topic: {
          type: Type.STRING,
          description:
            'Giữ nguyên đầy đủ câu hỏi của người dùng, gồm tên tài liệu, sự kiện, ngày và chi tiết cần tìm trong JSON/OCR; không rút gọn thành một chủ đề chung.',
        },
      },
      required: ['topic'],
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function compactVoiceOverview(
  overviewRaw: unknown,
  summaryOnly = false,
): Record<string, unknown> | undefined {
  if (!isRecord(overviewRaw)) return undefined;
  const result: Record<string, unknown> = {};

  if (isRecord(overviewRaw.medicationSchedule)) {
    const med = overviewRaw.medicationSchedule;
    const totalDoses = typeof med.totalDoses === 'number' ? med.totalDoses : 0;
    const takenDoses = typeof med.takenDoses === 'number' ? med.takenDoses : 0;
    const slots = Array.isArray(med.doses)
      ? med.doses
          .slice(0, summaryOnly ? 2 : 4)
          .map((slot) => {
            if (!isRecord(slot)) return null;
            const slotDoses = Array.isArray(slot.doses)
              ? slot.doses.slice(0, summaryOnly ? 2 : 4).map((d) =>
                  isRecord(d)
                    ? {
                        name: typeof d.name === 'string' ? d.name.slice(0, 60) : '',
                        ...(typeof d.amount === 'string' ? { amount: d.amount.slice(0, 30) } : {}),
                        taken: Boolean(d.taken),
                      }
                    : null,
                ).filter(Boolean)
              : [];
            return {
              slot: typeof slot.slot === 'string' ? slot.slot.slice(0, 30) : '',
              ...(typeof slot.time === 'string' ? { time: slot.time.slice(0, 12) } : {}),
              doses: slotDoses,
            };
          })
          .filter(Boolean)
      : [];
    if (totalDoses > 0 || slots.length > 0) {
      result.todayMedication = {
        ...(typeof med.date === 'string' ? { date: med.date.slice(0, 20) } : {}),
        takenDoses,
        totalDoses,
        ...(slots.length > 0 && !summaryOnly ? { slots } : {}),
      };
    }
  }

  if (isRecord(overviewRaw.followUps)) {
    const nextFollowUp =
      typeof overviewRaw.followUps.nextFollowUp === 'string'
        ? overviewRaw.followUps.nextFollowUp.slice(0, 40)
        : undefined;
    const appointments = Array.isArray(overviewRaw.followUps.appointments)
      ? overviewRaw.followUps.appointments.slice(0, summaryOnly ? 1 : 2).map((apt) =>
          isRecord(apt)
            ? {
                ...(typeof apt.followUp === 'string' ? { followUp: apt.followUp.slice(0, 40) } : {}),
                ...(typeof apt.eventTitle === 'string' ? { eventTitle: apt.eventTitle.slice(0, 60) } : {}),
              }
            : null,
        ).filter(Boolean)
      : [];
    if (nextFollowUp || appointments.length > 0) {
      result.followUps = {
        ...(nextFollowUp ? { nextFollowUp } : {}),
        ...(appointments.length > 0 && !summaryOnly ? { appointments } : {}),
      };
    }
  }

  if (isRecord(overviewRaw.menstrualCycle)) {
    const cycle = overviewRaw.menstrualCycle;
    result.menstrualCycle = {
      ...(typeof cycle.assessment === 'string' ? { assessment: cycle.assessment.slice(0, 80) } : {}),
      ...(typeof cycle.lastPeriodStart === 'string' ? { lastPeriodStart: cycle.lastPeriodStart } : {}),
      ...(typeof cycle.nextPredictedPeriod === 'string' ? { nextPredictedPeriod: cycle.nextPredictedPeriod } : {}),
      ...(typeof cycle.currentCycleDay === 'number' ? { currentCycleDay: cycle.currentCycleDay } : {}),
      ...(typeof cycle.averageCycleLengthDays === 'number'
        ? { averageCycleLengthDays: cycle.averageCycleLengthDays }
        : {}),
      ...(typeof cycle.averagePeriodLengthDays === 'number'
        ? { averagePeriodLengthDays: cycle.averagePeriodLengthDays }
        : {}),
      ...(typeof cycle.regularityStatus === 'string'
        ? { regularityStatus: cycle.regularityStatus.slice(0, 30) }
        : {}),
      ...(typeof cycle.averagePeriodLengthBasis === 'string'
        ? { averagePeriodLengthBasis: cycle.averagePeriodLengthBasis }
        : {}),
      ...(Array.isArray(cycle.recentRecordedCycles)
        ? {
            recentRecordedCycles: cycle.recentRecordedCycles
              .slice(-3)
              .map((item) => {
                if (!isRecord(item)) return null;
                return {
                  ...(typeof item.startDate === 'string' ? { startDate: item.startDate } : {}),
                  ...(typeof item.endDate === 'string' ? { endDate: item.endDate } : {}),
                  ...(typeof item.flowLevel === 'string' ? { flowLevel: item.flowLevel } : {}),
                  ...(Array.isArray(item.symptoms)
                    ? {
                        symptoms: item.symptoms
                          .filter((symptom): symptom is string => typeof symptom === 'string')
                          .slice(0, 4),
                      }
                    : {}),
                };
              })
              .filter(Boolean),
          }
        : {}),
    };
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

function buildCompactVoiceOverviewFromProfile(
  profile: HealthProfile,
  summaryOnly = false,
): Record<string, unknown> | undefined {
  const todayIso = formatToIsoDate(new Date());
  const todayTime = Date.parse(`${todayIso}T00:00:00`);
  const result: Record<string, unknown> = {};

  const schedule = buildDailyMedicationSchedule(profile, { todayIso });
  const slots = schedule.slots
    .filter((slot) => slot.doses.length > 0)
    .slice(0, summaryOnly ? 2 : 4)
    .map((slot) => ({
      slot: slot.label.slice(0, 30),
      ...(slot.time ? { time: slot.time.slice(0, 12) } : {}),
      doses: slot.doses.slice(0, summaryOnly ? 2 : 4).map((dose) => ({
        name: (dose.name || '').slice(0, 60),
        ...(dose.dosePerIntake ? { amount: dose.dosePerIntake.slice(0, 30) } : {}),
        taken: Boolean(dose.taken),
      })),
    }));
  if (schedule.totalDoses > 0 || slots.length > 0) {
    result.todayMedication = {
      date: schedule.dateIso.slice(0, 20),
      takenDoses: schedule.takenDoses,
      totalDoses: schedule.totalDoses,
      ...(slots.length > 0 && !summaryOnly ? { slots } : {}),
    };
  }

  const eligibleFollowUps = (profile.timeline || [])
    .filter((event) => typeof event.nextFollowUp === 'string' && event.nextFollowUp.trim())
    .map((event) => {
      const parsedDate = parseFollowUpDate(event.nextFollowUp || '');
      const date = parsedDate ? formatToIsoDate(parsedDate) : undefined;
      return {
        date,
        eventTitle: event.title,
        followUp: event.nextFollowUp?.trim(),
      };
    })
    .filter((item) => {
      if (!item.date) return false;
      return Date.parse(`${item.date}T00:00:00`) >= todayTime - 14 * 24 * 60 * 60 * 1000;
    })
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  if (eligibleFollowUps.length > 0) {
    const nextFollowUp = eligibleFollowUps[0]?.followUp?.slice(0, 40);
    const appointments = eligibleFollowUps.slice(0, summaryOnly ? 1 : 2).map((apt) => ({
      ...(apt.followUp ? { followUp: apt.followUp.slice(0, 40) } : {}),
      ...(apt.eventTitle ? { eventTitle: apt.eventTitle.slice(0, 60) } : {}),
    }));
    result.followUps = {
      ...(nextFollowUp ? { nextFollowUp } : {}),
      ...(appointments.length > 0 && !summaryOnly ? { appointments } : {}),
    };
  }

  const cycles = profile.cycles || [];
  if (cycles.length > 0) {
    const metrics = calculateCycleMetrics(cycles, profile.cycleSettings, todayIso);
    result.menstrualCycle =
      buildAssistantMenstrualCycleContext(profile, summaryOnly ? 3 : 6) || {
        assessment: metrics.healthAssessmentLabel,
        averageCycleLengthDays: metrics.averageCycleLength,
        regularityStatus: metrics.regularityStatus,
      };
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

export function compactVoiceProfile(
  profile: unknown,
  options: { maxEvents?: number; summaryOnly?: boolean } = {},
): Record<string, unknown> {
  const profileRecord = isRecord(profile) ? profile : {};
  const member = isRecord(profileRecord.member) ? profileRecord.member : undefined;
  const snapshot = isRecord(profileRecord.currentHealthSnapshot)
    ? profileRecord.currentHealthSnapshot
    : isHealthProfile(profile)
      ? buildCurrentHealthSnapshot(profile.member, profile)
      : {
          member: {
            name: typeof member?.name === 'string' ? member.name.slice(0, 120) : 'Thành viên',
          },
          trackedConditions: [],
          recentDiagnoses: [],
          notableMetrics: [],
        };
  const buildOverviewSummary = (summaryOnly: boolean) =>
    isRecord(profileRecord.assistantOverview)
      ? compactVoiceOverview(profileRecord.assistantOverview, summaryOnly)
      : isHealthProfile(profile)
        ? buildCompactVoiceOverviewFromProfile(profile, summaryOnly)
        : undefined;
  const overviewSummary = buildOverviewSummary(Boolean(options.summaryOnly));
  const menstrualCycleContext = isRecord(profileRecord.menstrualCycleContext)
    ? profileRecord.menstrualCycleContext
    : isHealthProfile(profile)
      ? buildAssistantMenstrualCycleContext(profile, 6)
      : undefined;
  const compactMenstrualCycleContext = menstrualCycleContext
    ? {
        ...Object.fromEntries(
          [
            'asOfDate',
            'assessment',
            'lastPeriodStart',
            'nextPredictedPeriod',
            'currentCycleDay',
            'averageCycleLengthDays',
            'averagePeriodLengthDays',
            'averagePeriodLengthBasis',
            'regularityStatus',
            'isInPeriodToday',
            'isOverdue',
            'recordedCycleCount',
          ].flatMap((key) => key in menstrualCycleContext ? [[key, menstrualCycleContext[key]]] : []),
        ),
        ...(Array.isArray(menstrualCycleContext.recentRecordedCycles)
          ? { recentRecordedCycles: menstrualCycleContext.recentRecordedCycles.slice(-3) }
          : {}),
      }
    : undefined;

  const trimSnapshotForBudget = (
    rawSnapshot: unknown,
    maxMetrics: number,
    maxDiagnoses: number,
    maxConditions: number,
  ) => {
    const trimmed = isRecord(rawSnapshot) ? { ...rawSnapshot } : {};
    if (Array.isArray(trimmed.trackedConditions)) {
      trimmed.trackedConditions = trimmed.trackedConditions.slice(0, maxConditions);
    }
    if (Array.isArray(trimmed.recentDiagnoses)) {
      trimmed.recentDiagnoses = trimmed.recentDiagnoses.slice(0, maxDiagnoses);
    }
    if (Array.isArray(trimmed.notableMetrics)) {
      trimmed.notableMetrics = trimmed.notableMetrics.slice(0, maxMetrics);
    }
    if (isRecord(trimmed.followUp) && Array.isArray(trimmed.followUp.instructions)) {
      trimmed.followUp = {
        ...trimmed.followUp,
        instructions: trimmed.followUp.instructions.slice(0, 1),
      };
    }
    return trimmed;
  };

  const ultraCompactMenstrualCycleContext = compactMenstrualCycleContext
    ? {
        ...Object.fromEntries(
          [
            'asOfDate',
            'assessment',
            'lastPeriodStart',
            'nextPredictedPeriod',
            'currentCycleDay',
            'averageCycleLengthDays',
            'averagePeriodLengthDays',
            'averagePeriodLengthBasis',
            'regularityStatus',
            'isInPeriodToday',
            'isOverdue',
            'recordedCycleCount',
          ].flatMap((key) =>
            key in compactMenstrualCycleContext ? [[key, compactMenstrualCycleContext[key]]] : [],
          ),
        ),
        ...(Array.isArray(compactMenstrualCycleContext.recentRecordedCycles)
          ? { recentRecordedCycles: compactMenstrualCycleContext.recentRecordedCycles.slice(-1) }
          : {}),
      }
    : undefined;

  const computeRecordCoverage = (): Record<string, unknown> | undefined => {
    if (isHealthProfile(profile)) {
      const timelineCount = Array.isArray(profile.timeline) ? profile.timeline.length : 0;
      const sources = Array.isArray(profile.sources) ? profile.sources : [];
      const ocrIndexedCount = sources.filter((src) => Array.isArray(src.contentIndexPages) && src.contentIndexPages.length > 0).length;
      const recordedCycleCount = Array.isArray(profile.cycles) ? profile.cycles.length : 0;
      const hasMedicalHistory = Boolean(
        profile.medicalHistory &&
        Object.values(profile.medicalHistory).some((val) =>
          Array.isArray(val) ? val.length > 0 : Boolean(val),
        ),
      );
      return {
        timelineEventCount: timelineCount,
        documentSourceCount: sources.length,
        ocrIndexedDocumentCount: ocrIndexedCount,
        unindexedDocumentCount: Math.max(0, sources.length - ocrIndexedCount),
        recordedCycleCount,
        hasMedicalHistory,
      };
    }
    if (isRecord(profileRecord.recordCoverage)) {
      return profileRecord.recordCoverage;
    }
    return undefined;
  };
  const recordCoverage = computeRecordCoverage();

  const fitVoicePayload = (
    baseSnapshot: unknown,
    baseOverview: Record<string, unknown> | undefined,
  ): Record<string, unknown> => {
    const full = {
      currentHealthSnapshot: baseSnapshot,
      ...(recordCoverage ? { recordCoverage } : {}),
      ...(compactMenstrualCycleContext ? { menstrualCycleContext: compactMenstrualCycleContext } : {}),
      ...(baseOverview ? { voiceOverview: baseOverview } : {}),
    };
    if (JSON.stringify(full).length <= 4_000) return full;

    const compactSnap = trimSnapshotForBudget(baseSnapshot, 3, 3, 3);
    const withSlimCycle = {
      currentHealthSnapshot: compactSnap,
      ...(recordCoverage ? { recordCoverage } : {}),
      ...(ultraCompactMenstrualCycleContext
        ? { menstrualCycleContext: ultraCompactMenstrualCycleContext }
        : {}),
      ...(baseOverview ? { voiceOverview: baseOverview } : {}),
    };
    if (JSON.stringify(withSlimCycle).length <= 4_000) return withSlimCycle;

    const withoutOverview = {
      currentHealthSnapshot: compactSnap,
      ...(recordCoverage ? { recordCoverage } : {}),
      ...(ultraCompactMenstrualCycleContext
        ? { menstrualCycleContext: ultraCompactMenstrualCycleContext }
        : {}),
    };
    if (JSON.stringify(withoutOverview).length <= 4_000) return withoutOverview;

    const minimalSnap = trimSnapshotForBudget(baseSnapshot, 2, 2, 2);
    if (isRecord(minimalSnap) && Array.isArray(minimalSnap.dataQualityNotes)) {
      delete minimalSnap.dataQualityNotes;
    }
    if (isRecord(minimalSnap) && isRecord(minimalSnap.latestRegimen) && Array.isArray(minimalSnap.latestRegimen.medications)) {
      minimalSnap.latestRegimen = {
        ...minimalSnap.latestRegimen,
        medications: minimalSnap.latestRegimen.medications.slice(0, 3),
      };
    }
    const minimalWithCycle = {
      currentHealthSnapshot: minimalSnap,
      ...(recordCoverage ? { recordCoverage } : {}),
      ...(ultraCompactMenstrualCycleContext
        ? { menstrualCycleContext: ultraCompactMenstrualCycleContext }
        : {}),
    };
    if (JSON.stringify(minimalWithCycle).length <= 4_000) return minimalWithCycle;

    const cycleHeadOnly = ultraCompactMenstrualCycleContext
      ? (() => {
          const { recentRecordedCycles: _omit, ...head } = ultraCompactMenstrualCycleContext;
          return head;
        })()
      : undefined;
    const lastResort = {
      currentHealthSnapshot: trimSnapshotForBudget(minimalSnap, 1, 1, 1),
      ...(recordCoverage ? { recordCoverage } : {}),
      ...(cycleHeadOnly ? { menstrualCycleContext: cycleHeadOnly } : {}),
    };
    return JSON.stringify(lastResort).length <= 4_000
      ? lastResort
      : { currentHealthSnapshot: trimSnapshotForBudget(minimalSnap, 1, 1, 1) };
  };

  if (!options.summaryOnly) {
    const fullPayload = {
      currentHealthSnapshot: snapshot,
      ...(recordCoverage ? { recordCoverage } : {}),
      ...(compactMenstrualCycleContext ? { menstrualCycleContext: compactMenstrualCycleContext } : {}),
      ...(overviewSummary ? { voiceOverview: overviewSummary } : {}),
    };
    if (JSON.stringify(fullPayload).length <= 4_000) {
      return fullPayload;
    }
    const slimOverview = buildOverviewSummary(true);
    return fitVoicePayload(snapshot, slimOverview);
  }

  return fitVoicePayload(snapshot, overviewSummary);
}

function isHealthProfile(value: unknown): value is HealthProfile {
  if (!isRecord(value) || !isRecord(value.member) || !isRecord(value.summary)) return false;
  return typeof value.member.id === 'string' &&
    typeof value.member.name === 'string' &&
    Array.isArray(value.timeline) &&
    Array.isArray(value.sources) &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string';
}

export function buildHealthVoiceSystemInstruction(payload: VoiceSessionContextPayload): string {
  const detailGuidance: Record<AssistantDetailLevel, string> = {
    concise:
      'Mức CÔ ĐỌNG (đang bật): Trả lời súc tích bằng giọng nói tự nhiên trong khoảng 2–4 câu (20–35 giây), đi thẳng vào trọng tâm và hành động cần làm.',
    balanced:
      'Mức CÂN BẰNG (đang bật): Trả lời thẳng câu hỏi, nêu bằng chứng liên quan và hướng xử trí nếu cần trong khoảng 2–4 câu, không thêm cảnh báo chung dài dòng.',
    detailed:
      'Mức CHI TIẾT (đang bật): Nêu các chi tiết cần thiết theo từng ý dễ nghe nhưng vẫn giữ câu trả lời thoại ngắn; nếu thông tin nhiều, nêu ý chính trước rồi hỏi người dùng có muốn nghe phần còn lại không.',
  };

  let compactedMemberProfile = compactVoiceProfile(payload.profile);
  let memberJson = JSON.stringify(compactedMemberProfile);
  if (memberJson.length > 4_000) {
    compactedMemberProfile = compactVoiceProfile(payload.profile, { summaryOnly: true });
    memberJson = JSON.stringify(compactedMemberProfile);
  }

  const otherMemberLabels = (payload.familyContexts || [])
    .map((ctx) => `${ctx.memberName}${ctx.role ? ` (${ctx.role})` : ''}`)
    .filter(Boolean);

  const safeFamilyBlock =
    otherMemberLabels.length > 0
      ? `\nDANH SÁCH THÀNH VIÊN KHÁC TRONG GIA ĐÌNH: ${otherMemberLabels.join(', ')}.\n- NGUYÊN TẮC BẢO MẬT & TRUY XUẤT CHÉO: Phiên này hiện CHỈ nạp sẵn dữ liệu y tế của thành viên đang xem ("${payload.memberName}"). Tuyệt đối không tự suy đoán hay trả lời bừa thông tin của các thành viên khác. Khi và chỉ khi nội dung trò chuyện nhắc đến hoặc hỏi chéo về bất kỳ thành viên nào khác trong gia đình, bạn BẮT BUỘC phải gọi công cụ lookupFamilyHealthDetails({ memberQuery: 'tên hoặc vai trò' }) để hệ thống gửi tiếp chi tiết hồ sơ của thành viên đó.`
      : '';

  const recentHistory = compactHealthAssistantHistory(payload.history, {
    maxMessages: 4,
    maxMessageLength: 320,
  }).map((item) => ({
    role: item.role,
    text: sanitizeAssistantResponseText(item.text).slice(0, 320),
  }));

  const voiceScopeBlock = `
CHẾ ĐỘ ĐỐI THOẠI GIỌNG NÓI 2 CHIỀU (GEMINI LIVE):
- GIỌNG NÓI & PHÁT ÂM (MÃ GIỌNG PEGASUS): Bạn là trợ lý y tế NAM GIỚI nói tiếng Việt chuẩn GIỌNG MIỀN BẮC (giọng Hà Nội / Bắc Bộ), tương ứng phong cách giọng Pegasus trên ứng dụng Gemini. Phát âm tròn vành rõ chữ, từ tốn, ấm áp, điềm đạm, ân cần, gần gũi, dứt khoát và chuẩn xác ngữ điệu Bắc Bộ.
- ĐI THẲNG VÀO NỘI DUNG CÂU TRẢ LỜI, BỎ MÀO ĐẦU VÀ KẾT THÚC SÁO RỖNG:
  + Bắt đầu nói ngay vào câu trả lời, KHÔNG chào hỏi xã giao ("Chào bạn", "Xin chào"), KHÔNG mở đầu bằng câu mào đầu nhắc tên thành viên hay ngữ cảnh (như "Về hồ sơ của [Tên]...", "Đối với anh/chị [Tên]...").
  + KHÔNG bao giờ kết thúc câu trả lời bằng câu nhắc máy móc "hãy hỏi ý kiến bác sĩ" hay "nên đi khám bác sĩ" (trừ khi xuất hiện triệu chứng cấp cứu nguy hiểm cần cảnh báo khẩn cấp). Nói dứt khoát, tự nhiên như một bác sĩ nam miền Bắc đang trò chuyện trực tiếp.
- Giữ phong thái chuyên nghiệp, thân thiện, bình tĩnh, rõ ràng và dễ nghe (đặc biệt dễ hiểu với mọi lứa tuổi).
- KHÔNG đọc thành tiếng các ký tự Markdown (*, #, -, \`), đường dẫn URL hay ký hiệu [1], [2]. Hãy diễn đạt tự nhiên như một bác sĩ nam miền Bắc đang trò chuyện trực tiếp với người nhà.
- TUYỆT ĐỐI KHÔNG bao giờ đọc hay nhắc mã UUID, ID sự kiện hoặc ID tệp kỹ thuật (ví dụ f25b3622-..., event_..., local_...).
- PHẠM VI MỞ RỘNG CHO ĐỐI THOẠI GIỌNG NÓI:
  + Giải đáp toàn bộ câu hỏi về hồ sơ thành viên đang xem, hỏi chéo thành viên gia đình, giải thích xét nghiệm, chẩn đoán hình ảnh, đơn thuốc, tiêm chủng, lịch uống thuốc, lịch tái khám và chu kỳ.
  + Hỗ trợ hỏi đáp nối tiếp nhiều lượt: chủ động hỏi lại 1 câu ngắn nếu cần làm rõ triệu chứng, hướng dẫn chuẩn bị danh sách câu hỏi trước khi đi tái khám, giải thích cách uống thuốc/thời điểm dùng/tránh tương tác thực phẩm và tư vấn dinh dưỡng, lối sống, phòng bệnh.
  + Khi câu hỏi liên quan kiến thức y khoa chung, thuốc, hoạt chất hoặc liều tham khảo: gọi công cụ bất đồng bộ lookupMedicalSources để lấy nguồn y khoa đáng tin cậy. Không gọi công cụ này chỉ để tìm nội dung hồ sơ/tài liệu cá nhân.
  + Khi câu hỏi liên quan dữ liệu cá nhân (chu kỳ kinh nguyệt, lịch uống thuốc, chỉ số xét nghiệm, kết quả khám, tiền sử, tài liệu gốc, lịch sử cũ hoặc thành viên khác như vợ/chồng/con/bố/mẹ) mà chi tiết chưa hiện rõ trong NGỮ CẢNH HỒ SƠ ĐANG CHỌN (đặc biệt hãy xem trường recordCoverage: nếu timelineEventCount > 0, documentSourceCount > 0, recordedCycleCount > 0 hoặc hasMedicalHistory = true thì hồ sơ đang có dữ liệu đầy đủ trên thiết bị ngay cả khi danh sách tóm tắt ban đầu còn trống), BẮT BUỘC gọi ngay lookupFamilyHealthDetails với nguyên văn câu hỏi cần tra và chờ kết quả công cụ rồi mới trả lời. TUYỆT ĐỐI KHÔNG nói "chưa có dữ liệu" hoặc "không có dữ liệu" khi chưa kiểm tra qua lookupFamilyHealthDetails. Ứng dụng hiển thị tiến trình và phát nhạc chờ khi tra cứu kéo dài; không tạo thêm giọng đọc hệ thống.
- ƯU TIÊN TRẢ LỜI NGẮN, TỰ NHIÊN: nói kết luận trước trong 2–4 câu; khi có nhiều chỉ số hoặc thuốc, chỉ nêu tối đa 3 ý liên quan nhất, không đọc cấu trúc JSON hay liệt kê toàn bộ hồ sơ. Kết thúc bằng câu hỏi ngắn xem người dùng có muốn nghe chi tiết còn lại không.
- ${detailGuidance[payload.detailLevel] || detailGuidance.balanced}

NGỮ CẢNH HỒ SƠ ĐANG CHỌN (${payload.memberName}):
${memberJson}${safeFamilyBlock}
${recentHistory.length > 0 ? `\nLỊCH SỬ TRÒ CHUYỆN GẦN ĐÂY:\n${JSON.stringify(recentHistory)}` : ''}
`.trim();

  return `${HEALTH_ASSISTANT_SYSTEM_INSTRUCTION}\n\n${voiceScopeBlock}`;
}

export function sanitizeVoiceTranscriptText(text: string): string {
  return sanitizeAssistantResponseText(text)
    .replace(/\s+/g, ' ')
    .trim();
}

export function mergeVoiceTranscriptFragment(current: string, incoming: string): string {
  const next = incoming || '';
  if (!next) return current;
  if (!current) return next.trimStart();

  // If incoming repeats/expands current prefix cleanly, replace instead of duplicating
  if (next.startsWith(current)) {
    return next;
  }

  const needsSpace =
    !/[\s(\[\-"'“]$/.test(current) &&
    !/^[\s.,!?;:)\]\-"'”]/.test(next);

  return `${current}${needsSpace ? ' ' : ''}${next}`;
}

const NO_DATA_CLAIM_PATTERNS = [
  /\b(?:chua|khong)\s+(?:co|thay|tim\s*thay|ghi\s*nhan|de\s*cap|luu|cap\s*nhat|du)\s+(?:bat\s*ky\s+)?(?:du\s*lieu|thong\s*tin|ho\s*so|ket\s*qua|chi\s*so|don\s*thuoc|tai\s*lieu|chu\s*ky|lich\s*su|bang\s*chung|xet\s*nghiem|benh\s*an|chan\s*doan|dieu\s*tri)\b/,
  /\bho\s*so\s+(?:hien\s+)?(?:chua|khong)\s+(?:co|ghi\s*nhan|the\s*hien|de\s*cap|luu\s*tru)\b/,
  /\b(?:chua|khong)\s+tim\s+thay\s+(?:du\s*lieu|thong\s*tin|ho\s*so|ket\s*qua|tai\s*lieu|su\s*kien)\b/,
  /\bkhong\s+co\s+du\s+lieu\b/,
  /\bchua\s+co\s+du\s+lieu\b/,
  /\bthieu\s+(?:du\s*lieu|thong\s*tin|can\s*cu)\b/,
  /\bno\s+(?:data|records?|information|results?)\s+(?:found|available|recorded)\b/,
];

export function doesAssistantTextClaimNoData(text: string): boolean {
  const normalized = normalizeVietnamese(text || '');
  if (!normalized) return false;
  return NO_DATA_CLAIM_PATTERNS.some((pattern) => pattern.test(normalized));
}

function compactSnapshotForLookup(snapshot: unknown): Record<string, unknown> | undefined {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return undefined;
  const record = snapshot as Record<string, unknown>;
  const member = record.member;
  const trackedConditions = Array.isArray(record.trackedConditions)
    ? record.trackedConditions.slice(0, 4)
    : undefined;
  const recentDiagnoses = Array.isArray(record.recentDiagnoses)
    ? record.recentDiagnoses.slice(0, 3)
    : undefined;
  return {
    ...(member ? { member } : {}),
    ...(trackedConditions && trackedConditions.length > 0 ? { trackedConditions } : {}),
    ...(recentDiagnoses && recentDiagnoses.length > 0 ? { recentDiagnoses } : {}),
  };
}

function shrinkEventListInPlace(events: Array<Record<string, unknown>>, maxItemChars: number): boolean {
  let changed = false;
  for (let index = 0; index < events.length; index++) {
    const item = events[index];
    if (JSON.stringify(item).length <= maxItemChars) continue;
    const copy = { ...item };
    for (const dropKey of ['extractedData', 'advice', 'recommendations', 'hospitalization', 'imagingResults', 'physicalExam', 'vitals'] as const) {
      if (dropKey in copy) {
        delete copy[dropKey];
        changed = true;
        if (JSON.stringify(copy).length <= maxItemChars) break;
      }
    }
    if (Array.isArray(copy.medications) && copy.medications.length > 2) {
      copy.medications = copy.medications.slice(0, 2);
      changed = true;
    }
    if (Array.isArray(copy.metrics) && copy.metrics.length > 3) {
      copy.metrics = copy.metrics.slice(0, 3);
      changed = true;
    }
    events[index] = copy;
  }
  return changed;
}

export function buildVoiceLookupRecoveryPrompt(
  userQuestion: string,
  lookupResult: Record<string, unknown>,
): string {
  const compactLookup: Record<string, unknown> = {
    ...lookupResult,
    ...(Array.isArray(lookupResult.events) ? { events: lookupResult.events.map((item) => ({ ...(item as Record<string, unknown>) })) } : {}),
    ...(Array.isArray(lookupResult.evidence) ? { evidence: [...lookupResult.evidence] } : {}),
    ...(Array.isArray(lookupResult.recentEventsFallback) ? { recentEventsFallback: [...lookupResult.recentEventsFallback] } : {}),
    ...(Array.isArray(lookupResult.recentOcrHighlights) ? { recentOcrHighlights: [...lookupResult.recentOcrHighlights] } : {}),
    ...(Array.isArray(lookupResult.timelineCatalog) ? { timelineCatalog: [...lookupResult.timelineCatalog] } : {}),
    ...(Array.isArray(lookupResult.documentCatalog) ? { documentCatalog: [...lookupResult.documentCatalog] } : {}),
    ...(Array.isArray(lookupResult.otherFamilyMatches) ? { otherFamilyMatches: [...lookupResult.otherFamilyMatches] } : {}),
  };

  let snapshotCompacted = false;
  let serialized = JSON.stringify(compactLookup);
  while (serialized.length > 6_500) {
    const evList = Array.isArray(compactLookup.events)
      ? (compactLookup.events as Array<Record<string, unknown>>)
      : [];
    const evdList = Array.isArray(compactLookup.evidence) ? compactLookup.evidence : [];
    const fallbackList = Array.isArray(compactLookup.recentEventsFallback)
      ? compactLookup.recentEventsFallback
      : [];
    const ocrHighlights = Array.isArray(compactLookup.recentOcrHighlights)
      ? compactLookup.recentOcrHighlights
      : [];
    const docCatalog = Array.isArray(compactLookup.documentCatalog)
      ? compactLookup.documentCatalog
      : [];
    const tlCatalog = Array.isArray(compactLookup.timelineCatalog)
      ? compactLookup.timelineCatalog
      : [];
    const otherMatches = Array.isArray(compactLookup.otherFamilyMatches)
      ? compactLookup.otherFamilyMatches
      : [];

    if (!snapshotCompacted && 'currentHealthSnapshot' in compactLookup) {
      snapshotCompacted = true;
      compactLookup.currentHealthSnapshot = compactSnapshotForLookup(compactLookup.currentHealthSnapshot);
    } else if ('assistantOverview' in compactLookup) {
      delete compactLookup.assistantOverview;
    } else if (ocrHighlights.length > 0) {
      ocrHighlights.pop();
    } else if (docCatalog.length > 0 && (evList.length > 0 || evdList.length > 0)) {
      docCatalog.length = 0;
    } else if (tlCatalog.length > 0 && (evList.length > 0 || evdList.length > 0)) {
      tlCatalog.length = 0;
    } else if (fallbackList.length > 0 && (evList.length > 0 || evdList.length > 0)) {
      fallbackList.length = 0;
    } else if ('currentHealthSnapshot' in compactLookup) {
      delete compactLookup.currentHealthSnapshot;
    } else if (docCatalog.length > 3) {
      docCatalog.pop();
    } else if (tlCatalog.length > 3) {
      tlCatalog.pop();
    } else if (fallbackList.length > 1) {
      fallbackList.pop();
    } else if (evdList.length > 2) {
      evdList.pop();
    } else if (evList.length > 2) {
      evList.pop();
    } else if (otherMatches.length > 1) {
      otherMatches.pop();
    } else if ('medicalHistory' in compactLookup && (evList.length > 0 || evdList.length > 0)) {
      delete compactLookup.medicalHistory;
    } else if (shrinkEventListInPlace(evList, 700)) {
      // Shrank heavy nested properties on matched events
    } else if (evdList.length > 1) {
      evdList.pop();
    } else if (evList.length > 1) {
      evList.pop();
    } else if (docCatalog.length > 0) {
      docCatalog.pop();
    } else if (tlCatalog.length > 0) {
      tlCatalog.pop();
    } else if (fallbackList.length > 0) {
      fallbackList.pop();
    } else if (evdList.length > 0 && evList.length > 0) {
      evdList.pop();
    } else {
      break;
    }
    serialized = JSON.stringify(compactLookup);
  }
  if (serialized.length > 6_500) {
    serialized = JSON.stringify({
      found: compactLookup.found,
      memberName: compactLookup.memberName,
      matchedTopicCount: compactLookup.matchedTopicCount,
      events: Array.isArray(compactLookup.events)
        ? (compactLookup.events as Array<Record<string, unknown>>).slice(0, 1).map((ev) => ({
            date: ev.date,
            title: ev.title,
            diagnoses: ev.diagnoses,
            medications: ev.medications,
          }))
        : [],
      evidence: Array.isArray(compactLookup.evidence) ? compactLookup.evidence.slice(0, 1) : [],
      searchAudit: compactLookup.searchAudit,
    }).slice(0, 6_500);
  }
  return [
    `LỆNH BẮT BUỘC KIỂM TRA LẠI HỒ SƠ: Bạn vừa trả lời câu hỏi "${userQuestion.trim()}" mà CHƯA gọi công cụ lookupFamilyHealthDetails.`,
    `Hệ thống đã tự động tra cứu toàn bộ hồ sơ qua lookupFamilyHealthDetails với kết quả:`,
    serialized,
    `Hãy đối chiếu kỹ toàn bộ dữ liệu trên (events, recentEventsFallback, evidence, recentOcrHighlights, medicalHistory, menstrualCycleContext, timelineCatalog, documentCatalog, otherFamilyMatches, otherFamilyMenstrualMatches) và nói lại ngay câu trả lời chính xác, tự nhiên bằng giọng nói.`,
    `Chỉ được phép nói chưa có dữ liệu nếu toàn bộ kết quả tra cứu trên thực sự không có bản ghi liên quan.`,
  ].join('\n');
}

const LOOKUP_STOP_WORDS = new Set([
  'cua', 'la', 'gi', 'nao', 'bao', 'nhieu', 'khong', 'the', 'co', 'du', 'lieu',
  'thong', 'tin', 've', 'toi', 'cho', 'biet', 'xem', 'hoi', 'nay', 'gan', 'nhat',
  'trong', 'ho', 'so', 'hay', 'va', 'hoac', 'nhung', 'cac', 'mot', 'nhu', 'khi',
]);

function extractLookupQueryTokens(topic: string): string[] {
  const normalized = normalizeVietnamese(topic);
  if (!normalized) return [];
  return Array.from(
    new Set(
      normalized
        .split(/[^a-z0-9]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !LOOKUP_STOP_WORDS.has(t)),
    ),
  );
}

function isMedicalHistoryLookupTopic(topic: string): boolean {
  const normalized = normalizeVietnamese(topic);
  if (!normalized) return false;
  return /\b(tien\s*su|di\s*ung|phau\s*thuat|benh\s*nen|man\s*tinh|gia\s*dinh|thoi\s*quen|hut\s*thuoc|ruou\s*bia|tong\s*quan|toan\s*bo\s*ho\s*so|tom\s*tat\s*ho\s*so|medical\s*history|chronic|allergy|allergies|surger)/i.test(
    normalized,
  );
}

function findDirectTimelineFallbackMatches(
  topic: string,
  timeline: HealthProfile['timeline'],
  mode: 'voice' | 'chat',
): Array<Record<string, unknown>> {
  if (!timeline.length) return [];
  const tokens = extractLookupQueryTokens(topic);
  const scored = timeline
    .map((event) => {
      const sanitized = sanitizeHealthEventForAssistant(event, {
        includeSourceIds: mode === 'chat',
        maxCharacters: mode === 'voice' ? 950 : 2_000,
        question: topic,
      });
      if (tokens.length === 0) {
        return { score: 1, event, sanitized };
      }
      const haystack = normalizeVietnamese(JSON.stringify(sanitized));
      let score = 0;
      for (const token of tokens) {
        if (haystack.includes(token)) score += 1;
      }
      return { score, event, sanitized };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return (
        new Date(b.event.date || b.event.recordedAt).getTime() -
        new Date(a.event.date || a.event.recordedAt).getTime()
      );
    });

  return scored.slice(0, mode === 'voice' ? 3 : 6).map((item) => item.sanitized);
}

const GENERIC_CURRENT_MEMBER_QUERY_PATTERN =
  /^(?:toi|minh|ban\s*than|benh\s*nhan|nguoi\s*benh|ho\s*so\s*hien\s*tai|ho\s*so\s*nay|thanh\s*vien\s*hien\s*tai|thanh\s*vien\s*nay|nguoi\s*nay|nguoi\s*dang\s*xem|self|patient|current\s*member)$/;

const MEMBER_HONORIFIC_STOP_WORDS = new Set([
  'anh', 'chi', 'em', 'ong', 'ba', 'co', 'chu', 'bac', 'chau', 'be',
  'ho', 'so', 'cua', 've', 'benh', 'nhan', 'thanh', 'vien',
]);

export function resolveLookupTargetMember<T extends { id: string; name: string; role?: string }>(
  memberQuery: string | undefined,
  members: readonly T[],
  selectedMemberId?: string | null,
  history: HealthAssistantHistoryMessage[] = [],
): T | undefined {
  if (!Array.isArray(members) || members.length === 0) return undefined;
  const fallbackSelected =
    (selectedMemberId ? members.find((m) => m.id === selectedMemberId) : undefined) || members[0];
  const rawQuery = memberQuery?.trim();
  if (!rawQuery) {
    return fallbackSelected;
  }

  const normalizedQuery = normalizeVietnamese(rawQuery);
  if (!normalizedQuery || GENERIC_CURRENT_MEMBER_QUERY_PATTERN.test(normalizedQuery)) {
    return fallbackSelected;
  }

  const matched = findReferencedFamilyMembers(rawQuery, members, history);
  if (matched[0]) return matched[0];

  const substringMatch = members.find((m) => {
    const nameNorm = normalizeVietnamese(m.name);
    const roleNorm = normalizeVietnamese(m.role || '');
    return nameNorm.includes(normalizedQuery) || (roleNorm && roleNorm.includes(normalizedQuery));
  });
  if (substringMatch) return substringMatch;

  // Token-overlap fuzzy matching for minor Vietnamese STT/diacritic variations (e.g. "Vũ Thị Thu Anh" -> "Vũ Thị Tú Anh")
  const queryWords = normalizedQuery
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 2 && !MEMBER_HONORIFIC_STOP_WORDS.has(token));
  if (queryWords.length >= 2) {
    let bestMember: T | undefined;
    let bestScore = 0;
    for (const member of members) {
      const nameWords = normalizeVietnamese(member.name).split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
      if (nameWords.length < 2) continue;
      const overlap = queryWords.filter((token) => nameWords.includes(token)).length;
      const ratio = overlap / Math.max(queryWords.length, nameWords.length);
      if (overlap >= 2 && ratio >= 0.5 && overlap > bestScore) {
        bestScore = overlap;
        bestMember = member;
      }
    }
    if (bestMember) return bestMember;
  }

  return undefined;
}

export async function executeFamilyHealthLookup(params: {
  members: readonly FamilyMember[];
  profiles: Record<string, HealthProfile>;
  selectedMemberId?: string | null;
  memberQuery?: string;
  topic?: string;
  mode?: 'voice' | 'chat';
}): Promise<Record<string, unknown>> {
  const { members, profiles, selectedMemberId, memberQuery, topic, mode = 'voice' } = params;
  if (!members || members.length === 0) {
    return {
      found: false,
      reason: 'Chưa có danh sách thành viên gia đình.',
      searchAudit: { exhaustiveSearchCompleted: true, checkedFamilyMemberCount: 0 },
    };
  }

  const resolvedQueryMember = resolveLookupTargetMember(memberQuery, members, selectedMemberId);
  if (memberQuery?.trim() && !resolvedQueryMember) {
    return {
      found: false,
      reason: 'Không xác định được thành viên được hỏi. Cần hỏi lại tên hoặc vai trò thay vì dùng hồ sơ của thành viên khác.',
      searchAudit: { exhaustiveSearchCompleted: true, checkedFamilyMemberCount: members.length },
    };
  }
  const targetMember = resolvedQueryMember || members[0];
  const hasExplicitNamedTarget =
    Boolean(memberQuery?.trim()) &&
    !GENERIC_CURRENT_MEMBER_QUERY_PATTERN.test(normalizeVietnamese(memberQuery?.trim() || ''));

  const profile = profiles[targetMember.id];
  if (!profile) {
    return {
      found: true,
      memberName: targetMember.name,
      role: targetMember.role,
      hasProfileData: false,
      note: 'Hồ sơ của thành viên này chưa được tải đầy đủ trên thiết bị.',
      searchAudit: { exhaustiveSearchCompleted: true, checkedTimelineEvents: 0 },
    };
  }

  const timeline = [...(profile.timeline || [])].sort((a, b) =>
    new Date(a.date || a.recordedAt).getTime() - new Date(b.date || b.recordedAt).getTime(),
  );
  await ensureHealthAssistantSearchIndex([{ member: targetMember, profile }]);
  const queryTopic = topic || '';
  const isMenstrualTopic = isMenstrualHealthQuery(queryTopic);
  const isHistoryTopic = isMedicalHistoryLookupTopic(queryTopic);
  const entry = { member: targetMember, profile };
  const relevantEvents = retrieveAssistantMatchedEvents(queryTopic, [entry], mode);
  const directFallbackEvents =
    relevantEvents.length === 0
      ? findDirectTimelineFallbackMatches(queryTopic, timeline, mode)
      : [];
  const effectiveEvents = relevantEvents.length > 0 ? relevantEvents : directFallbackEvents;
  const evidence = retrieveHealthAssistantEvidence(
    queryTopic,
    [entry],
    mode === 'voice' ? 4 : 8,
    mode === 'voice' ? 320 : 500,
  );
  const recentOcrHighlights =
    evidence.length === 0
      ? (profile.sources || [])
          .filter((src) => Array.isArray(src.contentIndexPages) && src.contentIndexPages.length > 0)
          .slice(-(mode === 'voice' ? 2 : 4))
          .map((src) => ({
            sourceTitle: src.fileName.slice(0, 140),
            ...(src.uploadedAt ? { uploadedAt: src.uploadedAt.slice(0, 20) } : {}),
            excerpt: src.contentIndexPages![0].slice(0, mode === 'voice' ? 240 : 420),
          }))
      : [];
  const recentEventsFallback =
    effectiveEvents.length === 0 && timeline.length > 0
      ? timeline.slice(-(mode === 'voice' ? 2 : 4)).map((event) =>
          sanitizeHealthEventForAssistant(event, {
            includeSourceIds: mode === 'chat',
            maxCharacters: mode === 'voice' ? 950 : 1_800,
            question: queryTopic,
          }),
        )
      : [];

  const timelineCatalog =
    timeline.length > effectiveEvents.length
      ? timeline.slice(-(mode === 'voice' ? 12 : 30)).map((event) => ({
          date: typeof event.date === 'string' ? event.date.slice(0, 24) : '',
          title: typeof event.title === 'string' ? event.title.slice(0, 120) : '',
          ...(Array.isArray(event.diagnoses) && event.diagnoses.length > 0
            ? { diagnoses: event.diagnoses.slice(0, 2).map((d) => d.slice(0, 90)) }
            : {}),
          ...(typeof event.type === 'string' ? { type: event.type } : {}),
          ...(typeof event.facility === 'string' && event.facility.trim()
            ? { facility: event.facility.slice(0, 80) }
            : {}),
        }))
      : [];
  const documentCatalog =
    (profile.sources || []).length > 0 && effectiveEvents.length === 0
      ? (profile.sources || []).slice(-(mode === 'voice' ? 12 : 30)).map((src) => ({
          fileName: src.fileName.slice(0, 140),
          status: src.status,
          ocrIndexed: Boolean(src.contentIndexPages && src.contentIndexPages.length > 0),
          ...(mode === 'chat' && src.driveFileId ? { driveFileId: src.driveFileId.slice(0, 120) } : {}),
        }))
      : [];

  const shouldIncludeMenstrualContext =
    Boolean(profile.cycles?.length) && (isMenstrualTopic || relevantEvents.length === 0);
  const shouldIncludeMedicalHistory =
    Boolean(profile.medicalHistory) &&
    (mode === 'chat' || relevantEvents.length === 0 || isHistoryTopic);

  const otherFamilyMenstrualMatches =
    !hasExplicitNamedTarget && isMenstrualTopic && !(profile.cycles?.length)
      ? members
          .filter((member) => member.id !== targetMember!.id && Boolean(profiles[member.id]?.cycles?.length))
          .slice(0, 3)
          .map((member) => ({
            memberName: member.name,
            role: member.role,
            menstrualCycleContext: buildAssistantMenstrualCycleContext(
              profiles[member.id],
              mode === 'voice' ? 4 : 12,
            ),
          }))
      : [];

  const otherFamilyMatches =
    !hasExplicitNamedTarget &&
    !isMenstrualTopic &&
    effectiveEvents.length === 0
      ? (
          await Promise.all(
            members
              .filter((member) => member.id !== targetMember!.id && Boolean(profiles[member.id]))
              .map(async (member) => {
                const otherProfile = profiles[member.id];
                const otherEntry = { member, profile: otherProfile };
                await ensureHealthAssistantSearchIndex([otherEntry]);
                const otherEvents = retrieveAssistantMatchedEvents(queryTopic, [otherEntry], mode);
                const otherEvidence = retrieveHealthAssistantEvidence(
                  queryTopic,
                  [otherEntry],
                  mode === 'voice' ? 2 : 4,
                  mode === 'voice' ? 220 : 360,
                );
                if (otherEvents.length === 0 && otherEvidence.length === 0) return null;
                return {
                  memberName: member.name,
                  ...(member.role ? { role: member.role } : {}),
                  matchedEvents: otherEvents.slice(0, mode === 'voice' ? 1 : 3),
                  matchedEvidence: otherEvidence.slice(0, mode === 'voice' ? 2 : 4),
                };
              }),
          )
        )
          .filter((item): item is NonNullable<typeof item> => item !== null)
          .slice(0, 2)
      : [];

  const checkedFamilyCount = !hasExplicitNamedTarget
    ? members.filter((member) => Boolean(profiles[member.id])).length
    : 1;
  const unindexedDocumentCount = (profile.sources || []).filter(
    (src) => !Array.isArray(src.contentIndexPages) || src.contentIndexPages.length === 0,
  ).length;
  const searchStrategy =
    relevantEvents.length > 0
      ? 'indexed_topic_match'
      : directFallbackEvents.length > 0
        ? 'exhaustive_timeline_scan'
        : evidence.length > 0
          ? 'ocr_evidence_match'
          : 'full_profile_overview_fallback';

  const result: Record<string, unknown> = {
    found: true,
    memberName: targetMember.name,
    role: targetMember.role,
    currentHealthSnapshot: buildCurrentHealthSnapshot(targetMember, profile),
    ...(shouldIncludeMenstrualContext
      ? {
          menstrualCycleContext: buildAssistantMenstrualCycleContext(
            profile,
            mode === 'voice' ? 6 : 24,
          ),
        }
      : {}),
    ...(otherFamilyMenstrualMatches.length > 0
      ? {
          otherFamilyMenstrualMatches,
          menstrualCrossMemberHint:
            `Hồ sơ đang chọn (${targetMember.name}) chưa có dữ liệu chu kỳ kinh nguyệt; tìm thấy dữ liệu theo dõi chu kỳ của thành viên gia đình khác trong otherFamilyMenstrualMatches.`,
        }
      : {}),
    ...(otherFamilyMatches.length > 0
      ? {
          otherFamilyMatches,
          crossMemberHint:
            `Hồ sơ đang chọn (${targetMember.name}) chưa thấy bản ghi khớp trực tiếp; đã tìm thấy dữ liệu liên quan ở thành viên gia đình khác trong otherFamilyMatches.`,
        }
      : {}),
    ...(mode === 'chat'
      ? {
          assistantOverview: sanitizeHealthAssistantValue(buildAssistantOverviewContext(profile)),
        }
      : {}),
    ...(shouldIncludeMedicalHistory
      ? {
          medicalHistory: sanitizeHealthAssistantValue(profile.medicalHistory),
        }
      : {}),
    matchedTopicCount: effectiveEvents.length,
    totalTimelineEvents: timeline.length,
    events: effectiveEvents,
    evidence,
    ...(recentEventsFallback.length > 0 ? { recentEventsFallback } : {}),
    ...(recentOcrHighlights.length > 0 ? { recentOcrHighlights } : {}),
    ...(timelineCatalog.length > 0 ? { timelineCatalog } : {}),
    ...(documentCatalog.length > 0 ? { documentCatalog } : {}),
    searchAudit: {
      exhaustiveSearchCompleted: true,
      searchStrategy,
      checkedTimelineEvents: timeline.length,
      checkedDocumentSources: (profile.sources || []).length,
      unindexedDocumentCount,
      checkedMenstrualCycles: profile.cycles?.length || 0,
      checkedMedicalHistory: Boolean(profile.medicalHistory),
      checkedFamilyMemberCount: checkedFamilyCount,
    },
  };

  const hasDirectOrCrossTopicMatch =
    effectiveEvents.length > 0 ||
    evidence.length > 0 ||
    otherFamilyMatches.length > 0 ||
    otherFamilyMenstrualMatches.length > 0 ||
    (isMenstrualTopic && shouldIncludeMenstrualContext);

  if (mode === 'voice') {
    let snapshotCompacted = false;
    while (JSON.stringify(result).length >= 5_800) {
      if (recentOcrHighlights.length > 0) {
        recentOcrHighlights.pop();
      } else if (documentCatalog.length > (hasDirectOrCrossTopicMatch ? 0 : 4)) {
        documentCatalog.pop();
      } else if (timelineCatalog.length > (hasDirectOrCrossTopicMatch ? 0 : 4)) {
        timelineCatalog.pop();
      } else if (recentEventsFallback.length > (hasDirectOrCrossTopicMatch ? 0 : 1)) {
        recentEventsFallback.pop();
      } else if (!snapshotCompacted && 'currentHealthSnapshot' in result) {
        snapshotCompacted = true;
        const compacted = compactSnapshotForLookup(result.currentHealthSnapshot);
        if (compacted) result.currentHealthSnapshot = compacted;
        else delete result.currentHealthSnapshot;
      } else if (hasDirectOrCrossTopicMatch && 'currentHealthSnapshot' in result) {
        // Initial voice context already provides currentHealthSnapshot; prioritize matched events/evidence
        delete result.currentHealthSnapshot;
      } else if (evidence.length > 2) {
        evidence.pop();
      } else if (effectiveEvents.length > 2) {
        effectiveEvents.pop();
      } else if ('medicalHistory' in result && hasDirectOrCrossTopicMatch) {
        delete result.medicalHistory;
      } else if (otherFamilyMatches.length > 1) {
        otherFamilyMatches.pop();
      } else if (shrinkEventListInPlace(effectiveEvents, 700)) {
        continue;
      } else if (documentCatalog.length > 0) {
        documentCatalog.pop();
      } else if (timelineCatalog.length > 0) {
        timelineCatalog.pop();
      } else if (recentEventsFallback.length > 0) {
        recentEventsFallback.pop();
      } else if ('currentHealthSnapshot' in result) {
        delete result.currentHealthSnapshot;
      } else if (evidence.length > 1) {
        evidence.pop();
      } else if (effectiveEvents.length > 1) {
        effectiveEvents.pop();
      } else if ('medicalHistory' in result) {
        delete result.medicalHistory;
      } else if (evidence.length > 0 && effectiveEvents.length > 0) {
        evidence.pop();
      } else {
        break;
      }
    }
  } else {
    let snapshotCompacted = false;
    while (JSON.stringify(result).length > 28_000) {
      if (recentOcrHighlights.length > 0) {
        recentOcrHighlights.pop();
      } else if ('assistantOverview' in result) {
        delete result.assistantOverview;
      } else if (documentCatalog.length > (hasDirectOrCrossTopicMatch ? 0 : 8)) {
        documentCatalog.pop();
      } else if (timelineCatalog.length > (hasDirectOrCrossTopicMatch ? 0 : 8)) {
        timelineCatalog.pop();
      } else if (recentEventsFallback.length > (hasDirectOrCrossTopicMatch ? 0 : 1)) {
        recentEventsFallback.pop();
      } else if (!snapshotCompacted && 'currentHealthSnapshot' in result) {
        snapshotCompacted = true;
        const compacted = compactSnapshotForLookup(result.currentHealthSnapshot);
        if (compacted) result.currentHealthSnapshot = compacted;
        else delete result.currentHealthSnapshot;
      } else if (hasDirectOrCrossTopicMatch && 'currentHealthSnapshot' in result) {
        delete result.currentHealthSnapshot;
      } else if (evidence.length > 3) {
        evidence.pop();
      } else if (effectiveEvents.length > 3) {
        effectiveEvents.pop();
      } else if ('medicalHistory' in result && hasDirectOrCrossTopicMatch) {
        delete result.medicalHistory;
      } else if (shrinkEventListInPlace(effectiveEvents, 1_400)) {
        continue;
      } else if (documentCatalog.length > 0) {
        documentCatalog.length = 0;
      } else if (timelineCatalog.length > 0) {
        timelineCatalog.length = 0;
      } else if (recentEventsFallback.length > 0) {
        recentEventsFallback.pop();
      } else if (evidence.length > 1) {
        evidence.pop();
      } else if (effectiveEvents.length > 1) {
        effectiveEvents.pop();
      } else if ('medicalHistory' in result) {
        delete result.medicalHistory;
      } else if ('currentHealthSnapshot' in result) {
        delete result.currentHealthSnapshot;
      } else if (evidence.length > 0 && effectiveEvents.length > 0) {
        evidence.pop();
      } else {
        break;
      }
    }
  }

  return result;
}
