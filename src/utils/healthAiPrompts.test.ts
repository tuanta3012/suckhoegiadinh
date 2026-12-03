import { describe, expect, it } from 'vitest';
import type { FamilyMember } from '../types';
import { createHealthProfile } from './healthProfile';
import {
  buildComprehensiveAnalysisPrompt,
  buildSummarizePrompt,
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
});
