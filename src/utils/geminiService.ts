import { Capacitor } from '@capacitor/core';
import type {
  AiAnalysisBlock,
  AiDeepAnalysisResult,
  FamilyMember,
  HealthEvent,
  HealthMetric,
  HealthProfile,
  HealthSummaryExtractedEntry,
  ImagingResult,
  JsonValue,
  LabMetadata,
  Medication,
  PatientMetadata,
  VaccinationRecord,
  HospitalizationRecord,
  VitalsSnapshot,
} from '../types';
import { digitizationLogger } from './digitizationLogger';
import { aiTraceStore } from './aiTraceLogger';
import {
  classifyHealthEventType,
  cleanHospitalizationRecord,
} from './healthEventType';
import {
  extractBloodPressureFromLabeledText,
  isAdviceLeakedBloodPressure,
  isAdviceOrGoalText,
  isBloodPressureRangeOrGoalString,
  parseRobustJson,
  sanitizeMetricCrossColumnLeak,
  sleep,
} from './healthRecordService';
import { auditProfileAnomalies, isNarrativeSummaryCurrent, summarizeTimeline } from './healthProfile';
import { sanitizeOcrPatientName } from './ocrSubjectRouting';
import { getFirebaseIdToken } from './googleDriveService';
import { createApiRequestId } from './apiRequestId';
import {
  getPreferredAnalysisModel,
  getPreferredSummaryModel,
  getSharedGeminiKeysForRequest,
} from './geminiSharedResources';
import { buildApiUrl } from './apiConfig';
import { readApiJson } from './apiResponse';
import { cleanErrorMessage, isRequestCancelledError } from './geminiErrorMessages';
import {
  DEFAULT_SUMMARY_MODEL,
  GEMINI_CHAT_MODEL,
  normalizeAnalysisModelId,
  normalizeModelName,
  normalizeSummaryModelId,
  TASK_MODELS,
} from './geminiModels';
import {
  buildComprehensiveAnalysisPrompt,
  buildRefinePrompt,
  buildSummarizePrompt,
  COMPREHENSIVE_ANALYSIS_RESPONSE_SCHEMA,
  createHealthAssistantPrompt,
  HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
  HEALTH_CHAT_TOOL_DECLARATIONS,
  normalizeComprehensiveAnalysisPayload,
  SUMMARIZE_RESPONSE_SCHEMA,
  type AssistantDetailLevel,
  type AssistantFamilyMemberPromptContext,
} from './healthAiPrompts';
import {
  executeGeminiStreamWithPool,
  executeGeminiWithPool,
  GEMINI_TIMEOUTS,
  researchHealthQuestionWithPool,
  type GeminiAttemptTelemetry,
  type GeminiToolCall,
  type GeminiToolResponse,
} from './geminiUnifiedExecutor';
import { getOrCreateSharedGeminiRequestContext } from './geminiRequestContext';
import { runUnifiedHealthDocumentOcr } from './healthDocumentOcrRunner';
import {
  buildAssistantMenstrualCycleContext,
  buildAssistantOverviewContext,
} from './healthAssistantOverview';
import {
  createMedicalSearchQuery,
  isApprovedMedicalCitationUrl,
  isMenstrualHealthQuery,
  normalizeHealthAssistantHistory,
  type HealthAssistantCitation,
  type HealthAssistantHistoryMessage,
} from './healthAssistantContext';
import {
  doesAssistantTextClaimNoData,
  executeFamilyHealthLookup,
} from './healthVoiceAssistant';
import { sanitizeAssistantResponseText } from './assistantMessageFormatting';
import {
  buildCurrentHealthSnapshot,
} from './healthCurrentSnapshot';
import { normalizeVietnamese } from './formatters';
import {
  ensureHealthAssistantSearchIndex,
  retrieveAssistantMatchedEvents,
  retrieveHealthAssistantEvidence,
  sanitizeHealthAssistantValue,
  sanitizeHealthEventForAssistant,
  type HealthAssistantEvidence,
} from './healthAssistantRetrieval';
import {
  isBillingOrTechnicalNoiseKey,
  stripClinicalTextNoise,
} from './timelineDisplayFilter';

export type { AssistantDetailLevel };

export { cleanErrorMessage, isRequestCancelledError as isOcrCancelledError };

export interface ExtractionProgressUpdate {
  stage:
    | 'preparing'
    | 'reading_document'
    | 'waiting_for_model'
    | 'retrying_model'
    | 'extracting_content'
    | 'matching_patient'
    | 'completed';
  progressPercent: number;
  message: string;
  modelUsed?: string;
  partialEvent?: Partial<HealthEvent>;
  rawChunk?: string;
  totalPages?: number;
  processedPages?: number;
}

class BackendGatewayError extends Error {
  readonly status: number;
  readonly isMissingGatewayRoute: boolean;
  constructor(
    message: string,
    status: number,
    options?: ErrorOptions & { isMissingGatewayRoute?: boolean },
  ) {
    super(message, options);
    this.name = 'BackendGatewayError';
    this.status = status;
    this.isMissingGatewayRoute = Boolean(options?.isMissingGatewayRoute);
  }
}

function getRawErrorDetails(error: unknown): { errorName: string; errorMessage: string } {
  if (!error) return { errorName: 'UnknownError', errorMessage: 'Unknown error' };
  if (error instanceof Error) {
    return { errorName: error.name || 'Error', errorMessage: error.message || String(error) };
  }
  return { errorName: typeof error, errorMessage: String(error) };
}

function isUnreachableBackendError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof Error && /failed to fetch|networkerror|load failed|network request failed/i.test(error.message))
  );
}

function isBackendUnavailableError(error: unknown): boolean {
  return (
    isUnreachableBackendError(error) ||
    (error instanceof BackendGatewayError && (
      error.status === 404 ||
      error.status === 502 ||
      error.status === 503 ||
      error.status === 504 ||
      error.isMissingGatewayRoute
    )) ||
    (error instanceof Error && /chưa cấu hình máy chủ AI/i.test(error.message))
  );
}

function cleanExtractedDataForDeepDive(raw: HealthEvent['extractedData']): HealthEvent['extractedData'] {
  if (!raw || !isRecord(raw)) return undefined;
  const cleanedEntries: Array<[string, JsonValue]> = [];
  for (const [key, val] of Object.entries(raw)) {
    if (isBillingOrTechnicalNoiseKey(key)) continue;
    if (typeof val === 'string') {
      const cleaned = stripClinicalTextNoise(val, 600);
      if (cleaned) cleanedEntries.push([key, cleaned]);
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      cleanedEntries.push([key, val]);
    } else if (Array.isArray(val)) {
      const items = val
        .map((item) => (typeof item === 'string' ? stripClinicalTextNoise(item, 240) : item))
        .filter((item) => item !== '' && item !== null && item !== undefined);
      if (items.length > 0) cleanedEntries.push([key, items.slice(0, 12) as JsonValue]);
    } else if (isRecord(val)) {
      const nestedEntries = Object.entries(val).filter(([nestedKey]) => !isBillingOrTechnicalNoiseKey(nestedKey));
      if (nestedEntries.length > 0) {
        cleanedEntries.push([key, Object.fromEntries(nestedEntries.slice(0, 12)) as JsonValue]);
      }
    }
  }
  return cleanedEntries.length > 0 ? Object.fromEntries(cleanedEntries) : undefined;
}

function cleanSummaryLatestExtractedData(
  raw?: Record<string, HealthSummaryExtractedEntry>,
): Record<string, HealthSummaryExtractedEntry> | undefined {
  if (!raw || !isRecord(raw)) return undefined;
  const cleanedEntries: Array<[string, HealthSummaryExtractedEntry]> = [];
  for (const [key, entry] of Object.entries(raw)) {
    if (isBillingOrTechnicalNoiseKey(key) || !entry || typeof entry !== 'object') continue;
    const cleanedVal =
      typeof entry.value === 'string'
        ? stripClinicalTextNoise(entry.value, 600)
        : entry.value;
    if (cleanedVal === '' || cleanedVal === null || cleanedVal === undefined) continue;
    cleanedEntries.push([
      key,
      {
        ...entry,
        value: cleanedVal,
      },
    ]);
  }
  return cleanedEntries.length > 0 ? Object.fromEntries(cleanedEntries) : undefined;
}

function compactProfileForDeepDive(profile: HealthProfile): HealthProfile {
  const timeline = Array.isArray(profile?.timeline)
    ? [...profile.timeline]
        .sort((a, b) => new Date(a.date || a.recordedAt).getTime() - new Date(b.date || b.recordedAt).getTime())
        .map((evt) => {
          const cleanedNotes = evt.notes ? stripClinicalTextNoise(evt.notes, 900) : undefined;
          const cleanedAdvice = evt.advice ? stripClinicalTextNoise(evt.advice, 900) : undefined;
          const cleanedRecs = Array.isArray(evt.recommendations)
            ? evt.recommendations
                .map((rec) => stripClinicalTextNoise(rec, 300))
                .filter(Boolean)
            : undefined;
          const cleanedExtractedData = cleanExtractedDataForDeepDive(evt.extractedData);
          return {
            ...evt,
            additionalSources: undefined,
            ...(cleanedNotes !== undefined ? { notes: cleanedNotes || undefined } : {}),
            ...(cleanedAdvice !== undefined ? { advice: cleanedAdvice || undefined } : {}),
            ...(cleanedRecs !== undefined ? { recommendations: cleanedRecs } : {}),
            ...(evt.extractedData !== undefined ? { extractedData: cleanedExtractedData } : {}),
            imagingResults: Array.isArray(evt.imagingResults)
              ? evt.imagingResults.map((img) => ({
                  modality: img.modality,
                  findings: stripClinicalTextNoise(String(img.findings || ''), 900) || String(img.findings || ''),
                  conclusion: img.conclusion
                    ? (stripClinicalTextNoise(String(img.conclusion), 450) || img.conclusion)
                    : img.conclusion,
                }))
              : undefined,
          };
        })
    : [];
  const auditedTimeline =
    timeline.length > 0 ? auditProfileAnomalies(timeline, profile?.member) : [];
  const computedSummary =
    auditedTimeline.length > 0
      ? summarizeTimeline(auditedTimeline, profile?.summary?.narrative, profile?.member)
      : undefined;
  const rawLatestExtracted = computedSummary?.latestExtractedData ?? profile?.summary?.latestExtractedData;
  const cleanedLatestExtracted = cleanSummaryLatestExtractedData(rawLatestExtracted);
  return {
    schemaVersion: profile?.schemaVersion || 2,
    member: profile?.member,
    medicalHistory: profile?.medicalHistory,
    cycles: profile?.cycles,
    timeline: auditedTimeline,
    sources: [],
    summary: {
      latestEventDate: computedSummary?.latestEventDate ?? profile?.summary?.latestEventDate,
      latestDiagnoses: Array.isArray(computedSummary?.latestDiagnoses ?? profile?.summary?.latestDiagnoses)
        ? (computedSummary?.latestDiagnoses ?? profile?.summary?.latestDiagnoses ?? []).slice(-15)
        : [],
      latestMetrics: computedSummary?.latestMetrics ?? profile?.summary?.latestMetrics ?? {},
      ...(cleanedLatestExtracted ? { latestExtractedData: cleanedLatestExtracted } : {}),
      ...(computedSummary?.bloodType || profile?.summary?.bloodType
        ? { bloodType: computedSummary?.bloodType ?? profile?.summary?.bloodType }
        : {}),
      ...(computedSummary?.clinicalPendingItems?.length
        ? { clinicalPendingItems: computedSummary.clinicalPendingItems }
        : profile?.summary?.clinicalPendingItems?.length
          ? { clinicalPendingItems: profile.summary.clinicalPendingItems }
          : {}),
      ...(profile?.summary?.narrative ? { narrative: profile.summary.narrative } : {}),
      ...(profile?.summary?.narrativeUpdatedAt
        ? { narrativeUpdatedAt: profile.summary.narrativeUpdatedAt }
        : {}),
      nextFollowUp: computedSummary?.nextFollowUp ?? profile?.summary?.nextFollowUp,
    },
    createdAt: profile?.createdAt || '',
    updatedAt: profile?.updatedAt || '',
  };
}

export interface AssistantFamilyMemberContext {
  member: FamilyMember;
  profile: HealthProfile;
}

function normalizeAssistantFamilyContextsInput(raw: unknown): AssistantFamilyMemberContext[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((item): AssistantFamilyMemberContext[] => {
      if (!isRecord(item) || !isRecord(item.member) || typeof item.member.name !== 'string') return [];
      return [{
        member: item.member as unknown as FamilyMember,
        profile: (isRecord(item.profile) ? item.profile : { timeline: [], sources: [], summary: { latestDiagnoses: [], latestMetrics: {} } }) as unknown as HealthProfile,
      }];
    })
    .slice(0, 5);
}

function toPromptFamilyContexts(
  contexts: Array<{ member: FamilyMember; profile: unknown }>,
): AssistantFamilyMemberPromptContext[] {
  return contexts.map((ctx) => ({
    memberName: ctx.member?.name || 'Thành viên',
    role: typeof ctx.member?.role === 'string' ? ctx.member.role : undefined,
    birthDate: typeof ctx.member?.birthDate === 'string' ? ctx.member.birthDate : undefined,
    gender: typeof ctx.member?.gender === 'string' ? ctx.member.gender : undefined,
    profile: ctx.profile,
  }));
}

type AssistantPromptProfile = Omit<HealthProfile, 'timeline' | 'member'> & {
  member: Pick<FamilyMember, 'name'> & Partial<Pick<FamilyMember, 'birthDate' | 'gender' | 'role'>>;
  timeline: Array<Record<string, unknown>>;
  currentHealthSnapshot: ReturnType<typeof buildCurrentHealthSnapshot>;
  menstrualCycleContext?: ReturnType<typeof buildAssistantMenstrualCycleContext>;
  assistantOverview: ReturnType<typeof buildAssistantOverviewContext>;
  assistantRetrievedEvidence: ReturnType<typeof retrieveHealthAssistantEvidence>;
  assistantMatchedEvents: Array<Record<string, unknown>>;
  assistantDocumentReadNotices: string[];
  detailedHealthLookup?: Record<string, unknown>;
};

import { type ChatAttachment } from './healthAssistantChatHistory';

export type HealthAssistantLookupHandler = (args: {
  memberQuery?: string;
  topic?: string;
}) => Promise<Record<string, unknown>>;

export interface HealthAssistantCallOptions {
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  onLookupFamilyDetails?: HealthAssistantLookupHandler;
  availableFamilyMembers?: Array<{ memberName: string; role?: string }>;
  attachments?: ChatAttachment[];
}

const MAX_ASSISTANT_PROFILE_CHARACTERS = 28_000;

function createFallbackChatLookupHandler(
  member: FamilyMember,
  profile: HealthProfile,
  familyContexts: AssistantFamilyMemberContext[],
): HealthAssistantLookupHandler {
  const memberList = [member, ...familyContexts.map((ctx) => ctx.member)];
  const profileMap: Record<string, HealthProfile> = {
    [member.id]: profile,
    ...Object.fromEntries(familyContexts.map((ctx) => [ctx.member.id, ctx.profile])),
  };
  return (args) =>
    executeFamilyHealthLookup({
      members: memberList,
      profiles: profileMap,
      selectedMemberId: member.id,
      memberQuery: args.memberQuery,
      topic: args.topic,
      mode: 'chat',
    });
}

function isSubstantiveAssistantEvidence(item: HealthAssistantEvidence): boolean {
  if (item.sourceType === 'profile') {
    return !item.field?.startsWith('member.');
  }
  return Boolean(item.completeness) || Boolean(item.field?.startsWith('Nội dung OCR'));
}

function isBroadComprehensiveQuery(question: string): boolean {
  const normalized = normalizeVietnamese(question);
  if (!normalized) return false;
  return /\b(?:toan bo|tat ca|tong hop|liet ke|so sanh|tu truoc den nay|qua cac nam|nhieu nam)\b/.test(normalized);
}

