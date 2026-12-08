import { useEffect, useMemo, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { FileOpener } from '@capacitor-community/file-opener';
import { Share } from '@capacitor/share';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  Eye,
  FileText,
  FolderOpen,
  LoaderCircle,
  PlayCircle,
  RefreshCw,
  ScanText,
  ShieldCheck,
  StopCircle,
  Trash2,
  X,
} from 'lucide-react';
import type { FamilyMember, HealthProfile, HealthSource } from '../types';
import {
  downloadDriveFile,
  type HealthDriveWorkspace,
  type OrphanRawFileReconciliationProgress,
  type OrphanRawFileReconciliationResult,
} from '../utils/healthDriveService';
import { fileFromLocalSource } from '../utils/localSyncOutbox';
import { formatDateVN } from '../utils/formatters';
import type { OcrRecoveryJob } from '../utils/ocrRecoveryStorage';
import { BackPriority, useBackHandler } from '../utils/backNavigation';
import { isOcrCancelledError } from '../utils/geminiService';
import {
  isExpiredMergedRawEntry,
  resolveRawDocumentEventDate,
  sortRawDocumentsByEventDate,
} from '../utils/rawDocumentOrdering';
import { CustomSelect, type SelectOption } from './CustomSelect';

export type RawOcrRunOutcome = 'completed' | 'needs_review' | 'cancelled' | 'error';

interface RawFilesManagerModalProps {
  isOpen: boolean;
  workspace: HealthDriveWorkspace | null;
  members: FamilyMember[];
  profiles: Record<string, HealthProfile>;
  selectedMemberId?: string;
  recoveryJobs?: OcrRecoveryJob[];
  localOwnerKey: string;
  isBatchBusy?: boolean;
  onClose: () => void;
  onRunOcrForSource: (member: FamilyMember, source: HealthSource) => Promise<RawOcrRunOutcome | void>;
  onRunOcrForAllSources?: (
    items: Array<{ member: FamilyMember; source: HealthSource }>,
    scopedMember?: FamilyMember,
  ) => void | Promise<void>;
  onCancelOcr?: () => void;
  onDeleteSource?: (
    memberId: string,
    source: HealthSource,
    deleteLinkedEvents: boolean,
  ) => Promise<void>;
  onDismissMergedEntry?: (
    memberId: string,
    source: HealthSource,
    canonicalSource?: HealthSource,
    absorbedContribution?: NonNullable<HealthSource['sourceContributions']>[number],
  ) => Promise<void>;
  onRelocateSource?: (source: HealthSource, fromMemberId: string, toMemberId: string) => Promise<void>;
  onReconcileOrphans?: (
    scopedMember?: FamilyMember,
    onProgress?: (progress: OrphanRawFileReconciliationProgress) => void,
  ) => Promise<OrphanRawFileReconciliationResult | null>;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type StatusFilter = 'all' | 'error_pending' | 'processed';

interface ManagedRawEntry {
  key: string;
  member: FamilyMember;
  source: HealthSource;
  canonicalSource?: HealthSource;
  absorbedContribution?: NonNullable<HealthSource['sourceContributions']>[number];
  recoveryJob?: OcrRecoveryJob;
  eventDate?: string;
  isProcessed: boolean;
  isErrorOrPending: boolean;
  isMergedAway: boolean;
  isDuplicate: boolean;
  eventGroupId?: string;
  mergedBadgeLabel?: string;
  mergedDescription?: string;
  errorHint?: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result as string;
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Không thể đọc dữ liệu tệp.'));
    reader.readAsDataURL(blob);
  });
}

function sanitizeNativeFileName(fileName: string, driveFileId: string): string {
  const cleanBase = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  return `${driveFileId.slice(-8)}_${cleanBase || 'document.pdf'}`;
}

