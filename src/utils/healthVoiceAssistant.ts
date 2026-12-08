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
import { retrieveHealthAssistantEvidence } from './healthAssistantRetrieval';

export const GEMINI_LIVE_VOICE_MODEL = 'gemini-4-live' as const;
export const DEFAULT_GEMINI_LIVE_VOICE_NAME = 'Pegasus' as const;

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

function summarizeMetricsForVoice(
  metrics: unknown,
  maxItems: number,
  abnormalOnly = false,
): Array<Record<string, unknown>> {
  if (!Array.isArray(metrics)) return [];
  const prioritized = [...metrics]
    .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.name === 'string')
    .sort((a, b) => {
      const aAbnormal = a.status && a.status !== 'normal' && a.status !== 'optimal' ? 0 : 1;
      const bAbnormal = b.status && b.status !== 'normal' && b.status !== 'optimal' ? 0 : 1;
      return aAbnormal - bAbnormal;
    });

  const filtered = abnormalOnly
    ? prioritized.filter((item) => item.status && item.status !== 'normal' && item.status !== 'optimal')
    : prioritized;

  return filtered.slice(0, maxItems).map((m) => ({
    name: m.name,
    value: m.value,
    ...(typeof m.unit === 'string' && m.unit ? { unit: m.unit } : {}),
    ...(typeof m.status === 'string' && m.status && m.status !== 'normal' ? { status: m.status } : {}),
    ...(typeof m.refRange === 'string' && m.refRange ? { refRange: m.refRange.slice(0, 60) } : {}),
  }));
}

function summarizeLatestMetricsMapForVoice(
  latestMetrics: unknown,
  maxEntries = 20,
): Record<string, unknown> {
  if (!isRecord(latestMetrics)) return {};
  const entries = Object.entries(latestMetrics)
    .filter(([, value]) => isRecord(value))
    .sort(([, left], [, right]) => {
      const l = left as Record<string, unknown>;
      const r = right as Record<string, unknown>;
      const lAbnormal = l.status && l.status !== 'normal' && l.status !== 'optimal' ? 0 : 1;
      const rAbnormal = r.status && r.status !== 'normal' && r.status !== 'optimal' ? 0 : 1;
      if (lAbnormal !== rAbnormal) return lAbnormal - rAbnormal;
      return String(r.date || '').localeCompare(String(l.date || ''));
    })
    .slice(0, maxEntries);

  const out: Record<string, unknown> = {};
  for (const [key, rawValue] of entries) {
    const val = rawValue as Record<string, unknown>;
    out[key] = {
      name: val.name,
      value: val.value,
      ...(typeof val.unit === 'string' && val.unit ? { unit: val.unit } : {}),
      ...(typeof val.date === 'string' && val.date ? { date: val.date } : {}),
      ...(typeof val.status === 'string' && val.status && val.status !== 'normal'
        ? { status: val.status }
        : {}),
    };
  }
  return out;
}

function summarizeTimelineForVoice(profile: unknown, maxEvents = 4): Array<Record<string, unknown>> {
  const profileRecord = isRecord(profile) ? profile : {};
  const rawTimeline = Array.isArray(profileRecord.timeline) ? profileRecord.timeline : [];
  const sortedTimeline = [...rawTimeline].sort((a, b) => {
    const aTime = isRecord(a) ? new Date(String(a.date || a.recordedAt || 0)).getTime() : 0;
    const bTime = isRecord(b) ? new Date(String(b.date || b.recordedAt || 0)).getTime() : 0;
    return (Number.isFinite(aTime) ? aTime : 0) - (Number.isFinite(bTime) ? bTime : 0);
  });

  return sortedTimeline.slice(-maxEvents).map((evt) => {
    const clean = stripTechnicalEventFields(evt);
    const compactMedications = Array.isArray(clean.medications)
      ? clean.medications.slice(0, 8).map((med) =>
          isRecord(med)
            ? {
                name: med.name,
                ...(med.dosage ? { dosage: med.dosage } : {}),
                ...(med.frequency ? { frequency: med.frequency } : {}),
                ...(med.timing ? { timing: med.timing } : {}),
              }
            : med,
        )
      : [];
    const compactImaging = Array.isArray(clean.imagingResults)
      ? clean.imagingResults.slice(0, 3).map((img) =>
          isRecord(img)
            ? {
                modality: img.modality,
                conclusion: String(img.conclusion || img.findings || '').slice(0, 200),
              }
            : img,
        )
      : [];
    const highlightedMetrics = summarizeMetricsForVoice(clean.metrics, 8, false);

    return {
      date: clean.date,
      type: clean.type,
      title: clean.title,
      ...(clean.facility ? { facility: clean.facility } : {}),
      ...(clean.doctorName ? { doctorName: clean.doctorName } : {}),
      ...(Array.isArray(clean.diagnoses) && clean.diagnoses.length > 0
        ? { diagnoses: clean.diagnoses.slice(0, 6) }
        : {}),
      ...(compactMedications.length > 0 ? { medications: compactMedications } : {}),
      ...(highlightedMetrics.length > 0 ? { keyMetrics: highlightedMetrics } : {}),
      ...(compactImaging.length > 0 ? { imagingResults: compactImaging } : {}),
      ...(typeof clean.nextFollowUp === 'string' && clean.nextFollowUp
        ? { nextFollowUp: clean.nextFollowUp }
        : {}),
      ...(typeof clean.advice === 'string' && clean.advice
        ? { advice: clean.advice.slice(0, 200) }
        : {}),
    };
  });
}