function hasSufficientMatchedDataForQuestion(
  question: string,
  compactedProfile: AssistantPromptProfile,
  compactedFamilyContexts: Array<{ profile: AssistantPromptProfile }>,
): boolean {
  const primarySubstantiveEvidence = compactedProfile.assistantRetrievedEvidence.filter(
    isSubstantiveAssistantEvidence,
  );
  const overviewRecord = (compactedProfile as { assistantOverview?: { timelineCatalog?: { totalEvents?: number } } })
    .assistantOverview;
  const totalTimelineEvents = overviewRecord?.timelineCatalog?.totalEvents ?? compactedProfile.timeline.length;

  if (
    isBroadComprehensiveQuery(question) &&
    totalTimelineEvents > compactedProfile.assistantMatchedEvents.length
  ) {
    return false;
  }

  const hasMatchedPrimary =
    compactedProfile.assistantMatchedEvents.length > 0 ||
    primarySubstantiveEvidence.length > 0;
  const hasMatchedFamily = compactedFamilyContexts.some(
    (ctx) =>
      ctx.profile.assistantMatchedEvents.length > 0 ||
      ctx.profile.assistantRetrievedEvidence.some(isSubstantiveAssistantEvidence),
  );
  const hasMenstrualMatch =
    isMenstrualHealthQuery(question) &&
    (Boolean(compactedProfile.menstrualCycleContext) ||
      compactedFamilyContexts.some((ctx) => Boolean(ctx.profile.menstrualCycleContext)));
  return hasMatchedPrimary || hasMatchedFamily || hasMenstrualMatch;
}

function shrinkPromptEventList(events: Array<Record<string, unknown>>, maxItemChars: number): boolean {
  let changed = false;
  for (let index = 0; index < events.length; index++) {
    const item = events[index];
    if (JSON.stringify(item).length <= maxItemChars) continue;
    const copy = { ...item };
    for (const dropKey of ['extractedData', 'advice', 'recommendations', 'hospitalization', 'imagingResults', 'physicalExam', 'vitals'] as const) {
      if (dropKey in copy) {
        delete copy[dropKey];
        changed = true;
        if (JSON.stringify(copy).length <= maxItemChars) break;
      }
    }
    if (Array.isArray(copy.medications) && copy.medications.length > 2) {
      copy.medications = copy.medications.slice(0, 2);
      changed = true;
    }
    if (Array.isArray(copy.metrics) && copy.metrics.length > 3) {
      copy.metrics = copy.metrics.slice(0, 3);
      changed = true;
    }
    events[index] = copy;
  }
  return changed;
}

function attachDetailedLookupWithinBudget(
  promptProfile: AssistantPromptProfile,
  lookupResult: Record<string, unknown>,
): void {
  const clone: Record<string, unknown> = {
    ...lookupResult,
    ...(Array.isArray(lookupResult.events)
      ? { events: lookupResult.events.map((item) => ({ ...(item as Record<string, unknown>) })) }
      : {}),
    ...(Array.isArray(lookupResult.evidence) ? { evidence: [...lookupResult.evidence] } : {}),
    ...(Array.isArray(lookupResult.recentEventsFallback)
      ? { recentEventsFallback: [...lookupResult.recentEventsFallback] }
      : {}),
    ...(Array.isArray(lookupResult.recentOcrHighlights)
      ? { recentOcrHighlights: [...lookupResult.recentOcrHighlights] }
      : {}),
    ...(Array.isArray(lookupResult.documentCatalog)
      ? { documentCatalog: [...lookupResult.documentCatalog] }
      : {}),
    ...(Array.isArray(lookupResult.timelineCatalog)
      ? { timelineCatalog: [...lookupResult.timelineCatalog] }
      : {}),
    ...(Array.isArray(lookupResult.otherFamilyMatches)
      ? { otherFamilyMatches: [...lookupResult.otherFamilyMatches] }
      : {}),
  };
  promptProfile.detailedHealthLookup = clone;

  const hasLookupMatches =
    (Array.isArray(clone.events) && clone.events.length > 0) ||
    (Array.isArray(clone.evidence) && clone.evidence.length > 0) ||
    (Array.isArray(clone.otherFamilyMatches) && clone.otherFamilyMatches.length > 0);

  while (JSON.stringify(promptProfile).length > MAX_ASSISTANT_PROFILE_CHARACTERS) {
    if ('assistantOverview' in clone) {
      delete clone.assistantOverview;
    } else if ('currentHealthSnapshot' in clone) {
      delete clone.currentHealthSnapshot;
    } else if (Array.isArray(clone.recentOcrHighlights) && clone.recentOcrHighlights.length > 0) {
      clone.recentOcrHighlights.pop();
    } else if (Array.isArray(clone.documentCatalog) && clone.documentCatalog.length > (hasLookupMatches ? 0 : 5)) {
      clone.documentCatalog.pop();
    } else if (Array.isArray(clone.timelineCatalog) && clone.timelineCatalog.length > (hasLookupMatches ? 0 : 5)) {
      clone.timelineCatalog.pop();
    } else if (Array.isArray(clone.recentEventsFallback) && clone.recentEventsFallback.length > (hasLookupMatches ? 0 : 1)) {
      clone.recentEventsFallback.pop();
    } else if (promptProfile.summary.latestExtractedData) {
      delete promptProfile.summary.latestExtractedData;
    } else if ('assistantOverview' in promptProfile && (promptProfile as { assistantOverview?: unknown }).assistantOverview) {
      delete (promptProfile as Partial<AssistantPromptProfile>).assistantOverview;
    } else if (promptProfile.cycles) {
      delete promptProfile.cycles;
    } else if (promptProfile.summary.latestMetrics && Object.keys(promptProfile.summary.latestMetrics).length > 0) {
      promptProfile.summary.latestMetrics = {};
    } else if (promptProfile.timeline.length > 1) {
      promptProfile.timeline.shift();
    } else if (
      hasLookupMatches &&
      Array.isArray(promptProfile.assistantMatchedEvents) &&
      promptProfile.assistantMatchedEvents.length > 0
    ) {
      promptProfile.assistantMatchedEvents.pop();
    } else if (
      hasLookupMatches &&
      Array.isArray(promptProfile.assistantRetrievedEvidence) &&
      promptProfile.assistantRetrievedEvidence.length > 0
    ) {
      promptProfile.assistantRetrievedEvidence.pop();
    } else if (promptProfile.timeline.length > 0) {
      promptProfile.timeline.shift();
    } else if ('medicalHistory' in clone) {
      delete clone.medicalHistory;
    } else if (Array.isArray(clone.evidence) && clone.evidence.length > 2) {
      clone.evidence.pop();
    } else if (Array.isArray(clone.events) && clone.events.length > 2) {
      clone.events.pop();
    } else if (Array.isArray(clone.events) && shrinkPromptEventList(clone.events as Array<Record<string, unknown>>, 1_200)) {
      continue;
    } else if (Array.isArray(clone.documentCatalog) && clone.documentCatalog.length > 0) {
      delete clone.documentCatalog;
    } else if (Array.isArray(clone.timelineCatalog) && clone.timelineCatalog.length > 0) {
      delete clone.timelineCatalog;
    } else if (Array.isArray(clone.recentEventsFallback) && clone.recentEventsFallback.length > 0) {
      delete clone.recentEventsFallback;
    } else if (Array.isArray(clone.evidence) && clone.evidence.length > 1) {
      clone.evidence.pop();
    } else if (Array.isArray(clone.events) && clone.events.length > 1) {
      clone.events.pop();
    } else if (promptProfile.currentHealthSnapshot.notableMetrics.length > 0) {
      promptProfile.currentHealthSnapshot.notableMetrics = [];
    } else if (promptProfile.currentHealthSnapshot.latestRegimen) {
      delete promptProfile.currentHealthSnapshot.latestRegimen;
    } else if (Array.isArray(clone.evidence) && clone.evidence.length > 0 && Array.isArray(clone.events) && clone.events.length > 0) {
      clone.evidence.pop();
    } else {
      break;
    }
  }
}

function compactProfileForAssistant(
  profile: HealthProfile,
  question: string,
  documentReadNotices: string[] = [],
): AssistantPromptProfile {
  const sortedTimeline = Array.isArray(profile?.timeline)
    ? [...profile.timeline].sort(
        (a, b) => new Date(a.date || a.recordedAt).getTime() - new Date(b.date || b.recordedAt).getTime(),
      )
    : [];
  const recentTimeline = sortedTimeline.slice(-5).map((event) =>
    sanitizeHealthEventForAssistant(event, { includeSourceIds: false, maxCharacters: 1_800 }),
  );
  const computedSummary =
    sortedTimeline.length > 0
      ? summarizeTimeline(sortedTimeline, profile?.summary?.narrative, profile?.member)
      : undefined;
  const menstrualCycleContext = buildAssistantMenstrualCycleContext(profile);
  const latestMetrics = computedSummary?.latestMetrics ?? profile?.summary?.latestMetrics ?? {};
  const promptProfile: AssistantPromptProfile = {
    schemaVersion: profile?.schemaVersion || 2,
    member: {
      name: profile.member.name.slice(0, 120),
      ...(profile.member.birthDate ? { birthDate: profile.member.birthDate.slice(0, 32) } : {}),
      ...(profile.member.gender ? { gender: profile.member.gender } : {}),
      ...(profile.member.role ? { role: profile.member.role.slice(0, 40) } : {}),
    },
    currentHealthSnapshot: buildCurrentHealthSnapshot(profile.member, profile),
    ...(menstrualCycleContext ? { menstrualCycleContext } : {}),
    ...(profile?.medicalHistory
      ? { medicalHistory: sanitizeHealthAssistantValue(profile.medicalHistory) as HealthProfile['medicalHistory'] }
      : {}),
    timeline: recentTimeline,
    sources: [],
    summary: {
      latestEventDate: (computedSummary?.latestEventDate ?? profile?.summary?.latestEventDate)?.slice(0, 40),
      latestDiagnoses: Array.isArray(computedSummary?.latestDiagnoses ?? profile?.summary?.latestDiagnoses)
        ? (computedSummary?.latestDiagnoses ?? profile?.summary?.latestDiagnoses ?? [])
            .slice(-8)
            .map((diagnosis) => diagnosis.slice(0, 180))
        : [],
      latestMetrics: Object.fromEntries(
        Object.entries(latestMetrics).slice(0, 12).map(([key, metric]) => [
          key,
          sanitizeHealthAssistantValue(metric),
        ]),
      ) as HealthProfile['summary']['latestMetrics'],
      ...(computedSummary?.latestExtractedData || profile?.summary?.latestExtractedData
        ? {
            latestExtractedData: sanitizeHealthAssistantValue(
              computedSummary?.latestExtractedData ?? profile?.summary?.latestExtractedData,
            ) as HealthProfile['summary']['latestExtractedData'],
          }
        : {}),
      ...(computedSummary?.bloodType || profile?.summary?.bloodType
        ? { bloodType: (computedSummary?.bloodType ?? profile?.summary?.bloodType)?.slice(0, 40) }
        : {}),
      ...(computedSummary?.clinicalPendingItems?.length
        ? {
            clinicalPendingItems: computedSummary.clinicalPendingItems
              .slice(-8)
              .map((item) => item.slice(0, 240)),
          }
        : profile?.summary?.clinicalPendingItems?.length
          ? {
              clinicalPendingItems: profile.summary.clinicalPendingItems
                .slice(-8)
                .map((item) => item.slice(0, 240)),
            }
          : {}),
      ...(profile?.summary?.menstrualCycleSummary
        ? {
            menstrualCycleSummary: sanitizeHealthAssistantValue(
              profile.summary.menstrualCycleSummary,
            ) as HealthProfile['summary']['menstrualCycleSummary'],
          }
        : {}),
      nextFollowUp: (computedSummary?.nextFollowUp ?? profile?.summary?.nextFollowUp)?.slice(0, 40),
    },
    ...(profile?.cycles && profile.cycles.length > 0
      ? { cycles: sanitizeHealthAssistantValue(profile.cycles.slice(-4)) as HealthProfile['cycles'] }
      : {}),
    assistantOverview: sanitizeHealthAssistantValue(
      buildAssistantOverviewContext(profile),
    ) as ReturnType<typeof buildAssistantOverviewContext>,
    assistantMatchedEvents: retrieveAssistantMatchedEvents(
      question,
      [{ member: profile.member, profile }],
      'chat',
    ),
    assistantRetrievedEvidence: retrieveHealthAssistantEvidence(
      question,
      [{ member: profile.member, profile }],
      8,
      500,
    ),
    assistantDocumentReadNotices: documentReadNotices.slice(0, 8).map((notice) => notice.slice(0, 320)),
    createdAt: profile?.createdAt?.slice(0, 40) || '',
    updatedAt: profile?.updatedAt?.slice(0, 40) || '',
  };

  while (JSON.stringify(promptProfile).length > MAX_ASSISTANT_PROFILE_CHARACTERS) {
    if (promptProfile.assistantRetrievedEvidence.length > 4) {
      promptProfile.assistantRetrievedEvidence.pop();
    } else if (promptProfile.summary.latestExtractedData) {
      delete promptProfile.summary.latestExtractedData;
    } else if (promptProfile.timeline.length > 2) {
      promptProfile.timeline.shift();
    } else if (promptProfile.cycles) {
      delete promptProfile.cycles;
    } else {
      const overviewRecord = (promptProfile as { assistantOverview?: Record<string, unknown> }).assistantOverview;
      const metricCharts = overviewRecord?.healthMetricCharts as unknown[] | undefined;
      const timelineCatalog = overviewRecord?.timelineCatalog as { items?: unknown[] } | undefined;
      const documentCatalog = overviewRecord?.documentCatalog as { items?: unknown[] } | undefined;
      if (Array.isArray(metricCharts) && metricCharts.length > 5) {
        metricCharts.length = 5;
        continue;
      }
      if (Array.isArray(timelineCatalog?.items) && timelineCatalog.items.length > 10) {
        timelineCatalog.items.length = Math.max(10, Math.floor(timelineCatalog.items.length / 2));
        continue;
      }
      if (Array.isArray(documentCatalog?.items) && documentCatalog.items.length > 10) {
        documentCatalog.items.length = Math.max(10, Math.floor(documentCatalog.items.length / 2));
        continue;
      }
      if (promptProfile.assistantMatchedEvents.length > 3) {
        promptProfile.assistantMatchedEvents.pop();
        continue;
      }
      if (promptProfile.medicalHistory) {
        delete promptProfile.medicalHistory;
        continue;
      }
      if (promptProfile.timeline.length > 1) {
        promptProfile.timeline.shift();
        continue;
      }
      if (overviewRecord) {
        delete (promptProfile as Partial<AssistantPromptProfile>).assistantOverview;
        continue;
      }
      if (promptProfile.summary.latestMetrics && Object.keys(promptProfile.summary.latestMetrics).length > 0) {
        promptProfile.summary.latestMetrics = {};
      } else if (shrinkPromptEventList(promptProfile.assistantMatchedEvents, 1_350)) {
        continue;
      } else if (promptProfile.assistantMatchedEvents.length > 2) {
        promptProfile.assistantMatchedEvents.pop();
      } else if (promptProfile.assistantRetrievedEvidence.length > 2) {
        promptProfile.assistantRetrievedEvidence.pop();
      } else if (promptProfile.assistantDocumentReadNotices.length > 0) {
        promptProfile.assistantDocumentReadNotices.pop();
      } else if (promptProfile.timeline.length > 0) {
        promptProfile.timeline.shift();
      } else if (promptProfile.assistantMatchedEvents.length > 1) {
        promptProfile.assistantMatchedEvents.pop();
      } else {
        break;
      }
    }
  }
  return promptProfile;
}

function isNativeApkRuntime(): boolean {
  return (
    Capacitor.isNativePlatform() ||
    import.meta.env.VITE_APP_MODE === 'apk' ||
    import.meta.env.VITE_APP_MODE === 'play'
  );
}

function canFallbackOnMissingGatewayRoute(): boolean {
  return isNativeApkRuntime();
}

