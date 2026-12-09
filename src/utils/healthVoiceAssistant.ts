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

  if (!options.summaryOnly) {
    const fullPayload = {
      currentHealthSnapshot: snapshot,
      ...(compactMenstrualCycleContext ? { menstrualCycleContext: compactMenstrualCycleContext } : {}),
      ...(overviewSummary ? { voiceOverview: overviewSummary } : {}),
    };
    if (JSON.stringify(fullPayload).length <= 4_000) {
      return fullPayload;
    }
    const slimOverview = buildOverviewSummary(true);
    const slimPayload = {
      currentHealthSnapshot: snapshot,
      ...(compactMenstrualCycleContext ? { menstrualCycleContext: compactMenstrualCycleContext } : {}),
      ...(slimOverview ? { voiceOverview: slimOverview } : {}),
    };
    return JSON.stringify(slimPayload).length <= 4_000
      ? slimPayload
      : { currentHealthSnapshot: snapshot };
  }

  const compactSnapshot = isRecord(snapshot) ? { ...snapshot } : {};
  if (Array.isArray(compactSnapshot.trackedConditions)) {
    compactSnapshot.trackedConditions = compactSnapshot.trackedConditions.slice(0, 3);
  }
  if (Array.isArray(compactSnapshot.recentDiagnoses)) {
    compactSnapshot.recentDiagnoses = compactSnapshot.recentDiagnoses.slice(0, 3);
  }
  if (Array.isArray(compactSnapshot.notableMetrics)) {
    compactSnapshot.notableMetrics = compactSnapshot.notableMetrics.slice(0, 3);
  }
  const compactResult = {
    currentHealthSnapshot: compactSnapshot,
    ...(compactMenstrualCycleContext ? { menstrualCycleContext: compactMenstrualCycleContext } : {}),
    ...(overviewSummary ? { voiceOverview: overviewSummary } : {}),
  };
  return JSON.stringify(compactResult).length <= 4_000
    ? compactResult
    : { currentHealthSnapshot: compactSnapshot };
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
  + Khi câu hỏi yêu cầu chi tiết cá nhân, kết quả đầy đủ, trường dữ liệu cụ thể, tài liệu gốc, mốc khám cũ hơn hoặc dữ liệu thành viên khác: gọi lookupFamilyHealthDetails với nguyên văn câu hỏi cần tra, chờ kết quả công cụ rồi mới trả lời. Ứng dụng hiển thị tiến trình và phát nhạc chờ khi tra cứu kéo dài; không tạo thêm giọng đọc hệ thống.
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
    return { found: false, reason: 'Chưa có danh sách thành viên gia đình.' };
  }

  let targetMember: FamilyMember | undefined;
  if (memberQuery && memberQuery.trim()) {
    const matched = findReferencedFamilyMembers(memberQuery.trim(), members, []);
    targetMember = matched[0];
    if (!targetMember) {
      const normalizedQuery = normalizeVietnamese(memberQuery);
      targetMember = members.find((m) => {
        const nameNorm = normalizeVietnamese(m.name);
        const roleNorm = normalizeVietnamese(m.role || '');
        return nameNorm.includes(normalizedQuery) || (roleNorm && roleNorm.includes(normalizedQuery));
      });
    }
    if (!targetMember) {
      return {
        found: false,
        reason: 'Không xác định được thành viên được hỏi. Cần hỏi lại tên hoặc vai trò thay vì dùng hồ sơ của thành viên khác.',
      };
    }
  }

  if (!targetMember && selectedMemberId) {
    targetMember = members.find((m) => m.id === selectedMemberId);
  }
  if (!targetMember) {
    targetMember = members[0];
  }

  const profile = profiles[targetMember.id];
  if (!profile) {
    return {
      found: true,
      memberName: targetMember.name,
      role: targetMember.role,
      hasProfileData: false,
      note: 'Hồ sơ của thành viên này chưa được tải đầy đủ trên thiết bị.',
    };
  }

  const timeline = [...(profile.timeline || [])].sort((a, b) =>
    new Date(a.date || a.recordedAt).getTime() - new Date(b.date || b.recordedAt).getTime(),
  );
  const normalizedTopic = normalizeVietnamese(topic || '');
  await ensureHealthAssistantSearchIndex([{ member: targetMember, profile }]);
  const isMenstrualTopic =
    /\b(kinh nguyet|chu ky|hanh kinh|rong kinh|rong huyet|rung trung|tre kinh|cham kinh|menstrual|ovulation|period)\b/.test(normalizedTopic) ||
    (/\bky\b/.test(normalizedTopic) && /\b(bat dau|gan nhat|den ngay|ngay dau)\b/.test(normalizedTopic));
  const entry = { member: targetMember, profile };
  const relevantEvents = retrieveAssistantMatchedEvents(topic || '', [entry], mode);
  const evidence = retrieveHealthAssistantEvidence(
    topic || '',
    [entry],
    mode === 'voice' ? 4 : 8,
    mode === 'voice' ? 320 : 500,
  );

  const result: Record<string, unknown> = {
    found: true,
    memberName: targetMember.name,
    role: targetMember.role,
    currentHealthSnapshot: buildCurrentHealthSnapshot(targetMember, profile),
    ...(isMenstrualTopic && profile.cycles?.length
      ? {
          menstrualCycleContext: buildAssistantMenstrualCycleContext(
            profile,
            mode === 'voice' ? 6 : 24,
          ),
        }
      : {}),
    ...(mode === 'chat'
      ? {
          assistantOverview: sanitizeHealthAssistantValue(buildAssistantOverviewContext(profile)),
          medicalHistory: sanitizeHealthAssistantValue(profile.medicalHistory),
        }
      : {}),
    matchedTopicCount: relevantEvents.length,
    totalTimelineEvents: timeline.length,
    events: relevantEvents,
    evidence,
  };

  if (mode === 'chat') {
    while (JSON.stringify(result).length > 28_000) {
      if (evidence.length > 3) evidence.pop();
      else if (relevantEvents.length > 1) relevantEvents.pop();
      else if ('medicalHistory' in result) delete result.medicalHistory;
      else if ('assistantOverview' in result) delete result.assistantOverview;
      else if (evidence.length > 0) evidence.pop();
      else if (relevantEvents.length > 0) relevantEvents.pop();
      else break;
    }
  }

  return result;
}
