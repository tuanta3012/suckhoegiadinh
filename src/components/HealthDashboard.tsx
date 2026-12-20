import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  AudioLines,
  BookOpenText,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  ExternalLink,
  FileHeart,
  FileStack,
  Download,
  FileText,
  FileUp,
  FolderHeart,
  FolderOpen,
  FolderSync,
  GitMerge,
  Hand,
  HeartPulse,
  LayoutGrid,
  KeyRound,
  LoaderCircle,
  LogIn,
  LogOut,
  Mail,
  Mic,
  MicOff,
  MoreVertical,
  Paperclip,
  Pencil,
  PhoneOff,
  Pill,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Stethoscope,
  Trash2,
  Type,
  User,
  UserPlus,
  Users,
  VolumeX,
  ChevronRight,
  X,
  Zap,
} from 'lucide-react';
import { App as CapacitorApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import {
  Camera as CapacitorCamera,
  CameraDirection,
  CameraResultType,
  CameraSource,
} from '@capacitor/camera';
import { Capacitor } from '@capacitor/core';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppUpdateModal } from './AppUpdateModal';
import { AiResourcesModal } from './AiResourcesModal';
import { useAppUpdate } from '../hooks/useAppUpdate';
import { AppLogo } from './AppLogo';
import { FontSizeModal } from './FontSizeModal';
import { AiDeepAnalysisCard } from './AiDeepAnalysisCard';
import { MemberEditModal, type EditableFamilyMember } from './MemberEditModal';
import { TimelineEventEditModal } from './TimelineEventEditModal';
import { MultiPageCaptureModal } from './MultiPageCaptureModal';
import { UnresolvedSubjectModal } from './UnresolvedSubjectModal';
import HealthMetricsChart from './HealthMetricsChart';
import { MenstrualCycleCard } from './MenstrualCycleCard';
import { MedicationReminderCard } from './MedicationReminderCard';
import { buildCycleSummaryForAi, sortCyclesDesc } from '../utils/menstrualCycleService';
import type {
  FamilyMember,
  HealthEvent,
  HealthProfile,
  HealthSource,
  HealthSummary,
  JsonValue,
  MedicationOverride,
  MedicationScheduleSettings,
  MenstrualCycleEntry,
  MenstrualCycleSettings,
} from '../types';
import {
  addDriveFamilyMember,
  clearWorkspaceCache,
  createHealthWorkspace,
  deleteDriveFamilyMember,
  deleteHealthWorkspaceFolder,
  downloadDriveFile,
  fetchWorkspaceSyncVersionSnapshot,
  flushPendingHealthProfileSaves,
  findExistingHealthWorkspace,
  isLocalFolderId,
  isMissingWorkspaceError,
  loadSharedAiResources,
  materializeLocalDriveMember,
  reconcileOrphanRawFilesForWorkspace,
  syncHealthWorkspaceMemberAssignments,
  WorkspaceSharingSyncError,
  type HealthDriveWorkspace,
  openAssignedHealthWorkspace,
  openHealthWorkspace,
  loadHealthProfile,
  listRawFiles,
  moveDriveFileToMember,
  renameRawHealthFile,
  saveHealthProfile,
  saveSharedAiResources,
  trashOrUnlinkDriveFile,
  deleteOrUnlinkDriveFile,
  restoreTrashedDriveFile,
  updateDriveFamilyMember,
  uploadRawHealthFile,
  type DriveFile,
  type TrashDriveFileOutcome,
} from '../utils/healthDriveService';
import { cleanupWorkspaceDuplicates } from '../utils/workspaceAuditService';
import {
  getSignedInGoogleEmail,
  getValidGoogleAccessToken,
  isGoogleTokenValid,
  trySilentRefresh,
} from '../utils/googleDriveService';
import {
  deleteLocalSource,
  fileFromLocalSource,
  fileFromPendingUpload,
  localSyncOutbox,
  supportsDurableOfflineQueue,
  type PendingProfileSave,
  type PendingUpload,
} from '../utils/localSyncOutbox';
import {
  completeMemberDeletion,
  queueMemberDeletion,
  readPendingMemberDeletions,
} from '../utils/pendingMemberDeletions';
import {
  getWorkspaceMemberRole,
  findMemberForEmail,
  prioritizeMemberForEmail,
} from '../utils/memberOrdering';
import {
  cleanHospitalizationRecord,
  hasMeaningfulHospitalization,
  HEALTH_EVENT_TYPES,
} from '../utils/healthEventType';
import {
  addHealthSource,
  auditProfileAnomalies,
  createHealthProfile,
  digitizeHealthSource,
  mergeDuplicateMemberProfiles,
  mergeHealthProfiles,
  mergeHealthSourceContributions,
  parseHealthProfile,
  compareHealthSourceRetention,
  getProfileDataUpdatedAt,
  isNarrativeSummaryCurrent,
  removeHealthSource,
  removeHealthSourceContribution,
  summarizeTimeline,
  updateTimelineEventInProfile,
  upsertDeletionTombstones,
} from '../utils/healthProfile';
import { createNarrativeSummarySourceSnapshot } from '../utils/deepDiveDataPrep';
import {
  buildHealthMetricChartData,
  buildMenstrualDaysChartData,
  extractOverviewHealthMetricOptions,
  formatUnifiedMetricForDisplay,
  getHealthMetricBasicDescription,
  getHealthMetricDisplayName,
  getHealthMetricRangeStatus,
  isVitalOverviewMetricKey,
  MENSTRUAL_DAYS_KEY,
  partitionHealthMetricsForDisplay,
  resolveHealthMetricDisplayInfo,
} from '../utils/healthMetricService';
import { standardizeMetricKey } from '../utils/healthRecordService';
import { calculateCycleMetrics, DEFAULT_CYCLE_LENGTH } from '../utils/menstrualCycleService';
import {
  analyzeComprehensiveHealth,
  cleanErrorMessage,
  extractHealthEventWithProgress,
  isOcrCancelledError,
  refineAndOrganizeMemberData,
  streamHealthAssistant,
  summarizeHealthProfile,
  type AssistantDetailLevel,
  type AssistantFamilyMemberContext,
  type ExtractionProgressUpdate,
} from '../utils/geminiService';
import {
  compactHealthAssistantHistory,
  findReferencedFamilyMembers,
  isMenstrualHealthQuery,
  type HealthAssistantCitation,
} from '../utils/healthAssistantContext';
import {
  loadChatHistory,
  saveChatHistory,
  clearChatHistory,
  type ChatAttachment,
  type ChatMessage,
} from '../utils/healthAssistantChatHistory';
import { ensureHealthAssistantSearchIndex } from '../utils/healthAssistantRetrieval';
import {
  acquireScreenWakeLock,
  shouldKeepScreenAwakeForTasks,
} from '../utils/screenWakeLock';
import {
  startLiveVoiceSession,
  type LiveVoiceSessionController,
} from '../utils/geminiLiveService';
import {
  compactVoiceProfile,
  executeFamilyHealthLookup,
  mergeVoiceTranscriptFragment,
  resolveLookupTargetMember,
  sanitizeVoiceTranscriptText,
  type VoiceConnectionState,
  type VoiceMicMode,
  type VoiceSessionContextPayload,
} from '../utils/healthVoiceAssistant';
import { prepareHealthAssistantProfiles } from '../utils/healthAssistantDocumentReader';
import { parseAssistantMessageLinks } from '../utils/assistantMessageLinks';
import { parseAssistantMessageBlocks, sanitizeAssistantResponseText } from '../utils/assistantMessageFormatting';
import { DigitizationProgressTrackerModal, type TrackerStep } from './DigitizationProgressTrackerModal';
import { getPdfPageCount } from '../utils/pdfPageBatches';
import { RawFilesManagerModal } from './RawFilesManagerModal';
import { GoogleCalendarSyncModal } from './GoogleCalendarSyncModal';
import {
  computeFileFingerprint,
  consolidateTimelineEvents,
  areSourceEventsSafelyContained,
  detectDuplicateFile,
  detectCrossMemberDuplicateFile,
  detectDuplicateEvent,
  isStructuredEventSafelyContained,
  cleanAndDeduplicateEventData,
  mergeHealthEvents,
  preserveOrganizedEventClinicalData,
} from '../utils/deduplicationService';
import {
  compareDocumentContainment,
  createDocumentContentIndex,
  hasCompleteDocumentPageCoverage,
  isDocumentSafelyContained,
} from '../utils/documentContainment';
import {
  clearOcrRecoveryJobs,
  readOcrRecoveryJobs,
  removeOcrRecoveryJob,
  upsertOcrRecoveryJob,
  type OcrRecoveryJob,
} from '../utils/ocrRecoveryStorage';
import {
  sanitizeMetricName,
} from '../utils/healthRecordService';
import {
  canRunBackgroundSyncTask,
  computeTopBarSyncStatus,
  getPendingWorkspaceProfileMembers,
  hasPendingWorkspaceProfileSync,
  isHeavyAiTaskRunning,
} from '../utils/backgroundSyncGate';
import {
  listHealthWorkspaceAssignments,
  readHealthWorkspaceAssignment,
  subscribeHealthWorkspaceAssignments,
  unregisterHealthWorkspace,
} from '../utils/workspaceShareRelay';
import { useConfirmDialog } from '../context/ConfirmDialogContext';
import { isDriveAuthExpiredNotice, isUpstreamQuotaOrTransientNotice } from '../context/ToastContext';
import { digitizationLogger, type DigitizationLogEntry } from '../utils/digitizationLogger';
import { buildApiUrl } from '../utils/apiConfig';
import {
  getPreferredAnalysisModel,
  getPreferredSummaryModel,
  getSharedGeminiKeys,
  setPreferredAnalysisModel,
  setPreferredSummaryModel,
  setSharedGeminiKeys,
  trackSharedGeminiKeysLoad,
} from '../utils/geminiSharedResources';
import {
  formatAnalysisModelShortLabel,
} from '../utils/geminiModels';
import { clearLegacyHealthDemoData } from '../utils/legacyHealthDemo';
import { compressImageIfNeeded } from '../utils/imageCompressor';
import { compressPdfIfNeeded } from '../utils/pdfCompressor';
import { auth } from '../utils/googleDriveService';
import { formatDateVN, formatTimeVN, normalizeVietnameseProperName } from '../utils/formatters';
import { createOcrDocumentFileName, makeUniqueFileName } from '../utils/documentFileName';
import {
  doesMetricMatchTimelineKeyword,
  filterTimelineEvents,
} from '../utils/healthTimelineFilter';
import { distillHealthEventForDisplay } from '../utils/timelineDisplayFilter';
import { DatePickerVN } from './DatePickerVN';
import { HighlightedKeywordText } from './HighlightedKeywordText';
import {
  OCR_BUFFER_MEMBER_NAME,
  excludeOcrBufferMembers,
  findDuplicateFamilyMemberPairs,
  findMemberByOcrPatientName,
  findOcrBufferMember,
  findProbableDuplicateMembersForInput,
  hasSameNameMemberConflict,
  isOcrBufferMember,
  isOcrBufferMemberName,
  isOcrSubjectMatchedToMember,
  isRecognizablePatientName,
  normalizeNameTokens,
  sanitizeOcrPatientName,
  shouldReuseEmptyOcrPlaceholder,
  type DuplicateMemberPair,
} from '../utils/ocrSubjectRouting';
import {
  updateBatchNotificationProgress,
  updateBatchNotificationComplete,
  requestNotificationPermission,
  scheduleFollowUpNotifications,
  scheduleMedicationNotifications,
  scheduleMenstrualNotification,
} from '../utils/backgroundNotificationService';
import {
  applyMedicationOverrideUpdate,
  buildDailyMedicationSchedule,
  buildDoseKey,
  hasVisibleMedicationSchedule,
} from '../utils/medicationReminderService';
import {
  buildFollowUpDismissKey,
  filterVisibleFollowUpReminders,
  formatFollowUpConditions,
  getFollowUpRemindersForSignedInMember,
  readDismissedFollowUpKeys,
  saveDismissedFollowUpKeys,
} from '../utils/followUpReminders';
import {
  CalendarApiDisabledError,
  CalendarPermissionError,
  collectFutureFollowUpsForMember,
  executePrimaryCalendarSync,
  previewPrimaryCalendarSync,
} from '../utils/googleCalendarSyncService';
import {
  BackPriority,
  dispatchBackAction,
  evaluateHorizontalGesture,
  hasActiveBackHandlers,
  shouldIgnoreHorizontalSwipeStart,
  useBackHandler,
} from '../utils/backNavigation';
import {
  cameraPhotoToFile,
  finalizeCapturedCameraPages,
  processMlKitScanResultToFile,
  resolveQuickActionTargetLabel,
  type CapturedPageItem,
} from '../utils/cameraDocumentBundle';
import {
  DocumentScanner,
  isMlKitScannerCancelledError,
  isMlKitScannerUnavailableError,
  type DocumentScanMode,
  type DocumentScanResult,
} from '../plugins/documentScanner';
export type DashboardTab = 'overview' | 'timeline' | 'assistant' | 'family';
export type AutoCalendarSyncOutcome =
  | {
      status: 'synced';
      created: number;
      updated: number;
      deleted: number;
      unchanged: number;
      failed: number;
    }
  | { status: 'skipped' }
  | { status: 'no_member' }
  | { status: 'permission_required'; message: string }
  | { status: 'api_disabled'; message: string }
  | { status: 'error'; message: string };
const DASHBOARD_TAB_ORDER: DashboardTab[] = ['overview', 'timeline', 'assistant', 'family'];

function consolidateProfileWithTombstones(
  profile: HealthProfile,
  now = new Date().toISOString(),
): {
  profile: HealthProfile;
  mergedCount: number;
  absorbedEventIds: string[];
  mergedEventIdMap: Record<string, string>;
} {
  const { timeline, mergedCount, absorbedEventIds, mergedEventIdMap } =
    consolidateTimelineEvents(profile.timeline);
  if (mergedCount === 0 && absorbedEventIds.length === 0) {
    return { profile, mergedCount: 0, absorbedEventIds: [], mergedEventIdMap: {} };
  }
  const tombstones = absorbedEventIds.map((id) => ({ id, deletedAt: now }));
  const updatedSources = profile.sources.map((source) => {
    if (!source.sourceContributions?.length) return source;
    let changed = false;
    const nextContributions = source.sourceContributions.map((contribution) => {
      const remappedId = contribution.mergedIntoEventId
        ? mergedEventIdMap[contribution.mergedIntoEventId]
        : undefined;
      if (remappedId && remappedId !== contribution.mergedIntoEventId) {
        changed = true;
        return { ...contribution, mergedIntoEventId: remappedId };
      }
      return contribution;
    });
    return changed ? { ...source, sourceContributions: nextContributions } : source;
  });
  const auditedTimeline = auditProfileAnomalies(timeline, profile.member);
  return {
    mergedCount,
    absorbedEventIds,
    mergedEventIdMap,
    profile: {
      ...profile,
      timeline: auditedTimeline,
      sources: updatedSources,
      deletedEvents: upsertDeletionTombstones(profile.deletedEvents, tombstones),
      timelineUpdatedAt: now,
      summary: summarizeTimeline(auditedTimeline, profile.summary.narrative, profile.member),
      aiDeepAnalysis: undefined,
      aiAnalysis: undefined,
      aiAnalysisInvalidatedAt: now,
      updatedAt: now,
    },
  };
}

const MEDICAL_EXTRACTED_FIELD_LABELS: Record<string, { label: string; icon?: string }> = {
  clinicalDiagnosis: { label: 'Chẩn đoán lâm sàng', icon: '📋' },
  siteOfBiopsy: { label: 'Vị trí sinh thiết / lấy mẫu', icon: '📍' },
  samplingDate: { label: 'Ngày lấy mẫu', icon: '📅' },
  receivingDate: { label: 'Ngày nhận mẫu', icon: '📥' },
  stainingMethod: { label: 'Phương pháp nhuộm', icon: '🧪' },
  grossDescription: { label: 'Mô tả đại thể (Mắt thường)', icon: '🔍' },
  microscopicDescription: { label: 'Mô tả vi thể (Kính hiển vi)', icon: '🔬' },
  pathologicalDiagnosis: { label: 'Kết luận mô bệnh học', icon: '🩺' },
  immunohistochemistry: { label: 'Hóa mô miễn dịch (IHC)', icon: '🧬' },
  surgicalMargins: { label: 'Diện cắt / Rìa phẫu thuật', icon: '📏' },
  margins: { label: 'Tình trạng diện cắt', icon: '📏' },
  lymphNodes: { label: 'Hạch bạch huyết', icon: '⚪' },
  histologicalType: { label: 'Phân loại mô học', icon: '🏷️' },
  histologicalGrade: { label: 'Độ mô học (Grade)', icon: '📊' },
  tumorSize: { label: 'Kích thước u', icon: '📐' },
  invasionDepth: { label: 'Độ xâm lấn', icon: '⚡' },
  specimen: { label: 'Bệnh phẩm', icon: '🧫' },
  sampleType: { label: 'Loại mẫu', icon: '🧫' },
  technique: { label: 'Kỹ thuật thực hiện', icon: '⚙️' },
  procedure: { label: 'Thủ thuật', icon: '🩺' },
  clinicalHistory: { label: 'Tiền sử lâm sàng', icon: '📜' },
  conclusion: { label: 'Kết luận chuyên môn', icon: '👉' },
  recommendation: { label: 'Khuyến nghị', icon: '💡' },
  notes: { label: 'Ghi chú', icon: '📝' },
};

const VIETNAMESE_EXTRACTED_FIELD_ICONS: Array<{ pattern: RegExp; icon: string }> = [
  { pattern: /\b(?:pathcode|path code|ma so lame|ma giai phau benh)\b/i, icon: '🏷️' },
  { pattern: /\b(?:vi tri sinh thiet|benh pham)\b/i, icon: '📍' },
  { pattern: /\b(?:chan doan lam sang)\b/i, icon: '📋' },
  { pattern: /\b(?:phuong phap nhuom)\b/i, icon: '🧪' },
  { pattern: /\b(?:nhan xet dai the|mo ta dai the)\b/i, icon: '🔍' },
  { pattern: /\b(?:nhan xet vi the|mo ta vi the)\b/i, icon: '🔬' },
  { pattern: /\b(?:ket luan giai phau benh|ket qua giai phau benh|ket qua sinh thiet|ket qua choc hut|ket luan mo benh hoc|ket qua mo benh hoc)\b/i, icon: '🩺' },
  { pattern: /\b(?:hoa mo mien dich|ihc)\b/i, icon: '🧬' },
  { pattern: /\b(?:dien cat|hach bach huyet)\b/i, icon: '📏' },
];

function formatMedicalFieldInfo(key: string): { label: string; icon?: string } {
  if (MEDICAL_EXTRACTED_FIELD_LABELS[key]) {
    return MEDICAL_EXTRACTED_FIELD_LABELS[key];
  }
  const normalizedNoAccent = key
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
  const iconMatch = VIETNAMESE_EXTRACTED_FIELD_ICONS.find((item) => item.pattern.test(normalizedNoAccent));
  const formatted = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/^./, (str) => str.toUpperCase());
  return {
    label: formatted,
    ...(iconMatch ? { icon: iconMatch.icon } : {}),
  };
}
interface HealthDashboardProps {
  userEmail: string | null;
  userName?: string | null;
  appVersion: string;
  driveAuthorized: boolean;
  driveRequestFailed: boolean;
  onDriveWorkspaceReset: () => void;
  onConnectDrive: () => void;
  onLogout: () => void;
  showToast: (message: string, type?: 'success' | 'info' | 'error') => void;
}
interface QueueItemContext {
  runId: number;
  itemToken: string;
}
type OcrPrefetchResult = Awaited<ReturnType<typeof extractHealthEventWithProgress>>;
interface OcrPrefetchEntry {
  controller: AbortController;
  promise: Promise<OcrPrefetchResult>;
  resolve: (result: OcrPrefetchResult) => void;
  reject: (error: Error) => void;
  processedFile?: File;
}
interface OcrPrefetchJob {
  itemToken: string;
  file?: File;
  loadFile?: (signal: AbortSignal) => Promise<File>;
  estimatedBytes?: number;
  member: FamilyMember;
  isAutoDetect: boolean;
  entry: OcrPrefetchEntry;
}
interface QueuedSourceItem {
  member: FamilyMember;
  source: HealthSource;
}

function getOcrParallelLimits(): {
  maxParallelFiles: number;
  maxParallelBytes: number;
  keyCount: number;
} {
  const keyCount = Math.max(1, getSharedGeminiKeys().length);
  const isNative = Capacitor.isNativePlatform();
  return {
    maxParallelFiles: isNative
      ? Math.min(10, Math.max(4, keyCount * 2))
      : Math.min(6, Math.max(3, keyCount * 2)),
    maxParallelBytes: isNative ? 80 * 1024 * 1024 : 48 * 1024 * 1024,
    keyCount,
  };
}

function estimatePrefetchFileBytes(file: File): number {
  const isImage =
    file.type.startsWith('image/') || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);
  return isImage ? Math.min(file.size, 1.5 * 1024 * 1024) : file.size;
}

function estimatePrefetchJobBytes(job: OcrPrefetchJob): number {
  if (job.file) return estimatePrefetchFileBytes(job.file);
  if (typeof job.estimatedBytes === 'number' && job.estimatedBytes > 0) {
    return job.estimatedBytes;
  }
  return 1024 * 1024;
}

function createOcrPrefetchEntry(): OcrPrefetchEntry {
  let resolve!: (result: OcrPrefetchResult) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<OcrPrefetchResult>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  void promise.catch(() => undefined);
  return { controller: new AbortController(), promise, resolve, reject };
}
interface DigitizationDraft {
  source: DriveFile;
  extracted: Partial<HealthEvent>;
  contentIndexPages: string[];
  contentIndexComplete: boolean;
  totalPages?: number;
  processedPages?: number;
  sourceContributions?: NonNullable<HealthSource['sourceContributions']>;
  queueContext?: QueueItemContext;
}
const PROFILE_ROOT_KEY = 'health_family_drive_root_id';
const LOCAL_WORKSPACE_KEY = 'health_offline_workspace_v2';
const LOCAL_PROFILES_KEY = 'health_offline_profiles_v2';
const APK_LOCAL_OWNER_KEY = 'apk-local-device';
const MAX_UPLOAD_BYTES = 30 * 1024 * 1024;
const UPDATE_SERVER_URL =
  'https://raw.githubusercontent.com/tuanta3012/suckhoegiadinh/refs/heads/main/version.json';
const EXTRACTION_NOTIFICATION_PHASES: Record<ExtractionProgressUpdate['stage'], string> = {
  preparing: 'Chuẩn bị',
  reading_document: 'Đọc tài liệu',
  waiting_for_model: 'Chờ Gemini',
  retrying_model: 'Thử lại AI',
  extracting_content: 'Nhận dạng',
  matching_patient: 'Ghép hồ sơ',
  completed: 'Lưu kết quả',
};
function isLocalProfileFileId(fileId: string): boolean {
  return /^(?:local_profile_|profile_local_)/.test(fileId);
}
function createDefaultLocalWorkspace(
  adminEmail: string | null,
): HealthDriveWorkspace {
  return {
    rootFolderId: 'local_offline_workspace',
    familyFileId: 'local_family_file',
    family: {
      schemaVersion: 1,
      rawFilesFolderId: 'local_raw_folder',
      profilesFolderId: 'local_profiles_folder',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      adminEmail: adminEmail || 'offline@user',
      members: [],
    },
  };
}
function offlineCacheKey(baseKey: string, userEmail: string | null): string {
  return `${baseKey}_${encodeURIComponent(userEmail?.trim().toLowerCase() || 'guest')}`;
}
function loadNativeOfflineState(userEmail: string | null): {
  workspace: HealthDriveWorkspace;
  profiles: Record<string, HealthProfile>;
} {
  const fallback = {
    workspace: createDefaultLocalWorkspace(userEmail),
    profiles: {} as Record<string, HealthProfile>,
  };
  if (fallback.workspace.rootFolderId === 'local_offline_workspace') {
    fallback.profiles = Object.fromEntries(
      fallback.workspace.family.members.map((member) => [member.id, createHealthProfile(member)]),
    );
  }
  if (!Capacitor.isNativePlatform() || typeof localStorage === 'undefined') return fallback;
  const workspaceKey = offlineCacheKey(LOCAL_WORKSPACE_KEY, userEmail);
  const profilesKey = offlineCacheKey(LOCAL_PROFILES_KEY, userEmail);
  let serializedWorkspace = localStorage.getItem(workspaceKey);
  let serializedProfiles = localStorage.getItem(profilesKey);
  let migratingLegacyCache = false;
  if (!serializedWorkspace) {
    const legacyWorkspace = localStorage.getItem(LOCAL_WORKSPACE_KEY);
    if (legacyWorkspace) {
      try {
        const parsed = JSON.parse(legacyWorkspace) as HealthDriveWorkspace;
        const expectedEmail = userEmail?.trim().toLowerCase() || 'offline@user';
        const cachedAdminEmail = parsed.family?.adminEmail?.trim().toLowerCase();
        if (cachedAdminEmail === expectedEmail) {
          serializedWorkspace = legacyWorkspace;
          serializedProfiles = localStorage.getItem(LOCAL_PROFILES_KEY);
          migratingLegacyCache = true;
        } else {
          localStorage.removeItem(LOCAL_WORKSPACE_KEY);
          localStorage.removeItem(LOCAL_PROFILES_KEY);
        }
      } catch {
        localStorage.removeItem(LOCAL_WORKSPACE_KEY);
        localStorage.removeItem(LOCAL_PROFILES_KEY);
      }
    }
  }
  if (!serializedWorkspace) return fallback;
  try {
    const parsedWorkspace = JSON.parse(serializedWorkspace) as HealthDriveWorkspace;
    if (
      !parsedWorkspace?.family ||
      typeof parsedWorkspace.rootFolderId !== 'string' ||
      !Array.isArray(parsedWorkspace.family.members)
    ) {
      return fallback;
    }
    const parsedProfiles = serializedProfiles ? JSON.parse(serializedProfiles) as Record<string, HealthProfile> : {};
    if (!parsedProfiles || typeof parsedProfiles !== 'object' || Array.isArray(parsedProfiles)) {
      throw new Error('Dữ liệu hồ sơ ngoại tuyến không hợp lệ.');
    }
    if (migratingLegacyCache) {
      localStorage.setItem(workspaceKey, serializedWorkspace);
      if (serializedProfiles) localStorage.setItem(profilesKey, serializedProfiles);
      localStorage.removeItem(LOCAL_WORKSPACE_KEY);
      localStorage.removeItem(LOCAL_PROFILES_KEY);
    }
    if (parsedWorkspace.rootFolderId !== 'local_offline_workspace' && userEmail) {
      localStorage.setItem(
        `${PROFILE_ROOT_KEY}_${userEmail.trim().toLowerCase()}`,
        parsedWorkspace.rootFolderId,
      );
    }
    if (parsedWorkspace.rootFolderId === 'local_offline_workspace') {
      for (const member of parsedWorkspace.family.members) {
        parsedProfiles[member.id] ||= createHealthProfile(member);
      }
    }
    return { workspace: parsedWorkspace, profiles: parsedProfiles };
  } catch (error) {
    console.warn('[Offline cache] Could not restore native workspace data.', error);
    return fallback;
  }
}
function loadGuestLocalState(): {
  workspace: HealthDriveWorkspace;
  profiles: Record<string, HealthProfile>;
} | null {
  if (!Capacitor.isNativePlatform() || typeof localStorage === 'undefined') return null;
  try {
    const workspaceValue = localStorage.getItem(offlineCacheKey(LOCAL_WORKSPACE_KEY, null));
    if (!workspaceValue) return null;
    const workspace = JSON.parse(workspaceValue) as HealthDriveWorkspace;
    if (
      workspace.rootFolderId !== 'local_offline_workspace' ||
      !Array.isArray(workspace.family?.members)
    ) return null;
    const profilesValue = localStorage.getItem(offlineCacheKey(LOCAL_PROFILES_KEY, null));
    const profiles = profilesValue ? JSON.parse(profilesValue) as Record<string, HealthProfile> : {};
    if (!profiles || typeof profiles !== 'object' || Array.isArray(profiles)) {
      throw new Error('Dữ liệu hồ sơ ngoại tuyến không hợp lệ.');
    }
    for (const member of workspace.family.members) {
      profiles[member.id] ||= createHealthProfile(member);
    }
    return { workspace, profiles };
  } catch (error) {
    console.warn('[Offline cache] Could not inspect guest data for Drive import.', error);
    return null;
  }
}
async function applyPendingMemberDeletions(
  loadedWorkspace: HealthDriveWorkspace,
): Promise<HealthDriveWorkspace> {
  if (loadedWorkspace.rootFolderId === 'local_offline_workspace') return loadedWorkspace;
  const pending = readPendingMemberDeletions(loadedWorkspace.rootFolderId);
  let updatedWorkspace = loadedWorkspace;
  for (const deletion of pending) {
    if (updatedWorkspace.family.members.some((member) => member.id === deletion.memberId)) {
      const result = await deleteDriveFamilyMember(updatedWorkspace, deletion.memberId);
      updatedWorkspace = result.workspace;
    }
    completeMemberDeletion(updatedWorkspace.rootFolderId, deletion.memberId);
  }
  return updatedWorkspace;
}
function isNetworkUnavailableError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'unavailable'
  ) {
    return true;
  }
  return error instanceof TypeError &&
    /failed to fetch|networkerror|load failed|network request failed/i.test(error.message);
}
function isOfflineNoticeMessage(message: string): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  return /client is offline|failed to fetch|networkerror|load failed|network request failed|\boffline\b/i.test(
    message,
  );
}
function renderAssistantMessage(
  text: string,
  openExternalUrl: (url: string) => void,
  formatMarkdown = true,
): React.ReactNode {
  const renderPlainText = (plainText: string, keyPrefix: string) =>
    parseAssistantMessageLinks(plainText).map((part, index) => {
      const key = `${keyPrefix}-${index}`;
      if (part.type === 'text') return <React.Fragment key={key}>{part.text}</React.Fragment>;
      if (part.type === 'phone') {
        return (
          <a key={key} href={part.href} className="font-semibold text-emerald-800 underline underline-offset-2">
            {part.text}
          </a>
        );
      }
      return (
        <a
          key={key}
          href={part.href}
          target={Capacitor.isNativePlatform() ? undefined : '_blank'}
          rel="noopener noreferrer"
          onClick={Capacitor.isNativePlatform()
            ? (event) => {
                event.preventDefault();
                openExternalUrl(part.href);
              }
            : undefined}
          className="font-semibold text-emerald-800 underline underline-offset-2 break-all"
        >
          {part.text}
        </a>
      );
    });

  if (!formatMarkdown) {
    return <span className="whitespace-pre-wrap">{renderPlainText(sanitizeAssistantResponseText(text), 'plain')}</span>;
  }

  const renderInline = (line: string, keyPrefix: string): React.ReactNode[] => {
    const tokens = line.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*)/g);
    return tokens.map((token, index) => {
      const key = `${keyPrefix}-inline-${index}`;
      if (token.startsWith('**') && token.endsWith('**')) {
        return <strong key={key} className="font-bold text-slate-900">{renderPlainText(token.slice(2, -2), key)}</strong>;
      }
      if (token.startsWith('`') && token.endsWith('`')) {
        return (
          <code key={key} className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[0.9em] text-slate-800">
            {token.slice(1, -1)}
          </code>
        );
      }
      if (token.startsWith('*') && token.endsWith('*')) {
        return <em key={key}>{renderPlainText(token.slice(1, -1), key)}</em>;
      }
      return <React.Fragment key={key}>{renderPlainText(token, key)}</React.Fragment>;
    });
  };

  return (
    <div className="space-y-2.5">
      {parseAssistantMessageBlocks(text).map((block, index) => {
        const key = `block-${index}`;
        if (block.type === 'heading') {
          return (
            <h4 key={key} className="pt-0.5 font-bold leading-snug text-slate-900">
              {renderInline(block.text, key)}
            </h4>
          );
        }
        if (block.type === 'paragraph') {
          return (
            <p key={key} className="leading-7 text-slate-800">
              {renderInline(block.text, key)}
            </p>
          );
        }
        const ListTag = block.type === 'ordered-list' ? 'ol' : 'ul';
        return (
          <ListTag
            key={key}
            className={`space-y-1.5 pl-4 leading-relaxed text-slate-800 ${
              block.type === 'ordered-list' ? 'list-decimal' : 'list-disc marker:text-emerald-600'
            }`}
          >
            {block.items.map((item, itemIndex) => (
              <li key={`${key}-item-${itemIndex}`} className="pl-0.5">
                {renderInline(item, `${key}-item-${itemIndex}`)}
              </li>
            ))}
          </ListTag>
        );
      })}
    </div>
  );
}
const EVENT_TYPE_OPTIONS: Array<{
  value: HealthEvent['type'];
  label: string;
  color: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'comprehensive_exam', label: 'Khám tổng quát', color: 'emerald', icon: Stethoscope },
  { value: 'medical_report', label: 'Khám bệnh', color: 'emerald', icon: Stethoscope },
  { value: 'prescription', label: 'Đơn thuốc', color: 'blue', icon: Pill },
  { value: 'test_result', label: 'Xét nghiệm', color: 'purple', icon: Activity },
  { value: 'imaging', label: 'Chẩn đoán hình ảnh', color: 'indigo', icon: Activity },
  { value: 'vaccination', label: 'Tiêm chủng', color: 'teal', icon: HeartPulse },
  { value: 'discharge', label: 'Ra viện', color: 'indigo', icon: FileHeart },
  { value: 'other', label: 'Khác', color: 'slate', icon: FileText },
];
export function HealthDashboard({
  userEmail,
  userName,
  appVersion,
  driveAuthorized,
  driveRequestFailed,
  onDriveWorkspaceReset,
  onConnectDrive,
  onLogout,
  showToast,
}: HealthDashboardProps) {
  const [offlineStartup] = useState(() => loadNativeOfflineState(userEmail));
  const [isOnline, setIsOnline] = useState(
    () => typeof navigator === 'undefined' || navigator.onLine,
  );
  const [activeTab, setActiveTabRaw] = useState<DashboardTab>('overview');
  const activeTabRef = useRef<DashboardTab>('overview');
  activeTabRef.current = activeTab;
  const tabHistoryRef = useRef<DashboardTab[]>([]);
  const [tabSlideClass, setTabSlideClass] = useState<string>('animate-in fade-in duration-150');
  const setActiveTab = useCallback(
    (nextTab: DashboardTab, options?: { fromBack?: boolean; direction?: 'left' | 'right' }) => {
      const prevTab = activeTabRef.current;
      if (prevTab === nextTab) return;

      const prevIdx = DASHBOARD_TAB_ORDER.indexOf(prevTab);
      const nextIdx = DASHBOARD_TAB_ORDER.indexOf(nextTab);
      const direction = options?.direction ?? (nextIdx >= prevIdx ? 'left' : 'right');
      setTabSlideClass(direction === 'left' ? 'tab-slide-from-right' : 'tab-slide-from-left');

      if (options?.fromBack) {
        if (nextTab === 'overview') {
          tabHistoryRef.current = [];
        }
      } else if (nextTab === 'overview') {
        tabHistoryRef.current = [];
      } else {
        const history = tabHistoryRef.current;
        if (history[history.length - 1] !== prevTab) {
          history.push(prevTab);
          if (history.length > 8) history.shift();
        }
      }

      activeTabRef.current = nextTab;
      setActiveTabRaw(nextTab);
    },
    [],
  );
  const [rootIdInput, setRootIdInput] = useState('');
  const [workspace, setWorkspace] = useState<HealthDriveWorkspace>(offlineStartup.workspace);
  const [unavailableWorkspaceRootId, setUnavailableWorkspaceRootId] = useState<string | null>(null);
  const unavailableWorkspaceRootIdRef = useRef<string | null>(null);
  const isCurrentWorkspaceUnavailable = Boolean(
    workspace.rootFolderId !== 'local_offline_workspace' &&
    unavailableWorkspaceRootId === workspace.rootFolderId,
  );
  const markWorkspaceUnavailable = useCallback((rootFolderId: string, message: string) => {
    if (!rootFolderId || rootFolderId === 'local_offline_workspace') return;
    if (unavailableWorkspaceRootIdRef.current === rootFolderId) return;
    unavailableWorkspaceRootIdRef.current = rootFolderId;
    setUnavailableWorkspaceRootId(rootFolderId);
    showToast(message, 'error');
  }, [showToast]);
  useEffect(() => {
    if (
      unavailableWorkspaceRootIdRef.current &&
      unavailableWorkspaceRootIdRef.current !== workspace.rootFolderId
    ) {
      unavailableWorkspaceRootIdRef.current = null;
      setUnavailableWorkspaceRootId(null);
    }
  }, [workspace.rootFolderId]);
  const hasRemoteWorkspace = workspace.rootFolderId !== 'local_offline_workspace';
  const needsDriveAuthorization = !driveAuthorized || driveRequestFailed;
  const driveActionLabel = !userEmail
    ? 'Đăng nhập Google'
    : needsDriveAuthorization
      ? 'Cấp lại quyền Drive'
      : hasRemoteWorkspace
        ? 'Đồng bộ dữ liệu'
        : 'Tạo kho dữ liệu';
  const [profiles, setProfiles] = useState<Record<string, HealthProfile>>(offlineStartup.profiles);
  const [autoDeepAnalysis, setAutoDeepAnalysis] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('family_health_auto_deep_analysis');
      return saved !== null ? JSON.parse(saved) : false;
    } catch {
      return false;
    }
  });
  const autoDeepAnalysisRef = useRef(autoDeepAnalysis);
  const [localImportAvailable, setLocalImportAvailable] = useState(false);
  const [isImportingLocalData, setIsImportingLocalData] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<string>(
    findMemberForEmail(offlineStartup.workspace.family.members, userEmail)?.id ||
      offlineStartup.workspace.family.members[0]?.id ||
      '',
  );
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isAddingMember, setIsAddingMember] = useState(false);
  const [editingMember, setEditingMember] = useState<FamilyMember | null>(null);
  const [isSavingMember, setIsSavingMember] = useState(false);
  const [editingTimelineEvent, setEditingTimelineEvent] = useState<{
    memberId: string;
    event: HealthEvent;
  } | null>(null);
  const [isSavingTimelineEvent, setIsSavingTimelineEvent] = useState(false);
  const [openSourceMenuEventId, setOpenSourceMenuEventId] = useState<string | null>(null);
  const setErrorMessage = useCallback((value: React.SetStateAction<string>) => {
    const resolved = typeof value === 'function' ? value('') : value;
    const trimmed = typeof resolved === 'string' ? resolved.trim() : '';
    if (!trimmed) return;
    const offline = isOfflineNoticeMessage(trimmed);
    const driveAuthExpired = !offline && isDriveAuthExpiredNotice(trimmed);
    digitizationLogger.log(
      offline || driveAuthExpired ? 'warn' : 'error',
      offline ? 'offline_notice' : driveAuthExpired ? 'drive_auth_notice' : 'ui_error_banner',
      trimmed,
    );
  }, []);
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberBirthDate, setNewMemberBirthDate] = useState('');
  const [newMemberGender, setNewMemberGender] = useState<'male' | 'female' | 'other'>('male');
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [digitizationDraft, setDigitizationDraft] = useState<DigitizationDraft | null>(null);
  const [digitizationError, setDigitizationError] = useState('');
  const [uploadNotice, setUploadNotice] = useState<{
    type: 'error' | 'info';
    message: string;
    needsDriveConnect?: boolean;
  } | null>(null);
  useEffect(() => {
    if (driveAuthorized) {
      setUploadNotice((prev) => (prev?.needsDriveConnect ? null : prev));
    }
  }, [driveAuthorized]);
  const [identityResolutionDraft, setIdentityResolutionDraft] = useState<DigitizationDraft | null>(null);
  const identityResolutionDraftRef = useRef<DigitizationDraft | null>(null);
  const updateIdentityResolutionDraft = (draft: DigitizationDraft | null) => {
    identityResolutionDraftRef.current = draft;
    setIdentityResolutionDraft(draft);
  };
  const [isCreatingSubjectMember, setIsCreatingSubjectMember] = useState(false);
  const [pendingSubjectMember, setPendingSubjectMember] = useState<FamilyMember | null>(null);
  const [dismissedDuplicatePairIds, setDismissedDuplicatePairIds] = useState<string[]>([]);
  const [mergingDuplicatePairId, setMergingDuplicatePairId] = useState<string | null>(null);
  const [trackerState, setTrackerState] = useState<{
    isOpen: boolean;
    file: File | null;
    memberId: string;
    step: TrackerStep;
    progressPercent: number;
    progressMessage: string;
    driveFile: DriveFile | null;
    modelUsed: string;
    partialExtracted: Partial<HealthEvent>;
    error: string | null;
    totalPages?: number;
    processedPages?: number;
    queueContext?: QueueItemContext;
  }>({
    isOpen: false,
    file: null,
    memberId: '',
    step: 'uploading_drive',
    progressPercent: 0,
    progressMessage: '',
    driveFile: null,
    modelUsed: 'gemini-3.5-flash-lite',
    partialExtracted: {},
    error: null,
    totalPages: undefined,
    processedPages: undefined,
    queueContext: undefined,
  });
  const [showUploadMemberPicker, setShowUploadMemberPicker] = useState(false);
  const [isCameraTriggerActive, setIsCameraTriggerActive] = useState(false);
  const [isFileTriggerActive, setIsFileTriggerActive] = useState(false);
  const [isQuickActionTriggerActive, setIsQuickActionTriggerActive] = useState(false);
  const [pendingUploadFiles, setPendingUploadFiles] = useState<File[]>([]);
  const [pickedMemberIdForBatch, setPickedMemberIdForBatch] = useState<string | undefined>(undefined);
  const [multiShotPages, setMultiShotPages] = useState<CapturedPageItem[]>([]);
  const [showMultiShotModal, setShowMultiShotModal] = useState(false);
  const [isCapturingMultiShot, setIsCapturingMultiShot] = useState(false);
  const [isFinalizingMultiShot, setIsFinalizingMultiShot] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(() => {
    return selectedMemberId ? loadChatHistory(userEmail, selectedMemberId) : [];
  });
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const chatAttachmentInputRef = useRef<HTMLInputElement>(null);
  const chatCameraInputRef = useRef<HTMLInputElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);
  const [showAttachmentMenu, setShowAttachmentMenu] = useState(false);
  const [isChatting, setIsChatting] = useState(false);
  const [chatProgress, setChatProgress] = useState('');
  const [assistantDetailLevel, setAssistantDetailLevel] = useState<AssistantDetailLevel>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('health_assistant_detail_level');
      if (saved === 'concise' || saved === 'balanced' || saved === 'detailed') {
        return saved;
      }
    }
    return 'balanced';
  });
  const [voiceState, setVoiceState] = useState<VoiceConnectionState>('idle');
  const [voiceMicMode, setVoiceMicMode] = useState<VoiceMicMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('health_assistant_voice_mic_mode');
      if (saved === 'push_to_talk' || saved === 'hands_free') {
        return saved;
      }
    }
    return 'hands_free';
  });
  const [isVoiceMuted, setIsVoiceMuted] = useState(false);
  const [isPttPressed, setIsPttPressed] = useState(false);
  const [voiceAudioLevel, setVoiceAudioLevel] = useState(0);
  const [voiceNotice, setVoiceNotice] = useState('');
  const [voiceProgress, setVoiceProgress] = useState('');

  const chatScrollRef = useRef<HTMLDivElement>(null);
  const chatRequestIdRef = useRef(0);
  const chatAbortControllerRef = useRef<AbortController | null>(null);
  const voiceControllerRef = useRef<LiveVoiceSessionController | null>(null);

  function handleStopChat() {
    const activeController = chatAbortControllerRef.current;
    if (!activeController) return;
    activeController.abort();
    chatAbortControllerRef.current = null;
  }

  function handleResetChat() {
    chatRequestIdRef.current += 1;
    if (chatAbortControllerRef.current) {
      chatAbortControllerRef.current.abort();
      chatAbortControllerRef.current = null;
    }
    if (selectedMemberId) {
      clearChatHistory(userEmail, selectedMemberId);
    }
    setChatMessages([]);
    chatMessagesRef.current = [];
    setPendingAttachments([]);
    setIsChatting(false);
    setChatProgress('');
  }

  function readFileAsDataUrl(file: File | Blob): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = (err) => reject(err);
      reader.readAsDataURL(file);
    });
  }

  async function handleChatAttachmentChange(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    const maxAttachments = 5;
    const newAttachments: ChatAttachment[] = [];

    for (let i = 0; i < files.length; i++) {
      if (pendingAttachments.length + newAttachments.length >= maxAttachments) {
        showToast(`Tối đa ${maxAttachments} tệp đính kèm mỗi lần hỏi.`, 'info');
        break;
      }
      const file = files[i];
      if (file.size > 12 * 1024 * 1024) {
        showToast(`Tệp "${file.name}" vượt quá giới hạn 12MB.`, 'error');
        continue;
      }

      try {
        if (file.type.startsWith('image/')) {
          const compressed = await compressImageIfNeeded(file, 2048, 0.9);
          const dataUrl = await readFileAsDataUrl(compressed);
          const base64Data = dataUrl.split(',')[1] || '';
          newAttachments.push({
            id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            mimeType: compressed.type || file.type || 'image/jpeg',
            size: compressed.size,
            dataUrl,
            base64Data,
          });
        } else {
          const dataUrl = await readFileAsDataUrl(file);
          const base64Data = dataUrl.split(',')[1] || '';
          newAttachments.push({
            id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: file.name,
            mimeType: file.type || 'application/pdf',
            size: file.size,
            dataUrl: undefined,
            base64Data,
          });
        }
      } catch (err) {
        console.error('[ChatAttachment] Error reading file:', file.name, err);
        showToast(`Không thể đọc tệp "${file.name}".`, 'error');
      }
    }

    if (newAttachments.length > 0) {
      setPendingAttachments((prev) => [...prev, ...newAttachments]);
    }
    if (event.target) {
      event.target.value = '';
    }
  }

  function handleRemovePendingAttachment(id: string) {
    setPendingAttachments((prev) => prev.filter((att) => att.id !== id));
  }
  const voiceTurnIdsRef = useRef<{
    userMsgId: string | null;
    assistantMsgId: string | null;
    citations: HealthAssistantCitation[];
  }>({ userMsgId: null, assistantMsgId: null, citations: [] });
  const voiceTranscriptDraftRef = useRef<{ user: string; assistant: string }>({ user: '', assistant: '' });
  const lastVoiceLevelPaintRef = useRef(0);
  const chatMessagesRef = useRef<ChatMessage[]>([]);
  chatMessagesRef.current = chatMessages;
  const membersRef = useRef<FamilyMember[]>([]);
  const selectedMemberRef = useRef<FamilyMember | null>(null);
  const assistantDetailLevelRef = useRef<AssistantDetailLevel>(assistantDetailLevel);
  assistantDetailLevelRef.current = assistantDetailLevel;

  const buildVoiceContextForMember = useCallback(
    (
      targetMember: FamilyMember,
      targetProfile: HealthProfile,
      detailOverride?: AssistantDetailLevel,
    ): VoiceSessionContextPayload => {
      // Strictly only send other family members' names/roles for entity recognition;
      // their medical profiles are NOT sent initially, and only fetched on-demand when mentioned.
      const otherMemberContexts = membersRef.current
        .filter((m) => m.id !== targetMember.id)
        .slice(0, 16)
        .map((m) => ({
          memberName: m.name,
          role: m.role,
          gender: m.gender,
          birthDate: m.birthDate,
          profile: {},
        }));

      return {
        memberName: targetMember.name,
        profile: compactVoiceProfile(targetProfile, { maxEvents: 4 }),
        history: chatMessagesRef.current.slice(-10).map(({ role, text }) => ({ role, text })),
        familyContexts: otherMemberContexts,
        detailLevel: detailOverride ?? assistantDetailLevelRef.current,
      };
    },
    [],
  );

  const handleDetailLevelChange = (level: AssistantDetailLevel) => {
    setAssistantDetailLevel(level);
    assistantDetailLevelRef.current = level;
    try {
      localStorage.setItem('health_assistant_detail_level', level);
    } catch {}
    if (voiceControllerRef.current && selectedMemberRef.current) {
      const currentProfile = profilesRef.current[selectedMemberRef.current.id];
      if (currentProfile) {
        voiceControllerRef.current.updateContext(
          buildVoiceContextForMember(selectedMemberRef.current, currentProfile, level),
        );
      }
    }
  };
  const [selectedMetric, setSelectedMetric] = useState('');
  const [timelineFilter, setTimelineFilter] = useState<string>('all');
  const [timelineKeyword, setTimelineKeyword] = useState<string>('');
  const [isTimelineSearchOpen, setIsTimelineSearchOpen] = useState(false);
  const [expandedTimelineEventIds, setExpandedTimelineEventIds] = useState<Record<string, boolean>>({});
  const [pendingTimelineEventId, setPendingTimelineEventId] = useState<string | null>(null);
  const [highlightedTimelineEventId, setHighlightedTimelineEventId] = useState<string | null>(null);
  const timelineSearchInputRef = useRef<HTMLInputElement>(null);
  const timelineSearchMeasureRef = useRef<HTMLSpanElement>(null);
  const [timelineSearchWidth, setTimelineSearchWidth] = useState<number>(105);

  const isTimelineSearchActive = isTimelineSearchOpen || Boolean(timelineKeyword.trim());

  useLayoutEffect(() => {
    if (!timelineKeyword && !isTimelineSearchOpen) {
      setTimelineSearchWidth(32);
      return;
    }
    const textWidth = timelineSearchMeasureRef.current?.getBoundingClientRect().width || 0;
    // pl-7 is 28px, pr-7 is 28px, plus 8px safety margin = 64px
    const calculated = Math.ceil(textWidth + 64);
    const bounded = Math.min(340, Math.max(105, calculated));
    setTimelineSearchWidth(bounded);
  }, [timelineKeyword, isTimelineSearchOpen]);

  const handleClearTimelineSearch = (e: React.MouseEvent | React.TouchEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setTimelineKeyword('');
    setIsTimelineSearchOpen(false);
    timelineSearchInputRef.current?.blur();
  };
  const [expandedMetricEventIds, setExpandedMetricEventIds] = useState<Record<string, boolean>>({});
  const [selectedAbnormalMetricByEvent, setSelectedAbnormalMetricByEvent] = useState<Record<string, number | null>>({});
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const [fontSizeScale, setFontSizeScale] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('stk_font_size_scale');
      if (saved !== null) {
        const num = Number(saved);
        if (Number.isFinite(num) && num >= 50 && num <= 150) {
          return Math.round((num - 50) / 10) * 10 + 50;
        }
      }
    } catch {
      // ignore
    }
    return 100;
  });

  useEffect(() => {
    const root = document.documentElement;
    const previousFontSize = root.style.fontSize;
    root.style.fontSize = `${fontSizeScale}%`;
    try {
      localStorage.setItem('stk_font_size_scale', String(fontSizeScale));
    } catch {
      // ignore
    }
    return () => {
      root.style.fontSize = previousFontSize;
    };
  }, [fontSizeScale]);

  const [showMemberDropdown, setShowMemberDropdown] = useState(false);
  const [showSettingsDropdown, setShowSettingsDropdown] = useState(false);
  const [showFontSizeModal, setShowFontSizeModal] = useState(false);
  const [showRawFilesModal, setShowRawFilesModal] = useState(false);
  const [showAiResourcesModal, setShowAiResourcesModal] = useState(false);
  const memberMenuRef = useRef<HTMLDivElement>(null);
  const settingsMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!analysisError) return;
    const offline = isOfflineNoticeMessage(analysisError);
    const driveAuthExpired = !offline && isDriveAuthExpiredNotice(analysisError);
    digitizationLogger.log(
      offline || driveAuthExpired ? 'warn' : 'error',
      offline ? 'offline_notice' : driveAuthExpired ? 'drive_auth_notice' : 'ui_analysis_error',
      analysisError,
    );
  }, [analysisError]);

  useEffect(() => {
    if (!digitizationError) return;
    const offline = isOfflineNoticeMessage(digitizationError);
    const driveAuthExpired = !offline && isDriveAuthExpiredNotice(digitizationError);
    digitizationLogger.log(
      offline || driveAuthExpired ? 'warn' : 'error',
      offline ? 'offline_notice' : driveAuthExpired ? 'drive_auth_notice' : 'ui_digitization_error',
      digitizationError,
    );
  }, [digitizationError]);
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    const refreshConnectivity = () => {
      if (document.visibilityState === 'visible') {
        setIsOnline(typeof navigator === 'undefined' || navigator.onLine);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', refreshConnectivity);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', refreshConnectivity);
    };
  }, []);
  useEffect(() => {
    if (activeTab !== 'assistant') return;
    const chatContainer = chatScrollRef.current;
    if (!chatContainer) return;
    chatContainer.scrollTo({ top: chatContainer.scrollHeight, behavior: 'smooth' });
  }, [activeTab, chatMessages, isChatting, voiceState]);

  useEffect(() => {
    return () => {
      chatAbortControllerRef.current?.abort();
      chatAbortControllerRef.current = null;
      voiceControllerRef.current?.close();
      voiceControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (memberMenuRef.current && !memberMenuRef.current.contains(target)) {
        setShowMemberDropdown(false);
      }
      if (settingsMenuRef.current && !settingsMenuRef.current.contains(target)) {
        setShowSettingsDropdown(false);
      }
      if (target instanceof Element && !target.closest('[data-source-menu-root="true"]')) {
        setOpenSourceMenuEventId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);
  const [showQuickActionModal, setShowQuickActionModal] = useState(false);

  const mainContentRef = useRef<HTMLElement | null>(null);
  const swipeTouchStartRef = useRef<{
    x: number;
    y: number;
    time: number;
    ignoreTabSwipe: boolean;
  } | null>(null);
  const lastRootBackPressAtRef = useRef<number>(0);
  const lastBackHandledAtRef = useRef<number>(0);

  useBackHandler(
    showMemberDropdown,
    () => {
      setShowMemberDropdown(false);
      return true;
    },
    BackPriority.DROPDOWN,
  );
  useBackHandler(
    showSettingsDropdown,
    () => {
      setShowSettingsDropdown(false);
      return true;
    },
    BackPriority.DROPDOWN,
  );
  useBackHandler(
    Boolean(openSourceMenuEventId),
    () => {
      setOpenSourceMenuEventId(null);
      return true;
    },
    BackPriority.DROPDOWN,
  );
  useBackHandler(
    showQuickActionModal,
    () => {
      setShowQuickActionModal(false);
      updatePickedMemberIdForBatch(undefined);
      return true;
    },
    BackPriority.SHEET,
  );
  useBackHandler(
    Boolean(workspace) && activeTab !== 'overview',
    () => {
      const prevTab = tabHistoryRef.current.pop();
      const targetTab = prevTab && prevTab !== activeTabRef.current ? prevTab : 'overview';
      setActiveTab(targetTab, { fromBack: true, direction: 'right' });
      return true;
    },
    BackPriority.TAB,
  );

  const handleBackNavigation = useCallback(() => {
    const now = Date.now();
    if (now - lastBackHandledAtRef.current < 180) return;
    lastBackHandledAtRef.current = now;

    if (dispatchBackAction()) {
      lastRootBackPressAtRef.current = 0;
      return;
    }

    if (Capacitor.isNativePlatform()) {
      const isBusy = isUploadingRef.current || Boolean(queueStatusRef.current);
      if (now - lastRootBackPressAtRef.current <= 2000) {
        lastRootBackPressAtRef.current = 0;
        if (isBusy) {
          void CapacitorApp.minimizeApp().catch(() => {});
        } else {
          void CapacitorApp.exitApp().catch(() => {});
        }
        return;
      }
      lastRootBackPressAtRef.current = now;
      showToast(
        isBusy
          ? 'Đang xử lý tài liệu — nhấn Back lần nữa để thu nhỏ'
          : 'Nhấn Back lần nữa để thoát ứng dụng',
        'info',
      );
    }
  }, [showToast]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        if (dispatchBackAction()) {
          event.preventDefault();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    let backListenerHandle: { remove: () => Promise<void> } | null = null;
    let restoredListenerHandle: { remove: () => Promise<void> } | null = null;
    let mlKitRestoredListenerHandle: { remove: () => Promise<void> } | null = null;
    let disposed = false;

    if (Capacitor.isNativePlatform()) {
      void CapacitorApp.addListener('backButton', () => {
        handleBackNavigation();
      })
        .then((handle) => {
          if (disposed) {
            void handle.remove();
          } else {
            backListenerHandle = handle;
          }
        })
        .catch(() => {});

      void CapacitorApp.addListener('appRestoredResult', (event) => {
        if (event.pluginId === 'Camera' && event.methodName === 'getPhoto') {
          void handleRestoredCameraResultRef.current(event);
        }
      })
        .then((handle) => {
          if (disposed) {
            void handle.remove();
          } else {
            restoredListenerHandle = handle;
          }
        })
        .catch(() => {});

      void DocumentScanner.addListener('scanRestored', (result) => {
        void handleRestoredMlKitScanRef.current(result);
      })
        .then((handle) => {
          if (disposed) {
            void handle.remove();
          } else {
            mlKitRestoredListenerHandle = handle;
          }
        })
        .catch(() => {});
    }

    return () => {
      disposed = true;
      window.removeEventListener('keydown', handleKeyDown);
      if (backListenerHandle) {
        void backListenerHandle.remove();
      }
      if (restoredListenerHandle) {
        void restoredListenerHandle.remove();
      }
      if (mlKitRestoredListenerHandle) {
        void mlKitRestoredListenerHandle.remove();
      }
    };
  }, [handleBackNavigation]);
  const [showGoogleCalendarSyncModal, setShowGoogleCalendarSyncModal] = useState(false);
  const [isRefining, setIsRefining] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<File[]>([]);
  const [sourceQueue, setSourceQueue] = useState<QueuedSourceItem[]>([]);
  const [queueStatus, setQueueStatus] = useState<{ current: number; total: number } | null>(null);
  const shouldKeepScreenAwake = shouldKeepScreenAwakeForTasks({
    voiceActive: voiceState !== 'idle' && voiceState !== 'error',
    chatActive: isChatting,
    deepAnalysisActive: isSummarizing || isRefining,
    documentOcrActive: isUploading || Boolean(queueStatus),
    dataLoading: isLoading,
    dataSyncing: isSyncing,
  });
  useEffect(() => {
    if (!shouldKeepScreenAwake) return;
    return acquireScreenWakeLock();
  }, [shouldKeepScreenAwake]);
  const queueStatusRef = useRef<{ current: number; total: number } | null>(null);
  const queueStagingRef = useRef(false);
  const batchFailureCountRef = useRef(0);
  const activeQueueRunIdRef = useRef<number | null>(null);
  const activeQueueItemTokenRef = useRef<string | null>(null);
  const completedQueueTokensRef = useRef<Set<string>>(new Set());
  const queueErrorAdvanceTimerRef = useRef<number | null>(null);
  const activeUploadOpRef = useRef<string | null>(null);
  const isUploadingRef = useRef(false);
  const cycleSaveSeqRef = useRef<Record<string, number>>({});
  const cycleSaveQueueRef = useRef<Record<string, Promise<void>>>({});
  const cycleCalendarSyncTimerRef = useRef<number | null>(null);
  const medicationSaveSeqRef = useRef<Record<string, number>>({});
  const medicationSaveQueueRef = useRef<Record<string, Promise<void>>>({});
  const [queueElapsedSeconds, setQueueElapsedSeconds] = useState(0);
  const queueStartedAtRef = useRef<number | null>(null);
  const updateQueueStatus = useCallback((next: { current: number; total: number } | null) => {
    queueStatusRef.current = next;
    setQueueStatus(next);
  }, []);
  const activeOcrAbortControllerRef = useRef<AbortController | null>(null);
  const beginUploadOp = useCallback((opToken: string) => {
    activeUploadOpRef.current = opToken;
    isUploadingRef.current = true;
    setIsUploading(true);
  }, []);
  const endUploadOp = useCallback((opToken: string) => {
    if (activeUploadOpRef.current === opToken) {
      activeUploadOpRef.current = null;
      isUploadingRef.current = false;
      setIsUploading(false);
    }
  }, []);
  const startActiveOcrController = useCallback(() => {
    if (activeOcrAbortControllerRef.current && !activeOcrAbortControllerRef.current.signal.aborted) {
      activeOcrAbortControllerRef.current.abort(new Error('Đã hủy tác vụ OCR trước đó.'));
    }
    const controller = new AbortController();
    activeOcrAbortControllerRef.current = controller;
    return controller;
  }, []);
  const abortActiveOcr = useCallback((reason = 'Người dùng đã dừng tác vụ OCR.') => {
    const controller = activeOcrAbortControllerRef.current;
    activeOcrAbortControllerRef.current = null;
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error(reason));
    }
  }, []);
  const clearActiveOcrController = useCallback((controller: AbortController | null) => {
    if (controller && activeOcrAbortControllerRef.current === controller) {
      activeOcrAbortControllerRef.current = null;
    }
  }, []);
  useEffect(() => {
    if (!queueStatus) {
      queueStartedAtRef.current = null;
      setQueueElapsedSeconds(0);
      return;
    }
    const startedAt = queueStartedAtRef.current ?? Date.now();
    queueStartedAtRef.current = startedAt;
    const updateElapsedTime = () => {
      setQueueElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    };
    updateElapsedTime();
    const intervalId = window.setInterval(updateElapsedTime, 1000);
    return () => window.clearInterval(intervalId);
  }, [queueStatus]);
  const [pendingLocalUploadCount, setPendingLocalUploadCount] = useState(0);
  const [ocrRecoveryJobs, setOcrRecoveryJobs] = useState<OcrRecoveryJob[]>([]);
  const workspaceRef = useRef<HealthDriveWorkspace | null>(null);
  const isCreatingWorkspaceRef = useRef(false);
  const isResettingRef = useRef(false);
  const profilesRef = useRef<Record<string, HealthProfile>>({});
  const shouldRefreshCachedWorkspaceRef = useRef(
    offlineStartup.workspace.rootFolderId !== 'local_offline_workspace',
  );
  const selectedMemberIdRef = useRef<string>(selectedMemberId);
  const uploadQueueRef = useRef<File[]>([]);
  const sourceQueueRef = useRef<QueuedSourceItem[]>([]);
  const pendingUploadIdsRef = useRef<Array<string | undefined>>([]);
  const processingPendingUploadIdsRef = useRef(new Set<string>());
  const pendingUploadFilePromisesRef = useRef(new Map<string, Promise<File>>());
  const uploadOperationIdsRef = useRef(new Map<string, string>());
  const uploadOperationIdsByFileRef = useRef(new WeakMap<File, string>());
  const queueOcrPrefetchEntriesRef = useRef(new Map<string, OcrPrefetchEntry>());
  const queueOcrPrefetchJobsRef = useRef<OcrPrefetchJob[]>([]);
  const activeQueueOcrPrefetchesRef = useRef(0);
  const activeQueueOcrPrefetchBytesRef = useRef(0);
  const activeQueuePrimaryFileSizeRef = useRef(0);
  const updatedQueueMemberIdsRef = useRef(new Set<string>());
  const pendingUploadDrainInFlightRef = useRef(false);
  const syncOnResumeInFlightRef = useRef(false);
  const periodicSyncPollInFlightRef = useRef(false);
  const deferredRemoteSyncRef = useRef(false);
  const lastAutoSyncAtRef = useRef(0);
  const pendingLocalUploadCountRef = useRef(0);
  const handleManualSyncRef = useRef<(options?: { autoCreate?: boolean; interactive?: boolean; background?: boolean }) => Promise<boolean>>(async () => false);
  const lastSyncedVersionDigestRef = useRef('');
  const lastProfileSyncErrorRef = useRef('');
  const autoHealAttemptedKeysRef = useRef<Set<string>>(new Set());
  const isSummarizingRef = useRef(false);
  const isRefiningRef = useRef(false);
  const isLoadingRef = useRef(false);
  const isSyncingRef = useRef(false);
  const autoCalendarSyncInFlightRef = useRef(false);
  const autoCalendarSyncPromiseRef = useRef<Promise<AutoCalendarSyncOutcome> | null>(null);
  const autoCalendarSyncPendingRef = useRef<{
    members: FamilyMember[];
    profiles: Record<string, HealthProfile>;
    force: boolean;
  } | null>(null);
  const lastAutoCalendarSyncKeyRef = useRef('');
  const autoCalendarApiDisabledRef = useRef(false);
  const pickedMemberIdForBatchRef = useRef<string | undefined>(undefined);
  const updatePickedMemberIdForBatch = useCallback((memberId: string | undefined) => {
    pickedMemberIdForBatchRef.current = memberId;
    setPickedMemberIdForBatch(memberId);
  }, []);
  const multiShotPagesRef = useRef<CapturedPageItem[]>([]);
  multiShotPagesRef.current = multiShotPages;
  const handleRestoredCameraResultRef = useRef<(event: {
    success: boolean;
    data?: { webPath?: string; format?: string };
    error?: { message: string };
  }) => Promise<void>>(async () => {});
  const handleRestoredMlKitScanRef = useRef<(result: DocumentScanResult) => Promise<void>>(async () => {});
  const batchStagingMemberIdRef = useRef<string | undefined>(undefined);
  const authIdentityRef = useRef({ userEmail, driveAuthorized });
  authIdentityRef.current = { userEmail, driveAuthorized };
  useEffect(() => {
    if (!driveAuthorized) {
      autoCalendarApiDisabledRef.current = false;
    }
  }, [driveAuthorized, userEmail]);
  const previousSelectedMemberIdRef = useRef(selectedMemberId);
  const previousWorkspaceRootRef = useRef(workspace?.rootFolderId);
  useEffect(() => {
    if (previousSelectedMemberIdRef.current !== selectedMemberId) {
      if (previousSelectedMemberIdRef.current && chatMessagesRef.current.length > 0) {
        saveChatHistory(userEmail, previousSelectedMemberIdRef.current, chatMessagesRef.current);
      }
      previousSelectedMemberIdRef.current = selectedMemberId;
      voiceControllerRef.current?.close();
      voiceControllerRef.current = null;
      setVoiceState('idle');
      setIsVoiceMuted(false);
      setIsPttPressed(false);
      setVoiceAudioLevel(0);
      setVoiceNotice('');
      chatRequestIdRef.current += 1;
      chatAbortControllerRef.current?.abort();
      chatAbortControllerRef.current = null;
      const loaded = selectedMemberId ? loadChatHistory(userEmail, selectedMemberId) : [];
      setChatMessages(loaded);
      chatMessagesRef.current = loaded;
      setPendingAttachments([]);
      setChatInput('');
      setIsChatting(false);
      setChatProgress('');
      setSelectedMetric('');
      setTimelineFilter('all');
      setExpandedMetricEventIds({});
    }
  }, [selectedMemberId, userEmail]);
  useEffect(() => {
    if (previousWorkspaceRootRef.current !== workspace?.rootFolderId) {
      previousWorkspaceRootRef.current = workspace?.rootFolderId;
      voiceControllerRef.current?.close();
      voiceControllerRef.current = null;
      setVoiceState('idle');
      setIsVoiceMuted(false);
      setIsPttPressed(false);
      setVoiceAudioLevel(0);
      setVoiceNotice('');
      chatRequestIdRef.current += 1;
      chatAbortControllerRef.current?.abort();
      chatAbortControllerRef.current = null;
      const loaded = selectedMemberId ? loadChatHistory(userEmail, selectedMemberId) : [];
      setChatMessages(loaded);
      chatMessagesRef.current = loaded;
      setPendingAttachments([]);
      setChatInput('');
      setIsChatting(false);
      setChatProgress('');
      setSelectedMetric('');
      setTimelineFilter('all');
      setExpandedMetricEventIds({});
      setOpenSourceMenuEventId(null);
    }
  }, [workspace?.rootFolderId, selectedMemberId, userEmail]);
  useEffect(() => {
    setOpenSourceMenuEventId(null);
  }, [activeTab, selectedMemberId]);
  const normalizedUserEmail = userEmail?.trim().toLowerCase() || null;
  const [cacheOwnerEmail, setCacheOwnerEmail] = useState<string | null>(normalizedUserEmail);
  const previousUserEmailRef = useRef(normalizedUserEmail);
  const discoveryAttemptedRef = useRef(false);
  useEffect(() => {
    if (previousUserEmailRef.current === normalizedUserEmail) return;
    if (previousSelectedMemberIdRef.current && chatMessagesRef.current.length > 0) {
      saveChatHistory(previousUserEmailRef.current, previousSelectedMemberIdRef.current, chatMessagesRef.current);
    }
    previousUserEmailRef.current = normalizedUserEmail;
    discoveryAttemptedRef.current = false;
    lastSyncedVersionDigestRef.current = '';
    lastProfileSyncErrorRef.current = '';
    lastAutoSyncAtRef.current = 0;
    autoHealAttemptedKeysRef.current.clear();
    voiceControllerRef.current?.close();
    voiceControllerRef.current = null;
    setVoiceState('idle');
    setIsVoiceMuted(false);
    setIsPttPressed(false);
    setVoiceAudioLevel(0);
    setVoiceNotice('');
    chatRequestIdRef.current += 1;
    chatAbortControllerRef.current?.abort();
    chatAbortControllerRef.current = null;
    const nextOfflineState = loadNativeOfflineState(userEmail);
    setWorkspace(nextOfflineState.workspace);
    shouldRefreshCachedWorkspaceRef.current =
      nextOfflineState.workspace.rootFolderId !== 'local_offline_workspace';
    setProfiles(nextOfflineState.profiles);
    profilesRef.current = nextOfflineState.profiles;
    setCacheOwnerEmail(normalizedUserEmail);
    const nextMemberId =
      findMemberForEmail(nextOfflineState.workspace.family.members, userEmail)?.id ||
      nextOfflineState.workspace.family.members[0]?.id ||
      '';
    setSelectedMemberId(nextMemberId);
    setDigitizationDraft(null);
    updateIdentityResolutionDraft(null);
    setPendingSubjectMember(null);
    setIsCreatingSubjectMember(false);
    const loaded = nextMemberId ? loadChatHistory(userEmail, nextMemberId) : [];
    setChatMessages(loaded);
    chatMessagesRef.current = loaded;
    setPendingAttachments([]);
    setIsChatting(false);
    setChatProgress('');
    setOcrRecoveryJobs([]);
    setEditingMember(null);
    setEditingTimelineEvent(null);
    setOpenSourceMenuEventId(null);
    setErrorMessage('');
  }, [normalizedUserEmail, userEmail]);
  useEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || cacheOwnerEmail !== normalizedUserEmail) return;
    try {
      localStorage.setItem(
        offlineCacheKey(LOCAL_WORKSPACE_KEY, userEmail),
        JSON.stringify(workspace),
      );
    } catch (error) {
      console.warn('[Offline cache] Could not persist native workspace.', error);
    }
  }, [cacheOwnerEmail, normalizedUserEmail, userEmail, workspace]);
  useEffect(() => {
    if (!Capacitor.isNativePlatform() || cacheOwnerEmail !== normalizedUserEmail) return;
    const key = offlineCacheKey(LOCAL_PROFILES_KEY, userEmail);
    try {
      if (Object.keys(profiles).length > 0) {
        localStorage.setItem(key, JSON.stringify(profiles));
      } else {
        localStorage.removeItem(key);
      }
    } catch (error) {
      console.warn('[Offline cache] Could not persist native health profiles.', error);
    }
  }, [cacheOwnerEmail, normalizedUserEmail, profiles, userEmail]);
  useEffect(() => {
    profilesRef.current = profiles;
  }, [profiles]);
  useEffect(() => {
    selectedMemberIdRef.current = selectedMemberId;
  }, [selectedMemberId]);
  useEffect(() => {
    isUploadingRef.current = isUploading;
  }, [isUploading]);
  function persistOcrRecoveryJob(
    driveFileId: string,
    status: OcrRecoveryJob['status'],
    progressPercent: number,
    fileName?: string,
  ) {
    if (!workspace) return;
    try {
      setOcrRecoveryJobs(upsertOcrRecoveryJob(workspace.rootFolderId, {
        driveFileId,
        status,
        progressPercent,
        fileName,
        updatedAt: Date.now(),
      }));
    } catch (error) {
      console.error('[OCR recovery] Could not persist local recovery metadata.', error);
      showToast('Không lưu được trạng thái khôi phục OCR trên thiết bị này.', 'error');
    }
  }
  function forgetOcrRecoveryJob(driveFileId: string) {
    if (!workspace) return;
    try {
      setOcrRecoveryJobs(removeOcrRecoveryJob(workspace.rootFolderId, driveFileId));
    } catch (error) {
      console.error('[OCR recovery] Could not remove local recovery metadata.', error);
      showToast('Không thể xóa trạng thái khôi phục OCR khỏi thiết bị.', 'error');
    }
  }
  async function persistOcrCompletionTimestamps(memberIds: string[]): Promise<string[]> {
    const allMembers = workspaceRef.current?.family.members || members;
    const failedMembers: string[] = [];
    for (const memberId of memberIds) {
      const member = allMembers.find((item) => item.id === memberId);
      const profile = profilesRef.current[memberId];
      if (!member || !profile) {
        failedMembers.push(member?.name || memberId);
        digitizationLogger.log(
          'error',
          'ocr_completion_timestamp_error',
          `Không tìm thấy hồ sơ đã lưu để đánh dấu hoàn tất OCR cho thành viên ${memberId}.`,
          { memberId },
        );
        continue;
      }
      const completedAt = new Date().toISOString();
      try {
        const saved = await saveHealthProfile(member.profileFileId, {
          ...profile,
          lastOcrCompletedAt: completedAt,
          updatedAt: completedAt,
        });
        profilesRef.current = { ...profilesRef.current, [memberId]: saved };
        setProfiles((previous) => ({ ...previous, [memberId]: saved }));
        digitizationLogger.log(
          saved.syncPending ? 'warn' : 'info',
          'ocr_completion_timestamp_saved',
          saved.syncPending
            ? `Đã xếp hàng lưu mốc hoàn tất OCR cho ${member.name}; đang chờ đồng bộ.`
            : `Đã lưu mốc hoàn tất OCR cho ${member.name}.`,
          { memberId, completedAt, syncPending: Boolean(saved.syncPending) },
        );
      } catch (error) {
        failedMembers.push(member.name);
        digitizationLogger.log(
          'error',
          'ocr_completion_timestamp_error',
          `Không thể lưu mốc hoàn tất OCR cho ${member.name}: ${error instanceof Error ? error.message : String(error)}`,
          { memberId, error: error instanceof Error ? error.message : String(error) },
        );
      }
    }
    return failedMembers;
  }
  async function summarizeAndSaveLatestProfile(
    member: FamilyMember,
    profile: HealthProfile,
    summaryModel: string = getPreferredSummaryModel(),
  ): Promise<HealthProfile | null> {
    let sourceProfile = profile;
    for (let attempt = 0; attempt < 3; attempt++) {
      const sourceSnapshot = createNarrativeSummarySourceSnapshot(sourceProfile);
      const narrative = await summarizeHealthProfile(member, sourceProfile, summaryModel);
      const sourceDataUpdatedAt = getProfileDataUpdatedAt(sourceProfile);
      const sourceDataEpoch = sourceDataUpdatedAt ? Date.parse(sourceDataUpdatedAt) : 0;
      const narrativeUpdatedAt = new Date(
        Math.max(Date.now(), Number.isFinite(sourceDataEpoch) ? sourceDataEpoch + 1 : 0),
      ).toISOString();
      const saved = await saveHealthProfile(member.profileFileId, {
        ...sourceProfile,
        summary: {
          ...sourceProfile.summary,
          narrative,
          narrativeUpdatedAt,
        },
        updatedAt: narrativeUpdatedAt,
      });
      profilesRef.current = { ...profilesRef.current, [member.id]: saved };
      setProfiles((previous) => ({ ...previous, [member.id]: saved }));
      if (isNarrativeSummaryCurrent(saved)) return saved;
      const persistedSnapshot = createNarrativeSummarySourceSnapshot(saved);
      if (sourceSnapshot === persistedSnapshot) {
        const latestDataUpdatedAt = getProfileDataUpdatedAt(saved);
        const latestDataEpoch = latestDataUpdatedAt ? Date.parse(latestDataUpdatedAt) : 0;
        const stableNarrativeUpdatedAt = new Date(
          Math.max(Date.now(), Number.isFinite(latestDataEpoch) ? latestDataEpoch + 1 : 0),
        ).toISOString();
        const timestamped = await saveHealthProfile(member.profileFileId, {
          ...saved,
          summary: {
            ...saved.summary,
            narrativeUpdatedAt: stableNarrativeUpdatedAt,
          },
          updatedAt: stableNarrativeUpdatedAt,
        });
        profilesRef.current = { ...profilesRef.current, [member.id]: timestamped };
        setProfiles((previous) => ({ ...previous, [member.id]: timestamped }));
        if (isNarrativeSummaryCurrent(timestamped)) return timestamped;
        const timestampedSnapshot = createNarrativeSummarySourceSnapshot(timestamped);
        digitizationLogger.log(
          'info',
          'summary_stale_after_save',
          `Tóm tắt ${member.name} vẫn lệch timestamp sau khi ghi đè; sẽ thử lại.`,
          {
            memberId: member.id,
            attempt: attempt + 1,
            persistedSnapshotMatches: true,
            persistedTimestampMatches: timestampedSnapshot === persistedSnapshot,
            sourceDataUpdatedAt,
            latestDataUpdatedAt,
            timestampedDataUpdatedAt: getProfileDataUpdatedAt(timestamped),
            timestampedNarrativeUpdatedAt: timestamped.summary.narrativeUpdatedAt,
            timestampedTimelineUpdatedAt: timestamped.timelineUpdatedAt,
            syncPending: Boolean(timestamped.syncPending),
          },
        );
        sourceProfile = timestamped;
      } else {
        digitizationLogger.log(
          'info',
          'summary_stale_after_save',
          `Tóm tắt ${member.name} chưa đồng bộ với snapshot dữ liệu đã lưu; sẽ thử lại.`,
          {
            memberId: member.id,
            attempt: attempt + 1,
            persistedSnapshotMatches: false,
            sourceDataUpdatedAt,
            latestDataUpdatedAt: getProfileDataUpdatedAt(saved),
            narrativeUpdatedAt: saved.summary.narrativeUpdatedAt,
            dataUpdatedAt: saved.dataUpdatedAt,
            timelineUpdatedAt: saved.timelineUpdatedAt,
            syncPending: Boolean(saved.syncPending),
          },
        );
        sourceProfile = saved;
      }
    }
    digitizationLogger.log(
      'warn',
      'summary_freshness_unconfirmed',
      `Không xác nhận được freshness của tóm tắt ${member.name}; bỏ qua phân tích tự động, dữ liệu OCR đã được lưu.`,
      {
        memberId: member.id,
        sourceDataUpdatedAt: getProfileDataUpdatedAt(sourceProfile),
        narrativeUpdatedAt: sourceProfile.summary.narrativeUpdatedAt,
        timelineUpdatedAt: sourceProfile.timelineUpdatedAt,
      },
    );
    return null;
  }
  async function runFamilyDoctorSummaryAfterQueue(memberIds: string[]) {
    const updatedMemberIds = Array.from(new Set(memberIds));
    if (updatedMemberIds.length === 0) return;
    isSummarizingRef.current = true;
    setIsSummarizing(true);
    const failedMembers: string[] = [];
    const failedAnalysisMembers: string[] = [];
    let consolidatedCount = 0;
    try {
      for (const memberId of updatedMemberIds) {
        const targetMember = workspaceRef.current?.family.members.find((member) => member.id === memberId);
        const currentProfile = profilesRef.current[memberId] || profiles[memberId];
        if (!targetMember || !currentProfile?.timeline.length) continue;

        const pipelineTimer = digitizationLogger.startTimer();
        try {
          digitizationLogger.log(
            'info',
            'auto_profile_consolidation_start',
            `Bắt đầu chuẩn hóa hồ sơ sau OCR cho ${targetMember.name} (${currentProfile.timeline.length} sự kiện)`,
            { memberId, timelineCount: currentProfile.timeline.length },
          );
          showToast(
            autoDeepAnalysisRef.current
              ? `Đang chuẩn hóa và phân tích hồ sơ của ${targetMember.name}...`
              : `Đang chuẩn hóa hồ sơ của ${targetMember.name}...`,
            'info',
          );

          const { organizedTimeline } = await refineAndOrganizeMemberData(
            targetMember,
            currentProfile.timeline,
          );
          const originalEventsMap = new Map(currentProfile.timeline.map((event) => [event.id, event]));
          const proposedIds = organizedTimeline.map((event) => event.id);
          if (
            organizedTimeline.length !== originalEventsMap.size ||
            new Set(proposedIds).size !== originalEventsMap.size ||
            proposedIds.some((id) => !originalEventsMap.has(id))
          ) {
            throw new Error('AI trả về danh sách sự kiện không khớp hồ sơ gốc; chưa ghi đè dữ liệu.');
          }
          const preservedTimeline = organizedTimeline.map((organizedEvent) =>
            preserveOrganizedEventClinicalData(
              originalEventsMap.get(organizedEvent.id)!,
              organizedEvent,
            ),
          );

          const pipelineNow = new Date().toISOString();
          const consolidatedAfterAi = consolidateProfileWithTombstones(
            { ...currentProfile, timeline: preservedTimeline },
            pipelineNow,
          );
          const auditedPreservedTimeline = auditProfileAnomalies(
            consolidatedAfterAi.profile.timeline,
            targetMember,
          );
          const refinedProfile: HealthProfile = {
            ...consolidatedAfterAi.profile,
            timeline: auditedPreservedTimeline,
            summary: summarizeTimeline(
              auditedPreservedTimeline,
              consolidatedAfterAi.profile.summary.narrative,
              targetMember,
            ),
          };
          const invalidatedProfile: HealthProfile = {
            ...refinedProfile,
            aiDeepAnalysis: undefined,
            aiAnalysis: undefined,
            aiAnalysisInvalidatedAt: pipelineNow,
          };
          let baseSavedProfile: HealthProfile = invalidatedProfile;
          let aiDeepAnalysis: HealthProfile['aiDeepAnalysis'] = undefined;
          let aiAnalysis: HealthProfile['aiAnalysis'] = undefined;
          let aiAnalysisInvalidatedAt: string | undefined = pipelineNow;

          if (autoDeepAnalysisRef.current) {
            const preferredSummaryModel = getPreferredSummaryModel();
            const preferredModel = getPreferredAnalysisModel();
            const summarySaved = await summarizeAndSaveLatestProfile(
              targetMember,
              invalidatedProfile,
              preferredSummaryModel,
            );
            if (!summarySaved) {
              failedAnalysisMembers.push(targetMember.name);
              continue;
            }
            baseSavedProfile = summarySaved;
            try {
              digitizationLogger.log(
                'info',
                'auto_deep_analysis_start',
                `Bắt đầu phân tích 4 lớp tự động cho ${targetMember.name}.`,
                { memberId, model: preferredModel, summaryModel: preferredSummaryModel },
              );
              const deepRes = await analyzeComprehensiveHealth(targetMember, summarySaved, preferredModel);
              const resolvedModel = deepRes.result.modelUsed || deepRes.modelUsed;
              const analysisCompletedAt = new Date().toISOString();
              aiDeepAnalysis = {
                ...deepRes.result,
                analyzedAt: analysisCompletedAt,
                ...(resolvedModel ? { modelUsed: resolvedModel } : {}),
              };
              aiAnalysis = {
                ...deepRes.aiAnalysis,
                analyzedAt: analysisCompletedAt,
                ...(resolvedModel ? { modelUsed: deepRes.aiAnalysis.modelUsed || resolvedModel } : {}),
              };
              aiAnalysisInvalidatedAt = undefined;
              digitizationLogger.log(
                'info',
                'auto_deep_analysis_complete',
                `Phân tích 4 lớp tự động hoàn tất cho ${targetMember.name}.`,
                { memberId, analyzedAt: analysisCompletedAt, model: resolvedModel },
              );
            } catch (deepErr) {
              const errorMessage = deepErr instanceof Error ? deepErr.message : String(deepErr);
              failedAnalysisMembers.push(targetMember.name);
              digitizationLogger.log(
                'error',
                'auto_deep_analysis_error',
                `Phân tích 4 lớp tự động thất bại cho ${targetMember.name}: ${errorMessage}`,
                { memberId, error: errorMessage },
              );
            }
          }

          const updatedProfile: HealthProfile = {
            ...baseSavedProfile,
            aiDeepAnalysis,
            aiAnalysis,
            aiAnalysisInvalidatedAt,
            updatedAt: new Date().toISOString(),
          };
          const saveTimer = digitizationLogger.startTimer();
          const saved = await saveHealthProfile(targetMember.profileFileId, updatedProfile);
          const saveMs = saveTimer();
          profilesRef.current = { ...profilesRef.current, [memberId]: saved };
          setProfiles((previous) => ({ ...previous, [memberId]: saved }));
          consolidatedCount++;
          const totalPipelineMs = pipelineTimer();
          digitizationLogger.log(
            'info',
            'auto_profile_consolidation_complete',
            `Đã chuẩn hóa và tổng hợp hồ sơ ${targetMember.name} trong ${totalPipelineMs}ms.`,
            { memberId, totalPipelineMs, saveMs, eventCount: saved.timeline.length },
            totalPipelineMs,
          );
        } catch (error) {
          // Dù AI chuẩn hóa/tóm tắt gặp lỗi hoặc quá tải, vẫn chạy hợp nhất nội bộ có tombstones
          // để đảm bảo các tài liệu cùng ngày/bác sĩ/cơ sở không bị tách rời trên dòng thời gian.
          try {
            const latestProfile = profilesRef.current[memberId] || currentProfile;
            const localConsolidated = consolidateProfileWithTombstones(latestProfile);
            if (localConsolidated.mergedCount > 0 || localConsolidated.absorbedEventIds.length > 0) {
              const savedLocal = await saveHealthProfile(targetMember.profileFileId, localConsolidated.profile);
              profilesRef.current = { ...profilesRef.current, [memberId]: savedLocal };
              setProfiles((previous) => ({ ...previous, [memberId]: savedLocal }));
            }
          } catch (localErr) {
            console.warn('[Auto Summary] Deterministic fallback consolidation failed:', localErr);
          }
          const message = error instanceof Error ? error.message : 'Không thể tổng hợp hồ sơ.';
          failedMembers.push(targetMember.name);
          digitizationLogger.log(
            'error',
            'auto_profile_consolidation_error',
            `Không thể chuẩn hóa hồ sơ ${targetMember.name}: ${message}`,
            { memberId, error: message },
            pipelineTimer(),
          );
        }
      }
      if (failedMembers.length > 0) {
        showToast(
          `OCR đã lưu xong; chưa thể tự động tổng hợp hồ sơ: ${failedMembers.join(', ')}. Bạn có thể thử chuẩn hóa lại sau.`,
          'error',
        );
      } else if (failedAnalysisMembers.length > 0) {
        showToast(
          `OCR và tóm tắt đã lưu; phân tích 4 lớp chưa hoàn tất cho: ${failedAnalysisMembers.join(', ')}.`,
          'error',
        );
      } else if (consolidatedCount > 0) {
        showToast('Đã tự động chuẩn hóa, khử trùng lặp và cập nhật tóm tắt các hồ sơ vừa thay đổi.', 'success');
      }
    } finally {
      isSummarizingRef.current = false;
      setIsSummarizing(false);
    }
  }
  function notifyBatchProgress(
    fileName: string,
    memberName: string | undefined,
    phase: string,
    progressPercent?: number,
  ) {
    const status = queueStatusRef.current;
    if (!status) return;
    const cleanMemberName =
      memberName && !isOcrBufferMemberName(memberName) ? memberName : undefined;
    void updateBatchNotificationProgress({
      current: status.current,
      total: status.total,
      fileName,
      memberName: cleanMemberName,
      phase,
      progressPercent,
    });
  }
  function drainQueueOcrPrefetchJobs() {
    const activeQueueStatus = queueStatusRef.current;
    const reservesActiveFileSlot = !activeQueueStatus || activeQueueStatus.current === 1;
    const { maxParallelFiles, maxParallelBytes } = getOcrParallelLimits();
    const maxPrefetches = Math.max(1, maxParallelFiles - (reservesActiveFileSlot ? 1 : 0));
    while (activeQueueOcrPrefetchesRef.current < maxPrefetches) {
      const reservedBytes = reservesActiveFileSlot ? activeQueuePrimaryFileSizeRef.current : 0;
      const availableJobIndex = queueOcrPrefetchJobsRef.current.findIndex(
        (job) =>
          activeQueueOcrPrefetchBytesRef.current + reservedBytes + estimatePrefetchJobBytes(job) <=
          maxParallelBytes,
      );
      if (availableJobIndex < 0) break;
      const [job] = queueOcrPrefetchJobsRef.current.splice(availableJobIndex, 1);
      if (job.entry.controller.signal.aborted) continue;

      let trackedBytes = estimatePrefetchJobBytes(job);
      activeQueueOcrPrefetchesRef.current++;
      activeQueueOcrPrefetchBytesRef.current += trackedBytes;

      void (async () => {
        let preparedFile: File;
        if (job.file) {
          preparedFile = job.file;
          try {
            if (job.file.type.includes('pdf') || job.file.name.toLowerCase().endsWith('.pdf')) {
              const compressed = await compressPdfIfNeeded(job.file);
              preparedFile = compressed.file;
            } else {
              preparedFile = await compressImageIfNeeded(job.file);
            }
          } catch {
            preparedFile = job.file;
          }
        } else if (job.loadFile) {
          preparedFile = await job.loadFile(job.entry.controller.signal);
        } else {
          throw new Error('Không tìm thấy dữ liệu tệp để xử lý OCR.');
        }
        job.entry.processedFile = preparedFile;
        const delta = preparedFile.size - trackedBytes;
        trackedBytes = preparedFile.size;
        activeQueueOcrPrefetchBytesRef.current = Math.max(
          0,
          activeQueueOcrPrefetchBytesRef.current + delta,
        );
        // Free up byte headroom right after client compression so later queued jobs can start immediately
        if (delta < 0) {
          drainQueueOcrPrefetchJobs();
        }
        if (job.entry.controller.signal.aborted) {
          throw job.entry.controller.signal.reason instanceof Error
            ? job.entry.controller.signal.reason
            : new Error('Queued OCR was cancelled.');
        }
        return extractHealthEventWithProgress(
          preparedFile,
          job.member,
          undefined,
          { isAutoDetect: job.isAutoDetect, signal: job.entry.controller.signal },
        );
      })()
        .then(job.entry.resolve)
        .catch((error: unknown) => {
          job.entry.reject(error instanceof Error ? error : new Error(String(error)));
        })
        .finally(() => {
          activeQueueOcrPrefetchesRef.current = Math.max(0, activeQueueOcrPrefetchesRef.current - 1);
          activeQueueOcrPrefetchBytesRef.current = Math.max(
            0,
            activeQueueOcrPrefetchBytesRef.current - trackedBytes,
          );
          drainQueueOcrPrefetchJobs();
        });
    }
  }
  function startQueueOcrPrefetch(
    files: File[],
    runId: number,
    member: FamilyMember,
    isAutoDetect: boolean,
  ) {
    for (const [index, file] of files.slice(1).entries()) {
      const itemToken = `${runId}:${index + 2}`;
      const entry = createOcrPrefetchEntry();
      queueOcrPrefetchEntriesRef.current.set(itemToken, entry);
      queueOcrPrefetchJobsRef.current.push({ itemToken, file, member, isAutoDetect, entry });
    }
    drainQueueOcrPrefetchJobs();
  }
  function startSourceQueueOcrPrefetch(
    items: QueuedSourceItem[],
    runId: number,
    isAutoDetect: boolean,
  ) {
    for (const [index, item] of items.slice(1).entries()) {
      const itemToken = `${runId}:${index + 2}`;
      const entry = createOcrPrefetchEntry();
      queueOcrPrefetchEntriesRef.current.set(itemToken, entry);
      queueOcrPrefetchJobsRef.current.push({
        itemToken,
        loadFile: (signal) => loadExistingSourceAsFile(item.source, signal),
        estimatedBytes: item.source.fileSize || 1024 * 1024,
        member: item.member,
        isAutoDetect,
        entry,
      });
    }
    drainQueueOcrPrefetchJobs();
  }
  function loadPendingUploadFile(operation: PendingUpload): Promise<File> {
    const existing = pendingUploadFilePromisesRef.current.get(operation.id);
    if (existing) return existing;
    const pendingFile = fileFromPendingUpload(operation);
    pendingUploadFilePromisesRef.current.set(operation.id, pendingFile);
    void pendingFile.catch(() => {
      if (pendingUploadFilePromisesRef.current.get(operation.id) === pendingFile) {
        pendingUploadFilePromisesRef.current.delete(operation.id);
      }
    });
    return pendingFile;
  }
  function startPendingUploadOcrPrefetch(
    items: Array<{ operation: PendingUpload; member: FamilyMember }>,
    isAutoDetect: boolean,
  ) {
    for (const { operation, member } of items.slice(1)) {
      if (queueOcrPrefetchEntriesRef.current.has(operation.id)) continue;
      const entry = createOcrPrefetchEntry();
      queueOcrPrefetchEntriesRef.current.set(operation.id, entry);
      queueOcrPrefetchJobsRef.current.push({
        itemToken: operation.id,
        loadFile: async (signal) => {
          const file = await loadPendingUploadFile(operation);
          if (signal.aborted) {
            throw signal.reason instanceof Error
              ? signal.reason
              : new Error('Queued OCR was cancelled.');
          }
          try {
            return file.type.includes('pdf') || file.name.toLowerCase().endsWith('.pdf')
              ? (await compressPdfIfNeeded(file)).file
              : await compressImageIfNeeded(file);
          } catch {
            return file;
          }
        },
        estimatedBytes: operation.fileSize,
        member,
        isAutoDetect,
        entry,
      });
    }
    drainQueueOcrPrefetchJobs();
  }
  function cancelPrefetchedOcr(itemToken: string) {
    const entry = queueOcrPrefetchEntriesRef.current.get(itemToken);
    if (!entry) return;
    queueOcrPrefetchEntriesRef.current.delete(itemToken);
    queueOcrPrefetchJobsRef.current = queueOcrPrefetchJobsRef.current.filter(
      (job) => job.itemToken !== itemToken,
    );
    entry.controller.abort(new Error('Queued OCR was cancelled.'));
    entry.reject(new Error('Queued OCR was cancelled.'));
  }
  function cancelAllQueueOcrPrefetches() {
    for (const entry of queueOcrPrefetchEntriesRef.current.values()) {
      entry.controller.abort(new Error('Queued OCR was cancelled.'));
      entry.reject(new Error('Queued OCR was cancelled.'));
    }
    queueOcrPrefetchEntriesRef.current.clear();
    queueOcrPrefetchJobsRef.current = [];
    activeQueuePrimaryFileSizeRef.current = 0;
  }
  async function ensureDriveMemberMaterialized(
    member: FamilyMember,
    baseWorkspace?: HealthDriveWorkspace,
  ): Promise<{ member: FamilyMember; workspace: HealthDriveWorkspace }> {
    const activeWorkspace = baseWorkspace || workspaceRef.current;
    if (
      !activeWorkspace ||
      activeWorkspace.rootFolderId === 'local_offline_workspace' ||
      !driveAuthorized ||
      (!isLocalFolderId(member.driveFolderId) && !isLocalProfileFileId(member.profileFileId))
    ) {
      return {
        member,
        workspace: activeWorkspace || workspaceRef.current!,
      };
    }

    const localProfile = profilesRef.current[member.id] || profiles[member.id];
    const materialized = await materializeLocalDriveMember(
      activeWorkspace,
      member,
      localProfile,
    );
    workspaceRef.current = materialized.workspace;
    setWorkspace(materialized.workspace);
    profilesRef.current = {
      ...profilesRef.current,
      [materialized.member.id]: materialized.profile,
    };
    setProfiles((prev) => ({
      ...prev,
      [materialized.member.id]: materialized.profile,
    }));
    if (supportsDurableOfflineQueue() && offlineOwnerKey) {
      await localSyncOutbox
        .discardMemberOperations(
          offlineOwnerKey,
          member.id,
          activeWorkspace.rootFolderId,
          member.profileFileId,
        )
        .catch(() => {});
    }
    digitizationLogger.log(
      'info',
      'member_drive_materialized',
      `Đã đồng bộ thư mục Google Drive cho hồ sơ "${materialized.member.name}".`,
      {
        memberId: materialized.member.id,
        driveFolderId: materialized.member.driveFolderId,
      },
    );
    return {
      member: materialized.member,
      workspace: materialized.workspace,
    };
  }
  async function cleanupEmptyOcrBufferMember(): Promise<void> {
    const activeWorkspace = workspaceRef.current;
    if (!activeWorkspace) return;
    const bufferMembers = activeWorkspace.family.members.filter((candidate) =>
      isOcrBufferMember(candidate),
    );
    if (bufferMembers.length === 0) return;

    const isLocalWorkspace = activeWorkspace.rootFolderId === 'local_offline_workspace';
    let nextWorkspace = activeWorkspace;
    const removedIds: string[] = [];
    for (const bufferMember of bufferMembers) {
      const profile = profilesRef.current[bufferMember.id] || profiles[bufferMember.id];
      const hasData = Boolean(
        profile && (profile.timeline.length > 0 || profile.sources.length > 0),
      );
      if (hasData) continue;

      const isUnsynced =
        isLocalFolderId(bufferMember.driveFolderId) &&
        isLocalProfileFileId(bufferMember.profileFileId);
      if (!isLocalWorkspace && !isUnsynced && (!isWorkspaceAdmin || !driveAuthorized)) {
        continue;
      }

      try {
        if (isLocalWorkspace || isUnsynced) {
          nextWorkspace = {
            ...nextWorkspace,
            family: {
              ...nextWorkspace.family,
              members: nextWorkspace.family.members.filter((item) => item.id !== bufferMember.id),
              updatedAt: new Date().toISOString(),
            },
          };
        } else {
          const result = await deleteDriveFamilyMember(nextWorkspace, bufferMember.id);
          nextWorkspace = result.workspace;
        }
        removedIds.push(bufferMember.id);
      } catch (error) {
        console.warn('[OCR Buffer Cleanup] Không thể dọn hồ sơ đệm rỗng:', error);
      }
    }

    if (removedIds.length > 0) {
      workspaceRef.current = nextWorkspace;
      setWorkspace(nextWorkspace);
      setProfiles((prev) => {
        const next = { ...prev };
        for (const id of removedIds) {
          delete next[id];
        }
        profilesRef.current = next;
        return next;
      });
      if (removedIds.includes(selectedMemberIdRef.current)) {
        const nextFallback =
          excludeOcrBufferMembers(nextWorkspace.family.members)[0] ||
          nextWorkspace.family.members[0];
        const nextId = nextFallback?.id || '';
        selectedMemberIdRef.current = nextId;
        setSelectedMemberId(nextId);
      }
    }
  }
  async function processNextInQueue(expectedContext?: QueueItemContext) {
    if (!expectedContext) return;
    if (
      activeQueueRunIdRef.current !== expectedContext.runId ||
      activeQueueItemTokenRef.current !== expectedContext.itemToken ||
      completedQueueTokensRef.current.has(expectedContext.itemToken)
    ) {
      return;
    }
    uploadOperationIdsRef.current.delete(expectedContext.itemToken);
    queueOcrPrefetchEntriesRef.current.delete(expectedContext.itemToken);
    completedQueueTokensRef.current.add(expectedContext.itemToken);
    if (queueErrorAdvanceTimerRef.current !== null) {
      window.clearTimeout(queueErrorAdvanceTimerRef.current);
      queueErrorAdvanceTimerRef.current = null;
    }
    activeQueueItemTokenRef.current = null;

    const queue = uploadQueueRef.current;
    const remainingSourceQueue = sourceQueueRef.current;
    const currentStatus = queueStatusRef.current;
    if (!currentStatus) return;

    if (queue.length > 0) {
      const nextFile = queue[0];
      const pendingUploadId = pendingUploadIdsRef.current.shift();
      if (pendingUploadId) processingPendingUploadIdsRef.current.add(pendingUploadId);
      const remaining = queue.slice(1);
      uploadQueueRef.current = remaining;
      setUploadQueue(remaining);
      const nextCurrent = currentStatus.current + 1;
      const nextStatus = { current: nextCurrent, total: currentStatus.total };
      updateQueueStatus(nextStatus);
      activeQueuePrimaryFileSizeRef.current = 0;
      drainQueueOcrPrefetchJobs();
      const nextItemToken = `${expectedContext.runId}:${nextCurrent}`;
      activeQueueItemTokenRef.current = nextItemToken;
      const nextQueueContext: QueueItemContext = {
        runId: expectedContext.runId,
        itemToken: nextItemToken,
      };
      digitizationLogger.log(
        'info',
        'queue_advance',
        `Hàng đợi chuyển sang tệp ${nextCurrent}/${currentStatus.total}: "${nextFile.name}" (${(nextFile.size / 1024).toFixed(0)} KB)`,
        { index: nextCurrent, total: currentStatus.total, fileName: nextFile.name, size: nextFile.size }
      );
      showToast(`Hàng đợi tải lên: Đang xử lý tệp ${nextCurrent}/${currentStatus.total} (${nextFile.name})...`, 'info');
      const nextTargetMemberName = pickedMemberIdForBatchRef.current
        ? (workspaceRef.current?.family.members || members).find((m) => m.id === pickedMemberIdForBatchRef.current)?.name
        : undefined;
      notifyBatchProgress(nextFile.name, nextTargetMemberName, 'Chuẩn bị');
      void beginDigitization(nextFile, {
        memberId: batchStagingMemberIdRef.current,
        pendingUploadId,
        queueContext: nextQueueContext,
      });
    } else if (remainingSourceQueue.length > 0) {
      const [nextItem, ...restSources] = remainingSourceQueue;
      sourceQueueRef.current = restSources;
      setSourceQueue(restSources);
      const nextCurrent = currentStatus.current + 1;
      const nextStatus = { current: nextCurrent, total: currentStatus.total };
      updateQueueStatus(nextStatus);
      activeQueuePrimaryFileSizeRef.current = nextItem.source.fileSize || 0;
      drainQueueOcrPrefetchJobs();
      const nextItemToken = `${expectedContext.runId}:${nextCurrent}`;
      activeQueueItemTokenRef.current = nextItemToken;
      const nextQueueContext: QueueItemContext = {
        runId: expectedContext.runId,
        itemToken: nextItemToken,
      };
      digitizationLogger.log(
        'info',
        'queue_advance',
        `Hàng đợi OCR chuyển sang tệp ${nextCurrent}/${currentStatus.total}: "${nextItem.source.fileName}"`,
        { index: nextCurrent, total: currentStatus.total, fileName: nextItem.source.fileName, memberId: nextItem.member.id },
      );
      showToast(
        `Đang xử lý OCR tệp ${nextCurrent}/${currentStatus.total} (${nextItem.source.fileName})...`,
        'info',
      );
      notifyBatchProgress(nextItem.source.fileName, nextItem.member.name, 'Chuẩn bị OCR');
      void beginExistingSourceOcr(nextItem.member, nextItem.source, nextQueueContext);
    } else {
      const finalTotal = currentStatus.total || 1;
      const failedCount = batchFailureCountRef.current;
      const completedCount = Math.max(0, finalTotal - failedCount);
      const updatedMemberIds = Array.from(updatedQueueMemberIdsRef.current);
      updatedQueueMemberIdsRef.current.clear();
      const completionTimestampFailures = await persistOcrCompletionTimestamps(updatedMemberIds);
      cancelAllQueueOcrPrefetches();
      uploadQueueRef.current = [];
      sourceQueueRef.current = [];
      pendingUploadIdsRef.current = [];
      setUploadQueue([]);
      setSourceQueue([]);
      activeQueueRunIdRef.current = null;
      activeQueueItemTokenRef.current = null;
      completedQueueTokensRef.current.clear();
      activeUploadOpRef.current = null;
      isUploadingRef.current = false;
      setIsUploading(false);
      digitizationLogger.log(
        failedCount > 0 || completionTimestampFailures.length > 0 ? 'warn' : 'info',
        'queue_finish',
        completionTimestampFailures.length > 0
          ? `OCR đã lưu xong; không cập nhật được mốc hoàn tất cho ${completionTimestampFailures.length} thành viên.`
          : failedCount > 0
          ? `Hoàn tất hàng đợi: ${completedCount}/${finalTotal} tệp xử lý xong, ${failedCount} tệp lỗi cần chạy lại.`
          : `Đã lưu OCR thành công cho ${updatedMemberIds.length} hồ sơ.`,
        {
          totalFiles: finalTotal,
          completedFiles: completedCount,
          failedFiles: failedCount,
          completionTimestampFailures: completionTimestampFailures.length,
        }
      );
      if (completionTimestampFailures.length > 0) {
        showToast(
          `OCR đã lưu dữ liệu, nhưng chưa ghi được mốc hoàn tất cho: ${completionTimestampFailures.join(', ')}.`,
          'error',
        );
      } else {
        showToast(
          failedCount > 0
            ? `Đã xử lý ${completedCount}/${finalTotal} tệp. ${failedCount} tệp lỗi vẫn được giữ lại để chạy lại OCR.`
            : `Đã lưu dữ liệu OCR và mốc hoàn tất cho ${updatedMemberIds.length} hồ sơ.`,
          failedCount > 0 ? 'info' : 'success',
        );
      }
      const allMembers = workspaceRef.current?.family.members || members;
      const updatedMembers = updatedMemberIds
        .map((id) => allMembers.find((m) => m.id === id))
        .filter((m): m is FamilyMember => Boolean(m));

      let notificationMemberName: string | undefined;
      if (updatedMembers.length === 1) {
        notificationMemberName = updatedMembers[0].name;
      } else if (updatedMembers.length === 2) {
        notificationMemberName = `${updatedMembers[0].name} & ${updatedMembers[1].name}`;
      } else if (updatedMembers.length > 2) {
        notificationMemberName = `${updatedMembers.length} thành viên`;
      } else {
        const fallbackTargetId = pickedMemberIdForBatchRef.current || selectedMemberIdRef.current;
        const candidate = fallbackTargetId ? allMembers.find((m) => m.id === fallbackTargetId) : undefined;
        notificationMemberName = candidate && !isOcrBufferMember(candidate)
          ? candidate.name
          : undefined;
      }

      void updateBatchNotificationComplete({
        total: finalTotal,
        memberName: notificationMemberName,
        failedCount,
      });
      batchFailureCountRef.current = 0;
      updateQueueStatus(null);
      updatePickedMemberIdForBatch(undefined);
      batchStagingMemberIdRef.current = undefined;
      await cleanupEmptyOcrBufferMember();
      if (updatedMemberIds.length > 0) {
        void triggerAutoCalendarSync(
          workspaceRef.current?.family.members || allMembers,
          profilesRef.current,
        );
        void runFamilyDoctorSummaryAfterQueue(updatedMemberIds);
      }
    }
  }
  async function stageFilesAndStart(
    files: File[],
    memberId?: string,
  ): Promise<void> {
    if (files.length === 0) return;
    if (
      queueStagingRef.current ||
      queueStatusRef.current ||
      activeQueueRunIdRef.current !== null ||
      isUploadingRef.current
    ) {
      const msg = 'Đang có hàng đợi xử lý tài liệu chạy. Hãy đợi hoàn tất hoặc bấm "Dừng xử lý".';
      showToast(msg, 'info');
      setUploadNotice({ type: 'info', message: msg });
      return;
    }

    queueStagingRef.current = true;
    try {
      await stageFilesAndStartReserved(files, memberId);
    } catch (error) {
      if (activeQueueRunIdRef.current === null && activeUploadOpRef.current === null) {
        uploadQueueRef.current = [];
        pendingUploadIdsRef.current = [];
        setUploadQueue([]);
        batchStagingMemberIdRef.current = undefined;
        queueStartedAtRef.current = null;
        setQueueElapsedSeconds(0);
        updateQueueStatus(null);
      }
      const msg = error instanceof Error
        ? `Không thể bắt đầu xử lý tài liệu: ${error.message}`
        : 'Không thể bắt đầu xử lý tài liệu.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg });
    } finally {
      queueStagingRef.current = false;
    }
  }

  async function stageFilesAndStartReserved(
    files: File[],
    memberId?: string,
  ): Promise<void> {
    if (files.length === 0) return;
    if (unavailableWorkspaceRootIdRef.current === workspaceRef.current?.rootFolderId) {
      const msg = 'Kho dữ liệu cũ không còn liên kết. Bạn chỉ có thể xem dữ liệu đã lưu; hãy chờ Admin mời vào kho mới trước khi tải tài liệu.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg });
      return;
    }
    if (files.some((file) => file.size > MAX_UPLOAD_BYTES)) {
      const msg = 'Mỗi tệp phải nhỏ hơn hoặc bằng 30 MB.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg });
      return;
    }
    const initialWorkspace = workspaceRef.current;
    if (!initialWorkspace) {
      const msg = 'Chưa có hồ sơ đích để lưu tài liệu.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg });
      return;
    }
    setUploadNotice(null);
    const resetStagedQueuePreview = () => {
      if (activeQueueRunIdRef.current !== null || activeUploadOpRef.current !== null) return;
      uploadQueueRef.current = [];
      pendingUploadIdsRef.current = [];
      setUploadQueue([]);
      batchStagingMemberIdRef.current = undefined;
      queueStartedAtRef.current = null;
      setQueueElapsedSeconds(0);
      updateQueueStatus(null);
    };
    uploadQueueRef.current = files.slice(1);
    pendingUploadIdsRef.current = [];
    setUploadQueue(files.slice(1));
    activeQueuePrimaryFileSizeRef.current = files[0].size;
    batchFailureCountRef.current = 0;
    queueStartedAtRef.current = Date.now();
    setQueueElapsedSeconds(0);
    updateQueueStatus({ current: 1, total: files.length });
    setTrackerState((prev) => ({
      ...prev,
      isOpen: false,
      file: files[0],
      memberId: memberId || selectedMemberIdRef.current || prev.memberId,
      step: 'uploading_drive',
      progressPercent: 5,
      progressMessage:
        driveAuthorized && initialWorkspace.rootFolderId === 'local_offline_workspace'
          ? 'Đang kết nối kho dữ liệu Google Drive...'
          : `Đang chuẩn bị tải "${files[0].name}"...`,
      driveFile: null,
      error: null,
      queueContext: undefined,
    }));
    // Tự động thiết lập Drive nếu đã đăng nhập nhưng vẫn ở chế độ Cục bộ
    if (driveAuthorized && initialWorkspace.rootFolderId === 'local_offline_workspace') {
      await handleManualSync({ autoCreate: true });
    }
    // Refresh workspace reference after sync / auto-creation
    let activeWorkspace = workspaceRef.current || initialWorkspace;
    // Nếu vẫn là local và không hỗ trợ hàng đợi ngoại tuyến, báo lỗi ngay
    if (activeWorkspace.rootFolderId === 'local_offline_workspace' && !supportsDurableOfflineQueue()) {
      resetStagedQueuePreview();
      const msg = 'Hãy kết nối Google Drive để tải tài liệu lên (Trình duyệt này không hỗ trợ hàng đợi ngoại tuyến).';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg, needsDriveConnect: true });
      return;
    }
    const isLocalOnlyWorkspace =
      activeWorkspace.rootFolderId === 'local_offline_workspace' &&
      supportsDurableOfflineQueue();
    const isAutoDetectMode = !memberId;
    let targetMember = memberId
      ? activeWorkspace.family.members.find((member) => member.id === memberId)
      : findOcrBufferMember(activeWorkspace.family.members);
    if (
      targetMember &&
      !isLocalOnlyWorkspace &&
      driveAuthorized &&
      (isLocalFolderId(targetMember.driveFolderId) || isLocalProfileFileId(targetMember.profileFileId))
    ) {
      try {
        const healed = await ensureDriveMemberMaterialized(targetMember, activeWorkspace);
        targetMember = healed.member;
        activeWorkspace = healed.workspace;
      } catch (materializeErr) {
        if (!isNetworkUnavailableError(materializeErr) || !supportsDurableOfflineQueue() || !offlineOwnerKey) {
          throw materializeErr;
        }
      }
    }
    digitizationLogger.log(
      'info',
      'batch_start',
      `Tiếp nhận ${files.length} tệp tài liệu: ${files.map((f) => `"${f.name}" [${(f.size / 1024).toFixed(0)}KB]`).join(', ')}. Chế độ: ${memberId ? `Gán cụ thể vào ${targetMember?.name || memberId}` : 'Tự động nhận diện chủ thể'}`,
      {
        totalFiles: files.length,
        fileNames: files.map((f) => f.name),
        autoDetect: isAutoDetectMode,
        targetMemberId: memberId,
      }
    );
    if (!targetMember) {
      try {
        const newMemberId = `member_${crypto.randomUUID().slice(0, 12)}`;
        const bufferMemberName = isAutoDetectMode ? OCR_BUFFER_MEMBER_NAME : 'Thành viên mới';
        // Ưu tiên tạo hồ sơ đệm trên Drive nếu đã kết nối
        if (activeWorkspace.rootFolderId !== 'local_offline_workspace' && driveAuthorized) {
          try {
            const workspaceAfterMember = await addDriveFamilyMember(activeWorkspace, {
              id: newMemberId,
              name: bufferMemberName,
              role: 'other',
            });
            workspaceRef.current = workspaceAfterMember;
            setWorkspace(workspaceAfterMember);
            const loadedProfiles = await reloadProfiles(workspaceAfterMember);
            profilesRef.current = loadedProfiles;
            activeWorkspace = workspaceAfterMember;
            targetMember = workspaceAfterMember.family.members.find((member) => member.id === newMemberId);
          } catch (driveBufferErr) {
            if (!isNetworkUnavailableError(driveBufferErr) || !supportsDurableOfflineQueue() || !offlineOwnerKey) {
              throw driveBufferErr;
            }
            const localMember: FamilyMember = {
              id: newMemberId,
              name: bufferMemberName,
              role: 'other',
              driveFolderId: `local_folder_${newMemberId}`,
              profileFileId: `local_profile_${newMemberId}`,
            };
            const localProfile = { ...createHealthProfile(localMember), syncPending: true };
            await localSyncOutbox.enqueueMemberSave(
              offlineOwnerKey,
              activeWorkspace.rootFolderId,
              localMember,
              localProfile,
              true,
            );
            const nextWs: HealthDriveWorkspace = {
              ...activeWorkspace,
              family: {
                ...activeWorkspace.family,
                members: [...activeWorkspace.family.members, localMember],
                updatedAt: new Date().toISOString(),
              },
            };
            workspaceRef.current = nextWs;
            setWorkspace(nextWs);
            profilesRef.current = { ...profilesRef.current, [newMemberId]: localProfile };
            setProfiles((previous) => ({ ...previous, [newMemberId]: localProfile }));
            activeWorkspace = nextWs;
            targetMember = localMember;
          }
        } else if (supportsDurableOfflineQueue() && offlineOwnerKey) {
          // Fallback sang Offline Buffer Member nếu đang ngoại tuyến
          const localMember: FamilyMember = {
            id: newMemberId,
            name: bufferMemberName,
            role: 'other',
            driveFolderId: `local_folder_${newMemberId}`,
            profileFileId: `local_profile_${newMemberId}`,
          };
          const localProfile = { ...createHealthProfile(localMember), syncPending: true };
          await localSyncOutbox.enqueueMemberSave(
            offlineOwnerKey,
            activeWorkspace.rootFolderId,
            localMember,
            localProfile,
            true,
          );
          const nextWs: HealthDriveWorkspace = {
            ...activeWorkspace,
            family: {
              ...activeWorkspace.family,
              members: [...activeWorkspace.family.members, localMember],
              updatedAt: new Date().toISOString(),
            },
          };
          workspaceRef.current = nextWs;
          setWorkspace(nextWs);
          profilesRef.current = { ...profilesRef.current, [newMemberId]: localProfile };
          setProfiles((previous) => ({ ...previous, [newMemberId]: localProfile }));
          activeWorkspace = nextWs;
          targetMember = localMember;
        }
      } catch (error) {
        resetStagedQueuePreview();
        const msg = error instanceof Error
          ? `Không thể chuẩn bị nhận diện tài liệu: ${error.message}`
          : 'Không thể chuẩn bị nhận diện tài liệu.';
        showToast(msg, 'error');
        setUploadNotice({ type: 'error', message: msg });
        return;
      }
    }
    if (!targetMember) {
      resetStagedQueuePreview();
      const msg = 'Không thể chuẩn bị nhận diện tài liệu. Hãy kết nối Drive hoặc kiểm tra mạng rồi thử lại.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg, needsDriveConnect: !driveAuthorized });
      return;
    }
    batchStagingMemberIdRef.current = targetMember.id;
    activeWorkspace = workspaceRef.current || activeWorkspace;
    const queuedIds: Array<string | undefined> = [];
    if (supportsDurableOfflineQueue() && offlineOwnerKey) {
      try {
        for (const file of files) {
          const operation = await localSyncOutbox.enqueueUpload(
            offlineOwnerKey,
            activeWorkspace.rootFolderId,
            targetMember,
            file,
          );
          queuedIds.push(operation.id);
        }
        if (!isLocalOnlyWorkspace) {
          setPendingLocalUploadCount((count) => count + queuedIds.length);
        }
      } catch (error) {
        resetStagedQueuePreview();
        const msg = error instanceof Error
          ? `Không thể lưu tài liệu vào hàng đợi trên thiết bị: ${error.message}`
          : 'Không thể lưu tài liệu vào hàng đợi trên thiết bị.';
        showToast(msg, 'error');
        setUploadNotice({ type: 'error', message: msg });
        return;
      }
    } else {
      queuedIds.push(...files.map(() => undefined));
    }
    const isOnline = typeof navigator === 'undefined' || navigator.onLine;
    if (!driveAuthorized || !isOnline || activeWorkspace.rootFolderId === 'local_offline_workspace') {
      if (supportsDurableOfflineQueue() && offlineOwnerKey) {
        const msg = isLocalOnlyWorkspace
          ? `Đã lưu ${files.length} tài liệu trên thiết bị; chưa đồng bộ lên Google Drive.`
          : `Đã lưu ${files.length} tài liệu trên thiết bị; sẽ tải lên khi Drive có thể truy cập.`;
        showToast(msg, 'info');
        if (!isLocalOnlyWorkspace) {
          resetStagedQueuePreview();
          setUploadNotice({
            type: 'info',
            message: msg,
            needsDriveConnect: !driveAuthorized && isOnline,
          });
          return;
        }
      } else {
        resetStagedQueuePreview();
        const msg = !driveAuthorized && isOnline
          ? 'Chưa kết nối Google Drive. Vui lòng kết nối Drive để tải tài liệu lên.'
          : 'Không có kết nối Drive và trình duyệt không hỗ trợ hàng đợi ngoại tuyến bền vững.';
        showToast(msg, 'error');
        setUploadNotice({
          type: 'error',
          message: msg,
          needsDriveConnect: !driveAuthorized && isOnline,
        });
        return;
      }
    }
    const firstPendingId = queuedIds[0];
    if (firstPendingId) processingPendingUploadIdsRef.current.add(firstPendingId);
    if (queueErrorAdvanceTimerRef.current !== null) {
      window.clearTimeout(queueErrorAdvanceTimerRef.current);
      queueErrorAdvanceTimerRef.current = null;
    }
    const runId = Date.now();
    const firstItemToken = `${runId}:1`;
    activeQueueRunIdRef.current = runId;
    activeQueueItemTokenRef.current = firstItemToken;
    completedQueueTokensRef.current.clear();
    updatedQueueMemberIdsRef.current.clear();
    const firstQueueContext: QueueItemContext = { runId, itemToken: firstItemToken };
    uploadQueueRef.current = files.slice(1);
    pendingUploadIdsRef.current = queuedIds.slice(1);
    setUploadQueue(files.slice(1));
    const initialStatus = { current: 1, total: files.length };
    activeQueuePrimaryFileSizeRef.current = files[0].size;
    batchFailureCountRef.current = 0;
    queueStartedAtRef.current = queueStartedAtRef.current ?? Date.now();
    updateQueueStatus(initialStatus);
    const isAutoDetect = !memberId;
    setTrackerState((prev) => ({
      ...prev,
      isOpen: false,
      file: files[0],
      memberId: memberId || targetMember.id,
      step: 'uploading_drive',
      progressPercent: Math.max(prev.progressPercent, 8),
      progressMessage: !isAutoDetect
        ? `Đang chuẩn bị xử lý cho ${targetMember.name}...`
        : 'Đang chuẩn bị tự động nhận diện và xử lý...',
      error: null,
      queueContext: firstQueueContext,
    }));
    showToast(
      files.length === 1
        ? (!isAutoDetect ? `Đang xử lý tài liệu cho ${targetMember.name}...` : 'Đang tự động nhận diện và xử lý tài liệu...')
        : (!isAutoDetect ? `Đã xếp ${files.length} tệp cho ${targetMember.name}; bắt đầu xử lý theo thứ tự.` : `Đã xếp ${files.length} tệp; bắt đầu tự động nhận diện và xử lý...`),
      'info',
    );
    void requestNotificationPermission();
    void updateBatchNotificationProgress({
      current: 1,
      total: files.length,
      fileName: files[0].name,
      memberName: !isAutoDetect ? targetMember.name : undefined,
      phase: 'Chuẩn bị',
    });
    startQueueOcrPrefetch(
      files,
      runId,
      targetMember,
      pickedMemberIdForBatchRef.current === undefined,
    );
    void beginDigitization(files[0], {
      memberId: memberId || targetMember.id,
      pendingUploadId: firstPendingId,
      queueContext: firstQueueContext,
    });
  }
  async function loadExistingSourceAsFile(
    source: HealthSource,
    signal?: AbortSignal,
  ): Promise<File> {
    if (signal?.aborted) {
      throw signal.reason instanceof Error
        ? signal.reason
        : new Error('Người dùng đã dừng tác vụ OCR.');
    }
    let rawFile: File;
    if (source.driveFileId.startsWith('local_file_')) {
      rawFile = await fileFromLocalSource(
        source.driveFileId,
        offlineOwnerKey || 'apk-local-device',
      );
    } else {
      const blob = await downloadDriveFile(source.driveFileId, signal);
      rawFile = new File([blob], source.fileName, {
        type: source.mimeType || blob.type || 'application/octet-stream',
      });
    }
    if (signal?.aborted) {
      throw signal.reason instanceof Error
        ? signal.reason
        : new Error('Người dùng đã dừng tác vụ OCR.');
    }
    if (rawFile.size > MAX_UPLOAD_BYTES) {
      throw new Error('Tệp vượt quá giới hạn cho phép 30 MB.');
    }
    try {
      if (rawFile.type.includes('pdf') || rawFile.name.toLowerCase().endsWith('.pdf')) {
        const compressed = await compressPdfIfNeeded(rawFile);
        return compressed.file;
      }
      return await compressImageIfNeeded(rawFile);
    } catch {
      return rawFile;
    }
  }
  async function beginExistingSourceOcr(
    member: FamilyMember,
    source: HealthSource,
    queueContext: QueueItemContext,
  ): Promise<void> {
    if (
      activeQueueRunIdRef.current !== queueContext.runId ||
      activeQueueItemTokenRef.current !== queueContext.itemToken
    ) {
      return;
    }
    const prefetchEntry = queueOcrPrefetchEntriesRef.current.get(queueContext.itemToken);
    const opToken = queueContext.itemToken;
    const ocrController = startActiveOcrController();
    beginUploadOp(opToken);
    setDigitizationError('');
    setTrackerState({
      isOpen: false,
      file: new File([], source.fileName, {
        type: source.mimeType || 'application/octet-stream',
      }),
      memberId: member.id,
      step: 'reading_document',
      progressPercent: 15,
      progressMessage: `Đang tải và số hóa OCR "${source.fileName}"...`,
      driveFile: {
        id: source.driveFileId,
        name: source.fileName,
        mimeType: source.mimeType,
        createdTime: source.uploadedAt,
      },
      modelUsed: 'gemini-3.5-flash-lite',
      partialExtracted: {},
      error: null,
      totalPages: source.totalPages,
      processedPages: 0,
      queueContext,
    });
    notifyBatchProgress(source.fileName, member.name, 'Đang tải tài liệu', 15);
    try {
      const file = prefetchEntry
        ? prefetchEntry.processedFile ||
          new File([], source.fileName, {
            type: source.mimeType || 'application/octet-stream',
          })
        : await loadExistingSourceAsFile(source, ocrController.signal);
      if (ocrController.signal.aborted) {
        return;
      }
      setTrackerState((prev) => ({
        ...prev,
        file,
        progressPercent: prefetchEntry ? 45 : 30,
        progressMessage: `Đang chạy AI OCR cho "${source.fileName}"...`,
      }));
      notifyBatchProgress(source.fileName, member.name, 'Đang quét OCR', prefetchEntry ? 45 : 30);
      await runDocumentExtraction(
        file,
        member,
        source.driveFileId,
        undefined,
        queueContext,
        prefetchEntry?.promise,
        ocrController.signal,
      );
    } catch (error) {
      if (isOcrCancelledError(error, ocrController.signal)) {
        setTrackerState((prev) => ({
          ...prev,
          isOpen: false,
          error: null,
          progressMessage: 'Đã dừng tác vụ OCR.',
        }));
      } else {
        batchFailureCountRef.current += 1;
        const msg = error instanceof Error ? error.message : 'Không thể tải hoặc số hóa tài liệu.';
        persistOcrRecoveryJob(source.driveFileId, 'interrupted', 15, source.fileName);
        showToast(`Lỗi OCR "${source.fileName}": ${msg}`, 'error');
        setTrackerState((prev) => ({
          ...prev,
          step: 'error',
          progressMessage: 'Lỗi trong quá trình xử lý',
          error: msg,
        }));
        if (
          activeQueueRunIdRef.current === queueContext.runId &&
          activeQueueItemTokenRef.current === queueContext.itemToken &&
          queueStatusRef.current !== null
        ) {
          queueErrorAdvanceTimerRef.current = window.setTimeout(() => {
            setTrackerState((prev) => ({ ...prev, isOpen: false }));
            processNextInQueue(queueContext);
          }, 1200);
        }
      }
    } finally {
      clearActiveOcrController(ocrController);
      endUploadOp(opToken);
    }
  }
  async function startMemberSourcesOcrQueue(
    items: QueuedSourceItem[],
    scopedMember?: FamilyMember,
  ): Promise<void> {
    if (items.length === 0) return;
    if (
      queueStagingRef.current ||
      queueStatusRef.current ||
      activeQueueRunIdRef.current !== null ||
      isUploadingRef.current
    ) {
      const msg = 'Đang có hàng đợi xử lý tài liệu chạy. Hãy đợi hoàn tất hoặc bấm "Dừng xử lý".';
      showToast(msg, 'info');
      setUploadNotice({ type: 'info', message: msg });
      return;
    }
    const hasRemoteDriveSource = items.some(
      (item) => !item.source.driveFileId.startsWith('local_file_'),
    );
    const isOnlineNow = typeof navigator === 'undefined' || navigator.onLine;
    if (hasRemoteDriveSource && (!driveAuthorized || !isOnlineNow)) {
      const msg = !isOnlineNow
        ? 'Không có kết nối mạng để tải tài liệu từ Google Drive để OCR.'
        : 'Hãy kết nối Google Drive trước khi OCR các tài liệu lưu trên Drive.';
      showToast(msg, 'error');
      setUploadNotice({
        type: 'error',
        message: msg,
        needsDriveConnect: isOnlineNow && !driveAuthorized,
      });
      return;
    }
    setUploadNotice(null);
    if (queueErrorAdvanceTimerRef.current !== null) {
      window.clearTimeout(queueErrorAdvanceTimerRef.current);
      queueErrorAdvanceTimerRef.current = null;
    }
    const runId = Date.now();
    const firstItemToken = `${runId}:1`;
    activeQueueRunIdRef.current = runId;
    activeQueueItemTokenRef.current = firstItemToken;
    completedQueueTokensRef.current.clear();
    updatedQueueMemberIdsRef.current.clear();
    const firstQueueContext: QueueItemContext = { runId, itemToken: firstItemToken };
    const [firstItem, ...remainingItems] = items;
    uploadQueueRef.current = [];
    pendingUploadIdsRef.current = [];
    setUploadQueue([]);
    sourceQueueRef.current = remainingItems;
    setSourceQueue(remainingItems);
    const effectiveScopedMember =
      scopedMember && !isOcrBufferMember(scopedMember) ? scopedMember : undefined;
    updatePickedMemberIdForBatch(effectiveScopedMember?.id);
    batchStagingMemberIdRef.current = effectiveScopedMember?.id || firstItem.member.id;
    activeQueuePrimaryFileSizeRef.current = firstItem.source.fileSize || 0;
    batchFailureCountRef.current = 0;
    queueStartedAtRef.current = Date.now();
    setQueueElapsedSeconds(0);
    setTrackerState((prev) => ({
      ...prev,
      isOpen: false,
      file: new File([], firstItem.source.fileName, {
        type: firstItem.source.mimeType || 'application/octet-stream',
      }),
      memberId: firstItem.member.id,
      step: 'reading_document',
      progressPercent: 10,
      progressMessage: `Đang chuẩn bị OCR "${firstItem.source.fileName}"...`,
      error: null,
      queueContext: firstQueueContext,
    }));
    updateQueueStatus({ current: 1, total: items.length });

    const isAutoDetect = !effectiveScopedMember;
    showToast(
      effectiveScopedMember
        ? `Đã xếp ${items.length} tài liệu của ${effectiveScopedMember.name}; bắt đầu OCR theo hàng đợi.`
        : `Đã xếp ${items.length} tài liệu; bắt đầu tự động nhận diện theo hàng đợi.`,
      'info',
    );
    void requestNotificationPermission();
    void updateBatchNotificationProgress({
      current: 1,
      total: items.length,
      fileName: firstItem.source.fileName,
      memberName: effectiveScopedMember?.name,
      phase: 'Chuẩn bị OCR',
    });
    startSourceQueueOcrPrefetch(items, runId, isAutoDetect);
    void beginExistingSourceOcr(firstItem.member, firstItem.source, firstQueueContext);
  }
  async function getPendingUpload(operationId: string): Promise<PendingUpload | undefined> {
    if (!supportsDurableOfflineQueue() || !offlineOwnerKey) return undefined;
    return localSyncOutbox.getUpload(offlineOwnerKey, operationId);
  }
  async function completePendingUpload(operationId?: string): Promise<void> {
    if (!operationId || !supportsDurableOfflineQueue() || !offlineOwnerKey) return;
    const pending = await getPendingUpload(operationId);
    if (!pending) return;
    await localSyncOutbox.complete(offlineOwnerKey, operationId);
    setPendingLocalUploadCount((count) => Math.max(0, count - 1));
  }
  const triggerAutoCalendarSync = useCallback(async (
    nextMembers: FamilyMember[],
    nextProfiles: Record<string, HealthProfile>,
    options: { force?: boolean } = {},
  ): Promise<AutoCalendarSyncOutcome> => {
    const syncOnce = async (
      syncMembers: FamilyMember[],
      syncProfiles: Record<string, HealthProfile>,
      force: boolean,
    ): Promise<AutoCalendarSyncOutcome> => {
      const authIdentity = authIdentityRef.current;
      if (
        !authIdentity.driveAuthorized ||
        !authIdentity.userEmail ||
        (typeof navigator !== 'undefined' && !navigator.onLine) ||
        autoCalendarSyncInFlightRef.current ||
        (!force && autoCalendarApiDisabledRef.current)
      ) {
        return { status: 'skipped' };
      }

      const followUps = collectFutureFollowUpsForMember(
        syncMembers,
        syncProfiles,
        authIdentity.userEmail,
      );
      if (!followUps.member) return { status: 'no_member' };

      const syncKey = JSON.stringify({
        email: authIdentity.userEmail.trim().toLowerCase(),
        memberId: followUps.member.id,
        todayIso: followUps.todayIso,
        items: followUps.items.map((item) => ({
          key: item.appointmentKey,
          date: item.followUpDate,
          summary: item.summary,
          facility: item.facility || '',
          hash: item.contentHash,
        })),
      });

      if (!force && lastAutoCalendarSyncKeyRef.current === syncKey) {
        return { status: 'skipped' };
      }

      autoCalendarSyncInFlightRef.current = true;
      try {
        const plan = await previewPrimaryCalendarSync(
          syncMembers,
          syncProfiles,
          authIdentity.userEmail,
        );
        autoCalendarApiDisabledRef.current = false;
        const hasChanges =
          plan.toCreate.length > 0 ||
          plan.toUpdate.length > 0 ||
          plan.staleEvents.length > 0;

        let outcome: AutoCalendarSyncOutcome = {
          status: 'synced',
          created: 0,
          updated: 0,
          deleted: 0,
          unchanged: plan.unchanged.length,
          failed: 0,
        };

        if (hasChanges) {
          const result = await executePrimaryCalendarSync(plan, {
            removeStaleEvents: true,
          });
          outcome = {
            status: 'synced',
            created: result.created,
            updated: result.updated,
            deleted: result.deleted,
            unchanged: result.unchanged,
            failed: result.failed,
          };
          digitizationLogger.log(
            result.failed > 0 ? 'warn' : 'info',
            'auto_calendar_sync',
            `Tự động đồng bộ Google Calendar cho ${followUps.member.name}: thêm ${result.created}, cập nhật ${result.updated}, gỡ ${result.deleted}, lỗi ${result.failed}`,
            result,
          );
        }
        if (outcome.failed === 0) {
          lastAutoCalendarSyncKeyRef.current = syncKey;
        }
        return outcome;
      } catch (error) {
        if (error instanceof CalendarApiDisabledError) {
          autoCalendarApiDisabledRef.current = true;
          lastAutoCalendarSyncKeyRef.current = syncKey;
          digitizationLogger.log(
            'warn',
            'auto_calendar_sync_api_disabled',
            `Tạm bỏ qua tự động đồng bộ Google Calendar: ${error.message}`,
          );
          return { status: 'api_disabled', message: error.message };
        }
        if (error instanceof CalendarPermissionError) {
          digitizationLogger.log(
            'warn',
            'auto_calendar_sync_permission',
            `Chưa có quyền Google Calendar khi tự động đồng bộ: ${error.message}`,
          );
          return { status: 'permission_required', message: error.message };
        }
        const message =
          error instanceof Error
            ? error.message
            : 'Lỗi tự động đồng bộ Google Calendar.';
        digitizationLogger.log(
          'error',
          'auto_calendar_sync_error',
          `Lỗi tự động đồng bộ Google Calendar: ${message}`,
        );
        return { status: 'error', message };
      } finally {
        autoCalendarSyncInFlightRef.current = false;
      }
    };

    if (autoCalendarSyncPromiseRef.current) {
      const pending = autoCalendarSyncPendingRef.current;
      autoCalendarSyncPendingRef.current = {
        members: nextMembers,
        profiles: nextProfiles,
        force: Boolean(options.force || pending?.force),
      };
      return autoCalendarSyncPromiseRef.current;
    }

    const run = (async (): Promise<AutoCalendarSyncOutcome> => {
      let request = {
        members: nextMembers,
        profiles: nextProfiles,
        force: Boolean(options.force),
      };
      while (true) {
        autoCalendarSyncPendingRef.current = null;
        const outcome = await syncOnce(request.members, request.profiles, request.force);
        const pending = autoCalendarSyncPendingRef.current;
        if (!pending) return outcome;
        request = pending;
      }
    })();
    let trackedRun: Promise<AutoCalendarSyncOutcome>;
    trackedRun = run.finally(() => {
      if (autoCalendarSyncPromiseRef.current === trackedRun) {
        autoCalendarSyncPromiseRef.current = null;
      }
    });
    autoCalendarSyncPromiseRef.current = trackedRun;
    return trackedRun;
  }, []);

  const refreshSyncVersionDigest = useCallback(async (targetWorkspace: HealthDriveWorkspace) => {
    if (
      targetWorkspace.rootFolderId === 'local_offline_workspace' ||
      !authIdentityRef.current.driveAuthorized
    ) {
      return;
    }
    try {
      const snapshot = await fetchWorkspaceSyncVersionSnapshot(targetWorkspace);
      if (snapshot.digest) {
        lastSyncedVersionDigestRef.current = snapshot.digest;
        lastAutoSyncAtRef.current = Date.now();
      }
    } catch (error) {
      console.warn('[Periodic Sync] Không thể cập nhật phiên bản Drive snapshot:', error);
    }
  }, []);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleLocalProfileSaved = () => {
      lastAutoSyncAtRef.current = Date.now();
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const activeWorkspace = workspaceRef.current;
        if (
          !activeWorkspace ||
          activeWorkspace.rootFolderId === 'local_offline_workspace' ||
          !authIdentityRef.current.driveAuthorized ||
          (typeof navigator !== 'undefined' && !navigator.onLine)
        ) {
          return;
        }
        void refreshSyncVersionDigest(activeWorkspace);
      }, 1500);
    };
    window.addEventListener('health-drive-profile-saved', handleLocalProfileSaved);
    return () => {
      window.removeEventListener('health-drive-profile-saved', handleLocalProfileSaved);
      if (timer !== null) clearTimeout(timer);
    };
  }, [refreshSyncVersionDigest]);

  const runManualOrphanRawReconcile = useCallback(async (
    targetWorkspace: HealthDriveWorkspace,
    currentProfiles: Record<string, HealthProfile>,
  ) => {
    if (
      targetWorkspace.rootFolderId === 'local_offline_workspace' ||
      !authIdentityRef.current.driveAuthorized
    ) {
      return;
    }
    try {
      const result = await reconcileOrphanRawFilesForWorkspace(
        targetWorkspace,
        currentProfiles,
      );
      if (result.recoveredCount > 0 || result.deduplicatedCount > 0) {
        const mergedProfiles = {
          ...profilesRef.current,
          ...result.updatedProfiles,
        };
        profilesRef.current = mergedProfiles;
        setProfiles(mergedProfiles);
        digitizationLogger.log(
          'info',
          'orphan_raw_reconcile',
          `Đã khôi phục ${result.recoveredCount} tệp mồ côi và dọn ${result.deduplicatedCount} bản trùng chính xác trong raw_files.`,
          { details: result.details, deduplicatedFileIds: result.deduplicatedFileIds },
        );
      }
      if (result.deduplicatedCount > 0) {
        showToast(`Đã dọn ${result.deduplicatedCount} tệp trùng chính xác khỏi thư mục Drive.`, 'success');
      }
      if (result.errors.length > 0) {
        showToast(result.errors[0], 'error');
      }
      const contentCleanup = await cleanupWorkspaceDuplicates(
        targetWorkspace,
        loadHealthProfile,
        saveHealthProfile,
        listRawFiles,
        async (fileId) => trashOrUnlinkDriveFile(fileId),
        restoreTrashedDriveFile,
        undefined,
        async (member, fileId, desiredName) => renameRawHealthFile(member, fileId, desiredName),
      );
      if (
        contentCleanup.deletedRawFiles > 0 ||
        contentCleanup.renamedRawFiles > 0 ||
        contentCleanup.mergedEvents > 0
      ) {
        await reloadProfiles(targetWorkspace, { skipCalendarSync: true });
        digitizationLogger.log(
          'info',
          'ocr_content_dedup',
          `Đối soát raw_files: đổi tên ${contentCleanup.renamedRawFiles} tệp trùng tên, dọn ${contentCleanup.deletedRawFiles} tệp bị trùng/bao hàm và hợp nhất ${contentCleanup.mergedEvents} sự kiện.`,
          contentCleanup,
        );
        if (contentCleanup.renamedRawFiles > 0) {
          showToast(
            `Đã đổi tên ${contentCleanup.renamedRawFiles} tài liệu trùng tên trên Drive.`,
            'success',
          );
        }
        if (contentCleanup.deletedRawFiles > 0) {
          showToast(
            `Đã dọn ${contentCleanup.deletedRawFiles} tệp có nội dung trùng hoặc đã nằm trong tài liệu đầy đủ hơn.`,
            'success',
          );
        }
      }
      if (contentCleanup.errors > 0) {
        showToast(`Đối chiếu nội dung OCR hoàn tất nhưng còn ${contentCleanup.errors} lỗi cần kiểm tra.`, 'error');
      }
    } catch (error) {
      digitizationLogger.log(
        'error',
        'orphan_raw_reconcile_error',
        error instanceof Error
          ? `Lỗi đối chiếu tệp mồ côi raw_files: ${error.message}`
          : 'Lỗi đối chiếu tệp mồ côi raw_files.',
      );
    }
  }, []);

  async function handleManualSync(
    options: { autoCreate?: boolean; interactive?: boolean; background?: boolean } = {},
  ): Promise<boolean> {
    if (isHeavyAiTaskRunning({ isSummarizing: isSummarizingRef.current, isRefining: isRefiningRef.current })) {
      if (options.interactive) {
        showToast('Đang phân tích hoặc chuẩn hóa hồ sơ bằng AI. Vui lòng chờ hoàn tất rồi đồng bộ.', 'info');
      }
      return false;
    }
    if (!driveAuthorized) {
      if (options.background) return false;
      showToast('Đang mở trang đăng nhập Google Drive để kích hoạt đồng bộ 2 chiều...', 'info');
      onConnectDrive();
      return false;
    }

    const reportUnifiedSyncToast = (calendarOutcome: AutoCalendarSyncOutcome) => {
      if (!options.interactive) return;
      if (lastProfileSyncErrorRef.current) {
        showToast(lastProfileSyncErrorRef.current, 'error');
        return;
      }
      if (calendarOutcome.status === 'synced') {
        const parts: string[] = [];
        if (calendarOutcome.created > 0) parts.push(`thêm ${calendarOutcome.created}`);
        if (calendarOutcome.updated > 0) parts.push(`cập nhật ${calendarOutcome.updated}`);
        if (calendarOutcome.deleted > 0) parts.push(`gỡ ${calendarOutcome.deleted} lịch cũ`);
        if (calendarOutcome.failed > 0 && parts.length === 0) {
          showToast(
            `Đã đồng bộ Drive, nhưng đồng bộ Google Calendar lỗi ${calendarOutcome.failed} lịch hẹn.`,
            'error',
          );
        } else if (parts.length > 0) {
          showToast(
            `Đã đồng bộ Drive & Google Calendar (${parts.join(', ')} lịch hẹn)${calendarOutcome.failed > 0 ? `, lỗi ${calendarOutcome.failed}` : ''}!`,
            calendarOutcome.failed > 0 ? 'error' : 'success',
          );
        } else if (calendarOutcome.unchanged > 0) {
          showToast(
            `Đã đồng bộ Drive & Google Calendar (${calendarOutcome.unchanged} lịch hẹn đã khớp)!`,
            'success',
          );
        } else {
          showToast('Đã đồng bộ Drive & Google Calendar thành công!', 'success');
        }
        return;
      }
      if (calendarOutcome.status === 'permission_required') {
        showToast(
          'Đã đồng bộ Drive! Hãy cấp quyền Google Calendar để đồng bộ luôn lịch tái khám.',
          'info',
        );
        setShowGoogleCalendarSyncModal(true);
        return;
      }
      if (calendarOutcome.status === 'api_disabled') {
        showToast(
          'Đã đồng bộ Drive thành công! (Google Calendar API chưa bật trên Google Cloud.)',
          'info',
        );
        return;
      }
      if (calendarOutcome.status === 'no_member') {
        showToast(
          'Đã đồng bộ Drive thành công! (Email tài khoản hiện tại chưa gắn vào thành viên nào để đồng bộ Calendar.)',
          'info',
        );
        return;
      }
      if (calendarOutcome.status === 'error') {
        showToast(
          `Đã đồng bộ Drive, nhưng đồng bộ Google Calendar gặp lỗi: ${calendarOutcome.message}`,
          'error',
        );
        return;
      }
      showToast('Đã đồng bộ dữ liệu Google Drive thành công!', 'success');
    };

    const cleanEmail = userEmail ? userEmail.trim().toLowerCase() : null;
    const savedRootId = cleanEmail
      ? localStorage.getItem(`${PROFILE_ROOT_KEY}_${cleanEmail}`)
      : null;
    if (savedRootId && workspace?.rootFolderId !== savedRootId) {
      const opened = await openWorkspace(savedRootId, {
        silentSuccessToast: Boolean(options.interactive),
        skipCalendarSync: true,
      });
      if (opened) {
        const activeWorkspace = workspaceRef.current;
        if (activeWorkspace && activeWorkspace.rootFolderId !== 'local_offline_workspace') {
          await runManualOrphanRawReconcile(activeWorkspace, profilesRef.current);
          const calendarOutcome = await triggerAutoCalendarSync(
            activeWorkspace.family.members,
            profilesRef.current,
            { force: true },
          );
          reportUnifiedSyncToast(calendarOutcome);
        }
        return true;
      }
      // Stale savedRootId was cleaned up by openWorkspace; continue below to find or autoCreate!
    }
    if (!workspace || workspace.rootFolderId === 'local_offline_workspace') {
      setIsSyncing(true);
      if (options.interactive) {
        showToast('Đang quét và đồng bộ Google Drive & Google Calendar...', 'info');
      }
      try {
        const discovered = await findExistingHealthWorkspace();
        if (discovered) {
          const synchronized = await applyPendingMemberDeletions(discovered);
          if (cleanEmail) {
            localStorage.setItem(
              `${PROFILE_ROOT_KEY}_${cleanEmail}`,
              synchronized.rootFolderId
            );
          }
          localStorage.setItem(PROFILE_ROOT_KEY, synchronized.rootFolderId);
          workspaceRef.current = synchronized;
          setWorkspace(synchronized);
          setSelectedMemberId(
            findMemberForEmail(synchronized.family.members, userEmail)?.id ||
              synchronized.family.members[0]?.id ||
              '',
          );
          const loadedProfiles = await reloadProfiles(synchronized, { skipCalendarSync: true });
          await runManualOrphanRawReconcile(synchronized, loadedProfiles);
          const calendarOutcome = await triggerAutoCalendarSync(
            synchronized.family.members,
            profilesRef.current,
            { force: true },
          );
          setErrorMessage('');
          reportUnifiedSyncToast(calendarOutcome);
          return true;
        } else if (options.autoCreate) {
          showToast('Đang khởi tạo thư mục Sức khỏe Gia đình mới trên Google Drive...', 'info');
          await handleCreateWorkspace();
          return true;
        } else {
          showToast('Không tìm thấy thư mục "Suc khoe gia dinh" trên Drive của bạn. Hãy bấm "Tạo kho dữ liệu".', 'info');
          return false;
        }
      } catch (error) {
        const message = error instanceof Error
          ? error.message
          : 'Không thể tìm hoặc mở thư mục Sức khỏe Gia đình trên Google Drive.';
        setErrorMessage(message);
        return false;
      } finally {
        setIsSyncing(false);
      }
    }
    const isBackgroundSync = Boolean(options.background && !options.interactive);
    const hasPendingLocalChanges =
      pendingLocalUploadCountRef.current > 0 ||
      hasPendingWorkspaceProfileSync(workspace.family.members, profilesRef.current);
    if (isBackgroundSync && !hasPendingLocalChanges && lastSyncedVersionDigestRef.current) {
      try {
        const snapshot = await fetchWorkspaceSyncVersionSnapshot(workspace);
        if (snapshot.digest && snapshot.digest === lastSyncedVersionDigestRef.current) {
          lastAutoSyncAtRef.current = Date.now();
          return true;
        }
      } catch (error) {
        if (isMissingWorkspaceError(error)) {
          console.warn('[Sync] Lightweight background check detected missing workspace:', workspace.rootFolderId);
        } else {
          console.warn('[Sync] Background version check skipped:', error);
          return false;
        }
      }
    }
    lastAutoSyncAtRef.current = Date.now();
    if (isBackgroundSync) {
      setIsSyncing(true);
    } else {
      setIsLoading(true);
    }
    if (options.interactive) {
      showToast('Đang đồng bộ dữ liệu Google Drive & Google Calendar...', 'info');
    }
    try {
      const loaded = await openHealthWorkspace(workspace.rootFolderId);
      const synchronized = await applyPendingMemberDeletions(loaded);
      workspaceRef.current = synchronized;
      setWorkspace(synchronized);
      const loadedProfiles = await reloadProfiles(synchronized, { skipCalendarSync: true });
      if (!isBackgroundSync) {
        await runManualOrphanRawReconcile(synchronized, loadedProfiles);
      }
      const calendarOutcome = await triggerAutoCalendarSync(
        synchronized.family.members,
        profilesRef.current,
        { force: !isBackgroundSync },
      );

      // Tự động đồng bộ quyền truy cập cho thành viên nếu là Admin
      if (isWorkspaceAdmin && !isBackgroundSync) {
        void syncHealthWorkspaceMemberAssignments(synchronized).catch(err => {
          console.warn('[Sync] Tự động đồng bộ quyền Drive thất bại:', err);
        });
      }
      reportUnifiedSyncToast(calendarOutcome);
      return true;
    } catch (error) {
      const isMissing = isMissingWorkspaceError(error);
      if (isMissing) {
        console.warn('[Sync] Thư mục workspace hiện tại không còn tồn tại trên Drive:', workspace.rootFolderId);
        if (!isWorkspaceAdmin) {
          markWorkspaceUnavailable(
            workspace.rootFolderId,
            'Kho dữ liệu trên Drive đã bị xóa hoặc mất liên kết. Dữ liệu đã lưu vẫn được giữ để xem; tải tài liệu mới đã bị khóa.',
          );
          return false;
        }
        purgeDeletedWorkspaceState(userEmail);
        if (userEmail) {
          const cleanUser = userEmail.trim().toLowerCase();
          localStorage.removeItem(`${PROFILE_ROOT_KEY}_${cleanUser}`);
          localStorage.removeItem(PROFILE_ROOT_KEY);
          localStorage.removeItem(`health_ws_cache_${encodeURIComponent(cleanUser)}`);
          void unregisterHealthWorkspace(workspace.rootFolderId).catch(() => {});
        }
        try {
          const discovered = await findExistingHealthWorkspace();
          if (discovered) {
            const synchronized = await applyPendingMemberDeletions(discovered);
            workspaceRef.current = synchronized;
            setWorkspace(synchronized);
            setSelectedMemberId(
              findMemberForEmail(synchronized.family.members, userEmail)?.id ||
                synchronized.family.members[0]?.id ||
                '',
            );
            setRootIdInput(synchronized.rootFolderId);
            const loadedProfiles = await reloadProfiles(synchronized, { skipCalendarSync: true });
            await runManualOrphanRawReconcile(synchronized, loadedProfiles);
            showToast('Kho dữ liệu cũ không còn trên Drive. Đã tự động kết nối kho "Suc khoe gia dinh" mới.', 'success');
            return true;
          } else if (options.autoCreate) {
            await handleCreateWorkspace();
            return true;
          } else {
            showToast('Kho dữ liệu trên Drive không còn tồn tại. Hãy bấm "Tạo kho dữ liệu" để khởi tạo lại.', 'info');
            return false;
          }
        } catch (recoveryErr) {
          console.warn('[Sync] Không thể tự động tìm kho thay thế:', recoveryErr);
        }
      }
      if (options.interactive || (!isBackgroundSync && !(error instanceof Error && isDriveAuthExpiredNotice(error.message)))) {
        showToast(
          error instanceof Error ? error.message : 'Lỗi khi đồng bộ dữ liệu với Drive.',
          'error',
        );
      }
      return false;
    } finally {
      lastAutoSyncAtRef.current = Date.now();
      if (isBackgroundSync) {
        setIsSyncing(false);
      } else {
        setIsLoading(false);
      }
    }
  }
  handleManualSyncRef.current = handleManualSync;
  pendingLocalUploadCountRef.current = pendingLocalUploadCount;
  useEffect(() => {
    if (
      !driveAuthorized ||
      !userEmail ||
      !workspace ||
      workspace.rootFolderId === 'local_offline_workspace'
    ) return;
    const AUTO_RESUME_SYNC_COOLDOWN_MS = 2 * 60_000;
    let cancelled = false;
    const syncWhenAvailable = async (forceCheck = false) => {
      if (cancelled || syncOnResumeInFlightRef.current || periodicSyncPollInFlightRef.current) return;
      const hasPendingLocalChanges =
        pendingLocalUploadCountRef.current > 0 ||
        hasPendingWorkspaceProfileSync(workspaceRef.current?.family.members || [], profilesRef.current);
      if (
        !forceCheck &&
        !hasPendingLocalChanges &&
        Date.now() - lastAutoSyncAtRef.current < AUTO_RESUME_SYNC_COOLDOWN_MS
      ) {
        return;
      }
      if (
        !canRunBackgroundSyncTask({
          isLoading: isLoadingRef.current,
          isSyncing: isSyncingRef.current,
          isUploading: isUploadingRef.current,
          isSummarizing: isSummarizingRef.current,
          isRefining: isRefiningRef.current,
          isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
          isStagingQueue: queueStagingRef.current,
        })
      ) {
        if (
          isHeavyAiTaskRunning({
            isSummarizing: isSummarizingRef.current,
            isRefining: isRefiningRef.current,
          })
        ) {
          deferredRemoteSyncRef.current = true;
        }
        return;
      }
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (!isGoogleTokenValid() && !(await trySilentRefresh())) {
        return;
      }
      if (
        cancelled ||
        !authIdentityRef.current.driveAuthorized ||
        !canRunBackgroundSyncTask({
          isLoading: isLoadingRef.current,
          isSyncing: isSyncingRef.current,
          isUploading: isUploadingRef.current,
          isSummarizing: isSummarizingRef.current,
          isRefining: isRefiningRef.current,
          isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
          isStagingQueue: queueStagingRef.current,
        })
      ) {
        if (
          isHeavyAiTaskRunning({
            isSummarizing: isSummarizingRef.current,
            isRefining: isRefiningRef.current,
          })
        ) {
          deferredRemoteSyncRef.current = true;
        }
        return;
      }
      syncOnResumeInFlightRef.current = true;
      try {
        await handleManualSyncRef.current({ background: true });
      } finally {
        syncOnResumeInFlightRef.current = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncWhenAvailable(false);
    };
    const onOnline = () => {
      void syncWhenAvailable(true);
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [driveAuthorized, userEmail, workspace?.rootFolderId]);

  useEffect(() => {
    if (
      !driveAuthorized ||
      !userEmail ||
      !workspace ||
      workspace.rootFolderId === 'local_offline_workspace'
    ) {
      return;
    }

    const PERIODIC_POLL_INTERVAL_MS = 5 * 60_000;
    const PERIODIC_POLL_MIN_IDLE_MS = 2 * 60_000;
    let cancelled = false;
    const pollForRemoteChanges = async () => {
      const currentWorkspace = workspaceRef.current;
      if (
        cancelled ||
        !currentWorkspace ||
        currentWorkspace.rootFolderId === 'local_offline_workspace' ||
        periodicSyncPollInFlightRef.current ||
        syncOnResumeInFlightRef.current ||
        Date.now() - lastAutoSyncAtRef.current < PERIODIC_POLL_MIN_IDLE_MS ||
        (typeof document !== 'undefined' && document.visibilityState !== 'visible') ||
        (typeof navigator !== 'undefined' && !navigator.onLine)
      ) {
        return;
      }
      if (
        !canRunBackgroundSyncTask({
          isLoading: isLoadingRef.current,
          isSyncing: isSyncingRef.current,
          isUploading: isUploadingRef.current,
          isSummarizing: isSummarizingRef.current,
          isRefining: isRefiningRef.current,
          isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
          isStagingQueue: queueStagingRef.current,
        })
      ) {
        if (
          isHeavyAiTaskRunning({
            isSummarizing: isSummarizingRef.current,
            isRefining: isRefiningRef.current,
          })
        ) {
          deferredRemoteSyncRef.current = true;
        }
        return;
      }
      if (!isGoogleTokenValid() && !(await trySilentRefresh())) {
        return;
      }
      if (cancelled || !authIdentityRef.current.driveAuthorized) return;

      periodicSyncPollInFlightRef.current = true;
      try {
        const snapshot = await fetchWorkspaceSyncVersionSnapshot(currentWorkspace);
        if (cancelled || !snapshot.digest) return;

        const previousDigest = lastSyncedVersionDigestRef.current;
        if (!previousDigest) {
          lastSyncedVersionDigestRef.current = snapshot.digest;
          return;
        }
        if (snapshot.digest === previousDigest) {
          return;
        }

        if (
          !canRunBackgroundSyncTask({
            isLoading: isLoadingRef.current,
            isSyncing: isSyncingRef.current,
            isUploading: isUploadingRef.current,
            isSummarizing: isSummarizingRef.current,
            isRefining: isRefiningRef.current,
            isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
            isStagingQueue: queueStagingRef.current,
          })
        ) {
          if (
            isHeavyAiTaskRunning({
              isSummarizing: isSummarizingRef.current,
              isRefining: isRefiningRef.current,
            })
          ) {
            deferredRemoteSyncRef.current = true;
          }
          return;
        }

        digitizationLogger.log(
          'info',
          'periodic_sync_detected',
          'Phát hiện thay đổi mới từ Google Drive (modifiedTime/version), đang tự động đồng bộ hồ sơ.',
        );
        const loaded = await openHealthWorkspace(currentWorkspace.rootFolderId);
        const synchronized = await applyPendingMemberDeletions(loaded);
        if (
          cancelled ||
          !canRunBackgroundSyncTask({
            isLoading: isLoadingRef.current,
            isSyncing: isSyncingRef.current,
            isUploading: isUploadingRef.current,
            isSummarizing: isSummarizingRef.current,
            isRefining: isRefiningRef.current,
            isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
            isStagingQueue: queueStagingRef.current,
          })
        ) {
          if (
            isHeavyAiTaskRunning({
              isSummarizing: isSummarizingRef.current,
              isRefining: isRefiningRef.current,
            })
          ) {
            deferredRemoteSyncRef.current = true;
          }
          return;
        }
        workspaceRef.current = synchronized;
        setWorkspace(synchronized);
        await reloadProfiles(synchronized);
        lastAutoSyncAtRef.current = Date.now();
      } catch (error) {
        if (
          isMissingWorkspaceError(error) &&
          workspaceRef.current?.rootFolderId === currentWorkspace.rootFolderId
        ) {
          markWorkspaceUnavailable(
            currentWorkspace.rootFolderId,
            'Kho dữ liệu trên Drive không còn khả dụng. Dữ liệu đã lưu vẫn được giữ để xem; tải tài liệu mới đã bị khóa.',
          );
        } else {
          console.warn('[Periodic Sync] Lightweight metadata check skipped:', error);
        }
      } finally {
        periodicSyncPollInFlightRef.current = false;
      }
    };

    const intervalId = window.setInterval(() => {
      void pollForRemoteChanges();
    }, PERIODIC_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [driveAuthorized, userEmail, workspace?.rootFolderId, markWorkspaceUnavailable]);

  useEffect(() => {
    if (
      !deferredRemoteSyncRef.current ||
      !driveAuthorized ||
      !userEmail ||
      !workspace ||
      workspace.rootFolderId === 'local_offline_workspace' ||
      syncOnResumeInFlightRef.current ||
      periodicSyncPollInFlightRef.current ||
      (typeof navigator !== 'undefined' && !navigator.onLine)
    ) {
      return;
    }
    if (
      !canRunBackgroundSyncTask({
        isLoading,
        isSyncing,
        isUploading,
        isSummarizing,
        isRefining,
        isQueueActive: queueStatus !== null || activeQueueRunIdRef.current !== null,
        isStagingQueue: queueStagingRef.current,
      })
    ) {
      return;
    }
    deferredRemoteSyncRef.current = false;
    void (async () => {
      if (!isGoogleTokenValid() && !(await trySilentRefresh())) {
        return;
      }
      if (!authIdentityRef.current.driveAuthorized) return;
      await handleManualSyncRef.current({ background: true });
    })();
  }, [driveAuthorized, userEmail, workspace?.rootFolderId, isLoading, isSyncing, isUploading, isSummarizing, isRefining, queueStatus]);
  async function handleFactoryReset(): Promise<boolean> {
    if (isLoading || isUploading || uploadQueueRef.current.length > 0) {
      showToast('Hãy đợi các thao tác tải lên hoặc đồng bộ hiện tại kết thúc rồi thử xóa lại.', 'info');
      return false;
    }
    const normalizeEmail = (email?: string | null) => email?.trim().toLowerCase() || '';
    const currentEmail = normalizeEmail(userEmail || getSignedInGoogleEmail());
    const isOnline = typeof navigator !== 'undefined' && navigator.onLine;
    const hasRemoteWorkspace = Boolean(
      workspace && workspace.rootFolderId !== 'local_offline_workspace',
    );
    const selfMember = workspace?.family.members.find(
      (m) => normalizeEmail(m.email) === currentEmail,
    );
    let confirmed = false;
    let willDeleteEntireWorkspace = false;
    let willDeleteSelfMember = false;
    if (isWorkspaceAdmin) {
      willDeleteEntireWorkspace = isOnline && driveAuthorized && hasRemoteWorkspace;
      confirmed = await confirm({
        title: 'Xóa toàn bộ kho dữ liệu gia đình?',
        message: willDeleteEntireWorkspace
          ? 'Toàn bộ nội dung trong thư mục Workspace "Suc khoe gia dinh" trên Google Drive và dữ liệu sức khỏe của mọi thành viên sẽ bị xóa vĩnh viễn. Không thể hoàn tác.'
          : 'Toàn bộ dữ liệu sức khỏe, cache và hàng đợi chưa đồng bộ trên thiết bị này sẽ bị xóa vĩnh viễn. Dữ liệu trên Google Drive không bị xóa' +
            (hasRemoteWorkspace && !isOnline ? ' vì thiết bị đang offline.' : hasRemoteWorkspace ? ' vì Drive chưa được kết nối.' : '.') +
            ' Không thể khôi phục.',
        confirmLabel: 'Xóa toàn bộ kho dữ liệu',
      });
    } else {
      willDeleteSelfMember = isOnline && driveAuthorized && hasRemoteWorkspace && Boolean(selfMember);
      confirmed = await confirm({
        title: selfMember ? `Xóa dữ liệu hồ sơ của bạn (${selfMember.name})?` : 'Xóa dữ liệu trên thiết bị?',
        message: willDeleteSelfMember && selfMember
          ? `Thư mục tài liệu gốc (ảnh, PDF) và file hồ sơ JSON của riêng bạn sẽ bị xóa vĩnh viễn khỏi Google Drive. Bạn sẽ rời khỏi không gian gia đình này. Dữ liệu của các thành viên khác trong gia đình vẫn được giữ nguyên vẹn. Không thể hoàn tác.`
          : 'Toàn bộ dữ liệu hồ sơ và bộ nhớ tạm (cache) trên thiết bị này sẽ được dọn sạch.',
        confirmLabel: selfMember ? 'Xóa dữ liệu của tôi' : 'Xóa dữ liệu thiết bị',
      });
    }
    if (!confirmed) return false;
    if (willDeleteEntireWorkspace) {
      onDriveWorkspaceReset();
    }
    
    setIsLoading(true);
    isResettingRef.current = true;
    discoveryAttemptedRef.current = true;
    // 1. Lưu lại các tham số cần thiết
    const oldRootFolderId = workspace?.rootFolderId;
    const oldUserEmail = userEmail;
    // 2. Tạo trạng thái mới sạch sẽ
    const freshWs = createDefaultLocalWorkspace(userEmail);
    const freshProf = {};
    try {
      // 3. Xóa dữ liệu Google Drive và Registry nếu có quyền
      if (willDeleteEntireWorkspace && oldRootFolderId) {
        showToast('Đang xóa toàn bộ thư mục Workspace trên Google Drive...', 'info');
        await deleteHealthWorkspaceFolder(oldRootFolderId);
      } else if (willDeleteSelfMember && selfMember && workspace) {
        showToast('Đang xóa tài liệu và hồ sơ cá nhân của bạn trên Google Drive...', 'info');
        try {
          await deleteDriveFamilyMember(workspace, selfMember.id);
        } catch (delError) {
          console.warn('[FactoryReset] Lỗi khi xóa hồ sơ thành viên trên Google Drive:', delError);
        }
      }
      // 4. Xóa cache "Sổ đăng ký" (Registry) ngay lập tức để Sync/Discovery không tìm lại folder cũ
      if (oldUserEmail) {
        await clearWorkspaceCache(oldUserEmail).catch(() => {});
      }
      
      // 5. Xóa các key quan trọng trong localStorage
      localStorage.removeItem(PROFILE_ROOT_KEY);
      localStorage.removeItem(LOCAL_WORKSPACE_KEY);
      localStorage.removeItem(LOCAL_PROFILES_KEY);
      if (oldUserEmail) {
        const emailSuffix = `_${encodeURIComponent(oldUserEmail.trim().toLowerCase())}`;
        localStorage.removeItem(`${PROFILE_ROOT_KEY}${emailSuffix}`);
        localStorage.removeItem(`${LOCAL_WORKSPACE_KEY}${emailSuffix}`);
        localStorage.removeItem(`${LOCAL_PROFILES_KEY}${emailSuffix}`);
        localStorage.removeItem(offlineCacheKey(LOCAL_WORKSPACE_KEY, oldUserEmail));
        localStorage.removeItem(offlineCacheKey(LOCAL_PROFILES_KEY, oldUserEmail));
      }
      // 6. Xóa Capacitor Filesystem (Offline outbox queue)
      if (supportsDurableOfflineQueue()) {
        try {
          await localSyncOutbox.clearAll();
        } catch (e) { /* ignore FS errors */ }
      }
      // 7. Quét và dọn dẹp sâu LocalStorage
      if (typeof localStorage !== 'undefined') {
        const exactKeys = new Set([
          'health_offline_workspace_v2',
          'health_offline_profiles_v2',
          'family_health_ai_digitization_logs',
        ]);
        const keyPrefixes = [
          `${LOCAL_WORKSPACE_KEY}_`,
          `${LOCAL_PROFILES_KEY}_`,
          `${PROFILE_ROOT_KEY}_`,
          'health_ocr_recovery_v1_',
          'health_pending_member_deletions_v1_',
          'health_local_profile_',
        ];
        const keysToRemove: string[] = [];
        for (let index = 0; index < localStorage.length; index += 1) {
          const key = localStorage.key(index);
          if (key && (exactKeys.has(key) || keyPrefixes.some((p) => key.startsWith(p)))) {
            keysToRemove.push(key);
          }
        }
        for (const key of keysToRemove) {
          try {
            localStorage.removeItem(key);
          } catch (e) { /* ignore */ }
        }
      }
      // 8. Cập nhật UI sau khi xóa hoàn tất
      workspaceRef.current = freshWs;
      profilesRef.current = freshProf;
      setWorkspace(freshWs);
      setProfiles(freshProf);
      setSelectedMemberId('');
      setRootIdInput('');
      setDigitizationDraft(null);
      updateIdentityResolutionDraft(null);
      setPendingSubjectMember(null);
      setIsCreatingSubjectMember(false);
      setOcrRecoveryJobs([]);
      setPendingLocalUploadCount(0);
      setPendingUploadFiles([]);
      setUploadQueue([]);
      setSourceQueue([]);
      uploadQueueRef.current = [];
      sourceQueueRef.current = [];
      pendingUploadIdsRef.current = [];
      setChatMessages([]);
      setChatInput('');
      digitizationLogger.clearLogs();
      setIsSyncing(false);
      discoveryAttemptedRef.current = true;
      showToast(
        willDeleteEntireWorkspace
          ? 'Đã xóa dữ liệu Workspace trên Google Drive, Firestore và thiết bị.'
          : willDeleteSelfMember
            ? 'Đã xóa dữ liệu hồ sơ của bạn trên Google Drive và thiết bị.'
            : 'Đã xóa dữ liệu trên thiết bị.',
        'success',
      );
      return true;
    } catch (err) {
      console.error('[FactoryReset] Reset failed:', err);
      throw err;
    } finally {
      isResettingRef.current = false;
      setIsLoading(false);
    }
  }
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { confirm } = useConfirmDialog();
  const {
    updateInfo,
    isUpdateModalOpen,
    setIsUpdateModalOpen,
    isChecking: isCheckingUpdate,
    checkAppUpdate,
  } = useAppUpdate({
    currentVersion: appVersion,
    updateServerUrl: UPDATE_SERVER_URL,
    onNotification: showToast,
  });
  const members = prioritizeMemberForEmail(workspace?.family.members || [], userEmail);
  membersRef.current = members;
  useEffect(() => {
    const entries = members
      .map((member) => {
        const profile = profiles[member.id];
        return profile ? { member, profile } : undefined;
      })
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    if (entries.length === 0) return;
    void ensureHealthAssistantSearchIndex(entries).catch((error: unknown) => {
      digitizationLogger.log(
        'warn',
        'health_assistant_index_preload_error',
        'Không thể nạp trước chỉ mục hồ sơ; trợ lý sẽ dựng chỉ mục khi cần tra cứu.',
        { error: error instanceof Error ? error.message : String(error) },
      );
    });
  }, [profiles, workspace?.family.members, userEmail]);
  const realMembers = useMemo(() => excludeOcrBufferMembers(members), [members]);
  const visibleMembers = realMembers;
  const duplicateMemberPairs = useMemo<DuplicateMemberPair[]>(
    () =>
      findDuplicateFamilyMemberPairs(members, profiles).filter(
        (pair) => !dismissedDuplicatePairIds.includes(pair.id),
      ),
    [members, profiles, dismissedDuplicatePairIds],
  );
  const openAssistantExternalUrl = useCallback(async (url: string) => {
    try {
      await Browser.open({ url });
    } catch (error) {
      showToast(
        error instanceof Error ? `Không thể mở liên kết: ${error.message}` : 'Không thể mở liên kết.',
        'error',
      );
    }
  }, [showToast]);
  const offlineOwnerKey =
    userEmail?.trim().toLowerCase() ||
    (supportsDurableOfflineQueue() ? 'apk-local-device' : null);
  const canUseLocalWorkspace =
    supportsDurableOfflineQueue() &&
    workspace?.rootFolderId === 'local_offline_workspace';
  useEffect(() => {
    let cancelled = false;
    const activeWorkspace = workspaceRef.current;
    const guestLocalState = loadGuestLocalState();
    if (
      !guestLocalState ||
      !userEmail ||
      !driveAuthorized ||
      !activeWorkspace ||
      activeWorkspace.rootFolderId === 'local_offline_workspace'
    ) {
      setLocalImportAvailable(false);
      return;
    }
    const importMarker = `health_guest_imported_${encodeURIComponent(userEmail.trim().toLowerCase())}_${activeWorkspace.rootFolderId}`;
    if (localStorage.getItem(importMarker) === 'true') {
      setLocalImportAvailable(false);
      return;
    }
    const hasProfileData = Object.values(guestLocalState.profiles).some(
      (profile) => profile.timeline.length > 0 || profile.sources.length > 0,
    );
    const hasMultipleMembers = guestLocalState.workspace.family.members.length > 1;
    void localSyncOutbox.listUploads(APK_LOCAL_OWNER_KEY)
      .then((uploads) => {
        if (!cancelled) {
          setLocalImportAvailable(hasProfileData || hasMultipleMembers || uploads.length > 0);
        }
      })
      .catch((error: unknown) => {
        console.error('[Local data import] Could not inspect stored documents.', error);
        if (!cancelled) setLocalImportAvailable(hasProfileData || hasMultipleMembers);
      });
    return () => {
      cancelled = true;
    };
  }, [driveAuthorized, userEmail, workspace?.rootFolderId]);
  const isWorkspaceAdmin = Boolean(
    !workspace ||
      workspace.rootFolderId === 'local_offline_workspace' ||
      (userEmail &&
        workspace?.family.adminEmail &&
        userEmail.trim().toLowerCase() === workspace.family.adminEmail.trim().toLowerCase())
  );
  useEffect(() => {
    let active = true;
    const folderId =
      driveAuthorized && workspace && workspace.rootFolderId !== 'local_offline_workspace'
        ? workspace.rootFolderId
        : 'local_offline_workspace';
    const loading = loadSharedAiResources(folderId).then(async ({ keys, analysisModel, summaryModel }) => {
      if (!active) return;
      await setSharedGeminiKeys(keys);
      if (summaryModel) setPreferredSummaryModel(summaryModel);
      if (analysisModel) setPreferredAnalysisModel(analysisModel);
    });
    trackSharedGeminiKeysLoad(loading);
    void loading.catch((error: unknown) => {
      if (!active) return;
      console.error('[AI resources] Could not load shared Gemini keys.', error);
      if (folderId !== 'local_offline_workspace') {
        showToast(
          error instanceof Error
            ? `Không tải được Tài nguyên AI: ${error.message}`
            : 'Không tải được Tài nguyên AI từ Drive.',
          'error',
        );
      }
    });
    return () => {
      active = false;
    };
  }, [driveAuthorized, showToast, workspace?.rootFolderId]);
  const selectedMember =
    realMembers.find((m) => m.id === selectedMemberId) || realMembers[0] || null;
  selectedMemberRef.current = selectedMember;
  const selectedProfile = selectedMember ? profiles[selectedMember.id] : null;
  const trackerMember =
    members.find((member) => member.id === trackerState.memberId) || selectedMember;
  // Extract abnormal lab metrics plus recorded vital signs and menstrual cycle days over time
  const metricOptions = useMemo(() => {
    if (!selectedProfile?.timeline) return [];
    const avgPeriod = selectedProfile.cycles ? calculateCycleMetrics(selectedProfile.cycles, selectedProfile.cycleSettings).averagePeriodLength : 5;
    return extractOverviewHealthMetricOptions(
      selectedProfile.timeline,
      selectedMember?.gender,
      selectedProfile.cycles,
    );
  }, [selectedProfile, selectedMember?.gender]);
  useEffect(() => {
    if (metricOptions.length > 0 && !metricOptions.some(({ key }) => key === selectedMetric)) {
      setSelectedMetric(metricOptions[0].key);
    } else if (metricOptions.length === 0 && selectedMetric) {
      setSelectedMetric('');
    }
  }, [metricOptions, selectedMetric]);
  // Chart data for chosen metric
  const chartData = useMemo(() => {
    if (!selectedProfile || !selectedMetric) return [];
    if (selectedMetric === MENSTRUAL_DAYS_KEY) {
      const avgCycle = selectedProfile.cycleSettings?.defaultCycleLength || DEFAULT_CYCLE_LENGTH;
      return buildMenstrualDaysChartData(selectedProfile.cycles || [], avgCycle);
    }
    if (!selectedProfile.timeline) return [];
    return buildHealthMetricChartData(selectedProfile.timeline, selectedMetric);
  }, [selectedProfile, selectedMetric]);
  // Filtered timeline (smart keyword + event type)
  const { keywordMatchedTimeline, filteredTimeline } = useMemo(() => {
    if (!selectedProfile?.timeline) {
      return { keywordMatchedTimeline: [] as HealthEvent[], filteredTimeline: [] as HealthEvent[] };
    }
    const sorted = selectedProfile.timeline
      .map(cleanAndDeduplicateEventData)
      .sort(
        (a, b) =>
          new Date(b.date || b.recordedAt).getTime() -
          new Date(a.date || a.recordedAt).getTime(),
      );
    const typeLabelMap = Object.fromEntries(EVENT_TYPE_OPTIONS.map((opt) => [opt.value, opt.label]));
    const { keywordMatched, filtered } = filterTimelineEvents(sorted, {
      typeFilter: timelineFilter,
      keyword: timelineKeyword,
      memberGender: selectedMember?.gender,
      typeLabelMap,
    });
    return { keywordMatchedTimeline: keywordMatched, filteredTimeline: filtered };
  }, [selectedProfile, timelineFilter, timelineKeyword, selectedMember?.gender]);
  useEffect(() => {
    if (activeTab !== 'timeline' || !pendingTimelineEventId) return;
    const target = document.getElementById(`health-event-${pendingTimelineEventId}`);
    if (!target) return;
    const expansionKey = `${selectedMemberId || ''}:${pendingTimelineEventId}`;
    setExpandedTimelineEventIds((previous) =>
      previous[expansionKey] ? previous : { ...previous, [expansionKey]: true },
    );
    const frameId = window.requestAnimationFrame(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedTimelineEventId(pendingTimelineEventId);
      setPendingTimelineEventId(null);
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [activeTab, filteredTimeline, pendingTimelineEventId, selectedMemberId]);
  useEffect(() => {
    if (!highlightedTimelineEventId) return;
    const timeoutId = window.setTimeout(() => setHighlightedTimelineEventId(null), 2600);
    return () => window.clearTimeout(timeoutId);
  }, [highlightedTimelineEventId]);
  // Follow-up reminders belong to the member profile linked to the signed-in account.
  const [dismissedFollowUpKeys, setDismissedFollowUpKeys] = useState<string[]>(() =>
    readDismissedFollowUpKeys(),
  );
  const handleOpenFollowUpEvent = (memberId: string, eventId: string) => {
    setSelectedMemberId(memberId);
    setTimelineFilter('all');
    setTimelineKeyword('');
    setIsTimelineSearchOpen(false);
    setPendingTimelineEventId(eventId);
    setActiveTab('timeline');
  };
  const handleDismissFollowUp = useCallback((eventId: string, followUpDate: string) => {
    const key = buildFollowUpDismissKey(eventId, followUpDate);
    setDismissedFollowUpKeys((prev) => saveDismissedFollowUpKeys([...prev, key]));
  }, []);
  const upcomingFollowUps = useMemo(
    () =>
      filterVisibleFollowUpReminders(
        getFollowUpRemindersForSignedInMember(members, profiles, userEmail),
        dismissedFollowUpKeys,
      ),
    [members, profiles, userEmail, dismissedFollowUpKeys],
  );
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    void scheduleFollowUpNotifications(
      upcomingFollowUps.map(({ member, event, followUpDate }) => ({
        eventId: event.id,
        eventTitle: event.title,
        followUpDate,
        memberName: member.name,
      })),
    );
  }, [upcomingFollowUps]);
  const [medicationClockTick, setMedicationClockTick] = useState(0);
  useEffect(() => {
    const refreshTick = () => setMedicationClockTick((prev) => prev + 1);
    const intervalId = window.setInterval(refreshTick, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshTick();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  const signedInMedicationMember = useMemo(
    () => findMemberForEmail(members, userEmail) || null,
    [members, userEmail],
  );
  const signedInMedicationProfile = signedInMedicationMember
    ? profiles[signedInMedicationMember.id] || null
    : null;
  const dailyMedicationSchedule = useMemo(() => {
    void medicationClockTick;
    return buildDailyMedicationSchedule(signedInMedicationProfile);
  }, [signedInMedicationProfile, medicationClockTick]);
  const selectedMedicationSchedule = useMemo(() => {
    void medicationClockTick;
    if (!selectedMember || !selectedProfile) return null;
    if (signedInMedicationMember && selectedMember.id === signedInMedicationMember.id) {
      return dailyMedicationSchedule;
    }
    return buildDailyMedicationSchedule(selectedProfile);
  }, [
    selectedMember,
    selectedProfile,
    signedInMedicationMember,
    dailyMedicationSchedule,
    medicationClockTick,
  ]);
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    if (!signedInMedicationMember || !signedInMedicationProfile) {
      void scheduleMedicationNotifications({
        memberId: '',
        memberName: '',
        enabled: false,
        slots: [],
      });
      return;
    }
    const todayLogs = signedInMedicationProfile.medicationLogs?.[dailyMedicationSchedule.dateIso] || {};
    const schedulableMeds = dailyMedicationSchedule.trackedMedications.filter(
      (med) => !med.isPaused && !med.isExpired,
    );
    void scheduleMedicationNotifications({
      memberId: signedInMedicationMember.id,
      memberName: signedInMedicationMember.name,
      enabled: dailyMedicationSchedule.settings.reminderEnabled && schedulableMeds.length > 0,
      slots: dailyMedicationSchedule.slots.map((slot) => {
        const slotItems = schedulableMeds
          .filter((med) => med.effectiveSlots.includes(slot.id))
          .map((med) => {
            const doseKey = buildDoseKey(med.medicationKey, slot.id);
            const doseText =
              med.override?.dosePerIntake?.trim() ||
              med.slotDoses[slot.id] ||
              med.effectiveDosePerIntake;
            return {
              name: med.name,
              dosePerIntake: doseText,
              isMaintenance: med.isMaintenance,
              startDate: med.effectiveStartDate,
              endDate: med.effectiveEndDate,
              takenToday: Boolean(todayLogs[doseKey]?.taken),
            };
          });
        return {
          slotId: slot.id,
          label: slot.label,
          time: slot.time,
          allTakenToday: slot.allTaken,
          items: slotItems,
        };
      }),
    });
  }, [signedInMedicationMember, signedInMedicationProfile, dailyMedicationSchedule]);
  const totalTimelineEvents = useMemo(() => {
    return realMembers.reduce((sum, m) => sum + (profiles[m.id]?.timeline?.length || 0), 0);
  }, [realMembers, profiles]);
  useEffect(() => {
    try {
      clearLegacyHealthDemoData(localStorage);
    } catch (error) {
      console.warn('Không thể dọn workspace mẫu cũ khỏi thiết bị.', error);
    }
  }, []);
  useEffect(() => {
    if (!workspace) {
      setOcrRecoveryJobs([]);
      return;
    }
    try {
      setOcrRecoveryJobs(readOcrRecoveryJobs(workspace.rootFolderId));
    } catch (error) {
      console.error('[OCR recovery] Could not read local recovery metadata.', error);
      setErrorMessage(error instanceof Error ? error.message : 'Không thể khôi phục trạng thái OCR trên thiết bị.');
    }
  }, [workspace?.rootFolderId]);
  const visibleRecoveryJobs = useMemo(() => {
    return ocrRecoveryJobs.filter((job) => {
      if (job.status === 'processing') return false;
      const candidateMember = members.find((candidate) =>
        profiles[candidate.id]?.sources.some((source) => source.driveFileId === job.driveFileId),
      );
      return !candidateMember || !isOcrBufferMember(candidateMember);
    });
  }, [ocrRecoveryJobs, members, profiles]);
  const reloadProfiles = useCallback(async (
    nextWorkspace: HealthDriveWorkspace,
    options: { skipCalendarSync?: boolean } = {},
  ) => {
    const authIdentity = authIdentityRef.current;
    if (nextWorkspace.rootFolderId === 'local_offline_workspace') {
      const localProfiles = Object.fromEntries(
        nextWorkspace.family.members.map((member) => {
          const baseProfile = profilesRef.current[member.id] || createHealthProfile(member);
          const healed = consolidateProfileWithTombstones(baseProfile);
          return [member.id, healed.mergedCount > 0 ? healed.profile : baseProfile];
        }),
      );
      profilesRef.current = localProfiles;
      setProfiles(localProfiles);
      return localProfiles;
    }
    if (!authIdentity.driveAuthorized || !authIdentity.userEmail) return {};
    lastProfileSyncErrorRef.current = '';
    let activeWorkspace = nextWorkspace;
    let pendingMemberSyncError = '';
    if (supportsDurableOfflineQueue()) {
      let pendingMemberSaves: Awaited<ReturnType<typeof localSyncOutbox.listMemberSaves>> = [];
      try {
        pendingMemberSaves = await localSyncOutbox.listMemberSaves(authIdentity.userEmail);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Không thể đọc hàng đợi thành viên cục bộ.';
        pendingMemberSyncError = message;
        digitizationLogger.log('warn', 'pending_sync_status', `Không đọc được hàng đợi member_save: ${message}`);
      }
      for (const operation of pendingMemberSaves) {
        const assignedRootId = localStorage.getItem(
          `${PROFILE_ROOT_KEY}_${authIdentity.userEmail.trim().toLowerCase()}`,
        );
        if (
          operation.workspaceRootId !== activeWorkspace.rootFolderId &&
          (operation.workspaceRootId !== 'local_offline_workspace' || assignedRootId !== activeWorkspace.rootFolderId)
        ) continue;
        try {
          const existing = activeWorkspace.family.members.find((member) => member.id === operation.member.id) ||
            findMemberForEmail(activeWorkspace.family.members, operation.member.email);
          let updated: HealthDriveWorkspace;
          if (!existing) {
            const {
              driveFolderId: _localFolderId,
              profileFileId: _localProfileFileId,
              ...memberInput
            } = operation.member;
            updated = await addDriveFamilyMember(activeWorkspace, memberInput);
          } else {
            const memberUpdates = Object.fromEntries(
              Object.entries(operation.member).filter(([key, value]) =>
                value !== undefined &&
                key !== 'id' &&
                !(
                  (key === 'driveFolderId' && typeof value === 'string' && value.startsWith('local_')) ||
                  (key === 'profileFileId' && typeof value === 'string' && value.startsWith('local_'))
                ) &&
                value !== existing[key as keyof FamilyMember],
              ),
            ) as Partial<FamilyMember>;
            updated = Object.keys(memberUpdates).length > 0
              ? await updateDriveFamilyMember(activeWorkspace, existing.id, memberUpdates)
              : activeWorkspace;
          }
          const savedMember = updated.family.members.find((member) => member.id === operation.member.id) ||
            findMemberForEmail(updated.family.members, operation.member.email);
          if (!savedMember) {
            throw new Error(`Không thể xác định hồ sơ Drive cho thành viên ${operation.member.name}.`);
          }
          if (operation.profile) {
            const savedProfile = await saveHealthProfile(savedMember.profileFileId, {
              ...operation.profile,
              member: savedMember,
            });
            if (savedProfile.syncPending) {
              throw new Error(`Chưa thể đồng bộ hồ sơ thành viên ${savedMember.name}.`);
            }
          }
          await localSyncOutbox.complete(authIdentity.userEmail, operation.id);
          activeWorkspace = updated;
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Không thể đồng bộ thành viên đang chờ.';
          pendingMemberSyncError = [pendingMemberSyncError, message].filter(Boolean).join(' ');
          digitizationLogger.log(
            'warn',
            'pending_sync_status',
            `Đồng bộ member_save thất bại (${operation.member.name}): ${message}`,
            { memberId: operation.member.id, operationId: operation.id },
          );
        }
      }
      if (activeWorkspace !== nextWorkspace) {
        workspaceRef.current = activeWorkspace;
        setWorkspace(activeWorkspace);
      }
    }
    let pendingSaves: PendingProfileSave[] = [];
    let profileOutboxReadable = true;
    let pendingSyncError = pendingMemberSyncError;
    if (supportsDurableOfflineQueue()) {
      try {
        pendingSaves = await localSyncOutbox.listProfileSaves(authIdentity.userEmail);
      } catch (error) {
        profileOutboxReadable = false;
        const message = error instanceof Error ? error.message : 'Không thể đọc hàng đợi hồ sơ cục bộ.';
        pendingSyncError = [pendingSyncError, message].filter(Boolean).join(' ');
        digitizationLogger.log('warn', 'pending_sync_status', `Không đọc được hàng đợi profile_save: ${message}`);
      }
    }
    if (pendingSaves.length > 0) {
      try {
        await flushPendingHealthProfileSaves(activeWorkspace.family.members, authIdentity.userEmail);
        pendingSaves = await localSyncOutbox.listProfileSaves(authIdentity.userEmail);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Không thể đồng bộ thay đổi đang chờ.';
        pendingSyncError = [pendingSyncError, message].filter(Boolean).join(' ');
        console.warn('[Drive sync] Pending profile changes remain on this device.', error);
        if (profileOutboxReadable) {
          pendingSaves = await localSyncOutbox.listProfileSaves(authIdentity.userEmail).catch(() => pendingSaves);
        }
      }
    }
    const entries = await Promise.all(
      activeWorkspace.family.members.map(async (member) => {
        const queuedForMember = (queued: PendingProfileSave) =>
          queued.profileFileId === member.profileFileId ||
          (isLocalProfileFileId(queued.profileFileId) && queued.profile.member.id === member.id) ||
          Boolean(
            isLocalProfileFileId(queued.profileFileId) &&
            queued.profile.member.email &&
            member.email &&
            queued.profile.member.email.trim().toLowerCase() === member.email.trim().toLowerCase(),
          );
        const memberPendingSaves = pendingSaves.filter(queuedForMember);
        try {
          const remote = await loadHealthProfile(member.profileFileId);
          let profile = parseHealthProfile(remote, member);
          for (const queued of memberPendingSaves) {
            profile = mergeHealthProfiles(profile, { ...queued.profile, member });
          }
          const healed = consolidateProfileWithTombstones(profile);
          let needsAutoHealSave = false;
          let autoHealKey = '';
          if (healed.mergedCount > 0 || healed.absorbedEventIds.length > 0) {
            profile = healed.profile;
            autoHealKey = `${member.profileFileId}:${profile.timeline.length}:${[...healed.absorbedEventIds].sort().join(',')}`;
            if (!autoHealAttemptedKeysRef.current.has(autoHealKey)) {
              needsAutoHealSave = true;
            }
          }
          if (memberPendingSaves.length > 0) {
            profile.syncPending = true;
          }
          return [
            member.id,
            profile,
            pendingSyncError && profile.syncPending ? pendingSyncError : null,
            needsAutoHealSave ? autoHealKey : null,
          ] as const;
        } catch (error) {
          const cachedProfile = profilesRef.current[member.id];
          const queuedProfile = memberPendingSaves.at(-1)?.profile;
          let localProfile = cachedProfile?.member.profileFileId === member.profileFileId
            ? cachedProfile
            : queuedProfile;
          if (localProfile) {
            const hasUnsyncedLocalWrite = supportsDurableOfflineQueue() && profileOutboxReadable
              ? memberPendingSaves.length > 0
              : Boolean(
                (cachedProfile?.member.profileFileId === member.profileFileId && cachedProfile.syncPending) ||
                memberPendingSaves.length > 0,
              );
            localProfile = { ...localProfile, member, syncPending: hasUnsyncedLocalWrite };
          }
          return [
            member.id,
            localProfile || null,
            [
              error instanceof Error ? error.message : 'Không tải được hồ sơ.',
              ...(localProfile?.syncPending
                ? [pendingSyncError || 'Đang hiển thị bản cục bộ; thay đổi chưa được xác nhận trên Drive.']
                : []),
            ].filter(Boolean).join(' '),
            null,
          ] as const;
        }
      })
    );
    if (
      authIdentityRef.current.userEmail !== authIdentity.userEmail ||
      !authIdentityRef.current.driveAuthorized
    ) {
      return {};
    }
    const nextProfiles: Record<string, HealthProfile> = {};
    const nextErrors: Record<string, string> = {};
    const profilesToAutoHealPersist: Array<{ member: FamilyMember; profile: HealthProfile; autoHealKey: string }> = [];
    for (const [memberId, profile, error, autoHealKey] of entries) {
      if (profile) {
        nextProfiles[memberId] = profile;
        if (autoHealKey) {
          const targetMember = activeWorkspace.family.members.find((m) => m.id === memberId);
          if (targetMember) {
            profilesToAutoHealPersist.push({ member: targetMember, profile, autoHealKey });
          }
        }
      }
      if (error) nextErrors[memberId] = error;
    }
    const unmatchedPendingSave = pendingSaves.find((queued) =>
      !activeWorkspace.family.members.some((member) =>
        queued.profileFileId === member.profileFileId ||
        (isLocalProfileFileId(queued.profileFileId) && queued.profile.member.id === member.id) ||
        Boolean(
          isLocalProfileFileId(queued.profileFileId) &&
          queued.profile.member.email &&
          member.email &&
          queued.profile.member.email.trim().toLowerCase() === member.email.trim().toLowerCase(),
        ),
      ),
    );
    if (pendingSyncError && unmatchedPendingSave && activeWorkspace.family.members[0]) {
      const memberId = activeWorkspace.family.members[0].id;
      nextErrors[memberId] = [
        nextErrors[memberId],
        `Có thay đổi đang chờ cho thành viên ${unmatchedPendingSave.profile.member.name}; chưa thể ánh xạ vào Workspace này.`,
      ].filter(Boolean).join(' ');
    }
    const stillPendingMembers = getPendingWorkspaceProfileMembers(activeWorkspace.family.members, nextProfiles);
    if (pendingSyncError) {
      lastProfileSyncErrorRef.current = pendingSyncError;
    } else if (stillPendingMembers.length > 0) {
      lastProfileSyncErrorRef.current = `Còn ${stillPendingMembers.length} hồ sơ chờ đồng bộ: ${stillPendingMembers.map((m) => m.name).join(', ')}.`;
    }
    if (stillPendingMembers.length > 0 || pendingSyncError) {
      digitizationLogger.log(
        'warn',
        'pending_sync_status',
        lastProfileSyncErrorRef.current || 'Còn hồ sơ ở trạng thái chờ đồng bộ.',
        {
          pendingMemberIds: stillPendingMembers.map((m) => m.id),
          pendingProfileSaveCount: pendingSaves.length,
        },
      );
    }
    profilesRef.current = nextProfiles;
    setProfiles(nextProfiles);
    for (const [memberId, loadError] of Object.entries(nextErrors)) {
      if (!loadError) continue;
      const offline = isOfflineNoticeMessage(loadError);
      const driveAuthExpired = !offline && isDriveAuthExpiredNotice(loadError);
      digitizationLogger.log(
        offline || driveAuthExpired ? 'warn' : 'error',
        offline ? 'offline_notice' : driveAuthExpired ? 'drive_auth_notice' : 'profile_load_error',
        loadError,
        { memberId },
      );
    }
    const autoHealPromises = profilesToAutoHealPersist.map(({ member, profile, autoHealKey }) => {
      autoHealAttemptedKeysRef.current.add(autoHealKey);
      const expectedEmail = authIdentity.userEmail;
      const expectedWorkspaceId = activeWorkspace.rootFolderId;
      return saveHealthProfile(member.profileFileId, profile)
        .then((saved) => {
          if (
            authIdentityRef.current.userEmail !== expectedEmail ||
            workspaceRef.current?.rootFolderId !== expectedWorkspaceId
          ) {
            return;
          }
          profilesRef.current = { ...profilesRef.current, [member.id]: saved };
          setProfiles((previous) => ({ ...previous, [member.id]: saved }));
        })
        .catch((err) => {
          autoHealAttemptedKeysRef.current.delete(autoHealKey);
          console.warn('[Auto-heal consolidation] Không thể lưu hồ sơ đã hợp nhất:', member.id, err);
        });
    });
    const activeRealMembers = excludeOcrBufferMembers(activeWorkspace.family.members);
    const preferredMemberId =
      findMemberForEmail(activeRealMembers, authIdentityRef.current.userEmail)?.id ||
      activeRealMembers[0]?.id ||
      '';
    setSelectedMemberId((current) =>
      activeRealMembers.some((m) => m.id === current)
        ? current
        : preferredMemberId
    );
    lastAutoSyncAtRef.current = Date.now();
    if (autoHealPromises.length > 0) {
      void Promise.allSettled(autoHealPromises).then(() => {
        if (workspaceRef.current?.rootFolderId === activeWorkspace.rootFolderId) {
          void refreshSyncVersionDigest(activeWorkspace);
        }
      });
    } else {
      void refreshSyncVersionDigest(activeWorkspace);
    }
    if (!options.skipCalendarSync) {
      void triggerAutoCalendarSync(activeWorkspace.family.members, nextProfiles);
    }
    return nextProfiles;
  }, [refreshSyncVersionDigest, triggerAutoCalendarSync]);
  isLoadingRef.current = isLoading;
  isSyncingRef.current = isSyncing;
  isSummarizingRef.current = isSummarizing;
  isRefiningRef.current = isRefining;
  const canManageAiResources =
    isWorkspaceAdmin && (hasRemoteWorkspace || !userEmail || !isSyncing);
  useEffect(() => {
    if (!canManageAiResources && showAiResourcesModal) {
      setShowAiResourcesModal(false);
    }
  }, [canManageAiResources, showAiResourcesModal]);
  const purgeDeletedWorkspaceState = useCallback((email?: string | null) => {
    unavailableWorkspaceRootIdRef.current = null;
    setUnavailableWorkspaceRootId(null);
    const cleanEmail = email ? email.trim().toLowerCase() : null;
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(PROFILE_ROOT_KEY);
      if (cleanEmail) {
        localStorage.removeItem(`${PROFILE_ROOT_KEY}_${cleanEmail}`);
        localStorage.removeItem(`health_ws_cache_${encodeURIComponent(cleanEmail)}`);
        localStorage.removeItem(offlineCacheKey(LOCAL_WORKSPACE_KEY, cleanEmail));
        localStorage.removeItem(offlineCacheKey(LOCAL_PROFILES_KEY, cleanEmail));
      }
      localStorage.removeItem(LOCAL_WORKSPACE_KEY);
      localStorage.removeItem(LOCAL_PROFILES_KEY);
    }
    if (cleanEmail) {
      void clearWorkspaceCache(cleanEmail).catch(() => {});
    }
    const emptyWs = createDefaultLocalWorkspace(cleanEmail);
    workspaceRef.current = emptyWs;
    profilesRef.current = {};
    setWorkspace(emptyWs);
    setProfiles({});
    setErrorMessage('');
    showToast('Kho dữ liệu trên Google Drive đã bị xóa. Ứng dụng đã tự động dọn sạch dữ liệu cũ trên thiết bị.', 'info');
  }, [showToast]);
  const clearRetiredWorkspaceDeviceState = useCallback(async (
    oldWorkspace: HealthDriveWorkspace,
    email: string,
  ) => {
    if (oldWorkspace.rootFolderId === 'local_offline_workspace') return;
    const cleanEmail = email.trim().toLowerCase();
    const cleanupErrors: string[] = [];

    try {
      if (localStorage.getItem(PROFILE_ROOT_KEY) === oldWorkspace.rootFolderId) {
        localStorage.removeItem(PROFILE_ROOT_KEY);
      }
      const accountRootKey = `${PROFILE_ROOT_KEY}_${cleanEmail}`;
      if (localStorage.getItem(accountRootKey) === oldWorkspace.rootFolderId) {
        localStorage.removeItem(accountRootKey);
      }
      localStorage.removeItem(offlineCacheKey(LOCAL_WORKSPACE_KEY, cleanEmail));
      localStorage.removeItem(offlineCacheKey(LOCAL_PROFILES_KEY, cleanEmail));
    } catch (error) {
      cleanupErrors.push(error instanceof Error ? error.message : 'Không thể xóa cache cục bộ cũ.');
    }

    try {
      await clearWorkspaceCache(cleanEmail);
    } catch (error) {
      cleanupErrors.push(error instanceof Error ? error.message : 'Không thể xóa liên kết cache cũ.');
    }

    if (supportsDurableOfflineQueue()) {
      try {
        await localSyncOutbox.discardWorkspaceOperations(
          cleanEmail,
          oldWorkspace.rootFolderId,
          oldWorkspace.family.members.map((member) => member.id),
          oldWorkspace.family.members.map((member) => member.profileFileId),
        );
      } catch (error) {
        cleanupErrors.push(error instanceof Error ? error.message : 'Không thể dọn hàng đợi đồng bộ cũ.');
      }
    }

    try {
      clearOcrRecoveryJobs(oldWorkspace.rootFolderId);
      setOcrRecoveryJobs([]);
    } catch (error) {
      cleanupErrors.push(error instanceof Error ? error.message : 'Không thể dọn trạng thái OCR cũ.');
    }

    if (cleanupErrors.length > 0) {
      console.error('[Workspace switch] Một phần dữ liệu cục bộ cũ chưa được dọn sạch.', cleanupErrors);
      showToast('Đã chuyển kho mới nhưng còn dữ liệu chờ dọn trên thiết bị. Vui lòng tải lại ứng dụng để thử lại.', 'error');
    }
  }, [showToast]);
  const openWorkspace = useCallback(
    async (
      id: string,
      options: { silentSuccessToast?: boolean; skipCalendarSync?: boolean } = {},
    ): Promise<boolean> => {
      const authIdentity = authIdentityRef.current;
      if (!authIdentity.driveAuthorized || !authIdentity.userEmail) return false;
      setIsLoading(true);
      setErrorMessage('');
      try {
        const loaded = await openHealthWorkspace(id.trim());
        const opened = await applyPendingMemberDeletions(loaded);
        if (
          authIdentityRef.current.userEmail !== authIdentity.userEmail ||
          !authIdentityRef.current.driveAuthorized
        ) {
          return false;
        }
        if (unavailableWorkspaceRootIdRef.current === opened.rootFolderId) {
          unavailableWorkspaceRootIdRef.current = null;
          setUnavailableWorkspaceRootId(null);
        }
        if (userEmail) {
          localStorage.setItem(
            `${PROFILE_ROOT_KEY}_${userEmail.trim().toLowerCase()}`,
            opened.rootFolderId
          );
        }
        localStorage.setItem(PROFILE_ROOT_KEY, opened.rootFolderId);
        workspaceRef.current = opened;
        setWorkspace(opened);
        const openedRealMembers = excludeOcrBufferMembers(opened.family.members);
        setSelectedMemberId(
          findMemberForEmail(openedRealMembers, authIdentity.userEmail)?.id ||
            openedRealMembers[0]?.id ||
            '',
        );
        setRootIdInput(opened.rootFolderId);
        await reloadProfiles(opened, { skipCalendarSync: options.skipCalendarSync });
        setErrorMessage('');
        if (!options.silentSuccessToast) {
          showToast('Đã kết nối thư mục Google Drive thành công.', 'success');
        }
        return true;
      } catch (error) {
        const isNotFound = isMissingWorkspaceError(error);
        if (isNotFound) {
          if (isWorkspaceAdmin) {
            purgeDeletedWorkspaceState(userEmail);
          } else {
            markWorkspaceUnavailable(
              id.trim(),
              'Kho dữ liệu trên Drive không còn khả dụng. Dữ liệu đã lưu vẫn được giữ để xem; tải tài liệu mới đã bị khóa.',
            );
          }
          if (isWorkspaceAdmin && userEmail) {
            void unregisterHealthWorkspace(id.trim()).catch(() => {});
          }
        } else {
          setErrorMessage(
            error instanceof Error ? error.message : 'Không thể mở thư mục Drive.'
          );
        }
        return false;
      } finally {
        setIsLoading(false);
      }
    },
    [isWorkspaceAdmin, markWorkspaceUnavailable, purgeDeletedWorkspaceState, reloadProfiles, showToast, userEmail]
  );
  useEffect(() => {
    if (
      !driveAuthorized ||
      !userEmail ||
      !isOnline ||
      (typeof navigator !== 'undefined' && !navigator.onLine)
    ) {
      return;
    }
    let disposed = false;
    let handledAssignmentKey = '';
    const unsubscribe = subscribeHealthWorkspaceAssignments(
      userEmail,
      (assignment) => {
        if (disposed) return;
        if (!assignment) {
          const current = workspaceRef.current;
          if (
            !isWorkspaceAdmin &&
            current &&
            current.rootFolderId !== 'local_offline_workspace'
          ) {
            markWorkspaceUnavailable(
              current.rootFolderId,
              'Workspace đã bị gỡ khỏi tài khoản hoặc bị xóa. Dữ liệu đã lưu vẫn được giữ để xem; tải tài liệu mới đã bị khóa.',
            );
          }
          return;
        }
        const key = `${assignment.rootFolderId}:${assignment.familyFileId}:${assignment.updatedAt}`;
        if (handledAssignmentKey === key) return;
        handledAssignmentKey = key;
        let startedSync = false;
        void (async () => {
          const current = workspaceRef.current;
          let currentWorkspaceUnavailable = Boolean(
            current &&
            unavailableWorkspaceRootIdRef.current === current.rootFolderId,
          );
          if (
            current &&
            current.rootFolderId !== 'local_offline_workspace' &&
            current.rootFolderId !== assignment.rootFolderId &&
            !currentWorkspaceUnavailable
          ) {
            try {
              await fetchWorkspaceSyncVersionSnapshot(current);
            } catch (error) {
              if (isMissingWorkspaceError(error)) {
                currentWorkspaceUnavailable = true;
                markWorkspaceUnavailable(
                  current.rootFolderId,
                  'Kho dữ liệu cũ trên Drive không còn tồn tại. Đang tự động chuyển sang Workspace mới được chia sẻ.',
                );
              } else {
                console.warn('[WorkspaceAccess] Không thể xác minh Workspace hiện tại trước khi chuyển.', error);
              }
            }
          }
          if (
            current &&
            current.rootFolderId !== 'local_offline_workspace' &&
            current.rootFolderId !== assignment.rootFolderId
          ) {
            if (!currentWorkspaceUnavailable) {
              const shouldSwitch = await confirm({
                title: 'Có lời mời Workspace mới',
                message: `Tài khoản ${userEmail} được mời vào một Workspace khác. Bạn có muốn chuyển sang Workspace đó không?`,
                confirmLabel: 'Mở Workspace',
              });
              if (!shouldSwitch) return;
            }
          } else if (
            current?.rootFolderId === assignment.rootFolderId &&
            current.familyFileId === assignment.familyFileId &&
            !currentWorkspaceUnavailable
          ) {
            return;
          }
          setIsSyncing(true);
          startedSync = true;
          const loaded = await openAssignedHealthWorkspace(assignment, userEmail);
          const opened = await applyPendingMemberDeletions(loaded);
          if (
            disposed ||
            authIdentityRef.current.userEmail !== userEmail ||
            !authIdentityRef.current.driveAuthorized
          ) return;
          if (currentWorkspaceUnavailable) {
            if (current && current.rootFolderId !== opened.rootFolderId) {
              profilesRef.current = {};
              setProfiles({});
              await clearRetiredWorkspaceDeviceState(current, userEmail);
            }
            unavailableWorkspaceRootIdRef.current = null;
            setUnavailableWorkspaceRootId(null);
          }
          localStorage.setItem(`${PROFILE_ROOT_KEY}_${userEmail.trim().toLowerCase()}`, opened.rootFolderId);
          localStorage.setItem(PROFILE_ROOT_KEY, opened.rootFolderId);
          workspaceRef.current = opened;
          setWorkspace(opened);
          const assignedRealMembers = excludeOcrBufferMembers(opened.family.members);
          setSelectedMemberId(
            findMemberForEmail(assignedRealMembers, userEmail)?.id ||
              assignedRealMembers[0]?.id ||
              '',
          );
          setRootIdInput(opened.rootFolderId);
          await reloadProfiles(opened);
          showToast('Workspace được liên kết hoặc cập nhật tự động từ Firestore.', 'success');
        })()
          .catch((error: unknown) => {
            if (disposed) return;
            const message = error instanceof Error
              ? error.message
              : 'Không thể mở Workspace được chia sẻ.';
            const isMissing = isMissingWorkspaceError(error);
            const cleanUser = userEmail?.trim().toLowerCase() || '';
            const cleanAdmin = assignment.adminEmail?.trim().toLowerCase() || '';
            const isCurrentUserAdmin = cleanAdmin === cleanUser || assignment.role === 'ADMIN';

            if (isMissing) {
              console.warn('[WorkspaceAccess] Thư mục được chỉ định không còn tồn tại trên Google Drive:', assignment.rootFolderId);
              if (isCurrentUserAdmin) {
                if (userEmail) {
                  localStorage.removeItem(`${PROFILE_ROOT_KEY}_${cleanUser}`);
                  localStorage.removeItem(PROFILE_ROOT_KEY);
                  localStorage.removeItem(`health_ws_cache_${encodeURIComponent(cleanUser)}`);
                  purgeDeletedWorkspaceState(userEmail);
                }
                // Tự động gỡ liên kết chết trên Firestore để không lặp lại lỗi
                void unregisterHealthWorkspace(assignment.rootFolderId).catch(() => {});
                // Tự động tìm kiếm thư mục Drive hợp lệ khác hoặc fallback
                void findExistingHealthWorkspace().then((discovered) => {
                  if (discovered && !disposed) {
                    workspaceRef.current = discovered;
                    setWorkspace(discovered);
                    setRootIdInput(discovered.rootFolderId);
                    void reloadProfiles(discovered);
                    showToast('Kho dữ liệu cũ không còn. Đã tự động kết nối kho "Suc khoe gia dinh" trên Drive.', 'success');
                  } else if (!disposed) {
                    const fallback = createDefaultLocalWorkspace(userEmail);
                    workspaceRef.current = fallback;
                    setWorkspace(fallback);
                    showToast('Kho dữ liệu cũ trên Drive không còn tồn tại. Hãy bấm "Tạo kho dữ liệu" để khởi tạo kho mới.', 'info');
                  }
                }).catch((recoveryError) => {
                  console.error('[WorkspaceAccess] Không thể khôi phục kho Admin sau khi workspace bị xóa.', recoveryError);
                });
                return;
              } else {
                if (workspaceRef.current?.rootFolderId === assignment.rootFolderId) {
                  markWorkspaceUnavailable(
                    assignment.rootFolderId,
                    'Kho dữ liệu được chia sẻ không còn khả dụng. Dữ liệu đã lưu vẫn được giữ để xem; tải tài liệu mới đã bị khóa.',
                  );
                }
                setErrorMessage(
                  `Chưa thể truy cập kho dữ liệu được chia sẻ (ID: ${assignment.rootFolderId}). Hãy nhờ Admin (${assignment.adminEmail}) bấm "Đồng bộ quyền truy cập" trong mục Gia đình.`,
                );
                return;
              }
            }

            setErrorMessage(message);
          })
          .finally(() => {
            if (!disposed && startedSync) setIsSyncing(false);
          });
      },
      (error) => {
        if (disposed) return;
        let displayMessage = error.message;
        if (displayMessage.startsWith('{')) {
          try {
            const parsed = JSON.parse(displayMessage) as { error?: string };
            if (/missing or insufficient permissions|permission-denied/i.test(parsed.error || '')) {
              displayMessage = 'Chưa đủ quyền đọc liên kết Workspace trên Firestore. Vui lòng thử đăng nhập lại Google.';
            } else if (parsed.error) {
              displayMessage = parsed.error;
            }
          } catch {
            // Keep original message if not JSON
          }
        }
        setErrorMessage(displayMessage);
      },
    );
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [
    clearRetiredWorkspaceDeviceState,
    confirm,
    driveAuthorized,
    isOnline,
    isWorkspaceAdmin,
    markWorkspaceUnavailable,
    reloadProfiles,
    showToast,
    userEmail,
  ]);
  useEffect(() => {
    if (
      !driveAuthorized ||
      !userEmail ||
      !hasRemoteWorkspace ||
      !canRunBackgroundSyncTask({
        isLoading: isLoadingRef.current,
        isSyncing: isSyncingRef.current,
        isUploading: isUploadingRef.current,
        isSummarizing: isSummarizingRef.current,
        isRefining: isRefiningRef.current,
        isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
        isStagingQueue: queueStagingRef.current,
      }) ||
      (typeof navigator !== 'undefined' && !navigator.onLine)
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (
        !canRunBackgroundSyncTask({
          isLoading: isLoadingRef.current,
          isSyncing: isSyncingRef.current,
          isUploading: isUploadingRef.current,
          isSummarizing: isSummarizingRef.current,
          isRefining: isRefiningRef.current,
          isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
          isStagingQueue: queueStagingRef.current,
        })
      ) {
        return;
      }
      void triggerAutoCalendarSync(members, profiles);
    }, 800);
    return () => window.clearTimeout(timer);
  }, [driveAuthorized, userEmail, hasRemoteWorkspace, members, profiles, triggerAutoCalendarSync]);

  const hasPendingProfileSync = useMemo(
    () => hasPendingWorkspaceProfileSync(workspace?.family.members || [], profiles),
    [profiles, workspace?.family.members],
  );
  const syncStatus = useMemo(
    () =>
      computeTopBarSyncStatus({
        isCurrentWorkspaceUnavailable,
        isOnline,
        isSyncing,
        isLoading,
        isUploading,
        pendingLocalUploadCount,
        hasPendingProfileSync,
        driveAuthorized,
        hasUserEmail: Boolean(userEmail),
        hasRemoteWorkspace: Boolean(workspace && workspace.rootFolderId !== 'local_offline_workspace'),
      }),
    [driveAuthorized, hasPendingProfileSync, isCurrentWorkspaceUnavailable, isOnline, isSyncing, isLoading, isUploading, pendingLocalUploadCount, workspace, userEmail],
  );
  // Auto-connect to Drive Workspace on login
  useEffect(() => {
    if (
      !driveAuthorized ||
      !userEmail ||
      !isOnline ||
      (typeof navigator !== 'undefined' && !navigator.onLine) ||
      isResettingRef.current ||
      cacheOwnerEmail !== normalizedUserEmail
    ) return;
    const shouldRefreshCachedWorkspace = shouldRefreshCachedWorkspaceRef.current;
    
    // Skip if already connected (unless force refresh) or if we already tried discovery and failed
    if (
      workspace &&
      workspace.rootFolderId !== 'local_offline_workspace' &&
      !shouldRefreshCachedWorkspace
    ) return;
    
    if (!workspace && discoveryAttemptedRef.current && !shouldRefreshCachedWorkspace) return;
    shouldRefreshCachedWorkspaceRef.current = false;
    let cancelled = false;
    setIsSyncing(true);
    const savedRootId = localStorage.getItem(
      `${PROFILE_ROOT_KEY}_${userEmail.trim().toLowerCase()}`
    );
    async function autoConnectDriveWorkspace() {
      try {
        if (savedRootId) {
          try {
            const loaded = await openHealthWorkspace(savedRootId.trim());
            const opened = await applyPendingMemberDeletions(loaded);
            if (!cancelled) {
              setWorkspace(opened);
              const savedRealMembers = excludeOcrBufferMembers(opened.family.members);
              setSelectedMemberId(
                findMemberForEmail(savedRealMembers, userEmail)?.id ||
                  savedRealMembers[0]?.id ||
                  '',
              );
              setRootIdInput(opened.rootFolderId);
              setIsSyncing(false);
              await reloadProfiles(opened);
              if (lastProfileSyncErrorRef.current) {
                showToast(lastProfileSyncErrorRef.current, 'error');
              } else {
                showToast('Đã kết nối và đồng bộ 2 chiều dữ liệu từ Google Drive.', 'success');
              }
              return;
            }
          } catch (savedError) {
            console.warn('[Auto-Connect] Saved root folder failed, searching Drive...', savedError);
            if (isMissingWorkspaceError(savedError)) {
              const cleanUser = userEmail.trim().toLowerCase();
              localStorage.removeItem(`${PROFILE_ROOT_KEY}_${cleanUser}`);
              localStorage.removeItem(PROFILE_ROOT_KEY);
              if (workspaceRef.current?.rootFolderId === savedRootId) {
                markWorkspaceUnavailable(
                  savedRootId,
                  'Kho dữ liệu trên Drive không còn khả dụng. Dữ liệu đã lưu vẫn được giữ để xem; tải tài liệu mới đã bị khóa.',
                );
              }
            }
          }
        }
        const assignmentPromise = readHealthWorkspaceAssignment(userEmail).then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        const assignmentResult = await assignmentPromise;
        const assignment = 'value' in assignmentResult ? assignmentResult.value : null;
        if ('error' in assignmentResult) {
          const message = assignmentResult.error instanceof Error
            ? assignmentResult.error.message
            : 'Không thể kiểm tra lời mời Workspace.';
          console.warn('[Auto-Connect] Không thể kiểm tra lời mời Workspace:', message);
        }
        if (cancelled) return;
        if (
          !assignment &&
          workspaceRef.current &&
          unavailableWorkspaceRootIdRef.current === workspaceRef.current.rootFolderId
        ) {
          setIsSyncing(false);
          return;
        }
        if (assignment) {
          const cleanUser = userEmail.trim().toLowerCase();
          const cleanAdmin = assignment.adminEmail?.trim().toLowerCase() || '';
          const isCurrentUserAdmin = cleanAdmin === cleanUser || assignment.role === 'ADMIN';

          try {
            const loaded = await openAssignedHealthWorkspace(assignment, userEmail);
            const opened = await applyPendingMemberDeletions(loaded);
            if (!cancelled) {
              const cachedWorkspace = workspaceRef.current;
              if (
                cachedWorkspace &&
                cachedWorkspace.rootFolderId !== opened.rootFolderId &&
                unavailableWorkspaceRootIdRef.current === cachedWorkspace.rootFolderId
              ) {
                profilesRef.current = {};
                setProfiles({});
                await clearRetiredWorkspaceDeviceState(cachedWorkspace, userEmail);
                unavailableWorkspaceRootIdRef.current = null;
                setUnavailableWorkspaceRootId(null);
              }
              localStorage.setItem(`${PROFILE_ROOT_KEY}_${cleanUser}`, opened.rootFolderId);
              localStorage.setItem(PROFILE_ROOT_KEY, opened.rootFolderId);
              setWorkspace(opened);
              const autoRealMembers = excludeOcrBufferMembers(opened.family.members);
              setSelectedMemberId(
                findMemberForEmail(autoRealMembers, userEmail)?.id ||
                  autoRealMembers[0]?.id ||
                  '',
              );
              setRootIdInput(opened.rootFolderId);
              setIsSyncing(false);
              await reloadProfiles(opened);
              showToast(
                isCurrentUserAdmin
                  ? 'Đã kết nối kho dữ liệu Google Drive thành công.'
                  : 'Đã mở không gian gia đình được chia sẻ từ Google Drive.',
                'success',
              );
              return;
            }
          } catch (error) {
            const message = error instanceof Error
              ? error.message
              : 'Không thể xác minh hoặc mở thư mục được chia sẻ.';
            const isMissing = isMissingWorkspaceError(error);
            const isForbidden = /forbidden|403|permission/i.test(message);

            if (isMissing) {
              if (isCurrentUserAdmin) {
                localStorage.removeItem(`${PROFILE_ROOT_KEY}_${cleanUser}`);
                localStorage.removeItem(PROFILE_ROOT_KEY);
                localStorage.removeItem(`health_ws_cache_${encodeURIComponent(cleanUser)}`);
                purgeDeletedWorkspaceState(userEmail);
                void unregisterHealthWorkspace(assignment.rootFolderId).catch(() => {});
                console.info('[Auto-Connect] Đã gỡ bỏ đăng ký thư mục Admin bị xóa trên Drive, tiếp tục tìm kiếm...');
              } else {
                if (workspaceRef.current?.rootFolderId === assignment.rootFolderId) {
                  markWorkspaceUnavailable(
                    assignment.rootFolderId,
                    'Kho dữ liệu được chia sẻ không còn khả dụng. Dữ liệu đã lưu vẫn được giữ để xem; tải tài liệu mới đã bị khóa.',
                  );
                }
                setErrorMessage(`Chưa liên kết được thư mục của Admin (ID: ${assignment.rootFolderId}). Dữ liệu đã lưu được giữ để xem; hãy nhờ Admin cấp lại liên kết Workspace.`);
                setIsSyncing(false);
                return;
              }
              // Tiếp tục xuống tìm kiếm thư mục Drive hợp lệ hoặc cho phép dùng kho cá nhân
            } else if (isForbidden) {
              setErrorMessage('Bạn không có quyền truy cập thư mục này. Hãy nhờ Admin cấp lại quyền cho email của bạn.');
              setIsSyncing(false);
              return;
            } else {
              setErrorMessage(`Lỗi liên kết: ${message}`);
              setIsSyncing(false);
              return;
            }
          }
        }
        if (discoveryAttemptedRef.current && !shouldRefreshCachedWorkspace) {
          setIsSyncing(false);
          return;
        }
        // Tự động tìm kiếm thư mục Sức khỏe Gia đình đã có trên Drive của tài khoản
        discoveryAttemptedRef.current = true;
        const loaded = await findExistingHealthWorkspace();
        const discovered = loaded
          ? await applyPendingMemberDeletions(loaded)
          : null;
        
        if (!cancelled && discovered) {
          localStorage.setItem(`${PROFILE_ROOT_KEY}_${userEmail.trim().toLowerCase()}`, discovered.rootFolderId);
          setWorkspace(discovered);
          const discoveredRealMembers = excludeOcrBufferMembers(discovered.family.members);
          setSelectedMemberId(
            findMemberForEmail(discoveredRealMembers, userEmail)?.id ||
              discoveredRealMembers[0]?.id ||
              '',
          );
          setRootIdInput(discovered.rootFolderId);
          setIsSyncing(false);
          void reloadProfiles(discovered)
            .then((loadedProfiles) => {
              const totalEvents = discoveredRealMembers.reduce(
                (sum, member) => sum + (loadedProfiles[member.id]?.timeline?.length || 0),
                0,
              );
              showToast(
                `Đã tự động kết nối thư mục "Suc khoe gia dinh" trên Drive (${discoveredRealMembers.length} thành viên, ${totalEvents} hồ sơ).`,
                'success',
              );
            })
            .catch((error: unknown) => {
              console.error('[Auto-Connect] Could not load Drive profiles.', error);
              const message = error instanceof Error
                ? error.message
                : 'Không thể tải hồ sơ sức khỏe từ Google Drive.';
              setErrorMessage(message);
            });
        } else if (!cancelled) {
          // Không tìm thấy lời mời hay thư mục Drive cũ: trạng thái sạch, không báo lỗi giả
          if (!assignment && !('error' in assignmentResult)) {
            setErrorMessage('');
          }
          setIsSyncing(false);
        }
      } catch (err) {
        console.warn('[Auto-Connect Error]:', err);
        if (!cancelled) {
          const message = err instanceof Error
            ? err.message
            : 'Không thể tìm hoặc mở thư mục Sức khỏe Gia đình trên Google Drive.';
          setErrorMessage(message);
        }
      } finally {
        if (!cancelled) setIsSyncing(false);
      }
    }
    void autoConnectDriveWorkspace();
    return () => {
      cancelled = true;
      setIsSyncing(false);
    };
  }, [
    cacheOwnerEmail,
    clearRetiredWorkspaceDeviceState,
    driveAuthorized,
    isOnline,
    markWorkspaceUnavailable,
    normalizedUserEmail,
    reloadProfiles,
    showToast,
    userEmail,
    workspace?.rootFolderId,
  ]);
  // Workspace assignments reload
  const workspaceRootFolderId = workspace?.rootFolderId;
  const workspaceFamilyFileId = workspace?.familyFileId;
  const reloadWorkspaceAssignments = useCallback(async () => {
    if (
      !driveAuthorized ||
      !userEmail ||
      !isOnline ||
      (typeof navigator !== 'undefined' && !navigator.onLine) ||
      !workspaceRootFolderId ||
      workspaceRootFolderId === 'local_offline_workspace' ||
      !workspaceFamilyFileId ||
      !isWorkspaceAdmin
    ) return;
    try {
      const activeWorkspace = workspaceRef.current;
      if (!activeWorkspace ||
          activeWorkspace.rootFolderId !== workspaceRootFolderId ||
          activeWorkspace.familyFileId !== workspaceFamilyFileId) return;
      let assignments = await listHealthWorkspaceAssignments(workspaceRootFolderId);
      const adminRecord = assignments.find(
        (assignment) =>
          assignment.memberEmail.trim().toLowerCase() === activeWorkspace.family.adminEmail.trim().toLowerCase() &&
          assignment.role === 'ADMIN',
      );
      if (!adminRecord?.migrationComplete) {
        await syncHealthWorkspaceMemberAssignments(activeWorkspace);
      }
    } catch (error) {
      console.warn('Lỗi tải quyền chia sẻ:', error);
      setErrorMessage(error instanceof Error ? error.message : 'Không thể đồng bộ quyền chia sẻ Workspace.');
    }
  }, [driveAuthorized, isOnline, isWorkspaceAdmin, setErrorMessage, userEmail, workspaceFamilyFileId, workspaceRootFolderId]);
  useEffect(() => {
    void reloadWorkspaceAssignments();
  }, [reloadWorkspaceAssignments]);
  async function recoverCommittedWorkspaceSharingError(error: unknown): Promise<string | null> {
    if (!(error instanceof WorkspaceSharingSyncError)) return null;
    const updatedWorkspace = error.workspace;
    workspaceRef.current = updatedWorkspace;
    setWorkspace(updatedWorkspace);
    const updatedRealMembers = excludeOcrBufferMembers(updatedWorkspace.family.members);
    if (!updatedRealMembers.some((member) => member.id === selectedMemberId)) {
      setSelectedMemberId(updatedRealMembers[0]?.id || '');
    }
    if (editingMember && !updatedWorkspace.family.members.some((member) => member.id === editingMember.id)) {
      setEditingMember(null);
    }
    try {
      const loadedProfiles = await reloadProfiles(updatedWorkspace);
      profilesRef.current = loadedProfiles;
      setProfiles(loadedProfiles);
      return error.message;
    } catch (refreshError) {
      const reason = refreshError instanceof Error ? refreshError.message : 'Không thể tải lại hồ sơ.';
      return `${error.message} Làm mới dữ liệu cũng thất bại: ${reason}`;
    }
  }
  async function importGuestLocalDataToDrive() {
    const sourceState = loadGuestLocalState();
    const destination = workspaceRef.current;
    if (!sourceState || !userEmail || !driveAuthorized || !destination ||
        destination.rootFolderId === 'local_offline_workspace') {
      showToast('Hãy kết nối Google Drive và mở kho đích trước khi sao chép dữ liệu.', 'error');
      return;
    }
    const confirmed = await confirm({
      title: 'Sao chép dữ liệu trên thiết bị lên Drive?',
      message: `Hồ sơ và tài liệu cục bộ sẽ được sao chép vào kho Drive ${destination.rootFolderId} của ${userEmail}. Bản cục bộ vẫn được giữ trên thiết bị; dữ liệu y tế sẽ được tải lên Google Drive.`,
      confirmLabel: 'Sao chép lên Drive',
      cancelLabel: 'Để sau',
    });
    if (!confirmed) return;
    setIsImportingLocalData(true);
    setErrorMessage('');
    try {
      let nextWorkspace = destination;
      const uploads = await localSyncOutbox.listUploads(APK_LOCAL_OWNER_KEY);
      const uploadsById = new Map(uploads.map((operation) => [operation.id, operation]));
      const nextProfiles = { ...profilesRef.current };
      for (const localMember of sourceState.workspace.family.members) {
        const existingMember =
          nextWorkspace.family.members.find(
            (member) =>
              member.name.trim().toLocaleLowerCase() === localMember.name.trim().toLocaleLowerCase() ||
              Boolean(
                member.email &&
                  localMember.email &&
                  member.email.trim().toLowerCase() === localMember.email.trim().toLowerCase(),
              ),
          );
        let targetMember = existingMember;
        if (!targetMember) {
          const {
            id: localMemberId,
            driveFolderId: _localFolderId,
            profileFileId: _localProfileFileId,
            ...memberInput
          } = localMember;
          const memberId = nextWorkspace.family.members.some((member) => member.id === localMemberId)
            ? `member_${crypto.randomUUID().slice(0, 12)}`
            : localMemberId;
          nextWorkspace = await addDriveFamilyMember(nextWorkspace, { ...memberInput, id: memberId });
          targetMember = nextWorkspace.family.members.find((member) => member.id === memberId);
          if (!targetMember) {
            throw new Error(`Không thể tạo hồ sơ Drive cho ${localMember.name}.`);
          }
          workspaceRef.current = nextWorkspace;
          setWorkspace(nextWorkspace);
        }
        const localProfile = sourceState.profiles[localMember.id] || createHealthProfile(localMember);
        const sourceIdMap = new Map<string, string>();
        const importedSources: HealthSource[] = [];
        for (const source of localProfile.sources) {
          if (!source.driveFileId.startsWith('local_file_')) {
            importedSources.push(source);
            sourceIdMap.set(source.driveFileId, source.driveFileId);
            continue;
          }
          const uploadId = source.driveFileId.slice('local_file_'.length);
          const operation = uploadsById.get(uploadId) ||
            await localSyncOutbox.getUpload(APK_LOCAL_OWNER_KEY, uploadId);
          if (!operation) {
            throw new Error(`Không tìm thấy tệp gốc "${source.fileName}" trên thiết bị.`);
          }
          let uploaded = operation.workspaceRootId === nextWorkspace.rootFolderId
            ? operation.uploadedFile
            : undefined;
          if (!uploaded) {
            const file = await fileFromPendingUpload(operation);
            const sourceEvent = localProfile.timeline.find((event) =>
              event.sourceFileId === source.driveFileId ||
              event.additionalSources?.some((item) => item.driveFileId === source.driveFileId),
            );
            const uploadFileName = createOcrDocumentFileName(
              file.name,
              sourceEvent?.title,
              sourceEvent?.documentIssuedDate,
              sourceEvent?.labMetadata?.reportTime,
              [
                ...(sourceEvent?.vaccinations || []).map((item) => item.administeredDate),
                sourceEvent?.date || '',
              ],
            );
            const uploadFile = uploadFileName === file.name
              ? file
              : new File([file], uploadFileName, { type: file.type, lastModified: file.lastModified });
            uploaded = await uploadRawHealthFile(targetMember, uploadFile, operation.id);
          }
          const sourceEvent = localProfile.timeline.find((event) =>
            event.sourceFileId === source.driveFileId ||
            event.additionalSources?.some((item) => item.driveFileId === source.driveFileId),
          );
          const finalFileName = createOcrDocumentFileName(
            uploaded.name,
            sourceEvent?.title,
            sourceEvent?.documentIssuedDate,
            sourceEvent?.labMetadata?.reportTime,
            [
              ...(sourceEvent?.vaccinations || []).map((item) => item.administeredDate),
              sourceEvent?.date || '',
            ],
          );
          uploaded = await renameRawHealthFile(targetMember, uploaded.id, finalFileName);
          await localSyncOutbox.setUploadedFile(operation, uploaded, nextWorkspace.rootFolderId);
          sourceIdMap.set(source.driveFileId, uploaded.id);
          importedSources.push({
            ...source,
            driveFileId: uploaded.id,
            fileName: uploaded.name,
            mimeType: uploaded.mimeType,
            uploadedAt: uploaded.createdTime,
          });
        }
        const importedProfile: HealthProfile = {
          ...localProfile,
          member: targetMember,
          sources: importedSources,
          timeline: localProfile.timeline.map((event) => ({
            ...event,
            sourceFileId: sourceIdMap.get(event.sourceFileId) || event.sourceFileId,
          })),
        };
        let remoteProfile = nextProfiles[targetMember.id];
        if (!remoteProfile) {
          remoteProfile = existingMember
            ? parseHealthProfile(await loadHealthProfile(targetMember.profileFileId), targetMember)
            : createHealthProfile(targetMember);
        }
        const savedProfile = await saveHealthProfile(
          targetMember.profileFileId,
          mergeHealthProfiles(remoteProfile, importedProfile),
        );
        nextProfiles[targetMember.id] = savedProfile;
        profilesRef.current = nextProfiles;
        setProfiles({ ...nextProfiles });
      }
      workspaceRef.current = nextWorkspace;
      setWorkspace(nextWorkspace);
      localStorage.setItem(
        `health_guest_imported_${encodeURIComponent(userEmail.trim().toLowerCase())}_${nextWorkspace.rootFolderId}`,
        'true',
      );
      setLocalImportAvailable(false);
      showToast('Đã sao chép hồ sơ và tài liệu cục bộ lên Google Drive. Bản trên thiết bị vẫn được giữ lại.', 'success');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không thể sao chép dữ liệu cục bộ lên Google Drive.';
      setErrorMessage(message);
      showToast(`Sao chép chưa hoàn tất; dữ liệu gốc vẫn được giữ trên thiết bị. ${message}`, 'error');
    } finally {
      setIsImportingLocalData(false);
    }
  }
  async function handleCreateWorkspace() {
    if (!driveAuthorized) {
      onConnectDrive();
      return;
    }
    if (isCreatingWorkspaceRef.current) {
      return;
    }
    isCreatingWorkspaceRef.current = true;
    setIsLoading(true);
    setErrorMessage('');
    try {
      let created = await createHealthWorkspace(userEmail || '', userName);
      const previousWorkspace = workspaceRef.current;
      const localProfiles = profilesRef.current;
      if (previousWorkspace?.rootFolderId === 'local_offline_workspace') {
        if (supportsDurableOfflineQueue() && offlineOwnerKey && userEmail) {
          for (const member of previousWorkspace.family.members) {
            await localSyncOutbox.enqueueMemberSave(
              offlineOwnerKey,
              created.rootFolderId,
              member,
              localProfiles[member.id] || profiles[member.id],
              true,
            );
          }
        } else {
          for (const localMember of previousWorkspace.family.members) {
            const existing = created.family.members.find((member) => member.id === localMember.id) ||
              findMemberForEmail(created.family.members, localMember.email);
            if (!existing) {
              const {
                driveFolderId: _localFolderId,
                profileFileId: _localProfileFileId,
                ...memberInput
              } = localMember;
              created = await addDriveFamilyMember(created, memberInput);
            } else {
              const updates = Object.fromEntries(
                Object.entries(localMember).filter(([key, value]) =>
                  value !== undefined &&
                  key !== 'id' &&
                  !(
                    (key === 'driveFolderId' && typeof value === 'string' && value.startsWith('local_')) ||
                    (key === 'profileFileId' && typeof value === 'string' && value.startsWith('local_'))
                  ) &&
                  value !== existing[key as keyof FamilyMember],
                ),
              ) as Partial<FamilyMember>;
              if (Object.keys(updates).length > 0) {
                created = await updateDriveFamilyMember(created, existing.id, updates);
              }
            }
            const savedMember = created.family.members.find((member) => member.id === localMember.id) ||
              findMemberForEmail(created.family.members, localMember.email);
            const profile = localProfiles[localMember.id] || profiles[localMember.id];
            if (savedMember && profile) {
              await saveHealthProfile(savedMember.profileFileId, { ...profile, member: savedMember });
            }
          }
        }
      }
      localStorage.setItem(
        `${PROFILE_ROOT_KEY}_${userEmail?.trim().toLowerCase()}`,
        created.rootFolderId
      );
      workspaceRef.current = created;
      setWorkspace(created);
      setRootIdInput(created.rootFolderId);
      await reloadProfiles(created); // Tải hồ sơ vừa tạo
      showToast('Đã tạo thư mục Suc khoe gia dinh trên Google Drive!', 'success');
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Không thể tạo thư mục gia đình.'
      );
    } finally {
      setIsLoading(false);
      isCreatingWorkspaceRef.current = false;
    }
  }
  async function handleAddMember(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspace || !newMemberName.trim()) return;
    setIsAddingMember(true);
    setErrorMessage('');
    try {
      let isoBirthDate: string | undefined = undefined;
      const rawDate = newMemberBirthDate.trim();
      if (rawDate) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
          isoBirthDate = rawDate;
        } else if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/.test(rawDate)) {
          const [d, m, y] = rawDate.split(/[/.-]/);
          isoBirthDate = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
        } else {
          isoBirthDate = rawDate;
        }
      }
      const candidateName = newMemberName.trim();
      const probableDuplicates = findProbableDuplicateMembersForInput(
        {
          name: candidateName,
          birthDate: isoBirthDate,
          gender: newMemberGender,
        },
        workspace.family.members,
      );
      if (probableDuplicates.length > 0) {
        const dupListText = probableDuplicates
          .map((item) => {
            const dob = item.birthDate ? ` (Sinh ${formatDateVN(item.birthDate)})` : '';
            return `"${item.name}"${dob}`;
          })
          .join(', ');
        const proceed = await confirm({
          title: 'Phát hiện hồ sơ có thể bị trùng',
          message: `Tên "${candidateName}" rất giống với thành viên đã có: ${dupListText}. Nếu đây là cùng một người, bạn nên dùng lại hồ sơ sẵn có thay vì tạo mới. Bạn vẫn muốn tạo hồ sơ riêng biệt chứ?`,
          confirmLabel: 'Vẫn tạo hồ sơ mới',
        });
        if (!proceed) {
          setIsAddingMember(false);
          return;
        }
      }
      const memberId = `member_${crypto.randomUUID().slice(0, 12)}`;
      const memberInput = {
        id: memberId,
        name: candidateName,
        birthDate: isoBirthDate,
        gender: newMemberGender,
        role: 'other',
        email: newMemberEmail.trim().toLowerCase() || undefined,
      };
      if (
        !driveAuthorized ||
        (typeof navigator !== 'undefined' && !navigator.onLine) ||
        workspace.rootFolderId === 'local_offline_workspace'
      ) {
        if (!supportsDurableOfflineQueue() || !offlineOwnerKey) {
          throw new Error('Không thể lưu yêu cầu thêm thành viên ngoại tuyến trên trình duyệt này.');
        }
        const localMember: FamilyMember = {
          ...memberInput,
          driveFolderId: `local_folder_${memberId}`,
          profileFileId: `local_profile_${memberId}`,
        };
        const localProfile = { ...createHealthProfile(localMember), syncPending: true };
        await localSyncOutbox.enqueueMemberSave(
          offlineOwnerKey,
          workspace.rootFolderId,
          localMember,
          localProfile,
          true,
        );
        const next: HealthDriveWorkspace = {
          ...workspace,
          family: {
            ...workspace.family,
            members: [...workspace.family.members, localMember],
            updatedAt: new Date().toISOString(),
          },
        };
        workspaceRef.current = next;
        setWorkspace(next);
        setProfiles((previous) => ({ ...previous, [memberId]: localProfile }));
        setNewMemberName('');
        setNewMemberBirthDate('');
        setNewMemberGender('male');
        setNewMemberEmail('');
        setSelectedMemberId(memberId);
        setActiveTab('timeline');
        showToast(`Đã lưu hồ sơ ${localMember.name} trên thiết bị; sẽ tạo hồ sơ Drive khi kết nối.`, 'info');
        return;
      }
      const next = await addDriveFamilyMember(workspace, {
        ...memberInput,
      });
      workspaceRef.current = next;
      setWorkspace(next);
      setNewMemberName('');
      setNewMemberBirthDate('');
      setNewMemberGender('male');
      setNewMemberEmail('');
      await reloadProfiles(next);
      setSelectedMemberId(memberId);
      setActiveTab('timeline');
      showToast(`Đã thêm thành viên ${newMemberName.trim()} vào hồ sơ gia đình.`, 'success');
    } catch (error) {
      const recoveryMessage = await recoverCommittedWorkspaceSharingError(error);
      setErrorMessage(
        recoveryMessage ||
          (error instanceof Error ? error.message : 'Không thể thêm thành viên.'),
      );
    } finally {
      setIsAddingMember(false);
    }
  }
  async function handleQuickAddMember(name: string): Promise<string | undefined> {
    if (!workspace || !name.trim()) throw new Error('Cần nhập tên thành viên.');
    const candidateName = name.trim();
    const probableDuplicates = findProbableDuplicateMembersForInput(
      { name: candidateName },
      workspace.family.members,
    );
    if (probableDuplicates.length > 0) {
      const dupListText = probableDuplicates.map((item) => `"${item.name}"`).join(', ');
      const proceed = await confirm({
        title: 'Phát hiện hồ sơ tương đồng',
        message: `Tên "${candidateName}" rất giống với ${dupListText} đã có trong gia đình. Bạn vẫn muốn tạo thành viên mới chứ?`,
        confirmLabel: 'Vẫn tạo mới',
      });
      if (!proceed) return undefined;
    }
    setIsAddingMember(true);
    try {
      const memberId = `member_${crypto.randomUUID().slice(0, 12)}`;
      if (
        !driveAuthorized ||
        (typeof navigator !== 'undefined' && !navigator.onLine) ||
        workspace.rootFolderId === 'local_offline_workspace'
      ) {
        if (!supportsDurableOfflineQueue() || !offlineOwnerKey) {
          throw new Error('Không thể lưu yêu cầu thêm thành viên ngoại tuyến trên trình duyệt này.');
        }
        const localMember: FamilyMember = {
          id: memberId,
          name: name.trim(),
          role: 'other',
          driveFolderId: `local_folder_${memberId}`,
          profileFileId: `local_profile_${memberId}`,
        };
        const localProfile = { ...createHealthProfile(localMember), syncPending: true };
        await localSyncOutbox.enqueueMemberSave(
          offlineOwnerKey,
          workspace.rootFolderId,
          localMember,
          localProfile,
          true,
        );
        const next: HealthDriveWorkspace = {
          ...workspace,
          family: {
            ...workspace.family,
            members: [...workspace.family.members, localMember],
            updatedAt: new Date().toISOString(),
          },
        };
        workspaceRef.current = next;
        setWorkspace(next);
        setProfiles((previous) => ({ ...previous, [memberId]: localProfile }));
        showToast(`Đã lưu hồ sơ ${localMember.name} trên thiết bị; sẽ tạo hồ sơ Drive khi kết nối.`, 'info');
        return memberId;
      }
      const next = await addDriveFamilyMember(workspace, {
        id: memberId,
        name: name.trim(),
        role: 'other',
      });
      workspaceRef.current = next;
      setWorkspace(next);
      await reloadProfiles(next);
      showToast(`Đã thêm thành viên ${name.trim()}.`, 'success');
      return memberId;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Không thể thêm thành viên.';
      showToast(msg, 'error');
      throw error;
    } finally {
      setIsAddingMember(false);
    }
  }
  async function handleSaveMember(updates: EditableFamilyMember) {
    if (!workspace || !editingMember) return;
    if (!isWorkspaceAdmin) {
      showToast('Chỉ Quản trị viên mới có quyền sửa thông tin thành viên.', 'error');
      setEditingMember(null);
      return;
    }
    const name = updates.name.trim();
    if (!name) {
      showToast('Họ tên thành viên không được để trống.', 'error');
      return;
    }
    const duplicate = workspace.family.members.some(
      (member) =>
        member.id !== editingMember.id &&
        member.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    if (duplicate) {
      showToast('Tên thành viên này đã có trong gia đình.', 'error');
      return;
    }
    if (updates.birthDate) {
      const parsedDate = new Date(`${updates.birthDate}T00:00:00`);
      if (!Number.isFinite(parsedDate.getTime()) || parsedDate > new Date()) {
        showToast('Ngày sinh không hợp lệ hoặc nằm trong tương lai.', 'error');
        return;
      }
    }
    setIsSavingMember(true);
    setErrorMessage('');
    try {
      if (
        !driveAuthorized ||
        (typeof navigator !== 'undefined' && !navigator.onLine) ||
        workspace.rootFolderId === 'local_offline_workspace'
      ) {
        if (!supportsDurableOfflineQueue() || !offlineOwnerKey) {
          throw new Error('Không thể lưu chỉnh sửa ngoại tuyến trên trình duyệt này.');
        }
        const updatedMember = { ...editingMember, ...updates, name };
        const currentProfile = profilesRef.current[editingMember.id] || profiles[editingMember.id];
        const updatedProfile = currentProfile
          ? {
              ...currentProfile,
              member: updatedMember,
              updatedAt: new Date().toISOString(),
              syncPending: true,
            }
          : undefined;
        await localSyncOutbox.enqueueMemberSave(
          offlineOwnerKey,
          workspace.rootFolderId,
          updatedMember,
          updatedProfile,
          false,
        );
        const next: HealthDriveWorkspace = {
          ...workspace,
          family: {
            ...workspace.family,
            members: workspace.family.members.map((member) =>
              member.id === editingMember.id ? updatedMember : member,
            ),
            updatedAt: new Date().toISOString(),
          },
        };
        workspaceRef.current = next;
        setWorkspace(next);
        if (updatedProfile) {
          profilesRef.current = { ...profilesRef.current, [editingMember.id]: updatedProfile };
          setProfiles((previous) => ({ ...previous, [editingMember.id]: updatedProfile }));
        }
        setEditingMember(null);
        showToast(`Đã lưu chỉnh sửa hồ sơ ${name} trên thiết bị; sẽ đồng bộ khi Drive có thể truy cập.`, 'info');
        return;
      }
      const next = await updateDriveFamilyMember(workspace, editingMember.id, {
        ...updates,
        name,
      });
      workspaceRef.current = next;
      setWorkspace(next);
      const loaded = await reloadProfiles(next);
      profilesRef.current = loaded;
      showToast(`Đã cập nhật thông tin thành viên ${name}.`, 'success');
      setEditingMember(null);
    } catch (error) {
      const recoveryMessage = await recoverCommittedWorkspaceSharingError(error);
      const message = recoveryMessage ||
        (error instanceof Error ? error.message : 'Không thể cập nhật thành viên.');
      setErrorMessage(message);
      showToast(message, 'error');
    } finally {
      setIsSavingMember(false);
    }
  }

  async function handleDeleteFamilyMember(member: FamilyMember) {
    if (!workspace) return;
    const normalizeEmail = (email?: string | null) => email?.trim().toLowerCase() || '';
    const currentEmail = normalizeEmail(userEmail || getSignedInGoogleEmail());
    const adminEmail = normalizeEmail(workspace.family.adminEmail);
    const memberEmail = normalizeEmail(member.email);
    const isSelf = Boolean(currentEmail && memberEmail === currentEmail);

    if (!isWorkspaceAdmin && !isSelf) {
      showToast('Bạn chỉ có quyền xóa hồ sơ của chính mình. Chỉ Quản trị viên mới có quyền xóa hồ sơ của thành viên khác.', 'error');
      return;
    }
    const isAdminProfile = Boolean(adminEmail && memberEmail === adminEmail);
    if (isAdminProfile) {
      showToast('Không thể xóa hồ sơ Admin khỏi Workspace.', 'error');
      return;
    }
    const isLocalWorkspace = workspace.rootFolderId === 'local_offline_workspace';
    const isUnsyncedMember =
      member.driveFolderId.startsWith('local_folder_') &&
      member.profileFileId.startsWith('local_profile_');
    const canSyncRemote = driveAuthorized && (
      typeof navigator === 'undefined' || navigator.onLine
    );
    const confirmed = await confirm({
      title: isSelf && !isWorkspaceAdmin ? `Xóa vĩnh viễn hồ sơ của bạn?` : `Xóa vĩnh viễn hồ sơ của ${member.name}?`,
      message: isSelf && !isWorkspaceAdmin
        ? `Thư mục tài liệu gốc (ảnh, PDF) và file hồ sơ JSON của bạn sẽ bị xóa vĩnh viễn khỏi Google Drive. Bạn sẽ rời khỏi không gian gia đình này. Hồ sơ của các thành viên khác vẫn được giữ nguyên. Không thể hoàn tác.`
        : `Thành viên sẽ bị gỡ khỏi Workspace, xóa lời mời và quyền Drive, đồng thời xóa hồ sơ JSON và toàn bộ tài liệu Drive. Thành viên sẽ không thể liên kết lại Workspace này. Không thể hoàn tác.${!canSyncRemote && !isLocalWorkspace ? ' Yêu cầu sẽ được lưu trên thiết bị và thực hiện khi có mạng.' : ''}`,
      confirmLabel: isSelf && !isWorkspaceAdmin ? 'Xóa hồ sơ của tôi' : 'Xóa vĩnh viễn',
    });
    if (!confirmed) return;
    setIsLoading(true);
    setErrorMessage('');
    try {
      let next: HealthDriveWorkspace;
      let deletionQueuedForSync = false;
      const queueForSync = () => {
        queueMemberDeletion(workspace.rootFolderId, {
          memberId: member.id,
          email: member.email,
          queuedAt: Date.now(),
        });
        deletionQueuedForSync = true;
        return {
          ...workspace,
          family: {
            ...workspace.family,
            members: workspace.family.members.filter((item) => item.id !== member.id),
            updatedAt: new Date().toISOString(),
          },
        };
      };
      if (isLocalWorkspace || isUnsyncedMember) {
        next = {
          ...workspace,
          family: {
            ...workspace.family,
            members: workspace.family.members.filter((item) => item.id !== member.id),
            updatedAt: new Date().toISOString(),
          },
        };
      } else if (canSyncRemote) {
        try {
          const result = await deleteDriveFamilyMember(workspace, member.id);
          next = result.workspace;
        } catch (error) {
          if (!isNetworkUnavailableError(error)) throw error;
          next = queueForSync();
        }
      } else {
        next = queueForSync();
      }
      if (supportsDurableOfflineQueue() && offlineOwnerKey) {
        await localSyncOutbox.discardMemberOperations(
          offlineOwnerKey,
          member.id,
          workspace.rootFolderId,
          member.profileFileId,
        );
      }
      for (const source of profiles[member.id]?.sources || []) {
        forgetOcrRecoveryJob(source.driveFileId);
      }
      workspaceRef.current = next;
      setWorkspace(next);
      setProfiles((previous) => {
        const { [member.id]: _deletedProfile, ...remaining } = previous;
        return remaining;
      });

      if (isSelf && !isWorkspaceAdmin) {
        const freshWs = createDefaultLocalWorkspace(userEmail);
        workspaceRef.current = freshWs;
        setWorkspace(freshWs);
        setProfiles({});
        setSelectedMemberId('');
        setChatMessages([]);
        setActiveTab('overview');
        if (userEmail) {
          await clearWorkspaceCache(userEmail).catch(() => {});
        }
        showToast('Đã xóa thành công hồ sơ cá nhân của bạn và rời khỏi không gian gia đình.', 'success');
        return;
      }

      const remainingRealMembers = excludeOcrBufferMembers(next.family.members);
      setSelectedMemberId(remainingRealMembers[0]?.id || '');
      setChatMessages([]);
      setActiveTab(remainingRealMembers.length ? 'family' : 'overview');
      showToast(
        isLocalWorkspace || isUnsyncedMember
          ? `Đã xóa hồ sơ ${member.name} trên thiết bị này.`
          : canSyncRemote && !deletionQueuedForSync
            ? `Đã xóa thành viên ${member.name}, dữ liệu Drive và quyền truy cập liên quan.`
            : `Đã xóa ${member.name} khỏi danh sách trên thiết bị. Việc xóa Drive và thu hồi quyền sẽ hoàn tất khi có mạng.`,
        (canSyncRemote && !deletionQueuedForSync) || isLocalWorkspace || isUnsyncedMember ? 'success' : 'info',
      );
    } catch (error) {
      const recoveryMessage = await recoverCommittedWorkspaceSharingError(error);
      setErrorMessage(
        recoveryMessage ||
          (error instanceof Error ? error.message : 'Không thể xóa thành viên.'),
      );
    } finally {
      setIsLoading(false);
    }
  }

  async function handleMergeFamilyMembers(
    primary: FamilyMember,
    duplicate: FamilyMember,
    pairId: string,
  ) {
    const activeWorkspace = workspaceRef.current || workspace;
    if (!activeWorkspace) return;
    const isLocalWorkspace = activeWorkspace.rootFolderId === 'local_offline_workspace';
    const isUnsyncedDup =
      duplicate.driveFolderId.startsWith('local_folder_') &&
      duplicate.profileFileId.startsWith('local_profile_');
    const canSyncRemote =
      driveAuthorized && (typeof navigator === 'undefined' || navigator.onLine);

    if (!isLocalWorkspace && !isUnsyncedDup && !isWorkspaceAdmin) {
      showToast('Chỉ Quản trị viên mới có quyền gộp và xóa hồ sơ thành viên trùng trên Drive.', 'error');
      return;
    }
    const adminEmailNorm = activeWorkspace.family.adminEmail?.trim().toLowerCase() || '';
    const dupEmailNorm = duplicate.email?.trim().toLowerCase() || '';
    if (adminEmailNorm && dupEmailNorm && dupEmailNorm === adminEmailNorm) {
      showToast('Không thể xóa hồ sơ Admin. Hãy chọn giữ hồ sơ Admin làm hồ sơ chính.', 'error');
      return;
    }

    const existingPrimaryProfile = profilesRef.current[primary.id] || profiles[primary.id];
    const existingDupProfile = profilesRef.current[duplicate.id] || profiles[duplicate.id];
    const dupEventsCount = existingDupProfile?.timeline?.length || 0;
    const dupSourcesCount = existingDupProfile?.sources?.length || 0;

    const confirmed = await confirm({
      title: `Gộp "${duplicate.name}" vào "${primary.name}"?`,
      message: `Toàn bộ ${dupEventsCount} sự kiện y tế, ${dupSourcesCount} tài liệu gốc, thông tin email/ngày sinh từ "${duplicate.name}" sẽ được hợp nhất sang "${primary.name}" (tự động chống trùng lặp), sau đó hồ sơ thừa "${duplicate.name}" sẽ bị xóa.`,
      confirmLabel: 'Gộp thành 1 hồ sơ',
    });
    if (!confirmed) return;

    setMergingDuplicatePairId(pairId);
    setErrorMessage('');
    try {
      const primaryProfile =
        existingPrimaryProfile ||
        (primary.profileFileId.startsWith('local_')
          ? createHealthProfile(primary)
          : parseHealthProfile(await loadHealthProfile(primary.profileFileId), primary));
      const duplicateProfile =
        existingDupProfile ||
        (duplicate.profileFileId.startsWith('local_')
          ? createHealthProfile(duplicate)
          : parseHealthProfile(await loadHealthProfile(duplicate.profileFileId), duplicate));

      const { mergedMember, mergedProfile } = mergeDuplicateMemberProfiles(
        primary,
        primaryProfile,
        duplicate,
        duplicateProfile,
      );

      // Move physical Drive raw files belonging to the duplicate folder into the primary member folder
      if (!isLocalWorkspace && canSyncRemote && !primary.driveFolderId.startsWith('local_')) {
        for (const source of duplicateProfile.sources) {
          if (
            !source.driveFileId ||
            source.driveFileId.startsWith('local_file_') ||
            source.rawDeletedAt ||
            source.relocatedToMemberId
          ) {
            continue;
          }
          try {
            await moveDriveFileToMember(source.driveFileId, primary);
          } catch (moveErr) {
            console.warn(
              `[Merge Members] Không thể chuyển tệp "${source.fileName}" sang thư mục chính:`,
              moveErr,
            );
          }
        }
      }

      const savedPrimaryProfile = await saveHealthProfile(primary.profileFileId, mergedProfile);

      const memberFieldsChanged =
        mergedMember.email !== primary.email ||
        mergedMember.birthDate !== primary.birthDate ||
        mergedMember.gender !== primary.gender ||
        mergedMember.avatarUrl !== primary.avatarUrl;

      let nextWorkspace = activeWorkspace;
      if (memberFieldsChanged) {
        if (!isLocalWorkspace && !primary.profileFileId.startsWith('local_') && canSyncRemote) {
          nextWorkspace = await updateDriveFamilyMember(nextWorkspace, primary.id, {
            name: mergedMember.name,
            email: mergedMember.email,
            birthDate: mergedMember.birthDate,
            gender: mergedMember.gender,
            role: mergedMember.role,
          });
        } else {
          if (supportsDurableOfflineQueue() && offlineOwnerKey) {
            await localSyncOutbox.enqueueMemberSave(
              offlineOwnerKey,
              nextWorkspace.rootFolderId,
              mergedMember,
              savedPrimaryProfile,
              false,
            );
          }
          nextWorkspace = {
            ...nextWorkspace,
            family: {
              ...nextWorkspace.family,
              members: nextWorkspace.family.members.map((item) =>
                item.id === primary.id ? mergedMember : item,
              ),
              updatedAt: new Date().toISOString(),
            },
          };
        }
      }

      let deletionQueuedForSync = false;
      if (isLocalWorkspace || isUnsyncedDup) {
        nextWorkspace = {
          ...nextWorkspace,
          family: {
            ...nextWorkspace.family,
            members: nextWorkspace.family.members.filter((item) => item.id !== duplicate.id),
            updatedAt: new Date().toISOString(),
          },
        };
      } else if (canSyncRemote) {
        try {
          const result = await deleteDriveFamilyMember(nextWorkspace, duplicate.id);
          nextWorkspace = result.workspace;
        } catch (error) {
          if (!isNetworkUnavailableError(error)) throw error;
          queueMemberDeletion(nextWorkspace.rootFolderId, {
            memberId: duplicate.id,
            email: duplicate.email,
            queuedAt: Date.now(),
          });
          deletionQueuedForSync = true;
          nextWorkspace = {
            ...nextWorkspace,
            family: {
              ...nextWorkspace.family,
              members: nextWorkspace.family.members.filter((item) => item.id !== duplicate.id),
              updatedAt: new Date().toISOString(),
            },
          };
        }
      } else {
        queueMemberDeletion(nextWorkspace.rootFolderId, {
          memberId: duplicate.id,
          email: duplicate.email,
          queuedAt: Date.now(),
        });
        deletionQueuedForSync = true;
        nextWorkspace = {
          ...nextWorkspace,
          family: {
            ...nextWorkspace.family,
            members: nextWorkspace.family.members.filter((item) => item.id !== duplicate.id),
            updatedAt: new Date().toISOString(),
          },
        };
      }

      if (supportsDurableOfflineQueue() && offlineOwnerKey) {
        await localSyncOutbox.discardMemberOperations(
          offlineOwnerKey,
          duplicate.id,
          nextWorkspace.rootFolderId,
          duplicate.profileFileId,
        );
      }
      for (const source of duplicateProfile.sources) {
        forgetOcrRecoveryJob(source.driveFileId);
      }

      workspaceRef.current = nextWorkspace;
      setWorkspace(nextWorkspace);
      const nextProfiles = { ...profilesRef.current, [primary.id]: savedPrimaryProfile };
      delete nextProfiles[duplicate.id];
      profilesRef.current = nextProfiles;
      setProfiles(nextProfiles);

      if (selectedMemberId === duplicate.id) {
        setSelectedMemberId(primary.id);
        selectedMemberIdRef.current = primary.id;
      }
      setChatMessages([]);
      void triggerAutoCalendarSync(nextWorkspace.family.members, nextProfiles);
      showToast(
        deletionQueuedForSync
          ? `Đã gộp dữ liệu sang "${primary.name}". Việc xóa hồ sơ thừa trên Drive sẽ hoàn tất khi có mạng.`
          : `Đã gộp thành công "${duplicate.name}" vào hồ sơ "${primary.name}".`,
        'success',
      );
    } catch (error) {
      const recoveryMessage = await recoverCommittedWorkspaceSharingError(error);
      const message =
        recoveryMessage ||
        (error instanceof Error ? error.message : 'Không thể gộp hồ sơ thành viên.');
      setErrorMessage(message);
      showToast(message, 'error');
    } finally {
      setMergingDuplicatePairId(null);
    }
  }

  async function handleDeleteTimelineEvent(memberId: string, eventId: string) {
    const member = members.find((m) => m.id === memberId) || selectedMember;
    const profile = profilesRef.current[memberId] || profiles[memberId] || selectedProfile;
    if (!member || !profile) return;
    const targetEvent = profile.timeline.find((ev) => ev.id === eventId);

    const confirmed = await confirm({
      title: 'Xóa sự kiện y tế này?',
      message: targetEvent?.title
        ? `Sự kiện "${targetEvent.title}" sẽ bị xóa khỏi dòng thời gian của ${member.name}.`
        : `Sự kiện sẽ bị xóa khỏi dòng thời gian của ${member.name}. Bạn có chắc chắn muốn xóa?`,
      confirmLabel: 'Xóa sự kiện',
    });
    if (!confirmed) return;

    try {
      const nextTimeline = profile.timeline.filter((ev) => ev.id !== eventId);
      const now = new Date().toISOString();
      const deletedEvents = upsertDeletionTombstones(profile.deletedEvents, [{ id: eventId, deletedAt: now }]);
      const updatedProfile: HealthProfile = {
        ...profile,
        timeline: nextTimeline,
        timelineUpdatedAt: now,
        deletedEvents,
        aiDeepAnalysis: undefined,
        aiAnalysis: undefined,
        aiAnalysisInvalidatedAt: now,
        summary: summarizeTimeline(nextTimeline, profile.summary.narrative),
        updatedAt: now,
      };
      const saved = await saveHealthProfile(member.profileFileId, updatedProfile);
      profilesRef.current = { ...profilesRef.current, [member.id]: saved };
      setProfiles((prev) => ({ ...prev, [member.id]: saved }));
      void triggerAutoCalendarSync(members, profilesRef.current);
      showToast('Đã xóa sự kiện y tế thành công.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể xóa sự kiện.', 'error');
    }
  }

  async function handleSaveTimelineEvent(memberId: string, updatedEvent: HealthEvent) {
    const member = members.find((m) => m.id === memberId) || selectedMember;
    const profile = profilesRef.current[memberId] || profiles[memberId] || selectedProfile;
    if (!member || !profile) return;

    setIsSavingTimelineEvent(true);
    try {
      const updatedProfile = updateTimelineEventInProfile(profile, updatedEvent);
      const saved = await saveHealthProfile(member.profileFileId, updatedProfile);
      profilesRef.current = { ...profilesRef.current, [member.id]: saved };
      setProfiles((prev) => ({ ...prev, [member.id]: saved }));
      setEditingTimelineEvent(null);
      void triggerAutoCalendarSync(members, profilesRef.current);
      showToast('Đã lưu thay đổi sự kiện y tế.', 'success');
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể lưu chỉnh sửa.', 'error');
    } finally {
      setIsSavingTimelineEvent(false);
    }
  }

  async function handleDeleteSource(
    memberId: string,
    source: HealthSource,
    deleteLinkedEvents: boolean,
  ) {
    const member = members.find((m) => m.id === memberId);
    const profile = profilesRef.current[memberId] || profiles[memberId];
    if (!member) return;

    try {
      const isRemoteWorkspace = Boolean(workspace && workspace.rootFolderId !== 'local_offline_workspace');
      if (source.driveFileId.startsWith('local_file_')) {
        await deleteLocalSource(source.driveFileId, offlineOwnerKey || 'apk-local-device');
      } else if (!source.rawDeletedAt && isRemoteWorkspace) {
        await deleteOrUnlinkDriveFile(source.driveFileId, member.driveFolderId);
      }

      forgetOcrRecoveryJob(source.driveFileId);

      if (!profile) {
        showToast(`Đã xóa tệp "${source.fileName}" thành công.`, 'success');
        return;
      }

      const updatedProfile = removeHealthSource(
        profile,
        source.driveFileId,
        deleteLinkedEvents,
      );
      const saved = await saveHealthProfile(member.profileFileId, updatedProfile);
      profilesRef.current = { ...profilesRef.current, [member.id]: saved };
      setProfiles((prev) => ({ ...prev, [member.id]: saved }));
      void triggerAutoCalendarSync(members, profilesRef.current);
      showToast(
        deleteLinkedEvents
          ? `Đã xóa tệp "${source.fileName}" và sự kiện liên kết.`
          : `Đã xóa tệp "${source.fileName}"; sự kiện được giữ lại.`,
        'success',
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể xóa tệp.', 'error');
    }
  }

  async function handleDismissMergedEntry(
    memberId: string,
    source: HealthSource,
    canonicalSource?: HealthSource,
    absorbedContribution?: NonNullable<HealthSource['sourceContributions']>[number],
  ) {
    const member = members.find((item) => item.id === memberId);
    const profile = profilesRef.current[memberId] || profiles[memberId];
    if (!member || !profile) throw new Error('Không tìm thấy hồ sơ để cập nhật danh sách tài liệu.');

    const updatedProfile = absorbedContribution
      ? removeHealthSourceContribution(
          profile,
          canonicalSource?.driveFileId || source.mergedIntoFileId || '',
          absorbedContribution,
        )
      : removeHealthSource(profile, source.driveFileId, false);
    const saved = await saveHealthProfile(member.profileFileId, updatedProfile);
    profilesRef.current = { ...profilesRef.current, [member.id]: saved };
    setProfiles((previous) => ({ ...previous, [member.id]: saved }));
    showToast(`Đã xóa "${source.fileName}" khỏi danh sách; sự kiện y tế vẫn được giữ nguyên.`, 'success');
  }

  async function handleRelocateSource(source: HealthSource, fromMemberId: string, toMemberId: string) {
    if (fromMemberId === toMemberId) return;
    const fromMember = members.find((m) => m.id === fromMemberId);
    const toMember = members.find((m) => m.id === toMemberId);
    const fromProfile = profilesRef.current[fromMemberId] || profiles[fromMemberId];
    const toProfile = profilesRef.current[toMemberId] || profiles[toMemberId];
    if (!fromMember || !toMember || !fromProfile || !toProfile) {
      throw new Error('Không tìm thấy hồ sơ nguồn hoặc đích để chuyển tệp.');
    }

    const isRemoteDriveTransfer =
      Boolean(workspace && workspace.rootFolderId !== 'local_offline_workspace') &&
      !source.driveFileId.startsWith('local_file_') &&
      !source.rawDeletedAt &&
      !fromMember.driveFolderId.startsWith('local_') &&
      !toMember.driveFolderId.startsWith('local_');

    let driveFileMoved = false;
    try {
      if (isRemoteDriveTransfer) {
        await moveDriveFileToMember(source.driveFileId, toMember);
        driveFileMoved = true;
      }

      const now = new Date().toISOString();
      const movedEvents: HealthEvent[] = [];
      const removedFromEventIds: Array<{ id: string; deletedAt: string }> = [];

      const nextFromTimeline = (fromProfile.timeline || []).flatMap((ev) => {
        if (ev.sourceFileId === source.driveFileId) {
          movedEvents.push({ ...ev, recordedAt: now });
          removedFromEventIds.push({ id: ev.id, deletedAt: now });
          return [];
        }
        if (ev.additionalSources?.some((as) => as.driveFileId === source.driveFileId)) {
          const remainingAdditional = ev.additionalSources.filter((as) => as.driveFileId !== source.driveFileId);
          return [{
            ...ev,
            ...(remainingAdditional.length > 0 ? { additionalSources: remainingAdditional } : { additionalSources: undefined }),
            recordedAt: now,
          }];
        }
        return [ev];
      });

      const nextFromSources = (fromProfile.sources || []).filter((s) => s.driveFileId !== source.driveFileId);
      const fromDeletedSources = upsertDeletionTombstones(
        fromProfile.deletedSources,
        [{ id: source.driveFileId, deletedAt: now }],
      );
      const fromDeletedEvents = upsertDeletionTombstones(
        fromProfile.deletedEvents,
        removedFromEventIds,
      );

      const updatedFromProfile: HealthProfile = {
        ...fromProfile,
        sources: nextFromSources,
        timeline: nextFromTimeline,
        timelineUpdatedAt: now,
        ...(fromDeletedSources.length > 0 ? { deletedSources: fromDeletedSources } : {}),
        ...(fromDeletedEvents.length > 0 ? { deletedEvents: fromDeletedEvents } : {}),
        aiDeepAnalysis: undefined,
        aiAnalysis: undefined,
        aiAnalysisInvalidatedAt: now,
        summary: summarizeTimeline(nextFromTimeline, fromProfile.summary.narrative),
        updatedAt: now,
      };

      const relocatedSource: HealthSource = {
        ...source,
        relocatedToMemberId: undefined,
        restoredAt: now,
      };
      const hasSourceInTarget = (toProfile.sources || []).some((s) => s.driveFileId === source.driveFileId);
      const nextToSources = hasSourceInTarget
        ? (toProfile.sources || []).map((s) => (s.driveFileId === source.driveFileId ? relocatedSource : s))
        : [...(toProfile.sources || []), relocatedSource];

      const movedEventById = new Map(movedEvents.map((ev) => [ev.id, ev]));
      const mergedToTimeline = [
        ...(toProfile.timeline || []).filter((ev) => !movedEventById.has(ev.id)),
        ...movedEvents,
      ].sort((left, right) => left.date.localeCompare(right.date) || left.recordedAt.localeCompare(right.recordedAt));

      const toDeletedSources = (toProfile.deletedSources || []).filter((t) => t.id !== source.driveFileId);
      const toDeletedEvents = (toProfile.deletedEvents || []).filter((t) => !movedEventById.has(t.id));

      const updatedToProfile: HealthProfile = {
        ...toProfile,
        sources: nextToSources,
        timeline: mergedToTimeline,
        timelineUpdatedAt: now,
        deletedSources: toDeletedSources.length > 0 ? toDeletedSources : undefined,
        deletedEvents: toDeletedEvents.length > 0 ? toDeletedEvents : undefined,
        aiDeepAnalysis: undefined,
        aiAnalysis: undefined,
        aiAnalysisInvalidatedAt: now,
        summary: summarizeTimeline(mergedToTimeline, toProfile.summary.narrative),
        updatedAt: now,
      };

      const savedTo = await saveHealthProfile(toMember.profileFileId, updatedToProfile);
      const savedFrom = await saveHealthProfile(fromMember.profileFileId, updatedFromProfile);

      profilesRef.current = {
        ...profilesRef.current,
        [fromMember.id]: savedFrom,
        [toMember.id]: savedTo,
      };
      setProfiles((prev) => ({
        ...prev,
        [fromMember.id]: savedFrom,
        [toMember.id]: savedTo,
      }));
      void triggerAutoCalendarSync(members, profilesRef.current);
      showToast(`Đã chuyển tệp "${source.fileName}" sang hồ sơ của ${toMember.name}.`, 'success');
    } catch (error) {
      if (driveFileMoved) {
        try {
          await moveDriveFileToMember(source.driveFileId, fromMember);
        } catch (rollbackError) {
          const originalMsg = error instanceof Error ? error.message : 'Lỗi chưa xác định.';
          const rollbackMsg = rollbackError instanceof Error ? rollbackError.message : 'Lỗi chưa xác định.';
          throw new Error(
            `Không thể hoàn tất chuyển tệp (${originalMsg}). Cũng không thể chuyển tệp về thư mục của ${fromMember.name} (${rollbackMsg}).`,
          );
        }
      }
      throw error;
    }
  }

  async function beginDigitization(
    file: File,
    options?: {
      forceUpload?: boolean;
      memberId?: string;
      pendingUploadId?: string;
      uploadedFile?: PendingUpload['uploadedFile'];
      queueContext?: QueueItemContext;
    },
  ) {
    const pendingUploadId = options?.pendingUploadId;
    const queueContext = options?.queueContext;
    const opToken = queueContext?.itemToken || `single_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const uploadOperationId =
      pendingUploadId ||
      (queueContext ? uploadOperationIdsRef.current.get(queueContext.itemToken) : undefined) ||
      uploadOperationIdsByFileRef.current.get(file) ||
      crypto.randomUUID();
    if (queueContext) {
      uploadOperationIdsRef.current.set(queueContext.itemToken, uploadOperationId);
    }
    uploadOperationIdsByFileRef.current.set(file, uploadOperationId);
    if (!workspaceRef.current) {
      if (pendingUploadId) processingPendingUploadIdsRef.current.delete(pendingUploadId);
      const msg = 'Hãy kết nối Google Drive trước khi tải tài liệu.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg, needsDriveConnect: !driveAuthorized });
      if (queueContext && activeQueueRunIdRef.current === queueContext.runId) {
        activeQueueRunIdRef.current = null;
        activeQueueItemTokenRef.current = null;
        completedQueueTokensRef.current.clear();
        updateQueueStatus(null);
        batchStagingMemberIdRef.current = undefined;
        setUploadQueue([]);
        setSourceQueue([]);
        uploadQueueRef.current = [];
        sourceQueueRef.current = [];
        pendingUploadIdsRef.current = [];
      }
      return;
    }
    if (
      queueContext &&
      (activeQueueRunIdRef.current !== queueContext.runId ||
        activeQueueItemTokenRef.current !== queueContext.itemToken)
    ) {
      if (pendingUploadId) processingPendingUploadIdsRef.current.delete(pendingUploadId);
      return;
    }
    const prefetchEntryKey = queueContext?.itemToken || pendingUploadId;
    const prefetchEntry = prefetchEntryKey
      ? queueOcrPrefetchEntriesRef.current.get(prefetchEntryKey)
      : undefined;
    const ocrController = startActiveOcrController();
    beginUploadOp(opToken);
    const currentWorkspace = workspaceRef.current;
    const operationWorkspaceRootId = currentWorkspace.rootFolderId;
    const isLocalOnlyWorkspace =
      currentWorkspace.rootFolderId === 'local_offline_workspace' &&
      supportsDurableOfflineQueue();
    if (!isLocalOnlyWorkspace) {
      try {
        const token = await getValidGoogleAccessToken();
        if (!token) throw new Error('Không lấy được access token.');
      } catch {
        if (pendingUploadId) {
          processingPendingUploadIdsRef.current.delete(pendingUploadId);
          const msg = 'Tài liệu đã được lưu trên thiết bị và sẽ được thử tải lên khi Drive có thể truy cập.';
          showToast(msg, 'info');
          setUploadNotice({ type: 'info', message: msg, needsDriveConnect: true });
          activeQueueRunIdRef.current = null;
          activeQueueItemTokenRef.current = null;
          completedQueueTokensRef.current.clear();
          updateQueueStatus(null);
          batchStagingMemberIdRef.current = undefined;
          setUploadQueue([]);
          setSourceQueue([]);
          uploadQueueRef.current = [];
          sourceQueueRef.current = [];
          pendingUploadIdsRef.current = [];
          clearActiveOcrController(ocrController);
          endUploadOp(opToken);
          return;
        }
        digitizationLogger.log('error', 'drive', 'Lỗi xác thực Google Drive trước khi upload');
        const msg = 'Phiên Google Drive đã hết hạn hoặc chưa được cấp quyền. Vui lòng kết nối lại Drive.';
        showToast(msg, 'error');
        setUploadNotice({ type: 'error', message: msg, needsDriveConnect: true });
        activeQueueRunIdRef.current = null;
        activeQueueItemTokenRef.current = null;
        completedQueueTokensRef.current.clear();
        updateQueueStatus(null);
        batchStagingMemberIdRef.current = undefined;
        setUploadQueue([]);
        setSourceQueue([]);
        uploadQueueRef.current = [];
        sourceQueueRef.current = [];
        pendingUploadIdsRef.current = [];
        clearActiveOcrController(ocrController);
        endUploadOp(opToken);
        return;
      }
    }
    // TỰ ĐỘNG KHỞI TẠO THÀNH VIÊN ĐẦU TIÊN NẾU CHƯA CÓ (Quick Start Flow)
    // SỬ DỤNG REF để lấy danh sách thành viên mới nhất
    if (currentWorkspace.rootFolderId === 'local_offline_workspace' && !isLocalOnlyWorkspace) {
      const msg = 'Hãy kết nối hoặc tạo Workspace Google Drive trước khi tải tài liệu.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg, needsDriveConnect: !driveAuthorized });
      if (pendingUploadId) processingPendingUploadIdsRef.current.delete(pendingUploadId);
      activeQueueRunIdRef.current = null;
      activeQueueItemTokenRef.current = null;
      completedQueueTokensRef.current.clear();
      updateQueueStatus(null);
      batchStagingMemberIdRef.current = undefined;
      setUploadQueue([]);
      setSourceQueue([]);
      uploadQueueRef.current = [];
      sourceQueueRef.current = [];
      pendingUploadIdsRef.current = [];
      clearActiveOcrController(ocrController);
      endUploadOp(opToken);
      return;
    }
    const currentMembers = currentWorkspace.family.members;
    const isAutoDetectFallback =
      !options?.memberId && pickedMemberIdForBatchRef.current === undefined;
    const targetMemberId = options?.memberId || (isAutoDetectFallback ? undefined : selectedMemberIdRef.current || selectedMemberId);
    let effectiveMember = targetMemberId
      ? currentMembers.find((m) => m.id === targetMemberId)
      : findOcrBufferMember(currentMembers);

    if (!effectiveMember) {
      if (isAutoDetectFallback) {
        showToast('Đang chuẩn bị nhận diện tài liệu tự động...', 'info');
      } else {
        showToast('Đang khởi tạo hồ sơ gia đình đầu tiên cho bạn...', 'info');
      }
      setIsUploading(true);
      try {
        const user = auth.currentUser;
        const defaultName = isAutoDetectFallback
          ? OCR_BUFFER_MEMBER_NAME
          : user?.displayName || user?.email?.split('@')[0] || 'Thành viên mới';

        const memberId = `member_${crypto.randomUUID().slice(0, 12)}`;
        const next = await addDriveFamilyMember(currentWorkspace, {
          id: memberId,
          name: defaultName,
          role: 'other',
        });
        workspaceRef.current = next;
        setWorkspace(next);
        const freshProfiles = await reloadProfiles(next);
        profilesRef.current = freshProfiles;
        effectiveMember = next.family.members.find((m) => m.id === memberId) || null;
        if (!effectiveMember) throw new Error('Không thể khởi tạo hồ sơ thành viên mặc định.');
        if (!isAutoDetectFallback) {
          selectedMemberIdRef.current = memberId;
          setSelectedMemberId(memberId);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Lỗi khi tạo hồ sơ đầu tiên.', 'error');
        clearActiveOcrController(ocrController);
        endUploadOp(opToken);
        processNextInQueue(queueContext);
        return;
      }
    }
    if (
      !isLocalOnlyWorkspace &&
      driveAuthorized &&
      (isLocalFolderId(effectiveMember.driveFolderId) || isLocalProfileFileId(effectiveMember.profileFileId))
    ) {
      try {
        const healed = await ensureDriveMemberMaterialized(effectiveMember, workspaceRef.current || currentWorkspace);
        effectiveMember = healed.member;
      } catch (materializeErr) {
        const msg = materializeErr instanceof Error
          ? materializeErr.message
          : 'Không thể khởi tạo thư mục Google Drive cho hồ sơ thành viên.';
        showToast(msg, 'error');
        clearActiveOcrController(ocrController);
        endUploadOp(opToken);
        processNextInQueue(queueContext);
        return;
      }
    }
    // KIỂM TRA HỒ SƠ SẴN SÀNG (Robust Loading for Batch)
    let currentProfile = profilesRef.current[effectiveMember.id] || profiles[effectiveMember.id];
    if (!currentProfile && isLocalOnlyWorkspace) {
      currentProfile = createHealthProfile(effectiveMember);
      profilesRef.current[effectiveMember.id] = currentProfile;
      setProfiles((previous) => ({ ...previous, [effectiveMember!.id]: currentProfile! }));
    }
    if (!currentProfile) {
      try {
        const remote = await loadHealthProfile(effectiveMember.profileFileId);
        currentProfile = parseHealthProfile(remote, effectiveMember);
        profilesRef.current[effectiveMember.id] = currentProfile;
        setProfiles((prev) => ({ ...prev, [effectiveMember.id]: currentProfile! }));
      } catch (profileError) {
        // Nếu vẫn lỗi, thử chờ 1 giây (có thể đang reload) rồi thử lại một lần nữa
        await new Promise(resolve => setTimeout(resolve, 1000));
        try {
          const remote = await loadHealthProfile(effectiveMember.profileFileId);
          currentProfile = parseHealthProfile(remote, effectiveMember);
          profilesRef.current[effectiveMember.id] = currentProfile;
          setProfiles((prev) => ({ ...prev, [effectiveMember.id]: currentProfile! }));
        } catch (retryError) {
          showToast(
            `Đang chuẩn bị hồ sơ cho ${effectiveMember.name}. Vui lòng đợi trong giây lát...`,
            'info',
          );
          // Vẫn cho chạy tiếp nếu đây là tệp đầu tiên của thành viên mới
          if (members.length > 1) {
            endUploadOp(opToken);
            processNextInQueue(queueContext);
            return;
          }
        }
      }
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast('Tệp vượt quá giới hạn cho phép 30 MB.', 'error');
      endUploadOp(opToken);
      processNextInQueue(queueContext);
      return;
    }
    const { hash: originalFileHash } = await computeFileFingerprint(file);
    let existingDriveFileId: string | undefined = options?.uploadedFile?.id;
    setDigitizationError('');
    setShowQuickActionModal(false);
    // Bắt đầu cập nhật tiến trình cho tệp hiện tại
    setTrackerState({
      isOpen: false,
      file,
      memberId: effectiveMember.id,
      step: 'uploading_drive',
      progressPercent: 10,
      progressMessage: file.type.includes('pdf') || file.name.toLowerCase().endsWith('.pdf')
        ? `Đang phân tích & tối ưu nén tệp PDF "${file.name}"...`
        : `Đang chuẩn bị tệp hình ảnh "${file.name}"...`,
      driveFile: null,
      modelUsed: 'gemini-3.5-flash-lite',
      partialExtracted: {},
      error: null,
      totalPages: 1,
      processedPages: 0,
      queueContext,
    });
    notifyBatchProgress(file.name, effectiveMember.name, 'Chuẩn bị', 10);
    // 1. Tối ưu & Nén tệp (PDF hoặc Ảnh) phía client trước khi upload (tái dùng bản đã nén từ prefetch nếu có)
    let processedFile: File = prefetchEntry?.processedFile || file;
    try {
      if (!prefetchEntry?.processedFile) {
        if (file.type.includes('pdf') || file.name.toLowerCase().endsWith('.pdf')) {
          const compressTimer = digitizationLogger.startTimer();
          const compressRes = await compressPdfIfNeeded(file, (msg) => {
            setTrackerState((prev) => ({ ...prev, progressMessage: msg }));
          });
          const compressMs = compressTimer();
          processedFile = compressRes.file;
          if (compressRes.reductionPercent > 0) {
            const origMb = (compressRes.originalSizeBytes / (1024 * 1024)).toFixed(1);
            const compMb = (compressRes.compressedSizeBytes / (1024 * 1024)).toFixed(1);
            digitizationLogger.log(
              'info',
              'compress',
              `Đã tối ưu nén tệp PDF "${file.name}": ${origMb} MB ➔ ${compMb} MB (giảm ${compressRes.reductionPercent}%) trong ${compressMs}ms`,
              { originalBytes: compressRes.originalSizeBytes, compressedBytes: compressRes.compressedSizeBytes, reductionPercent: compressRes.reductionPercent },
              compressMs
            );
            showToast(
              `Đã tối ưu nén tệp PDF "${file.name}": ${origMb} MB ➔ ${compMb} MB (Tiết kiệm ${compressRes.reductionPercent}%)!`,
              'success',
            );
          }
        } else {
          processedFile = await compressImageIfNeeded(file);
        }
      }
      setTrackerState((prev) => ({
        ...prev,
        file: processedFile,
        progressPercent: 25,
        progressMessage: isLocalOnlyWorkspace
          ? 'Đang chuẩn bị tài liệu đã lưu trên thiết bị để số hóa...'
          : existingDriveFileId
            ? 'Tệp đã có trên Drive. Đang chạy AI Vision quét dữ liệu...'
            : 'Đang tải tệp đã tối ưu lên Google Drive...',
      }));
      notifyBatchProgress(
        file.name,
        effectiveMember.name,
        isLocalOnlyWorkspace || existingDriveFileId ? 'Chuẩn bị OCR' : 'Tải lên Drive',
        25,
      );
    } catch (error) {
      console.warn('[Preprocessing Warning]:', error);
      // Giữ nguyên file gốc nếu nén bị gián đoạn
      processedFile = file;
    }
    if (!options?.forceUpload) {
      try {
        const { hash, size } = await computeFileFingerprint(processedFile);
        const activeProfile = profilesRef.current[effectiveMember.id] ||
          profiles[effectiveMember.id] ||
          createHealthProfile(effectiveMember);
        const sameMemberMatch = detectDuplicateFile(
          { name: processedFile.name, size },
          hash,
          activeProfile,
          effectiveMember,
          originalFileHash,
        );
        const crossMemberMatch = sameMemberMatch
          ? null
          : detectCrossMemberDuplicateFile(
              { name: processedFile.name, size },
              hash,
              profilesRef.current,
              effectiveMember.id,
              originalFileHash,
            );
        if (crossMemberMatch) {
          digitizationLogger.log(
            'info',
            'cross_member_exact_hash',
            `Tệp "${file.name}" có cùng nội dung với tài liệu trong hồ sơ ${crossMemberMatch.memberName || 'thành viên khác'}; tiếp tục nhận diện chủ thể và không tái sử dụng nguồn của hồ sơ khác.`,
            {
              fileName: file.name,
              matchedMemberId: crossMemberMatch.memberId,
              matchedSourceId: crossMemberMatch.existingSource.driveFileId,
              targetMemberId: effectiveMember.id,
            },
          );
        }
        const match = sameMemberMatch;
        if (match) {
          let uploadedDuplicateNeedsTracking = false;
          const eventIsSaved = Boolean(match.linkedEvent);
          const canSkipOcr =
            match.existingSource.status === 'processed' &&
            eventIsSaved;
          const uploadedFileNeedsTracking = Boolean(
            options?.uploadedFile &&
            options.uploadedFile.id !== match.existingSource.driveFileId,
          );
          if (uploadedFileNeedsTracking && options?.uploadedFile) {
            existingDriveFileId = options.uploadedFile.id;
          }
          if (canSkipOcr && (!options?.uploadedFile || uploadedFileNeedsTracking)) {
            const profileForContribution =
              profilesRef.current[effectiveMember.id] ||
              activeProfile;
            const canonicalSource = profileForContribution.sources.find(
              (source) => source.driveFileId === match.existingSource.driveFileId,
            );
            if (!canonicalSource || !match.linkedEvent) {
              throw new Error('Không tìm thấy nguồn chính hoặc sự kiện để ghi nhận tài liệu trùng.');
            }
            const contribution = {
              fileName: file.name,
              fileHash: hash,
              originalFileHash,
              hashAlgorithm: 'sha256' as const,
              uploadedAt: options?.uploadedFile?.createdTime || new Date().toISOString(),
              ocrCompletedAt: canonicalSource.digitizedAt || match.linkedEvent.recordedAt,
              disposition: 'duplicate' as const,
              reason: 'Trùng nội dung đã OCR và lưu trong cùng hồ sơ',
              fileSize: size,
              mergedIntoEventId: match.linkedEvent.id,
              ...(uploadedFileNeedsTracking && options?.uploadedFile
                ? { sourceDriveFileId: options.uploadedFile.id }
                : {}),
            };
            const sourceContributions = mergeHealthSourceContributions(
              canonicalSource.sourceContributions,
              [contribution],
            ) || [];
            const profileWithContribution = {
              ...profileForContribution,
              sources: profileForContribution.sources.map((source) =>
                source.driveFileId === canonicalSource.driveFileId
                  ? { ...source, sourceContributions }
                  : source,
              ),
              updatedAt: new Date().toISOString(),
            };
            const savedProfile = await saveHealthProfile(
              effectiveMember.profileFileId,
              profileWithContribution,
            );
            profilesRef.current = { ...profilesRef.current, [effectiveMember.id]: savedProfile };
            setProfiles((previous) => ({ ...previous, [effectiveMember.id]: savedProfile }));
            if (
              uploadedFileNeedsTracking &&
              savedProfile.syncPending &&
              workspaceRef.current?.rootFolderId !== 'local_offline_workspace'
            ) {
              uploadedDuplicateNeedsTracking = true;
              showToast(
                `Đã nhận diện tệp trùng nhưng chưa xác nhận được lưu provenance lên Drive; giữ raw và tiếp tục OCR.`,
                'info',
              );
            }
          }

          if (
            uploadedFileNeedsTracking &&
            options?.uploadedFile &&
            !uploadedDuplicateNeedsTracking
          ) {
            existingDriveFileId = options.uploadedFile.id;
            try {
              const cleanupOutcome = await trashOrUnlinkDriveFile(
                options.uploadedFile.id,
                effectiveMember.driveFolderId,
              );
              if (cleanupOutcome === 'permission_denied') {
                uploadedDuplicateNeedsTracking = true;
                digitizationLogger.log(
                  'info',
                  'dedup_cleanup_permission_retained',
                  `Đã nhận diện tệp trùng "${file.name}", giữ lại bản Drive đã tải lên do tài khoản hiện tại chưa đủ quyền xóa; tiếp tục ghi nhận nguồn.`,
                  { driveFileId: options.uploadedFile.id, fileName: file.name },
                );
              }
            } catch (error) {
              uploadedDuplicateNeedsTracking = true;
              const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
              showToast(`Đã nhận diện tệp trùng chính xác nhưng chưa dọn được bản Drive thừa: ${message}`, 'error');
            }
          }
          existingDriveFileId = uploadedDuplicateNeedsTracking
            ? options?.uploadedFile?.id
            : match.existingSource.driveFileId;

          if (
            !uploadedDuplicateNeedsTracking &&
            canSkipOcr
          ) {
            if (prefetchEntryKey) cancelPrefetchedOcr(prefetchEntryKey);
            const memberMsg = match.memberName && match.memberName !== effectiveMember.name
              ? `trong hồ sơ của ${match.memberName}`
              : `trong hồ sơ của ${effectiveMember.name}`;
            const dupNotice = match.matchedContribution
              ? `Tệp "${file.name}" đã được đối chiếu và gộp vào bản chính "${match.existingSource.fileName}" ${memberMsg}; không lặp lại OCR.`
              : `Tệp "${file.name}" trùng nội dung đã OCR và lưu JSON ${memberMsg}; bỏ qua bản lặp.`;
            digitizationLogger.log('info', 'dedup_check', dupNotice, {
              fileName: file.name,
              canonicalFileName: match.existingSource.fileName,
              canonicalFileId: match.existingSource.driveFileId,
              viaContribution: Boolean(match.matchedContribution),
            });
            showToast(dupNotice, 'info');
            await completePendingUpload(pendingUploadId);
            processingPendingUploadIdsRef.current.delete(pendingUploadId || '');
            endUploadOp(opToken);
            processNextInQueue(queueContext);
            return;
          }
          showToast(`Tệp "${file.name}" trùng chính xác nguồn đã có; sẽ tiếp tục OCR từ bản hiện có.`, 'info');
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
        digitizationLogger.log('warn', 'dedup_check', `Không thể hoàn tất kiểm tra hash trước upload: ${message}`);
      }
    }
    let preExtractedResult: Awaited<ReturnType<typeof extractHealthEventWithProgress>> | undefined;
    const isAutoDetectMode = pickedMemberIdForBatchRef.current === undefined;
    const activeProfileForContainment = profilesRef.current[effectiveMember.id] || profiles[effectiveMember.id];
    const containmentCandidateProfiles = isAutoDetectMode
      ? Object.values(profilesRef.current)
      : [activeProfileForContainment].filter(Boolean);
    const canPreflightContainment = !options?.forceUpload &&
      !existingDriveFileId &&
      containmentCandidateProfiles.some((profile) =>
        Boolean(profile?.sources.some((source) =>
          source.status === 'processed' &&
          source.subjectStatus !== 'unresolved' &&
          !source.rawDeletedAt &&
          (
            (source.contentIndexComplete && Boolean(source.contentIndexPages?.length)) ||
            profile.timeline.some((event) => event.sourceFileId === source.driveFileId)
          ),
        )),
      );
    if (canPreflightContainment) {
      try {
        notifyBatchProgress(file.name, effectiveMember.name, 'Đang đối chiếu OCR trước khi lưu raw', 30);
        preExtractedResult = prefetchEntry
          ? await prefetchEntry.promise
          : await extractHealthEventWithProgress(
              processedFile,
              effectiveMember,
              (update) => {
                applyExtractionProgress(update);
                notifyBatchProgress(
                  file.name,
                  effectiveMember.name,
                  EXTRACTION_NOTIFICATION_PHASES[update.stage],
                  update.progressPercent,
                );
              },
              { isAutoDetect: isAutoDetectMode, signal: ocrController.signal },
            );
        if (ocrController.signal.aborted) {
          throw new Error('Người dùng đã dừng tác vụ OCR.');
        }
        const { hash } = await computeFileFingerprint(processedFile);
        const matchedContainmentMember =
          isAutoDetectMode && isRecognizablePatientName(preExtractedResult.extracted.patientName)
            ? findMemberByOcrPatientName(
                preExtractedResult.extracted.patientName,
                workspaceRef.current?.family.members || members,
                preExtractedResult.extracted.patientBirthDate,
                preExtractedResult.extracted.patientGender,
              ).matched
            : !isAutoDetectMode && !isOcrBufferMember(effectiveMember)
              ? effectiveMember
              : undefined;
        const integrated = matchedContainmentMember
          ? await tryIntegrateContainedDocument(
              matchedContainmentMember,
              processedFile,
              hash,
              originalFileHash,
              preExtractedResult,
              queueContext,
            )
          : false;
        if (integrated) {
          await completePendingUpload(pendingUploadId);
          clearActiveOcrController(ocrController);
          endUploadOp(opToken);
          return;
        }
      } catch (error) {
        if (isOcrCancelledError(error, ocrController.signal)) {
          setTrackerState((prev) => ({
            ...prev,
            isOpen: false,
            error: null,
            progressMessage: 'Đã dừng tác vụ OCR.',
          }));
          processingPendingUploadIdsRef.current.delete(pendingUploadId || '');
          clearActiveOcrController(ocrController);
          endUploadOp(opToken);
          return;
        }
        const message = error instanceof Error ? error.message : 'Lỗi OCR không xác định.';
        digitizationLogger.log(
          'warn',
          'content_dedup_preflight',
          `Không thể kết luận tài liệu có bị bao trùm trước upload; giữ raw và tiếp tục lưu an toàn: ${message}`,
          { fileName: file.name, memberId: effectiveMember.id },
        );
        showToast(
          `Chưa thể xác minh nội dung trùng của "${file.name}". Ứng dụng sẽ giữ raw và tiếp tục xử lý để tránh mất dữ liệu.`,
          'info',
        );
      }
    }
    try {
      if (isLocalOnlyWorkspace) {
        if (!pendingUploadId || !offlineOwnerKey) {
          throw new Error('Không thể xác định tài liệu đã lưu trong bộ nhớ của ứng dụng.');
        }
        const localFile: DriveFile = {
          id: `local_file_${pendingUploadId}`,
          name: processedFile.name,
          mimeType: processedFile.type || 'application/octet-stream',
          createdTime: new Date().toISOString(),
          size: String(processedFile.size),
        };
        const { hash } = await computeFileFingerprint(processedFile);
        const isPdfDoc = processedFile.type.includes('pdf') || processedFile.name.toLowerCase().endsWith('.pdf');
        const totalPages = isPdfDoc ? await getPdfPageCount(await processedFile.arrayBuffer()) : 1;
        const source: HealthSource = {
          driveFileId: localFile.id,
          fileName: localFile.name,
          fileSize: processedFile.size,
          fileHash: hash,
          originalFileHash,
          mimeType: localFile.mimeType,
          uploadedAt: localFile.createdTime,
          status: 'pending',
          totalPages,
          processedPages: 0,
        };
        const staged = addHealthSource(
          profilesRef.current[effectiveMember.id] || currentProfile || createHealthProfile(effectiveMember),
          source,
        );
        const savedProfile = await saveHealthProfile(effectiveMember.profileFileId, staged);
        profilesRef.current = { ...profilesRef.current, [effectiveMember.id]: savedProfile };
        setProfiles((previous) => ({ ...previous, [effectiveMember.id]: savedProfile }));
        setTrackerState((previous) => ({
          ...previous,
          driveFile: localFile,
          progressPercent: 35,
          progressMessage: 'Tài liệu đã lưu an toàn trên thiết bị. Đang số hóa bằng Gemini...',
        }));
        await runDocumentExtraction(
          processedFile,
          effectiveMember,
          localFile.id,
          preExtractedResult,
          queueContext,
          prefetchEntry?.promise,
          ocrController.signal,
        );
      } else if (existingDriveFileId) {
        // Tệp đã có trên Google Drive: Tái sử dụng tệp gốc, KHÔNG tạo bản sao trùng lặp trên Drive
        digitizationLogger.log(
          'info',
          'drive_reuse',
          `Tái sử dụng tệp đã có sẵn trên Google Drive: ID=${existingDriveFileId} ("${processedFile.name}")`,
          { fileId: existingDriveFileId, fileName: processedFile.name }
        );
        const existingSource = currentProfile?.sources.find(
          (source) => source.driveFileId === existingDriveFileId,
        );
        if (!existingSource && options?.uploadedFile) {
          const { hash } = await computeFileFingerprint(processedFile);
          const isPdfDoc = processedFile.type.includes('pdf') || processedFile.name.toLowerCase().endsWith('.pdf');
          const totalPages = isPdfDoc
            ? await getPdfPageCount(await processedFile.arrayBuffer())
            : 1;
          const source: HealthSource = {
            driveFileId: options.uploadedFile.id,
            fileName: options.uploadedFile.name,
            fileSize: processedFile.size,
            fileHash: hash,
            originalFileHash,
            mimeType: options.uploadedFile.mimeType || processedFile.type || 'application/octet-stream',
            uploadedAt: options.uploadedFile.createdTime || new Date().toISOString(),
            status: 'pending',
            totalPages,
            processedPages: 0,
          };
          const staged = addHealthSource(
            profilesRef.current[effectiveMember.id] || currentProfile || createHealthProfile(effectiveMember),
            source,
          );
          const saved = await saveHealthProfile(effectiveMember.profileFileId, staged);
          profilesRef.current = { ...profilesRef.current, [effectiveMember.id]: saved };
          setProfiles((previous) => ({ ...previous, [effectiveMember.id]: saved }));
          await completePendingUpload(pendingUploadId);
        } else if (pendingUploadId) {
          await completePendingUpload(pendingUploadId);
        }
        await runDocumentExtraction(
          processedFile,
          effectiveMember,
          existingDriveFileId,
          preExtractedResult,
          queueContext,
          prefetchEntry?.promise,
          ocrController.signal,
        );
        const reusedUploaded: DriveFile = {
          ...(options?.uploadedFile || {}),
          id: existingDriveFileId,
          name: Object.values(profilesRef.current)
            .flatMap((profile) => profile.sources)
            .find((source) => source.driveFileId === existingDriveFileId)?.fileName ||
            options?.uploadedFile?.name ||
            processedFile.name,
          mimeType: options?.uploadedFile?.mimeType || processedFile.type || 'application/octet-stream',
          createdTime: options?.uploadedFile?.createdTime || new Date().toISOString(),
        };
        setTrackerState((prev) => ({ ...prev, driveFile: reusedUploaded }));
      } else {
        const shouldStartOcrBeforeUpload = !preExtractedResult && !prefetchEntry;
        let parallelOcrPromise: Promise<OcrPrefetchResult> | undefined;
        if (shouldStartOcrBeforeUpload) {
          setTrackerState((prev) => ({
            ...prev,
            progressMessage: `Đang chạy OCR song song với tải "${processedFile.name}" lên Drive...`,
          }));
          notifyBatchProgress(file.name, effectiveMember.name, 'OCR song song với tải Drive', 30);
          parallelOcrPromise = extractHealthEventWithProgress(
            processedFile,
            effectiveMember,
            (update) => {
              if (ocrController.signal.aborted) return;
              applyExtractionProgress(update);
              notifyBatchProgress(
                file.name,
                effectiveMember.name,
                EXTRACTION_NOTIFICATION_PHASES[update.stage],
                update.progressPercent,
              );
            },
            { isAutoDetect: isAutoDetectMode, signal: ocrController.signal },
          );
          void parallelOcrPromise.catch(() => undefined);
        }

        const extractionPromise = parallelOcrPromise || prefetchEntry?.promise;
        const proposedFileName = createOcrDocumentFileName(
          processedFile.name,
          preExtractedResult?.extracted.title,
          preExtractedResult?.extracted.documentIssuedDate,
          preExtractedResult?.extracted.labMetadata?.reportTime,
          [
            ...(preExtractedResult?.extracted.vaccinations || [])
              .map((vaccination) => vaccination.administeredDate),
            preExtractedResult?.extracted.date || '',
          ],
        );
        const uploadFile = proposedFileName === processedFile.name
          ? processedFile
          : new File([processedFile], proposedFileName, {
              type: processedFile.type,
              lastModified: processedFile.lastModified,
            });
        const uploadTimer = digitizationLogger.startTimer();
        digitizationLogger.log(
          'info',
          'drive_upload_start',
          `Bắt đầu tải tệp "${uploadFile.name}" (${(uploadFile.size / 1024).toFixed(1)} KB) lên Google Drive của ${effectiveMember.name}...`,
          {
            fileName: uploadFile.name,
            uploadOperationId,
            originalFileName: processedFile.name,
            size: uploadFile.size,
            memberName: effectiveMember.name,
            ocrTitle: preExtractedResult?.extracted.title,
            documentIssuedDate: preExtractedResult?.extracted.documentIssuedDate,
            reportTime: preExtractedResult?.extracted.labMetadata?.reportTime,
          }
        );
        if (
          unavailableWorkspaceRootIdRef.current === operationWorkspaceRootId ||
          workspaceRef.current?.rootFolderId !== operationWorkspaceRootId
        ) {
          throw new Error('Workspace đã bị gỡ hoặc thay đổi trong khi OCR chạy; tài liệu chưa được tải lên kho cũ.');
        }
        const uploaded = await uploadRawHealthFile(effectiveMember, uploadFile, uploadOperationId);
        const uploadMs = uploadTimer();
        digitizationLogger.log(
          'info',
          'drive_upload_complete',
          `Tải tệp lên Google Drive thành công trong ${uploadMs}ms. File ID: ${uploaded.id}`,
          { fileId: uploaded.id, fileName: uploaded.name, memberId: effectiveMember.id },
          uploadMs
        );
        if (pendingUploadId && userEmail) {
          const pending = await getPendingUpload(pendingUploadId);
          if (pending) await localSyncOutbox.setUploadedFile(pending, uploaded);
        }
        setTrackerState((prev) => ({ ...prev, driveFile: uploaded }));
        const { hash } = await computeFileFingerprint(processedFile);
        const isPdfDoc = processedFile.type.includes('pdf') || processedFile.name.toLowerCase().endsWith('.pdf');
        const realTotalPages = isPdfDoc ? await getPdfPageCount(await processedFile.arrayBuffer()) : 1;
        const source: HealthSource = {
          driveFileId: uploaded.id,
          fileName: uploaded.name,
          fileSize: processedFile.size,
          fileHash: hash,
          originalFileHash,
          mimeType: uploaded.mimeType || processedFile.type || 'application/octet-stream',
          uploadedAt: uploaded.createdTime || new Date().toISOString(),
          status: 'pending',
          totalPages: realTotalPages,
          processedPages: 0,
        };
        const current = profilesRef.current[effectiveMember.id] ||
          currentProfile ||
          createHealthProfile(effectiveMember);
        const stagedProfile = addHealthSource(current, source);
        const savedProfile = await saveHealthProfile(effectiveMember.profileFileId, stagedProfile);
        profilesRef.current = { ...profilesRef.current, [effectiveMember.id]: savedProfile };
        setProfiles((previous) => ({ ...previous, [effectiveMember.id]: savedProfile }));
        await completePendingUpload(pendingUploadId);
        await runDocumentExtraction(
          processedFile,
          effectiveMember,
          uploaded.id,
          preExtractedResult,
          queueContext,
          parallelOcrPromise || prefetchEntry?.promise,
          ocrController.signal,
        );
      }
    } catch (error) {
      if (isOcrCancelledError(error, ocrController.signal)) {
        setTrackerState((prev) => ({
          ...prev,
          isOpen: false,
          error: null,
          progressMessage: 'Đã dừng tác vụ OCR.',
        }));
      } else {
        batchFailureCountRef.current += 1;
        const msg = error instanceof Error
          ? error.message
          : 'Không thể hoàn tất lưu tài liệu vào Google Drive hoặc hồ sơ thành viên.';

        setTrackerState((prev) => ({
          ...prev,
          step: 'error',
          progressMessage: 'Lỗi trong quá trình xử lý',
          error: msg,
        }));

        if (
          queueContext &&
          activeQueueRunIdRef.current === queueContext.runId &&
          activeQueueItemTokenRef.current === queueContext.itemToken &&
          queueStatusRef.current !== null
        ) {
          queueErrorAdvanceTimerRef.current = window.setTimeout(() => {
            setTrackerState(prev => ({ ...prev, isOpen: false }));
            processNextInQueue(queueContext);
          }, 2500);
        }
      }
      if (pendingUploadId) processingPendingUploadIdsRef.current.delete(pendingUploadId);
    } finally {
      clearActiveOcrController(ocrController);
      endUploadOp(opToken);
      if (pendingUploadId) processingPendingUploadIdsRef.current.delete(pendingUploadId);
    }
  }
  useEffect(() => {
    if (
      !supportsDurableOfflineQueue() ||
      !driveAuthorized ||
      !userEmail ||
      !workspace ||
      workspace.rootFolderId === 'local_offline_workspace'
    ) return;
    let cancelled = false;
    const drainPendingUploads = async (onlyIfKnownPending = false) => {
      if (onlyIfKnownPending && pendingLocalUploadCountRef.current === 0) return;
      if (
        cancelled ||
        pendingUploadDrainInFlightRef.current ||
        activeUploadOpRef.current !== null ||
        uploadQueueRef.current.length > 0 ||
        sourceQueueRef.current.length > 0 ||
        processingPendingUploadIdsRef.current.size > 0 ||
        !canRunBackgroundSyncTask({
          isLoading: isLoadingRef.current,
          isSyncing: isSyncingRef.current,
          isUploading: isUploadingRef.current,
          isSummarizing: isSummarizingRef.current,
          isRefining: isRefiningRef.current,
          isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
          isStagingQueue: queueStagingRef.current,
          hasPendingIdentityResolution: Boolean(identityResolutionDraftRef.current),
        }) ||
        (typeof navigator !== 'undefined' && !navigator.onLine)
      ) return;
      if (!isGoogleTokenValid() && !(await trySilentRefresh())) {
        return;
      }
      if (
        cancelled ||
        !authIdentityRef.current.driveAuthorized ||
        !canRunBackgroundSyncTask({
          isLoading: isLoadingRef.current,
          isSyncing: isSyncingRef.current,
          isUploading: isUploadingRef.current,
          isSummarizing: isSummarizingRef.current,
          isRefining: isRefiningRef.current,
          isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
          isStagingQueue: queueStagingRef.current,
          hasPendingIdentityResolution: Boolean(identityResolutionDraftRef.current),
        })
      ) return;
      pendingUploadDrainInFlightRef.current = true;
      try {
        const pending = await localSyncOutbox.listUploads(userEmail);
        if (cancelled) return;
        setPendingLocalUploadCount(pending.length);
        const assignedRootId = localStorage.getItem(
          `${PROFILE_ROOT_KEY}_${userEmail.trim().toLowerCase()}`,
        );
        const latestWorkspace = workspaceRef.current || workspace;
        const eligiblePending = pending.flatMap((operation) => {
          if (
            operation.workspaceRootId !== latestWorkspace.rootFolderId &&
            (operation.workspaceRootId !== 'local_offline_workspace' || assignedRootId !== latestWorkspace.rootFolderId)
          ) return [];
          if (processingPendingUploadIdsRef.current.has(operation.id)) return [];
          const targetMember =
            latestWorkspace.family.members.find((member) => member.id === operation.member.id) ||
            findMemberForEmail(latestWorkspace.family.members, operation.member.email);
          if (!targetMember) return [];
          return [{ operation, member: targetMember }];
        });
        if (eligiblePending.length > 0) {
          activeQueuePrimaryFileSizeRef.current = eligiblePending[0].operation.fileSize;
          startPendingUploadOcrPrefetch(
            eligiblePending,
            pickedMemberIdForBatchRef.current === undefined,
          );
        }
        for (const [index, { operation, member: targetMember }] of eligiblePending.entries()) {
          if (
            cancelled ||
            !canRunBackgroundSyncTask({
              isLoading: isLoadingRef.current,
              isSyncing: isSyncingRef.current,
              isUploading: isUploadingRef.current,
              isSummarizing: isSummarizingRef.current,
              isRefining: isRefiningRef.current,
              isQueueActive: queueStatusRef.current !== null || activeQueueRunIdRef.current !== null,
              isStagingQueue: queueStagingRef.current,
              hasPendingIdentityResolution: Boolean(identityResolutionDraftRef.current),
            })
          ) return;
          processingPendingUploadIdsRef.current.add(operation.id);
          activeQueuePrimaryFileSizeRef.current = operation.fileSize;
          try {
            const file = await loadPendingUploadFile(operation);
            await beginDigitization(file, {
              memberId: targetMember.id,
              pendingUploadId: operation.id,
              uploadedFile: operation.uploadedFile,
            });
          } finally {
            pendingUploadFilePromisesRef.current.delete(operation.id);
            queueOcrPrefetchEntriesRef.current.delete(operation.id);
            processingPendingUploadIdsRef.current.delete(operation.id);
          }
          if (identityResolutionDraftRef.current) {
            for (const { operation: laterOperation } of eligiblePending.slice(index + 1)) {
              cancelPrefetchedOcr(laterOperation.id);
              pendingUploadFilePromisesRef.current.delete(laterOperation.id);
            }
            return;
          }
          if (cancelled) return;
        }
      } catch (error) {
        console.error('[Drive sync] Could not resume pending local uploads.', error);
        if (!(error instanceof Error && isDriveAuthExpiredNotice(error.message))) {
          showToast(
            error instanceof Error ? `Đồng bộ tài liệu đang chờ thất bại: ${error.message}` : 'Không thể đồng bộ tài liệu đang chờ.',
            'error',
          );
        }
      } finally {
        pendingUploadDrainInFlightRef.current = false;
      }
    };
    const onOnline = () => void drainPendingUploads(false);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void drainPendingUploads(true);
    };
    void drainPendingUploads(false);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [
    driveAuthorized,
    identityResolutionDraft,
    pendingLocalUploadCount,
    userEmail,
    workspace?.rootFolderId,
    showToast,
  ]);
  function applyExtractionProgress(update: ExtractionProgressUpdate) {
    setTrackerState((prev) => {
      const nextStep: TrackerStep =
        update.stage === 'extracting_content'
          ? 'extracting_content'
          : update.stage === 'matching_patient'
          ? 'matching_patient'
          : update.stage === 'completed'
          ? 'completed'
          : 'reading_document';
      return {
        ...prev,
        step: nextStep,
        progressPercent: Math.max(prev.progressPercent, update.progressPercent),
        progressMessage: update.message,
        modelUsed: update.modelUsed || prev.modelUsed,
        partialExtracted: update.partialEvent
          ? { ...prev.partialExtracted, ...update.partialEvent }
          : prev.partialExtracted,
        totalPages: update.totalPages !== undefined ? update.totalPages : prev.totalPages,
        processedPages: update.processedPages !== undefined ? update.processedPages : prev.processedPages,
      };
    });
  }
  async function runDocumentExtraction(
    file: File,
    member: FamilyMember,
    driveFileId?: string,
    preExtractedResult?: OcrPrefetchResult,
    queueContext?: QueueItemContext,
    prefetchedResultPromise?: Promise<OcrPrefetchResult>,
    signal?: AbortSignal,
  ): Promise<'completed' | 'needs_review' | 'cancelled' | 'error'> {
    let latestProgress = 45;
    const effectiveSignal = signal || activeOcrAbortControllerRef.current?.signal;
    try {
      if (effectiveSignal?.aborted) {
        throw effectiveSignal.reason instanceof Error
          ? effectiveSignal.reason
          : new Error('Người dùng đã dừng tác vụ OCR.');
      }
      const isAutoDetect = pickedMemberIdForBatchRef.current === undefined;
      const reportProgress = (update: ExtractionProgressUpdate) => {
        if (effectiveSignal?.aborted) return;
        applyExtractionProgress(update);
        latestProgress = update.progressPercent;
        notifyBatchProgress(
          file.name,
          isAutoDetect ? undefined : member.name,
          EXTRACTION_NOTIFICATION_PHASES[update.stage],
          update.progressPercent,
        );
        if (driveFileId) persistOcrRecoveryJob(driveFileId, 'processing', latestProgress, file.name);
      };
      const result = preExtractedResult || (prefetchedResultPromise
        ? await prefetchedResultPromise
        : await extractHealthEventWithProgress(file, member, reportProgress, {
            isAutoDetect,
            signal: effectiveSignal,
          }));
      if (effectiveSignal?.aborted) {
        throw effectiveSignal.reason instanceof Error
          ? effectiveSignal.reason
          : new Error('Người dùng đã dừng tác vụ OCR.');
      }
      if (!driveFileId) throw new Error('Không xác định được mã tài liệu Drive để lưu kết quả OCR.');
      const source = Object.values(profilesRef.current)
        .flatMap((profile) => profile.sources)
        .find((item) => item.driveFileId === driveFileId);
      let sourceFileName = source?.fileName || file.name;
      if (driveFileId && !driveFileId.startsWith('local_file_')) {
        const sourceOwnerId = Object.entries(profilesRef.current).find(([, profile]) =>
          profile.sources.some((item) => item.driveFileId === driveFileId),
        )?.[0];
        const sourceOwner = workspaceRef.current?.family.members.find(
          (candidate) => candidate.id === sourceOwnerId,
        ) || member;
        const desiredName = createOcrDocumentFileName(
          sourceFileName,
          result.extracted.title,
          result.extracted.documentIssuedDate,
          result.extracted.labMetadata?.reportTime,
          [
            ...(result.extracted.vaccinations || []).map((item) => item.administeredDate),
            result.extracted.date || '',
          ],
        );
        if (desiredName !== sourceFileName) {
          const renamed = await renameRawHealthFile(sourceOwner, driveFileId, desiredName);
          sourceFileName = renamed.name;
          setTrackerState((previous) => ({
            ...previous,
            driveFile: previous.driveFile?.id === driveFileId
              ? { ...previous.driveFile, name: renamed.name }
              : previous.driveFile,
          }));
        }
      } else {
        sourceFileName = createOcrDocumentFileName(
          sourceFileName,
          result.extracted.title,
          result.extracted.documentIssuedDate,
          result.extracted.labMetadata?.reportTime,
          [
            ...(result.extracted.vaccinations || []).map((item) => item.administeredDate),
            result.extracted.date || '',
          ],
        );
      }
      const draft: DigitizationDraft = {
        source: {
          id: driveFileId,
          name: sourceFileName,
          mimeType: source?.mimeType || file.type || 'application/octet-stream',
          createdTime: source?.uploadedAt || new Date().toISOString(),
        },
        extracted: result.extracted,
        contentIndexPages: result.contentIndexPages,
        contentIndexComplete: result.contentIndexComplete,
        totalPages: result.totalPages || source?.totalPages,
        processedPages: result.processedPages,
        queueContext,
      };
      setTrackerState((previous) => ({
        ...previous,
        step: 'completed',
        progressPercent: 100,
        progressMessage: 'OCR hoàn tất. Đang xác định hồ sơ thành viên...',
        partialExtracted: result.extracted,
        modelUsed: result.modelUsed || previous.modelUsed,
        isOpen: false,
      }));
      const patientName = result.extracted.patientName?.trim();
      if (!isRecognizablePatientName(patientName)) {
        if (driveFileId) persistOcrRecoveryJob(driveFileId, 'needs_review', 100, file.name);
        const latestProfile = profilesRef.current[member.id] || profiles[member.id];
        if (latestProfile) {
          const unresolvedProfile: HealthProfile = {
            ...latestProfile,
            sources: latestProfile.sources.map((sourceItem) =>
              sourceItem.driveFileId === driveFileId
                ? { ...sourceItem, fileName: sourceFileName, subjectStatus: 'unresolved' }
                : sourceItem,
            ),
            updatedAt: new Date().toISOString(),
          };
          const saved = await saveHealthProfile(member.profileFileId, unresolvedProfile);
          profilesRef.current = { ...profilesRef.current, [member.id]: saved };
          setProfiles((previous) => ({ ...previous, [member.id]: saved }));
        }
        updateIdentityResolutionDraft({
          ...draft,
        });
        showToast(
          `OCR chưa xác định được chủ thể của "${draft.source.name}". Hãy tạo hoặc chọn thành viên để gán dữ liệu.`,
          'info',
        );
        return 'needs_review';
      }
      const targetMember = await findOrCreateOcrMember(patientName, result.extracted);
      if (!targetMember) {
        if (driveFileId) persistOcrRecoveryJob(driveFileId, 'needs_review', 100, file.name);
        const latestProfile = profilesRef.current[member.id] || profiles[member.id];
        if (latestProfile) {
          const unresolvedProfile: HealthProfile = {
            ...latestProfile,
            sources: latestProfile.sources.map((sourceItem) =>
              sourceItem.driveFileId === driveFileId
                ? { ...sourceItem, fileName: sourceFileName, subjectStatus: 'unresolved' }
                : sourceItem,
            ),
            updatedAt: new Date().toISOString(),
          };
          const saved = await saveHealthProfile(member.profileFileId, unresolvedProfile);
          profilesRef.current = { ...profilesRef.current, [member.id]: saved };
          setProfiles((previous) => ({ ...previous, [member.id]: saved }));
        }
        updateIdentityResolutionDraft(draft);
        showToast(
          `OCR nhận diện "${patientName}" nhưng không thể khớp an toàn với một hồ sơ duy nhất. Hãy xác nhận chủ thể trước khi lưu.`,
          'info',
        );
        return 'needs_review';
      }
      setSelectedMemberId(targetMember.id);
      selectedMemberIdRef.current = targetMember.id;
      setTrackerState((previous) => ({ ...previous, memberId: targetMember.id }));
      notifyBatchProgress(file.name, targetMember.name, 'Đang lưu kết quả');
      const saved = await saveExtractedDocumentAutomatically(draft, targetMember, true);
      if (!saved) {
        batchFailureCountRef.current += 1;
        setTrackerState((previous) => ({
          ...previous,
          isOpen: !queueContext,
          step: 'error',
          progressMessage: 'Không thể lưu kết quả OCR.',
          error: workspaceRef.current?.rootFolderId === 'local_offline_workspace'
            ? 'Tài liệu đã lưu trên thiết bị nhưng chưa lưu được kết quả vào hồ sơ.'
            : 'Tài liệu đã được tải lên Drive nhưng chưa lưu được vào hồ sơ.',
        }));
        notifyBatchProgress(file.name, targetMember.name, 'Lỗi lưu kết quả');
        processNextInQueue(queueContext);
        return 'error';
      }
      return 'completed';
    } catch (error) {
      if (isOcrCancelledError(error, effectiveSignal)) {
        if (driveFileId) {
          const hasAlreadyProcessedEvent = Object.values(profilesRef.current).some((profile) =>
            profile.sources.some((s) => s.driveFileId === driveFileId && s.status === 'processed') &&
            profile.timeline.some(
              (evt) =>
                evt.sourceFileId === driveFileId ||
                evt.additionalSources?.some((add) => add.driveFileId === driveFileId),
            ),
          );
          if (hasAlreadyProcessedEvent) {
            forgetOcrRecoveryJob(driveFileId);
          } else {
            persistOcrRecoveryJob(driveFileId, 'interrupted', latestProgress, file.name);
          }
        }
        setDigitizationError('');
        setTrackerState((prev) => ({
          ...prev,
          isOpen: false,
          error: null,
          progressMessage: 'Đã dừng tác vụ OCR.',
        }));
        return 'cancelled';
      }
      batchFailureCountRef.current += 1;
      const msg = error instanceof Error ? error.message : 'Chưa thể phân tích tài liệu bằng Gemini.';
      if (driveFileId) persistOcrRecoveryJob(driveFileId, 'interrupted', latestProgress, file.name);
      setDigitizationError(msg);
      setTrackerState((prev) => ({
        ...prev,
        step: 'error',
        progressMessage: 'Lỗi nhận dạng tài liệu',
        error: msg,
      }));
      showToast(
        workspaceRef.current?.rootFolderId === 'local_offline_workspace'
          ? 'Tài liệu vẫn được giữ trên thiết bị. Bạn có thể nhập thủ công hoặc thử lại khi có mạng.'
          : 'Tài liệu đã lưu trên Drive. Bạn có thể nhập thủ công hoặc thử lại.',
        'info',
      );
      processNextInQueue(queueContext);
      return 'error';
    }
  }
  async function loadSubjectMemberProfile(targetMember: FamilyMember): Promise<HealthProfile> {
    const remote = await loadHealthProfile(targetMember.profileFileId);
    const loaded = parseHealthProfile(remote, targetMember);
    profilesRef.current = { ...profilesRef.current, [targetMember.id]: loaded };
    setProfiles((previous) => ({ ...previous, [targetMember.id]: loaded }));
    return loaded;
  }
  async function findOrCreateOcrMember(
    patientName: string,
    extracted: Partial<HealthEvent>,
  ): Promise<FamilyMember | undefined> {
    const currentWorkspace = workspaceRef.current;
    if (!currentWorkspace) throw new Error('Không tìm thấy Workspace để gán tài liệu OCR.');
    const currentMembers = currentWorkspace.family.members;
    const findEmptyPlaceholder = (requireZeroSources = false) => {
      return currentMembers.find((candidate) => {
        if (!isOcrBufferMember(candidate)) return false;
        const profile = profilesRef.current[candidate.id] || profiles[candidate.id];
        const isEmpty = !profile || (
          profile.timeline.length === 0 &&
          (requireZeroSources ? profile.sources.length === 0 : profile.sources.length <= 1)
        );
        return isEmpty;
      });
    };

    if (!isRecognizablePatientName(patientName)) {
      return undefined;
    }

    const { matched, candidates, probableMatches } = findMemberByOcrPatientName(
      patientName,
      currentMembers,
      extracted.patientBirthDate,
      extracted.patientGender,
    );
    if (matched) {
      let resolvedMatched = matched;
      if (
        currentWorkspace.rootFolderId !== 'local_offline_workspace' &&
        driveAuthorized &&
        (isLocalFolderId(resolvedMatched.driveFolderId) || isLocalProfileFileId(resolvedMatched.profileFileId))
      ) {
        const healed = await ensureDriveMemberMaterialized(resolvedMatched, currentWorkspace);
        resolvedMatched = healed.member;
      }
      digitizationLogger.log(
        'info',
        'subject_match',
        `Khớp chủ thể bệnh nhân "${patientName}" với thành viên gia đình: "${resolvedMatched.name}" (${resolvedMatched.id})`,
        { patientName, matchedMemberId: resolvedMatched.id, matchedMemberName: resolvedMatched.name }
      );
      if (!profilesRef.current[resolvedMatched.id]) {
        try {
          await loadSubjectMemberProfile(resolvedMatched);
        } catch (e) {
          console.warn('[OCR Subject Match] Could not load the matched member profile:', e);
        }
      }
      return resolvedMatched;
    }

    const unresolvedCandidates = [
      ...new Map([...probableMatches, ...candidates].map((candidate) => [candidate.id, candidate])).values(),
    ];
    const hasSameNameConflict = hasSameNameMemberConflict(patientName, currentMembers);
    if (unresolvedCandidates.length > 0 || hasSameNameConflict) {
      digitizationLogger.log(
        'warn',
        'subject_ambiguous_match',
        `Chủ thể OCR "${patientName}" có hồ sơ gần trùng khớp (${unresolvedCandidates.map((m) => m.name).join(', ') || 'cùng tên'}); chờ người dùng xác nhận để tránh tạo hồ sơ trùng.`,
        {
          patientName,
          birthDate: extracted.patientBirthDate,
          probableMatchIds: unresolvedCandidates.map((m) => m.id),
        },
      );
      return undefined;
    }

    if (normalizeNameTokens(patientName).length < 2) {
      digitizationLogger.log(
        'warn',
        'subject_insufficient_identity',
        `Không tự tạo hồ sơ từ tên OCR chưa đầy đủ "${patientName}".`,
        { patientName },
      );
      return undefined;
    }

    // Tự động tạo hồ sơ mới cho tên nhận diện được (giữ nguyên Hồ sơ đệm OCR nếu đang dùng đệm cho hàng đợi)
    const cleanedPatientName = sanitizeOcrPatientName(patientName) || patientName;
    const normalizedName = normalizeVietnameseProperName(cleanedPatientName);

    digitizationLogger.log(
      'info',
      'subject_auto_create',
      `Không tìm thấy thành viên khớp chính xác; tự động tạo hồ sơ cho "${normalizedName}"`,
      { patientName, normalizedName }
    );

    const hasRemainingQueueItems =
      uploadQueueRef.current.length > 0 || sourceQueueRef.current.length > 0;
    const emptyPlaceholder = findEmptyPlaceholder();
    const canConvertPlaceholder =
      Boolean(emptyPlaceholder) &&
      emptyPlaceholder!.name !== OCR_BUFFER_MEMBER_NAME &&
      !(emptyPlaceholder!.id === batchStagingMemberIdRef.current && hasRemainingQueueItems);
    const reusePlaceholder = shouldReuseEmptyOcrPlaceholder(
      isWorkspaceAdmin,
      canConvertPlaceholder,
      hasSameNameConflict,
    );
    let targetMember: FamilyMember;
    let updatedWorkspace: HealthDriveWorkspace;
    if (emptyPlaceholder && reusePlaceholder) {
      if (currentWorkspace.rootFolderId !== 'local_offline_workspace' && driveAuthorized) {
        const ensured = await ensureDriveMemberMaterialized(emptyPlaceholder, currentWorkspace);
        updatedWorkspace = await updateDriveFamilyMember(ensured.workspace, ensured.member.id, {
          name: normalizedName,
          gender: genderFromOcr(extracted.patientGender, ensured.member.gender),
          birthDate: extracted.patientBirthDate || ensured.member.birthDate,
        });
        targetMember = updatedWorkspace.family.members.find((m) => m.id === ensured.member.id)!;
      } else {
        targetMember = {
          ...emptyPlaceholder,
          name: normalizedName,
          gender: genderFromOcr(extracted.patientGender, emptyPlaceholder.gender),
          birthDate: extracted.patientBirthDate || emptyPlaceholder.birthDate,
        };
        updatedWorkspace = {
          ...currentWorkspace,
          family: {
            ...currentWorkspace.family,
            members: currentWorkspace.family.members.map((m) =>
              m.id === emptyPlaceholder.id ? targetMember : m,
            ),
            updatedAt: new Date().toISOString(),
          },
        };
      }
    } else {
      const newMemberId = `member_${crypto.randomUUID().slice(0, 12)}`;
      if (currentWorkspace.rootFolderId !== 'local_offline_workspace' && driveAuthorized) {
        try {
          updatedWorkspace = await addDriveFamilyMember(currentWorkspace, {
            id: newMemberId,
            name: normalizedName,
            gender: genderFromOcr(extracted.patientGender),
            birthDate: extracted.patientBirthDate,
            role: 'other',
          });
          targetMember = updatedWorkspace.family.members.find((m) => m.id === newMemberId)!;
        } catch (driveErr) {
          const driveErrMsg = driveErr instanceof Error ? driveErr.message : String(driveErr);
          digitizationLogger.log(
            'warn',
            'subject_drive_create_error',
            `Không thể tạo hồ sơ Drive cho "${normalizedName}": ${driveErrMsg}`,
            { patientName: normalizedName, error: driveErrMsg },
          );
          if (!isNetworkUnavailableError(driveErr) || !supportsDurableOfflineQueue() || !offlineOwnerKey) {
            throw driveErr;
          }
          targetMember = {
            id: newMemberId,
            name: normalizedName,
            gender: genderFromOcr(extracted.patientGender),
            birthDate: extracted.patientBirthDate,
            role: 'other',
            driveFolderId: `local_folder_${newMemberId}`,
            profileFileId: `local_profile_${newMemberId}`,
          };
          const localProfile = { ...createHealthProfile(targetMember), syncPending: true };
          await localSyncOutbox
            .enqueueMemberSave(
              offlineOwnerKey,
              currentWorkspace.rootFolderId,
              targetMember,
              localProfile,
              true,
            )
            .catch(() => {});
          updatedWorkspace = {
            ...currentWorkspace,
            family: {
              ...currentWorkspace.family,
              members: [...currentWorkspace.family.members, targetMember],
              updatedAt: new Date().toISOString(),
            },
          };
          profilesRef.current = { ...profilesRef.current, [targetMember.id]: localProfile };
          setProfiles((prev) => ({ ...prev, [targetMember.id]: localProfile }));
        }
      } else {
        targetMember = {
          id: newMemberId,
          name: normalizedName,
          gender: genderFromOcr(extracted.patientGender),
          birthDate: extracted.patientBirthDate,
          role: 'other',
          driveFolderId: `local_folder_${newMemberId}`,
          profileFileId: `local_profile_${newMemberId}`,
        };
        const localProfile = { ...createHealthProfile(targetMember), syncPending: true };
        if (offlineOwnerKey) {
          await localSyncOutbox
            .enqueueMemberSave(
              offlineOwnerKey,
              currentWorkspace.rootFolderId,
              targetMember,
              localProfile,
              true,
            )
            .catch(() => {});
        }
        updatedWorkspace = {
          ...currentWorkspace,
          family: {
            ...currentWorkspace.family,
            members: [...currentWorkspace.family.members, targetMember],
            updatedAt: new Date().toISOString(),
          },
        };
        profilesRef.current = { ...profilesRef.current, [targetMember.id]: localProfile };
        setProfiles((prev) => ({ ...prev, [targetMember.id]: localProfile }));
      }
    }

    workspaceRef.current = updatedWorkspace;
    setWorkspace(updatedWorkspace);

    if (!profilesRef.current[targetMember.id]) {
      try {
        await loadSubjectMemberProfile(targetMember);
      } catch (e) {
        const fallbackProfile = createHealthProfile(targetMember);
        profilesRef.current = { ...profilesRef.current, [targetMember.id]: fallbackProfile };
        setProfiles((prev) => ({ ...prev, [targetMember.id]: fallbackProfile }));
      }
    }

    showToast(`Đã tự động tạo/gán hồ sơ cho "${normalizedName}".`, 'success');
    return targetMember;
  }
  function genderFromOcr(
    value?: string,
    fallback: FamilyMember['gender'] = 'other',
  ): FamilyMember['gender'] {
    const gender = value?.trim().toLowerCase();
    if (gender === 'nam' || gender === 'male') return 'male';
    if (gender === 'nữ' || gender === 'female') return 'female';
    return fallback;
  }

  async function cleanupContainedRawDocuments(
    member: FamilyMember,
    incomingSourceId: string,
  ): Promise<void> {
    const isLocalWorkspace = workspaceRef.current?.rootFolderId === 'local_offline_workspace';
    let profile = profilesRef.current[member.id] || profiles[member.id];
    if (!profile || (!isLocalWorkspace && profile.syncPending)) return;
    let incoming = profile.sources.find((source) => source.driveFileId === incomingSourceId);
    if (
      !incoming ||
      incoming.status !== 'processed' ||
      incoming.subjectStatus === 'unresolved' ||
      incoming.rawDeletedAt ||
      incoming.mergedIntoFileId ||
      !incoming.digitizedAt
    ) return;

    const candidateSourceIds = profile.sources
      .filter((source) => source.driveFileId !== incomingSourceId)
      .map((source) => source.driveFileId);

    for (const existingSourceId of candidateSourceIds) {
      incoming = profile.sources.find((source) => source.driveFileId === incomingSourceId);
      const existing = profile.sources.find((source) => source.driveFileId === existingSourceId);
      if (
        !incoming ||
        incoming.status !== 'processed' ||
        incoming.subjectStatus === 'unresolved' ||
        incoming.rawDeletedAt ||
        incoming.mergedIntoFileId ||
        !incoming.digitizedAt ||
        !existing
      ) return;
      if (
        existing.status !== 'processed' ||
        existing.subjectStatus === 'unresolved' ||
        existing.rawDeletedAt ||
        existing.mergedIntoFileId ||
        !existing.digitizedAt
      ) continue;

      let containmentRelation: 'left_contains_right' | 'right_contains_left' | 'equivalent' | null = null;
      const existingHash = existing.fileHash?.trim().toLowerCase();
      const incomingHash = incoming.fileHash?.trim().toLowerCase();
      if (
        existingHash &&
        incomingHash &&
        /^[a-f0-9]{64}$/.test(existingHash) &&
        existingHash === incomingHash
      ) {
        containmentRelation = 'equivalent';
      } else {
        const existingIndex = createDocumentContentIndex(existing.contentIndexPages);
        existingIndex.complete = Boolean(
          existing.contentIndexComplete &&
          hasCompleteDocumentPageCoverage(existingIndex, existing.totalPages, existing.processedPages),
        );
        const incomingIndex = createDocumentContentIndex(incoming.contentIndexPages);
        incomingIndex.complete = Boolean(
          incoming.contentIndexComplete &&
          hasCompleteDocumentPageCoverage(incomingIndex, incoming.totalPages, incoming.processedPages),
        );
        if (!existingIndex.complete || !incomingIndex.complete) continue;
        const comparison = compareDocumentContainment(
          existingIndex,
          incomingIndex,
        );
        if (
          comparison.relation === 'left_contains_right' &&
          isDocumentSafelyContained(incomingIndex, existingIndex)
        ) {
          containmentRelation = 'left_contains_right';
        } else if (
          comparison.relation === 'right_contains_left' &&
          isDocumentSafelyContained(existingIndex, incomingIndex)
        ) {
          containmentRelation = 'right_contains_left';
        } else if (
          comparison.relation === 'equivalent' &&
          isDocumentSafelyContained(existingIndex, incomingIndex) &&
          isDocumentSafelyContained(incomingIndex, existingIndex)
        ) {
          containmentRelation = 'equivalent';
        }
      }

      if (!containmentRelation) continue;

      let canonical = existing;
      let redundant = incoming;
      if (containmentRelation === 'right_contains_left') {
        canonical = incoming;
        redundant = existing;
      } else if (
        containmentRelation === 'equivalent' &&
        compareHealthSourceRetention(existing, incoming) > 0
      ) {
        canonical = incoming;
        redundant = existing;
      }

      const existingContainsIncoming =
        containmentRelation === 'left_contains_right' ||
        containmentRelation === 'equivalent';
      const incomingContainsExisting =
        containmentRelation === 'right_contains_left' ||
        containmentRelation === 'equivalent';
      if (
        (existingContainsIncoming &&
          !areSourceEventsSafelyContained(profile.timeline, incoming.driveFileId, existing.driveFileId)) ||
        (incomingContainsExisting &&
          !areSourceEventsSafelyContained(profile.timeline, existing.driveFileId, incoming.driveFileId))
      ) continue;

      const linkedEvents = profile.timeline.filter((event) =>
        event.sourceFileId === redundant.driveFileId ||
        event.additionalSources?.some((source) => source.driveFileId === redundant.driveFileId),
      );
      if (linkedEvents.length === 0) continue;

      const disposition = (containmentRelation === 'equivalent' ? 'duplicate' : 'included') as 'duplicate' | 'included';
      const mergeReason =
        disposition === 'duplicate'
          ? 'Trùng toàn bộ nội dung với bản đầy đủ hơn'
          : 'Nội dung nằm trọn trong bản đầy đủ hơn';
      const contribution = {
        fileName: redundant.fileName,
        fileHash: redundant.fileHash || '',
        ...(redundant.originalFileHash ? { originalFileHash: redundant.originalFileHash } : {}),
        hashAlgorithm: /^[a-f0-9]{32}$/i.test(redundant.fileHash || '') ? 'md5' as const : 'sha256' as const,
        uploadedAt: redundant.uploadedAt,
        ocrCompletedAt: redundant.digitizedAt || linkedEvents[0]?.recordedAt,
        disposition,
        reason: mergeReason,
        fileSize: redundant.fileSize,
        totalPages: redundant.totalPages,
        mergedIntoEventId: linkedEvents[0]?.id,
        sourceDriveFileId: redundant.driveFileId,
      };
      const canonicalContributions = mergeHealthSourceContributions(
        canonical.sourceContributions,
        redundant.sourceContributions,
        [contribution],
      ) || [];
      const canonicalSources = new Map(
        (canonical.driveFileId === redundant.driveFileId
          ? []
          : [{ driveFileId: canonical.driveFileId, fileName: canonical.fileName }])
          .map((source) => [source.driveFileId, source]),
      );
      for (const event of linkedEvents) {
        for (const source of [
          ...(event.additionalSources || []),
          { driveFileId: event.sourceFileId, fileName: event.sourceFileName },
          { driveFileId: redundant.driveFileId, fileName: redundant.fileName },
        ]) {
          if (source.driveFileId && source.driveFileId !== canonical.driveFileId) {
            canonicalSources.set(source.driveFileId, source);
          }
        }
      }

      const remappedTimeline = profile.timeline.map((event) => {
        const referencesRedundant =
          event.sourceFileId === redundant.driveFileId ||
          event.additionalSources?.some((source) => source.driveFileId === redundant.driveFileId);
        if (!referencesRedundant) return event;
        const mergedEventSources = new Map(
          (event.additionalSources || []).map((source) => [source.driveFileId, source]),
        );
        for (const [id, src] of canonicalSources.entries()) {
          if (id && id !== canonical.driveFileId) mergedEventSources.set(id, src);
        }
        return {
          ...event,
          sourceFileId: canonical.driveFileId,
          sourceFileName: canonical.fileName,
          additionalSources: Array.from(mergedEventSources.values()),
        };
      });
      const linkedSourceIds = new Set(
        remappedTimeline.flatMap((event) => [
          event.sourceFileId,
          ...(event.additionalSources || []).map((source) => source.driveFileId),
        ]),
      );
      if (!linkedSourceIds.has(canonical.driveFileId)) continue;

      const cleanupNow = new Date().toISOString();
      const remappedProfile: HealthProfile = {
        ...profile,
        timeline: remappedTimeline,
        sources: profile.sources.map((source) => {
          if (source.driveFileId === canonical.driveFileId) {
            return { ...source, sourceContributions: canonicalContributions };
          }
          if (source.driveFileId === redundant.driveFileId) {
            return {
              ...source,
              mergedIntoFileId: canonical.driveFileId,
              mergedIntoFileName: canonical.fileName,
              mergedDisposition: disposition,
              mergedReason: mergeReason,
            };
          }
          return source;
        }),
        updatedAt: cleanupNow,
      };
      const updatedProfile = consolidateProfileWithTombstones(remappedProfile, cleanupNow).profile;
      let savedBeforeTrash: HealthProfile;
      try {
        savedBeforeTrash = await saveHealthProfile(member.profileFileId, updatedProfile);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
        showToast(`Đã lưu dữ liệu OCR, nhưng giữ lại raw do không lưu được liên kết nguồn: ${message}`, 'error');
        return;
      }
      if (!isLocalWorkspace && savedBeforeTrash.syncPending) {
        profilesRef.current = { ...profilesRef.current, [member.id]: savedBeforeTrash };
        setProfiles((previous) => ({ ...previous, [member.id]: savedBeforeTrash }));
        showToast(
          `Đã ghi nhận "${redundant.fileName}" là nội dung đã gộp, nhưng chưa dọn tệp gốc vì hồ sơ còn chờ đồng bộ Drive.`,
          'info',
        );
        return;
      }
      const persistedCanonical = savedBeforeTrash.sources.find(
        (source) => source.driveFileId === canonical.driveFileId,
      );
      const persistedRedundant = savedBeforeTrash.sources.find(
        (source) => source.driveFileId === redundant.driveFileId,
      );
      const provenanceSaved = persistedCanonical?.sourceContributions?.some(
        (item) => item.sourceDriveFileId === redundant.driveFileId,
      );
      const canonicalEventSaved = savedBeforeTrash.timeline.some((event) =>
        event.sourceFileId === canonical.driveFileId ||
        event.additionalSources?.some((source) => source.driveFileId === canonical.driveFileId),
      );
      if (
        !persistedCanonical ||
        !persistedRedundant ||
        persistedCanonical.rawDeletedAt ||
        persistedCanonical.mergedIntoFileId ||
        persistedRedundant.mergedIntoFileId !== canonical.driveFileId ||
        persistedRedundant.mergedDisposition !== disposition ||
        !provenanceSaved ||
        !canonicalEventSaved
      ) {
        digitizationLogger.log(
          'warn',
          'containment_cleanup_not_persisted',
          `Giữ lại raw "${redundant.fileName}" vì chưa xác minh được liên kết nguồn bền vững trên hồ sơ mới nhất.`,
          { redundantFileId: redundant.driveFileId, canonicalFileId: canonical.driveFileId },
        );
        return;
      }
      profilesRef.current = { ...profilesRef.current, [member.id]: savedBeforeTrash };
      setProfiles((previous) => ({ ...previous, [member.id]: savedBeforeTrash }));
      profile = savedBeforeTrash;

      let cleanupOutcome: TrashDriveFileOutcome = 'trashed';
      let deletedLocally = false;
      let rawDeletionCompleted = false;
      try {
        if (redundant.driveFileId.startsWith('local_file_')) {
          await deleteLocalSource(redundant.driveFileId, offlineOwnerKey || 'apk-local-device');
          deletedLocally = true;
          rawDeletionCompleted = true;
        } else {
          cleanupOutcome = await trashOrUnlinkDriveFile(redundant.driveFileId, member.driveFolderId);
          rawDeletionCompleted = true;
        }
        if (cleanupOutcome === 'permission_denied') {
          digitizationLogger.log(
            'warn',
            'containment_cleanup_retained',
            `Đã lưu quan hệ nội dung giữa "${redundant.fileName}" và "${canonical.fileName}", nhưng tệp nguồn vẫn còn trên Drive do thiếu quyền xóa.`,
            {
              redundantFileId: redundant.driveFileId,
              redundantFileName: redundant.fileName,
              canonicalFileId: canonical.driveFileId,
              canonicalFileName: canonical.fileName,
              disposition,
            },
          );
          showToast(
            `Đã ghi nhận "${redundant.fileName}" là ${disposition === 'duplicate' ? 'bản trùng' : 'nội dung đã nằm trong tài liệu đầy đủ hơn'}, nhưng Drive chưa đủ quyền để xóa file.`,
            'error',
          );
          if (redundant.driveFileId === incomingSourceId) return;
          continue;
        }
        const deletionTime = new Date().toISOString();
        const markedProfile: HealthProfile = {
          ...savedBeforeTrash,
          sources: savedBeforeTrash.sources.map((source) =>
            source.driveFileId === redundant.driveFileId
              ? {
                  ...source,
                  ...(deletedLocally || cleanupOutcome === 'trashed' || cleanupOutcome === 'unlinked'
                    ? { rawDeletedAt: deletionTime }
                    : {}),
                  mergedIntoFileId: canonical.driveFileId,
                  mergedIntoFileName: canonical.fileName,
                  mergedDisposition: disposition,
                  mergedReason: mergeReason,
                }
              : source,
          ),
          updatedAt: deletionTime,
        };
        const savedAfterTrash = await saveHealthProfile(member.profileFileId, markedProfile);
        profilesRef.current = { ...profilesRef.current, [member.id]: savedAfterTrash };
        setProfiles((previous) => ({ ...previous, [member.id]: savedAfterTrash }));
        profile = savedAfterTrash;
        const cleanupDetail =
          cleanupOutcome === 'unlinked'
            ? 'gỡ bản thừa khỏi thư mục Drive chia sẻ'
            : 'dọn bản thừa vào Thùng rác Drive';
        digitizationLogger.log(
          'info',
          'containment_cleanup',
          `Đã gộp "${redundant.fileName}" vào "${canonical.fileName}" (${mergeReason}) và ${cleanupDetail}.`,
          {
            redundantFileId: redundant.driveFileId,
            redundantFileName: redundant.fileName,
            canonicalFileId: canonical.driveFileId,
            canonicalFileName: canonical.fileName,
            disposition,
            cleanupOutcome,
          },
        );
        showToast(
          `Đã gộp "${redundant.fileName}" vào "${canonical.fileName}" và ${cleanupDetail}.`,
          'success',
        );
        if (redundant.driveFileId === incomingSourceId) return;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Lỗi không xác định.';
        if (
          !redundant.driveFileId.startsWith('local_file_') &&
          rawDeletionCompleted &&
          cleanupOutcome === 'trashed'
        ) {
          try {
            await restoreTrashedDriveFile(redundant.driveFileId);
          } catch {
            // ignore restore failure
          }
        }
        showToast(`Đã giữ lại tệp "${redundant.fileName}": ${message}`, 'error');
        return;
      }
    }
  }

  async function tryIntegrateContainedDocument(
    member: FamilyMember,
    file: File,
    fileHash: string,
    originalFileHash: string,
    result: Awaited<ReturnType<typeof extractHealthEventWithProgress>>,
    queueContext?: QueueItemContext,
  ): Promise<boolean> {
    if (
      !/^[a-f0-9]{64}$/i.test(fileHash) ||
      !isRecognizablePatientName(result.extracted.patientName) ||
      !isOcrSubjectMatchedToMember(
        result.extracted.patientName,
        member,
        workspaceRef.current?.family.members || members,
        result.extracted.patientBirthDate,
        result.extracted.patientGender,
      )
    ) return false;

    const isLocalWorkspace = workspaceRef.current?.rootFolderId === 'local_offline_workspace';
    const profile = profilesRef.current[member.id] || profiles[member.id];
    if (!profile || (!isLocalWorkspace && profile.syncPending)) return false;
    const incomingIndex = createDocumentContentIndex(result.contentIndexPages);
    incomingIndex.complete = Boolean(
      result.contentIndexComplete &&
      hasCompleteDocumentPageCoverage(incomingIndex, result.totalPages, result.processedPages),
    );

    const candidates = profile.sources
      .filter((source) =>
        source.status === 'processed' &&
        source.subjectStatus !== 'unresolved' &&
        !source.rawDeletedAt &&
        source.digitizedAt &&
        profile.timeline.some((event) =>
          event.sourceFileId === source.driveFileId ||
          event.additionalSources?.some((item) => item.driveFileId === source.driveFileId),
        ),
      )
      .map((source) => {
        let matched = false;
        let score = 0;
        let relation: 'equivalent' | 'left_contains_right' = 'left_contains_right';
        const sameHash =
          source.fileHash?.trim().toLowerCase() === fileHash.toLowerCase() &&
          /^[a-f0-9]{64}$/i.test(fileHash);
        if (sameHash) {
          matched = true;
          score = 1;
          relation = 'equivalent';
        } else if (incomingIndex.complete) {
          const existingIndex = createDocumentContentIndex(source.contentIndexPages);
          existingIndex.complete = Boolean(
            source.contentIndexComplete &&
            hasCompleteDocumentPageCoverage(existingIndex, source.totalPages, source.processedPages),
          );
          if (!existingIndex.complete) return { source, matched, score, relation };
          const comparison = compareDocumentContainment(
            existingIndex,
            incomingIndex,
          );
          const existingEvents = profile.timeline.filter((event) =>
            event.sourceFileId === source.driveFileId ||
            event.additionalSources?.some((item) => item.driveFileId === source.driveFileId),
          );
          const eventEvidenceMatches = (candidateEvent: Partial<HealthEvent>) =>
            existingEvents.some((existingEvent) =>
              isStructuredEventSafelyContained(candidateEvent, existingEvent),
            );
          if (
            comparison.relation === 'equivalent' &&
            isDocumentSafelyContained(incomingIndex, existingIndex) &&
            isDocumentSafelyContained(existingIndex, incomingIndex) &&
            eventEvidenceMatches(result.extracted) &&
            existingEvents.some((existingEvent) =>
              isStructuredEventSafelyContained(existingEvent, result.extracted),
            )
          ) {
            matched = true;
            score = Math.min(comparison.leftCoverage, comparison.rightCoverage);
            relation = 'equivalent';
          } else if (
            comparison.relation === 'left_contains_right' &&
            isDocumentSafelyContained(incomingIndex, existingIndex) &&
            eventEvidenceMatches(result.extracted)
          ) {
            matched = true;
            score = comparison.rightCoverage;
            relation = 'left_contains_right';
          }
        }
        return { source, matched, score, relation };
      })
      .filter((candidate) => candidate.matched)
      .sort((left, right) => right.score - left.score);

    const bestCandidate = candidates[0];
    const canonical = bestCandidate?.source;
    if (!canonical || !bestCandidate) return false;

    const disposition = bestCandidate.relation === 'equivalent' ? 'duplicate' : 'included';
    const reason =
      disposition === 'duplicate'
        ? 'Trùng toàn bộ nội dung với tài liệu đã có (không tải bản trùng lên Drive)'
        : 'Nội dung là một phần nằm trọn trong tài liệu đầy đủ hơn (không tải bản trùng lên Drive)';
    const contributionFileName = makeUniqueFileName(
      createOcrDocumentFileName(
        file.name,
        result.extracted.title,
        result.extracted.documentIssuedDate,
        result.extracted.labMetadata?.reportTime,
        [
          ...(result.extracted.vaccinations || []).map((item) => item.administeredDate),
          result.extracted.date || '',
        ],
      ),
      profile.sources.flatMap((source) => [
        source.fileName,
        ...(source.sourceContributions || []).map((item) => item.fileName),
      ]),
    );

    const draft: DigitizationDraft = {
      source: {
        id: canonical.driveFileId,
        name: canonical.fileName,
        mimeType: canonical.mimeType,
        createdTime: canonical.uploadedAt,
        size: canonical.fileSize === undefined ? undefined : String(canonical.fileSize),
      },
      extracted: result.extracted,
      contentIndexPages: canonical.contentIndexPages || [],
      contentIndexComplete: Boolean(canonical.contentIndexComplete),
      sourceContributions: [{
        fileName: contributionFileName,
        fileHash,
        originalFileHash,
        hashAlgorithm: 'sha256',
        uploadedAt: new Date().toISOString(),
        disposition,
        reason,
        fileSize: file.size,
        totalPages: result.totalPages,
      }],
      queueContext,
    };

    const saved = await saveExtractedDocumentAutomatically(draft, member, true);
    if (saved) {
      digitizationLogger.log(
        'info',
        'containment_preflight',
        `Tài liệu "${contributionFileName}" đã được gộp vào bản chính "${canonical.fileName}" (${disposition === 'duplicate' ? 'trùng toàn bộ' : 'trùng một phần / bị bao hàm'}); không tải bản trùng lên Drive.`,
        {
          incomingFileName: contributionFileName,
          originalFileName: file.name,
          canonicalFileId: canonical.driveFileId,
          canonicalFileName: canonical.fileName,
          disposition,
        },
      );
      showToast(
        `Đã gộp "${contributionFileName}" vào "${canonical.fileName}"; không lưu bản trùng.`,
        'success',
      );
    }
    return saved;
  }

  async function saveExtractedDocumentAutomatically(
    draft: DigitizationDraft,
    member: FamilyMember,
    subjectManuallyConfirmed = false,
  ): Promise<boolean> {
    if (!subjectManuallyConfirmed && !isOcrSubjectMatchedToMember(
      draft.extracted.patientName,
      member,
      workspaceRef.current?.family.members || members,
      draft.extracted.patientBirthDate,
      draft.extracted.patientGender,
    )) {
      const message = `Chưa lưu tài liệu: chủ thể OCR "${draft.extracted.patientName || 'chưa nhận dạng'}" không khớp hồ sơ ${member.name}.`;
      setDigitizationError(message);
      showToast(message, 'error');
      return false;
    }
    const profile = profilesRef.current[member.id] || profiles[member.id];
    if (!profile) {
      showToast(`Không tải được hồ sơ của ${member.name}; tài liệu chưa được gán.`, 'error');
      return false;
    }
    const extracted = draft.extracted;
    const event: HealthEvent = cleanAndDeduplicateEventData({
      id: `event_${crypto.randomUUID()}`,
      sourceFileId: draft.source.id,
      sourceFileName: draft.source.name,
      type: validEventType(extracted.type || 'other'),
      title: extracted.title?.trim() || draft.source.name || 'Hồ sơ y tế mới',
      documentIssuedDate: extracted.documentIssuedDate,
      date: validDateOrEmpty(extracted.date),
      facility: extracted.facility,
      doctorName: extracted.doctorName,
      customCategory: extracted.customCategory,
      ...(extracted.patientInfo ? { patientInfo: extracted.patientInfo } : {}),
      ...(extracted.labMetadata ? { labMetadata: extracted.labMetadata } : {}),
      ...(extracted.vitals ? { vitals: extracted.vitals } : {}),
      physicalExam: extracted.physicalExam,
      diagnoses: extracted.diagnoses || [],
      medications: extracted.medications || [],
      metrics: extracted.metrics || [],
      imagingResults: extracted.imagingResults || [],
      vaccinations: extracted.vaccinations || [],
      hospitalization: cleanHospitalizationRecord(extracted.hospitalization),
      ...(extracted.recommendations?.length ? { recommendations: extracted.recommendations } : {}),
      advice: extracted.advice,
      nextFollowUp: extracted.nextFollowUp,
      expectedResultDate: extracted.expectedResultDate,
      expectedResultDescription: extracted.expectedResultDescription,
      notes: extracted.notes,
      patientName: extracted.patientName?.trim() || undefined,
      patientBirthDate: extracted.patientBirthDate,
      patientGender: extracted.patientGender,
      extractedData: isRecord(extracted.extractedData)
        ? extracted.extractedData as Record<string, JsonValue>
        : undefined,
      recordedAt: new Date().toISOString(),
    });
    const duplicate = detectDuplicateEvent(profile.timeline, event);
    digitizationLogger.log(
      'info',
      'dedup_check',
      duplicate
        ? `Phát hiện sự kiện trùng ngày/loại: "${duplicate.matchedEvent.title}" (ID: ${duplicate.matchedEvent.id}). Tự động chọn giải pháp: HỢP NHẤT (Merge)`
        : `Không phát hiện sự kiện trùng lặp trên dòng thời gian của ${member.name}. Tự động tạo sự kiện mới.`,
      { duplicateFound: Boolean(duplicate), matchedEventId: duplicate?.matchedEvent.id, title: duplicate?.matchedEvent.title }
    );
    const formData = new FormData();
    formData.set('duplicateResolution', duplicate ? 'merge' : 'create_new');
    formData.set('matchedEventId', duplicate?.matchedEvent.id || '');
    const saved = await handleSaveDigitization(formData, {
      draft,
      member,
      event,
      duplicateResolution: duplicate ? 'merge' : 'create_new',
      matchedEventId: duplicate?.matchedEvent.id,
      subjectManuallyConfirmed,
    });
    if (saved) {
      forgetOcrRecoveryJob(draft.source.id);
      setDigitizationError('');
      showToast(`Đã tự động lưu tài liệu cho ${member.name}.`, 'success');
    }
    return saved;
  }
  async function createMemberForUnresolvedSubject(name: string) {
    const draft = identityResolutionDraft;
    if (!draft || isCreatingSubjectMember) return;
    const cleanName = name.trim();
    if (!isRecognizablePatientName(cleanName)) {
      const msg = 'Vui lòng nhập họ tên hợp lệ cho hồ sơ thành viên mới.';
      setDigitizationError(msg);
      showToast(msg, 'error');
      return;
    }
    const currentWorkspaceSnapshot = workspaceRef.current;
    if (currentWorkspaceSnapshot && !pendingSubjectMember) {
      const probableDuplicates = findProbableDuplicateMembersForInput(
        {
          name: cleanName,
          birthDate: draft.extracted.patientBirthDate,
          gender: draft.extracted.patientGender,
        },
        currentWorkspaceSnapshot.family.members,
      );
      if (probableDuplicates.length > 0) {
        const dupListText = probableDuplicates.map((item) => `"${item.name}"`).join(', ');
        const proceed = await confirm({
          title: 'Xác nhận tạo hồ sơ mới thay vì chọn hồ sơ sẵn có?',
          message: `Tên "${cleanName}" rất giống với ${dupListText} đã có trong gia đình. Bạn nên chọn hồ sơ sẵn có ở trên để gộp chung. Vẫn tạo hồ sơ mới riêng biệt?`,
          confirmLabel: 'Vẫn tạo hồ sơ mới',
        });
        if (!proceed) return;
      }
    }
    setIsCreatingSubjectMember(true);
    setDigitizationError('');
    try {
      const currentWorkspace = workspaceRef.current;
      if (!currentWorkspace) throw new Error('Không tìm thấy Workspace hiện tại.');
      let targetMember = pendingSubjectMember &&
        pendingSubjectMember.name === cleanName &&
        currentWorkspace.family.members.some((member) => member.id === pendingSubjectMember.id)
        ? pendingSubjectMember
        : undefined;
      if (!targetMember) {
        const placeholderMember = currentWorkspace.family.members.find((candidate) => {
          const profile = profilesRef.current[candidate.id] || profiles[candidate.id];
          const isPlaceholder = candidate.name === 'Thành viên mới' ||
            candidate.name === 'Gia đình' ||
            candidate.name.toLowerCase().includes('thanh vien');
          return isPlaceholder && Boolean(profile && profile.timeline.length === 0);
        });
        const reusePlaceholder = shouldReuseEmptyOcrPlaceholder(
          isWorkspaceAdmin,
          Boolean(placeholderMember),
        );
        const memberId = reusePlaceholder && placeholderMember
          ? placeholderMember.id
          : `member_${crypto.randomUUID().slice(0, 12)}`;
        const updatedWorkspace = reusePlaceholder && placeholderMember
          ? await updateDriveFamilyMember(currentWorkspace, memberId, {
              name: cleanName,
              birthDate: draft.extracted.patientBirthDate || undefined,
              gender: genderFromOcr(draft.extracted.patientGender, placeholderMember.gender),
            })
          : await addDriveFamilyMember(currentWorkspace, {
              id: memberId,
              name: cleanName,
              birthDate: draft.extracted.patientBirthDate || undefined,
              gender: genderFromOcr(draft.extracted.patientGender),
              role: 'other',
            });
        workspaceRef.current = updatedWorkspace;
        setWorkspace(updatedWorkspace);
        targetMember = updatedWorkspace.family.members.find((member) => member.id === memberId);
        if (!targetMember) throw new Error('Không tải được hồ sơ thành viên vừa tạo.');
            await loadSubjectMemberProfile(targetMember);
        setPendingSubjectMember(targetMember);
      }
      setSelectedMemberId(targetMember.id);
      selectedMemberIdRef.current = targetMember.id;
      const saved = await saveExtractedDocumentAutomatically(draft, targetMember, true);
      if (!saved) throw new Error('Đã tạo thành viên nhưng chưa lưu được dữ liệu OCR. Hãy thử lại.');
      updateIdentityResolutionDraft(null);
      setPendingSubjectMember(null);
      processNextInQueue(draft.queueContext);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không thể tạo thành viên và gán dữ liệu OCR.';
      setDigitizationError(message);
      showToast(message, 'error');
    } finally {
      setIsCreatingSubjectMember(false);
    }
  }
  async function assignUnresolvedSubjectToMember(targetMember: FamilyMember) {
    const draft = identityResolutionDraft;
    if (!draft || isCreatingSubjectMember) return;
    setIsCreatingSubjectMember(true);
    setDigitizationError('');
    try {
      setSelectedMemberId(targetMember.id);
      selectedMemberIdRef.current = targetMember.id;
      const saved = await saveExtractedDocumentAutomatically(draft, targetMember, true);
      if (!saved) throw new Error(`Chưa lưu được dữ liệu OCR vào hồ sơ của ${targetMember.name}. Hãy thử lại.`);
      updateIdentityResolutionDraft(null);
      setPendingSubjectMember(null);
      showToast(`Đã gán tài liệu vào hồ sơ của ${targetMember.name}.`, 'success');
      processNextInQueue(draft.queueContext);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không thể gán dữ liệu OCR vào hồ sơ thành viên.';
      setDigitizationError(message);
      showToast(message, 'error');
    } finally {
      setIsCreatingSubjectMember(false);
    }
  }
  function handleCancelBatchQueue() {
    const updatedMemberIds = Array.from(updatedQueueMemberIdsRef.current);
    updatedQueueMemberIdsRef.current.clear();
    if (queueErrorAdvanceTimerRef.current !== null) {
      window.clearTimeout(queueErrorAdvanceTimerRef.current);
      queueErrorAdvanceTimerRef.current = null;
    }
    abortActiveOcr('Người dùng đã dừng hàng đợi OCR.');
    cancelAllQueueOcrPrefetches();
    pendingUploadFilePromisesRef.current.clear();
    activeQueueRunIdRef.current = null;
    activeQueueItemTokenRef.current = null;
    completedQueueTokensRef.current.clear();
    activeUploadOpRef.current = null;
    isUploadingRef.current = false;
    setIsUploading(false);
    processingPendingUploadIdsRef.current.clear();
    uploadQueueRef.current = [];
    sourceQueueRef.current = [];
    pendingUploadIdsRef.current = [];
    setUploadQueue([]);
    setSourceQueue([]);
    updateQueueStatus(null);
    updatePickedMemberIdForBatch(undefined);
    batchStagingMemberIdRef.current = undefined;
    updateIdentityResolutionDraft(null);
    setPendingSubjectMember(null);
    setDigitizationError('');
    setTrackerState((prev) => ({
      ...prev,
      isOpen: false,
      error: null,
      progressMessage: 'Đã dừng hàng đợi xử lý.',
    }));
    showToast('Đã dừng toàn bộ hàng đợi xử lý.', 'info');
    void cleanupEmptyOcrBufferMember();
    if (updatedMemberIds.length > 0) {
      void triggerAutoCalendarSync(
        workspaceRef.current?.family.members || members,
        profilesRef.current,
      );
      void runFamilyDoctorSummaryAfterQueue(updatedMemberIds);
    }
  }
  function handleCancelActiveOcr() {
    if (
      queueStatusRef.current !== null ||
      activeQueueRunIdRef.current !== null ||
      trackerState.queueContext
    ) {
      handleCancelBatchQueue();
      return;
    }
    abortActiveOcr('Người dùng đã dừng tác vụ OCR.');
    setDigitizationError('');
    setTrackerState((prev) => ({
      ...prev,
      isOpen: false,
      error: null,
      progressMessage: 'Đã dừng tác vụ OCR.',
    }));
    showToast('Đã dừng tác vụ OCR.', 'info');
  }
  function deferUnresolvedSubject() {
    const draftContext = identityResolutionDraft?.queueContext;
    updateIdentityResolutionDraft(null);
    setPendingSubjectMember(null);
    setDigitizationError('');
    showToast(
      workspaceRef.current?.rootFolderId === 'local_offline_workspace'
        ? 'Tài liệu vẫn được giữ trên thiết bị và chưa gán vào hồ sơ nào. Có thể chạy lại OCR sau.'
        : 'Tài liệu vẫn được giữ trên Drive và chưa gán vào hồ sơ nào. Có thể chạy lại OCR sau.',
      'info',
    );
    processNextInQueue(draftContext);
  }
  async function retryDigitization() {
    const file = trackerState.file;
    const member = members.find((item) => item.id === trackerState.memberId);
    if (!file || !member) return;
    if (!trackerState.driveFile) {
      void beginDigitization(file, {
        forceUpload: true,
        queueContext: trackerState.queueContext,
      });
      return;
    }
    const opToken = trackerState.queueContext?.itemToken || `retry_${Date.now()}`;
    const ocrController = startActiveOcrController();
    beginUploadOp(opToken);
    setDigitizationError('');
    setTrackerState((prev) => ({
      ...prev,
      isOpen: true,
      step: 'reading_document',
      progressPercent: 45,
      progressMessage: 'Đang thử lại OCR với tài liệu đã lưu trên Drive...',
      partialExtracted: {},
      error: null,
    }));
    try {
      const profile = profiles[member.id];
      if (!profile) {
        throw new Error('Không tải được hồ sơ thành viên. Hãy tải lại hồ sơ trước khi thử OCR.');
      }
      if (!profile.sources.some((source) => source.driveFileId === trackerState.driveFile?.id)) {
        const { hash } = await computeFileFingerprint(file);
        const source: HealthSource = {
          driveFileId: trackerState.driveFile.id,
          fileName: trackerState.driveFile.name,
          fileSize: file.size,
          fileHash: hash,
          originalFileHash: hash,
          mimeType: trackerState.driveFile.mimeType || file.type || 'application/octet-stream',
          uploadedAt: trackerState.driveFile.createdTime || new Date().toISOString(),
          status: 'pending',
        };
        const savedProfile = await saveHealthProfile(
          member.profileFileId,
          addHealthSource(profile, source),
        );
        setProfiles((prev) => ({ ...prev, [member.id]: savedProfile }));
      }
      await runDocumentExtraction(
        file,
        member,
        trackerState.driveFile.id,
        undefined,
        trackerState.queueContext,
        undefined,
        ocrController.signal,
      );
    } catch (error) {
      if (!isOcrCancelledError(error, ocrController.signal)) {
        const message = error instanceof Error ? error.message : 'Không thể chuẩn bị tài liệu để thử OCR.';
        setDigitizationError(message);
        setTrackerState((prev) => ({
          ...prev,
          step: 'error',
          progressMessage: 'Không thể chuẩn bị tài liệu để thử lại',
          error: message,
        }));
      }
    } finally {
      clearActiveOcrController(ocrController);
      endUploadOp(opToken);
    }
  }
  async function resumeInterruptedOcr(job: OcrRecoveryJob) {
    if (
      queueStagingRef.current ||
      queueStatusRef.current ||
      activeQueueRunIdRef.current !== null ||
      isUploadingRef.current
    ) {
      showToast('Hãy đợi hàng đợi tải lên hiện tại hoàn tất rồi chạy lại OCR.', 'info');
      return;
    }
    const member = members.find((candidate) =>
      profiles[candidate.id]?.sources.some((source) => source.driveFileId === job.driveFileId),
    );
    const source = member
      ? profiles[member.id]?.sources.find((item) => item.driveFileId === job.driveFileId)
      : undefined;
    if (!member || !source) {
      showToast('Không tìm thấy nguồn tài liệu trong hồ sơ Drive. Hãy tải lại hồ sơ gia đình rồi thử lại.', 'error');
      return;
    }
    const opToken = `resume_${job.driveFileId}_${Date.now()}`;
    const ocrController = startActiveOcrController();
    beginUploadOp(opToken);
    try {
      const blob = job.driveFileId.startsWith('local_file_')
        ? await fileFromLocalSource(job.driveFileId, offlineOwnerKey || 'apk-local-device')
        : await downloadDriveFile(job.driveFileId);
      if (ocrController.signal.aborted) {
        return;
      }
      if (blob.size > MAX_UPLOAD_BYTES) {
        throw new Error('Tài liệu trên Drive vượt quá giới hạn 30 MB.');
      }
      const file = new File([blob], source.fileName, { type: source.mimeType });
      const driveFile: DriveFile = {
        id: source.driveFileId,
        name: source.fileName,
        mimeType: source.mimeType,
        createdTime: source.uploadedAt,
        size: String(source.fileSize || blob.size),
      };
      setSelectedMemberId(member.id);
      setTrackerState({
        isOpen: true,
        file,
        memberId: member.id,
        step: 'reading_document',
        progressPercent: 45,
        progressMessage: 'Đã khôi phục tài liệu. Đang chạy lại OCR...',
        driveFile,
        modelUsed: 'gemini-3.5-flash-lite',
        partialExtracted: {},
        error: null,
        totalPages: source.totalPages,
        processedPages: 0,
        queueContext: undefined,
      });
      persistOcrRecoveryJob(job.driveFileId, 'processing', 45);
      await runDocumentExtraction(file, member, job.driveFileId, undefined, undefined, undefined, ocrController.signal);
    } catch (error) {
      if (!isOcrCancelledError(error, ocrController.signal)) {
        persistOcrRecoveryJob(job.driveFileId, 'interrupted', job.progressPercent);
        showToast(error instanceof Error ? error.message : 'Không thể khôi phục OCR từ Google Drive.', 'error');
      }
    } finally {
      clearActiveOcrController(ocrController);
      endUploadOp(opToken);
    }
  }
  function handleFileUploadTrigger() {
    if (isCurrentWorkspaceUnavailable) {
      const msg = 'Kho dữ liệu cũ không còn liên kết. Bạn chỉ có thể xem dữ liệu đã lưu; hãy chờ Admin mời vào kho mới trước khi tải tài liệu.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg });
      return;
    }
    if (
      queueStagingRef.current ||
      queueStatusRef.current ||
      activeQueueRunIdRef.current !== null ||
      isUploadingRef.current
    ) {
      const msg = 'Đang có hàng đợi xử lý tài liệu chạy. Hãy đợi hoàn tất hoặc bấm "Dừng xử lý".';
      showToast(msg, 'info');
      setUploadNotice({ type: 'info', message: msg });
      return;
    }
    setUploadNotice(null);
    updatePickedMemberIdForBatch(undefined);
    setIsFileTriggerActive(true);
    setIsCameraTriggerActive(false);
    setIsQuickActionTriggerActive(false);
    setShowUploadMemberPicker(true);
  }
  function handleQuickActionTrigger() {
    if (isCurrentWorkspaceUnavailable) {
      const msg = 'Kho dữ liệu cũ không còn liên kết. Bạn chỉ có thể xem dữ liệu đã lưu; hãy chờ Admin mời vào kho mới trước khi tải tài liệu.';
      showToast(msg, 'error');
      setUploadNotice({ type: 'error', message: msg });
      return;
    }
    if (
      queueStagingRef.current ||
      queueStatusRef.current ||
      activeQueueRunIdRef.current !== null ||
      isUploadingRef.current
    ) {
      const msg = 'Đang có hàng đợi xử lý tài liệu chạy. Hãy đợi hoàn tất hoặc bấm "Dừng xử lý".';
      showToast(msg, 'info');
      setUploadNotice({ type: 'info', message: msg });
      return;
    }
    setUploadNotice(null);
    updatePickedMemberIdForBatch(undefined);
    setIsQuickActionTriggerActive(true);
    setIsFileTriggerActive(false);
    setIsCameraTriggerActive(false);
    setShowUploadMemberPicker(true);
  }
  const PENDING_CAMERA_SESSION_KEY = 'stk_pending_camera_capture_v1';

  function savePendingCameraSession(mode: 'single' | 'multi') {
    try {
      sessionStorage.setItem(
        PENDING_CAMERA_SESSION_KEY,
        JSON.stringify({ mode, memberId: pickedMemberIdForBatchRef.current }),
      );
    } catch {
      // ignore sessionStorage failure
    }
  }

  function clearPendingCameraSession() {
    try {
      sessionStorage.removeItem(PENDING_CAMERA_SESSION_KEY);
    } catch {
      // ignore
    }
  }

  function revokeMultiShotPreviews(pages: CapturedPageItem[]) {
    for (const page of pages) {
      if (page.previewUrl) {
        URL.revokeObjectURL(page.previewUrl);
      }
    }
  }

  async function captureCameraPhotoFile(mode: 'single' | 'multi', pageIndex?: number): Promise<File | null> {
    savePendingCameraSession(mode);
    try {
      const photo = await CapacitorCamera.getPhoto({
        quality: 85,
        resultType: CameraResultType.Uri,
        source: CameraSource.Camera,
        direction: CameraDirection.Rear,
        webUseInput: !Capacitor.isNativePlatform(),
      });
      if (!photo.webPath) {
        digitizationLogger.log('warn', 'camera', 'Không nhận được đường dẫn ảnh từ camera');
        return null;
      }
      const file = await cameraPhotoToFile(photo, pageIndex);
      digitizationLogger.log(
        'info',
        'camera',
        `Chụp ảnh thành công: "${file.name}" (${(file.size / 1024).toFixed(1)} KB, định dạng ${photo.format || 'jpg'})`,
        { fileName: file.name, fileSize: file.size, format: photo.format, mode },
      );
      return file;
    } finally {
      clearPendingCameraSession();
    }
  }

  async function tryScanWithMlKitDocumentScanner(mode: DocumentScanMode): Promise<boolean> {
    if (!Capacitor.isNativePlatform()) {
      return false;
    }
    const pageLimit = mode === 'multi' ? 20 : 1;
    digitizationLogger.log(
      'info',
      'camera',
      `Mở Google ML Kit Document Scanner (${mode === 'multi' ? `tối đa ${pageLimit} trang` : '1 trang'})...`,
    );
    savePendingCameraSession(mode);
    try {
      const scanResult = await DocumentScanner.scan({
        mode,
        pageLimit,
        allowGalleryImport: false,
      });
      clearPendingCameraSession();
      const targetMemberId = pickedMemberIdForBatchRef.current;
      const readyFile = await processMlKitScanResultToFile(scanResult, mode);
      digitizationLogger.log(
        'info',
        'camera',
        `ML Kit quét xong: "${readyFile.name}" (${(readyFile.size / 1024).toFixed(1)} KB, ${scanResult.pages?.length ?? 1} trang)`,
        { fileName: readyFile.name, fileSize: readyFile.size, mode, pageCount: scanResult.pages?.length ?? 1 },
      );
      await stageFilesAndStart([readyFile], targetMemberId);
      return true;
    } catch (error) {
      clearPendingCameraSession();
      setIsCameraTriggerActive(false);
      if (isMlKitScannerCancelledError(error)) {
        updatePickedMemberIdForBatch(undefined);
        digitizationLogger.log('info', 'camera', 'Người dùng đã đóng/hủy trình quét tài liệu ML Kit');
        return true;
      }
      if (isMlKitScannerUnavailableError(error)) {
        digitizationLogger.log(
          'warn',
          'camera',
          `Google ML Kit Document Scanner chưa khả dụng trên thiết bị này, chuyển sang camera mặc định (${error instanceof Error ? error.message : 'Unavailable'})`,
        );
        return false;
      }
      updatePickedMemberIdForBatch(undefined);
      digitizationLogger.log(
        'error',
        'camera',
        `Lỗi khi quét tài liệu bằng ML Kit: ${error instanceof Error ? error.message : 'Unknown'}`,
      );
      if (error instanceof Error) {
        showToast(error.message, 'error');
      }
      return true;
    }
  }

  async function handleSingleShotCapture(skipMemberPicker = false) {
    if (isCurrentWorkspaceUnavailable) {
      showToast('Kho dữ liệu cũ không còn liên kết. Bạn chỉ có thể xem dữ liệu đã lưu; hãy chờ Admin mời vào kho mới trước khi tải tài liệu.', 'error');
      return;
    }
    if (!skipMemberPicker && pickedMemberIdForBatchRef.current === undefined) {
      setIsCameraTriggerActive(true);
      setShowUploadMemberPicker(true);
      return;
    }
    const handledByMlKit = await tryScanWithMlKitDocumentScanner('single');
    if (handledByMlKit) {
      return;
    }
    digitizationLogger.log('info', 'camera', 'Mở camera chụp tài liệu 1 trang...');
    try {
      const rawFile = await captureCameraPhotoFile('single');
      if (!rawFile) {
        updatePickedMemberIdForBatch(undefined);
        return;
      }
      const readyFile = await finalizeCapturedCameraPages([rawFile], 'single');
      await stageFilesAndStart([readyFile], pickedMemberIdForBatchRef.current);
    } catch (error) {
      setIsCameraTriggerActive(false);
      updatePickedMemberIdForBatch(undefined);
      const isCancelled = error instanceof Error && /cancel|cancelled|canceled/i.test(error.message);
      if (isCancelled) {
        digitizationLogger.log('info', 'camera', 'Người dùng đã đóng/hủy chụp ảnh 1 trang');
      } else {
        digitizationLogger.log(
          'error',
          'camera',
          `Lỗi khi chụp ảnh từ camera: ${error instanceof Error ? error.message : 'Unknown'}`,
        );
        if (error instanceof Error) {
          showToast(error.message, 'error');
        }
      }
    }
  }

  async function handleMultiShotCapture(skipMemberPicker = false) {
    if (!skipMemberPicker && pickedMemberIdForBatchRef.current === undefined) {
      setIsCameraTriggerActive(true);
      setShowUploadMemberPicker(true);
      return;
    }
    if (multiShotPagesRef.current.length === 0) {
      const handledByMlKit = await tryScanWithMlKitDocumentScanner('multi');
      if (handledByMlKit) {
        return;
      }
    }
    setIsCapturingMultiShot(true);
    digitizationLogger.log(
      'info',
      'camera',
      `Mở camera chụp trang thứ ${multiShotPagesRef.current.length + 1}...`,
    );
    try {
      const nextPageNumber = multiShotPagesRef.current.length + 1;
      const file = await captureCameraPhotoFile('multi', nextPageNumber);
      if (!file) {
        if (multiShotPagesRef.current.length === 0) {
          updatePickedMemberIdForBatch(undefined);
        }
        return;
      }
      const previewUrl = URL.createObjectURL(file);
      const pageItem: CapturedPageItem = {
        id: `cam_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file,
        previewUrl,
      };
      setMultiShotPages((prev) => [...prev, pageItem]);
      setShowMultiShotModal(true);
    } catch (error) {
      setIsCameraTriggerActive(false);
      const isCancelled = error instanceof Error && /cancel|cancelled|canceled/i.test(error.message);
      if (isCancelled) {
        digitizationLogger.log('info', 'camera', 'Người dùng đã dừng chụp trang tiếp theo');
        if (multiShotPagesRef.current.length > 0) {
          setShowMultiShotModal(true);
        } else {
          updatePickedMemberIdForBatch(undefined);
        }
      } else {
        digitizationLogger.log(
          'error',
          'camera',
          `Lỗi khi chụp ảnh nhiều trang: ${error instanceof Error ? error.message : 'Unknown'}`,
        );
        if (error instanceof Error) {
          showToast(error.message, 'error');
        }
      }
    } finally {
      setIsCapturingMultiShot(false);
    }
  }

  function handleRemoveMultiShotPage(pageId: string) {
    setMultiShotPages((prev) => {
      const removed = prev.find((page) => page.id === pageId);
      if (removed?.previewUrl) {
        URL.revokeObjectURL(removed.previewUrl);
      }
      return prev.filter((page) => page.id !== pageId);
    });
  }

  function handleMoveMultiShotPage(pageId: string, direction: 'left' | 'right') {
    setMultiShotPages((prev) => {
      const index = prev.findIndex((page) => page.id === pageId);
      if (index === -1) return prev;
      const targetIndex = direction === 'left' ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      return next;
    });
  }

  function handleCancelMultiShot() {
    revokeMultiShotPreviews(multiShotPagesRef.current);
    setMultiShotPages([]);
    setShowMultiShotModal(false);
    updatePickedMemberIdForBatch(undefined);
  }

  async function handleFinalizeMultiShot() {
    const pagesToBundle = multiShotPagesRef.current;
    if (pagesToBundle.length === 0 || isFinalizingMultiShot) return;
    setIsFinalizingMultiShot(true);
    try {
      const bundledFile = await finalizeCapturedCameraPages(
        pagesToBundle.map((page) => page.file),
        'multi',
      );
      const targetMemberId = pickedMemberIdForBatchRef.current;
      revokeMultiShotPreviews(pagesToBundle);
      setMultiShotPages([]);
      setShowMultiShotModal(false);
      await stageFilesAndStart([bundledFile], targetMemberId);
    } catch (error) {
      showToast(
        error instanceof Error ? error.message : 'Không thể đóng gói các trang ảnh đã chụp.',
        'error',
      );
    } finally {
      setIsFinalizingMultiShot(false);
    }
  }

  handleRestoredMlKitScanRef.current = async (scanResult) => {
    let savedMode: DocumentScanMode = scanResult.mode === 'multi' ? 'multi' : 'single';
    let savedMemberId: string | undefined;
    try {
      const raw = sessionStorage.getItem(PENDING_CAMERA_SESSION_KEY);
      clearPendingCameraSession();
      if (raw) {
        const parsed = JSON.parse(raw) as { mode?: DocumentScanMode; memberId?: string };
        savedMode = parsed.mode === 'multi' ? 'multi' : savedMode;
        savedMemberId = typeof parsed.memberId === 'string' ? parsed.memberId : undefined;
      }
    } catch {
      clearPendingCameraSession();
    }
    try {
      updatePickedMemberIdForBatch(savedMemberId);
      const readyFile = await processMlKitScanResultToFile(scanResult, savedMode);
      await stageFilesAndStart([readyFile], savedMemberId);
    } catch (error) {
      updatePickedMemberIdForBatch(undefined);
      if (error instanceof Error) {
        showToast(error.message, 'error');
      }
    }
  };

  handleRestoredCameraResultRef.current = async (event) => {
    let savedMode: 'single' | 'multi' = 'single';
    let savedMemberId: string | undefined;
    try {
      const raw = sessionStorage.getItem(PENDING_CAMERA_SESSION_KEY);
      clearPendingCameraSession();
      if (raw) {
        const parsed = JSON.parse(raw) as { mode?: 'single' | 'multi'; memberId?: string };
        savedMode = parsed.mode === 'multi' ? 'multi' : 'single';
        savedMemberId = typeof parsed.memberId === 'string' ? parsed.memberId : undefined;
      }
    } catch {
      clearPendingCameraSession();
    }
    if (!event.success || !event.data?.webPath) return;
    try {
      updatePickedMemberIdForBatch(savedMemberId);
      const file = await cameraPhotoToFile(
        event.data,
        savedMode === 'multi' ? multiShotPagesRef.current.length + 1 : undefined,
      );
      if (savedMode === 'multi') {
        const previewUrl = URL.createObjectURL(file);
        setMultiShotPages((prev) => [
          ...prev,
          {
            id: `cam_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            file,
            previewUrl,
          },
        ]);
        setShowMultiShotModal(true);
      } else {
        const readyFile = await finalizeCapturedCameraPages([file], 'single');
        await stageFilesAndStart([readyFile], savedMemberId);
      }
    } catch (error) {
      if (error instanceof Error) {
        showToast(error.message, 'error');
      }
    }
  };

  async function handleCameraCapture(skipMemberPicker = false) {
    await handleSingleShotCapture(skipMemberPicker);
  }
  async function handleSaveDigitization(
    submitEvent: React.FormEvent<HTMLFormElement> | FormData,
    options: {
      targetMemberId?: string;
      member?: FamilyMember;
      draft?: DigitizationDraft;
      event?: HealthEvent;
      duplicateResolution?: 'merge' | 'replace' | 'create_new';
      matchedEventId?: string;
      subjectManuallyConfirmed?: boolean;
    } = {},
  ): Promise<boolean> {
    if (!(submitEvent instanceof FormData)) submitEvent.preventDefault();
    if (unavailableWorkspaceRootIdRef.current === workspaceRef.current?.rootFolderId) {
      showToast('Kho dữ liệu không còn liên kết. Không thể lưu kết quả mới cho đến khi bạn được kết nối với kho mới.', 'error');
      return false;
    }
    let effectiveMember =
      options.member ||
      (options.targetMemberId && members.find((m) => m.id === options.targetMemberId)) ||
      selectedMember;
    let effectiveProfile = effectiveMember
      ? profilesRef.current[effectiveMember.id] || profiles[effectiveMember.id]
      : selectedProfile;
    const draft = options.draft || digitizationDraft;
    if (!draft || !effectiveMember || !effectiveProfile) return false;
    if (
      workspaceRef.current?.rootFolderId !== 'local_offline_workspace' &&
      driveAuthorized &&
      (isLocalFolderId(effectiveMember.driveFolderId) || isLocalProfileFileId(effectiveMember.profileFileId))
    ) {
      try {
        const healed = await ensureDriveMemberMaterialized(effectiveMember);
        effectiveMember = healed.member;
        effectiveProfile = profilesRef.current[effectiveMember.id] || effectiveProfile;
      } catch (materializeError) {
        const message = materializeError instanceof Error
          ? materializeError.message
          : `Không thể khởi tạo thư mục Google Drive cho ${effectiveMember.name}.`;
        setDigitizationError(message);
        showToast(message, 'error');
        return false;
      }
    }
    if (!options.subjectManuallyConfirmed && !isOcrSubjectMatchedToMember(
      draft.extracted.patientName,
      effectiveMember,
      workspaceRef.current?.family.members || members,
      draft.extracted.patientBirthDate,
      draft.extracted.patientGender,
    )) {
      const message = `Chưa lưu tài liệu: chủ thể OCR "${draft.extracted.patientName || 'chưa nhận dạng'}" không khớp hồ sơ ${effectiveMember.name}.`;
      setDigitizationError(message);
      showToast(message, 'error');
      return false;
    }
    const form = submitEvent instanceof FormData ? submitEvent : new FormData(submitEvent.currentTarget);
    const date = String(form.get('date') || '');
    const title = String(form.get('title') || '').trim();
    const extracted = draft.extracted;
    const duplicateResolution = options.duplicateResolution || String(form.get('duplicateResolution') || 'create_new') as
      | 'merge'
      | 'replace'
      | 'create_new';
    const matchedEventId = options.matchedEventId || String(form.get('matchedEventId') || '');
    const rawEvent: HealthEvent = options.event || {
      id: `event_${crypto.randomUUID()}`,
      sourceFileId: draft.source.id,
      sourceFileName: draft.source.name,
      type: validEventType(String(form.get('type') || extracted.type)),
      title: title || 'Hồ sơ y tế mới',
      documentIssuedDate: extracted.documentIssuedDate,
      date,
      facility: String(form.get('facility') || '').trim() || undefined,
      doctorName: extracted.doctorName,
      customCategory: extracted.customCategory,
      ...(extracted.patientInfo ? { patientInfo: extracted.patientInfo } : {}),
      ...(extracted.labMetadata ? { labMetadata: extracted.labMetadata } : {}),
      ...(extracted.vitals ? { vitals: extracted.vitals } : {}),
      physicalExam: extracted.physicalExam,
      diagnoses: splitLines(String(form.get('diagnoses') || '')),
      medications: parseMedicationLines(String(form.get('medications') || '')),
      metrics: parseMetricLines(String(form.get('metrics') || ''), extracted.metrics),
      imagingResults: extracted.imagingResults || [],
      vaccinations: extracted.vaccinations || [],
      hospitalization: cleanHospitalizationRecord(extracted.hospitalization),
      ...(extracted.recommendations?.length ? { recommendations: extracted.recommendations } : {}),
      advice: String(form.get('advice') || '').trim() || undefined,
      nextFollowUp: String(form.get('nextFollowUp') || '').trim() || undefined,
      expectedResultDate: extracted.expectedResultDate,
      expectedResultDescription: extracted.expectedResultDescription,
      notes: String(form.get('notes') || '').trim() || undefined,
      patientName: extracted.patientName,
      patientBirthDate: extracted.patientBirthDate,
      patientGender: extracted.patientGender,
      extractedData: isRecord(extracted.extractedData)
        ? (extracted.extractedData as Record<string, JsonValue>)
        : undefined,
      recordedAt: new Date().toISOString(),
    };
    // Khử trùng lặp nội dung bên trong (chẩn đoán, thuốc, chỉ số đo)
    const nextEvent = options.event || cleanAndDeduplicateEventData(rawEvent);
    try {
      const currentProfiles = profilesRef.current;
      const latestMembers = workspaceRef.current?.family.members || members;
      const sourceOwner = latestMembers.find((member) =>
        currentProfiles[member.id]?.sources.some(
          (source) => source.driveFileId === draft.source.id && !source.relocatedToMemberId,
        ),
      );
      const priorSource = Object.values(currentProfiles)
        .flatMap((profile) => profile.sources)
        .find((source) => source.driveFileId === draft.source.id);
      const { relocatedToMemberId: _previousOwner, ...sourceBase } = priorSource || {
        driveFileId: draft.source.id,
        fileName: draft.source.name,
        mimeType: draft.source.mimeType || 'application/octet-stream',
        uploadedAt: draft.source.createdTime || new Date().toISOString(),
        status: 'pending' as const,
      };
      const contentIndex = createDocumentContentIndex(draft.contentIndexPages);
      const resolvedTargetEventId =
        (duplicateResolution === 'merge' || duplicateResolution === 'replace') && matchedEventId
          ? matchedEventId
          : nextEvent.id;
      const expectedTotalPages = Math.max(sourceBase.totalPages || 0, draft.totalPages || 0);
      const isExtractionComplete =
        draft.processedPages === undefined ||
        expectedTotalPages === 0 ||
        draft.processedPages >= expectedTotalPages;
      const extractionCompletedAt = isExtractionComplete ? new Date().toISOString() : undefined;
      const incomingContributions = (draft.sourceContributions || []).map((item) => ({
        ...item,
        ...(extractionCompletedAt ? { ocrCompletedAt: extractionCompletedAt } : {}),
        mergedIntoEventId: item.mergedIntoEventId || resolvedTargetEventId,
      }));
      const sourceContributions = mergeHealthSourceContributions(
        sourceBase.sourceContributions,
        incomingContributions,
      ) || [];
      const resolvedTotalPages = expectedTotalPages || Math.max(contentIndex.pages.length || 0, 1);
      const resolvedProcessedPages = draft.processedPages === undefined
        ? Math.max(sourceBase.processedPages || 0, sourceBase.totalPages || 0, contentIndex.pages.length || 0, 1)
        : Math.max(
            sourceBase.processedPages || 0,
            draft.processedPages,
            contentIndex.pages.length || 0,
          );
      const previousIndex = createDocumentContentIndex(sourceBase.contentIndexPages);
      const previousIndexComplete = Boolean(
        sourceBase.contentIndexComplete &&
        hasCompleteDocumentPageCoverage(previousIndex, sourceBase.totalPages, sourceBase.processedPages),
      );
      const incomingIndexComplete = Boolean(
        draft.contentIndexComplete &&
        hasCompleteDocumentPageCoverage(contentIndex, resolvedTotalPages, draft.processedPages),
      );
      const targetSource: HealthSource = {
        ...sourceBase,
        status: isExtractionComplete || priorSource?.status === 'processed' ? 'processed' : 'pending',
        subjectStatus: undefined,
        relocatedToMemberId: undefined,
        digitizedAt: isExtractionComplete
          ? sourceBase.digitizedAt || extractionCompletedAt
          : priorSource?.digitizedAt,
        totalPages: resolvedTotalPages,
        processedPages: resolvedProcessedPages,
        contentIndexPages: previousIndexComplete
          ? sourceBase.contentIndexPages
          : contentIndex.pages,
        contentIndexComplete: previousIndexComplete || incomingIndexComplete,
        sourceContributions: sourceContributions.length ? sourceContributions : undefined,
      };
      const incompleteOcrMessage = isExtractionComplete
        ? undefined
        : `OCR mới xử lý ${draft.processedPages ?? resolvedProcessedPages}/${resolvedTotalPages} trang; đã lưu phần dữ liệu có được và giữ tài liệu gốc để OCR lại.`;
      const finalizeOcrRecovery = () => {
        if (isExtractionComplete) {
          forgetOcrRecoveryJob(draft.source.id);
        } else {
          persistOcrRecoveryJob(draft.source.id, 'interrupted', 100, draft.source.name);
        }
      };
      if (sourceOwner?.id !== effectiveMember.id) {
       let driveFileMoved = false;
       try {
         await moveDriveFileToMember(draft.source.id, effectiveMember);
         driveFileMoved = true;
         const targetWithSource = effectiveProfile.sources.some((s) => s.driveFileId === draft.source.id)
           ? {
               ...effectiveProfile,
               sources: effectiveProfile.sources.map((s) =>
                 s.driveFileId === draft.source.id ? { ...s, ...targetSource } : s,
               ),
             }
           : addHealthSource(effectiveProfile, targetSource);
         effectiveProfile = await saveHealthProfile(effectiveMember.profileFileId, targetWithSource);
         currentProfiles[effectiveMember.id] = effectiveProfile;
         profilesRef.current = currentProfiles;
         setProfiles((previous) => ({ ...previous, [effectiveMember.id]: effectiveProfile! }));
         if (sourceOwner) {
           const ownerProfile = currentProfiles[sourceOwner.id];
           if (ownerProfile) {
             const relocatedAt = new Date().toISOString();
             const relocatedProfile: HealthProfile = {
               ...ownerProfile,
               sources: ownerProfile.sources.filter((source) => source.driveFileId !== draft.source.id),
               deletedSources: upsertDeletionTombstones(ownerProfile.deletedSources, [
                 { id: draft.source.id, deletedAt: relocatedAt },
               ]),
               updatedAt: relocatedAt,
             };
             const savedOwner = await saveHealthProfile(sourceOwner.profileFileId, relocatedProfile);
             currentProfiles[sourceOwner.id] = savedOwner;
             setProfiles((previous) => ({ ...previous, [sourceOwner.id]: savedOwner }));
           }
         }
       } catch (transferError) {
         if (driveFileMoved && sourceOwner) {
           try {
             await moveDriveFileToMember(draft.source.id, sourceOwner);
           } catch (rollbackError) {
             const originalMessage = transferError instanceof Error ? transferError.message : 'Lỗi chưa xác định.';
             const rollbackMessage = rollbackError instanceof Error ? rollbackError.message : 'Lỗi chưa xác định.';
             throw new Error(
               `Không thể hoàn tất chuyển tài liệu (${originalMessage}). Cũng không thể chuyển tệp về thư mục ban đầu (${rollbackMessage}). Hãy kiểm tra hai hồ sơ trên Drive trước khi tiếp tục.`,
             );
           }
         }
         throw transferError;
       }
      } else if (!effectiveProfile.sources.some((source) => source.driveFileId === draft.source.id)) {
        effectiveProfile = await saveHealthProfile(
          effectiveMember.profileFileId,
          addHealthSource(effectiveProfile, targetSource),
        );
        currentProfiles[effectiveMember.id] = effectiveProfile;
        profilesRef.current = currentProfiles;
        setProfiles((previous) => ({ ...previous, [effectiveMember.id]: effectiveProfile! }));
      } else {
        effectiveProfile = {
          ...effectiveProfile,
          sources: effectiveProfile.sources.map((source) =>
            source.driveFileId === draft.source.id
              ? {
                  ...source,
                  ...targetSource,
                  status: source.status,
                }
              : source,
          ),
        };
      }
      const existingMatch = matchedEventId
        ? effectiveProfile.timeline.find((item) => item.id === matchedEventId)
        : null;
      const saveProfileTimer = digitizationLogger.startTimer();
      if (duplicateResolution === 'merge' && existingMatch) {
        // 1. Hợp nhất thông minh sự kiện cũ và mới (giữ lại chỉ số, thuốc, bổ sung cái mới)
        const mergedEvent = mergeHealthEvents(existingMatch, nextEvent);
        const updatedTimeline = effectiveProfile.timeline.map((item) =>
          item.id === matchedEventId ? mergedEvent : item
        );
        const updatedSources = effectiveProfile.sources.map((item) =>
          item.driveFileId === draft.source.id
            ? {
                ...item,
                status: isExtractionComplete ? 'processed' as const : item.status,
                subjectStatus: undefined,
                digitizedAt: isExtractionComplete ? new Date().toISOString() : item.digitizedAt,
                totalPages: targetSource.totalPages,
                processedPages: Math.max(item.processedPages || 0, resolvedProcessedPages),
                contentIndexPages: targetSource.contentIndexPages,
                contentIndexComplete: targetSource.contentIndexComplete,
                sourceContributions: targetSource.sourceContributions,
              }
            : item
        );
        const mergedEventNow = new Date().toISOString();
        const rawNextProfile: HealthProfile = {
          ...effectiveProfile,
          timeline: updatedTimeline,
          timelineUpdatedAt: mergedEventNow,
          sources: updatedSources,
          summary: summarizeTimeline(updatedTimeline, effectiveProfile.summary.narrative),
          aiDeepAnalysis: undefined,
          aiAnalysis: undefined,
          aiAnalysisInvalidatedAt: mergedEventNow,
          updatedAt: mergedEventNow,
        };
        const nextProfile = consolidateProfileWithTombstones(rawNextProfile, mergedEventNow).profile;
        const saved = await saveHealthProfile(effectiveMember.profileFileId, nextProfile);
        const saveMs = saveProfileTimer();
        currentProfiles[effectiveMember.id] = saved;
        profilesRef.current = { ...profilesRef.current, [effectiveMember.id]: saved };
        setProfiles((prev) => ({ ...prev, [effectiveMember.id]: saved }));
        void triggerAutoCalendarSync(members, profilesRef.current);
        await cleanupContainedRawDocuments(effectiveMember, draft.source.id);
        finalizeOcrRecovery();
        setSelectedMemberId(effectiveMember.id);
        selectedMemberIdRef.current = effectiveMember.id;
        setDigitizationDraft(null);
        setDigitizationError('');
        digitizationLogger.log(
          'info',
          'save_merged',
          `Hợp nhất thành công vào sự kiện "${existingMatch.title}" của ${effectiveMember.name} trong ${saveMs}ms`,
          { eventId: existingMatch.id, memberName: effectiveMember.name, durationMs: saveMs },
          saveMs
        );
        showToast(
          `Đã hợp nhất dữ liệu vào hồ sơ "${existingMatch.title}" của ${effectiveMember.name}.`,
          'success'
        );
        if (incompleteOcrMessage) showToast(incompleteOcrMessage, 'info');
        if (effectiveMember?.id) updatedQueueMemberIdsRef.current.add(effectiveMember.id);
        if (!queueStatusRef.current || queueStatusRef.current.total <= 1) {
          setActiveTab('timeline');
        }
        processNextInQueue(draft.queueContext);
        return true;
      } else if (duplicateResolution === 'replace' && existingMatch) {
        // 2. Ghi đè toàn bộ sự kiện cũ bằng dữ liệu mới nhất
        const replacedEvent: HealthEvent = {
          ...nextEvent,
          id: matchedEventId,
          recordedAt: new Date().toISOString(),
        };
        const updatedTimeline = effectiveProfile.timeline.map((item) =>
          item.id === matchedEventId ? replacedEvent : item
        );
        const updatedSources = effectiveProfile.sources.map((item) =>
          item.driveFileId === draft.source.id
            ? {
                ...item,
                status: isExtractionComplete ? 'processed' as const : item.status,
                subjectStatus: undefined,
                digitizedAt: isExtractionComplete ? new Date().toISOString() : item.digitizedAt,
                totalPages: targetSource.totalPages,
                processedPages: Math.max(item.processedPages || 0, resolvedProcessedPages),
                contentIndexPages: targetSource.contentIndexPages,
                contentIndexComplete: targetSource.contentIndexComplete,
                sourceContributions: targetSource.sourceContributions,
              }
            : item
        );
        const replacedEventNow = new Date().toISOString();
        const rawNextProfile: HealthProfile = {
          ...effectiveProfile,
          timeline: updatedTimeline,
          timelineUpdatedAt: replacedEventNow,
          sources: updatedSources,
          summary: summarizeTimeline(updatedTimeline, effectiveProfile.summary.narrative),
          aiDeepAnalysis: undefined,
          aiAnalysis: undefined,
          aiAnalysisInvalidatedAt: replacedEventNow,
          updatedAt: replacedEventNow,
        };
        const nextProfile = consolidateProfileWithTombstones(rawNextProfile, replacedEventNow).profile;
        const saved = await saveHealthProfile(effectiveMember.profileFileId, nextProfile);
        const saveMs = saveProfileTimer();
        currentProfiles[effectiveMember.id] = saved;
        profilesRef.current = { ...profilesRef.current, [effectiveMember.id]: saved };
        setProfiles((prev) => ({ ...prev, [effectiveMember.id]: saved }));
        void triggerAutoCalendarSync(members, profilesRef.current);
        await cleanupContainedRawDocuments(effectiveMember, draft.source.id);
        finalizeOcrRecovery();
        setSelectedMemberId(effectiveMember.id);
        selectedMemberIdRef.current = effectiveMember.id;
        setDigitizationDraft(null);
        setDigitizationError('');
        digitizationLogger.log(
          'info',
          'save_replaced',
          `Ghi đè thành công sự kiện "${existingMatch.title}" của ${effectiveMember.name} trong ${saveMs}ms`,
          { eventId: existingMatch.id, memberName: effectiveMember.name, durationMs: saveMs },
          saveMs
        );
        showToast(
          `Đã cập nhật ghi đè hồ sơ "${existingMatch.title}" của ${effectiveMember.name}.`,
          'success'
        );
        if (incompleteOcrMessage) showToast(incompleteOcrMessage, 'info');
        if (effectiveMember?.id) updatedQueueMemberIdsRef.current.add(effectiveMember.id);
        if (!queueStatusRef.current || queueStatusRef.current.total <= 1) {
          setActiveTab('timeline');
        }
        processNextInQueue(draft.queueContext);
        return true;
      } else {
        // 3. Tạo sự kiện mới độc lập (hoặc tự hợp nhất nếu trùng/bổ trợ trong hồ sơ hiện có)
        const digitized = digitizeHealthSource(effectiveProfile, nextEvent);
        const createNow = new Date().toISOString();
        const rawNextProfile: HealthProfile = {
          ...digitized,
          aiDeepAnalysis: undefined,
          aiAnalysis: undefined,
          sources: digitized.sources.map((item) =>
            item.driveFileId === draft.source.id
              ? {
                  ...item,
                  status: isExtractionComplete || priorSource?.status === 'processed'
                    ? 'processed'
                    : 'pending',
                  digitizedAt: isExtractionComplete ? createNow : priorSource?.digitizedAt,
                  totalPages: targetSource.totalPages,
                  processedPages: Math.max(item.processedPages || 0, resolvedProcessedPages),
                  contentIndexPages: targetSource.contentIndexPages,
                  contentIndexComplete: targetSource.contentIndexComplete,
                  sourceContributions: targetSource.sourceContributions,
                }
              : item,
          ),
        };
        const nextProfile = consolidateProfileWithTombstones(rawNextProfile, createNow).profile;
        const merged = await saveHealthProfile(effectiveMember.profileFileId, nextProfile);
        const saveMs = saveProfileTimer();
        currentProfiles[effectiveMember.id] = merged;
        profilesRef.current = { ...profilesRef.current, [effectiveMember.id]: merged };
        setProfiles((prev) => ({ ...prev, [effectiveMember.id]: merged }));
        void triggerAutoCalendarSync(members, profilesRef.current);
        await cleanupContainedRawDocuments(effectiveMember, draft.source.id);
        finalizeOcrRecovery();
        setSelectedMemberId(effectiveMember.id);
        selectedMemberIdRef.current = effectiveMember.id;
        setDigitizationDraft(null);
        setDigitizationError('');
        digitizationLogger.log(
          'info',
          'save_new',
          `Lưu thành công sự kiện mới "${nextEvent.title}" cho ${effectiveMember.name} trong ${saveMs}ms`,
          { eventId: nextEvent.id, memberName: effectiveMember.name, durationMs: saveMs },
          saveMs
        );
        showToast(`Đã lưu hồ sơ sức khỏe cho ${effectiveMember.name} lên Google Drive.`, 'success');
        if (incompleteOcrMessage) showToast(incompleteOcrMessage, 'info');
        if (effectiveMember?.id) updatedQueueMemberIdsRef.current.add(effectiveMember.id);
        if (!queueStatusRef.current || queueStatusRef.current.total <= 1) {
          setActiveTab('timeline');
        }
        processNextInQueue(draft.queueContext);
        return true;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không thể lưu hồ sơ.';
      digitizationLogger.log('error', 'save_error', `Lỗi khi lưu hồ sơ sức khỏe: ${message}`, { error: message });
      setDigitizationError(message);
      showToast(message, 'error');
      return false;
    }
  }
  async function handleAskAssistant(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedMember || !selectedProfile || (!chatInput.trim() && pendingAttachments.length === 0)) return;
    const question = chatInput.trim() || (pendingAttachments.length > 0 ? 'Phân tích tệp tài liệu/hình ảnh đính kèm này giúp tôi' : '');
    const stagedAttachments = [...pendingAttachments];
    setPendingAttachments([]);
    chatAbortControllerRef.current?.abort();
    const chatAbortController = new AbortController();
    chatAbortControllerRef.current = chatAbortController;
    const requestId = ++chatRequestIdRef.current;
    const assistantMsgId = `assistant_${requestId}_${Date.now()}`;
    const requestMemberId = selectedMember.id;
    const requestWorkspaceRootId = workspaceRef.current?.rootFolderId;
    const requestUserEmail = authIdentityRef.current.userEmail;
    const isCurrentRequest = () =>
      requestId === chatRequestIdRef.current &&
      selectedMemberIdRef.current === requestMemberId &&
      workspaceRef.current?.rootFolderId === requestWorkspaceRootId &&
      authIdentityRef.current.userEmail === requestUserEmail;
    const timeStr = formatTimeVN(new Date());
    const history = compactHealthAssistantHistory(chatMessages);
    setChatInput('');
    setChatMessages((prev) => [
      ...prev,
      {
        role: 'user',
        text: question,
        timestamp: timeStr,
        attachments: stagedAttachments.length > 0 ? stagedAttachments : undefined,
        source: 'chat',
      },
    ]);
    setIsChatting(true);
    setChatProgress('Đang tìm trong hồ sơ sức khỏe...');

    let streamedText = '';
    let streamedCitations: HealthAssistantCitation[] = [];
    const upsertAssistantDraft = (nextText: string, nextCitations: HealthAssistantCitation[], finalTimestamp?: string) => {
      setChatMessages((prev) => {
        const existingIndex = prev.findIndex((msg) => msg.id === assistantMsgId);
        const draftMessage: ChatMessage = {
          id: assistantMsgId,
          role: 'assistant',
          text: nextText,
          citations: nextCitations,
          ...(finalTimestamp ? { timestamp: finalTimestamp } : {}),
        };
        if (existingIndex === -1) {
          return [...prev, draftMessage];
        }
        return prev.map((msg, idx) => (idx === existingIndex ? draftMessage : msg));
      });
    };

    const directReferencedMembers = findReferencedFamilyMembers(question, members, history).filter(
      (member) => member.id !== selectedMember.id,
    );
    const shouldCheckFamilyMenstrualCandidates =
      directReferencedMembers.length === 0 &&
      isMenstrualHealthQuery(question) &&
      !(selectedProfile.cycles && selectedProfile.cycles.length > 0);
    const referencedMembers = shouldCheckFamilyMenstrualCandidates
      ? members
          .filter(
            (member) =>
              member.id !== selectedMember.id &&
              (Boolean(profilesRef.current[member.id]?.cycles?.length) ||
                member.gender === 'female'),
          )
          .slice(0, 2)
      : directReferencedMembers;
    const chatTimer = digitizationLogger.startTimer();
    digitizationLogger.log('info', 'assistant_chat_start', `Bắt đầu hỏi Trợ lý AI cho ${selectedMember.name}`, {
      memberId: selectedMember.id,
      referencedMemberIds: referencedMembers.map((member) => member.id),
      questionLength: question.length,
      historyCount: history.length,
    });

    try {
      const profileLoadNotices: string[] = [];
      const familyContexts: AssistantFamilyMemberContext[] = await Promise.all(
        referencedMembers.map(async (targetMember) => {
          let targetProfile = profilesRef.current[targetMember.id] || profiles[targetMember.id];
          if (
            !targetProfile &&
            targetMember.profileFileId &&
            !isLocalProfileFileId(targetMember.profileFileId) &&
            driveAuthorized
          ) {
            try {
              const remote = await loadHealthProfile(targetMember.profileFileId);
              targetProfile = parseHealthProfile(remote, targetMember);
              if (isCurrentRequest() && !chatAbortController.signal.aborted) {
                profilesRef.current = { ...profilesRef.current, [targetMember.id]: targetProfile };
                setProfiles((prev) => ({ ...prev, [targetMember.id]: targetProfile! }));
              }
            } catch (profileErr) {
              console.warn('[Assistant] Could not load referenced member profile:', targetMember.id, profileErr);
              profileLoadNotices.push(
                `${targetMember.name}: không tải được hồ sơ thành viên này từ Google Drive.`,
              );
            }
          }
          return {
            member: targetMember,
            profile: targetProfile || createHealthProfile(targetMember),
          };
        }),
      );
      if (!isCurrentRequest() || chatAbortController.signal.aborted) return;

      const preparedProfiles = await prepareHealthAssistantProfiles(
        question,
        [
          { member: selectedMember, profile: selectedProfile },
          ...familyContexts.map((context) => ({
            member: context.member,
            profile: context.profile,
          })),
        ],
        {
          canReadDriveSources: driveAuthorized && isOnline,
          autoReadMissingEvidence: true,
          localSourceOwnerKey: offlineOwnerKey || 'apk-local-device',
          signal: chatAbortController.signal,
          onProgress: ({ memberName, fileName, current, total }) => {
            if (!isCurrentRequest()) return;
            setChatProgress(
              `Đang đọc tài liệu gốc ${current}/${total}: ${fileName} (${memberName})...`,
            );
          },
        },
      );
      if (!isCurrentRequest() || chatAbortController.signal.aborted) return;

      const preparedProfileByMemberId = new Map(
        preparedProfiles.entries.map((entry) => [entry.member.id, entry.profile]),
      );
      if (preparedProfiles.entries.length > 0) {
        const nextProfiles = { ...profilesRef.current };
        for (const entry of preparedProfiles.entries) {
          const latest = nextProfiles[entry.member.id];
          nextProfiles[entry.member.id] = latest
            ? { ...latest, sources: entry.profile.sources }
            : entry.profile;
        }
        profilesRef.current = nextProfiles;
        setProfiles((previous) => {
          const merged = { ...previous };
          for (const entry of preparedProfiles.entries) {
            const existing = merged[entry.member.id];
            merged[entry.member.id] = existing
              ? { ...existing, sources: entry.profile.sources }
              : entry.profile;
          }
          return merged;
        });
      }

      const preparedSelectedProfile =
        preparedProfileByMemberId.get(selectedMember.id) || selectedProfile;
      const preparedFamilyContexts = familyContexts.map((context) => ({
        ...context,
        profile: preparedProfileByMemberId.get(context.member.id) || context.profile,
      }));
      const documentReadNotices = [
        ...profileLoadNotices,
        ...preparedProfiles.failures.map(
          (failure) => `${failure.memberName}: ${failure.fileName} — ${failure.message}`,
        ),
      ];

      const availableFamilyMembers = membersRef.current.map((member) => ({
        memberName: member.name,
        ...(member.role ? { role: member.role } : {}),
      }));

      const lookupFamilyDetailsForChat = async (lookupArgs: {
        memberQuery?: string;
        topic?: string;
      }): Promise<Record<string, unknown>> => {
        if (chatAbortController.signal.aborted) {
          throw chatAbortController.signal.reason instanceof Error
            ? chatAbortController.signal.reason
            : new DOMException('Aborted', 'AbortError');
        }
        const currentMembers = membersRef.current;
        const effectiveTopic = lookupArgs.topic?.trim() || question;
        const requestedMember = resolveLookupTargetMember(
          lookupArgs.memberQuery,
          currentMembers,
          selectedMember.id,
          history,
        );

        const workingProfiles: Record<string, HealthProfile> = {
          ...profilesRef.current,
          [selectedMember.id]: preparedSelectedProfile,
        };
        for (const ctx of preparedFamilyContexts) {
          workingProfiles[ctx.member.id] = ctx.profile;
        }

        const extraNotices: string[] = [];
        const unloadedOtherMembers =
          requestedMember && !lookupArgs.memberQuery?.trim() && driveAuthorized && isOnline
            ? currentMembers
                .filter(
                  (item) =>
                    item.id !== requestedMember.id &&
                    !workingProfiles[item.id] &&
                    item.profileFileId &&
                    !isLocalProfileFileId(item.profileFileId),
                )
                .slice(0, 6)
            : [];
        const membersToHydrate = requestedMember
          ? [requestedMember, ...unloadedOtherMembers]
          : currentMembers.slice(0, 8);
        await Promise.all(
          membersToHydrate.map(async (targetMember) => {
            if (
              !workingProfiles[targetMember.id] &&
              targetMember.profileFileId &&
              !isLocalProfileFileId(targetMember.profileFileId) &&
              driveAuthorized &&
              isOnline &&
              !chatAbortController.signal.aborted
            ) {
              try {
                const remote = await loadHealthProfile(targetMember.profileFileId);
                const parsed = parseHealthProfile(remote, targetMember);
                workingProfiles[targetMember.id] = parsed;
                if (isCurrentRequest() && !chatAbortController.signal.aborted) {
                  profilesRef.current = { ...profilesRef.current, [targetMember.id]: parsed };
                  setProfiles((previous) => ({ ...previous, [targetMember.id]: parsed }));
                }
              } catch (loadErr) {
                extraNotices.push(
                  `${targetMember.name}: không tải được hồ sơ từ Google Drive (${loadErr instanceof Error ? loadErr.message : 'lỗi kết nối'}).`,
                );
              }
            }
          }),
        );

        const targetEntries = requestedMember
          ? [{
              member: requestedMember,
              profile: workingProfiles[requestedMember.id] || createHealthProfile(requestedMember),
            }]
          : [];
        let readFailures: Array<{ memberName: string; fileName: string; message: string }> = [];
        if (targetEntries.length > 0 && !chatAbortController.signal.aborted) {
          try {
            const prepared = await prepareHealthAssistantProfiles(
              effectiveTopic,
              targetEntries,
              {
                canReadDriveSources: driveAuthorized && isOnline,
                autoReadMissingEvidence: true,
                localSourceOwnerKey: offlineOwnerKey || 'apk-local-device',
                signal: chatAbortController.signal,
                onProgress: ({ memberName, fileName, current, total }) => {
                  if (!isCurrentRequest()) return;
                  setChatProgress(
                    `Đang đọc tài liệu gốc ${current}/${total}: ${fileName} (${memberName})...`,
                  );
                },
              },
            );
            readFailures = prepared.failures;
            for (const entry of prepared.entries) {
              workingProfiles[entry.member.id] = entry.profile;
            }
            if (isCurrentRequest() && !chatAbortController.signal.aborted && prepared.entries.length > 0) {
              const nextProfiles = { ...profilesRef.current };
              for (const entry of prepared.entries) {
                const latest = nextProfiles[entry.member.id];
                nextProfiles[entry.member.id] = latest
                  ? { ...latest, sources: entry.profile.sources }
                  : entry.profile;
              }
              profilesRef.current = nextProfiles;
              setProfiles((previous) => {
                const merged = { ...previous };
                for (const entry of prepared.entries) {
                  const existing = merged[entry.member.id];
                  merged[entry.member.id] = existing
                    ? { ...existing, sources: entry.profile.sources }
                    : entry.profile;
                }
                return merged;
              });
            }
          } catch (prepareErr) {
            if (isOcrCancelledError(prepareErr, chatAbortController.signal)) {
              throw prepareErr;
            }
            extraNotices.push(
              prepareErr instanceof Error
                ? `Không thể đọc thêm tài liệu gốc: ${prepareErr.message}`
                : 'Không thể đọc thêm tài liệu gốc lúc này.',
            );
          }
        }

        const lookup = await executeFamilyHealthLookup({
          members: currentMembers,
          profiles: workingProfiles,
          selectedMemberId: selectedMember.id,
          memberQuery: lookupArgs.memberQuery,
          topic: effectiveTopic,
          mode: 'chat',
        });
        return {
          ...lookup,
          documentReadNotices: [
            ...extraNotices,
            ...readFailures.map((failure) => `${failure.memberName}: ${failure.fileName} — ${failure.message}`),
          ],
        };
      };

      setChatProgress('Đang tổng hợp câu trả lời...');
      const { answer, citations } = await streamHealthAssistant(
        question,
        selectedMember,
        preparedSelectedProfile,
        (chunk) => {
          if (!isCurrentRequest()) return;
          streamedText += chunk;
          upsertAssistantDraft(streamedText, streamedCitations);
        },
        history,
        (sources) => {
          if (!isCurrentRequest()) return;
          streamedCitations = sources;
          if (streamedText) {
            upsertAssistantDraft(streamedText, streamedCitations);
          }
        },
        preparedFamilyContexts,
        assistantDetailLevel,
        documentReadNotices,
        {
          signal: chatAbortController.signal,
          availableFamilyMembers,
          attachments: stagedAttachments.length > 0 ? stagedAttachments : undefined,
          onLookupFamilyDetails: lookupFamilyDetailsForChat,
          onProgress: (progressMessage) => {
            if (!isCurrentRequest() || !progressMessage) return;
            setChatProgress(progressMessage);
          },
        },
      );
      if (!isCurrentRequest()) return;
      const finalAnswer = answer.trim() || streamedText;
      const finalCitations = citations.length > 0 ? citations : streamedCitations;
      digitizationLogger.log('info', 'assistant_chat_complete', 'Trợ lý AI phản hồi thành công.', {
        memberId: selectedMember.id,
        answerLength: finalAnswer.length,
        citationCount: finalCitations.length,
      }, chatTimer());
      upsertAssistantDraft(
        finalAnswer || 'Trợ lý AI chưa có phản hồi phù hợp. Vui lòng thử lại.',
        finalCitations,
        formatTimeVN(new Date()),
      );
    } catch (error) {
      if (!isCurrentRequest()) return;
      if (isOcrCancelledError(error, chatAbortController.signal)) {
        digitizationLogger.log('info', 'assistant_chat_cancelled', 'Người dùng đã dừng phản hồi Trợ lý AI.', {
          memberId: selectedMember.id,
          streamedLength: streamedText.length,
        }, chatTimer());
        if (streamedText.trim()) {
          upsertAssistantDraft(streamedText, streamedCitations, formatTimeVN(new Date()));
        }
        return;
      }
      const rawErrorText =
        error instanceof Error
          ? error.message
          : 'Không thể kết nối trợ lý AI lúc này. Vui lòng thử lại.';
      const friendlyErrorText = cleanErrorMessage(rawErrorText);
      const isUpstreamNotice =
        isUpstreamQuotaOrTransientNotice(rawErrorText) ||
        isUpstreamQuotaOrTransientNotice(friendlyErrorText);
      digitizationLogger.log(
        isUpstreamNotice ? 'info' : 'error',
        'assistant_chat_error',
        `Lỗi Trợ lý AI: ${rawErrorText}`,
        {
          memberId: selectedMember.id,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorMessage: rawErrorText,
          cleanMessage: friendlyErrorText,
          streamedLength: streamedText.length,
        },
        chatTimer(),
      );
      upsertAssistantDraft(
        streamedText ? `${streamedText}\n\n(${friendlyErrorText})` : friendlyErrorText,
        streamedCitations,
        formatTimeVN(new Date()),
      );
    } finally {
      if (chatAbortControllerRef.current === chatAbortController) {
        chatAbortControllerRef.current = null;
      }
      if (isCurrentRequest()) {
        setIsChatting(false);
        setChatProgress('');
        saveChatHistory(authIdentityRef.current.userEmail, requestMemberId, chatMessagesRef.current);
      }
    }
  }

  function stopVoiceConversation() {
    if (selectedMemberRef.current?.id && chatMessagesRef.current.length > 0) {
      saveChatHistory(authIdentityRef.current.userEmail, selectedMemberRef.current.id, chatMessagesRef.current);
    }
    voiceControllerRef.current?.close();
    voiceControllerRef.current = null;
    voiceTurnIdsRef.current = { userMsgId: null, assistantMsgId: null, citations: [] };
    voiceTranscriptDraftRef.current = { user: '', assistant: '' };
    setVoiceState('idle');
    setIsVoiceMuted(false);
    setIsPttPressed(false);
    setVoiceAudioLevel(0);
    setVoiceNotice('');
    setVoiceProgress('');
  }

  async function startVoiceConversation() {
    if (!selectedMember || !selectedProfile || isChatting) return;
    if (voiceControllerRef.current || voiceState === 'connecting') {
      stopVoiceConversation();
      return;
    }

    const callMemberId = selectedMember.id;
    const callWorkspaceRootId = workspaceRef.current?.rootFolderId;
    const callUserEmail = authIdentityRef.current.userEmail;
    const isCurrentVoiceSession = () =>
      selectedMemberIdRef.current === callMemberId &&
      workspaceRef.current?.rootFolderId === callWorkspaceRootId &&
      authIdentityRef.current.userEmail === callUserEmail;

    voiceTurnIdsRef.current = { userMsgId: null, assistantMsgId: null, citations: [] };
    voiceTranscriptDraftRef.current = { user: '', assistant: '' };
    setIsVoiceMuted(false);
    setIsPttPressed(false);
    setVoiceAudioLevel(0);
    setVoiceNotice('');
    setVoiceProgress('');

    const finalizeAssistantTurn = () => {
      const { assistantMsgId, citations } = voiceTurnIdsRef.current;
      const finalAssistantText = sanitizeAssistantResponseText(voiceTranscriptDraftRef.current.assistant);
      if (assistantMsgId && finalAssistantText) {
        const finalTime = formatTimeVN(new Date());
        setChatMessages((prev) => {
          const updated = prev.map((msg) =>
            msg.id === assistantMsgId
              ? {
                  ...msg,
                  text: finalAssistantText,
                  citations: citations.length > 0 ? citations : msg.citations,
                  timestamp: msg.timestamp || finalTime,
                  source: 'voice' as const,
                }
              : msg,
          );
          if (selectedMemberRef.current?.id) {
            saveChatHistory(authIdentityRef.current.userEmail, selectedMemberRef.current.id, updated);
          }
          return updated;
        });
      }
      voiceTurnIdsRef.current = { userMsgId: null, assistantMsgId: null, citations: [] };
      voiceTranscriptDraftRef.current = { user: '', assistant: '' };
    };

    try {
      const controller = await startLiveVoiceSession({
        context: buildVoiceContextForMember(selectedMember, selectedProfile),
        initialMicMode: voiceMicMode,
        onStateChange: (nextState) => {
          if (!isCurrentVoiceSession()) return;
          setVoiceState(nextState);
        },
        onAudioLevel: (level) => {
          const now = Date.now();
          if (level === 0 || now - lastVoiceLevelPaintRef.current >= 70) {
            lastVoiceLevelPaintRef.current = now;
            setVoiceAudioLevel(level);
          }
        },
        onInputTranscript: (fragment) => {
          if (!isCurrentVoiceSession()) return;
          if (voiceTurnIdsRef.current.assistantMsgId) {
            finalizeAssistantTurn();
          }
          const merged = sanitizeVoiceTranscriptText(
            mergeVoiceTranscriptFragment(voiceTranscriptDraftRef.current.user, fragment),
          );
          if (!merged) return;
          voiceTranscriptDraftRef.current.user = merged;
          if (!voiceTurnIdsRef.current.userMsgId) {
            voiceTurnIdsRef.current.userMsgId = `voice_user_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          }
          const msgId = voiceTurnIdsRef.current.userMsgId;
          const timeStr = formatTimeVN(new Date());
          setChatMessages((prev) => {
            const exists = prev.some((m) => m.id === msgId);
            if (!exists) {
              return [...prev, { id: msgId, role: 'user', text: merged, timestamp: timeStr, source: 'voice' }];
            }
            return prev.map((m) => (m.id === msgId ? { ...m, text: merged, source: 'voice' } : m));
          });
        },
        onOutputTranscript: (fragment) => {
          if (!isCurrentVoiceSession()) return;
          setVoiceProgress('');
          voiceTurnIdsRef.current.userMsgId = null;
          voiceTranscriptDraftRef.current.user = '';

          const merged = sanitizeAssistantResponseText(
            mergeVoiceTranscriptFragment(voiceTranscriptDraftRef.current.assistant, fragment),
          );
          if (!merged) return;
          voiceTranscriptDraftRef.current.assistant = merged;
          if (!voiceTurnIdsRef.current.assistantMsgId) {
            voiceTurnIdsRef.current.assistantMsgId = `voice_ai_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          }
          const msgId = voiceTurnIdsRef.current.assistantMsgId;
          const citations = [...voiceTurnIdsRef.current.citations];
          setChatMessages((prev) => {
            const exists = prev.some((m) => m.id === msgId);
            if (!exists) {
              return [...prev, { id: msgId, role: 'assistant', text: merged, citations, source: 'voice' }];
            }
            return prev.map((m) =>
              m.id === msgId
                ? {
                    ...m,
                    text: merged,
                    citations: citations.length > 0 ? citations : m.citations,
                    source: 'voice',
                  }
                : m,
            );
          });
        },
        onCitations: (incomingCitations) => {
          if (!isCurrentVoiceSession() || incomingCitations.length === 0) return;
          const existingUrls = new Set(voiceTurnIdsRef.current.citations.map((c) => c.url));
          const mergedCitations = [
            ...voiceTurnIdsRef.current.citations,
            ...incomingCitations.filter((c) => !existingUrls.has(c.url)),
          ].slice(0, 6);
          voiceTurnIdsRef.current.citations = mergedCitations;

          const activeAssistantId = voiceTurnIdsRef.current.assistantMsgId;
          if (activeAssistantId) {
            setChatMessages((prev) =>
              prev.map((m) => (m.id === activeAssistantId ? { ...m, citations: mergedCitations } : m)),
            );
          }
        },
        onInterrupted: () => {
          if (!isCurrentVoiceSession()) return;
          setVoiceProgress('');
          finalizeAssistantTurn();
        },
        onTurnComplete: () => {
          if (!isCurrentVoiceSession()) return;
          setVoiceProgress('');
          finalizeAssistantTurn();
        },
        onInteractionStatus: (status) => {
          if (!isCurrentVoiceSession()) return;
          const normalized = status.trim().toLowerCase();
          if (!normalized || normalized === 'idle' || normalized === 'none' || normalized === 'done') {
            setVoiceProgress('');
            return;
          }
          if (normalized.includes('search') || normalized.includes('ground')) {
            setVoiceProgress('Trợ lý đang tra cứu thông tin y khoa...');
            return;
          }
          if (normalized.includes('think') || normalized.includes('reason') || normalized.includes('process')) {
            setVoiceProgress('Trợ lý đang phân tích câu hỏi...');
          }
        },
        onLookupProgress: (message) => {
          if (!isCurrentVoiceSession()) return;
          setVoiceProgress(message || '');
        },
        onLookupFamilyDetails: async (args) => {
          setVoiceProgress('Đang đối chiếu toàn bộ thông tin trong hồ sơ...');
          const lookupAbort = new AbortController();
          const lookupTimeoutId = window.setTimeout(() => {
            lookupAbort.abort(new Error('Quá thời gian đọc thêm tài liệu gốc.'));
          }, 22_000);
          try {
            const familyMembers = membersRef.current;
            const requestedMember = resolveLookupTargetMember(
              args.memberQuery,
              familyMembers,
              selectedMemberIdRef.current,
            );
            if (!requestedMember) {
              return executeFamilyHealthLookup({
                members: familyMembers,
                profiles: profilesRef.current,
                selectedMemberId: selectedMemberIdRef.current,
                memberQuery: args.memberQuery,
                topic: args.topic,
                mode: 'voice',
              });
            }

            let targetProfile = profilesRef.current[requestedMember.id];
            if (
              !targetProfile &&
              requestedMember.profileFileId &&
              !isLocalProfileFileId(requestedMember.profileFileId) &&
              authIdentityRef.current.driveAuthorized
            ) {
              try {
                const remote = await loadHealthProfile(requestedMember.profileFileId);
                targetProfile = parseHealthProfile(remote, requestedMember);
                profilesRef.current = { ...profilesRef.current, [requestedMember.id]: targetProfile };
                setProfiles((previous) => ({ ...previous, [requestedMember.id]: targetProfile! }));
              } catch (error) {
                return {
                  found: false,
                  memberName: requestedMember.name,
                  reason: error instanceof Error
                    ? `Không tải được hồ sơ thành viên từ Google Drive: ${error.message}`
                    : 'Không tải được hồ sơ thành viên từ Google Drive.',
                };
              }
            }

            if (
              !args.memberQuery?.trim() &&
              authIdentityRef.current.driveAuthorized &&
              isOnline &&
              !lookupAbort.signal.aborted
            ) {
              const unloadedMembers = familyMembers
                .filter(
                  (item) =>
                    item.id !== requestedMember.id &&
                    !profilesRef.current[item.id] &&
                    item.profileFileId &&
                    !isLocalProfileFileId(item.profileFileId),
                )
                .slice(0, 6);
              if (unloadedMembers.length > 0) {
                await Promise.all(
                  unloadedMembers.map(async (otherMember) => {
                    try {
                      const remote = await loadHealthProfile(otherMember.profileFileId!);
                      const parsed = parseHealthProfile(remote, otherMember);
                      profilesRef.current = { ...profilesRef.current, [otherMember.id]: parsed };
                      if (isCurrentVoiceSession()) {
                        setProfiles((previous) => ({ ...previous, [otherMember.id]: parsed }));
                      }
                    } catch {
                      // Non-blocking: cross-member fallback can still inspect loaded members
                    }
                  }),
                );
              }
            }

            let prepared: {
              entries: Array<{ member: FamilyMember; profile: HealthProfile }>;
              failures: Array<{ memberName: string; fileName: string; message: string }>;
            } = { entries: [], failures: [] };
            if (targetProfile) {
              try {
                prepared = await prepareHealthAssistantProfiles(
                  args.topic || '',
                  [{ member: requestedMember, profile: targetProfile }],
                  {
                    canReadDriveSources: authIdentityRef.current.driveAuthorized && isOnline,
                    autoReadMissingEvidence: true,
                    localSourceOwnerKey: offlineOwnerKey || 'apk-local-device',
                    signal: lookupAbort.signal,
                    onProgress: ({ memberName, fileName, current, total }) => {
                      if (!isCurrentVoiceSession()) return;
                      setVoiceProgress(
                        `Đang đọc tài liệu gốc ${current}/${total}: ${fileName} (${memberName})...`,
                      );
                    },
                  },
                );
              } catch (prepareError) {
                prepared = {
                  entries: [],
                  failures: [
                    {
                      memberName: requestedMember.name,
                      fileName: 'Tài liệu gốc',
                      message: prepareError instanceof Error
                        ? prepareError.message
                        : 'Không đọc được thêm tài liệu gốc trong thời gian chờ.',
                    },
                  ],
                };
              }
            }

            const preparedProfiles = { ...profilesRef.current };
            const indexedProfilesByMemberId: Record<string, HealthProfile> = {};
            for (const entry of prepared.entries) {
              preparedProfiles[entry.member.id] = entry.profile;
              indexedProfilesByMemberId[entry.member.id] = entry.profile;
            }
            if (
              isCurrentVoiceSession() &&
              Object.keys(indexedProfilesByMemberId).length > 0
            ) {
              const nextProfiles = { ...profilesRef.current };
              for (const [memberId, updatedProfile] of Object.entries(indexedProfilesByMemberId)) {
                const latest = nextProfiles[memberId];
                nextProfiles[memberId] = latest
                  ? { ...latest, sources: updatedProfile.sources }
                  : updatedProfile;
              }
              profilesRef.current = nextProfiles;
              setProfiles((previous) => {
                const merged = { ...previous };
                for (const [memberId, updatedProfile] of Object.entries(indexedProfilesByMemberId)) {
                  const existing = merged[memberId];
                  merged[memberId] = existing
                    ? { ...existing, sources: updatedProfile.sources }
                    : updatedProfile;
                }
                return merged;
              });
            }
            const lookup = await executeFamilyHealthLookup({
              members: familyMembers,
              profiles: preparedProfiles,
              selectedMemberId: selectedMemberIdRef.current,
              memberQuery: args.memberQuery,
              topic: args.topic,
              mode: 'voice',
            });
            return {
              ...lookup,
              documentReadNotices: prepared.failures.map(
                (failure) => `${failure.fileName}: ${failure.message}`,
              ),
            };
          } finally {
            window.clearTimeout(lookupTimeoutId);
            if (isCurrentVoiceSession()) setVoiceProgress('');
          }
        },
        onError: (friendlyMessage) => {
          if (!isCurrentVoiceSession()) return;
          const cleaned = cleanErrorMessage(friendlyMessage);
          setVoiceNotice(cleaned);
          digitizationLogger.log(
            isUpstreamQuotaOrTransientNotice(cleaned) ? 'info' : 'warn',
            'gemini_live_client_notice',
            cleaned,
          );
        },
        onClosed: () => {
          finalizeAssistantTurn();
          setVoiceProgress('');
          voiceControllerRef.current = null;
          setVoiceState('idle');
          setIsVoiceMuted(false);
          setIsPttPressed(false);
          setVoiceAudioLevel(0);
        },
      });

      if (!isCurrentVoiceSession()) {
        controller.close();
        return;
      }
      voiceControllerRef.current = controller;
    } catch (error) {
      setVoiceProgress('');
      voiceControllerRef.current = null;
      setVoiceState('idle');
      setIsVoiceMuted(false);
      setIsPttPressed(false);
      setVoiceAudioLevel(0);
      const rawMsg = error instanceof Error ? error.message : 'Không thể bắt đầu cuộc gọi thoại 2 chiều.';
      const cleaned = cleanErrorMessage(rawMsg);
      setVoiceNotice(cleaned);
      digitizationLogger.log(
        isUpstreamQuotaOrTransientNotice(cleaned) ? 'info' : 'warn',
        'gemini_live_client_notice',
        cleaned,
      );
    }
  }

  function handleToggleVoiceMicMode() {
    const nextMode: VoiceMicMode = voiceMicMode === 'hands_free' ? 'push_to_talk' : 'hands_free';
    setVoiceMicMode(nextMode);
    setIsPttPressed(false);
    try {
      localStorage.setItem('health_assistant_voice_mic_mode', nextMode);
    } catch {}
    voiceControllerRef.current?.setMicMode(nextMode);
  }

  function handleToggleVoiceMute() {
    const nextMuted = !isVoiceMuted;
    setIsVoiceMuted(nextMuted);
    voiceControllerRef.current?.setMuted(nextMuted);
  }

  function handlePttStart() {
    if (voiceMicMode !== 'push_to_talk' || isVoiceMuted) return;
    setIsPttPressed(true);
    voiceControllerRef.current?.setPushToTalkActive(true);
  }

  function handlePttEnd() {
    if (!isPttPressed) return;
    setIsPttPressed(false);
    voiceControllerRef.current?.setPushToTalkActive(false);
  }
  async function handleAiSummary(
    model: string = getPreferredAnalysisModel(),
    summaryModel: string = getPreferredSummaryModel(),
  ) {
    if (!selectedMember || !selectedProfile) return;
    if (isSyncingRef.current || isLoadingRef.current) {
      showToast('Đang đồng bộ dữ liệu với Drive, vui lòng chờ giây lát rồi thử lại.', 'info');
      return;
    }
    isSummarizingRef.current = true;
    setIsSummarizing(true);
    setAnalysisError('');
    const analysisTimer = digitizationLogger.startTimer();
    let currentStep: 'load-latest-profile' | 'summarize' | 'analyze-comprehensive' | 'save' =
      'load-latest-profile';
    digitizationLogger.log('info', 'analysis', `Bắt đầu phân tích chuyên sâu (${model})`, {
      memberId: selectedMember.id,
      model,
      summaryModel,
    });
    
    try {
      let analysisProfile = profilesRef.current[selectedMember.id] || selectedProfile;
      if (!isLocalProfileFileId(selectedMember.profileFileId)) {
        if (!driveAuthorized) {
          throw new Error('Không thể kiểm tra hồ sơ JSON mới nhất trên Drive. Kết nối lại Google Drive rồi thử phân tích.');
        }
        currentStep = 'load-latest-profile';
        const latestJsonProfile = parseHealthProfile(
          await loadHealthProfile(selectedMember.profileFileId),
          selectedMember,
        );
        analysisProfile = mergeHealthProfiles(latestJsonProfile, analysisProfile);
        profilesRef.current = { ...profilesRef.current, [selectedMember.id]: analysisProfile };
        setProfiles((previous) => ({ ...previous, [selectedMember.id]: analysisProfile }));
      }
      const summaryModelLabel = formatAnalysisModelShortLabel(summaryModel);
      const analysisModelLabel = formatAnalysisModelShortLabel(model);
      const summaryIsCurrent = isNarrativeSummaryCurrent(analysisProfile);
      const narrativeUpdatedAt = analysisProfile.summary?.narrativeUpdatedAt;
      const dataUpdatedAt = getProfileDataUpdatedAt(analysisProfile);
      digitizationLogger.log(
        'info',
        'summary_freshness_check',
        summaryIsCurrent
          ? 'Bản tóm tắt hiện tại đã khớp dữ liệu hồ sơ mới nhất; bỏ qua bước tóm tắt.'
          : 'Bản tóm tắt chưa khớp dữ liệu mới; chạy tóm tắt trước khi phân tích 4 lớp.',
        {
          memberId: selectedMember.id,
          isCurrent: summaryIsCurrent,
          narrativeUpdatedAt: narrativeUpdatedAt || null,
          dataUpdatedAt: dataUpdatedAt || null,
          summaryModel,
          analysisModel: model,
        },
      );
      if (!summaryIsCurrent) {
        currentStep = 'summarize';
        showToast(
          `Đang tóm tắt hồ sơ bằng Gemini ${summaryModelLabel} trước khi phân tích...`,
          'info',
        );
        const savedSummary = await summarizeAndSaveLatestProfile(selectedMember, analysisProfile, summaryModel);
        if (!savedSummary) {
          throw new Error('Không xác nhận được bản tóm tắt mới nhất; chưa thể chạy phân tích 4 lớp.');
        }
        analysisProfile = savedSummary;
      }
      
      // Step 2: Comprehensive 4-Layer Analysis
      currentStep = 'analyze-comprehensive';
      showToast(`Đang phân tích 4 lớp y khoa chuyên sâu bằng Gemini ${analysisModelLabel}...`, 'info');
      const deepRes = await analyzeComprehensiveHealth(selectedMember, analysisProfile, model, {
        onProgress: (message) => {
          if (/chuyển sang|lượt|quá tải/i.test(message)) {
            showToast(message, 'info');
          }
        },
      });
      
      currentStep = 'save';
      const analysisNow = new Date().toISOString();
      const resolvedModel = deepRes.result.modelUsed || deepRes.modelUsed || model;
      const updated: HealthProfile = {
        ...analysisProfile,
        aiDeepAnalysis: {
          ...deepRes.result,
          modelUsed: resolvedModel,
        },
        aiAnalysis: {
          ...deepRes.aiAnalysis,
          analyzedAt: deepRes.result.analyzedAt || analysisNow,
          modelUsed: deepRes.aiAnalysis.modelUsed || resolvedModel,
        },
        aiAnalysisInvalidatedAt: undefined,
        updatedAt: analysisNow,
      };
      
      const saved = await saveHealthProfile(selectedMember.profileFileId, updated);
      profilesRef.current = { ...profilesRef.current, [selectedMember.id]: saved };
      setProfiles((prev) => ({ ...prev, [selectedMember.id]: saved }));
      digitizationLogger.log(
        'info',
        'analysis',
        'Hoàn tất phân tích chuyên sâu',
        {
          memberId: selectedMember.id,
          model: deepRes.modelUsed || model,
          summaryModel,
          summarySkipped: summaryIsCurrent,
        },
        analysisTimer(),
      );
      showToast(`Đã hoàn tất phân tích 4 lớp y khoa chuyên sâu bằng Gemini ${analysisModelLabel}!`, 'success');
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : 'Không thể tạo tổng kết bệnh án.';
      const friendlyMsg = cleanErrorMessage(rawMsg);
      setAnalysisError(friendlyMsg);
      digitizationLogger.log(
        'error',
        'analysis',
        `Lỗi phân tích chuyên sâu (${currentStep}): ${rawMsg}`,
        {
          memberId: selectedMember.id,
          model,
          summaryModel,
          step: currentStep,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          errorMessage: rawMsg,
          cleanMessage: friendlyMsg,
        },
        analysisTimer(),
      );
      showToast(friendlyMsg, 'error');
    } finally {
      isSummarizingRef.current = false;
      setIsSummarizing(false);
    }
  }
  async function handleSwitchToHeliumAndRetry() {
    setPreferredAnalysisModel('gemini-helium');
    const folderId =
      driveAuthorized && workspace && workspace.rootFolderId !== 'local_offline_workspace'
        ? workspace.rootFolderId
        : 'local_offline_workspace';
    void saveSharedAiResources(
      folderId,
      getSharedGeminiKeys(),
      'gemini-helium',
      getPreferredSummaryModel(),
    ).catch((err) => {
      console.warn('[AI resources] Không thể lưu lựa chọn Gemini Helium lên Tài nguyên AI:', err);
    });
    await handleAiSummary('gemini-helium');
  }
  async function handleRefineAndOrganize() {
    if (!selectedMember || !selectedProfile) return;
    if (isSyncingRef.current || isLoadingRef.current) {
      showToast('Đang đồng bộ dữ liệu với Drive, vui lòng chờ giây lát rồi thử lại.', 'info');
      return;
    }
    if (!selectedProfile.timeline || selectedProfile.timeline.length === 0) {
      showToast('Chưa có dữ liệu y tế nào để hiệu chỉnh. Hãy tải tệp hoặc chụp tài liệu khám bệnh trước.', 'info');
      return;
    }
    isRefiningRef.current = true;
    setIsRefining(true);
    try {
      const { organizedTimeline } = await refineAndOrganizeMemberData(
        selectedMember,
        selectedProfile.timeline
      );
      const currentEvents = new Map(selectedProfile.timeline.map((event) => [event.id, event]));
      const proposedIds = organizedTimeline.map((event) => event.id);
      if (
        organizedTimeline.length !== currentEvents.size ||
        new Set(proposedIds).size !== currentEvents.size ||
        proposedIds.some((id) => !currentEvents.has(id))
      ) {
        throw new Error('AI trả về danh sách sự kiện không khớp hồ sơ gốc. Không có dữ liệu nào được thay đổi.');
      }
      const preservedTimeline = organizedTimeline.map((organizedEvent) =>
        preserveOrganizedEventClinicalData(
          currentEvents.get(organizedEvent.id)!,
          organizedEvent,
        ),
      );
      const refineNow = new Date().toISOString();
      const { profile: updatedProfile, mergedCount } = consolidateProfileWithTombstones(
        { ...selectedProfile, timeline: preservedTimeline },
        refineNow,
      );
      const saved = await saveHealthProfile(selectedMember.profileFileId, updatedProfile);
      profilesRef.current = { ...profilesRef.current, [selectedMember.id]: saved };
      setProfiles((prev) => ({ ...prev, [selectedMember.id]: saved }));
      void triggerAutoCalendarSync(members, profilesRef.current);
      showToast(
        mergedCount > 0
          ? `Đã chuẩn hóa danh pháp & gộp ${mergedCount} hồ sơ trùng/cùng đợt khám thành công!`
          : 'Đã chuẩn hóa danh pháp y khoa thành công! Bạn có thể bấm "Phân tích chuyên sâu" khi cần.',
        'success',
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Lỗi khi hiệu chỉnh dữ liệu.', 'error');
    } finally {
      isRefiningRef.current = false;
      setIsRefining(false);
    }
  }

  async function handleSaveCycles(
    memberId: string,
    nextCycles: MenstrualCycleEntry[],
    nextSettings?: MenstrualCycleSettings,
  ) {
    const member = members.find((m) => m.id === memberId);
    const profile = profilesRef.current[memberId] || profiles[memberId];
    if (!member || !profile) return;

    const now = new Date().toISOString();
    const sortedNextCycles = sortCyclesDesc(nextCycles);
    const prevCycles = profile.cycles || [];
    const nextCycleIds = new Set(sortedNextCycles.map((c) => c.id));
    const removedTombstones = prevCycles
      .filter((c) => c?.id && !nextCycleIds.has(c.id))
      .map((c) => ({ id: c.id, deletedAt: now }));
    const nextDeletedCycles = upsertDeletionTombstones(profile.deletedCycles, removedTombstones);

    const effectiveSettings = nextSettings ?? profile.cycleSettings;
    const cycleSummary =
      sortedNextCycles.length > 0
        ? buildCycleSummaryForAi(sortedNextCycles, effectiveSettings)
        : undefined;

    const { menstrualCycleSummary: _discardedCycleSummary, ...restSummary } = profile.summary;
    const nextSummary: HealthSummary = {
      ...restSummary,
      ...(cycleSummary ? { menstrualCycleSummary: cycleSummary } : {}),
    };

    const { deletedCycles: _oldDeletedCycles, ...profileWithoutDeletedCycles } = profile;
    const updatedProfile: HealthProfile = {
      ...profileWithoutDeletedCycles,
      cycles: sortedNextCycles,
      ...(nextDeletedCycles.length > 0 ? { deletedCycles: nextDeletedCycles } : {}),
      ...(nextSettings ? { cycleSettings: nextSettings, cycleSettingsUpdatedAt: now } : {}),
      summary: nextSummary,
      updatedAt: now,
    };

    // Apply optimistic update immediately so UI has zero network lag
    const nextSeq = (cycleSaveSeqRef.current[memberId] || 0) + 1;
    cycleSaveSeqRef.current[memberId] = nextSeq;
    const optimisticProfiles = { ...profilesRef.current, [member.id]: updatedProfile };
    profilesRef.current = optimisticProfiles;
    setProfiles(optimisticProfiles);

    if (Capacitor.isNativePlatform()) {
      void scheduleMenstrualNotification({
        memberId: member.id,
        memberName: member.name,
        predictedDate: cycleSummary?.nextPredictedPeriod,
        remindBeforeDays: effectiveSettings?.remindBeforeDays ?? 2,
        enabled: effectiveSettings?.reminderEnabled ?? true,
      });
    }

    const wasDeletion = removedTombstones.length > 0 && sortedNextCycles.length < prevCycles.length;
    const isSettingsOnly = Boolean(nextSettings) && removedTombstones.length === 0 && sortedNextCycles.length === prevCycles.length;
    if (wasDeletion) {
      showToast('Đã xóa kỳ kinh.', 'success');
    } else if (isSettingsOnly) {
      showToast('Đã lưu cấu hình chu kỳ.', 'success');
    } else {
      showToast('Đã cập nhật chu kỳ.', 'success');
    }

    // Serialize remote Drive persistence per member in the background
    const previousSave = cycleSaveQueueRef.current[memberId] || Promise.resolve();
    const persistTask = previousSave
      .catch(() => undefined)
      .then(async () => {
        try {
          const saved = await saveHealthProfile(member.profileFileId, updatedProfile);
          if (cycleSaveSeqRef.current[memberId] === nextSeq) {
            const latestProfiles = { ...profilesRef.current, [member.id]: saved };
            profilesRef.current = latestProfiles;
            setProfiles(latestProfiles);
          }

          if (driveAuthorized && navigator.onLine) {
            if (cycleCalendarSyncTimerRef.current !== null) {
              window.clearTimeout(cycleCalendarSyncTimerRef.current);
            }
            cycleCalendarSyncTimerRef.current = window.setTimeout(() => {
              cycleCalendarSyncTimerRef.current = null;
              void triggerAutoCalendarSync(members, profilesRef.current);
            }, 900);
          }
        } catch (error) {
          console.error('[MenstrualCycle] Lỗi lưu chu kỳ:', error);
          if (cycleSaveSeqRef.current[memberId] === nextSeq) {
            const rollbackProfiles = { ...profilesRef.current, [member.id]: profile };
            profilesRef.current = rollbackProfiles;
            setProfiles(rollbackProfiles);
          }
          showToast(error instanceof Error ? error.message : 'Lỗi đồng bộ chu kỳ lên Drive.', 'error');
        }
      });
    cycleSaveQueueRef.current[memberId] = persistTask;
    await persistTask;
  }

  async function persistMedicationProfileUpdate(
    memberId: string,
    buildNextProfile: (currentProfile: HealthProfile, nowIso: string) => HealthProfile,
  ) {
    const member = members.find((m) => m.id === memberId);
    const profile = profilesRef.current[memberId] || profiles[memberId];
    if (!member || !profile) return;

    const now = new Date().toISOString();
    const updatedProfile = buildNextProfile(profile, now);

    const nextSeq = (medicationSaveSeqRef.current[memberId] || 0) + 1;
    medicationSaveSeqRef.current[memberId] = nextSeq;
    const optimisticProfiles = { ...profilesRef.current, [memberId]: updatedProfile };
    profilesRef.current = optimisticProfiles;
    setProfiles(optimisticProfiles);

    const previousSave = medicationSaveQueueRef.current[memberId] || Promise.resolve();
    const persistTask = previousSave
      .catch(() => undefined)
      .then(async () => {
        try {
          const saved = await saveHealthProfile(member.profileFileId, updatedProfile);
          if (medicationSaveSeqRef.current[memberId] === nextSeq) {
            const latestProfiles = { ...profilesRef.current, [memberId]: saved };
            profilesRef.current = latestProfiles;
            setProfiles(latestProfiles);
          }
        } catch (error) {
          console.error('[MedicationReminder] Lỗi lưu lịch uống thuốc:', error);
          if (medicationSaveSeqRef.current[memberId] === nextSeq) {
            const rollbackProfiles = { ...profilesRef.current, [memberId]: profile };
            profilesRef.current = rollbackProfiles;
            setProfiles(rollbackProfiles);
          }
        }
      });
    medicationSaveQueueRef.current[memberId] = persistTask;
    await persistTask;
  }

  async function handleSaveMedicationSettings(
    memberId: string,
    nextSettings: MedicationScheduleSettings,
  ) {
    await persistMedicationProfileUpdate(memberId, (currentProfile, nowIso) => ({
      ...currentProfile,
      medicationSettings: {
        ...nextSettings,
        updatedAt: nowIso,
      },
      updatedAt: nowIso,
    }));
  }

  async function handleSaveMedicationOverride(
    memberId: string,
    medicationKey: string,
    nextOverride: MedicationOverride,
    syncPrescriptionStartDate?: { eventId: string; startDate: string },
  ) {
    await persistMedicationProfileUpdate(memberId, (currentProfile, nowIso) => ({
      ...currentProfile,
      medicationOverrides: applyMedicationOverrideUpdate({
        currentOverrides: currentProfile.medicationOverrides,
        timeline: currentProfile.timeline,
        medicationKey,
        nextOverride,
        syncPrescriptionStartDate,
        nowIso,
      }),
      updatedAt: nowIso,
    }));
  }

  const handleRootTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1) {
      swipeTouchStartRef.current = null;
      return;
    }
    const touch = event.touches[0];
    swipeTouchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      ignoreTabSwipe: shouldIgnoreHorizontalSwipeStart(event.target, mainContentRef.current),
    };
  };

  const handleRootTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeTouchStartRef.current;
    swipeTouchStartRef.current = null;
    if (!start || event.changedTouches.length !== 1) return;

    const touch = event.changedTouches[0];
    const hasBlockingOverlay = hasActiveBackHandlers(BackPriority.SHEET);
    const outcome = evaluateHorizontalGesture({
      startX: start.x,
      startY: start.y,
      endX: touch.clientX,
      endY: touch.clientY,
      durationMs: Date.now() - start.time,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 0,
      allowTabSwipe: Boolean(workspace) && !hasBlockingOverlay,
      ignoredByTarget: start.ignoreTabSwipe,
    });

    if (outcome === 'edge_back') {
      handleBackNavigation();
      return;
    }

    if (outcome === 'swipe_next_tab' || outcome === 'swipe_prev_tab') {
      const currentIdx = DASHBOARD_TAB_ORDER.indexOf(activeTabRef.current);
      if (currentIdx === -1) return;
      const nextIdx = outcome === 'swipe_next_tab' ? currentIdx + 1 : currentIdx - 1;
      if (nextIdx >= 0 && nextIdx < DASHBOARD_TAB_ORDER.length) {
        setActiveTab(DASHBOARD_TAB_ORDER[nextIdx], {
          direction: outcome === 'swipe_next_tab' ? 'left' : 'right',
        });
      }
    }
  };

  return (
    <div
      onTouchStart={handleRootTouchStart}
      onTouchEnd={handleRootTouchEnd}
      onTouchCancel={() => {
        swipeTouchStartRef.current = null;
      }}
      className="h-full min-h-0 overflow-hidden bg-slate-50 text-slate-900 flex flex-col font-sans selection:bg-emerald-100 selection:text-emerald-900"
    >
      {/* 1. TOP BAR CONTRACT: One row, clean zones, thumb-friendly safe area */}
      <header className="sticky top-0 z-30 shrink-0 bg-white/95 backdrop-blur-md border-b border-slate-200/80 safe-area-header shadow-xs">
        <div className="max-w-6xl mx-auto px-3 sm:px-4 py-2 flex items-center justify-between gap-2">
          {/* Zone 1: Brand Wordmark & Logo */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <AppLogo size="sm" />
            <div className="min-w-0">
              <span className="text-sm sm:text-base font-extrabold tracking-tight text-slate-900 truncate block">
                Sức Khỏe Gia Đình
              </span>
              <div className="flex items-center gap-1.5 text-[10px]">
                {syncStatus === 'syncing' ? (
                  <>
                    <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping shrink-0" />
                    <span className="truncate font-bold text-amber-700 animate-pulse">Đang đồng bộ</span>
                  </>
                ) : syncStatus === 'busy' ? (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-sky-500 shrink-0" />
                    <span className="truncate font-semibold text-sky-700">Đang xử lý</span>
                  </>
                ) : syncStatus === 'pending' ? (
                  <button
                    type="button"
                    onClick={() => {
                      const pendingMembers = getPendingWorkspaceProfileMembers(
                        workspace?.family.members || [],
                        profiles,
                      );
                      if (lastProfileSyncErrorRef.current) {
                        showToast(lastProfileSyncErrorRef.current, 'error');
                      } else if (pendingMembers.length > 0) {
                        showToast(
                          `Đang chờ đồng bộ hồ sơ: ${pendingMembers.map((m) => m.name).join(', ')}. Đang thử đồng bộ lại...`,
                          'info',
                        );
                      }
                      void handleManualSync({ interactive: true });
                    }}
                    className="flex items-center gap-1.5 min-w-0 text-left hover:opacity-80 active:scale-[0.98] transition-all"
                    title="Chạm để đồng bộ lại và xem chi tiết"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                    <span className="truncate font-semibold text-amber-700">
                      Chờ đồng bộ{pendingLocalUploadCount ? ` (${pendingLocalUploadCount})` : ''}
                    </span>
                  </button>
                ) : syncStatus === 'online' ? (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                    <span className="truncate font-semibold text-emerald-700">Online</span>
                  </>
                ) : syncStatus === 'unlinked' ? (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0" />
                    <span className="truncate font-medium text-slate-500">Chưa liên kết Drive</span>
                  </>
                ) : syncStatus === 'workspace_unavailable' ? (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                    <span className="truncate font-semibold text-amber-700">Kho cũ · chỉ xem</span>
                  </>
                ) : syncStatus === 'drive_expired' ? (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0 animate-pulse" />
                    <span className="truncate font-semibold text-amber-700">Cần cấp lại quyền Drive</span>
                  </>
                ) : (
                  <>
                    <span className="w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0" />
                    <span className="truncate font-medium text-slate-500">
                      Offline
                      {(pendingLocalUploadCount > 0 || hasPendingProfileSync)
                        ? ' · chờ đồng bộ'
                        : ''}
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
          {/* Zone 2: Member & Menu Actions */}
          <div className="flex items-center gap-1.5 shrink-0">
            {realMembers.length > 0 && (
              <div className="relative" ref={memberMenuRef}>
                <button
                  type="button"
                  onClick={() => {
                    setShowMemberDropdown(!showMemberDropdown);
                    setShowSettingsDropdown(false);
                  }}
                  className="flex items-center gap-1 p-1.5 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 active:scale-95 transition-all"
                  title={selectedMember?.name || 'Chọn thành viên'}
                >
                  <span className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center text-xs font-bold shrink-0">
                    {selectedMember?.name.charAt(0) || 'U'}
                  </span>
                  <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                </button>
                {showMemberDropdown && (
                  <div className="absolute right-0 mt-2 w-max min-w-[200px] max-w-[min(19rem,calc(100vw-4rem))] bg-white border border-slate-200 rounded-2xl shadow-xl p-2 z-50 animate-in fade-in zoom-in-95 duration-150">
                    <div className="px-2.5 py-1 text-[10px] font-black text-slate-400 uppercase tracking-wider">
                      Hồ sơ thành viên
                    </div>
                    <div className="max-h-72 overflow-y-auto space-y-0.5">
                      {visibleMembers.map((m) => {
                        const isCurrent = m.id === selectedMember?.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setSelectedMemberId(m.id);
                              setShowMemberDropdown(false);
                            }}
                            className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-semibold transition-colors text-left ${
                              isCurrent
                                ? 'bg-emerald-50 text-emerald-800 font-bold'
                                : 'hover:bg-slate-50 text-slate-700'
                            }`}
                          >
                            <span className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-[11px] shrink-0">
                              {m.name.charAt(0)}
                            </span>
                            <span className="leading-snug break-words">{m.name}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-1 pt-1 border-t border-slate-100">
                      <button
                        type="button"
                        onClick={() => {
                          setShowMemberDropdown(false);
                          setActiveTab('family');
                        }}
                        className="w-full flex items-center gap-2 p-2 rounded-xl text-xs text-emerald-700 hover:bg-emerald-50 font-bold"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Thêm người thân...</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            {/* Menu / Settings Dropdown Trigger */}
            <div className="relative" ref={settingsMenuRef}>
              <button
                type="button"
                onClick={() => {
                  setShowSettingsDropdown(!showSettingsDropdown);
                  setShowMemberDropdown(false);
                }}
                className="p-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 active:scale-95 transition-all flex items-center justify-center"
                title="Cài đặt & Tiện ích"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
              {showSettingsDropdown && (
                <div className="absolute right-0 mt-2 w-64 bg-white border border-slate-200 rounded-2xl shadow-xl p-2.5 z-50 animate-in fade-in zoom-in-95 duration-150 space-y-1">
                  {userEmail && (
                    <div className="p-2 bg-slate-50 rounded-xl border border-slate-100 mb-1">
                      <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Tài khoản</div>
                      <div className="text-xs font-bold text-slate-800 truncate">{userEmail}</div>
                    </div>
                  )}
                  {/* 1. Đồng bộ dữ liệu */}
                  <button
                    type="button"
                    disabled={isSyncing || isLoading || isSummarizing || isRefining}
                    onClick={() => {
                      setShowSettingsDropdown(false);
                      if (!userEmail || needsDriveAuthorization) {
                        onConnectDrive();
                      } else if (hasRemoteWorkspace) {
                        void handleManualSync({ interactive: true });
                      } else {
                        void handleCreateWorkspace();
                      }
                    }}
                    className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-emerald-50 text-slate-700 hover:text-emerald-900 transition-colors text-left text-xs font-semibold disabled:opacity-50 disabled:pointer-events-none"
                  >
                    <FolderSync className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="font-bold text-slate-800">{driveActionLabel}</div>
                    </div>
                  </button>
                  {/* 2. Xóa dữ liệu */}
                  <button
                    type="button"
                    onClick={() => {
                      setShowSettingsDropdown(false);
                      void handleFactoryReset().catch((error: unknown) => {
                        showToast(error instanceof Error ? error.message : 'Không thể xóa dữ liệu.', 'error');
                      });
                    }}
                    className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-rose-50 text-slate-700 hover:text-rose-900 transition-colors text-left text-xs font-semibold"
                  >
                    <Trash2 className="w-4 h-4 text-rose-600 shrink-0" />
                    <div className="flex-1 min-w-0">
                      <div className="font-bold">Xóa dữ liệu</div>
                      
                    </div>
                  </button>
                  {/* Toggle: Tự động phân tích 4 lớp sau OCR */}
                  <div className="p-2 rounded-xl hover:bg-slate-50 flex items-center justify-between text-xs text-slate-700">
                    <div className="flex-1 min-w-0 pr-2">
                      <div className="font-bold text-slate-800">Tự động phân tích AI</div>
                      
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoDeepAnalysis}
                      onClick={() => {
                        const next = !autoDeepAnalysis;
                        autoDeepAnalysisRef.current = next;
                        setAutoDeepAnalysis(next);
                        try {
                          localStorage.setItem('family_health_auto_deep_analysis', JSON.stringify(next));
                        } catch (e) {}
                        showToast(next ? 'Đã bật tự động phân tích AI.' : 'Đã tắt tự động phân tích AI.', 'info');
                      }}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden ${autoDeepAnalysis ? 'bg-emerald-600' : 'bg-slate-300'}`}
                    >
                      <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-xs ring-0 transition duration-200 ease-in-out ${autoDeepAnalysis ? 'translate-x-4' : 'translate-x-0'}`} />
                    </button>
                  </div>
                  {/* 3. Đăng nhập / Đăng xuất & Kết nối lại Drive */}
                  <div className="pt-0.5 pb-0.5 space-y-1">
                    {userEmail ? (
                      <button
                        type="button"
                        onClick={() => {
                          setShowSettingsDropdown(false);
                          onLogout();
                        }}
                        className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-rose-50 text-rose-600 transition-colors text-left text-xs font-bold"
                      >
                        <LogOut className="w-4 h-4 shrink-0 text-rose-500" />
                        <span>Đăng xuất</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setShowSettingsDropdown(false);
                          onConnectDrive();
                        }}
                        className="w-full flex items-center gap-2.5 p-2 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 transition-colors text-left text-xs font-bold"
                      >
                        <LogIn className="w-4 h-4 shrink-0" />
                        <span>Đăng nhập Google</span>
                      </button>
                    )}
                  </div>
                  {/* 4. Xuất log file */}
                  <button
                    type="button"
                    onClick={async () => {
                      setShowSettingsDropdown(false);
                      try {
                        let serverLogs: DigitizationLogEntry[] | undefined;
                        let serverTraces: any[] | undefined;
                        let serverLogsFetchError: string | undefined;
                        let serverLogsSkippedReason: string | undefined;
                        let backendLogsUrl = '';
                        const isNativeOrPackagedApp =
                          Capacitor.isNativePlatform() ||
                          import.meta.env.VITE_APP_MODE === 'apk' ||
                          import.meta.env.VITE_APP_MODE === 'play';
                        const shouldFetchServerLogs = !isNativeOrPackagedApp;
                        if (shouldFetchServerLogs) {
                          try {
                            backendLogsUrl = buildApiUrl('/api/gemini/digitization-logs');
                            const controller = new AbortController();
                            const timer = window.setTimeout(() => controller.abort(), 4_000);
                            try {
                              const res = await fetch(backendLogsUrl, { signal: controller.signal });
                              if (res.ok) {
                                const payload = await res.json();
                                if (Array.isArray(payload?.logs)) {
                                  serverLogs = payload.logs as DigitizationLogEntry[];
                                }
                                if (Array.isArray(payload?.traces)) {
                                  serverTraces = payload.traces;
                                }
                              } else {
                                serverLogsFetchError = `HTTP ${res.status}`;
                              }
                            } finally {
                              window.clearTimeout(timer);
                            }
                          } catch (fetchErr) {
                            serverLogsFetchError = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
                          }
                        } else {
                          serverLogsSkippedReason = 'direct_apk_runtime';
                        }

                        const success = await digitizationLogger.exportLogsAsFile(serverLogs, {
                          userEmail,
                          memberCount: members.length,
                          workspaceRoot: workspace?.rootFolderId,
                          configuredGeminiKeyCount: getSharedGeminiKeys().length,
                          aiResourcesConfig: {
                            summaryModel: getPreferredSummaryModel(),
                            analysisModel: getPreferredAnalysisModel(),
                          },
                          backendLogsUrl: backendLogsUrl || undefined,
                          serverLogsCount: serverLogs?.length ?? 0,
                          serverTracesCount: serverTraces?.length ?? 0,
                          serverLogsSkippedReason,
                          serverLogsFetchError,
                        }, serverTraces);
                        if (success) {
                          showToast('Đã xuất file log trên thiết bị thành công.', 'success');
                        } else {
                          showToast('Không thể tạo file log.', 'error');
                        }
                      } catch (err) {
                        showToast(
                          err instanceof Error
                            ? `Không thể xuất log: ${err.message}`
                            : 'Không thể xuất log từ thiết bị.',
                          'error',
                        );
                      }
                    }}
                    className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-slate-50 text-slate-700 transition-colors text-left text-xs font-semibold"
                  >
                    <Download className="w-4 h-4 text-teal-600 shrink-0" />
                    <span>Xuất log file</span>
                  </button>
                  {/* 5. Tài nguyên AI (chỉ hiển thị cho Admin / chủ sở hữu workspace) */}
                  {canManageAiResources && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowSettingsDropdown(false);
                        setShowAiResourcesModal(true);
                      }}
                      className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-slate-50 text-slate-700 transition-colors text-left text-xs font-semibold"
                    >
                      <KeyRound className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>Tài nguyên AI</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowSettingsDropdown(false);
                      setShowFontSizeModal(true);
                    }}
                    className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-slate-50 text-slate-700 transition-colors text-left text-xs font-semibold"
                  >
                    <Type className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span className="flex-1">Cỡ chữ</span>
                    <span className="text-[10px] text-slate-400 tabular-nums">
                      {fontSizeScale === 100 ? 'Mặc định' : `${fontSizeScale > 100 ? '+' : ''}${fontSizeScale - 100}%`}
                    </span>
                  </button>
                  {/* 6. Phiên bản */}
                  <button
                    type="button"
                    disabled={isCheckingUpdate}
                    onClick={() => {
                      setShowSettingsDropdown(false);
                      void checkAppUpdate(true);
                    }}
                    className="w-full flex items-center justify-between p-2 rounded-xl hover:bg-slate-50 text-slate-700 transition-colors text-left text-xs font-semibold border-t border-slate-100 mt-1 pt-2"
                  >
                    <div className="flex items-center gap-2.5">
                      <RefreshCw className={`w-4 h-4 text-slate-500 shrink-0 ${isCheckingUpdate ? 'animate-spin text-emerald-600' : ''}`} />
                      <span>Phiên bản</span>
                    </div>
                    <span className="text-[10px] text-slate-400 font-mono">v{appVersion}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>
      {/* Main Content Area */}
      <main
        ref={mainContentRef}
        className={activeTab === 'assistant'
          ? 'flex-1 min-h-0 w-full mx-auto px-0 pt-0 pb-0 sm:px-6 sm:pt-3 sm:pb-3 sm:max-w-4xl lg:max-w-5xl overflow-hidden flex flex-col'
          : 'main-scroll-container flex-1 min-h-0 w-full overflow-y-auto overflow-x-hidden overscroll-y-contain'}
      >
        <div
          className={activeTab === 'assistant'
            ? 'flex-1 min-h-0 flex flex-col'
            : 'max-w-6xl w-full mx-auto px-4 pt-4 sm:pt-6 pb-8 sm:pb-10'}
        >
        {hasRemoteWorkspace && userEmail && needsDriveAuthorization && isOnline && (
          <section
            role="status"
            className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-amber-950"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-start gap-2.5 sm:flex-1">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs sm:text-sm font-extrabold text-amber-950">
                    Phiên Google Drive đã hết hạn
                  </p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-amber-900">
                    Dữ liệu đã lưu vẫn xem được; hãy cấp lại quyền Drive để tiếp tục đồng bộ và tải tài liệu mới.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onConnectDrive}
                className="inline-flex min-h-10 w-full shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-bold text-white transition-colors hover:bg-amber-700 active:scale-[0.98] sm:min-h-9 sm:w-auto sm:py-1.5"
              >
                <LogIn className="h-3.5 w-3.5 shrink-0" />
                <span>Cấp lại quyền Drive</span>
              </button>
            </div>
          </section>
        )}
        {isCurrentWorkspaceUnavailable && (
          <section
            role="status"
            className="mb-4 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-amber-950"
          >
            <p className="text-sm font-extrabold">Kho dữ liệu cũ không còn liên kết</p>
            <p className="mt-1 text-xs leading-relaxed">
              Dữ liệu đã lưu trên thiết bị vẫn có thể xem, nhưng tải tài liệu mới đã bị khóa. Ứng dụng sẽ tự chuyển và đồng bộ khi Admin mời bạn vào kho mới.
            </p>
          </section>
        )}
        {localImportAvailable && workspace?.rootFolderId !== 'local_offline_workspace' && (
          <section className="mb-4 rounded-2xl border border-sky-200 bg-sky-50 p-4 text-sky-950">
            <div className="flex items-start gap-3">
              <Cloud className="mt-0.5 h-5 w-5 shrink-0 text-sky-700" />
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-extrabold">Có dữ liệu ngoại tuyến trên thiết bị</h3>
                <p className="mt-1 text-xs leading-relaxed text-sky-900">
                  Dữ liệu chỉ được sao chép lên kho Drive khi bạn xác nhận. Bản cục bộ sẽ được giữ nguyên.
                </p>
                <button
                  type="button"
                  disabled={isImportingLocalData || isUploading || isLoading}
                  onClick={() => void importGuestLocalDataToDrive()}
                  className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-xl bg-sky-700 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-sky-800 disabled:opacity-50"
                >
                  {isImportingLocalData
                    ? <LoaderCircle className="h-4 w-4 animate-spin" />
                    : <Cloud className="h-4 w-4" />}
                  {isImportingLocalData ? 'Đang sao chép...' : 'Sao chép dữ liệu lên Drive'}
                </button>
              </div>
            </div>
          </section>
        )}
        {/* Setup Screen if no workspace is opened */}
        {!workspace ? (
          <div className="max-w-xl mx-auto my-6 bg-white border border-slate-200 rounded-3xl p-6 sm:p-8 shadow-sm">
            <div className="text-center mb-6">
              <AppLogo size="xl" className="justify-center mb-4" />
              <h2 className="text-2xl font-black tracking-tight text-slate-900">
                Sức Khỏe Gia Đình
              </h2>
              <p className="mt-1.5 text-xs sm:text-sm text-slate-600 max-w-md mx-auto">
                Lưu trữ hồ sơ y tế gia đình an toàn trên Google Drive của bạn.
              </p>
            </div>
            {needsDriveAuthorization ? (
              <div className="space-y-4">
                {userEmail ? (
                  <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-start gap-2.5">
                    <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-amber-900">
                        Cần cấp quyền Google Drive
                      </p>
                      <p className="text-[11px] text-amber-800 mt-0.5">
                        Tài khoản <span className="font-semibold">{userEmail}</span> chưa cấp quyền Drive để đồng bộ.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-100 text-emerald-950 text-xs space-y-1">
                    <div className="flex items-center gap-2 font-bold text-emerald-900">
                      <ShieldCheck className="w-4 h-4 text-emerald-600" />
                      <span>Riêng tư trên Google Drive cá nhân</span>
                    </div>
                    <p className="text-[11px]">
                      Dữ liệu lưu trực tiếp trên Google Drive của bạn, không qua máy chủ trung gian.
                    </p>
                  </div>
                )}
                
                <button
                  type="button"
                  onClick={onConnectDrive}
                  className="w-full flex items-center justify-center gap-2.5 py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white font-bold text-sm shadow-md shadow-emerald-600/20 transition-all"
                >
                  <LogIn className="w-4 h-4" />
                  <span>{userEmail ? 'Cấp lại quyền Drive' : 'Đăng nhập Google & Cấp quyền Drive'}</span>
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-emerald-900">
                      Admin: <span className="font-semibold text-emerald-700">{userEmail}</span>
                    </p>
                    <p className="text-[11px] text-emerald-800 mt-0.5">
                      Tạo thư mục gia đình mới hoặc mở thư mục Drive đã được chia sẻ.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={() => void handleCreateWorkspace()}
                  className="w-full flex items-center justify-center gap-2.5 py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 active:scale-[0.98] text-white font-bold text-sm shadow-md shadow-emerald-600/20 transition-all disabled:opacity-50"
                >
                  {isLoading ? (
                    <LoaderCircle className="w-4 h-4 animate-spin" />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                  <span>Khởi tạo Thư mục “Suc khoe gia dinh” mới</span>
                </button>
                <div className="flex items-center gap-3 text-xs text-slate-400">
                  <span className="h-px flex-1 bg-slate-200" />
                  <span className="uppercase font-semibold tracking-wider">HOẶC MỞ THƯ MỤC CÓ SẴN</span>
                  <span className="h-px flex-1 bg-slate-200" />
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (rootIdInput.trim()) void openWorkspace(rootIdInput);
                  }}
                  className="space-y-3"
                >
                  <div>
                    <label
                      htmlFor="folder-id-input"
                      className="block text-xs font-bold text-slate-700 uppercase tracking-wide mb-1"
                    >
                      Mã Thư mục Drive đã được chia sẻ
                    </label>
                    <input
                      id="folder-id-input"
                      type="text"
                      value={rootIdInput}
                      onChange={(e) => setRootIdInput(e.target.value)}
                      placeholder="Dán mã ID thư mục Google Drive..."
                      required
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 text-sm font-mono text-slate-900"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isLoading || !rootIdInput.trim()}
                    className="w-full py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 active:scale-[0.98] text-slate-800 text-sm font-bold transition-all disabled:opacity-50"
                  >
                    {isLoading ? 'Đang kết nối...' : 'Mở thư mục'}
                  </button>
                </form>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* VIEW 1: TỔNG QUAN (OVERVIEW) */}
            {activeTab === 'overview' && (
              <div className={`w-full min-w-0 space-y-6 ${tabSlideClass}`}>
                {/* Empty Local Data Guidance Card */}
                {totalTimelineEvents === 0 && (
                  <div className="bg-white border border-slate-200/90 rounded-3xl p-4 sm:p-5 shadow-xs text-center animate-in fade-in zoom-in-95 duration-200">
                    <div className="w-10 h-10 bg-emerald-50 text-emerald-600 rounded-2xl flex items-center justify-center mx-auto mb-2.5 border border-emerald-100 shadow-xs">
                      <FolderHeart className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-black text-slate-900 tracking-tight">Chưa có dữ liệu y tế</h3>
                    {/* Compact 3-Step Chips */}
                    <div className="grid grid-cols-3 gap-2 my-3 text-left">
                      <button
                        type="button"
                        onClick={() => setActiveTab('family')}
                        className="p-2.5 rounded-2xl bg-slate-50 border border-slate-100 hover:border-emerald-300 hover:bg-emerald-50/50 transition-all text-left group"
                      >
                        <span className="w-5 h-5 rounded-lg bg-emerald-600 text-white font-extrabold text-[10px] flex items-center justify-center mb-1">1</span>
                        <h4 className="font-bold text-[11px] text-slate-900 group-hover:text-emerald-700 leading-tight">1. Tạo hồ sơ</h4>
                        <p className="text-[10px] text-slate-500 mt-0.5 truncate">Thành viên</p>
                      </button>
                      <button
                        type="button"
                        onClick={handleFileUploadTrigger}
                        disabled={isCurrentWorkspaceUnavailable}
                        className="p-2.5 rounded-2xl bg-slate-50 border border-slate-100 hover:border-emerald-300 hover:bg-emerald-50/50 transition-all text-left group"
                      >
                        <span className="w-5 h-5 rounded-lg bg-emerald-600 text-white font-extrabold text-[10px] flex items-center justify-center mb-1">2</span>
                        <h4 className="font-bold text-[11px] text-slate-900 group-hover:text-emerald-700 leading-tight">2. Tải tài liệu</h4>
                        <p className="text-[10px] text-slate-500 mt-0.5 truncate">Tải ảnh/PDF</p>
                      </button>
                      <div className="p-2.5 rounded-2xl bg-slate-50 border border-slate-100 text-left">
                        <span className="w-5 h-5 rounded-lg bg-emerald-600 text-white font-extrabold text-[10px] flex items-center justify-center mb-1">3</span>
                        <h4 className="font-bold text-[11px] text-slate-900 leading-tight">3. Phân tích</h4>
                        <p className="text-[10px] text-slate-500 mt-0.5 truncate">AI Y khoa</p>
                      </div>
                    </div>
                    {/* Action Bar */}
                    <div className="flex justify-center">
                      {!userEmail ? (
                        <button
                          type="button"
                          onClick={() => {
                            setErrorMessage('');
                            onConnectDrive();
                          }}
                          className="w-full sm:w-auto min-w-[220px] py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-xs transition-all"
                        >
                          <ShieldCheck className="w-4 h-4 text-white" />
                          <span>{driveActionLabel}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isSyncing || isLoading || isSummarizing || isRefining}
                          onClick={() => {
                            if (needsDriveAuthorization) {
                              onConnectDrive();
                            } else if (hasRemoteWorkspace) {
                              void handleManualSync({ interactive: true });
                            } else {
                              void handleCreateWorkspace();
                            }
                          }}
                          className="w-full sm:w-auto min-w-[220px] py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-bold text-xs flex items-center justify-center gap-2 transition-all disabled:opacity-50 shadow-xs"
                        >
                          <Cloud className="w-4 h-4 text-white" />
                          <span>{isSyncing ? 'Đang đồng bộ...' : driveActionLabel}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {/* Upcoming Follow-ups Alert Strip */}
                {upcomingFollowUps.length > 0 && (
                  <div className="w-full min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 bg-white px-3.5 py-2.5 shadow-2xs space-y-2">
                    <div className="flex items-center gap-1.5 text-slate-900 font-extrabold text-xs">
                      <Calendar className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>Lịch tái khám</span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 min-w-0">
                      {upcomingFollowUps.slice(0, 2).map((item) => {
                        const metaParts = [
                          formatDateVN(item.followUpDate),
                          item.daysRemaining === 0
                            ? 'Hôm nay'
                            : item.daysRemaining > 0
                              ? `Còn ${item.daysRemaining} ngày`
                              : null,
                          item.event.facility?.trim() || null,
                        ].filter(Boolean);
                        return (
                          <div
                            key={`${item.event.id}::${item.followUpDate}`}
                            className="min-w-0 w-full overflow-hidden bg-slate-50/80 px-2.5 py-2 rounded-xl border border-slate-200/60 space-y-0.5 text-xs transition-colors hover:border-emerald-300"
                          >
                            <div className="flex items-center justify-between gap-1.5 min-w-0">
                              <button
                                type="button"
                                onClick={() => handleOpenFollowUpEvent(item.member.id, item.event.id)}
                                aria-label={`Mở sự kiện tái khám: ${item.event.title}`}
                                className="min-w-0 flex-1 truncate text-left font-extrabold text-emerald-700 text-xs leading-tight hover:text-emerald-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded"
                              >
                                {formatFollowUpConditions(item.event.diagnoses, item.event.title, 2)}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDismissFollowUp(item.event.id, item.followUpDate)}
                                aria-label="Đóng lịch tái khám này"
                                title="Ẩn lịch tái khám này"
                                className="shrink-0 inline-flex items-center justify-center min-w-[28px] min-h-[28px] -mr-1 -my-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleOpenFollowUpEvent(item.member.id, item.event.id)}
                              className="block w-full min-w-0 truncate text-left text-[11px] text-slate-600 tabular-nums leading-tight hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded"
                            >
                              {metaParts.join(' · ')}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {selectedProfile && (
                  <div className="space-y-5">
                    {/* Daily Medication Reminder list for the selected member */}
                    {selectedMember &&
                      selectedMedicationSchedule &&
                      hasVisibleMedicationSchedule(selectedMedicationSchedule) && (
                        <MedicationReminderCard
                          member={selectedMember}
                          schedule={selectedMedicationSchedule}
                          isSignedInMember={Boolean(
                            signedInMedicationMember &&
                              selectedMember.id === signedInMedicationMember.id,
                          )}
                          onSaveSettings={(nextSettings) => {
                            void handleSaveMedicationSettings(selectedMember.id, nextSettings);
                          }}
                          onSaveOverride={(
                            medicationKey,
                            nextOverride,
                            syncPrescriptionStartDate,
                          ) => {
                            void handleSaveMedicationOverride(
                              selectedMember.id,
                              medicationKey,
                              nextOverride,
                              syncPrescriptionStartDate,
                            );
                          }}
                        />
                      )}
                    <AiDeepAnalysisCard
                      memberName={selectedMember?.name || 'Thành viên'}
                      analysis={selectedProfile.aiDeepAnalysis}
                      aiAnalysis={selectedProfile.aiAnalysis}
                      medicalHistory={selectedProfile.medicalHistory}
                      narrativeSummary={selectedProfile.summary.narrative}
                      isAnalyzing={isSummarizing}
                      onRetry={() => void handleAiSummary(getPreferredAnalysisModel())}
                      onRefine={() => void handleRefineAndOrganize()}
                      isRefining={isRefining}
                      isInvalidated={Boolean(selectedProfile.aiAnalysisInvalidatedAt)}
                      error={analysisError}
                      onDismissError={() => setAnalysisError('')}
                      currentAnalysisModel={getPreferredAnalysisModel()}
                      onSwitchToHeliumAndRetry={() => void handleSwitchToHeliumAndRetry()}
                    />
                    {metricOptions.length > 0 && (() => {
                      const metricInfo = resolveHealthMetricDisplayInfo(
                        selectedMetric,
                        selectedProfile.timeline || [],
                        selectedMember?.gender,
                      );
                      const selectedOptionLabel =
                        metricOptions.find((option) => option.key === selectedMetric)?.label ||
                        getHealthMetricDisplayName(selectedMetric);
                      return (
                        <div className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-xs space-y-4">
                          <div className="flex flex-col gap-3">
                            <div className="min-w-0">
                              <h4 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
                                <Activity className="h-4 w-4 text-teal-600 shrink-0" />
                                <span>Diễn biến chỉ số sức khỏe</span>
                              </h4>
                              <p className="mt-0.5 text-xs text-slate-500">
                                Xu hướng qua các lần khám đã ghi nhận
                              </p>
                            </div>
                            <div className="flex w-full items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                              {metricOptions.map(({ key, label }) => (
                                <button
                                  key={key}
                                  type="button"
                                  onClick={() => setSelectedMetric(key)}
                                  className={`shrink-0 rounded-xl px-3 py-1.5 text-xs font-bold whitespace-nowrap transition-all ${
                                    selectedMetric === key
                                      ? 'bg-slate-900 text-white shadow-xs'
                                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                                  }`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                          {/* Metric Explanation & Normal Range Banner (hidden for vitals: Huyết áp, Chiều cao, Cân nặng) */}
                          {!isVitalOverviewMetricKey(selectedMetric) && (
                            <div className="rounded-xl border border-emerald-100 bg-emerald-50/70 p-3 shadow-xs space-y-1 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                                <span className="font-extrabold text-emerald-950 text-sm shrink-0">
                                  {metricInfo.name}
                                </span>
                                {metricInfo.normalRangeText && !metricInfo.normalRangeText.includes('Tham khảo') ? (
                                  <span className="inline-flex items-center gap-1 rounded-lg bg-white px-2 py-1 text-[10px] font-bold text-emerald-800 shadow-2xs border border-emerald-200 shrink-0">
                                    🛡️ {metricInfo.normalRangeText}
                                  </span>
                                ) : null}
                              </div>
                              <p className="text-emerald-900/90 leading-relaxed font-medium">
                                {metricInfo.description}
                              </p>
                            </div>
                          )}
                          <HealthMetricsChart
                            data={chartData}
                            metricName={selectedOptionLabel}
                            minNormal={metricInfo.minNormal}
                            maxNormal={metricInfo.maxNormal}
                          />
                        </div>
                      );
                    })()}
                    {/* Menstrual Cycle Card for female members */}
                    {selectedMember?.gender === 'female' && (
                      <MenstrualCycleCard
                        member={selectedMember}
                        cycles={selectedProfile.cycles}
                        settings={selectedProfile.cycleSettings}
                        onSaveCycles={(nextCycles, nextSettings) => {
                          void handleSaveCycles(selectedMember.id, nextCycles, nextSettings);
                        }}
                        onOpenCalendarSync={driveAuthorized ? () => setShowGoogleCalendarSyncModal(true) : undefined}
                      />
                    )}
                  </div>
                )}
                {/* Compact Family Members List */}
                <div>
                  <div className="flex items-center justify-between mb-2.5">
                    <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
                      <Users className="w-4 h-4 text-emerald-600" />
                      <span>Hồ sơ thành viên</span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => setActiveTab('family')}
                      className="text-xs font-bold text-emerald-600 hover:text-emerald-700 flex items-center gap-1"
                    >
                      <span>Quản lý</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {!realMembers.length ? (
                    <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-4 text-center">
                      <p className="text-xs text-slate-500">Chưa có hồ sơ thành viên nào</p>
                      <button
                        type="button"
                        onClick={() => setActiveTab('family')}
                        className="mt-2 text-xs font-bold text-emerald-600 hover:text-emerald-700"
                      >
                        + Thêm thành viên ngay
                      </button>
                    </div>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                      {visibleMembers.map((m) => {
                        const prof = profiles[m.id];
                        const eventCount = prof?.timeline?.length || 0;
                        const isChosen = m.id === selectedMember?.id;
                        const memberRole = getWorkspaceMemberRole(m, workspace?.family.adminEmail);
                        return (
                          <div
                            key={m.id}
                            onClick={() => {
                              setSelectedMemberId(m.id);
                              setActiveTab('timeline');
                            }}
                            className={`group cursor-pointer rounded-2xl p-3 border transition-all text-left bg-white flex items-center justify-between gap-3 ${
                              isChosen
                                ? 'border-emerald-500 ring-2 ring-emerald-500/20 shadow-xs'
                                : 'border-slate-200/80 hover:border-emerald-300'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-xs shrink-0">
                                {m.name.charAt(0)}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <h4 className="font-bold text-slate-900 text-xs truncate">
                                    {m.name}
                                  </h4>
                                  <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold shrink-0 ${
                                    memberRole === 'Admin'
                                      ? 'bg-emerald-100 text-emerald-700'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}>
                                    {memberRole}
                                  </span>
                                </div>
                                <p className="text-[10px] text-slate-500 truncate">
                                  {eventCount} sự kiện y tế
                                </p>
                              </div>
                            </div>
                            <span className="w-7 h-7 rounded-xl bg-slate-50 group-hover:bg-emerald-50 group-hover:text-emerald-700 text-slate-400 flex items-center justify-center shrink-0 transition-colors">
                              <ArrowRight className="w-3.5 h-3.5" />
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
            {/* VIEW 2: HỒ SƠ Y TẾ (TIMELINE & VITALS) */}
            {activeTab === 'timeline' && (
              <div className={`space-y-3 ${tabSlideClass}`}>
                {/* Active Member Bar & Action CTAs (Compact) */}
                {selectedProfile && selectedProfile.timeline.length > 0 && (
                  <div className="bg-white px-3 py-2 sm:px-3.5 sm:py-2 rounded-2xl border border-slate-200 shadow-2xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center font-black text-sm shrink-0">
                        {selectedMember?.name.charAt(0) || 'U'}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="font-extrabold text-slate-900 text-[13px] leading-tight truncate">
                          {selectedMember?.name}
                        </h3>
                        {selectedMember && (selectedMember.gender || selectedMember.birthDate) && (
                          <p className="text-[11px] text-slate-500 leading-tight truncate mt-0.5">
                            {[
                              selectedMember.gender === 'male' ? 'Nam' : selectedMember.gender === 'female' ? 'Nữ' : selectedMember.gender === 'other' ? 'Khác' : '',
                              selectedMember.birthDate ? `Sinh ${formatDateVN(selectedMember.birthDate)}` : '',
                            ].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={handleFileUploadTrigger}
                        disabled={isCurrentWorkspaceUnavailable || (!driveAuthorized && !canUseLocalWorkspace) || isUploading}
                        className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs transition-all disabled:opacity-50 shadow-2xs active:scale-[0.98]"
                      >
                        <FileUp className="w-3.5 h-3.5" />
                        <span>Tải tài liệu</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowRawFilesModal(true)}
                        disabled={!driveAuthorized && !canUseLocalWorkspace}
                        className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-xl border border-teal-200 bg-teal-50/80 hover:bg-teal-100 text-teal-900 font-bold text-xs transition-all disabled:opacity-50 shrink-0"
                        title="Quản lý tài liệu gốc và trạng thái số hóa"
                      >
                        <FileStack className="w-3.5 h-3.5 text-teal-600" />
                        <span>Tài liệu gốc</span>
                      </button>
                    </div>
                  </div>
                )}
                {/* Timeline Filter Bar: Smart Keyword Input + Event Type Chips */}
                <div className="flex items-center gap-1.5 w-full">
                  {/* Hidden span for accurate dynamic width calculation */}
                  <span
                    ref={timelineSearchMeasureRef}
                    className="invisible fixed top-0 left-0 -z-50 whitespace-pre text-xs font-medium pointer-events-none select-none"
                    aria-hidden="true"
                  >
                    {timelineKeyword || 'Search'}
                  </span>

                  {/* Dynamic-width Search Input: collapses to icon-only at line start when empty */}
                  <div
                    onClick={() => {
                      if (!isTimelineSearchActive) {
                        setIsTimelineSearchOpen(true);
                        timelineSearchInputRef.current?.focus();
                      }
                    }}
                    className={`relative flex items-center shrink-0 h-8 rounded-xl border transition-all duration-200 ease-out max-w-[calc(100vw-115px)] sm:max-w-sm ${
                      isTimelineSearchActive
                        ? 'border-slate-200 bg-white shadow-2xs focus-within:border-emerald-500 focus-within:ring-2 focus-within:ring-emerald-500/15'
                        : 'w-8 border-slate-200 bg-white hover:bg-slate-50 text-slate-500 hover:text-slate-700 shadow-2xs cursor-pointer justify-center'
                    }`}
                    style={{ width: isTimelineSearchActive ? `${timelineSearchWidth}px` : '32px' }}
                    title={!isTimelineSearchActive ? 'Tìm kiếm sự kiện hồ sơ' : undefined}
                  >
                    <Search
                      className={`w-3.5 h-3.5 pointer-events-none transition-all duration-150 ${
                        isTimelineSearchActive
                          ? 'absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400'
                          : 'text-slate-500'
                      }`}
                    />
                    <input
                      ref={timelineSearchInputRef}
                      type="text"
                      inputMode="search"
                      enterKeyHint="search"
                      value={timelineKeyword}
                      onChange={(e) => setTimelineKeyword(e.target.value)}
                      onFocus={() => setIsTimelineSearchOpen(true)}
                      onBlur={() => {
                        if (!timelineKeyword.trim()) {
                          setIsTimelineSearchOpen(false);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setTimelineKeyword('');
                          setIsTimelineSearchOpen(false);
                          timelineSearchInputRef.current?.blur();
                        }
                      }}
                      placeholder={isTimelineSearchActive ? 'Search' : ''}
                      aria-label="Search sự kiện hồ sơ"
                      className={`h-full text-xs font-medium text-slate-800 bg-transparent focus:outline-none border-0 transition-opacity ${
                        isTimelineSearchActive
                          ? 'w-full pl-7 pr-7 placeholder:text-slate-400 opacity-100'
                          : 'absolute inset-0 w-full opacity-0 cursor-pointer'
                      }`}
                    />
                    {isTimelineSearchActive && (
                      <button
                        type="button"
                        onClick={handleClearTimelineSearch}
                        onMouseDown={(e) => e.preventDefault()}
                        onTouchStart={(e) => e.preventDefault()}
                        aria-label={timelineKeyword ? 'Xóa từ khóa lọc' : 'Đóng tìm kiếm'}
                        className="absolute right-1 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 flex items-center justify-center transition-colors shrink-0"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar flex-1 min-w-0 py-0.5">
                    <button
                      type="button"
                      onClick={() => setTimelineFilter('all')}
                      className={`h-8 px-3 rounded-xl text-xs font-bold whitespace-nowrap transition-all shrink-0 inline-flex items-center ${
                        timelineFilter === 'all'
                          ? 'bg-slate-900 text-white shadow-xs'
                          : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      Tất cả ({keywordMatchedTimeline.length})
                    </button>
                    {EVENT_TYPE_OPTIONS.map((opt) => {
                      const count = keywordMatchedTimeline.filter((e) => e.type === opt.value).length;
                      if (count === 0 && timelineFilter !== opt.value) return null;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setTimelineFilter(opt.value)}
                          className={`h-8 px-3 rounded-xl text-xs font-bold whitespace-nowrap transition-all shrink-0 inline-flex items-center ${
                            timelineFilter === opt.value
                              ? 'bg-slate-900 text-white shadow-xs'
                              : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {opt.label} ({count})
                        </button>
                      );
                    })}
                  </div>
                </div>
                {/* Health Events List */}
                <div className="space-y-4">
                  {filteredTimeline.length === 0 ? (
                    (selectedProfile?.timeline.length || 0) > 0 && (timelineKeyword.trim() || timelineFilter !== 'all') ? (
                      <div className="rounded-2xl border border-slate-200 bg-white p-6 text-center space-y-2.5">
                        <div className="w-11 h-11 rounded-2xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                          <Search className="w-5 h-5" />
                        </div>
                        <h4 className="font-extrabold text-slate-800 text-sm">
                          Không tìm thấy sự kiện phù hợp
                        </h4>
                        <p className="text-xs text-slate-500 max-w-sm mx-auto">
                          Thử đổi từ khóa khác (ví dụ: tên bệnh, thuốc, chỉ số, ngày khám, bệnh viện hoặc "bất thường").
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setTimelineKeyword('');
                            setTimelineFilter('all');
                            setIsTimelineSearchOpen(false);
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-xs font-bold transition-colors"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Xóa bộ lọc</span>
                        </button>
                      </div>
                    ) : (
                      <div className="rounded-3xl border border-slate-200 bg-white p-8 text-center">
                        <div className="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mx-auto mb-3 border border-emerald-100 shadow-2xs">
                          <FolderHeart className="w-7 h-7" />
                        </div>
                        <h4 className="font-extrabold text-slate-800 text-base">
                          Chưa có sự kiện y tế
                        </h4>
                        <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                          Tải ảnh hoặc PDF sổ khám, đơn thuốc, xét nghiệm để số hóa.
                        </p>
                      </div>
                    )
                  ) : (
                    filteredTimeline.map((event) => {
                      const opt =
                        EVENT_TYPE_OPTIONS.find((t) => t.value === event.type) ||
                        EVENT_TYPE_OPTIONS[EVENT_TYPE_OPTIONS.length - 1];
                      const IconComp = opt.icon;
                      const distilled = distillHealthEventForDisplay(event);
                      const hasMultipleTimelineEvents = (selectedProfile?.timeline.length || 0) > 1;
                      const expansionKey = `${selectedMemberId || ''}:${event.id}`;
                      const isEventExpanded =
                        !hasMultipleTimelineEvents || Boolean(expandedTimelineEventIds[expansionKey]);
                      const toggleEventExpansion = () =>
                        setExpandedTimelineEventIds((previous) => ({
                          ...previous,
                          [expansionKey]: !isEventExpanded,
                        }));
                      const handleExpansionKeyDown = (keyboardEvent: React.KeyboardEvent<HTMLDivElement>) => {
                        if (keyboardEvent.key !== 'Enter' && keyboardEvent.key !== ' ') return;
                        keyboardEvent.preventDefault();
                        toggleEventExpansion();
                      };
                      const handleTimelineCardClick = (clickEvent: React.MouseEvent<HTMLDivElement>) => {
                        if (!(clickEvent.target instanceof Element)) return;
                        if (
                          clickEvent.target.closest(
                            'button, a, input, textarea, select, [role="button"], [role="menuitem"]',
                          )
                        ) {
                          return;
                        }
                        toggleEventExpansion();
                      };
                      const visibleDoctorName = distilled.doctorName;
                      const shouldStackFacilityAndDoctor =
                        Boolean(distilled.facility && visibleDoctorName) &&
                        ((hasMultipleTimelineEvents && !isEventExpanded) ||
                          (distilled.facility.length + visibleDoctorName.length > 65) ||
                          Boolean(visibleDoctorName.includes(';')));
                      return (
                        <div
                          key={event.id}
                          id={`health-event-${event.id}`}
                          className={`scroll-mt-24 bg-white border rounded-2xl p-4 sm:p-5 shadow-xs transition-all space-y-3 ${
                            highlightedTimelineEventId === event.id
                              ? 'border-emerald-400 ring-2 ring-emerald-300 shadow-md'
                              : 'border-slate-200/80 hover:border-emerald-300'
                          }${
                            hasMultipleTimelineEvents ? ' relative cursor-pointer' : ''
                          }`}
                          onClick={
                            hasMultipleTimelineEvents ? handleTimelineCardClick : undefined
                          }
                        >
                          {/* Event Header Top Bar */}
                          <div className="flex items-center justify-between gap-2.5 w-full border-b border-slate-100 pb-2.5">
                            <div
                              role={hasMultipleTimelineEvents ? 'button' : undefined}
                              tabIndex={hasMultipleTimelineEvents ? 0 : undefined}
                              aria-expanded={hasMultipleTimelineEvents ? isEventExpanded : undefined}
                              aria-label={
                                hasMultipleTimelineEvents
                                  ? `${isEventExpanded ? 'Thu gọn' : 'Mở rộng'} sự kiện ${event.title}`
                                  : undefined
                              }
                              onClick={hasMultipleTimelineEvents ? toggleEventExpansion : undefined}
                              onKeyDown={hasMultipleTimelineEvents ? handleExpansionKeyDown : undefined}
                              className={`flex items-center gap-2.5 min-w-0 flex-1 text-left ${
                                hasMultipleTimelineEvents
                                  ? 'cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500'
                                  : ''
                              }`}
                            >
                              <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0 shadow-2xs border border-emerald-100/60">
                                <IconComp className="w-4 h-4" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                  <span className="text-xs font-extrabold text-emerald-800 leading-tight">
                                    <HighlightedKeywordText text={opt.label} keyword={timelineKeyword} />
                                  </span>
                                  {event.customCategory && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-700 font-medium text-[10px] border border-slate-200 truncate max-w-[140px]">
                                      <HighlightedKeywordText text={event.customCategory} keyword={timelineKeyword} />
                                    </span>
                                  )}
                                  {(event.needsReview ||
                                    event.physicalExam?.needsReview ||
                                    event.metrics?.some((m) => m.needsReview)) && (
                                    <span
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold text-[10px] border border-amber-300 shrink-0"
                                      title={event.reviewNote || event.physicalExam?.reviewNote || 'Cần đối chiếu dữ liệu gốc'}
                                    >
                                      <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                      Cần đối chiếu
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5 leading-tight">
                                  <HighlightedKeywordText text={formatDateVN(event.date) || 'Chưa rõ ngày'} keyword={timelineKeyword} />
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center justify-end gap-1.5 shrink-0">
                              {/* View original file(s) on Drive consolidated into 1 trigger button */}
                              {(() => {
                                const sourcesById = new Map(
                                  (selectedProfile?.sources || []).map((srcItem) => [srcItem.driveFileId, srcItem]),
                                );
                                const deletedSourceIds = new Set(
                                  (selectedProfile?.deletedSources || []).map((item) => item.id),
                                );
                                const rawEventSources =
                                  event.additionalSources && event.additionalSources.length > 0
                                    ? event.additionalSources
                                    : event.sourceFileId
                                      ? [{ driveFileId: event.sourceFileId, fileName: event.sourceFileName }]
                                      : [];

                                const seenLiveIds = new Set<string>();
                                const liveDriveSources: Array<{ driveFileId: string; fileName: string }> = [];

                                for (const src of rawEventSources) {
                                  if (!src.driveFileId || deletedSourceIds.has(src.driveFileId)) continue;
                                  const meta = sourcesById.get(src.driveFileId);
                                  if (!meta?.rawDeletedAt && !src.driveFileId.startsWith('local_file_') && !seenLiveIds.has(src.driveFileId)) {
                                    seenLiveIds.add(src.driveFileId);
                                    liveDriveSources.push({
                                      driveFileId: src.driveFileId,
                                      fileName: meta?.fileName || src.fileName,
                                    });
                                  }
                                }

                                if (
                                  event.sourceFileId &&
                                  !deletedSourceIds.has(event.sourceFileId) &&
                                  !seenLiveIds.has(event.sourceFileId) &&
                                  !event.sourceFileId.startsWith('local_file_')
                                ) {
                                  const primaryMeta = sourcesById.get(event.sourceFileId);
                                  if (!primaryMeta?.rawDeletedAt) {
                                    seenLiveIds.add(event.sourceFileId);
                                    liveDriveSources.unshift({
                                      driveFileId: event.sourceFileId,
                                      fileName: primaryMeta?.fileName || event.sourceFileName,
                                    });
                                  }
                                }

                                if (liveDriveSources.length === 0) return null;

                                if (liveDriveSources.length === 1) {
                                  return (
                                    <a
                                      href={`https://drive.google.com/file/d/${encodeURIComponent(
                                        liveDriveSources[0].driveFileId
                                      )}/view`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="h-8 w-8 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 inline-flex items-center justify-center shrink-0 transition-colors"
                                      title={`Xem tài liệu gốc: ${liveDriveSources[0].fileName}`}
                                      aria-label={`Xem tài liệu gốc: ${liveDriveSources[0].fileName || 'Tài liệu gốc'}`}
                                    >
                                      <FileText className="w-4 h-4" strokeWidth={2.25} />
                                    </a>
                                  );
                                }

                                const isSourceMenuOpen = openSourceMenuEventId === event.id;
                                return (
                                  <div className="relative" data-source-menu-root="true">
                                    <button
                                      type="button"
                                      aria-expanded={isSourceMenuOpen}
                                      aria-haspopup="menu"
                                      onClick={() =>
                                        setOpenSourceMenuEventId((prev) => (prev === event.id ? null : event.id))
                                      }
                                      className="relative h-8 w-8 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 inline-flex items-center justify-center shrink-0 transition-colors"
                                      title={`Chọn tài liệu gốc (${liveDriveSources.length})`}
                                      aria-label={`Chọn tài liệu gốc (${liveDriveSources.length})`}
                                    >
                                      <FileText className="w-4 h-4" strokeWidth={2.25} />
                                      <span className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-0.5 rounded-full bg-emerald-600 text-white text-[9px] font-extrabold leading-[15px] text-center shadow-2xs">
                                        {liveDriveSources.length}
                                      </span>
                                    </button>
                                    {isSourceMenuOpen && (
                                      <div
                                        role="menu"
                                        className="absolute right-0 mt-1.5 w-64 max-w-[calc(100vw-3rem)] bg-white border border-slate-200 rounded-2xl shadow-xl p-1.5 z-40 animate-in fade-in zoom-in-95 duration-150 space-y-1"
                                      >
                                        {liveDriveSources.map((src, idx) => (
                                          <a
                                            key={src.driveFileId || idx}
                                            role="menuitem"
                                            href={`https://drive.google.com/file/d/${encodeURIComponent(
                                              src.driveFileId
                                            )}/view`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            onClick={() => setOpenSourceMenuEventId(null)}
                                            className="w-full flex items-center gap-2.5 p-2 min-h-[40px] rounded-xl hover:bg-emerald-50 text-slate-700 hover:text-emerald-900 transition-colors text-left text-xs font-semibold"
                                          >
                                            <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                                            <span className="flex-1 min-w-0 truncate">
                                              {src.fileName || `Tài liệu ${idx + 1}`}
                                            </span>
                                            <ExternalLink className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                          </a>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}
                              {selectedMember && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditingTimelineEvent({ memberId: selectedMember.id, event })
                                    }
                                    className="h-8 w-8 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 inline-flex items-center justify-center transition-colors shrink-0"
                                    title="Chỉnh sửa"
                                    aria-label="Chỉnh sửa sự kiện y tế"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDeleteTimelineEvent(selectedMember.id, event.id)}
                                    className="h-8 w-8 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 inline-flex items-center justify-center transition-colors shrink-0"
                                    title="Xóa sự kiện y tế này"
                                    aria-label="Xóa sự kiện y tế này"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                          {/* Event Title & Metadata Block (Full Width Edge-to-Edge) */}
                          <div
                            role={hasMultipleTimelineEvents ? 'button' : undefined}
                            tabIndex={hasMultipleTimelineEvents ? 0 : undefined}
                            aria-expanded={hasMultipleTimelineEvents ? isEventExpanded : undefined}
                            aria-label={
                              hasMultipleTimelineEvents
                                ? `${isEventExpanded ? 'Thu gọn' : 'Mở rộng'} sự kiện ${event.title}`
                                : undefined
                            }
                            onClick={hasMultipleTimelineEvents ? toggleEventExpansion : undefined}
                            onKeyDown={hasMultipleTimelineEvents ? handleExpansionKeyDown : undefined}
                            className={`w-full space-y-2 ${
                              hasMultipleTimelineEvents
                                ? 'cursor-pointer rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500'
                                : ''
                            }`}
                          >
                            <h4 className="text-base font-extrabold text-slate-900 leading-snug break-words w-full">
                              <HighlightedKeywordText text={event.title} keyword={timelineKeyword} />
                            </h4>
                            {isEventExpanded && event.needsReview && event.reviewNote && (
                              <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-2.5 py-1.5 text-[11px] font-medium text-amber-950 flex items-start gap-1.5">
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
                                <span className="break-words">{event.reviewNote}</span>
                              </div>
                            )}
                            {(distilled.facility || visibleDoctorName) && (
                              <div
                                className={`flex flex-col ${
                                  shouldStackFacilityAndDoctor
                                    ? 'gap-y-1.5'
                                    : 'sm:flex-row sm:items-start justify-between gap-x-6 gap-y-1.5'
                                } pt-1 text-xs text-slate-600 w-full`}
                              >
                                {distilled.facility && (
                                  <p className="flex items-start gap-1.5 font-medium text-slate-700 min-w-0 flex-1">
                                    <Stethoscope className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                                    <span className="break-words">
                                      <HighlightedKeywordText text={distilled.facility} keyword={timelineKeyword} />
                                    </span>
                                  </p>
                                )}
                                {visibleDoctorName && (
                                  <p
                                    className={`flex items-start gap-1.5 font-medium text-slate-700 min-w-0 ${
                                      shouldStackFacilityAndDoctor ? '' : 'flex-1 sm:justify-end sm:text-right'
                                    }`}
                                  >
                                    <User className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                                    <span className="break-words">
                                      <HighlightedKeywordText text={visibleDoctorName} keyword={timelineKeyword} />
                                    </span>
                                  </p>
                                )}
                              </div>
                            )}
                            {hasMultipleTimelineEvents && !isEventExpanded && distilled.followUpText && (
                              <div className="flex items-center gap-1.5 pt-1 text-[11px] font-semibold text-amber-800">
                                <Calendar className="h-3.5 w-3.5 shrink-0 text-amber-600" />
                                <span>
                                  Hẹn tái khám:{' '}
                                  <HighlightedKeywordText
                                    text={distilled.followUpText}
                                    keyword={timelineKeyword}
                                  />
                                </span>
                              </div>
                            )}
                            {isEventExpanded && (distilled.samplingTime || distilled.reportTime) && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] text-slate-500">
                                {distilled.samplingTime && (
                                  <span className="inline-flex items-center gap-1">
                                    <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                                    Lấy mẫu: {distilled.samplingTime}
                                  </span>
                                )}
                                {distilled.reportTime && (
                                  <span>Trả KQ: {distilled.reportTime}</span>
                                )}
                              </div>
                            )}
                          </div>
                          {isEventExpanded && (
                            <>
                          {/* Diagnoses List */}
                          {distilled.diagnoses.length > 0 && (
                            <div className="text-xs bg-slate-50 rounded-xl p-2.5 border border-slate-100">
                              <span className="font-bold text-slate-700">Chẩn đoán: </span>
                              <span className="text-slate-800">
                                <HighlightedKeywordText text={distilled.diagnoses.join('; ')} keyword={timelineKeyword} />
                              </span>
                            </div>
                          )}
                          {/* Medications table/list */}
                          {distilled.medications.length > 0 && (
                            <div className="space-y-1.5">
                              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wide">
                                Đơn thuốc điều trị:
                              </span>
                              <div className="grid gap-1.5 sm:grid-cols-2">
                                {distilled.medications.map((med, idx) => (
                                  <div
                                    key={idx}
                                    className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs space-y-1"
                                  >
                                    <div className="flex items-center justify-between gap-2 font-bold text-slate-900">
                                      <span className="min-w-0 break-words">
                                        💊 <HighlightedKeywordText text={med.name} keyword={timelineKeyword} />
                                      </span>
                                      {med.quantity && (
                                        <span className="text-[11px] font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md shrink-0">
                                          SL: <HighlightedKeywordText text={med.quantity} keyword={timelineKeyword} />
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-slate-600 text-[11px] flex flex-wrap gap-x-2 gap-y-0.5">
                                      <HighlightedKeywordText
                                        text={[med.dosage, med.frequency, med.duration]
                                          .filter(Boolean)
                                          .join(' · ')}
                                        keyword={timelineKeyword}
                                      />
                                    </div>
                                    {med.timing && (
                                      <div className="text-[11px] text-slate-500">
                                        ⏰ <HighlightedKeywordText text={med.timing} keyword={timelineKeyword} />
                                      </div>
                                    )}
                                    {med.showInstructions && med.instructions && (
                                      <div className="text-[11px] text-amber-900/90 bg-amber-50/70 p-1 rounded-md border border-amber-100/80">
                                        👉 <HighlightedKeywordText text={med.instructions} keyword={timelineKeyword} />
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {/* Vaccination Records */}
                          {event.vaccinations && event.vaccinations.length > 0 && (
                            <div className="space-y-1.5 pt-1">
                              <span className="text-[11px] font-bold text-teal-700 uppercase tracking-wide flex items-center gap-1">
                                <HeartPulse className="w-3.5 h-3.5" />
                                Thông tin tiêm chủng vắc xin:
                              </span>
                              <div className="grid gap-1.5 sm:grid-cols-2">
                                {event.vaccinations.map((vac, idx) => (
                                  <div
                                    key={idx}
                                    className="p-2.5 rounded-xl bg-teal-50/80 border border-teal-200 text-xs space-y-1"
                                  >
                                    <div className="flex items-center justify-between">
                                      <span className="font-bold text-teal-950">
                                        💉 <HighlightedKeywordText text={vac.vaccineName} keyword={timelineKeyword} />
                                      </span>
                                      {vac.doseNumber && (
                                        <span className="px-2 py-0.5 rounded-md bg-teal-600 text-white font-bold text-[10px]">
                                          Mũi {vac.doseNumber}
                                        </span>
                                      )}
                                    </div>
                                    {vac.targetDisease && (
                                      <p className="text-[11px] text-teal-800">
                                        <strong>Phòng bệnh:</strong>{' '}
                                        <HighlightedKeywordText text={vac.targetDisease} keyword={timelineKeyword} />
                                      </p>
                                    )}
                                    <div className="text-[11px] text-slate-600 flex flex-wrap gap-x-2">
                                      {vac.lotNumber && (
                                        <span>
                                          Lô: <HighlightedKeywordText text={vac.lotNumber} keyword={timelineKeyword} />
                                        </span>
                                      )}
                                      {vac.manufacturer && (
                                        <span>
                                          SX: <HighlightedKeywordText text={vac.manufacturer} keyword={timelineKeyword} />
                                        </span>
                                      )}
                                    </div>
                                    {vac.nextDoseDate && (
                                      <div className="mt-1 px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 font-semibold text-[11px] flex items-center gap-1">
                                        <Calendar className="w-3 h-3 text-amber-600" />
                                        <span>
                                          Hẹn tiêm tiếp:{' '}
                                          <HighlightedKeywordText text={formatDateVN(vac.nextDoseDate)} keyword={timelineKeyword} />
                                        </span>
                                      </div>
                                    )}
                                    {vac.reactionNotes && (
                                      <p className="text-[11px] text-slate-500 italic">
                                        Phản ứng: <HighlightedKeywordText text={vac.reactionNotes} keyword={timelineKeyword} />
                                      </p>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {/* Hospitalization Record */}
                          {hasMeaningfulHospitalization(event.hospitalization) && event.hospitalization && (
                            <div className="p-3 rounded-2xl bg-indigo-50/70 border border-indigo-200 text-xs space-y-1.5">
                              <span className="text-[11px] font-bold text-indigo-900 uppercase tracking-wide flex items-center gap-1">
                                <FileHeart className="w-3.5 h-3.5" />
                                Thông tin nằm viện & ra viện:
                              </span>
                              <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-700">
                                {event.hospitalization.department && (
                                  <span>
                                    <strong>Khoa:</strong>{' '}
                                    <HighlightedKeywordText text={event.hospitalization.department} keyword={timelineKeyword} />
                                  </span>
                                )}
                                {event.hospitalization.admissionDate && (
                                  <span>
                                    <strong>Nhập viện:</strong>{' '}
                                    <HighlightedKeywordText text={formatDateVN(event.hospitalization.admissionDate)} keyword={timelineKeyword} />
                                  </span>
                                )}
                                {event.hospitalization.dischargeDate && (
                                  <span>
                                    <strong>Ra viện:</strong>{' '}
                                    <HighlightedKeywordText text={formatDateVN(event.hospitalization.dischargeDate)} keyword={timelineKeyword} />
                                  </span>
                                )}
                              </div>
                              {event.hospitalization.treatmentSummary && (
                                <p className="text-slate-700">
                                  <strong>Tóm tắt điều trị:</strong>{' '}
                                  <HighlightedKeywordText text={event.hospitalization.treatmentSummary} keyword={timelineKeyword} />
                                </p>
                              )}
                              {event.hospitalization.surgicalNotes && (
                                <p className="text-indigo-900 font-medium">
                                  <strong>Phẫu thuật / Thủ thuật:</strong>{' '}
                                  <HighlightedKeywordText text={event.hospitalization.surgicalNotes} keyword={timelineKeyword} />
                                </p>
                              )}
                            </div>
                          )}
                          {/* Metrics chips: abnormal always visible, normal collapsed by default (auto-expanded when matched by keyword) */}
                          {distilled.metrics.length > 0 && (() => {
                            const { abnormal, normal } = partitionHealthMetricsForDisplay(
                              distilled.metrics,
                              selectedMember?.gender,
                            );
                            const normalMatchedByKeyword =
                              Boolean(timelineKeyword.trim()) &&
                              normal.some((item) =>
                                doesMetricMatchTimelineKeyword(item.metric, timelineKeyword, selectedMember?.gender),
                              );
                            const isNormalExpanded =
                              Boolean(expandedMetricEventIds[event.id]) || normalMatchedByKeyword;
                            const selectedAbnormalIndex = selectedAbnormalMetricByEvent[event.id] ?? null;
                            const selectedAbnormalItem =
                              selectedAbnormalIndex !== null
                                ? abnormal.find((item) => item.index === selectedAbnormalIndex) || null
                                : null;
                            const renderMetricChip = (
                              met: typeof distilled.metrics[number],
                              rangeStatus: ReturnType<typeof getHealthMetricRangeStatus>,
                              isAbnormalChip: boolean,
                              keyIndex: number,
                            ) => {
                              const displayName = distilled.metricDisplayNames.get(met) || met.name;
                              const unified = formatUnifiedMetricForDisplay(met, selectedMember?.gender);
                              const primaryRef = unified.primaryRefRangeText || met.refRange;
                              const isCritical = rangeStatus === 'critical_high' || rangeStatus === 'critical_low';
                              const isWarning =
                                isAbnormalChip ||
                                rangeStatus === 'warning_high' ||
                                rangeStatus === 'warning_low';
                              const isSelectedAbnormal = isAbnormalChip && selectedAbnormalIndex === keyIndex;
                              const selectedRingClass = isSelectedAbnormal
                                ? isCritical
                                  ? ' ring-2 ring-rose-500'
                                  : ' ring-2 ring-amber-500'
                                : '';
                              const chipClass = `inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs tabular-nums ${
                                isCritical
                                  ? 'bg-rose-100 border-rose-300 text-rose-950 font-bold'
                                  : isWarning
                                    ? 'bg-amber-100 border-amber-300 text-amber-950 font-bold'
                                    : 'bg-teal-50 border-teal-200 text-teal-900 font-semibold'
                              }${isAbnormalChip ? ' text-left cursor-pointer transition-all active:scale-[0.98]' : ''}${selectedRingClass}`;

                              const chipContent = (
                                <>
                                  {(isCritical || isWarning) && (
                                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  )}
                                  <span>
                                    <HighlightedKeywordText text={displayName} keyword={timelineKeyword} />:{' '}
                                    <strong>
                                      <HighlightedKeywordText text={unified.valueText} keyword={timelineKeyword} />
                                    </strong>
                                    {unified.unitText ? (
                                      <>
                                        {' '}
                                        <HighlightedKeywordText text={unified.unitText} keyword={timelineKeyword} />
                                      </>
                                    ) : null}
                                    {isWarning && primaryRef ? (
                                      <span className="ml-1 text-[11px] font-normal opacity-80">
                                        (<HighlightedKeywordText text={primaryRef} keyword={timelineKeyword} />)
                                      </span>
                                    ) : null}
                                  </span>
                                </>
                              );

                              if (isAbnormalChip) {
                                return (
                                  <button
                                    key={keyIndex}
                                    type="button"
                                    aria-expanded={isSelectedAbnormal}
                                    aria-label={`${displayName}: ${unified.valueText}${unified.unitText ? ` ${unified.unitText}` : ''}${isCritical ? ', cảnh báo nghiêm trọng' : ', vượt khoảng tham chiếu'}. Bấm để xem mô tả cơ bản`}
                                    onClick={() =>
                                      setSelectedAbnormalMetricByEvent((prev) => ({
                                        ...prev,
                                        [event.id]: prev[event.id] === keyIndex ? null : keyIndex,
                                      }))
                                    }
                                    className={chipClass}
                                  >
                                    {chipContent}
                                  </button>
                                );
                              }

                              return (
                                <span
                                  key={keyIndex}
                                  aria-label={`${displayName}: ${unified.valueText}${unified.unitText ? ` ${unified.unitText}` : ''}`}
                                  className={chipClass}
                                >
                                  {chipContent}
                                </span>
                              );
                            };

                            return (
                              <div className="space-y-2 pt-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wide mr-1">
                                    {abnormal.length > 0 ? 'Chỉ số cần chú ý:' : 'Chỉ số đo:'}
                                  </span>
                                  {abnormal.map((item) =>
                                    renderMetricChip(item.metric, item.rangeStatus, true, item.index),
                                  )}
                                  {abnormal.length === 0 && normal.length > 0 && !isNormalExpanded && (
                                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-emerald-200 bg-emerald-50/70 text-emerald-800 text-xs font-semibold">
                                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                      Trong ngưỡng bình thường ({normal.length})
                                    </span>
                                  )}
                                </div>

                                {selectedAbnormalItem && (() => {
                                  const selectedUnified = formatUnifiedMetricForDisplay(
                                    selectedAbnormalItem.metric,
                                    selectedMember?.gender,
                                  );
                                  return (
                                    <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2.5 text-xs leading-relaxed text-emerald-950 font-medium space-y-1.5">
                                      <p>
                                        {getHealthMetricBasicDescription(
                                          selectedAbnormalItem.metric,
                                          selectedAbnormalItem.rangeStatus,
                                        )}
                                      </p>
                                      {selectedUnified.rawDetailText && (
                                        <p className="text-[11px] text-emerald-900/80 pt-1 border-t border-emerald-200/70">
                                          {selectedUnified.rawDetailText}
                                        </p>
                                      )}
                                      {selectedAbnormalItem.metric.reviewNote && (
                                        <p className="text-[11px] font-semibold text-amber-900 bg-amber-100/70 rounded-lg px-2 py-1 border border-amber-200">
                                          ⚠️ {selectedAbnormalItem.metric.reviewNote}
                                        </p>
                                      )}
                                    </div>
                                  );
                                })()}

                                {normal.length > 0 && isNormalExpanded && (
                                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-teal-100 bg-teal-50/40 p-2.5">
                                    <span className="w-full text-[11px] font-semibold text-teal-800">
                                      Chỉ số trong ngưỡng bình thường ({normal.length}):
                                    </span>
                                    {normal.map((item) =>
                                      renderMetricChip(item.metric, item.rangeStatus, false, item.index),
                                    )}
                                  </div>
                                )}

                                {normal.length > 0 && (
                                  <button
                                    type="button"
                                    aria-expanded={isNormalExpanded}
                                    onClick={() =>
                                      setExpandedMetricEventIds((prev) => ({
                                        ...prev,
                                        [event.id]: !prev[event.id],
                                      }))
                                    }
                                    className="inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-100 active:bg-slate-200"
                                  >
                                    {isNormalExpanded ? (
                                      <>
                                        <ChevronUp className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                                        Thu gọn {normal.length} chỉ số bình thường
                                      </>
                                    ) : (
                                      <>
                                        <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                                        {abnormal.length > 0
                                          ? `Xem thêm ${normal.length} chỉ số bình thường`
                                          : `Xem chi tiết ${normal.length} chỉ số bình thường`}
                                      </>
                                    )}
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                          {/* Imaging Results */}
                          {distilled.imagingResults.length > 0 && (
                            <div className="space-y-1.5 pt-1.5">
                              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wide">
                                Chẩn đoán hình ảnh & thăm dò chức năng:
                              </span>
                              <div
                                className={`grid gap-1.5 ${
                                  distilled.imagingResults.length === 1 ? 'grid-cols-1' : 'sm:grid-cols-2'
                                }`}
                              >
                                {distilled.imagingResults.map((img, idx) => (
                                  <div key={idx} className="p-2.5 rounded-xl bg-purple-50/80 border border-purple-200 text-xs space-y-1">
                                    <div className="font-bold text-purple-950 flex items-center gap-1">
                                      <span>
                                        🖥️ <HighlightedKeywordText text={img.modality} keyword={timelineKeyword} />
                                      </span>
                                    </div>
                                    {img.findings && (
                                      <p className="text-[11px] text-slate-600 leading-relaxed whitespace-pre-line">
                                        <HighlightedKeywordText text={img.findings} keyword={timelineKeyword} />
                                      </p>
                                    )}
                                    {img.conclusion && (
                                      <p className="text-xs font-semibold text-purple-900">
                                        👉 Kết luận: <HighlightedKeywordText text={img.conclusion} keyword={timelineKeyword} />
                                      </p>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {/* Dynamic Extracted Data (Filtered for Medical Value) */}
                          {distilled.extractedFields.length > 0 && (() => {
                            const shortFields = distilled.extractedFields.filter((f) => !f.isNarrative);
                            const narrativeFields = distilled.extractedFields.filter((f) => f.isNarrative);

                            return (
                              <div className="p-3 rounded-2xl bg-slate-50/90 border border-slate-200/90 text-xs space-y-2.5">
                                <div className="flex items-center gap-1.5 font-bold text-slate-700 text-[11px] uppercase tracking-wider">
                                  <FileText className="h-3.5 w-3.5 text-emerald-600" />
                                  <span>{distilled.extractedSectionTitle}</span>
                                </div>

                                {/* Short Key-Value Meta Grid */}
                                {shortFields.length > 0 && (
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                    {shortFields.map((field) => {
                                      const { label: fallbackLabel, icon } = formatMedicalFieldInfo(field.key);
                                      const displayLabel = field.label || fallbackLabel;
                                      const displayVal = typeof field.value === 'object' ? JSON.stringify(field.value) : String(field.value ?? '');
                                      return (
                                        <div
                                          key={field.key}
                                          className="flex flex-col gap-0.5 rounded-xl border border-slate-200/80 bg-white p-2 shadow-xs"
                                        >
                                          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1">
                                            {icon && <span>{icon}</span>}
                                            <span>
                                              <HighlightedKeywordText text={displayLabel} keyword={timelineKeyword} />
                                            </span>
                                          </span>
                                          <span className="text-xs font-semibold text-slate-900 break-words">
                                            <HighlightedKeywordText text={displayVal} keyword={timelineKeyword} />
                                          </span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}

                                {/* Narrative Long-Form Sections */}
                                {narrativeFields.length > 0 && (
                                  <div className="space-y-2">
                                    {narrativeFields.map((field) => {
                                      const { label: fallbackLabel, icon } = formatMedicalFieldInfo(field.key);
                                      const displayLabel = field.label || fallbackLabel;
                                      const displayVal = typeof field.value === 'object' ? JSON.stringify(field.value, null, 2) : String(field.value ?? '');
                                      return (
                                        <div
                                          key={field.key}
                                          className="rounded-xl border border-slate-200/90 bg-white p-2.5 shadow-xs space-y-1"
                                        >
                                          <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 uppercase tracking-wide">
                                            {icon && <span className="text-xs">{icon}</span>}
                                            <span>
                                              <HighlightedKeywordText text={displayLabel} keyword={timelineKeyword} />
                                            </span>
                                          </div>
                                          <p className="text-xs text-slate-800 leading-relaxed whitespace-pre-line text-left">
                                            <HighlightedKeywordText text={displayVal} keyword={timelineKeyword} />
                                          </p>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })()}
                          {/* Doctor's Advice, Recommendations, Notes & Next Follow-up */}
                          {(distilled.advice ||
                            distilled.recommendations.length > 0 ||
                            distilled.notes ||
                            distilled.followUpText) && (
                            <div className="pt-2 border-t border-slate-100 text-xs space-y-1">
                              {distilled.advice && (
                                <p className="text-slate-700 break-words whitespace-pre-line">
                                  <strong>Lời dặn:</strong>{' '}
                                  <HighlightedKeywordText text={distilled.advice} keyword={timelineKeyword} />
                                </p>
                              )}
                              {distilled.recommendations.length > 0 && (
                                <div className="text-slate-700 break-words">
                                  <strong>Khuyến nghị & theo dõi:</strong>
                                  <ul className="list-disc pl-4 mt-0.5 space-y-0.5">
                                    {distilled.recommendations.map((rec, recIdx) => (
                                      <li key={recIdx}>
                                        <HighlightedKeywordText text={rec} keyword={timelineKeyword} />
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                              {distilled.notes && (
                                <p className="text-slate-600 break-words">
                                  <strong>Ghi chú:</strong>{' '}
                                  <HighlightedKeywordText text={distilled.notes} keyword={timelineKeyword} />
                                </p>
                              )}
                              {distilled.followUpText && (
                                <div className="font-semibold text-amber-800 flex items-center gap-1.5">
                                  <Calendar className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                                  <span>
                                    Hẹn tái khám:{' '}
                                    <HighlightedKeywordText text={distilled.followUpText} keyword={timelineKeyword} />
                                  </span>
                                </div>
                              )}
                            </div>
                          )}
                            </>
                          )}
                          {hasMultipleTimelineEvents && !isEventExpanded && (
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute bottom-2 left-1/2 h-0.5 w-8 -translate-x-1/2 rounded-full bg-gradient-to-r from-transparent via-emerald-400/70 to-transparent animate-pulse"
                            >
                            </span>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            )}
            {/* VIEW 3: TRỢ LÝ AI (HEALTH CHAT ASSISTANT) */}
            {activeTab === 'assistant' && (
              <div className={`flex h-full min-h-0 w-full flex-col ${tabSlideClass}`}>
                <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white sm:rounded-2xl sm:border sm:border-slate-200/80 sm:shadow-sm">
                  {/* Toolbar tùy chỉnh mức độ cô đọng */}
                  <div className="flex items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-2 sm:px-5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Sparkles className="h-4 w-4 text-emerald-600 shrink-0" />
                      <span className="truncate text-xs font-bold text-slate-800">Trợ lý AI</span>
                      {selectedMember?.name && (
                        <span className="hidden sm:inline-block truncate max-w-[140px] rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                          {selectedMember.name}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {chatMessages.length > 0 && (
                        <button
                          type="button"
                          onClick={handleResetChat}
                          title="Bắt đầu cuộc hội thoại mới"
                          aria-label="Bắt đầu cuộc hội thoại mới"
                          className="flex h-11 items-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 shadow-2xs transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800 active:scale-95"
                        >
                          <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                          <span>Mới</span>
                        </button>
                      )}
                      <div
                        role="group"
                        aria-label="Mức độ chi tiết câu trả lời"
                        className="flex items-center gap-0.5 rounded-xl bg-slate-200/70 p-0.5"
                      >
                        <button
                          type="button"
                          onClick={() => handleDetailLevelChange('concise')}
                          className={`flex h-10 w-10 items-center justify-center rounded-lg transition active:scale-95 ${
                            assistantDetailLevel === 'concise'
                              ? 'bg-white text-emerald-700 shadow-xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                          title="Cô đọng: Trả lời súc tích, đi thẳng vào các ý chính và hành động (~80-140 từ)"
                          aria-label="Cô đọng"
                          aria-pressed={assistantDetailLevel === 'concise'}
                        >
                          <Zap className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDetailLevelChange('balanced')}
                          className={`flex h-10 w-10 items-center justify-center rounded-lg transition active:scale-95 ${
                            assistantDetailLevel === 'balanced'
                              ? 'bg-white text-emerald-700 shadow-xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                          title="Cân bằng: Mức tiêu chuẩn, giải thích vừa đủ và giải pháp thực tế (~180-260 từ)"
                          aria-label="Cân bằng"
                          aria-pressed={assistantDetailLevel === 'balanced'}
                        >
                          <Scale className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDetailLevelChange('detailed')}
                          className={`flex h-10 w-10 items-center justify-center rounded-lg transition active:scale-95 ${
                            assistantDetailLevel === 'detailed'
                              ? 'bg-white text-emerald-700 shadow-xs'
                              : 'text-slate-500 hover:text-slate-800'
                          }`}
                          title="Chi tiết: Phân tích chuyên sâu về cơ chế, hoạt chất, mức liều & dinh dưỡng toàn diện"
                          aria-label="Chi tiết"
                          aria-pressed={assistantDetailLevel === 'detailed'}
                        >
                          <BookOpenText className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  <div
                    ref={chatScrollRef}
                    role="log"
                    aria-live="polite"
                    aria-relevant="additions text"
                    aria-label="Lịch sử trò chuyện với trợ lý y tế"
                    tabIndex={0}
                    className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 focus:outline-none"
                  >
                    {chatMessages.length === 0 ? (
                      <div className="flex min-h-full flex-col items-center justify-center px-2 py-5 text-center">
                        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-600">
                          <Sparkles className="h-6 w-6" />
                        </div>
                        <p className="text-sm font-bold text-slate-800">
                          Xin chào {selectedMember?.name || 'bạn'}! Bạn muốn hỏi gì?
                        </p>
                        <div className="mt-4 flex max-w-lg flex-wrap justify-center gap-2">
                          {[
                            'Lần gần nhất khám ở đâu?',
                            'Các thuốc gần đây là gì?',
                            'Huyết áp thay đổi thế nào?',
                            'Sắp tới có lịch tái khám không?',
                            'Thiếu Vitamin D nên bổ sung thế nào?',
                          ].map((promptText) => (
                            <button
                              key={promptText}
                              type="button"
                              onClick={() => setChatInput(promptText)}
                              className="rounded-full border border-slate-200 bg-white px-3 py-2 text-[11px] font-medium text-slate-600 transition-colors hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-800"
                            >
                              {promptText}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      chatMessages.map((msg, index) => (
                        msg.role === 'user' ? (
                          <div
                            key={index}
                            className="ml-auto flex max-w-[85%] flex-col items-end sm:max-w-[75%]"
                          >
                            {Boolean(msg.attachments?.length) && (
                              <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
                                {msg.attachments?.map((att) => (
                                  <div
                                    key={att.id}
                                    className="flex items-center gap-1.5 rounded-lg border border-emerald-200/80 bg-emerald-50/90 px-2 py-1 text-xs text-emerald-900 shadow-2xs"
                                  >
                                    {att.dataUrl ? (
                                      <img src={att.dataUrl} alt={att.name} className="h-5 w-5 rounded object-cover" />
                                    ) : (
                                      <FileText className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                                    )}
                                    <span className="max-w-[130px] truncate font-medium" title={att.name}>
                                      {att.name}
                                    </span>
                                    <span className="text-[10px] text-emerald-600/80">
                                      ({Math.round(att.size / 1024)} KB)
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                            <div className="break-words rounded-2xl rounded-br-md bg-emerald-600 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-white whitespace-normal [overflow-wrap:anywhere]">
                              {renderAssistantMessage(
                                msg.text,
                                (url) => void openAssistantExternalUrl(url),
                                false,
                              )}
                            </div>
                            <div className="mt-1 flex items-center gap-1.5 px-1 text-[10px] text-slate-400">
                              {msg.source === 'voice' && (
                                <span className="inline-flex items-center gap-0.5 text-emerald-600 font-medium">
                                  <Mic className="h-3 w-3" />
                                  <span>Thoại</span>
                                </span>
                              )}
                              {msg.timestamp && <span>{msg.timestamp}</span>}
                            </div>
                          </div>
                        ) : (
                          <div
                            key={index}
                            className={`flex w-full flex-col items-start ${
                              index < chatMessages.length - 1 ? 'border-b border-slate-100 pb-4' : ''
                            }`}
                          >
                            <div className="w-full break-words text-[14px] leading-relaxed text-slate-800 whitespace-normal [overflow-wrap:anywhere]">
                              {renderAssistantMessage(
                                msg.text,
                                (url) => void openAssistantExternalUrl(url),
                                true,
                              )}
                            </div>
                            {Boolean(msg.citations?.length) && (
                              <div className="mt-2.5 flex w-full flex-wrap gap-1.5">
                                {msg.citations?.map((citation, citationIndex) => {
                                  const citationUrl = (citation as any).url || '#';
                                  return (
                                    <a
                                      key={citationUrl !== '#' ? citationUrl : (citation.recordId || citation.title + citationIndex)}
                                      href={citationUrl}
                                      {...(citationUrl !== '#' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                                      className="inline-flex max-w-full items-center gap-1 rounded-full border border-emerald-100 bg-emerald-50/50 px-2.5 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-50"
                                      aria-label={`Nguồn tham khảo ${citationIndex + 1}: ${citation.title}`}
                                    >
                                      <ExternalLink className="h-3 w-3 shrink-0" />
                                      <span className="truncate">{`[${citationIndex + 1}] ${citation.title}`}</span>
                                    </a>
                                  );
                                })}
                              </div>
                            )}
                            <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-slate-400">
                              {msg.source === 'voice' && (
                                <span className="inline-flex items-center gap-0.5 text-teal-600 font-medium">
                                  <AudioLines className="h-3 w-3" />
                                  <span>Thoại AI</span>
                                </span>
                              )}
                              {msg.timestamp && <span>{msg.timestamp}</span>}
                            </div>
                          </div>
                        )
                      ))
                    )}
                    {isChatting && chatMessages[chatMessages.length - 1]?.role !== 'assistant' && (
                      <div role="status" className="flex w-full items-center gap-2 py-2 text-xs text-slate-500">
                        <LoaderCircle className="h-4 w-4 animate-spin text-emerald-600" />
                        <span>{chatProgress || 'Trợ lý đang tổng hợp câu trả lời...'}</span>
                      </div>
                    )}
                  </div>

                  {voiceNotice && (
                    <div
                      role="status"
                      className="flex shrink-0 items-start gap-2 border-t border-amber-200 bg-amber-50/90 px-3 py-2 text-xs text-amber-900 sm:px-5"
                    >
                      <AlertTriangle className="mt-2.5 h-4 w-4 shrink-0 text-amber-600" />
                      <div className="min-w-0 flex-1 py-1.5 leading-relaxed">
                        <span>{voiceNotice}</span>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          {(voiceState === 'idle' || voiceState === 'error') &&
                            !isChatting &&
                            selectedMember &&
                            selectedProfile && (
                              <button
                                type="button"
                                onClick={() => {
                                  setVoiceNotice('');
                                  void startVoiceConversation();
                                }}
                                className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-lg border border-amber-300 bg-white px-3 text-xs font-bold text-amber-900 transition hover:bg-amber-100 active:scale-95"
                              >
                                <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                                <span>Thử kết nối lại</span>
                              </button>
                            )}
                          {canManageAiResources && isUpstreamQuotaOrTransientNotice(voiceNotice) && (
                            <button
                              type="button"
                              onClick={() => setShowAiResourcesModal(true)}
                              className="inline-flex min-h-11 items-center whitespace-nowrap px-1 font-bold text-amber-800 underline underline-offset-2 hover:text-amber-950"
                            >
                              Mở Tài nguyên AI
                            </button>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setVoiceNotice('')}
                        aria-label="Đóng thông báo thoại"
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-amber-700 hover:bg-amber-100 active:scale-95"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  )}

                  {voiceProgress && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="flex shrink-0 items-center gap-2 border-t border-sky-100 bg-sky-50/80 px-3 py-2 text-xs text-sky-800 sm:px-5"
                    >
                      <LoaderCircle className="h-4 w-4 animate-spin text-sky-600" />
                      <span>{voiceProgress}</span>
                    </div>
                  )}

                  {pendingAttachments.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 bg-slate-50/90 px-3 py-2 sm:px-5">
                      <span className="text-[11px] font-semibold text-slate-600">Đính kèm ({pendingAttachments.length}/5):</span>
                      {pendingAttachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs shadow-2xs"
                        >
                          {att.dataUrl ? (
                            <img src={att.dataUrl} alt={att.name} className="h-5 w-5 rounded object-cover" />
                          ) : (
                            <FileText className="h-4 w-4 text-emerald-600 shrink-0" />
                          )}
                          <span className="max-w-[110px] sm:max-w-[160px] truncate font-medium text-slate-700" title={att.name}>
                            {att.name}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            ({Math.round(att.size / 1024)} KB)
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemovePendingAttachment(att.id)}
                            aria-label={`Xóa đính kèm ${att.name}`}
                            className="ml-0.5 rounded-full p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 active:scale-95"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {voiceState === 'idle' || voiceState === 'error' ? (
                    <form
                      onSubmit={(e) => void handleAskAssistant(e)}
                      className="flex shrink-0 items-center gap-2 border-t border-slate-100 bg-white px-3 py-2.5 sm:px-5 sm:py-3 relative"
                    >
                      <input
                        type="file"
                        ref={chatCameraInputRef}
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        onChange={(e) => void handleChatAttachmentChange(e)}
                      />
                      <input
                        type="file"
                        ref={chatFileInputRef}
                        accept="image/*,application/pdf,text/plain,text/csv"
                        multiple
                        className="hidden"
                        onChange={(e) => void handleChatAttachmentChange(e)}
                      />

                      <div className="relative flex min-w-0 flex-1 h-11 items-center rounded-xl border border-slate-200 bg-slate-50 px-3.5 focus-within:border-emerald-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-emerald-500/15">
                        <input
                          type="text"
                          value={chatInput}
                          onChange={(e) => setChatInput(e.target.value)}
                          placeholder={pendingAttachments.length > 0 ? "Hỏi về tệp đính kèm..." : "Nhập câu hỏi..."}
                          aria-label={`Hỏi về hồ sơ sức khỏe của ${selectedMember?.name || 'thành viên'}`}
                          enterKeyHint="send"
                          disabled={isChatting}
                          className="min-w-0 flex-1 border-none bg-transparent text-base sm:text-sm text-slate-900 outline-none disabled:opacity-60"
                        />
                        <div className="relative shrink-0 ml-2">
                          <button
                            type="button"
                            onClick={() => setShowAttachmentMenu((prev) => !prev)}
                            aria-label="Đính kèm tệp tài liệu hoặc hình ảnh"
                            title="Đính kèm tệp tài liệu hoặc chụp ảnh từ camera"
                            disabled={isChatting}
                            className={`flex h-8 w-8 items-center justify-center rounded-lg transition active:scale-95 disabled:opacity-40 ${
                              pendingAttachments.length > 0
                                ? 'bg-emerald-100 text-emerald-700 font-bold'
                                : 'text-slate-400 hover:bg-slate-200/60 hover:text-slate-700'
                            }`}
                          >
                            <Paperclip className="h-4 w-4" />
                            {pendingAttachments.length > 0 && (
                              <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-600 text-[8px] font-bold text-white">
                                {pendingAttachments.length}
                              </span>
                            )}
                          </button>

                          {showAttachmentMenu && (
                            <div className="absolute right-0 bottom-full mb-2 w-52 rounded-2xl border border-slate-200 bg-white py-2 shadow-xl z-50">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowAttachmentMenu(false);
                                  chatCameraInputRef.current?.click();
                                }}
                                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 transition"
                              >
                                <Camera className="h-4 w-4 text-emerald-600 shrink-0" />
                                <span>Chụp ảnh từ Camera</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setShowAttachmentMenu(false);
                                  chatFileInputRef.current?.click();
                                }}
                                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 transition"
                              >
                                <FolderOpen className="h-4 w-4 text-emerald-600 shrink-0" />
                                <span>Chọn tệp hoặc ảnh</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void startVoiceConversation()}
                        aria-label="Gọi thoại 2 chiều với Trợ lý AI"
                        title="Trò chuyện thoại 2 chiều trực tiếp với Trợ lý AI"
                        disabled={isChatting || !selectedMember || !selectedProfile}
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
                          chatInput.trim() || pendingAttachments.length > 0
                            ? 'border border-slate-200 bg-slate-50 text-emerald-700 hover:bg-emerald-50'
                            : 'bg-emerald-600 text-white shadow-sm hover:bg-emerald-700'
                        }`}
                      >
                        <AudioLines className="h-5 w-5" />
                      </button>

                      {isChatting ? (
                        <button
                          type="button"
                          onClick={handleStopChat}
                          aria-label="Dừng trả lời"
                          title="Dừng trả lời"
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-600 text-white shadow-sm transition hover:bg-rose-700 active:scale-95"
                        >
                          <Square className="h-4 w-4 fill-current" />
                        </button>
                      ) : (
                        <button
                          type="submit"
                          aria-label="Gửi câu hỏi"
                          disabled={!chatInput.trim() && pendingAttachments.length === 0}
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
                            chatInput.trim() || pendingAttachments.length > 0
                              ? 'bg-emerald-600 text-white shadow-sm hover:bg-emerald-700'
                              : 'border border-slate-200 bg-slate-100 text-slate-400'
                          }`}
                        >
                          <Send className="h-4 w-4" />
                        </button>
                      )}
                    </form>
                  ) : (
                    <div
                      role="region"
                      aria-label="Điều khiển cuộc gọi thoại 2 chiều"
                      className="flex shrink-0 items-center justify-between gap-2 border-t border-emerald-100 bg-emerald-50/40 px-3 py-2.5 sm:px-5 sm:py-3"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
                          <span
                            className={`absolute inset-0 rounded-full transition-transform duration-150 ${
                              voiceAudioLevel > 0.45
                                ? 'scale-125'
                                : voiceAudioLevel > 0.15
                                  ? 'scale-110'
                                  : 'scale-100'
                            } ${
                              voiceState === 'speaking'
                                ? 'bg-emerald-400/25'
                                : voiceState === 'listening'
                                  ? 'bg-teal-400/20'
                                  : 'bg-slate-300/20'
                            }`}
                          />
                          <div
                            className={`relative flex h-10 w-10 items-center justify-center rounded-full text-white shadow-xs ${
                              voiceState === 'connecting'
                                ? 'bg-amber-500'
                                : voiceState === 'muted'
                                  ? 'bg-slate-400'
                                  : 'bg-emerald-600'
                            }`}
                          >
                            {voiceState === 'connecting' ? (
                              <LoaderCircle className="h-5 w-5 animate-spin" />
                            ) : voiceState === 'muted' ? (
                              <MicOff className="h-4 w-4" />
                            ) : (
                              <AudioLines className="h-5 w-5" />
                            )}
                          </div>
                        </div>

                        {voiceMicMode === 'push_to_talk' ? (
                          <button
                            type="button"
                            onPointerDown={handlePttStart}
                            onPointerUp={handlePttEnd}
                            onPointerCancel={handlePttEnd}
                            onPointerLeave={handlePttEnd}
                            onKeyDown={(e) => {
                              if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
                                e.preventDefault();
                                handlePttStart();
                              }
                            }}
                            onKeyUp={(e) => {
                              if (e.key === ' ' || e.key === 'Enter') {
                                e.preventDefault();
                                handlePttEnd();
                              }
                            }}
                            disabled={voiceState === 'connecting' || isVoiceMuted}
                            className={`flex h-11 min-w-0 flex-1 select-none items-center justify-center gap-2 rounded-xl px-3 text-xs font-bold transition active:scale-[0.98] disabled:opacity-50 ${
                              isPttPressed
                                ? 'bg-emerald-700 text-white shadow-sm ring-2 ring-emerald-400/50'
                                : 'bg-white text-emerald-800 border border-emerald-200 hover:bg-emerald-50'
                            }`}
                          >
                            <Mic className="h-4 w-4 shrink-0" />
                            <span className="truncate">
                              {voiceState === 'connecting'
                                ? 'Đang kết nối...'
                                : isPttPressed
                                  ? 'Đang thu giọng nói...'
                                  : voiceState === 'speaking'
                                    ? 'Giữ để ngắt & nói'
                                    : 'Nhấn giữ để nói'}
                            </span>
                          </button>
                        ) : (
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-bold text-slate-800">
                              {voiceState === 'connecting'
                                ? 'Đang kết nối thoại...'
                                : voiceState === 'speaking'
                                  ? 'Trợ lý đang trả lời...'
                                  : voiceState === 'muted'
                                    ? 'Micro đang tạm tắt'
                                    : 'Đang lắng nghe bạn nói'}
                            </p>
                            <p className="truncate text-[11px] text-slate-500">
                              {voiceState === 'speaking'
                                ? 'Nói chen bất cứ lúc nào để ngắt lời'
                                : 'Rảnh tay 2 chiều'}
                            </p>
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {voiceState === 'speaking' && (
                          <button
                            type="button"
                            onClick={() => voiceControllerRef.current?.interruptPlayback()}
                            aria-label="Ngắt tiếng AI"
                            title="Ngắt tiếng AI ngay"
                            className="flex h-11 w-11 items-center justify-center rounded-xl border border-amber-300 bg-amber-50 text-amber-700 transition hover:bg-amber-100 active:scale-95"
                          >
                            <VolumeX className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleToggleVoiceMute}
                          disabled={voiceState === 'connecting'}
                          aria-label={isVoiceMuted ? 'Bật micro' : 'Tắt micro'}
                          aria-pressed={isVoiceMuted}
                          title={isVoiceMuted ? 'Bật micro' : 'Tắt micro'}
                          className={`flex h-11 w-11 items-center justify-center rounded-xl border transition active:scale-95 disabled:opacity-50 ${
                            isVoiceMuted
                              ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100'
                              : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {isVoiceMuted ? (
                            <MicOff className="h-4 w-4" />
                          ) : (
                            <Mic className="h-4 w-4" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={handleToggleVoiceMicMode}
                          title={
                            voiceMicMode === 'hands_free'
                              ? 'Chế độ Rảnh tay 2 chiều — Chạm để chuyển sang Nhấn giữ để nói'
                              : 'Chế độ Nhấn giữ để nói — Chạm để chuyển sang Rảnh tay 2 chiều'
                          }
                          aria-label={
                            voiceMicMode === 'hands_free'
                              ? 'Chuyển sang chế độ nhấn giữ để nói'
                              : 'Chuyển sang chế độ rảnh tay 2 chiều'
                          }
                          className={`flex h-11 w-11 items-center justify-center rounded-xl border transition active:scale-95 shadow-2xs ${
                            voiceMicMode === 'hands_free'
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/70'
                              : 'border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100/70'
                          }`}
                        >
                          {voiceMicMode === 'hands_free' ? (
                            <AudioLines className="h-5 w-5" />
                          ) : (
                            <Hand className="h-5 w-5" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={stopVoiceConversation}
                          aria-label="Kết thúc cuộc gọi thoại"
                          title="Kết thúc cuộc gọi"
                          className="flex h-11 w-11 items-center justify-center rounded-xl bg-rose-600 text-white shadow-xs transition hover:bg-rose-700 active:scale-95"
                        >
                          <PhoneOff className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </div>
            )}
            {/* VIEW 4: GIA ĐÌNH (FAMILY MEMBERS) */}
            {activeTab === 'family' && (
              <div className={`max-w-3xl mx-auto space-y-4 ${tabSlideClass}`}>
                <div className="rounded-3xl border border-slate-200/80 bg-white p-5 sm:p-6 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                      <Users className="w-5 h-5 text-emerald-600" />
                      <span>Hồ sơ thành viên ({realMembers.length})</span>
                    </h3>
                    {isWorkspaceAdmin && driveAuthorized && hasRemoteWorkspace && (
                      <button
                        type="button"
                        disabled={isLoading || isSyncing}
                        onClick={async () => {
                          const activeWorkspace = workspaceRef.current;
                          if (!activeWorkspace) return;
                          setIsLoading(true);
                          showToast('Đang kiểm tra và đồng bộ lại quyền truy cập Drive/Firestore cho tất cả thành viên...', 'info');
                          try {
                            await syncHealthWorkspaceMemberAssignments(activeWorkspace);
                            const assignments = await listHealthWorkspaceAssignments(activeWorkspace.rootFolderId);
                            const expectedEmails = new Set([
                              activeWorkspace.family.adminEmail.trim().toLowerCase(),
                              ...activeWorkspace.family.members
                                .map((member) => member.email.trim().toLowerCase())
                                .filter(Boolean),
                            ]);
                            const publishedEmails = new Set(
                              assignments.map((assignment) => assignment.memberEmail.trim().toLowerCase()),
                            );
                            const missingEmails = [...expectedEmails].filter((email) => !publishedEmails.has(email));
                            const adminRecord = assignments.find(
                              (assignment) =>
                                assignment.memberEmail.trim().toLowerCase() === activeWorkspace.family.adminEmail.trim().toLowerCase() &&
                                assignment.role === 'ADMIN' &&
                                assignment.migrationComplete,
                            );
                            if (!adminRecord || missingEmails.length > 0) {
                              throw new Error(
                                `Firestore chưa xác nhận đủ bản ghi quyền${missingEmails.length ? ` cho: ${missingEmails.join(', ')}` : ''}. Kiểm tra Rules đã deploy đúng database chưa.`,
                              );
                            }
                            showToast('Đã đồng bộ quyền truy cập thành công!', 'success');
                          } catch (error) {
                            const msg = error instanceof Error ? error.message : 'Lỗi đồng bộ quyền.';
                            console.error('[Sync] Lỗi đồng bộ:', error);
                            setErrorMessage(msg);
                          } finally {
                            setIsLoading(false);
                          }
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold text-[11px] transition-all active:scale-95 disabled:opacity-50"
                      >
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>Đồng bộ quyền truy cập</span>
                      </button>
                    )}
                  </div>
                  {duplicateMemberPairs.length > 0 && (
                    <div className="mb-4 space-y-2.5">
                      {duplicateMemberPairs.map((pair) => {
                        const primaryCount = profiles[pair.primary.id]?.timeline?.length || 0;
                        const duplicateCount = profiles[pair.duplicate.id]?.timeline?.length || 0;
                        const isMergingThis = mergingDuplicatePairId === pair.id;
                        return (
                          <div
                            key={pair.id}
                            className="rounded-2xl border-2 border-amber-300 bg-amber-50/90 p-3.5 sm:p-4 space-y-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-start gap-2.5 min-w-0">
                                <GitMerge className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                                <div className="min-w-0">
                                  <p className="text-xs sm:text-sm font-black text-amber-950">
                                    Phát hiện 2 hồ sơ có thể là cùng một người
                                  </p>
                                  <p className="text-[11px] font-semibold text-amber-800 mt-0.5">
                                    {pair.reason}
                                  </p>
                                </div>
                              </div>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                              <div className="rounded-xl border border-emerald-200 bg-white px-3 py-2">
                                <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700">
                                  Giữ làm hồ sơ chính
                                </span>
                                <p className="font-bold text-slate-900 truncate mt-0.5">{pair.primary.name}</p>
                                <p className="text-[11px] text-slate-500 truncate">
                                  {[pair.primary.email, `${primaryCount} hồ sơ`].filter(Boolean).join(' · ')}
                                </p>
                              </div>
                              <div className="rounded-xl border border-amber-200 bg-white/80 px-3 py-2">
                                <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-700">
                                  Sẽ gộp & xóa bản thừa
                                </span>
                                <p className="font-bold text-slate-900 truncate mt-0.5">{pair.duplicate.name}</p>
                                <p className="text-[11px] text-slate-500 truncate">
                                  {[pair.duplicate.email, `${duplicateCount} hồ sơ`].filter(Boolean).join(' · ')}
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              <button
                                type="button"
                                disabled={isMergingThis || isLoading}
                                onClick={() => void handleMergeFamilyMembers(pair.primary, pair.duplicate, pair.id)}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3.5 py-2 text-xs font-bold text-white shadow-xs transition-colors disabled:opacity-50"
                              >
                                {isMergingThis ? (
                                  <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <GitMerge className="w-3.5 h-3.5" />
                                )}
                                <span>Gộp thành 1 hồ sơ</span>
                              </button>
                              <button
                                type="button"
                                disabled={isMergingThis || isLoading}
                                onClick={() => void handleMergeFamilyMembers(pair.duplicate, pair.primary, pair.id)}
                                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 transition-colors disabled:opacity-50"
                              >
                                <span>Giữ "{pair.duplicate.name}"</span>
                              </button>
                              <button
                                type="button"
                                disabled={isMergingThis}
                                onClick={() =>
                                  setDismissedDuplicatePairIds((prev) =>
                                    prev.includes(pair.id) ? prev : [...prev, pair.id],
                                  )
                                }
                                className="ml-auto rounded-xl px-2.5 py-2 text-xs font-semibold text-slate-500 hover:bg-amber-100/70 hover:text-slate-700 transition-colors disabled:opacity-50"
                              >
                                Không phải trùng
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div className="divide-y divide-slate-100">
                    {realMembers.map((m) => {
                      const prof = profiles[m.id];
                      const genderLabel = m.gender === 'male' ? 'Nam' : m.gender === 'female' ? 'Nữ' : m.gender === 'other' ? 'Khác' : '';
                      const birthDateStr = m.birthDate ? formatDateVN(m.birthDate) : '';
                      const age = m.birthDate ? Math.max(0, new Date().getFullYear() - new Date(m.birthDate).getFullYear()) : null;
                      const subInfo = [
                        genderLabel,
                        birthDateStr ? `Sinh ${birthDateStr}${age !== null ? ` (${age} tuổi)` : ''}` : '',
                        `${prof?.timeline?.length || 0} hồ sơ`,
                      ].filter(Boolean).join(' · ');
                      return (
                        <div
                          key={m.id}
                          className="py-3.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 text-xs"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-10 h-10 rounded-2xl bg-emerald-100 text-emerald-800 font-bold flex items-center justify-center text-sm shrink-0">
                              {m.name.charAt(0)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <p className="font-bold text-slate-900 text-sm">{m.name}</p>
                                {getWorkspaceMemberRole(m, workspace?.family.adminEmail) === 'Admin' ? (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-black text-white bg-emerald-600 px-1.5 py-0.5 rounded shadow-sm uppercase tracking-tighter">
                                    <ShieldCheck className="w-2.5 h-2.5" />
                                    <span>Admin</span>
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-bold text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                                    Member
                                  </span>
                                )}
                                {m.email && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200/60">
                                    <Mail className="w-3 h-3 text-emerald-600 shrink-0" />
                                    <span>{m.email}</span>
                                  </span>
                                )}
                              </div>
                              <p className="text-slate-500 mt-0.5">
                                {subInfo}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 shrink-0 ml-auto sm:ml-0">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedMemberId(m.id);
                                setActiveTab('timeline');
                              }}
                              className="px-3 py-1.5 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 font-bold text-xs"
                            >
                              Mở hồ sơ
                            </button>
                            {isWorkspaceAdmin && driveAuthorized && (
                              <button
                                type="button"
                                disabled={isLoading || isSavingMember}
                                onClick={() => setEditingMember(m)}
                                aria-label={`Chỉnh sửa thông tin của ${m.name}`}
                                title="Chỉnh sửa thông tin thành viên"
                                className="p-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                            )}
                            {((isWorkspaceAdmin &&
                              m.email?.trim().toLowerCase() !== workspace?.family.adminEmail?.trim().toLowerCase()) ||
                              (!isWorkspaceAdmin &&
                               (userEmail || getSignedInGoogleEmail()) &&
                               m.email?.trim().toLowerCase() === (userEmail || getSignedInGoogleEmail())?.trim().toLowerCase())) && (
                              <button
                                type="button"
                                disabled={isLoading}
                                onClick={() => void handleDeleteFamilyMember(m)}
                                aria-label={`Xóa vĩnh viễn hồ sơ của ${m.name}`}
                                title={isWorkspaceAdmin ? "Xóa vĩnh viễn thành viên và dữ liệu Drive" : "Xóa hồ sơ bản thân khỏi gia đình"}
                                className="p-2 rounded-xl border border-rose-200 text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  {/* Add Member Form */}
                  <form
                    onSubmit={(e) => void handleAddMember(e)}
                    className="mt-6 pt-5 border-t border-slate-100 space-y-4"
                  >
                    <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wide flex items-center gap-1.5">
                      <UserPlus className="w-4 h-4 text-emerald-600" />
                      <span>Thêm thành viên mới</span>
                    </h4>
                    
                    <div className="grid gap-3 sm:grid-cols-2">
                      {/* 1. Họ và tên */}
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Họ và tên *
                        </label>
                        <input
                          type="text"
                          required
                          value={newMemberName}
                          onChange={(e) => setNewMemberName(e.target.value)}
                          placeholder="Họ và tên thành viên..."
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-slate-900 bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                        />
                      </div>
                      {/* 2. Ngày tháng năm sinh */}
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Ngày tháng năm sinh
                        </label>
                        <DatePickerVN
                          value={newMemberBirthDate}
                          onChange={(val) => setNewMemberBirthDate(val)}
                        />
                      </div>
                      {/* 3. Giới tính */}
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Giới tính
                        </label>
                        <select
                          value={newMemberGender}
                          onChange={(e) =>
                            setNewMemberGender(e.target.value as 'male' | 'female' | 'other')
                          }
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-slate-900 bg-white font-medium focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                        >
                          <option value="male">Nam</option>
                          <option value="female">Nữ</option>
                          <option value="other">Khác</option>
                        </select>
                      </div>
                      {/* 4. Địa chỉ Gmail */}
                      <div>
                        <label className="block text-[11px] font-bold text-slate-600 mb-1">
                          Địa chỉ Gmail
                        </label>
                        <input
                          type="email"
                          value={newMemberEmail}
                          onChange={(e) => setNewMemberEmail(e.target.value)}
                          placeholder="nguoithan@gmail.com"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-xs sm:text-sm text-slate-900 bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                        />
                      </div>
                    </div>
                    {/* Nút Tạo hồ sơ */}
                    <button
                      type="submit"
                      disabled={isAddingMember || !newMemberName.trim()}
                      className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs active:scale-[0.98] transition-all disabled:opacity-50"
                    >
                      {isAddingMember ? (
                        <LoaderCircle className="w-4 h-4 animate-spin" />
                      ) : (
                        <UserPlus className="w-4 h-4" />
                      )}
                      <span>Tạo hồ sơ</span>
                    </button>
                  </form>
                </div>
              </div>
            )}
          </>
        )}
          {activeTab !== 'assistant' &&
            (Boolean(queueStatus) ||
              Boolean(uploadNotice) ||
              (!trackerState.isOpen && ocrRecoveryJobs.some((job) => job.status !== 'processing'))) && (
              <div className="h-36 shrink-0" aria-hidden="true" />
            )}
        </div>
      </main>
      {/* 2. BOTTOM TAB BAR (Docked flex footer so main content always scrolls completely above it) */}
      <nav className="relative z-40 shrink-0 w-full bg-white/95 backdrop-blur-md border-t border-slate-200/90 safe-area-bottom shadow-lg">
        <div className="max-w-md md:max-w-xl mx-auto grid grid-cols-5 items-center h-16 px-2">
          <button
            type="button"
            onClick={() => setActiveTab('overview')}
            className={`min-h-[44px] flex flex-col items-center justify-center transition-all ${
              activeTab === 'overview'
                ? 'text-emerald-700 font-bold scale-105'
                : 'text-slate-400 hover:text-slate-600'
            }`}
          >
            <LayoutGrid className="w-5 h-5" />
            <span className="text-[10px] mt-1 tracking-tight">Tổng quan</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('timeline')}
            className={`min-h-[44px] flex flex-col items-center justify-center transition-all ${
              activeTab === 'timeline'
                ? 'text-emerald-700 font-bold scale-105'
                : 'text-slate-400 hover:text-slate-600'
            }`}
          >
            <FolderHeart className="w-5 h-5" />
            <span className="text-[10px] mt-1 tracking-tight">Hồ sơ</span>
          </button>
          {/* Center Upload Button (+) */}
          <div className="flex items-center justify-center">
            <button
              type="button"
              onClick={handleQuickActionTrigger}
              className="w-12 h-12 rounded-full bg-gradient-to-tr from-emerald-600 to-teal-500 text-white flex items-center justify-center shadow-lg shadow-emerald-600/30 active:scale-95 transition-transform"
              title="Thêm hồ sơ mới"
            >
              <Plus className="w-6 h-6 stroke-[2.5]" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('assistant')}
            className={`min-h-[44px] flex flex-col items-center justify-center transition-all ${
              activeTab === 'assistant'
                ? 'text-emerald-700 font-bold scale-105'
                : 'text-slate-400 hover:text-slate-600'
            }`}
          >
            <Sparkles className="w-5 h-5" />
            <span className="text-[10px] mt-1 tracking-tight">Trợ lý AI</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('family')}
            className={`min-h-[44px] flex flex-col items-center justify-center transition-all ${
              activeTab === 'family'
                ? 'text-emerald-700 font-bold scale-105'
                : 'text-slate-400 hover:text-slate-600'
            }`}
          >
            <Users className="w-5 h-5" />
            <span className="text-[10px] mt-1 tracking-tight">Gia đình</span>
          </button>
        </div>
      </nav>
      {/* Hidden File Input for Image/PDF Document Upload */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.pdf"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files || []);
          event.currentTarget.value = '';
          if (files.length === 0) return;
          void stageFilesAndStart(files, pickedMemberIdForBatchRef.current);
        }}
      />
      {/* Global Floating Upload / OCR Queue Progress Card (rendered outside <main> scroll container) */}
      {queueStatus && (
        <div className="fixed bottom-20 left-4 right-4 z-[55] max-w-lg mx-auto bg-white/95 backdrop-blur-xl shadow-2xl rounded-3xl border border-emerald-100 overflow-hidden transition-all">
          <div className="p-4 flex flex-col gap-3">
            {/* Header Row */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0 border border-emerald-100">
                  <RefreshCw className="w-5 h-5 animate-spin" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-extrabold text-sm sm:text-base text-slate-900 tracking-tight truncate">
                    Đang xử lý
                  </h3>
                  <p className="text-xs text-slate-700 font-semibold truncate mt-0.5">
                    {trackerState.file?.name || 'Tệp tài liệu'}
                  </p>
                  {trackerState.progressMessage && (
                    <p className="text-[11px] text-slate-500 font-medium truncate">
                      {trackerState.progressMessage}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCancelBatchQueue}
                className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs transition-all shadow-sm active:scale-95 shrink-0 cursor-pointer"
              >
                Dừng xử lý
              </button>
            </div>
            {/* Status Details Row */}
            <div className="grid grid-cols-2 gap-2 py-1.5 px-3 bg-slate-50 rounded-2xl border border-slate-200 text-[11px]">
              <div className="text-slate-600 font-medium truncate">
                <span className="text-slate-500 font-normal">Tài liệu: </span>
                <span className="text-emerald-700 font-bold tabular-nums">
                  {queueStatus.current}/{queueStatus.total}
                </span>
              </div>
              <div className="text-slate-600 font-medium truncate text-right">
                <span className="text-slate-500 font-normal">Tiếp theo: </span>
                <span className="text-slate-800 font-semibold truncate">
                  {uploadQueue[0]?.name || sourceQueue[0]?.source.fileName || 'Hoàn tất...'}
                </span>
              </div>
            </div>
            {/* Progress Bar Section */}
            <div className="space-y-1.5 pt-0.5">
              <div className="flex items-center justify-between gap-2 text-[10px] font-black uppercase tracking-widest text-slate-500 px-0.5">
                <span>TIẾN ĐỘ TỔNG QUÁT</span>
                <span className="flex items-center gap-2 shrink-0 normal-case tracking-normal">
                  <span
                    className="inline-flex items-center gap-1 text-slate-600 font-semibold"
                    aria-label={`Thời gian xử lý: ${queueElapsedSeconds} giây`}
                  >
                    <Clock className="w-3 h-3" />
                    {queueElapsedSeconds} giây
                  </span>
                  <span className="text-emerald-700 font-extrabold text-xs">
                    {Math.min(99, Math.round(((queueStatus.current - 1 + (trackerState.progressPercent || 0) / 100) / queueStatus.total) * 100))}%
                  </span>
                </span>
              </div>
              <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden flex gap-1 p-0.5 border border-slate-200">
                {Array.from({ length: queueStatus.total }).map((_, i) => {
                  const isDone = i < queueStatus.current - 1;
                  const isCurrent = i === queueStatus.current - 1;
                  const currentProgress = trackerState.progressPercent || 20;
                  return (
                    <div key={i} className="h-full flex-1 bg-slate-200 rounded-full overflow-hidden relative">
                      {isDone && <div className="h-full w-full bg-emerald-500 rounded-full" />}
                      {isCurrent && (
                        <div
                          className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 rounded-full transition-all duration-300 animate-pulse"
                          style={{ width: `${Math.min(100, Math.max(10, currentProgress))}%` }}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="bg-slate-50 px-4 py-1.5 border-t border-slate-100">
            <p className="text-[10px] text-slate-500 text-center font-medium">
              Tự động lưu vào Dòng thời gian sau khi xong · Tối đa {getOcrParallelLimits().maxParallelFiles} tài liệu xử lý song song ({getOcrParallelLimits().keyCount} API key đã cấu hình; tối đa 6 yêu cầu Gemini cùng lúc).
            </p>
          </div>
        </div>
      )}
      {uploadNotice && !queueStatus && (
        <div
          role={uploadNotice.type === 'error' ? 'alert' : 'status'}
          className={`fixed bottom-20 left-4 right-4 z-[56] max-w-lg mx-auto rounded-2xl border p-3.5 shadow-xl backdrop-blur-md ${
            uploadNotice.type === 'error'
              ? 'border-rose-200 bg-rose-50/95 text-rose-950'
              : 'border-sky-200 bg-sky-50/95 text-sky-950'
          }`}
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                uploadNotice.type === 'error' ? 'text-rose-600' : 'text-sky-600'
              }`}
            />
            <div className="flex-1 min-w-0 space-y-2">
              <p className="text-xs font-semibold leading-relaxed">{uploadNotice.message}</p>
              {uploadNotice.needsDriveConnect && (
                <button
                  type="button"
                  onClick={() => {
                    setUploadNotice(null);
                    onConnectDrive();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-[11px] font-bold text-white shadow-2xs active:scale-95 transition-all"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Kết nối Google Drive</span>
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => setUploadNotice(null)}
              aria-label="Đóng thông báo tải tài liệu"
              className="p-1 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-white/60 transition-colors shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
      {!trackerState.isOpen && visibleRecoveryJobs.length > 0 && (
        <div
          className={`fixed ${queueStatus || uploadNotice ? 'bottom-56' : 'bottom-20'} left-4 right-4 z-[54] max-w-md mx-auto rounded-2xl border border-amber-200 bg-amber-50/95 p-3 shadow-xl`}
        >
          <div className="mb-2 flex items-center gap-2 text-xs font-bold text-amber-900">
            <AlertCircle className="h-4 w-4" />
            Cần xử lý lại ({visibleRecoveryJobs.length})
          </div>
          <div className="max-h-36 space-y-2 overflow-y-auto">
            {visibleRecoveryJobs.map((job) => {
              const member = realMembers.find((candidate) =>
                profiles[candidate.id]?.sources.some((source) => source.driveFileId === job.driveFileId),
              );
              const source = member
                ? profiles[member.id]?.sources.find((item) => item.driveFileId === job.driveFileId)
                : undefined;
              const displayName = job.fileName || source?.fileName || 'Tài liệu y tế';
              return (
                <div key={job.driveFileId} className="flex items-center justify-between gap-2 rounded-xl bg-white/80 p-2">
                  <div className="min-w-0">
                    <span className="block truncate text-[11px] font-semibold text-slate-800">
                      {displayName}
                    </span>
                    <span className="block text-[10px] text-slate-500 truncate">
                      {job.status === 'needs_review'
                        ? 'Chưa rõ chủ thể — cần chọn thành viên'
                        : `${member ? `${member.name} · ` : ''}Dừng ở ${job.progressPercent}%`}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={!member || isUploading || Boolean(queueStatus)}
                      onClick={() => void resumeInterruptedOcr(job)}
                      className="rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[10px] font-bold text-white disabled:opacity-50"
                    >
                      OCR lại
                    </button>
                    <button
                      type="button"
                      onClick={() => forgetOcrRecoveryJob(job.driveFileId)}
                      className="text-[10px] font-semibold text-slate-500 hover:text-rose-600"
                    >
                      Ẩn
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {/* Quick Action Sheet Modal */}
      {showQuickActionModal && (() => {
        const quickTarget = resolveQuickActionTargetLabel(pickedMemberIdForBatch, realMembers);
        return (
          <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/50 backdrop-blur-xs p-3 animate-in fade-in duration-150"
            onClick={() => {
              setShowQuickActionModal(false);
              updatePickedMemberIdForBatch(undefined);
            }}
          >
            <div
              className="w-full max-w-sm bg-white rounded-3xl p-4 sm:p-5 shadow-2xl space-y-3.5 animate-in slide-in-from-bottom duration-200"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-10 h-1 bg-slate-200 rounded-full mx-auto" />
              <div className="text-center space-y-1.5">
                <h3 className="text-base font-extrabold text-slate-900">
                  Nhập tài liệu
                </h3>
                <div
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${
                    quickTarget.isAutoDetect
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/70'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {quickTarget.isAutoDetect ? (
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <User className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate max-w-[220px]">{quickTarget.label}</span>
                </div>
              </div>

              <div className="flex items-center justify-center gap-3.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setShowQuickActionModal(false);
                    void handleSingleShotCapture(true);
                  }}
                  aria-label="Chụp 1 trang"
                  title="Chụp 1 trang"
                  className="w-[68px] h-[68px] rounded-[18px] bg-emerald-50/90 hover:bg-emerald-100 active:scale-95 border-2 border-emerald-200/80 flex items-center justify-center transition-all shadow-2xs shrink-0"
                >
                  <svg viewBox="0 0 56 56" className="w-14 h-14" aria-hidden="true">
                    <rect x="15" y="6" width="26" height="31" rx="4" fill="#d1fae5" stroke="#10b981" strokeWidth="2.2" />
                    <path d="M21 13h14M21 18h9" stroke="#059669" strokeWidth="2.2" strokeLinecap="round" />
                    <path d="M20 22l2.4-4.5h11.2L36 22z" fill="#059669" />
                    <rect x="9" y="21" width="38" height="27" rx="6.5" fill="#059669" />
                    <circle cx="28" cy="34.5" r="7.2" fill="none" stroke="#ffffff" strokeWidth="2.6" />
                    <circle cx="28" cy="34.5" r="2.6" fill="#ffffff" />
                    <circle cx="39.5" cy="27.5" r="1.8" fill="#ffffff" />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowQuickActionModal(false);
                    void handleMultiShotCapture(true);
                  }}
                  aria-label="Chụp nhiều trang"
                  title="Chụp nhiều trang"
                  className="w-[68px] h-[68px] rounded-[18px] bg-teal-50/90 hover:bg-teal-100 active:scale-95 border-2 border-teal-200/80 flex items-center justify-center transition-all shadow-2xs shrink-0"
                >
                  <svg viewBox="0 0 56 56" className="w-14 h-14" aria-hidden="true">
                    <rect x="21" y="4" width="24" height="28" rx="4" fill="#99f6e4" stroke="#0d9488" strokeWidth="1.8" />
                    <rect x="16" y="7" width="25" height="29" rx="4" fill="#ccfbf1" stroke="#0d9488" strokeWidth="2" />
                    <rect x="11" y="10" width="26" height="29" rx="4" fill="#f0fdfa" stroke="#0f766e" strokeWidth="2.2" />
                    <path d="M20 22l2.4-4.5h11.2L36 22z" fill="#0f766e" />
                    <rect x="9" y="21" width="38" height="27" rx="6.5" fill="#0f766e" />
                    <circle cx="28" cy="34.5" r="7.2" fill="none" stroke="#ffffff" strokeWidth="2.6" />
                    <circle cx="28" cy="34.5" r="2.6" fill="#ffffff" />
                    <circle cx="39.5" cy="27.5" r="1.8" fill="#ffffff" />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowQuickActionModal(false);
                    setIsFileTriggerActive(false);
                    setIsCameraTriggerActive(false);
                    fileInputRef.current?.click();
                  }}
                  aria-label="Chọn ảnh hoặc PDF từ bộ nhớ"
                  title="Chọn ảnh hoặc PDF từ bộ nhớ"
                  className="w-[68px] h-[68px] rounded-[18px] bg-slate-100/90 hover:bg-slate-200/80 active:scale-95 border-2 border-slate-200/90 flex items-center justify-center transition-all shadow-2xs shrink-0"
                >
                  <svg viewBox="0 0 56 56" className="w-14 h-14" aria-hidden="true">
                    <path
                      d="M17 7h15l8 8v21a2 2 0 0 1-2 2H17a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z"
                      fill="#ffffff"
                      stroke="#334155"
                      strokeWidth="2.4"
                      strokeLinejoin="round"
                    />
                    <path d="M32 7v8h8" fill="none" stroke="#334155" strokeWidth="2.4" strokeLinejoin="round" />
                    <path d="M27.5 29V18.5m0 0l-4 4m4-4l4 4" fill="none" stroke="#059669" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
                    <rect x="8" y="34" width="40" height="15" rx="4.5" fill="#1e293b" />
                    <path d="M14 41.5h13" stroke="#64748b" strokeWidth="2.4" strokeLinecap="round" />
                    <circle cx="34.5" cy="41.5" r="1.8" fill="#94a3b8" />
                    <circle cx="40.5" cy="41.5" r="1.8" fill="#34d399" />
                  </svg>
                </button>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowQuickActionModal(false);
                  updatePickedMemberIdForBatch(undefined);
                }}
                className="w-full py-2 text-center text-xs font-bold text-slate-400 hover:text-slate-600"
              >
                Hủy
              </button>
            </div>
          </div>
        );
      })()}
      {(() => {
        const multiShotTarget = resolveQuickActionTargetLabel(pickedMemberIdForBatch, realMembers);
        return (
          <MultiPageCaptureModal
            isOpen={showMultiShotModal}
            pages={multiShotPages}
            targetLabel={multiShotTarget.label}
            isAutoDetect={multiShotTarget.isAutoDetect}
            isCapturing={isCapturingMultiShot}
            isFinalizing={isFinalizingMultiShot}
            onCaptureNext={() => void handleMultiShotCapture(true)}
            onRemovePage={handleRemoveMultiShotPage}
            onMovePage={handleMoveMultiShotPage}
            onComplete={() => void handleFinalizeMultiShot()}
            onCancel={handleCancelMultiShot}
          />
        );
      })()}
      {/* Digitization Progress Tracker Modal */}
      {trackerMember && (
        <DigitizationProgressTrackerModal
          isOpen={trackerState.isOpen}
          file={trackerState.file}
          member={trackerMember}
          step={trackerState.step}
          progressPercent={trackerState.progressPercent}
          progressMessage={trackerState.progressMessage}
          driveFile={trackerState.driveFile}
          modelUsed={trackerState.modelUsed}
          partialExtracted={trackerState.partialExtracted}
          error={trackerState.error}
          onReview={() => {
            if (trackerState.driveFile) {
              setDigitizationDraft({
                source: trackerState.driveFile,
                extracted: trackerState.partialExtracted,
                contentIndexPages: [],
                contentIndexComplete: false,
              });
            }
            setTrackerState((prev) => ({ ...prev, isOpen: false }));
          }}
          onRetry={() => {
            void retryDigitization();
          }}
          onManualEntry={() => {
            if (trackerState.driveFile) {
              setDigitizationDraft({
                source: trackerState.driveFile,
                extracted: trackerState.partialExtracted,
                contentIndexPages: [],
                contentIndexComplete: false,
              });
            }
            setTrackerState((prev) => ({ ...prev, isOpen: false }));
          }}
          onCancel={handleCancelActiveOcr}
          onClose={() => {
            if (trackerState.step !== 'completed' && trackerState.step !== 'error') {
              handleCancelActiveOcr();
              return;
            }
            const isError = trackerState.step === 'error';
            const closedContext = trackerState.queueContext;
            setTrackerState((prev) => ({ ...prev, isOpen: false }));
            if (isError && closedContext) {
              processNextInQueue(closedContext);
            }
          }}
        />
      )}
      {/* Digitization Review Modal */}
      {identityResolutionDraft && (
        <UnresolvedSubjectModal
          fileName={identityResolutionDraft.source.name}
          isSaving={isCreatingSubjectMember}
          error={digitizationError}
          onDismissError={() => setDigitizationError('')}
          members={realMembers}
          probableMatches={
            identityResolutionDraft.extracted.patientName
              ? findMemberByOcrPatientName(
                  identityResolutionDraft.extracted.patientName,
                  realMembers,
                  identityResolutionDraft.extracted.patientBirthDate,
                  identityResolutionDraft.extracted.patientGender,
                ).probableMatches
              : []
          }
          adminEmail={workspace?.family.adminEmail}
          batchStatus={queueStatus}
          existingMemberName={pendingSubjectMember?.name}
          suggestedSubjectName={identityResolutionDraft.extracted.patientName}
          suggestedBirthDate={identityResolutionDraft.extracted.patientBirthDate}
          suggestedGender={identityResolutionDraft.extracted.patientGender}
          onDefer={deferUnresolvedSubject}
          onSelectExistingMember={(member) => void assignUnresolvedSubjectToMember(member)}
          onCreateMember={(name) => void createMemberForUnresolvedSubject(name)}
          onCancelQueue={handleCancelBatchQueue}
        />
      )}
      {digitizationDraft && (
        <DigitizationReviewModal
          draft={digitizationDraft}
          error={digitizationError}
          members={realMembers}
          profiles={profiles}
          selectedMemberId={selectedMemberId}
          onClose={() => {
            const draftContext = digitizationDraft.queueContext;
            setDigitizationDraft(null);
            processNextInQueue(draftContext);
          }}
          onSave={(e, targetMemberId) =>
            void handleSaveDigitization(e, { targetMemberId })
          }
        />
      )}
      {/* App Update Modal */}
      <AppUpdateModal
        isOpen={isUpdateModalOpen}
        currentVersion={appVersion}
        updateInfo={updateInfo}
        onClose={() => setIsUpdateModalOpen(false)}
      />
      {/* Raw Files Manager Modal */}
      <RawFilesManagerModal
        isOpen={showRawFilesModal}
        workspace={workspace}
        members={realMembers}
        profiles={profiles}
        selectedMemberId={selectedMember?.id}
        recoveryJobs={ocrRecoveryJobs}
        localOwnerKey={offlineOwnerKey || 'apk-local-device'}
        isBatchBusy={Boolean(queueStatus) || isUploading}
        onClose={() => setShowRawFilesModal(false)}
        onRunOcrForAllSources={startMemberSourcesOcrQueue}
        onCancelOcr={handleCancelActiveOcr}
        onRunOcrForSource={async (member, source) => {
          if (
            queueStagingRef.current ||
            queueStatusRef.current ||
            activeQueueRunIdRef.current !== null ||
            isUploadingRef.current
          ) {
            throw new Error('Hãy đợi hàng đợi xử lý hiện tại hoàn tất rồi chạy lại OCR.');
          }
          const opToken = `raw_rerun_${source.driveFileId}_${Date.now()}`;
          const ocrController = startActiveOcrController();
          beginUploadOp(opToken);
          try {
            let file: File;
            if (source.driveFileId.startsWith('local_file_')) {
              file = await fileFromLocalSource(
                source.driveFileId,
                offlineOwnerKey || 'apk-local-device',
              );
            } else {
              // Tải tệp từ Drive về làm File object để OCR lại (qua authenticatedDriveFetch để tự làm mới token nếu 401)
              const blob = await downloadDriveFile(source.driveFileId, ocrController.signal);
              file = new File([blob], source.fileName, { type: source.mimeType || blob.type || 'application/octet-stream' });
            }
            if (ocrController.signal.aborted) {
              return 'cancelled';
            }
            setTrackerState({
              isOpen: true,
              file,
              memberId: member.id,
              step: 'reading_document',
              progressPercent: 20,
              progressMessage: `Đang chạy lại số hóa cho ${source.fileName}...`,
              driveFile: {
                id: source.driveFileId,
                name: source.fileName,
                mimeType: source.mimeType,
                createdTime: source.uploadedAt,
              },
              modelUsed: 'gemini-3.5-flash-lite',
              partialExtracted: {},
              error: null,
              totalPages: source.totalPages,
              processedPages: 0,
              queueContext: undefined,
            });
            return await runDocumentExtraction(
              file,
              member,
              source.driveFileId,
              undefined,
              undefined,
              undefined,
              ocrController.signal,
            );
          } catch (error) {
            if (isOcrCancelledError(error, ocrController.signal)) {
              return 'cancelled';
            }
            throw error;
          } finally {
            clearActiveOcrController(ocrController);
            endUploadOp(opToken);
          }
        }}
        onDeleteSource={handleDeleteSource}
        onDismissMergedEntry={handleDismissMergedEntry}
        onRelocateSource={handleRelocateSource}
        onReconcileOrphans={async (scopedMember, onProgress) => {
          const activeWs = workspaceRef.current;
          if (!activeWs || activeWs.rootFolderId === 'local_offline_workspace' || !driveAuthorized) {
            throw new Error('Chỉ hỗ trợ quét và khôi phục khi đã kết nối Google Drive.');
          }
          showToast(
            scopedMember
              ? `Đang quét và khôi phục tài liệu Drive cho ${scopedMember.name}...`
              : 'Đang quét và khôi phục toàn bộ tài liệu Drive...',
            'info',
          );
          const result = await reconcileOrphanRawFilesForWorkspace(
            activeWs,
            profilesRef.current,
            scopedMember?.id,
            onProgress,
          );
          if (Object.keys(result.updatedProfiles).length > 0) {
            const mergedProfiles = {
              ...profilesRef.current,
              ...result.updatedProfiles,
            };
            profilesRef.current = mergedProfiles;
            setProfiles(mergedProfiles);
          }
          if (result.errors.length > 0) {
            showToast(`Đối chiếu xong nhưng có ${result.errors.length} lỗi: ${result.errors[0]}`, 'error');
          } else if (result.recoveredCount > 0 || result.deduplicatedCount > 0) {
            showToast(
              `Hoàn tất: khôi phục ${result.recoveredCount} tệp, dọn ${result.deduplicatedCount} bản trùng.`,
              'success',
            );
          } else {
            showToast('Không có tệp mới cần khôi phục từ Drive.', 'info');
          }
          return result;
        }}
        showToast={showToast}
      />
      <GoogleCalendarSyncModal
        isOpen={showGoogleCalendarSyncModal}
        userEmail={userEmail}
        members={members}
        profiles={profiles}
        onClose={() => setShowGoogleCalendarSyncModal(false)}
        showToast={showToast}
        onApiAvailabilityChange={(available) => {
          autoCalendarApiDisabledRef.current = !available;
        }}
      />
      <AiResourcesModal
        isOpen={showAiResourcesModal && canManageAiResources}
        folderId={workspace?.rootFolderId || 'local_offline_workspace'}
        isAdmin={isWorkspaceAdmin}
        onClose={() => setShowAiResourcesModal(false)}
      />
      <FontSizeModal
        isOpen={showFontSizeModal}
        scale={fontSizeScale}
        onChange={setFontSizeScale}
        onClose={() => setShowFontSizeModal(false)}
      />
      <UploadMemberPickerModal
        isOpen={showUploadMemberPicker}
        members={members}
        adminEmail={workspace?.family.adminEmail}
        onClose={() => {
          setShowUploadMemberPicker(false);
          setPendingUploadFiles([]);
          setIsFileTriggerActive(false);
          setIsCameraTriggerActive(false);
          setIsQuickActionTriggerActive(false);
          updatePickedMemberIdForBatch(undefined);
        }}
        onSelect={(memberId) => {
          setShowUploadMemberPicker(false);
          updatePickedMemberIdForBatch(memberId);
          if (memberId) setSelectedMemberId(memberId);
          if (isCameraTriggerActive) {
            setIsCameraTriggerActive(false);
            void handleCameraCapture(true);
            return;
          }
          if (isFileTriggerActive) {
            setIsFileTriggerActive(false);
            fileInputRef.current?.click();
            return;
          }
          if (isQuickActionTriggerActive) {
            setIsQuickActionTriggerActive(false);
            setShowQuickActionModal(true);
            return;
          }
          const files = pendingUploadFiles;
          setPendingUploadFiles([]);
          if (files.length === 0) return;
          void stageFilesAndStart(files, memberId);
        }}
        onAddNew={async (name) => {
          try {
            const newId = await handleQuickAddMember(name);
            if (!newId) return;
            setShowUploadMemberPicker(false);
            updatePickedMemberIdForBatch(newId);
            setSelectedMemberId(newId);
            if (isCameraTriggerActive) {
              setIsCameraTriggerActive(false);
              void handleCameraCapture(true);
              return;
            }
            if (isFileTriggerActive) {
              setIsFileTriggerActive(false);
              const hasUserActivation =
                typeof navigator === 'undefined' ||
                !('userActivation' in navigator) ||
                navigator.userActivation.isActive;
              if (hasUserActivation) {
                fileInputRef.current?.click();
              } else {
                setShowQuickActionModal(true);
              }
              return;
            }
            if (isQuickActionTriggerActive) {
              setIsQuickActionTriggerActive(false);
              setShowQuickActionModal(true);
              return;
            }
            const files = pendingUploadFiles;
            setPendingUploadFiles([]);
            if (files.length === 0) return;
            void stageFilesAndStart(files, newId);
          } catch (e) {
            setUploadNotice({
              type: 'error',
              message: e instanceof Error ? e.message : 'Không thể thêm thành viên.',
              needsDriveConnect: !driveAuthorized && isOnline,
            });
          }
        }}
      />
      {editingMember && isWorkspaceAdmin && (
        <MemberEditModal
          member={editingMember}
          isSaving={isSavingMember}
          onClose={() => setEditingMember(null)}
          onSave={(updates) => void handleSaveMember(updates)}
        />
      )}
      {editingTimelineEvent && (
        <TimelineEventEditModal
          event={editingTimelineEvent.event}
          member={
            members.find((m) => m.id === editingTimelineEvent.memberId) ||
            selectedMember ||
            undefined
          }
          eventTypeOptions={EVENT_TYPE_OPTIONS}
          isSaving={isSavingTimelineEvent}
          onClose={() => {
            if (!isSavingTimelineEvent) setEditingTimelineEvent(null);
          }}
          onSave={(updatedEvent) =>
            void handleSaveTimelineEvent(editingTimelineEvent.memberId, updatedEvent)
          }
        />
      )}
    </div>
  );
}
// -------------------------------------------------------------
// DIGITIZATION REVIEW MODAL (Clean, accessible, touch-friendly)
// -------------------------------------------------------------
interface DigitizationModalProps {
  draft: DigitizationDraft;
  error: string;
  members: FamilyMember[];
  profiles: Record<string, HealthProfile>;
  selectedMemberId: string;
  onClose: () => void;
  onSave: (event: React.FormEvent<HTMLFormElement>, targetMemberId: string) => void;
}
function findBestMemberMatch(
  extracted: Partial<HealthEvent>,
  members: FamilyMember[],
  currentSelectedId: string
): string {
  if (!members.length) return '';
  const result = extracted.patientName
    ? findMemberByOcrPatientName(
        extracted.patientName,
        members,
        extracted.patientBirthDate,
        extracted.patientGender,
      )
    : undefined;
  if (result?.matched) return result.matched.id;
  return currentSelectedId || members[0]?.id || '';
}
function DigitizationReviewModal({
  draft,
  error,
  members,
  profiles,
  selectedMemberId,
  onClose,
  onSave,
}: DigitizationModalProps) {
  useBackHandler(
    true,
    () => {
      onClose();
      return true;
    },
    BackPriority.MODAL,
  );
  const extracted = draft.extracted;
  const [targetMemberId, setTargetMemberId] = useState(() =>
    findBestMemberMatch(extracted, members, selectedMemberId)
  );
  const [duplicateResolution, setDuplicateResolution] = useState<'merge' | 'replace' | 'create_new'>('merge');
  // Kiểm tra trùng lặp sự kiện trong timeline của thành viên mục tiêu
  const targetTimeline = profiles[targetMemberId]?.timeline || [];
  const duplicateMatch = useMemo(() => {
    const normalizedIncoming = cleanAndDeduplicateEventData({
      ...extracted,
      date: validDateOrEmpty(extracted.date),
      sourceFileId: draft.source.id,
    });
    return detectDuplicateEvent(targetTimeline, normalizedIncoming);
  }, [targetTimeline, extracted, draft.source.id]);
  const targetMember = members.find((member) => member.id === targetMemberId);
  const subjectMatched = Boolean(targetMember && isOcrSubjectMatchedToMember(
    extracted.patientName,
    targetMember,
    members,
    extracted.patientBirthDate,
    extracted.patientGender,
  ));
  const [metricsText, setMetricsText] = useState(
    (extracted.metrics || [])
      .map((metric) => `${metric.name} | ${metric.value} | ${metric.unit}`)
      .join('\n')
  );
  const [medicationsText, setMedicationsText] = useState(
    (extracted.medications || [])
      .map((m) =>
        [
          m.name,
          m.dosage || '',
          m.frequency || '',
          m.duration || '',
          m.quantity || '',
          m.timing || '',
          m.instructions || '',
        ]
          .filter((_, idx, arr) => idx < 4 || arr.slice(idx).some(Boolean))
          .join(' | ')
      )
      .join('\n')
  );
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 overflow-y-auto animate-in fade-in"
      role="presentation"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="digitize-title"
        className="my-auto max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-3xl bg-white p-5 sm:p-7 shadow-2xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h2 id="digitize-title" className="text-lg sm:text-xl font-black text-slate-900">
              Kiểm tra & Ghi nhận hồ sơ y tế
            </h2>
            <p className="text-xs text-slate-500 truncate max-w-sm mt-0.5">
              Tệp gốc: {draft.source.name}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-400 hover:text-slate-700"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        {error && (
          <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
            {error}
          </div>
        )}
        <div className="p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-100 text-[11px] text-emerald-900">
          Kiểm tra nhanh thông tin OCR trước khi lưu.
        </div>
        {/* Đối chiếu & Ghép thông tin bệnh nhân với thành viên gia đình */}
        <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-bold text-slate-800">
              Đối chiếu thông tin nhận dạng trên tài liệu:
            </span>
            {targetMember && (
              <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold flex items-center gap-1 ${
                subjectMatched
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-900'
              }`}>
                {subjectMatched && <Check className="w-3 h-3 text-emerald-600" />}
                <span>{subjectMatched ? `Đã khớp: ${targetMember.name}` : `Chưa khớp hồ sơ ${targetMember.name}`}</span>
              </span>
            )}
          </div>
          {!subjectMatched && (
            <p className="text-[11px] font-semibold text-amber-800" role="alert">
              {!isRecognizablePatientName(extracted.patientName)
                ? 'OCR chưa đọc được họ tên hợp lệ. Không thể lưu vào hồ sơ thành viên.'
                : 'Tên hoặc thông tin nhận dạng OCR không khớp hồ sơ đã chọn. Không thể lưu tài liệu.'}
            </p>
          )}
          <div className="grid grid-cols-3 gap-2 text-xs">
            <div className="bg-white p-2 rounded-xl border border-slate-200">
              <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">Họ tên trên hồ sơ</span>
              <span className="font-bold text-slate-900 truncate block mt-0.5">
                {extracted.patientName || 'Chưa nhận dạng'}
              </span>
            </div>
            <div className="bg-white p-2 rounded-xl border border-slate-200">
              <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">Ngày/Năm sinh</span>
              <span className="font-bold text-slate-900 truncate block mt-0.5">
                {formatDateVN(extracted.patientBirthDate) || 'Chưa nhận dạng'}
              </span>
            </div>
            <div className="bg-white p-2 rounded-xl border border-slate-200">
              <span className="text-[10px] text-slate-400 block font-bold uppercase tracking-wider">Giới tính</span>
              <span className="font-bold text-slate-900 truncate block mt-0.5">
                {extracted.patientGender || 'Chưa nhận dạng'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 pt-1">
            <label htmlFor="target-member-select" className="text-xs font-bold text-slate-700 shrink-0">
              Gán vào hồ sơ của:
            </label>
            <select
              id="target-member-select"
              value={targetMemberId}
              onChange={(e) => setTargetMemberId(e.target.value)}
              className="flex-1 px-3 py-1.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-900 bg-white"
            >
              {members.map((m) => {
                const gLabel = m.gender === 'male' ? 'Nam' : m.gender === 'female' ? 'Nữ' : 'Khác';
                return (
                  <option key={m.id} value={m.id}>
                    {m.name} ({gLabel}{m.birthDate ? ` · Sinh ${formatDateVN(m.birthDate)}` : ''})
                  </option>
                );
              })}
            </select>
          </div>
        </div>
        {/* Cảnh báo sự kiện tương tự / Trùng lặp & Lựa chọn giải pháp thông minh */}
        {duplicateMatch && (
          <div className="p-3.5 rounded-2xl bg-amber-50/90 border-2 border-amber-300 space-y-3 animate-in fade-in">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <span className="font-extrabold text-amber-950 block text-xs sm:text-sm">
                  Phát hiện sự kiện tương tự đã có trong hồ sơ
                </span>
                <span className="text-[11px] text-amber-900 block mt-0.5">
                  Sự kiện cũ: <b>{duplicateMatch.matchedEvent.title}</b> ({formatDateVN(duplicateMatch.matchedEvent.date)})
                  {duplicateMatch.matchedEvent.facility && ` tại ${duplicateMatch.matchedEvent.facility}`}
                </span>
                <div className="flex flex-wrap gap-1 mt-1 text-[10px] text-amber-800 font-medium">
                  {duplicateMatch.reasons.map((r, i) => (
                    <span key={i} className="bg-amber-100/90 px-2 py-0.5 rounded-md">
                      • {r}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <div className="pt-2 border-t border-amber-200/80 space-y-2">
              <span className="text-[11px] font-bold text-slate-800 block">
                Chọn phương án lưu để tránh trùng lặp dòng thời gian:
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label
                  className={`flex items-start gap-2 p-2.5 rounded-xl border cursor-pointer transition-all ${
                    duplicateResolution === 'merge'
                      ? 'bg-emerald-50 border-emerald-500 font-bold text-emerald-950 shadow-xs'
                      : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="modal_dup_res"
                    checked={duplicateResolution === 'merge'}
                    onChange={() => setDuplicateResolution('merge')}
                    className="mt-0.5 text-emerald-600 focus:ring-emerald-500"
                  />
                  <div className="text-[11px]">
                    <span className="block font-bold">Hợp nhất (Khuyên dùng)</span>
                    <span className="text-[10px] text-slate-500 block font-normal mt-0.5 leading-snug">
                      Gộp bổ sung thuốc & chỉ số mới vào hồ sơ cũ
                    </span>
                  </div>
                </label>
                <label
                  className={`flex items-start gap-2 p-2.5 rounded-xl border cursor-pointer transition-all ${
                    duplicateResolution === 'replace'
                      ? 'bg-amber-50 border-amber-500 font-bold text-amber-950 shadow-xs'
                      : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="modal_dup_res"
                    checked={duplicateResolution === 'replace'}
                    onChange={() => setDuplicateResolution('replace')}
                    className="mt-0.5 text-amber-600 focus:ring-amber-500"
                  />
                  <div className="text-[11px]">
                    <span className="block font-bold">Ghi đè sự kiện cũ</span>
                    <span className="text-[10px] text-slate-500 block font-normal mt-0.5 leading-snug">
                      Thay thế hoàn toàn bằng dữ liệu mới nhất
                    </span>
                  </div>
                </label>
                <label
                  className={`flex items-start gap-2 p-2.5 rounded-xl border cursor-pointer transition-all ${
                    duplicateResolution === 'create_new'
                      ? 'bg-slate-100 border-slate-400 font-bold text-slate-900 shadow-xs'
                      : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  <input
                    type="radio"
                    name="modal_dup_res"
                    checked={duplicateResolution === 'create_new'}
                    onChange={() => setDuplicateResolution('create_new')}
                    className="mt-0.5 text-slate-600 focus:ring-slate-500"
                  />
                  <div className="text-[11px]">
                    <span className="block font-bold">Lưu sự kiện riêng</span>
                    <span className="text-[10px] text-slate-500 block font-normal mt-0.5 leading-snug">
                      Tạo thành 2 sự kiện riêng biệt (cùng ngày)
                    </span>
                  </div>
                </label>
              </div>
            </div>
          </div>
        )}
        <form onSubmit={(e) => onSave(e, targetMemberId)} className="grid gap-3.5 sm:grid-cols-2 text-xs">
          <input type="hidden" name="duplicateResolution" value={duplicateResolution} />
          <input type="hidden" name="matchedEventId" value={duplicateMatch?.matchedEvent.id || ''} />
          <label className="font-bold text-slate-700 sm:col-span-2">
            Tiêu đề hồ sơ *
            <input
              name="title"
              required
              defaultValue={extracted.title || draft.source.name}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900"
            />
          </label>
          <label className="font-bold text-slate-700">
            Ngày khám / kết quả *
            <input
              name="date"
              type="date"
              required
              defaultValue={validDateOrEmpty(extracted.date)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900"
            />
          </label>
          <label className="font-bold text-slate-700">
            Loại hồ sơ y tế
            <select
              name="type"
              defaultValue={validEventType(extracted.type)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900 bg-white"
            >
              {EVENT_TYPE_OPTIONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="font-bold text-slate-700 sm:col-span-2">
            Cơ sở y tế / Bác sĩ
            <input
              name="facility"
              defaultValue={extracted.facility || ''}
              placeholder="VD: Bệnh viện Bạch Mai, Phòng khám đa khoa..."
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900"
            />
          </label>
          <label className="font-bold text-slate-700 sm:col-span-2">
            Chẩn đoán & Bệnh lý (mỗi dòng một chẩn đoán)
            <textarea
              name="diagnoses"
              rows={2}
              defaultValue={(extracted.diagnoses || []).join('\n')}
              placeholder="VD: Viêm họng cấp&#10;Tăng huyết áp vô căn..."
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900 font-sans"
            />
          </label>
          <label className="font-bold text-slate-700 sm:col-span-2">
            Đơn thuốc (Mỗi dòng: Tên thuốc | liều dùng | tần suất | thời gian)
            <textarea
              value={medicationsText}
              onChange={(e) => setMedicationsText(e.target.value)}
              name="medications"
              rows={3}
              placeholder="VD: Amlodipin | 5mg | 1 viên sáng | 30 ngày"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900 font-mono text-xs"
            />
          </label>
          <label className="font-bold text-slate-700 sm:col-span-2">
            Chỉ số đo (Mỗi dòng: Tên chỉ số | Giá trị | Đơn vị)
            <textarea
              value={metricsText}
              onChange={(e) => setMetricsText(e.target.value)}
              name="metrics"
              rows={3}
              placeholder="VD: Huyết áp tâm thu | 125 | mmHg&#10;Đường huyết | 5.8 | mmol/L"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900 font-mono text-xs"
            />
          </label>
          <label className="font-bold text-slate-700 sm:col-span-2">
            Lời dặn của Bác sĩ
            <textarea
              name="advice"
              rows={2}
              defaultValue={extracted.advice || ''}
              placeholder="Uống nhiều nước, hạn chế muối..."
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900"
            />
          </label>
          <label className="font-bold text-slate-700">
            Ngày tái khám dự kiến (nếu có)
            <input
              name="nextFollowUp"
              type="date"
              defaultValue={validDateOrEmpty(extracted.nextFollowUp)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900"
            />
          </label>
          <label className="font-bold text-slate-700 sm:col-span-2">
            Ghi chú thêm
            <textarea
              name="notes"
              rows={2}
              defaultValue={extracted.notes || ''}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 font-normal text-slate-900"
            />
          </label>
          <div className="flex items-center justify-end gap-2 pt-3 sm:col-span-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 font-bold text-slate-600 hover:bg-slate-50"
            >
              Để sau
            </button>
            <button
              type="submit"
              disabled={!subjectMatched}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-extrabold shadow-sm transition-all disabled:cursor-not-allowed disabled:opacity-50"
            >
              Lưu vào hồ sơ
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
// -------------------------------------------------------------
// HELPER UTILITIES
// -------------------------------------------------------------
function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}
function parseMedicationLines(value: string): HealthEvent['medications'] {
  return value
    .split(/\r?\n/)
    .map((line) => line.split('|').map((part) => part.trim()))
    .filter(([name]) => Boolean(name))
    .map(([name, dosage, frequency, duration, quantity, timing, instructions]) => ({
      name,
      dosage: dosage || undefined,
      frequency: frequency || undefined,
      duration: duration || undefined,
      quantity: quantity || undefined,
      timing: timing || undefined,
      instructions: instructions || undefined,
    }));
}
function parseMetricLines(
  value: string,
  sourceMetrics: HealthEvent['metrics'] = [],
): HealthEvent['metrics'] {
  const sourceByIdentity = new Map<string, HealthEvent['metrics'][number]>();
  for (const src of sourceMetrics) {
    if (!src?.name) continue;
    const stdKey = standardizeMetricKey(src.standardKey || src.name, src.unit || '', src.name, src.category || '');
    if (stdKey) sourceByIdentity.set(stdKey, src);
    sourceByIdentity.set(sanitizeMetricName(src.name).toLowerCase(), src);
  }
  return value
    .split(/\r?\n/)
    .map((line) => line.split('|').map((part) => part.trim()))
    .flatMap(([name, rawValue, unit, explicitRefRange]) => {
      if (!name || !rawValue) return [];
      const cleanedName = sanitizeMetricName(name);
      const numericCandidate = rawValue.replace(',', '.');
      const parsedNum = /^-?\d+(?:\.\d+)?$/.test(numericCandidate) ? Number(numericCandidate) : Number.NaN;
      const metricValue: number | string = Number.isFinite(parsedNum) ? parsedNum : rawValue.trim();
      const matchedSource =
        sourceByIdentity.get(standardizeMetricKey(cleanedName, unit || '', cleanedName)) ||
        sourceByIdentity.get(cleanedName.toLowerCase());
      const sameValue = Boolean(matchedSource && String(metricValue) === String(matchedSource.value));
      return [{
        ...(matchedSource?.category ? { category: matchedSource.category } : {}),
        name: cleanedName,
        ...(matchedSource?.standardKey ? { standardKey: matchedSource.standardKey } : {}),
        value: metricValue,
        unit: unit || matchedSource?.unit || '',
        ...(sameValue && matchedSource?.secondaryValue !== undefined
          ? { secondaryValue: matchedSource.secondaryValue }
          : {}),
        ...(sameValue && matchedSource?.secondaryUnit ? { secondaryUnit: matchedSource.secondaryUnit } : {}),
        ...(explicitRefRange || matchedSource?.refRange
          ? { refRange: explicitRefRange || matchedSource?.refRange }
          : {}),
        ...(sameValue && matchedSource?.status ? { status: matchedSource.status } : {}),
        ...(sameValue && matchedSource?.interpretationNote
          ? { interpretationNote: matchedSource.interpretationNote }
          : {}),
        ...(sameValue && matchedSource?.needsAttention !== undefined
          ? { needsAttention: matchedSource.needsAttention }
          : {}),
      }];
    });
}
function validDateOrEmpty(value?: string): string {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
}
function validEventType(value?: string): HealthEvent['type'] {
  return HEALTH_EVENT_TYPES.includes(value as HealthEvent['type'])
    ? (value as HealthEvent['type'])
    : 'other';
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
function UploadMemberPickerModal({
  isOpen,
  members,
  adminEmail,
  onClose,
  onSelect,
  onAddNew,
}: {
  isOpen: boolean;
  members: FamilyMember[];
  adminEmail?: string | null;
  onClose: () => void;
  onSelect: (memberId?: string) => void;
  onAddNew: (name: string) => void;
}) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  useBackHandler(
    isOpen,
    () => {
      onClose();
      return true;
    },
    BackPriority.MODAL,
  );
  if (!isOpen) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden animate-in zoom-in-95 duration-200">
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-50/60">
          <h3 className="text-sm font-black text-slate-900 tracking-tight">Chọn hồ sơ thao tác</h3>
          <button
            onClick={onClose}
            aria-label="Đóng"
            className="p-1.5 hover:bg-slate-200 rounded-full transition-colors text-slate-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-2.5 space-y-1.5 max-h-[72vh] overflow-y-auto">
          {/* Members List */}
          <div className="grid grid-cols-1 gap-1">
            {members.filter((m) => !isOcrBufferMember(m)).map((member) => {
              const memberRole = getWorkspaceMemberRole(member, adminEmail);
              return (
              <button
                key={member.id}
                onClick={() => onSelect(member.id)}
                className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border border-slate-100 bg-white hover:border-emerald-200 hover:bg-emerald-50 transition-all text-left group"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-700 font-bold shrink-0 text-[11px]">
                    {member.name.charAt(0).toUpperCase()}
                  </div>
                  <span className="font-bold text-slate-800 text-[13px] leading-tight truncate">{member.name}</span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                    memberRole === 'Admin'
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-slate-100 text-slate-600'
                  }`}>
                    {memberRole}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-emerald-500 transition-all" />
                </div>
              </button>
              );
            })}
          </div>
          <div className="pt-1.5 space-y-1 border-t border-slate-100">
            {/* Auto detect option */}
            <button
              onClick={() => onSelect(undefined)}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl border border-dashed border-emerald-200 bg-emerald-50/40 hover:bg-emerald-50 text-emerald-700 transition-all text-left font-bold text-xs"
            >
              <div className="w-7 h-7 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <Sparkles className="w-3.5 h-3.5" />
              </div>
              <span className="truncate">Tự động nhận diện</span>
            </button>
            {/* Add new member trigger */}
            {!showAddForm ? (
              <button
                onClick={() => setShowAddForm(true)}
                className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl border border-dashed border-slate-200 hover:border-emerald-300 hover:bg-slate-50 text-slate-600 hover:text-emerald-700 transition-all text-left font-bold text-xs"
              >
                <div className="w-7 h-7 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center shrink-0">
                  <Plus className="w-3.5 h-3.5" />
                </div>
                <span className="truncate">Thêm hồ sơ thành viên mới</span>
              </button>
            ) : (
              <div className="p-2 rounded-xl border border-emerald-200 bg-emerald-50/30 animate-in slide-in-from-top-2 duration-200">
                <div className="flex gap-1.5">
                  <input
                    autoFocus
                    type="text"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Nhập tên thành viên..."
                    className="flex-1 bg-white border border-emerald-200 rounded-lg px-2.5 py-1.5 text-xs font-bold text-slate-800 outline-none focus:ring-2 focus:ring-emerald-500/20"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && newName.trim()) onAddNew(newName);
                    }}
                  />
                  <button
                    disabled={!newName.trim()}
                    onClick={() => onAddNew(newName)}
                    className="bg-emerald-600 text-white px-2.5 py-1.5 rounded-lg text-xs font-bold disabled:opacity-50"
                  >
                    Thêm
                  </button>
                  <button
                    onClick={() => {
                      setShowAddForm(false);
                      setNewName('');
                    }}
                    className="p-1.5 text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
        <div className="px-4 py-2.5 bg-slate-50 flex justify-end border-t border-slate-100">
          <button
            onClick={onClose}
            className="text-xs font-bold text-slate-500 hover:text-slate-800 transition-colors"
          >
            Hủy bỏ
          </button>
        </div>
      </div>
    </div>
  );
}