function isHtmlGatewayResponse(response: Response): boolean {
  return response.headers.get('content-type')?.toLowerCase().includes('text/html') ?? false;
}

const GATEWAY_CONNECT_TIMEOUT_MS = 3_500;
const GATEWAY_UNAVAILABLE_COOLDOWN_MS = 3 * 60_000;
const gatewayUnavailableUntilByOrigin = new Map<string, number>();

function getGatewayOriginKey(url: string): string {
  try {
    return new URL(url, 'http://localhost').origin;
  } catch {
    return url;
  }
}

function isGatewayCircuitOpen(url: string): boolean {
  if (!isNativeApkRuntime()) return false;
  const origin = getGatewayOriginKey(url);
  const until = gatewayUnavailableUntilByOrigin.get(origin) ?? 0;
  if (until <= Date.now()) {
    if (until > 0) gatewayUnavailableUntilByOrigin.delete(origin);
    return false;
  }
  return true;
}

function markGatewayUnavailable(url: string): void {
  if (!isNativeApkRuntime()) return;
  gatewayUnavailableUntilByOrigin.set(
    getGatewayOriginKey(url),
    Date.now() + GATEWAY_UNAVAILABLE_COOLDOWN_MS,
  );
}

export function resetGeminiGatewayCircuitBreaker(): void {
  gatewayUnavailableUntilByOrigin.clear();
}

function shouldFallbackToDirectGemini(error: unknown): boolean {
  return isNativeApkRuntime() && isBackendUnavailableError(error);
}

async function runDirectGeminiFallback<T>(
  endpoint: string,
  body: Record<string, unknown>,
  clientGeminiKeys: string[],
  requestId: string,
  options: { signal?: AbortSignal; onProgress?: (message: string) => void } = {},
): Promise<T> {
  if (clientGeminiKeys.length === 0) {
    throw new Error('Không kết nối được máy chủ AI và chưa có API key trong Tài nguyên AI để chạy trực tiếp trên thiết bị.');
  }
  const requestContext = getOrCreateSharedGeminiRequestContext(clientGeminiKeys);
  digitizationLogger.log('info', 'api_direct_selected', 'Chạy tác vụ qua Gemini SDK trực tiếp trên thiết bị.', {
    requestId,
    endpoint,
    keyCount: clientGeminiKeys.length,
  });

  let result: unknown;
  if (endpoint === 'refine-and-organize') {
    const member = body.member as FamilyMember;
    const events = Array.isArray(body.events) ? body.events as HealthEvent[] : [];
    const { text, modelUsed } = await executeGeminiWithPool({
      task: 'refinement',
      contents: [{ text: buildRefinePrompt(member?.name || 'Thành viên', events) }],
      responseMimeType: 'application/json',
      requestContext,
      requestId,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    const parsed = parseRobustJson(text);
    result = {
      success: true,
      organizedTimeline: Array.isArray(parsed.organizedEvents) ? parsed.organizedEvents : events,
      refinementNotes: Array.isArray(parsed.refinementNotes)
        ? parsed.refinementNotes
        : ['Đã chuẩn hóa dữ liệu.'],
      modelUsed,
    };
  } else if (endpoint === 'summarize') {
    const member = body.member as FamilyMember;
    const profile = body.profile as HealthProfile;
    const summaryDefault = normalizeSummaryModelId(getPreferredSummaryModel?.()) || DEFAULT_SUMMARY_MODEL;
    const summaryModel =
      typeof body.model === 'string' && body.model.trim()
        ? normalizeSummaryModelId(body.model) || normalizeModelName(body.model, summaryDefault)
        : summaryDefault;
    const promptText = buildSummarizePrompt(member.name, member, profile);
    const directOptions = options as {
      onAttempt?: (attempt: GeminiAttemptTelemetry) => void;
      onInputDetails?: (details: { promptCharacterCount?: number }) => void;
    };
    directOptions.onInputDetails?.({ promptCharacterCount: promptText.length });
    const { text, modelUsed } = await executeGeminiWithPool({
      task: 'summary',
      contents: [{ text: promptText }],
      responseMimeType: 'application/json',
      responseSchema: SUMMARIZE_RESPONSE_SCHEMA,
      preferredModel: summaryModel,
      fallbackModels: [],
      maxPoolPasses: 2,
      requestContext,
      requestId,
      signal: options.signal,
      onProgress: options.onProgress,
      onAttempt: directOptions.onAttempt,
    });
    const parsed = parseRobustJson(text);
    result = {
      success: true,
      summary: parsed.summary || text,
      modelUsed,
      promptCharacterCount: promptText.length,
    };
  } else if (endpoint === 'analyze-comprehensive') {
    const member = body.member as FamilyMember;
    const profile = body.profile as HealthProfile;
    const model =
      normalizeAnalysisModelId(body.model) ||
      normalizeAnalysisModelId(getPreferredAnalysisModel?.()) ||
      TASK_MODELS.analysis[0];
    const promptText = buildComprehensiveAnalysisPrompt(member.name, member, profile);
    const directOptions = options as {
      onAttempt?: (attempt: GeminiAttemptTelemetry) => void;
      onInputDetails?: (details: { promptCharacterCount?: number }) => void;
      onFirstChunk?: (info: { model: string; projectId: string; ttftMs: number; firstChunkLength: number }) => void;
    };
    directOptions.onInputDetails?.({ promptCharacterCount: promptText.length });
    const executorOptions = {
      task: 'analysis' as const,
      contents: [{ text: promptText }],
      responseMimeType: 'application/json',
      responseSchema: COMPREHENSIVE_ANALYSIS_RESPONSE_SCHEMA,
      preferredModel: model,
      fallbackModels: [],
      maxPoolPasses: 2,
      attemptTimeoutMs: GEMINI_TIMEOUTS.analysisAttemptMs,
      timeoutMs: GEMINI_TIMEOUTS.analysisTotalMs,
      requestContext,
      requestId,
      signal: options.signal,
      onProgress: options.onProgress,
      onAttempt: directOptions.onAttempt,
      onFirstChunk: directOptions.onFirstChunk,
    };
    const { text, modelUsed } =
      body.stream === true
        ? await executeGeminiStreamWithPool(executorOptions, () => {})
        : await executeGeminiWithPool(executorOptions);
    result = {
      success: true,
      ...normalizeComprehensiveAnalysisPayload(parseRobustJson(text), member.name),
      modelUsed,
      promptCharacterCount: promptText.length,
      responseCharacterCount: text.length,
    };
  } else if (endpoint === 'ask-assistant') {
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    const member = body.member as FamilyMember;
    const profile = body.profile as HealthProfile;
    const history = normalizeHealthAssistantHistory(body.history);
    const familyContexts = toPromptFamilyContexts(normalizeAssistantFamilyContextsInput(body.familyContexts));
    const availableFamilyMembers = Array.isArray(body.availableFamilyMembers)
      ? (body.availableFamilyMembers as Array<{ memberName: string; role?: string }>)
      : [];
    const detailLevel =
      body.detailLevel === 'concise' || body.detailLevel === 'detailed'
        ? (body.detailLevel as AssistantDetailLevel)
        : 'balanced';
    const memberName = member?.name || 'Thành viên';
    const extraMemberNames = Array.from(
      new Set([
        ...familyContexts.map((ctx) => ctx.memberName),
        ...availableFamilyMembers.map((item) => item.memberName),
      ]),
    );
    const research = await researchHealthQuestionWithPool(question, memberName, {
      requestContext,
      requestId,
      signal: options.signal,
      extraMemberNames,
      history,
    });
    const prompt = createHealthAssistantPrompt(
      question,
      memberName,
      profile,
      history,
      research,
      familyContexts,
      detailLevel,
      availableFamilyMembers,
    );
    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    const validatedAttachments = rawAttachments
      .filter((att: any) => att && typeof att.mimeType === 'string' && typeof att.base64Data === 'string' && att.base64Data)
      .slice(0, 5);
    const attachmentParts = validatedAttachments.map((att: any) => ({
      inlineData: {
        mimeType: att.mimeType,
        data: att.base64Data,
      },
    }));
    const attachmentNotice =
      validatedAttachments.length > 0
        ? `\n\n[TỆP ĐÍNH KÈM TỪ NGƯỜI DÙNG]: Người dùng có đính kèm ${validatedAttachments.length} tệp tài liệu/hình ảnh (${validatedAttachments.map((a: any) => a.name || 'tệp đính kèm').join(', ')}). Hãy phân tích kỹ các tệp đính kèm này kết hợp với hồ sơ y tế để giải đáp câu hỏi của người dùng.`
        : '';
    const contentsToSend =
      attachmentParts.length > 0
        ? [{ text: prompt + attachmentNotice }, ...attachmentParts]
        : [{ text: prompt }];

    const onToolCall = (options as {
      onToolCall?: (calls: GeminiToolCall[]) => Promise<GeminiToolResponse[]>;
    }).onToolCall;
    const { text, modelUsed } = await executeGeminiWithPool({
      task: 'assistant',
      contents: contentsToSend,
      systemInstruction: HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
      ...(onToolCall
        ? {
            tools: [{ functionDeclarations: HEALTH_CHAT_TOOL_DECLARATIONS }],
            onToolCall,
          }
        : {}),
      requestContext,
      requestId,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    result = {
      success: true,
      answer: text,
      citations: research.citations,
      modelUsed,
    };
  } else {
    throw new Error(`Chưa hỗ trợ chạy Gemini trực tiếp cho tác vụ ${endpoint}.`);
  }
  return result as T;
}

async function fetchGatewayForClient(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  callerSignal?: AbortSignal,
  isStreaming = false,
): Promise<Response> {
  if (callerSignal?.aborted) {
    throw callerSignal.reason instanceof Error
      ? callerSignal.reason
      : new DOMException('Aborted', 'AbortError');
  }
  if (!isNativeApkRuntime()) {
    return fetch(url, {
      ...init,
      ...(callerSignal ? { signal: callerSignal } : {}),
    });
  }

  const connectController = new AbortController();
  let connectTimedOut = false;
  const onCallerAbort = () => connectController.abort(callerSignal?.reason);
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  const timeoutMs = isStreaming ? GATEWAY_CONNECT_TIMEOUT_MS : 10_000;
  const connectTimer = setTimeout(() => {
    connectTimedOut = true;
    connectController.abort(new Error(`Kết nối tới máy chủ AI vượt quá ${Math.round(timeoutMs / 1000)}s.`));
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: connectController.signal,
    });
  } catch (error) {
    if (callerSignal?.aborted) {
      throw error;
    }
    if (connectTimedOut) {
      throw new BackendGatewayError('Kết nối tới máy chủ AI vượt quá thời gian chờ.', 504, { cause: error });
    }
    throw error;
  } finally {
    clearTimeout(connectTimer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

async function callGemini<T>(
  endpoint: string,
  body: Record<string, unknown>,
  options: {
    signal?: AbortSignal;
    onProgress?: (message: string) => void;
    onAttempt?: (attempt: GeminiAttemptTelemetry) => void;
    onInputDetails?: (details: { promptCharacterCount?: number }) => void;
    onFirstChunk?: (info: { model: string; projectId: string; ttftMs: number; firstChunkLength: number }) => void;
    onToolCall?: (calls: GeminiToolCall[]) => Promise<GeminiToolResponse[]>;
  } = {},
): Promise<T> {
  const getDuration = digitizationLogger.startTimer();
  const requestId = createApiRequestId();
  let clientGeminiKeys: string[];
  digitizationLogger.log('info', 'api_request_start', 'Bắt đầu request tới Gemini.', {
    requestId,
    endpoint,
    model: typeof body.model === 'string' ? body.model : undefined,
    streaming: body.stream === true,
  });
  try {
    clientGeminiKeys = await getSharedGeminiKeysForRequest();
  } catch (error) {
    digitizationLogger.log('error', 'api_request_setup_error', 'Không thể chuẩn bị request Gemini.', {
      requestId,
      endpoint,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      durationMs: getDuration(),
    });
    throw error;
  }
  if (isNativeApkRuntime()) {
    digitizationLogger.log('info', 'api_direct_selected', 'APK gọi Gemini SDK trực tiếp trên thiết bị.', {
      requestId,
      endpoint,
      model: typeof body.model === 'string' ? body.model : undefined,
      streaming: body.stream === true,
      keyCount: clientGeminiKeys.length,
    });
    return runDirectGeminiFallback<T>(endpoint, body, clientGeminiKeys, requestId, options);
  }
  let url: string;
  try {
    url = buildApiUrl(`/api/gemini/${endpoint}`);
  } catch (error) {
    if (isNativeApkRuntime()) {
      try {
        return await runDirectGeminiFallback<T>(endpoint, body, clientGeminiKeys, requestId, options);
      } catch (fallbackError) {
        if (isRequestCancelledError(fallbackError, options.signal)) {
          throw fallbackError;
        }
        const rawInfo = getRawErrorDetails(fallbackError);
        const cleaned = cleanErrorMessage(rawInfo.errorMessage);
        digitizationLogger.log(
          'error',
          'api_direct_fallback_error',
          `Chạy Gemini trực tiếp trên APK thất bại (${endpoint}): ${rawInfo.errorMessage}`,
          {
            requestId,
            endpoint,
            errorName: rawInfo.errorName,
            errorMessage: rawInfo.errorMessage,
            cleanMessage: cleaned,
            durationMs: getDuration(),
          },
          getDuration(),
        );
        if (fallbackError instanceof Error && fallbackError.message === cleaned) {
          throw fallbackError;
        }
        throw new Error(cleaned, { cause: fallbackError });
      }
    }
    digitizationLogger.log('error', 'api_request_setup_error', 'Không thể xác định URL Gemini gateway.', {
      requestId,
      endpoint,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      errorMessage: error instanceof Error ? error.message : String(error),
      durationMs: getDuration(),
    });
    throw error;
  }

  if (isGatewayCircuitOpen(url)) {
    digitizationLogger.log('info', 'api_gateway_circuit_open', 'Bỏ qua gateway đang tạm nghỉ trên APK; chạy trực tiếp qua Gemini SDK.', {
      requestId,
      endpoint,
    });
    try {
      return await runDirectGeminiFallback<T>(endpoint, body, clientGeminiKeys, requestId, options);
    } catch (fallbackError) {
      if (isRequestCancelledError(fallbackError, options.signal)) {
        throw fallbackError;
      }
      const rawInfo = getRawErrorDetails(fallbackError);
      const cleaned = cleanErrorMessage(rawInfo.errorMessage);
      if (fallbackError instanceof Error && fallbackError.message === cleaned) {
        throw fallbackError;
      }
      throw new Error(cleaned, { cause: fallbackError });
    }
  }

  const maxRetries = 2;
  let lastError: unknown;
  let lastHttpStatus: number | undefined;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new DOMException('Aborted', 'AbortError');
    }
    const attemptStartedAt = Date.now();
    lastHttpStatus = undefined;
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Request-Id': requestId,
      };

      try {
        const token = await getFirebaseIdToken().catch(() => null);
        if (token) {
          headers['Authorization'] = `Bearer ${token}`;
        }
      } catch (e) {
        console.warn('[Gemini Service] Could not attach auth token:', e);
      }

      const response = await fetchGatewayForClient(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...body, clientGeminiKeys }),
        },
        options.signal,
        body.stream === true,
      );

      if (!response.ok) {
        const status = response.status;
        lastHttpStatus = status;
        if (canFallbackOnMissingGatewayRoute() && (status === 404 || isHtmlGatewayResponse(response))) {
          await response.text().catch(() => '');
          throw new BackendGatewayError(
            `Không tìm thấy route Gemini backend (HTTP ${status}).`,
            status,
            { isMissingGatewayRoute: true },
          );
        }
        if ((status === 502 || status === 503 || status === 504) && attempt < maxRetries - 1 && !isNativeApkRuntime()) {
          const backoff = (attempt + 1) * 1500;
          digitizationLogger.log('warn', 'api_attempt_retry', 'Gemini gateway trả lỗi tạm thời; sẽ thử lại.', {
            requestId,
            endpoint,
            attempt: attempt + 1,
            nextAttempt: attempt + 2,
            status,
            backoffMs: backoff,
          });
          await response.text();
          await sleep(backoff, options.signal);
          continue;
        }
        if (status === 502 || status === 503 || status === 504) {
          const textBody = await response.text().catch(() => '');
          let extractedMessage = textBody.trim();
          if (extractedMessage.startsWith('{')) {
            try {
              const parsed = JSON.parse(extractedMessage) as { error?: unknown; message?: unknown };
              if (typeof parsed.error === 'string' && parsed.error.trim()) {
                extractedMessage = parsed.error.trim();
              } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
                extractedMessage = parsed.message.trim();
              }
            } catch {
              // keep trimmed raw text
            }
          }
          throw new BackendGatewayError(
            extractedMessage || `Server Gemini (${endpoint}) gặp sự cố tạm thời (HTTP ${status}).`,
            status,
          );
        }
      }

      if (canFallbackOnMissingGatewayRoute() && isHtmlGatewayResponse(response)) {
        await response.text().catch(() => '');
        throw new BackendGatewayError(
          `Gateway trả về HTML thay vì JSON (HTTP ${response.status}).`,
          response.status,
          { isMissingGatewayRoute: true },
        );
      }

      let data: T;
      if (response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
        const reader = response.body?.getReader();
        if (!reader) throw new Error(`Server Gemini (${endpoint}) không thể khởi tạo luồng dữ liệu.`);
        const cancelReaderOnAbort = () => {
          void reader.cancel().catch(() => {});
        };
        options.signal?.addEventListener('abort', cancelReaderOnAbort, { once: true });
        const decoder = new TextDecoder();
        let buffer = '';
        let completedPayload: T | null = null;
        try {
          while (true) {
            if (options.signal?.aborted) {
              throw options.signal.reason instanceof Error
                ? options.signal.reason
                : new DOMException('Aborted', 'AbortError');
            }
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) {
              if (!line.startsWith('data: ')) continue;
              const raw = line.slice(6).trim();
              if (!raw || raw === '[DONE]') continue;
              let event: unknown;
              try {
                event = JSON.parse(raw);
              } catch {
                continue;
              }
              if (!isRecord(event)) continue;
              if (event.type === 'meta' && typeof event.promptCharacterCount === 'number') {
                options.onInputDetails?.({ promptCharacterCount: event.promptCharacterCount });
              }
              if (event.type === 'attempt' && isRecord(event.attempt)) {
                options.onAttempt?.(event.attempt as unknown as GeminiAttemptTelemetry);
              }
              if (event.type === 'first_chunk' && isRecord(event.info)) {
                options.onFirstChunk?.(event.info as { model: string; projectId: string; ttftMs: number; firstChunkLength: number });
              }
              if (event.type === 'progress' && typeof event.message === 'string') {
                options.onProgress?.(event.message);
              }
              if (event.type === 'error') {
                throw new Error(typeof event.error === 'string' ? event.error : 'Lỗi xử lý từ server AI.');
              }
              if (event.type === 'complete') {
                completedPayload = event as unknown as T;
              }
            }
          }
        } finally {
          options.signal?.removeEventListener('abort', cancelReaderOnAbort);
        }
        if (!completedPayload) {
          throw new Error(`Server Gemini (${endpoint}) kết thúc luồng nhưng chưa trả về kết quả.`);
        }
        data = completedPayload;
      } else {
        data = await readApiJson<T>(response, `Server Gemini (${endpoint})`);
        if (isRecord(data) && typeof data.promptCharacterCount === 'number') {
          options.onInputDetails?.({ promptCharacterCount: data.promptCharacterCount });
        }
      }
      const durationMs = getDuration();
      digitizationLogger.log(
        'info',
        'api_request_complete',
        'Gemini gateway hoàn tất request.',
        { requestId, endpoint, status: response.status, durationMs },
        durationMs,
      );
      return data;
    } catch (error) {
      if (options.signal?.aborted || isRequestCancelledError(error, options.signal)) {
        throw error;
      }
      lastError = error;
      const errInfo = getRawErrorDetails(error);
      digitizationLogger.log(
        'warn',
        'api_attempt_error',
        `Lần gọi Gemini gateway thất bại (${endpoint}): ${errInfo.errorMessage}`,
        {
          requestId,
          endpoint,
          attempt: attempt + 1,
          status: lastHttpStatus ?? (error instanceof BackendGatewayError ? error.status : undefined),
          errorName: errInfo.errorName,
          errorMessage: errInfo.errorMessage,
          durationMs: Date.now() - attemptStartedAt,
        },
        Date.now() - attemptStartedAt,
      );
      if (isBackendUnavailableError(error)) {
        markGatewayUnavailable(url);
      }
      if (shouldFallbackToDirectGemini(error)) {
        try {
          return await runDirectGeminiFallback<T>(endpoint, body, clientGeminiKeys, requestId, options);
        } catch (fallbackError) {
          lastError = fallbackError;
          break;
        }
      }
      if (isUnreachableBackendError(error) && attempt < maxRetries - 1) {
        const backoff = (attempt + 1) * 1500;
        digitizationLogger.log(
          'warn',
          'api_attempt_retry',
          'Không kết nối được Gemini gateway; sẽ thử lại.',
          { requestId, endpoint, attempt: attempt + 1, nextAttempt: attempt + 2, backoffMs: backoff },
        );
        await sleep(backoff, options.signal);
        continue;
      }
      break;
    }
  }

  const durationMs = getDuration();
  const rawErrInfo = getRawErrorDetails(lastError);
  const errorMessage = cleanErrorMessage(rawErrInfo.errorMessage);
  const resolvedStatus = lastHttpStatus ?? (lastError instanceof BackendGatewayError ? lastError.status : undefined);
  const isTransientOrRateLimit = resolvedStatus === 429 || resolvedStatus === 502 || resolvedStatus === 503 || resolvedStatus === 504;
  digitizationLogger.log(
    isTransientOrRateLimit ? 'warn' : 'error',
    'api_request_failed',
    `Gemini gateway request thất bại (${endpoint}): ${rawErrInfo.errorMessage}`,
    {
      requestId,
      endpoint,
      status: resolvedStatus,
      errorName: rawErrInfo.errorName,
      errorMessage: rawErrInfo.errorMessage,
      cleanMessage: errorMessage,
      durationMs,
    },
    durationMs,
  );
  if (lastError instanceof Error && lastError.message === errorMessage) {
    throw lastError;
  }
  throw new Error(errorMessage, { cause: lastError });
}

