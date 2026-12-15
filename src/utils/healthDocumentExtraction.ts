import type { HealthMetric, JsonValue, LabMetadata, PatientMetadata, VitalsSnapshot } from '../types';
import {
  areDistinctClinicalTests,
  cleanAndDeduplicateDiagnoses,
  cleanAndDeduplicateMedications,
  deduplicateAdviceText,
  mergeExtractedDataRecords,
  normalizeModalityKey,
  removeVietnameseAccents,
} from './deduplicationService';
import { classifyHealthMetricForDisplay } from './healthMetricService';
import {
  areCompatibleMetricUnits,
  extractBloodPressureFromLabeledText,
  extractSplitRecoveredMetrics,
  isAdviceLeakedBloodPressure,
  isAdviceOrGoalText,
  isAllowedSecondaryMetricUnit,
  isBloodPressureRangeOrGoalString,
  normalizeMetricUnitToken,
  sanitizeMetricCrossColumnLeak,
  standardizeMetricKey,
} from './healthRecordService';
import { classifyHealthEventType, cleanHospitalizationRecord } from './healthEventType';
import {
  extractPatientNameFallbackFromText,
  isRecognizablePatientName,
  sanitizeOcrPatientName,
} from './ocrSubjectRouting';
import { normalizeVietnamese } from './formatters';

type JsonRecord = Record<string, unknown>;

export interface ExtractedPageBatch {
  firstPage: number;
  lastPage: number;
  extracted: JsonRecord;
  modelUsed?: string;
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlaceholderFieldValue(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/^[-–—.?]+$/.test(trimmed)) return true;
  const normalized = normalizeVietnamese(trimmed);
  return ['na', 'n a', 'unknown', 'khong ro', 'chua ro', 'khong co', 'null', 'undefined', 'none'].includes(
    normalized,
  );
}

function cleanOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || isPlaceholderFieldValue(trimmed)) return undefined;
  return trimmed;
}

function cleanOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(',', '.');
    if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
      const parsed = Number(cleaned);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return null;
}

function normalizeGenderForRange(gender?: unknown): 'male' | 'female' | 'other' | undefined {
  if (typeof gender !== 'string') return undefined;
  const norm = normalizeVietnamese(gender);
  if (!norm) return undefined;
  if (norm === 'male' || norm === 'nam' || norm === 'm') return 'male';
  if (norm === 'female' || norm === 'nu' || norm === 'f') return 'female';
  return 'other';
}

function parseRawMetricScalarAndUnit(
  rawValue: unknown,
  rawUnit: unknown,
): { value: number | string; unit: string } | undefined {
  let unit = cleanOptionalString(rawUnit) || '';

  if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
    return { value: rawValue, unit };
  }

  if (typeof rawValue !== 'string') return undefined;
  const rawVal = rawValue.trim();
  if (!rawVal || isPlaceholderFieldValue(rawVal)) return undefined;

  const comparatorWithUnit = rawVal.match(
    /^([><]=?)\s*(-?\d+(?:[.,]\d+)?)(?:\s+([a-zA-Zµμ/%^0-9]+(?:\/[a-zA-Zµμ0-9^]+)?))?$/,
  );
  if (comparatorWithUnit) {
    const op = comparatorWithUnit[1];
    const numStr = comparatorWithUnit[2].replace(',', '.');
    const inlineUnit = comparatorWithUnit[3];
    if (!unit && inlineUnit && !/^[HLhl*]+$/.test(inlineUnit)) {
      unit = inlineUnit.trim();
    }
    return { value: `${op} ${numStr}`, unit };
  }

  const numericWithUnit = rawVal.match(
    /^(-?\d+(?:[.,]\d+)?)\s*([a-zA-Zµμ/%^0-9]+(?:\/[a-zA-Zµμ0-9^]+)?)?$/,
  );
  if (numericWithUnit) {
    const parsedNum = Number(numericWithUnit[1].replace(',', '.'));
    if (Number.isFinite(parsedNum)) {
      if (!unit && numericWithUnit[2] && !/^[HLhl*]+$/.test(numericWithUnit[2])) {
        unit = numericWithUnit[2].trim();
      }
      return { value: parsedNum, unit };
    }
  }

  return { value: rawVal, unit };
}

function extractEmbeddedMetadataFromHeader(text: string): {
  birthDate?: string;
  gender?: string;
  fileId?: string;
  idNumber?: string;
  address?: string;
} {
  const result: {
    birthDate?: string;
    gender?: string;
    fileId?: string;
    idNumber?: string;
    address?: string;
  } = {};

  const birthMatch = text.match(
    /(?:ngày\s*sinh|ngay\s*sinh|năm\s*sinh|nam\s*sinh|dob|sinh\s*ngày)\s*[:\-–]?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{4}|\d{4}[/-]\d{1,2}[/-]\d{1,2})/i,
  );
  if (birthMatch) {
    result.birthDate = birthMatch[1];
  } else {
    const yearMatch = text.match(/(?:năm\s*sinh|nam\s*sinh|sinh\s*năm)\s*[:\-–]?\s*(\d{4})\b/i);
    if (yearMatch) result.birthDate = yearMatch[1];
  }

  const genderMatch = text.match(
    /(?:giới\s*tính|gioi\s*tinh|gender|sex)\s*[:\-–]?\s*(nam|nữ|nu|male|female)\b/i,
  );
  if (genderMatch) {
    result.gender = genderMatch[1];
  }

  const fileIdMatch = text.match(
    /(?:mã\s*(?:hồ\s*sơ|hs|bn|nb|y\s*tế|bệnh\s*nhân)|ma\s*(?:ho\s*so|hs|bn)|file\s*id|pid)\s*[:\-–]?\s*([a-zA-Z0-9_-]+)/i,
  );
  if (fileIdMatch) {
    result.fileId = fileIdMatch[1];
  }

  const idNumMatch = text.match(
    /(?:số\s*định\s*danh|so\s*dinh\s*danh|cccd|cmnd|căn\s*cước)\s*[:\-–]?\s*(\d{9,12})\b/i,
  );
  if (idNumMatch) {
    result.idNumber = idNumMatch[1];
  }

  const addrMatch = text.match(
    /(?:địa\s*chỉ|dia\s*chi|address)\s*[:\-–]?\s*([^:;\n\r]+?)(?=\s*(?:mã\s*(?:hồ\s*sơ|hs|bn)|tên\s*đơn\s*vị|công\s*ty|điện\s*thoại|sđt|chẩn\s*đoán|$))/i,
  );
  if (addrMatch && addrMatch[1].trim() && addrMatch[1].trim() !== '-') {
    result.address = addrMatch[1].trim();
  }

  return result;
}