export function RawFilesManagerModal({
  isOpen,
  workspace,
  members,
  profiles,
  selectedMemberId,
  recoveryJobs = [],
  localOwnerKey,
  isBatchBusy = false,
  onClose,
  onRunOcrForSource,
  onRunOcrForAllSources,
  onCancelOcr,
  onDeleteSource,
  onDismissMergedEntry,
  onRelocateSource,
  onReconcileOrphans,
  showToast,
}: RawFilesManagerModalProps) {
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [isMoving, setIsMoving] = useState(false);
  const [memberFilter, setMemberFilter] = useState<string>(selectedMemberId || 'all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [deletePromptEntry, setDeletePromptEntry] = useState<ManagedRawEntry | null>(null);
  const [relocatingSourceInfo, setRelocatingSourceInfo] = useState<{ member: FamilyMember; source: HealthSource } | null>(null);
  const [targetMemberIdForMove, setTargetMemberIdForMove] = useState<string>('');
  const [isReconciling, setIsReconciling] = useState(false);
  const [reconcileProgress, setReconcileProgress] = useState<OrphanRawFileReconciliationProgress | null>(null);
  const [reconcileResult, setReconcileResult] = useState<OrphanRawFileReconciliationResult | null>(null);
  const [reconcileError, setReconcileError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setMemberFilter(selectedMemberId || 'all');
      setStatusFilter('all');
    } else {
      setRelocatingSourceInfo(null);
      setIsMoving(false);
      setDeletingId(null);
      setDeletePromptEntry(null);
    }
  }, [isOpen, selectedMemberId]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const timer = window.setInterval(() => setClockNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [isOpen]);

  const recoveryByFileId = useMemo(() => {
    const map = new Map<string, OcrRecoveryJob>();
    for (const job of recoveryJobs) {
      map.set(job.driveFileId, job);
    }
    return map;
  }, [recoveryJobs]);

  const allEntries = useMemo<ManagedRawEntry[]>(() => {
    const entries: ManagedRawEntry[] = [];
    const seenFileIds = new Set<string>();

    for (const member of members) {
      const prof = profiles[member.id];
      const sources = Array.isArray(prof?.sources) ? prof.sources : [];
      const deletedSourceIds = new Set((prof?.deletedSources || []).map((item) => item.id));
      const linkedSourceIds = new Set(
        (prof?.timeline || []).flatMap((event) => [
          event.sourceFileId,
          ...(event.additionalSources || []).map((item) => item.driveFileId),
        ]),
      );

      const resolveCanonicalForDeletedSource = (deletedSource: HealthSource): HealthSource | undefined => {
        if (deletedSource.mergedIntoFileId) {
          const direct = sources.find(
            (candidate) => candidate.driveFileId === deletedSource.mergedIntoFileId && !candidate.rawDeletedAt,
          );
          if (direct) return direct;
        }
        const byContribution = sources.find(
          (candidate) =>
            !candidate.rawDeletedAt &&
            !candidate.relocatedToMemberId &&
            candidate.sourceContributions?.some(
              (item) =>
                (item.sourceDriveFileId && item.sourceDriveFileId === deletedSource.driveFileId) ||
                (deletedSource.fileHash && item.fileHash === deletedSource.fileHash) ||
                item.fileName === deletedSource.fileName,
            ),
        );
        if (byContribution) return byContribution;

        const linkedTimelineEvent = (prof?.timeline || []).find(
          (ev) =>
            ev.sourceFileId === deletedSource.driveFileId ||
            ev.additionalSources?.some((item) => item.driveFileId === deletedSource.driveFileId),
        );
        if (linkedTimelineEvent) {
          return sources.find(
            (candidate) =>
              candidate.driveFileId === linkedTimelineEvent.sourceFileId &&
              candidate.driveFileId !== deletedSource.driveFileId &&
              !candidate.rawDeletedAt,
          );
        }
        return undefined;
      };

      const representedContributionKeys = new Set<string>();
      const seenFileNamesForMember = new Set<string>();

      for (const source of sources) {
        if (source.relocatedToMemberId || seenFileIds.has(source.driveFileId)) continue;
        seenFileIds.add(source.driveFileId);
        representedContributionKeys.add(`id:${source.driveFileId}`);
        if (source.fileHash) representedContributionKeys.add(`hash:${source.fileHash}`);
        if (source.fileName) {
          const normName = source.fileName.trim().toLowerCase();
          representedContributionKeys.add(`name:${normName}`);
          if (!source.rawDeletedAt) {
            seenFileNamesForMember.add(normName);
          }
        }

        const recoveryJob = recoveryByFileId.get(source.driveFileId);
        const isDeletedRaw = Boolean(source.rawDeletedAt);
        const isDuplicate =
          source.mergedDisposition === 'duplicate' ||
          (!source.mergedDisposition && Boolean(source.mergedReason?.toLowerCase().includes('trùng')));
        const isMergedEntry = Boolean(
          isDuplicate ||
          source.mergedDisposition === 'included' ||
          source.mergedReason?.toLowerCase().includes('nằm trọn') ||
          source.mergedReason?.toLowerCase().includes('bao hàm'),
        );
        if (
          isMergedEntry &&
          isExpiredMergedRawEntry(source.digitizedAt || source.uploadedAt, clockNow)
        ) continue;
        const hasLinkedEvent = linkedSourceIds.has(source.driveFileId);
        const isProcessed = source.status === 'processed' && (hasLinkedEvent || isDeletedRaw);
        const isUnresolved = source.subjectStatus === 'unresolved';
        const isErrorOrPending =
          !isProcessed ||
          isUnresolved ||
          (Boolean(recoveryJob) && recoveryJob?.status !== 'processing');

        const canonicalSource = isDeletedRaw ? resolveCanonicalForDeletedSource(source) : undefined;
        const targetFileName = canonicalSource?.fileName || source.mergedIntoFileName;
        const mergedBadgeLabel = isDuplicate
          ? 'Trùng lặp'
          : source.mergedDisposition === 'included'
            ? 'Đã bao hàm'
            : source.mergedIntoFileId || isDeletedRaw
              ? 'Đã gộp'
              : undefined;
        const cleanupHint = isDeletedRaw ? '' : ' · bản gốc chưa dọn';
        const mergedDescription = mergedBadgeLabel
          ? targetFileName
            ? source.mergedDisposition === 'included'
              ? `↳ Nội dung nằm trọn trong: ${targetFileName}${cleanupHint}`
              : isDuplicate
                ? `↳ Trùng với: ${targetFileName}${cleanupHint}`
                : `↳ Gộp vào: ${targetFileName}${cleanupHint}`
            : source.mergedDisposition === 'included'
              ? `↳ Nội dung nằm trọn trong tài liệu khác${cleanupHint}`
              : '↳ Đã gộp vào hồ sơ'
          : undefined;
        const linkedEvent = (prof?.timeline || []).find(
          (event) =>
            event.sourceFileId === source.driveFileId ||
            event.additionalSources?.some((item) => item.driveFileId === source.driveFileId) ||
            Boolean(
              source.mergedIntoFileId &&
              (event.sourceFileId === source.mergedIntoFileId ||
                event.additionalSources?.some((item) => item.driveFileId === source.mergedIntoFileId)),
            ),
        );

        let errorHint: string | undefined;
        if (isUnresolved || recoveryJob?.status === 'needs_review') {
          errorHint = 'Chưa xác định được thành viên';
        } else if (recoveryJob?.status === 'interrupted') {
          errorHint = 'OCR bị gián đoạn — cần chạy lại';
        } else if (source.status === 'processed' && !hasLinkedEvent && !isDeletedRaw) {
          errorHint = 'Đã đọc OCR nhưng chưa gắn vào dòng thời gian';
        } else if (source.needsSync && (source.processedPages ?? 0) === 0) {
          errorHint = 'Cần đồng bộ OCR (chưa xử lý trang nào)';
        } else if (source.status !== 'processed') {
          errorHint = 'Chưa hoàn tất số hóa OCR';
        }

        entries.push({
          key: source.driveFileId,
          member,
          source,
          canonicalSource,
          recoveryJob,
          eventDate: resolveRawDocumentEventDate(prof, source.driveFileId),
          isProcessed,
          isErrorOrPending,
          isMergedAway: isDeletedRaw,
          isDuplicate,
          eventGroupId: linkedEvent ? `${member.id}:${linkedEvent.id}` : undefined,
          mergedBadgeLabel,
          mergedDescription,
          errorHint,
        });
      }

      // Surface preflight-absorbed files recorded only inside canonical sourceContributions
      for (const canonical of sources) {
        if (canonical.relocatedToMemberId || canonical.rawDeletedAt || !canonical.sourceContributions?.length) {
          continue;
        }
        for (let idx = 0; idx < canonical.sourceContributions.length; idx++) {
          const contribution = canonical.sourceContributions[idx];
          if (contribution.sourceDriveFileId && deletedSourceIds.has(contribution.sourceDriveFileId)) {
            continue;
          }
          const normContribName = contribution.fileName.trim().toLowerCase();
          const isDuplicate =
            contribution.disposition === 'duplicate' ||
            (!contribution.disposition && Boolean(contribution.reason?.toLowerCase().includes('trùng')));
          const contributionOcrCompletedAt =
            contribution.ocrCompletedAt ||
            canonical.digitizedAt ||
            contribution.uploadedAt;
          if (isExpiredMergedRawEntry(contributionOcrCompletedAt, clockNow)) {
            continue;
          }
          const representedSourceId = Boolean(
            contribution.sourceDriveFileId &&
            representedContributionKeys.has(`id:${contribution.sourceDriveFileId}`),
          );
          const representedEquivalent = !isDuplicate && (
            seenFileNamesForMember.has(normContribName) ||
            (contribution.fileHash && representedContributionKeys.has(`hash:${contribution.fileHash}`)) ||
            representedContributionKeys.has(`name:${normContribName}`)
          );
          if (representedSourceId || representedEquivalent) {
            continue;
          }
          seenFileNamesForMember.add(normContribName);
          representedContributionKeys.add(`name:${normContribName}`);
          if (contribution.sourceDriveFileId) {
            representedContributionKeys.add(`id:${contribution.sourceDriveFileId}`);
          }
          if (contribution.fileHash) representedContributionKeys.add(`hash:${contribution.fileHash}`);

          const syntheticId = `absorbed:${canonical.driveFileId}:${idx}:${contribution.fileName}`;
          const mergedBadgeLabel = isDuplicate
            ? 'Trùng lặp'
            : contribution.disposition === 'included'
              ? 'Đã bao hàm'
              : 'Đã gộp';
          const mergedDescription = isDuplicate
            ? `↳ Trùng với: ${canonical.fileName}`
            : contribution.disposition === 'included'
              ? `↳ Nội dung nằm trọn trong: ${canonical.fileName}`
              : `↳ Gộp vào: ${canonical.fileName}`;
          const canonicalEvent = prof?.timeline.find(
            (event) =>
              event.id === contribution.mergedIntoEventId ||
              event.sourceFileId === canonical.driveFileId ||
              event.additionalSources?.some((item) => item.driveFileId === canonical.driveFileId),
          );

          entries.push({
            key: syntheticId,
            member,
            source: {
              driveFileId: syntheticId,
              fileName: contribution.fileName,
              mimeType: 'application/pdf',
              uploadedAt: contribution.uploadedAt,
              status: 'processed',
              fileSize: contribution.fileSize,
              totalPages: contribution.totalPages,
              processedPages: contribution.totalPages,
              mergedIntoFileId: canonical.driveFileId,
              mergedIntoFileName: canonical.fileName,
              mergedDisposition: contribution.disposition,
              mergedReason: contribution.reason,
            },
            canonicalSource: canonical,
            absorbedContribution: contribution,
            eventDate: resolveRawDocumentEventDate(
              prof,
              contribution.sourceDriveFileId || '',
              contribution.mergedIntoEventId,
            ),
            isProcessed: true,
            isErrorOrPending: false,
            isMergedAway: true,
            isDuplicate,
            eventGroupId:
              contribution.mergedIntoEventId || canonicalEvent
                ? `${member.id}:${contribution.mergedIntoEventId || canonicalEvent?.id}`
                : undefined,
            mergedBadgeLabel,
            mergedDescription,
          });
        }
      }
    }

    // Surface any orphan recovery jobs not yet represented in profile.sources
    for (const job of recoveryJobs) {
      if (seenFileIds.has(job.driveFileId)) continue;
      const member = members.find((m) => m.id === selectedMemberId) || members[0];
      if (!member) continue;
      seenFileIds.add(job.driveFileId);
      entries.push({
        key: job.driveFileId,
        member,
        source: {
          driveFileId: job.driveFileId,
          fileName: job.fileName || 'Tài liệu đang xử lý',
          mimeType: 'application/pdf',
          uploadedAt: new Date(job.updatedAt || Date.now()).toISOString(),
          status: 'pending',
          subjectStatus: job.status === 'needs_review' ? 'unresolved' : undefined,
          totalPages: job.totalPages,
          processedPages: job.processedPages,
        },
        recoveryJob: job,
        eventDate: undefined,
        isProcessed: false,
        isErrorOrPending: true,
        isMergedAway: false,
        isDuplicate: false,
        errorHint:
          job.status === 'needs_review'
            ? 'Chưa rõ chủ thể — cần chọn thành viên'
            : 'OCR bị gián đoạn — chờ chạy lại',
      });
    }

    return sortRawDocumentsByEventDate(entries.map((entry) => ({
      ...entry,
      fileName: entry.source.fileName,
      groupKey: entry.eventGroupId || '',
    })));
  }, [clockNow, members, profiles, recoveryByFileId, recoveryJobs, selectedMemberId]);

  const memberCounts = useMemo(() => {
    const map = new Map<string, { total: number; errorPending: number }>();
    for (const entry of allEntries) {
      const prev = map.get(entry.member.id) || { total: 0, errorPending: 0 };
      map.set(entry.member.id, {
        total: prev.total + 1,
        errorPending: prev.errorPending + (entry.isErrorOrPending ? 1 : 0),
      });
    }
    return map;
  }, [allEntries]);

  const memberScopedEntries = useMemo(() => {
    if (memberFilter === 'all') return allEntries;
    return allEntries.filter((entry) => entry.member.id === memberFilter);
  }, [allEntries, memberFilter]);

  const activeScopedMember = useMemo(
    () =>
      memberFilter !== 'all'
        ? members.find((member) => member.id === memberFilter)
        : members.length === 1
          ? members[0]
          : undefined,
    [memberFilter, members],
  );

  const ocrTargetEntries = useMemo(
    () => memberScopedEntries.filter((entry) => !entry.isMergedAway),
    [memberScopedEntries],
  );

  const errorPendingCount = memberScopedEntries.filter((entry) => entry.isErrorOrPending).length;
  const processedCount = memberScopedEntries.length - errorPendingCount;

  const visibleEntries = useMemo(() => {
    if (statusFilter === 'error_pending') {
      return memberScopedEntries.filter((entry) => entry.isErrorOrPending);
    }
    if (statusFilter === 'processed') {
      return memberScopedEntries.filter((entry) => !entry.isErrorOrPending);
    }
    return memberScopedEntries;
  }, [memberScopedEntries, statusFilter]);
  const visibleGroupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of visibleEntries) {
      if (entry.eventGroupId) {
        counts.set(entry.eventGroupId, (counts.get(entry.eventGroupId) || 0) + 1);
      }
    }
    return counts;
  }, [visibleEntries]);

  useBackHandler(
    isOpen && Boolean(workspace),
    () => {
      if (viewingId || deletingId || isMoving) return true;
      if (relocatingSourceInfo) {
        setRelocatingSourceInfo(null);
        return true;
      }
      onClose();
      return true;
    },
    BackPriority.MODAL,
  );

  if (!isOpen || !workspace) return null;

  async function handleViewSource(source: HealthSource) {
    if (source.rawDeletedAt) {
      showToast('Tệp gốc trùng/đã gộp đã được dọn vào Thùng rác.', 'info');
      return;
    }

    setViewingId(source.driveFileId);
    try {
      const downloaded = source.driveFileId.startsWith('local_file_')
        ? await fileFromLocalSource(source.driveFileId, localOwnerKey)
        : await downloadDriveFile(source.driveFileId);
      const mimeType =
        source.mimeType ||
        downloaded.type ||
        (source.fileName.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream');
      const blob = new Blob([downloaded], { type: mimeType });

      if (Capacitor.isNativePlatform()) {
        const base64Data = await blobToBase64(blob);
        const safeName = sanitizeNativeFileName(source.fileName, source.driveFileId);
        const writeRes = await Filesystem.writeFile({
          path: safeName,
          data: base64Data,
          directory: Directory.Cache,
        });
        try {
          await FileOpener.open({
            filePath: writeRes.uri,
            contentType: mimeType,
          });
        } catch {
          const formattedUri =
            writeRes.uri.startsWith('file://') || writeRes.uri.startsWith('content://')
              ? writeRes.uri
              : `file://${writeRes.uri.startsWith('/') ? '' : '/'}${writeRes.uri}`;
          await Share.share({
            title: source.fileName,
            url: formattedUri,
            dialogTitle: 'Mở tài liệu',
          });
        }
        return;
      }

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      showToast(
        error instanceof Error ? `Không thể mở tệp: ${error.message}` : 'Không thể mở tài liệu.',
        'error',
      );
    } finally {
      setViewingId(null);
    }
  }

  const deletePromptLinkedEvents = deletePromptEntry
    ? (profiles[deletePromptEntry.member.id]?.timeline || []).filter(
        (event) =>
          event.sourceFileId === deletePromptEntry.source.driveFileId ||
          event.additionalSources?.some(
            (source) => source.driveFileId === deletePromptEntry.source.driveFileId,
          ),
      )
    : [];

  async function confirmSourceDeletion(deleteLinkedEvents: boolean) {
    if (!deletePromptEntry || !onDeleteSource) return;
    const entry = deletePromptEntry;
    setDeletingId(entry.source.driveFileId);
    try {
      await onDeleteSource(entry.member.id, entry.source, deleteLinkedEvents);
      setDeletePromptEntry(null);
    } finally {
      setDeletingId(null);
    }
  }

  async function confirmMergedEntryDismissal() {
    if (!deletePromptEntry?.isMergedAway || !onDismissMergedEntry) return;
    const entry = deletePromptEntry;
    setDeletingId(entry.source.driveFileId);
    try {
      await onDismissMergedEntry(
        entry.member.id,
        entry.source,
        entry.canonicalSource,
        entry.absorbedContribution,
      );
      setDeletePromptEntry(null);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể xóa mục đã gộp khỏi danh sách.', 'error');
    } finally {
      setDeletingId(null);
    }
  }

  async function handleReconcileOrphans() {
    if (!onReconcileOrphans || isReconciling || isBatchBusy || processingId !== null) return;
    setIsReconciling(true);
    setReconcileProgress(null);
    setReconcileResult(null);
    setReconcileError('');
    try {
      const result = await onReconcileOrphans(activeScopedMember, setReconcileProgress);
      if (!result) {
        setReconcileError('Không thể hoàn tất đối chiếu. Hãy xem thông báo để biết thêm chi tiết.');
        return;
      }
      setReconcileResult(result);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Không thể khôi phục tệp từ Drive.';
      setReconcileError(message);
      showToast(message, 'error');
    } finally {
      setIsReconciling(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-2.5 sm:p-4 overflow-y-auto animate-in fade-in duration-150"
      role="presentation"
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="raw-manager-title"
        className="my-auto max-h-[92dvh] w-full max-w-2xl overflow-hidden rounded-3xl bg-white shadow-2xl flex flex-col border border-slate-100"
      >
        {/* Compact Header */}
        <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-teal-500/20 border border-teal-500/30 flex items-center justify-center text-teal-400 shrink-0">
              <FolderOpen className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 id="raw-manager-title" className="text-sm font-bold text-white leading-tight">
                Tài liệu gốc
              </h3>
              <p className="text-[11px] text-slate-300 tabular-nums">
                {memberScopedEntries.length} tệp · {processedCount} xong
                {errorPendingCount > 0 ? ` · ${errorPendingCount} lỗi/chờ` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {onRunOcrForAllSources && (
              <button
                type="button"
                onClick={() => {
                  if (ocrTargetEntries.length === 0 || isBatchBusy || processingId !== null || isReconciling) return;
                  const targetItems = ocrTargetEntries.map((entry) => ({
                    member: entry.member,
                    source: entry.source,
                  }));
                  onClose();
                  void onRunOcrForAllSources(targetItems, activeScopedMember);
                }}
                disabled={isBatchBusy || processingId !== null || isReconciling || ocrTargetEntries.length === 0}
                className="h-9 w-9 flex items-center justify-center rounded-xl bg-emerald-500/15 border border-emerald-500/30 hover:bg-emerald-500/25 text-emerald-300 hover:text-emerald-200 transition-colors disabled:opacity-40 disabled:pointer-events-none active:scale-95"
                title={
                  activeScopedMember
                    ? `OCR toàn bộ ${ocrTargetEntries.length} tài liệu của ${activeScopedMember.name}`
                    : `OCR toàn bộ ${ocrTargetEntries.length} tài liệu`
                }
                aria-label={
                  activeScopedMember
                    ? `OCR toàn bộ tài liệu của ${activeScopedMember.name}`
                    : 'OCR toàn bộ tài liệu'
                }
              >
                <ScanText className="w-4 h-4" />
              </button>
            )}
            {onReconcileOrphans && (
              <button
                type="button"
                onClick={() => void handleReconcileOrphans()}
                disabled={isBatchBusy || processingId !== null || isReconciling}
                className="h-9 w-9 flex items-center justify-center rounded-xl bg-teal-500/15 border border-teal-500/30 hover:bg-teal-500/25 text-teal-300 hover:text-teal-200 transition-colors disabled:opacity-40 disabled:pointer-events-none active:scale-95"
                title={
                  isReconciling
                    ? 'Đang quét và khôi phục tệp Drive'
                    : activeScopedMember
                      ? `Quét & khôi phục tệp Drive của ${activeScopedMember.name}`
                      : 'Quét & khôi phục toàn bộ tệp Drive'
                }
                aria-label={
                  isReconciling
                    ? 'Đang quét và khôi phục tệp Drive'
                    : activeScopedMember
                      ? `Quét & khôi phục tệp Drive của ${activeScopedMember.name}`
                      : 'Quét & khôi phục toàn bộ tệp Drive'
                }
                aria-busy={isReconciling}
              >
                {isReconciling
                  ? <LoaderCircle className="w-4 h-4 animate-spin" />
                  : <ShieldCheck className="w-4 h-4" />}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="h-9 w-9 flex items-center justify-center rounded-xl hover:bg-slate-800 text-slate-400 hover:text-white transition-colors"
              aria-label="Đóng"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {(isReconciling || reconcileResult || reconcileError) && (
          <div
            className={`mx-3 mt-2.5 rounded-xl border px-3 py-2.5 text-xs ${
              reconcileError || (reconcileResult && reconcileResult.errors.length > 0)
                ? 'border-amber-300 bg-amber-50 text-amber-950'
                : isReconciling
                  ? 'border-teal-200 bg-teal-50 text-teal-950'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-950'
            }`}
            role="status"
            aria-live="polite"
          >
            {isReconciling ? (
              <div className="flex items-center gap-2">
                <LoaderCircle className="w-4 h-4 shrink-0 animate-spin" />
                <span>
                  {reconcileProgress
                    ? `Đang kiểm tra Drive của ${reconcileProgress.memberName} (${reconcileProgress.currentMember}/${reconcileProgress.totalMembers})...`
                    : 'Đang chuẩn bị quét thư mục Drive...'}
                </span>
              </div>
            ) : reconcileError ? (
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{reconcileError}</span>
              </div>
            ) : reconcileResult ? (
              <div className="space-y-1.5">
                <div className="flex items-start gap-2 font-semibold">
                  {reconcileResult.errors.length > 0
                    ? <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                    : <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />}
                  <span>
                    Đối chiếu hoàn tất: khôi phục {reconcileResult.recoveredCount} tệp, dọn {reconcileResult.deduplicatedCount} bản trùng.
                    {reconcileResult.recoveredCount === 0 && reconcileResult.deduplicatedCount === 0
                      ? ' Không có thay đổi cần thực hiện.'
                      : ''}
                  </span>
                </div>
                {reconcileResult.details.length > 0 && (
                  <ul className="list-disc pl-8">
                    {reconcileResult.details.slice(0, 5).map((detail) => (
                      <li key={detail.fileId}>{detail.fileName} — {detail.memberName}</li>
                    ))}
                    {reconcileResult.details.length > 5 && (
                      <li>Còn {reconcileResult.details.length - 5} tệp khác.</li>
                    )}
                  </ul>
                )}
                {reconcileResult.errors.length > 0 && (
                  <ul className="list-disc pl-8">
                    {reconcileResult.errors.slice(0, 3).map((error, index) => (
                      <li key={`${index}-${error}`}>{error}</li>
                    ))}
                    {reconcileResult.errors.length > 3 && (
                      <li>Còn {reconcileResult.errors.length - 3} lỗi khác.</li>
                    )}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        )}

        {/* Member & Status Filter Bar */}
        <div className="px-3 py-2.5 bg-slate-50 border-b border-slate-200/80 space-y-2 shrink-0">
          {members.length > 1 && (
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
              {members.map((member) => {
                const counts = memberCounts.get(member.id) || { total: 0, errorPending: 0 };
                const active = memberFilter === member.id;
                return (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() => setMemberFilter(member.id)}
                    className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-emerald-600 text-white shadow-2xs'
                        : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {member.name} ({counts.total})
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setMemberFilter('all')}
                className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap transition-colors ${
                  memberFilter === 'all'
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                Tất cả ({allEntries.length})
              </button>
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                statusFilter === 'all'
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
              }`}
            >
              Tất cả ({memberScopedEntries.length})
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('error_pending')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors flex items-center gap-1 ${
                statusFilter === 'error_pending'
                  ? 'bg-amber-600 text-white'
                  : errorPendingCount > 0
                    ? 'bg-amber-50 border border-amber-300 text-amber-900 hover:bg-amber-100'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
              }`}
            >
              {errorPendingCount > 0 && <AlertTriangle className="w-3 h-3" />}
              <span>Lỗi / Chờ ({errorPendingCount})</span>
            </button>
            <button
              type="button"
              onClick={() => setStatusFilter('processed')}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                statusFilter === 'processed'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
              }`}
            >
              Đã xong ({processedCount})
            </button>
          </div>
        </div>

        {/* Dense Multi-Row File List */}
        <div className="p-2.5 sm:p-3 overflow-y-auto overscroll-y-contain flex-1 min-h-0 text-slate-800 divide-y divide-slate-100">
          {visibleEntries.length === 0 ? (
            <div className="text-center py-10 space-y-1.5">
              <FileText className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="font-bold text-slate-700 text-sm">
                {statusFilter === 'error_pending'
                  ? 'Không có tài liệu lỗi hoặc chờ xử lý'
                  : 'Chưa có tài liệu nào'}
              </p>
            </div>
          ) : (
            visibleEntries.map((entry, index) => {
              const {
                key,
                member,
                source,
                canonicalSource,
                absorbedContribution,
                isProcessed,
                isErrorOrPending,
                isMergedAway,
                isDuplicate,
                eventGroupId,
                mergedBadgeLabel,
                mergedDescription,
                errorHint,
              } = entry;
              const viewTarget = isMergedAway ? canonicalSource : source;
              const isProcessing = processingId === source.driveFileId;
              const isDeleting = deletingId === source.driveFileId;
              const isViewing = viewTarget ? viewingId === viewTarget.driveFileId : false;
              const indexedPageCount = source.contentIndexPages?.length || 0;
              const hasExplicitPages = typeof source.totalPages === 'number' && source.totalPages > 0;
              const totalPages = hasExplicitPages
                ? source.totalPages!
                : indexedPageCount > 0
                  ? indexedPageCount
                  : absorbedContribution
                    ? 0
                    : 1;
              const processedPages = isProcessed
                ? Math.max(source.processedPages || 0, indexedPageCount, totalPages)
                : Math.max(source.processedPages || 0, indexedPageCount);
              const absorbedNames = !isMergedAway && source.sourceContributions?.length
                ? Array.from(new Set(source.sourceContributions.map((item) => item.fileName)))
                : [];
              const eventGroupCount = eventGroupId ? visibleGroupCounts.get(eventGroupId) || 0 : 0;
              const previousEntry = visibleEntries[index - 1];
              const nextEntry = visibleEntries[index + 1];
              const isInVisibleEventGroup = Boolean(eventGroupId) && eventGroupCount > 1;
              const isDimmed = isDuplicate || isMergedAway;
              const hasPreviousGroupEntry = isInVisibleEventGroup && previousEntry?.eventGroupId === eventGroupId;
              const hasNextGroupEntry = isInVisibleEventGroup && nextEntry?.eventGroupId === eventGroupId;

              return (
                <div key={key} className={`relative ${isInVisibleEventGroup ? 'pl-4' : ''}`}>
                  {isInVisibleEventGroup && (
                    <>
                      <span
                        aria-hidden="true"
                        className="absolute left-1.5 w-px bg-indigo-300"
                        style={{
                          top: hasPreviousGroupEntry ? '-0.5rem' : '50%',
                          bottom: hasNextGroupEntry ? '-0.5rem' : '50%',
                        }}
                      />
                      <span
                        aria-hidden="true"
                        className="absolute left-1.5 top-1/2 h-px w-2 bg-indigo-300"
                      />
                    </>
                  )}
                  <div
                    className={`py-2 px-2.5 rounded-xl transition-all ${
                    isDimmed
                      ? 'opacity-60 bg-slate-50/70 border border-slate-200/60 hover:opacity-90'
                      : isErrorOrPending
                        ? 'bg-amber-50/50 border border-amber-200/50 my-1'
                        : 'hover:bg-slate-50/80 border border-transparent'
                  }`}
                  >
                  {/* Line 1: Icon + Filename + Compact Badge */}
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <span
                        className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
                          isDimmed
                            ? 'bg-slate-200/70 text-slate-500'
                            : isErrorOrPending
                              ? 'bg-amber-100 text-amber-700'
                              : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {isErrorOrPending ? (
                          <Clock className="w-3.5 h-3.5" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <span
                        className={`text-xs truncate ${
                          isDimmed ? 'font-medium text-slate-600' : 'font-bold text-slate-900'
                        }`}
                        title={source.fileName}
                      >
                        {source.fileName}
                      </span>
                    </div>

                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap shrink-0 tabular-nums ${
                        mergedBadgeLabel
                          ? isDuplicate
                            ? 'bg-slate-200/90 text-slate-700'
                            : 'bg-blue-100 text-blue-800'
                          : isErrorOrPending
                            ? 'bg-amber-100 text-amber-900'
                            : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {mergedBadgeLabel
                        ? mergedBadgeLabel
                        : isErrorOrPending
                          ? source.subjectStatus === 'unresolved'
                            ? 'Chưa rõ chủ thể'
                            : source.needsSync && processedPages === 0
                              ? 'Cần đồng bộ'
                            : 'Chờ xử lý'
                          : 'Đã xử lý'}
                    </span>
                  </div>

                  {/* Optional concise single-line hint / merge provenance */}
                  {mergedDescription && !isInVisibleEventGroup && (
                    <p
                      className="mt-0.5 pl-8 text-[11px] font-medium text-slate-500 truncate"
                      title={source.mergedReason || mergedDescription}
                    >
                      {mergedDescription}
                    </p>
                  )}
                  {!isMergedAway && absorbedNames.length > 0 && !isInVisibleEventGroup && (
                    <p
                      className="mt-0.5 pl-8 text-[11px] font-medium text-emerald-700 truncate"
                      title={`Đã gộp kèm: ${absorbedNames.join(', ')}`}
                    >
                      + Kèm: {absorbedNames[0]}{absorbedNames.length > 1 ? ` (+${absorbedNames.length - 1})` : ''}
                    </p>
                  )}
                  {errorHint && !isMergedAway && (
                    <p className="mt-0.5 pl-8 text-[11px] font-medium text-amber-800 truncate">
                      {errorHint}
                    </p>
                  )}

                  {/* Line 2: Compact inline metadata + action buttons */}
                  <div className="mt-1.5 pl-8 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500 truncate tabular-nums">
                      {[
                        memberFilter === 'all' ? member.name : null,
                        entry.eventDate
                          ? formatDateVN(entry.eventDate)
                          : 'Chưa rõ ngày',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isViewing || !viewTarget}
                        onClick={() => viewTarget && void handleViewSource(viewTarget)}
                        className={`h-8 w-8 rounded-lg border inline-flex items-center justify-center shrink-0 transition-colors disabled:opacity-45 ${
                          isMergedAway
                            ? 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                            : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                        }`}
                        title={isMergedAway && viewTarget ? `Xem tệp chính: ${viewTarget.fileName}` : `Xem tệp: ${source.fileName}`}
                        aria-label={isMergedAway && viewTarget ? 'Xem tệp chính' : 'Xem tệp'}
                      >
                        {isViewing ? (
                          <LoaderCircle className="w-4 h-4 animate-spin" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>

                      {/* Move / Reassign Button */}
                      {onRelocateSource && members.length > 1 && !isMergedAway && (
                        <button
                          type="button"
                          disabled={isProcessing || isBatchBusy || isDeleting || isMoving}
                          onClick={() => {
                            setRelocatingSourceInfo({ member, source });
                            const other = members.find((m) => m.id !== member.id);
                            setTargetMemberIdForMove(other?.id || members[0]?.id || '');
                          }}
                          className="h-8 w-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 inline-flex items-center justify-center shrink-0 transition-colors disabled:opacity-45"
                          title="Chuyển tệp sang thành viên khác"
                          aria-label="Chuyển tệp sang thành viên khác"
                        >
                          <ArrowRightLeft className="w-3.5 h-3.5 text-emerald-600" />
                        </button>
                      )}

                      {/* Delete Button */}
                      {onDeleteSource && !isMergedAway && (
                        <button
                          type="button"
                          disabled={isProcessing || isBatchBusy || isDeleting || isMoving}
                          onClick={() => setDeletePromptEntry(entry)}
                          className="h-8 w-8 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 inline-flex items-center justify-center shrink-0 transition-colors disabled:opacity-45"
                          title={isDeleting ? 'Đang xóa tệp...' : 'Xóa tệp gốc này'}
                          aria-label={isDeleting ? 'Đang xóa tệp' : 'Xóa tệp gốc'}
                        >
                          {isDeleting ? (
                            <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}

                      {onDismissMergedEntry && isMergedAway && (
                        <button
                          type="button"
                          disabled={isProcessing || isBatchBusy || isDeleting || isMoving}
                          onClick={() => setDeletePromptEntry(entry)}
                          className="h-8 w-8 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 inline-flex items-center justify-center shrink-0 transition-colors disabled:opacity-45"
                          title="Xóa mục đã gộp khỏi danh sách"
                          aria-label="Xóa mục đã gộp khỏi danh sách"
                        >
                          {isDeleting ? (
                            <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}

                      {!isMergedAway && (
                        isProcessing && onCancelOcr ? (
                          <button
                            type="button"
                            onClick={() => onCancelOcr()}
                            className="h-8 w-8 rounded-lg bg-rose-600 hover:bg-rose-700 text-white inline-flex items-center justify-center shrink-0 transition-colors active:scale-95"
                            title="Dừng OCR"
                            aria-label="Dừng OCR"
                          >
                            <StopCircle className="w-4 h-4" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isProcessing || isBatchBusy || isDeleting || isMoving}
                            onClick={async () => {
                              setProcessingId(source.driveFileId);
                              try {
                                const outcome = await onRunOcrForSource(member, source);
                                if (outcome === 'completed' || outcome === undefined) {
                                  showToast(`Đã chạy lại OCR cho ${source.fileName}`, 'success');
                                }
                              } catch (error) {
                                if (!isOcrCancelledError(error)) {
                                  showToast(error instanceof Error ? error.message : 'Lỗi chạy lại OCR.', 'error');
                                }
                              } finally {
                                setProcessingId(null);
                              }
                            }}
                            className="h-8 w-8 rounded-lg bg-slate-900 hover:bg-slate-800 text-white inline-flex items-center justify-center shrink-0 transition-colors disabled:opacity-45 active:scale-95"
                            title={isProcessing ? 'Đang chạy lại OCR...' : 'Chạy lại OCR'}
                            aria-label={isProcessing ? 'Đang chạy lại OCR' : 'Chạy lại OCR'}
                          >
                            {isProcessing ? (
                              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <PlayCircle className="w-4 h-4 text-emerald-400" />
                            )}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Compact Footer */}
        <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-100 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] px-4 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold"
          >
            Đóng
          </button>
        </div>
      </section>

      {deletePromptEntry && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-3"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deletingId) setDeletePromptEntry(null);
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-source-title"
            className="w-full max-w-sm rounded-2xl bg-white p-4 shadow-2xl space-y-3"
          >
            <div>
              <h4 id="delete-source-title" className="text-sm font-extrabold text-slate-900">
                {deletePromptEntry.isMergedAway ? 'Xóa mục khỏi danh sách?' : 'Xóa tài liệu?'}
              </h4>
              <p className="mt-1 text-xs text-slate-600 break-words">
                {deletePromptEntry.source.fileName}
                {!deletePromptEntry.isMergedAway && deletePromptLinkedEvents.length > 0
                  ? ` · ${deletePromptLinkedEvents.length} sự kiện liên kết`
                  : ''}
              </p>
              {deletePromptEntry.isMergedAway && (
                <p className="mt-1 text-xs text-slate-600">
                  Tài liệu đã được gộp hoặc dọn. Thao tác này chỉ xóa mục khỏi danh sách, không xóa sự kiện y tế.
                </p>
              )}
            </div>
            <div className="grid gap-2">
              {deletePromptEntry.isMergedAway ? (
                <button
                  type="button"
                  disabled={Boolean(deletingId)}
                  onClick={() => void confirmMergedEntryDismissal()}
                  className="rounded-xl bg-rose-600 px-3 py-2.5 text-xs font-extrabold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {deletingId ? 'Đang xóa...' : 'Xóa khỏi danh sách'}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={Boolean(deletingId)}
                    onClick={() => void confirmSourceDeletion(false)}
                    className="rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {deletingId ? 'Đang xóa...' : 'Chỉ tài liệu'}
                  </button>
                  {deletePromptLinkedEvents.length > 0 && (
                    <button
                      type="button"
                      disabled={Boolean(deletingId)}
                      onClick={() => void confirmSourceDeletion(true)}
                      className="rounded-xl bg-rose-600 px-3 py-2.5 text-xs font-extrabold text-white hover:bg-rose-700 disabled:opacity-50"
                    >
                      {deletingId
                        ? 'Đang xóa...'
                        : `Tài liệu + ${deletePromptLinkedEvents.length} sự kiện`}
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                disabled={Boolean(deletingId)}
                onClick={() => setDeletePromptEntry(null)}
                className="rounded-xl px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 disabled:opacity-50"
              >
                Hủy
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Relocate File Modal */}
      {relocatingSourceInfo && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-slate-950/60 backdrop-blur-2xs p-3">
          <div className="bg-white rounded-2xl p-4 sm:p-5 max-w-md w-full shadow-2xl border border-slate-100 space-y-4 animate-in fade-in duration-150">
            <h4 className="text-base font-bold text-slate-900">
              Chuyển tệp sang thành viên khác
            </h4>
            <p className="text-xs text-slate-600">
              Chuyển tệp <b>{relocatingSourceInfo.source.fileName}</b> từ hồ sơ của <b>{relocatingSourceInfo.member.name}</b> sang:
            </p>
            <CustomSelect
              value={targetMemberIdForMove}
              disabled={isMoving}
              onChange={(val) => setTargetMemberIdForMove(String(val))}
              size="lg"
              placeholder="Chọn thành viên nhận tệp..."
              buttonClassName="bg-slate-50/70 border-slate-200 rounded-xl"
              options={members
                .filter((m) => m.id !== relocatingSourceInfo.member.id)
                .map((m): SelectOption<string> => {
                  const counts = memberCounts.get(m.id) || { total: 0, errorPending: 0 };
                  return {
                    value: m.id,
                    label: m.name,
                    subLabel: [`${counts.total} tài liệu`, m.email].filter(Boolean).join(' · '),
                    icon: (
                      <span className="w-6 h-6 rounded-full bg-emerald-100 text-emerald-800 flex items-center justify-center font-bold text-[11px] shrink-0">
                        {m.name.charAt(0)}
                      </span>
                    ),
                  };
                })}
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isMoving}
                onClick={() => setRelocatingSourceInfo(null)}
                className="px-3 py-2 rounded-xl bg-slate-200 text-slate-800 text-xs font-bold hover:bg-slate-300 disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={isMoving || !targetMemberIdForMove}
                onClick={async () => {
                  if (!targetMemberIdForMove || isMoving) return;
                  setIsMoving(true);
                  try {
                    await onRelocateSource?.(
                      relocatingSourceInfo.source,
                      relocatingSourceInfo.member.id,
                      targetMemberIdForMove,
                    );
                    setRelocatingSourceInfo(null);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : 'Không thể chuyển tệp.', 'error');
                  } finally {
                    setIsMoving(false);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 shadow-xs inline-flex items-center gap-1.5 disabled:opacity-55"
              >
                {isMoving && <LoaderCircle className="w-3.5 h-3.5 animate-spin" />}
                <span>{isMoving ? 'Đang chuyển...' : 'Xác nhận chuyển'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