// ============================================================================
// NHÓM NHIỆM VỤ 1: SỐ HÓA, OCR, NHẬN DẠNG TÀI LIỆU, HIỆU CHỈNH & SẮP XẾP DỮ LIỆU
// Web uses the backend orchestrator; native APK requests use the Gemini SDK directly.
// ============================================================================

async function extractServerHealthEvent(
  file: File,
  member: FamilyMember,
  mimeType: string,
  base64Data: string,
  onProgress: ((update: ExtractionProgressUpdate) => void) | undefined,
  getDuration: () => number,
  options?: { isAutoDetect?: boolean; signal?: AbortSignal },
): Promise<{
  extracted: Partial<HealthEvent>;
  modelUsed?: string;
  totalPages?: number;
  processedPages?: number;
  contentIndexPages: string[];
  contentIndexComplete: boolean;
}> {
  const requestId = createApiRequestId();
  const requestStartedAt = Date.now();
  digitizationLogger.log('info', 'api_request_start', 'Bắt đầu request OCR tới Gemini gateway.', {
    requestId,
    endpoint: 'extract-health-event',
    fileType: mimeType,
    fileSize: file.size,
  });
  const clientGeminiKeys = await getSharedGeminiKeysForRequest();
  if (isNativeApkRuntime()) {
    return runDirectHealthDocumentOcr(
      file, member, mimeType, base64Data, clientGeminiKeys, requestId, onProgress, options,
    );
  }
  let url: string;
  try {
    url = buildApiUrl('/api/gemini/extract-health-event');
  } catch (error) {
    if (isNativeApkRuntime()) {
      return runDirectHealthDocumentOcr(
        file, member, mimeType, base64Data, clientGeminiKeys, requestId, onProgress, options,
      );
    }
    throw error;
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Request-Id': requestId,
  };

  try {
    const token = await getFirebaseIdToken().catch(() => null);
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
  } catch (e) {
    console.warn('[Gemini Service] Could not attach auth token for extraction:', e);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      signal: options?.signal,
      body: JSON.stringify({
        base64Data,
        mimeType,
        member,
        fileName: file.name,
        stream: true,
        clientGeminiKeys,
        isAutoDetect: options?.isAutoDetect ?? false,
      }),
    });
  } catch (error) {
    if (options?.signal?.aborted || isRequestCancelledError(error, options?.signal)) {
      throw error;
    }
    if (isNativeApkRuntime() && isUnreachableBackendError(error)) {
      return runDirectHealthDocumentOcr(
        file, member, mimeType, base64Data, clientGeminiKeys, requestId, onProgress, options,
      );
    }
    digitizationLogger.log('error', 'api_request_failed', 'Không kết nối được Gemini gateway cho OCR.', {
      requestId,
      endpoint: 'extract-health-event',
      errorName: error instanceof Error ? error.name : 'UnknownError',
      durationMs: Date.now() - requestStartedAt,
    }, Date.now() - requestStartedAt);
    throw error;
  }

  if (!response.ok) {
    const canFallback =
      (canFallbackOnMissingGatewayRoute() && (response.status === 404 || isHtmlGatewayResponse(response))) ||
      (isNativeApkRuntime() && (response.status === 502 || response.status === 503 || response.status === 504));
    if (canFallback) {
      await response.text().catch(() => '');
      return runDirectHealthDocumentOcr(
        file, member, mimeType, base64Data, clientGeminiKeys, requestId, onProgress, options,
      );
    }
    const isTransientOrRateLimit =
      response.status === 429 || response.status === 502 || response.status === 503 || response.status === 504;
    digitizationLogger.log(
      isTransientOrRateLimit ? 'warn' : 'error',
      'api_response_error',
      'Gemini gateway trả lỗi cho OCR.',
      {
        requestId,
        endpoint: 'extract-health-event',
        status: response.status,
        durationMs: Date.now() - requestStartedAt,
      },
      Date.now() - requestStartedAt,
    );
    await readApiJson<never>(response, 'Server Gemini (extract-health-event)');
  }

  if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    if (canFallbackOnMissingGatewayRoute() && isHtmlGatewayResponse(response)) {
      await response.text().catch(() => '');
      return runDirectHealthDocumentOcr(
        file, member, mimeType, base64Data, clientGeminiKeys, requestId, onProgress, options,
      );
    }
    await readApiJson<unknown>(response, 'Server Gemini (extract-health-event)');
    throw new Error('Server Gemini không trả về luồng dữ liệu OCR như mong đợi.');
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Không thể khởi tạo luồng dữ liệu từ server AI.');

  const cancelReaderOnAbort = () => {
    void reader.cancel().catch(() => {});
  };
  options?.signal?.addEventListener('abort', cancelReaderOnAbort, { once: true });

  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: {
    extracted: Partial<HealthEvent>;
    modelUsed?: string;
    totalPages?: number;
    processedPages?: number;
    contentIndexPages: string[];
    contentIndexComplete: boolean;
  } | null = null;

  try {
    while (true) {
      if (options?.signal?.aborted) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new Error('OCR was cancelled.');
      }
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        let json: any;
        try {
          json = JSON.parse(line.slice(6));
        } catch (e) {
          console.warn('[Gemini Service] Failed to parse SSE line:', line, e);
          continue;
        }
        if (json.type === 'progress') {
          onProgress?.({
            stage: 'extracting_content',
            progressPercent: json.progressPercent || 50,
            message: json.message || 'AI đang xử lý...',
            modelUsed: json.modelUsed,
            totalPages: json.totalPages,
            processedPages: json.processedPages,
            partialEvent: json.extracted ? normalizeExtractedEvent(json.extracted, file.name) : undefined,
          });
        } else if (json.type === 'complete') {
          const extractedPayload = isRecord(json.extracted) ? json.extracted : {};
          finalResult = {
            extracted: normalizeExtractedEvent(extractedPayload, file.name),
            modelUsed: json.modelUsed,
            totalPages: json.totalPages,
            processedPages: json.processedPages,
            contentIndexPages: Array.isArray(extractedPayload.contentIndexPages) &&
              extractedPayload.contentIndexPages.every((page: unknown) => typeof page === 'string')
              ? extractedPayload.contentIndexPages as string[]
              : [],
            contentIndexComplete: extractedPayload.contentIndexComplete === true,
          };
        } else if (json.type === 'error') {
          throw new Error(json.error || 'Lỗi xử lý từ server AI.');
        }
      }
    }
  } finally {
    options?.signal?.removeEventListener('abort', cancelReaderOnAbort);
  }

  if (options?.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('OCR was cancelled.');
  }
  if (!finalResult) throw new Error('AI không trả về kết quả cuối cùng.');

  const durationMs = getDuration();
  digitizationLogger.log('info', 'ocr_complete', `OCR qua server hoàn tất trong ${durationMs}ms bằng ${finalResult.modelUsed}.`, {
    requestId,
    endpoint: 'extract-health-event',
    durationMs,
    modelUsed: finalResult.modelUsed,
    totalPages: finalResult.totalPages,
    processedPages: finalResult.processedPages,
  }, durationMs);
  digitizationLogger.log('info', 'api_request_complete', 'Gemini gateway hoàn tất OCR.', {
    requestId,
    endpoint: 'extract-health-event',
    status: response.status,
    durationMs: Date.now() - requestStartedAt,
    model: finalResult.modelUsed,
  }, Date.now() - requestStartedAt);

  onProgress?.({
    stage: 'completed',
    progressPercent: 100,
    message: 'Hoàn tất số hóa tài liệu y tế!',
    modelUsed: finalResult.modelUsed,
    partialEvent: finalResult.extracted,
    totalPages: finalResult.totalPages,
    processedPages: finalResult.processedPages,
  });

  return finalResult;
}

async function runDirectHealthDocumentOcr(
  file: File,
  member: FamilyMember,
  mimeType: string,
  base64Data: string,
  clientGeminiKeys: string[],
  requestId: string,
  onProgress?: (update: ExtractionProgressUpdate) => void,
  options?: { isAutoDetect?: boolean; signal?: AbortSignal },
): Promise<{
  extracted: Partial<HealthEvent>;
  modelUsed?: string;
  totalPages?: number;
  processedPages?: number;
  contentIndexPages: string[];
  contentIndexComplete: boolean;
}> {
  if (clientGeminiKeys.length === 0) {
    throw new Error('Không kết nối được máy chủ AI và chưa có API key trong Tài nguyên AI để chạy OCR trực tiếp.');
  }
  digitizationLogger.log('warn', 'api_direct_fallback', 'Chạy OCR bằng Gemini SDK trực tiếp trên thiết bị.', {
    requestId,
    endpoint: 'extract-health-event',
    keyCount: clientGeminiKeys.length,
  });
  const requestContext = getOrCreateSharedGeminiRequestContext(clientGeminiKeys);
  const result = await runUnifiedHealthDocumentOcr({
    base64Data,
    mimeType,
    fileName: file.name,
    memberName: member.name,
    memberBirthDate: typeof member.birthDate === 'string' ? member.birthDate : undefined,
    isAutoDetect: options?.isAutoDetect,
    clientGeminiKeys,
    requestContext,
    requestId,
    signal: options?.signal,
    onPlanReady: ({ totalPages }) => onProgress?.({
      stage: 'reading_document',
      progressPercent: 45,
      message: `Đã nhận diện tài liệu ${totalPages} trang; Gemini đang xử lý trực tiếp trên thiết bị.`,
      totalPages,
    }),
    onBatchComplete: ({ completed, totalBatches, extracted, modelUsed, batch, totalPages }) => onProgress?.({
      stage: 'extracting_content',
      progressPercent: Math.min(95, 50 + Math.round((completed / totalBatches) * 45)),
      message: `Đã xử lý ${completed}/${totalBatches} phần tài liệu.`,
      modelUsed,
      partialEvent: normalizeExtractedEvent(extracted, file.name),
      totalPages,
      processedPages: Math.min(totalPages, batch.lastPage),
    }),
    onProgress: (message) => onProgress?.({
      stage: 'waiting_for_model',
      progressPercent: 50,
      message,
    }),
  });
  const extracted = normalizeExtractedEvent(result.extracted, file.name);
  const contentIndexPages = Array.isArray(result.extracted.contentIndexPages)
    ? result.extracted.contentIndexPages.filter((page): page is string => typeof page === 'string')
    : [];
  onProgress?.({
    stage: 'completed',
    progressPercent: 100,
    message: 'Hoàn tất số hóa tài liệu y tế!',
    modelUsed: result.modelUsed,
    partialEvent: extracted,
    totalPages: result.totalPages,
    processedPages: result.processedPages,
  });
  digitizationLogger.log('info', 'ocr_complete', 'OCR trực tiếp trên thiết bị hoàn tất.', {
    requestId,
    endpoint: 'extract-health-event',
    modelUsed: result.modelUsed,
    totalPages: result.totalPages,
    processedPages: result.processedPages,
  });
  return {
    extracted,
    modelUsed: result.modelUsed,
    totalPages: result.totalPages,
    processedPages: result.processedPages,
    contentIndexPages,
    contentIndexComplete: result.extracted.contentIndexComplete === true,
  };
}