function normalizePatientMetadata(raw: unknown): PatientMetadata | undefined {
  if (!isRecord(raw)) return undefined;
  const rawName = cleanOptionalString(raw.name);
  const embedded = rawName ? extractEmbeddedMetadataFromHeader(rawName) : {};
  const sanitizedName = rawName ? sanitizeOcrPatientName(rawName) : undefined;
  const finalName = sanitizedName || rawName;

  const birthDate = cleanOptionalString(raw.birth_date ?? raw.birthDate) || embedded.birthDate;
  const gender = cleanOptionalString(raw.gender) || embedded.gender;
  const fileId = cleanOptionalString(raw.file_id ?? raw.fileId) || embedded.fileId;
  const idNumber = cleanOptionalString(raw.id_number ?? raw.idNumber) || embedded.idNumber;
  const address = cleanOptionalString(raw.address) || embedded.address;

  const info: PatientMetadata = {
    ...(finalName ? { name: finalName } : {}),
    ...(birthDate ? { birthDate } : {}),
    ...(gender ? { gender } : {}),
    ...(fileId ? { fileId } : {}),
    ...(idNumber ? { idNumber } : {}),
    ...(address ? { address } : {}),
  };
  return Object.keys(info).length > 0 ? info : undefined;
}

function normalizeLabMetadata(raw: unknown): LabMetadata | undefined {
  if (!isRecord(raw)) return undefined;
  const rawDevices = Array.isArray(raw.analyzer_devices)
    ? raw.analyzer_devices
    : Array.isArray(raw.analyzerDevices)
      ? raw.analyzerDevices
      : [];
  const analyzerDevices = Array.from(
    new Set(
      rawDevices
        .map((item) => cleanOptionalString(item))
        .filter((item): item is string => Boolean(item)),
    ),
  );

  const meta: LabMetadata = {
    ...(cleanOptionalString(raw.facility) ? { facility: cleanOptionalString(raw.facility) } : {}),
    ...(cleanOptionalString(raw.doctor_name ?? raw.doctorName)
      ? { doctorName: cleanOptionalString(raw.doctor_name ?? raw.doctorName) }
      : {}),
    ...(cleanOptionalString(raw.registration_time ?? raw.registrationTime)
      ? { registrationTime: cleanOptionalString(raw.registration_time ?? raw.registrationTime) }
      : {}),
    ...(cleanOptionalString(raw.sampling_time ?? raw.samplingTime)
      ? { samplingTime: cleanOptionalString(raw.sampling_time ?? raw.samplingTime) }
      : {}),
    ...(cleanOptionalString(raw.receipt_time ?? raw.receiptTime)
      ? { receiptTime: cleanOptionalString(raw.receipt_time ?? raw.receiptTime) }
      : {}),
    ...(cleanOptionalString(raw.report_time ?? raw.reportTime)
      ? { reportTime: cleanOptionalString(raw.report_time ?? raw.reportTime) }
      : {}),
    ...(analyzerDevices.length > 0 ? { analyzerDevices } : {}),
  };
  return Object.keys(meta).length > 0 ? meta : undefined;
}

function normalizeVitalsSnapshot(raw: unknown): VitalsSnapshot | undefined {
  if (!isRecord(raw)) return undefined;
  const rawBloodPressure = cleanOptionalString(raw.blood_pressure ?? raw.bloodPressure);
  const bloodPressure =
    rawBloodPressure && !isBloodPressureRangeOrGoalString(rawBloodPressure)
      ? rawBloodPressure
      : null;
  const heightCm = cleanOptionalNumber(raw.height_cm ?? raw.heightCm);
  const weightKg = cleanOptionalNumber(raw.weight_kg ?? raw.weightKg);
  const pulseBpm = cleanOptionalNumber(raw.pulse_bpm ?? raw.pulseBpm);
  const bmi = cleanOptionalNumber(raw.bmi);
  const temperatureC = cleanOptionalNumber(raw.temperature_c ?? raw.temperatureC);
  const spo2Percent = cleanOptionalNumber(raw.spo2_percent ?? raw.spo2Percent);
  const respiratoryRatePerMin = cleanOptionalNumber(
    raw.respiratory_rate_per_min ?? raw.respiratoryRatePerMin,
  );
  return {
    bloodPressure,
    heightCm,
    weightKg,
    ...(pulseBpm !== null ? { pulseBpm } : {}),
    ...(bmi !== null ? { bmi } : {}),
    ...(temperatureC !== null ? { temperatureC } : {}),
    ...(spo2Percent !== null ? { spo2Percent } : {}),
    ...(respiratoryRatePerMin !== null ? { respiratoryRatePerMin } : {}),
  };
}

function cleanRecommendationsList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const text = item.trim().replace(/^[-*•+]\s*/, '').trim();
    if (!text || isPlaceholderFieldValue(text)) continue;
    const norm = normalizeVietnamese(text);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    cleaned.push(text);
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

