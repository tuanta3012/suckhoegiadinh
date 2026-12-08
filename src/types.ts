/**
 * Types and interfaces for Family Health Manager
 */

export interface FamilyMember {
  id: string;
  name: string;
  email?: string;
  gender?: 'male' | 'female' | 'other';
  birthDate?: string;
  role?: 'father' | 'mother' | 'child' | 'other' | string;
  driveFolderId: string;
  profileFileId: string;
  avatarUrl?: string;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export interface PhysicalExam {
  height_cm?: number;
  weight_kg?: number;
  bmi?: number;
  bp_mmHg?: string;
  pulse_bpm?: number;
  temperature_c?: number;
  spo2_percent?: number;
  respiratory_rate_per_min?: number;
  classification?: string;
  needsReview?: boolean;
  reviewNote?: string;
}

export interface PatientMetadata {
  name?: string;
  birthDate?: string;
  gender?: string;
  fileId?: string;
  idNumber?: string;
  address?: string;
}

export interface LabMetadata {
  facility?: string;
  doctorName?: string;
  registrationTime?: string;
  samplingTime?: string;
  receiptTime?: string;
  reportTime?: string;
  analyzerDevices?: string[];
}

export interface VitalsSnapshot {
  bloodPressure: string | null;
  heightCm: number | null;
  weightKg: number | null;
  pulseBpm?: number | null;
  bmi?: number | null;
  temperatureC?: number | null;
  spo2Percent?: number | null;
  respiratoryRatePerMin?: number | null;
}

export interface HealthMetric {
  category?: string;
  name: string;
  standardKey?: string;
  value: number | string;
  unit: string;
  secondaryValue?: number | string;
  secondaryUnit?: string;
  refRange?: string;
  status?: 'normal' | 'optimal' | 'warning_high' | 'warning_low' | 'critical_high' | 'critical_low' | string;
  interpretationNote?: string;
  needsAttention?: boolean;
  needsReview?: boolean;
  reviewNote?: string;
}

export interface Medication {
  name: string;
  dosage?: string;
  quantity?: string;
  frequency?: string;
  timing?: string;
  duration?: string;
  instructions?: string;
}

export interface ImagingResult {
  modality: string;
  findings: string;
  conclusion: string;
}

export interface VaccinationRecord {
  vaccineName: string;
  targetDisease?: string;
  doseNumber?: string | number;
  lotNumber?: string;
  manufacturer?: string;
  injectionSite?: string;
  administeredDate: string;
  nextDoseDate?: string | null;
  reactionNotes?: string;
}

export interface HospitalizationRecord {
  admissionDate?: string;
  dischargeDate?: string;
  department?: string;
  treatmentSummary?: string;
  surgicalNotes?: string;
}

export interface HealthEvent {
  id: string;
  sourceFileId: string;
  sourceFileName: string;
  additionalSources?: Array<{ driveFileId: string; fileName: string }>;
  type: 'medical_report' | 'prescription' | 'test_result' | 'vaccination' | 'discharge' | 'comprehensive_exam' | 'imaging' | 'other';
  typeManuallySet?: boolean;
  title: string;
  documentIssuedDate?: string;
  date: string;
  facility?: string;
  doctorName?: string;
  customCategory?: string;
  patientInfo?: PatientMetadata;
  labMetadata?: LabMetadata;
  vitals?: VitalsSnapshot;
  physicalExam?: PhysicalExam;
  diagnoses: string[];
  medications: Medication[];
  metrics: HealthMetric[];
  imagingResults?: ImagingResult[];
  vaccinations?: VaccinationRecord[];
  hospitalization?: HospitalizationRecord;
  recommendations?: string[];
  advice?: string;
  nextFollowUp?: string;
  expectedResultDate?: string;
  expectedResultDescription?: string;
  notes?: string;
  patientName?: string;
  patientBirthDate?: string;
  patientGender?: 'male' | 'female' | 'other' | string;
  extractedData?: Record<string, JsonValue>;
  needsReview?: boolean;
  reviewNote?: string;
  reviewedAt?: string;
  recordedAt: string;
}

export interface HealthSource {
  driveFileId: string;
  fileName: string;
  mimeType: string;
  uploadedAt: string;
  status: 'pending' | 'processed';
  needsSync?: boolean;
  subjectStatus?: 'unresolved';
  digitizedAt?: string;
  restoredAt?: string;
  rawDeletedAt?: string;
  relocatedToMemberId?: string;
  fileSize?: number;
  fileHash?: string;
  originalFileHash?: string;
  totalPages?: number;
  processedPages?: number;
  contentIndexPages?: string[];
  contentIndexComplete?: boolean;
  mergedIntoFileId?: string;
  mergedIntoFileName?: string;
  mergedDisposition?: 'included' | 'duplicate';
  mergedReason?: string;
  sourceContributions?: Array<{
    fileName: string;
    fileHash: string;
    originalFileHash?: string;
    hashAlgorithm: 'sha256' | 'md5';
    uploadedAt: string;
    ocrCompletedAt?: string;
    disposition: 'included' | 'duplicate';
    reason?: string;
    fileSize?: number;
    totalPages?: number;
    mergedIntoEventId?: string;
    sourceDriveFileId?: string;
  }>;
}

export interface HealthDeletionTombstone {
  id: string;
  deletedAt: string;
}

export interface HealthSummaryExtractedEntry {
  key: string;
  value: JsonValue;
  date: string;
  eventTitle?: string;
}

export interface HealthSummary {
  latestEventDate?: string;
  latestDiagnoses: string[];
  latestMetrics: Record<string, HealthMetric & { date: string }>;
  latestExtractedData?: Record<string, HealthSummaryExtractedEntry>;
  bloodType?: string;
  nextFollowUp?: string;
  clinicalPendingItems?: string[];
  narrative?: string;
  narrativeUpdatedAt?: string;
  menstrualCycleSummary?: MenstrualCycleSummary;
}

export type MenstrualFlowLevel = 'light' | 'medium' | 'heavy' | 'spotting';

export interface MenstrualCycleEntry {
  id: string;
  startDate: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD (optional if ongoing)
  flowLevel?: MenstrualFlowLevel;
  symptoms?: string[];
  notes?: string;
  source?: 'logged' | 'confirmed';
  updatedAt: string;
}

export interface MenstrualCycleSettings {
  defaultCycleLength?: number; // e.g. 28
  defaultPeriodLength?: number; // e.g. 5
  remindBeforeDays?: number; // e.g. 2
  reminderEnabled?: boolean;
}

export type MedicationSlotId = 'morning' | 'noon' | 'afternoon' | 'evening';

export interface MedicationScheduleSettings {
  reminderEnabled: boolean;
  slotTimes: Record<MedicationSlotId, string>; // HH:mm
  updatedAt: string;
}

export interface MedicationOverride {
  medicationKey: string; // `${eventId}::${normalizedName}`
  paused?: boolean;
  isMaintenance?: boolean;
  slots?: MedicationSlotId[];
  dosePerIntake?: string;
  instructions?: string;
  startDate?: string; // YYYY-MM-DD
  updatedAt: string;
}

export interface MedicationDoseLog {
  taken: boolean;
  takenAt?: string;
  updatedAt: string;
}

export interface MenstrualCycleSummary {
  lastPeriodStart?: string;
  currentCycleDay?: number;
  averageCycleLength: number;
  averagePeriodLength: number;
  nextPredictedPeriod?: string;
  daysUntilNextPeriod?: number; // negative if overdue
  fertileWindowStart?: string;
  fertileWindowEnd?: string;
  predictedOvulationDate?: string;
  regularityStatus: 'regular' | 'irregular' | 'insufficient_data';
  recentCycleCount: number;
  hasMenorrhagia?: boolean; // rong kinh hoặc kinh nhiều kéo dài
  notes?: string;
}

export interface MedicalHistory {
  surgeries: Array<{
    procedure: string;
    year?: string;
    hospital?: string;
    notes?: string;
  }>;
  chronicConditions: Array<{
    condition: string;
    diagnosedYear?: string;
    status?: 'stable_benign' | 'monitored' | 'progressing' | 'resolved' | string;
    details?: string;
  }>;
}

export interface CrossParameterCorrelation {
  parameters: string[];
  findings: string;
  severity: 'critical' | 'warning' | 'info';
}

export interface VelocityTrendItem {
  metricName: string;
  trendDirection: 'increasing' | 'decreasing' | 'stable' | 'fluctuating';
  velocityDescription: string;
  riskProjection: string;
}

export interface ChronicDiseaseSurveillanceItem {
  conditionName: string;
  status: 'stable_benign' | 'monitored' | 'progressing' | 'resolved';
  comparisonOverTime: string;
  recommendation: string;
}

export interface ActionableHealthRoadmap {
  criticalAlerts: string[];
  shortTermActions?: string[];
  routineFollowUps?: string[];
  specialistReferrals: Array<{
    specialty: string;
    reason: string;
  }>;
  timeBoundPlan: {
    next3Months: string[];
    next6Months: string[];
    next12Months: string[];
  };
}

export type HealthRiskLevel = 'low' | 'moderate' | 'high' | 'very_high';

export type HealthScoreEvidenceLevel = 'sufficient' | 'limited' | 'insufficient';

export interface HealthScorePillar {
  score: number;
  evidenceLevel: HealthScoreEvidenceLevel;
  rationale: string;
}

export interface HealthScoreBreakdown {
  clinicalData: HealthScorePillar;
  diseaseBurden: HealthScorePillar;
  trajectoryAndPrevention: HealthScorePillar;
}

export interface AiMedicationReview {
  status: 'tracked_active' | 'latest_prescription_only' | 'not_recorded';
  regimen: string[];
  notes: string[];
}

export interface AiDeepAnalysisResult {
  analyzedAt: string;
  modelUsed?: string;
  healthScore: number;
  riskLevel?: HealthRiskLevel;
  scoreBreakdown?: HealthScoreBreakdown;
  overallAssessment: string;
  crossCorrelations: CrossParameterCorrelation[];
  velocityTrends: VelocityTrendItem[];
  chronicSurveillance: ChronicDiseaseSurveillanceItem[];
  medicationReview?: AiMedicationReview;
  followUpQuestions?: string[];
  roadmap: ActionableHealthRoadmap;
}

export interface AiAnalysisBlock {
  lastAnalyzedDate?: string;
  analyzedAt?: string;
  modelUsed?: string;
  overviewSummary?: string;
  criticalAlerts?: string[];
  chronicConditionsTracking?: string[];
  actionRoadmap?: {
    specialistConsultation?: string[];
    dietaryModifications?: string[];
    followUpSchedule?: string;
  };
}

export interface HealthProfile {
  schemaVersion: 1 | 2;
  member: FamilyMember;
  medicalHistory?: MedicalHistory;
  medicalHistoryUpdatedAt?: string;
  dataUpdatedAt?: string;
  lastOcrCompletedAt?: string;
  timeline: HealthEvent[];
  timelineUpdatedAt?: string;
  sources: HealthSource[];
  deletedEvents?: HealthDeletionTombstone[];
  deletedSources?: HealthDeletionTombstone[];
  deletedSourceContributions?: HealthDeletionTombstone[];
  deletedCycles?: HealthDeletionTombstone[];
  summary: HealthSummary;
  cycles?: MenstrualCycleEntry[];
  cyclesUpdatedAt?: string;
  cycleSettings?: MenstrualCycleSettings;
  cycleSettingsUpdatedAt?: string;
  medicationSettings?: MedicationScheduleSettings;
  medicationOverrides?: Record<string, MedicationOverride>;
  medicationLogs?: Record<string, Record<string, MedicationDoseLog>>;
  aiDeepAnalysis?: AiDeepAnalysisResult;
  aiAnalysis?: AiAnalysisBlock;
  aiAnalysisInvalidatedAt?: string;
  createdAt: string;
  updatedAt: string;
  syncPending?: boolean;
}

export interface HealthFamily {
  schemaVersion: 1;
  adminEmail?: string;
  rawFilesFolderId: string;
  profilesFolderId: string;
  members: FamilyMember[];
  deletedMembers?: Array<{
    memberId: string;
    deletedAt: string;
    deletedBy?: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export type UserRole = 'Owner' | 'Editor' | 'Viewer';

export interface WorkspaceMember {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  addedAt: string;
}

export interface AuthUser {
  email: string;
  name: string;
  photoURL?: string;
  role: UserRole;
  title: string;
  isOffline?: boolean;
}
