import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthEvent, HealthProfile } from '../types';
import {
  buildFollowUpDismissKey,
  filterVisibleFollowUpReminders,
  formatConciseDiagnosis,
  formatFollowUpConditions,
  getFollowUpRemindersForSignedInMember,
  readDismissedFollowUpKeys,
  saveDismissedFollowUpKeys,
} from './followUpReminders';

function makeMember(id: string, email: string): FamilyMember {
  return {
    id,
    name: id,
    email,
    driveFolderId: `folder-${id}`,
    profileFileId: `profile-${id}`,
  };
}

function makeEvent(id: string, nextFollowUp: string): HealthEvent {
  return {
    id,
    sourceFileId: `source-${id}`,
    sourceFileName: 'report.pdf',
    type: 'medical_report',
    title: `Event ${id}`,
    date: '2026-01-01',
    diagnoses: [],
    medications: [],
    metrics: [],
    nextFollowUp,
    recordedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeProfile(member: FamilyMember, nextFollowUp: string): HealthProfile {
  return {
    schemaVersion: 2,
    member,
    timeline: [makeEvent(member.id, nextFollowUp)],
    sources: [],
    summary: { latestDiagnoses: [], latestMetrics: {} },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('getFollowUpRemindersForSignedInMember', () => {
  const memberA = makeMember('member-a', 'a@example.com');
  const memberB = makeMember('member-b', 'b@example.com');
  const profiles = {
    [memberA.id]: makeProfile(memberA, '2026-12-14'),
    [memberB.id]: makeProfile(memberB, '2026-12-15'),
  };

  it('returns reminders only from the profile linked to the signed-in email', () => {
    const reminders = getFollowUpRemindersForSignedInMember(
      [memberA, memberB],
      profiles,
      'A@example.com',
      new Date(2026, 11, 10, 12),
    );

    expect(reminders).toHaveLength(1);
    expect(reminders[0].member.id).toBe('member-a');
    expect(reminders[0].event.id).toBe('member-a');
    expect(reminders[0].daysRemaining).toBe(4);
  });

  it('returns no reminders if the signed-in account has no linked member profile', () => {
    expect(getFollowUpRemindersForSignedInMember(
      [memberA, memberB],
      profiles,
      'unknown@example.com',
      new Date(2026, 11, 10, 12),
    )).toEqual([]);
  });

  it('ignores malformed dates and all dates before today', () => {
    const member = makeMember('member-c', 'c@example.com');
    const profile = makeProfile(member, '2026-12-03');
    profile.timeline.push(makeEvent('invalid', '2026-02-30'));
    profile.timeline.push(makeEvent('yesterday', '2026-12-03'));
    profile.timeline.push(makeEvent('today', '2026-12-05'));

    const reminders = getFollowUpRemindersForSignedInMember(
      [member],
      { [member.id]: profile },
      member.email || null,
      new Date(2026, 11, 5, 12),
    );
    expect(reminders.map((item) => item.event.id)).toEqual(['today']);
  });
});

describe('formatFollowUpConditions', () => {
  it('strips ICD codes and verbose qualifiers while keeping all main conditions', () => {
    const text = formatFollowUpConditions(
      [
        'Đái tháo đường không phụ thuộc insuline (E11)',
        'Bệnh tăng huyết áp vô căn (nguyên phát) (I10)',
      ],
      'Khám ngoại trú',
    );
    expect(text).toBe('Đái tháo đường, Tăng huyết áp');
  });

  it('caps overly long lists concisely and avoids duplicates', () => {
    const text = formatFollowUpConditions([
      'Đái tháo đường không phụ thuộc insulin (E11)',
      'Đái tháo đường',
      'Bệnh tăng huyết áp vô căn (I10)',
      'Rối loạn chuyển hóa lipoprotein và tình trạng tăng lipid máu khác (E78)',
      'Viêm dạ dày (K29)',
    ]);
    expect(text).toBe('Đái tháo đường, Tăng huyết áp, Rối loạn lipid máu (+1 khác)');
  });

  it('falls back cleanly to cleaned title when diagnoses are empty', () => {
    expect(formatConciseDiagnosis('Khám đái tháo đường (E11)')).toBe('Khám đái tháo đường');
    expect(formatFollowUpConditions([], 'Khám định kỳ')).toBe('Khám định kỳ');
  });
});

describe('follow-up dismissal persistence', () => {
  it('builds keys, stores unique keys cleanly, and filters dismissed follow-up dates', () => {
    const store = new Map<string, string>();
    const memoryStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    } as unknown as Storage;

    const saved = saveDismissedFollowUpKeys(
      [
        buildFollowUpDismissKey('evt-1', '2026-12-14'),
        buildFollowUpDismissKey('evt-1', '2026-12-14'),
        'invalid-key',
      ],
      memoryStorage,
    );

    expect(saved).toEqual(['evt-1::2026-12-14']);
    expect(readDismissedFollowUpKeys(memoryStorage)).toEqual(['evt-1::2026-12-14']);

    const member = makeMember('member-a', 'a@example.com');
    const reminders = [
      {
        member,
        event: makeEvent('evt-1', '2026-12-14'),
        followUpDate: '2026-12-14',
        daysRemaining: 4,
      },
      {
        member,
        event: makeEvent('evt-1', '2026-12-28'),
        followUpDate: '2026-12-28',
        daysRemaining: 18,
      },
      {
        member,
        event: makeEvent('evt-2', '2026-12-16'),
        followUpDate: '2026-12-16',
        daysRemaining: 6,
      },
    ];

    const visible = filterVisibleFollowUpReminders(
      reminders,
      readDismissedFollowUpKeys(memoryStorage),
    );
    expect(visible.map((item) => `${item.event.id}::${item.followUpDate}`)).toEqual([
      'evt-1::2026-12-28',
      'evt-2::2026-12-16',
    ]);
  });
});


