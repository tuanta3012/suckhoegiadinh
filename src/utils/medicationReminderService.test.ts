import { describe, expect, it } from 'vitest';
import type { HealthEvent, HealthProfile } from '../types';
import {
  applyMedicationOverrideUpdate,
  buildDailyMedicationSchedule,
  buildDoseKey,
  buildMedicationKey,
  extractAdministrationInstructions,
  extractMedicationPlansFromTimeline,
  formatCompactMedicationName,
  formatPrescriptionTreatmentTitle,
  groupTrackedMedicationsByPrescription,
  hasVisibleMedicationSchedule,
  isSlotWithinPreWindow,
  parseDoseVisualSpec,
  parseDurationDaysFromText,
  parseMealTimingType,
  parseMedicationSlotsAndDoses,
} from './medicationReminderService';

function createPrescriptionEvent(overrides: Partial<HealthEvent> = {}): HealthEvent {
  return {
    id: 'evt-1',
    sourceFileId: 'src-1',
    sourceFileName: 'don-thuoc.jpg',
    type: 'prescription',
    title: 'Đơn thuốc khám nội',
    date: '2026-12-01',
    diagnoses: ['Tăng huyết áp'],
    medications: [],
    metrics: [],
    recordedAt: '2026-12-01T08:00:00.000Z',
    ...overrides,
  };
}

