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

const SUPERSCRIPT_DIGIT_MAP: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
};

export function normalizeMetricUnitToken(unit: string): string {
  if (!unit || typeof unit !== 'string') return '';
  return unit
    .trim()
    .replace(/10([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_, exp: string) =>
      `10^${exp.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => SUPERSCRIPT_DIGIT_MAP[c] || c)}`,
    )
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => SUPERSCRIPT_DIGIT_MAP[c] || c)
    .toLowerCase()
    .replace(/[μµ]/g, 'u')
    .replace(/\s+/g, '')
    .replace(/litre|liter/g, 'l');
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
  { standardKey: 'NRBC_PCT', aliases: ['nrbc pct', 'ty le hong cau nhan', 'hong cau nhan pct'] },
  { standardKey: 'NRBC', aliases: ['nrbc', 'hong cau nhan', 'hong cau nhan nrbc', 'nucleated red blood cell', 'nucleated rbc'] },
  {
    standardKey: 'EAG',
    aliases: [
      'eag',
      'estimated average glucose',
      'uoc luong glucose',
      'uoc luong glucose mau trung binh',
      'glucose mau trung binh',
      'glucose trung binh',
      'duong huyet trung binh',
      'duong huyet trung binh uoc tinh',
      'duong mau trung binh',
      'duong mau trung binh uoc tinh',
    ],
  },
  {
    standardKey: 'GLUCOSE_POSTPRANDIAL',
    aliases: ['glucose sau an', 'duong huyet sau an', 'postprandial glucose', 'glucose 2h sau an', 'duong huyet 2h sau an'],
  },
  { standardKey: 'PT_COAG', aliases: ['pt', 'prothrombin time', 'thoi gian prothrombin', 'pt s', 'pt sec'] },
  { standardKey: 'PT_PCT', aliases: ['ty le prothrombin', 'ti le prothrombin', 'hoat do prothrombin', 'prothrombin activity', 'pt pct'] },
  {
    standardKey: 'APTT_RATIO',
    aliases: [
      'aptt ratio',
      'ty le aptt',
      'ti le aptt',
      'ty le aptt benh aptt chung',
      'ti le aptt benh aptt chung',
      'aptt benh aptt chung',
      'aptt benh chung',
    ],
  },
  { standardKey: 'APTT', aliases: ['aptt', 'activated partial thromboplastin time', 'thoi gian thromboplastin tung phan'] },
  { standardKey: 'INR', aliases: ['inr', 'international normalized ratio', 'pt inr'] },
  { standardKey: 'HIV_AG_AB', aliases: ['hiv', 'hiv ag ab', 'hiv ab', 'hiv duo', 'hiv combo', 'anti hiv', 'khang nguyen khang the hiv'] },
  { standardKey: 'AFP', aliases: ['afp', 'alpha fetoprotein', 'dinh luong afp'] },
  { standardKey: 'CEA', aliases: ['cea', 'carcinoembryonic antigen', 'dinh luong cea'] },
  { standardKey: 'CA_72_4', aliases: ['ca 72 4', 'ca72 4', 'ca 724', 'dinh luong ca 72 4'] },
  { standardKey: 'CA_125', aliases: ['ca 125', 'ca125', 'dinh luong ca 125'] },
  { standardKey: 'CA_15_3', aliases: ['ca 15 3', 'ca15 3', 'ca 153', 'dinh luong ca 15 3'] },
  { standardKey: 'CA_19_9', aliases: ['ca 19 9', 'ca19 9', 'ca 199', 'dinh luong ca 19 9'] },
  { standardKey: 'CYFRA_21_1', aliases: ['cyfra 21 1', 'cyfra 211', 'cyfra21 1', 'dinh luong cyfra 21 1'] },
  { standardKey: 'IPTH', aliases: ['ipth', 'pth', 'parathyroid hormone', 'dinh luong ipth', 'dinh luong pth'] },
  { standardKey: 'PROCALCITONIN', aliases: ['procalcitonin', 'dinh luong procalcitonin'] },
  { standardKey: 'PSA_TOTAL', aliases: ['psa', 'psa toan phan', 'total psa', 'dinh luong psa', 'dinh luong psa toan phan', 'tpsa', 't psa'] },
  { standardKey: 'PSA_FREE', aliases: ['psa tu do', 'free psa', 'fpsa', 'f psa', 'dinh luong psa tu do'] },
  { standardKey: 'PSA_FREE_RATIO', aliases: ['ty le free psa', 'ti le free psa', 'ty le psa tu do', 'ti le psa tu do', 'fpsa tpsa', 'free psa ratio', 'psa free ratio'] },
  { standardKey: 'P_LCR', aliases: ['p lcr', 'plcr', 'platelet large cell ratio', 'ty le tieu cau lon'] },
  { standardKey: 'CREATININ', aliases: ['creatinin', 'creatinine', 'dinh luong creatinin', 'dinh luong creatinine', 'serum creatinine', 'creatinin huyet thanh', 'creatinine huyet thanh'] },
  { standardKey: 'CREATININE_CLEARANCE', aliases: ['do thanh thai creatinin', 'do thanh loc creatinin', 'creatinine clearance', 'thanh thai creatinin'] },
  { standardKey: 'URINE_CREATININE', aliases: ['creatinin nuoc tieu', 'creatinine nuoc tieu', 'creatinin nieu', 'creatinine nieu', 'urine creatinine'] },
  { standardKey: 'ACID_URIC', aliases: ['acid uric', 'axit uric', 'uric acid', 'dinh luong acid uric', 'dinh luong axit uric', 'serum uric acid'] },
  { standardKey: 'URINE_URIC_ACID', aliases: ['acid uric nuoc tieu', 'axit uric nuoc tieu', 'acid uric nieu', 'axit uric nieu', 'urine uric acid'] },
  { standardKey: 'TSH', aliases: ['tsh', 'dinh luong tsh', 'hormone kich thich tuyen giap', 'thyroid stimulating hormone'] },
  { standardKey: 'WBC', aliases: ['wbc', 'bach cau', 'so luong bach cau', 'white blood cell', 'white blood cells', 'leukocyte count'] },
  { standardKey: 'RBC', aliases: ['rbc', 'hong cau', 'so luong hong cau', 'red blood cell', 'red blood cells', 'erythrocyte count'] },
  { standardKey: 'RETIC', aliases: ['retic', 'reticulocyte', 'reticulocytes', 'hong cau luoi', 'ty le hong cau luoi'] },
  { standardKey: 'HGB', aliases: ['hgb', 'hb', 'hemoglobin', 'haemoglobin', 'huyet sac to'] },
  { standardKey: 'HCT', aliases: ['hct', 'hematocrit', 'haematocrit', 'the tich khoi hc', 'the tich khoi hong cau'] },
  { standardKey: 'PLT', aliases: ['plt', 'platelet', 'platelets', 'tieu cau'] },
  { standardKey: 'GLUCOSE', aliases: ['glucose', 'glu', 'glucoza', 'duong huyet', 'duong doi', 'glucose luc doi', 'blood glucose', 'fasting blood glucose'] },
  { standardKey: 'HBA1C', aliases: ['hba1c', 'hemoglobin a1c', 'glycated hemoglobin', 'glycosylated hemoglobin'] },
  { standardKey: 'UREA', aliases: ['urea', 'bun', 'blood urea nitrogen', 'ure huyet'] },
  { standardKey: 'EGFR', aliases: ['egfr', 'estimated glomerular filtration rate', 'do loc cau than uoc tinh'] },
  { standardKey: 'CHOL_HDL_RATIO', aliases: ['ty le cholesterol hdl', 'ti le cholesterol hdl', 'cholesterol hdl', 'cholesterol hdl ratio', 'chol hdl ratio', 'chol hdl'] },
  { standardKey: 'LDL_HDL_RATIO', aliases: ['ty le ldl hdl', 'ti le ldl hdl', 'ldl hdl', 'ldl hdl ratio'] },
  { standardKey: 'TG_HDL_RATIO', aliases: ['ty le tg hdl', 'ti le tg hdl', 'triglycerid hdl', 'tg hdl ratio', 'triglyceride hdl'] },
  { standardKey: 'CHOLESTEROL', aliases: ['cholesterol', 'total cholesterol', 'cholesterol toan phan'] },
  { standardKey: 'HDL_C', aliases: ['hdl', 'hdl c', 'hdl cholesterol', 'hdl cholesterol c'] },
  { standardKey: 'LDL_C', aliases: ['ldl', 'ldl c', 'ldl cholesterol', 'ldl cholesterol c'] },
  { standardKey: 'TRIGLYCERID', aliases: ['triglycerid', 'triglyceride', 'triglycerides', 'triglycerid toan phan'] },
  { standardKey: 'AST', aliases: ['ast', 'got', 'sgot', 'ast got', 'ast sgot', 'got ast', 'sgot ast', 'dinh luong ast', 'aspartate aminotransferase'] },
  { standardKey: 'ALT', aliases: ['alt', 'gpt', 'sgpt', 'alt gpt', 'alt sgpt', 'gpt alt', 'sgpt alt', 'dinh luong alt', 'alanine aminotransferase'] },
  { standardKey: 'ALP', aliases: ['alp', 'alkaline phosphatase', 'phosphatase kiem', 'do hoat do alp'] },
  { standardKey: 'GGT', aliases: ['ggt', 'gamma gt', 'dinh luong ggt', 'gamma glutamyl transferase'] },
  { standardKey: 'FT4', aliases: ['ft4', 'dinh luong ft4', 'free t4', 'free thyroxine', 'dinh luong free thyroxine', 'thyroxine tu do', 't4 tu do'] },
  { standardKey: 'T4', aliases: ['t4', 't4 toan phan', 'total t4', 'dinh luong t4', 'thyroxine toan phan', 'serum t4'] },
  { standardKey: 'FT3', aliases: ['ft3', 'dinh luong ft3', 'free t3', 'free triiodothyronine', 'triiodothyronine tu do', 't3 tu do'] },
  { standardKey: 'T3', aliases: ['t3', 't3 toan phan', 'total t3', 'dinh luong t3', 'triiodothyronine toan phan', 'serum t3'] },
  { standardKey: 'CA_ION', aliases: ['ca ion', 'canxi ion hoa', 'canxi ion', 'ionized calcium', 'ca2', 'ca 2', 'ca++', 'ca ++', 'canxi++', 'canxi ++', 'canxi 2+', 'ca 2+'] },
  { standardKey: 'CALCIUM', aliases: ['canxi', 'calcium', 'canxi huyet thanh', 'canxi ca', 'canxi ca huyet thanh', 'dinh luong canxi', 'dinh luong canxi huyet thanh', 'dinh luong canxi ca', 'dinh luong canxi ca huyet thanh', 'serum calcium', 'total calcium', 'canxi toan phan', 'ca'] },
  { standardKey: 'MPV', aliases: ['mpv', 'the tich trung binh tieu cau', 'the tich trung binh tieu cau mpv', 'mean platelet volume'] },
  { standardKey: 'VITAMIN_D', aliases: ['vitamin d', 'vitamin d3', '25 oh vitamin d', '25 oh vitamin d3', 'vitamin d 25 oh', '25 oh d', '25 hydroxy vitamin d', '25 hydroxyvitamin d', 'dinh luong vitamin d', 'dinh luong vitamin d3', 'dinh luong 25 oh vitamin d', 'dinh luong 25 oh vitamin d3'] },
  { standardKey: 'MCV', aliases: ['mcv', 'the tich trung binh hong cau', 'the tich trung binh hc', 'mean corpuscular volume'] },
  {
    standardKey: 'MCH',
    aliases: [
      'mch',
      'luong hgb trung binh hong cau',
      'luong hst trung binh hong cau',
      'huyet sac to trung binh hong cau',
      'mean corpuscular hemoglobin',
    ],
  },
  {
    standardKey: 'MCHC',
    aliases: [
      'mchc',
      'nong do hgb trung binh hong cau',
      'nong do hst trung binh hong cau',
      'nong do hst trung binh hc',
      'nong do huyet sac to trung binh',
      'nong do huyet sac to trung binh hong cau',
      'mean corpuscular hemoglobin concentration',
    ],
  },
  { standardKey: 'ESR_1H', aliases: ['esr', 'esr 1h', 'toc do mau lang', 'toc do mau lang 1h', 'mau lang 1h', 'vs 1h'] },
  { standardKey: 'ESR_2H', aliases: ['esr 2h', 'toc do mau lang 2h', 'mau lang 2h', 'vs 2h'] },
  { standardKey: 'NA', aliases: ['na', 'natri', 'sodium', 'na huyet thanh', 'dinh luong natri'] },
  { standardKey: 'K', aliases: ['k', 'kali', 'potassium', 'kali huyet thanh', 'dinh luong kali'] },
  { standardKey: 'CL', aliases: ['cl', 'clo', 'clorua', 'chloride', 'cl huyet thanh', 'dinh luong clo'] },
  { standardKey: 'BLOOD_GROUP', aliases: ['nhom mau', 'nhom mau abo', 'nhom mau he abo', 'nhom mau abo rhesus', 'nhom mau abo rh', 'blood group', 'blood type', 'abo'] },
  { standardKey: 'RH_FACTOR', aliases: ['rh', 'rhesus', 'rhesus factor', 'yeu to rh', 'yeu to rhesus', 'nhom mau rh', 'khang nguyen d', 'rh d', 'rhd'] },
  { standardKey: 'HBSAB', aliases: ['hbsab', 'hbs ab', 'anti hbs', 'anti hbsab', 'anti hbs ab', 'anti hbs ag', 'dinh luong hbsab', 'dinh luong anti hbs', 'khang the viem gan b', 'khang the hbs', 'anti hbs quantitative'] },
  { standardKey: 'HBSAG', aliases: ['hbsag', 'viem gan b hbsag', 'khang nguyen hbsag', 'hbsag qualitative', 'hbsag mien dich'] },
  { standardKey: 'HCV_AB', aliases: ['anti hcv', 'hcv ab', 'khang the viem gan c', 'anti hcv qualitative'] },
  { standardKey: 'PCT', aliases: ['pct', 'the tich khoi tieu cau', 'plateletcrit', 'pct tieu cau'] },
  {
    standardKey: 'RDW_CV',
    aliases: ['rdw cv', 'rdw', 'do phan bo hong cau', 'do phan bo kich thuoc hc', 'do phan bo kich thuoc hong cau', 'red cell distribution width'],
  },
  { standardKey: 'RDW_SD', aliases: ['rdw sd', 'red cell distribution width sd'] },
  { standardKey: 'PDW', aliases: ['pdw', 'do phan bo tieu cau', 'do phan bo kich thuoc tieu cau', 'platelet distribution width'] },
  { standardKey: 'NEU_PCT', aliases: ['neu pct', 'neut pct', 'ty le bach cau trung tinh', 'ti le bach cau trung tinh', 'bach cau trung tinh pct', 'bach cau hat trung tinh pct', 'neutrophil pct', 'neutrophils pct'] },
  { standardKey: 'LYM_PCT', aliases: ['lym pct', 'lymph pct', 'ty le bach cau lympho', 'ti le bach cau lympho', 'bach cau lympho pct', 'lymphocytes pct'] },
  { standardKey: 'MONO_PCT', aliases: ['mono pct', 'ty le bach cau mono', 'ti le bach cau mono', 'bach cau mono pct', 'monocytes pct'] },
  { standardKey: 'EOS_PCT', aliases: ['eos pct', 'ty le bach cau ai toan', 'ti le bach cau ai toan', 'ty le bach cau hat ua axit', 'ti le bach cau ua axit', 'eosinophils pct'] },
  { standardKey: 'BASO_PCT', aliases: ['baso pct', 'ty le bach cau ai kiem', 'ti le bach cau ai kiem', 'ty le bach cau hat ua kiem', 'ti le bach cau ua kiem', 'basophils pct'] },
  { standardKey: 'IG_PCT', aliases: ['ig pct', 'ty le bach cau hat chua truong thanh', 'ti le bach cau chua truong thanh', 'immature granulocytes pct'] },
  { standardKey: 'NEU_#', aliases: ['neu #', 'neut #', 'so luong bach cau trung tinh', 'bach cau trung tinh', 'bach cau hat trung tinh', 'neutrophil count', 'absolute neutrophil count'] },
  { standardKey: 'LYM_#', aliases: ['lym #', 'lymph #', 'so luong bach cau lympho', 'bach cau lympho', 'lymphocyte count', 'absolute lymphocyte count'] },
  { standardKey: 'MONO_#', aliases: ['mono #', 'so luong bach cau mono', 'bach cau mono', 'bach cau don nhan', 'monocyte count'] },
  { standardKey: 'EOS_#', aliases: ['eos #', 'so luong bach cau ai toan', 'bach cau ai toan', 'bach cau hat ua axit', 'bach cau ua axit', 'eosinophil count'] },
  { standardKey: 'BASO_#', aliases: ['baso #', 'so luong bach cau ai kiem', 'bach cau ai kiem', 'bach cau hat ua kiem', 'bach cau ua kiem', 'basophil count'] },
  { standardKey: 'IG_#', aliases: ['ig #', 'bach cau hat chua truong thanh', 'bach cau chua truong thanh', 'immature granulocyte count', 'immature granulocytes'] },
  { standardKey: 'BILIRUBIN_TOTAL', aliases: ['bilirubin toan phan', 'total bilirubin', 'tbil', 't bil', 'bilirubin tp', 'bilirubin t p', 'dinh luong bilirubin toan phan', 'dinh luong bilirubin tp', 'bilirubin total', 'dinh luong bilirubin', 'bilirubin huyet thanh', 'serum bilirubin'] },
  { standardKey: 'BILIRUBIN_DIRECT', aliases: ['bilirubin truc tiep', 'direct bilirubin', 'dbil', 'd bil', 'bilirubin tt', 'bilirubin t t', 'bilirubin lien hop', 'dinh luong bilirubin truc tiep', 'dinh luong bilirubin tt', 'bilirubin direct'] },
  { standardKey: 'BILIRUBIN_INDIRECT', aliases: ['bilirubin gian tiep', 'indirect bilirubin', 'ibil', 'i bil', 'bilirubin gt', 'bilirubin g t', 'bilirubin tu do', 'dinh luong bilirubin gian tiep', 'dinh luong bilirubin gt', 'bilirubin indirect'] },
  { standardKey: 'ALBUMIN', aliases: ['albumin', 'dinh luong albumin', 'serum albumin', 'alb'] },
  { standardKey: 'MICROALBUMIN_URINE', aliases: ['microalbumin', 'microalbumin nieu', 'albumin nieu vi the', 'urine microalbumin'] },
  { standardKey: 'ACR_URINE', aliases: ['acr', 'albumin creatinine ratio', 'ty le albumin creatinin', 'ti le albumin creatinin'] },
  { standardKey: 'GLOBULIN', aliases: ['globulin', 'dinh luong globulin', 'serum globulin'] },
  { standardKey: 'A_G_RATIO', aliases: ['ty le a g', 'ti le a g', 'a g ratio', 'albumin globulin ratio', 'ty le albumin globulin', 'ti le albumin globulin', 'a g'] },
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
  { standardKey: 'URINE_BLOOD', aliases: ['mau nuoc tieu', 'hong cau nieu', 'urine blood', 'blood urine', 'ery/ul', 'erythrocytes urine', 'blood tong phan tich nuoc tieu', 'bld urine'] },
  { standardKey: 'URINE_EPITHELIAL', aliases: ['te bao bieu mo', 'te bao bieu mo nuoc tieu', 'te bao bieu mo nieu', 'epithelial cells', 'epithelial cells urine', 'epithelial', 'te bao thuong bi', 'te bao thuong bi nuoc tieu'] },
  { standardKey: 'URINE_CASTS', aliases: ['tru nieu', 'tru nuoc tieu', 'tru', 'casts', 'urine casts'] },
  { standardKey: 'URINE_CASTS_HYALINE', aliases: ['tru trong', 'tru hyalin', 'hyaline casts'] },
  { standardKey: 'URINE_CASTS_GRANULAR', aliases: ['tru hat', 'granular casts'] },
  { standardKey: 'URINE_ASC', aliases: ['ascorbic acid', 'vitamin c nuoc tieu', 'urine asc'] },
  { standardKey: 'SYSTOLIC_BP', aliases: ['huyet ap tam thu', 'ha tam thu', 'systolic bp', 'systolic blood pressure', 'sbp'] },
  { standardKey: 'DIASTOLIC_BP', aliases: ['huyet ap tam truong', 'ha tam truong', 'diastolic bp', 'diastolic blood pressure', 'dbp'] },
];

