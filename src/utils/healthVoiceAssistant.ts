import { Behavior, Type, type FunctionDeclaration } from '@google/genai';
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
import { buildAssistantOverviewContext } from './healthAssistantOverview';
import {
  retrieveAssistantMatchedEvents,
  retrieveHealthAssistantEvidence,
  sanitizeHealthAssistantValue,
} from './healthAssistantRetrieval';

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
  if (!options.summaryOnly) return { currentHealthSnapshot: snapshot };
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
  return { currentHealthSnapshot: compactSnapshot };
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

export function executeFamilyHealthLookup(params: {
  members: readonly FamilyMember[];
  profiles: Record<string, HealthProfile>;
  selectedMemberId?: string | null;
  memberQuery?: string;
  topic?: string;
  mode?: 'voice' | 'chat';
}): Record<string, unknown> {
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