export async function extractHealthEventWithProgress(
  file: File,
  member: FamilyMember,
  onProgress?: (update: ExtractionProgressUpdate) => void,
  options?: { isAutoDetect?: boolean; signal?: AbortSignal },
): Promise<{
  extracted: Partial<HealthEvent>;
  modelUsed?: string;
  totalPages?: number;
  processedPages?: number;
  contentIndexPages: string[];
  contentIndexComplete: boolean;
}> {
  const getDuration = digitizationLogger.startTimer();
  const mimeType = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
  digitizationLogger.log(
    'info',
    'ocr_start',
    `Bắt đầu OCR qua dịch vụ Gemini cho "${file.name}" (${(file.size / 1024).toFixed(1)} KB, ${mimeType})`,
    { fileName: file.name, fileSize: file.size, mimeType, memberId: member.id, memberName: member.name, isAutoDetect: options?.isAutoDetect },
  );
  onProgress?.({ stage: 'preparing', progressPercent: 25, message: 'Đang chuẩn bị dữ liệu và mã hóa tệp...' });

  try {
    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('OCR was cancelled.');
    }
    const base64Data = await fileToBase64(file);
    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('OCR was cancelled.');
    }
    onProgress?.({
      stage: 'reading_document',
      progressPercent: 45,
      message: 'Gemini đang đọc tài liệu...',
      modelUsed: TASK_MODELS.digitization[0],
    });
    return await extractServerHealthEvent(file, member, mimeType, base64Data, onProgress, getDuration, options);
  } catch (error) {
    const durationMs = getDuration();
    if (isRequestCancelledError(error, options?.signal)) {
      digitizationLogger.log(
        'warn',
        'ocr_cancelled',
        `Đã dừng tác vụ OCR tài liệu "${file.name}".`,
        { fileName: file.name },
        durationMs,
      );
      throw error;
    }
    const errorMessage = cleanErrorMessage(error instanceof Error ? error.message : String(error));
    digitizationLogger.log(
      'error',
      'ocr_error',
      `Lỗi OCR tài liệu "${file.name}": ${errorMessage}`,
      { fileName: file.name, error: errorMessage },
      durationMs,
    );
    if (error instanceof Error && error.message === errorMessage) throw error;
    throw new Error(errorMessage, { cause: error });
  }
}

export async function refineAndOrganizeMemberData(
  member: FamilyMember,
  events: HealthEvent[],
): Promise<{
  organizedTimeline: HealthEvent[];
  refinementNotes: string[];
}> {
  if (events.length === 0) {
    return { organizedTimeline: [], refinementNotes: ['Chưa có sự kiện y tế nào để hiệu chỉnh.'] };
  }

  const getDuration = digitizationLogger.startTimer();
  digitizationLogger.log(
    'info',
    'refine_start',
    `Bắt đầu chuẩn hóa danh pháp y tế tự động cho ${member.name} (${events.length} sự kiện)`,
    { memberId: member.id, eventCount: events.length },
  );

  try {
    const data = await callGemini<{
      success: boolean;
      organizedTimeline: HealthEvent[];
      refinementNotes: string[];
    }>('refine-and-organize', {
      member,
      events,
    });

    const durationMs = getDuration();
    const rawTimeline = Array.isArray(data.organizedTimeline) ? data.organizedTimeline : events;
    const finalTimeline = rawTimeline.map((event) => {
      if (!event || typeof event !== 'object') return event;
      const normalizedType =
        classifyHealthEventType(
          event as Partial<HealthEvent> & Record<string, unknown>,
          event.sourceFileName,
        ) || event.type;
      return { ...event, type: normalizedType };
    });
    const notes = Array.isArray(data.refinementNotes) ? data.refinementNotes : ['Đã chuẩn hóa dữ liệu.'];
    digitizationLogger.log(
      'info',
      'refine_complete',
      `Chuẩn hóa danh pháp y tế hoàn tất trong ${durationMs}ms (${finalTimeline.length} sự kiện đã xử lý)`,
      { durationMs, organizedCount: finalTimeline.length, notesCount: notes.length },
      durationMs,
    );

    return {
      organizedTimeline: finalTimeline,
      refinementNotes: notes,
    };
  } catch (error) {
    const durationMs = getDuration();
    digitizationLogger.log(
      'error',
      'refine_error',
      `Lỗi khi chuẩn hóa danh pháp y tế: ${error instanceof Error ? error.message : 'Unknown'}`,
      undefined,
      durationMs,
    );
    throw error;
  }
}

export async function summarizeHealthProfile(
  member: FamilyMember,
  profile: HealthProfile,
  summaryModel?: string,
): Promise<string> {
  const effectiveSummaryModel =
    normalizeSummaryModelId(summaryModel) ||
    normalizeSummaryModelId(getPreferredSummaryModel?.()) ||
    DEFAULT_SUMMARY_MODEL;
  const trace = aiTraceStore.startTrace({
    category: 'analysis',
    operation: 'summarize',
    memberName: member.name,
    memberId: member.id,
    requestedModel: effectiveSummaryModel,
    summaryModel: effectiveSummaryModel,
    inputDetails: {
      timelineEventCount: profile.timeline?.length ?? 0,
      metricsCount: Object.keys(profile.summary?.latestMetrics || {}).length,
      hasCurrentHealthSnapshot: Boolean((profile as any).currentHealthSnapshot),
      previousNarrativeUpdatedAt: profile.summary?.narrativeUpdatedAt,
      dataUpdatedAt: profile.dataUpdatedAt,
    },
  });
  const getDuration = digitizationLogger.startTimer();
  digitizationLogger.log(
    'info',
    'summary_start',
    `Bắt đầu tổng kết hồ sơ sức khỏe cho ${member.name} (${profile.timeline.length} sự kiện, model ${effectiveSummaryModel})`,
    { memberId: member.id, eventCount: profile.timeline.length, model: effectiveSummaryModel },
  );
  try {
    const compactedProfile = compactProfileForDeepDive(profile);
    const compactedJsonLength = JSON.stringify(compactedProfile).length;
    trace.addMilestone('compact_profile', {
      events: compactedProfile.timeline?.length ?? 0,
      metrics: Object.keys(compactedProfile.summary?.latestMetrics || {}).length,
      compactedJsonBytes: compactedJsonLength,
    });
    const data = await callGemini<{
      success: boolean;
      summary: string;
      modelUsed?: string;
      promptCharacterCount?: number;
    }>('summarize', {
      member,
      profile: compactedProfile,
      model: effectiveSummaryModel,
    }, {
      onAttempt: (attempt) => trace.recordAttempt(attempt),
      onInputDetails: (details) => trace.setInputDetails(details),
    });
    if (typeof data.summary !== 'string' || !data.summary.trim()) {
      throw new Error('AI chưa trả về bản tóm tắt hợp lệ. Vui lòng thử lại sau.');
    }
    const cleanSummary = data.summary.trim();
    const durationMs = getDuration();
    const finalModel = data.modelUsed || effectiveSummaryModel;
    digitizationLogger.log(
      'info',
      'summary_complete',
      `Tổng kết hồ sơ sức khỏe hoàn tất trong ${durationMs}ms bằng ${finalModel} (${cleanSummary.length} ký tự)`,
      {
        durationMs,
        modelUsed: finalModel,
        promptCharacterCount: data.promptCharacterCount,
        length: cleanSummary.length,
      },
      durationMs,
    );
    trace.complete(
      {
        fullText: cleanSummary,
        responseCharacterCount: cleanSummary.length,
      },
      {
        resolvedModel: finalModel,
        transportMode: isNativeApkRuntime() ? 'direct_sdk' : 'gateway_http',
      },
    );
    return cleanSummary;
  } catch (error) {
    const durationMs = getDuration();
    const errInfo = getRawErrorDetails(error);
    digitizationLogger.log(
      'error',
      'summary_error',
      `Lỗi tổng kết hồ sơ cho ${member.name}: ${errInfo.errorMessage}`,
      { memberId: member.id, model: effectiveSummaryModel, errorName: errInfo.errorName, errorMessage: errInfo.errorMessage },
      durationMs,
    );
    trace.fail(error);
    throw error;
  }
}

export async function askHealthAssistant(
  question: string,
  member: FamilyMember,
  profile: HealthProfile,
  history: HealthAssistantHistoryMessage[] = [],
  familyContexts: AssistantFamilyMemberContext[] = [],
  detailLevel: AssistantDetailLevel = 'balanced',
  documentReadNotices: string[] = [],
  options: HealthAssistantCallOptions = {},
): Promise<{ answer: string; citations: HealthAssistantCitation[] }> {
  const trace = aiTraceStore.startTrace({
    category: 'chat',
    operation: 'askHealthAssistant',
    memberName: member.name,
    memberId: member.id,
    requestedModel: GEMINI_CHAT_MODEL,
    inputDetails: {
      questionText: question,
      detailLevel,
      conversationHistoryTurns: history.length,
      documentReadNoticeCount: documentReadNotices.length,
    },
  });
  try {
    await ensureHealthAssistantSearchIndex([
      { member, profile },
      ...familyContexts.slice(0, 5).map((context) => ({
        member: context.member,
        profile: context.profile,
      })),
    ]);
    const compactedProfile = compactProfileForAssistant(profile, question, documentReadNotices);
    trace.addMilestone('prep_context');
    const compactedFamilyContexts = familyContexts.slice(0, 5).map((ctx) => ({
      member: ctx.member,
      profile: compactProfileForAssistant(
        ctx.profile,
        question,
        documentReadNotices.filter((notice) => notice.startsWith(`${ctx.member.name}:`)),
      ),
    }));

    const runLookup =
      options.onLookupFamilyDetails ||
      createFallbackChatLookupHandler(member, profile, familyContexts);
    let lookupExecuted = false;
    const executeToolCalls = async (calls: GeminiToolCall[]): Promise<GeminiToolResponse[]> => {
      const responses: GeminiToolResponse[] = [];
      for (const call of calls) {
        if (call.name === 'lookupFamilyHealthDetails') {
          options.onProgress?.('Đang tra cứu chi tiết toàn bộ hồ sơ...');
          const memberQuery = typeof call.args?.memberQuery === 'string' ? call.args.memberQuery : undefined;
          const topic =
            typeof call.args?.topic === 'string' && call.args.topic.trim()
              ? call.args.topic
              : question;
          const lookupResult = await runLookup({ memberQuery, topic });
          lookupExecuted = true;
          responses.push({
            ...(call.id ? { id: call.id } : {}),
            name: call.name,
            response: lookupResult,
          });
        } else {
          responses.push({
            ...(call.id ? { id: call.id } : {}),
            name: call.name,
            response: { found: false, reason: `Không hỗ trợ công cụ ${call.name}.` },
          });
        }
      }
      return responses;
    };

    if (!hasSufficientMatchedDataForQuestion(question, compactedProfile, compactedFamilyContexts)) {
      options.onProgress?.('Đang tra cứu chi tiết toàn bộ hồ sơ...');
      const preflightLookup = await runLookup({ topic: question });
      lookupExecuted = true;
      attachDetailedLookupWithinBudget(compactedProfile, preflightLookup);
    }

    type AskAssistantApiResponse = {
      success: boolean;
      answer?: string;
      citations?: unknown;
      modelUsed?: string;
      needsToolResponse?: boolean;
      calls?: GeminiToolCall[];
      modelContent?: { role: string; parts: unknown[] };
      contentsUsed?: unknown[];
    };

    const runSingleNonStreamPass = async (
      profilePayload: AssistantPromptProfile,
    ): Promise<{ answer: string; citations: HealthAssistantCitation[]; resolvedModel?: string }> => {
      let currentData = await callGemini<AskAssistantApiResponse>(
        'ask-assistant',
        {
          question,
          member,
          profile: profilePayload,
          history,
          ...(compactedFamilyContexts.length > 0 ? { familyContexts: compactedFamilyContexts } : {}),
          ...(options.availableFamilyMembers?.length
            ? { availableFamilyMembers: options.availableFamilyMembers }
            : {}),
          detailLevel,
          enableLookupTool: true,
          stream: false,
        },
        {
          signal: options.signal,
          onProgress: options.onProgress,
          onToolCall: executeToolCalls,
        },
      );

      let initialCitations = normalizeHealthAssistantCitations(currentData.citations);
      for (
        let round = 0;
        round < 2 &&
        currentData.needsToolResponse &&
        Array.isArray(currentData.calls) &&
        currentData.calls.length > 0 &&
        currentData.modelContent &&
        Array.isArray(currentData.contentsUsed);
        round++
      ) {
        const toolResponses = await executeToolCalls(currentData.calls);
        const functionResponseParts = toolResponses.map((item) => ({
          functionResponse: {
            ...(item.id ? { id: item.id } : {}),
            name: item.name,
            response: item.response,
          },
        }));
        currentData = await callGemini<AskAssistantApiResponse>(
          'ask-assistant',
          {
            question,
            member,
            detailLevel,
            enableLookupTool: true,
            toolContinuation: {
              contents: [
                ...currentData.contentsUsed,
                currentData.modelContent,
                { role: 'user', parts: functionResponseParts },
              ],
              allowMoreTools: round === 0,
            },
            stream: false,
          },
          {
            signal: options.signal,
            onProgress: options.onProgress,
            onToolCall: executeToolCalls,
          },
        );
        const nextCitations = normalizeHealthAssistantCitations(currentData.citations);
        if (nextCitations.length > 0) initialCitations = nextCitations;
      }

      const resolvedModel = currentData.modelUsed?.replace(/^models\//i, '');
      if (resolvedModel && resolvedModel !== GEMINI_CHAT_MODEL) {
        throw new Error(`Chat API trả về model không được phép: ${resolvedModel}.`);
      }
      const cleanedAnswer =
        typeof currentData.answer === 'string' ? sanitizeAssistantResponseText(currentData.answer) : '';
      if (!cleanedAnswer.trim()) {
        throw new Error('Trợ lý AI chưa trả về câu trả lời hợp lệ. Vui lòng thử lại.');
      }
      return {
        answer: cleanedAnswer,
        citations: initialCitations,
        resolvedModel,
      };
    };

    let passResult = await runSingleNonStreamPass(compactedProfile);
    if (!lookupExecuted && doesAssistantTextClaimNoData(passResult.answer)) {
      options.onProgress?.('Đang tra cứu toàn bộ hồ sơ để kiểm chứng lại...');
      const guardLookup = await runLookup({ topic: question });
      lookupExecuted = true;
      attachDetailedLookupWithinBudget(compactedProfile, guardLookup);
      passResult = await runSingleNonStreamPass(compactedProfile);
    }

    trace.complete(
      {
        fullText: passResult.answer,
        citationCount: passResult.citations.length,
        citations: passResult.citations,
      },
      {
        resolvedModel: passResult.resolvedModel || GEMINI_CHAT_MODEL,
        transportMode: isNativeApkRuntime() ? 'direct_sdk' : 'gateway_http',
      },
    );
    return {
      answer: passResult.answer,
      citations: passResult.citations,
    };
  } catch (err) {
    trace.fail(err);
    throw err;
  }
}

function normalizeHealthAssistantCitations(value: unknown): HealthAssistantCitation[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): HealthAssistantCitation[] => {
    if (!isRecord(item) || typeof item.title !== 'string' || typeof item.url !== 'string') return [];
    return isApprovedMedicalCitationUrl(item.url, item.title)
      ? [{ title: item.title.slice(0, 200), url: item.url }]
      : [];
  }).slice(0, 6);
}

