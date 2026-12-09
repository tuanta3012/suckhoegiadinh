import { describe, expect, it } from 'vitest';
import type { HealthEvent, HealthProfile } from '../types';
import { buildDoseKey, buildMedicationKey } from './medicationReminderService';
import { addDaysToIso, formatToIsoDate } from './menstrualCycleService';
import { createHealthProfile, summarizeTimeline } from './healthProfile';
import { createHealthAssistantPrompt } from './healthAiPrompts';
import { buildAssistantOverviewContext } from './healthAssistantOverview';

const member = {
  id: 'member-overview',
  name: 'Nguyen Van A',
  gender: 'female' as const,
  driveFolderId: 'raw-folder',
  profileFileId: 'profile-file',
};

function createOverviewEvent(todayIso: string): HealthEvent {
  return {
    id: 'event-overview',
    sourceFileId: 'source-overview',
    sourceFileName: 'don-thuoc.jpg',
    type: 'prescription',
    title: 'Đơn thuốc khám nội',
    date: todayIso,
    recordedAt: `${todayIso}T08:00:00.000Z`,
    diagnoses: ['Tăng huyết áp'],
    medications: [{
      name: 'Losartan 50mg',
      dosage: '50mg',
      frequency: 'Sáng 1 viên, Tối 1 viên',
      duration: '5 ngày',
      instructions: 'Uống sau ăn',
    }],
    metrics: [{
      name: 'Creatinin',
      standardKey: 'CREATININ',
      value: 1.8,
      unit: 'mg/dL',
      refRange: '0.6-1.2',
      status: 'critical_high',
      needsAttention: true,
    }],
    physicalExam: {
      bp_mmHg: '125/80',
    },
    nextFollowUp: addDaysToIso(todayIso, 10),
  };
}

describe('health assistant overview context', () => {
  it('includes the selected profile medication, follow-up, cycle and chart data in the prompt context', () => {
    const todayIso = formatToIsoDate(new Date());
    const event = createOverviewEvent(todayIso);
    const profile: HealthProfile = createHealthProfile(member);
    profile.timeline = [event];
    profile.summary = summarizeTimeline(profile.timeline, undefined, profile.member);

    const medicationKey = buildMedicationKey(event.id, 'Losartan 50mg');
    profile.medicationLogs = {
      [todayIso]: {
        [buildDoseKey(medicationKey, 'morning')]: {
          taken: true,
          takenAt: `${todayIso}T07:30:00.000Z`,
          updatedAt: `${todayIso}T07:30:00.000Z`,
        },
      },
    };
    profile.cycles = [56, 28, 4].map((daysAgo, index) => {
      const startDate = addDaysToIso(todayIso, -daysAgo);
      return {
        id: `cycle-${index}`,
        startDate,
        endDate: addDaysToIso(startDate, 4),
        flowLevel: 'medium' as const,
        updatedAt: `${startDate}T08:00:00.000Z`,
      };
    });

    const assistantOverview = buildAssistantOverviewContext(profile);
    const morningDose = assistantOverview.medicationSchedule.doses
      .find((slot) => slot.slot === 'Sáng')
      ?.doses[0];
    const creatinineChart = assistantOverview.healthMetricCharts
      .find((chart) => chart.key === 'CREATININ');
    const bloodPressureChart = assistantOverview.healthMetricCharts
      .find((chart) => chart.key === 'VITAL_BP');

    expect(morningDose).toMatchObject({ name: 'Losartan 50mg', taken: true });
    expect(assistantOverview.medicationSchedule.totalDoses).toBe(2);
    expect(assistantOverview.followUps.appointments[0].date).toBe(addDaysToIso(todayIso, 10));
    expect(assistantOverview.menstrualCycle?.recentRecordedCycles).toHaveLength(3);
    expect(creatinineChart?.points.at(-1)).toMatchObject({ date: todayIso, value: 159.12 });
    expect(creatinineChart?.needsAttention).toBe(true);
    expect(bloodPressureChart?.points.at(-1)).toMatchObject({ value: 125 });

    const prompt = JSON.parse(createHealthAssistantPrompt(
      'Lịch uống thuốc hôm nay thế nào?',
      member.name,
      { ...profile, assistantOverview },
      [],
      { summary: null, citations: [] },
    )) as { healthProfile: { assistantOverview?: typeof assistantOverview } };
    expect(prompt.healthProfile.assistantOverview?.medicationSchedule).toEqual(
      assistantOverview.medicationSchedule,
    );
    expect(prompt.healthProfile.assistantOverview?.healthMetricCharts).toEqual(
      assistantOverview.healthMetricCharts,
    );
  });

  it('does not present an invalidated previous AI assessment as current', () => {
    const profile = createHealthProfile(member);
    profile.aiDeepAnalysis = {
      analyzedAt: '2026-01-01T10:00:00.000Z',
      healthScore: 70,
      overallAssessment: 'Đánh giá trước đây.',
      crossCorrelations: [],
      velocityTrends: [],
      chronicSurveillance: [],
      roadmap: {
        criticalAlerts: [],
        specialistReferrals: [],
        timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
      },
    };
    profile.aiAnalysisInvalidatedAt = '2026-02-01T10:00:00.000Z';

    expect(buildAssistantOverviewContext(profile).previousAiAssessment?.isCurrent).toBe(false);
  });

  it('includes compact documentCatalog and timelineCatalog in assistantOverview', () => {
    const todayIso = formatToIsoDate(new Date());
    const event = createOverviewEvent(todayIso);
    const profile = createHealthProfile(member);
    profile.timeline = [event];
    profile.sources = [
      {
        driveFileId: 'source-overview',
        fileName: 'don-thuoc.jpg',
        mimeType: 'image/jpeg',
        uploadedAt: `${todayIso}T08:00:00.000Z`,
        status: 'processed',
        totalPages: 2,
        processedPages: 2,
        contentIndexPages: ['Đơn thuốc Losartan 50mg'],
        contentIndexComplete: true,
      },
    ];

    const overview = buildAssistantOverviewContext(profile);
    expect(overview.documentCatalog).toEqual({
      totalDocuments: 1,
      items: [
        expect.objectContaining({
          fileName: 'don-thuoc.jpg',
          status: 'processed',
          ocrIndexed: true,
          pageCount: 2,
          linkedEvents: ['Đơn thuốc khám nội'],
        }),
      ],
    });
    expect(overview.timelineCatalog).toEqual({
      totalEvents: 1,
      items: [
        expect.objectContaining({
          date: todayIso,
          title: 'Đơn thuốc khám nội',
          diagnoses: ['Tăng huyết áp'],
          fileName: 'don-thuoc.jpg',
        }),
      ],
    });
  });
});
