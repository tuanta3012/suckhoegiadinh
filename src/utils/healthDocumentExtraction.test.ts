import { describe, expect, it } from 'vitest';
import { cleanExtractedJson, mergeExtractedBatches } from './healthDocumentExtraction';

describe('mergeExtractedBatches', () => {
  it('does not invent a vaccination date when OCR cannot read one', () => {
    const merged = mergeExtractedBatches([{
      firstPage: 1,
      lastPage: 1,
      extracted: {
        vaccinations: [{ vaccineName: 'Vaccine A', administeredDate: '' }],
      },
    }]);

    expect(merged.vaccinations).toEqual([
      expect.objectContaining({ vaccineName: 'Vaccine A', administeredDate: '' }),
    ]);
  });

  it('normalizes supplied standard keys to stable canonical names', () => {
    const merged = mergeExtractedBatches([{
      firstPage: 1,
      lastPage: 1,
      extracted: {
        metrics: [
          { name: 'Đường huyết', standardKey: 'blood glucose', value: 5.2, unit: 'mmol/L' },
          { name: 'Đường huyết', standardKey: 'GLUCOSE', value: 6.1, unit: 'mmol/L' },
          { name: 'HbA1c', standardKey: 'hba1c', value: 6, unit: '%' },
        ],
      },
    }]);

    expect(merged.metrics).toEqual([
      { name: 'Đường huyết', standardKey: 'GLUCOSE', value: 5.2, unit: 'mmol/L' },
      { name: 'HbA1c', standardKey: 'HBA1C', value: 6, unit: '%' },
    ]);
  });

  it('keeps the explicit fasting glucose result when OCR duplicates a conflicting GLUCOSE row', () => {
    const merged = mergeExtractedBatches([{
      firstPage: 1,
      lastPage: 1,
      extracted: {
        metrics: [
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 6.01, unit: 'mmol/L' },
          { name: 'Định lượng Glucose lúc đói', standardKey: 'GLUCOSE', value: 4.21, unit: 'mmol/L' },
        ],
      },
    }]);
    const metrics = merged.metrics as Array<Record<string, unknown>>;

    expect(metrics).toHaveLength(1);
    expect(metrics[0]).toMatchObject({
      standardKey: 'GLUCOSE',
      value: 4.21,
      needsReview: true,
    });
    expect(metrics[0].reviewNote).toContain('6.01 mmol/L');
  });

  it('merges page data, removes duplicates, and retains page provenance', () => {
    const merged = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 3,
        extracted: {
          title: 'Kết quả khám',
          documentIssuedDate: '2026-10-11',
          date: '2026-10-10',
          diagnoses: ['Viêm họng', ' viêm họng.'],
          medications: [{ name: 'Thuốc A 10 mg', dosage: '1 viên' }],
          metrics: [{ name: 'Huyết áp', value: 120, unit: 'mmHg' }],
          notes: 'Trang đầu.',
          advice: 'Tái khám sau một tuần.',
        },
      },
      {
        firstPage: 4,
        lastPage: 6,
        extracted: {
          diagnoses: ['Viêm họng', 'Sốt'],
          medications: [{ name: 'Thuốc A 20 mg', frequency: '2 lần/ngày' }],
          metrics: [{ name: 'Nhiệt độ', value: 38, unit: '°C' }],
          advice: 'Uống đủ nước.',
        },
      },
    ]);

    expect(merged.diagnoses).toEqual(['Viêm họng', 'Sốt']);
    expect(merged.documentIssuedDate).toBe('2026-10-11');
    expect(merged.medications).toHaveLength(1);
    expect(merged.medications).toEqual([
      { name: 'Thuốc A 10 mg', dosage: '1 viên', frequency: '2 lần/ngày', duration: undefined },
    ]);
    expect(merged.metrics).toHaveLength(2);
    expect(merged.notes).toContain('Trang đầu.');
    expect(merged.advice).toBe('Tái khám sau một tuần.\nUống đủ nước.');
  });

  it('keeps an OCR text index only when every page is represented', () => {
    const complete = mergeExtractedBatches([{
      firstPage: 3,
      lastPage: 4,
      extracted: { pageTexts: ['Trang ba có nội dung', 'Trang bốn có nội dung'] },
    }]);
    expect(complete.contentIndexComplete).toBe(true);
    expect(complete.contentIndexPages).toEqual(['Trang ba có nội dung', 'Trang bốn có nội dung']);

    const incomplete = mergeExtractedBatches([{
      firstPage: 1,
      lastPage: 2,
      extracted: { pageTexts: ['Chỉ trang một có nội dung'] },
    }]);
    expect(incomplete.contentIndexComplete).toBe(false);
    expect(incomplete.contentIndexPages).toEqual([]);
  });

  it('uses the document title and filename to correct a conflicting model type', () => {
    const merged = mergeExtractedBatches([{
      firstPage: 1,
      lastPage: 4,
      extracted: {
        title: 'Khám sức khỏe định kỳ năm 2026',
        type: 'test_result',
        metrics: [{ name: 'Creatinin', value: 77.5, unit: 'µmol/L' }],
      },
    }], undefined, 'kham-suc-khoe-2026.pdf');

    expect(merged.type).toBe('comprehensive_exam');
  });

  it('ignores placeholder patientName/DOB in early batches and recovers name from pageTexts', () => {
    const mergedFromLaterBatch = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 3,
        extracted: {
          patientName: 'Không rõ',
          patientBirthDate: 'N/A',
          patientGender: 'Chưa rõ',
        },
      },
      {
        firstPage: 4,
        lastPage: 6,
        extracted: {
          patientName: 'Ông Trương Anh Tuấn (Nam)',
          patientBirthDate: '1984-05-10',
          patientGender: 'Nam',
        },
      },
    ]);

    expect(mergedFromLaterBatch.patientName).toBe('Trương Anh Tuấn');
    expect(mergedFromLaterBatch.patientBirthDate).toBe('1984-05-10');
    expect(mergedFromLaterBatch.patientGender).toBe('Nam');

    const recoveredFromText = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 2,
        extracted: {
          patientName: 'Bệnh nhân',
          pageTexts: ['PHIẾU XÉT NGHIỆM\nHọ và tên: Vũ Thị Tú Anh\nTuổi: 38'],
        },
      },
    ]);

    expect(recoveredFromText.patientName).toBe('Vũ Thị Tú Anh');
  });

  it('drops empty hospitalization objects and keeps lab reports typed as test_result', () => {
    const merged = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 2,
        extracted: {
          title: 'Kết quả xét nghiệm',
          type: 'discharge',
          hospitalization: {},
          physicalExam: {},
          facility: 'Medical Diag Center',
          metrics: [{ name: 'Glucose', standardKey: 'GLUCOSE', value: 5.2, unit: 'mmol/L' }],
          pageTexts: ['PHIẾU KẾT QUẢ XÉT NGHIỆM\nHọ tên: Trương Anh Tuấn', 'Trang 2'],
        },
      },
    ], undefined, '26020379765_vi.pdf');

    expect(merged.hospitalization).toBeUndefined();
    expect(merged.physicalExam).toBeUndefined();
    expect(merged.type).toBe('test_result');
  });

  it('coerces string metric values with optional inline units and retains Vitamin D without unit', () => {
    const merged = mergeExtractedBatches([
      {
        firstPage: 5,
        lastPage: 6,
        extracted: {
          title: 'Kết quả xét nghiệm',
          type: 'test_result',
          metrics: [
            {
              name: 'Định lượng 25-OH Vitamin D [Huyết Thanh]',
              value: '26',
              refRange: 'Thiếu hụt: < 20; Không đủ: 20 - 29; Đủ: 30 - 100',
            },
            {
              name: 'Định lượng FT4 [Huyết Thanh]',
              value: '13,02 pmol/L',
            },
          ],
        },
      },
    ]);

    expect(merged.metrics).toEqual([
      {
        name: 'Định lượng 25-OH Vitamin D [Huyết Thanh]',
        standardKey: 'VITAMIN_D',
        value: 26,
        unit: '',
        refRange: 'Thiếu hụt: < 20; Không đủ: 20 - 29; Đủ: 30 - 100',
      },
      {
        name: 'Định lượng FT4 [Huyết Thanh]',
        standardKey: 'FT4',
        value: 13.02,
        unit: 'pmol/L',
      },
    ]);
  });

  it('extracts multi-batch Diag tests with secondary units, category separation, metadata, null vitals, and recommendations', () => {
    const merged = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 4,
        extracted: {
          title: 'Phiếu kết quả xét nghiệm tổng quát',
          date: '2026-02-03',
          type: 'test_result',
          patient_info: {
            name: 'Trương Anh Tuấn',
            birth_date: '1984-05-10',
            gender: 'Nam',
            file_id: '26020379765',
          },
          lab_metadata: {
            facility: 'Medical Diag Center',
            doctor_name: 'BS. Nguyễn Văn A',
            sampling_time: '2026-02-03 07:35',
            receipt_time: '2026-02-03 08:10',
            report_time: '2026-02-03 11:20',
            analyzer_devices: ['Sysmex XN-1000', 'Cobas Pro'],
          },
          vitals: {
            blood_pressure: null,
            height_cm: null,
            weight_kg: null,
          },
          tests: [
            {
              category: 'Huyết học',
              name: 'RDW-CV',
              value: '13.2',
              unit: '%',
              reference_range: '11.5 - 14.5',
            },
            {
              category: 'Sinh hóa',
              name: 'Glucose [Máu]',
              value: '5.2',
              secondary_value: '94',
              unit: 'mmol/L',
              secondary_unit: 'mg/dL',
              reference_range: '3.9 - 6.1',
            },
            {
              category: 'Sinh hóa',
              name: 'AST (GOT)',
              value: '55',
              unit: 'U/L',
              reference_range: '< 37',
            },
            {
              category: 'Miễn dịch',
              name: 'HBsAb (Anti-HBs)',
              value: '> 1000',
              unit: 'mIU/mL',
              reference_range: '< 10: Âm tính; >= 10: Đạt ngưỡng bảo vệ',
              interpretation_note: 'Dương tính',
            },
          ],
          recommendations: ['Hạn chế rượu bia, kiểm tra lại men gan sau 1 tháng.'],
          pageTexts: ['P1', 'P2', 'P3', 'P4'],
        },
      },
      {
        firstPage: 5,
        lastPage: 6,
        extracted: {
          lab_metadata: {
            analyzer_devices: ['Cobas Pro', 'Roche Cobas u601'],
          },
          vitals: {
            blood_pressure: null,
            height_cm: null,
            weight_kg: null,
          },
          tests: [
            {
              category: 'Tuyến giáp',
              name: 'Định lượng FT4',
              value: '13.05',
              unit: 'pmol/L',
              reference_range: '9.01 - 19.05',
              interpretation_note: 'high',
            },
            {
              category: 'Miễn dịch',
              name: '25-OH Vitamin D',
              value: '26',
              unit: 'ng/mL',
              reference_range: 'Thiếu hụt: < 20; Không đủ: 20 - 29; Đủ: 30 - 100',
            },
            {
              category: 'Nước tiểu',
              name: 'Glucose',
              value: 'Âm tính',
              unit: '',
              reference_range: 'Âm tính',
            },
            {
              category: 'Nước tiểu',
              name: 'Bilirubin',
              value: 'Âm tính',
              unit: '',
              reference_range: 'Âm tính',
            },
          ],
          recommendations: ['Bổ sung Vitamin D theo chỉ định bác sĩ.'],
          pageTexts: ['P5', 'P6'],
        },
      },
    ], '2026', '26020379765_vi.pdf');

    expect(merged.patientInfo).toMatchObject({
      name: 'Trương Anh Tuấn',
      fileId: '26020379765',
    });

    expect(merged.labMetadata).toMatchObject({
      facility: 'Medical Diag Center',
      samplingTime: '2026-02-03 07:35',
      reportTime: '2026-02-03 11:20',
      analyzerDevices: ['Sysmex XN-1000', 'Cobas Pro', 'Roche Cobas u601'],
    });
    expect(merged.vitals).toEqual({
      bloodPressure: null,
      heightCm: null,
      weightKg: null,
    });
    expect(merged.physicalExam).toBeUndefined();
    expect(merged.recommendations).toEqual([
      'Hạn chế rượu bia, kiểm tra lại men gan sau 1 tháng.',
      'Bổ sung Vitamin D theo chỉ định bác sĩ.',
    ]);

    const metrics = merged.metrics as Array<Record<string, unknown>>;
    const byKey = new Map(metrics.map((m) => [m.standardKey, m]));
    expect(byKey.get('GLUCOSE')).toMatchObject({
      value: 5.2,
      unit: 'mmol/L',
      secondaryValue: 94,
      secondaryUnit: 'mg/dL',
      needsAttention: false,
    });
    expect(byKey.get('URINE_GLU')).toMatchObject({
      category: 'Nước tiểu',
      value: 'Âm tính',
      needsAttention: false,
    });
    expect(byKey.get('URINE_BIL')).toMatchObject({
      category: 'Nước tiểu',
      value: 'Âm tính',
      needsAttention: false,
    });
    expect(byKey.get('HBSAB')).toMatchObject({
      value: '> 1000',
      unit: 'mIU/mL',
      status: 'normal',
      needsAttention: false,
    });
    expect(byKey.get('FT4')).toMatchObject({
      value: 13.05,
      unit: 'pmol/L',
      status: 'normal',
      needsAttention: false,
    });
    expect(byKey.get('AST')).toMatchObject({
      value: 55,
      needsAttention: true,
    });
    expect(byKey.get('VITAMIN_D')).toMatchObject({
      value: 26,
      needsAttention: true,
    });
  });

  it('merges extended vitals and keeps result dates separate from appointment dates', () => {
    const merged = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 1,
        extracted: {
          nextFollowUp: '2026-12-03',
          expectedResultDate: '2026-12-04',
          expectedResultDescription: 'Kết quả giải phẫu bệnh',
          vitals: {
            blood_pressure: '115/75 mmHg',
            height_cm: 158,
            weight_kg: 66.6,
            pulse_bpm: 72,
            bmi: 26.7,
            temperature_c: 36.5,
            spo2_percent: 98,
            respiratory_rate_per_min: 16,
          },
        },
      },
    ]);

    expect(merged).toMatchObject({
      nextFollowUp: '2026-12-03',
      expectedResultDate: '2026-12-04',
      expectedResultDescription: 'Kết quả giải phẫu bệnh',
      physicalExam: {
        bp_mmHg: '115/75 mmHg',
        height_cm: 158,
        weight_kg: 66.6,
        pulse_bpm: 72,
        bmi: 26.7,
        temperature_c: 36.5,
        spo2_percent: 98,
        respiratory_rate_per_min: 16,
      },
    });
  });

  it('keeps eAG separate from fasting GLUCOSE and separates CBC sub-metrics even when OCR mislabels keys or categories', () => {
    const merged = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 2,
        extracted: {
          title: 'Kết quả xét nghiệm Diag',
          date: '2026-11-29',
          type: 'test_result',
          patient_info: { name: 'TRƯƠNG QUANG MINH', birth_date: '2007-11-04', gender: 'Nam' },
          tests: [
            { category: 'Huyết học', name: 'Bạch Cầu (WBC)', standardKey: 'WBC', value: '4.7', unit: '10^3/µL', reference_range: '4 - 10' },
            { category: 'Huyết học', name: 'Bạch Cầu Đoạn Trung Tính (NEU)', standardKey: 'WBC', value: '51.9', unit: '%', reference_range: '40 - 74' },
            { category: 'Nước tiểu', name: 'Bạch Cầu Hạt Ưa Axit (EOS)', standardKey: 'URINE_LEU', value: '0.22', unit: '10^3/µL', reference_range: '0.02 - 0.5' },
            { category: 'Huyết học', name: 'Hồng Cầu (RBC)', standardKey: 'RBC', value: '4.96', unit: '10^6/µL', reference_range: '4.5 - 5.5' },
            { category: 'Huyết học', name: 'Hồng Cầu Nhân (NRBC)', standardKey: 'RBC', value: '0', unit: '10^3/µL', reference_range: '0' },
            { category: 'Huyết học', name: 'Hồng Cầu Nhân % (NRBC%)', standardKey: 'RBC', value: '0', unit: '%', reference_range: '0' },
            { category: 'Huyết học', name: 'Huyết Sắc Tố (Hb)', standardKey: 'HGB', value: '14.3', unit: 'g/dL', reference_range: '13 - 17' },
            { category: 'Huyết học', name: 'Huyết Sắc Tố Trung Bình HC (MCH)', standardKey: 'HGB', value: '28.8', unit: 'pg', reference_range: '27 - 32' },
            { category: 'Huyết học', name: 'Tiểu Cầu (PLT)', standardKey: 'PLT', value: '271', unit: '10^3/µL', reference_range: '150 - 419' },
            { category: 'Huyết học', name: 'Độ Phân Bố Kích Thước Tiểu Cầu (PDW)', standardKey: 'PLT', value: '13.8', unit: '10 GSD', reference_range: '10 - 17' },
            { category: 'Sinh hóa', name: 'HbA1c (NGSP)', standardKey: 'HBA1C', value: '5.4', unit: '%', reference_range: 'Bình thường: <5.7' },
            { category: 'Sinh hóa', name: 'Ước Lượng Glucose Máu Trung Bình (eAG)', standardKey: 'GLUCOSE', value: '6.01', unit: 'mmol/L', secondary_value: '108', secondary_unit: 'mg/dL' },
            { category: 'Sinh hóa', name: 'Định lượng Glucose lúc đói [Huyết Tương]', standardKey: 'GLUCOSE', value: '4.21', unit: 'mmol/L', secondary_value: '76', secondary_unit: 'mg/dL', reference_range: 'Bình thường: 3.9-5.5; Tiền tiểu đường: 5.6-6.9; Tiểu đường: >=7' },
            { category: 'Sinh hóa', name: 'Tỷ lệ Cholesterol/HDL', standardKey: 'CHOLESTEROL', value: '2.75', unit: '', reference_range: '< 5' },
          ],
          pageTexts: ['P1', 'P2'],
        },
      },
    ], '2026', '26020922005_vi.PDF');

    const metrics = merged.metrics as Array<Record<string, unknown>>;
    const byKey = new Map(metrics.map((m) => [m.standardKey, m]));

    expect(byKey.get('EAG')).toMatchObject({ value: 6.01, unit: 'mmol/L', secondaryValue: 108, secondaryUnit: 'mg/dL' });
    expect(byKey.get('GLUCOSE')).toMatchObject({
      value: 4.21,
      unit: 'mmol/L',
      secondaryValue: 76,
      secondaryUnit: 'mg/dL',
      status: 'normal',
      needsAttention: false,
    });
    expect(byKey.get('WBC')).toMatchObject({ value: 4.7, unit: '10^3/µL' });
    expect(byKey.get('WBC')?.secondaryValue).toBeUndefined();
    expect(byKey.get('NEU_PCT')).toMatchObject({ value: 51.9, unit: '%' });
    expect(byKey.get('EOS_#')).toMatchObject({ value: 0.22, unit: '10^3/µL', category: 'Huyết học' });
    expect(byKey.get('RBC')).toMatchObject({ value: 4.96, unit: '10^6/µL' });
    expect(byKey.get('NRBC')).toMatchObject({ value: 0, unit: '10^3/µL' });
    expect(byKey.get('NRBC_PCT')).toMatchObject({ value: 0, unit: '%' });
    expect(byKey.get('HGB')).toMatchObject({ value: 14.3, unit: 'g/dL' });
    expect(byKey.get('MCH')).toMatchObject({ value: 28.8, unit: 'pg' });
    expect(byKey.get('PLT')).toMatchObject({ value: 271, unit: '10^3/µL' });
    expect(byKey.get('PDW')).toMatchObject({ value: 13.8, unit: '10 GSD' });
    expect(byKey.get('CHOL_HDL_RATIO')).toMatchObject({ value: 2.75 });
  });

  it('strips blood pressure range strings and advice-leaked BP targets from vitals, physicalExam, and tests', () => {
    const mergedFromAdvice = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 1,
        extracted: {
          title: 'Đơn thuốc điều trị rối loạn lipid máu',
          date: '2026-12-15',
          type: 'prescription',
          vitals: {
            blood_pressure: '100/60',
            height_cm: null,
            weight_kg: null,
          },
          tests: [
            {
              category: 'Khác',
              name: 'Huyết áp mục tiêu',
              value: '100/60–130/80mmHg',
              unit: 'mmHg',
            },
          ],
          recommendations: [
            'Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn, giảm stress.',
            'Hạn chế ăn muối, dầu mỡ, chất béo.',
          ],
          advice: 'Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn, giảm stress.',
          pageTexts: [
            'ĐƠN THUỐC\nEzetimib + Atorvastatin\nLời dặn: Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn, giảm stress.',
          ],
        },
      },
    ]);

    expect(mergedFromAdvice.physicalExam).toBeUndefined();
    expect((mergedFromAdvice.vitals as Record<string, unknown>)?.bloodPressure).toBeNull();
    expect(mergedFromAdvice.metrics).toEqual([]);

    const mergedRangeString = cleanExtractedJson({
      type: 'prescription',
      vitals: {
        blood_pressure: '100/60–130/80mmHg',
        height_cm: null,
        weight_kg: null,
      },
      recommendations: ['Duy trì huyết áp từ 100/60–130/80mmHg.'],
    });
    expect(mergedRangeString.physicalExam).toBeUndefined();
    expect((mergedRangeString.vitals as Record<string, unknown>)?.bloodPressure).toBeNull();

    const mergedRealExam = mergeExtractedBatches([
      {
        firstPage: 1,
        lastPage: 1,
        extracted: {
          title: 'Khám nội tổng quát',
          date: '2026-12-15',
          type: 'medical_report',
          vitals: {
            blood_pressure: '100/60 mmHg',
            height_cm: null,
            weight_kg: null,
          },
          recommendations: ['Duy trì huyết áp từ 100/60–130/80mmHg.'],
          pageTexts: [
            'KHÁM LÂM SÀNG\nHuyết áp: 100/60 mmHg\nLời dặn: Duy trì huyết áp từ 100/60–130/80mmHg.',
          ],
        },
      },
    ]);
    expect((mergedRealExam.physicalExam as Record<string, unknown>)?.bp_mmHg).toBe('100/60 mmHg');
    expect((mergedRealExam.vitals as Record<string, unknown>)?.bloodPressure).toBe('100/60 mmHg');
  });
});
