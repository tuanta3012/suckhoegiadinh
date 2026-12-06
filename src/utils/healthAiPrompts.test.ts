import { describe, expect, it } from 'vitest';
import type { FamilyMember } from '../types';
import { createHealthProfile } from './healthProfile';
import {
  buildComprehensiveAnalysisPrompt,
  buildSummarizePrompt,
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
    expect(prompt).toContain('Chỉ đưa vào "criticalAlerts" khi dữ kiện cho thấy cần xử trí khẩn/cấp thiết');
    expect(prompt).not.toContain('BẮT BUỘC đưa toàn bộ hạng mục');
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
});
