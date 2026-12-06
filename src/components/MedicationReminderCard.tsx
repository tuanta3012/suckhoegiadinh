import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  ChevronDown,
  ChevronUp,
  Clock,
  Droplets,
  Pencil,
  Pill,
  RotateCcw,
  SlidersHorizontal,
  Wind,
  X,
} from 'lucide-react';
import type {
  FamilyMember,
  MedicationOverride,
  MedicationScheduleSettings,
  MedicationSlotId,
} from '../types';
import { BackPriority, useBackHandler } from '../utils/backNavigation';
import { formatDateVN, formatTimeVN } from '../utils/formatters';
import {
  DEFAULT_MEDICATION_SLOT_TIMES,
  MEDICATION_SLOTS,
  formatCompactMedicationName,
  groupTrackedMedicationsByPrescription,
  hasVisibleMedicationSchedule,
  parseDoseVisualSpec,
  parseMealTimingType,
  type DailyMedicationSchedule,
  type DoseVisualSpec,
  type MealTimingVisualType,
  type TrackedMedicationItem,
} from '../utils/medicationReminderService';

function TabletIcon({ half = false }: { half?: boolean }) {
  if (half) {
    return (
      <svg viewBox="0 0 16 16" className="w-[19px] h-[19px] shrink-0" aria-hidden="true">
        <path
          d="M8 2 A6 6 0 0 0 8 14 Z"
          fill="#D1FAE5"
          stroke="#059669"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M8 2 A6 6 0 0 1 8 14"
          fill="none"
          stroke="#CBD5E1"
          strokeWidth="1.3"
          strokeDasharray="2 2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" className="w-[19px] h-[19px] shrink-0" aria-hidden="true">
      <circle cx="8" cy="8" r="6" fill="#D1FAE5" stroke="#059669" strokeWidth="1.6" />
      <line
        x1="4.7"
        y1="11.3"
        x2="11.3"
        y2="4.7"
        stroke="#059669"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function SachetIcon() {
  return (
    <svg viewBox="0 0 16 16" className="w-[19px] h-[19px] shrink-0" aria-hidden="true">
      <rect
        x="3"
        y="2.5"
        width="10"
        height="11"
        rx="1.8"
        fill="#E0F2FE"
        stroke="#0284C7"
        strokeWidth="1.5"
      />
      <line x1="3.5" y1="5.2" x2="12.5" y2="5.2" stroke="#0284C7" strokeWidth="1.2" />
    </svg>
  );
}

function DoseCountVisual({ spec, rawLabel }: { spec: DoseVisualSpec; rawLabel: string }) {
  const maxRepeatedIcons = 4;

  if (spec.unit === 'tablet') {
    if (spec.displayFallback) {
      return (
        <span
          className="inline-flex items-center gap-1 shrink-0 text-[11px] font-bold text-emerald-700 tabular-nums"
          title={rawLabel}
        >
          <TabletIcon half={spec.hasHalf} />
          <span>{spec.displayFallback}</span>
        </span>
      );
    }

    if (spec.fullCount > maxRepeatedIcons) {
      return (
        <span
          className="inline-flex items-center gap-0.5 shrink-0 text-[11px] font-bold text-emerald-700 tabular-nums"
          title={rawLabel}
        >
          <TabletIcon />
          <span>×{spec.fullCount}{spec.hasHalf ? '.5' : ''}</span>
        </span>
      );
    }

    const totalIcons = spec.fullCount + (spec.hasHalf ? 1 : 0);
    if (totalIcons === 0) {
      return (
        <span className="inline-flex items-center shrink-0" title={rawLabel}>
          <TabletIcon />
        </span>
      );
    }

    return (
      <span className="inline-flex items-center gap-0.5 shrink-0" title={rawLabel}>
        {Array.from({ length: spec.fullCount }).map((_, idx) => (
          <TabletIcon key={`full-${idx}`} />
        ))}
        {spec.hasHalf && <TabletIcon half />}
      </span>
    );
  }

  if (spec.unit === 'sachet') {
    if (!spec.displayFallback && spec.fullCount > 0 && spec.fullCount <= maxRepeatedIcons) {
      return (
        <span className="inline-flex items-center gap-0.5 shrink-0" title={rawLabel}>
          {Array.from({ length: spec.fullCount }).map((_, idx) => (
            <SachetIcon key={`sachet-${idx}`} />
          ))}
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center gap-0.5 shrink-0 text-[11px] font-bold text-sky-700 tabular-nums"
        title={rawLabel}
      >
        <SachetIcon />
        <span>{spec.displayFallback || `×${spec.fullCount}`}</span>
      </span>
    );
  }

  if (spec.unit === 'drops') {
    if (!spec.displayFallback && spec.fullCount > 0 && spec.fullCount <= maxRepeatedIcons) {
      return (
        <span className="inline-flex items-center gap-0.5 shrink-0 text-sky-600" title={rawLabel}>
          {Array.from({ length: spec.fullCount }).map((_, idx) => (
            <Droplets key={`drop-${idx}`} className="w-[17px] h-[17px]" aria-hidden="true" />
          ))}
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center gap-0.5 shrink-0 text-[11px] font-bold text-sky-700 tabular-nums"
        title={rawLabel}
      >
        <Droplets className="w-[17px] h-[17px]" aria-hidden="true" />
        <span>{spec.displayFallback || `×${spec.fullCount}`}</span>
      </span>
    );
  }

  if (spec.unit === 'spray') {
    return (
      <span
        className="inline-flex items-center gap-0.5 shrink-0 text-[11px] font-bold text-teal-700 tabular-nums"
        title={rawLabel}
      >
        <Wind className="w-[17px] h-[17px]" aria-hidden="true" />
        <span>{spec.displayFallback || (spec.fullCount > 1 ? `×${spec.fullCount}` : '1')}</span>
      </span>
    );
  }

  if (spec.unit === 'liquid') {
    if (!spec.displayFallback && spec.fullCount > 0 && spec.fullCount <= maxRepeatedIcons) {
      return (
        <span className="inline-flex items-center gap-0.5 shrink-0 text-sky-600" title={rawLabel}>
          {Array.from({ length: spec.fullCount }).map((_, idx) => (
            <Droplets key={`liq-${idx}`} className="w-[17px] h-[17px]" aria-hidden="true" />
          ))}
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center gap-0.5 shrink-0 text-[11px] font-bold text-sky-700 tabular-nums"
        title={rawLabel}
      >
        <Droplets className="w-[17px] h-[17px]" aria-hidden="true" />
        <span>{spec.displayFallback || `×${spec.fullCount}`}</span>
      </span>
    );
  }

  return (
    <span className="text-[11px] font-semibold text-slate-500 tabular-nums shrink-0" title={rawLabel}>
      {spec.displayFallback || rawLabel}
    </span>
  );
}

function RiceBowlSvg({ offsetX, stroke, fill }: { offsetX: number; stroke: string; fill: string }) {
  return (
    <g transform={`translate(${offsetX}, 0)`}>
      <line x1="7" y1="7" x2="10.8" y2="2.2" stroke={stroke} strokeWidth="1.4" strokeLinecap="round" />
      <line x1="9.3" y1="7.4" x2="12.5" y2="3.5" stroke={stroke} strokeWidth="1.4" strokeLinecap="round" />
      <path
        d="M 0.6 8.5 H 11.4 C 11.4 13.4, 8.8 15.8, 6 15.8 C 3.2 15.8, 0.6 13.4, 0.6 8.5 Z"
        fill={fill}
        stroke={stroke}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <line x1="3.6" y1="17.2" x2="8.4" y2="17.2" stroke={stroke} strokeWidth="1.4" strokeLinecap="round" />
    </g>
  );
}

function CapsuleSvg({ centerX, stroke }: { centerX: number; stroke: string }) {
  return (
    <g transform={`translate(${centerX}, 10.2) rotate(-25)`}>
      <rect
        x="-3"
        y="-5.6"
        width="6"
        height="11.2"
        rx="3"
        fill="#FFFFFF"
        stroke={stroke}
        strokeWidth="1.5"
      />
      <path d="M -3 0 H 3 V 2.6 A 3 3 0 0 1 -3 2.6 Z" fill={stroke} />
    </g>
  );
}

function MealTimingIcon({ type }: { type: MealTimingVisualType }) {
  if (type === 'before') {
    const stroke = '#D97706';
    return (
      <svg
        viewBox="0 0 38 20"
        className="w-[43px] h-[23px] shrink-0"
        aria-label="Uống trước bữa ăn"
      >
        <title>Trước bữa ăn</title>
        <CapsuleSvg centerX={5} stroke={stroke} />
        <path
          d="M 11.5 10 H 18.2 M 15.8 7.5 L 18.5 10 L 15.8 12.5"
          fill="none"
          stroke={stroke}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <RiceBowlSvg offsetX={22.5} stroke={stroke} fill="#FEF3C7" />
      </svg>
    );
  }

  if (type === 'after') {
    const stroke = '#0284C7';
    return (
      <svg
        viewBox="0 0 38 20"
        className="w-[43px] h-[23px] shrink-0"
        aria-label="Uống sau bữa ăn"
      >
        <title>Sau bữa ăn</title>
        <RiceBowlSvg offsetX={2} stroke={stroke} fill="#E0F2FE" />
        <path
          d="M 18 10 H 24.7 M 22.3 7.5 L 25 10 L 22.3 12.5"
          fill="none"
          stroke={stroke}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <CapsuleSvg centerX={32} stroke={stroke} />
      </svg>
    );
  }

  const stroke = '#4F46E5';
  return (
    <svg
      viewBox="0 0 28 20"
      className="w-[32px] h-[23px] shrink-0"
      aria-label="Uống trong bữa ăn"
    >
      <title>Trong bữa ăn</title>
      <RiceBowlSvg offsetX={2} stroke={stroke} fill="#E0E7FF" />
      <CapsuleSvg centerX={21.5} stroke={stroke} />
    </svg>
  );
}

interface MedicationReminderCardProps {
  member: FamilyMember;
  schedule: DailyMedicationSchedule;
  isSignedInMember?: boolean;
  onSaveSettings: (nextSettings: MedicationScheduleSettings) => void;
  onSaveOverride: (
    medicationKey: string,
    nextOverride: MedicationOverride,
    syncPrescriptionStartDate?: { eventId: string; startDate: string },
  ) => void;
}

export function MedicationReminderCard({
  member,
  schedule,
  isSignedInMember = true,
  onSaveSettings,
  onSaveOverride,
}: MedicationReminderCardProps) {
  const [expandedSlots, setExpandedSlots] = useState<Partial<Record<MedicationSlotId, boolean>>>({});
  const [isManagerOpen, setIsManagerOpen] = useState(false);
  const [managerTab, setManagerTab] = useState<'meds' | 'times'>('meds');
  const [editingMedKey, setEditingMedKey] = useState<string | null>(null);
  const [draftSlots, setDraftSlots] = useState<MedicationSlotId[]>([]);
  const [draftDose, setDraftDose] = useState('');
  const [draftInstructions, setDraftInstructions] = useState('');
  const [draftStartDate, setDraftStartDate] = useState('');

  const [reminderEnabledDraft, setReminderEnabledDraft] = useState(schedule.settings.reminderEnabled);
  const [slotTimesDraft, setSlotTimesDraft] = useState<Record<MedicationSlotId, string>>(
    schedule.settings.slotTimes,
  );

  useBackHandler(
    isManagerOpen,
    () => {
      setIsManagerOpen(false);
      setEditingMedKey(null);
    },
    BackPriority.MODAL,
  );

  useEffect(() => {
    setReminderEnabledDraft(schedule.settings.reminderEnabled);
    setSlotTimesDraft(schedule.settings.slotTimes);
  }, [schedule.settings.reminderEnabled, schedule.settings.slotTimes]);

  const nonEmptySlots = useMemo(
    () => schedule.slots.filter((slot) => slot.totalCount > 0),
    [schedule.slots],
  );

  const prescriptionGroups = useMemo(
    () => groupTrackedMedicationsByPrescription(schedule.trackedMedications),
    [schedule.trackedMedications],
  );

  if (!hasVisibleMedicationSchedule(schedule)) {
    return null;
  }

  const isSlotExpanded = (slotId: MedicationSlotId, isDefaultExpanded: boolean) => {
    const manual = expandedSlots[slotId];
    if (typeof manual === 'boolean') return manual;
    return isDefaultExpanded;
  };

  const toggleSlotExpand = (slotId: MedicationSlotId, currentExpanded: boolean) => {
    setExpandedSlots((prev) => ({ ...prev, [slotId]: !currentExpanded }));
  };

  const startEditMedication = (med: TrackedMedicationItem) => {
    if (editingMedKey === med.medicationKey) {
      setEditingMedKey(null);
      return;
    }
    setEditingMedKey(med.medicationKey);
    setDraftSlots([...med.effectiveSlots]);
    setDraftDose(med.effectiveDosePerIntake);
    setDraftInstructions(med.effectiveInstructions || '');
    setDraftStartDate(med.effectiveStartDate || med.eventDate);
  };

  const toggleDraftSlot = (slotId: MedicationSlotId) => {
    setDraftSlots((prev) => {
      if (prev.includes(slotId)) {
        return prev.length > 1 ? prev.filter((id) => id !== slotId) : prev;
      }
      const order: MedicationSlotId[] = ['morning', 'noon', 'afternoon', 'evening'];
      return order.filter((id) => prev.includes(id) || id === slotId);
    });
  };

  const handleSaveMedicationEdit = (med: TrackedMedicationItem) => {
    const now = new Date().toISOString();
    const currentStartDate = med.effectiveStartDate || med.eventDate;
    const normalizedDraftStartDate = /^\d{4}-\d{2}-\d{2}$/.test(draftStartDate.trim())
      ? draftStartDate.trim()
      : currentStartDate;
    const startDateChanged = normalizedDraftStartDate !== currentStartDate;

    onSaveOverride(
      med.medicationKey,
      {
        ...med.override,
        medicationKey: med.medicationKey,
        slots: draftSlots.length > 0 ? draftSlots : med.effectiveSlots,
        dosePerIntake: draftDose.trim() || med.defaultDosePerIntake,
        instructions: draftInstructions.trim() || undefined,
        startDate: normalizedDraftStartDate,
        updatedAt: now,
      },
      startDateChanged
        ? { eventId: med.eventId, startDate: normalizedDraftStartDate }
        : undefined,
    );
    setEditingMedKey(null);
  };

  const handleSaveSlotTimes = () => {
    onSaveSettings({
      reminderEnabled: reminderEnabledDraft,
      slotTimes: slotTimesDraft,
      updatedAt: new Date().toISOString(),
    });
    setIsManagerOpen(false);
  };

  const handleResetDefaultTimes = () => {
    setSlotTimesDraft({ ...DEFAULT_MEDICATION_SLOT_TIMES });
    setReminderEnabledDraft(true);
  };

  const upcomingStarts = schedule.trackedMedications
    .filter((item) => item.isUpcoming && !item.isPaused)
    .map((item) => item.effectiveStartDate)
    .sort();
  const earliestUpcomingStart = upcomingStarts[0];

  return (
    <>
      <section
        aria-label="Lịch uống thuốc hôm nay"
        className="w-full min-w-0 rounded-2xl border border-slate-200/80 bg-white px-3.5 py-2.5 shadow-2xs space-y-2"
      >
        {/* Ultra-compact Header */}
        <div className="flex items-center justify-between gap-2 min-h-[36px]">
          <div className="flex items-center gap-2 min-w-0">
            <Pill className="w-4 h-4 text-emerald-600 shrink-0" />
            <h4 className="text-[13px] font-extrabold text-slate-900 whitespace-nowrap">
              Lịch uống thuốc
            </h4>
            <span className="text-[11px] text-slate-500 tabular-nums truncate">
              ·{' '}
              {schedule.totalDoses > 0
                ? `${schedule.activeMedications.length} thuốc`
                : earliestUpcomingStart
                  ? `Từ ${formatDateVN(earliestUpcomingStart).slice(0, 5)}`
                  : `${schedule.activeMedications.length} thuốc`}{' '}
              · {member.name}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setIsManagerOpen(true)}
            className="min-h-[36px] px-2.5 -mr-1 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 active:scale-95 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-all cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span>Quản lý</span>
          </button>
        </div>

        {/* Active 4-Slot Schedule or Compact Upcoming Start Row */}
        {nonEmptySlots.length === 0 ? (
          earliestUpcomingStart ? (
            <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between gap-2 text-xs text-slate-500">
              <span className="truncate">
                Đơn thuốc sẽ bắt đầu từ {formatDateVN(earliestUpcomingStart)}.
              </span>
              <button
                type="button"
                onClick={() => {
                  setManagerTab('meds');
                  setIsManagerOpen(true);
                }}
                className="min-h-[36px] px-2.5 -mr-1 rounded-lg text-emerald-700 hover:bg-emerald-50 text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer"
              >
                Mở quản lý
              </button>
            </div>
          ) : null
        ) : (
          <>
            <div className="divide-y divide-slate-100 border-t border-slate-100">
              {nonEmptySlots.map((slot) => {
                const expanded = isSlotExpanded(slot.id, slot.isDefaultExpanded);

                return (
                  <div key={slot.id} className="py-1 first:pt-1.5 last:pb-0">
                    <button
                      type="button"
                      onClick={() => toggleSlotExpand(slot.id, expanded)}
                      aria-expanded={expanded}
                      className="w-full min-h-[36px] flex items-center justify-between gap-2 text-left rounded-lg px-1.5 -mx-1.5 hover:bg-slate-50 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Clock
                          className={`w-3.5 h-3.5 shrink-0 ${
                            slot.isDefaultExpanded
                              ? 'text-emerald-600'
                              : slot.isPastTime
                                ? 'text-slate-400'
                                : 'text-slate-500'
                          }`}
                        />
                        <span className="text-xs font-extrabold text-slate-900 whitespace-nowrap">
                          {slot.label}
                        </span>
                        <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                          {formatTimeVN(slot.time)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`text-[11px] font-semibold tabular-nums whitespace-nowrap ${
                            slot.isDefaultExpanded ? 'text-emerald-700' : 'text-slate-500'
                          }`}
                        >
                          {slot.totalCount} thuốc
                        </span>
                        {expanded ? (
                          <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        )}
                      </div>
                    </button>

                    {expanded && (
                      <ul className="divide-y divide-slate-100/70 pl-1">
                        {slot.doses.map((dose) => {
                          const shortName = formatCompactMedicationName(dose.name, dose.dosage);
                          const doseVisual = parseDoseVisualSpec(dose.dosePerIntake);
                          const mealTiming = parseMealTimingType(dose.instructions);
                          const ariaSummary = [
                            shortName,
                            dose.dosePerIntake,
                            dose.instructions,
                          ]
                            .filter(Boolean)
                            .join(' · ');

                          return (
                            <li
                              key={dose.doseKey}
                              aria-label={ariaSummary}
                              title={ariaSummary}
                              className="min-h-[34px] py-1 flex items-center justify-between gap-2.5 px-1 -mx-1"
                            >
                              <span className="flex-1 min-w-0 text-[13px] font-semibold text-slate-900 leading-tight truncate">
                                {shortName}
                              </span>

                              <div className="flex items-center gap-2 shrink-0">
                                <DoseCountVisual spec={doseVisual} rawLabel={dose.dosePerIntake} />
                                {mealTiming && <MealTimingIcon type={mealTiming} />}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Quiet 1-line Visual Icon Key */}
            <div className="pt-1.5 border-t border-slate-100 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <TabletIcon />
                <span>1 viên</span>
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <MealTimingIcon type="before" />
                <span>Trước ăn</span>
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap">
                <MealTimingIcon type="after" />
                <span>Sau ăn</span>
              </span>
            </div>
          </>
        )}
      </section>

      {/* Compact Bottom Sheet / Management Drawer */}
      {isManagerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Quản lý thuốc và giờ nhắc"
          onClick={() => {
            setIsManagerOpen(false);
            setEditingMedKey(null);
          }}
        >
          <div
            className="w-full sm:max-w-lg max-h-[86vh] flex flex-col bg-white rounded-t-3xl sm:rounded-3xl shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drag handle for mobile */}
            <div className="sm:hidden pt-2 pb-0.5 flex justify-center">
              <div className="w-9 h-1 rounded-full bg-slate-300" />
            </div>

            {/* Compact Sheet Header */}
            <div className="px-4 pt-1.5 sm:pt-3.5 pb-2 border-b border-slate-100 flex items-center justify-between gap-2">
              <div className="min-w-0 flex items-baseline gap-1.5">
                <h3 className="text-sm font-extrabold text-slate-900 whitespace-nowrap">
                  Quản lý thuốc
                </h3>
                <span className="text-xs text-slate-500 truncate">· {member.name}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsManagerOpen(false);
                  setEditingMedKey(null);
                }}
                aria-label="Đóng quản lý thuốc"
                className="min-w-[40px] min-h-[40px] -mr-2 rounded-xl flex items-center justify-center text-slate-500 hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Compact Segmented Tab Switcher */}
            <div className="px-4 py-2 border-b border-slate-100 bg-slate-50/70">
              <div className="grid grid-cols-2 gap-1 p-0.5 rounded-xl bg-slate-200/70">
                <button
                  type="button"
                  onClick={() => setManagerTab('meds')}
                  className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                    managerTab === 'meds'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Đơn thuốc ({prescriptionGroups.length})
                </button>
                <button
                  type="button"
                  onClick={() => setManagerTab('times')}
                  className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-bold whitespace-nowrap transition-all cursor-pointer ${
                    managerTab === 'times'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Giờ nhắc
                </button>
              </div>
            </div>

            {/* Sheet Body */}
            <div className="flex-1 overflow-y-auto px-4 py-2.5 space-y-2.5">
              {managerTab === 'meds' ? (
                <div className="space-y-3">
                  {prescriptionGroups.map((group) => (
                    <div
                      key={group.eventId}
                      className="rounded-2xl border border-slate-200/90 bg-white overflow-hidden"
                    >
                      {/* Compact Prescription Treatment Goal Header */}
                      <div className="px-3 py-2 bg-slate-50/90 border-b border-slate-100 flex items-center justify-between gap-2 min-w-0">
                        <h4 className="text-xs font-extrabold text-slate-900 truncate min-w-0">
                          {group.groupTitle}
                        </h4>
                        <span className="text-[11px] font-medium text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                          Kê {formatDateVN(group.eventDate).slice(0, 5)} · {group.medications.length} thuốc
                        </span>
                      </div>

                      <div className="divide-y divide-slate-100 px-3">
                        {group.medications.map((med) => {
                          const isEditing = editingMedKey === med.medicationKey;
                          const shortName = formatCompactMedicationName(med.name, med.dosage);
                          const slotLabels = med.effectiveSlots
                            .map((id) => MEDICATION_SLOTS.find((s) => s.id === id)?.label || id)
                            .join(', ');
                          const shortStartDate = formatDateVN(med.effectiveStartDate).slice(0, 5);
                          const sameEventMedCount = group.medications.length;
                          const statusLabel = med.isPaused
                            ? 'Tạm ngưng'
                            : med.isUpcoming
                              ? `Bắt đầu ${shortStartDate}`
                              : med.isMaintenance
                                ? 'Duy trì'
                                : med.isExpired
                                  ? 'Hết hạn'
                                  : typeof med.daysRemaining === 'number'
                                    ? `Còn ${med.daysRemaining} ngày`
                                    : 'Đang uống';

                          return (
                            <div key={med.medicationKey} className="py-2 space-y-1">
                        <div className="flex items-baseline justify-between gap-2 min-w-0">
                          <p className="text-[13px] font-bold text-slate-900 truncate">
                            {shortName}
                          </p>
                          <span
                            className={`text-[11px] font-semibold whitespace-nowrap shrink-0 ${
                              med.isPaused
                                ? 'text-slate-400'
                                : med.isUpcoming
                                  ? 'text-sky-700'
                                  : med.isActiveToday
                                    ? 'text-emerald-700'
                                    : 'text-amber-700'
                            }`}
                          >
                            {statusLabel}
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <p className="text-[11px] text-slate-500 tabular-nums truncate flex-1">
                            {med.effectiveDosePerIntake} · {slotLabels}
                            {med.effectiveInstructions ? ` · ${med.effectiveInstructions}` : ''}
                          </p>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditMedication(med)}
                              aria-label={`Sửa ${shortName}`}
                              className="min-h-[30px] px-2.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 inline-flex items-center gap-1 text-[11px] font-bold cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Sửa</span>
                            </button>
                          </div>
                        </div>

                        {/* Inline Slot / Dose / Start Date Editor */}
                        {isEditing && (
                          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                            <div className="grid grid-cols-4 gap-1.5">
                              {MEDICATION_SLOTS.map((slot) => {
                                const selected = draftSlots.includes(slot.id);
                                return (
                                  <button
                                    key={slot.id}
                                    type="button"
                                    onClick={() => toggleDraftSlot(slot.id)}
                                    className={`min-h-[36px] px-2 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                                      selected
                                        ? 'bg-emerald-600 border-emerald-600 text-white'
                                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                                    }`}
                                  >
                                    {slot.label}
                                  </button>
                                );
                              })}
                            </div>

                            <div className="grid grid-cols-2 gap-2">
                              <input
                                type="text"
                                aria-label="Liều mỗi lần"
                                value={draftDose}
                                onChange={(e) => setDraftDose(e.target.value)}
                                placeholder="Liều (VD: 1 viên)"
                                className="w-full min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-emerald-500 focus:outline-none"
                              />
                              <input
                                type="text"
                                aria-label="Cách uống"
                                value={draftInstructions}
                                onChange={(e) => setDraftInstructions(e.target.value)}
                                placeholder="Cách uống (VD: Sau ăn)"
                                className="w-full min-h-[36px] rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-900 focus:border-emerald-500 focus:outline-none"
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 min-h-[36px]">
                                <span className="text-xs font-semibold text-slate-700 whitespace-nowrap">
                                  Ngày bắt đầu
                                </span>
                                <input
                                  type="date"
                                  aria-label="Ngày bắt đầu"
                                  value={draftStartDate}
                                  onChange={(e) => {
                                    if (e.target.value) setDraftStartDate(e.target.value);
                                  }}
                                  className="text-xs font-bold text-slate-900 tabular-nums bg-transparent focus:outline-none text-right"
                                />
                              </label>
                              {sameEventMedCount > 1 && (
                                <p className="text-[11px] text-slate-500 leading-tight px-0.5">
                                  Đổi ngày bắt đầu sẽ áp dụng cho cả {sameEventMedCount} thuốc cùng đơn.
                                </p>
                              )}
                            </div>

                            <div className="flex items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingMedKey(null)}
                                className="min-h-[34px] px-3 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-200/70 cursor-pointer"
                              >
                                Hủy
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSaveMedicationEdit(med)}
                                className="min-h-[34px] px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                              >
                                Lưu
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-3 py-1">
                  {/* Compact Notification Toggle */}
                  <div className="flex items-center justify-between gap-3 py-1.5 border-b border-slate-100">
                    <div className="flex items-center gap-2 min-w-0">
                      {reminderEnabledDraft ? (
                        <Bell className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <BellOff className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <p className="text-[13px] font-bold text-slate-900 truncate">
                          Thông báo trên thiết bị
                        </p>
                        <p className="text-[11px] text-slate-500 truncate">
                          {isSignedInMember
                            ? 'Nhắc đúng giờ cho tài khoản của bạn'
                            : `Áp dụng trên thiết bị của ${member.name}`}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={reminderEnabledDraft}
                      onClick={() => setReminderEnabledDraft((prev) => !prev)}
                      className={`min-w-[48px] min-h-[28px] p-1 rounded-full transition-colors cursor-pointer shrink-0 flex items-center ${
                        reminderEnabledDraft ? 'bg-emerald-600 justify-end' : 'bg-slate-300 justify-start'
                      }`}
                    >
                      <span className="w-5 h-5 rounded-full bg-white shadow-xs" />
                    </button>
                  </div>

                  {/* Compact 4 Time Slots */}
                  <div className="divide-y divide-slate-100">
                    {MEDICATION_SLOTS.map((slot) => (
                      <div
                        key={slot.id}
                        className="py-1.5 flex items-center justify-between gap-3 min-h-[44px]"
                      >
                        <div className="flex items-baseline gap-2">
                          <span className="text-[13px] font-bold text-slate-900">{slot.label}</span>
                          <span className="text-[11px] text-slate-400 tabular-nums">
                            ({slot.defaultTime})
                          </span>
                        </div>
                        <input
                          type="time"
                          aria-label={`Giờ nhắc buổi ${slot.label.toLowerCase()}`}
                          value={slotTimesDraft[slot.id]}
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val) {
                              setSlotTimesDraft((prev) => ({ ...prev, [slot.id]: val }));
                            }
                          }}
                          className="min-h-[38px] px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-[13px] font-bold text-slate-900 tabular-nums focus:border-emerald-500 focus:bg-white focus:outline-none"
                        />
                      </div>
                    ))}
                  </div>

                  <div className="pt-1 flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={handleResetDefaultTimes}
                      className="min-h-[38px] px-2.5 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Mặc định</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveSlotTimes}
                      className="min-h-[38px] px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs cursor-pointer"
                    >
                      Lưu
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
