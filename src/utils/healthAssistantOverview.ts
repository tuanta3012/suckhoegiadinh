import type { HealthProfile } from '../types';
import { buildDailyMedicationSchedule } from './medicationReminderService';
import {
  buildHealthMetricChartData,
  buildMenstrualDaysChartData,
  extractOverviewHealthMetricOptions,
  MENSTRUAL_DAYS_KEY,
} from './healthMetricService';
import { calculateCycleMetrics, formatToIsoDate } from './menstrualCycleService';
import { parseFollowUpDate } from './followUpReminders';

function getFollowUpContext(profile: HealthProfile, todayIso: string) {
  const todayTime = Date.parse(`${todayIso}T00:00:00`);
  const eligibleEvents = (profile.timeline || [])
    .filter((event) => typeof event.nextFollowUp === 'string' && event.nextFollowUp.trim())
    .map((event) => {
      const parsedDate = parseFollowUpDate(event.nextFollowUp || '');
      const date = parsedDate ? formatToIsoDate(parsedDate) : undefined;
      return {
        date,
        eventDate: event.date,
        eventTitle: event.title,
        diagnoses: event.diagnoses?.slice(0, 5) || [],
        followUp: event.nextFollowUp?.trim(),
      };
    })
    .filter((item) => {
      if (!item.date) return false;
      return Date.parse(`${item.date}T00:00:00`) >= todayTime - 14 * 24 * 60 * 60 * 1000;
    })
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

  return {
    nextFollowUp: eligibleEvents[0]?.followUp || null,
    appointments: eligibleEvents.slice(0, 8),
  };
}

function getMedicationContext(profile: HealthProfile, todayIso: string) {
  const schedule = buildDailyMedicationSchedule(profile, { todayIso });
  const slotTimes = Object.fromEntries(
    schedule.slots.map((slot) => [slot.id, slot.time]),
  );
  const doses = schedule.slots
    .filter((slot) => slot.doses.length > 0)
    .map((slot) => ({
      slot: slot.label,
      time: slot.time,
      doses: slot.doses.map((dose) => ({
        name: dose.name,
        dosage: dose.dosage,
        amount: dose.dosePerIntake,
        instructions: dose.instructions,
        taken: dose.taken,
        takenAt: dose.takenAt,
        prescription: dose.eventTitle,
        prescriptionDate: dose.eventDate,
      })),
    }));

  return {
    date: schedule.dateIso,
    slotTimes,
    takenDoses: schedule.takenDoses,
    totalDoses: schedule.totalDoses,
    allCompleted: schedule.allCompleted,
    doses,
    currentAndUpcomingPlans: schedule.trackedMedications
      .filter((medication) => medication.isActiveToday || medication.isUpcoming || medication.isPaused)
      .slice(0, 30)
      .map((medication) => ({
        name: medication.name,
        dosage: medication.dosage,
        quantity: medication.quantity,
        duration: medication.durationText,
        instructions: medication.effectiveInstructions,
        dose: medication.effectiveDosePerIntake,
        slots: medication.effectiveSlots,
        slotDoses: medication.slotDoses,
        status: medication.isPaused
          ? 'paused'
          : medication.isUpcoming
            ? 'upcoming'
            : 'active',
        startDate: medication.effectiveStartDate,
        endDate: medication.effectiveEndDate,
        prescription: medication.eventTitle,
        prescriptionDate: medication.eventDate,
        diagnoses: medication.eventDiagnoses || [],
      })),
  };
}