const METRIC_ALIAS_TO_KEY = new Map(
  METRIC_STANDARDIZATION_MAP.flatMap(({ standardKey, aliases }) =>
    aliases.map((alias) => [normalizeMetricLabel(alias), standardKey] as const),
  ),
);

const METRIC_ALIAS_ENTRIES = Array.from(METRIC_ALIAS_TO_KEY.entries()).sort(
  (left, right) => right[0].length - left[0].length,
);

const CANONICAL_METRIC_KEY_SET = new Set(
  METRIC_STANDARDIZATION_MAP.map((entry) => entry.standardKey),
);

export function isKnownCanonicalMetricKey(standardKey?: string): boolean {
  if (!standardKey) return false;
  return CANONICAL_METRIC_KEY_SET.has(standardKey.trim().toUpperCase());
}

const DIFFERENTIAL_WBC_PATTERNS: Array<{ baseKey: 'NEU' | 'LYM' | 'MONO' | 'EOS' | 'BASO' | 'IG'; re: RegExp }> = [
  { baseKey: 'NEU', re: /\b(?:neu|neut|neutrophils?)\b|trung\s*tinh/i },
  { baseKey: 'LYM', re: /\b(?:lym|lymph|lymphocytes?)\b|lympho/i },
  { baseKey: 'MONO', re: /\b(?:mono|monocytes?)\b|don\s*nhan/i },
  { baseKey: 'EOS', re: /\b(?:eos|eosinophils?)\b|ua\s*axit|ai\s*toan/i },
  { baseKey: 'BASO', re: /\b(?:baso|basophils?)\b|ua\s*kiem|ai\s*kiem/i },
  { baseKey: 'IG', re: /\big\b|chua\s*truong\s*thanh|immature\s*granulocyte/i },
];

