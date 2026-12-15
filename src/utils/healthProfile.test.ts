import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthEvent, HealthProfile } from '../types';
import {
  addHealthSource,
  auditProfileAnomalies,
  canDeleteRawSource,
  createHealthProfile,
  digitizeHealthSource,
  excludeDeletedFamilyMembers,
  mergeDuplicateMemberProfiles,
  mergeFamilyMemberTombstones,
  mergeFamilyMembers,
  mergeHealthProfiles,
  mergeHealthSourceContributions,
  normalizeProfileSources,
  parseHealthProfile,
  isNarrativeSummaryCurrent,
  removeHealthSource,
  removeHealthSourceContribution,
  sanitizeMedicationLogs,
  summarizeTimeline,
  updateTimelineEventInProfile,
} from './healthProfile';
import { extractEventReviewAlerts } from '../components/TimelineEventEditModal';
import { createNarrativeSummarySourceSnapshot } from './deepDiveDataPrep';
import { mergeHealthEvents } from './deduplicationService';

const member: FamilyMember = {
  id: 'member-1',
  name: 'Mẹ',
  role: 'mother',
  driveFolderId: 'raw-folder',
  profileFileId: 'profile-file',
};

const event: HealthEvent = {
  id: 'event-1',
  sourceFileId: 'source-1',
  sourceFileName: 'lab.pdf',
  type: 'test_result',
  title: 'Xét nghiệm máu',
  date: '2026-03-10',
  diagnoses: ['Thiếu máu'],
  medications: [],
  metrics: [{ name: 'Hemoglobin', standardKey: 'HGB', value: 12, unit: 'g/dL' }],
  recordedAt: '2026-03-10T09:00:00.000Z',
};

