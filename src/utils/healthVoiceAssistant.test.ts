import { Behavior } from '@google/genai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';
import {
  buildHealthVoiceSystemInstruction,
  buildVoiceLookupRecoveryPrompt,
  compactVoiceProfile,
  DEFAULT_GEMINI_LIVE_VOICE_NAME,
  doesAssistantTextClaimNoData,
  executeFamilyHealthLookup,
  GEMINI_LIVE_VOICE_MODEL,
  HEALTH_VOICE_TOOL_DECLARATIONS,
  mergeVoiceTranscriptFragment,
  resetValidatedLiveVoiceCache,
  resolveLookupTargetMember,
  resolveValidatedLiveVoiceName,
  sanitizeVoiceTranscriptText,
} from './healthVoiceAssistant';

const sampleMembers: FamilyMember[] = [
  { id: 'm1', name: 'Vũ Thị Tú Anh', role: 'Vợ', gender: 'female', birthDate: '1992-05-10', driveFolderId: 'd1', profileFileId: 'p1' },
  { id: 'm2', name: 'Nguyễn Văn Tuấn', role: 'Chồng', gender: 'male', birthDate: '1990-03-15', driveFolderId: 'd2', profileFileId: 'p2' },
];

const sampleProfiles: Record<string, HealthProfile> = {
  m1: {
    schemaVersion: 2,
    member: sampleMembers[0],
    timeline: [
      {
        id: 'f25b3622-b83c-4290-85d6-6e07917afb53',
        date: '2026-10-01',
        recordedAt: '2026-10-01T08:00:00.000Z',
        type: 'prescription',
        title: 'Đơn thuốc dạ dày',
        sourceFileId: 'src_1',
        sourceFileName: 'don_thuoc.jpg',
        facility: 'BV Đại học Y',
        doctorName: 'BS.CKII Vũ Ngọc Lâm',
        diagnoses: ['Viêm dạ dày HP dương tính'],
        medications: [{ name: 'Esomeprazol', dosage: '40mg', frequency: '2 lần/ngày' }],
        metrics: [],
      },
    ],
    sources: [],
    summary: { latestDiagnoses: ['Viêm dạ dày'], latestMetrics: {}, bloodType: 'O+' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-10-01T08:00:00.000Z',
  },
  m2: {
    schemaVersion: 2,
    member: sampleMembers[1],
    timeline: [
      {
        id: 'evt_bp_999',
        date: '2026-11-10',
        recordedAt: '2026-11-10T09:00:00.000Z',
        type: 'test_result',
        title: 'Đo huyết áp định kỳ',
        sourceFileId: 'src_2',
        sourceFileName: 'huyet_ap.jpg',
        diagnoses: ['Tăng huyết áp nhẹ'],
        medications: [],
        metrics: [{ name: 'Huyết áp', value: '142/88', unit: 'mmHg', status: 'warning_high' }],
      },
    ],
    sources: [],
    summary: { latestDiagnoses: ['Tăng huyết áp nhẹ'], latestMetrics: {} },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-11-10T09:00:00.000Z',
  },
};

describe('healthVoiceAssistant', () => {
  it('uses gemini-4-live, Pegasus northern male voice, and blocks on personal profile lookups', () => {
    expect(GEMINI_LIVE_VOICE_MODEL).toBe('gemini-4-live');
    expect(DEFAULT_GEMINI_LIVE_VOICE_NAME).toBe('Pegasus');
    expect(HEALTH_VOICE_TOOL_DECLARATIONS.length).toBe(2);
    expect(HEALTH_VOICE_TOOL_DECLARATIONS[0].behavior).toBe(Behavior.NON_BLOCKING);
    expect(HEALTH_VOICE_TOOL_DECLARATIONS[1].behavior).toBe(Behavior.BLOCKING);
  });

  it('builds voice system instruction with member profile, cross-member context, detail level, northern male voice, direct response rules, and no technical IDs', () => {
    const instruction = buildHealthVoiceSystemInstruction({
      memberName: 'Vũ Thị Tú Anh',
      profile: sampleProfiles.m1,
      history: [{ role: 'user', text: 'Gần đây tôi khám dạ dày [f25b3622-b83c-4290-85d6-6e07917afb53]' }],
      familyContexts: [{ memberName: 'Nguyễn Văn Tuấn', role: 'Chồng', profile: sampleProfiles.m2 }],
      detailLevel: 'concise',
    });

    expect(instruction).toContain('Vũ Thị Tú Anh');
    expect(instruction).toContain('Nguyễn Văn Tuấn');
    expect(instruction).toContain('GIỌNG MIỀN BẮC');
    expect(instruction).toContain('PEGASUS');
    expect(instruction).toContain('ĐI THẲNG VÀO NỘI DUNG CÂU TRẢ LỜI');
    expect(instruction).toContain('KHÔNG chào hỏi xã giao');
    expect(instruction).toContain('Mức CÔ ĐỌNG');
    expect(instruction).toContain('chờ kết quả công cụ rồi mới trả lời');
    expect(instruction).toContain('Ứng dụng hiển thị tiến trình và phát nhạc chờ khi tra cứu kéo dài');
    expect(instruction).toContain('không tạo thêm giọng đọc hệ thống');
    expect(instruction).toContain('currentHealthSnapshot');
    expect(instruction).toContain('không đọc cấu trúc JSON');
    expect(instruction).toContain('Esomeprazol');
    expect(instruction).not.toContain('f25b3622-b83c-4290-85d6-6e07917afb53');
    expect(instruction).not.toContain('evt_bp_999');
  });

  it('looks up cross-member records by name/topic and strips technical IDs', async () => {
    const result = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: sampleProfiles,
      selectedMemberId: 'm1',
      memberQuery: 'Hồ sơ của Tuấn',
      topic: 'huyết áp',
    });

    expect(result.found).toBe(true);
    expect(result.memberName).toBe('Nguyễn Văn Tuấn');
    expect(result.matchedTopicCount).toBe(1);
    const serialized = JSON.stringify(result);
    expect(serialized).toContain('142/88');
    expect(serialized).not.toContain('evt_bp_999');
    expect(result.events).toEqual([
      expect.objectContaining({
        sourceFileName: 'huyet_ap.jpg',
        metrics: [expect.objectContaining({
          name: 'Huyết áp',
          value: '142/88',
          unit: 'mmHg',
          status: 'warning_high',
        })],
      }),
    ]);
    expect(result).not.toHaveProperty('medicalHistory');
    expect(JSON.stringify(result).length).toBeLessThan(6_000);
  });

  it('uses a compact current snapshot for the initial voice context', () => {
    const compact = compactVoiceProfile(sampleProfiles.m1);
    const serialized = JSON.stringify(compact);

    expect(compact).toHaveProperty('currentHealthSnapshot');
    expect(serialized).toContain('Esomeprazol');
    expect(serialized).not.toContain('recentTimeline');
    expect(serialized.length).toBeLessThanOrEqual(4_000);
  });

  it('includes recorded menstrual cycles in voice context and personal-data lookup results', async () => {
    const cycleProfile: HealthProfile = {
      ...sampleProfiles.m1,
      cycles: [
        {
          id: 'cycle-older',
          startDate: '2026-11-08',
          flowLevel: 'medium',
          updatedAt: '2026-11-08T08:00:00.000Z',
        },
        {
          id: 'cycle-latest',
          startDate: '2026-12-03',
          flowLevel: 'medium',
          updatedAt: '2026-12-03T08:00:00.000Z',
        },
      ],
      cycleSettings: { defaultCycleLength: 25, defaultPeriodLength: 7 },
    };
    const voiceProfile = compactVoiceProfile(cycleProfile);
    const serializedVoiceContext = JSON.stringify(voiceProfile);
    const lookup = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: { ...sampleProfiles, m1: cycleProfile },
      selectedMemberId: 'm1',
      topic: 'Kỳ kinh gần nhất bắt đầu khi nào?',
      mode: 'voice',
    });

    expect(serializedVoiceContext).toContain('2026-12-03');
    expect(serializedVoiceContext).toContain('configured_default');
    expect(serializedVoiceContext.length).toBeLessThanOrEqual(4_000);
    expect(lookup.menstrualCycleContext).toMatchObject({
      lastPeriodStart: '2026-12-03',
      recordedCycleCount: 2,
      recentRecordedCycles: [
        { startDate: '2026-11-08', flowLevel: 'medium' },
        { startDate: '2026-12-03', flowLevel: 'medium' },
      ],
    });
  });

  it('keeps document source references for chat mode while voice returns only topic-relevant metrics', async () => {
    const profile = {
      ...sampleProfiles.m2,
      timeline: [{
        ...sampleProfiles.m2.timeline[0],
        sourceFileId: 'drive-source-private-id',
        additionalSources: [{ driveFileId: 'additional-private-id', fileName: 'ket-qua-xn.pdf' }],
        metrics: [
          { name: 'Huyết áp', value: '142/88', unit: 'mmHg', status: 'warning_high' },
          { name: 'Glucose', value: 5.2, unit: 'mmol/L', status: 'normal' },
        ],
      }],
    };

    const voice = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: { ...sampleProfiles, m2: profile },
      selectedMemberId: 'm2',
      topic: 'huyết áp',
      mode: 'voice',
    });
    const chat = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: { ...sampleProfiles, m2: profile },
      selectedMemberId: 'm2',
      topic: 'huyết áp',
      mode: 'chat',
    });

    expect(JSON.stringify(voice)).toContain('142/88');
    expect(JSON.stringify(voice)).not.toContain('Glucose');
    expect(JSON.stringify(voice)).not.toContain('drive-source-private-id');
    expect(JSON.stringify(chat)).toContain('drive-source-private-id');
    expect(JSON.stringify(chat)).toContain('additional-private-id');
    expect(JSON.stringify(chat)).toContain('ket-qua-xn.pdf');
  });

  it('bounds detailed chat lookup output while preserving a matched event source', async () => {
    const baseEvent = sampleProfiles.m2.timeline[0];
    const profile = {
      ...sampleProfiles.m2,
      medicalHistory: {
        surgeries: Array.from({ length: 10 }, () => ({
          procedure: 'Thủ thuật '.repeat(60),
          year: '2025',
          hospital: 'Bệnh viện '.repeat(60),
          notes: 'Ghi chú '.repeat(60),
        })),
        chronicConditions: Array.from({ length: 10 }, () => ({
          condition: 'Bệnh mạn tính '.repeat(60),
          diagnosedYear: '2020',
          status: 'monitored',
          details: 'Theo dõi '.repeat(60),
        })),
      },
      timeline: Array.from({ length: 8 }, (_, index) => ({
        ...baseEvent,
        id: `ferritin-${index}`,
        sourceFileId: `source-${index}`,
        sourceFileName: `ferritin-${index}.pdf`,
        title: 'Kết quả Ferritin',
        date: `2026-11-${String(index + 1).padStart(2, '0')}`,
        recordedAt: `2026-11-${String(index + 1).padStart(2, '0')}T08:00:00.000Z`,
        notes: 'Ghi chú xét nghiệm '.repeat(500),
        extractedData: { result: 'Ferritin thấp '.repeat(500) },
        metrics: [{ name: 'Ferritin', value: 8, unit: 'ng/mL', status: 'warning_low' }],
      })),
    };

    const result = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: { ...sampleProfiles, m2: profile },
      selectedMemberId: 'm2',
      topic: 'Ferritin bao nhiêu?',
      mode: 'chat',
    });
    const serialized = JSON.stringify(result);
    const events = result.events as Array<Record<string, unknown>>;

    expect(serialized.length).toBeLessThanOrEqual(28_000);
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((event) => String(event.sourceFileId).startsWith('source-'))).toBe(true);
  });

  it('returns OCR-only document findings through the voice lookup tool', async () => {
    const profile = {
      ...sampleProfiles.m1,
      sources: [{
        driveFileId: 'pathology-file-id',
        fileName: 'ket-qua-mo-benh-hoc.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-12-02T00:00:00.000Z',
        status: 'processed' as const,
        contentIndexPages: [
          'Kết luận: u tuyến ống, nghịch sản độ thấp; diện cắt chân không còn tổn thương.',
        ],
        contentIndexComplete: true,
      }],
    };

    const result = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: { ...sampleProfiles, m1: profile },
      selectedMemberId: 'm1',
      topic: 'u tuyến ống nghịch sản độ thấp',
    });

    expect(JSON.stringify(result)).toContain('u tuyến ống, nghịch sản độ thấp');
    expect(JSON.stringify(result)).toContain('ket-qua-mo-benh-hoc.pdf');
    expect(JSON.stringify(result)).not.toContain('pathology-file-id');
  });

  it('does not silently use the selected member when an explicit cross-member lookup fails', async () => {
    const result = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: sampleProfiles,
      selectedMemberId: 'm1',
      memberQuery: 'Người không có trong gia đình',
      topic: 'huyết áp',
    });

    expect(result).toMatchObject({
      found: false,
      reason: expect.stringContaining('Không xác định được thành viên'),
    });
  });

  it('sanitizes UUIDs and merges live transcript chunks smoothly', () => {
    expect(
      sanitizeVoiceTranscriptText('Đơn thuốc [f25b3622-b83c-4290-85d6-6e07917afb53] gồm Esomeprazol.'),
    ).toBe('Đơn thuốc gồm Esomeprazol.');

    let merged = '';
    merged = mergeVoiceTranscriptFragment(merged, 'Xin chào');
    merged = mergeVoiceTranscriptFragment(merged, 'bạn cần hỏi gì?');
    expect(merged).toBe('Xin chào bạn cần hỏi gì?');
    expect(mergeVoiceTranscriptFragment('Xin chào', 'Xin chào bác sĩ')).toBe('Xin chào bác sĩ');
  });

  it('caps large multi-member health profiles so systemInstruction stays well below 65K TPM', () => {
    const denseMetrics = Array.from({ length: 80 }, (_, idx) => ({
      name: `Chỉ số xét nghiệm ${idx}`,
      value: `${100 + idx}`,
      unit: 'mg/dL',
      status: idx % 10 === 0 ? 'warning_high' : 'normal',
      refRange: '50 - 150',
    }));
    const denseEvents = Array.from({ length: 12 }, (_, idx) => ({
      id: `evt_${idx}`,
      date: `2026-0${(idx % 9) + 1}-15`,
      recordedAt: '2026-01-15T08:00:00.000Z',
      type: 'comprehensive_exam' as const,
      title: `Khám tổng quát định kỳ lần ${idx + 1}`,
      sourceFileId: `s_${idx}`,
      sourceFileName: `doc_${idx}.pdf`,
      diagnoses: ['Theo dõi sức khỏe định kỳ'],
      medications: [{ name: 'Vitamin D3', dosage: '1000 IU' }],
      metrics: denseMetrics,
      extractedData: Object.fromEntries(Array.from({ length: 40 }, (_, k) => [`field_${k}`, `value_${k}`])),
    }));
    const denseProfile: HealthProfile = {
      ...sampleProfiles.m1,
      timeline: denseEvents,
    };

    const instruction = buildHealthVoiceSystemInstruction({
      memberName: 'Vũ Thị Tú Anh',
      profile: denseProfile,
      history: [],
      familyContexts: Array.from({ length: 4 }, (_, idx) => ({
        memberName: `Thành viên ${idx + 1}`,
        profile: denseProfile,
      })),
      detailLevel: 'balanced',
    });

    expect(instruction.length).toBeLessThan(28_000);
  });

  it('includes today medication schedule and follow-up overview inside the 4K voice context budget', () => {
    const profileWithSchedule: HealthProfile = {
      ...sampleProfiles.m1,
      timeline: [
        {
          ...sampleProfiles.m1.timeline[0],
          nextFollowUp: '2026-12-20',
        },
      ],
    };
    const compact = compactVoiceProfile(profileWithSchedule);
    const serialized = JSON.stringify(compact);
    expect(compact).toHaveProperty('voiceOverview');
    expect(serialized).toContain('2026-12-20');
    expect(serialized.length).toBeLessThanOrEqual(4_000);
  });

  it('validates Pegasus against prebuilt voices catalog and caches fallback cleanly', async () => {
    resetValidatedLiveVoiceCache();
    const listMock = vi.fn().mockResolvedValue({
      voices: [
        { id: 'Pegasus', display_name: 'Pegasus', gender: 'male' },
        { id: 'Charon', display_name: 'Charon', gender: 'male' },
      ],
    });
    const resolvedPegasus = await resolveValidatedLiveVoiceName({ voices: { list: listMock } } as never);
    expect(resolvedPegasus).toBe('Pegasus');
    // Cached hit avoids duplicate RPC
    expect(await resolveValidatedLiveVoiceName({ voices: { list: listMock } } as never)).toBe('Pegasus');
    expect(listMock).toHaveBeenCalledTimes(1);

    resetValidatedLiveVoiceCache();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fallbackListMock = vi.fn().mockResolvedValue({
      voices: [
        { id: 'Aoede', display_name: 'Aoede', gender: 'female' },
        { id: 'Charon', display_name: 'Charon', gender: 'male' },
      ],
    });
    const fallbackVoice = await resolveValidatedLiveVoiceName({ voices: { list: fallbackListMock } } as never);
    expect(fallbackVoice).toBe('Charon');
    warnSpy.mockRestore();
  });

  it('retains menstrualCycleContext inside 4K voice budget even when snapshot data is dense', async () => {
    const heavySnapshotEvents = Array.from({ length: 12 }, (_, idx) => ({
      id: `evt_dense_${idx}`,
      date: `2026-11-${String(idx + 10).padStart(2, '0')}`,
      recordedAt: '2026-11-20T08:00:00.000Z',
      type: 'comprehensive_exam' as const,
      title: `Khám tổng quát chuyên sâu rất dài lần thứ ${idx + 1}`,
      sourceFileId: `src_dense_${idx}`,
      sourceFileName: `kham_tong_quat_${idx}.pdf`,
      diagnoses: [
        `Chẩn đoán chi tiết kéo dài số ${idx + 1} về chuyển hóa và tuyến giáp cần theo dõi lâu dài`,
      ],
      medications: Array.from({ length: 8 }, (__, medIdx) => ({
        name: `Thuốc điều trị phối hợp dài số ${medIdx + 1}`,
        dosage: '500mg',
        frequency: '2 lần/ngày',
        timing: 'Sau ăn sáng và tối',
        instructions: 'Uống nguyên viên với nhiều nước theo đúng hướng dẫn',
      })),
      metrics: Array.from({ length: 10 }, (__, metricIdx) => ({
        name: `Chỉ số sinh hóa bất thường mức độ nhẹ ${metricIdx + 1}`,
        value: `${150 + metricIdx}`,
        unit: 'mg/dL',
        status: 'warning_high' as const,
        refRange: '70 - 110 mg/dL',
      })),
      recommendations: [
        'Tái khám định kỳ sau 3 tháng để kiểm tra lại toàn bộ chỉ số huyết học và sinh hóa.',
        'Duy trì chế độ ăn cân bằng, giảm tinh bột tinh chế và tăng cường vận động.',
      ],
    }));

    const denseCycleProfile: HealthProfile = {
      ...sampleProfiles.m1,
      medicalHistory: {
        chronicConditions: Array.from({ length: 6 }, (_, idx) => ({
          condition: `Tình trạng theo dõi mạn tính chi tiết số ${idx + 1}`,
          diagnosedYear: '2022',
          status: 'monitored',
        })),
        surgeries: [],
      },
      timeline: heavySnapshotEvents,
      cycles: [
        {
          id: 'c-1',
          startDate: '2026-11-05',
          endDate: '2026-11-09',
          flowLevel: 'medium',
          updatedAt: '2026-11-09T08:00:00.000Z',
        },
        {
          id: 'c-2',
          startDate: '2026-12-03',
          endDate: '2026-12-07',
          flowLevel: 'medium',
          updatedAt: '2026-12-07T08:00:00.000Z',
        },
      ],
    };

    const compacted = compactVoiceProfile(denseCycleProfile);
    const serialized = JSON.stringify(compacted);
    expect(serialized.length).toBeLessThanOrEqual(4_000);
    expect(compacted).toHaveProperty('menstrualCycleContext');
    expect(serialized).toContain('2026-12-03');

    const instruction = buildHealthVoiceSystemInstruction({
      memberName: 'Vũ Thị Tú Anh',
      profile: denseCycleProfile,
      history: [],
      familyContexts: [],
      detailLevel: 'balanced',
    });
    expect(instruction).toContain('2026-12-03');
    expect(instruction).toContain('TUYỆT ĐỐI KHÔNG nói "chưa có dữ liệu"');

    // When asking about menstrual health while viewing male member without memberQuery,
    // lookupFamilyHealthDetails surfaces other family member cycle data instead of returning empty.
    const crossFallback = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: { ...sampleProfiles, m1: denseCycleProfile },
      selectedMemberId: 'm2',
      topic: 'Sức khỏe kinh nguyệt thế nào?',
      mode: 'voice',
    });
    expect(crossFallback.otherFamilyMenstrualMatches).toEqual([
      expect.objectContaining({
        memberName: 'Vũ Thị Tú Anh',
        menstrualCycleContext: expect.objectContaining({
          lastPeriodStart: '2026-12-03',
        }),
      }),
    ]);
  });

  it('includes recordCoverage inside compactVoiceProfile and performs exhaustive fallback lookup across timeline, medical history, catalogs, and other members', async () => {
    const profileWithHistoryAndDocs: HealthProfile = {
      ...sampleProfiles.m1,
      medicalHistory: {
        chronicConditions: [
          { condition: 'Viêm mũi dị ứng theo mùa', diagnosedYear: '2021', status: 'monitored' },
        ],
        surgeries: [{ procedure: 'Cắt ruột thừa nội soi', year: '2018', hospital: 'BV Bạch Mai' }],
      },
      sources: [
        {
          driveFileId: 'doc_unindexed_1',
          fileName: 'sieu_am_tuyen_giap_2025.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2025-12-01T00:00:00.000Z',
          status: 'processed',
        },
      ],
    };

    const compacted = compactVoiceProfile(profileWithHistoryAndDocs);
    expect(compacted).toHaveProperty('recordCoverage', {
      timelineEventCount: 1,
      documentSourceCount: 1,
      ocrIndexedDocumentCount: 0,
      unindexedDocumentCount: 1,
      recordedCycleCount: 0,
      hasMedicalHistory: true,
    });
    expect(JSON.stringify(compacted).length).toBeLessThanOrEqual(4_000);

    // Asking an unmatched topic triggers exhaustive fallback catalogs, recent events, medicalHistory & cross-member search
    const fallbackVoice = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: { ...sampleProfiles, m1: profileWithHistoryAndDocs },
      selectedMemberId: 'm1',
      topic: 'Huyết áp của Tuấn hiện tại bao nhiêu?',
      mode: 'voice',
    });

    expect(fallbackVoice.searchAudit).toMatchObject({
      exhaustiveSearchCompleted: true,
      checkedTimelineEvents: 1,
      checkedDocumentSources: 1,
      unindexedDocumentCount: 1,
      checkedMedicalHistory: true,
    });
    expect(fallbackVoice).toHaveProperty('medicalHistory');
    expect(fallbackVoice).toHaveProperty('recentEventsFallback');
    expect(fallbackVoice).toHaveProperty('timelineCatalog');
    expect(fallbackVoice).toHaveProperty('documentCatalog');
    expect(fallbackVoice).toHaveProperty('otherFamilyMatches');
    expect(JSON.stringify(fallbackVoice).length).toBeLessThan(6_000);
  });

  it('detects missing-data claims accurately and builds voice recovery prompt with lookup payload', () => {
    expect(doesAssistantTextClaimNoData('Hiện tại hồ sơ chưa có dữ liệu về chỉ số này.')).toBe(true);
    expect(doesAssistantTextClaimNoData('Hồ sơ không ghi nhận thông tin chu kỳ kinh nguyệt.')).toBe(true);
    expect(doesAssistantTextClaimNoData('Không tìm thấy kết quả xét nghiệm máu gần đây.')).toBe(true);
    expect(doesAssistantTextClaimNoData('Chưa thấy dữ liệu huyết áp ở mức bất thường, hiện đang ổn định 120/80 mmHg.')).toBe(true);
    expect(doesAssistantTextClaimNoData('Kỳ kinh gần nhất bắt đầu ngày 03/12/2026 và huyết áp 120/80 mmHg.')).toBe(false);

    const prompt = buildVoiceLookupRecoveryPrompt('Kỳ kinh gần nhất khi nào?', {
      found: true,
      memberName: 'Vũ Thị Tú Anh',
      menstrualCycleContext: { lastPeriodStart: '2026-12-03' },
    });
    expect(prompt).toContain('Kỳ kinh gần nhất khi nào?');
    expect(prompt).toContain('2026-12-03');
    expect(prompt).toContain('lookupFamilyHealthDetails');
  });

  it('retains matched historical events/evidence when recent snapshot is heavy and resolves STT/generic member queries', async () => {
    const denseRecentSnapshotProfile: HealthProfile = {
      ...sampleProfiles.m1,
      timeline: [
        {
          id: 'gi-latest-1',
          date: '2026-12-04',
          recordedAt: '2026-12-04T08:00:00.000Z',
          type: 'prescription',
          title: 'Khám tiêu hóa và điều trị H.pylori rất dài với nhiều đơn thuốc',
          sourceFileId: 's-gi-1',
          sourceFileName: 'don_thuoc_gi.pdf',
          diagnoses: Array.from({ length: 6 }, (_, i) => `Viêm dạ dày tá tràng có chuyển sản ruột mã K29.${i} cần theo dõi`),
          medications: Array.from({ length: 6 }, (_, i) => ({
            name: `Thuốc phác đồ tiệt trừ H.pylori số ${i + 1}`,
            dosage: '500mg uống 2 lần mỗi ngày',
            frequency: 'Sáng và tối sau ăn 30 phút',
            duration: '14 ngày liên tục',
            instructions: 'Không tự ý ngưng thuốc giữa chừng kể cả khi hết triệu chứng',
          })),
          metrics: Array.from({ length: 6 }, (_, i) => ({
            name: `Men gan AST/ALT bất thường số ${i + 1}`,
            value: 85 + i,
            unit: 'U/L',
            status: 'warning_high',
            refRange: '10 - 35 U/L',
          })),
          recommendations: [
            'Nội soi kiểm tra lại sau 6 tháng điều trị diệt HP để đánh giá lành niêm mạc.',
          ],
        },
        {
          id: 'breast-2024-surgery',
          date: '2024-06-06',
          recordedAt: '2024-06-06T08:00:00.000Z',
          type: 'discharge',
          title: 'Mổ vú',
          sourceFileId: 's-breast-1',
          sourceFileName: 'giay-ra-vien-mo-vu.pdf',
          diagnoses: ['Ung thư vú phải cTisN0M0 (C50)', 'Ung thư biểu mô ống tại chỗ độ 2'],
          medications: [],
          metrics: [],
          hospitalization: {
            surgicalNotes: 'Phẫu thuật cắt tuyến vú phải bảo tồn da và tái tạo tức thì.',
          },
        },
        {
          id: 'breast-2026-followup',
          date: '2026-09-21',
          recordedAt: '2026-09-21T08:00:00.000Z',
          type: 'medical_report',
          title: 'Tái khám vú',
          sourceFileId: 's-breast-2',
          sourceFileName: 'tai-kham-vu-210926.pdf',
          diagnoses: ['Ung thư vú phải pTisN0M0 đã mổ tái tạo (C50.9)'],
          medications: [],
          metrics: [],
        },
      ],
      sources: [
        {
          driveFileId: 's-breast-1',
          fileName: 'giay-ra-vien-mo-vu.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2024-06-07T00:00:00.000Z',
          status: 'processed',
          contentIndexPages: ['Chẩn đoán ra viện: Ung thư vú phải cTisN0M0, đã phẫu thuật cắt tuyến vú tái tạo.'],
          contentIndexComplete: true,
        },
      ],
    };

    const voiceLookup = await executeFamilyHealthLookup({
      members: sampleMembers,
      profiles: { ...sampleProfiles, m1: denseRecentSnapshotProfile },
      selectedMemberId: 'm1',
      topic: 'ung thư vú',
      mode: 'voice',
    });

    expect(voiceLookup.found).toBe(true);
    expect(JSON.stringify(voiceLookup).length).toBeLessThan(5_800);
    expect((voiceLookup.events as unknown[]).length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(voiceLookup.events)).toContain('Ung thư vú');
    expect((voiceLookup.evidence as unknown[]).length).toBeGreaterThanOrEqual(1);

    const recovery = buildVoiceLookupRecoveryPrompt('ung thư vú', {
      ...voiceLookup,
      currentHealthSnapshot: { large: 'x'.repeat(5_000) },
    });
    expect(recovery.length).toBeLessThan(7_200);
    expect(recovery).toContain('searchAudit');
    expect(recovery).toContain('Ung thư vú');

    expect(resolveLookupTargetMember('Vũ Thị Thu Anh', sampleMembers, 'm2')?.id).toBe('m1');
    expect(resolveLookupTargetMember('bệnh nhân', sampleMembers, 'm1')?.id).toBe('m1');
    expect(resolveLookupTargetMember('Người không có trong gia đình', sampleMembers, 'm1')).toBeUndefined();
  });
});
