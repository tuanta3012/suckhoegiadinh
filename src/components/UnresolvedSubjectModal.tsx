import { useState } from 'react';
import { FileText, UserPlus, X, OctagonX, ChevronRight, Sparkles } from 'lucide-react';
import type { FamilyMember } from '../types';
import { formatDateVN } from '../utils/formatters';
import { getWorkspaceMemberRole } from '../utils/memberOrdering';
import { isRecognizablePatientName } from '../utils/ocrSubjectRouting';
import { BackPriority, useBackHandler } from '../utils/backNavigation';

interface UnresolvedSubjectModalProps {
  fileName: string;
  isSaving: boolean;
  error?: string;
  onDismissError?: () => void;
  members?: FamilyMember[];
  probableMatches?: FamilyMember[];
  adminEmail?: string | null;
  batchStatus?: { current: number; total: number } | null;
  existingMemberName?: string;
  suggestedSubjectName?: string;
  suggestedBirthDate?: string;
  suggestedGender?: string;
  onDefer: () => void;
  onSelectExistingMember?: (member: FamilyMember) => void;
  onCreateMember: (name: string) => void;
  onCancelQueue?: () => void;
}

export function UnresolvedSubjectModal({
  fileName,
  isSaving,
  error,
  onDismissError,
  members = [],
  probableMatches = [],
  adminEmail,
  batchStatus,
  existingMemberName,
  suggestedSubjectName,
  suggestedBirthDate,
  suggestedGender,
  onDefer,
  onSelectExistingMember,
  onCreateMember,
  onCancelQueue,
}: UnresolvedSubjectModalProps) {
  const [name, setName] = useState(suggestedSubjectName || '');
  const memberName = name.trim();
  const canCreateMember = isRecognizablePatientName(memberName);

  useBackHandler(
    true,
    () => {
      if (!isSaving) onDefer();
      return true;
    },
    BackPriority.TOP_MODAL,
  );

  const formattedSuggestedBirthDate = suggestedBirthDate ? formatDateVN(suggestedBirthDate) : '';

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-3 overflow-y-auto animate-in fade-in duration-200"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSaving) onDefer();
      }}
    >
      <section
        className="my-auto w-full max-w-md space-y-4 rounded-3xl bg-white p-5 shadow-2xl border border-slate-100 animate-in zoom-in-95 duration-200"
        role="dialog"
        aria-modal="true"
        aria-labelledby="unresolved-subject-title"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap mb-1">
              {batchStatus && (
                <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-extrabold text-slate-600">
                  Tệp {batchStatus.current}/{batchStatus.total} trong hàng đợi
                </span>
              )}
            </div>
            <h2 id="unresolved-subject-title" className="text-base font-black text-slate-900 tracking-tight">
              Chọn người bệnh cho tài liệu
            </h2>
            <p className="mt-1 text-xs text-slate-600 font-medium flex items-center gap-1.5 truncate">
              <FileText className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <strong className="text-slate-900 truncate font-semibold">{fileName}</strong>
            </p>
            {(suggestedSubjectName || formattedSuggestedBirthDate || suggestedGender) && (
              <p className="mt-1 text-xs text-amber-800">
                Gợi ý OCR:{' '}
                <strong className="font-bold text-amber-950">{suggestedSubjectName || 'Chưa rõ tên'}</strong>
                {formattedSuggestedBirthDate ? ` · Sinh ${formattedSuggestedBirthDate}` : ''}
                {suggestedGender ? ` · ${suggestedGender}` : ''}
              </p>
            )}
          </div>
          <button
            type="button"
            className="rounded-full p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 transition-colors"
            aria-label="Đóng"
            disabled={isSaving}
            onClick={onDefer}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Highlighted probable duplicate matches */}
        {probableMatches.length > 0 && (
          <div className="rounded-2xl border border-emerald-300 bg-emerald-50/80 p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-900">
              <Sparkles className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Khớp với thành viên trong gia đình</span>
            </div>
            <div className="space-y-1.5">
              {probableMatches.map((match) => {
                const matchDob = match.birthDate ? formatDateVN(match.birthDate) : '';
                const matchGender = match.gender === 'male' ? 'Nam' : match.gender === 'female' ? 'Nữ' : '';
                return (
                  <button
                    key={match.id}
                    type="button"
                    disabled={isSaving}
                    onClick={() => onSelectExistingMember?.(match)}
                    className="w-full flex items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-white px-3 py-2.5 text-left hover:bg-emerald-100/60 transition-colors disabled:opacity-50 shadow-xs"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-black text-slate-900 truncate">{match.name}</p>
                      <p className="text-[11px] text-slate-600 truncate">
                        {[
                          matchGender,
                          matchDob ? `Sinh ${matchDob}` : '',
                          match.email,
                        ]
                          .filter(Boolean)
                          .join(' · ') || getWorkspaceMemberRole(match, adminEmail)}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white">
                      Chọn hồ sơ này
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Existing Member Selection */}
        {members.length > 0 && probableMatches.length === 0 && (
          <div className="space-y-2">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-500">
              Chọn thành viên có sẵn:
            </label>
            <div className="grid grid-cols-1 gap-2 max-h-48 overflow-y-auto p-0.5">
              {members.map((member) => {
                const memberRole = getWorkspaceMemberRole(member, adminEmail);
                const memberDob = member.birthDate ? formatDateVN(member.birthDate) : '';
                return (
                  <button
                    key={member.id}
                    type="button"
                    disabled={isSaving}
                    onClick={() => onSelectExistingMember?.(member)}
                    className="flex items-center gap-2.5 p-2.5 rounded-2xl border border-slate-200 bg-slate-50/60 hover:bg-emerald-50 hover:border-emerald-300 transition-all text-left group disabled:opacity-50 shadow-2xs"
                  >
                    <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center font-black text-xs shrink-0 group-hover:scale-105 transition-transform">
                      {member.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-xs text-slate-900 truncate group-hover:text-emerald-950">
                        {member.name}
                      </div>
                      <div className="text-[11px] text-slate-500 font-medium truncate">
                        {memberDob ? `Sinh ${memberDob}` : memberRole}
                      </div>
                    </div>
                    <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-emerald-600 shrink-0" />
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {existingMemberName && (
          <p className="rounded-2xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs font-semibold text-emerald-900">
            Hồ sơ vừa tạo: <strong className="font-extrabold text-emerald-950">{existingMemberName}</strong>. Chọn hồ sơ này ở trên để tiếp tục.
          </p>
        )}

        {/* Create New Member Option */}
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Hoặc tạo thành viên mới:
            </span>
          </div>

          <div className="space-y-2 bg-slate-50 p-3 rounded-2xl border border-slate-200">
            <div className="flex gap-2">
              <input
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && canCreateMember && !isSaving) {
                    onCreateMember(memberName);
                  }
                }}
                placeholder="Nhập họ tên thành viên mới..."
                disabled={isSaving}
                className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-900 placeholder:font-normal focus:border-emerald-500 focus:outline-none disabled:bg-slate-100 shadow-2xs"
              />
              <button
                type="button"
                disabled={isSaving || !canCreateMember}
                onClick={() => onCreateMember(memberName)}
                className="rounded-xl bg-emerald-700 hover:bg-emerald-800 px-3.5 py-2 text-xs font-bold text-white shrink-0 disabled:opacity-50 flex items-center gap-1 transition-colors shadow-xs"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Tạo &amp; Gán</span>
              </button>
            </div>
          </div>
        </div>

        {error && (
          <div role="alert" className="flex items-start justify-between gap-2 rounded-2xl bg-rose-50 border border-rose-200 px-3.5 py-2 text-xs font-semibold text-rose-700">
            <span className="flex-1 min-w-0 break-words leading-relaxed">{error}</span>
            {onDismissError && (
              <button
                type="button"
                onClick={onDismissError}
                aria-label="Đóng thông báo lỗi"
                className="h-6 w-6 shrink-0 -mr-1 -mt-0.5 rounded-lg inline-flex items-center justify-center text-rose-600 hover:bg-rose-100 active:scale-95 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-3 flex-wrap">
          {onCancelQueue ? (
            <button
              type="button"
              disabled={isSaving}
              onClick={onCancelQueue}
              className="rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 px-3 py-2 text-xs font-bold disabled:opacity-50 flex items-center gap-1.5 transition-colors"
            >
              <OctagonX className="w-4 h-4 shrink-0 text-rose-600" />
              <span>Dừng hàng đợi</span>
            </button>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isSaving}
              onClick={onDefer}
              className="rounded-xl border border-slate-200 bg-slate-100 hover:bg-slate-200 px-3.5 py-2 text-xs font-bold text-slate-700 disabled:opacity-50 transition-colors"
            >
              {batchStatus ? 'Bỏ qua tệp này' : 'Để sau'}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