describe('medicationReminderService', () => {
  it('parses explicit Vietnamese time-of-day cues and per-slot doses', () => {
    const parsed = parseMedicationSlotsAndDoses({
      name: 'Augmentin 1g',
      frequency: 'Sáng 1 viên, Chiều 2 viên',
      instructions: 'Uống sau ăn',
    });

    expect(parsed.slots).toEqual(['morning', 'afternoon']);
    expect(parsed.slotDoses).toEqual({
      morning: '1 viên',
      afternoon: '2 viên',
    });
  });

  it('parses before-sleep / night cues into evening slot and falls back by frequency count', () => {
    const nightMed = parseMedicationSlotsAndDoses({
      name: 'Atorvastatin 20mg',
      frequency: '1 lần/ngày',
      timing: 'Trước khi đi ngủ',
    });
    expect(nightMed.slots).toEqual(['evening']);

    const twiceDaily = parseMedicationSlotsAndDoses({
      name: 'Metformin 500mg',
      frequency: 'Ngày uống 2 lần, mỗi lần 1 viên',
    });
    expect(twiceDaily.slots).toEqual(['morning', 'evening']);
    expect(twiceDaily.defaultDosePerIntake).toBe('1 viên');

    const threeTimesDaily = parseMedicationSlotsAndDoses({
      name: 'Amoxicillin 500mg',
      frequency: 'Mỗi 8 giờ uống 1 viên',
    });
    expect(threeTimesDaily.slots).toEqual(['morning', 'noon', 'evening']);
  });

  it('parses duration text (days, weeks, months) and auto-maintenance keywords', () => {
    expect(parseDurationDaysFromText('10 ngày')).toEqual({ days: 10, autoMaintenance: false });
    expect(parseDurationDaysFromText('2 tuần')).toEqual({ days: 14, autoMaintenance: false });
    expect(parseDurationDaysFromText('1 tháng (duy trì hằng ngày)')).toEqual({
      days: 30,
      autoMaintenance: true,
    });
    expect(parseDurationDaysFromText('Uống liên tục')).toEqual({
      days: undefined,
      autoMaintenance: true,
    });
  });

  it('infers duration from quantity ÷ daily dose when duration is missing, or defaults cleanly', () => {
    const timeline: HealthEvent[] = [
      createPrescriptionEvent({
        id: 'evt-qty',
        date: '2026-12-01',
        medications: [
          {
            name: 'Paracetamol 500mg',
            quantity: '15 viên',
            frequency: 'Sáng 1 viên, Trưa 1 viên, Tối 1 viên',
          },
        ],
      }),
    ];

    const plans = extractMedicationPlansFromTimeline(timeline, '2026-12-04');
    expect(plans).toHaveLength(1);
    expect(plans[0].durationDays).toBe(5);
    expect(plans[0].endDate).toBe('2026-12-05');
    expect(plans[0].daysRemaining).toBe(2);
    expect(plans[0].isWithinActiveWindow).toBe(true);
  });

  it('filters out expired prescriptions unless marked as maintenance, and handles pause overrides', () => {
    const expiredEvent = createPrescriptionEvent({
      id: 'evt-old',
      date: '2026-11-01',
      medications: [
        {
          name: 'Cefuroxim 500mg',
          frequency: 'Sáng 1 viên, Tối 1 viên',
          duration: '7 ngày',
        },
        {
          name: 'Losartan 50mg',
          frequency: 'Sáng 1 viên',
          duration: '30 ngày',
        },
      ],
    });

    const oldLosartanKey = buildMedicationKey('evt-old', 'Losartan 50mg');

    // On 2026-12-04: Cefuroxim ended 2026-11-07 (expired), Losartan 30d ended 2026-11-30 (expired)
    // Expired prescriptions are hidden completely instead of reappearing
    const scheduleWithoutMaintenance = buildDailyMedicationSchedule(
      { timeline: [expiredEvent] },
      { todayIso: '2026-12-04', nowHHmm: '08:00' },
    );
    expect(scheduleWithoutMaintenance.activeMedications).toHaveLength(0);
    expect(scheduleWithoutMaintenance.totalDoses).toBe(0);
    expect(scheduleWithoutMaintenance.trackedMedications).toHaveLength(0);

    // Enable Duy trì hằng ngày for Losartan -> immediately active today
    const scheduleWithMaintenance = buildDailyMedicationSchedule(
      {
        timeline: [expiredEvent],
        medicationOverrides: {
          [oldLosartanKey]: {
            medicationKey: oldLosartanKey,
            isMaintenance: true,
            updatedAt: '2026-12-04T07:00:00.000Z',
          },
        },
      },
      { todayIso: '2026-12-04', nowHHmm: '08:00' },
    );
    expect(scheduleWithMaintenance.activeMedications.map((m) => m.name)).toEqual(['Losartan 50mg']);
    expect(scheduleWithMaintenance.totalDoses).toBe(1);
  });

  it('deduplicates identical active medicine across visits keeping only the newest prescription', () => {
    const olderVisit = createPrescriptionEvent({
      id: 'evt-v1',
      date: '2026-11-28',
      medications: [
        { name: 'Omeprazol 20mg', frequency: 'Sáng 1 viên', duration: '14 ngày' },
      ],
    });
    const newerVisit = createPrescriptionEvent({
      id: 'evt-v2',
      date: '2026-12-03',
      medications: [
        { name: 'Omeprazol 20mg', frequency: 'Sáng 1 viên, Tối 1 viên', duration: '14 ngày' },
      ],
    });

    const schedule = buildDailyMedicationSchedule(
      { timeline: [olderVisit, newerVisit] },
      { todayIso: '2026-12-04', nowHHmm: '08:00' },
    );

    expect(schedule.activeMedications).toHaveLength(1);
    expect(schedule.activeMedications[0].eventId).toBe('evt-v2');
    expect(schedule.totalDoses).toBe(2);
  });

  it('tracks checked doses per date in medicationLogs and computes slot completion state', () => {
    const evt = createPrescriptionEvent({
      id: 'evt-today',
      date: '2026-12-04',
      medications: [
        { name: 'Vitamin C', frequency: 'Sáng 1 viên, Trưa 1 viên', duration: '5 ngày' },
      ],
    });
    const medKey = buildMedicationKey('evt-today', 'Vitamin C');
    const morningDoseKey = buildDoseKey(medKey, 'morning');

    const profile: Pick<HealthProfile, 'timeline' | 'medicationSettings' | 'medicationOverrides' | 'medicationLogs'> = {
      timeline: [evt],
      medicationSettings: {
        reminderEnabled: true,
        slotTimes: {
          morning: '07:30',
          noon: '12:00',
          afternoon: '17:30',
          evening: '21:00',
        },
        updatedAt: '2026-12-04T06:00:00.000Z',
      },
      medicationLogs: {
        '2026-12-04': {
          [morningDoseKey]: {
            taken: true,
            takenAt: '2026-12-04T07:35:00.000Z',
            updatedAt: '2026-12-04T07:35:00.000Z',
          },
        },
      },
    };

    const schedule = buildDailyMedicationSchedule(profile, {
      todayIso: '2026-12-04',
      nowHHmm: '12:15',
    });

    const morningSlot = schedule.slots.find((s) => s.id === 'morning');
    const noonSlot = schedule.slots.find((s) => s.id === 'noon');

    expect(schedule.takenDoses).toBe(1);
    expect(schedule.totalDoses).toBe(2);
    expect(schedule.allCompleted).toBe(false);
    expect(morningSlot?.time).toBe('07:30');
    expect(morningSlot?.allTaken).toBe(true);
    expect(morningSlot?.doses[0].taken).toBe(true);
    expect(noonSlot?.allTaken).toBe(false);
    expect(noonSlot?.isPastTime).toBe(true);
  });

  it('shortens medication display names by stripping dosages, parenthetical notes, and packaging suffixes', () => {
    expect(formatCompactMedicationName('Nexium Mups 40mg (Esomeprazol)', '40mg')).toBe('Nexium Mups');
    expect(formatCompactMedicationName('Atorvastatin 20mg')).toBe('Atorvastatin');
    expect(formatCompactMedicationName('Augmentin 875mg/125mg - Viên nén')).toBe('Augmentin');
    expect(formatCompactMedicationName('Vitamin D3 1000 IU')).toBe('Vitamin D3');
    expect(formatCompactMedicationName('Natri Clorid 0.9% [Chai 500ml]')).toBe('Natri Clorid');
    expect(formatCompactMedicationName('Coenzyme Q10 100 mg')).toBe('Coenzyme Q10');

    expect(
      extractAdministrationInstructions({
        name: 'Nexium Mups 40mg',
        timing: 'Sáng, Tối',
        instructions: 'Trước ăn 30 phút',
      }),
    ).toBe('Trước bữa ăn');

    expect(
      extractAdministrationInstructions({
        name: 'Augmentin 1g',
        frequency: 'Sáng 1 viên, Chiều 1 viên sau khi ăn',
      }),
    ).toBe('Sau bữa ăn');
  });

  it('auto-expands only the slot within 2 hours prior to its scheduled time', () => {
    const evt = createPrescriptionEvent({
      id: 'evt-window',
      date: '2026-12-04',
      medications: [
        {
          name: 'Nexium 40mg',
          frequency: 'Sáng 1 viên, Trưa 1 viên, Chiều 1 viên, Tối 1 viên',
          timing: 'Trước ăn 30 phút',
          duration: '7 ngày',
        },
      ],
    });

    // Morning = 07:00 => opens from 05:00 to 07:00
    expect(isSlotWithinPreWindow('07:00', '04:59')).toBe(false);
    expect(isSlotWithinPreWindow('07:00', '05:00')).toBe(true);
    expect(isSlotWithinPreWindow('07:00', '06:30')).toBe(true);
    expect(isSlotWithinPreWindow('07:00', '07:00')).toBe(true);
    expect(isSlotWithinPreWindow('07:00', '07:01')).toBe(false);

    const scheduleAt0600 = buildDailyMedicationSchedule(
      { timeline: [evt] },
      { todayIso: '2026-12-04', nowHHmm: '06:00' },
    );
    expect(scheduleAt0600.slots.map((s) => [s.id, s.isDefaultExpanded])).toEqual([
      ['morning', true],
      ['noon', false],
      ['afternoon', false],
      ['evening', false],
    ]);
    expect(scheduleAt0600.slots[0].doses[0].instructions).toBe('Trước bữa ăn');

    const scheduleAt0800 = buildDailyMedicationSchedule(
      { timeline: [evt] },
      { todayIso: '2026-12-04', nowHHmm: '08:00' },
    );
    expect(scheduleAt0800.slots.every((s) => s.isDefaultExpanded === false)).toBe(true);
  });

  it('postpones a whole prescription via startDate override and propagates to all sibling medications', () => {
    const evt = createPrescriptionEvent({
      id: 'evt-delayed',
      date: '2026-12-04',
      medications: [
        { name: 'Cefuroxim 500mg', frequency: 'Sáng 1 viên, Tối 1 viên', duration: '5 ngày' },
        { name: 'Paracetamol 500mg', frequency: 'Sáng 1 viên', duration: '5 ngày' },
      ],
    });
    const cefKey = buildMedicationKey('evt-delayed', 'Cefuroxim 500mg');
    const paraKey = buildMedicationKey('evt-delayed', 'Paracetamol 500mg');

    const updatedOverrides = applyMedicationOverrideUpdate({
      currentOverrides: {
        [paraKey]: {
          medicationKey: paraKey,
          dosePerIntake: '2 viên',
          updatedAt: '2026-12-04T08:00:00.000Z',
        },
      },
      timeline: [evt],
      medicationKey: cefKey,
      nextOverride: {
        medicationKey: cefKey,
        slots: ['morning', 'afternoon'],
        startDate: '2026-12-07',
        updatedAt: '2026-12-04T09:00:00.000Z',
      },
      syncPrescriptionStartDate: {
        eventId: 'evt-delayed',
        startDate: '2026-12-07',
      },
      nowIso: '2026-12-04T09:00:00.000Z',
    });

    expect(updatedOverrides[cefKey].startDate).toBe('2026-12-07');
    expect(updatedOverrides[cefKey].slots).toEqual(['morning', 'afternoon']);
    expect(updatedOverrides[paraKey].startDate).toBe('2026-12-07');
    expect(updatedOverrides[paraKey].dosePerIntake).toBe('2 viên');

    // Before start date (2026-12-05): tracked for editing, not active today
    const beforeStart = buildDailyMedicationSchedule(
      { timeline: [evt], medicationOverrides: updatedOverrides },
      { todayIso: '2026-12-05', nowHHmm: '08:00' },
    );
    expect(beforeStart.trackedMedications).toHaveLength(2);
    expect(beforeStart.trackedMedications.every((m) => m.isUpcoming && !m.isActiveToday)).toBe(true);
    expect(beforeStart.totalDoses).toBe(0);

    // On new start date (2026-12-07): active with full 5-day window (12-07 -> 12-11)
    const onStartDate = buildDailyMedicationSchedule(
      { timeline: [evt], medicationOverrides: updatedOverrides },
      { todayIso: '2026-12-07', nowHHmm: '08:00' },
    );
    expect(onStartDate.activeMedications).toHaveLength(2);
    expect(onStartDate.totalDoses).toBe(3);
    expect(onStartDate.activeMedications[0].effectiveEndDate).toBe('2026-12-11');
    expect(onStartDate.activeMedications[0].daysRemaining).toBe(5);
  });

  it('builds concise treatment-goal titles and groups tracked medications by prescription', () => {
    expect(
      formatPrescriptionTreatmentTitle({
        title: 'Đơn thuốc khám nội',
        diagnoses: ['Tiểu đường (E11.9)'],
      }),
    ).toBe('Điều trị tiểu đường');

    expect(
      formatPrescriptionTreatmentTitle({
        title: 'Đơn thuốc khám tiêu hóa',
        diagnoses: ['Nhiễm virus H.P'],
      }),
    ).toBe('Điều trị virus H.P');

    expect(
      formatPrescriptionTreatmentTitle({
        title: 'Đơn thuốc điều trị viêm họng cấp',
        diagnoses: [],
      }),
    ).toBe('Điều trị viêm họng cấp');

    expect(
      formatPrescriptionTreatmentTitle({
        title: 'Đơn thuốc ngoại trú',
        diagnoses: [],
      }),
    ).toBe('Đơn thuốc ngoại trú');

    const evtDiabetes = createPrescriptionEvent({
      id: 'evt-dm',
      date: '2026-12-03',
      title: 'Đơn thuốc nội tiết',
      diagnoses: ['Đái tháo đường không phụ thuộc insuline (E11)'],
      medications: [
        { name: 'Metformin 500mg', frequency: 'Sáng 1 viên, Tối 1 viên', duration: '14 ngày' },
        { name: 'Glimepirid 2mg', frequency: 'Sáng 1 viên', duration: '14 ngày' },
      ],
    });

    const evtHp = createPrescriptionEvent({
      id: 'evt-hp',
      date: '2026-12-04',
      title: 'Đơn thuốc tiêu hóa',
      diagnoses: ['Nhiễm virus H.P', 'Viêm dạ dày'],
      medications: [
        { name: 'Nexium 40mg', frequency: 'Sáng 1 viên', duration: '14 ngày' },
      ],
    });

    const schedule = buildDailyMedicationSchedule(
      { timeline: [evtDiabetes, evtHp] },
      { todayIso: '2026-12-04', nowHHmm: '08:00' },
    );

    const groups = groupTrackedMedicationsByPrescription(schedule.trackedMedications);
    expect(groups).toHaveLength(2);
    expect(groups[0].eventId).toBe('evt-hp');
    expect(groups[0].groupTitle).toBe('Điều trị virus H.P, viêm dạ dày');
    expect(groups[0].medications.map((m) => m.name)).toEqual(['Nexium 40mg']);

    expect(groups[1].eventId).toBe('evt-dm');
    expect(groups[1].groupTitle).toBe('Điều trị đái tháo đường');
    expect(groups[1].medications.map((m) => m.name)).toEqual(['Metformin 500mg', 'Glimepirid 2mg']);
  });

  it('parses dose counts/units and meal timing into structured visual icon specs', () => {
    expect(parseDoseVisualSpec('2 viên')).toEqual({
      unit: 'tablet',
      fullCount: 2,
      hasHalf: false,
      numericAmount: 2,
    });
    expect(parseDoseVisualSpec('1/2 viên')).toEqual({
      unit: 'tablet',
      fullCount: 0,
      hasHalf: true,
      numericAmount: 0.5,
    });
    expect(parseDoseVisualSpec('1.5 viên')).toEqual({
      unit: 'tablet',
      fullCount: 1,
      hasHalf: true,
      numericAmount: 1.5,
    });
    expect(parseDoseVisualSpec('1 gói')).toEqual({
      unit: 'sachet',
      fullCount: 1,
      hasHalf: false,
      numericAmount: 1,
    });
    expect(parseDoseVisualSpec('10 ml')).toEqual({
      unit: 'liquid',
      fullCount: 1,
      hasHalf: false,
      numericAmount: 10,
      displayFallback: '10ml',
    });

    expect(parseMealTimingType('Trước bữa ăn')).toBe('before');
    expect(parseMealTimingType('Uống lúc đói')).toBe('before');
    expect(parseMealTimingType('Sau bữa ăn')).toBe('after');
    expect(parseMealTimingType('Trong bữa ăn')).toBe('during');
    expect(parseMealTimingType('Uống với nhiều nước')).toBeUndefined();
  });

  it('auto-hides the medication reminder card when no active or upcoming doses remain', () => {
    const expiredEvt = createPrescriptionEvent({
      id: 'evt-done',
      date: '2026-11-20',
      medications: [{ name: 'Paracetamol 500mg', frequency: 'Sáng 1 viên', duration: '5 ngày' }],
    });
    const activeEvt = createPrescriptionEvent({
      id: 'evt-now',
      date: '2026-12-03',
      medications: [{ name: 'Vitamin C', frequency: 'Sáng 1 viên', duration: '5 ngày' }],
    });

    const expiredSchedule = buildDailyMedicationSchedule(
      { timeline: [expiredEvt] },
      { todayIso: '2026-12-04', nowHHmm: '08:00' },
    );
    expect(hasVisibleMedicationSchedule(expiredSchedule)).toBe(false);

    const activeSchedule = buildDailyMedicationSchedule(
      { timeline: [activeEvt] },
      { todayIso: '2026-12-04', nowHHmm: '08:00' },
    );
    expect(hasVisibleMedicationSchedule(activeSchedule)).toBe(true);

    const pausedKey = buildMedicationKey('evt-now', 'Vitamin C');
    const pausedSchedule = buildDailyMedicationSchedule(
      {
        timeline: [activeEvt],
        medicationOverrides: {
          [pausedKey]: {
            medicationKey: pausedKey,
            paused: true,
            updatedAt: '2026-12-04T07:00:00.000Z',
          },
        },
      },
      { todayIso: '2026-12-04', nowHHmm: '08:00' },
    );
    expect(hasVisibleMedicationSchedule(pausedSchedule)).toBe(false);

    // Schedule with empty slots and no upcoming prescriptions
    const zeroDosesSchedule = {
      ...activeSchedule,
      slots: activeSchedule.slots.map((s) => ({ ...s, totalCount: 0 })),
      trackedMedications: [],
    };
    expect(hasVisibleMedicationSchedule(zeroDosesSchedule)).toBe(false);
  });
});