interface StreamToolRequestPayload {
  calls: GeminiToolCall[];
  modelContent: { role: string; parts: unknown[] };
  contentsUsed: unknown[];
}

async function callGeminiStream(
  endpoint: string,
  body: Record<string, unknown>,
  onChunk: (chunk: string) => void,
  onSources?: (citations: HealthAssistantCitation[]) => void,
  requestId = createApiRequestId(),
  options: { signal?: AbortSignal; onProgress?: (message: string) => void } = {},
): Promise<{ answer: string; citations: HealthAssistantCitation[]; toolRequest?: StreamToolRequestPayload }> {
  const requestStartedAt = Date.now();
  const clientGeminiKeys = await getSharedGeminiKeysForRequest();
  if (isNativeApkRuntime()) {
    digitizationLogger.log('info', 'api_direct_selected', 'APK gọi chat stream trực tiếp qua Gemini SDK.', {
      requestId,
      endpoint,
      keyCount: clientGeminiKeys.length,
    });
    throw new BackendGatewayError('APK chat được định tuyến trực tiếp qua Gemini SDK.', 503);
  }
  digitizationLogger.log('info', 'api_request_start', 'Bắt đầu request Gemini dạng stream.', {
    requestId,
    endpoint,
  });
  const url = buildApiUrl(`/api/gemini/${endpoint}`);

  if (isGatewayCircuitOpen(url)) {
    throw new BackendGatewayError(
      'Máy chủ AI đang tạm gián đoạn; chuyển sang xử lý trực tiếp trên thiết bị.',
      503,
    );
  }

  const maxRetries = 2;
  let response: Response | undefined;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error ? options.signal.reason : new DOMException('Aborted', 'AbortError');
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId,
    };

    try {
      const token = await getFirebaseIdToken().catch(() => null);
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
    } catch (e) {
      console.warn('[Gemini Service] Could not attach auth token for stream:', e);
    }

    try {
      response = await fetchGatewayForClient(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...body, stream: true, clientGeminiKeys }),
        },
        options.signal,
        true,
      );
    } catch (error) {
      if (options.signal?.aborted) {
        throw error;
      }
      if (isBackendUnavailableError(error)) {
        markGatewayUnavailable(url);
      }
      if (isUnreachableBackendError(error) && attempt < maxRetries - 1 && !canFallbackOnMissingGatewayRoute()) {
        await sleep((attempt + 1) * 1200, options.signal);
        continue;
      }
      const errInfo = getRawErrorDetails(error);
      digitizationLogger.log('error', 'api_request_failed', `Không kết nối được Gemini gateway cho stream (${endpoint}): ${errInfo.errorMessage}`, {
        requestId,
        endpoint,
        errorName: errInfo.errorName,
        errorMessage: errInfo.errorMessage,
        durationMs: Date.now() - requestStartedAt,
      }, Date.now() - requestStartedAt);
      throw error;
    }

    if (!response.ok) {
      const status = response.status;
      if (canFallbackOnMissingGatewayRoute() && (status === 404 || isHtmlGatewayResponse(response))) {
        await response.text().catch(() => '');
        markGatewayUnavailable(url);
        throw new BackendGatewayError(
          `Không tìm thấy route Gemini backend cho stream (HTTP ${status}).`,
          status,
          { isMissingGatewayRoute: true },
        );
      }
      if ((status === 502 || status === 503 || status === 504) && attempt < maxRetries - 1 && !isNativeApkRuntime()) {
        await response.text().catch(() => '');
        await sleep((attempt + 1) * 1500, options.signal);
        continue;
      }
      const isTransientOrRateLimit = status === 429 || status === 502 || status === 503 || status === 504;
      digitizationLogger.log(
        isTransientOrRateLimit ? 'warn' : 'error',
        'api_response_error',
        `Gemini gateway trả lỗi cho stream (${endpoint}, HTTP ${status}).`,
        {
          requestId,
          endpoint,
          status,
          durationMs: Date.now() - requestStartedAt,
        },
        Date.now() - requestStartedAt,
      );
      if (status === 502 || status === 503 || status === 504) {
        markGatewayUnavailable(url);
        const textBody = await response.text().catch(() => '');
        throw new BackendGatewayError(
          textBody.trim() || `Server Gemini (${endpoint}) gặp sự cố tạm thời (HTTP ${status}).`,
          status,
        );
      }
      await readApiJson<never>(response, `Server Gemini (${endpoint})`);
    }
    break;
  }

  if (!response) {
    throw new Error(`Không nhận được phản hồi từ server Gemini (${endpoint}).`);
  }

  if (!response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
    if (canFallbackOnMissingGatewayRoute() && isHtmlGatewayResponse(response)) {
      await response.text().catch(() => '');
      throw new BackendGatewayError(
        `Gateway trả về HTML thay vì luồng dữ liệu (HTTP ${response.status}).`,
        response.status,
        { isMissingGatewayRoute: true },
      );
    }
    await readApiJson<unknown>(response, `Server Gemini (${endpoint})`);
    throw new Error(`Server Gemini (${endpoint}) không trả về luồng dữ liệu như mong đợi.`);
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Không thể khởi tạo luồng dữ liệu từ server AI.');

  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  let citations: HealthAssistantCitation[] = [];
  let toolRequest: StreamToolRequestPayload | undefined;

  try {
    while (true) {
      if (options.signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw options.signal.reason instanceof Error ? options.signal.reason : new DOMException('Aborted', 'AbortError');
      }
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (!line.trim()) continue;

        if (line.startsWith('data: ')) {
          const data = line.slice(6);
          if (data === '[DONE]') continue;
          let event: unknown;
          try {
            event = JSON.parse(data);
          } catch {
            onChunk(data);
            fullText += data;
            continue;
          }

          if (!isRecord(event)) continue;
          if (event.type === 'error') {
            throw new Error(typeof event.error === 'string' ? event.error : 'Lỗi xử lý từ server AI.');
          }
          if (event.type === 'progress' && typeof event.message === 'string') {
            options.onProgress?.(event.message);
          }
          if (
            event.type === 'tool_request' &&
            Array.isArray(event.calls) &&
            isRecord(event.modelContent) &&
            Array.isArray(event.contentsUsed)
          ) {
            toolRequest = {
              calls: event.calls as GeminiToolCall[],
              modelContent: event.modelContent as { role: string; parts: unknown[] },
              contentsUsed: event.contentsUsed,
            };
          }
          if (typeof event.text === 'string') {
            onChunk(event.text);
            fullText += event.text;
          }
          if (event.type === 'sources') {
            citations = normalizeHealthAssistantCitations(event.citations);
            if (citations.length > 0) {
              onSources?.(citations);
            }
          }
        } else {
          onChunk(line);
          fullText += line;
        }
      }
    }
  } catch (streamError) {
    if (options.signal?.aborted) {
      throw streamError;
    }
    const errInfo = getRawErrorDetails(streamError);
    digitizationLogger.log('error', 'api_stream_read_error', `Lỗi đọc luồng Gemini (${endpoint}): ${errInfo.errorMessage}`, {
      requestId,
      endpoint,
      receivedLength: fullText.length,
      errorName: errInfo.errorName,
      errorMessage: errInfo.errorMessage,
      durationMs: Date.now() - requestStartedAt,
    }, Date.now() - requestStartedAt);
    throw streamError;
  }

  digitizationLogger.log('info', 'api_request_complete', 'Gemini stream đã kết thúc.', {
    requestId,
    endpoint,
    status: response.status,
    durationMs: Date.now() - requestStartedAt,
    citationCount: citations.length,
    answerLength: fullText.length,
  }, Date.now() - requestStartedAt);
  return { answer: fullText, citations, ...(toolRequest ? { toolRequest } : {}) };
}

function createIncrementalSafeChunkEmitter(onChunk: (chunk: string) => void) {
  let rawAccumulated = '';
  let emittedClean = '';

  const hasPendingTechIdPrefix = (text: string): boolean =>
    /(?:[ \t]*(?:\[[^\]]{0,64}|\((?:[ \t]*(?:id|source|sourceFileId|ref|event|file)[ \t]*[:=][ \t]*)?[^\)]{0,64}|(?:event|evt|member|local|source|drive|profile)_[a-z0-9_-]{0,40}|[0-9a-f]{8}(?:\s*-\s*[0-9a-f]{0,4}){0,4}))$/i.test(
      text,
    );

  const pushChunk = (rawChunk: string) => {
    if (!rawChunk) return;
    rawAccumulated += rawChunk;
    if (hasPendingTechIdPrefix(rawAccumulated)) return;
    const nextClean = sanitizeAssistantResponseText(rawAccumulated);
    if (nextClean.startsWith(emittedClean) && nextClean.length > emittedClean.length) {
      const delta = nextClean.slice(emittedClean.length);
      emittedClean = nextClean;
      onChunk(delta);
    }
  };

  const flush = (): string => {
    const finalClean = sanitizeAssistantResponseText(rawAccumulated);
    if (finalClean.startsWith(emittedClean) && finalClean.length > emittedClean.length) {
      const delta = finalClean.slice(emittedClean.length);
      emittedClean = finalClean;
      onChunk(delta);
    }
    return finalClean;
  };

  return {
    pushChunk,
    flush,
    hasEmitted: () => emittedClean.length > 0 || rawAccumulated.length > 0,
  };
}

