import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';
import { buildCurrentHealthSnapshot } from './healthCurrentSnapshot';

const member: FamilyMember = {
  id: 'member-1',
  name: 'Nguyễn An',
  birthDate: '1970-06-15',
  gender: 'female',
  driveFolderId: 'folder-1',
  profileFileId: 'profile-1',
};

function makeProfile(events: HealthProfile['timeline']): HealthProfile {
  return {
    schemaVersion: 2,
    member,
    medicalHistory: {
      surgeries: [],
      chronicConditions: [
        { condition: 'Tăng huyết áp', status: 'monitored', diagnosedYear: '2020' },
        { condition: 'Viêm dạ dày', status: 'resolved' },
      ],
    },
    timeline: events,
    sources: [],
    summary: { latestDiagnoses: [], latestMetrics: {} },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('buildCurrentHealthSnapshot', () => {
  it('deduplicates diagnoses and medication entries while preferring the latest recorded regimen', () => {
    const snapshot = buildCurrentHealthSnapshot(member, makeProfile([
      {
        id: 'old',
        sourceFileId: 'source-old',
        sourceFileName: 'old.pdf',
        type: 'prescription',
        title: 'Đơn thuốc cũ',
        date: '2025-01-10',
        recordedAt: '2025-01-10T00:00:00.000Z',
        diagnoses: ['Tăng huyết áp'],
        medications: [{ name: 'Amlodipin', dosage: '5mg' }],
        metrics: [],
      },
      {
        id: 'new',
        sourceFileId: 'source-new',
        sourceFileName: 'new.pdf',
        type: 'prescription',
        title: 'Đơn thuốc mới',
        date: '2026-10-10',
        recordedAt: '2026-10-10T00:00:00.000Z',
        diagnoses: ['Tăng huyết áp', 'Rối loạn lipid máu'],
        medications: [
          { name: 'Amlodipin', dosage: '10mg', frequency: '1 viên/ngày', timing: 'buổi sáng' },
          { name: 'amlodipin', dosage: '10mg' },
        ],
        metrics: [],
        nextFollowUp: '2026-12-10',
      },
    ]), new Date('2026-11-01T00:00:00.000Z'));

    expect(snapshot.recentDiagnoses.map((item) => item.name))
      .toEqual(['Tăng huyết áp', 'Rối loạn lipid máu']);
    expect(snapshot.latestRegimen?.date).toBe('2026-10-10');
    expect(snapshot.latestRegimen?.medications).toHaveLength(1);
    expect(snapshot.latestRegimen?.medications[0]).toMatchObject({
      name: 'Amlodipin',
      dosage: '10mg',
      timing: 'buổi sáng',
    });
    expect(snapshot.trackedConditions.map((item) => item.name)).toEqual(['Tăng huyết áp']);
    expect(snapshot.followUp?.nextFollowUp).toBe('2026-12-10');
  });

  it('keeps the member demographics as authoritative and flags conflicting event metadata', () => {
    const snapshot = buildCurrentHealthSnapshot(member, makeProfile([{
      id: 'event-1',
      sourceFileId: 'source-1',
      sourceFileName: 'report.pdf',
      type: 'medical_report',
      title: 'Kết quả khám',
      date: '2026-10-10',
      recordedAt: '2026-10-10T00:00:00.000Z',
      diagnoses: [],
      medications: [],
      metrics: [{
        name: 'Huyết áp',
        value: '160/100',
        unit: 'mmHg',
        status: 'warning_high',
        refRange: '<140/90',
      }],
      patientBirthDate: '1972-01-01',
      patientGender: 'male',
    }]), new Date('2026-11-01T00:00:00.000Z'));

    expect(snapshot.member).toMatchObject({
      birthYear: 1970,
      ageYearsApprox: 56,
      gender: 'nữ',
    });
    expect(snapshot.dataQualityNotes).toHaveLength(2);
    expect(snapshot.notableMetrics).toEqual([expect.objectContaining({
      name: 'Huyết áp',
      value: '160/100',
      date: '2026-10-10',
      referenceRange: '<140/90',
    })]);
  });

  it('falls back to the newest event that actually contains demographic data', () => {
    const memberWithoutDemographics = {
      ...member,
      name: '',
      birthDate: '',
    };
    delete memberWithoutDemographics.gender;
    const snapshot = buildCurrentHealthSnapshot({
      ...memberWithoutDemographics,
    }, makeProfile([
      {
        id: 'recent',
        sourceFileId: 'source-recent',
        sourceFileName: 'recent.pdf',
        type: 'medical_report',
        title: 'Khám gần nhất',
        date: '2026-10-10',
        recordedAt: '2026-10-10T00:00:00.000Z',
        diagnoses: [],
        medications: [],
        metrics: [],
      },
      {
        id: 'older-demographics',
        sourceFileId: 'source-older',
        sourceFileName: 'older.pdf',
        type: 'medical_report',
        title: 'Khám trước',
        date: '2025-05-10',
        recordedAt: '2025-05-10T00:00:00.000Z',
        diagnoses: [],
        medications: [],
        metrics: [],
        patientName: 'Nguyễn An',
        patientBirthDate: '1970-06-15',
        patientGender: 'female',
      },
    ]), new Date('2026-11-01T00:00:00.000Z'));

    expect(snapshot.member).toMatchObject({
      name: 'Nguyễn An',
      birthYear: 1970,
      gender: 'nữ',
    });
  });

  it('bounds the serialized snapshot for large profiles', () => {
    const manyEvents = Array.from({ length: 60 }, (_, index) => ({
      id: `event-${index}`,
      sourceFileId: `source-${index}`,
      sourceFileName: `report-${index}.pdf`,
      type: 'medical_report' as const,
      title: `Khám ${index}`,
      date: `2026-${String((index % 12) + 1).padStart(2, '0')}-10`,
      recordedAt: `2026-${String((index % 12) + 1).padStart(2, '0')}-10T00:00:00.000Z`,
      diagnoses: Array.from({ length: 10 }, (_, item) => `Chẩn đoán dài ${item} ${'x'.repeat(100)}`),
      medications: [],
      metrics: [],
      recommendations: Array.from({ length: 8 }, () => 'Lời dặn '.repeat(30)),
    }));
    const snapshot = buildCurrentHealthSnapshot(member, makeProfile(manyEvents));

    expect(JSON.stringify(snapshot).length).toBeLessThanOrEqual(4_000);
  });

  it('includes aiDeepAnalysis.chronicSurveillance when medicalHistory is absent and keeps historical diagnoses alongside recent multi-diagnosis visits', () => {
    const profile: HealthProfile = {
      schemaVersion: 2,
      member,
      timeline: [
        {
          id: 'recent-gi',
          sourceFileId: 's-gi',
          sourceFileName: 'gi.pdf',
          type: 'prescription',
          title: 'Khám tiêu hóa',
          date: '2026-12-04',
          recordedAt: '2026-12-04T08:00:00.000Z',
          diagnoses: Array.from({ length: 8 }, (_, idx) => `Chẩn đoán tiêu hóa số ${idx + 1}`),
          medications: [],
          metrics: [],
        },
        {
          id: 'breast-followup',
          sourceFileId: 's-breast',
          sourceFileName: 'tai-kham-vu.pdf',
          type: 'medical_report',
          title: 'Tái khám vú',
          date: '2026-09-21',
          recordedAt: '2026-09-21T08:00:00.000Z',
          diagnoses: ['Ung thư vú phải pTisN0M0 đã mổ tái tạo (C50.9)'],
          medications: [],
          metrics: [],
        },
      ],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      aiDeepAnalysis: {
        analyzedAt: '2026-12-05T00:00:00.000Z',
        healthScore: 80,
        overallAssessment: 'Theo dõi đa chuyên khoa.',
        crossCorrelations: [],
        velocityTrends: [],
        chronicSurveillance: [
          {
            conditionName: 'Ung thư vú phải (pTisN0M0) đã mổ tái tạo',
            status: 'monitored',
            comparisonOverTime: 'Siêu âm ổn định.',
            recommendation: 'Tái khám định kỳ 12 tháng.',
          },
        ],
        roadmap: {
          criticalAlerts: [],
          specialistReferrals: [],
          timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
        },
      },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-12-05T00:00:00.000Z',
    };

    const snapshot = buildCurrentHealthSnapshot(member, profile, new Date('2026-12-10T00:00:00.000Z'));
    expect(snapshot.trackedConditions).toEqual([
      { name: 'Ung thư vú phải (pTisN0M0) đã mổ tái tạo', status: 'monitored' },
    ]);
    expect(snapshot.recentDiagnoses.some((d) => d.name.includes('Ung thư vú phải'))).toBe(true);
  });
});
