import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';
import {
  DUPLICATE_RAW_ENTRY_RETENTION_MS,
  isExpiredDuplicateRawEntry,
  resolveRawDocumentEventDate,
  sortRawDocumentsByEventDate,
} from './rawDocumentOrdering';

const member: FamilyMember = {
  id: 'member-1',
  name: 'Thành viên',
  driveFolderId: 'raw-folder',
  profileFileId: 'profile-file',
};

const profile: HealthProfile = {
  schemaVersion: 2,
  member,
  timeline: [
    {
      id: 'event-1',
      sourceFileId: 'source-primary',
      sourceFileName: 'primary.pdf',
      additionalSources: [{ driveFileId: 'source-attached', fileName: 'attached.jpg' }],
      type: 'test_result',
      title: 'Xét nghiệm',
      date: '2025-03-10',
      diagnoses: [],
      medications: [],
      metrics: [],
      recordedAt: '2025-03-10T09:00:00.000Z',
    },
    {
      id: 'event-2',
      sourceFileId: 'source-contributed',
      sourceFileName: 'contributed.pdf',
      type: 'test_result',
      title: 'Khám bổ sung',
      date: '2026-01-15',
      diagnoses: [],
      medications: [],
      metrics: [],
      recordedAt: '2026-01-15T09:00:00.000Z',
    },
  ],
  sources: [
    {
      driveFileId: 'source-canonical',
      fileName: 'canonical.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-01-15T09:00:00.000Z',
      status: 'processed',
      sourceContributions: [{
        sourceDriveFileId: 'source-absorbed',
        fileName: 'absorbed.pdf',
        fileHash: 'hash-1',
        hashAlgorithm: 'sha256',
        uploadedAt: '2026-01-15T08:00:00.000Z',
        disposition: 'included',
        reason: 'More complete source',
        mergedIntoEventId: 'event-2',
      }],
    },
  ],
  summary: { latestDiagnoses: [], latestMetrics: {} },
  createdAt: '2025-01-01T00:00:00.000Z',
  updatedAt: '2026-01-15T09:00:00.000Z',
};

describe('raw document ordering', () => {
  it('resolves dates from primary, attached, and absorbed source links', () => {
    expect(resolveRawDocumentEventDate(profile, 'source-primary')).toBe('2025-03-10');
    expect(resolveRawDocumentEventDate(profile, 'source-attached')).toBe('2025-03-10');
    expect(resolveRawDocumentEventDate(profile, 'source-absorbed')).toBe('2026-01-15');
  });

  it('sorts by newest linked medical event and puts undated entries afterward', () => {
    const entries = [
      { fileName: 'later-upload.pdf', eventDate: '2025-03-10', isErrorOrPending: false, isMergedAway: false },
      { fileName: 'pending.pdf', isErrorOrPending: true, isMergedAway: false },
      { fileName: 'earlier-upload.pdf', eventDate: '2026-01-15', isErrorOrPending: false, isMergedAway: false },
    ];

    expect(sortRawDocumentsByEventDate(entries).map((entry) => entry.fileName)).toEqual([
      'earlier-upload.pdf',
      'later-upload.pdf',
      'pending.pdf',
    ]);
  });

  it('keeps event groups contiguous and expires duplicate rows after three upload-days', () => {
    const now = Date.parse('2026-12-04T00:00:00.000Z');
    const entries = [
      { fileName: 'other.pdf', eventDate: '2026-01-15', groupKey: 'event-b', isErrorOrPending: false, isMergedAway: false },
      { fileName: 'same-event-b.jpg', eventDate: '2026-01-15', groupKey: 'event-b', isErrorOrPending: false, isMergedAway: false },
      { fileName: 'event-a.pdf', eventDate: '2026-01-15', groupKey: 'event-a', isErrorOrPending: false, isMergedAway: false },
    ];

    expect(sortRawDocumentsByEventDate(entries).map((entry) => entry.groupKey)).toEqual([
      'event-a',
      'event-b',
      'event-b',
    ]);
    expect(isExpiredDuplicateRawEntry(
      new Date(now - DUPLICATE_RAW_ENTRY_RETENTION_MS).toISOString(),
      now,
    )).toBe(true);
    expect(isExpiredDuplicateRawEntry(
      new Date(now - DUPLICATE_RAW_ENTRY_RETENTION_MS + 1).toISOString(),
      now,
    )).toBe(false);
  });
});