export async function streamHealthAssistant(
  question: string,
  member: FamilyMember,
  profile: HealthProfile,
  onChunk: (chunk: string) => void,
  history: HealthAssistantHistoryMessage[] = [],
  onSources?: (citations: HealthAssistantCitation[]) => void,
  familyContexts: AssistantFamilyMemberContext[] = [],
  detailLevel: AssistantDetailLevel = 'balanced',
  documentReadNotices: string[] = [],
  options: HealthAssistantCallOptions = {},
): Promise<{ answer: string; citations: HealthAssistantCitation[] }> {
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error ? options.signal.reason : new DOMException('Aborted', 'AbortError');
  }

  const trace = aiTraceStore.startTrace({
    category: 'chat',
    operation: 'streamHealthAssistant',
    memberName: member.name,
    memberId: member.id,
    requestedModel: GEMINI_CHAT_MODEL,
    inputDetails: {
      questionText: question,
      detailLevel,
      conversationHistoryTurns: history.length,
      documentReadNoticeCount: documentReadNotices.length,
    },
  });

  const requestId = createApiRequestId();
  const retrievalQuestion = [
    ...history.slice(-4).map((message) => message.text),
    question,
  ].join(' ');
  await ensureHealthAssistantSearchIndex([
    { member, profile },
    ...familyContexts.slice(0, 5).map((context) => ({
      member: context.member,
      profile: context.profile,
    })),
  ]);
  const compactedProfile = compactProfileForAssistant(profile, retrievalQuestion, documentReadNotices);
  const compactedFamilyContexts = familyContexts.slice(0, 5).map((ctx) => ({
    member: ctx.member,
    profile: compactProfileForAssistant(
      ctx.profile,
      retrievalQuestion,
      documentReadNotices.filter((notice) => notice.startsWith(`${ctx.member.name}:`)),
    ),
  }));

  const runLookup =
    options.onLookupFamilyDetails ||
    createFallbackChatLookupHandler(member, profile, familyContexts);
  let lookupExecuted = false;
  let onLookupToolInvokedHook: (() => void) | undefined;

  const executeToolCalls = async (calls: GeminiToolCall[]): Promise<GeminiToolResponse[]> => {
    onLookupToolInvokedHook?.();
    const responses: GeminiToolResponse[] = [];
    for (const call of calls) {
      if (call.name === 'lookupFamilyHealthDetails') {
        options.onProgress?.('Đang tra cứu chi tiết toàn bộ hồ sơ...');
        const memberQuery = typeof call.args?.memberQuery === 'string' ? call.args.memberQuery : undefined;
        const topic =
          typeof call.args?.topic === 'string' && call.args.topic.trim()
            ? call.args.topic
            : question;
        const lookupResult = await runLookup({ memberQuery, topic });
        lookupExecuted = true;
        responses.push({
          ...(call.id ? { id: call.id } : {}),
          name: call.name,
          response: lookupResult,
        });
      } else {
        responses.push({
          ...(call.id ? { id: call.id } : {}),
          name: call.name,
          response: { found: false, reason: `Không hỗ trợ công cụ ${call.name}.` },
        });
      }
    }
    return responses;
  };

  if (!hasSufficientMatchedDataForQuestion(question, compactedProfile, compactedFamilyContexts)) {
    options.onProgress?.('Đang tra cứu chi tiết toàn bộ hồ sơ...');
    const preflightLookup = await runLookup({ topic: question });
    lookupExecuted = true;
    attachDetailedLookupWithinBudget(compactedProfile, preflightLookup);
  }

  let firstTokenEmitted = false;
  const instrumentedChunk = (chunk: string) => {
    if (!firstTokenEmitted && chunk.length > 0) {
      firstTokenEmitted = true;
      trace.addMilestone('first_token');
    }
    onChunk(chunk);
  };
  const instrumentedSources = (citations: HealthAssistantCitation[]) => {
    trace.addMilestone('sources_received', { citationCount: citations.length });
    onSources?.(citations);
  };

  const executeStreamAttempt = async (
    currentProfile: AssistantPromptProfile,
    emitChunk: (chunk: string) => void,
  ): Promise<{
    answer: string;
    citations: HealthAssistantCitation[];
    resolvedModel: string;
    transportMode: 'gateway_sse' | 'direct_sdk';
  }> => {
    const proxyEmitter = createIncrementalSafeChunkEmitter(emitChunk);

    try {
      let streamResult = await callGeminiStream(
        'ask-assistant',
        {
          question,
          member,
          profile: currentProfile,
          history,
          ...(compactedFamilyContexts.length > 0 ? { familyContexts: compactedFamilyContexts } : {}),
          ...(options.availableFamilyMembers?.length
            ? { availableFamilyMembers: options.availableFamilyMembers }
            : {}),
          detailLevel,
          enableLookupTool: true,
          ...(options.attachments?.length ? { attachments: options.attachments } : {}),
        },
        proxyEmitter.pushChunk,
        instrumentedSources,
        requestId,
        options,
      );

      let collectedCitations = [...streamResult.citations];
      for (
        let round = 0;
        round < 2 &&
        streamResult.toolRequest &&
        streamResult.toolRequest.calls.length > 0;
        round++
      ) {
        const reqPayload = streamResult.toolRequest;
        const toolResponses = await executeToolCalls(reqPayload.calls);
        const functionResponseParts = toolResponses.map((item) => ({
          functionResponse: {
            ...(item.id ? { id: item.id } : {}),
            name: item.name,
            response: item.response,
          },
        }));
        const nextPass = await callGeminiStream(
          'ask-assistant',
          {
            question,
            member,
            detailLevel,
            enableLookupTool: true,
            toolContinuation: {
              contents: [
                ...reqPayload.contentsUsed,
                reqPayload.modelContent,
                { role: 'user', parts: functionResponseParts },
              ],
              allowMoreTools: round === 0,
            },
          },
          proxyEmitter.pushChunk,
          (nextCitations) => {
            if (nextCitations.length > 0) {
              collectedCitations = nextCitations;
              instrumentedSources(nextCitations);
            }
          },
          requestId,
          options,
        );
        streamResult = {
          ...nextPass,
          citations: nextPass.citations.length > 0 ? nextPass.citations : collectedCitations,
        };
      }

      const flushedAnswer = proxyEmitter.flush();
      const finalAnswer = flushedAnswer || sanitizeAssistantResponseText(streamResult.answer);
      return {
        citations: streamResult.citations.length > 0 ? streamResult.citations : collectedCitations,
        answer: finalAnswer,
        resolvedModel: GEMINI_CHAT_MODEL,
        transportMode: 'gateway_sse',
      };
    } catch (error) {
      if (options.signal?.aborted || isRequestCancelledError(error, options.signal)) {
        throw error;
      }
      if (proxyEmitter.hasEmitted()) {
        const flushed = proxyEmitter.flush();
        trace.fail(error, { fullText: flushed });
        const cleaned = cleanErrorMessage(getRawErrorDetails(error).errorMessage);
        throw new Error(cleaned, { cause: error });
      }
      if (!shouldFallbackToDirectGemini(error)) {
        const rawInfo = getRawErrorDetails(error);
        const isUpstreamRateLimitOrTransient =
          /429|RESOURCE_EXHAUSTED|503|504|502|vượt hạn mức|hết quota|quá tải|giới hạn tần suất/i.test(rawInfo.errorMessage);
        digitizationLogger.log(
          isUpstreamRateLimitOrTransient ? 'warn' : 'error',
          'assistant_stream_error',
          `Trợ lý AI stream thất bại: ${rawInfo.errorMessage}`,
          {
            requestId,
            errorName: rawInfo.errorName,
            errorMessage: rawInfo.errorMessage,
          },
        );
        const cleaned = cleanErrorMessage(rawInfo.errorMessage);
        if (error instanceof Error && error.message === cleaned) throw error;
        throw new Error(cleaned, { cause: error });
      }

      trace.addMilestone(isNativeApkRuntime() ? 'direct_sdk_selected' : 'fallback_to_direct_sdk');
      const clientGeminiKeys = await getSharedGeminiKeysForRequest();
      if (clientGeminiKeys.length === 0) {
        throw new Error('Không kết nối được máy chủ AI và chưa có API key trong Tài nguyên AI để chạy trực tiếp.');
      }
      const requestContext = getOrCreateSharedGeminiRequestContext(clientGeminiKeys);
      digitizationLogger.log(
        isNativeApkRuntime() ? 'info' : 'warn',
        isNativeApkRuntime() ? 'api_direct_selected' : 'api_direct_fallback',
        isNativeApkRuntime()
          ? 'APK gọi chat stream trực tiếp qua Gemini SDK.'
          : 'Không có route backend; chuyển chat stream sang Gemini SDK trên thiết bị.',
        {
          requestId,
          endpoint: 'ask-assistant',
          keyCount: clientGeminiKeys.length,
        },
      );
      const normalizedHistory = normalizeHealthAssistantHistory(history);
      const promptFamilyContexts = toPromptFamilyContexts(compactedFamilyContexts);
      const extraMemberNames = Array.from(
        new Set([
          ...promptFamilyContexts.map((ctx) => ctx.memberName),
          ...(options.availableFamilyMembers?.map((item) => item.memberName) || []),
        ]),
      );
      if (createMedicalSearchQuery(question, member.name, extraMemberNames, normalizedHistory)) {
        options.onProgress?.('Đang tra cứu nguồn y khoa uy tín...');
      }
      const research = await researchHealthQuestionWithPool(question, member.name, {
        requestContext,
        requestId,
        signal: options.signal,
        extraMemberNames,
        history: normalizedHistory,
      });
      instrumentedSources(research.citations);
      const prompt = createHealthAssistantPrompt(
        question,
        member.name,
        currentProfile,
        normalizedHistory,
        research,
        promptFamilyContexts,
        detailLevel,
        options.availableFamilyMembers,
      );

      const directAttachmentParts = (options.attachments || [])
        .filter((a) => a.base64Data && a.mimeType)
        .map((a) => ({
          inlineData: {
            mimeType: a.mimeType,
            data: a.base64Data!,
          },
        }));
      const directAttachmentNotice =
        directAttachmentParts.length > 0
          ? `\n\n[TỆP ĐÍNH KÈM TỪ NGƯỜI DÙNG]: Người dùng có đính kèm ${directAttachmentParts.length} tệp tài liệu/hình ảnh (${(options.attachments || []).map((a) => a.name || 'tệp đính kèm').join(', ')}). Hãy phân tích kỹ các tệp đính kèm này kết hợp với hồ sơ y tế để giải đáp câu hỏi của người dùng.`
          : '';
      const directContents =
        directAttachmentParts.length > 0
          ? [{ text: prompt + directAttachmentNotice }, ...directAttachmentParts]
          : [{ text: prompt }];

      const directEmitter = createIncrementalSafeChunkEmitter(emitChunk);
      try {
        const { text, modelUsed } = await executeGeminiStreamWithPool(
          {
            task: 'assistant',
            contents: directContents,
            systemInstruction: HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
            tools: [{ functionDeclarations: HEALTH_CHAT_TOOL_DECLARATIONS }],
            onToolCall: executeToolCalls,
            clientGeminiKeys,
            requestContext,
            requestId,
            signal: options.signal,
            maxPoolPasses: 1,
          },
          directEmitter.pushChunk,
        );
        const flushedDirect = directEmitter.flush();
        const finalDirectAnswer = flushedDirect || sanitizeAssistantResponseText(text);
        return {
          answer: finalDirectAnswer,
          citations: research.citations,
          resolvedModel: modelUsed,
          transportMode: 'direct_sdk',
        };
      } catch (directStreamError) {
        if (options.signal?.aborted || isRequestCancelledError(directStreamError, options.signal)) {
          throw directStreamError;
        }
        if (directEmitter.hasEmitted()) {
          trace.fail(directStreamError, { fullText: directEmitter.flush() });
          throw directStreamError;
        }
        const streamErrInfo = getRawErrorDetails(directStreamError);
        digitizationLogger.log(
          'warn',
          'api_direct_non_stream_fallback',
          `Stream trực tiếp trên thiết bị lỗi (${streamErrInfo.errorMessage}); thử gọi non-stream.`,
          {
            requestId,
            errorName: streamErrInfo.errorName,
            errorMessage: streamErrInfo.errorMessage,
          },
        );
        const { text, modelUsed } = await executeGeminiWithPool({
          task: 'assistant',
          contents: directContents,
          systemInstruction: HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
          tools: [{ functionDeclarations: HEALTH_CHAT_TOOL_DECLARATIONS }],
          onToolCall: executeToolCalls,
          clientGeminiKeys,
          requestContext,
          requestId,
          signal: options.signal,
        });
        const cleanedText = sanitizeAssistantResponseText(text);
        if (cleanedText) emitChunk(cleanedText);
        return {
          answer: cleanedText,
          citations: research.citations,
          resolvedModel: modelUsed,
          transportMode: 'direct_sdk',
        };
      }
    }
  };

  try {
    let finalResult: {
      answer: string;
      citations: HealthAssistantCitation[];
      resolvedModel: string;
      transportMode: 'gateway_sse' | 'direct_sdk';
    };

    if (lookupExecuted) {
      finalResult = await executeStreamAttempt(compactedProfile, instrumentedChunk);
    } else {
      let probeBuffer = '';
      let released = false;
      onLookupToolInvokedHook = () => {
        if (!released) probeBuffer = '';
      };

      const bufferedChunk = (delta: string) => {
        if (!delta) return;
        if (released || lookupExecuted) {
          if (probeBuffer) {
            const toFlush = probeBuffer;
            probeBuffer = '';
            released = true;
            instrumentedChunk(toFlush);
          } else {
            released = true;
          }
          instrumentedChunk(delta);
          return;
        }
        probeBuffer += delta;
        if (probeBuffer.length >= 240 && !doesAssistantTextClaimNoData(probeBuffer)) {
          released = true;
          const toFlush = probeBuffer;
          probeBuffer = '';
          instrumentedChunk(toFlush);
        }
      };

      const firstPass = await executeStreamAttempt(compactedProfile, bufferedChunk);
      if (!lookupExecuted && !released && doesAssistantTextClaimNoData(firstPass.answer)) {
        probeBuffer = '';
        options.onProgress?.('Đang tra cứu toàn bộ hồ sơ để kiểm chứng lại...');
        const guardLookup = await runLookup({ topic: question });
        lookupExecuted = true;
        attachDetailedLookupWithinBudget(compactedProfile, guardLookup);
        finalResult = await executeStreamAttempt(compactedProfile, instrumentedChunk);
      } else {
        if (probeBuffer) {
          released = true;
          const toFlush = probeBuffer;
          probeBuffer = '';
          instrumentedChunk(toFlush);
        }
        finalResult = firstPass;
      }
    }

    trace.complete(
      {
        fullText: finalResult.answer,
        citationCount: finalResult.citations.length,
        citations: finalResult.citations,
      },
      {
        resolvedModel: finalResult.resolvedModel,
        transportMode: finalResult.transportMode,
      },
    );
    return {
      answer: finalResult.answer,
      citations: finalResult.citations,
    };
  } catch (error) {
    if (options.signal?.aborted || isRequestCancelledError(error, options.signal)) {
      trace.cancel('Người dùng đã hủy phản hồi trợ lý AI.');
      throw error;
    }
    const errInfo = getRawErrorDetails(error);
    const cleaned = cleanErrorMessage(errInfo.errorMessage);
    if (error instanceof Error && error.message === cleaned) {
      trace.fail(error);
      throw error;
    }
    trace.fail(error);
    throw new Error(cleaned, { cause: error });
  }
}

export async function analyzeComprehensiveHealth(
  member: FamilyMember,
  profile: HealthProfile,
  model: string = getPreferredAnalysisModel?.() || 'gemini-4-hydrogen',
  options: { signal?: AbortSignal; onProgress?: (message: string) => void } = {},
): Promise<{ result: AiDeepAnalysisResult; aiAnalysis: AiAnalysisBlock; modelUsed?: string }> {
  if (!isNarrativeSummaryCurrent(profile)) {
    throw new Error('Bản tóm tắt hồ sơ đã cũ hoặc chưa được lưu. Hãy cập nhật tóm tắt trước khi phân tích 4 lớp.');
  }

  const configuredSummaryModel = normalizeSummaryModelId(getPreferredSummaryModel?.()) || DEFAULT_SUMMARY_MODEL;
  const trace = aiTraceStore.startTrace({
    category: 'analysis',
    operation: 'analyze-comprehensive',
    memberName: member.name,
    memberId: member.id,
    requestedModel: model,
    summaryModel: configuredSummaryModel,
    inputDetails: {
      timelineEventCount: profile.timeline?.length ?? 0,
      metricsCount: Object.keys(profile.summary?.latestMetrics || {}).length,
      diagnosesCount: profile.summary?.latestDiagnoses?.length ?? 0,
      hasCurrentHealthSnapshot: Boolean((profile as any).currentHealthSnapshot),
      narrativeUpdatedAt: profile.summary?.narrativeUpdatedAt,
      dataUpdatedAt: profile.dataUpdatedAt,
      streaming: true,
    },
  });

  const getDuration = digitizationLogger.startTimer();
  digitizationLogger.log(
    'info',
    'deep_analysis_start',
    `Bắt đầu phân tích y khoa chuyên sâu 4 lớp (${model}) cho ${member.name} (${profile.timeline?.length ?? 0} sự kiện)`,
    {
      memberId: member.id,
      model,
      summaryModel: configuredSummaryModel,
      eventCount: profile.timeline?.length ?? 0,
      metricsCount: Object.keys(profile.summary?.latestMetrics || {}).length,
      streaming: true,
    },
  );

  try {
    const compactedProfile = compactProfileForDeepDive(profile);
    const compactedJsonLength = JSON.stringify(compactedProfile).length;
    trace.addMilestone('compact_profile', {
      events: compactedProfile.timeline?.length ?? 0,
      metrics: Object.keys(compactedProfile.summary?.latestMetrics || {}).length,
      compactedJsonBytes: compactedJsonLength,
    });

    const wrappedOptions = {
      ...options,
      onProgress: (msg: string) => {
        trace.addMilestone('progress', { message: msg });
        options.onProgress?.(msg);
      },
      onAttempt: (attempt: GeminiAttemptTelemetry) => {
        trace.recordAttempt(attempt);
      },
      onInputDetails: (details: { promptCharacterCount?: number }) => {
        trace.setInputDetails({
          ...details,
          compactedJsonBytes: compactedJsonLength,
        });
      },
      onFirstChunk: (info: { model: string; projectId: string; ttftMs: number; firstChunkLength: number }) => {
        trace.addMilestone('first_token', info);
      },
    };

    const data = await callGemini<{
      success: boolean;
      result: AiDeepAnalysisResult;
      aiAnalysis?: AiAnalysisBlock;
      modelUsed?: string;
      promptCharacterCount?: number;
      responseCharacterCount?: number;
    }>(
      'analyze-comprehensive',
      {
        member,
        profile: compactedProfile,
        model,
        stream: true,
      },
      wrappedOptions,
    );

    const rawResult: Record<string, unknown> = isRecord(data?.result) ? data.result : {};
    const normalized = normalizeComprehensiveAnalysisPayload({ result: rawResult }, member.name);
    const finalModel = data.modelUsed || model;
    const result: AiDeepAnalysisResult = {
      ...normalized.result,
      analyzedAt:
        typeof rawResult.analyzedAt === 'string' && Number.isFinite(Date.parse(rawResult.analyzedAt))
          ? rawResult.analyzedAt
          : new Date().toISOString(),
      modelUsed: finalModel,
    };
    const aiAnalysis: AiAnalysisBlock = {
      ...normalized.aiAnalysis,
      modelUsed: finalModel,
    };

    const durationMs = getDuration();
    digitizationLogger.log(
      'info',
      'deep_analysis_complete',
      `Phân tích y khoa 4 lớp hoàn tất trong ${durationMs}ms bằng ${finalModel}. Điểm: ${result.healthScore}/100 (${result.riskLevel}), Cảnh báo: ${result.roadmap.criticalAlerts.length}, Chuyên khoa: ${result.roadmap.specialistReferrals.length}, Xu hướng: ${result.velocityTrends.length}`,
      {
        durationMs,
        modelUsed: finalModel,
        summaryModel: configuredSummaryModel,
        healthScore: result.healthScore,
        riskLevel: result.riskLevel,
        pillarScores: result.scoreBreakdown
          ? {
              clinicalData: result.scoreBreakdown.clinicalData.score,
              diseaseBurden: result.scoreBreakdown.diseaseBurden.score,
              trajectoryAndPrevention: result.scoreBreakdown.trajectoryAndPrevention.score,
            }
          : undefined,
        promptCharacterCount: data.promptCharacterCount,
        responseCharacterCount: data.responseCharacterCount,
        criticalAlertsCount: result.roadmap.criticalAlerts.length,
        specialistCount: result.roadmap.specialistReferrals.length,
        velocityTrendsCount: result.velocityTrends.length,
        chronicSurveillanceCount: result.chronicSurveillance.length,
      },
      durationMs,
    );

    trace.complete({
      healthScore: result.healthScore,
      riskLevel: result.riskLevel,
      pillarScores: result.scoreBreakdown
        ? {
            clinicalData: result.scoreBreakdown.clinicalData.score,
            diseaseBurden: result.scoreBreakdown.diseaseBurden.score,
            trajectoryAndPrevention: result.scoreBreakdown.trajectoryAndPrevention.score,
          }
        : undefined,
      criticalAlertsCount: result.roadmap.criticalAlerts.length,
      specialistReferralsCount: result.roadmap.specialistReferrals.length,
      velocityTrendsCount: result.velocityTrends.length,
      chronicSurveillanceCount: result.chronicSurveillance.length,
      responseCharacterCount: data.responseCharacterCount ?? result.overallAssessment.length,
      fullText: result.overallAssessment,
    }, {
      resolvedModel: finalModel,
      transportMode: isNativeApkRuntime() ? 'direct_sdk' : 'gateway_sse',
    });

    return {
      result,
      aiAnalysis,
      modelUsed: finalModel,
    };
  } catch (error) {
    const durationMs = getDuration();
    if (isRequestCancelledError(error, options.signal)) {
      digitizationLogger.log(
        'warn',
        'deep_analysis_cancelled',
        `Đã dừng phân tích chuyên sâu cho ${member.name}.`,
        { memberId: member.id, model },
        durationMs,
      );
      trace.cancel(`Đã dừng phân tích chuyên sâu cho ${member.name}.`);
      throw error;
    }
    const errInfo = getRawErrorDetails(error);
    digitizationLogger.log(
      'error',
      'deep_analysis_error',
      `Lỗi phân tích chuyên sâu cho ${member.name}: ${errInfo.errorMessage}`,
      { memberId: member.id, model, errorName: errInfo.errorName, errorMessage: errInfo.errorMessage },
      durationMs,
    );
    trace.fail(error);
    throw error;
  }
}

