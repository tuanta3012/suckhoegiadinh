import { describe, expect, it } from 'vitest';
import type { FamilyMember } from '../types';
import { createHealthProfile } from './healthProfile';
import {
  buildComprehensiveAnalysisPrompt,
  buildSummarizePrompt,
  COMPREHENSIVE_ANALYSIS_RESPONSE_SCHEMA,
  createHealthAssistantPrompt,
  normalizeComprehensiveAnalysisPayload,
} from './healthAiPrompts';

const member: FamilyMember = {
  id: 'member-1',
  name: 'Nguyen Van A',
  driveFolderId: 'raw-folder',
  profileFileId: 'profile-file',
};

const validAnalysis = {
  healthScore: 80,
  overallAssessment: 'Đánh giá dựa trên hồ sơ.',
  crossCorrelations: [],
  velocityTrends: [],
  chronicSurveillance: [],
  roadmap: {
    criticalAlerts: [],
    specialistReferrals: [],
    timeBoundPlan: {
      next3Months: [],
      next6Months: [],
      next12Months: [],
    },
  },
};

describe('health AI prompt and response contracts', () => {
  it('rejects incomplete analysis instead of filling missing fields with reassuring defaults', () => {
    expect(() => normalizeComprehensiveAnalysisPayload(
      { healthScore: 80, overallAssessment: 'Đánh giá.' },
      member.name,
    )).toThrow('thiếu hoặc sai trường "crossCorrelations"');

    const normalized = normalizeComprehensiveAnalysisPayload(validAnalysis, member.name);
    expect(normalized.result.healthScore).toBe(80);
    expect(normalized.aiAnalysis.actionRoadmap?.followUpSchedule).toBe('');
  });

  it('builds a new narrative without feeding its previous AI narrative back as source data', () => {
    const profile = createHealthProfile(member);
    profile.summary.narrative = 'Câu tóm tắt cũ không được tái sử dụng.';
    profile.summary.narrativeUpdatedAt = '2026-12-01T10:00:00.000Z';

    const prompt = buildSummarizePrompt(member.name, member, profile);
    expect(prompt).not.toContain('Câu tóm tắt cũ không được tái sử dụng.');
    expect(prompt).toContain('Không dùng hoặc nhắc lại summary AI cũ');
  });

  it('distinguishes urgent alerts from routine pending items in the four-layer prompt', () => {
    const prompt = buildComprehensiveAnalysisPrompt(member.name, member, createHealthProfile(member));
    expect(prompt).toContain('criticalAlerts chỉ nguy cơ cấp thiết có căn cứ');
    expect(prompt).not.toContain('BẮT BUỘC đưa toàn bộ hạng mục');
  });

  it('derives the total score and risk band from the weighted pillars and normalizes new response fields', () => {
    const normalized = normalizeComprehensiveAnalysisPayload({
      ...validAnalysis,
      healthScore: 25,
      riskLevel: 'very_high',
      scoreBreakdown: {
        clinicalData: { score: 34, evidenceLevel: 'sufficient', rationale: 'Ít chỉ số lệch.' },
        diseaseBurden: { score: 29, evidenceLevel: 'limited', rationale: 'Một tình trạng đang theo dõi.' },
        trajectoryAndPrevention: { score: 18, evidenceLevel: 'limited', rationale: 'Thiếu một số mốc.' },
      },
      medicationReview: {
        status: 'tracked_active',
        regimen: ['Losartan 50mg · 1 lần/ngày · bắt đầu theo đơn 01/12'],
        notes: ['Đối chiếu thành phần với đơn gốc.'],
      },
      followUpQuestions: ['Có triệu chứng mới nào không?', 'Đã dùng thuốc theo lịch nào?'],
      roadmap: {
        ...validAnalysis.roadmap,
        shortTermActions: ['Đối chiếu lại đơn thuốc gần nhất.'],
        routineFollowUps: ['Cập nhật số đo tại nhà nếu có.'],
      },
    }, member.name);

    expect(normalized.result.healthScore).toBe(81);
    expect(normalized.result.riskLevel).toBe('low');
    expect(normalized.result.scoreBreakdown?.clinicalData.score).toBe(34);
    expect(normalized.result.medicationReview).toEqual({
      status: 'tracked_active',
      regimen: ['Losartan 50mg · 1 lần/ngày · bắt đầu theo đơn 01/12'],
      notes: ['Đối chiếu thành phần với đơn gốc.'],
    });
    expect(normalized.result.followUpQuestions).toHaveLength(2);
    expect(normalized.result.roadmap.shortTermActions).toEqual(['Đối chiếu lại đơn thuốc gần nhất.']);
    expect(normalized.result.roadmap.routineFollowUps).toEqual(['Cập nhật số đo tại nhà nếu có.']);
  });

  it('keeps new fields optional when reading legacy analysis results', () => {
    const normalized = normalizeComprehensiveAnalysisPayload(validAnalysis, member.name);

    expect(normalized.result.riskLevel).toBe('low');
    expect(normalized.result.scoreBreakdown).toBeUndefined();
    expect(normalized.result.medicationReview).toBeUndefined();
    expect(normalized.result.followUpQuestions).toBeUndefined();
  });

  it.each([
    [39, 'very_high'],
    [40, 'high'],
    [59, 'high'],
    [60, 'moderate'],
    [79, 'moderate'],
    [80, 'low'],
  ] as const)('maps score %i to its documented risk band', (score, expectedRisk) => {
    const normalized = normalizeComprehensiveAnalysisPayload({
      ...validAnalysis,
      healthScore: score,
      riskLevel: 'low',
    }, member.name);

    expect(normalized.result.riskLevel).toBe(expectedRisk);
  });

  it('declares the new scoring and follow-up output contract in the model schema and prompt', () => {
    const prompt = buildComprehensiveAnalysisPrompt(member.name, member, createHealthProfile(member));

    expect(COMPREHENSIVE_ANALYSIS_RESPONSE_SCHEMA.required).toContain('scoreBreakdown');
    expect(COMPREHENSIVE_ANALYSIS_RESPONSE_SCHEMA.required).toContain('medicationReview');
    expect(prompt).toContain('clinicalData tối đa 40 điểm');
    expect(prompt).toContain('trajectoryAndPrevention tối đa 25 điểm');
    expect(prompt).toContain('30–34/40');
    expect(prompt).toContain('32–34/35');
    expect(prompt).toContain('17–21/25');
    expect(prompt).toContain('tối đa 14/35');
    expect(prompt).toContain('gánh nặng cộng dồn');
    expect(prompt).toContain('hướng tới 22–25/25');
    expect(prompt).toContain('không trừ hai lần cho cùng một mục chờ');
    expect(prompt).toContain('min(24, 79 - clinicalData.score - trajectoryAndPrevention.score)');
    expect(prompt).toContain('rationale là 1 gạch ý ngắn');
    expect(prompt).toContain('không kéo tổng điểm xuống dưới 75/100');
    expect(prompt).toContain('hoặc vì tuổi trẻ');
    expect(prompt).toContain('Không thưởng điểm tối đa cho trụ cột chưa đủ bằng chứng');
    expect(prompt).toContain('actualUseConfirmedToday');
    expect(prompt).toContain('Tạo 2–3 câu hỏi ngắn');
  });

  it('assigns each clinical detail and appointment to one concise report section', () => {
    const prompt = buildComprehensiveAnalysisPrompt(member.name, member, createHealthProfile(member));

    expect(prompt).toContain('Mỗi dữ kiện/nhận định chỉ có một mục trình bày chính');
    expect(prompt).toContain('overallAssessment là kết luận tổng quát');
    expect(prompt).toContain('mỗi mốc hẹn chỉ ghi một lần tại đây');
    expect(prompt).toContain('mục không có ngày ghi sau cùng, không tự đặt ngày');
    expect(prompt).toContain('Tối đa 3 câu');
  });

  it('keeps boilerplate healthScore disclaimers out of the visible overall assessment', () => {
    const prompt = buildComprehensiveAnalysisPrompt(member.name, member, createHealthProfile(member));

    expect(prompt).toContain('không nhắc lại điểm hay disclaimer về thang điểm trong overallAssessment');
    expect(prompt).not.toContain('KHÔNG phải thang điểm y khoa được thẩm định');
  });

  it('instructs ignoring trivial borderline deviations, including stable secondary imaging surveillance, and avoiding narrative repetition', () => {
    const prompt = buildComprehensiveAnalysisPrompt(member.name, member, createHealthProfile(member));

    expect(prompt).toContain('không chép lại hoặc diễn giải lại summary.narrative');
    expect(prompt).toContain('sai lệch cận biên nhỏ không ý nghĩa lâm sàng');
    expect(prompt).toContain('tổn thương hình ảnh ổn định cần theo dõi định kỳ');
    expect(prompt).toContain('conditionName chỉ là tên ngắn gọn ≤8 từ');
    expect(prompt).toContain('bỏ qua dao động cận biên <3% hoặc tỷ lệ % bạch cầu lệch nhẹ khi số lượng tuyệt đối (#) bình thường');
  });

  it('omits internal UUIDs and sourceFileIds from recentTimeline in assistant prompt context', () => {
    const profile = createHealthProfile(member);
    profile.timeline = [
      {
        id: 'f25b3622-b83c-4290-85d6-6e07917afb53',
        sourceFileId: 'drive_file_12345',
        sourceFileName: 'don-thuoc.pdf',
        type: 'prescription',
        title: 'Đơn thuốc tiêu hóa',
        date: '2026-12-04',
        facility: 'Bệnh viện Tâm Anh',
        diagnoses: ['Viêm dạ dày'],
        medications: [{ name: 'Esomeprazol', dosage: '40mg' }],
        metrics: [],
        recordedAt: '2026-12-04T08:00:00.000Z',
      },
    ];

    const prompt = createHealthAssistantPrompt(
      'Đơn thuốc gần nhất gồm những gì?',
      member.name,
      profile,
      [],
      { summary: null, citations: [] },
    );

    expect(prompt).not.toContain('f25b3622-b83c-4290-85d6-6e07917afb53');
    expect(prompt).not.toContain('drive_file_12345');
    expect(prompt).toContain('Đơn thuốc tiêu hóa');
    expect(prompt).toContain('Esomeprazol');
  });

  it('passes retrieved OCR evidence and concise source-read limitations into chat context', () => {
    const profile = {
      ...createHealthProfile(member),
      assistantRetrievedEvidence: [{
        memberName: member.name,
        sourceType: 'document',
        sourceTitle: 'ket-qua-mo-benh-hoc.pdf',
        date: '2026-12-02',
        field: 'Nội dung OCR, trang 1',
        excerpt: 'U tuyến ống, nghịch sản độ thấp; không thấy ung thư.',
        completeness: 'complete',
      }],
      assistantMatchedEvents: [{
        date: '2024-01-03',
        title: 'Kết quả mô bệnh học',
        sourceFileName: 'ket-qua-mo-benh-hoc.pdf',
        extractedData: {
          'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
        },
      }],
      assistantDocumentReadNotices: ['ket-qua-khac.pdf: OCR không đọc được.'],
    };

    const prompt = createHealthAssistantPrompt(
      'Kết quả mô bệnh học nói gì?',
      member.name,
      profile,
      [],
      { summary: null, citations: [] },
    );
    const context = JSON.parse(prompt);

    expect(context.healthProfile.assistantRetrievedEvidence[0]).toMatchObject({
      sourceTitle: 'ket-qua-mo-benh-hoc.pdf',
      excerpt: 'U tuyến ống, nghịch sản độ thấp; không thấy ung thư.',
    });
    expect(context.healthProfile.assistantMatchedEvents[0]).toMatchObject({
      title: 'Kết quả mô bệnh học',
      sourceFileName: 'ket-qua-mo-benh-hoc.pdf',
      extractedData: {
        'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
      },
    });
    expect(context.healthProfile.assistantDocumentReadNotices).toEqual([
      'ket-qua-khac.pdf: OCR không đọc được.',
    ]);
    expect(context.healthProfile.documentReadInstruction).toContain('Không suy đoán');
  });
});