function getCycleContext(profile: HealthProfile, todayIso: string) {
  const cycles = profile.cycles || [];
  if (cycles.length === 0) return null;

  const metrics = calculateCycleMetrics(cycles, profile.cycleSettings, todayIso);
  const defaultCycleLength = profile.cycleSettings?.defaultCycleLength;
  const recordedPeriodEnds = cycles.filter((cycle) => cycle.endDate).length;

  return {
    asOfDate: todayIso,
    recordedCycleCount: cycles.length,
    assessment: metrics.healthAssessmentLabel,
    averageCycleLengthDays: metrics.averageCycleLength,
    averagePeriodLengthDays: metrics.averagePeriodLength,
    averagePeriodLengthBasis: recordedPeriodEnds > 0 ? 'recorded_end_dates' : 'configured_default',
    lastPeriodStart: metrics.lastPeriodStart,
    nextPredictedPeriod: metrics.nextPredictedPeriod,
    currentCycleDay: metrics.currentCycleDay,
    isInPeriodToday: metrics.isInPeriodToday,
    isFertileToday: metrics.isFertileToday,
    isOverdue: metrics.isOverdue,
    regularityStatus: metrics.regularityStatus,
    hasMenorrhagia: metrics.hasMenorrhagia,
    recentIntervalsDays: metrics.recentIntervals.slice(-6),
    predictedCycles: metrics.predictedCycles.slice(0, 3),
    recentRecordedCycles: [...cycles]
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .slice(-24)
      .map((cycle) => ({
        startDate: cycle.startDate,
        endDate: cycle.endDate,
        flowLevel: cycle.flowLevel,
        symptoms: cycle.symptoms?.slice(0, 8) || [],
      })),
    chart: buildMenstrualDaysChartData(cycles, defaultCycleLength),
  };
}

export function buildAssistantMenstrualCycleContext(
  profile: HealthProfile,
  maxCycles = 12,
): Record<string, unknown> | undefined {
  const context = getCycleContext(profile, formatToIsoDate(new Date()));
  if (!context) return undefined;
  const { chart: _chart, ...compactContext } = context;
  return {
    ...compactContext,
    recentRecordedCycles: context.recentRecordedCycles.slice(-Math.max(1, maxCycles)),
  };
}

function getMetricContext(profile: HealthProfile) {
  const timeline = profile.timeline || [];
  const gender = profile.member?.gender === 'male' || profile.member?.gender === 'female' || profile.member?.gender === 'other'
    ? profile.member.gender
    : undefined;
  const options = extractOverviewHealthMetricOptions(timeline, gender, profile.cycles);
  const latestMetrics = profile.summary?.latestMetrics || {};

  return options.slice(0, 20).flatMap((option) => {
    const points = option.key === MENSTRUAL_DAYS_KEY
      ? buildMenstrualDaysChartData(
          profile.cycles || [],
          profile.cycleSettings?.defaultCycleLength,
        )
      : buildHealthMetricChartData(timeline, option.key);
    if (points.length === 0) return [];

    const latest = latestMetrics[option.key];
    return [{
      key: option.key,
      label: option.label,
      points: points.slice(-6),
      ...(latest
        ? {
            latestStatus: latest.status,
            needsAttention: latest.needsAttention,
            refRange: latest.refRange,
            reviewNote: latest.reviewNote,
            interpretationNote: latest.interpretationNote,
          }
        : {}),
    }];
  });
}

function getAnalysisContext(profile: HealthProfile) {
  const analysis = profile.aiDeepAnalysis;
  if (!analysis) return null;

  const invalidatedAt = profile.aiAnalysisInvalidatedAt;
  const invalidatedTime = invalidatedAt ? Date.parse(invalidatedAt) : Number.NaN;
  const analysisTime = Date.parse(analysis.analyzedAt);

  return {
    analyzedAt: analysis.analyzedAt,
    isCurrent: Number.isFinite(analysisTime) &&
      (!Number.isFinite(invalidatedTime) || analysisTime >= invalidatedTime),
    healthScore: analysis.healthScore,
    overallAssessment: analysis.overallAssessment,
    criticalAlerts: analysis.roadmap?.criticalAlerts?.slice(0, 8) || [],
    chronicSurveillance: Array.isArray(analysis.chronicSurveillance)
      ? analysis.chronicSurveillance.slice(0, 8).map((item) => {
          const record = item as unknown as Record<string, unknown>;
          return {
            condition: (record.conditionName || record.condition || '') as string,
            status: (record.status || record.currentStatus) as string | undefined,
            recommendation: (record.recommendation || record.surveillanceGoal) as string | undefined,
          };
        })
      : [],
    velocityTrends: analysis.velocityTrends.slice(0, 8).map((trend) => ({
      parameter: trend.metricName,
      direction: trend.trendDirection,
      summary: trend.velocityDescription,
    })),
  };
}

