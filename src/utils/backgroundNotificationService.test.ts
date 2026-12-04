import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => false },
}));
vi.mock('@capacitor/local-notifications', () => ({
  LocalNotifications: {
    checkPermissions: vi.fn(),
    requestPermissions: vi.fn(),
    schedule: vi.fn(),
    cancel: vi.fn(),
  },
}));
vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn() },
}));

import {
  buildBatchCompleteNotificationContent,
  buildBatchProgressNotificationContent,
  buildFollowUpNotificationPlan,
  buildMedicationNotificationPlan,
} from './backgroundNotificationService';

describe('buildBatchProgressNotificationContent', () => {
  it('shows the file count, current stage, and rounded progress concisely', () => {
    expect(buildBatchProgressNotificationContent({
      current: 2,
      total: 5,
      fileName: 'ket-qua-xet-nghiem.pdf',
      phase: 'Nhận dạng',
      progressPercent: 43.6,
    })).toEqual({
      title: 'Đang số hóa 2/5',
      body: 'ket-qua-xet-nghiem.pdf · Nhận dạng · 44%',
    });
  });

  it('clamps progress and keeps long filenames within the notification body limit', () => {
    const content = buildBatchProgressNotificationContent({
      current: 1,
      total: 1,
      fileName: `${'a'.repeat(60)}.pdf`,
      progressPercent: 120,
    });

    expect(content.body).toBe(`${'a'.repeat(48)} · 100%`);
  });
});

describe('buildFollowUpNotificationPlan', () => {
  it('schedules notifications at 9 AM three days before and on the appointment date', () => {
    const now = new Date(2026, 10, 10, 8);
    const plan = buildFollowUpNotificationPlan([{
      eventId: 'event-1',
      eventTitle: 'Tái khám',
      followUpDate: '2026-11-20',
      memberName: 'Lan',
    }], now);

    expect(plan).toHaveLength(2);
    expect(plan.map(({ at }) => at)).toEqual([
      new Date(2026, 10, 17, 9),
      new Date(2026, 10, 20, 9),
    ]);
    expect(plan.map(({ title }) => title)).toEqual([
      'Nhắc lịch tái khám',
      'Lịch tái khám hôm nay',
    ]);
    expect(plan[0].body).toContain('Lan: Tái khám');
  });

  it('does not schedule past times, past appointments, or invalid dates', () => {
    const now = new Date(2026, 10, 17, 10);
    const plan = buildFollowUpNotificationPlan([
      {
        eventId: 'today',
        eventTitle: 'Hôm nay',
        followUpDate: '2026-11-17',
        memberName: 'Lan',
      },
      {
        eventId: 'past',
        eventTitle: 'Đã qua',
        followUpDate: '2026-11-16',
        memberName: 'Lan',
      },
      {
        eventId: 'invalid',
        eventTitle: 'Sai ngày',
        followUpDate: '2026-02-30',
        memberName: 'Lan',
      },
    ], now);

    expect(plan).toHaveLength(0);
  });

  it('assigns unique IDs to multiple reminders for the same date', () => {
    const plan = buildFollowUpNotificationPlan([
      { eventId: 'one', eventTitle: 'Khám 1', followUpDate: '2026-11-20', memberName: 'Lan' },
      { eventId: 'two', eventTitle: 'Khám 2', followUpDate: '2026-11-20', memberName: 'Lan' },
    ], new Date(2026, 10, 10, 8));

    expect(new Set(plan.map(({ id }) => id)).size).toBe(4);
  });
});

describe('buildBatchCompleteNotificationContent', () => {
  it('formats notification body with target member name when provided', () => {
    const content = buildBatchCompleteNotificationContent({
      total: 1,
      memberName: 'Vũ Thị Tú Anh',
    });
    expect(content).toEqual({
      title: 'Đã xử lý 1 tài liệu',
      body: 'Đã lưu vào hồ sơ Vũ Thị Tú Anh.',
    });
  });

  it('formats notification body with multiple member names', () => {
    const content = buildBatchCompleteNotificationContent({
      total: 2,
      memberName: 'Vũ Thị Tú Anh & Trương Anh Tuấn',
    });
    expect(content).toEqual({
      title: 'Đã xử lý 2 tài liệu',
      body: 'Đã lưu vào hồ sơ Vũ Thị Tú Anh & Trương Anh Tuấn.',
    });
  });

  it('formats generic body without member name when not provided', () => {
    const content = buildBatchCompleteNotificationContent({
      total: 3,
    });
    expect(content).toEqual({
      title: 'Đã xử lý 3 tài liệu',
      body: 'Đã lưu vào hồ sơ.',
    });
  });

  it('formats failure notice when some files failed', () => {
    const content = buildBatchCompleteNotificationContent({
      total: 3,
      failedCount: 1,
      memberName: 'Vũ Thị Tú Anh',
    });
    expect(content).toEqual({
      title: 'Đã xử lý 2/3 tài liệu',
      body: '1 tài liệu cần thử lại.',
    });
  });
});