describe('health profile', () => {
  it('retains the OCR document issue date in the saved profile JSON', () => {
    const profile = createHealthProfile(member);
    profile.timeline = [{ ...event, documentIssuedDate: '2026-03-11' }];

    const parsed = parseHealthProfile(JSON.parse(JSON.stringify(profile)), member);

    expect(parsed.timeline[0].documentIssuedDate).toBe('2026-03-11');
  });

  it('applies member updates while retaining members added concurrently on another device', () => {
    const updatedMember = { ...member, name: 'Mẹ mới', email: 'me@example.com', avatarUrl: 'avatar.png' };
    const remotelyUpdatedMember = { ...member, gender: 'female' as const };
    const concurrentMember = { ...member, id: 'member-2', name: 'Bố' };

    expect(mergeFamilyMembers(
      [remotelyUpdatedMember, concurrentMember],
      [updatedMember],
      [member],
    )).toEqual([
      { ...updatedMember, gender: 'female' },
      concurrentMember,
    ]);
  });

  it('rejects concurrent edits to the same member field instead of last-write-wins', () => {
    const firstEdit = { ...member, name: 'Mẹ thiết bị A' };
    const secondEdit = { ...member, name: 'Mẹ thiết bị B' };
    expect(() => mergeFamilyMembers([firstEdit], [secondEdit], [member]))
      .toThrow('đã được sửa trên nhiều thiết bị');
  });

  it('keeps deletion tombstones and prevents stale member snapshots from restoring a deleted profile', () => {
    const tombstones = mergeFamilyMemberTombstones(
      [{ memberId: 'member-2', deletedAt: '2026-03-10T10:00:00.000Z' }],
      [{ memberId: 'member-2', deletedAt: '2026-03-10T11:00:00.000Z' }],
    );
    const staleAndCurrent = mergeFamilyMembers(
      [member],
      [member, { ...member, id: 'member-2', name: 'Bố' }],
    );

    expect(excludeDeletedFamilyMembers(staleAndCurrent, tombstones).map(({ id }) => id))
      .toEqual(['member-1']);
    expect(mergeFamilyMemberTombstones(
      tombstones,
      [{ memberId: 'member-2', deletedAt: '2026-03-10T12:00:00.000Z' }],
    ).find((item) => item.memberId === 'member-2')?.deletedAt)
      .toBe('2026-03-10T12:00:00.000Z');
  });

  it('keeps uploaded originals ineligible for deletion until a linked event is digitized', () => {
    let profile = createHealthProfile(member);
    profile = addHealthSource(profile, {
      driveFileId: 'source-1',
      fileName: 'lab.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'pending',
    });

    expect(canDeleteRawSource(profile, 'source-1')).toBe(false);
    profile = digitizeHealthSource(profile, event, '2026-03-10T09:05:00.000Z');
    expect(canDeleteRawSource(profile, 'source-1')).toBe(true);
    expect(profile.sources[0].digitizedAt).toBe('2026-03-10T09:05:00.000Z');
  });

  it('deletes only the source while preserving its linked timeline event when requested', () => {
    const contribution = {
      fileName: 'lab-copy.pdf',
      fileHash: 'a'.repeat(64),
      hashAlgorithm: 'sha256' as const,
      uploadedAt: '2026-03-10T08:30:00.000Z',
      disposition: 'duplicate' as const,
      sourceDriveFileId: 'source-1',
    };
    const source = {
      driveFileId: 'source-1',
      fileName: 'lab.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      digitizedAt: '2026-03-10T09:00:00.000Z',
      sourceContributions: [contribution],
    };
    const canonicalSource = {
      driveFileId: 'source-main',
      fileName: 'lab-main.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      sourceContributions: [contribution],
    };
    const profile = {
      ...createHealthProfile(member, '2026-03-10T09:00:00.000Z'),
      sources: [source, canonicalSource],
      timeline: [event],
      timelineUpdatedAt: '2026-03-10T09:00:00.000Z',
    };

    const updated = removeHealthSource(
      profile,
      'source-1',
      false,
      '2026-03-11T09:00:00.000Z',
    );

    expect(updated.sources).toHaveLength(1);
    expect(updated.sources[0].driveFileId).toBe('source-main');
    expect(updated.sources[0].sourceContributions).toBeUndefined();
    expect(updated.timeline).toEqual(profile.timeline);
    expect(updated.timelineUpdatedAt).toBe(profile.timelineUpdatedAt);
    expect(updated.deletedSources).toContainEqual({
      id: 'source-1',
      deletedAt: '2026-03-11T09:00:00.000Z',
    });
  });

  it('removes a preflight-absorbed contribution without changing the event or canonical source', () => {
    const contribution = {
      fileName: 'summary-scan.jpg',
      fileHash: 'b'.repeat(64),
      hashAlgorithm: 'sha256' as const,
      uploadedAt: '2026-03-10T08:30:00.000Z',
      disposition: 'included' as const,
      mergedIntoEventId: 'event-1',
    };
    const canonicalSource = {
      driveFileId: 'source-main',
      fileName: 'lab-main.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      sourceContributions: [contribution],
    };
    const profile = {
      ...createHealthProfile(member, '2026-03-10T09:00:00.000Z'),
      sources: [canonicalSource],
      timeline: [event],
    };

    const updated = removeHealthSourceContribution(
      profile,
      canonicalSource.driveFileId,
      contribution,
      '2026-03-11T09:00:00.000Z',
    );

    expect(updated.sources[0].sourceContributions).toBeUndefined();
    expect(updated.timeline).toEqual(profile.timeline);
  });

  it('keeps manually dismissed contributions removed when merging stale profiles and allows a newer OCR', () => {
    const contribution = {
      fileName: 'duplicate.pdf',
      fileHash: 'c'.repeat(64),
      hashAlgorithm: 'sha256' as const,
      uploadedAt: '2026-03-10T08:30:00.000Z',
      ocrCompletedAt: '2026-03-10T09:00:00.000Z',
      disposition: 'duplicate' as const,
    };
    const canonicalSource = {
      driveFileId: 'source-main',
      fileName: 'lab-main.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      sourceContributions: [contribution],
    };
    const profile = {
      ...createHealthProfile(member, '2026-03-10T09:00:00.000Z'),
      sources: [canonicalSource],
      timeline: [event],
    };
    const dismissed = removeHealthSourceContribution(
      profile,
      canonicalSource.driveFileId,
      contribution,
      '2026-03-10T09:30:00.000Z',
    );

    const merged = mergeHealthProfiles(profile, dismissed, '2026-03-10T09:31:00.000Z');
    expect(merged.sources[0].sourceContributions).toBeUndefined();
    expect(merged.deletedSourceContributions).toEqual([{
      id: 'source-contribution:hash:sha256:' + 'c'.repeat(64),
      deletedAt: '2026-03-10T09:30:00.000Z',
    }]);
    expect(parseHealthProfile(merged, member).sources[0].sourceContributions).toBeUndefined();

    const newerContribution = {
      ...contribution,
      uploadedAt: '2026-03-10T10:00:00.000Z',
      ocrCompletedAt: '2026-03-10T10:05:00.000Z',
    };
    const restored = mergeHealthProfiles(dismissed, {
      ...profile,
      sources: [{ ...canonicalSource, sourceContributions: [newerContribution] }],
    }, '2026-03-10T10:06:00.000Z');
    expect(restored.sources[0].sourceContributions).toEqual([newerContribution]);
    expect(restored.deletedSourceContributions).toBeUndefined();
  });

  it('repairs missing event source links from persisted merged-source metadata', () => {
    const canonicalSource = {
      driveFileId: 'source-main',
      fileName: 'lab-main.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      digitizedAt: '2026-03-10T09:00:00.000Z',
    };
    const mergedSource = {
      driveFileId: 'source-merged',
      fileName: 'lab-scan.jpg',
      mimeType: 'image/jpeg',
      uploadedAt: '2026-03-10T08:30:00.000Z',
      status: 'processed' as const,
      digitizedAt: '2026-03-10T09:30:00.000Z',
      rawDeletedAt: '2026-03-10T10:00:00.000Z',
      mergedIntoFileId: canonicalSource.driveFileId,
    };
    const parsed = parseHealthProfile(
      {
        ...createHealthProfile(member),
        sources: [canonicalSource, mergedSource],
        timeline: [{ ...event, sourceFileId: canonicalSource.driveFileId, sourceFileName: canonicalSource.fileName }],
      },
      member,
    );

    expect(parsed.timeline[0].additionalSources).toContainEqual({
      driveFileId: mergedSource.driveFileId,
      fileName: mergedSource.fileName,
    });
  });

  it('deletes linked timeline events only when source deletion explicitly includes them', () => {
    const source = {
      driveFileId: 'source-1',
      fileName: 'lab.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      digitizedAt: '2026-03-10T09:00:00.000Z',
    };
    const linkedAsAdditional = {
      ...event,
      id: 'event-2',
      sourceFileId: 'other-source',
      additionalSources: [{ driveFileId: 'source-1', fileName: 'lab.pdf' }],
    };
    const profile = {
      ...createHealthProfile(member, '2026-03-10T09:00:00.000Z'),
      sources: [source],
      timeline: [event, linkedAsAdditional],
    };

    const updated = removeHealthSource(
      profile,
      'source-1',
      true,
      '2026-03-11T09:00:00.000Z',
    );

    expect(updated.sources).toEqual([]);
    expect(updated.timeline).toEqual([]);
    expect(updated.deletedEvents).toEqual([
      { id: 'event-1', deletedAt: '2026-03-11T09:00:00.000Z' },
      { id: 'event-2', deletedAt: '2026-03-11T09:00:00.000Z' },
    ]);
  });

  it('preserves unresolved-subject state until the source is assigned and digitized', () => {
    const profile = parseHealthProfile({
      sources: [{
        driveFileId: 'source-1',
        fileName: 'unknown-patient.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-03-10T08:00:00.000Z',
        status: 'pending',
        subjectStatus: 'unresolved',
      }],
    }, member);

    expect(profile.timeline).toEqual([]);
    expect(profile.sources[0].subjectStatus).toBe('unresolved');

    const assignedProfile = digitizeHealthSource(profile, event, '2026-03-10T09:05:00.000Z');
    expect(assignedProfile.sources[0].subjectStatus).toBeUndefined();
    expect(assignedProfile.sources[0].status).toBe('processed');
  });

  it('preserves the narrative summary timestamp when loading a profile JSON', () => {
    const profile = parseHealthProfile({
      timeline: [event],
      summary: {
        latestDiagnoses: [],
        latestMetrics: {},
        narrative: 'Summary from the latest OCR batch',
        narrativeUpdatedAt: '2026-03-10T10:00:00.000Z',
      },
    }, member);

    expect(profile.summary.narrativeUpdatedAt).toBe('2026-03-10T10:00:00.000Z');
  });

  it('merges unresolved-subject state from another device', () => {
    const base = createHealthProfile(member);
    const source = {
      driveFileId: 'source-1',
      fileName: 'unknown-patient.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'pending' as const,
    };
    const merged = mergeHealthProfiles(
      { ...base, sources: [source] },
      { ...base, sources: [{ ...source, subjectStatus: 'unresolved' }] },
    );

    expect(merged.sources[0].subjectStatus).toBe('unresolved');
  });

  it('keeps comprehensive and imaging event types and extracted document details after reload', () => {
    const profile = parseHealthProfile({
      timeline: [
        {
          ...event,
          id: 'checkup-event',
          sourceFileName: 'kham-suc-khoe.pdf',
          type: 'test_result',
          title: 'Khám sức khỏe định kỳ',
          doctorName: 'Bác sĩ Nguyễn Văn A',
          customCategory: 'Khám đoàn thể',
          physicalExam: { height_cm: 170, classification: 'Loại I' },
        },
        {
          ...event,
          id: 'imaging-event',
          sourceFileName: 'sieu-am.pdf',
          type: 'imaging',
          title: 'Siêu âm ổ bụng',
          imagingResults: [{ modality: 'Siêu âm', findings: '', conclusion: 'Bình thường.' }],
        },
      ],
    }, member);

    expect(profile.timeline.map((item) => item.type)).toEqual(['comprehensive_exam', 'imaging']);
    expect(profile.timeline[0].doctorName).toBe('Bác sĩ Nguyễn Văn A');
    expect(profile.timeline[0].physicalExam?.classification).toBe('Loại I');
    expect(profile.timeline[1].imagingResults?.[0].conclusion).toBe('Bình thường.');
  });

  it('merges timeline and sources without dropping existing events', () => {
    const first = createHealthProfile(member, '2026-01-01T00:00:00.000Z');
    const original = {
      ...first,
      timeline: [{ ...event, id: 'older', date: '2025-01-01' }],
    };
    const update = {
      ...first,
      timeline: [event],
      sources: [{
        driveFileId: 'source-1',
        fileName: 'lab.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-03-10T08:00:00.000Z',
        status: 'processed' as const,
        digitizedAt: '2026-03-10T09:05:00.000Z',
      }],
    };

    const merged = mergeHealthProfiles(original, update, '2026-03-10T10:00:00.000Z');

    expect(merged.timeline.map((item) => item.id)).toEqual(['older', 'event-1']);
    expect(merged.sources[0].status).toBe('processed');
    expect(merged.summary.latestMetrics.HGB.value).toBe(12);
  });

  it('preserves independent events added on two devices', () => {
    const base = createHealthProfile(member);
    const firstDevice = { ...base, timeline: [{ ...event, id: 'event-device-a' }] };
    const secondDevice = {
      ...base,
      timeline: [{ ...event, id: 'event-device-b', title: 'Tái khám' }],
    };

    const merged = mergeHealthProfiles(firstDevice, secondDevice);

    expect(merged.timeline.map((item) => item.id).sort()).toEqual(['event-device-a', 'event-device-b']);
  });

  it('merges the same event idempotently when only its recorded timestamp differs', () => {
    const base = createHealthProfile(member);
    const firstCopy = { ...base, timeline: [{ ...event, id: 'shared-event' }] };
    const secondCopy = {
      ...base,
      timeline: [{ ...event, id: 'shared-event', recordedAt: '2026-03-10T09:10:00.000Z' }],
    };

    const merged = mergeHealthProfiles(firstCopy, secondCopy);

    expect(merged.timeline).toHaveLength(1);
    expect(merged.timeline[0].recordedAt).toBe('2026-03-10T09:10:00.000Z');
  });

  it('merges contents intelligently for the same event id when timestamps are equal', () => {
    const base = createHealthProfile(member);
    const firstCopy = {
      ...base,
      timeline: [{ ...event, id: 'shared-event', diagnoses: ['Viêm họng'] }],
    };
    const secondCopy = {
      ...base,
      timeline: [{ ...event, id: 'shared-event', diagnoses: ['Viêm phế quản'], title: 'Kết quả đã bổ sung' }],
    };

    const merged = mergeHealthProfiles(firstCopy, secondCopy);
    expect(merged.timeline).toHaveLength(1);
    expect(merged.timeline[0].diagnoses).toContain('Viêm họng');
    expect(merged.timeline[0].diagnoses).toContain('Viêm phế quản');
  });

  it('updates conflicting event with newer recorded timestamp (Last-Write-Wins)', () => {
    const base = createHealthProfile(member);
    const firstCopy = {
      ...base,
      timeline: [{ ...event, id: 'shared-event', title: 'Bản cũ', recordedAt: '2026-03-10T08:00:00.000Z' }],
    };
    const secondCopy = {
      ...base,
      timeline: [{
        ...event,
        id: 'shared-event',
        title: 'Bản mới đã chỉnh sửa',
        recordedAt: '2027-01-01T10:00:00.000Z',
      }],
    };

    const merged = mergeHealthProfiles(firstCopy, secondCopy);
    expect(merged.timeline).toHaveLength(1);
    expect(merged.timeline[0].title).toBe('Bản mới đã chỉnh sửa');
    expect(merged.timeline[0].recordedAt).toBe('2027-01-01T10:00:00.000Z');
  });

  it('rejects digitization without a title or a valid source', () => {
    const profile = createHealthProfile(member);
    expect(() => digitizeHealthSource(profile, event)).toThrow('Không tìm thấy tài liệu gốc');

    const staged = addHealthSource(profile, {
      driveFileId: 'source-1',
      fileName: 'lab.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'pending',
    });
    expect(() => digitizeHealthSource(staged, { ...event, title: ' ' })).toThrow('Cần nhập tiêu đề');
  });

  it('rejects malformed health events instead of loading partial data as a valid profile', () => {
    const profile = createHealthProfile(member);
    expect(() =>
      parseHealthProfile(
        { ...profile, timeline: [{ ...event, metrics: 'not-an-array' }] },
        member,
      ),
    ).toThrow('sự kiện thiếu trường bắt buộc');
  });

  it('preserves health events with an unknown date without assigning the current date', () => {
    const profile = createHealthProfile(member);
    const parsed = parseHealthProfile(
      { ...profile, timeline: [{ ...event, date: '' }] },
      member,
    );
    expect(parsed.timeline[0].date).toBe('');
    expect(parsed.summary.latestEventDate).toBeUndefined();
  });

  it('rejects malformed source records', () => {
    const profile = createHealthProfile(member);
    expect(() =>
      parseHealthProfile({ ...profile, sources: [{ driveFileId: 'source-1' }] }, member),
    ).toThrow('tài liệu nguồn thiếu trường bắt buộc');
  });

  it('preserves sourceContributions and mergedInto provenance metadata on parse and merge', () => {
    const canonicalSource = {
      driveFileId: 'source-main',
      fileName: 'tuanta 2026.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      sourceContributions: [
        {
          fileName: 'Xet nghiem mau 2026 tuanta.pdf',
          fileHash: 'a'.repeat(64),
          originalFileHash: 'b'.repeat(64),
          hashAlgorithm: 'sha256' as const,
          uploadedAt: '2026-03-10T08:05:00.000Z',
          disposition: 'included' as const,
          reason: 'Nội dung nằm trọn trong tài liệu đầy đủ hơn',
          fileSize: 338503,
          totalPages: 3,
          mergedIntoEventId: 'event-1',
        },
      ],
    };
    const mergedSource = {
      driveFileId: 'source-dup',
      fileName: 'Xet nghiem mau 2025 tuanta.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:02:00.000Z',
      status: 'processed' as const,
      rawDeletedAt: '2026-03-10T08:06:00.000Z',
      mergedIntoFileId: 'source-main',
      mergedIntoFileName: 'tuanta 2026.pdf',
      mergedDisposition: 'included' as const,
      mergedReason: 'Nội dung nằm trọn trong bản đầy đủ hơn',
    };

    const parsed = parseHealthProfile(
      {
        ...createHealthProfile(member),
        sources: [canonicalSource, mergedSource],
      },
      member,
    );

    expect(parsed.sources[0].sourceContributions?.[0]).toMatchObject({
      fileName: 'Xet nghiem mau 2026 tuanta.pdf',
      fileSize: 338503,
      totalPages: 3,
      mergedIntoEventId: 'event-1',
      originalFileHash: 'b'.repeat(64),
    });
    expect(parsed.sources[1]).toMatchObject({
      mergedIntoFileId: 'source-main',
      mergedIntoFileName: 'tuanta 2026.pdf',
      mergedDisposition: 'included',
    });

    const merged = mergeHealthProfiles(
      { ...parsed, sources: [{ ...canonicalSource, sourceContributions: undefined }] },
      parsed,
    );
    expect(merged.sources.find((s) => s.driveFileId === 'source-main')?.sourceContributions).toHaveLength(1);
    expect(merged.sources.find((s) => s.driveFileId === 'source-dup')?.mergedIntoFileName).toBe('tuanta 2026.pdf');
  });

  it('compares timestamps for aiDeepAnalysis and keeps the newer analysis regardless of merge direction', () => {
    const base = {
      ...createHealthProfile(member, '2026-01-01T00:00:00.000Z'),
      timeline: [event],
      timelineUpdatedAt: '2026-03-10T09:00:00.000Z',
    };
    const olderAnalysis = {
      analyzedAt: '2026-03-10T10:00:00.000Z',
      healthScore: 70,
      overallAssessment: 'Bản phân tích cũ',
      crossCorrelations: [],
      velocityTrends: [],
      chronicSurveillance: [],
      roadmap: {
        criticalAlerts: [],
        specialistReferrals: [],
        timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
      },
    };
    const newerAnalysis = {
      ...olderAnalysis,
      analyzedAt: '2026-03-11T12:00:00.000Z',
      healthScore: 84,
      overallAssessment: 'Bản phân tích mới hơn',
    };

    const withNewerCurrent = {
      ...base,
      aiDeepAnalysis: newerAnalysis,
      aiAnalysis: { analyzedAt: newerAnalysis.analyzedAt, overviewSummary: 'Mới hơn' },
    };
    const withOlderIncoming = {
      ...base,
      aiDeepAnalysis: olderAnalysis,
      aiAnalysis: { analyzedAt: olderAnalysis.analyzedAt, overviewSummary: 'Cũ hơn' },
    };

    const merged = mergeHealthProfiles(withNewerCurrent, withOlderIncoming);
    expect(merged.aiDeepAnalysis?.healthScore).toBe(84);
    expect(merged.aiAnalysis?.overviewSummary).toBe('Mới hơn');
    expect(merged.aiAnalysisInvalidatedAt).toBeUndefined();
  });

  it('compares narrative timestamps to clinical data timestamps and keeps the newest narrative on merge', () => {
    const current = {
      ...createHealthProfile(member, '2026-03-10T09:00:00.000Z'),
      timeline: [event],
      timelineUpdatedAt: '2026-03-10T09:00:00.000Z',
      dataUpdatedAt: '2026-03-10T09:00:00.000Z',
      summary: {
        ...summarizeTimeline([event]),
        narrative: 'Tóm tắt mới nhất',
        narrativeUpdatedAt: '2026-03-10T10:00:00.000Z',
      },
    };
    const staleIncoming = {
      ...current,
      summary: {
        ...current.summary,
        narrative: 'Tóm tắt cũ',
        narrativeUpdatedAt: '2026-03-10T09:30:00.000Z',
      },
    };

    expect(isNarrativeSummaryCurrent(current)).toBe(true);
    expect(isNarrativeSummaryCurrent({
      ...current,
      timelineUpdatedAt: '2026-03-10T11:00:00.000Z',
    })).toBe(false);
    expect(isNarrativeSummaryCurrent({
      ...current,
      dataUpdatedAt: '2026-03-10T11:00:00.000Z',
      timeline: [{
        ...event,
        diagnoses: ['Bệnh lý khác'],
      }],
    })).toBe(false);
    expect(mergeHealthProfiles(current, staleIncoming).summary).toMatchObject({
      narrative: 'Tóm tắt mới nhất',
      narrativeUpdatedAt: '2026-03-10T10:00:00.000Z',
    });
  });

  it('invalidates narrative summaries when medical history, cycle entries, or member identity changes', () => {
    const femaleMember = { ...member, gender: 'female' as const };
    const base = createHealthProfile(femaleMember, '2026-03-10T09:00:00.000Z');
    const current = {
      ...base,
      dataUpdatedAt: '2026-03-10T09:00:00.000Z',
      summary: {
        ...base.summary,
        narrative: 'Tóm tắt mới.',
        narrativeUpdatedAt: '2026-03-10T10:00:00.000Z',
      },
    };

    expect(isNarrativeSummaryCurrent(current)).toBe(true);
    expect(isNarrativeSummaryCurrent({
      ...current,
      medicalHistory: {
        surgeries: [{ procedure: 'Phẫu thuật', year: '2020' }],
        chronicConditions: [],
      },
      medicalHistoryUpdatedAt: '2026-03-10T11:00:00.000Z',
    })).toBe(false);
    expect(isNarrativeSummaryCurrent({
      ...current,
      cycles: [{
        id: 'cycle-1',
        startDate: '2026-03-01',
        updatedAt: '2026-03-10T11:00:00.000Z',
      }],
      cyclesUpdatedAt: '2026-03-10T11:00:00.000Z',
    })).toBe(false);
    expect(isNarrativeSummaryCurrent({
      ...current,
      dataUpdatedAt: '2026-03-10T11:00:00.000Z',
    })).toBe(false);
  });

  it('advances dataUpdatedAt only when clinical summary source data changes', () => {
    const base = {
      ...createHealthProfile(member, '2026-03-10T09:00:00.000Z'),
      timeline: [event],
      timelineUpdatedAt: '2026-03-10T09:00:00.000Z',
      dataUpdatedAt: '2026-03-10T09:00:00.000Z',
      summary: {
        ...summarizeTimeline([event]),
        narrative: 'Tóm tắt mới.',
        narrativeUpdatedAt: '2026-03-10T10:00:00.000Z',
      },
    };
    const metadataOnlySave = mergeHealthProfiles(base, {
      ...base,
      updatedAt: '2026-03-10T11:00:00.000Z',
      summary: {
        ...base.summary,
        narrativeUpdatedAt: '2026-03-10T11:00:00.000Z',
      },
    }, '2026-03-10T11:00:01.000Z');
    expect(metadataOnlySave.dataUpdatedAt).toBe('2026-03-10T09:00:00.000Z');
    expect(isNarrativeSummaryCurrent(metadataOnlySave)).toBe(true);

    const ocrCompletionSave = mergeHealthProfiles(base, {
      ...base,
      lastOcrCompletedAt: '2026-03-10T11:00:00.000Z',
      updatedAt: '2026-03-10T11:00:00.000Z',
    }, '2026-03-10T11:00:01.000Z');
    expect(ocrCompletionSave.lastOcrCompletedAt).toBe('2026-03-10T11:00:00.000Z');
    expect(ocrCompletionSave.dataUpdatedAt).toBe('2026-03-10T09:00:00.000Z');
    expect(isNarrativeSummaryCurrent(ocrCompletionSave)).toBe(true);
    expect(parseHealthProfile(ocrCompletionSave, member).lastOcrCompletedAt).toBe(
      '2026-03-10T11:00:00.000Z',
    );

    const changedDataSave = mergeHealthProfiles(base, {
      ...base,
      timeline: [{ ...event, diagnoses: ['Chẩn đoán mới'] }],
      updatedAt: '2026-03-10T11:00:00.000Z',
    }, '2026-03-10T11:00:01.000Z');
    expect(changedDataSave.dataUpdatedAt).toBe('2026-03-10T11:00:01.000Z');
    expect(isNarrativeSummaryCurrent(changedDataSave)).toBe(false);
  });

  it('invalidates aiDeepAnalysis and sets aiAnalysisInvalidatedAt when timeline updates are newer', () => {
    const analyzedProfile = {
      ...createHealthProfile(member, '2026-01-01T00:00:00.000Z'),
      timeline: [event],
      timelineUpdatedAt: '2026-03-10T09:00:00.000Z',
      aiDeepAnalysis: {
        analyzedAt: '2026-03-10T10:00:00.000Z',
        healthScore: 78,
        overallAssessment: 'Phân tích trước khi thêm khám mới',
        crossCorrelations: [],
        velocityTrends: [],
        chronicSurveillance: [],
        roadmap: {
          criticalAlerts: [],
          specialistReferrals: [],
          timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
        },
      },
      aiAnalysis: {
        analyzedAt: '2026-03-10T10:00:00.000Z',
        overviewSummary: 'Cần cập nhật khi có dữ liệu mới',
      },
    };

    const newerEvent = {
      ...event,
      id: 'event-2',
      title: 'Khám bổ sung',
      recordedAt: '2026-03-12T08:00:00.000Z',
    };
    const deviceWithNewEvent = {
      ...createHealthProfile(member, '2026-01-01T00:00:00.000Z'),
      timeline: [event, newerEvent],
      timelineUpdatedAt: '2026-03-12T08:00:00.000Z',
      aiAnalysisInvalidatedAt: '2026-03-12T08:00:00.000Z',
    };

    const merged = mergeHealthProfiles(analyzedProfile, deviceWithNewEvent);
    expect(merged.timeline).toHaveLength(2);
    expect(merged.aiDeepAnalysis).toBeUndefined();
    expect(merged.aiAnalysis).toBeUndefined();
    expect(merged.aiAnalysisInvalidatedAt).toBe('2026-03-12T08:00:00.000Z');
  });

  it('invalidates aiDeepAnalysis on digitizeHealthSource and clears flag when fresh analysis is saved', () => {
    const staged = addHealthSource(createHealthProfile(member), {
      driveFileId: 'source-1',
      fileName: 'lab.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'pending',
    });
    const digitized = digitizeHealthSource(staged, event, '2026-03-10T09:05:00.000Z');
    expect(digitized.timelineUpdatedAt).toBe('2026-03-10T09:05:00.000Z');
    expect(digitized.aiAnalysisInvalidatedAt).toBe('2026-03-10T09:05:00.000Z');
    expect(digitized.aiDeepAnalysis).toBeUndefined();

    const analyzed = mergeHealthProfiles(digitized, {
      ...digitized,
      aiAnalysis: {
        analyzedAt: '2026-03-10T10:00:00.000Z',
        overviewSummary: 'Phân tích mới.',
      },
      aiAnalysisInvalidatedAt: undefined,
      updatedAt: '2026-03-10T10:00:00.000Z',
    }, '2026-03-10T10:00:01.000Z');
    expect(analyzed.aiAnalysis?.overviewSummary).toBe('Phân tích mới.');
    expect(analyzed.aiAnalysisInvalidatedAt).toBeUndefined();
  });

  it('compares medicalHistoryUpdatedAt so newer medicalHistory is not overwritten by older remote copy', () => {
    const newerHistory = {
      surgeries: [{ procedure: 'Phẫu thuật mới', year: '2026' }],
      chronicConditions: [{ condition: 'Tăng huyết áp' }],
    };
    const olderHistory = {
      surgeries: [],
      chronicConditions: [{ condition: 'Bản cũ' }],
    };

    const current = {
      ...createHealthProfile(member),
      medicalHistory: newerHistory,
      medicalHistoryUpdatedAt: '2026-04-02T10:00:00.000Z',
    };
    const incoming = {
      ...createHealthProfile(member),
      medicalHistory: olderHistory,
      medicalHistoryUpdatedAt: '2026-04-01T10:00:00.000Z',
    };

    const merged = mergeHealthProfiles(current, incoming);
    expect(merged.medicalHistory).toEqual(newerHistory);
    expect(merged.medicalHistoryUpdatedAt).toBe('2026-04-02T10:00:00.000Z');
  });

  it('prevents older remote snapshots from resurrecting deleted timeline events or sources', () => {
    const source = {
      driveFileId: 'source-1',
      fileName: 'lab.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      digitizedAt: '2026-03-10T09:05:00.000Z',
    };
    const remoteSnapshot = {
      ...createHealthProfile(member, '2026-01-01T00:00:00.000Z'),
      timeline: [event],
      sources: [source],
      timelineUpdatedAt: '2026-03-10T09:05:00.000Z',
    };
    const localAfterDeletion = {
      ...createHealthProfile(member, '2026-01-01T00:00:00.000Z'),
      timeline: [],
      sources: [],
      deletedEvents: [{ id: 'event-1', deletedAt: '2026-03-11T10:00:00.000Z' }],
      deletedSources: [{ id: 'source-1', deletedAt: '2026-03-11T10:00:00.000Z' }],
      timelineUpdatedAt: '2026-03-11T10:00:00.000Z',
      aiAnalysisInvalidatedAt: '2026-03-11T10:00:00.000Z',
    };

    const merged = mergeHealthProfiles(remoteSnapshot, localAfterDeletion);
    expect(merged.timeline).toEqual([]);
    expect(merged.sources).toEqual([]);
    expect(merged.deletedEvents).toEqual([{ id: 'event-1', deletedAt: '2026-03-11T10:00:00.000Z' }]);
    expect(merged.deletedSources).toEqual([{ id: 'source-1', deletedAt: '2026-03-11T10:00:00.000Z' }]);

    const reparsed = parseHealthProfile(merged, member);
    expect(reparsed.deletedEvents).toEqual([{ id: 'event-1', deletedAt: '2026-03-11T10:00:00.000Z' }]);
    expect(reparsed.deletedSources).toEqual([{ id: 'source-1', deletedAt: '2026-03-11T10:00:00.000Z' }]);
  });

  it('allows a previously relocated or deleted source and event to be restored with newer timestamps', () => {
    const profileWithOlderTombstone = {
      ...createHealthProfile(member, '2026-01-01T00:00:00.000Z'),
      deletedEvents: [{ id: 'event-1', deletedAt: '2026-03-11T10:00:00.000Z' }],
      deletedSources: [{ id: 'source-1', deletedAt: '2026-03-11T10:00:00.000Z' }],
    };
    const restoredIncoming = {
      ...createHealthProfile(member, '2026-01-01T00:00:00.000Z'),
      timeline: [{ ...event, recordedAt: '2026-03-12T08:00:00.000Z' }],
      sources: [{
        driveFileId: 'source-1',
        fileName: 'lab.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-03-10T08:00:00.000Z',
        status: 'processed' as const,
        digitizedAt: '2026-03-10T09:05:00.000Z',
        restoredAt: '2026-03-12T08:00:00.000Z',
      }],
      timelineUpdatedAt: '2026-03-12T08:00:00.000Z',
    };

    const merged = mergeHealthProfiles(profileWithOlderTombstone, restoredIncoming);
    expect(merged.timeline).toHaveLength(1);
    expect(merged.sources).toHaveLength(1);
    expect(merged.sources[0].restoredAt).toBe('2026-03-12T08:00:00.000Z');
    expect(merged.deletedEvents).toBeUndefined();
    expect(merged.deletedSources).toBeUndefined();
  });

  it('merges duplicate member profiles, enriching metadata, consolidating timeline and deduplicating sources', () => {
    const primaryMember: FamilyMember = {
      id: 'minh-1',
      name: 'Trương Quang Minh',
      email: 'minhtq411@gmail.com',
      gender: 'male',
      birthDate: '2007-11-04',
      driveFolderId: 'folder-1',
      profileFileId: 'profile-1',
    };
    const duplicateMember: FamilyMember = {
      id: 'minh-2',
      name: 'Minh Truong',
      gender: 'other',
      birthDate: '2007-11-04',
      driveFolderId: 'folder-2',
      profileFileId: 'profile-2',
    };

    const primaryProfile = {
      ...createHealthProfile(primaryMember, '2026-01-01T00:00:00.000Z'),
      timeline: [
        {
          ...event,
          id: 'ev-1',
          date: '2026-03-10',
          title: 'Khám sức khỏe',
          metrics: [{ name: 'Glucose', value: 5.2, unit: 'mmol/L' }],
        },
      ],
      sources: [
        {
          driveFileId: 'src-1',
          fileName: 'kham-tong-quat.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-03-10T08:00:00.000Z',
          status: 'processed' as const,
        },
      ],
    };

    const duplicateProfile = {
      ...createHealthProfile(duplicateMember, '2026-01-02T00:00:00.000Z'),
      timeline: [
        {
          ...event,
          id: 'ev-2',
          date: '2026-03-10',
          title: 'Đơn thuốc',
          type: 'prescription' as const,
          medications: [{ name: 'Paracetamol', dosage: '500mg' }],
        },
      ],
      sources: [
        {
          driveFileId: 'src-2',
          fileName: 'don-thuoc.jpg',
          mimeType: 'image/jpeg',
          uploadedAt: '2026-03-10T08:30:00.000Z',
          status: 'processed' as const,
        },
      ],
      medicalHistory: {
        surgeries: [{ procedure: 'Mổ ruột thừa', year: '2020' }],
        chronicConditions: [],
      },
    };

    const result = mergeDuplicateMemberProfiles(
      primaryMember,
      primaryProfile,
      duplicateMember,
      duplicateProfile,
      '2026-03-15T00:00:00.000Z',
    );

    // Primary ID, folder, and diacritics name preserved
    expect(result.mergedMember.id).toBe('minh-1');
    expect(result.mergedMember.name).toBe('Trương Quang Minh');
    expect(result.mergedMember.gender).toBe('male'); // Enriched from primary over 'other'
    expect(result.mergedMember.email).toBe('minhtq411@gmail.com');

    // Sources combined
    expect(result.mergedProfile.sources).toHaveLength(2);
    expect(result.mergedProfile.sources.map((s) => s.driveFileId)).toEqual(['src-1', 'src-2']);

    // Timeline consolidated (same date medical report + prescription merged or consolidated)
    expect(result.mergedProfile.timeline.length).toBeGreaterThanOrEqual(1);

    // Medical history preserved from duplicate
    expect(result.mergedProfile.medicalHistory?.surgeries).toEqual([
      { procedure: 'Mổ ruột thừa', year: '2020' },
    ]);
  });

  it('keeps linked source IDs when the newer copy of a shared event has different sources', () => {
    const primaryMember = { ...member, id: 'member-primary', name: 'Minh' };
    const duplicateMember = { ...member, id: 'member-duplicate', name: 'Minh Truong' };
    const primarySource = {
      driveFileId: 'source-primary',
      fileName: 'lab-main.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-03-10T08:00:00.000Z',
      status: 'processed' as const,
      digitizedAt: '2026-03-10T09:00:00.000Z',
    };
    const duplicateSource = {
      driveFileId: 'source-duplicate',
      fileName: 'lab-scan.jpg',
      mimeType: 'image/jpeg',
      uploadedAt: '2026-03-10T08:30:00.000Z',
      status: 'processed' as const,
      digitizedAt: '2026-03-10T09:30:00.000Z',
    };
    const primaryProfile = {
      ...createHealthProfile(primaryMember),
      timeline: [{ ...event, sourceFileId: primarySource.driveFileId, recordedAt: '2026-03-10T09:00:00.000Z' }],
      sources: [primarySource],
    };
    const duplicateProfile = {
      ...createHealthProfile(duplicateMember),
      timeline: [{ ...event, sourceFileId: duplicateSource.driveFileId, sourceFileName: duplicateSource.fileName, recordedAt: '2026-03-10T09:30:00.000Z' }],
      sources: [duplicateSource],
    };

    const result = mergeDuplicateMemberProfiles(
      primaryMember,
      primaryProfile,
      duplicateMember,
      duplicateProfile,
      '2026-03-11T00:00:00.000Z',
    );
    const mergedEvent = result.mergedProfile.timeline.find((item) => item.id === event.id);

    expect([
      mergedEvent?.sourceFileId,
      ...(mergedEvent?.additionalSources || []).map((source) => source.driveFileId),
    ]).toEqual(expect.arrayContaining(['source-primary', 'source-duplicate']));
  });

  it('updates a timeline event, bumps recordedAt for LWW sync, invalidates AI analysis, and updates summary', async () => {
    const { updateTimelineEventInProfile } = await import('./healthProfile');
    const member: FamilyMember = {
      id: 'm1',
      name: 'Minh',
      driveFolderId: 'f1',
      profileFileId: 'p1',
    };
    const event: HealthEvent = {
      id: 'ev1',
      sourceFileId: 'src1',
      sourceFileName: 'don-thuoc.jpg',
      type: 'prescription',
      title: 'Khám cũ (OCR sai)',
      date: '2026-05-01',
      facility: 'Bệnh viện A',
      diagnoses: ['Tăng huyết áp'],
      medications: [{ name: 'Amlodipine', dosage: '5mg' }],
      metrics: [{ name: 'Glucose', value: 6.2, unit: 'mmol/L' }],
      advice: 'Uống thuốc đúng giờ',
      nextFollowUp: '2099-06-01',
      recordedAt: '2026-05-01T08:00:00.000Z',
    };
    const profile: HealthProfile = {
      ...createHealthProfile(member, '2026-05-01T08:00:00.000Z'),
      timeline: [event],
      aiAnalysis: { overviewSummary: 'Cũ' },
      aiDeepAnalysis: {
        analyzedAt: '2026-05-02T00:00:00.000Z',
        healthScore: 80,
        overallAssessment: 'Tốt',
        crossCorrelations: [],
        velocityTrends: [],
        chronicSurveillance: [],
        roadmap: {
          criticalAlerts: [],
          specialistReferrals: [],
          timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
        },
      },
    };

    const edited = updateTimelineEventInProfile(
      profile,
      {
        ...event,
        title: 'Khám Đái tháo đường - Huyết áp',
        diagnoses: ['Đái tháo đường', 'Tăng huyết áp'],
        medications: [{ name: 'Metformin', dosage: '500mg', frequency: '2 lần/ngày' }],
        metrics: [{ name: 'Glucose', value: 7.4, unit: 'mmol/L' }],
        nextFollowUp: '2099-06-15',
      },
      '2026-05-10T10:00:00.000Z',
    );

    expect(edited.timeline).toHaveLength(1);
    expect(edited.timeline[0].title).toBe('Khám Đái tháo đường - Huyết áp');
    expect(edited.timeline[0].recordedAt).toBe('2026-05-10T10:00:00.000Z');
    expect(edited.timeline[0].diagnoses).toEqual(['Đái tháo đường', 'Tăng huyết áp']);
    expect(edited.timeline[0].medications[0].name).toBe('Metformin');
    expect(edited.summary.nextFollowUp).toBe('2099-06-15');
    expect(edited.summary.latestDiagnoses).toEqual(['Đái tháo đường', 'Tăng huyết áp']);
    expect(edited.aiDeepAnalysis).toBeUndefined();
    expect(edited.aiAnalysis).toBeUndefined();
    expect(edited.aiAnalysisInvalidatedAt).toBe('2026-05-10T10:00:00.000Z');
  });

  it('preserves a manually selected event type after saving and reloading even when the title suggests another type', () => {
    const profile = {
      ...createHealthProfile(member, '2026-03-10T09:00:00.000Z'),
      timeline: [event],
    };
    const editedProfile = updateTimelineEventInProfile(profile, {
      ...event,
      title: 'Xét nghiệm máu',
      type: 'prescription',
      typeManuallySet: true,
    }, '2026-03-11T09:00:00.000Z');
    const mergedWithStaleHigherPriorityType = mergeHealthEvents(
      { ...event, type: 'comprehensive_exam' },
      editedProfile.timeline[0],
    );

    const driveMergedProfile = mergeHealthProfiles(profile, editedProfile, '2026-03-11T09:00:00.000Z');
    const reloadedProfile = parseHealthProfile(
      JSON.parse(JSON.stringify(driveMergedProfile)),
      member,
    );

    expect(editedProfile.timeline[0].type).toBe('prescription');
    expect(mergedWithStaleHigherPriorityType).toMatchObject({
      type: 'prescription',
      typeManuallySet: true,
    });
    expect(reloadedProfile.timeline[0]).toMatchObject({
      type: 'prescription',
      typeManuallySet: true,
    });
  });

  it('aggregates qualitative metrics, extractedData fields, and bloodType across older and newer timeline events', () => {
    const parsed = parseHealthProfile({
      timeline: [
        {
          ...event,
          id: 'evt-blood',
          date: '2024-05-29',
          title: 'Kết quả xét nghiệm nhóm máu',
          metrics: [
            { name: 'HBsAg', value: 'Âm tính', unit: '' },
          ],
          extractedData: {
            nhom_mau: 'AB',
            rhesus_factor: 'Dương',
          },
        },
        {
          ...event,
          id: 'evt-recent',
          date: '2026-02-07',
          title: 'Khám tổng quát',
          metrics: [
            { name: 'Hemoglobin', standardKey: 'HGB', value: 13.5, unit: 'g/dL' },
          ],
        },
      ],
    }, member);

    expect(parsed.summary.bloodType).toBe('AB (Rh Dương)');
    expect(parsed.summary.latestMetrics.BLOOD_GROUP).toMatchObject({
      value: 'AB',
      date: '2024-05-29',
    });
    expect(parsed.summary.latestMetrics.RH_FACTOR).toMatchObject({
      value: 'Dương',
      date: '2024-05-29',
    });
    expect(parsed.summary.latestMetrics.HBSAG).toMatchObject({
      value: 'Âm tính',
      date: '2024-05-29',
    });
    expect(parsed.summary.latestMetrics.HGB).toMatchObject({
      value: 13.5,
      date: '2026-02-07',
    });
    expect(parsed.summary.latestExtractedData?.nhom_mau).toMatchObject({
      value: 'AB',
      date: '2024-05-29',
    });
  });

  it('keeps deleted menstrual cycles removed across remote merges and clears summary when empty', () => {
    const base = createHealthProfile(member, '2026-11-26T00:00:00.000Z');
    const remoteSnapshot: HealthProfile = {
      ...base,
      cycles: [
        {
          id: 'cycle-overlap',
          startDate: '2026-11-26',
          endDate: '2026-11-30',
          flowLevel: 'medium',
          updatedAt: '2026-11-26T08:00:00.000Z',
        },
      ],
      cycleSettings: { defaultCycleLength: 28, defaultPeriodLength: 5, remindBeforeDays: 2, reminderEnabled: true },
      cycleSettingsUpdatedAt: '2026-11-26T08:00:00.000Z',
      updatedAt: '2026-11-26T08:00:00.000Z',
    };

    const localDeletion: HealthProfile = {
      ...base,
      cycles: [],
      deletedCycles: [{ id: 'cycle-overlap', deletedAt: '2026-11-27T09:00:00.000Z' }],
      cycleSettings: { defaultCycleLength: 30, defaultPeriodLength: 5, remindBeforeDays: 3, reminderEnabled: true },
      cycleSettingsUpdatedAt: '2026-11-27T09:00:00.000Z',
      updatedAt: '2026-11-27T09:00:00.000Z',
    };

    const merged = mergeHealthProfiles(remoteSnapshot, localDeletion, '2026-11-27T09:00:05.000Z');
    expect(merged.cycles).toBeUndefined();
    expect(merged.deletedCycles).toEqual([{ id: 'cycle-overlap', deletedAt: '2026-11-27T09:00:00.000Z' }]);
    expect(merged.summary.menstrualCycleSummary).toBeUndefined();
    expect(merged.cycleSettings?.defaultCycleLength).toBe(30);
    expect(merged.cycleSettings?.remindBeforeDays).toBe(3);

    const reparsed = parseHealthProfile(merged, member);
    expect(reparsed.cycles).toBeUndefined();
    expect(reparsed.summary.menstrualCycleSummary).toBeUndefined();
  });

  it('preserves same-hash sources until raw cleanup and marks pending items needsSync', () => {
    const { sources, deletedSources } = normalizeProfileSources(
      [
        {
          driveFileId: 'relocated-1',
          fileName: 'father-lab.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-01-05T00:00:00.000Z',
          status: 'pending',
          relocatedToMemberId: 'member-2',
        },
        {
          driveFileId: 'dup-hash-raw',
          fileName: 'chi-lab-copy.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-02-07T08:00:00.000Z',
          status: 'pending',
          processedPages: 0,
          fileHash: 'abc123def456',
        },
        {
          driveFileId: 'dup-hash-processed',
          fileName: 'chi-lab.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-02-07T08:05:00.000Z',
          status: 'processed',
          digitizedAt: '2026-02-07T09:00:00.000Z',
          processedPages: 4,
          fileHash: 'ABC123DEF456',
        },
        {
          driveFileId: 'pending-owned',
          fileName: 'pending-scan.jpg',
          mimeType: 'image/jpeg',
          uploadedAt: '2026-02-10T08:00:00.000Z',
          status: 'pending',
          processedPages: 0,
        },
      ],
      'member-1',
      undefined,
      '2026-02-11T00:00:00.000Z',
    );

    expect(sources.map((s) => s.driveFileId)).toEqual([
      'dup-hash-raw',
      'dup-hash-processed',
      'pending-owned',
    ]);
    expect(sources[0].needsSync).toBe(true);
    expect(sources[1].needsSync).toBeUndefined();
    expect(sources[1].sourceContributions).toBeUndefined();
    expect(deletedSources.map((d) => d.id)).toEqual(['relocated-1']);
  });

  it('keeps contributions for distinct Drive files even when their names match', () => {
    const contributions = mergeHealthSourceContributions([
      {
        fileName: 'lab.pdf',
        fileHash: 'a'.repeat(64),
        hashAlgorithm: 'sha256',
        uploadedAt: '2026-03-10T08:00:00.000Z',
        disposition: 'included',
        sourceDriveFileId: 'drive-a',
      },
      {
        fileName: 'lab.pdf',
        fileHash: 'b'.repeat(64),
        hashAlgorithm: 'sha256',
        uploadedAt: '2026-03-11T08:00:00.000Z',
        disposition: 'included',
        sourceDriveFileId: 'drive-b',
      },
    ]);

    expect(contributions).toHaveLength(2);
    expect(contributions?.map((item) => item.sourceDriveFileId)).toEqual(['drive-a', 'drive-b']);
  });

  it('audits DOB/gender mismatches, weight outliers, OCR Unicode debris, and transient lab spikes without overwriting raw values', () => {
    const owner: FamilyMember = {
      ...member,
      name: 'Trương Anh Tuấn',
      gender: 'male',
      birthDate: '1978-05-12',
    };
    const audited = auditProfileAnomalies(
      [
        {
          ...event,
          id: 'evt-1',
          date: '2024-05-01',
          patientName: 'Trương Anh Tuấnॣ',
          patientBirthDate: '1978-05-12',
          patientGender: 'Nam',
          physicalExam: { weight_kg: 61, height_cm: 170 },
          metrics: [{ name: 'Acid Uric', value: 380, unit: 'µmol/L', refRange: '202 - 416' }],
        },
        {
          ...event,
          id: 'evt-2',
          date: '2025-06-08',
          patientBirthDate: '1979-05-12',
          physicalExam: { weight_kg: 51, height_cm: 170 },
          metrics: [{ name: 'Acid Uric', value: 933.88, unit: 'µmol/L', refRange: '202 - 416' }],
        },
        {
          ...event,
          id: 'evt-3',
          date: '2025-06-20',
          physicalExam: { weight_kg: 62, height_cm: 170 },
          metrics: [{ name: 'Acid Uric', value: 390, unit: 'µmol/L', refRange: '202 - 416' }],
        },
      ],
      owner,
    );

    expect(audited[0].patientName).toBe('Trương Anh Tuấn');
    expect(audited[1].needsReview).toBe(true);
    expect(audited[1].reviewNote).toContain('Năm sinh');
    expect(audited[1].reviewNote).toContain('Cân nặng (51 kg)');
    expect(audited[1].physicalExam?.weight_kg).toBe(51);
    expect(audited[1].physicalExam?.needsReview).toBe(true);
    expect(audited[1].metrics[0].value).toBe(933.88);
    expect(audited[1].metrics[0].needsReview).toBe(true);
  });

  it('flags a unit-converted uric-acid spike that returns to normal within 90 days', () => {
    const audited = auditProfileAnomalies(
      [
        {
          ...event,
          id: 'uric-high',
          date: '2025-01-01',
          metrics: [{
            name: 'Acid Uric',
            standardKey: 'ACID_URIC',
            value: 933.88,
            unit: 'µmol/L',
            refRange: '202 - 416',
          }],
        },
        {
          ...event,
          id: 'uric-normal',
          date: '2025-03-02',
          metrics: [{
            name: 'Acid Uric',
            standardKey: 'ACID_URIC',
            value: 0.317,
            unit: 'mmol/L',
            refRange: '0.22 - 0.45',
          }],
        },
      ],
      { ...member, gender: 'male' },
    );

    expect(audited[0].metrics[0].value).toBe(933.88);
    expect(audited[0].metrics[0].needsReview).toBe(true);
    expect(audited[0].reviewNote).toContain('tăng vọt đơn lẻ');
  });

  it('recovers missing vitals and separates an appointment from a pending result date in linked OCR sources', () => {
    const parsed = parseHealthProfile(
      {
        schemaVersion: 2,
        member,
        timeline: [{
          ...event,
          sourceFileId: 'pdf-main',
          sourceFileName: 'phieu-kham.pdf',
          additionalSources: [{ driveFileId: 'vitals-image', fileName: 'sinh-hieu.jpg' }],
          date: '2026-11-27',
          nextFollowUp: '2026-12-04',
          physicalExam: undefined,
          vitals: undefined,
          metrics: [],
        }],
        sources: [
          {
            driveFileId: 'pdf-main',
            fileName: 'phieu-kham.pdf',
            mimeType: 'application/pdf',
            uploadedAt: '2026-11-27T08:00:00.000Z',
            status: 'processed',
            contentIndexPages: [],
          },
          {
            driveFileId: 'vitals-image',
            fileName: 'sinh-hieu.jpg',
            mimeType: 'image/jpeg',
            uploadedAt: '2026-11-27T08:01:00.000Z',
            status: 'processed',
            totalPages: 2,
            processedPages: 1,
            mergedIntoFileId: 'pdf-main',
            contentIndexComplete: false,
            contentIndexPages: [
              'Tái khám: ngày 3 tháng 12 năm 2026. Kết quả giải phẫu bệnh dự kiến có từ ngày 04/12/2026. Huyết áp: 115/75 mmHg; Mạch: 72 bpm; Nhiệt độ: 36.5°C; SpO2: 98%; Nhịp thở: 16 lần/phút; Chiều cao: 158 cm; Cân nặng: 66.6 kg; BMI: 26.7.',
            ],
          },
          {
            driveFileId: 'pending-source',
            fileName: 'chua-xu-ly.pdf',
            mimeType: 'application/pdf',
            uploadedAt: '2026-11-27T08:02:00.000Z',
            status: 'pending',
            totalPages: 2,
            processedPages: 0,
            contentIndexPages: ['Tái khám: 01/01/2027. Mạch: 120 bpm.'],
          },
        ],
        summary: {
          latestDiagnoses: [],
          latestMetrics: {},
          narrative: 'Summary cũ.',
          narrativeUpdatedAt: '2020-01-01T00:00:00.000Z',
        },
      },
      member,
    );

    expect(parsed.timeline[0]).toMatchObject({
      nextFollowUp: '2026-12-03',
      expectedResultDate: '2026-12-04',
      expectedResultDescription: 'Kết quả giải phẫu bệnh',
      needsReview: true,
      physicalExam: {
        bp_mmHg: '115/75',
        pulse_bpm: 72,
        temperature_c: 36.5,
        spo2_percent: 98,
        respiratory_rate_per_min: 16,
        height_cm: 158,
        weight_kg: 66.6,
        bmi: 26.7,
      },
      vitals: {
        bloodPressure: '115/75',
        pulseBpm: 72,
        heightCm: 158,
        weightKg: 66.6,
      },
    });
    expect(parsed.summary.nextFollowUp).toBe('2026-12-03');
    expect(parsed.summary.clinicalPendingItems).toContain('Kết quả giải phẫu bệnh dự kiến 04/12/2026.');
    expect(parsed.summary.narrative).not.toContain('Summary cũ.');
    expect(parsed.summary.narrativeUpdatedAt).toBeUndefined();
    expect(parsed.sources.find((source) => source.driveFileId === 'vitals-image')).toMatchObject({
      status: 'processed',
      totalPages: 2,
      processedPages: 1,
    });
    expect(parsed.sources.find((source) => source.driveFileId === 'pending-source')?.status).toBe('pending');
    expect(isNarrativeSummaryCurrent(parsed)).toBe(false);
  });

  it('does not confuse return-if-symptoms-worsen advice or the document date with a booked follow-up', () => {
    const text = [
      'Cấp toa cho về và tư vấn chế độ dinh dưỡng. Hẹn tái khám sau 14 ngày.',
      'Tái khám ngay khi đau bụng nhiều hơn, sốt, nôn ói hoặc có triệu chứng bất thường.',
      'Ngày hẹn khám lại: 18/12/2026.',
      'Follow-up appointment on',
      'Ghi chú: Đến khám lại ngay khi có dấu hiệu bất thường.',
      'Ngày 04 tháng 12 năm 2026.',
    ].join('\n');
    const parsed = parseHealthProfile({
      schemaVersion: 2,
      member,
      timeline: [{
        ...event,
        sourceFileId: 'prescription-source',
        sourceFileName: 'don-thuoc.pdf',
        date: '2026-12-04',
        documentIssuedDate: '2026-12-04',
        nextFollowUp: '2026-12-18',
      }],
      sources: [{
        driveFileId: 'prescription-source',
        fileName: 'don-thuoc.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-12-04T08:00:00.000Z',
        status: 'processed',
        contentIndexComplete: true,
        contentIndexPages: [text],
      }],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    }, member);

    expect(parsed.timeline[0].nextFollowUp).toBe('2026-12-18');
    expect(parsed.timeline[0].reviewNote || '').not.toContain('nhiều ngày tái khám');
  });

  it('infers the year of a directly labeled day/month appointment from the document issue date', () => {
    const parsed = parseHealthProfile({
      schemaVersion: 2,
      member,
      timeline: [{
        ...event,
        sourceFileId: 'appointment-source',
        sourceFileName: 'don-thuoc.pdf',
        date: '2026-02-09',
        documentIssuedDate: '2026-02-09',
        nextFollowUp: undefined,
      }],
      sources: [{
        driveFileId: 'appointment-source',
        fileName: 'don-thuoc.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-02-09T08:00:00.000Z',
        status: 'processed',
        contentIndexComplete: true,
        contentIndexPages: [
          'Hẹn tái khám/Revisit Appointment: Sáng 09/05 tại phòng PK Nội 1 - Tầng 2, khoa Khám bệnh.',
        ],
      }],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    }, member);

    expect(parsed.timeline[0].nextFollowUp).toBe('2026-05-09');
  });

  it('clears a same-day visit date that was incorrectly stored as the next follow-up', () => {
    const parsed = parseHealthProfile({
      schemaVersion: 2,
      member,
      timeline: [{
        ...event,
        sourceFileId: 'visit-source',
        date: '2026-11-27',
        nextFollowUp: '2026-11-27',
      }],
      sources: [{
        driveFileId: 'visit-source',
        fileName: 'visit.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-11-27T08:00:00.000Z',
        status: 'processed',
        contentIndexPages: [
          'Tái khám ngay khi có dấu hiệu bất thường. Ngày 27/11/2026.',
        ],
      }],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    }, member);

    expect(parsed.timeline[0].nextFollowUp).toBeUndefined();
    expect(parsed.timeline[0].reviewNote).toContain('trùng ngày khám/phát hành tài liệu');
  });

  it('removes follow-up dates that are not later than the event date even without linked OCR sources', () => {
    const parsed = parseHealthProfile({
      schemaVersion: 2,
      member,
      timeline: [
        {
          ...event,
          id: 'same-day-follow-up',
          sourceFileId: 'legacy-same-day',
          date: '2026-11-27',
          nextFollowUp: '2026-11-27',
        },
        {
          ...event,
          id: 'earlier-follow-up',
          sourceFileId: 'legacy-earlier',
          date: '2026-11-27',
          nextFollowUp: '2026-11-26',
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    }, member);

    expect(parsed.timeline.map((item) => item.nextFollowUp)).toEqual([undefined, undefined]);
    expect(parsed.timeline.map((item) => item.needsReview)).toEqual([true, true]);
    expect(parsed.timeline[1].reviewNote).toContain('không sau ngày sự kiện');
  });

  it('does not re-timestamp unchanged source-index review notes on every profile read', () => {
    const rawProfile = {
      schemaVersion: 2,
      member,
      timeline: [{
        ...event,
        sourceFileId: 'pdf-main',
        additionalSources: [{ driveFileId: 'vitals-image', fileName: 'sinh-hieu.jpg' }],
        physicalExam: { weight_kg: 60 },
        vitals: { bloodPressure: null, heightCm: null, weightKg: 60 },
      }],
      sources: [
        {
          driveFileId: 'pdf-main',
          fileName: 'phieu-kham.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-11-27T08:00:00.000Z',
          status: 'processed',
          contentIndexPages: [],
        },
        {
          driveFileId: 'vitals-image',
          fileName: 'sinh-hieu.jpg',
          mimeType: 'image/jpeg',
          uploadedAt: '2026-11-27T08:01:00.000Z',
          status: 'processed',
          mergedIntoFileId: 'pdf-main',
          contentIndexPages: ['Cân nặng: 66.6 kg.'],
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    };

    const parsedOnce = parseHealthProfile(rawProfile, member);
    const savedWithFreshSummary = {
      ...parsedOnce,
      summary: {
        ...parsedOnce.summary,
        narrative: 'Tóm tắt mới nhất.',
        narrativeUpdatedAt: new Date(
          Date.parse(parsedOnce.timelineUpdatedAt || '') + 1000,
        ).toISOString(),
      },
    };
    const parsedTwice = parseHealthProfile(savedWithFreshSummary, member);

    expect(parsedOnce.timeline[0].reviewNote).toContain('khác giá trị đã trích xuất');
    expect(parsedTwice.timeline).toEqual(parsedOnce.timeline);
    expect(parsedTwice.timelineUpdatedAt).toBe(parsedOnce.timelineUpdatedAt);
    expect(parsedTwice.summary.narrative).toBe('Tóm tắt mới nhất.');
    expect(parsedTwice.summary.narrativeUpdatedAt).toBe(
      savedWithFreshSummary.summary.narrativeUpdatedAt,
    );
    expect(isNarrativeSummaryCurrent(parsedTwice)).toBe(true);
  });

  it('drops superseded nextFollowUp dates and extracts pending biopsy, empty prescription, and overdue repeat recommendations', () => {
    const summary = summarizeTimeline(
      [
        {
          ...event,
          id: 'evt-old-followup',
          date: '2024-06-01',
          title: 'Nội soi dạ dày đại tràng',
          diagnoses: ['Polyp đại tràng sigma'],
          medications: [],
          metrics: [],
          advice: 'Chờ kết quả giải phẫu bệnh sau 7 ngày.',
          nextFollowUp: '2024-06-15',
        },
        {
          ...event,
          id: 'evt-empty-rx',
          type: 'prescription',
          date: '2025-05-15',
          title: 'Đơn thuốc ngoại trú',
          diagnoses: ['Viêm dạ dày'],
          medications: [],
          metrics: [],
        },
        {
          ...event,
          id: 'evt-latest',
          date: '2026-02-07',
          title: 'Khám tổng quát',
          diagnoses: ['Thiếu hụt kháng thể Viêm gan B'],
          medications: [],
          metrics: [{ name: 'HbA1c', value: 5.7, unit: '%', refRange: '< 5.7' }],
          advice: 'Đề nghị kiểm tra lại HbA1c sau 3 tháng và tiêm nhắc lại Viêm gan B.',
        },
      ],
      undefined,
      member,
    );

    expect(summary.nextFollowUp).toBeUndefined();
    expect(summary.clinicalPendingItems).toEqual(
      expect.arrayContaining([
        expect.stringContaining('giải phẫu bệnh'),
        expect.stringContaining('chưa ghi nhận chi tiết thuốc'),
        expect.stringContaining('HbA1c'),
      ]),
    );
    expect(summary.narrative).toContain('Mục cần theo dõi:');
    expect(summary.narrative).toContain('giải phẫu bệnh');
    const refreshed = summarizeTimeline(
      [{
        ...event,
        id: 'evt-biopsy-refresh',
        date: '2026-03-10',
        title: 'Nội soi',
        advice: 'Chờ kết quả giải phẫu bệnh.',
      }],
      summary.narrative,
      member,
    );
    expect(refreshed.narrative?.match(/Mục cần theo dõi:/g)).toHaveLength(1);
  });

  it('does not present an elapsed appointment as the next follow-up', () => {
    const summary = summarizeTimeline(
      [{
        ...event,
        date: '2020-01-01',
        nextFollowUp: '2020-02-01',
      }],
      undefined,
      member,
    );

    expect(summary.nextFollowUp).toBeUndefined();
  });

  it('surfaces conflicting GLUCOSE values as a profile-level review item after preferring the fasting row', () => {
    const parsed = parseHealthProfile({
      timeline: [{
        ...event,
        metrics: [
          { name: 'HbA1c', standardKey: 'HBA1C', value: 5.4, unit: '%' },
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 6.01, unit: 'mmol/L' },
          { name: 'Định lượng Glucose lúc đói', standardKey: 'GLUCOSE', value: 4.21, unit: 'mmol/L' },
        ],
      }],
    }, member);

    expect(parsed.timeline[0].metrics.filter((metric) => metric.standardKey === 'GLUCOSE')).toHaveLength(1);
    expect(parsed.timeline[0].metrics.find((metric) => metric.standardKey === 'GLUCOSE')).toMatchObject({
      value: 4.21,
      needsReview: true,
    });
    expect(parsed.timeline[0].needsReview).toBe(true);
    expect(parsed.timeline[0].reviewNote).toContain('6.01 mmol/L');
  });

  it('extracts per-field review alerts cleanly and permanently dismisses needsReview after saving once via updateTimelineEventInProfile', () => {
    const owner: FamilyMember = {
      ...member,
      name: 'Trương Anh Tuấn',
      gender: 'male',
      birthDate: '1978-05-12',
    };

    const baseProfile = createHealthProfile(owner, '2026-07-01T00:00:00.000Z');
    const auditedTimeline = auditProfileAnomalies(
      [
        {
          ...event,
          id: 'evt-1',
          date: '2024-05-01',
          patientBirthDate: '1978-05-12',
          patientGender: 'Nam',
          physicalExam: { weight_kg: 61, height_cm: 170 },
          metrics: [{ name: 'Acid Uric', value: 380, unit: 'µmol/L', refRange: '202 - 416' }],
        },
        {
          ...event,
          id: 'evt-2',
          date: '2025-06-08',
          patientBirthDate: '1979-05-12',
          patientGender: 'Nữ',
          physicalExam: { weight_kg: 51, height_cm: 180, bmi: 26 },
          metrics: [{ name: 'Acid Uric', value: 933.88, unit: 'µmol/L', refRange: '202 - 416' }],
        },
        {
          ...event,
          id: 'evt-3',
          date: '2025-06-20',
          physicalExam: { weight_kg: 62, height_cm: 170 },
          metrics: [{ name: 'Acid Uric', value: 390, unit: 'µmol/L', refRange: '202 - 416' }],
        },
      ],
      owner,
    );

    const flaggedEvent = auditedTimeline.find((item) => item.id === 'evt-2')!;
    const alerts = extractEventReviewAlerts(flaggedEvent);
    expect(alerts.hasAnyAlert).toBe(true);
    expect(alerts.hasAdminOrPhysicalAlert).toBe(true);
    expect(alerts.birthDateReason).toContain('Năm sinh trên phiếu');
    expect(alerts.genderReason).toContain('Giới tính trên phiếu');
    expect(alerts.weightReason).toContain('Cân nặng (51 kg)');
    expect(alerts.heightReason).toContain('Chiều cao (180 cm)');
    expect(alerts.bmiReason).toContain('BMI ghi nhận');
    expect(alerts.flaggedMetricCount).toBe(1);
    expect(alerts.generalReasons).toEqual([]);

    const profileWithAlerts: HealthProfile = {
      ...baseProfile,
      timeline: auditedTimeline,
    };

    // Lưu 1 lần (kể cả giữ nguyên số liệu gốc trên phiếu sau khi kiểm tra) sẽ đánh dấu đã đối chiếu và tắt cảnh báo vĩnh viễn
    const savedProfile = updateTimelineEventInProfile(
      profileWithAlerts,
      flaggedEvent,
      '2026-07-02T10:00:00.000Z',
    );
    const savedEvent = savedProfile.timeline.find((item) => item.id === 'evt-2')!;
    expect(savedEvent.reviewedAt).toBe('2026-07-02T10:00:00.000Z');
    expect(savedEvent.needsReview).toBeUndefined();
    expect(savedEvent.reviewNote).toBeUndefined();
    expect(savedEvent.physicalExam?.needsReview).toBeUndefined();
    expect(savedEvent.physicalExam?.reviewNote).toBeUndefined();
    expect(savedEvent.metrics[0].needsReview).toBeUndefined();
    expect(savedEvent.metrics[0].reviewNote).toBeUndefined();

    // Tải lại qua parseHealthProfile & mergeHealthProfiles vẫn giữ cảnh báo tắt
    const reparsed = parseHealthProfile(JSON.parse(JSON.stringify(savedProfile)), owner);
    const reparsedEvent = reparsed.timeline.find((item) => item.id === 'evt-2')!;
    expect(reparsedEvent.reviewedAt).toBe('2026-07-02T10:00:00.000Z');
    expect(reparsedEvent.needsReview).toBeUndefined();
    expect(reparsedEvent.physicalExam?.needsReview).toBeUndefined();
    expect(reparsedEvent.metrics[0].needsReview).toBeUndefined();

    const merged = mergeHealthProfiles(profileWithAlerts, reparsed, '2026-07-03T00:00:00.000Z');
    const mergedEvent = merged.timeline.find((item) => item.id === 'evt-2')!;
    expect(mergedEvent.reviewedAt).toBe('2026-07-02T10:00:00.000Z');
    expect(mergedEvent.needsReview).toBeUndefined();
    expect(mergedEvent.physicalExam?.needsReview).toBeUndefined();
    expect(mergedEvent.metrics[0].needsReview).toBeUndefined();
  });

  it('saves an edited review warning and keeps it active until explicitly acknowledged', () => {
    const owner = { ...member, name: 'Minh' };
    const flaggedEvent: HealthEvent = {
      ...event,
      needsReview: true,
      reviewNote: 'Cần đối chiếu kết quả với phiếu gốc.',
    };
    const profile = {
      ...createHealthProfile(owner, '2026-07-01T00:00:00.000Z'),
      timeline: [flaggedEvent],
    };

    const savedProfile = updateTimelineEventInProfile(
      profile,
      {
        ...flaggedEvent,
        needsReview: true,
        reviewNote: 'Đã sửa ghi chú: đối chiếu lại đơn vị glucose.',
      },
      '2026-07-02T10:00:00.000Z',
    );
    const savedEvent = savedProfile.timeline[0];

    expect(savedEvent.needsReview).toBe(true);
    expect(savedEvent.reviewNote).toBe('Đã sửa ghi chú: đối chiếu lại đơn vị glucose.');
    expect(savedEvent.reviewedAt).toBeUndefined();
    expect(parseHealthProfile(JSON.parse(JSON.stringify(savedProfile)), owner).timeline[0])
      .toMatchObject({
        needsReview: true,
        reviewNote: 'Đã sửa ghi chú: đối chiếu lại đơn vị glucose.',
      });

    const acknowledgedProfile = updateTimelineEventInProfile(
      savedProfile,
      savedEvent,
      '2026-07-03T10:00:00.000Z',
    );
    expect(acknowledgedProfile.timeline[0].needsReview).toBeUndefined();
    expect(acknowledgedProfile.timeline[0].reviewNote).toBeUndefined();
    expect(acknowledgedProfile.timeline[0].reviewedAt).toBe('2026-07-03T10:00:00.000Z');
  });

  it('extracts vitals review alerts including weightKg, bloodPressure, temperatureC, spo2Percent, and respiratoryRate', () => {
    const vitalsFlaggedEvent: HealthEvent = {
      ...event,
      needsReview: true,
      reviewNote:
        'Sinh hiệu weightKg trong nguồn document_d7f900f4-0e2a-4949-9625-6e72011c77e6.pdf (160) khác giá trị đã trích xuất (60.3); cần đối chiếu. Sinh hiệu bloodPressure trong nguồn kham.pdf (136/84) khác giá trị đã trích xuất (120/80); cần đối chiếu. Sinh hiệu temperatureC trong nguồn vien.pdf (38.5) khác giá trị đã trích xuất (36.8); cần đối chiếu.',
      physicalExam: {
        weight_kg: 60.3,
        bp_mmHg: '120/80',
        temperature_c: 36.8,
      },
    };

    const alerts = extractEventReviewAlerts(vitalsFlaggedEvent);
    expect(alerts.hasAnyAlert).toBe(true);
    expect(alerts.hasPhysicalAlert).toBe(true);
    expect(alerts.hasAdminOrPhysicalAlert).toBe(true);
    expect(alerts.weightReason).toContain('Sinh hiệu weightKg');
    expect(alerts.weightReason).toContain('160');
    expect(alerts.weightReason).toContain('60.3');
    expect(alerts.bpReason).toContain('Sinh hiệu bloodPressure');
    expect(alerts.temperatureReason).toContain('Sinh hiệu temperatureC');
    expect(alerts.generalReasons).toEqual([]);
  });

  it('repairs split-recoverable legacy collisions and flags overwritten eAG-as-Glucose and missing-RBC-with-NRBC until reviewed', () => {
    const owner: FamilyMember = {
      ...member,
      name: 'Trương Quang Minh',
      gender: 'male',
      birthDate: '2007-11-04',
    };

    const parsed = parseHealthProfile(
      {
        member: owner,
        timeline: [
          {
            ...event,
            id: 'minh-2025',
            date: '2025-01-07',
            title: 'Xét nghiệm máu 2025',
            metrics: [
              { category: 'Huyết học', name: 'Hồng Cầu (RBC)', standardKey: 'RBC', value: 5.11, unit: '10^6/µL', secondaryValue: 0, secondaryUnit: '10^3/µL', interpretationNote: 'Với máu cuống rốn, khoảng tham chiếu là: 0.03 - 4.8 (10^3/µL)' },
              { category: 'Huyết học', name: 'Huyết Sắc Tố (Hb)', standardKey: 'HGB', value: 14.7, unit: 'g/dL', secondaryValue: 28.8, secondaryUnit: 'pg', refRange: '13-17' },
              { category: 'Huyết học', name: 'Độ Phân Bố Kích Thước Tiểu Cầu (PDW)', standardKey: 'PLT', value: 254, unit: '10^3/µL', secondaryValue: 13.7, secondaryUnit: '10 GSD', refRange: '150-419' },
              { category: 'Nước tiểu', name: 'Bạch Cầu Hạt Ưa Axit (EOS)', standardKey: 'URINE_LEU', value: 0.22, unit: '10^3/µL', refRange: '0.02-0.5' },
              { category: 'Sinh hóa', name: 'HbA1c (NGSP)', standardKey: 'HBA1C', value: 5.3, unit: '%', refRange: '< 5.7' },
              { category: 'Sinh hóa', name: 'Ước Lượng Glucose Máu Trung Bình (eAG)', standardKey: 'GLUCOSE', value: 4.86, unit: 'mmol/L', secondaryValue: 105, secondaryUnit: 'mg/dL', refRange: '3.9-5.5' },
            ],
          },
          {
            ...event,
            id: 'minh-2026-11',
            date: '2026-11-29',
            title: 'Hồ sơ xét nghiệm máu 2026',
            metrics: [
              { category: 'Huyết học', name: 'Bạch Cầu (WBC)', standardKey: 'WBC', value: 4.7, unit: '10³/µL', secondaryValue: 51.9, secondaryUnit: '%' },
              { category: 'Huyết học', name: 'Hồng Cầu Nhân (NRBC)', standardKey: 'RBC', value: 0, unit: '10³/µL', secondaryValue: 0, secondaryUnit: '%', refRange: '0' },
              { category: 'Huyết học', name: 'Huyết Sắc Tố (Hb)', standardKey: 'HGB', value: 14.3, unit: 'g/dL', secondaryValue: 28.8, secondaryUnit: 'pg', refRange: '13 - 17' },
              { category: 'Huyết học', name: 'Thể Tích Khối HC (HCT)', standardKey: 'HCT', value: 44.2, unit: '%', refRange: '40 - 50' },
              { category: 'Huyết học', name: 'Thể Tích Trung Bình HC (MCV)', standardKey: 'MCV', value: 89.1, unit: 'fL', refRange: '83 - 101' },
              { category: 'Huyết học', name: 'Độ Phân Bố Kích Thước Tiểu Cầu (PDW)', standardKey: 'PLT', value: 271, unit: '10³/µL', secondaryValue: 13.8, secondaryUnit: '10 GSD', refRange: '150 - 419' },
              { category: 'Sinh hóa', name: 'HbA1c (NGSP)', standardKey: 'HBA1C', value: 5.4, unit: '%', refRange: 'Bình thường: <5.7' },
              { category: 'Sinh hóa', name: 'Định lượng Glucose lúc đói [Huyết Tương]', standardKey: 'GLUCOSE', value: 6.01, unit: 'mmol/L', secondaryValue: 108, secondaryUnit: 'mg/dL', refRange: 'Bình thường: 3.9-5.5; Tiền tiểu đường: 5.6-6.9; Tiểu đường: ≥7' },
            ],
          },
        ],
      },
      owner,
    );

    const evt2025 = parsed.timeline.find((e) => e.id === 'minh-2025')!;
    const keys2025 = new Map(evt2025.metrics.map((m) => [m.standardKey, m]));
    expect(keys2025.get('RBC')?.value).toBe(5.11);
    expect(keys2025.get('NRBC')?.value).toBe(0);
    expect(keys2025.get('HGB')?.value).toBe(14.7);
    expect(keys2025.get('MCH')?.value).toBe(28.8);
    expect(keys2025.get('PLT')?.value).toBe(254);
    expect(keys2025.get('PDW')?.value).toBe(13.7);
    expect(keys2025.get('EOS_#')).toMatchObject({ value: 0.22, category: 'Huyết học' });
    expect(keys2025.get('GLUCOSE')?.value).toBe(4.86);
    expect(keys2025.get('EAG')?.value).toBe(105);
    expect(evt2025.needsReview).toBeUndefined();

    const evt2026Nov = parsed.timeline.find((e) => e.id === 'minh-2026-11')!;
    const glucose2026 = evt2026Nov.metrics.find((m) => m.standardKey === 'GLUCOSE');
    const nrbc2026 = evt2026Nov.metrics.find((m) => m.standardKey === 'NRBC');
    const nrbcPct2026 = evt2026Nov.metrics.find((m) => m.standardKey === 'NRBC_PCT');

    expect(nrbc2026?.value).toBe(0);
    expect(nrbcPct2026?.value).toBe(0);
    expect(evt2026Nov.needsReview).toBe(true);
    expect(evt2026Nov.reviewNote).toContain('eAG ước lượng từ HbA1c');
    expect(evt2026Nov.reviewNote).toContain('Thiếu chỉ số Hồng cầu (RBC)');
    expect(glucose2026?.needsReview).toBe(true);
    expect(nrbc2026?.needsReview).toBe(true);

    // Khi người dùng chỉnh sửa Glucose thành 4.21 (76 mg/dL) và bổ sung RBC = 4.96 rồi lưu, mọi cảnh báo được tắt sạch
    const corrected = updateTimelineEventInProfile(
      parsed,
      {
        ...evt2026Nov,
        metrics: [
          ...evt2026Nov.metrics.map((m) =>
            m.standardKey === 'GLUCOSE'
              ? { ...m, value: 4.21, secondaryValue: 76, secondaryUnit: 'mg/dL', status: 'normal', needsAttention: false }
              : m,
          ),
          { category: 'Huyết học', name: 'Hồng Cầu (RBC)', standardKey: 'RBC', value: 4.96, unit: '10^6/µL', refRange: '4.5 - 5.5' },
        ],
      },
      '2026-12-01T10:00:00.000Z',
    );
    const savedNov = corrected.timeline.find((e) => e.id === 'minh-2026-11')!;
    expect(savedNov.needsReview).toBeUndefined();
    expect(savedNov.reviewNote).toBeUndefined();
    expect(savedNov.metrics.find((m) => m.standardKey === 'GLUCOSE')?.value).toBe(4.21);
    expect(corrected.summary.latestMetrics.GLUCOSE?.value).toBe(4.21);
  });

  it('ignores unit-only differences in bloodPressure comparisons and strips stale false-positive BP warnings', () => {
    const rawProfile = {
      schemaVersion: 2,
      member,
      timeline: [{
        ...event,
        sourceFileId: 'pdf-main',
        additionalSources: [{ driveFileId: 'bp-img', fileName: 'kham-benh-2026-11-27-trang1-4348.jpg' }],
        physicalExam: { bp_mmHg: '136/84 mmHg' },
        vitals: { bloodPressure: '136/84 mmHg', heightCm: null, weightKg: null },
        needsReview: true,
        reviewNote:
          'Sinh hiệu bloodPressure trong nguồn kham-benh-2026-11-27-trang1-4348.jpg (136/84) khác giá trị đã trích xuất (136/84 mmHg); cần đối chiếu.',
      }],
      sources: [
        {
          driveFileId: 'pdf-main',
          fileName: 'phieu-kham.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-11-27T08:00:00.000Z',
          status: 'processed',
          contentIndexPages: [],
        },
        {
          driveFileId: 'bp-img',
          fileName: 'kham-benh-2026-11-27-trang1-4348.jpg',
          mimeType: 'image/jpeg',
          uploadedAt: '2026-11-27T08:01:00.000Z',
          status: 'processed',
          mergedIntoFileId: 'pdf-main',
          contentIndexPages: ['Huyết áp: 136/84 mmHg.'],
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    };

    const parsedOnce = parseHealthProfile(rawProfile, member);
    expect(parsedOnce.timeline[0].needsReview).toBeUndefined();
    expect(parsedOnce.timeline[0].reviewNote).toBeUndefined();

    const savedFresh = {
      ...parsedOnce,
      summary: {
        ...parsedOnce.summary,
        narrative: 'Tóm tắt sạch.',
        narrativeUpdatedAt: new Date(
          Math.max(Date.now(), Date.parse(parsedOnce.timelineUpdatedAt || '') + 1000),
        ).toISOString(),
      },
    };
    const parsedTwice = parseHealthProfile(savedFresh, member);
    expect(parsedTwice.timelineUpdatedAt).toBe(savedFresh.timelineUpdatedAt);
    expect(isNarrativeSummaryCurrent(parsedTwice)).toBe(true);
  });

  it('preserves simultaneous DOB anomalies and source-index review notes without looping summary invalidation', () => {
    const owner: FamilyMember = {
      ...member,
      name: 'Vũ Thị Tú Anh',
      birthDate: '1981-03-15',
      gender: 'female',
    };
    const rawProfile = {
      schemaVersion: 2,
      member: owner,
      timeline: [{
        ...event,
        sourceFileId: 'pdf-main',
        additionalSources: [{ driveFileId: 'vitals-img', fileName: 'kham-trang1.jpg' }],
        patientBirthDate: '1983-03-15',
        physicalExam: { weight_kg: 52 },
        vitals: { bloodPressure: null, heightCm: null, weightKg: 52 },
      }],
      sources: [
        {
          driveFileId: 'pdf-main',
          fileName: 'phieu-kham.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-11-27T08:00:00.000Z',
          status: 'processed',
          contentIndexPages: [],
        },
        {
          driveFileId: 'vitals-img',
          fileName: 'kham-trang1.jpg',
          mimeType: 'image/jpeg',
          uploadedAt: '2026-11-27T08:01:00.000Z',
          status: 'processed',
          mergedIntoFileId: 'pdf-main',
          contentIndexPages: ['Cân nặng: 66.6 kg.'],
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    };

    const parsedOnce = parseHealthProfile(rawProfile, owner);
    expect(parsedOnce.timeline[0].reviewNote).toContain('Năm sinh trên phiếu');
    expect(parsedOnce.timeline[0].reviewNote).toContain('Sinh hiệu weightKg trong nguồn kham-trang1.jpg');

    const withFreshSummary: HealthProfile = {
      ...parsedOnce,
      summary: {
        ...parsedOnce.summary,
        narrative: 'Tóm tắt mới nhất.',
        narrativeUpdatedAt: new Date(
          Date.parse(parsedOnce.timelineUpdatedAt || '') + 1000,
        ).toISOString(),
      },
    };
    const parsedTwice = parseHealthProfile(withFreshSummary, owner);
    expect(parsedTwice.timeline[0].reviewNote).toContain('Năm sinh trên phiếu');
    expect(parsedTwice.timeline[0].reviewNote).toContain('Sinh hiệu weightKg trong nguồn kham-trang1.jpg');
    expect(parsedTwice.timelineUpdatedAt).toBe(parsedOnce.timelineUpdatedAt);
    expect(isNarrativeSummaryCurrent(parsedTwice)).toBe(true);

    const merged = mergeHealthProfiles(parsedTwice, withFreshSummary);
    expect(isNarrativeSummaryCurrent(merged)).toBe(true);
  });

  it('does not re-flag source mismatches after a user confirms and saves the event', () => {
    const rawProfile = {
      schemaVersion: 2,
      member,
      timeline: [{
        ...event,
        sourceFileId: 'pdf-main',
        additionalSources: [{ driveFileId: 'vitals-img', fileName: 'kham-trang1.jpg' }],
        physicalExam: { bp_mmHg: '120/80 mmHg' },
        vitals: { bloodPressure: '120/80 mmHg', heightCm: null, weightKg: null },
        reviewedAt: '2026-12-01T10:00:00.000Z',
      }],
      sources: [
        {
          driveFileId: 'pdf-main',
          fileName: 'phieu-kham.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-11-27T08:00:00.000Z',
          digitizedAt: '2026-11-27T08:05:00.000Z',
          status: 'processed',
          contentIndexPages: [],
        },
        {
          driveFileId: 'vitals-img',
          fileName: 'kham-trang1.jpg',
          mimeType: 'image/jpeg',
          uploadedAt: '2026-11-27T08:01:00.000Z',
          digitizedAt: '2026-11-27T08:05:00.000Z',
          status: 'processed',
          mergedIntoFileId: 'pdf-main',
          contentIndexPages: ['Huyết áp: 136/84 mmHg.'],
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    };

    const parsed = parseHealthProfile(rawProfile, member);
    expect(parsed.timeline[0].needsReview).toBeUndefined();
    expect(parsed.timeline[0].reviewNote).toBeUndefined();
  });

  it('keeps narrative summary current across mergeHealthEvents + Drive parse/merge round-trips for Trương Quang Minh', () => {
    const minhMember: FamilyMember = {
      id: 'member_d246969b-7e0',
      name: 'Trương Quang Minh',
      role: 'son',
      gender: 'male',
      birthDate: '2007-11-04',
      driveFolderId: 'minh-folder',
      profileFileId: 'minh-profile',
    };

    const page1: HealthEvent = {
      ...event,
      id: 'minh-2026-11',
      sourceFileId: 'src-2026-1',
      sourceFileName: 'xet-nghiem-mau-2026-1.jpg',
      date: '2026-11-29',
      title: 'Hồ sơ xét nghiệm máu 2026',
      recordedAt: '2026-11-29T08:00:00.000Z',
      recommendations: [],
      physicalExam: {
        bp_mmHg: undefined,
        weight_kg: undefined,
      },
      extractedData: {},
      metrics: [
        { category: 'Huyết học', name: 'Bạch Cầu (WBC)', standardKey: 'WBC', value: 4.7, unit: '10³/µL', secondaryValue: 51.9, secondaryUnit: '%' },
        { category: 'Huyết học', name: 'Hồng Cầu Nhân (NRBC)', standardKey: 'RBC', value: 0, unit: '10³/µL', secondaryValue: 0, secondaryUnit: '%', refRange: '0' },
        { category: 'Huyết học', name: 'Huyết Sắc Tố (Hb)', standardKey: 'HGB', value: 14.3, unit: 'g/dL', secondaryValue: 28.8, secondaryUnit: 'pg', refRange: '13 - 17' },
      ],
    };
    const page2: HealthEvent = {
      ...event,
      id: 'minh-2026-11-p2',
      sourceFileId: 'src-2026-2',
      sourceFileName: 'xet-nghiem-mau-2026-2.jpg',
      date: '2026-11-29',
      title: 'Hồ sơ xét nghiệm máu 2026 (trang 2)',
      recordedAt: '2026-11-29T08:05:00.000Z',
      recommendations: [],
      metrics: [
        { category: 'Sinh hóa', name: 'HbA1c (NGSP)', standardKey: 'HBA1C', value: 5.4, unit: '%', refRange: 'Bình thường: <5.7' },
        { category: 'Sinh hóa', name: 'Định lượng Glucose lúc đói [Huyết Tương]', standardKey: 'GLUCOSE', value: 6.01, unit: 'mmol/L', secondaryValue: 108, secondaryUnit: 'mg/dL', refRange: 'Bình thường: 3.9-5.5' },
      ],
    };
    const event2025: HealthEvent = {
      ...event,
      id: 'minh-2025',
      sourceFileId: 'src-2025',
      sourceFileName: 'xet-nghiem-mau-2025.jpg',
      date: '2025-11-10',
      title: 'Hồ sơ xét nghiệm máu 2025',
      recordedAt: '2025-11-10T08:00:00.000Z',
      metrics: [
        { category: 'Huyết học', name: 'Hồng Cầu (RBC)', standardKey: 'RBC', value: 5.11, unit: '10^6/µL' },
        { category: 'Sinh hóa', name: 'HbA1c (NGSP)', standardKey: 'HBA1C', value: 5.3, unit: '%' },
        { category: 'Sinh hóa', name: 'Ước Lượng Glucose Máu Trung Bình (eAG)', standardKey: 'GLUCOSE', value: 4.86, unit: 'mmol/L', secondaryValue: 105, secondaryUnit: 'mg/dL' },
      ],
    };

    const merged2026 = mergeHealthEvents(page1, page2, '2026-12-01T08:00:00.000Z');
    const localBase = createHealthProfile(minhMember, '2026-12-01T08:00:00.000Z');
    const localBeforeRemote: HealthProfile = {
      ...localBase,
      timeline: [merged2026, event2025],
      timelineUpdatedAt: '2026-12-01T08:00:00.000Z',
      dataUpdatedAt: '2026-12-01T08:00:00.000Z',
      summary: {
        ...summarizeTimeline([merged2026, event2025], undefined, minhMember),
        narrative: 'Tóm tắt bác sĩ gia đình cho Trương Quang Minh.',
        narrativeUpdatedAt: '2026-12-01T08:10:00.000Z',
      },
      updatedAt: '2026-12-01T08:10:00.000Z',
    };

    // Simulate Drive saveHealthProfileRemote round-trip #1 (merge empty remote + JSON serialize/parse)
    const firstDriveMerged = mergeHealthProfiles(localBase, localBeforeRemote, '2026-12-01T08:10:05.000Z');
    const driveJsonParsed1 = parseHealthProfile(
      JSON.parse(JSON.stringify(firstDriveMerged)),
      minhMember,
    );

    expect(createNarrativeSummarySourceSnapshot(driveJsonParsed1)).toBe(
      createNarrativeSummarySourceSnapshot(firstDriveMerged),
    );

    // Stamp fresh narrativeUpdatedAt strictly after dataUpdatedAt and simulate saveHealthProfileRemote round-trip #2
    const freshNarrativeAt = new Date(
      Date.parse(driveJsonParsed1.dataUpdatedAt || '2026-12-01T08:10:05.000Z') + 1000,
    ).toISOString();
    const withFreshSummary: HealthProfile = {
      ...driveJsonParsed1,
      summary: {
        ...driveJsonParsed1.summary,
        narrative: 'Tóm tắt mới nhất sau OCR.',
        narrativeUpdatedAt: freshNarrativeAt,
      },
      updatedAt: freshNarrativeAt,
    };

    const secondDriveMerged = mergeHealthProfiles(
      driveJsonParsed1,
      withFreshSummary,
      '2026-12-01T08:15:00.000Z',
    );
    expect(secondDriveMerged.timelineUpdatedAt).toBe(driveJsonParsed1.timelineUpdatedAt);
    expect(secondDriveMerged.dataUpdatedAt).toBe(driveJsonParsed1.dataUpdatedAt);
    expect(secondDriveMerged.timeline.find((e) => e.id === 'minh-2026-11')?.recordedAt).toBe(
      driveJsonParsed1.timeline.find((e) => e.id === 'minh-2026-11')?.recordedAt,
    );
    expect(createNarrativeSummarySourceSnapshot(secondDriveMerged)).toBe(
      createNarrativeSummarySourceSnapshot(driveJsonParsed1),
    );
    expect(isNarrativeSummaryCurrent(secondDriveMerged)).toBe(true);
  });

  it('clears nextFollowUp matching expectedResultDate without re-triggering reconcile change on reload', () => {
    const rawProfile = {
      schemaVersion: 2,
      member,
      timeline: [{
        ...event,
        sourceFileId: 'src-lab-follow',
        date: '2026-11-29',
        expectedResultDate: '2026-12-05',
        expectedResultDescription: 'Kết quả nuôi cấy',
        nextFollowUp: '2026-12-05',
        physicalExam: { weight_kg: 52, bp_mmHg: '120/80' },
        vitals: { weightKg: 52, bloodPressure: '120/80', heightCm: null },
      }],
      sources: [
        {
          driveFileId: 'src-lab-follow',
          fileName: 'phieu-hen-ket-qua.jpg',
          mimeType: 'image/jpeg',
          uploadedAt: '2026-11-29T08:00:00.000Z',
          status: 'processed',
          contentIndexPages: ['Hẹn trả kết quả nuôi cấy ngày 05/12/2026. Cân nặng: 60 kg.'],
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    };

    const parsedOnce = parseHealthProfile(rawProfile, member);
    expect(parsedOnce.timeline[0].expectedResultDate).toBe('2026-12-05');
    expect(parsedOnce.timeline[0].nextFollowUp).toBeUndefined();
    expect(parsedOnce.timeline[0].needsReview).toBe(true);

    const savedFresh: HealthProfile = {
      ...parsedOnce,
      summary: {
        ...parsedOnce.summary,
        narrative: 'Tóm tắt đã cập nhật.',
        narrativeUpdatedAt: new Date(
          Date.parse(parsedOnce.timelineUpdatedAt || '') + 1000,
        ).toISOString(),
      },
    };
    const parsedTwice = parseHealthProfile(JSON.parse(JSON.stringify(savedFresh)), member);
    expect(parsedTwice.timeline[0].nextFollowUp).toBeUndefined();
    expect(parsedTwice.timelineUpdatedAt).toBe(parsedOnce.timelineUpdatedAt);
    expect(isNarrativeSummaryCurrent(parsedTwice)).toBe(true);
  });

  it('preserves and merges medicationSettings, medicationOverrides, and 35-day rolling medicationLogs without invalidating AI analysis', () => {
    const base: HealthProfile = {
      ...createHealthProfile(member, '2026-12-01T08:00:00.000Z'),
      timeline: [event],
      timelineUpdatedAt: '2026-12-01T08:00:00.000Z',
      summary: {
        latestDiagnoses: ['Thiếu máu'],
        latestMetrics: {},
        narrative: 'Tóm tắt ổn định.',
        narrativeUpdatedAt: '2026-12-01T09:00:00.000Z',
      },
      aiAnalysis: {
        analyzedAt: '2026-12-01T09:00:00.000Z',
        overviewSummary: 'Phân tích AI',
      },
    };

    const pruned = sanitizeMedicationLogs(
      {
        '2026-10-01': { 'evt::med::morning': { taken: true, updatedAt: '2026-10-01T08:00:00.000Z' } },
        '2026-12-04': { 'evt::med::morning': { taken: true, updatedAt: '2026-12-04T08:00:00.000Z' } },
      },
      '2026-12-04T12:00:00.000Z',
    );
    expect(pruned?.['2026-10-01']).toBeUndefined();
    expect(pruned?.['2026-12-04']?.['evt::med::morning']?.taken).toBe(true);

    const localEdited: HealthProfile = {
      ...base,
      medicationSettings: {
        reminderEnabled: true,
        slotTimes: {
          morning: '06:45',
          noon: '11:30',
          afternoon: '17:30',
          evening: '21:15',
        },
        updatedAt: '2026-12-04T07:00:00.000Z',
      },
      medicationOverrides: {
        'evt-1::losartan': {
          medicationKey: 'evt-1::losartan',
          isMaintenance: true,
          startDate: '2026-12-06',
          updatedAt: '2026-12-04T07:10:00.000Z',
        },
      },
      medicationLogs: {
        '2026-12-04': {
          'evt-1::losartan::morning': {
            taken: true,
            takenAt: '2026-12-04T07:15:00.000Z',
            updatedAt: '2026-12-04T07:15:00.000Z',
          },
        },
      },
    };

    const parsed = parseHealthProfile(localEdited, member);
    expect(parsed.medicationSettings?.slotTimes.morning).toBe('06:45');
    expect(parsed.medicationOverrides?.['evt-1::losartan']?.isMaintenance).toBe(true);
    expect(parsed.medicationOverrides?.['evt-1::losartan']?.startDate).toBe('2026-12-06');
    expect(parsed.medicationLogs?.['2026-12-04']?.['evt-1::losartan::morning']?.taken).toBe(true);
    expect(createNarrativeSummarySourceSnapshot(parsed)).toBe(createNarrativeSummarySourceSnapshot(base));
    expect(isNarrativeSummaryCurrent(parsed)).toBe(true);

    const remoteOlder: HealthProfile = {
      ...base,
      medicationSettings: {
        reminderEnabled: false,
        slotTimes: {
          morning: '08:00',
          noon: '12:00',
          afternoon: '18:00',
          evening: '22:00',
        },
        updatedAt: '2026-12-03T07:00:00.000Z',
      },
      medicationLogs: {
        '2026-12-04': {
          'evt-1::losartan::evening': {
            taken: true,
            takenAt: '2026-12-04T21:00:00.000Z',
            updatedAt: '2026-12-04T21:00:00.000Z',
          },
        },
      },
    };

    const merged = mergeHealthProfiles(remoteOlder, parsed, '2026-12-04T21:05:00.000Z');
    expect(merged.medicationSettings?.slotTimes.morning).toBe('06:45');
    expect(merged.medicationLogs?.['2026-12-04']?.['evt-1::losartan::morning']?.taken).toBe(true);
    expect(merged.medicationLogs?.['2026-12-04']?.['evt-1::losartan::evening']?.taken).toBe(true);
    expect(merged.aiAnalysisInvalidatedAt).toBeUndefined();
  });

  it('clears expectedResultDate pending pathology notice once histopathology extractedData is merged into the same event', () => {
    const parsed = parseHealthProfile(
      {
        schemaVersion: 2,
        member,
        timeline: [
          {
            ...event,
            date: '2026-11-27',
            title: 'Hồ sơ khám tổng quát',
            type: 'comprehensive_exam',
            expectedResultDate: '2026-12-04',
            expectedResultDescription: 'Kết quả giải phẫu bệnh',
            extractedData: {
              PathCode: 'G26-32483',
              'Vị trí sinh thiết': 'ĐẠI TRÀNG SIGMA, TRỰC TRÀNG',
              'Nhận xét vi thể': 'U tuyến ống, nghịch sản độ thấp.',
              'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
            },
          },
        ],
        sources: [],
        summary: {
          latestDiagnoses: [],
          latestMetrics: {},
        },
      },
      member,
    );

    expect(parsed.summary.clinicalPendingItems || []).not.toContain(
      'Kết quả giải phẫu bệnh dự kiến 04/12/2026.',
    );
  });

  it('never recovers vitals from doctor advice blocks and retroactively cleans advice-leaked BP readings idempotently', () => {
    const rawProfileWithSource = {
      schemaVersion: 2,
      member,
      timeline: [
        {
          ...event,
          id: 'rx-2026-12-15',
          sourceFileId: 'src-rx-1215',
          sourceFileName: 'don-thuoc-2026-12-15.jpg',
          type: 'prescription',
          date: '2026-12-15',
          title: 'Đơn thuốc điều trị rối loạn lipid máu',
          physicalExam: { bp_mmHg: '100/60' },
          vitals: { bloodPressure: '100/60', heightCm: null, weightKg: null },
          recommendations: [
            'Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn, giảm stress.',
          ],
          advice: 'Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn, giảm stress.',
          metrics: [
            { name: 'HbA1c', standardKey: 'HBA1C', value: 6.1, unit: '%' },
            { name: 'Huyết áp mục tiêu', value: '100/60–130/80mmHg', unit: 'mmHg' },
          ],
        },
        {
          ...event,
          id: 'rx-2026-12-16-no-source',
          sourceFileId: 'missing-src',
          type: 'prescription',
          date: '2026-12-16',
          title: 'Đơn thuốc không kèm source index',
          physicalExam: { bp_mmHg: '100/60' },
          vitals: { bloodPressure: '100/60', heightCm: null, weightKg: null },
          advice: 'Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn.',
        },
      ],
      sources: [
        {
          driveFileId: 'src-rx-1215',
          fileName: 'don-thuoc-2026-12-15.jpg',
          mimeType: 'image/jpeg',
          uploadedAt: '2026-12-15T10:00:00.000Z',
          status: 'processed',
          contentIndexPages: [
            'ĐƠN THUỐC\nChẩn đoán: Rối loạn lipid máu\nLời dặn: Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn, giảm stress.\nDuy trì cân nặng: 55 kg\nHẹn tái khám: 15/03/2027',
          ],
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
    };

    const parsedOnce = parseHealthProfile(rawProfileWithSource, member);
    const cleanedWithSource = parsedOnce.timeline.find((item) => item.id === 'rx-2026-12-15')!;
    const cleanedWithoutSource = parsedOnce.timeline.find((item) => item.id === 'rx-2026-12-16-no-source')!;

    expect(cleanedWithSource.physicalExam?.bp_mmHg).toBeUndefined();
    expect(cleanedWithSource.vitals?.bloodPressure).toBeNull();
    expect(cleanedWithSource.vitals?.weightKg).toBeNull();
    expect(cleanedWithSource.nextFollowUp).toBe('2027-03-15');
    expect(cleanedWithSource.metrics.map((m) => m.name)).toEqual(['HbA1c']);

    expect(cleanedWithoutSource.physicalExam?.bp_mmHg).toBeUndefined();
    expect(cleanedWithoutSource.vitals?.bloodPressure).toBeNull();

    const withFreshSummary: HealthProfile = {
      ...parsedOnce,
      summary: {
        ...parsedOnce.summary,
        narrative: 'Tóm tắt sạch sau khi loại huyết áp mục tiêu.',
        narrativeUpdatedAt: new Date(
          Date.parse(parsedOnce.timelineUpdatedAt || '') + 1000,
        ).toISOString(),
      },
    };
    const parsedTwice = parseHealthProfile(JSON.parse(JSON.stringify(withFreshSummary)), member);
    expect(parsedTwice.timelineUpdatedAt).toBe(parsedOnce.timelineUpdatedAt);
    expect(isNarrativeSummaryCurrent(parsedTwice)).toBe(true);
  });

  it('resets advice section filtering at page boundaries so page 2 measured BP is still recovered', () => {
    const parsed = parseHealthProfile(
      {
        schemaVersion: 2,
        member,
        timeline: [
          {
            ...event,
            id: 'multi-page-1',
            sourceFileId: 'src-mp',
            type: 'comprehensive_exam',
            date: '2026-12-10',
            physicalExam: undefined,
            vitals: undefined,
          },
        ],
        sources: [
          {
            driveFileId: 'src-mp',
            fileName: 'kham-2-trang.pdf',
            mimeType: 'application/pdf',
            uploadedAt: '2026-12-10T08:00:00.000Z',
            status: 'processed',
            contentIndexPages: [
              'Đơn thuốc cũ\nLời dặn: Duy trì huyết áp từ 100/60–130/80mmHg.',
              'KHÁM THỂ LỰC\nHuyết áp: 122/78 mmHg\nCân nặng: 60 kg',
            ],
          },
        ],
        summary: { latestDiagnoses: [], latestMetrics: {} },
      },
      member,
    );

    expect(parsed.timeline[0].physicalExam?.bp_mmHg).toBe('122/78');
    expect(parsed.timeline[0].physicalExam?.weight_kg).toBe(60);
  });
});