export function compactVoiceProfile(
  profile: unknown,
  options: { maxEvents?: number; summaryOnly?: boolean } = {},
): Record<string, unknown> {
  const profileRecord = isRecord(profile) ? profile : {};
  const summary = isRecord(profileRecord.summary) ? profileRecord.summary : {};
  const assistantOverview = isRecord(profileRecord.assistantOverview)
    ? profileRecord.assistantOverview
    : undefined;

  if (options.summaryOnly) {
    const rawTimeline = Array.isArray(profileRecord.timeline) ? profileRecord.timeline : [];
    const recentBrief = rawTimeline.slice(-(options.maxEvents ?? 3)).map((evt) =>
      isRecord(evt)
        ? {
            date: evt.date,
            type: evt.type,
            title: evt.title,
            ...(Array.isArray(evt.diagnoses) && evt.diagnoses.length > 0
              ? { diagnoses: evt.diagnoses.slice(0, 4) }
              : {}),
          }
        : evt,
    );
    return {
      ...(typeof summary.bloodType === 'string' && summary.bloodType.trim()
        ? { bloodType: summary.bloodType.trim() }
        : {}),
      latestDiagnoses: Array.isArray(summary.latestDiagnoses) ? summary.latestDiagnoses.slice(-6) : [],
      ...(recentBrief.length > 0 ? { recentEvents: recentBrief } : {}),
    };
  }

  return {
    ...(typeof summary.bloodType === 'string' && summary.bloodType.trim()
      ? { bloodType: summary.bloodType.trim() }
      : {}),
    ...(typeof summary.nextFollowUp === 'string' && summary.nextFollowUp.trim()
      ? { nextFollowUp: summary.nextFollowUp.trim() }
      : {}),
    ...(isRecord(profileRecord.medicalHistory) ? { medicalHistory: profileRecord.medicalHistory } : {}),
    latestDiagnoses: Array.isArray(summary.latestDiagnoses) ? summary.latestDiagnoses.slice(-10) : [],
    latestMetrics: summarizeLatestMetricsMapForVoice(summary.latestMetrics, 20),
    ...(assistantOverview ? { assistantOverview } : {}),
    recentTimeline: summarizeTimelineForVoice(profile, options.maxEvents ?? 4),
  };
}

