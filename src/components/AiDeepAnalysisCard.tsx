import React from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  Calendar,
  Clock,
  Compass,
  FileHeart,
  GitCommit,
  HeartPulse,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  TrendingUp,
  RefreshCw,
  X,
} from 'lucide-react';
import type { AiAnalysisBlock, AiDeepAnalysisResult, MedicalHistory } from '../types';
import { formatDateVN } from '../utils/formatters';
import { formatAnalysisModelShortLabel } from '../utils/geminiModels';
import { removeScoreDisclaimer } from '../utils/healthAnalysisDisplay';

interface AiDeepAnalysisCardProps {
  memberName: string;
  analysis: AiDeepAnalysisResult | undefined;
  aiAnalysis?: AiAnalysisBlock;
  medicalHistory?: MedicalHistory;
  narrativeSummary?: string;
  isAnalyzing?: boolean;
  onRetry?: () => void;
  onRefine?: () => void;
  isRefining?: boolean;
  isInvalidated?: boolean;
  error?: string;
  onDismissError?: () => void;
  currentAnalysisModel?: string;
  onSwitchToHeliumAndRetry?: () => void;
}

function AnalysisBullet({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="break-words leading-relaxed text-slate-800 text-xs sm:text-sm">
      <strong className="font-extrabold text-slate-900">{label}:</strong> {children}
    </div>
  );
}

