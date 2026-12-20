import { describe, it, expect } from 'vitest';
import type { HealthEvent } from '../types';
import {
  cleanDoctorNameDisplay,
  cleanLabTimestampsDisplay,
  distillDiagnosesForDisplay,
  distillExtractedDataForDisplay,
  distillHealthEventForDisplay,
  distillImagingResultsForDisplay,
  distillMedicationsForDisplay,
  distillMetricsForDisplay,
} from './timelineDisplayFilter';

describe('timelineDisplayFilter', () => {
  it('does not mutate the raw HealthEvent JSON object while distilling for Hồ sơ display', () => {
    const rawEvent: HealthEvent = {
      id: 'ev_raw_1',
      sourceFileId: 'file_1',
      sourceFileName: 'kham_suc_khoe.pdf',
      type: 'comprehensive_exam',
      title: 'Hồ sơ sức khỏe định kỳ',
      date: '2026-06-14',
      facility: 'Công ty TNHH Lab Group International Vietnam\n- Medical Diag Center',
      doctorName: 'Phòng khám Bệnh viện Đại học Y Dược 1; BS. ThS.BS. Võ Viết Trung; BS. Võ Viết Trung; BS. Nguyễn Thị Hiếu Hoa',
      patientInfo: {
        fileId: '26020551115',
      },
      labMetadata: {
        samplingTime: '14/06/2026 08:09 AM NHẬN MẪU: 14/06/2026 10:20 AM CÓ KẾT QUẢ: 14/06/2026 10:55 AM',
        analyzerDevices: ['XN 1000', 'Cobas 8000'],
      },
      diagnoses: [
        'Z00.0 - Khám sức khỏe tổng quát',
        'R74.0 - Tăng nồng độ enzyme tranzaminase và lactic acid dehydrogenase',
        'Tăng men gan',
        'Nang giáp keo hai thùy (TI-RADS 1)',
        'Nang giáp keo hai thùy TIRADS 1',
        'Tăng men gan - Nang giáp keo hai thùy',
        'Tim không to',
        'Không tổn thương trong biểu mô hay ung thư',
        'Phải: Đã phẫu thuật',
        'U mô vú: Không đồng nhất',
      ],
      medications: [
        {
          name: 'Dapagliflozin (DAPAPRIM 5MG)',
          dosage: '5mg',
          frequency: 'Mỗi ngày 1 lần, mỗi lần 1 viên',
          timing: 'Uống sáng',
          duration: '30 ngày',
          instructions: 'Uống mỗi ngày 1 lần, mỗi lần 1 viên vào buổi sáng trong 30 ngày',
        },
        {
          name: 'Dapagliflozin',
          dosage: '5mg',
          quantity: '30 Viên',
        },
      ],
      metrics: [
        { name: 'Định lượng Glucose [Huyết Thanh] *', value: 6.1, unit: 'mmol/L', refRange: '3.9 - 6.4' },
        { name: 'Đo hoạt độ GGT (Gama Glutamyl Transferase) *', value: 78, unit: 'U/L', refRange: '< 60' },
        { name: 'TẾ BÀO THƯỢNG BÌ', value: 'Ít', unit: '' },
        { name: 'TẾ BÀO THƯỢNG BÌ (Nhuộm dịch huyết trắng)', value: 'Ít', unit: '' },
        { name: 'Máu lắng 2h (VS 2h)', value: 20, unit: 'mm', refRange: '< 25' },
        { name: 'ESR 2h', value: 20, unit: 'mm' },
      ],
      imagingResults: [
        { modality: 'Điện tim (ECG)', findings: 'Nhịp xoang đều 75 lần/phút', conclusion: 'Điện tim bình thường' },
        { modality: 'Điện tâm đồ (ECG)', findings: 'Nhịp xoang đều 75 l/p', conclusion: 'Bình thường' },
        { modality: 'Điện tim', findings: '', conclusion: 'Điện tim bình thường' },
        { modality: 'X-quang', findings: 'Phổi sáng, tim không to, cột sống thẳng', conclusion: 'Bình thường' },
        { modality: 'Chụp X-quang ngực thẳng', findings: 'Hai trường phổi sáng, tim không to', conclusion: 'Tim phổi bình thường' },
        { modality: 'X-quang cột sống thắt lưng thẳng-nghiêng', findings: 'Cột sống thẳng', conclusion: 'Bình thường' },
      ],
      extractedData: {
        ma_vach_don_thuoc: '26020551115',
        ma_hs: 'HS001',
        bowelPreparationScore: '9/9',
        grossDescription: 'Mẫu sinh thiết nhỏ màu trắng đục',
        ghi_chu: 'https://portal.clinic.vn/qr',
      },
      advice: [
        'Kết quả xét nghiệm là công cụ để giúp chẩn đoán và cần tương quan với lâm sàng bởi bác sĩ chỉ định.',
        'Xét nghiệm là công cụ để giúp chẩn đoán và cần tương quan với lâm sàng bởi bác sĩ chỉ định.',
        'Cần thận trọng khi diễn giải và theo dõi tương quan lâm sàng.',
        'Đạt chuẩn ISO 15189:2022.',
        'Hạn chế tinh bột, đường ngọt và thức ăn nhiều dầu mỡ.',
        'Hẹn tái khám định kỳ sáng 14/09/2026 tại PK Nội Tiết (Tầng 2).',
      ].join('\n'),
      recommendations: [
        'Thời gian trả kết quả có thể bị ảnh hưởng bởi các yếu tố không lường trước được.',
        'Hạn chế ăn tinh bột, đường ngọt và đồ nhiều dầu mỡ.',
        'Kiểm tra lại sau 06 tuần đối với phụ khoa.',
      ],
      notes: 'P.\nKSK Nội Tổng Quát, Thang điểm đau: --. Đã giao thuốc. Quét mã QR để tra cứu kết quả.',
      nextFollowUp: '2026-09-14',
      recordedAt: '2026-06-14T11:00:00Z',
    };

    const rawSnapshot = JSON.stringify(rawEvent);
    const distilled = distillHealthEventForDisplay(rawEvent);

    // Nguyên tắc tối quan trọng: JSON gốc không bị sửa đổi hay mất dữ liệu
    expect(JSON.stringify(rawEvent)).toBe(rawSnapshot);
    expect(rawEvent.patientInfo?.fileId).toBe('26020551115');
    expect(rawEvent.labMetadata?.analyzerDevices).toEqual(['XN 1000', 'Cobas 8000']);
    expect(rawEvent.extractedData?.ma_vach_don_thuoc).toBe('26020551115');

    // Cơ sở y tế & Bác sĩ sạch sẽ
    expect(distilled.facility).toBe('Công ty TNHH Lab Group International Vietnam - Medical Diag Center');
    expect(distilled.doctorName).toBe('ThS.BS. Võ Viết Trung; BS. Nguyễn Thị Hiếu Hoa');

    // Thời gian tách gọn, ẩn Mã HS & Thiết bị
    expect(distilled.samplingTime).toBe('08:09');
    expect(distilled.reportTime).toBe('10:55');

    // Chẩn đoán loại bỏ Z00.0, mô tả bình thường, mảnh vỡ siêu âm, trùng lặp TI-RADS/men gan & chẩn đoán ghép
    expect(distilled.diagnoses).toHaveLength(2);
    expect(distilled.diagnoses.some((d) => d.includes('R74.0'))).toBe(true);
    expect(distilled.diagnoses.some((d) => d.includes('Nang giáp keo'))).toBe(true);

    // Đơn thuốc gộp 1 mục & ẩn box hướng dẫn vàng bị lặp
    expect(distilled.medications).toHaveLength(1);
    expect(distilled.medications[0].name).toBe('Dapagliflozin (DAPAPRIM 5MG)');
    expect(distilled.medications[0].quantity).toBe('30 Viên');
    expect(distilled.medications[0].showInstructions).toBe(false);

    // Chỉ số xét nghiệm gộp trùng & hiển thị ngắn gọn
    expect(distilled.metrics).toHaveLength(4);
    const names = distilled.metrics.map((m) => distilled.metricDisplayNames.get(m));
    expect(names).toContain('Glucose');
    expect(names).toContain('GGT');
    expect(names).toContain('TẾ BÀO THƯỢNG BÌ (Nhuộm dịch huyết trắng)');
    expect(names.some((n) => n?.includes('VS 2h') || n?.includes('Máu lắng 2h'))).toBe(true);

    // Chẩn đoán hình ảnh gộp ECG thành 1, ẩn X-quang tổng quát dư thừa
    expect(distilled.imagingResults.filter((i) => i.modality.includes('ECG'))).toHaveLength(1);
    expect(distilled.imagingResults.some((i) => i.modality === 'X-quang')).toBe(false);
    expect(distilled.imagingResults.filter((i) => i.modality.toLowerCase().includes('x-quang'))).toHaveLength(2);

    // Dữ liệu trích xuất giải phẫu bệnh được giữ lại & Việt hóa Boston score
    expect(distilled.extractedSectionTitle).toBe('Chi tiết giải phẫu bệnh:');
    expect(distilled.extractedFields.map((f) => f.key)).toEqual(['bowelPreparationScore', 'grossDescription']);
    expect(distilled.extractedFields[0].label).toBe('Điểm làm sạch đại tràng (Boston)');

    // Lời dặn / Khuyến nghị / Ghi chú / Tái khám sạch boilerplate và không lặp lại
    expect(distilled.advice).toBe('Hạn chế tinh bột, đường ngọt và thức ăn nhiều dầu mỡ.');
    expect(distilled.recommendations).toEqual(['Kiểm tra lại sau 06 tuần đối với phụ khoa.']);
    expect(distilled.notes).toBe('P. KSK Nội Tổng Quát.');
    expect(distilled.followUpText).toBe('14/09/2026 (sáng tại PK Nội Tiết (Tầng 2))');
  });

  it('merges duplicate ultrasound, mammography DBT, and chest X-ray cards while keeping full findings', () => {
    const result = distillImagingResultsForDisplay([
      {
        modality: 'Siêu âm tuyến vú',
        findings: 'Vú phải tái tạo vạt cơ tự thân. Vú trái có vài nang đơn giản.',
        conclusion: 'Vú phải: Đã tái tạo bằng vạt cơ tự thân. Nang đầu 1h. Vú trái: Vài nang đơn giản, BI-RADS 2.',
      },
      {
        modality: 'Siêu âm tuyến vú bệnh lý',
        findings: 'Vú phải tái tạo vạt cơ tự thân. Vú trái có vài nang đơn giản.',
        conclusion: 'Vú phải: Đã tái tạo bằng vạt cơ tự thân. Nang đầu 1h. Vú trái: Vài nang đơn giản, BI-RADS 2.',
      },
      {
        modality: 'Siêu âm ổ bụng',
        findings: 'Gan tăng âm lan tỏa.',
        conclusion: 'Gan nhiễm mỡ độ III. Polyp túi mật. Đa nhân xơ tử cung. Nang đơn thùy buồng trứng phải.',
      },
      {
        modality: 'Siêu âm ổ bụng (gan mật, tụy, lách, thận, bàng quang)',
        findings: 'Gan tăng âm lan tỏa.',
        conclusion: 'Gan nhiễm mỡ độ III. Polyp túi mật. Đa nhân xơ tử cung. Nang đơn thùy buồng trứng phải.',
      },
      {
        modality: 'Siêu âm Doppler tuyến giáp',
        findings: 'Nhân thoái hoá nang hai thùy giáp, TR 1 (theo ACR TI-RADS 2017).',
        conclusion: 'Nhân giáp thùy phải, TR 2. Nang giáp thùy trái, TR 1. (according to TI-RADS ACR 2017).',
      },
      {
        modality: 'Siêu âm Doppler u tuyến, hạch vùng cổ',
        findings: 'Không hạch cổ bất thường.',
        conclusion: 'Nhân giáp thùy phải, TR 2. Nang giáp thùy trái, TR 1. (theo TI-RADS ACR 2017).',
      },
      {
        modality: 'Chụp X-quang (DBT nhũ ảnh 3D)',
        findings: 'Vú trái có vi vôi hóa lành tính.',
        conclusion: 'Vú trái: BI-RADS 2 (vôi hóa lành tính). Đề nghị kiểm tra nhũ ảnh định kỳ.',
      },
      {
        modality: 'Chụp DBT (nhũ ảnh 3D) 1 bên',
        findings: 'Vú trái có vi vôi hóa lành tính.',
        conclusion: 'Vú trái: BI-RADS 2 (vôi hóa lành tính).',
      },
      {
        modality: 'X-quang ngực thẳng',
        findings: 'Phổi sáng.',
        conclusion: 'Chưa ghi nhận bất thường trên phim X-quang ngực.',
      },
      {
        modality: 'Chụp Xquang ngực thẳng [1 phim]',
        findings: 'Hai phế trường sáng.',
        conclusion: 'Chưa ghi nhận bất thường trên phim X-quang ngực.',
      },
    ]);

    expect(result).toHaveLength(5);
    expect(result.map((r) => r.modality)).toEqual([
      'Siêu âm tuyến vú',
      'Siêu âm ổ bụng',
      'Siêu âm Doppler tuyến giáp',
      'Chụp X-quang (DBT nhũ ảnh 3D)',
      'X-quang ngực thẳng',
    ]);
    expect(result[2].findings).toContain('Không hạch cổ bất thường.');
  });

  it('removes single-sentence findings that merely repeat the imaging conclusion', () => {
    const result = distillImagingResultsForDisplay([
      {
        modality: 'Siêu âm Doppler tuyến giáp, hạch vùng cổ',
        findings: 'Nhân thoái hoá nang hai thùy giáp, TR 1 (theo ACR TI-RADS 2017).',
        conclusion: 'Nhân thoái hoá nang hai thùy giáp, TR 1 (theo ACR TI-RADS 2017).',
      },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0].findings).toBe('');
    expect(result[0].conclusion).toBe('Nhân thoái hoá nang hai thùy giáp, TR 1 (theo ACR TI-RADS 2017).');
  });

  it('keeps Z00.0 when it is the only diagnosis on a normal health checkup', () => {
    const diagnoses = distillDiagnosesForDisplay(['Z00.0 - Khám sức khỏe tổng quát', 'Tim không to']);
    expect(diagnoses).toEqual(['Z00.0 - Khám sức khỏe tổng quát']);
  });

  it('suppresses lab timestamps on prescription and vaccination cards', () => {
    const rxEvent: HealthEvent = {
      id: 'rx_1',
      sourceFileId: 'f_rx',
      sourceFileName: 'rx.jpg',
      type: 'prescription',
      title: 'Đơn thuốc',
      date: '2026-08-10',
      diagnoses: ['I10'],
      medications: [],
      metrics: [],
      labMetadata: {
        samplingTime: '10/08/2026 07:50 AM',
        reportTime: '10/08/2026 09:00 AM',
      },
      recordedAt: '2026-08-10T09:00:00Z',
    };
    expect(cleanLabTimestampsDisplay(rxEvent)).toEqual({});
  });

  it('deduplicates repeated paragraphs inside endoscopy findings and strips classification legends', () => {
    const longColonoscopy =
      'Đại tràng Sigma có 01 polyp kích thước 0.4cm bề mặt sung huyết nhẹ. Đã cắt polyp qua nội soi bằng thòng lọng lạnh và gửi giải phẫu bệnh.';
    const result = distillImagingResultsForDisplay([
      {
        modality: 'Nội soi đại trực tràng',
        findings: `${longColonoscopy} ${longColonoscopy} Dạ dày niêm mạc hồng, hang vị phù nề nhẹ (Ghi chú: loại TI-RADS: 1 lành tính, 2 không ác tính...)`,
        conclusion: 'Polyp đại tràng Sigma đã cắt. Viêm nhẹ hang vị.',
      },
    ]);

    expect(result).toHaveLength(1);
    const endo = result[0];
    expect(endo.findings).not.toContain('Ghi chú: loại TI-RADS');
    expect(endo.findings.match(/Polyp kích thước 0\.4cm/gi)).toHaveLength(1);
    expect(endo.findings).toContain('Dạ dày niêm mạc hồng');
  });

  it('keeps instructions when medication instructions add genuine extra clinical guidance', () => {
    const meds = distillMedicationsForDisplay([
      {
        name: 'Alendronat 70mg',
        dosage: '70mg',
        frequency: '1 viên/tuần',
        instructions: 'Uống nguyên viên với nhiều nước lọc, giữ tư thế thẳng lưng ít nhất 30 phút sau uống',
      },
    ]);
    expect(meds).toHaveLength(1);
    expect(meds[0].showInstructions).toBe(true);
  });

  it('cleans nested doctor prefixes including Th.S and formats concise metric names', () => {
    expect(
      cleanDoctorNameDisplay(
        'Phòng khám Bệnh viện Đại học Y Dược 1; BS. Th.S.BS.CKI Nguyễn Đỗ Thúy Giang; BS. Nguyễn Đỗ Thúy Giang',
        'Phòng khám Bệnh viện Đại học Y Dược 1',
      ),
    ).toBe('ThS.BS.CKI Nguyễn Đỗ Thúy Giang');

    const { metrics, metricDisplayNames } = distillMetricsForDisplay([
      { name: 'Định lượng HbA1c *', value: 6.2, unit: '%' },
      { name: 'Định lượng Canxi (Ca) [Huyết Thanh]', value: 2.35, unit: 'mmol/L' },
    ]);
    expect(metrics.map((m) => metricDisplayNames.get(m))).toEqual(['HbA1c', 'Canxi (Ca)']);
  });

  it('hides Thông tin chuyên môn bổ sung for non-pathology records while leaving raw JSON untouched', () => {
    const nonPathologyEvent: HealthEvent = {
      id: 'ev_meta',
      sourceFileId: 'f',
      sourceFileName: 'f.pdf',
      type: 'medical_report',
      title: 'Phiếu khám bệnh',
      date: '2026-08-10',
      diagnoses: [],
      medications: [],
      metrics: [],
      extractedData: {
        phong_kham: 'Phòng khám Ngoại vú 501',
        ma_so_vien: 'KB820320/25',
        phan_loai_the_luc: 'Loại I',
        para: '2002',
        nhom_mau: 'AB',
      },
      recordedAt: '2026-08-10T09:00:00Z',
    };

    const res = distillExtractedDataForDisplay(nonPathologyEvent);
    expect(res.fields).toHaveLength(0);
    expect(res.sectionTitle).toBe('');
    expect(nonPathologyEvent.extractedData?.phong_kham).toBe('Phòng khám Ngoại vú 501');
    expect(nonPathologyEvent.extractedData?.para).toBe('2002');
  });

  it('displays Vietnamese histopathology and cytology extractedData keys under Chi tiết giải phẫu bệnh', () => {
    const pathologyEvent: HealthEvent = {
      id: 'ev_path_vn',
      sourceFileId: 'f_path',
      sourceFileName: 'ket-qua-xet-nghiem-mo-benh-hoc-021226.pdf',
      type: 'comprehensive_exam',
      title: 'Hồ sơ khám tổng quát',
      date: '2026-11-27',
      diagnoses: ['Polyp đại trực tràng đã cắt qua nội soi (K63.5)'],
      medications: [],
      metrics: [],
      extractedData: {
        'Ghi chú': 'Lấy mẫu vào sáng 27/11/2026.',
        PathCode: 'G26-32483',
        'Vị trí sinh thiết': 'ĐẠI TRÀNG SIGMA, TRỰC TRÀNG',
        'Phương pháp nhuộm': 'HE',
        'Nhận xét đại thể': '- Lọ 1 (trực tràng): 01 polyp kích thước 15 x 7 x 5 mm.',
        'Nhận xét vi thể': 'Các tuyến ống với hình ảnh nghịch sản độ thấp.',
        'Kết luận giải phẫu bệnh': 'Cả 2 lọ: U tuyến ống, nghịch sản độ thấp.',
      },
      recordedAt: '2026-11-27T17:17:00Z',
    };

    const distilled = distillHealthEventForDisplay(pathologyEvent);
    expect(distilled.extractedSectionTitle).toBe('Chi tiết giải phẫu bệnh:');
    expect(distilled.extractedFields.map((f) => f.key)).toEqual([
      'PathCode',
      'Vị trí sinh thiết',
      'Phương pháp nhuộm',
      'Nhận xét đại thể',
      'Nhận xét vi thể',
      'Kết luận giải phẫu bệnh',
    ]);
    expect(distilled.extractedFields[0].label).toBe('Mã giải phẫu bệnh (PathCode)');
    expect(distilled.extractedFields.find((f) => f.key === 'Kết luận giải phẫu bệnh')?.isNarrative).toBe(true);

    const breastBiopsyEvent: HealthEvent = {
      id: 'ev_breast_vn',
      sourceFileId: 'f_breast',
      sourceFileName: 'breast_biopsy.pdf',
      type: 'test_result',
      title: 'Xét nghiệm Giải phẫu bệnh',
      date: '2024-05-22',
      diagnoses: [],
      medications: [],
      metrics: [],
      extractedData: {
        'Mã số lame': '2024/4829',
        'Bệnh phẩm được lấy từ': 'CB 02 U VÚ PHẢI 10G',
        'Kết quả sinh thiết vú': 'CARCINOMA ỐNG TUYẾN VÚ TẠI CHỖ',
        'Kết quả chọc hút tế bào vú': 'Nghi ngờ ác tính',
      },
      recordedAt: '2024-05-22T10:00:00Z',
    };
    const breastDistilled = distillExtractedDataForDisplay(breastBiopsyEvent);
    expect(breastDistilled.sectionTitle).toBe('Chi tiết giải phẫu bệnh:');
    expect(breastDistilled.fields).toHaveLength(4);
  });

  it('preserves APTT vs APTT_RATIO, distinct ICD subcodes (K29.4 vs K29.9), surgical history, biopsy site, and clinical imaging subsites', () => {
    const complexEvent: HealthEvent = {
      id: 'ev_complex_clinical',
      sourceFileId: 'f_complex',
      sourceFileName: 'complex.pdf',
      type: 'comprehensive_exam',
      title: 'Khám & Nội soi tiêu hóa',
      date: '2026-11-27',
      diagnoses: [
        'Viêm teo niêm mạc dạ dày C2 theo dõi chuyển sản ruột (K29.4)',
        'Viêm dạ dày tá tràng (K29.9)',
        'Vú phải: Đã phẫu thuật',
      ],
      medications: [],
      metrics: [
        { name: 'Thời gian thromboplastin từng phần hoạt hóa APTT', value: 28.1, unit: 'giây (s)', refRange: '26.0 - 36.0' },
        { name: 'Tỷ lệ APTT bệnh/ APTT chứng', value: 0.95, unit: '', refRange: '0.8 - 1.2' },
      ],
      imagingResults: [
        {
          modality: 'Nội soi dạ dày',
          findings:
            'Phình vị: Niêm mạc sung huyết. Thân vị: Niêm mạc sung huyết. Góc bờ cong nhỏ: Niêm mạc teo, sung huyết, có niêm mạc chuyển sản ruột. Hang vị: Niêm mạc teo, sung huyết, có niêm mạc chuyển sản ruột. Sinh thiết làm GPBL.',
          conclusion:
            'VIÊM SUNG HUYẾT TOÀN BỘ NIÊM MẠC DẠ DÀY, MỨC ĐỘ VỪA. VIÊM TEO NIÊM MẠC DẠ DÀY (KIMURA-TAKEMOTO C2). T/D CHUYỂN SẢN RUỘT Ở HANG VỊ- GÓC BỜ CONG NHỎ.',
        },
        {
          modality: 'Nội soi đại trực tràng',
          findings:
            'Đại tràng ngang có 01 polyp, Paris 0-IIa, d#3-5mm. Cắt polyp bằng cold snare và kẹp 01 clip. Trực tràng có 01 polyp d#12mm. Cắt polyp bằng hot snare và kẹp 02 clip.',
          conclusion: 'POLYP ĐẠI TRỰC TRÀNG. CẮT QUA NỘI SOI.',
        },
        {
          modality: 'Siêu âm ổ bụng',
          findings: 'Niệu quản phải: Không giãn. Niệu quản trái: Không giãn.',
          conclusion: 'Bình thường.',
        },
      ],
      extractedData: {
        PARA: '02000002',
        'Đối tượng / Group': 'Không bảo hiểm',
        'Lis Barcode': '2602090066',
        'Mã BN / ID': '230018107',
        'Vị trí sinh thiết': 'ĐẠI TRÀNG SIGMA, TRỰC TRÀNG',
        'Chẩn đoán lâm sàng': 'T/D chuyển sản ruột ở hang vị',
        'Nhận xét đại thể': '- Lọ 1 (trực tràng): 01 polyp kích thước 15 x 7 x 5 mm.',
      },
      recommendations: [
        'Tư vấn các phương pháp mổ',
        'Tái khám ngay khi đau bụng nhiều hơn, sốt, nôn ói nhiều, tiêu chảy,... hay khi có triệu chứng bất thường khác.',
      ],
      notes: 'Bệnh nhân có chỉ định tư vấn các phương pháp mổ cho ung thư vú phải.',
      nextFollowUp: '2026-12-04',
      recordedAt: '2026-11-27T17:17:00Z',
    };

    const distilled = distillHealthEventForDisplay(complexEvent);

    // Group A: Diagnoses keep K29.4, K29.9 and Vú phải: Đã phẫu thuật
    expect(distilled.diagnoses).toContain('Viêm teo niêm mạc dạ dày C2 theo dõi chuyển sản ruột (K29.4)');
    expect(distilled.diagnoses).toContain('Viêm dạ dày tá tràng (K29.9)');
    expect(distilled.diagnoses).toContain('Vú phải: Đã phẫu thuật');

    // Group A: APTT and APTT_RATIO both preserved
    expect(distilled.metrics).toHaveLength(2);
    expect(distilled.metrics.map((m) => m.value)).toEqual([28.1, 0.95]);

    // Group A & B: ExtractedData preserves biopsy site & clinical diagnosis while hiding admin metadata
    const extKeys = distilled.extractedFields.map((f) => f.key);
    expect(extKeys).toEqual(['Vị trí sinh thiết', 'Chẩn đoán lâm sàng', 'Nhận xét đại thể']);

    // Group A & B: Imaging preserves gastric subsite findings, cold+hot snare clip details, left+right ureter
    expect(distilled.imagingResults[0].findings).toContain('Phình vị: Niêm mạc sung huyết.');
    expect(distilled.imagingResults[0].findings).toContain('Hang vị: Niêm mạc teo');
    expect(distilled.imagingResults[1].findings).toContain('hot snare và kẹp 02 clip');
    expect(distilled.imagingResults[2].findings).toContain('Niệu quản trái: Không giãn.');

    // Group B: Ellipses do not break red-flag warnings, and longer notes aren't wiped by short recommendations
    expect(distilled.recommendations).toContain(
      'Tái khám ngay khi đau bụng nhiều hơn, sốt, nôn ói nhiều, tiêu chảy,... hay khi có triệu chứng bất thường khác.',
    );
    expect(distilled.notes).toBe('Bệnh nhân có chỉ định tư vấn các phương pháp mổ cho ung thư vú phải.');
  });

  it('displays surgical procedure extractedData when no histopathology fields exist', () => {
    const surgeryEvent: HealthEvent = {
      id: 'ev_surgery',
      sourceFileId: 'f_surg',
      sourceFileName: 'discharge.pdf',
      type: 'discharge',
      title: 'Tóm tắt hồ sơ bệnh án',
      date: '2024-06-06',
      diagnoses: ['Ung thư vú phải cTisN0M0 (C50)'],
      medications: [],
      metrics: [],
      extractedData: {
        'Phẫu thuật': 'Cắt ung thư vú phải tiết kiệm da - tạo hình ngay; Sinh thiết hạch gác cửa trong ung thư vú phải',
      },
      recordedAt: '2024-06-06T09:00:00Z',
    };

    const distilled = distillExtractedDataForDisplay(surgeryEvent);
    expect(distilled.sectionTitle).toBe('Thông tin thủ thuật & lâm sàng:');
    expect(distilled.fields.map((f) => f.key)).toEqual(['Phẫu thuật']);
  });

  it('strips hospital discharge admin boilerplate, multi-sentence lifestyle summaries, and imaging conclusion echoes in recommendations', () => {
    const noisyDischarge: HealthEvent = {
      id: 'ev_tamanh_noise',
      sourceFileId: 'f_noise',
      sourceFileName: 'discharge.pdf',
      type: 'comprehensive_exam',
      title: 'Tái khám tiêu hóa & vú',
      date: '2026-09-21',
      diagnoses: ['Viêm dạ dày (K29)'],
      medications: [],
      metrics: [],
      imagingResults: [
        {
          modality: 'Siêu âm tuyến giáp',
          findings: '',
          conclusion: 'Nhân giáp thùy phải, TR2. Nang giáp thùy trái, TR1.',
        },
        {
          modality: 'Chụp nhũ ảnh',
          findings: '',
          conclusion: 'Vú trái: BI-RADS 2 (vôi hóa lành tính).',
        },
      ],
      advice: [
        'Duy trì huyết áp từ 100/60-130/80mmHg, giảm ăn mặn, giảm stress.',
        'Hạn chế ăn muối, dầu mỡ, chất béo, mỡ nội tạng động vật, bia rượu.',
        'Nên tăng cường rau xanh, cá, tập thể dục thể thao (đi bộ 30-45 phút/ ngày).',
        'Duy trì huyết áp, hạn chế ăn muối, dầu mỡ, tăng cường rau xanh và tập thể dục.',
        'Vui lòng mang theo tất cả phim chụp cũ, nếu có và phim chụp lần này để so sánh.',
        'Khám và tư vấn kết quả - Không toa.',
        'Quét QR code để xem thông tin khám chữa bệnh.',
        'Tái khám ngay khi đau bụng nhiều hơn, sốt, nôn ói nhiều.',
      ].join(' '),
      recommendations: [
        'Cấp toa cho về + tư vấn chế độ dinh dưỡng.',
        'Uống thuốc theo toa.',
        'Đến khám lại ngay khi có dấu hiệu bất thường.',
        'Nhân giáp thùy phải, TR2.',
        '(theo ACR TI-RADS 2017).',
        'Vú trái: BI-RADS 2 (vôi hóa lành tính).',
        'Nội soi kiểm tra lại sau 6 tháng.',
      ],
      recordedAt: '2026-09-21T10:00:00Z',
    };

    const distilled = distillHealthEventForDisplay(noisyDischarge);
    expect(distilled.advice).not.toContain('phim chụp cũ');
    expect(distilled.advice).not.toContain('Không toa');
    expect(distilled.advice).not.toContain('QR code');
    expect(distilled.advice).not.toContain('Duy trì huyết áp, hạn chế ăn muối');
    expect(distilled.advice).toContain('Tái khám ngay khi đau bụng nhiều hơn');
    expect(distilled.recommendations).toEqual(['Nội soi kiểm tra lại sau 6 tháng.']);
  });

  it('drops composite ultrasound cards, normal ECG/X-ray pseudo-diagnoses, duplicate questionnaire keys, MedAdvisor disclaimers, and lab assay footnotes', () => {
    const noisyEvent: HealthEvent = {
      id: 'evt-multi-member-noise',
      sourceFileId: 's-noise',
      sourceFileName: 'ksk.pdf',
      type: 'comprehensive_exam',
      title: 'Khám tổng quát',
      date: '2026-06-08',
      diagnoses: [
        'Nhịp chậm xoang 49L/P/ECG',
        'Nhịp chậm xoang (49 l/ph)',
        'Xquang ngực bình thường',
        'Nhịp xoang đều, tần số 57 l/p',
        'Đa polyp túi mật',
      ],
      medications: [],
      metrics: [],
      imagingResults: [
        {
          modality: 'Siêu âm ổ bụng',
          findings: 'Túi mật có vài polyp dmax 5mm.',
          conclusion: 'Đa polyp túi mật.',
        },
        {
          modality: 'Siêu Âm Tuyến Giáp',
          findings: '',
          conclusion: 'Nang giáp keo hai thùy, TIRADS 1. Siêu Âm Tuyến Giáp. Nang giáp keo hai thùy, TI-RADS 1.',
        },
        {
          modality: 'Siêu âm',
          findings: 'Siêu âm ổ bụng: Đa polyp túi mật. Siêu âm tuyến giáp: Nang giáp keo hai thùy, TI-RADS 1.',
          conclusion: 'Đa polyp túi mật. Nang giáp keo hai thùy, TI-RADS 1.',
        },
      ],
      extractedData: {
        'Medicare Number': '25437529911',
        'Consumer Medicines Information leaflet provided': 'No',
        'Tiền sử bản thân bệnh lý tuyến giáp': 'Không',
        'Tiền sử bản thân bị bệnh lý tuyến giáp': 'Không',
      },
      advice: [
        'The Immunisation Administration Statement ("The Document") has been developed in electronic format by MedAdvisor International Pty Ltd.',
        'Sự can thiệp của Haemoglobinopathies trong ước tính HbA1c: Trên Tosoh G11, HbA1c được điều chỉnh.',
        'eGFR (tỷ lệ lọc cầu thận ước tính) là một phương pháp không xâm lấn để đánh giá chức năng thận.',
        'Nếu cần hỗ trợ, vui lòng liên hệ hotropacs@umcclinic.com.vn hoặc số hotline 19006923.',
        'Uống nhiều nước, hạn chế thực phẩm giàu purin.',
      ].join(' '),
      recordedAt: '2026-06-08T08:00:00Z',
    };

    const distilled = distillHealthEventForDisplay(noisyEvent);
    expect(distilled.diagnoses).toHaveLength(2);
    expect(distilled.diagnoses).toContain('Đa polyp túi mật');
    expect(distilled.imagingResults.map((i) => i.modality)).toEqual([
      'Siêu âm ổ bụng',
      'Siêu Âm Tuyến Giáp',
    ]);
    expect(distilled.imagingResults[1].conclusion).toBe('Nang giáp keo hai thùy, TIRADS 1.');
    expect(distilled.advice).toBe('Uống nhiều nước, hạn chế thực phẩm giàu purin.');

    const rawExtOnly: HealthEvent = { ...noisyEvent, diagnoses: [], imagingResults: [] };
    const { fields } = distillExtractedDataForDisplay({
      ...rawExtOnly,
      extractedData: {
        ...noisyEvent.extractedData,
        'Phẫu thuật': 'Cắt một phần thùy phải tuyến giáp',
      },
    });
    expect(fields.map((f) => f.key)).toEqual(['Tiền sử bản thân bệnh lý tuyến giáp', 'Phẫu thuật']);
  });
});