export function buildHealthVoiceSystemInstruction(payload: VoiceSessionContextPayload): string {
  const detailGuidance: Record<AssistantDetailLevel, string> = {
    concise:
      'Mức CÔ ĐỌNG (đang bật): Trả lời súc tích bằng giọng nói tự nhiên trong khoảng 2–4 câu (20–35 giây), đi thẳng vào trọng tâm và hành động cần làm.',
    balanced:
      'Mức CÂN BẰNG (đang bật): Trả lời thẳng câu hỏi, nêu bằng chứng liên quan và hướng xử trí nếu cần trong khoảng 3–5 câu (~30–45 giây), không thêm cảnh báo chung dài dòng.',
    detailed:
      'Mức CHI TIẾT (đang bật): Phân tích sâu về cơ chế, hoạt chất, mức liều tham khảo, tương tác thuốc, dinh dưỡng và mốc theo dõi; trình bày theo từng ý dễ nghe.',
  };

  let compactedMemberProfile = compactVoiceProfile(payload.profile, { maxEvents: 4 });
  let memberJson = JSON.stringify(compactedMemberProfile);
  if (memberJson.length > 10_000) {
    compactedMemberProfile = compactVoiceProfile(payload.profile, { maxEvents: 2 });
    memberJson = JSON.stringify(compactedMemberProfile);
  }
  if (memberJson.length > 12_000) {
    compactedMemberProfile = compactVoiceProfile(payload.profile, { maxEvents: 2, summaryOnly: true });
    memberJson = JSON.stringify(compactedMemberProfile);
  }

  const otherMemberLabels = (payload.familyContexts || [])
    .map((ctx) => `${ctx.memberName}${ctx.role ? ` (${ctx.role})` : ''}`)
    .filter(Boolean);

  const safeFamilyBlock =
    otherMemberLabels.length > 0
      ? `\nDANH SÁCH THÀNH VIÊN KHÁC TRONG GIA ĐÌNH: ${otherMemberLabels.join(', ')}.\n- NGUYÊN TẮC BẢO MẬT & TRUY XUẤT CHÉO: Phiên này hiện CHỈ nạp sẵn dữ liệu y tế của thành viên đang xem ("${payload.memberName}"). Tuyệt đối không tự suy đoán hay trả lời bừa thông tin của các thành viên khác. Khi và chỉ khi nội dung trò chuyện nhắc đến hoặc hỏi chéo về bất kỳ thành viên nào khác trong gia đình, bạn BẮT BUỘC phải gọi công cụ lookupFamilyHealthDetails({ memberQuery: 'tên hoặc vai trò' }) để hệ thống gửi tiếp chi tiết hồ sơ của thành viên đó.`
      : '';

  const recentHistory = (payload.history || []).slice(-4).map((item) => ({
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
  + Khi câu hỏi yêu cầu chi tiết cá nhân, kết quả đầy đủ, trường dữ liệu cụ thể, tài liệu gốc, mốc khám cũ hơn hoặc dữ liệu thành viên khác: gọi lookupFamilyHealthDetails với nguyên văn câu hỏi cần tra, chờ kết quả công cụ rồi mới trả lời. Ứng dụng sẽ tự thông báo tiến trình khi tra cứu kéo dài; không lặp lại lời báo đang tìm.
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

function eventMatchesTopic(event: HealthEvent, normalizedTopic: string): boolean {
  if (!normalizedTopic) return true;
  const tokens = normalizedTopic.split(/\s+/).filter((t) => t.length >= 2);
  if (tokens.length === 0) return true;

  const haystack = normalizeVietnamese(
    [
      event.title,
      event.date,
      event.sourceFileName,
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
      JSON.stringify(event.extractedData || {}),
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
  const evidence = retrieveHealthAssistantEvidence(
    topic || '',
    [{ member: targetMember, profile }],
  );
  const normalizedTopic = normalizeVietnamese(topic || '');
  const matchingEvents = normalizedTopic
    ? timeline.filter((evt) => eventMatchesTopic(evt, normalizedTopic))
    : timeline;

  const selectedEvents = matchingEvents
    .slice(-6)
    .map((evt) => {
      const clean = stripTechnicalEventFields(evt);
      const compactMetrics = summarizeMetricsForVoice(
        clean.metrics,
        normalizedTopic ? 18 : 10,
        false,
      );
      const compactMedications = Array.isArray(clean.medications)
        ? clean.medications.slice(0, 12).map((med) =>
            isRecord(med)
              ? {
                  name: med.name,
                  ...(med.dosage ? { dosage: med.dosage } : {}),
                  ...(med.frequency ? { frequency: med.frequency } : {}),
                  ...(med.timing ? { timing: med.timing } : {}),
                  ...(med.duration ? { duration: med.duration } : {}),
                }
              : med,
          )
        : [];
      const compactImaging = Array.isArray(clean.imagingResults)
        ? clean.imagingResults.slice(0, 4).map((img) =>
            isRecord(img)
              ? {
                  modality: img.modality,
                  findings: String(img.findings || '').slice(0, 220),
                  conclusion: String(img.conclusion || '').slice(0, 220),
                }
              : img,
          )
        : [];
      return {
        date: clean.date,
        type: clean.type,
        title: clean.title,
        ...(clean.facility ? { facility: clean.facility } : {}),
        ...(clean.doctorName ? { doctorName: clean.doctorName } : {}),
        ...(Array.isArray(clean.diagnoses) && clean.diagnoses.length > 0
          ? { diagnoses: clean.diagnoses.slice(0, 8) }
          : {}),
        ...(compactMedications.length > 0 ? { medications: compactMedications } : {}),
        ...(compactMetrics.length > 0 ? { metrics: compactMetrics } : {}),
        ...(compactImaging.length > 0 ? { imagingResults: compactImaging } : {}),
        ...(Array.isArray(clean.vaccinations) && clean.vaccinations.length > 0
          ? { vaccinations: clean.vaccinations.slice(0, 6) }
          : {}),
        ...(typeof clean.nextFollowUp === 'string' && clean.nextFollowUp
          ? { nextFollowUp: clean.nextFollowUp }
          : {}),
        ...(typeof clean.advice === 'string' && clean.advice
          ? { advice: clean.advice.slice(0, 260) }
          : {}),
        ...(typeof clean.notes === 'string' && clean.notes
          ? { notes: clean.notes.slice(0, 240) }
          : {}),
      };
    });

  return {
    found: true,
    memberName: targetMember.name,
    role: targetMember.role,
    gender: targetMember.gender,
    birthDate: targetMember.birthDate,
    bloodType: profile.summary?.bloodType,
    medicalHistory: profile.medicalHistory,
    latestDiagnoses: (profile.summary?.latestDiagnoses || []).slice(-10),
    latestMetrics: summarizeLatestMetricsMapForVoice(profile.summary?.latestMetrics, 16),
    assistantOverview: buildAssistantOverviewContext(profile),
    matchedTopicCount: matchingEvents.length,
    totalTimelineEvents: timeline.length,
    events: selectedEvents,
    evidence,
  };
}
