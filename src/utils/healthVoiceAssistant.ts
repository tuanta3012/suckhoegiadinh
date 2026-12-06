import { Behavior, Type, type FunctionDeclaration } from '@google/genai';
import type { FamilyMember, HealthEvent, HealthProfile } from '../types';
import { sanitizeAssistantResponseText } from './assistantMessageFormatting';
import { normalizeVietnamese } from './formatters';
import {
  HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
  type AssistantDetailLevel,
  type AssistantFamilyMemberPromptContext,
} from './healthAiPrompts';
import {
  findReferencedFamilyMembers,
  type HealthAssistantHistoryMessage,
} from './healthAssistantContext';
import { buildAssistantOverviewContext } from './healthAssistantOverview';

export const GEMINI_LIVE_VOICE_MODEL = 'gemini-4-live' as const;
export const DEFAULT_GEMINI_LIVE_VOICE_NAME = 'Zephyr' as const;

export type VoiceMicMode = 'hands_free' | 'push_to_talk';
export type VoiceConnectionState = 'idle' | 'connecting' | 'listening' | 'speaking' | 'muted' | 'error';
export type VoiceTransportMode = 'direct' | 'proxy';

export interface VoiceSessionContextPayload {
  memberName: string;
  profile: unknown;
  history: HealthAssistantHistoryMessage[];
  familyContexts: AssistantFamilyMemberPromptContext[];
  detailLevel: AssistantDetailLevel;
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
      'Truy xuất sâu hồ sơ sức khỏe, lịch sử khám cũ, đơn thuốc chi tiết, xét nghiệm, chẩn đoán hình ảnh, tiêm chủng hoặc tóm tắt của chính thành viên hiện tại hay một thành viên khác trong gia đình.',
    behavior: Behavior.NON_BLOCKING,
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
            'Từ khóa chủ đề cần tìm trong hồ sơ (ví dụ: huyết áp, dạ dày, đơn thuốc, siêu âm, tiêm chủng, tái khám).',
        },
      },
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function stripTechnicalEventFields(event: unknown): Record<string, unknown> {
  if (!isRecord(event)) return {};
  const {
    id: _id,
    sourceFileId: _sourceFileId,
    additionalSources: _additionalSources,
    sourceContributions: _sourceContributions,
    recordedAt: _recordedAt,
    driveFileId: _driveFileId,
    localFileId: _localFileId,
    sourceDriveFileId: _sourceDriveFileId,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...clinicalFields
  } = event;
  return clinicalFields;
}

function summarizeTimelineForVoice(profile: unknown, maxEvents = 8): Array<Record<string, unknown>> {
  const profileRecord = isRecord(profile) ? profile : {};
  const rawTimeline = Array.isArray(profileRecord.timeline) ? profileRecord.timeline : [];
  const sortedTimeline = [...rawTimeline].sort((a, b) => {
    const aTime = isRecord(a) ? new Date(String(a.date || a.recordedAt || 0)).getTime() : 0;
    const bTime = isRecord(b) ? new Date(String(b.date || b.recordedAt || 0)).getTime() : 0;
    return (Number.isFinite(aTime) ? aTime : 0) - (Number.isFinite(bTime) ? bTime : 0);
  });

  return sortedTimeline.slice(-maxEvents).map((evt) => {
    const clean = stripTechnicalEventFields(evt);
    if (Array.isArray(clean.imagingResults)) {
      clean.imagingResults = clean.imagingResults.map((img) =>
        isRecord(img)
          ? {
              modality: img.modality,
              findings: String(img.findings || '').slice(0, 350),
              conclusion: String(img.conclusion || '').slice(0, 250),
            }
          : img,
      );
    }
    return clean;
  });
}

function compactVoiceProfile(profile: unknown): Record<string, unknown> {
  const profileRecord = isRecord(profile) ? profile : {};
  const summary = isRecord(profileRecord.summary) ? profileRecord.summary : {};
  const assistantOverview = isRecord(profileRecord.assistantOverview)
    ? profileRecord.assistantOverview
    : undefined;

  return {
    ...(typeof summary.bloodType === 'string' && summary.bloodType.trim()
      ? { bloodType: summary.bloodType.trim() }
      : {}),
    ...(isRecord(profileRecord.medicalHistory) ? { medicalHistory: profileRecord.medicalHistory } : {}),
    latestDiagnoses: Array.isArray(summary.latestDiagnoses) ? summary.latestDiagnoses.slice(-12) : [],
    latestMetrics: isRecord(summary.latestMetrics) ? summary.latestMetrics : {},
    ...(isRecord(summary.latestExtractedData) && Object.keys(summary.latestExtractedData).length > 0
      ? { latestExtractedData: summary.latestExtractedData }
      : {}),
    ...(assistantOverview ? { assistantOverview } : {}),
    recentTimeline: summarizeTimelineForVoice(profile, 8),
  };
}

