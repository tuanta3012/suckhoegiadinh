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
  { standardKey: 'AST', aliases: ['ast', 'got', 'sgot', 'ast got', 'ast sgot', 'got ast', 'sgot ast', 'dinh luong ast', 'aspartate aminotransferase'] },
  { standardKey: 'ALT', aliases: ['alt', 'gpt', 'sgpt', 'alt gpt', 'alt sgpt', 'gpt alt', 'sgpt alt', 'dinh luong alt', 'alanine aminotransferase'] },
  { standardKey: 'GGT', aliases: ['ggt', 'gamma gt', 'dinh luong ggt', 'gamma glutamyl transferase'] },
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
  { standardKey: 'HBSAB', aliases: ['hbsab', 'hbs ab', 'anti hbs', 'anti hbsab', 'anti hbs ab', 'anti hbs ag', 'dinh luong hbsab', 'dinh luong anti hbs', 'khang the viem gan b', 'khang the hbs', 'anti hbs quantitative'] },
  { standardKey: 'HBSAG', aliases: ['hbsag', 'viem gan b hbsag', 'khang nguyen hbsag', 'hbsag qualitative', 'hbsag mien dich'] },
  { standardKey: 'HCV_AB', aliases: ['anti hcv', 'hcv ab', 'khang the viem gan c', 'anti hcv qualitative'] },
  { standardKey: 'PCT', aliases: ['pct', 'the tich khoi tieu cau', 'plateletcrit', 'pct tieu cau'] },
  { standardKey: 'RDW_CV', aliases: ['rdw cv', 'rdw', 'do phan bo hong cau', 'red cell distribution width'] },
  { standardKey: 'RDW_SD', aliases: ['rdw sd', 'red cell distribution width sd'] },
  { standardKey: 'PDW', aliases: ['pdw', 'do phan bo tieu cau', 'platelet distribution width'] },
  { standardKey: 'NEU_PCT', aliases: ['neu pct', 'neut pct', 'ty le bach cau trung tinh', 'bach cau trung tinh pct', 'neutrophil pct', 'neutrophils pct'] },
  { standardKey: 'LYM_PCT', aliases: ['lym pct', 'lymph pct', 'ty le bach cau lympho', 'lymphocytes pct'] },
  { standardKey: 'MONO_PCT', aliases: ['mono pct', 'ty le bach cau mono', 'monocytes pct'] },
  { standardKey: 'EOS_PCT', aliases: ['eos pct', 'ty le bach cau ai toan', 'eosinophils pct'] },
  { standardKey: 'BASO_PCT', aliases: ['baso pct', 'ty le bach cau ai kiem', 'basophils pct'] },
  { standardKey: 'BILIRUBIN_TOTAL', aliases: ['bilirubin toan phan', 'total bilirubin', 'tbil', 't bil', 'bilirubin tp', 'bilirubin t p', 'dinh luong bilirubin toan phan', 'dinh luong bilirubin tp', 'bilirubin total'] },
  { standardKey: 'BILIRUBIN_DIRECT', aliases: ['bilirubin truc tiep', 'direct bilirubin', 'dbil', 'd bil', 'bilirubin tt', 'bilirubin t t', 'bilirubin lien hop', 'dinh luong bilirubin truc tiep', 'dinh luong bilirubin tt', 'bilirubin direct'] },
  { standardKey: 'BILIRUBIN_INDIRECT', aliases: ['bilirubin gian tiep', 'indirect bilirubin', 'ibil', 'i bil', 'bilirubin gt', 'bilirubin g t', 'bilirubin tu do', 'dinh luong bilirubin gian tiep', 'dinh luong bilirubin gt', 'bilirubin indirect'] },
  { standardKey: 'ALBUMIN', aliases: ['albumin', 'dinh luong albumin', 'serum albumin', 'alb'] },
  { standardKey: 'GLOBULIN', aliases: ['globulin', 'dinh luong globulin', 'serum globulin'] },
  { standardKey: 'A_G_RATIO', aliases: ['ty le a g', 'ti le a g', 'a g ratio', 'albumin globulin ratio'] },
  { standardKey: 'PROTEIN_TOTAL', aliases: ['protein toan phan', 'total protein', 'dam toan phan', 'dinh luong protein toan phan'] },
  { standardKey: 'CRP', aliases: ['crp', 'crp hs', 'hs crp', 'c reactive protein', 'dinh luong crp', 'dinh luong crp hs'] },
  { standardKey: 'FERRITIN', aliases: ['ferritin', 'dinh luong ferritin', 'serum ferritin'] },
  { standardKey: 'IRON', aliases: ['sat', 'sat huyet thanh', 'iron', 'serum iron', 'fe', 'dinh luong sat', 'dinh luong sat huyet thanh'] },
  { standardKey: 'NON_HDL_C', aliases: ['non hdl', 'non hdl c', 'non hdl cholesterol', 'cholesterol khong hdl'] },
  { standardKey: 'URINE_SG', aliases: ['ti trong', 'ty trong', 'ti trong sg', 'ty trong sg', 'ti trong nuoc tieu', 'ty trong nuoc tieu', 'specific gravity', 'urine sg', 'sg'] },
  { standardKey: 'URINE_PH', aliases: ['ph nuoc tieu', 'do ph nuoc tieu', 'urine ph'] },
  { standardKey: 'URINE_UBG', aliases: ['urobilinogen', 'ubg', 'uro', 'urobilinogen nuoc tieu', 'urine urobilinogen'] },
  { standardKey: 'URINE_KET', aliases: ['ketone', 'ketones', 'xeton', 'the ceton', 'ket', 'ketone nuoc tieu', 'urine ketone'] },
  { standardKey: 'URINE_BIL', aliases: ['bilirubin nuoc tieu', 'sac to mat nuoc tieu', 'urine bilirubin'] },
  { standardKey: 'URINE_NIT', aliases: ['nitrit', 'nitrite', 'nit', 'nitrit nuoc tieu', 'urine nitrite'] },
  { standardKey: 'URINE_PRO', aliases: ['protein nuoc tieu', 'dam nuoc tieu', 'urine protein'] },
  { standardKey: 'URINE_GLU', aliases: ['glucose nuoc tieu', 'duong nuoc tieu', 'duong nieu', 'urine glucose'] },
  { standardKey: 'URINE_LEU', aliases: ['bach cau nieu', 'bach cau nuoc tieu', 'leukocytes urine', 'urine leu'] },
  { standardKey: 'URINE_BLOOD', aliases: ['mau nuoc tieu', 'hong cau nieu', 'urine blood', 'blood urine'] },
  { standardKey: 'URINE_ASC', aliases: ['ascorbic acid', 'vitamin c nuoc tieu', 'urine asc'] },
];