function isBloodCellCountUnit(normUnit: string): boolean {
  if (!normUnit) return false;
  return (
    normUnit.includes('10^3/') ||
    normUnit.includes('10^9/') ||
    normUnit === 'g/l' ||
    normUnit === 'k/ul' ||
    normUnit === '/ul' ||
    normUnit === '/mm3' ||
    normUnit === 'cells/ul'
  );
}

function isHematologyAbsoluteOrMorphUnit(normUnit: string): boolean {
  if (!normUnit) return false;
  return (
    normUnit.includes('10^3/') ||
    normUnit.includes('10^9/') ||
    normUnit === 'k/ul' ||
    normUnit.includes('10^6/') ||
    normUnit.includes('10^12/') ||
    normUnit === 't/l' ||
    normUnit === 'm/ul' ||
    normUnit === 'fl' ||
    normUnit === 'pg' ||
    normUnit === 'g/dl' ||
    normUnit === '10gsd' ||
    normUnit === 'gsd'
  );
}

function resolveDifferentialSubtypeKey(
  rawKey: string,
  unit: string,
  metricName: string,
): string | undefined {
  const normalizedName = normalizeMetricLabel(metricName || '');
  const normalizedRawKey = normalizeMetricLabel(rawKey || '');
  const combinedNorm = `${normalizedName} ${normalizedRawKey}`.trim();
  if (!combinedNorm) return undefined;

  // Do not treat Urine Leukocytes or Protein-total Albumin/Globulin ratio ("A/G", "IgG", "IgE") as WBC differential
  if (
    normalizedName.includes('nuoc tieu') ||
    normalizedName.includes('urine') ||
    /\big[agemd]\b/.test(normalizedName)
  ) {
    return undefined;
  }

  let matchedBase: 'NEU' | 'LYM' | 'MONO' | 'EOS' | 'BASO' | 'IG' | undefined;
  for (const { baseKey, re } of DIFFERENTIAL_WBC_PATTERNS) {
    if (re.test(normalizedName) || re.test(normalizedRawKey)) {
      matchedBase = baseKey;
      break;
    }
  }
  if (!matchedBase) return undefined;

  const normUnit = normalizeMetricUnitToken(unit);
  if (normUnit.includes('%')) {
    return `${matchedBase}_PCT`;
  }
  if (isBloodCellCountUnit(normUnit)) {
    return `${matchedBase}_#`;
  }

  const rawUpperKey = rawKey.trim().toUpperCase();
  if (
    /%|pct|t[ỷỉ]\s*l[ệe]/i.test(metricName) ||
    /_PCT$/.test(rawUpperKey) ||
    /%/.test(rawUpperKey)
  ) {
    return `${matchedBase}_PCT`;
  }
  return `${matchedBase}_#`;
}

