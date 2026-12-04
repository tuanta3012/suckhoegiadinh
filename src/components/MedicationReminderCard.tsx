import React, { useEffect, useMemo, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Pencil,
  Pill,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  FamilyMember,
  MedicationOverride,
  MedicationScheduleSettings,
  MedicationSlotId,
} from '../types';
import { BackPriority, useBackHandler } from '../utils/backNavigation';
import { formatDateVN } from '../utils/formatters';
import {
  DEFAULT_MEDICATION_SLOT_TIMES,
  MEDICATION_SLOTS,
  formatCompactMedicationName,
  type DailyMedicationSchedule,
  type TrackedMedicationItem,
} from '../utils/medicationReminderService';

interface MedicationReminderCardProps {
  member: FamilyMember;
  schedule: DailyMedicationSchedule;
  isSignedInMember?: boolean;
  onToggleDose: (doseKey: string, nextTaken: boolean) => void;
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
  onToggleDose,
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

  if (schedule.trackedMedications.length === 0) {
    return null;
  }

  const progressPct =
    schedule.totalDoses > 0 ? Math.round((schedule.takenDoses / schedule.totalDoses) * 100) : 0;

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
                ? `${schedule.takenDoses}/${schedule.totalDoses}`
                : earliestUpcomingStart
                  ? `Từ ${formatDateVN(earliestUpcomingStart).slice(0, 5)}`
                  : 'Tạm ngưng'}{' '}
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

        {/* Slim Progress Line */}
        {schedule.totalDoses > 0 && (
          <div className="w-full h-1 rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}

        {/* Active 4-Slot Schedule or Compact Upcoming / Paused Row */}
        {nonEmptySlots.length === 0 ? (
          <div className="pt-1.5 border-t border-slate-100 flex items-center justify-between gap-2 text-xs text-slate-500">
            <span className="truncate">
              {earliestUpcomingStart
                ? `Đơn thuốc sẽ bắt đầu từ ${formatDateVN(earliestUpcomingStart)}.`
                : 'Các thuốc hiện đang tạm ngưng.'}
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
        ) : (
          <div className="divide-y divide-slate-100 border-t border-slate-100">
            {nonEmptySlots.map((slot) => {
              const expanded = isSlotExpanded(slot.id, slot.isDefaultExpanded);
              const dueNow = !slot.allTaken && slot.isPastTime;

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
                          slot.allTaken
                            ? 'text-emerald-600'
                            : dueNow
                              ? 'text-amber-600'
                              : 'text-slate-400'
                        }`}
                      />
                      <span className="text-xs font-extrabold text-slate-900 whitespace-nowrap">
                        {slot.label}
                      </span>
                      <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                        {slot.time}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-[11px] font-semibold tabular-nums whitespace-nowrap ${
                          slot.allTaken
                            ? 'text-emerald-700'
                            : dueNow
                              ? 'text-amber-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {slot.allTaken
                          ? `✓ ${slot.takenCount}/${slot.totalCount}`
                          : dueNow
                            ? `Đến giờ · ${slot.takenCount}/${slot.totalCount}`
                            : `${slot.takenCount}/${slot.totalCount}`}
                      </span>
                      {expanded ? (
                        <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                    </div>
                  </button>

                  {expanded && (
                    <div className="divide-y divide-slate-100/70 pl-0.5">
                      {slot.doses.map((dose) => {
                        const shortName = formatCompactMedicationName(dose.name, dose.dosage);
                        const detailText = dose.instructions
                          ? `${dose.dosePerIntake} · ${dose.instructions}`
                          : dose.dosePerIntake;

                        return (
                          <button
                            key={dose.doseKey}
                            type="button"
                            onClick={() => onToggleDose(dose.doseKey, !dose.taken)}
                            aria-label={
                              dose.taken
                                ? `Bỏ đánh dấu đã uống ${shortName}`
                                : `Đánh dấu đã uống ${shortName}`
                            }
                            className="w-full min-h-[40px] py-1 flex items-center gap-2.5 text-left rounded-lg px-1 -mx-1 hover:bg-slate-50/80 active:scale-[0.99] transition-all cursor-pointer"
                          >
                            <span
                              className={`w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors ${
                                dose.taken
                                  ? 'bg-emerald-600 border-emerald-600 text-white'
                                  : 'border-slate-300 bg-white text-transparent'
                              }`}
                            >
                              <Check className="w-3 h-3 stroke-[3]" />
                            </span>

                            <span
                              className={`flex-1 min-w-0 text-[13px] font-semibold leading-tight truncate ${
                                dose.taken ? 'line-through text-slate-400' : 'text-slate-900'
                              }`}
                            >
                              {shortName}
                            </span>

                            <span
                              className={`text-[11px] tabular-nums text-right truncate max-w-[46%] shrink-0 ${
                                dose.taken ? 'text-slate-400' : 'text-slate-500'
                              }`}
                            >
                              {detailText}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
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
                  Đơn thuốc ({schedule.trackedMedications.length})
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
            <div className="flex-1 overflow-y-auto px-4 py-2 space-y-1">
              {managerTab === 'meds' ? (
                <div className="divide-y divide-slate-100">
                  {schedule.trackedMedications.map((med) => {
                    const isEditing = editingMedKey === med.medicationKey;
                    const shortName = formatCompactMedicationName(med.name, med.dosage);
                    const slotLabels = med.effectiveSlots
                      .map((id) => MEDICATION_SLOTS.find((s) => s.id === id)?.label || id)
                      .join(', ');
                    const shortStartDate = formatDateVN(med.effectiveStartDate).slice(0, 5);
                    const sameEventMedCount = schedule.trackedMedications.filter(
                      (item) => item.eventId === med.eventId,
                    ).length;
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
