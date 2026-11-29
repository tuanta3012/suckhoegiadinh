import { digitizationLogger } from './digitizationLogger';

/**
 * Làm sạch tên chỉ số: Loại bỏ dấu sao (*), ký tự rác, khoảng trắng thừa
 * Ví dụ: "Creatinin* [Huyết Thanh]" -> "Creatinin [Huyết Thanh]"
 */
export function sanitizeMetricName(name: string): string {
  if (!name || typeof name !== 'string') return '';
  return name
    .replace(/[*#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeMetricLabel(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const METRIC_STANDARDIZATION_MAP: Array<{
  standardKey: string;
  aliases: string[];
}> = [
  { standardKey: 'CREATININ', aliases: ['creatinin', 'creatinine', 'dinh luong creatinin', 'dinh luong creatinine', 'serum creatinine', 'creatinin huyet thanh', 'creatinine huyet thanh'] },
  { standardKey: 'ACID_URIC', aliases: ['acid uric', 'axit uric', 'uric acid', 'dinh luong acid uric', 'dinh luong axit uric', 'serum uric acid'] },
  { standardKey: 'TSH', aliases: ['tsh', 'dinh luong tsh', 'hormone kich thich tuyen giap', 'thyroid stimulating hormone'] },
  { standardKey: 'WBC', aliases: ['wbc', 'bach cau', 'so luong bach cau', 'white blood cell', 'white blood cells', 'leukocyte count'] },
  { standardKey: 'RBC', aliases: ['rbc', 'hong cau', 'so luong hong cau', 'red blood cell', 'red blood cells', 'erythrocyte count'] },
  { standardKey: 'HGB', aliases: ['hgb', 'hb', 'hemoglobin', 'haemoglobin', 'huyet sac to'] },
  { standardKey: 'HCT', aliases: ['hct', 'hematocrit', 'haematocrit'] },
  { standardKey: 'PLT', aliases: ['plt', 'platelet', 'platelets', 'tieu cau'] },
  { standardKey: 'GLUCOSE', aliases: ['glucose', 'glu', 'glucoza', 'duong huyet', 'blood glucose', 'fasting blood glucose'] },
  { standardKey: 'HBA1C', aliases: ['hba1c', 'hemoglobin a1c', 'glycated hemoglobin', 'glycosylated hemoglobin'] },
  { standardKey: 'UREA', aliases: ['urea', 'bun', 'blood urea nitrogen', 'ure huyet'] },
  { standardKey: 'EGFR', aliases: ['egfr', 'estimated glomerular filtration rate', 'do loc cau than uoc tinh'] },
  { standardKey: 'CHOLESTEROL', aliases: ['cholesterol', 'total cholesterol', 'cholesterol toan phan'] },
  { standardKey: 'HDL_C', aliases: ['hdl', 'hdl c', 'hdl cholesterol', 'hdl cholesterol c'] },
  { standardKey: 'LDL_C', aliases: ['ldl', 'ldl c', 'ldl cholesterol', 'ldl cholesterol c'] },
  { standardKey: 'TRIGLYCERID', aliases: ['triglycerid', 'triglyceride', 'triglycerides', 'triglycerid toan phan'] },
  { standardKey: 'AST', aliases: ['ast', 'got', 'sgot', 'aspartate aminotransferase'] },
  { standardKey: 'ALT', aliases: ['alt', 'gpt', 'sgpt', 'alanine aminotransferase'] },
  { standardKey: 'GGT', aliases: ['ggt', 'gamma gt', 'gamma glutamyl transferase'] },
  { standardKey: 'FT4', aliases: ['ft4', 'dinh luong ft4', 'free t4', 'free thyroxine', 'dinh luong free thyroxine', 'thyroxine tu do', 't4 tu do'] },
  { standardKey: 'FT3', aliases: ['ft3', 'dinh luong ft3', 'free t3', 'free triiodothyronine', 'triiodothyronine tu do', 't3 tu do'] },
  { standardKey: 'CA_ION', aliases: ['ca ion', 'canxi ion hoa', 'canxi ion', 'ionized calcium', 'ca2', 'ca 2'] },
  { standardKey: 'CALCIUM', aliases: ['canxi', 'calcium', 'canxi huyet thanh', 'canxi ca', 'canxi ca huyet thanh', 'dinh luong canxi', 'dinh luong canxi huyet thanh', 'dinh luong canxi ca', 'dinh luong canxi ca huyet thanh', 'serum calcium', 'total calcium', 'canxi toan phan', 'ca'] },
  { standardKey: 'MPV', aliases: ['mpv', 'the tich trung binh tieu cau', 'the tich trung binh tieu cau mpv', 'mean platelet volume'] },
  { standardKey: 'VITAMIN_D', aliases: ['vitamin d', 'vitamin d3', '25 oh vitamin d', '25 oh vitamin d3', 'vitamin d 25 oh', '25 oh d', '25 hydroxy vitamin d', '25 hydroxyvitamin d', 'dinh luong vitamin d', 'dinh luong vitamin d3', 'dinh luong 25 oh vitamin d', 'dinh luong 25 oh vitamin d3'] },
  { standardKey: 'MCV', aliases: ['mcv', 'the tich trung binh hong cau', 'mean corpuscular volume'] },
  { standardKey: 'MCH', aliases: ['mch', 'luong hgb trung binh hong cau', 'mean corpuscular hemoglobin'] },
  { standardKey: 'MCHC', aliases: ['mchc', 'nong do hgb trung binh hong cau', 'mean corpuscular hemoglobin concentration'] },
  { standardKey: 'ESR_1H', aliases: ['esr', 'esr 1h', 'toc do mau lang', 'mau lang 1h', 'vs 1h'] },
  { standardKey: 'NA', aliases: ['na', 'natri', 'sodium', 'na huyet thanh', 'dinh luong natri'] },
  { standardKey: 'K', aliases: ['k', 'kali', 'potassium', 'kali huyet thanh', 'dinh luong kali'] },
  { standardKey: 'CL', aliases: ['cl', 'clo', 'clorua', 'chloride', 'cl huyet thanh', 'dinh luong clo'] },
  { standardKey: 'BLOOD_GROUP', aliases: ['nhom mau', 'nhom mau abo', 'nhom mau he abo', 'nhom mau abo rhesus', 'nhom mau abo rh', 'blood group', 'blood type', 'abo'] },
  { standardKey: 'RH_FACTOR', aliases: ['rh', 'rhesus', 'rhesus factor', 'yeu to rh', 'yeu to rhesus', 'nhom mau rh', 'khang nguyen d', 'rh d', 'rhd'] },
  { standardKey: 'HBSAB', aliases: ['hbsab', 'anti hbs', 'dinh luong hbsab', 'khang the viem gan b', 'anti hbs quantitative'] },
  { standardKey: 'HBSAG', aliases: ['hbsag', 'viem gan b hbsag', 'khang nguyen hbsag', 'hbsag qualitative', 'hbsag mien dich'] },
  { standardKey: 'PCT', aliases: ['pct', 'the tich khoi tieu cau', 'plateletcrit', 'pct tieu cau'] },
];

const METRIC_ALIAS_TO_KEY = new Map(
  METRIC_STANDARDIZATION_MAP.flatMap(({ standardKey, aliases }) =>
    aliases.map((alias) => [normalizeMetricLabel(alias), standardKey] as const),
  ),
);

function findCanonicalMetricKey(value: string): string | undefined {
  const normalized = normalizeMetricLabel(value);
  if (!normalized) return undefined;
  const exact = METRIC_ALIAS_TO_KEY.get(normalized);
  if (exact) return exact;

  for (const [alias, standardKey] of METRIC_ALIAS_TO_KEY) {
    // Prevent short ambiguous tokens (e.g. 'ca', 'na', 'k', 'cl') from prefix-matching unrelated tests like CA 72-4
    if (alias.length < 4 && !alias.includes(' ')) continue;
    if (
      standardKey === 'CALCIUM' &&
      (normalized.includes('ion') || normalized.includes('ca2') || /\bca\s*\d/.test(normalized))
    ) {
      continue;
    }
    if (normalized.startsWith(`${alias} `) || normalized.endsWith(` ${alias}`)) return standardKey;
  }
  return undefined;
}

/**
 * Tiền xử lý dữ liệu trước khi gửi cho Phân tích Chuyên sâu (AI Deep-Dive):
 * 1. Sử dụng 100% dòng thời gian dữ liệu (toàn bộ các mốc khám từ đầu đến hiện tại) để AI nắm bức tranh tổng quát.
 * 2. Tập trung độ chi tiết tối đa cho dữ liệu trong 3 năm gần nhất (inFocus3Y: true) để phân tích chuyên sâu và đưa ra lời khuyên sát thực tế hiện tại.
 * 3. Các mốc trước 3 năm vẫn giữ đầy đủ mốc sự kiện, chẩn đoán, thuốc, kết luận hình ảnh, nằm viện, tiêm chủng và các chỉ số bất thường/cốt lõi.
 * 4. Chuẩn hóa tên chỉ số bằng sanitizeMetricName.
 */
export function prepareDataForDeepDive(member: any, profile: any) {
  const memberName = member?.name || profile?.member?.name || 'Thành viên';
  const gender = member?.gender || profile?.member?.gender || 'N/A';
  const birthDate = member?.birthDate || profile?.member?.birthDate || 'N/A';
  const medicalHistory = profile?.medicalHistory || { surgeries: [], chronicConditions: [] };

  const timeline = Array.isArray(profile?.timeline) ? profile.timeline : [];
  // Sắp xếp toàn bộ 100% lịch sử khám theo ngày tăng dần để phân tích đầy đủ bức tranh tổng thể
  const sortedEvents = [...timeline].sort(
    (a: any, b: any) =>
      new Date(a.date || a.recordedAt).getTime() -
      new Date(b.date || b.recordedAt).getTime(),
  );

  const eventTimestamps = sortedEvents
    .map((evt: any) => new Date(evt.date || evt.recordedAt || 0).getTime())
    .filter((ts: number) => Number.isFinite(ts) && ts > 0);
  const latestEventMs = eventTimestamps.length > 0 ? Math.max(...eventTimestamps) : 0;
  const focusEndDate = new Date(Math.max(Date.now(), latestEventMs));
  const focusStartDate = new Date(focusEndDate);
  focusStartDate.setFullYear(focusStartDate.getFullYear() - 3);
  const focusStartMs = focusStartDate.getTime();

  // Danh mục từ khóa các nhóm chỉ số cốt lõi theo dõi định kỳ
  const coreKeywords = [
    'GLUCOSE', 'GLU', 'HBA1C',
    'CREATININ', 'CREATININE', 'EGFR', 'UREA',
    'ACID_URIC', 'URIC_ACID', 'URIC',
    'TSH', 'FT4', 'FT3',
    'CHOLESTEROL', 'TRIGLYCERID', 'TRIGLYCERIDE', 'HDL_C', 'HDL', 'LDL_C', 'LDL',
    'AST', 'ALT', 'GGT', 'SGOT', 'SGPT',
    'WBC', 'RBC', 'HGB', 'PLT',
    'BLOOD_GROUP', 'RH_FACTOR', 'ABO', 'RHESUS', 'NHOM_MAU',
  ];

  const isCoreIndicator = (key: string, name: string): boolean => {
    const normKey = key.toUpperCase();
    const normName = name.toUpperCase();
    return coreKeywords.some((kw) => normKey.includes(kw) || normName.includes(kw));
  };

  let recent3YearsEventCount = 0;
  let historicalBefore3YearsCount = 0;

  const prunedEvents = sortedEvents.map((evt: any) => {
    const evtTs = new Date(evt.date || evt.recordedAt || 0).getTime();
    const inFocus3Y = Number.isFinite(evtTs) && evtTs >= focusStartMs;
    if (inFocus3Y) recent3YearsEventCount++;
    else historicalBefore3YearsCount++;

    const metrics = Array.isArray(evt.metrics)
      ? evt.metrics
          .map((m: any) => {
            const cleanName = sanitizeMetricName(String(m.name || ''));
            const standardKey = String(m.standardKey || cleanName).toUpperCase();
            const status = String(m.status || '').toLowerCase();
            const isAbnormal =
              status === 'high' ||
              status === 'low' ||
              status === 'abnormal' ||
              status === 'critical' ||
              (status !== 'normal' && status !== '');
            const isCore = isCoreIndicator(standardKey, cleanName);

            // Trong 3 năm gần nhất: giữ toàn bộ chỉ số; trước 3 năm: giữ toàn bộ chỉ số bất thường và chỉ số cốt lõi
            if (inFocus3Y || isAbnormal || isCore) {
              return {
                name: cleanName,
                key: standardKey,
                val: m.value,
                unit: m.unit || '',
                st: isAbnormal ? (status || 'abnormal') : (status || 'normal'),
                ref: m.refRange,
              };
            }
            return null;
          })
          .filter((m: any): m is NonNullable<typeof m> => m !== null)
      : [];

    // Keep findings and conclusion separately so measured values are not lost.
    const imagingResults = Array.isArray(evt.imagingResults)
      ? evt.imagingResults
          .map((img: any) => {
            const conclusion = String(img.conclusion || '').trim();
            const findings = String(img.findings || '').trim();
            if (!conclusion && !findings) return null;
            return {
              mod: img.modality || 'Chẩn đoán hình ảnh',
              ...(findings ? { finding: findings } : {}),
              ...(conclusion ? { conclusion } : {}),
            };
          })
          .filter((img: any): img is NonNullable<typeof img> => img !== null)
      : [];

    const meds = Array.isArray(evt.medications)
      ? evt.medications
          .filter((med: any) => med && typeof med.name === 'string' && med.name.trim())
          .slice(0, inFocus3Y ? 15 : 8)
          .map((med: any) => ({
            n: med.name.trim(),
            ...(med.dosage ? { dos: String(med.dosage).trim() } : {}),
            ...(med.duration ? { dur: String(med.duration).trim() } : {}),
          }))
      : [];

    const vacc = Array.isArray(evt.vaccinations)
      ? evt.vaccinations
          .filter((v: any) => v && typeof v.vaccineName === 'string' && v.vaccineName.trim())
          .slice(0, 8)
          .map((v: any) => ({
            n: v.vaccineName.trim(),
            ...(v.doseNumber !== undefined ? { dose: v.doseNumber } : {}),
            ...(v.administeredDate ? { d: v.administeredDate } : {}),
          }))
      : [];

    const hosp = evt.hospitalization && typeof evt.hospitalization === 'object'
      ? {
          ...(evt.hospitalization.admissionDate ? { adm: evt.hospitalization.admissionDate } : {}),
          ...(evt.hospitalization.dischargeDate ? { dis: evt.hospitalization.dischargeDate } : {}),
          ...(evt.hospitalization.admissionReason ? { reason: String(evt.hospitalization.admissionReason).slice(0, 160) } : {}),
          ...(evt.hospitalization.finalDiagnosis ? { finalDiag: String(evt.hospitalization.finalDiagnosis).slice(0, 180) } : {}),
          ...(evt.hospitalization.dischargeCondition ? { cond: String(evt.hospitalization.dischargeCondition).slice(0, 160) } : {}),
        }
      : undefined;

    const extractedData =
      evt.extractedData && typeof evt.extractedData === 'object' && !Array.isArray(evt.extractedData) && Object.keys(evt.extractedData).length > 0
        ? evt.extractedData
        : undefined;

    return {
      d: evt.date,
      inFocus3Y,
      t: evt.title,
      type: evt.type,
      facility: evt.facility,
      diag: Array.isArray(evt.diagnoses) ? evt.diagnoses.slice(0, 12) : [],
      ...(meds.length > 0 ? { meds } : {}),
      ...(metrics.length > 0 ? { metrics: metrics.slice(0, inFocus3Y ? 60 : 30) } : {}),
      ...(imagingResults.length > 0 ? { img: imagingResults.slice(0, 10) } : {}),
      ...(vacc.length > 0 ? { vacc } : {}),
      ...(hosp && Object.keys(hosp).length > 0 ? { hosp } : {}),
      ...(extractedData ? { extractedData } : {}),
      ...(typeof evt.advice === 'string' && evt.advice.trim()
        ? { adv: evt.advice.trim().slice(0, inFocus3Y ? 280 : 160) }
        : {}),
      ...(typeof evt.notes === 'string' && evt.notes.trim()
        ? { notes: evt.notes.trim().slice(0, inFocus3Y ? 220 : 140) }
        : {}),
      phys: evt.physicalExam
        ? {
            h: evt.physicalExam.height_cm,
            w: evt.physicalExam.weight_kg,
            bp: evt.physicalExam.bp_mmHg,
            bmi: evt.physicalExam.bmi,
            pulse: evt.physicalExam.pulse_bpm,
            cls: evt.physicalExam.classification,
          }
        : undefined,
    };
  });

  const period = sortedEvents.length > 0
    ? {
        from: sortedEvents[0].date || sortedEvents[0].recordedAt || '',
        to: sortedEvents[sortedEvents.length - 1].date || sortedEvents[sortedEvents.length - 1].recordedAt || '',
      }
    : undefined;

  return {
    p: { n: memberName, g: gender, b: birthDate },
    h: medicalHistory,
    totalEvents: sortedEvents.length,
    ...(period ? { period } : {}),
    focusWindow: {
      years: 3,
      from: focusStartDate.toISOString().slice(0, 10),
      to: focusEndDate.toISOString().slice(0, 10),
      recent3YearsEventCount,
      historicalBefore3YearsCount,
    },
    ...(profile?.summary
      ? {
          summary: {
            latestEventDate: profile.summary.latestEventDate,
            latestDiagnoses: Array.isArray(profile.summary.latestDiagnoses)
              ? profile.summary.latestDiagnoses.slice(0, 15)
              : [],
            ...(profile.summary.bloodType ? { bloodType: profile.summary.bloodType } : {}),
            ...(profile.summary.latestExtractedData && Object.keys(profile.summary.latestExtractedData).length > 0
              ? { latestExtractedData: profile.summary.latestExtractedData }
              : {}),
            nextFollowUp: profile.summary.nextFollowUp,
          },
        }
      : {}),
    tm: prunedEvents,
  };
}

/**
 * Chuẩn hóa Key chỉ số xét nghiệm (StandardKey Normalization)
 * Giải quyết các biến thể hậu tố số đếm (NEU_1, LYM_1...) và phân định Máu vs Nước tiểu.
 */
export function standardizeMetricKey(rawKey: string, unit: string, metricName: string = ''): string {
  let key = rawKey.trim().toUpperCase();
  const lowerUnit = (unit || '').trim().toLowerCase();
  const normalizedName = normalizeMetricLabel(metricName || '');
  const lowerName = (metricName || '').trim().toLowerCase();
  const compactKey = key.replace(/[_\s-]+/g, ' ').trim();
  const canonicalAliases: Record<string, string> = {
    'BLOOD GLUCOSE': 'GLUCOSE',
    GLUCOZA: 'GLUCOSE',
    GLU: 'GLUCOSE',
    GLUCOSE: 'GLUCOSE',
    'FASTING BLOOD GLUCOSE': 'GLUCOSE',
    'HEMOGLOBIN A1C': 'HBA1C',
    'GLYCATED HEMOGLOBIN': 'HBA1C',
    CREATININE: 'CREATININ',
    'URIC ACID': 'ACID_URIC',
    'TOTAL CHOLESTEROL': 'CHOLESTEROL',
    TRIGLYCERIDES: 'TRIGLYCERID',
    'SGOT (AST)': 'AST',
    'SGPT (ALT)': 'ALT',
  };
  key = canonicalAliases[compactKey] || key;

  const isUrineContext =
    key.startsWith('URINE_') ||
    normalizedName.includes('nuoc tieu') ||
    normalizedName.includes('urine') ||
    normalizedName.includes('can lang') ||
    lowerUnit.includes('/hpf') ||
    lowerUnit.includes('ery/ul') ||
    lowerUnit.includes('leu/ul');

  if (!isUrineContext) {
    const canonicalNameKey = findCanonicalMetricKey(metricName);
    const canonicalRawKey = findCanonicalMetricKey(rawKey);
    const canonicalKey = canonicalNameKey || canonicalRawKey;
    if (canonicalKey) return canonicalKey;
  }

  // 1. Xử lý lỗi hậu tố số đếm từ LLM (VD: NEU_1, LYM_2, MONO_#)
  if (/^(NEU|LYM|MONO|EOS|BASO)(_|\s)*\d+$/.test(key)) {
    key = key.replace(/(_|\s)*\d+$/, '_#');
  } else if (/^(NEU|LYM|MONO|EOS|BASO)$/.test(key)) {
    if (!lowerUnit.includes('%') && (lowerUnit.includes('g/l') || lowerUnit.includes('10^9') || !lowerUnit)) {
       key = `${key}_#`;
    } else if (lowerUnit.includes('%')) {
       key = `${key}_PCT`;
    }
  }

  // 2. Phân định Máu vs Nước tiểu
  if (isUrineContext) {
    // Chuẩn hóa các key phổ biến trong nước tiểu
    if (key === 'WBC' || key === 'LEU' || lowerName.includes('bạch cầu')) return 'URINE_LEU';
    if (key === 'RBC' || key === 'ERY' || lowerName.includes('hồng cầu')) return 'URINE_RBC_SED';
    if (key === 'PRO' || key === 'PROTEIN' || lowerName.includes('đạm') || /\b(?:pro|protein)\b/i.test(normalizedName)) return 'URINE_PRO';
    if (key === 'GLUCOSE' || key === 'GLU' || lowerName.includes('đường')) return 'URINE_GLU';
    if (key === 'BIL' || lowerName.includes('sắc tố mật')) return 'URINE_BIL';
    if (key === 'NIT' || lowerName.includes('nitrit')) return 'URINE_NIT';
    if (key === 'KET' || lowerName.includes('xeton')) return 'URINE_KET';
    if (key === 'SG' || lowerName.includes('tỷ trọng')) return 'URINE_SG';
    if (key === 'PH' || lowerName.includes('độ ph')) return 'URINE_PH';
    
    // Xử lý cụ thể lỗi AST vs Trụ (Casts)
    if ((key === 'AST' || key === 'TRỤ' || key === 'CASTS') && (lowerName.includes('trụ') || lowerName.includes('cast'))) {
      return 'URINE_CASTS';
    }
    
    // Thêm tiền tố URINE_ cho các chỉ số khác trong nước tiểu
    if (!key.startsWith('URINE_') && !['PH', 'SG', 'NIT', 'KET', 'BIL', 'UBG'].includes(key)) {
      return `URINE_${key}`;
    }
  }

  return key;
}

/**
 * Làm sạch và Parse JSON từ LLM một cách an toàn (Robust Parsing)
 * Hỗ trợ bóc tách khối JSON từ Markdown và xử lý lỗi cắt cụt.
 */
export function parseRobustJson(text: string): Record<string, any> {
  let cleaned = text.trim();
  
  // 1. Loại bỏ Markdown code blocks
  if (cleaned.includes('```json')) {
    cleaned = cleaned.split('```json')[1].split('```')[0].trim();
  } else if (cleaned.includes('```')) {
    cleaned = cleaned.split('```')[1].split('```')[0].trim();
  }

  try {
    // 2. Thử parse trực tiếp
    return JSON.parse(cleaned);
  } catch (e) {
    // 3. Xử lý lỗi cắt cụt (Truncated JSON) - Thử tìm khối JSON hợp lệ cuối cùng
    const lastBrace = cleaned.lastIndexOf('}');
    if (lastBrace !== -1) {
      try {
        return JSON.parse(cleaned.substring(0, lastBrace + 1));
      } catch {
        // Tiếp tục fallback bên dưới
      }
    }

    // 4. Regex fallback để tìm cặp { ... } cân bằng nhất
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch (innerErr) {
        digitizationLogger.log('error', 'parser', 'Không thể cứu vãn JSON payload');
        throw new Error('Dữ liệu AI trả về không đúng định dạng JSON.');
      }
    }
    
    throw new Error('Không tìm thấy khối dữ liệu JSON hợp lệ trong phản hồi.');
  }
}

/**
 * Cơ chế delay xử lý (Sleep), hỗ trợ hủy ngang qua AbortSignal
 */
export const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
  if (!signal) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
  if (signal.aborted) {
    return Promise.reject(
      signal.reason instanceof Error ? signal.reason : new Error('OCR was cancelled.'),
    );
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(signal.reason instanceof Error ? signal.reason : new Error('OCR was cancelled.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
};