describe('buildMedicationNotificationPlan', () => {
  it('plans 7-day grouped reminders 30 minutes before each slot, skipping past slots, completed-today slots, postponed starts, and expired meds', () => {
    const now = new Date(2026, 11, 4, 11, 20, 0); // 2026-12-04 11:20 (noon 11:30 - 30m = 11:00 already passed)
    const plan = buildMedicationNotificationPlan({
      memberId: 'member-1',
      memberName: 'Tuấn',
      enabled: true,
      now,
      horizonDays: 3,
      slots: [
        {
          slotId: 'morning',
          label: 'Sáng',
          time: '07:00', // fires 06:30 -> already passed today
          allTakenToday: false,
          items: [
            {
              name: 'Losartan 50mg',
              dosePerIntake: '1 viên',
              isMaintenance: true,
              takenToday: false,
            },
          ],
        },
        {
          slotId: 'noon',
          label: 'Trưa',
          time: '11:30', // fires 11:00 -> already passed at 11:20
          allTakenToday: false,
          items: [
            {
              name: 'Vitamin D3',
              dosePerIntake: '1 viên',
              isMaintenance: false,
              startDate: '2026-12-05', // delayed start tomorrow
              endDate: '2026-12-05', // valid on 12-05 only
              takenToday: false,
            },
          ],
        },
        {
          slotId: 'evening',
          label: 'Tối',
          time: '21:00', // fires 20:30
          allTakenToday: false,
          items: [
            {
              name: 'Atorvastatin 20mg',
              dosePerIntake: '1 viên',
              isMaintenance: true,
              takenToday: false,
            },
          ],
        },
      ],
    });

    // Day 0 (2026-12-04): morning & noon passed -> only evening at 20:30
    // Day 1 (2026-12-05): morning (06:30), noon (11:00 - Vitamin D3 starts & ends 12-05), evening (20:30)
    // Day 2 (2026-12-06): morning (06:30), evening (20:30) (Vitamin D3 expired after 12-05)
    expect(plan).toHaveLength(6);
    expect(plan[0].title).toBe('Nhắc uống thuốc tối (21:00)');
    expect(plan[0].body).toBe('Uống thuốc ngay');
    expect(plan[0].at).toEqual(new Date(2026, 11, 4, 20, 30, 0));
    expect(plan.some((item) => item.at.getDate() === 5 && item.title.includes('trưa'))).toBe(true);
    expect(plan.some((item) => item.at.getDate() === 6 && item.title.includes('trưa'))).toBe(false);
    expect(new Set(plan.map((item) => item.id)).size).toBe(6);
  });

  it('skips today slot when allTakenToday is true while keeping future days', () => {
    const now = new Date(2026, 11, 4, 6, 0, 0);
    const plan = buildMedicationNotificationPlan({
      memberId: 'member-1',
      memberName: 'Tuấn',
      enabled: true,
      now,
      horizonDays: 2,
      slots: [
        {
          slotId: 'morning',
          label: 'Sáng',
          time: '07:00',
          allTakenToday: true,
          items: [
            {
              name: 'Losartan 50mg',
              dosePerIntake: '1 viên',
              isMaintenance: true,
              takenToday: true,
            },
          ],
        },
      ],
    });

    expect(plan).toHaveLength(1);
    expect(plan[0].at).toEqual(new Date(2026, 11, 5, 6, 30, 0));
    expect(plan[0].body).toBe('Uống thuốc ngay');
  });

  it('returns empty plan when reminder is disabled', () => {
    const plan = buildMedicationNotificationPlan({
      memberId: 'member-1',
      memberName: 'Tuấn',
      enabled: false,
      slots: [
        {
          slotId: 'evening',
          label: 'Tối',
          time: '21:00',
          allTakenToday: false,
          items: [
            {
              name: 'Atorvastatin',
              dosePerIntake: '1 viên',
              isMaintenance: true,
              takenToday: false,
            },
          ],
        },
      ],
    });
    expect(plan).toEqual([]);
  });
});