function getDocumentCatalog(profile: HealthProfile) {
  const seen = new Set<string>();
  const items: Array<{
    fileName: string;
    date?: string;
    status: HealthProfile['sources'][number]['status'];
    ocrIndexed: boolean;
    pageCount?: number;
    linkedEvents?: string[];
  }> = [];

  const sortedSources = [...(profile.sources || [])].sort((a, b) =>
    (b.digitizedAt || b.uploadedAt || '').localeCompare(a.digitizedAt || a.uploadedAt || ''),
  );

  for (const source of sortedSources) {
    if (source.driveFileId && seen.has(source.driveFileId)) continue;
    if (source.driveFileId) seen.add(source.driveFileId);
    const linkedEvents = (profile.timeline || [])
      .filter(
        (event) =>
          event.sourceFileId === source.driveFileId ||
          event.additionalSources?.some((item) => item.driveFileId === source.driveFileId) ||
          source.sourceContributions?.some((contribution) => contribution.mergedIntoEventId === event.id),
      )
      .map((event) => event.title)
      .filter(Boolean)
      .slice(0, 3);
    const dateRaw = source.digitizedAt || source.uploadedAt;
    items.push({
      fileName: (source.fileName || 'Tài liệu y tế').slice(0, 120),
      ...(dateRaw ? { date: dateRaw.slice(0, 10) } : {}),
      status: source.status,
      ocrIndexed: Boolean(source.contentIndexComplete && source.contentIndexPages?.length),
      ...(source.totalPages ? { pageCount: source.totalPages } : {}),
      ...(linkedEvents.length > 0 ? { linkedEvents: linkedEvents.map((title) => title.slice(0, 80)) } : {}),
    });
    if (items.length >= 40) break;
  }

  return {
    totalDocuments: (profile.sources || []).length,
    items,
  };
}

function getTimelineCatalog(profile: HealthProfile) {
  const sorted = [...(profile.timeline || [])].sort((a, b) =>
    (b.documentIssuedDate || b.date || b.recordedAt || '').localeCompare(
      a.documentIssuedDate || a.date || a.recordedAt || '',
    ),
  );

  return {
    totalEvents: sorted.length,
    items: sorted.slice(0, 40).map((event) => ({
      date: (event.documentIssuedDate || event.date || '').slice(0, 20),
      type: event.type,
      title: (event.title || 'Sự kiện y tế').slice(0, 100),
      ...(event.facility ? { facility: event.facility.slice(0, 80) } : {}),
      ...(event.diagnoses?.length
        ? { diagnoses: event.diagnoses.slice(0, 2).map((diagnosis) => diagnosis.slice(0, 80)) }
        : {}),
      ...(event.sourceFileName ? { fileName: event.sourceFileName.slice(0, 100) } : {}),
    })),
  };
}

export function buildAssistantOverviewContext(profile: HealthProfile) {
  const todayIso = formatToIsoDate(new Date());

  return {
    asOfDate: todayIso,
    medicationSchedule: getMedicationContext(profile, todayIso),
    followUps: getFollowUpContext(profile, todayIso),
    menstrualCycle: getCycleContext(profile, todayIso),
    healthMetricCharts: getMetricContext(profile),
    previousAiAssessment: getAnalysisContext(profile),
    documentCatalog: getDocumentCatalog(profile),
    timelineCatalog: getTimelineCatalog(profile),
  };
}