export function buildHealthVoiceSystemInstruction(payload: VoiceSessionContextPayload): string {
  const detailGuidance: Record<AssistantDetailLevel, string> = {
    concise:
      'Mức CÔ ĐỌNG (đang bật): Trả lời súc tích bằng giọng nói tự nhiên trong khoảng 2–4 câu (20–35 giây), đi thẳng vào trọng tâm và hành động cần làm.',
    balanced:
      'Mức CÂN BẰNG (đang bật): Giải thích rõ ràng, đủ ý chính và hướng xử trí thực tế trong khoảng 4–6 câu (~40–60 giây).',
    detailed:
      'Mức CHI TIẾT (đang bật): Phân tích sâu về cơ chế, hoạt chất, mức liều tham khảo, tương tác thuốc, dinh dưỡng và mốc theo dõi; trình bày theo từng ý dễ nghe.',
  };

  const compactedMemberProfile = compactVoiceProfile(payload.profile);
  const compactedFamily = (payload.familyContexts || []).slice(0, 4).map((ctx) => ({
    memberName: ctx.memberName,
    ...(ctx.role ? { role: ctx.role } : {}),
    ...(ctx.gender ? { gender: ctx.gender } : {}),
    ...(ctx.birthDate ? { birthDate: ctx.birthDate } : {}),
    healthProfile: compactVoiceProfile(ctx.profile),
  }));

  const recentHistory = (payload.history || []).slice(-6).map((item) => ({
    role: item.role,
    text: sanitizeAssistantResponseText(item.text).slice(0, 600),
  }));

  const voiceScopeBlock = `
CHẾ ĐỘ ĐỐI THOẠI GIỌNG NÓI 2 CHIỀU (GEMINI LIVE):
- Bạn đang trò chuyện trực tiếp bằng giọng nói tiếng Việt với người dùng ứng dụng Sức Khỏe Gia Đình.
- Giữ giọng điệu ấm áp, thân thiện, bình tĩnh, rõ ràng và dễ nghe (đặc biệt dễ hiểu với người lớn tuổi).
- KHÔNG đọc thành tiếng các ký tự Markdown (*, #, -, \`), đường dẫn URL hay ký hiệu [1], [2]. Hãy diễn đạt tự nhiên như đang nói chuyện trực tiếp với người thân trong gia đình.
- TUYỆT ĐỐI KHÔNG bao giờ đọc hay nhắc mã UUID, ID sự kiện hoặc ID tệp kỹ thuật (ví dụ f25b3622-..., event_..., local_...).
- PHẠM VI MỞ RỘNG CHO ĐỐI THOẠI GIỌNG NÓI:
  + Giải đáp toàn bộ câu hỏi về hồ sơ thành viên đang xem, hỏi chéo thành viên gia đình, giải thích xét nghiệm, chẩn đoán hình ảnh, đơn thuốc, tiêm chủng, lịch uống thuốc, lịch tái khám và chu kỳ.
  + Hỗ trợ hỏi đáp nối tiếp nhiều lượt: chủ động hỏi lại 1 câu ngắn nếu cần làm rõ triệu chứng, hướng dẫn chuẩn bị danh sách câu hỏi trước khi đi tái khám, giải thích cách uống thuốc/thời điểm dùng/tránh tương tác thực phẩm và tư vấn dinh dưỡng, lối sống, phòng bệnh.
  + Khi câu hỏi liên quan kiến thức y khoa, thuốc, hoạt chất, liều tham khảo hoặc cần đối chiếu tài liệu: hãy gọi công cụ bất đồng bộ lookupMedicalSources để lấy nguồn y khoa đáng tin cậy (trong lúc chờ có thể trả lời ngắn gọn "Để tôi kiểm tra thêm thông tin y khoa giúp bạn...").
  + Khi cần xem thêm mốc khám cũ hơn, dữ liệu chưa có trong bản tóm tắt, hoặc hỏi về thành viên gia đình khác: hãy gọi công cụ lookupFamilyHealthDetails.
- ${detailGuidance[payload.detailLevel] || detailGuidance.balanced}

NGỮ CẢNH HỒ SƠ ĐANG CHỌN (${payload.memberName}):
${JSON.stringify(compactedMemberProfile)}
${compactedFamily.length > 0 ? `\nHỒ SƠ THÀNH VIÊN GIA ĐÌNH KHÁC:\n${JSON.stringify(compactedFamily)}` : ''}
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

function eventMatchesTopic(event: HealthEvent, normalizedTopic: string): boolean {
  if (!normalizedTopic) return true;
  const tokens = normalizedTopic.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return true;

  const haystack = normalizeVietnamese(
    [
      event.title,
      event.date,
      event.facility,
      event.doctorName,
      event.notes,
      event.advice,
      ...(event.diagnoses || []),
      ...(event.recommendations || []),
      ...(event.medications || []).map((m) => `${m.name} ${m.dosage || ''} ${m.instructions || ''}`),
      ...(event.metrics || []).map((m) => `${m.name} ${m.value} ${m.unit || ''}`),
      ...(event.imagingResults || []).map((img) => `${img.modality} ${img.findings} ${img.conclusion}`),
      ...(event.vaccinations || []).map((v) => `${v.vaccineName} ${v.targetDisease || ''}`),
    ]
      .filter(Boolean)
      .join(' '),
  );

  return tokens.some((token) => haystack.includes(token));
}

export function executeFamilyHealthLookup(params: {
  members: readonly FamilyMember[];
  profiles: Record<string, HealthProfile>;
  selectedMemberId?: string | null;
  memberQuery?: string;
  topic?: string;
}): Record<string, unknown> {
  const { members, profiles, selectedMemberId, memberQuery, topic } = params;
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
  const matchingEvents = normalizedTopic
    ? timeline.filter((evt) => eventMatchesTopic(evt, normalizedTopic))
    : timeline;

  const selectedEvents = (matchingEvents.length > 0 ? matchingEvents : timeline)
    .slice(-15)
    .map((evt) => stripTechnicalEventFields(evt));

  return {
    found: true,
    memberName: targetMember.name,
    role: targetMember.role,
    gender: targetMember.gender,
    birthDate: targetMember.birthDate,
    bloodType: profile.summary?.bloodType,
    medicalHistory: profile.medicalHistory,
    latestDiagnoses: profile.summary?.latestDiagnoses || [],
    latestMetrics: profile.summary?.latestMetrics || {},
    assistantOverview: buildAssistantOverviewContext(profile),
    matchedTopicCount: matchingEvents.length,
    totalTimelineEvents: timeline.length,
    events: selectedEvents,
  };
}