function findCanonicalMetricKey(value: string, unit: string = ''): string | undefined {
  const normalized = normalizeMetricLabel(value);
  if (!normalized) return undefined;
  if (normalized.includes('khang the mien dich tu dong')) {
    if (normalized.includes('hiv')) return 'HIV_AG_AB';
    if (normalized.includes('hbsag')) return 'HBSAG';
    if (normalized.includes('hbsab') || normalized.includes('anti hbs')) return 'HBSAB';
    if (normalized.includes('hcv')) return 'HCV_AB';
  }

  const normUnit = normalizeMetricUnitToken(unit);
  if (
    normalized.includes('procalcitonin') ||
    ((normalized === 'pct' || /\bpct\b/.test(normalized)) &&
      (normUnit === 'ng/ml' || normUnit === 'ug/l' || normUnit === 'pg/ml'))
  ) {
    return 'PROCALCITONIN';
  }

  const exact = METRIC_ALIAS_TO_KEY.get(normalized);
  if (exact) {
    if (exact === 'PCT' && (normUnit === 'ng/ml' || normUnit === 'ug/l' || normUnit === 'pg/ml')) {
      return 'PROCALCITONIN';
    }
    return exact;
  }

  const withoutParens = normalizeMetricLabel(value.replace(/\([^)]*\)/g, ' ').replace(/\[[^\]]*\]/g, ' '));
  if (withoutParens) {
    const exactStripped = METRIC_ALIAS_TO_KEY.get(withoutParens);
    if (exactStripped) {
      if (exactStripped === 'PCT' && (normUnit === 'ng/ml' || normUnit === 'ug/l' || normUnit === 'pg/ml')) {
        return 'PROCALCITONIN';
      }
      return exactStripped;
    }
  }

  const hasRawPct = /%/.test(value);

  for (const [alias, standardKey] of METRIC_ALIAS_ENTRIES) {
    // Prevent short ambiguous tokens (e.g. 'ca', 'na', 'k', 'cl', 'sg') from prefix/substring-matching unrelated tests like CA 72-4
    if (alias.length < 4 && !alias.includes(' ')) continue;
    if (
      standardKey === 'CALCIUM' &&
      (normalized.includes('ion') || normalized.includes('ca2') || normalized.includes('ca++') || normalized.includes('canxi++') || /\bca\s*\d/.test(normalized))
    ) {
      continue;
    }
    if (
      standardKey === 'ALBUMIN' &&
      (normalized.includes('microalbumin') ||
        /\bacr\b/.test(normalized) ||
        normalized.includes('creatinin') ||
        normalized.includes('globulin') ||
        normalized.includes('ty le') ||
        normalized.includes('ti le') ||
        normalized.includes('ratio') ||
        /\ba\s*g\b/.test(normalized) ||
        normalized.includes('nuoc tieu') ||
        normalized.includes('nieu') ||
        normalized.includes('urine'))
    ) {
      continue;
    }
    if (
      (standardKey === 'GLOBULIN' || standardKey === 'PROTEIN_TOTAL') &&
      (normalized.includes('ty le') ||
        normalized.includes('ti le') ||
        normalized.includes('ratio') ||
        /\ba\s*g\b/.test(normalized) ||
        normalized.includes('nuoc tieu') ||
        normalized.includes('nieu') ||
        normalized.includes('urine'))
    ) {
      continue;
    }
    if (
      standardKey === 'CREATININ' &&
      (normalized.includes('thanh thai') ||
        normalized.includes('clearance') ||
        normalized.includes('albumin') ||
        /\bacr\b/.test(normalized) ||
        normalized.includes('egfr') ||
        normalized.includes('nuoc tieu') ||
        normalized.includes('nieu') ||
        normalized.includes('urine'))
    ) {
      continue;
    }
    if (
      standardKey === 'ACID_URIC' &&
      (normalized.includes('nuoc tieu') || normalized.includes('nieu') || normalized.includes('urine'))
    ) {
      continue;
    }
    if (
      (standardKey === 'FT4' || standardKey === 'FT3') &&
      (normalized.includes('toan phan') || normalized.includes('total'))
    ) {
      continue;
    }
    if (
      (standardKey === 'T4' || standardKey === 'T3') &&
      (normalized.includes('tu do') || normalized.includes('free') || normalized.includes('ft4') || normalized.includes('ft3'))
    ) {
      continue;
    }
    if (
      standardKey === 'BILIRUBIN_TOTAL' &&
      (normalized.includes('truc tiep') ||
        normalized.includes('direct') ||
        normalized.includes('gian tiep') ||
        normalized.includes('indirect') ||
        /\b(?:t\s*t|tt)\b/.test(normalized) ||
        /\b(?:g\s*t|gt)\b/.test(normalized) ||
        normalized.includes('nuoc tieu') ||
        normalized.includes('nieu') ||
        normalized.includes('urine'))
    ) {
      continue;
    }
    if (
      standardKey === 'PSA_TOTAL' &&
      (normalized.includes('tu do') ||
        normalized.includes('free') ||
        normalized.includes('ty le') ||
        normalized.includes('ti le') ||
        normalized.includes('ratio'))
    ) {
      continue;
    }
    if (
      standardKey === 'PT_COAG' &&
      (hasRawPct ||
        normalized.includes('pct') ||
        normalized.includes('ty le') ||
        normalized.includes('ti le') ||
        normalized.includes('inr'))
    ) {
      continue;
    }
    if (
      standardKey === 'APTT' &&
      (normalized.includes('ty le') ||
        normalized.includes('ti le') ||
        normalized.includes('ratio') ||
        normalized.includes('benh aptt') ||
        normalized.includes('aptt chung'))
    ) {
      continue;
    }
    if (
      standardKey === 'RBC' &&
      (normalized.includes('nrbc') ||
        normalized.includes('hong cau nhan') ||
        normalized.includes('nucleated') ||
        normalized.includes('hong cau luoi') ||
        normalized.includes('retic') ||
        normalized.includes('mcv') ||
        normalized.includes('mch') ||
        normalized.includes('mchc') ||
        normalized.includes('rdw') ||
        normalized.includes('hct') ||
        normalized.includes('the tich') ||
        normalized.includes('do phan bo') ||
        normalized.includes('kich thuoc') ||
        normalized.includes('huyet sac to') ||
        normalized.includes('nieu') ||
        normalized.includes('nuoc tieu') ||
        normalized.includes('can lang'))
    ) {
      continue;
    }
    if (
      standardKey === 'HGB' &&
      (normalized.includes('trung binh') ||
        normalized.includes('mch') ||
        normalized.includes('mchc') ||
        normalized.includes('a1c') ||
        normalized.includes('hba1c') ||
        normalized.includes('glycated') ||
        normalized.includes('glycosylated') ||
        normalized.includes('corpuscular') ||
        normalized.includes('tb hc') ||
        normalized.includes('tb hong cau') ||
        normalized.includes('nieu') ||
        normalized.includes('nuoc tieu'))
    ) {
      continue;
    }
    if (
      standardKey === 'WBC' &&
      (hasRawPct ||
        normalized.includes('pt') ||
        normalized.includes('prothrombin') ||
        normalized.includes('inr') ||
        normalized.includes('nieu') ||
        normalized.includes('nuoc tieu') ||
        normalized.includes('can lang') ||
        normalized.includes('trung tinh') ||
        normalized.includes('lympho') ||
        normalized.includes('mono') ||
        normalized.includes('don nhan') ||
        normalized.includes('ai toan') ||
        normalized.includes('ua axit') ||
        normalized.includes('ai kiem') ||
        normalized.includes('ua kiem') ||
        normalized.includes('chua truong thanh') ||
        /\b(?:neu|neut|lym|lymph|eos|baso|ig)\b/.test(normalized))
    ) {
      continue;
    }
    if (
      standardKey === 'PLT' &&
      (normalized.includes('pdw') ||
        normalized.includes('mpv') ||
        normalized.includes('pct') ||
        normalized.includes('p lcr') ||
        normalized.includes('plcr') ||
        normalized.includes('gsd') ||
        normalized.includes('do phan bo') ||
        normalized.includes('kich thuoc') ||
        normalized.includes('the tich trung binh') ||
        normalized.includes('the tich khoi') ||
        normalized.includes('ty le tieu cau') ||
        normalized.includes('ti le tieu cau'))
    ) {
      continue;
    }
    if (
      standardKey === 'MCH' &&
      (normalized.includes('mchc') || normalized.includes('nong do') || normalized.includes('concentration'))
    ) {
      continue;
    }
    if (
      standardKey === 'GLUCOSE' &&
      (normalized.includes('eag') ||
        normalized.includes('uoc luong') ||
        normalized.includes('glucose mau trung binh') ||
        normalized.includes('glucose trung binh') ||
        normalized.includes('duong huyet trung binh') ||
        normalized.includes('duong mau trung binh') ||
        normalized.includes('estimated average') ||
        normalized.includes('sau an') ||
        normalized.includes('postprandial') ||
        normalized.includes('nuoc tieu') ||
        normalized.includes('nieu') ||
        normalized.includes('urine'))
    ) {
      continue;
    }
    if (
      (standardKey === 'CHOLESTEROL' ||
        standardKey === 'HDL_C' ||
        standardKey === 'LDL_C' ||
        standardKey === 'NON_HDL_C' ||
        standardKey === 'TRIGLYCERID') &&
      (normalized.includes('ty le') ||
        normalized.includes('ti le') ||
        normalized.includes('ratio') ||
        normalized.includes('cholesterol hdl') ||
        normalized.includes('ldl hdl') ||
        normalized.includes('tg hdl'))
    ) {
      continue;
    }
    if (standardKey === 'CHOLESTEROL' && (normalized.includes('hdl') || normalized.includes('ldl'))) {
      continue;
    }
    if (
      (standardKey === 'HBSAG' || standardKey === 'HBSAB' || standardKey === 'HCV_AB') &&
      normalized.includes('hiv')
    ) {
      continue;
    }
    if (
      (standardKey === 'NEU_#' ||
        standardKey === 'LYM_#' ||
        standardKey === 'MONO_#' ||
        standardKey === 'EOS_#' ||
        standardKey === 'BASO_#' ||
        standardKey === 'IG_#' ||
        standardKey === 'NRBC') &&
      (hasRawPct ||
        normalized.includes('pct') ||
        normalized.includes('ty le') ||
        normalized.includes('ti le'))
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

function toAsciiStandardKey(rawKey: string): string {
  const normalized = rawKey
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'D')
    .toUpperCase()
    .replace(/%/g, '_PCT')
    .replace(/[^A-Z0-9_#]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized || rawKey.trim().toUpperCase();
}

const COMPATIBLE_UNIT_GROUPS: Record<string, string[][]> = {
  GLUCOSE: [['mmol/l', 'mg/dl']],
  EAG: [['mmol/l', 'mg/dl']],
  GLUCOSE_POSTPRANDIAL: [['mmol/l', 'mg/dl']],
  HBA1C: [['%', 'mmol/mol']],
  ACID_URIC: [['mmol/l', 'umol/l', 'mg/dl']],
  CREATININ: [['umol/l', 'mg/dl']],
  UREA: [['mmol/l', 'mg/dl']],
  CHOLESTEROL: [['mmol/l', 'mg/dl']],
  HDL_C: [['mmol/l', 'mg/dl']],
  LDL_C: [['mmol/l', 'mg/dl']],
  NON_HDL_C: [['mmol/l', 'mg/dl']],
  TRIGLYCERID: [['mmol/l', 'mg/dl']],
  CALCIUM: [['mmol/l', 'mg/dl', 'meq/l']],
  CA_ION: [['mmol/l', 'mg/dl', 'meq/l']],
  BILIRUBIN_TOTAL: [['umol/l', 'mg/dl']],
  BILIRUBIN_DIRECT: [['umol/l', 'mg/dl']],
  BILIRUBIN_INDIRECT: [['umol/l', 'mg/dl']],
  IRON: [['umol/l', 'ug/dl', 'mg/dl']],
  HGB: [['g/dl', 'g/l']],
  ALBUMIN: [['g/dl', 'g/l']],
  PROTEIN_TOTAL: [['g/dl', 'g/l']],
  GLOBULIN: [['g/dl', 'g/l']],
  MCHC: [['g/dl', 'g/l']],
  FT4: [['pmol/l', 'ng/dl', 'ng/l', 'pg/ml']],
  FT3: [['pmol/l', 'pg/ml', 'ng/l', 'ng/dl']],
  TSH: [['uiu/ml', 'miu/l', 'mui/l', 'uui/ml']],
  VITAMIN_D: [['ng/ml', 'nmol/l', 'ug/l']],
  WBC: [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul', '10^3/mm3', 'cells/ul']],
  PLT: [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul', '10^3/mm3', 'cells/ul']],
  'NEU_#': [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul']],
  'LYM_#': [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul']],
  'MONO_#': [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul']],
  'EOS_#': [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul']],
  'BASO_#': [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul']],
  'IG_#': [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul']],
  NRBC: [['10^9/l', '10^3/ul', 'k/ul', 'g/l', '/ul']],
  RBC: [['t/l', '10^12/l', '10^6/ul', 'm/ul']],
  NA: [['mmol/l', 'meq/l']],
  K: [['mmol/l', 'meq/l']],
  CL: [['mmol/l', 'meq/l']],
  AST: [['u/l', 'iu/l', 'ui/l']],
  ALT: [['u/l', 'iu/l', 'ui/l']],
  GGT: [['u/l', 'iu/l', 'ui/l']],
  ALP: [['u/l', 'iu/l', 'ui/l']],
  HBSAB: [['miu/ml', 'iu/l', 'u/l']],
  ESR_1H: [['mm', 'mm/h', 'mm/1h', 'mm/gio', 'mm/1gio']],
  ESR_2H: [['mm', 'mm/2h', 'mm/gio', 'mm/2gio']],
  PSA_TOTAL: [['ng/ml', 'ug/l']],
  PSA_FREE: [['ng/ml', 'ug/l']],
  T4: [['nmol/l', 'ug/dl']],
  T3: [['nmol/l', 'ng/ml']],
  PT_PCT: [['%']],
  PROCALCITONIN: [['ng/ml', 'ug/l', 'pg/ml']],
  URINE_CREATININE: [['mmol/24h', 'mg/dl', 'mmol/l', 'g/24h']],
  URINE_URIC_ACID: [['mmol/24h', 'mg/24h']],
};

const GENERIC_UNIT_EQUIVALENCE_GROUPS: string[][] = [
  ['u/l', 'iu/l', 'ui/l'],
  ['ng/ml', 'ug/l'],
  ['pg/ml', 'ng/l'],
  ['mmol/l', 'meq/l'],
  ['g/l', 'g/dl'],
  ['mg/l', 'mg/dl'],
  ['umol/l', 'mg/dl'],
  ['mmol/l', 'mg/dl'],
  ['10^9/l', '10^3/ul', 'k/ul', 'g/l'],
  ['t/l', '10^12/l', '10^6/ul', 'm/ul'],
];

/**
 * Kiểm tra 2 đơn vị có phải cặp quy đổi hợp lệ của CÙNG một chỉ số xét nghiệm hay không.
 * Ngăn chặn lỗi gộp chéo đơn vị giữa các chỉ số khác nhau (VD: WBC 10^3/µL với NEU %, HGB g/dL với MCH pg, PLT 10^3/µL với PDW 10 GSD).
 */
export function areCompatibleMetricUnits(
  standardKey: string,
  unitA: string,
  unitB: string,
): boolean {
  const normA = normalizeMetricUnitToken(unitA);
  const normB = normalizeMetricUnitToken(unitB);
  if (!normA || !normB) return true;
  if (normA === normB) return true;

  const upperKey = standardKey.trim().toUpperCase();
  const groups = COMPATIBLE_UNIT_GROUPS[upperKey];
  if (groups) {
    return groups.some((group) => group.includes(normA) && group.includes(normB));
  }
  return GENERIC_UNIT_EQUIVALENCE_GROUPS.some(
    (group) => group.includes(normA) && group.includes(normB),
  );
}

function parseNumericLiteral(raw: number | string | undefined): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.trim().replace(/^[><]=?\s*/, '').replace(',', '.');
  if (!cleaned) return undefined;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function isFastingGlucoseReferenceRange(refRange?: string): boolean {
  if (!refRange || typeof refRange !== 'string') return false;
  const norm = refRange.replace(/,/g, '.');
  return /\b3\.9\s*[-–~]\s*5\.[56]\b/.test(norm) || /\b70\s*[-–~]\s*(?:99|100|110)\b/.test(norm);
}

function hasInconsistentGlucoseConversion(
  primaryValue: number | string | undefined,
  primaryUnit: string,
  secondaryValue: number | string | undefined,
  secondaryUnit: string,
): boolean {
  const pri = parseNumericLiteral(primaryValue);
  const sec = parseNumericLiteral(secondaryValue);
  if (pri === undefined || sec === undefined || pri <= 0 || sec <= 0) return false;
  const normPri = normalizeMetricUnitToken(primaryUnit);
  const normSec = normalizeMetricUnitToken(secondaryUnit);
  if (normPri === 'mmol/l' && (normSec === 'mg/dl' || !normSec)) {
    const expected = pri * 18.0182;
    return Math.abs(sec - expected) / expected > 0.15;
  }
  if (normPri === 'mg/dl' && (normSec === 'mmol/l' || !normSec)) {
    const expected = pri / 18.0182;
    return Math.abs(sec - expected) / expected > 0.15;
  }
  return false;
}

export function isAllowedSecondaryMetricUnit(
  standardKey: string,
  primaryUnit: string,
  secondaryUnit: string,
  primaryValue?: number | string,
  secondaryValue?: number | string,
): boolean {
  const normSec = normalizeMetricUnitToken(secondaryUnit);
  if (!normSec) return true;
  const normPri = normalizeMetricUnitToken(primaryUnit);
  if (normPri && !areCompatibleMetricUnits(standardKey, primaryUnit, secondaryUnit)) {
    return false;
  }
  const upperKey = standardKey.trim().toUpperCase();
  if (upperKey === 'GLUCOSE' || upperKey === 'EAG' || upperKey === 'GLUCOSE_POSTPRANDIAL') {
    if (/\beag\b/i.test(secondaryUnit) || (typeof secondaryValue === 'string' && /\beag\b/i.test(secondaryValue))) {
      return false;
    }
    if (hasInconsistentGlucoseConversion(primaryValue, primaryUnit, secondaryValue, secondaryUnit)) {
      return false;
    }
  }
  return true;
}

/**
 * Tách các bản ghi đã bị gộp chéo từ lần OCR trước mà còn nguyên cả 2 giá trị hợp lệ
 * (VD: PLT bị gán tên PDW + secondaryUnit="10 GSD"; HGB bị dính secondaryUnit="pg" của MCH;
 * RBC dính secondary="0 10^3/µL" của NRBC; Đường đói 4.86 dính tên/secondary của eAG 105 mg/dL).
 * Không bao giờ bịa thêm số liệu mới.
 */
export function extractSplitRecoveredMetrics<
  T extends {
    standardKey?: string;
    name: string;
    value: number | string;
    unit: string;
    secondaryValue?: number | string;
    secondaryUnit?: string;
    refRange?: string;
    category?: string;
    status?: string;
    interpretationNote?: string;
    needsAttention?: boolean;
  },
>(metric: T): T[] {
  const normName = normalizeMetricLabel(metric.name || '');
  const normPriUnit = normalizeMetricUnitToken(metric.unit || '');
  const normSecUnit = normalizeMetricUnitToken(metric.secondaryUnit || '');
  const priNum = parseNumericLiteral(metric.value);
  const secNum = parseNumericLiteral(metric.secondaryValue);

  // 1. PDW swallowed PLT: name mentions PDW while primary value/unit/refRange is PLT count (e.g. 271 10^3/uL, 150-419)
  if (
    (normName.includes('pdw') || normName.includes('do phan bo kich thuoc tieu cau') || normName.includes('do phan bo tieu cau')) &&
    isBloodCellCountUnit(normPriUnit) &&
    priNum !== undefined &&
    priNum > 40
  ) {
    const pltRecord: T = {
      ...metric,
      name: 'Tiểu Cầu (PLT)',
      standardKey: 'PLT',
      category: metric.category || 'Huyết học',
    };
    delete pltRecord.secondaryValue;
    delete pltRecord.secondaryUnit;

    const recovered: T[] = [pltRecord];
    if (metric.secondaryValue !== undefined && metric.secondaryValue !== '') {
      recovered.push({
        category: metric.category || 'Huyết học',
        name: /pdw/i.test(metric.name) ? metric.name : 'Độ Phân Bố Kích Thước Tiểu Cầu (PDW)',
        standardKey: 'PDW',
        value: metric.secondaryValue,
        unit: metric.secondaryUnit || '10 GSD',
      } as T);
    }
    return recovered;
  }

  // 2. HGB swallowed MCH (secondaryUnit = "pg")
  const tentativeKey = standardizeMetricKey(
    metric.standardKey || metric.name,
    metric.unit,
    metric.name,
    metric.category || '',
  );
  if (
    tentativeKey === 'HGB' &&
    (normPriUnit === 'g/dl' || normPriUnit === 'g/l') &&
    normSecUnit === 'pg' &&
    metric.secondaryValue !== undefined
  ) {
    const hgbRecord: T = {
      ...metric,
      standardKey: 'HGB',
    };
    delete hgbRecord.secondaryValue;
    delete hgbRecord.secondaryUnit;

    const mchRecord = {
      category: metric.category || 'Huyết học',
      name: 'Huyết Sắc Tố trung bình Hồng Cầu (MCH)',
      standardKey: 'MCH',
      value: metric.secondaryValue,
      unit: 'pg',
    } as T;
    return [hgbRecord, mchRecord];
  }

  // 3. RBC swallowed NRBC (secondaryUnit = 10^3/uL / 10^9/L and value = 0 + cord blood note)
  if (
    tentativeKey === 'RBC' &&
    isBloodCellCountUnit(normSecUnit) &&
    secNum === 0 &&
    (/m[áa]u\s*cu[ốo]ng\s*r[ốo]n|nrbc/i.test(metric.interpretationNote || '') || normSecUnit === '10^3/ul')
  ) {
    const rbcRecord: T = {
      ...metric,
      standardKey: 'RBC',
    };
    delete rbcRecord.secondaryValue;
    delete rbcRecord.secondaryUnit;
    if (/m[áa]u\s*cu[ốo]ng\s*r[ốo]n/i.test(rbcRecord.interpretationNote || '')) {
      delete rbcRecord.interpretationNote;
    }

    const nrbcRecord = {
      category: metric.category || 'Huyết học',
      name: 'Hồng Cầu Nhân (NRBC)',
      standardKey: 'NRBC',
      value: metric.secondaryValue as number | string,
      unit: metric.secondaryUnit || '10³/µL',
      ...(metric.interpretationNote && /m[áa]u\s*cu[ốo]ng\s*r[ốo]n/i.test(metric.interpretationNote)
        ? { interpretationNote: metric.interpretationNote }
        : {}),
    } as T;
    return [rbcRecord, nrbcRecord];
  }

  // 4. NRBC swallowed NRBC % (primary 10^3/uL + secondary %)
  if (
    tentativeKey === 'NRBC' &&
    isBloodCellCountUnit(normPriUnit) &&
    normSecUnit === '%' &&
    metric.secondaryValue !== undefined
  ) {
    const nrbcAbs: T = {
      ...metric,
      standardKey: 'NRBC',
    };
    delete nrbcAbs.secondaryValue;
    delete nrbcAbs.secondaryUnit;

    const nrbcPct = {
      category: metric.category || 'Huyết học',
      name: 'Hồng Cầu Nhân (NRBC) %',
      standardKey: 'NRBC_PCT',
      value: metric.secondaryValue,
      unit: '%',
    } as T;
    return [nrbcAbs, nrbcPct];
  }

  // 5. Fasting glucose (value + fasting refRange 3.9-5.5) collided with eAG name + eAG mg/dL secondary
  if (
    (normName.includes('eag') ||
      normName.includes('glucose mau trung binh') ||
      normName.includes('duong huyet trung binh')) &&
    isFastingGlucoseReferenceRange(metric.refRange) &&
    normPriUnit === 'mmol/l' &&
    metric.secondaryValue !== undefined &&
    hasInconsistentGlucoseConversion(metric.value, metric.unit, metric.secondaryValue, metric.secondaryUnit || 'mg/dL')
  ) {
    const glucoseRecord: T = {
      ...metric,
      name: 'Đường đói (Glucose lúc đói)',
      standardKey: 'GLUCOSE',
      ...(priNum !== undefined && priNum >= 3.9 && priNum <= 5.5
        ? { needsAttention: false, status: 'normal' }
        : {}),
    };
    delete glucoseRecord.secondaryValue;
    delete glucoseRecord.secondaryUnit;

    const eagRecord = {
      category: metric.category || 'Sinh hóa',
      name: 'Ước Lượng Glucose Máu Trung Bình (eAG)',
      standardKey: 'EAG',
      value: metric.secondaryValue,
      unit: metric.secondaryUnit || 'mg/dL',
    } as T;
    return [glucoseRecord, eagRecord];
  }

  // 6. Fasting glucose primary + leaked eAG secondaryValue (mismatched mg/dL + eAG interpretationNote)
  if (
    tentativeKey === 'GLUCOSE' &&
    metric.secondaryValue !== undefined &&
    hasInconsistentGlucoseConversion(metric.value, metric.unit, metric.secondaryValue, metric.secondaryUnit || '') &&
    (/\beag\b|ước\s*lượng\s*glucose\s*máu\s*trung\s*bình/i.test(metric.interpretationNote || '') ||
      normSecUnit === 'mg/dl')
  ) {
    const cleanGlucose = sanitizeMetricCrossColumnLeak({
      ...metric,
      standardKey: 'GLUCOSE',
      ...(normPriUnit === 'mmol/l' &&
      priNum !== undefined &&
      priNum >= 3.9 &&
      priNum <= 5.5 &&
      isFastingGlucoseReferenceRange(metric.refRange)
        ? { needsAttention: false, status: 'normal' }
        : {}),
    });
    if (
      cleanGlucose.interpretationNote &&
      /\beag\b|ước\s*lượng\s*glucose\s*máu\s*trung\s*bình/i.test(cleanGlucose.interpretationNote)
    ) {
      delete cleanGlucose.interpretationNote;
    }
    const eagRecord = {
      category: metric.category || 'Sinh hóa',
      name: 'Ước Lượng Glucose Máu Trung Bình (eAG)',
      standardKey: 'EAG',
      value: metric.secondaryValue,
      unit: metric.secondaryUnit || 'mg/dL',
    } as T;
    return [cleanGlucose, eagRecord];
  }

  // 7. WBC differential count swallowed percentage (# + secondary %)
  const diffCountMatch = tentativeKey.match(/^(NEU|LYM|MONO|EOS|BASO|IG)_#$/);
  if (
    diffCountMatch &&
    isBloodCellCountUnit(normPriUnit) &&
    normSecUnit === '%' &&
    metric.secondaryValue !== undefined
  ) {
    const base = diffCountMatch[1];
    const absRecord: T = { ...metric, standardKey: `${base}_#` };
    delete absRecord.secondaryValue;
    delete absRecord.secondaryUnit;

    const pctRecord = {
      category: metric.category || 'Huyết học',
      name: `${metric.name} %`,
      standardKey: `${base}_PCT`,
      value: metric.secondaryValue,
      unit: '%',
    } as T;
    return [absRecord, pctRecord];
  }

  // 8. Total Calcium swallowed Ionized Calcium (primary ~2.2-2.6 + secondary 1.1-1.3 with ion note)
  if (
    tentativeKey === 'CALCIUM' &&
    metric.secondaryValue !== undefined &&
    secNum !== undefined &&
    secNum >= 0.8 &&
    secNum <= 1.6 &&
    (/\bion\b|ca\+\+|canxi\+\+/i.test(metric.interpretationNote || '') ||
      /\bion\b/i.test(metric.secondaryUnit || '') ||
      normSecUnit === 'mmol/l')
  ) {
    const caTotal: T = { ...metric, standardKey: 'CALCIUM' };
    delete caTotal.secondaryValue;
    delete caTotal.secondaryUnit;
    const caIon = {
      category: metric.category || 'Sinh hóa',
      name: 'Canxi Ion hóa (Ca²⁺)',
      standardKey: 'CA_ION',
      value: metric.secondaryValue,
      unit: metric.secondaryUnit && metric.secondaryUnit !== 'ion' ? metric.secondaryUnit : metric.unit || 'mmol/L',
    } as T;
    return [caTotal, caIon];
  }

  // 9. Total Bilirubin swallowed Direct Bilirubin (primary ~10-25 + secondary ~2-6 with direct note)
  if (
    tentativeKey === 'BILIRUBIN_TOTAL' &&
    metric.secondaryValue !== undefined &&
    (/\btruc\s*tiep|direct|\btt\b/i.test(metric.interpretationNote || '') ||
      /\btruc\s*tiep|direct/i.test(metric.secondaryUnit || ''))
  ) {
    const bilTotal: T = { ...metric, standardKey: 'BILIRUBIN_TOTAL' };
    delete bilTotal.secondaryValue;
    delete bilTotal.secondaryUnit;
    const bilDirect = {
      category: metric.category || 'Sinh hóa',
      name: 'Bilirubin Trực Tiếp',
      standardKey: 'BILIRUBIN_DIRECT',
      value: metric.secondaryValue,
      unit: metric.secondaryUnit && !/direct|truc/i.test(metric.secondaryUnit) ? metric.secondaryUnit : metric.unit || 'µmol/L',
    } as T;
    return [bilTotal, bilDirect];
  }

  // 10. Albumin swallowed A/G ratio (primary ~35-50 g/L + secondary 1.0-2.2 with ratio/A/G note)
  if (
    tentativeKey === 'ALBUMIN' &&
    metric.secondaryValue !== undefined &&
    secNum !== undefined &&
    secNum >= 0.8 &&
    secNum <= 3.0 &&
    (/\ba\s*\/\s*g\b|ratio|ty\s*le/i.test(metric.interpretationNote || '') ||
      /\ba\s*\/\s*g\b|ratio/i.test(metric.secondaryUnit || '') ||
      !metric.secondaryUnit)
  ) {
    const albRecord: T = { ...metric, standardKey: 'ALBUMIN' };
    delete albRecord.secondaryValue;
    delete albRecord.secondaryUnit;
    const agRecord = {
      category: metric.category || 'Sinh hóa',
      name: 'Tỷ lệ A/G (Albumin/Globulin)',
      standardKey: 'A_G_RATIO',
      value: metric.secondaryValue,
      unit: '',
    } as T;
    return [albRecord, agRecord];
  }

  return [sanitizeMetricCrossColumnLeak(metric)];
}

/**
 * Làm sạch lỗi OCR dính cột từ chỉ số bên cạnh (VD: PLT dính "12.1 10 GSD" của PDW,
 * Glucose dính "eAG", RBC dính "0%" của NRBC, WBC dính "%" của NEU%, HGB dính "pg" của MCH).
 * Giữ nguyên giá trị chính gốc.
 */
export function sanitizeMetricCrossColumnLeak<
  T extends {
    standardKey?: string;
    name: string;
    value: number | string;
    unit: string;
    secondaryValue?: number | string;
    secondaryUnit?: string;
    refRange?: string;
    category?: string;
    interpretationNote?: string;
  },
>(metric: T): T {
  const normName = normalizeMetricLabel(metric.name || '');
  // Guard: if a hybrid record holds fasting glucose values (3.9-5.5) under an eAG title,
  // keep standardKey as GLUCOSE unless already split via extractSplitRecoveredMetrics.
  const isFastingUnderEagTitle =
    (normName.includes('eag') ||
      normName.includes('glucose mau trung binh') ||
      normName.includes('duong huyet trung binh')) &&
    isFastingGlucoseReferenceRange(metric.refRange) &&
    hasInconsistentGlucoseConversion(metric.value, metric.unit, metric.secondaryValue, metric.secondaryUnit || '');

  const resolvedKey = isFastingUnderEagTitle
    ? 'GLUCOSE'
    : standardizeMetricKey(
        metric.standardKey || metric.name,
        metric.unit,
        metric.name,
        metric.category || '',
      );
  const secUnit = (metric.secondaryUnit || '').trim();
  const secUnitLower = secUnit.toLowerCase();
  const secValStr = metric.secondaryValue !== undefined ? String(metric.secondaryValue).trim() : '';

  let stripSecondary = false;
  if (metric.secondaryValue !== undefined && secUnit) {
    if (/\bgsd\b/i.test(secUnitLower) || /\bgsd\b/i.test(secValStr)) {
      stripSecondary = true;
    } else if (
      !isAllowedSecondaryMetricUnit(
        resolvedKey,
        metric.unit || '',
        secUnit,
        metric.value,
        metric.secondaryValue,
      )
    ) {
      stripSecondary = true;
    }
  } else if (
    metric.secondaryValue !== undefined &&
    (resolvedKey === 'GLUCOSE' || resolvedKey === 'EAG') &&
    hasInconsistentGlucoseConversion(metric.value, metric.unit, metric.secondaryValue, secUnit)
  ) {
    stripSecondary = true;
  }

  const shouldFixBloodCategoryFromUrine = Boolean(
    metric.category &&
      normalizeMetricLabel(metric.category).includes('nuoc tieu') &&
      !resolvedKey.startsWith('URINE_') &&
      (isHematologyAbsoluteOrMorphUnit(normalizeMetricUnitToken(metric.unit || '')) ||
        /^(?:EOS|NEU|LYM|MONO|BASO|IG)_(?:#|PCT)$|^NRBC/.test(resolvedKey)),
  );

  const hasExistingStandardKey = Boolean(metric.standardKey && metric.standardKey.trim());
  const shouldNormalizeExistingKey = Boolean(
    resolvedKey &&
      ((hasExistingStandardKey && metric.standardKey !== resolvedKey) ||
        (isFastingUnderEagTitle && metric.standardKey !== 'GLUCOSE') ||
        shouldFixBloodCategoryFromUrine),
  );
  if (!stripSecondary && !shouldNormalizeExistingKey && !shouldFixBloodCategoryFromUrine) {
    return metric;
  }

  const next: T = { ...metric };
  if (shouldNormalizeExistingKey) {
    next.standardKey = resolvedKey;
  }
  if (shouldFixBloodCategoryFromUrine) {
    next.category = 'Huyết học';
  }
  if (stripSecondary) {
    delete next.secondaryValue;
    delete next.secondaryUnit;
  }
  return next;
}

/**
 * Chuẩn hóa Key chỉ số xét nghiệm (StandardKey Normalization)
 * Giải quyết các biến thể hậu tố số đếm (NEU_1, LYM_2...) và phân định Máu vs Nước tiểu.
 */
export function standardizeMetricKey(
  rawKey: string,
  unit: string,
  metricName: string = '',
  category: string = '',
): string {
  let key = rawKey.trim().toUpperCase();
  const lowerUnit = (unit || '').trim().toLowerCase();
  const normUnit = normalizeMetricUnitToken(unit || '');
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

  const isExplicitBloodSubtypeOrUnit =
    isHematologyAbsoluteOrMorphUnit(normUnit) ||
    DIFFERENTIAL_WBC_PATTERNS.some(
      ({ baseKey, re }) =>
        baseKey !== 'IG' && (re.test(normalizedName) || (normalizedName.includes('bach cau') && re.test(normalizedName))),
    ) ||
    normalizedName.includes('chua truong thanh') ||
    normalizedName.includes('nrbc') ||
    normalizedName.includes('hong cau nhan') ||
    normalizedName.includes('eag') ||
    normalizedName.includes('hba1c') ||
    normalizedName.includes('pdw') ||
    normalizedName.includes('mpv') ||
    normalizedName.includes('mch') ||
    normalizedName.includes('mcv') ||
    normalizedName.includes('rdw');

  const isExplicitUrineMarker =
    key.startsWith('URINE_') ||
    normalizedName.includes('nuoc tieu') ||
    normalizedName.includes('urine') ||
    normalizedName.includes('can lang') ||
    /\bnieu\b/.test(normalizedName) ||
    lowerUnit.includes('/hpf') ||
    lowerUnit.includes('ery/ul') ||
    lowerUnit.includes('leu/ul');

  const isUrineContext =
    !isExplicitBloodSubtypeOrUnit &&
    (isExplicitUrineMarker ||
      normalizedCategory.includes('nuoc tieu') ||
      normalizedCategory.includes('urine') ||
      normalizedCategory.includes('urinalysis') ||
      normalizedCategory.includes('can lang'));

  // 2. Phân định Máu vs Nước tiểu (kiểm tra trước để tránh map nhầm sang chỉ số máu)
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
      return `URINE_${toAsciiStandardKey(key)}`;
    }
    return toAsciiStandardKey(key);
  }

  // Trường hợp dòng nước tiểu bị thiếu category nhưng unit rỗng & tên đặc trưng (VD: "Đường", "Máu", "Sắc tố mật")
  if (!lowerUnit && (normalizedName === 'duong' || normalizedName === 'sac to mat' || normalizedName === 'dam' || normalizedName === 'mau')) {
    if (normalizedName === 'duong') return 'URINE_GLU';
    if (normalizedName === 'sac to mat') return 'URINE_BIL';
    if (normalizedName === 'dam') return 'URINE_PRO';
    if (normalizedName === 'mau') return 'URINE_BLOOD';
  }

  // Kiểm tra tên/key cho các chỉ số đặc hiệu dễ bị map nhầm trước alias chung
  if (normalizedName.includes('nrbc') || normalizedName.includes('hong cau nhan') || normalizedName.includes('nucleated') || compactKey === 'NRBC' || compactKey === 'NRBC PCT') {
    if (
      compactKey === 'NRBC PCT' ||
      /%|pct|t[ỷỉ]\s*l[ệe]/i.test(metricName) ||
      (!metricName && /%|_?pct$/i.test(rawKey))
    ) {
      return 'NRBC_PCT';
    }
    return 'NRBC';
  }
  if (
    normalizedName.includes('eag') ||
    normalizedName.includes('uoc luong glucose') ||
    normalizedName.includes('glucose mau trung binh') ||
    normalizedName.includes('glucose trung binh') ||
    normalizedName.includes('duong huyet trung binh') ||
    normalizedName.includes('duong mau trung binh') ||
    compactKey === 'EAG'
  ) {
    return 'EAG';
  }
  if (
    (normalizedName.includes('glucose') || normalizedName.includes('duong')) &&
    (normalizedName.includes('sau an') || normalizedName.includes('2h') || normalizedName.includes('postprandial'))
  ) {
    return 'GLUCOSE_POSTPRANDIAL';
  }
  if (normalizedName.includes('hiv') || compactKey.startsWith('HIV')) {
    return 'HIV_AG_AB';
  }
  if (
    compactKey === 'PT' ||
    normalizedName.includes('prothrombin') ||
    /\bpt\s*\(/.test(lowerName)
  ) {
    if (
      lowerUnit.includes('%') ||
      normalizedName.includes('ty le') ||
      normalizedName.includes('ti le') ||
      normalizedName.includes('hoat do') ||
      compactKey === 'PT PCT'
    ) {
      return 'PT_PCT';
    }
    return 'PT_COAG';
  }
  if (
    compactKey === 'APTT' ||
    compactKey.startsWith('APTT ') ||
    normalizedName.includes('aptt') ||
    normalizedName.includes('thromboplastin')
  ) {
    if (
      normalizedName.includes('ty le') ||
      normalizedName.includes('ti le') ||
      normalizedName.includes('ratio') ||
      normalizedName.includes('benh aptt') ||
      normalizedName.includes('aptt chung') ||
      compactKey.includes('RATIO') ||
      compactKey.includes('TY LE APTT')
    ) {
      return 'APTT_RATIO';
    }
    return 'APTT';
  }
  if (
    normalizedName.includes('pdw') ||
    normalizedName.includes('do phan bo tieu cau') ||
    normalizedName.includes('do phan bo kich thuoc tieu cau') ||
    normUnit === '10gsd' ||
    normUnit === 'gsd' ||
    compactKey === 'PDW'
  ) {
    return 'PDW';
  }
  if (
    normalizedName.includes('procalcitonin') ||
    (compactKey === 'PCT' && (normUnit === 'ng/ml' || normUnit === 'ug/l' || normUnit === 'pg/ml'))
  ) {
    return 'PROCALCITONIN';
  }
  if (
    normalizedName.includes('mchc') ||
    normalizedName.includes('nong do hst trung binh') ||
    normalizedName.includes('nong do huyet sac to trung binh') ||
    compactKey === 'MCHC'
  ) {
    return 'MCHC';
  }
  if (
    normalizedName.includes('mch') ||
    normalizedName.includes('huyet sac to trung binh') ||
    normalizedName.includes('luong hst trung binh') ||
    normUnit === 'pg' ||
    compactKey === 'MCH'
  ) {
    return 'MCH';
  }
  if (
    compactKey === 'A G RATIO' ||
    compactKey === 'A G' ||
    ((normalizedName.includes('ty le') || normalizedName.includes('ti le') || normalizedName.includes('ratio')) &&
      normalizedName.includes('albumin') &&
      normalizedName.includes('globulin')) ||
    /\ba\s*\/\s*g\b/i.test(metricName)
  ) {
    return 'A_G_RATIO';
  }
  if (
    compactKey === 'CHOL HDL RATIO' ||
    ((normalizedName.includes('ty le') || normalizedName.includes('ti le') || normalizedName.includes('ratio')) &&
      normalizedName.includes('cholesterol') &&
      normalizedName.includes('hdl'))
  ) {
    return 'CHOL_HDL_RATIO';
  }
  if (
    compactKey === 'LDL HDL RATIO' ||
    ((normalizedName.includes('ty le') || normalizedName.includes('ti le') || normalizedName.includes('ratio')) &&
      normalizedName.includes('ldl') &&
      normalizedName.includes('hdl'))
  ) {
    return 'LDL_HDL_RATIO';
  }
  if (
    compactKey === 'TG HDL RATIO' ||
    ((normalizedName.includes('ty le') || normalizedName.includes('ti le') || normalizedName.includes('ratio')) &&
      (normalizedName.includes('tg') || normalizedName.includes('triglycerid')) &&
      normalizedName.includes('hdl'))
  ) {
    return 'TG_HDL_RATIO';
  }
  if (normalizedName.includes('psa') || compactKey.startsWith('PSA')) {
    if (
      normalizedName.includes('free') ||
      normalizedName.includes('tu do') ||
      compactKey === 'PSA FREE' ||
      compactKey === 'PSA FREE RATIO'
    ) {
      if (
        normalizedName.includes('ty le') ||
        normalizedName.includes('ti le') ||
        normalizedName.includes('ratio') ||
        lowerUnit.includes('%') ||
        compactKey === 'PSA FREE RATIO'
      ) {
        return 'PSA_FREE_RATIO';
      }
      return 'PSA_FREE';
    }
    return 'PSA_TOTAL';
  }
  if (
    normalizedName.includes('ca++') ||
    normalizedName.includes('canxi++') ||
    normalizedName.includes('canxi 2+') ||
    normalizedName.includes('ca 2+') ||
    (normalizedName.includes('canxi') && (normalizedName.includes('ion') || normalizedName.includes('ca2'))) ||
    compactKey === 'CA ION' ||
    compactKey === 'CA2'
  ) {
    return 'CA_ION';
  }
  if (
    normalizedName.includes('bilirubin') ||
    compactKey.startsWith('BILIRUBIN') ||
    compactKey === 'TBIL' ||
    compactKey === 'T BIL' ||
    compactKey === 'DBIL' ||
    compactKey === 'D BIL' ||
    compactKey === 'IBIL' ||
    compactKey === 'I BIL' ||
    compactKey === 'BIL'
  ) {
    if (
      normalizedName.includes('truc tiep') ||
      normalizedName.includes('direct') ||
      /\b(?:t\s*t|tt)\b/.test(normalizedName) ||
      normalizedName.includes('lien hop') ||
      compactKey === 'BILIRUBIN DIRECT' ||
      compactKey === 'DBIL' ||
      compactKey === 'D BIL'
    ) {
      return 'BILIRUBIN_DIRECT';
    }
    if (
      normalizedName.includes('gian tiep') ||
      normalizedName.includes('indirect') ||
      /\b(?:g\s*t|gt)\b/.test(normalizedName) ||
      normalizedName.includes('tu do') ||
      compactKey === 'BILIRUBIN INDIRECT' ||
      compactKey === 'IBIL' ||
      compactKey === 'I BIL'
    ) {
      return 'BILIRUBIN_INDIRECT';
    }
    return 'BILIRUBIN_TOTAL';
  }

  // Kiểm tra 6 dòng công thức bạch cầu (% vs #) trước khi rơi về alias tổng quát của WBC
  const diffSubtypeKey = resolveDifferentialSubtypeKey(rawKey, unit, metricName);
  if (diffSubtypeKey) {
    return diffSubtypeKey;
  }

  const canonicalNameKey = findCanonicalMetricKey(metricName, unit);
  const canonicalRawKey = findCanonicalMetricKey(rawKey, unit);
  const canonicalKey = canonicalNameKey || canonicalRawKey;
  if (canonicalKey) return canonicalKey;

  // 1. Xử lý lỗi hậu tố số đếm từ LLM (VD: NEU_1, LYM_2, MONO_#)
  if (/^(NEU|LYM|MONO|EOS|BASO|IG)(_|\s)*\d+$/.test(key)) {
    key = key.replace(/(_|\s)*\d+$/, '_#');
  } else if (/^(NEU|LYM|MONO|EOS|BASO|IG)$/.test(key)) {
    if (!lowerUnit.includes('%') && (lowerUnit.includes('g/l') || lowerUnit.includes('10^9') || !lowerUnit)) {
      key = `${key}_#`;
    } else if (lowerUnit.includes('%')) {
      key = `${key}_PCT`;
    }
  }

  return toAsciiStandardKey(key);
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

function normalizeTextForVitalGuard(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[–—~−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const ADVICE_SECTION_HEADING_PATTERN =
  /^(?:loi dan(?:\s+cua\s+bac\s+si)?|loi khuyen|dan do|khuyen nghi|khuyen cao|che do an(?:\s+uong)?|che do sinh hoat|huong dan(?:\s+(?:cham soc|dieu tri|tai nha))?)\b(?:\s*[:\-])?/i;

const CLINICAL_SECTION_HEADING_PATTERN =
  /^(?:kham lam sang|kham the luc|kham toan than|sinh hieu|dau hieu sinh ton|chi so sinh ton|chi so co the|the luc|ket qua xet nghiem|xet nghiem|ket qua kham|chan doan|chan doan hinh anh|ket luan|benh su|tien su|tom tat benh an)\b(?:\s*[:\-])?/i;

const ADVICE_OR_GOAL_CLAUSE_PATTERN =
  /(?:^|\b)(?:loi dan|loi khuyen|dan do|khuyen nghi|khuyen cao|muc tieu|che do an|che do sinh hoat|huong dan tai nha|tu van|duy tri|kiem soat|nen giu|can giu|can dat|nen dat|han che|tranh an|giam an|tap the duc|theo doi huyet ap tai nha|do huyet ap hang ngay|target|goal|maintain|recommendation|advice)(?:\b|$)/i;

const BP_RANGE_PATTERN =
  /\d{2,3}\s*[/\\]\s*\d{2,3}\s*(?:-|den|toi|to)\s*\d{2,3}\s*[/\\]\s*\d{2,3}/i;

const BP_COMPARATOR_PATTERN =
  /(?:[<>≤≥]|duoi|khong qua|khong vuot qua|toi da|toi thieu|it nhat)\s*\d{2,3}\s*[/\\]\s*\d{2,3}/i;

export function isAdviceOrGoalText(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  const norm = normalizeTextForVitalGuard(text);
  if (!norm) return false;
  return (
    ADVICE_SECTION_HEADING_PATTERN.test(norm) ||
    ADVICE_OR_GOAL_CLAUSE_PATTERN.test(norm) ||
    BP_RANGE_PATTERN.test(norm) ||
    BP_COMPARATOR_PATTERN.test(norm)
  );
}

export function isBloodPressureRangeOrGoalString(raw?: string | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const norm = normalizeTextForVitalGuard(raw);
  if (!norm) return false;
  const pairMatches = norm.match(/\d{2,3}\s*[/\\]\s*\d{2,3}/g) || [];
  if (pairMatches.length > 1) return true;
  if (/[<>≤≥]/.test(norm)) return true;
  if (/\d{2,3}\s*[/\\]\s*\d{2,3}\s*(?:-|den|toi|to)\s*\d/.test(norm)) return true;
  return isAdviceOrGoalText(norm);
}

export function parseValidBloodPressureReading(
  raw?: string | null,
): { systolic: number; diastolic: number; canonical: string } | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const norm = normalizeTextForVitalGuard(raw);
  if (!norm) return undefined;
  if (isBloodPressureRangeOrGoalString(norm)) return undefined;

  const match = norm.match(
    /^(?:(?:huyet ap|blood pressure|bp)\s*[:=]?\s*)?(\d{2,3})\s*([/\\-])\s*(\d{2,3})(?:\s*(?:mm\s*hg|mmhg))?(?:\s*\([^)]*\))?\.?$/,
  );
  if (!match) return undefined;

  const systolic = Number(match[1]);
  const diastolic = Number(match[3]);
  if (
    !Number.isFinite(systolic) ||
    !Number.isFinite(diastolic) ||
    systolic <= diastolic ||
    systolic < 50 ||
    systolic > 300 ||
    diastolic < 20 ||
    diastolic > 200
  ) {
    return undefined;
  }

  return {
    systolic,
    diastolic,
    canonical: `${systolic}/${diastolic}`,
  };
}

const PAGE_BREAK_SENTINEL = '__VITAL_GUARD_PAGE_BREAK__';

function splitTextIntoVitalGuardClauses(text: string): string[] {
  const pages = text.split('\f');
  const clauses: string[] = [];
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
    if (pageIndex > 0) {
      clauses.push(PAGE_BREAK_SENTINEL);
    }
    const withInlineBreaks = pages[pageIndex]
      .replace(/\r/g, '\n')
      .replace(
        /\s+(?=(?:lời\s*dặn|loi\s*dan|lời\s*khuyên|loi\s*khuyen|dặn\s*dò|dan\s*do|khuyến\s*nghị|khuyen\s*nghi|chế\s*độ\s*ăn|che\s*do\s*an|hướng\s*dẫn|huong\s*dan)\s*[:\-])/gi,
        '\n',
      );
    const rawLines = withInlineBreaks.split('\n');
    for (const line of rawLines) {
      const parts = line.split(/\s*(?:;|(?<!\d)\.(?!\d))\s*/);
      for (const part of parts) {
        const trimmed = part.trim();
        if (trimmed) clauses.push(trimmed);
      }
    }
  }
  return clauses;
}

export function stripAdviceAndGoalTextForVitals(text: string): string {
  if (!text || typeof text !== 'string') return '';
  const clauses = splitTextIntoVitalGuardClauses(text);
  const kept: string[] = [];
  let inAdviceSection = false;

  for (const clause of clauses) {
    if (clause === PAGE_BREAK_SENTINEL) {
      inAdviceSection = false;
      continue;
    }
    const norm = normalizeTextForVitalGuard(clause);
    if (!norm) continue;

    if (CLINICAL_SECTION_HEADING_PATTERN.test(norm)) {
      inAdviceSection = false;
    } else if (ADVICE_SECTION_HEADING_PATTERN.test(norm)) {
      inAdviceSection = true;
      continue;
    }

    if (inAdviceSection) {
      continue;
    }
    if (isAdviceOrGoalText(clause)) {
      continue;
    }
    kept.push(clause);
  }

  return kept.join('\n');
}

export function extractBloodPressureFromLabeledText(text: string): string | undefined {
  const safeText = stripAdviceAndGoalTextForVitals(text);
  if (!safeText) return undefined;
  const normalizedLines = safeText.split('\n');
  const labelPattern =
    /(?:^|[^a-z])(?:huyet\s*ap|blood\s*pressure|bp)\s*[:=]?\s*([^;\n]+)/i;

  for (const line of normalizedLines) {
    const normLine = normalizeTextForVitalGuard(line);
    const labelMatch = normLine.match(labelPattern);
    if (!labelMatch) continue;
    const candidateChunk = labelMatch[1].trim();
    const trimmedChunk =
      candidateChunk.match(/^(\d{2,3}\s*[/\\-]\s*\d{2,3}(?:\s*(?:-|den|toi|to)\s*\d{2,3}\s*[/\\-]\s*\d{2,3})?(?:\s*(?:mm\s*hg|mmhg))?)/i)?.[1] ||
      candidateChunk;
    const parsed = parseValidBloodPressureReading(trimmedChunk);
    if (parsed) {
      return parsed.canonical;
    }
  }

  return undefined;
}

export function extractAdviceTargetBloodPressures(text: string): {
  allTargets: Set<string>;
  rangeTargets: Set<string>;
} {
  const allTargets = new Set<string>();
  const rangeTargets = new Set<string>();
  if (!text || typeof text !== 'string') {
    return { allTargets, rangeTargets };
  }

  const clauses = splitTextIntoVitalGuardClauses(text);
  let inAdviceSection = false;

  for (const clause of clauses) {
    if (clause === PAGE_BREAK_SENTINEL) {
      inAdviceSection = false;
      continue;
    }
    const norm = normalizeTextForVitalGuard(clause);
    if (!norm) continue;

    if (CLINICAL_SECTION_HEADING_PATTERN.test(norm)) {
      inAdviceSection = false;
    } else if (ADVICE_SECTION_HEADING_PATTERN.test(norm)) {
      inAdviceSection = true;
    }

    const rangeRegex =
      /(\d{2,3})\s*[/\\]\s*(\d{2,3})\s*(?:-|den|toi|to)\s*(\d{2,3})\s*[/\\]\s*(\d{2,3})/gi;
    let rangeMatch: RegExpExecArray | null;
    while ((rangeMatch = rangeRegex.exec(norm)) !== null) {
      const pairs: Array<[number, number]> = [
        [Number(rangeMatch[1]), Number(rangeMatch[2])],
        [Number(rangeMatch[3]), Number(rangeMatch[4])],
      ];
      for (const [sys, dia] of pairs) {
        if (sys > dia && sys >= 50 && sys <= 300 && dia >= 20 && dia <= 200) {
          const canonical = `${sys}/${dia}`;
          rangeTargets.add(canonical);
          allTargets.add(canonical);
        }
      }
    }

    if (inAdviceSection || isAdviceOrGoalText(norm)) {
      const bpPairRegex = /(\d{2,3})\s*[/\\]\s*(\d{2,3})/g;
      let pairMatch: RegExpExecArray | null;
      while ((pairMatch = bpPairRegex.exec(norm)) !== null) {
        const sys = Number(pairMatch[1]);
        const dia = Number(pairMatch[2]);
        if (sys > dia && sys >= 50 && sys <= 300 && dia >= 20 && dia <= 200) {
          allTargets.add(`${sys}/${dia}`);
        }
      }
    }
  }

  return { allTargets, rangeTargets };
}

export interface AdviceBloodPressureCheckContext {
  advice?: string;
  recommendations?: string[];
  notes?: string;
  extraSourceText?: string;
  type?: string;
  sourceMeasuredBp?: string;
  hasSourcePages?: boolean;
  hasOtherPhysicalExamVitals?: boolean;
  isReviewed?: boolean;
}

export function isAdviceLeakedBloodPressure(
  bpRaw: string | undefined | null,
  context: AdviceBloodPressureCheckContext,
): boolean {
  if (!bpRaw || typeof bpRaw !== 'string' || !bpRaw.trim()) return false;
  if (isBloodPressureRangeOrGoalString(bpRaw)) return true;

  const parsed = parseValidBloodPressureReading(bpRaw);
  if (!parsed) return false;
  if (context.isReviewed) return false;

  const combinedAdviceText = [
    context.advice,
    ...(Array.isArray(context.recommendations) ? context.recommendations : []),
    context.notes,
    context.extraSourceText,
  ]
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .join('\n');

  if (!combinedAdviceText.trim()) return false;

  const { allTargets, rangeTargets } = extractAdviceTargetBloodPressures(combinedAdviceText);
  if (!allTargets.has(parsed.canonical)) return false;

  if (context.hasSourcePages) {
    if (context.sourceMeasuredBp) {
      return false;
    }
    return true;
  }

  if (rangeTargets.has(parsed.canonical)) {
    return context.type === 'prescription' || !context.hasOtherPhysicalExamVitals;
  }

  return false;
}