const METRIC_ALIAS_TO_KEY = new Map(
  METRIC_STANDARDIZATION_MAP.flatMap(({ standardKey, aliases }) =>
    aliases.map((alias) => [normalizeMetricLabel(alias), standardKey] as const),
  ),
);

const METRIC_ALIAS_ENTRIES = Array.from(METRIC_ALIAS_TO_KEY.entries()).sort(
  (left, right) => right[0].length - left[0].length,
);

function findCanonicalMetricKey(value: string): string | undefined {
  const normalized = normalizeMetricLabel(value);
  if (!normalized) return undefined;
  const exact = METRIC_ALIAS_TO_KEY.get(normalized);
  if (exact) return exact;

  const withoutParens = normalizeMetricLabel(value.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' '));
  if (withoutParens) {
    const exactStripped = METRIC_ALIAS_TO_KEY.get(withoutParens);
    if (exactStripped) return exactStripped;
  }

  for (const [alias, standardKey] of METRIC_ALIAS_ENTRIES) {
    // Prevent short ambiguous tokens (e.g. 'ca', 'na', 'k', 'cl', 'sg') from prefix/substring-matching unrelated tests like CA 72-4
    if (alias.length < 4 && !alias.includes(' ')) continue;
    if (
      standardKey === 'CALCIUM' &&
      (normalized.includes('ion') || normalized.includes('ca2') || /\bca\s*\d/.test(normalized))
    ) {
      continue;
    }
    if (
      standardKey === 'ALBUMIN' &&
      (normalized.includes('microalbumin') || /\bacr\b/.test(normalized) || normalized.includes('creatinin'))
    ) {
      continue;
    }
    if (
      standardKey === 'CREATININ' &&
      (normalized.includes('thanh thai') || normalized.includes('clearance') || normalized.includes('albumin') || /\bacr\b/.test(normalized))
    ) {
      continue;
    }
    if (
      normalized.startsWith(`${alias} `) ||
      normalized.endsWith(` ${alias}`) ||
      (alias.length >= 6 && normalized.includes(` ${alias} `))
    ) {
      return standardKey;
    }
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
export function standardizeMetricKey(
  rawKey: string,
  unit: string,
  metricName: string = '',
  category: string = '',
): string {
  let key = rawKey.trim().toUpperCase();
  const lowerUnit = (unit || '').trim().toLowerCase();
  const normalizedName = normalizeMetricLabel(metricName || '');
  const normalizedCategory = normalizeMetricLabel(category || '');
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
    normalizedCategory.includes('nuoc tieu') ||
    normalizedCategory.includes('urine') ||
    normalizedCategory.includes('urinalysis') ||
    normalizedCategory.includes('can lang') ||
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
    if (key === 'WBC' || key === 'LEU' || lowerName.includes('bạch cầu') || normalizedName.includes('leukocyte')) {
      return 'URINE_LEU';
    }
    if (
      key === 'BLD' ||
      key === 'BLOOD' ||
      lowerName.includes('máu') ||
      normalizedName.includes('blood') ||
      normalizedName.includes('huyet sac to')
    ) {
      return normalizedName.includes('can') || normalizedName.includes('sed') || lowerUnit.includes('/hpf')
        ? 'URINE_RBC_SED'
        : 'URINE_BLOOD';
    }
    if (key === 'RBC' || key === 'ERY' || lowerName.includes('hồng cầu') || normalizedName.includes('erythrocyte')) {
      return 'URINE_RBC_SED';
    }
    if (key === 'PRO' || key === 'PROTEIN' || lowerName.includes('đạm') || /\b(?:pro|protein)\b/i.test(normalizedName)) {
      return 'URINE_PRO';
    }
    if (key === 'GLUCOSE' || key === 'GLU' || lowerName.includes('đường') || /\b(?:glu|glucose)\b/i.test(normalizedName)) {
      return 'URINE_GLU';
    }
    if (key === 'BIL' || key === 'BILIRUBIN' || lowerName.includes('sắc tố mật') || normalizedName.includes('bilirubin')) {
      return 'URINE_BIL';
    }
    if (key === 'UBG' || key === 'URO' || normalizedName.includes('urobilinogen')) {
      return 'URINE_UBG';
    }
    if (key === 'NIT' || lowerName.includes('nitrit') || normalizedName.includes('nitrite')) {
      return 'URINE_NIT';
    }
    if (key === 'KET' || lowerName.includes('xeton') || normalizedName.includes('keton')) {
      return 'URINE_KET';
    }
    if (
      key === 'SG' ||
      lowerName.includes('tỷ trọng') ||
      lowerName.includes('tỉ trọng') ||
      normalizedName.includes('specific gravity')
    ) {
      return 'URINE_SG';
    }
    if (key === 'PH' || lowerName.includes('ph')) {
      return 'URINE_PH';
    }
    if (key === 'ASC' || normalizedName.includes('ascorbic') || normalizedName.includes('vitamin c')) {
      return 'URINE_ASC';
    }
    if (normalizedName.includes('mau sac') || normalizedName.includes('color')) {
      return 'URINE_COLOR';
    }
    if (normalizedName.includes('do trong') || normalizedName.includes('do duc') || normalizedName.includes('clarity') || normalizedName.includes('turbidity')) {
      return 'URINE_CLARITY';
    }

    // Xử lý cụ thể lỗi AST vs Trụ (Casts)
    if ((key === 'AST' || key === 'TRỤ' || key === 'CASTS') && (lowerName.includes('trụ') || lowerName.includes('cast'))) {
      return 'URINE_CASTS';
    }

    if (!key.startsWith('URINE_')) {
      return `URINE_${key.replace(/\s+/g, '_')}`;
    }
  }

  return key;
}