async function fileToBase64(file: File): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') {
          reject(new Error('Không thể đọc dữ liệu tệp.'));
          return;
        }
        const base64 = reader.result.split(',')[1] || '';
        resolve(base64);
      };
      reader.onerror = () => reject(new Error('Lỗi khi đọc tệp dữ liệu.'));
      reader.readAsDataURL(file);
    });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function normalizeExtractedEvent(value: Record<string, unknown>, fileName?: string): Partial<HealthEvent> {
  const medications: Medication[] = Array.isArray(value.medications)
    ? value.medications.flatMap((item) => {
        if (!isRecord(item) || typeof item.name !== 'string' || !item.name.trim()) return [];
        return [
          {
            name: item.name.trim(),
            dosage: optionalString(item.dosage),
            quantity: optionalString(item.quantity),
            frequency: optionalString(item.frequency),
            timing: optionalString(item.timing),
            duration: optionalString(item.duration),
            instructions: optionalString(item.instructions),
          },
        ];
      })
    : [];

  const parseScalarAndUnit = (rawValInput: unknown, rawUnitInput: unknown): { value: number | string; unit: string } | undefined => {
    let unit = optionalString(rawUnitInput) || '';
    if (typeof rawValInput === 'number' && Number.isFinite(rawValInput)) {
      return { value: rawValInput, unit };
    }
    if (typeof rawValInput !== 'string') return undefined;
    const rawVal = rawValInput.trim();
    if (!rawVal) return undefined;

    const comparatorMatch = rawVal.match(
      /^([><]=?)\s*(-?\d+(?:[.,]\d+)?)(?:\s+([a-zA-Zµμ/%^0-9]+(?:\/[a-zA-Zµμ0-9^]+)?))?$/,
    );
    if (comparatorMatch) {
      if (!unit && comparatorMatch[3] && !/^[HLhl*]+$/.test(comparatorMatch[3])) {
        unit = comparatorMatch[3].trim();
      }
      return { value: `${comparatorMatch[1]} ${comparatorMatch[2].replace(',', '.')}`, unit };
    }

    const numericMatch = rawVal.match(/^(-?\d+(?:[.,]\d+)?)\s*([a-zA-Zµμ/%^0-9]+(?:\/[a-zA-Zµμ0-9^]+)?)?$/);
    if (numericMatch) {
      const parsed = Number(numericMatch[1].replace(',', '.'));
      if (Number.isFinite(parsed)) {
        if (!unit && numericMatch[2] && !/^[HLhl*]+$/.test(numericMatch[2])) {
          unit = numericMatch[2].trim();
        }
        return { value: parsed, unit };
      }
    }
    return { value: rawVal, unit };
  };

  const metrics: HealthMetric[] = Array.isArray(value.metrics)
    ? value.metrics.flatMap((item) => {
        if (!isRecord(item) || typeof item.name !== 'string' || !item.name.trim()) return [];
        const parsedPrimary = parseScalarAndUnit(item.value, item.unit);
        if (!parsedPrimary) return [];
        const parsedSecondary =
          item.secondaryValue !== undefined
            ? parseScalarAndUnit(item.secondaryValue, item.secondaryUnit)
            : undefined;
        const category = optionalString(item.category);
        const interpretationNote = optionalString(item.interpretationNote);
        const metricOut: HealthMetric = sanitizeMetricCrossColumnLeak({
          ...(category ? { category } : {}),
          name: item.name.trim(),
          standardKey: optionalString(item.standardKey),
          value: parsedPrimary.value,
          unit: parsedPrimary.unit,
          ...(parsedSecondary ? { secondaryValue: parsedSecondary.value } : {}),
          ...(parsedSecondary?.unit ? { secondaryUnit: parsedSecondary.unit } : {}),
          refRange: optionalString(item.refRange),
          status: optionalString(item.status),
          ...(interpretationNote ? { interpretationNote } : {}),
          ...(typeof item.needsAttention === 'boolean' ? { needsAttention: item.needsAttention } : {}),
        });
        return [metricOut];
      })
    : [];

  const imagingResults: ImagingResult[] = Array.isArray(value.imagingResults)
    ? value.imagingResults.flatMap((item) => {
        if (!isRecord(item)) return [];
        const modality = optionalString(item.modality) || '';
        const findings = optionalString(item.findings) || '';
        const conclusion = optionalString(item.conclusion) || '';
        if (!modality && !findings && !conclusion) return [];
        return [{ modality, findings, conclusion }];
      })
    : [];

  const vaccinations: VaccinationRecord[] = Array.isArray(value.vaccinations)
    ? value.vaccinations.flatMap((item) => {
        if (!isRecord(item) || typeof item.vaccineName !== 'string' || !item.vaccineName.trim()) return [];
        return [{
          vaccineName: item.vaccineName.trim(),
          targetDisease: optionalString(item.targetDisease),
          doseNumber: typeof item.doseNumber === 'string' || typeof item.doseNumber === 'number'
            ? item.doseNumber
            : undefined,
          lotNumber: optionalString(item.lotNumber),
          manufacturer: optionalString(item.manufacturer),
          injectionSite: optionalString(item.injectionSite),
          administeredDate: optionalString(item.administeredDate) || '',
          nextDoseDate: optionalString(item.nextDoseDate) || null,
          reactionNotes: optionalString(item.reactionNotes),
        }];
      })
    : [];
  const hospitalization: HospitalizationRecord | undefined = cleanHospitalizationRecord(value.hospitalization);
  const eventType = classifyHealthEventType(value as Partial<HealthEvent> & Record<string, unknown>, fileName);
  const adviceText = optionalString(value.advice);
  const notesText = optionalString(value.notes);
  const recommendations = Array.isArray(value.recommendations)
    ? value.recommendations
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : undefined;
  const rawPageTexts = Array.isArray(value.pageTexts)
    ? value.pageTexts.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : Array.isArray(value.contentIndexPages)
      ? value.contentIndexPages.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];
  const joinedPageText = rawPageTexts.join('\f');
  const sourceMeasuredBp = joinedPageText
    ? extractBloodPressureFromLabeledText(joinedPageText)
    : undefined;

  const rawExamBp = isRecord(value.physicalExam) ? optionalString(value.physicalExam.bp_mmHg) : undefined;
  const rawVitalsBp = isRecord(value.vitals) ? optionalString(value.vitals.bloodPressure) : undefined;
  const hasOtherPhysicalExamVitals = Boolean(
    (isRecord(value.physicalExam) &&
      (typeof value.physicalExam.height_cm === 'number' ||
        typeof value.physicalExam.weight_kg === 'number' ||
        typeof value.physicalExam.pulse_bpm === 'number' ||
        typeof value.physicalExam.temperature_c === 'number' ||
        typeof value.physicalExam.spo2_percent === 'number')) ||
      (isRecord(value.vitals) &&
        (typeof value.vitals.heightCm === 'number' ||
          typeof value.vitals.weightKg === 'number' ||
          typeof value.vitals.pulseBpm === 'number')),
  );
  const bpAdviceCheckContext = {
    advice: adviceText,
    recommendations,
    notes: notesText,
    extraSourceText: joinedPageText || undefined,
    type: eventType,
    sourceMeasuredBp,
    hasSourcePages: joinedPageText.trim().length > 0,
    hasOtherPhysicalExamVitals,
  };

  const sanitizedExamBp =
    rawExamBp && !isAdviceLeakedBloodPressure(rawExamBp, bpAdviceCheckContext) ? rawExamBp : undefined;
  const sanitizedVitalsBp =
    rawVitalsBp && !isAdviceLeakedBloodPressure(rawVitalsBp, bpAdviceCheckContext) ? rawVitalsBp : null;

  const filteredMetrics = metrics.filter((metric) => {
    const label = `${metric.standardKey || ''} ${metric.name}`
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, 'd')
      .toLowerCase();
    const isBpMetric =
      label.includes('huyet ap') || label.includes('blood pressure') || /\bbp\b/.test(label);
    if (!isBpMetric) return true;
    if (isAdviceOrGoalText(metric.name)) return false;
    const rawVal = String(metric.value ?? '');
    if (isBloodPressureRangeOrGoalString(rawVal)) return false;
    return !isAdviceLeakedBloodPressure(rawVal, bpAdviceCheckContext);
  });

  const rawPhysicalExam = isRecord(value.physicalExam)
    ? {
        height_cm: typeof value.physicalExam.height_cm === 'number' ? value.physicalExam.height_cm : undefined,
        weight_kg: typeof value.physicalExam.weight_kg === 'number' ? value.physicalExam.weight_kg : undefined,
        bmi: typeof value.physicalExam.bmi === 'number' ? value.physicalExam.bmi : undefined,
        bp_mmHg: sanitizedExamBp,
        pulse_bpm: typeof value.physicalExam.pulse_bpm === 'number' ? value.physicalExam.pulse_bpm : undefined,
        temperature_c: typeof value.physicalExam.temperature_c === 'number'
          ? value.physicalExam.temperature_c
          : undefined,
        spo2_percent: typeof value.physicalExam.spo2_percent === 'number'
          ? value.physicalExam.spo2_percent
          : undefined,
        respiratory_rate_per_min: typeof value.physicalExam.respiratory_rate_per_min === 'number'
          ? value.physicalExam.respiratory_rate_per_min
          : undefined,
        classification: optionalString(value.physicalExam.classification),
      }
    : undefined;
  const physicalExam =
    rawPhysicalExam && Object.values(rawPhysicalExam).some((item) => item !== undefined)
      ? rawPhysicalExam
      : undefined;

  const rawPatientInfoName = optionalString(value.patientInfo && isRecord(value.patientInfo) ? value.patientInfo.name : undefined);
  const cleanedPatientInfoName = rawPatientInfoName
    ? sanitizeOcrPatientName(rawPatientInfoName) || rawPatientInfoName
    : undefined;
  const patientInfo: PatientMetadata | undefined = isRecord(value.patientInfo)
    ? {
        ...(cleanedPatientInfoName ? { name: cleanedPatientInfoName } : {}),
        ...(optionalString(value.patientInfo.birthDate) ? { birthDate: optionalString(value.patientInfo.birthDate) } : {}),
        ...(optionalString(value.patientInfo.gender) ? { gender: optionalString(value.patientInfo.gender) } : {}),
        ...(optionalString(value.patientInfo.fileId) ? { fileId: optionalString(value.patientInfo.fileId) } : {}),
        ...(optionalString(value.patientInfo.idNumber) ? { idNumber: optionalString(value.patientInfo.idNumber) } : {}),
        ...(optionalString(value.patientInfo.address) ? { address: optionalString(value.patientInfo.address) } : {}),
      }
    : undefined;

  const labMetadata: LabMetadata | undefined = isRecord(value.labMetadata)
    ? {
        ...(optionalString(value.labMetadata.facility) ? { facility: optionalString(value.labMetadata.facility) } : {}),
        ...(optionalString(value.labMetadata.doctorName) ? { doctorName: optionalString(value.labMetadata.doctorName) } : {}),
        ...(optionalString(value.labMetadata.registrationTime) ? { registrationTime: optionalString(value.labMetadata.registrationTime) } : {}),
        ...(optionalString(value.labMetadata.samplingTime) ? { samplingTime: optionalString(value.labMetadata.samplingTime) } : {}),
        ...(optionalString(value.labMetadata.receiptTime) ? { receiptTime: optionalString(value.labMetadata.receiptTime) } : {}),
        ...(optionalString(value.labMetadata.reportTime) ? { reportTime: optionalString(value.labMetadata.reportTime) } : {}),
        ...(Array.isArray(value.labMetadata.analyzerDevices)
          ? {
              analyzerDevices: value.labMetadata.analyzerDevices
                .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
                .map((d) => d.trim()),
            }
          : {}),
      }
    : undefined;

  const vitals: VitalsSnapshot | undefined = isRecord(value.vitals)
    ? {
        bloodPressure: sanitizedVitalsBp,
        heightCm: typeof value.vitals.heightCm === 'number' && Number.isFinite(value.vitals.heightCm) ? value.vitals.heightCm : null,
        weightKg: typeof value.vitals.weightKg === 'number' && Number.isFinite(value.vitals.weightKg) ? value.vitals.weightKg : null,
        ...(typeof value.vitals.pulseBpm === 'number' && Number.isFinite(value.vitals.pulseBpm)
          ? { pulseBpm: value.vitals.pulseBpm }
          : {}),
        ...(typeof value.vitals.bmi === 'number' && Number.isFinite(value.vitals.bmi)
          ? { bmi: value.vitals.bmi }
          : {}),
        ...(typeof value.vitals.temperatureC === 'number' && Number.isFinite(value.vitals.temperatureC)
          ? { temperatureC: value.vitals.temperatureC }
          : {}),
        ...(typeof value.vitals.spo2Percent === 'number' && Number.isFinite(value.vitals.spo2Percent)
          ? { spo2Percent: value.vitals.spo2Percent }
          : {}),
        ...(typeof value.vitals.respiratoryRatePerMin === 'number' &&
        Number.isFinite(value.vitals.respiratoryRatePerMin)
          ? { respiratoryRatePerMin: value.vitals.respiratoryRatePerMin }
          : {}),
      }
    : undefined;

  return {
    title: optionalString(value.title),
    documentIssuedDate: isIsoDate(value.documentIssuedDate) ? value.documentIssuedDate : undefined,
    date: isIsoDate(value.date) ? value.date : undefined,
    type: eventType,
    facility: optionalString(value.facility),
    doctorName: optionalString(value.doctorName),
    customCategory: optionalString(value.customCategory),
    ...(patientInfo && Object.keys(patientInfo).length > 0 ? { patientInfo } : {}),
    ...(labMetadata && Object.keys(labMetadata).length > 0 ? { labMetadata } : {}),
    ...(vitals ? { vitals } : {}),
    physicalExam,
    diagnoses: Array.isArray(value.diagnoses)
      ? value.diagnoses
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      : [],
    medications,
    metrics: filteredMetrics,
    imagingResults,
    vaccinations,
    hospitalization,
    ...(recommendations && recommendations.length > 0 ? { recommendations } : {}),
    advice: adviceText,
    nextFollowUp: isIsoDate(value.nextFollowUp) ? value.nextFollowUp : undefined,
    expectedResultDate: optionalString(value.expectedResultDate),
    expectedResultDescription: optionalString(value.expectedResultDescription),
    notes: notesText,
    patientName: optionalString(value.patientName),
    patientBirthDate: optionalString(value.patientBirthDate),
    patientGender: optionalString(value.patientGender),
    extractedData:
      isRecord(value.extractedData) && isJsonRecord(value.extractedData)
        ? (value.extractedData as Record<string, JsonValue>)
        : undefined,
  };
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isJsonRecord(value: Record<string, unknown>): boolean {
  const isJson = (item: unknown): item is JsonValue => {
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (Array.isArray(item)) return item.every(isJson);
    if (isRecord(item)) return Object.values(item).every(isJson);
    return false;
  };
  return Object.values(value).every(isJson);
}