function normalizeAnalysisText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function uniqueAnalysisItems(items: string[], seen = new Set<string>()): string[] {
  return items.filter((item) => {
    const key = normalizeAnalysisText(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function closeAnalysisDetailsFromContent(event: React.MouseEvent<HTMLDivElement>) {
  const target = event.target;
  if (
    !(target instanceof Element) ||
    target.closest('a, button, input, select, textarea, summary, [role="button"], [role="link"]')
  ) {
    return;
  }
  const details = event.currentTarget.closest('details');
  if (details) details.open = false;
}

function isOverloadOrTimeoutError(message?: string): boolean {
  if (!message) return false;
  return /\b(?:503|504|UNAVAILABLE|DEADLINE_EXCEEDED|Timeout)\b|quá tải|quá thời gian|vượt quá thời gian/i.test(
    message,
  );
}

export function AiDeepAnalysisCard({
  memberName,
  analysis,
  aiAnalysis,
  medicalHistory,
  narrativeSummary,
  isAnalyzing,
  onRetry,
  onRefine,
  isRefining,
  error,
  onDismissError,
  currentAnalysisModel,
  onSwitchToHeliumAndRetry,
}: AiDeepAnalysisCardProps) {
  const [isScoreBreakdownOpen, setIsScoreBreakdownOpen] = React.useState(false);
  const scoreBreakdownId = React.useId();
  const canSwitchToHelium = Boolean(
    error &&
      onSwitchToHeliumAndRetry &&
      isOverloadOrTimeoutError(error) &&
      currentAnalysisModel !== 'gemini-helium',
  );

  const errorAlertBlock = error ? (
    <div role="alert" className="rounded-xl bg-rose-50 border border-rose-200 p-3 space-y-2.5">
      <div className="flex items-start justify-between gap-2 text-xs text-rose-800 font-medium leading-relaxed">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <p className="break-words">{error}</p>
        </div>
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
      {(onRetry || canSwitchToHelium) && (
        <div className="flex flex-wrap items-center gap-2">
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-[36px] py-1.5 px-3.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition-all active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Thử lại phân tích</span>
            </button>
          )}
          {canSwitchToHelium && onSwitchToHeliumAndRetry && (
            <button
              type="button"
              onClick={onSwitchToHeliumAndRetry}
              className="min-h-[36px] py-1.5 px-3.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xs transition-all active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Chuyển sang Gemini Helium &amp; Thử lại</span>
            </button>
          )}
        </div>
      )}
    </div>
  ) : null;

  if (!analysis && !aiAnalysis) {
    return (
      <div className="rounded-2xl border border-emerald-200/80 bg-white p-3.5 sm:p-5 shadow-2xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h4 className="font-extrabold text-slate-900 text-xs sm:text-sm truncate">
                Phân tích Y khoa Chuyên sâu (AI Deep-Dive)
              </h4>
              <p className="text-[11px] text-slate-500 truncate">
                Đánh giá toàn diện chỉ số & lịch sử khám bệnh
              </p>
            </div>
          </div>
        </div>

        {isAnalyzing || isRefining ? (
          <div className="rounded-xl bg-emerald-50/70 border border-emerald-200/80 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs font-semibold text-emerald-800">
              <span className="flex items-center gap-2">
                <RefreshCw className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
                <span>Đang tổng hợp chỉ số & Phân tích 4 Lớp bằng AI Y khoa...</span>
              </span>
            </div>
            <div className="w-full bg-emerald-200/60 h-1.5 rounded-full overflow-hidden">
              <div className="bg-emerald-600 h-full rounded-full animate-pulse" style={{ width: '75%' }} />
            </div>
          </div>
        ) : error ? (
          errorAlertBlock
        ) : (
          <div className="space-y-2.5">
            <div className="text-xs text-slate-600">
              <AnalysisBullet label="Tóm tắt">
                {removeScoreDisclaimer(narrativeSummary) || 'Chưa có phân tích AI. Bấm nút bên dưới để tổng hợp hồ sơ.'}
              </AnalysisBullet>
            </div>
            {onRetry && (
              <div className="flex justify-center pt-2">
                <button
                  type="button"
                  disabled={isAnalyzing || isRefining}
                  onClick={onRetry}
                  className="inline-flex items-center justify-center gap-1.5 py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition-all active:scale-95 cursor-pointer disabled:opacity-50"
                >
                  {isAnalyzing || isRefining ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>{isAnalyzing || isRefining ? 'Đang phân tích...' : 'Phân tích AI Chuyên sâu'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  const healthScore = analysis?.healthScore;
  const safeNarrativeSummary = removeScoreDisclaimer(narrativeSummary);
  const overallAssessment =
    removeScoreDisclaimer(aiAnalysis?.overviewSummary) ||
    removeScoreDisclaimer(analysis?.overallAssessment) ||
    safeNarrativeSummary;
  const crossCorrelations = analysis?.crossCorrelations || [];
  const velocityTrends = analysis?.velocityTrends || [];
  const chronicSurveillance = analysis?.chronicSurveillance || [];
  const roadmap = analysis?.roadmap;
  const medicationReview = analysis?.medicationReview;
  const followUpQuestions = analysis?.followUpQuestions || [];
  const hasScoreBreakdown = Boolean(analysis?.scoreBreakdown);
  const isScoreBreakdownVisible = hasScoreBreakdown && isScoreBreakdownOpen;
  const surgeries = medicalHistory?.surgeries || [];
  const chronicConditions = medicalHistory?.chronicConditions || [];
  const alertKeys = new Set<string>();
  const criticalAlerts = uniqueAnalysisItems(
    [...(roadmap?.criticalAlerts || []), ...(aiAnalysis?.criticalAlerts || [])],
    alertKeys,
  );
  const seenCriticalFindings = new Set(alertKeys);
  const criticalCorrelations = crossCorrelations.filter((item) => {
    if (item.severity !== 'critical') return false;
    const key = normalizeAnalysisText(item.findings);
    if (!key || seenCriticalFindings.has(key)) return false;
    seenCriticalFindings.add(key);
    return true;
  });
  const surveillanceConditionKeys = new Set([
    ...chronicSurveillance.map((item) => normalizeAnalysisText(item.conditionName)),
    ...(aiAnalysis?.chronicConditionsTracking || []).map((item) =>
      normalizeAnalysisText(item.split(':', 1)[0]),
    ),
  ]);
  const uncoveredChronicConditions = chronicConditions.filter(
    (condition) => !surveillanceConditionKeys.has(normalizeAnalysisText(condition.condition)),
  );
  const roadmapItemKeys = new Set<string>();
  const displayRoutineFollowUps = uniqueAnalysisItems(roadmap?.routineFollowUps || [], roadmapItemKeys);
  const displayShortTermActions = uniqueAnalysisItems(roadmap?.shortTermActions || [], roadmapItemKeys);
  const displayTimeBoundPlan = {
    next3Months: uniqueAnalysisItems(roadmap?.timeBoundPlan?.next3Months || [], roadmapItemKeys),
    next6Months: uniqueAnalysisItems(roadmap?.timeBoundPlan?.next6Months || [], roadmapItemKeys),
    next12Months: uniqueAnalysisItems(roadmap?.timeBoundPlan?.next12Months || [], roadmapItemKeys),
  };
  const scoreColor =
    healthScore === undefined ? 'text-slate-500 bg-slate-50 border-slate-200' :
    healthScore >= 80 ? 'text-emerald-600 bg-emerald-50 border-emerald-200' :
    healthScore >= 60 ? 'text-amber-600 bg-amber-50 border-amber-200' :
    'text-rose-600 bg-rose-50 border-rose-200';

  const formattedDate = analysis?.analyzedAt
    ? formatDateVN(analysis.analyzedAt)
    : 'Chưa có';
  const modelLabel = formatAnalysisModelShortLabel(analysis?.modelUsed || aiAnalysis?.modelUsed);

  return (
    <div className="rounded-2xl border border-emerald-200/80 bg-white p-3 sm:p-5 shadow-2xs space-y-3.5">
      {/* Header Banner: Health Score & Model Info */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pb-2.5 border-b border-slate-100">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={!analysis?.scoreBreakdown}
            aria-label={isScoreBreakdownVisible ? 'Ẩn căn cứ điểm số' : 'Xem căn cứ điểm số'}
            aria-expanded={isScoreBreakdownVisible}
            aria-controls={hasScoreBreakdown ? scoreBreakdownId : undefined}
            onClick={() => setIsScoreBreakdownOpen((open) => !open)}
            title={hasScoreBreakdown
              ? isScoreBreakdownVisible ? 'Bấm để ẩn căn cứ điểm số' : 'Bấm để xem căn cứ điểm số'
              : undefined}
            className={`w-11 h-11 rounded-xl border flex items-center justify-center font-black text-sm shadow-2xs shrink-0 transition-transform active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-default disabled:opacity-100 ${scoreColor} ${hasScoreBreakdown ? 'cursor-pointer' : ''}`}
          >
            <span>{healthScore ?? '—'}</span>
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <h4 className="font-extrabold text-slate-900 text-xs sm:text-sm truncate">
                Phân tích Sức khỏe 4 Lớp
              </h4>
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[9px] font-bold shrink-0">
                {memberName}
              </span>
            </div>
            <p className="text-[10.5px] text-slate-500 truncate mt-0.5">
              Cập nhật: {formattedDate}{modelLabel ? ` (${modelLabel})` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto shrink-0 justify-center sm:justify-start">
          {onRetry && (
            <button
              type="button"
              disabled={isAnalyzing || isRefining}
              onClick={onRetry}
              title="Bấm để kích hoạt phân tích Y khoa Chuyên sâu 4 Lớp"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white text-xs font-extrabold shadow-xs transition-all cursor-pointer disabled:opacity-60"
            >
              {isAnalyzing || isRefining ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>{isAnalyzing || isRefining ? 'Đang phân tích AI...' : 'AI Y khoa Chuyên sâu'}</span>
            </button>
          )}
        </div>
      </div>

      {!isAnalyzing && !isRefining && errorAlertBlock}

      {analysis?.scoreBreakdown && (
        <section
          id={scoreBreakdownId}
          aria-label="Căn cứ điểm số"
          hidden={!isScoreBreakdownVisible}
          onClick={() => setIsScoreBreakdownOpen(false)}
          className="w-full min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white text-[11px]"
        >
          <h5 className="px-3 py-2 font-semibold text-slate-700">
            Căn cứ điểm số: 3 trụ cột
          </h5>
          <div className="grid gap-2 border-t border-slate-100 p-2.5 lg:grid-cols-3">
            {([
              ['clinicalData', 'Chỉ số & sinh tồn', 40],
              ['diseaseBurden', 'Bệnh lý & tổn thương', 35],
              ['trajectoryAndPrevention', 'Diễn tiến & dự phòng', 25],
            ] as const).map(([key, label, maxScore]) => {
              const pillar = analysis.scoreBreakdown?.[key];
              if (!pillar) return null;
              const evidenceLabel = pillar.evidenceLevel === 'sufficient'
                ? 'Đủ dữ liệu'
                : pillar.evidenceLevel === 'limited'
                  ? 'Dữ liệu hạn chế'
                  : 'Chưa đủ dữ liệu';
              const rationaleItems = pillar.rationale
                .split(/\r?\n/)
                .map((item) => item.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
                .filter(Boolean);
              return (
                <div key={key} className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 font-bold text-slate-800">{label}</span>
                    <span className="shrink-0 font-extrabold text-emerald-800 text-xs">
                      {pillar.score}/{maxScore}
                    </span>
                  </div>
                  <p className="mt-1 text-[10px] font-semibold text-slate-500">
                    Độ tin cậy dữ liệu: {evidenceLabel.toLowerCase()}
                  </p>
                  <div className="mt-2 space-y-1.5 text-slate-700">
                    {rationaleItems.map((item, index) => (
                      <p key={index} className="flex items-start gap-1.5">
                        <span aria-hidden="true" className="shrink-0 font-bold text-emerald-700">•</span>
                        <span className="min-w-0">{item}</span>
                      </p>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Overall Medical Assessment */}
      <div className="p-3 sm:p-4 rounded-xl bg-gradient-to-r from-emerald-50/80 to-teal-50/60 border border-emerald-200/60 shadow-2xs space-y-1.5">
        <h5 className="font-extrabold text-slate-900 text-xs uppercase tracking-wide flex items-center gap-1.5 text-emerald-900">
          <FileHeart className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>Đánh giá Tổng quan Bác sĩ Gia đình AI:</span>
        </h5>
        <div className="space-y-1.5 text-xs sm:text-sm text-slate-800">
          <AnalysisBullet label="Tổng quan">{overallAssessment || safeNarrativeSummary}</AnalysisBullet>
        </div>
      </div>

      {/* Critical Alerts */}
      {(criticalAlerts.length > 0 || criticalCorrelations.length > 0) && (
        <div className="rounded-xl border border-rose-300 bg-rose-50/90 p-3 sm:p-4 text-rose-950 space-y-2 shadow-2xs">
          <h5 className="flex items-center gap-1.5 text-xs sm:text-sm font-extrabold text-rose-900">
            <AlertOctagon className="h-4.5 w-4.5 shrink-0 text-rose-700" />
            <span>Cảnh báo quan trọng</span>
          </h5>
          <div className="space-y-1.5 text-xs sm:text-sm">
            {criticalAlerts.map((alert, idx) => (
              <AnalysisBullet key={idx} label="Cảnh báo">{alert}</AnalysisBullet>
            ))}
            {criticalCorrelations.map((item, idx) => (
              <AnalysisBullet key={`correlation-${idx}`} label={item.parameters.join(' · ')}>
                {item.findings}
              </AnalysisBullet>
            ))}
          </div>
        </div>
      )}

      {/* Medication Review */}
      {analysis && (
        <details className="group rounded-xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
          <summary className="flex cursor-pointer list-none items-center gap-2 p-3 text-xs font-extrabold text-slate-900 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
            <Activity className="h-4 w-4 shrink-0 text-indigo-600" />
            <span className="min-w-0 flex-1">Thuốc đang dùng & lưu ý</span>
            <span className="text-[10px] font-semibold text-slate-500 group-open:hidden">Xem</span>
          </summary>
          <div
            onClick={closeAnalysisDetailsFromContent}
            className="space-y-1.5 border-t border-slate-100 bg-slate-50/30 p-3 text-xs"
          >
            {medicationReview?.status === 'latest_prescription_only' && (
              <p className="font-semibold text-amber-800">
                Chỉ có đơn thuốc gần nhất trong hồ sơ; chưa xác nhận thuốc còn đang dùng.
              </p>
            )}
            {medicationReview?.regimen.map((item, index) => (
              <AnalysisBullet key={`regimen-${index}`} label="Phác đồ ghi nhận">{item}</AnalysisBullet>
            ))}
            {medicationReview?.notes.map((item, index) => (
              <AnalysisBullet key={`note-${index}`} label="Lưu ý">{item}</AnalysisBullet>
            ))}
            {medicationReview?.status === 'not_recorded' ? (
              <p className="text-slate-500">
                Hồ sơ chưa ghi nhận thuốc đang được theo dõi; điều này không xác nhận rằng người bệnh không dùng thuốc.
              </p>
            ) : !medicationReview ? (
              <p className="text-slate-500">
                Kết quả phân tích cũ chưa có mục rà soát thuốc.
              </p>
            ) : medicationReview.regimen.length === 0 && medicationReview.notes.length === 0 ? (
              <p className="text-slate-500">
                Chưa có phác đồ hoặc lưu ý thuốc cần hiển thị trong kết quả này.
              </p>
            ) : (
              null
            )}
          </div>
        </details>
      )}

      {/* 4 LAYERS GRID */}

      {/* LAYER 1: Cross-Parameter Correlations */}
      {crossCorrelations.length > 0 && (
        <details className="group rounded-xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
          <summary className="flex cursor-pointer list-none items-center gap-2 p-3 sm:px-4 sm:py-3 text-xs font-extrabold text-slate-900 hover:bg-slate-50 transition-colors [&::-webkit-details-marker]:hidden">
            <GitCommit className="w-4 h-4 text-purple-600 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Lớp 1 · Tương quan chỉ số ({crossCorrelations.length})</span>
            <span className="ml-auto text-[10px] font-semibold text-slate-500 group-open:hidden shrink-0">Xem</span>
          </summary>
          <div
            onClick={closeAnalysisDetailsFromContent}
            className="space-y-2.5 border-t border-slate-100 p-2.5 sm:p-4 bg-slate-50/30"
          >
            {crossCorrelations.map((item, idx) => (
              <div
                key={idx}
                className={`min-w-0 p-3 sm:p-3.5 rounded-xl border text-xs space-y-2 bg-white shadow-2xs ${
                  item.severity === 'critical'
                    ? 'border-rose-200 text-rose-950'
                    : item.severity === 'warning'
                    ? 'border-amber-200 text-amber-950'
                    : 'border-slate-200 text-slate-900'
                }`}
              >
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  <div className="flex flex-wrap gap-1">
                    {item.parameters.map((p, i) => (
                      <span key={i} className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200/80 font-bold text-[10.5px]">
                        {p}
                      </span>
                    ))}
                  </div>
                  {item.severity === 'critical' ? (
                    <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white font-bold text-[9.5px]">🔴 Quan trọng</span>
                  ) : item.severity === 'warning' ? (
                    <span className="px-2 py-0.5 rounded-full bg-amber-600 text-white font-bold text-[9.5px]">🟡 Theo dõi</span>
                  ) : (
                    <span className="px-2 py-0.5 rounded-full bg-slate-200 text-slate-700 font-bold text-[9.5px]">🔵 Thông tin</span>
                  )}
                </div>
                <div className="text-xs">
                  <AnalysisBullet label="Nhận định">{item.findings}</AnalysisBullet>
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* LAYER 2: Velocity & Trend Tracking */}
      {velocityTrends.length > 0 && (
        <details className="group rounded-xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
          <summary className="flex cursor-pointer list-none items-center gap-2 p-3 sm:px-4 sm:py-3 text-xs font-extrabold text-slate-900 hover:bg-slate-50 transition-colors [&::-webkit-details-marker]:hidden">
            <TrendingUp className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Lớp 2 · Xu hướng theo thời gian ({velocityTrends.length})</span>
            <span className="ml-auto text-[10px] font-semibold text-slate-500 group-open:hidden shrink-0">Xem</span>
          </summary>
          <div
            onClick={closeAnalysisDetailsFromContent}
            className="space-y-2.5 border-t border-slate-100 p-2.5 sm:p-4 bg-slate-50/30"
          >
            {velocityTrends.map((item, idx) => (
              <div key={idx} className="min-w-0 p-3 sm:p-3.5 rounded-xl border border-slate-200 bg-white text-xs space-y-1.5 shadow-2xs">
                <div className="flex items-center justify-between font-bold text-slate-900 flex-wrap gap-1">
                  <span className="text-xs font-extrabold text-slate-900">{item.metricName}</span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      item.trendDirection === 'increasing'
                        ? 'bg-amber-100 text-amber-800'
                        : item.trendDirection === 'decreasing'
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {item.trendDirection === 'increasing'
                      ? '📈 Tăng'
                      : item.trendDirection === 'decreasing'
                      ? '📉 Giảm'
                      : '➖ Ổn định'}
                  </span>
                </div>
                <div className="text-xs text-slate-800">
                  <AnalysisBullet label="Diễn biến">{item.velocityDescription}</AnalysisBullet>
                </div>
                {item.riskProjection && (
                  <div className="border-t border-slate-100 pt-1.5 text-xs text-slate-600">
                    <AnalysisBullet label="Dự báo">{item.riskProjection}</AnalysisBullet>
                  </div>
                )}
              </div>
            ))}
          </div>
        </details>
      )}

      {/* LAYER 3: Chronic Disease Surveillance */}
      {(chronicSurveillance.length > 0 || uncoveredChronicConditions.length > 0 || surgeries.length > 0) && (
        <details className="group rounded-xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
          <summary className="flex cursor-pointer list-none items-center gap-2 p-3 sm:px-4 sm:py-3 text-xs font-extrabold text-slate-900 hover:bg-slate-50 transition-colors [&::-webkit-details-marker]:hidden">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              Lớp 3 · Theo dõi bệnh lý{chronicSurveillance.length > 0 ? ` (${chronicSurveillance.length})` : ''}
            </span>
            <span className="ml-auto text-[10px] font-semibold text-slate-500 group-open:hidden shrink-0">Xem</span>
          </summary>
          <div
            onClick={closeAnalysisDetailsFromContent}
            className="space-y-3 border-t border-slate-100 p-2.5 sm:p-4 bg-slate-50/30"
          >

          {/* Display surgeries / fixed baseline conditions if available */}
          {(surgeries.length > 0 || uncoveredChronicConditions.length > 0) && (
            <div className="flex flex-wrap gap-1.5 text-xs">
              {surgeries.map((s, i) => (
                <span key={i} className="px-2.5 py-1 rounded-lg bg-purple-50 border border-purple-200 text-purple-900 font-medium">
                  ✂️ Phẫu thuật: <strong>{s.procedure}</strong> ({s.year || 'Đã ghi nhận'})
                </span>
              ))}
              {uncoveredChronicConditions.map((c, i) => (
                <span key={i} className="px-2.5 py-1 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 font-medium">
                  🩺 Mạn/nang: <strong>{c.condition}</strong>
                </span>
              ))}
            </div>
          )}

          <div className="space-y-2.5">
            {chronicSurveillance.map((item, idx) => (
              <div key={idx} className="min-w-0 p-3 sm:p-3.5 rounded-xl border border-teal-200/80 bg-white text-xs space-y-1.5 shadow-2xs">
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  <span className="font-extrabold text-slate-900">{item.conditionName}</span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[9.5px]">
                    {item.status === 'stable_benign'
                      ? 'Ổn định'
                      : item.status === 'progressing'
                        ? 'Có dấu hiệu tiến triển'
                        : item.status === 'resolved'
                          ? 'Đã giải quyết'
                          : 'Theo dõi định kỳ'}
                  </span>
                </div>
                <div className="space-y-1 text-slate-800">
                  <AnalysisBullet label="Theo dõi">{item.comparisonOverTime}</AnalysisBullet>
                  <AnalysisBullet label="Khuyến nghị">{item.recommendation}</AnalysisBullet>
                </div>
              </div>
            ))}
          </div>
          </div>
        </details>
      )}

      {/* LAYER 4: Actionable Health Roadmap */}
      {roadmap && (
        <details className="group rounded-xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
          <summary className="flex cursor-pointer list-none items-center gap-2 p-3 sm:px-4 sm:py-3 text-xs font-extrabold text-slate-900 hover:bg-slate-50 transition-colors [&::-webkit-details-marker]:hidden">
            <Compass className="w-4 h-4 text-rose-600 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Lớp 4 · Kế hoạch hành động</span>
            <span className="ml-auto text-[10px] font-semibold text-slate-500 group-open:hidden shrink-0">Xem</span>
          </summary>
          <div
            onClick={closeAnalysisDetailsFromContent}
            className="space-y-3 border-t border-slate-100 p-2.5 sm:p-4 bg-slate-50/30"
          >

          {displayShortTermActions.length > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs space-y-1.5">
              <span className="font-bold text-amber-950">Lưu ý ngắn hạn</span>
              {displayShortTermActions.map((action, index) => (
                <AnalysisBullet key={index} label="Việc cần làm">{action}</AnalysisBullet>
              ))}
            </div>
          )}

          {displayRoutineFollowUps.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs space-y-1.5">
              <span className="font-bold text-slate-900">Theo dõi và đối chiếu định kỳ</span>
              {displayRoutineFollowUps.map((followUp, index) => (
                <AnalysisBullet key={index} label="Theo dõi">{followUp}</AnalysisBullet>
              ))}
            </div>
          )}

          {/* Specialist Referrals */}
          {roadmap.specialistReferrals && roadmap.specialistReferrals.length > 0 && (
            <div className="p-3 rounded-xl bg-white border border-slate-200 text-xs space-y-2 shadow-2xs">
              <span className="font-bold text-slate-900 flex items-center gap-1.5">
                <Stethoscope className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>Khuyến nghị Khám Chuyên khoa:</span>
              </span>
              <div className="space-y-2">
                {roadmap.specialistReferrals.map((item, idx) => (
                  <div key={idx} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80 flex items-start gap-2">
                    <div className="w-1.5 h-1.5 rounded-full bg-indigo-500 mt-1.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <span className="font-bold text-indigo-950 block">{item.specialty}</span>
                      <div className="text-[11px] text-slate-600">
                        <AnalysisBullet label="Lý do">{item.reason}</AnalysisBullet>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {followUpQuestions.length > 0 && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs space-y-1.5">
              <h5 className="font-extrabold text-blue-950">Câu hỏi cập nhật lần theo dõi sau</h5>
              {followUpQuestions.map((question, index) => (
                <AnalysisBullet key={index} label={`${index + 1}`}>{question}</AnalysisBullet>
              ))}
            </div>
          )}

          {/* Time Bound Plan */}
          {roadmap.timeBoundPlan && (
            <div className="space-y-2.5 text-xs">
              {displayTimeBoundPlan.next3Months.length > 0 && (
                <div className="p-3 rounded-xl bg-emerald-50/90 border border-emerald-200 space-y-1 shadow-2xs">
                  <span className="font-bold text-emerald-900 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>Lộ trình 3 tháng tới:</span>
                  </span>
                  <div className="space-y-1 text-emerald-950 leading-relaxed">
                    {displayTimeBoundPlan.next3Months.map((act, i) => (
                      <AnalysisBullet key={i} label="Kế hoạch">{act}</AnalysisBullet>
                    ))}
                  </div>
                </div>
              )}

              {displayTimeBoundPlan.next6Months.length > 0 && (
                <div className="p-3 rounded-xl bg-blue-50/90 border border-blue-200 space-y-1 shadow-2xs">
                  <span className="font-bold text-blue-900 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    <span>Lộ trình 6 tháng tới:</span>
                  </span>
                  <div className="space-y-1 text-blue-950 leading-relaxed">
                    {displayTimeBoundPlan.next6Months.map((act, i) => (
                      <AnalysisBullet key={i} label="Kế hoạch">{act}</AnalysisBullet>
                    ))}
                  </div>
                </div>
              )}

              {displayTimeBoundPlan.next12Months.length > 0 && (
                <div className="p-3 rounded-xl bg-purple-50/90 border border-purple-200 space-y-1 shadow-2xs">
                  <span className="font-bold text-purple-900 flex items-center gap-1">
                    <HeartPulse className="w-3.5 h-3.5 text-purple-600 shrink-0" />
                    <span>Tái khám 12 tháng:</span>
                  </span>
                  <div className="space-y-1 text-purple-950 leading-relaxed">
                    {displayTimeBoundPlan.next12Months.map((act, i) => (
                      <AnalysisBullet key={i} label="Kế hoạch">{act}</AnalysisBullet>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          </div>
        </details>
      )}

      {/* SCHEMA V2 AI ANALYSIS BLOCK (Action Roadmap & Critical Alerts) */}
      {aiAnalysis && !analysis && (
        <details className="group rounded-xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
          <summary className="flex cursor-pointer list-none items-center gap-2 p-3 sm:px-4 sm:py-3 text-xs font-extrabold text-slate-900 hover:bg-slate-50 transition-colors [&::-webkit-details-marker]:hidden">
            <Compass className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Khuyến nghị & giám sát bổ sung</span>
            <span className="ml-auto text-[10px] font-semibold text-slate-500 group-open:hidden shrink-0">Xem</span>
          </summary>
          <div
            onClick={closeAnalysisDetailsFromContent}
            className="space-y-3 border-t border-slate-100 p-2.5 sm:p-4 bg-slate-50/30"
          >

          {aiAnalysis.chronicConditionsTracking && aiAnalysis.chronicConditionsTracking.length > 0 && (
            <div className="p-3 rounded-xl bg-teal-50/90 border border-teal-200 text-xs space-y-1 shadow-2xs">
              <span className="font-bold text-teal-950 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Giám sát Bệnh lý Mạn tính:</span>
              </span>
              <div className="space-y-1 font-medium text-teal-900">
                {aiAnalysis.chronicConditionsTracking.map((item, idx) => (
                  <AnalysisBullet key={idx} label="Theo dõi">{item}</AnalysisBullet>
                ))}
              </div>
            </div>
          )}

          {aiAnalysis.actionRoadmap && (
            <div className="space-y-2.5 text-xs">
              {aiAnalysis.actionRoadmap.specialistConsultation && aiAnalysis.actionRoadmap.specialistConsultation.length > 0 && (
                <div className="p-3 rounded-xl bg-indigo-50/90 border border-indigo-200 space-y-1 shadow-2xs">
                  <span className="font-bold text-indigo-900 flex items-center gap-1.5">
                    <Stethoscope className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span>Chỉ định Chuyên khoa Khám:</span>
                  </span>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {aiAnalysis.actionRoadmap.specialistConsultation.map((spec, idx) => (
                      <span key={idx} className="px-2 py-0.5 rounded-md bg-white border border-indigo-200 text-indigo-950 font-bold text-[10.5px]">
                        🩺 {spec}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {aiAnalysis.actionRoadmap.dietaryModifications && aiAnalysis.actionRoadmap.dietaryModifications.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50/90 border border-amber-200 space-y-1 shadow-2xs">
                  <span className="font-bold text-amber-900 flex items-center gap-1.5">
                    <Activity className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Hướng dẫn Dinh dưỡng & Lối sống:</span>
                  </span>
                  <div className="space-y-1 text-amber-950 leading-relaxed font-medium">
                    {aiAnalysis.actionRoadmap.dietaryModifications.map((diet, idx) => (
                      <AnalysisBullet key={idx} label="Khuyến nghị">{diet}</AnalysisBullet>
                    ))}
                  </div>
                </div>
              )}

              {aiAnalysis.actionRoadmap.followUpSchedule && (
                <div className="p-3 rounded-xl bg-emerald-50/90 border border-emerald-200 flex items-start gap-2 shadow-2xs">
                  <Clock className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div className="text-emerald-950 text-xs">
                    <AnalysisBullet label="Lịch tái khám">{aiAnalysis.actionRoadmap.followUpSchedule}</AnalysisBullet>
                  </div>
                </div>
              )}
              </div>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