/**
 * Cố gắng vá JSON bị cắt cụt giữa chừng do giới hạn token đầu ra (Structural Truncation Repair)
 */
export function repairTruncatedJson(raw: string): string | null {
  const start = raw.indexOf('{');
  if (start === -1) return null;
  const source = raw.slice(start);

  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let lastValidEnd = -1;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        lastValidEnd = i + 1;
        if (stack.length === 0) {
          return source.slice(0, lastValidEnd);
        }
      }
    }
  }

  // Strip trailing partial key/value after last complete comma or value
  let candidate = source;
  if (inString) {
    // Drop unclosed trailing string or incomplete property if inside an object/array
    const lastComma = candidate.lastIndexOf(',');
    const lastBrace = Math.max(candidate.lastIndexOf('}'), candidate.lastIndexOf(']'));
    const cutAt = Math.max(lastComma, lastBrace);
    if (cutAt > 0) {
      candidate = candidate.slice(0, candidate[cutAt] === ',' ? cutAt : cutAt + 1);
    } else {
      candidate = `${candidate.replace(/\\+$/, '')}"`;
    }
  }

  // Remove dangling trailing colon/property/comma before closing containers
  candidate = candidate
    .replace(/,\s*"[^"]*"\s*:\s*$/, '')
    .replace(/,\s*"[^"]*"\s*$/, '')
    .replace(/[{[]\s*"[^"]*"\s*:\s*$/, (m) => m[0])
    .replace(/,\s*$/, '');

  // Recompute stack on repaired candidate and close all open structures
  const closeStack: string[] = [];
  let strOpen = false;
  let esc = false;
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i];
    if (strOpen) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') strOpen = false;
      continue;
    }
    if (ch === '"') strOpen = true;
    else if (ch === '{') closeStack.push('}');
    else if (ch === '[') closeStack.push(']');
    else if ((ch === '}' || ch === ']') && closeStack.length > 0 && closeStack[closeStack.length - 1] === ch) {
      closeStack.pop();
    }
  }
  if (strOpen) {
    candidate = `${candidate.replace(/\\+$/, '')}"`;
  }
  candidate = candidate.replace(/,\s*$/, '');
  while (closeStack.length > 0) {
    candidate += closeStack.pop();
  }
  return candidate;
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
  } catch {
    // 3. Thử vá cấu trúc JSON bị cắt cụt (arrays/objects mở dở)
    const repaired = repairTruncatedJson(cleaned);
    if (repaired) {
      try {
        const parsed = JSON.parse(repaired);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Tiếp tục fallback bên dưới
      }
    }

    // 4. Thử tìm khối JSON hợp lệ cuối cùng
    const lastBrace = cleaned.lastIndexOf('}');
    if (lastBrace !== -1) {
      try {
        return JSON.parse(cleaned.substring(0, lastBrace + 1));
      } catch {
        // Tiếp tục fallback bên dưới
      }
    }

    // 5. Regex fallback để tìm cặp { ... } cân bằng nhất
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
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
