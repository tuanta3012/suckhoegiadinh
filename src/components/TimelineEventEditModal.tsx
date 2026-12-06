import React, { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Plus, X } from 'lucide-react';
import type {
  FamilyMember,
  HealthEvent,
  HealthMetric,
  ImagingResult,
  Medication,
  PatientMetadata,
  PhysicalExam,
  VaccinationRecord,
  VitalsSnapshot,
} from '../types';
import { BackPriority, useBackHandler } from '../utils/backNavigation';
import { formatDateVN } from '../utils/formatters';
import { sanitizeMetricName, standardizeMetricKey } from '../utils/healthRecordService';

interface EventTypeOption {
  value: HealthEvent['type'];
  label: string;
}

interface TimelineEventEditModalProps {
  event: HealthEvent;
  member?: Pick<FamilyMember, 'name' | 'birthDate' | 'gender'>;
  eventTypeOptions: readonly EventTypeOption[];
  isSaving: boolean;
  onClose: () => void;
  onSave: (updatedEvent: HealthEvent) => void;
}

interface EditableMetricRow {
  name: string;
  value: string;
  unit: string;
  refRange: string;
  needsReview?: boolean;
  reviewNote?: string;
}

interface EditableMedicationRow {
  name: string;
  dosage: string;
  frequency: string;
  duration: string;
  quantity: string;
  timing: string;
  instructions: string;
}

export interface EventReviewAlerts {
  hasAnyAlert: boolean;
  patientNameReason?: string;
  birthDateReason?: string;
  genderReason?: string;
  weightReason?: string;
  heightReason?: string;
  bmiReason?: string;
  bpReason?: string;
  pulseReason?: string;
  temperatureReason?: string;
  spo2Reason?: string;
  respiratoryRateReason?: string;
  generalReasons: string[];
  hasAdminAlert: boolean;
  hasPhysicalAlert: boolean;
  hasAdminOrPhysicalAlert: boolean;
  flaggedMetricCount: number;
}

function toIsoDateValue(value?: string): string {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';
}

function normalizeEditableGender(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const norm = trimmed
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd');
  if (norm === 'male' || norm === 'nam' || norm === 'm') return 'male';
  if (norm === 'female' || norm === 'nu' || norm === 'f') return 'female';
  if (norm === 'other' || norm === 'khac') return 'other';
  return trimmed;
}

function formatGenderLabel(raw?: string): string {
  const norm = normalizeEditableGender(raw);
  if (norm === 'male') return 'Nam';
  if (norm === 'female') return 'Nữ';
  if (norm === 'other') return 'Khác';
  return raw?.trim() || '';
}

function parseOptionalPositiveNumber(raw: string): number | undefined {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) return undefined;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function findMetricInlineNote(event: HealthEvent, metric: HealthMetric): string | undefined {
  if (metric.reviewNote?.trim()) return metric.reviewNote.trim();
  if (!event.reviewNote || !metric.name) return undefined;
  const segments = event.reviewNote
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const prefix = `${metric.name.trim().toLowerCase()}:`;
  const matched = segments.find((seg) => seg.toLowerCase().startsWith(prefix));
  return matched ? matched.slice(prefix.length).trim() : undefined;
}