export function cleanExtractedJson(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new Error('Phản hồi Gemini không phải một JSON object.');
  const result = { ...value };
  const expectedResultDate = cleanOptionalString(result.expectedResultDate ?? result.expected_result_date);
  const expectedResultDescription = cleanOptionalString(
    result.expectedResultDescription ?? result.expected_result_description,
  );
  delete result.expected_result_date;
  delete result.expected_result_description;
  if (expectedResultDate) result.expectedResultDate = expectedResultDate;
  if (expectedResultDescription) result.expectedResultDescription = expectedResultDescription;

  if (Array.isArray(result.diagnoses)) {
    result.diagnoses = cleanAndDeduplicateDiagnoses(result.diagnoses.map(String));
  }

  if (Array.isArray(result.medications)) {
    result.medications = cleanAndDeduplicateMedications(
      result.medications.filter(isRecord) as any,
    );
  }

  if (typeof result.patientName === 'string') {
    const rawPatientName = result.patientName;
    const embedded = extractEmbeddedMetadataFromHeader(rawPatientName);
    if ((isPlaceholderFieldValue(result.patientBirthDate) || !result.patientBirthDate) && embedded.birthDate) {
      result.patientBirthDate = embedded.birthDate;
    }
    if ((isPlaceholderFieldValue(result.patientGender) || !result.patientGender) && embedded.gender) {
      result.patientGender = embedded.gender;
    }
    const sanitized = sanitizeOcrPatientName(rawPatientName);
    if (sanitized) {
      result.patientName = sanitized;
    }
  }

  const normalizedPatientInfo =
    normalizePatientMetadata(result.patientInfo) || normalizePatientMetadata(result.patient_info);
  delete result.patient_info;
  if (normalizedPatientInfo) {
    result.patientInfo = normalizedPatientInfo;
    if ((isPlaceholderFieldValue(result.patientName) || !result.patientName) && normalizedPatientInfo.name) {
      result.patientName = normalizedPatientInfo.name;
    }
    if ((isPlaceholderFieldValue(result.patientBirthDate) || !result.patientBirthDate) && normalizedPatientInfo.birthDate) {
      result.patientBirthDate = normalizedPatientInfo.birthDate;
    }
    if ((isPlaceholderFieldValue(result.patientGender) || !result.patientGender) && normalizedPatientInfo.gender) {
      result.patientGender = normalizedPatientInfo.gender;
    }
  }

  if (typeof result.patientName === 'string') {
    const sanitized = sanitizeOcrPatientName(result.patientName);
    if (sanitized) {
      result.patientName = sanitized;
      if (result.patientInfo && isRecord(result.patientInfo)) {
        result.patientInfo.name = sanitized;
      }
    }
  }

  const normalizedLabMetadata =
    normalizeLabMetadata(result.labMetadata) || normalizeLabMetadata(result.lab_metadata);
  delete result.lab_metadata;
  if (normalizedLabMetadata) {
    result.labMetadata = normalizedLabMetadata;
    if (isPlaceholderFieldValue(result.facility) && normalizedLabMetadata.facility) {
      result.facility = normalizedLabMetadata.facility;
    }
    if (isPlaceholderFieldValue(result.doctorName) && normalizedLabMetadata.doctorName) {
      result.doctorName = normalizedLabMetadata.doctorName;
    }
  }

  const normalizedVitals = normalizeVitalsSnapshot(result.vitals);
  if (normalizedVitals) {
    result.vitals = normalizedVitals;
    const hasNonNullVitals =
      normalizedVitals.bloodPressure !== null ||
      normalizedVitals.heightCm !== null ||
      normalizedVitals.weightKg !== null ||
      normalizedVitals.pulseBpm != null ||
      normalizedVitals.bmi != null ||
      normalizedVitals.temperatureC != null ||
      normalizedVitals.spo2Percent != null ||
      normalizedVitals.respiratoryRatePerMin != null;
    if (hasNonNullVitals) {
      const exam = isRecord(result.physicalExam) ? { ...result.physicalExam } : {};
      if (exam.height_cm === undefined && normalizedVitals.heightCm !== null) exam.height_cm = normalizedVitals.heightCm;
      if (exam.weight_kg === undefined && normalizedVitals.weightKg !== null) exam.weight_kg = normalizedVitals.weightKg;
      if (exam.bp_mmHg === undefined && normalizedVitals.bloodPressure !== null) exam.bp_mmHg = normalizedVitals.bloodPressure;
      if (exam.pulse_bpm === undefined && normalizedVitals.pulseBpm != null) exam.pulse_bpm = normalizedVitals.pulseBpm;
      if (exam.bmi === undefined && normalizedVitals.bmi != null) exam.bmi = normalizedVitals.bmi;
      if (exam.temperature_c === undefined && normalizedVitals.temperatureC != null) exam.temperature_c = normalizedVitals.temperatureC;
      if (exam.spo2_percent === undefined && normalizedVitals.spo2Percent != null) exam.spo2_percent = normalizedVitals.spo2Percent;
      if (
        exam.respiratory_rate_per_min === undefined &&
        normalizedVitals.respiratoryRatePerMin != null
      ) {
        exam.respiratory_rate_per_min = normalizedVitals.respiratoryRatePerMin;
      }
      result.physicalExam = exam;
    }
  }

  if (Array.isArray(result.extractedFields)) {
    const mergedExtracted: JsonRecord = isRecord(result.extractedData) ? { ...result.extractedData } : {};
    for (const item of result.extractedFields) {
      if (!isRecord(item)) continue;
      const key = cleanOptionalString(item.key);
      const val = cleanOptionalString(item.value);
      if (key && val && mergedExtracted[key] === undefined) {
        mergedExtracted[key] = val;
      }
    }
    if (Object.keys(mergedExtracted).length > 0) {
      result.extractedData = mergedExtracted;
    }
    delete result.extractedFields;
  }

  if (Array.isArray(result.tests)) {
    const rawMetrics: unknown[] = Array.isArray(result.metrics) ? [...result.metrics] : [];
    for (const test of result.tests) {
      if (!isRecord(test)) continue;
      rawMetrics.push({
        category: cleanOptionalString(test.category),
        name: test.name,
        standardKey: test.standardKey || test.name,
        value: test.value,
        secondaryValue: test.secondary_value ?? test.secondaryValue,
        unit: typeof test.unit === 'string' ? test.unit : '',
        secondaryUnit: cleanOptionalString(test.secondary_unit ?? test.secondaryUnit),
        refRange: cleanOptionalString(test.reference_range ?? test.refRange),
        interpretationNote: cleanOptionalString(test.interpretation_note ?? test.interpretationNote),
        __fromTests: true,
      });
    }
    result.metrics = rawMetrics;
    delete result.tests;
  }

  const cleanedRecommendations = cleanRecommendationsList(result.recommendations);
  if (cleanedRecommendations) {
    result.recommendations = cleanedRecommendations;
    if (!result.advice || typeof result.advice !== 'string' || !result.advice.trim()) {
      result.advice = cleanedRecommendations.join('\n');
    }
  } else {
    delete result.recommendations;
  }

  if (typeof result.advice === 'string') {
    result.advice = deduplicateAdviceText(result.advice) || result.advice.trim();
  }

  const resolvedGender = normalizeGenderForRange(result.patientGender);

  if (Array.isArray(result.metrics)) {
    const metrics = new Map<string, JsonRecord>();
    for (const metric of result.metrics) {
      if (!isRecord(metric) || typeof metric.name !== 'string' || !metric.name.trim()) continue;
      const name = metric.name.trim();
      const parsedPrimary = parseRawMetricScalarAndUnit(metric.value, metric.unit);
      if (!parsedPrimary) continue;

      const parsedSecondary =
        metric.secondaryValue !== undefined
          ? parseRawMetricScalarAndUnit(metric.secondaryValue, metric.secondaryUnit)
          : undefined;

      const category = cleanOptionalString(metric.category);
      const rawKey =
        typeof metric.standardKey === 'string' && metric.standardKey.trim()
          ? metric.standardKey
          : name;

      const standardKey = standardizeMetricKey(rawKey, parsedPrimary.unit, name, category || '');

      const hasRichExtractionFields = Boolean(
        metric.__fromTests ||
          category ||
          parsedSecondary ||
          metric.interpretationNote !== undefined ||
          metric.needsAttention !== undefined ||
          metric.status !== undefined,
      );

      const sanitizedMetric = sanitizeMetricCrossColumnLeak({
        category,
        name,
        standardKey,
        value: parsedPrimary.value,
        unit: parsedPrimary.unit,
        ...(parsedSecondary ? { secondaryValue: parsedSecondary.value, ...(parsedSecondary.unit ? { secondaryUnit: parsedSecondary.unit } : {}) } : {}),
        refRange: cleanOptionalString(metric.refRange),
      });

      const { __fromTests: _discardFlag, ...metricBase } = metric;
      const baseCleanedMetric: JsonRecord = {
        ...metricBase,
        name: sanitizedMetric.name,
        standardKey: sanitizedMetric.standardKey || standardKey,
        value: sanitizedMetric.value,
        unit: sanitizedMetric.unit,
      };

      if (category) {
        baseCleanedMetric.category = category;
      } else {
        delete baseCleanedMetric.category;
      }

      if (sanitizedMetric.secondaryValue !== undefined) {
        baseCleanedMetric.secondaryValue = sanitizedMetric.secondaryValue;
        if (sanitizedMetric.secondaryUnit) {
          baseCleanedMetric.secondaryUnit = sanitizedMetric.secondaryUnit;
        }
      } else {
        delete baseCleanedMetric.secondaryValue;
        delete baseCleanedMetric.secondaryUnit;
      }

      const refRange = cleanOptionalString(metric.refRange);
      if (refRange) {
        baseCleanedMetric.refRange = refRange;
      } else {
        delete baseCleanedMetric.refRange;
      }

      const interpretationNote = cleanOptionalString(metric.interpretationNote);
      if (interpretationNote) {
        baseCleanedMetric.interpretationNote = interpretationNote;
      } else {
        delete baseCleanedMetric.interpretationNote;
      }

      const rawStatus = cleanOptionalString(metric.status);
      if (rawStatus) {
        baseCleanedMetric.status = rawStatus;
      } else {
        delete baseCleanedMetric.status;
      }

      const recoveredMetrics = extractSplitRecoveredMetrics({
        standardKey: String(baseCleanedMetric.standardKey || standardKey),
        name: String(baseCleanedMetric.name),
        value: baseCleanedMetric.value as number | string,
        unit: String(baseCleanedMetric.unit || ''),
        ...(baseCleanedMetric.secondaryValue !== undefined
          ? { secondaryValue: baseCleanedMetric.secondaryValue as number | string }
          : {}),
        ...(typeof baseCleanedMetric.secondaryUnit === 'string'
          ? { secondaryUnit: baseCleanedMetric.secondaryUnit }
          : {}),
        ...(typeof baseCleanedMetric.refRange === 'string'
          ? { refRange: baseCleanedMetric.refRange }
          : {}),
        ...(typeof baseCleanedMetric.category === 'string'
          ? { category: baseCleanedMetric.category }
          : {}),
        ...(typeof baseCleanedMetric.status === 'string'
          ? { status: baseCleanedMetric.status }
          : {}),
        ...(typeof baseCleanedMetric.interpretationNote === 'string'
          ? { interpretationNote: baseCleanedMetric.interpretationNote }
          : {}),
        ...(typeof baseCleanedMetric.needsAttention === 'boolean'
          ? { needsAttention: baseCleanedMetric.needsAttention }
          : {}),
      });

      const itemsToInsert: JsonRecord[] = recoveredMetrics.map((recovered, recoveredIdx) => {
        const item: JsonRecord =
          recoveredIdx === 0 && recoveredMetrics.length === 1
            ? { ...baseCleanedMetric, ...recovered }
            : { ...recovered };
        if (hasRichExtractionFields) {
          const classification = classifyHealthMetricForDisplay(
            item as unknown as HealthMetric,
            resolvedGender,
          );
          item.needsAttention = classification.isAbnormal;
          if (!classification.isAbnormal && classification.rangeStatus === 'normal') {
            item.status = 'normal';
          } else if (!item.status && classification.rangeStatus !== 'unknown') {
            item.status = classification.rangeStatus;
          }
        }
        return item;
      });

      for (const cleanedMetric of itemsToInsert) {
        const baseIdentity = String(cleanedMetric.standardKey || standardKey)
          .toUpperCase()
          .replace(/\s+/g, '_');
        let targetKey = baseIdentity;
        let existing = metrics.get(targetKey);
        const isFastingGlucose = (metric: JsonRecord) => {
          const name = normalizeVietnamese(String(metric.name || ''));
          return (
            baseIdentity === 'GLUCOSE' &&
            /\b(glucose|duong)\b/.test(name) &&
            /\b(luc doi|fasting|0h)\b/.test(name)
          );
        };
        const fastingGlucoseCollision =
          existing &&
          baseIdentity === 'GLUCOSE' &&
          (isFastingGlucose(existing) || isFastingGlucose(cleanedMetric));

        if (
          existing &&
          !fastingGlucoseCollision &&
          (areDistinctClinicalTests(
            existing as unknown as HealthMetric,
            cleanedMetric as unknown as HealthMetric,
          ) ||
            !areCompatibleMetricUnits(
              baseIdentity,
              String(existing.unit || ''),
              String(cleanedMetric.unit || ''),
            ))
        ) {
          const unitToken = normalizeMetricUnitToken(String(cleanedMetric.unit || '')) || 'alt';
          const safeUnit = unitToken
            .toUpperCase()
            .replace(/%/g, 'PCT')
            .replace(/[^A-Z0-9#]+/g, '_')
            .replace(/^_+|_+$/g, '');
          const nameSuffix = normalizeVietnamese(String(cleanedMetric.name || ''))
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 24);
          targetKey = `${baseIdentity}_${safeUnit || 'ALT'}_${nameSuffix || 'SUB'}`;
          existing = metrics.get(targetKey);
        }

        if (!existing) {
          metrics.set(targetKey, {
            ...cleanedMetric,
            standardKey: targetKey,
          });
        } else {
          const existingIsFasting = isFastingGlucose(existing);
          const incomingIsFasting = isFastingGlucose(cleanedMetric);
          const hasConflictingFastingValue =
            baseIdentity === 'GLUCOSE' &&
            (existing.value !== cleanedMetric.value || existing.unit !== cleanedMetric.unit) &&
            (existingIsFasting || incomingIsFasting);
          if (hasConflictingFastingValue) {
            const preferred = incomingIsFasting ? cleanedMetric : existing;
            const otherValue = incomingIsFasting ? existing : cleanedMetric;
            Object.assign(existing, preferred, {
              needsReview: true,
              reviewNote: `Có nhiều giá trị GLUCOSE trong cùng sự kiện; ưu tiên dòng Glucose lúc đói (${preferred.value} ${preferred.unit || ''}), giá trị còn lại (${otherValue.value} ${otherValue.unit || ''}) cần đối chiếu phiếu gốc để loại trừ nhầm eAG/OCR.`,
            });
            continue;
          }
          const existingUnit = normalizeMetricUnitToken(String(existing.unit || ''));
          const newUnit = normalizeMetricUnitToken(String(cleanedMetric.unit || ''));
          if (
            existingUnit &&
            newUnit &&
            existingUnit !== newUnit &&
            existing.secondaryValue === undefined &&
            isAllowedSecondaryMetricUnit(
              baseIdentity,
              String(existing.unit || ''),
              String(cleanedMetric.unit || ''),
              existing.value as number | string,
              cleanedMetric.value as number | string,
            )
          ) {
            existing.secondaryValue = cleanedMetric.value;
            existing.secondaryUnit = cleanedMetric.unit;
          } else if (!existing.unit && cleanedMetric.unit) {
            existing.unit = cleanedMetric.unit;
          }
          if (!existing.category && cleanedMetric.category) {
            existing.category = cleanedMetric.category;
          }
          if (!existing.refRange && cleanedMetric.refRange) {
            existing.refRange = cleanedMetric.refRange;
          }
          if (!existing.interpretationNote && cleanedMetric.interpretationNote) {
            existing.interpretationNote = cleanedMetric.interpretationNote;
          }
          if (
            existing.secondaryValue === undefined &&
            cleanedMetric.secondaryValue !== undefined &&
            isAllowedSecondaryMetricUnit(
              baseIdentity,
              String(existing.unit || ''),
              String(cleanedMetric.secondaryUnit || ''),
              existing.value as number | string,
              cleanedMetric.secondaryValue as number | string,
            )
          ) {
            existing.secondaryValue = cleanedMetric.secondaryValue;
            if (cleanedMetric.secondaryUnit) existing.secondaryUnit = cleanedMetric.secondaryUnit;
          }
          if (!existing.status && cleanedMetric.status) {
            existing.status = cleanedMetric.status;
          }
          if (cleanedMetric.needsAttention !== undefined && existing.needsAttention === undefined) {
            existing.needsAttention = cleanedMetric.needsAttention;
          }
        }
      }
    }
    result.metrics = Array.from(metrics.values());
  }

  const rawSourcePageTexts = Array.isArray(result.pageTexts)
    ? result.pageTexts.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : Array.isArray(result.contentIndexPages)
      ? result.contentIndexPages.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];
  const joinedSourcePageText = rawSourcePageTexts.join('\f');
  const sourceMeasuredBp = joinedSourcePageText
    ? extractBloodPressureFromLabeledText(joinedSourcePageText)
    : undefined;
  const bpAdviceCheckContext = {
    advice: typeof result.advice === 'string' ? result.advice : undefined,
    recommendations: Array.isArray(result.recommendations)
      ? result.recommendations.filter((item): item is string => typeof item === 'string')
      : undefined,
    notes: typeof result.notes === 'string' ? result.notes : undefined,
    extraSourceText: joinedSourcePageText || undefined,
    type: typeof result.type === 'string' ? result.type : undefined,
    sourceMeasuredBp,
    hasSourcePages: joinedSourcePageText.trim().length > 0,
    hasOtherPhysicalExamVitals: Boolean(
      (isRecord(result.physicalExam) &&
        (typeof result.physicalExam.height_cm === 'number' ||
          typeof result.physicalExam.weight_kg === 'number' ||
          typeof result.physicalExam.pulse_bpm === 'number' ||
          typeof result.physicalExam.temperature_c === 'number' ||
          typeof result.physicalExam.spo2_percent === 'number')) ||
        (isRecord(result.vitals) &&
          (typeof result.vitals.heightCm === 'number' ||
            typeof result.vitals.weightKg === 'number' ||
            typeof result.vitals.pulseBpm === 'number')),
    ),
  };

  if (Array.isArray(result.metrics)) {
    result.metrics = result.metrics.filter((metric) => {
      if (!isRecord(metric) || typeof metric.name !== 'string') return true;
      const normLabel = normalizeVietnamese(`${String(metric.standardKey || '')} ${metric.name}`);
      const isBpMetric =
        normLabel.includes('huyet ap') ||
        normLabel.includes('blood pressure') ||
        /\bbp\b/.test(normLabel);
      if (!isBpMetric) return true;
      if (isAdviceOrGoalText(metric.name)) return false;
      const rawVal = typeof metric.value === 'string' ? metric.value : String(metric.value ?? '');
      if (isBloodPressureRangeOrGoalString(rawVal)) return false;
      return !isAdviceLeakedBloodPressure(rawVal, bpAdviceCheckContext);
    });
  }

  if (isRecord(result.physicalExam)) {
    const rawBpMmHg =
      typeof result.physicalExam.bp_mmHg === 'string' && result.physicalExam.bp_mmHg.trim()
        ? result.physicalExam.bp_mmHg.trim()
        : undefined;
    const cleanedBpMmHg =
      rawBpMmHg && !isAdviceLeakedBloodPressure(rawBpMmHg, bpAdviceCheckContext)
        ? rawBpMmHg
        : undefined;
    const cleanedPhysical = {
      height_cm: typeof result.physicalExam.height_cm === 'number' ? result.physicalExam.height_cm : undefined,
      weight_kg: typeof result.physicalExam.weight_kg === 'number' ? result.physicalExam.weight_kg : undefined,
      bmi: typeof result.physicalExam.bmi === 'number' ? result.physicalExam.bmi : undefined,
      bp_mmHg: cleanedBpMmHg,
      pulse_bpm: typeof result.physicalExam.pulse_bpm === 'number' ? result.physicalExam.pulse_bpm : undefined,
      temperature_c: typeof result.physicalExam.temperature_c === 'number'
        ? result.physicalExam.temperature_c
        : undefined,
      spo2_percent: typeof result.physicalExam.spo2_percent === 'number'
        ? result.physicalExam.spo2_percent
        : undefined,
      respiratory_rate_per_min: typeof result.physicalExam.respiratory_rate_per_min === 'number'
        ? result.physicalExam.respiratory_rate_per_min
        : undefined,
      classification:
        typeof result.physicalExam.classification === 'string' && result.physicalExam.classification.trim()
          ? result.physicalExam.classification.trim()
          : undefined,
    };
    if (Object.values(cleanedPhysical).some((val) => val !== undefined)) {
      result.physicalExam = cleanedPhysical;
    } else {
      delete result.physicalExam;
    }
  }

  if (isRecord(result.vitals)) {
    const rawSnapshotBp =
      typeof result.vitals.bloodPressure === 'string' && result.vitals.bloodPressure.trim()
        ? result.vitals.bloodPressure.trim()
        : null;
    if (rawSnapshotBp && isAdviceLeakedBloodPressure(rawSnapshotBp, bpAdviceCheckContext)) {
      result.vitals = {
        ...result.vitals,
        bloodPressure: null,
      };
    }
  }

  if (Array.isArray(result.imagingResults)) {
    const imagingMap = new Map<string, JsonRecord>();
    for (const item of result.imagingResults) {
      if (!isRecord(item)) continue;
      const modality = typeof item.modality === 'string' ? item.modality.trim() : '';
      const findings = typeof item.findings === 'string' ? item.findings.trim() : '';
      const conclusion = typeof item.conclusion === 'string' ? item.conclusion.trim() : '';
      if (!modality && !findings && !conclusion) continue;

      const normModality = normalizeModalityKey(modality);
      const existing = imagingMap.get(normModality);
      if (!existing) {
        imagingMap.set(normModality, { modality: modality || 'Chẩn đoán hình ảnh', findings, conclusion });
      } else {
        const prevFindings = typeof existing.findings === 'string' ? existing.findings : '';
        let mergedFindings = prevFindings;
        if (findings && findings !== prevFindings) {
          if (!prevFindings) mergedFindings = findings;
          else if (!prevFindings.includes(findings) && !findings.includes(prevFindings)) {
            mergedFindings = `${prevFindings}; ${findings}`;
          } else if (findings.length > prevFindings.length) {
            mergedFindings = findings;
          }
        }
        const prevConclusion = typeof existing.conclusion === 'string' ? existing.conclusion : '';
        let mergedConclusion = prevConclusion;
        if (conclusion && conclusion !== prevConclusion) {
          if (!prevConclusion) mergedConclusion = conclusion;
          else if (!prevConclusion.includes(conclusion) && !conclusion.includes(prevConclusion)) {
            mergedConclusion = `${prevConclusion}; ${conclusion}`;
          } else {
            mergedConclusion = conclusion.length > prevConclusion.length ? conclusion : prevConclusion;
          }
        }

        imagingMap.set(normModality, {
          modality: (existing.modality as string) || modality,
          findings: mergedFindings,
          conclusion: mergedConclusion,
        });
      }
    }
    result.imagingResults = Array.from(imagingMap.values());
  }

  if (Array.isArray(result.vaccinations)) {
    const vaxMap = new Map<string, JsonRecord>();
    for (const item of result.vaccinations) {
      if (!isRecord(item) || typeof item.vaccineName !== 'string' || !item.vaccineName.trim()) continue;
      const vaccineName = item.vaccineName.trim();
      const administeredDate = typeof item.administeredDate === 'string' ? item.administeredDate.trim() : '';
      const doseNumber = item.doseNumber !== undefined && item.doseNumber !== null ? String(item.doseNumber) : undefined;
      const lotNumber = typeof item.lotNumber === 'string' ? item.lotNumber.trim() : undefined;
      const cleanedKey = removeVietnameseAccents(vaccineName)
        .toLowerCase()
        .replace(/\b\d+(\.\d+)?\s*(mcg|mg|ml|µg|ug|iu|UI)(\/\d+\s*(ml|mg))?\b/g, '')
        .replace(/\b(viem gan b|hep b|hpv|vac xin|vaccine)\b/g, '')
        .replace(/[^a-z0-9]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      let core = cleanedKey;
      if (/engerix/i.test(cleanedKey)) core = 'engerix-b';
      else if (/hbvax|gene|bivax/i.test(cleanedKey)) core = 'gene-hbvax';
      else if (/pentaxim/i.test(cleanedKey)) core = 'pentaxim';
      else if (/hexaxim/i.test(cleanedKey)) core = 'hexaxim';
      else if (/gardasil/i.test(cleanedKey)) core = 'gardasil';
      else if (/verorab|rabipur/i.test(cleanedKey)) core = 'verorab';

      const dose = doseNumber ? doseNumber.replace(/[^0-9]/g, '') : '';
      const vaxKey = `${core}_dose${dose}`;

      const existing = vaxMap.get(vaxKey);
      if (!existing) {
        vaxMap.set(vaxKey, {
          vaccineName,
          targetDisease: typeof item.targetDisease === 'string' ? item.targetDisease.trim() : undefined,
          doseNumber,
          lotNumber,
          manufacturer: typeof item.manufacturer === 'string' ? item.manufacturer.trim() : undefined,
          injectionSite: typeof item.injectionSite === 'string' ? item.injectionSite.trim() : undefined,
          administeredDate,
          nextDoseDate: typeof item.nextDoseDate === 'string' && item.nextDoseDate.trim() ? item.nextDoseDate.trim() : null,
          reactionNotes: typeof item.reactionNotes === 'string' ? item.reactionNotes.trim() : undefined,
        });
      } else {
        vaxMap.set(vaxKey, {
          ...existing,
          vaccineName: String(existing.vaccineName).length >= vaccineName.length ? existing.vaccineName : vaccineName,
          targetDisease: (existing.targetDisease as string) || (typeof item.targetDisease === 'string' ? item.targetDisease.trim() : undefined),
          doseNumber: existing.doseNumber || doseNumber,
          lotNumber: (existing.lotNumber as string) || lotNumber,
        });
      }
    }
    result.vaccinations = Array.from(vaxMap.values());
  }

  const cleanedHospitalization = cleanHospitalizationRecord(result.hospitalization);
  if (cleanedHospitalization) {
    result.hospitalization = cleanedHospitalization;
  } else {
    delete result.hospitalization;
  }

  if (isRecord(result.extractedData)) {
    result.extractedData = { ...result.extractedData };
  }

  if (typeof result.doctorName === 'string') {
    result.doctorName = result.doctorName.trim();
  }
  if (typeof result.customCategory === 'string') {
    result.customCategory = result.customCategory.trim();
  }

  return result;
}

/**
 * Thuật toán chọn ngày sự kiện dựa trên phân tích tần suất (Frequency-based Date Voting / Consensus)
 * Giúp chọn chính xác ngày khám thực tế ngay cả khi trang bìa in sai niên độ hoặc có ngày in trôi nổi.
 */
export function resolveConsensusDate(
  values: JsonRecord[],
  patientBirthDate?: string,
  preferredYear?: string,
): string | undefined {
  const dateCounts = new Map<string, number>();
  const yearCounts = new Map<string, number>();

  const normalizeDateStr = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (dmy) {
      const d = dmy[1].padStart(2, '0');
      const m = dmy[2].padStart(2, '0');
      const y = dmy[3];
      return `${y}-${m}-${d}`;
    }
    const ymd = trimmed.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    if (ymd) {
      const y = ymd[1];
      const m = ymd[2].padStart(2, '0');
      const d = ymd[3].padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    return null;
  };

  const addCandidate = (dateStr: unknown, weight = 1) => {
    if (typeof dateStr !== 'string') return;
    const normalized = normalizeDateStr(dateStr);
    if (!normalized) return;

    if (patientBirthDate && normalized === patientBirthDate) {
      return;
    }

    const y = parseInt(normalized.substring(0, 4), 10);
    const currentYear = new Date().getFullYear();
    if (y < 1990 || y > currentYear + 1) return;

    dateCounts.set(normalized, (dateCounts.get(normalized) || 0) + weight);
    const yearStr = normalized.substring(0, 4);
    yearCounts.set(yearStr, (yearCounts.get(yearStr) || 0) + weight);
  };

  for (const v of values) {
    if (v.date) addCandidate(v.date, 4);
    if (isRecord(v.hospitalization)) {
      if (v.hospitalization.admissionDate) addCandidate(v.hospitalization.admissionDate, 3);
      if (v.hospitalization.dischargeDate) addCandidate(v.hospitalization.dischargeDate, 3);
    }
    if (Array.isArray(v.vaccinations)) {
      for (const item of v.vaccinations) {
        if (isRecord(item) && item.administeredDate) addCandidate(item.administeredDate, 3);
      }
    }

    const textToScan = JSON.stringify(v);

    // Scans standard numeric dates (DD/MM/YYYY or YYYY-MM-DD)
    const dateMatches = textToScan.matchAll(/\b(\d{1,2}[/-]\d{1,2}[/-](?:19|20)\d{2})\b/g);
    for (const match of dateMatches) {
      addCandidate(match[1], 1);
    }
    const isoMatches = textToScan.matchAll(/\b((?:19|20)\d{2}[/-]\d{1,2}[/-]\d{1,2})\b/g);
    for (const match of isoMatches) {
      addCandidate(match[1], 1);
    }

    // Scans Vietnamese textual dates (e.g. "ngày 22 tháng 05 năm 2024")
    const vnTextMatches = textToScan.matchAll(/ng[àa]y\s+(\d{1,2})\s+th[áa]ng\s+(\d{1,2})\s+n[ăa]m\s+((?:19|20)\d{2})/gi);
    for (const match of vnTextMatches) {
      const d = match[1].padStart(2, '0');
      const m = match[2].padStart(2, '0');
      const y = match[3];
      addCandidate(`${y}-${m}-${d}`, 2);
    }
  }

  if (dateCounts.size === 0) return undefined;

  let bestYear = preferredYear;
  if (!bestYear) {
    let maxYearWeight = -1;
    for (const [year, weight] of yearCounts.entries()) {
      if (weight > maxYearWeight) {
        maxYearWeight = weight;
        bestYear = year;
      }
    }
  }

  let bestDate: string | undefined;
  let maxWeight = -1;

  for (const [date, weight] of dateCounts.entries()) {
    let effectiveWeight = weight;
    if (bestYear && date.startsWith(bestYear)) {
      effectiveWeight += 10;
    }
    if (effectiveWeight > maxWeight) {
      maxWeight = effectiveWeight;
      bestDate = date;
    }
  }

  return bestDate;
}

function resolveConsensusPatientName(values: JsonRecord[]): string | undefined {
  const counts = new Map<string, { count: number; bestDisplay: string }>();
  for (const value of values) {
    if (typeof value.patientName !== 'string') continue;
    if (!isRecognizablePatientName(value.patientName)) continue;
    const sanitized = sanitizeOcrPatientName(value.patientName);
    const key = normalizeVietnamese(sanitized);
    if (!key) continue;
    const existing = counts.get(key);
    if (!existing) {
      counts.set(key, { count: 1, bestDisplay: sanitized });
    } else {
      existing.count += 1;
      if (sanitized.length > existing.bestDisplay.length || (/[À-ỹ]/.test(sanitized) && !/[À-ỹ]/.test(existing.bestDisplay))) {
        existing.bestDisplay = sanitized;
      }
    }
  }
  let best: { count: number; bestDisplay: string } | undefined;
  for (const entry of counts.values()) {
    if (!best || entry.count > best.count) {
      best = entry;
    }
  }
  return best?.bestDisplay;
}

function mergePatientMetadataAcrossBatches(values: JsonRecord[], consensusName?: string): PatientMetadata | undefined {
  const pick = (field: keyof PatientMetadata): string | undefined => {
    for (const v of values) {
      if (isRecord(v.patientInfo)) {
        const candidate = cleanOptionalString(v.patientInfo[field]);
        if (candidate) return candidate;
      }
    }
    return undefined;
  };
  const info: PatientMetadata = {
    ...(consensusName || pick('name') ? { name: consensusName || pick('name') } : {}),
    ...(pick('birthDate') ? { birthDate: pick('birthDate') } : {}),
    ...(pick('gender') ? { gender: pick('gender') } : {}),
    ...(pick('fileId') ? { fileId: pick('fileId') } : {}),
    ...(pick('idNumber') ? { idNumber: pick('idNumber') } : {}),
    ...(pick('address') ? { address: pick('address') } : {}),
  };
  return Object.keys(info).length > 0 ? info : undefined;
}

function mergeLabMetadataAcrossBatches(values: JsonRecord[]): LabMetadata | undefined {
  const pick = (field: keyof Omit<LabMetadata, 'analyzerDevices'>): string | undefined => {
    for (const v of values) {
      if (isRecord(v.labMetadata)) {
        const candidate = cleanOptionalString(v.labMetadata[field]);
        if (candidate) return candidate;
      }
    }
    return undefined;
  };
  const devices = new Set<string>();
  for (const v of values) {
    if (isRecord(v.labMetadata) && Array.isArray(v.labMetadata.analyzerDevices)) {
      for (const dev of v.labMetadata.analyzerDevices) {
        const cleaned = cleanOptionalString(dev);
        if (cleaned) devices.add(cleaned);
      }
    }
  }
  const meta: LabMetadata = {
    ...(pick('facility') ? { facility: pick('facility') } : {}),
    ...(pick('doctorName') ? { doctorName: pick('doctorName') } : {}),
    ...(pick('registrationTime') ? { registrationTime: pick('registrationTime') } : {}),
    ...(pick('samplingTime') ? { samplingTime: pick('samplingTime') } : {}),
    ...(pick('receiptTime') ? { receiptTime: pick('receiptTime') } : {}),
    ...(pick('reportTime') ? { reportTime: pick('reportTime') } : {}),
    ...(devices.size > 0 ? { analyzerDevices: Array.from(devices) } : {}),
  };
  return Object.keys(meta).length > 0 ? meta : undefined;
}

function mergeVitalsAcrossBatches(values: JsonRecord[]): VitalsSnapshot | undefined {
  const vitalsList = values
    .map((v) => normalizeVitalsSnapshot(v.vitals))
    .filter((v): v is VitalsSnapshot => Boolean(v));
  if (vitalsList.length === 0) return undefined;
  return {
    bloodPressure: vitalsList.find((v) => v.bloodPressure !== null)?.bloodPressure ?? null,
    heightCm: vitalsList.find((v) => v.heightCm !== null)?.heightCm ?? null,
    weightKg: vitalsList.find((v) => v.weightKg !== null)?.weightKg ?? null,
    ...(vitalsList.find((v) => v.pulseBpm != null)?.pulseBpm != null
      ? { pulseBpm: vitalsList.find((v) => v.pulseBpm != null)?.pulseBpm }
      : {}),
    ...(vitalsList.find((v) => v.bmi != null)?.bmi != null
      ? { bmi: vitalsList.find((v) => v.bmi != null)?.bmi }
      : {}),
    ...(vitalsList.find((v) => v.temperatureC != null)?.temperatureC != null
      ? { temperatureC: vitalsList.find((v) => v.temperatureC != null)?.temperatureC }
      : {}),
    ...(vitalsList.find((v) => v.spo2Percent != null)?.spo2Percent != null
      ? { spo2Percent: vitalsList.find((v) => v.spo2Percent != null)?.spo2Percent }
      : {}),
    ...(vitalsList.find((v) => v.respiratoryRatePerMin != null)?.respiratoryRatePerMin != null
      ? {
          respiratoryRatePerMin: vitalsList.find((v) => v.respiratoryRatePerMin != null)
            ?.respiratoryRatePerMin,
        }
      : {}),
  };
}

export function mergeExtractedBatches(
  batches: ExtractedPageBatch[],
  preferredYear?: string,
  fileName?: string,
): JsonRecord {
  const values = batches.map(({ extracted }) => cleanExtractedJson(extracted));
  const merged: JsonRecord = {};
  const contentPages: string[] = [];
  const rawCollectedPageTexts: string[] = [];
  let contentIndexComplete = batches.length > 0;
  for (const [index, batch] of batches.entries()) {
    const extractedPages = values[index].pageTexts;
    if (Array.isArray(extractedPages)) {
      for (const page of extractedPages) {
        if (typeof page === 'string' && page.trim()) rawCollectedPageTexts.push(page.trim());
      }
    }
    const expectedPages = batch.lastPage - batch.firstPage + 1;
    if (
      !Array.isArray(extractedPages) ||
      extractedPages.length !== expectedPages ||
      extractedPages.some((page) => typeof page !== 'string' || !page.trim())
    ) {
      contentIndexComplete = false;
      continue;
    }
    contentPages.push(...extractedPages.map((page) => (page as string).trim()));
  }
  merged.contentIndexPages = contentIndexComplete ? contentPages : [];
  merged.contentIndexComplete = contentIndexComplete;
  for (const key of [
    'title',
    'documentIssuedDate',
    'type',
    'patientBirthDate',
    'patientGender',
    'facility',
    'doctorName',
    'customCategory',
    'nextFollowUp',
    'expectedResultDate',
    'expectedResultDescription',
  ]) {
    const entry = values.find((value) => !isPlaceholderFieldValue(value[key]));
    if (entry) merged[key] = entry[key];
  }

  const consensusPatientName = resolveConsensusPatientName(values);
  if (consensusPatientName) {
    merged.patientName = consensusPatientName;
  }

  const mergedPatientInfo = mergePatientMetadataAcrossBatches(values, consensusPatientName);
  if (mergedPatientInfo) {
    merged.patientInfo = mergedPatientInfo;
    if (!merged.patientBirthDate && mergedPatientInfo.birthDate) {
      merged.patientBirthDate = mergedPatientInfo.birthDate;
    }
    if (!merged.patientGender && mergedPatientInfo.gender) {
      merged.patientGender = mergedPatientInfo.gender;
    }
  }

  const mergedLabMetadata = mergeLabMetadataAcrossBatches(values);
  if (mergedLabMetadata) {
    merged.labMetadata = mergedLabMetadata;
    if (!merged.facility && mergedLabMetadata.facility) merged.facility = mergedLabMetadata.facility;
    if (!merged.doctorName && mergedLabMetadata.doctorName) merged.doctorName = mergedLabMetadata.doctorName;
  }

  const mergedVitals = mergeVitalsAcrossBatches(values);
  if (mergedVitals) {
    merged.vitals = mergedVitals;
  }

  const patientBirthDate = merged.patientBirthDate as string | undefined;
  const consensusDate = resolveConsensusDate(values, patientBirthDate, preferredYear);
  if (consensusDate) {
    merged.date = consensusDate;
  } else {
    const fallbackDateEntry = values.find((value) => typeof value.date === 'string' && Boolean((value.date as string).trim()));
    if (fallbackDateEntry) merged.date = fallbackDateEntry.date;
  }

  const physicalExamEntries = values
    .map((value) => value.physicalExam)
    .filter((value): value is JsonRecord => isRecord(value));
  if (physicalExamEntries.length > 0) {
    const physicalExam: JsonRecord = {};
    for (const key of [
      'height_cm',
      'weight_kg',
      'bmi',
      'bp_mmHg',
      'pulse_bpm',
      'temperature_c',
      'spo2_percent',
      'respiratory_rate_per_min',
      'classification',
    ]) {
      const entry = physicalExamEntries.find((item) => !isPlaceholderFieldValue(item[key]));
      if (entry) physicalExam[key] = entry[key];
    }
    if (Object.keys(physicalExam).length > 0) merged.physicalExam = physicalExam;
  }

  const hospEntry = values.find((value) => isRecord(value.hospitalization) && Object.keys(value.hospitalization).length > 0);
  if (hospEntry) merged.hospitalization = hospEntry.hospitalization;

  merged.diagnoses = values.flatMap((value) => Array.isArray(value.diagnoses) ? value.diagnoses : []);
  merged.medications = values.flatMap((value) => Array.isArray(value.medications) ? value.medications : []);
  merged.metrics = values.flatMap((value) => Array.isArray(value.metrics) ? value.metrics : []);
  merged.imagingResults = values.flatMap((value) => Array.isArray(value.imagingResults) ? value.imagingResults : []);
  merged.vaccinations = values.flatMap((value) => Array.isArray(value.vaccinations) ? value.vaccinations : []);

  const recommendations = cleanRecommendationsList(
    values.flatMap((value) => Array.isArray(value.recommendations) ? value.recommendations : []),
  );
  if (recommendations) {
    merged.recommendations = recommendations;
  }

  let mergedExtractedData: Record<string, JsonValue> | undefined;
  for (const val of values) {
    if (isRecord(val.extractedData)) {
      mergedExtractedData =
        mergeExtractedDataRecords(
          mergedExtractedData,
          val.extractedData as Record<string, JsonValue>,
        ) || mergedExtractedData;
    }
  }
  if (mergedExtractedData && Object.keys(mergedExtractedData).length > 0) {
    merged.extractedData = mergedExtractedData;
  }

  const notes = batches.map((_batch, index) => {
    const note = typeof values[index].notes === 'string' ? values[index].notes.trim() : '';
    return note && !note.includes('Có dữ liệu được trích xuất') ? note : '';
  }).filter(Boolean);
  if (notes.length) merged.notes = Array.from(new Set(notes)).join('\n');

  const advice = Array.from(new Set(values
    .map((value) => value.advice)
    .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    .map((item) => item.trim())));
  if (advice.length) merged.advice = advice.join('\n');

  if (!merged.patientName) {
    const fallbackPatientName = extractPatientNameFallbackFromText(merged, rawCollectedPageTexts);
    if (fallbackPatientName) {
      merged.patientName = fallbackPatientName;
    }
  }

  const cleaned = cleanExtractedJson(merged);
  const classifiedType = classifyHealthEventType(
    { ...cleaned, pageTexts: contentPages.length > 0 ? contentPages : rawCollectedPageTexts },
    fileName,
  );
  if (classifiedType) cleaned.type = classifiedType;
  return cleaned;
}