export function extractEventReviewAlerts(event: HealthEvent): EventReviewAlerts {
  const combinedSegments = Array.from(
    new Set(
      [event.reviewNote, event.physicalExam?.reviewNote]
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .flatMap((text) => text.split(/(?<=[.!?])\s+/))
        .map((seg) => seg.trim())
        .filter(Boolean),
    ),
  );

  let patientNameReason: string | undefined;
  let birthDateReason: string | undefined;
  let genderReason: string | undefined;
  let weightReason: string | undefined;
  let heightReason: string | undefined;
  let bmiReason: string | undefined;
  let bpReason: string | undefined;
  let pulseReason: string | undefined;
  let temperatureReason: string | undefined;
  let spo2Reason: string | undefined;
  let respiratoryRateReason: string | undefined;
  const generalReasons: string[] = [];

  const metricPrefixes = (event.metrics || [])
    .map((m) => m.name?.trim().toLowerCase())
    .filter((name): name is string => Boolean(name))
    .map((name) => `${name}:`);

  for (const seg of combinedSegments) {
    if (
      /^(?:năm sinh|ngày sinh) trên phiếu/i.test(seg) ||
      (/(?:năm sinh|ngày sinh|birthdate)/i.test(seg) &&
        /(?:trên phiếu|khác|lệch|hồ sơ|thành viên|đối chiếu)/i.test(seg))
    ) {
      birthDateReason = birthDateReason ? `${birthDateReason}; ${seg}` : seg;
    } else if (
      /^giới tính trên phiếu/i.test(seg) ||
      (/(?:giới tính|gender)/i.test(seg) &&
        /(?:trên phiếu|khác|lệch|hồ sơ|thành viên|đối chiếu)/i.test(seg))
    ) {
      genderReason = genderReason ? `${genderReason}; ${seg}` : seg;
    } else if (
      /^họ tên trên phiếu/i.test(seg) ||
      (/(?:họ tên|tên bệnh nhân|patientname)/i.test(seg) &&
        /(?:trên phiếu|khác|lệch|hồ sơ|thành viên|đối chiếu)/i.test(seg))
    ) {
      patientNameReason = patientNameReason ? `${patientNameReason}; ${seg}` : seg;
    } else if (
      /(?:sinh hiệu\s+bmi|^bmi\b|bmi ghi nhận|bmi.*(?:khác|lệch|đối chiếu))/i.test(seg)
    ) {
      bmiReason = bmiReason ? `${bmiReason}; ${seg}` : seg;
    } else if (
      /(?:sinh hiệu\s+weightkg|weightkg|^cân nặng\b|cân nặng\s*\(|cân nặng.*(?:khác|lệch|đối chiếu))/i.test(
        seg,
      )
    ) {
      weightReason = weightReason ? `${weightReason}; ${seg}` : seg;
    } else if (
      /(?:sinh hiệu\s+heightcm|heightcm|^chiều cao\b|chiều cao\s*\(|chiều cao.*(?:khác|lệch|đối chiếu))/i.test(
        seg,
      )
    ) {
      heightReason = heightReason ? `${heightReason}; ${seg}` : seg;
    } else if (
      /(?:sinh hiệu\s+bloodpressure|bloodpressure|^huyết áp\b|huyết áp\s*\(|huyết áp.*(?:khác|lệch|đối chiếu))/i.test(
        seg,
      )
    ) {
      bpReason = bpReason ? `${bpReason}; ${seg}` : seg;
    } else if (
      /(?:sinh hiệu\s+pulsebpm|pulsebpm|^mạch\b|mạch\s*\(|^nhịp tim\b|nhịp tim.*(?:khác|lệch|đối chiếu))/i.test(
        seg,
      )
    ) {
      pulseReason = pulseReason ? `${pulseReason}; ${seg}` : seg;
    } else if (
      /(?:sinh hiệu\s+temperaturec|temperaturec|^nhiệt độ\b|^thân nhiệt\b|nhiệt độ.*(?:khác|lệch|đối chiếu)|thân nhiệt.*(?:khác|lệch|đối chiếu))/i.test(
        seg,
      )
    ) {
      temperatureReason = temperatureReason ? `${temperatureReason}; ${seg}` : seg;
    } else if (/(?:sinh hiệu\s+spo2percent|spo2percent|\bspo2\b)/i.test(seg)) {
      spo2Reason = spo2Reason ? `${spo2Reason}; ${seg}` : seg;
    } else if (
      /(?:sinh hiệu\s+respiratoryratepermin|respiratoryratepermin|^nhịp thở\b|nhịp thở\s*\(|nhịp thở.*(?:khác|lệch|đối chiếu))/i.test(
        seg,
      )
    ) {
      respiratoryRateReason = respiratoryRateReason ? `${respiratoryRateReason}; ${seg}` : seg;
    } else if (
      metricPrefixes.some((prefix) => seg.toLowerCase().startsWith(prefix)) &&
      (event.metrics || []).some((m) => m.needsReview || m.reviewNote)
    ) {
      // Đã hiển thị trực tiếp ngay trên dòng chỉ số tương ứng
      continue;
    } else {
      generalReasons.push(seg);
    }
  }

  const flaggedMetricCount = (event.metrics || []).filter(
    (m) => Boolean(m.needsReview || findMetricInlineNote(event, m)),
  ).length;

  const hasAdminAlert = Boolean(patientNameReason || birthDateReason || genderReason);
  const hasPhysicalAlert = Boolean(
    weightReason ||
      heightReason ||
      bmiReason ||
      bpReason ||
      pulseReason ||
      temperatureReason ||
      spo2Reason ||
      respiratoryRateReason ||
      event.physicalExam?.needsReview,
  );
  const hasAdminOrPhysicalAlert = hasAdminAlert || hasPhysicalAlert;
  const hasAnyAlert = Boolean(
    event.needsReview ||
      hasAdminOrPhysicalAlert ||
      flaggedMetricCount > 0 ||
      generalReasons.length > 0,
  );

  return {
    hasAnyAlert,
    patientNameReason,
    birthDateReason,
    genderReason,
    weightReason,
    heightReason,
    bmiReason,
    bpReason,
    pulseReason,
    temperatureReason,
    spo2Reason,
    respiratoryRateReason,
    generalReasons,
    hasAdminAlert,
    hasPhysicalAlert,
    hasAdminOrPhysicalAlert,
    flaggedMetricCount,
  };
}

export function TimelineEventEditModal({
  event,
  member,
  eventTypeOptions,
  isSaving,
  onClose,
  onSave,
}: TimelineEventEditModalProps) {
  const reviewAlerts = useMemo(() => extractEventReviewAlerts(event), [event]);

  const [title, setTitle] = useState(event.title || '');
  const [date, setDate] = useState(toIsoDateValue(event.date));
  const [type, setType] = useState<HealthEvent['type']>(event.type);
  const [typeManuallySet, setTypeManuallySet] = useState(Boolean(event.typeManuallySet));
  const [facility, setFacility] = useState(event.facility || '');
  const [doctorName, setDoctorName] = useState(event.doctorName || '');

  // Thông tin hành chính & Chỉ số sinh hiệu (tự động mở khi có bất kỳ cảnh báo nào cần đối chiếu)
  const [showAdminAndVitals, setShowAdminAndVitals] = useState<boolean>(() => {
    return (
      reviewAlerts.hasAdminOrPhysicalAlert ||
      reviewAlerts.hasAnyAlert ||
      Boolean(event.needsReview)
    );
  });
  const [patientName, setPatientName] = useState(
    event.patientName || event.patientInfo?.name || '',
  );
  const [patientBirthDate, setPatientBirthDate] = useState(
    event.patientBirthDate || event.patientInfo?.birthDate || '',
  );
  const [patientGender, setPatientGender] = useState(
    normalizeEditableGender(event.patientGender || event.patientInfo?.gender),
  );
  const [heightCm, setHeightCm] = useState(() => {
    const val = event.physicalExam?.height_cm ?? event.vitals?.heightCm;
    return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
  });
  const [weightKg, setWeightKg] = useState(() => {
    const val = event.physicalExam?.weight_kg ?? event.vitals?.weightKg;
    return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
  });
  const [bmi, setBmi] = useState(() => {
    const val = event.physicalExam?.bmi ?? event.vitals?.bmi;
    return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
  });
  const [bpMmHg, setBpMmHg] = useState(
    event.physicalExam?.bp_mmHg || event.vitals?.bloodPressure || '',
  );
  const [pulseBpm, setPulseBpm] = useState(() => {
    const val = event.physicalExam?.pulse_bpm ?? event.vitals?.pulseBpm;
    return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
  });
  const [temperatureC, setTemperatureC] = useState(() => {
    const val = event.physicalExam?.temperature_c ?? event.vitals?.temperatureC;
    return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
  });
  const [spo2Percent, setSpo2Percent] = useState(() => {
    const val = event.physicalExam?.spo2_percent ?? event.vitals?.spo2Percent;
    return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
  });
  const [respiratoryRatePerMin, setRespiratoryRatePerMin] = useState(() => {
    const val =
      event.physicalExam?.respiratory_rate_per_min ?? event.vitals?.respiratoryRatePerMin;
    return typeof val === 'number' && Number.isFinite(val) ? String(val) : '';
  });

  const displayAlertItems = useMemo(() => {
    const list: string[] = [];
    if (reviewAlerts.patientNameReason) list.push(reviewAlerts.patientNameReason);
    if (reviewAlerts.birthDateReason) list.push(reviewAlerts.birthDateReason);
    if (reviewAlerts.genderReason) list.push(reviewAlerts.genderReason);
    if (reviewAlerts.heightReason) list.push(reviewAlerts.heightReason);
    if (reviewAlerts.weightReason) list.push(reviewAlerts.weightReason);
    if (reviewAlerts.bmiReason) list.push(reviewAlerts.bmiReason);
    if (reviewAlerts.bpReason) list.push(reviewAlerts.bpReason);
    if (reviewAlerts.pulseReason) list.push(reviewAlerts.pulseReason);
    if (reviewAlerts.temperatureReason) list.push(reviewAlerts.temperatureReason);
    if (reviewAlerts.spo2Reason) list.push(reviewAlerts.spo2Reason);
    if (reviewAlerts.respiratoryRateReason) list.push(reviewAlerts.respiratoryRateReason);
    list.push(...reviewAlerts.generalReasons);
    return Array.from(new Set(list));
  }, [reviewAlerts]);

  const [diagnoses, setDiagnoses] = useState<string[]>(
    event.diagnoses && event.diagnoses.length > 0 ? [...event.diagnoses] : [],
  );
  const [medications, setMedications] = useState<EditableMedicationRow[]>(
    (event.medications || []).map((med) => ({
      name: med.name || '',
      dosage: med.dosage || '',
      frequency: med.frequency || '',
      duration: med.duration || '',
      quantity: med.quantity || '',
      timing: med.timing || '',
      instructions: med.instructions || '',
    })),
  );
  const [metrics, setMetrics] = useState<EditableMetricRow[]>(
    (event.metrics || []).map((met) => {
      const inlineNote = findMetricInlineNote(event, met);
      return {
        name: met.name || '',
        value: met.value !== undefined && met.value !== null ? String(met.value) : '',
        unit: met.unit || '',
        refRange: met.refRange || '',
        needsReview: Boolean(met.needsReview || inlineNote),
        reviewNote: inlineNote,
      };
    }),
  );
  const [vaccinations, setVaccinations] = useState<VaccinationRecord[]>(
    event.vaccinations && event.vaccinations.length > 0 ? [...event.vaccinations] : [],
  );
  const [imagingResults, setImagingResults] = useState<ImagingResult[]>(
    event.imagingResults && event.imagingResults.length > 0 ? [...event.imagingResults] : [],
  );
  const [advice, setAdvice] = useState(event.advice || '');
  const [nextFollowUp, setNextFollowUp] = useState(toIsoDateValue(event.nextFollowUp));
  const [notes, setNotes] = useState(event.notes || '');
  const [reviewNote, setReviewNote] = useState(event.reviewNote || '');

  useBackHandler(
    true,
    () => {
      if (!isSaving) onClose();
      return true;
    },
    BackPriority.TOP_MODAL,
  );

  const computedBmiSuggestion = useMemo(() => {
    const h = parseOptionalPositiveNumber(heightCm);
    const w = parseOptionalPositiveNumber(weightKg);
    if (!h || !w || h <= 50) return undefined;
    return Number((w / Math.pow(h / 100, 2)).toFixed(1));
  }, [heightCm, weightKg]);

  const currentBmiNum = parseOptionalPositiveNumber(bmi);
  const shouldShowBmiHelper = Boolean(
    computedBmiSuggestion !== undefined &&
      (reviewAlerts.bmiReason ||
        (currentBmiNum !== undefined && Math.abs(computedBmiSuggestion - currentBmiNum) >= 0.5)),
  );

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle || isSaving) return;

    const sourceMetricByIdentity = new Map<string, HealthMetric>();
    for (const src of event.metrics || []) {
      if (!src?.name) continue;
      const stdKey = standardizeMetricKey(src.standardKey || src.name, src.unit || '', src.name);
      if (stdKey) sourceMetricByIdentity.set(stdKey, src);
      sourceMetricByIdentity.set(sanitizeMetricName(src.name).toLowerCase(), src);
    }

    const nextDiagnoses = diagnoses.map((item) => item.trim()).filter(Boolean);

    const nextMedications: Medication[] = medications
      .filter((row) => row.name.trim())
      .map((row) => ({
        name: row.name.trim(),
        ...(row.dosage.trim() ? { dosage: row.dosage.trim() } : {}),
        ...(row.frequency.trim() ? { frequency: row.frequency.trim() } : {}),
        ...(row.duration.trim() ? { duration: row.duration.trim() } : {}),
        ...(row.quantity.trim() ? { quantity: row.quantity.trim() } : {}),
        ...(row.timing.trim() ? { timing: row.timing.trim() } : {}),
        ...(row.instructions.trim() ? { instructions: row.instructions.trim() } : {}),
      }));

    const nextMetrics: HealthMetric[] = metrics
      .filter((row) => row.name.trim() && row.value.trim())
      .map((row) => {
        const cleanedName = sanitizeMetricName(row.name.trim()) || row.name.trim();
        const trimmedUnit = row.unit.trim();
        const rawVal = row.value.trim();
        const numericCandidate = rawVal.replace(',', '.');
        const parsedNum = Number(numericCandidate);
        const metricValue: number | string = Number.isFinite(parsedNum) ? parsedNum : rawVal;
        const matchedSource =
          sourceMetricByIdentity.get(standardizeMetricKey(cleanedName, trimmedUnit, cleanedName)) ||
          sourceMetricByIdentity.get(cleanedName.toLowerCase());
        const resolvedUnit = trimmedUnit || matchedSource?.unit || '';
        const resolvedRef = row.refRange.trim() || matchedSource?.refRange;
        return {
          ...(matchedSource?.category ? { category: matchedSource.category } : {}),
          name: cleanedName,
          ...(matchedSource?.standardKey ? { standardKey: matchedSource.standardKey } : {}),
          value: metricValue,
          unit: resolvedUnit,
          ...(resolvedRef ? { refRange: resolvedRef } : {}),
          ...(matchedSource?.status && String(metricValue) === String(matchedSource.value)
            ? { status: matchedSource.status }
            : {}),
        };
      });

    const trimmedPatientName = patientName.trim() || undefined;
    const trimmedPatientBirthDate = patientBirthDate.trim() || undefined;
    const trimmedPatientGender = patientGender.trim() || undefined;

    const basePatientInfo = event.patientInfo ? { ...event.patientInfo } : {};
    delete basePatientInfo.name;
    delete basePatientInfo.birthDate;
    delete basePatientInfo.gender;
    const nextPatientInfoCandidate: PatientMetadata = {
      ...basePatientInfo,
      ...(trimmedPatientName ? { name: trimmedPatientName } : {}),
      ...(trimmedPatientBirthDate ? { birthDate: trimmedPatientBirthDate } : {}),
      ...(trimmedPatientGender ? { gender: trimmedPatientGender } : {}),
    };
    const nextPatientInfo =
      Object.keys(nextPatientInfoCandidate).length > 0 ? nextPatientInfoCandidate : undefined;

    const nextHeightCm = parseOptionalPositiveNumber(heightCm);
    const nextWeightKg = parseOptionalPositiveNumber(weightKg);
    const nextBmi = parseOptionalPositiveNumber(bmi);
    const nextBp = bpMmHg.trim() || undefined;
    const nextPulseBpm = parseOptionalPositiveNumber(pulseBpm);
    const nextTemperatureC = parseOptionalPositiveNumber(temperatureC);
    const nextSpo2Percent = parseOptionalPositiveNumber(spo2Percent);
    const nextRespiratoryRatePerMin = parseOptionalPositiveNumber(respiratoryRatePerMin);

    const nextPhysicalExamCandidate: PhysicalExam = {
      ...(nextHeightCm !== undefined ? { height_cm: nextHeightCm } : {}),
      ...(nextWeightKg !== undefined ? { weight_kg: nextWeightKg } : {}),
      ...(nextBmi !== undefined ? { bmi: nextBmi } : {}),
      ...(nextBp ? { bp_mmHg: nextBp } : {}),
      ...(nextPulseBpm !== undefined ? { pulse_bpm: nextPulseBpm } : {}),
      ...(nextTemperatureC !== undefined ? { temperature_c: nextTemperatureC } : {}),
      ...(nextSpo2Percent !== undefined ? { spo2_percent: nextSpo2Percent } : {}),
      ...(nextRespiratoryRatePerMin !== undefined
        ? { respiratory_rate_per_min: nextRespiratoryRatePerMin }
        : {}),
      ...(event.physicalExam?.classification
        ? { classification: event.physicalExam.classification }
        : {}),
    };
    const nextPhysicalExam =
      Object.keys(nextPhysicalExamCandidate).length > 0 ? nextPhysicalExamCandidate : undefined;

    const hasAnyVital = Boolean(
      nextBp ||
        nextHeightCm !== undefined ||
        nextWeightKg !== undefined ||
        nextBmi !== undefined ||
        nextPulseBpm !== undefined ||
        nextTemperatureC !== undefined ||
        nextSpo2Percent !== undefined ||
        nextRespiratoryRatePerMin !== undefined,
    );
    const nextVitals: VitalsSnapshot | undefined = hasAnyVital
      ? {
          bloodPressure: nextBp ?? null,
          heightCm: nextHeightCm ?? null,
          weightKg: nextWeightKg ?? null,
          pulseBpm: nextPulseBpm ?? null,
          bmi: nextBmi ?? null,
          temperatureC: nextTemperatureC ?? null,
          spo2Percent: nextSpo2Percent ?? null,
          respiratoryRatePerMin: nextRespiratoryRatePerMin ?? null,
        }
      : undefined;

    const nextVaccinations = vaccinations
      .map((v) => ({
        ...v,
        vaccineName: v.vaccineName?.trim() || '',
        administeredDate: v.administeredDate?.trim() || date.trim(),
      }))
      .filter((v) => v.vaccineName);

    const nextImagingResults = imagingResults
      .map((img) => ({
        modality: img.modality?.trim() || '',
        findings: img.findings?.trim() || '',
        conclusion: img.conclusion?.trim() || '',
      }))
      .filter((img) => img.modality || img.findings || img.conclusion);

    const trimmedReviewNote = reviewNote.trim();
    const shouldKeepReviewWarning =
      trimmedReviewNote.length > 0 &&
      trimmedReviewNote !== (event.reviewNote || '').trim();
    const { needsReview: _nr, reviewNote: _rn, ...baseEvent } = event;
    onSave({
      ...baseEvent,
      title: trimmedTitle,
      date: date.trim(),
      type,
      ...(typeManuallySet ? { typeManuallySet: true } : {}),
      facility: facility.trim() || undefined,
      doctorName: doctorName.trim() || undefined,
      patientName: trimmedPatientName,
      patientBirthDate: trimmedPatientBirthDate,
      patientGender: trimmedPatientGender,
      patientInfo: nextPatientInfo,
      physicalExam: nextPhysicalExam,
      vitals: nextVitals,
      diagnoses: nextDiagnoses,
      medications: nextMedications,
      metrics: nextMetrics,
      vaccinations: nextVaccinations.length > 0 ? nextVaccinations : undefined,
      imagingResults: nextImagingResults.length > 0 ? nextImagingResults : undefined,
      advice: advice.trim() || undefined,
      nextFollowUp: nextFollowUp.trim() || undefined,
      notes: notes.trim() || undefined,
      ...(shouldKeepReviewWarning
        ? { needsReview: true, reviewNote: trimmedReviewNote }
        : {}),
      ...(!shouldKeepReviewWarning ? { reviewedAt: new Date().toISOString() } : {}),
    });
  };

  const indexedMetrics = useMemo(() => {
    const wrapped = metrics.map((met, idx) => ({ met, idx }));
    const flagged = wrapped.filter((item) => item.met.needsReview);
    const regular = wrapped.filter((item) => !item.met.needsReview);
    return { flagged, regular };
  }, [metrics]);

  const genderHasCustomValue = Boolean(
    patientGender && !['male', 'female', 'other'].includes(patientGender),
  );

  const renderMetricRowCard = (met: EditableMetricRow, idx: number) => {
    const isFlagged = Boolean(met.needsReview);
    return (
      <div
        key={idx}
        className={`rounded-xl border p-2 space-y-1.5 min-w-0 transition-colors ${
          isFlagged
            ? 'border-amber-400 bg-amber-50/80 ring-1 ring-amber-200'
            : 'border-slate-200 bg-slate-50/70'
        }`}
      >
        {isFlagged && (
          <div className="flex items-start gap-1.5 rounded-lg bg-amber-100/90 border border-amber-300 px-2 py-1 text-[11px] font-medium text-amber-950">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              <span className="font-bold mr-1">Cần đối chiếu:</span>
              <span>
                {met.reviewNote ||
                  'Giá trị tăng/giảm đột biến đơn lẻ; kiểm tra lại với phiếu gốc.'}
              </span>
            </div>
          </div>
        )}
        <div className="flex items-center gap-1.5 min-w-0">
          <input
            aria-label="Tên chỉ số"
            placeholder="Tên chỉ số"
            value={met.name}
            onChange={(e) =>
              setMetrics((prev) =>
                prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)),
              )
            }
            className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => setMetrics((prev) => prev.filter((_, i) => i !== idx))}
            aria-label="Xóa chỉ số"
            className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 bg-white text-slate-400 hover:bg-rose-50 hover:text-rose-600 inline-flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1.5 min-w-0">
          <input
            aria-label="Giá trị"
            placeholder="Giá trị"
            value={met.value}
            onChange={(e) =>
              setMetrics((prev) =>
                prev.map((item, i) => (i === idx ? { ...item, value: e.target.value } : item)),
              )
            }
            className={`min-w-0 rounded-lg border bg-white px-2 py-1.5 text-[11px] tabular-nums focus:outline-none ${
              isFlagged
                ? 'border-amber-500 text-amber-950 font-bold ring-1 ring-amber-300 focus:border-emerald-500'
                : 'border-slate-200 text-slate-800 focus:border-emerald-500'
            }`}
          />
          <input
            aria-label="Đơn vị"
            placeholder="Đơn vị"
            value={met.unit}
            onChange={(e) =>
              setMetrics((prev) =>
                prev.map((item, i) => (i === idx ? { ...item, unit: e.target.value } : item)),
              )
            }
            className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
          />
          <input
            aria-label="Tham chiếu"
            placeholder="Tham chiếu"
            value={met.refRange}
            onChange={(e) =>
              setMetrics((prev) =>
                prev.map((item, i) =>
                  i === idx ? { ...item, refRange: e.target.value } : item,
                ),
              )
            }
            className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
          />
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 overflow-y-auto animate-in fade-in"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isSaving) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-label="Chỉnh sửa sự kiện y tế"
        className="my-auto w-full max-w-lg max-h-[90vh] overflow-y-auto overflow-x-hidden rounded-3xl bg-white p-4 sm:p-5 shadow-2xl space-y-3 text-xs"
      >
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
          <h3 className="text-sm font-extrabold text-slate-900">Chỉnh sửa sự kiện y tế</h3>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            aria-label="Đóng cửa sổ chỉnh sửa"
            className="h-8 w-8 rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-700 inline-flex items-center justify-center shrink-0 disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {reviewAlerts.hasAnyAlert && (
          <div className="rounded-2xl border border-amber-300 bg-amber-50/90 p-3 space-y-1.5 text-amber-950">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-extrabold text-xs text-amber-950">
                  Sự kiện đang có cảnh báo cần đối chiếu
                </p>
                <p className="text-[11px] leading-relaxed text-amber-900">
                  Các mục nghi ngờ sai lệch đã được đánh dấu trực tiếp bên dưới. Sửa ghi chú để giữ
                  cảnh báo sau khi lưu; nếu giữ nguyên ghi chú, nhấn <strong>Lưu</strong> để xác nhận
                  đã đối chiếu và tắt cảnh báo.
                </p>
                {displayAlertItems.length > 0 && (
                  <ul className="list-disc list-inside text-[11px] text-amber-900 space-y-0.5 pt-0.5">
                    {displayAlertItems.map((reason, i) => (
                      <li key={i}>{reason}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
            <label className="block text-[11px] font-bold text-amber-950">
              Ghi chú cần đối chiếu
              <textarea
                aria-label="Ghi chú cần đối chiếu"
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                rows={3}
                placeholder="Nhập hoặc chỉnh sửa lý do cần đối chiếu..."
                className="mt-1 w-full resize-y rounded-xl border border-amber-300 bg-white px-3 py-2 font-normal leading-relaxed text-amber-950 placeholder:text-amber-700/60 focus:border-amber-500 focus:outline-none"
              />
            </label>
          </div>
        )}

        <div className="space-y-3 min-w-0">
          <label className="block font-bold text-slate-700">
            Tiêu đề
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal text-slate-900 text-sm focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <div className="grid grid-cols-2 gap-2.5 min-w-0">
            <label className="block font-bold text-slate-700 min-w-0">
              Ngày
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
              />
            </label>
            <label className="block font-bold text-slate-700 min-w-0">
              Loại
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value as HealthEvent['type']);
                  setTypeManuallySet(true);
                }}
                className="mt-1 w-full rounded-xl border border-slate-200 px-2.5 py-2 font-normal text-slate-900 bg-white text-xs focus:border-emerald-500 focus:outline-none"
              >
                {eventTypeOptions.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 min-w-0">
            <label className="block font-bold text-slate-700 min-w-0">
              Cơ sở y tế
              <input
                value={facility}
                onChange={(e) => setFacility(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
              />
            </label>
            <label className="block font-bold text-slate-700 min-w-0">
              Bác sĩ
              <input
                value={doctorName}
                onChange={(e) => setDoctorName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
              />
            </label>
          </div>

          {/* Thông tin hành chính trên phiếu & Sinh hiệu */}
          <div
            className={`rounded-2xl border p-2.5 space-y-2.5 min-w-0 ${
              reviewAlerts.hasAdminOrPhysicalAlert
                ? 'border-amber-300 bg-amber-50/40'
                : 'border-slate-200 bg-slate-50/60'
            }`}
          >
            <button
              type="button"
              onClick={() => setShowAdminAndVitals((prev) => !prev)}
              aria-expanded={showAdminAndVitals}
              className="w-full flex items-center justify-between gap-2 text-left min-h-[32px]"
            >
              <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                <span className="font-bold text-slate-800">
                  Sinh hiệu & Thông tin trên phiếu
                </span>
                {reviewAlerts.hasAdminOrPhysicalAlert && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                    <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                    Cần đối chiếu
                  </span>
                )}
              </div>
              {showAdminAndVitals ? (
                <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
              )}
            </button>

            {showAdminAndVitals && (
              <div className="space-y-2.5 pt-1 border-t border-slate-200/70 min-w-0">
                {/* Thông tin hành chính */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 min-w-0">
                  <div className="min-w-0 sm:col-span-1">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Họ tên trên phiếu</span>
                        {reviewAlerts.patientNameReason && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-300 rounded-md px-1 py-0.2">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            Sai lệch
                          </span>
                        )}
                      </span>
                      <input
                        value={patientName}
                        onChange={(e) => setPatientName(e.target.value)}
                        placeholder={member?.name || 'Họ tên bệnh nhân'}
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-2 text-xs focus:outline-none ${
                          reviewAlerts.patientNameReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.patientNameReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.patientNameReason}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Ngày sinh trên phiếu</span>
                        {reviewAlerts.birthDateReason && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-300 rounded-md px-1 py-0.2">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            Sai lệch
                          </span>
                        )}
                      </span>
                      <input
                        value={patientBirthDate}
                        onChange={(e) => setPatientBirthDate(e.target.value)}
                        placeholder="YYYY-MM-DD hoặc DD/MM/YYYY"
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-2 text-xs focus:outline-none ${
                          reviewAlerts.birthDateReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.birthDateReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.birthDateReason}
                        {member?.birthDate
                          ? ` (Hồ sơ: ${formatDateVN(member.birthDate) || member.birthDate})`
                          : ''}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Giới tính trên phiếu</span>
                        {reviewAlerts.genderReason && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-300 rounded-md px-1 py-0.2">
                            <AlertTriangle className="w-2.5 h-2.5" />
                            Sai lệch
                          </span>
                        )}
                      </span>
                      <select
                        value={patientGender}
                        onChange={(e) => setPatientGender(e.target.value)}
                        className={`mt-1 w-full rounded-xl border bg-white px-2 py-2 text-xs focus:outline-none ${
                          reviewAlerts.genderReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      >
                        <option value="">Chưa ghi nhận</option>
                        <option value="male">Nam</option>
                        <option value="female">Nữ</option>
                        <option value="other">Khác</option>
                        {genderHasCustomValue && (
                          <option value={patientGender}>{patientGender}</option>
                        )}
                      </select>
                    </label>
                    {reviewAlerts.genderReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.genderReason}
                        {member?.gender ? ` (Hồ sơ: ${formatGenderLabel(member.gender)})` : ''}
                      </p>
                    )}
                  </div>
                </div>

                {/* Thể lực: Chiều cao, Cân nặng, BMI */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 min-w-0">
                  <div className="min-w-0">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Chiều cao (cm)</span>
                        {reviewAlerts.heightReason && (
                          <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        )}
                      </span>
                      <input
                        inputMode="decimal"
                        value={heightCm}
                        onChange={(e) => setHeightCm(e.target.value)}
                        placeholder="VD: 165"
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-1.5 text-xs tabular-nums focus:outline-none ${
                          reviewAlerts.heightReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.heightReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.heightReason}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Cân nặng (kg)</span>
                        {reviewAlerts.weightReason && (
                          <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        )}
                      </span>
                      <input
                        inputMode="decimal"
                        value={weightKg}
                        onChange={(e) => setWeightKg(e.target.value)}
                        placeholder="VD: 58"
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-1.5 text-xs tabular-nums focus:outline-none ${
                          reviewAlerts.weightReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.weightReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.weightReason}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0 col-span-2 sm:col-span-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-slate-700 inline-flex items-center gap-1">
                        <span>BMI</span>
                        {reviewAlerts.bmiReason && (
                          <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        )}
                      </span>
                      {shouldShowBmiHelper && computedBmiSuggestion !== undefined && (
                        <button
                          type="button"
                          onClick={() => setBmi(String(computedBmiSuggestion))}
                          className="text-[10px] font-bold text-emerald-700 hover:text-emerald-800 underline"
                        >
                          Dùng ~{computedBmiSuggestion}
                        </button>
                      )}
                    </div>
                    <input
                      aria-label="BMI"
                      inputMode="decimal"
                      value={bmi}
                      onChange={(e) => setBmi(e.target.value)}
                      placeholder="VD: 21.3"
                      className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-1.5 text-xs tabular-nums focus:outline-none ${
                        reviewAlerts.bmiReason
                          ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                          : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                      }`}
                    />
                    {reviewAlerts.bmiReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.bmiReason}
                      </p>
                    )}
                  </div>
                </div>

                {/* Sinh hiệu chính: Huyết áp, Mạch, Thân nhiệt */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 min-w-0">
                  <div className="min-w-0">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Huyết áp (mmHg)</span>
                        {reviewAlerts.bpReason && (
                          <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        )}
                      </span>
                      <input
                        value={bpMmHg}
                        onChange={(e) => setBpMmHg(e.target.value)}
                        placeholder="VD: 120/80"
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-1.5 text-xs tabular-nums focus:outline-none ${
                          reviewAlerts.bpReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.bpReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.bpReason}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Mạch (lần/phút)</span>
                        {reviewAlerts.pulseReason && (
                          <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        )}
                      </span>
                      <input
                        inputMode="numeric"
                        value={pulseBpm}
                        onChange={(e) => setPulseBpm(e.target.value)}
                        placeholder="VD: 75"
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-1.5 text-xs tabular-nums focus:outline-none ${
                          reviewAlerts.pulseReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.pulseReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.pulseReason}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0 col-span-2 sm:col-span-1">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Thân nhiệt (°C)</span>
                        {reviewAlerts.temperatureReason && (
                          <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        )}
                      </span>
                      <input
                        inputMode="decimal"
                        value={temperatureC}
                        onChange={(e) => setTemperatureC(e.target.value)}
                        placeholder="VD: 36.8"
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-1.5 text-xs tabular-nums focus:outline-none ${
                          reviewAlerts.temperatureReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.temperatureReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.temperatureReason}
                      </p>
                    )}
                  </div>
                </div>

                {/* Sinh hiệu bổ sung: SpO2, Nhịp thở */}
                <div className="grid grid-cols-2 gap-2 min-w-0">
                  <div className="min-w-0">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>SpO2 (%)</span>
                        {reviewAlerts.spo2Reason && (
                          <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        )}
                      </span>
                      <input
                        inputMode="numeric"
                        value={spo2Percent}
                        onChange={(e) => setSpo2Percent(e.target.value)}
                        placeholder="VD: 98"
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-1.5 text-xs tabular-nums focus:outline-none ${
                          reviewAlerts.spo2Reason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.spo2Reason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.spo2Reason}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0">
                    <label className="block font-bold text-slate-700 min-w-0">
                      <span className="inline-flex items-center gap-1 flex-wrap">
                        <span>Nhịp thở (lần/phút)</span>
                        {reviewAlerts.respiratoryRateReason && (
                          <AlertTriangle className="w-3 h-3 text-amber-700 shrink-0" />
                        )}
                      </span>
                      <input
                        inputMode="numeric"
                        value={respiratoryRatePerMin}
                        onChange={(e) => setRespiratoryRatePerMin(e.target.value)}
                        placeholder="VD: 18"
                        className={`mt-1 w-full rounded-xl border bg-white px-2.5 py-1.5 text-xs tabular-nums focus:outline-none ${
                          reviewAlerts.respiratoryRateReason
                            ? 'border-amber-500 ring-1 ring-amber-300 font-bold text-amber-950 focus:border-emerald-500'
                            : 'border-slate-200 font-normal text-slate-900 focus:border-emerald-500'
                        }`}
                      />
                    </label>
                    {reviewAlerts.respiratoryRateReason && (
                      <p className="mt-1 text-[10px] leading-snug text-amber-900 font-medium">
                        {reviewAlerts.respiratoryRateReason}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-slate-700">Chẩn đoán</span>
              <button
                type="button"
                onClick={() => setDiagnoses((prev) => [...prev, ''])}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
              >
                <Plus className="w-3 h-3" />
                <span>Thêm</span>
              </button>
            </div>
            {diagnoses.map((diag, idx) => (
              <div key={idx} className="flex items-center gap-1.5 min-w-0">
                <input
                  value={diag}
                  onChange={(e) =>
                    setDiagnoses((prev) => prev.map((item, i) => (i === idx ? e.target.value : item)))
                  }
                  className="flex-1 min-w-0 rounded-xl border border-slate-200 px-3 py-2 font-normal text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setDiagnoses((prev) => prev.filter((_, i) => i !== idx))}
                  aria-label="Xóa chẩn đoán"
                  className="h-9 w-9 shrink-0 rounded-xl border border-slate-200 text-slate-400 hover:bg-rose-50 hover:text-rose-600 inline-flex items-center justify-center"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-slate-700">Đơn thuốc</span>
              <button
                type="button"
                onClick={() =>
                  setMedications((prev) => [
                    ...prev,
                    {
                      name: '',
                      dosage: '',
                      frequency: '',
                      duration: '',
                      quantity: '',
                      timing: '',
                      instructions: '',
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
              >
                <Plus className="w-3 h-3" />
                <span>Thêm</span>
              </button>
            </div>
            {medications.map((med, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-1.5 min-w-0"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <input
                    aria-label="Tên thuốc"
                    placeholder="Tên thuốc"
                    value={med.name}
                    onChange={(e) =>
                      setMedications((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item)),
                      )
                    }
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setMedications((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label="Xóa thuốc"
                    className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 bg-white text-slate-400 hover:bg-rose-50 hover:text-rose-600 inline-flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5 min-w-0">
                  <input
                    aria-label="Liều dùng"
                    placeholder="Liều"
                    value={med.dosage}
                    onChange={(e) =>
                      setMedications((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, dosage: e.target.value } : item)),
                      )
                    }
                    className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    aria-label="Tần suất"
                    placeholder="Tần suất"
                    value={med.frequency}
                    onChange={(e) =>
                      setMedications((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, frequency: e.target.value } : item)),
                      )
                    }
                    className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    aria-label="Thời gian"
                    placeholder="Thời gian"
                    value={med.duration}
                    onChange={(e) =>
                      setMedications((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, duration: e.target.value } : item)),
                      )
                    }
                    className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-1.5 min-w-0">
                  <input
                    aria-label="Số lượng"
                    placeholder="Số lượng"
                    value={med.quantity}
                    onChange={(e) =>
                      setMedications((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, quantity: e.target.value } : item)),
                      )
                    }
                    className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    aria-label="Cách dùng"
                    placeholder="Cách dùng"
                    value={med.instructions}
                    onChange={(e) =>
                      setMedications((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, instructions: e.target.value } : item,
                        ),
                      )
                    }
                    className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="font-bold text-slate-700">Chỉ số</span>
                {indexedMetrics.flagged.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                    <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                    {indexedMetrics.flagged.length} cần đối chiếu
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() =>
                  setMetrics((prev) => [...prev, { name: '', value: '', unit: '', refRange: '' }])
                }
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
              >
                <Plus className="w-3 h-3" />
                <span>Thêm</span>
              </button>
            </div>
            {indexedMetrics.flagged.map(({ met, idx }) => renderMetricRowCard(met, idx))}
            {indexedMetrics.regular.map(({ met, idx }) => renderMetricRowCard(met, idx))}
          </div>

          {/* Tiêm chủng */}
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-slate-700">Tiêm chủng</span>
              <button
                type="button"
                onClick={() =>
                  setVaccinations((prev) => [
                    ...prev,
                    {
                      vaccineName: '',
                      targetDisease: '',
                      doseNumber: '',
                      lotNumber: '',
                      administeredDate: date || new Date().toISOString().slice(0, 10),
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
              >
                <Plus className="w-3 h-3" />
                <span>Thêm vắc-xin</span>
              </button>
            </div>
            {vaccinations.map((vax, idx) => (
              <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-1.5 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <input
                    aria-label="Tên vắc-xin"
                    placeholder="Tên vắc-xin (VD: Engerix-B)"
                    value={vax.vaccineName}
                    onChange={(e) =>
                      setVaccinations((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, vaccineName: e.target.value } : item)),
                      )
                    }
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setVaccinations((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label="Xóa vắc-xin"
                    className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 bg-white text-slate-400 hover:bg-rose-50 hover:text-rose-600 inline-flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-1.5 min-w-0">
                  <input
                    aria-label="Phòng bệnh"
                    placeholder="Phòng bệnh"
                    value={vax.targetDisease || ''}
                    onChange={(e) =>
                      setVaccinations((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, targetDisease: e.target.value } : item)),
                      )
                    }
                    className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    aria-label="Mũi số"
                    placeholder="Mũi số (VD: 1)"
                    value={vax.doseNumber !== undefined ? String(vax.doseNumber) : ''}
                    onChange={(e) =>
                      setVaccinations((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, doseNumber: e.target.value } : item)),
                      )
                    }
                    className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
                  />
                  <input
                    aria-label="Số lô"
                    placeholder="Số lô"
                    value={vax.lotNumber || ''}
                    onChange={(e) =>
                      setVaccinations((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, lotNumber: e.target.value } : item)),
                      )
                    }
                    className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-slate-800 text-[11px] focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Kết quả hình ảnh */}
          <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-slate-700">Kết quả hình ảnh</span>
              <button
                type="button"
                onClick={() =>
                  setImagingResults((prev) => [...prev, { modality: '', findings: '', conclusion: '' }])
                }
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100"
              >
                <Plus className="w-3 h-3" />
                <span>Thêm hình ảnh</span>
              </button>
            </div>
            {imagingResults.map((img, idx) => (
              <div key={idx} className="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-1.5 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <input
                    aria-label="Loại kỹ thuật"
                    placeholder="Loại kỹ thuật (VD: Siêu âm, X-Quang)"
                    value={img.modality}
                    onChange={(e) =>
                      setImagingResults((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, modality: e.target.value } : item)),
                      )
                    }
                    className="flex-1 min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setImagingResults((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label="Xóa kết quả hình ảnh"
                    className="h-8 w-8 shrink-0 rounded-lg border border-slate-200 bg-white text-slate-400 hover:bg-rose-50 hover:text-rose-600 inline-flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  aria-label="Mô tả / Hình ảnh tổn thương"
                  placeholder="Mô tả / Hình ảnh tổn thương"
                  value={img.findings}
                  onChange={(e) =>
                    setImagingResults((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, findings: e.target.value } : item)),
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-800 text-xs focus:border-emerald-500 focus:outline-none"
                />
                <input
                  aria-label="Kết luận"
                  placeholder="Kết luận"
                  value={img.conclusion}
                  onChange={(e) =>
                    setImagingResults((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, conclusion: e.target.value } : item)),
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-800 text-xs focus:border-emerald-500 focus:outline-none"
                />
              </div>
            ))}
          </div>

          <label className="block font-bold text-slate-700">
            Lời dặn
            <textarea
              rows={2}
              value={advice}
              onChange={(e) => setAdvice(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="block font-bold text-slate-700">
            Tái khám
            <input
              type="date"
              value={nextFollowUp}
              onChange={(e) => setNextFollowUp(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
            />
          </label>

          <label className="block font-bold text-slate-700">
            Ghi chú
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 font-normal text-slate-900 text-xs focus:border-emerald-500 focus:outline-none"
            />
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-200 font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
          >
            Hủy
          </button>
          <button
            type="submit"
            disabled={isSaving || !title.trim()}
            className="min-h-[40px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-extrabold shadow-xs transition-all disabled:opacity-50"
          >
            {isSaving ? 'Đang lưu...' : reviewAlerts.hasAnyAlert ? 'Lưu & tắt cảnh báo' : 'Lưu'}
          </button>
        </div>
      </form>
    </div>
  );
}
