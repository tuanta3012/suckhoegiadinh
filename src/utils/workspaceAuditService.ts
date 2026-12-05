import type { DriveFile, HealthDriveWorkspace, TrashDriveFileOutcome } from './healthDriveService';
import type { FamilyMember, HealthProfile } from '../types';
import {
  compareHealthSourceRetention,
  mergeHealthSourceContributions,
  parseHealthProfile,
  summarizeTimeline,
  upsertDeletionTombstones,
} from './healthProfile';
import { areSourceEventsSafelyContained, consolidateTimelineEvents } from './deduplicationService';
import {
  compareDocumentContainment,
  createDocumentContentIndex,
  hasCompleteDocumentPageCoverage,
  isDocumentSafelyContained,
} from './documentContainment';

function applyTimelineConsolidationWithTombstones(
  profile: HealthProfile,
  now = new Date().toISOString(),
): {
  profile: HealthProfile;
  mergedCount: number;
  absorbedEventIds: string[];
  mergedEventIdMap: Record<string, string>;
} {
  const { timeline: nextTimeline, mergedCount, absorbedEventIds, mergedEventIdMap } =
    consolidateTimelineEvents(profile.timeline);
  if (mergedCount === 0 && absorbedEventIds.length === 0) {
    return { profile, mergedCount: 0, absorbedEventIds: [], mergedEventIdMap: {} };
  }

  const tombstones = absorbedEventIds.map((id) => ({ id, deletedAt: now }));
  const updatedSources = profile.sources.map((source) => {
    if (!source.sourceContributions?.length) return source;
    let changed = false;
    const nextContributions = source.sourceContributions.map((contribution) => {
      const remappedId = contribution.mergedIntoEventId
        ? mergedEventIdMap[contribution.mergedIntoEventId]
        : undefined;
      if (remappedId && remappedId !== contribution.mergedIntoEventId) {
        changed = true;
        return { ...contribution, mergedIntoEventId: remappedId };
      }
      return contribution;
    });
    return changed ? { ...source, sourceContributions: nextContributions } : source;
  });

  return {
    mergedCount,
    absorbedEventIds,
    mergedEventIdMap,
    profile: {
      ...profile,
      timeline: nextTimeline,
      sources: updatedSources,
      deletedEvents: upsertDeletionTombstones(profile.deletedEvents, tombstones),
      summary: summarizeTimeline(nextTimeline, profile.summary.narrative),
      timelineUpdatedAt: now,
      aiDeepAnalysis: undefined,
      aiAnalysis: undefined,
      aiAnalysisInvalidatedAt: now,
      updatedAt: now,
    },
  };
}

function areSourceDocumentsSafelyContained(
  timeline: HealthProfile['timeline'],
  candidateSource: HealthProfile['sources'][number],
  containerSource: HealthProfile['sources'][number],
): boolean {
  const candidateHashes = [candidateSource.fileHash, candidateSource.originalFileHash]
    .map((hash) => hash?.trim().toLowerCase())
    .filter((hash): hash is string => Boolean(hash && /^[a-f0-9]{64}$/.test(hash)));
  const containerHashes = [containerSource.fileHash, containerSource.originalFileHash]
    .map((hash) => hash?.trim().toLowerCase())
    .filter((hash): hash is string => Boolean(hash && /^[a-f0-9]{64}$/.test(hash)));
  if (candidateHashes.some((hash) => containerHashes.includes(hash))) return true;

  const candidateIndex = createDocumentContentIndex(candidateSource.contentIndexPages);
  candidateIndex.complete = Boolean(
    candidateSource.contentIndexComplete &&
    hasCompleteDocumentPageCoverage(candidateIndex, candidateSource.totalPages, candidateSource.processedPages),
  );
  const containerIndex = createDocumentContentIndex(containerSource.contentIndexPages);
  containerIndex.complete = Boolean(
    containerSource.contentIndexComplete &&
    hasCompleteDocumentPageCoverage(containerIndex, containerSource.totalPages, containerSource.processedPages),
  );
  if (!candidateIndex.complete || !containerIndex.complete) return false;

  const comparison = compareDocumentContainment(candidateIndex, containerIndex);
  if (
    comparison.relation === 'right_contains_left' &&
    isDocumentSafelyContained(candidateIndex, containerIndex)
  ) {
    return areSourceEventsSafelyContained(
      timeline,
      candidateSource.driveFileId,
      containerSource.driveFileId,
    );
  }
  if (
    comparison.relation === 'equivalent' &&
    isDocumentSafelyContained(candidateIndex, containerIndex) &&
    isDocumentSafelyContained(containerIndex, candidateIndex)
  ) {
    return areSourceEventsSafelyContained(
      timeline,
      candidateSource.driveFileId,
      containerSource.driveFileId,
    ) && areSourceEventsSafelyContained(
      timeline,
      containerSource.driveFileId,
      candidateSource.driveFileId,
    );
  }
  return false;
}

export async function cleanupWorkspaceDuplicates(
  workspace: HealthDriveWorkspace,
  loadProfileFn: (fileId: string) => Promise<HealthProfile>,
  saveProfileFn: (fileId: string, profile: HealthProfile) => Promise<HealthProfile>,
  listRawFilesFn: (member: FamilyMember) => Promise<DriveFile[]>,
  deleteFileFn: (fileId: string) => Promise<void | TrashDriveFileOutcome>,
  restoreFileFn?: (fileId: string) => Promise<void>,
  onProgress?: (progress: { percent: number; message: string }) => void,
  renameFileFn?: (member: FamilyMember, fileId: string, desiredName: string) => Promise<DriveFile>,
): Promise<{ deletedRawFiles: number; renamedRawFiles: number; mergedEvents: number; errors: number }> {
  const members = workspace.family.members || [];
  let deletedRawFiles = 0;
  let renamedRawFiles = 0;
  let mergedEvents = 0;
  let errors = 0;

  onProgress?.({ percent: 10, message: 'Đang rà soát tệp raw trùng lặp trên Google Drive...' });

  // 1. Dọn dẹp tệp Raw trùng lặp trên Drive cho từng thành viên
  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    try {
      let rawFiles = await listRawFilesFn(member);
      let profile = parseHealthProfile(await loadProfileFn(member.profileFileId), member);
      if (profile.syncPending) continue;

      if (renameFileFn) {
        const duplicateNameGroups = new Map<string, DriveFile[]>();
        for (const file of rawFiles) {
          if (file.trashed || file.mimeType === 'application/vnd.google-apps.folder') continue;
          const key = file.name.trim().toLocaleLowerCase();
          const group = duplicateNameGroups.get(key) || [];
          group.push(file);
          duplicateNameGroups.set(key, group);
        }

        for (const group of duplicateNameGroups.values()) {
          if (group.length < 2) continue;
          const ordered = [...group].sort((left, right) =>
            (left.createdTime || '').localeCompare(right.createdTime || '') ||
            left.id.localeCompare(right.id),
          );
          for (const duplicate of ordered.slice(1)) {
            try {
              const renamed = await renameFileFn(member, duplicate.id, duplicate.name);
              if (!renamed.name || rawFiles.some((file) =>
                file.id !== renamed.id &&
                !file.trashed &&
                file.name.toLocaleLowerCase() === renamed.name.toLocaleLowerCase(),
              )) {
                throw new Error(`Drive vẫn còn tên tệp bị trùng sau khi đổi "${duplicate.name}".`);
              }
              rawFiles = rawFiles.map((file) => file.id === renamed.id ? renamed : file);
              renamedRawFiles++;
            } catch (error) {
              errors++;
              console.warn(
                `[Cleanup Raw] Không thể đổi tên tệp trùng "${duplicate.name}" (${duplicate.id}):`,
                error,
              );
            }
          }
        }
      }

      const currentRawNames = new Map(
        rawFiles
          .filter((file) => !file.trashed)
          .map((file) => [file.id, file.name]),
      );
      let profileNamesChanged = false;
      const sourcesWithCurrentNames = profile.sources.map((source) => {
        let nextSource = source;
        const currentName = currentRawNames.get(source.driveFileId);
        const currentTargetName = source.mergedIntoFileId
          ? currentRawNames.get(source.mergedIntoFileId)
          : undefined;
        if (currentName && currentName !== nextSource.fileName) {
          nextSource = { ...nextSource, fileName: currentName };
          profileNamesChanged = true;
        }
        if (currentTargetName && currentTargetName !== nextSource.mergedIntoFileName) {
          nextSource = { ...nextSource, mergedIntoFileName: currentTargetName };
          profileNamesChanged = true;
        }
        if (nextSource.sourceContributions?.length) {
          let contributionsChanged = false;
          const sourceContributions = nextSource.sourceContributions.map((contribution) => {
            const contributionName = contribution.sourceDriveFileId
              ? currentRawNames.get(contribution.sourceDriveFileId)
              : undefined;
            if (contributionName && contributionName !== contribution.fileName) {
              contributionsChanged = true;
              profileNamesChanged = true;
              return { ...contribution, fileName: contributionName };
            }
            return contribution;
          });
          if (contributionsChanged) nextSource = { ...nextSource, sourceContributions };
        }
        return nextSource;
      });
      const timelineWithCurrentNames = profile.timeline.map((event) => {
        const sourceFileName = currentRawNames.get(event.sourceFileId);
        let nextEvent = event;
        if (sourceFileName && sourceFileName !== event.sourceFileName) {
          nextEvent = { ...nextEvent, sourceFileName };
          profileNamesChanged = true;
        }
        if (nextEvent.additionalSources?.length) {
          let additionalSourcesChanged = false;
          const additionalSources = nextEvent.additionalSources.map((source) => {
            const currentName = currentRawNames.get(source.driveFileId);
            if (currentName && currentName !== source.fileName) {
              additionalSourcesChanged = true;
              profileNamesChanged = true;
              return { ...source, fileName: currentName };
            }
            return source;
          });
          if (additionalSourcesChanged) nextEvent = { ...nextEvent, additionalSources };
        }
        return nextEvent;
      });
      if (renameFileFn && profileNamesChanged) {
        profile = await saveProfileFn(member.profileFileId, {
          ...profile,
          sources: sourcesWithCurrentNames,
          timeline: timelineWithCurrentNames,
          updatedAt: new Date().toISOString(),
        });
        if (profile.syncPending) continue;
      }

      const cleanupBlockedIds = new Set<string>();
      const hashGroups = new Map<string, DriveFile[]>();
      for (const file of rawFiles) {
        const checksum = file.md5Checksum?.toLowerCase();
        if (!checksum || !/^[a-f0-9]{32}$/.test(checksum)) continue;
        const group = hashGroups.get(checksum) || [];
        group.push(file);
        hashGroups.set(checksum, group);
      }

      for (const [checksum, files] of hashGroups) {
        if (files.length < 2) continue;
        const sortedFiles = [...files].sort((a, b) =>
          (a.createdTime || '').localeCompare(b.createdTime || '') || a.id.localeCompare(b.id),
        );
        const canonical = sortedFiles
          .map((file) => ({
            file,
            source: profile.sources.find((item) => item.driveFileId === file.id),
          }))
          .filter(({ file, source }) =>
            source?.status === 'processed' &&
            source.subjectStatus !== 'unresolved' &&
            !source.rawDeletedAt &&
            !source.mergedIntoFileId &&
            !source.relocatedToMemberId &&
            Boolean(source.digitizedAt) &&
            profile.timeline.some((event) =>
              event.sourceFileId === file.id ||
              event.additionalSources?.some((item) => item.driveFileId === file.id),
            ),
          )
          .sort((left, right) => {
            if (!left.source) return 1;
            if (!right.source) return -1;
            return compareHealthSourceRetention(left.source, right.source) ||
              (left.file.createdTime || '').localeCompare(right.file.createdTime || '') ||
              left.file.id.localeCompare(right.file.id);
          })[0]?.file;
        if (!canonical) continue;

        const duplicateFiles = sortedFiles.filter((file) => file.id !== canonical.id);
        const now = new Date().toISOString();
        const duplicateSourceIds = new Set(duplicateFiles.map((file) => file.id));
        const canonicalSource = profile.sources.find((source) => source.driveFileId === canonical.id);
        if (!canonicalSource) continue;
        const sourceContributions = mergeHealthSourceContributions(
          canonicalSource.sourceContributions,
          duplicateFiles.map((file) => {
            const dupSource = profile.sources.find((item) => item.driveFileId === file.id);
            return {
              fileName: file.name,
              fileHash: file.md5Checksum || checksum,
              hashAlgorithm: 'md5' as const,
              uploadedAt: file.createdTime || now,
              disposition: 'duplicate' as const,
              reason: 'Trùng chính xác checksum MD5 với tệp gốc đã lưu',
              fileSize: dupSource?.fileSize ?? (file.size ? Number(file.size) : undefined),
              totalPages: dupSource?.totalPages,
              sourceDriveFileId: file.id,
            };
          }),
        ) || [];
        const remappedTimeline = profile.timeline.map((event) => {
          if (!duplicateSourceIds.has(event.sourceFileId)) return event;
          const duplicate = duplicateFiles.find((file) => file.id === event.sourceFileId);
          const additionalSources = new Map(
            (event.additionalSources || []).map((source) => [source.driveFileId, source]),
          );
          additionalSources.set(event.sourceFileId, {
            driveFileId: event.sourceFileId,
            fileName: duplicate?.name || event.sourceFileName,
          });
          return {
            ...event,
            sourceFileId: canonical.id,
            sourceFileName: canonical.name,
            additionalSources: Array.from(additionalSources.values()),
          };
        });
        const remappedProfile: HealthProfile = {
          ...profile,
          timeline: remappedTimeline,
          sources: profile.sources.map((source) =>
            source.driveFileId === canonical.id
              ? { ...source, sourceContributions }
              : source,
          ),
          updatedAt: now,
        };
        const consolidated = applyTimelineConsolidationWithTombstones(remappedProfile, now);
        mergedEvents += consolidated.mergedCount;
        const preparedProfile = consolidated.profile;
        let prepared = await saveProfileFn(member.profileFileId, preparedProfile);
        if (prepared.syncPending) continue;
        const preparedCanonical = prepared.sources.find((source) => source.driveFileId === canonical.id);
        if (
          !preparedCanonical ||
          !duplicateFiles.every((duplicate) =>
            preparedCanonical.sourceContributions?.some(
              (item) => item.sourceDriveFileId === duplicate.id,
            ),
          ) ||
          !prepared.timeline.some((event) =>
            event.sourceFileId === canonical.id ||
            event.additionalSources?.some((item) => item.driveFileId === canonical.id),
          )
        ) continue;
        profile = prepared;

        for (const duplicate of duplicateFiles) {
          const deleteTime = new Date().toISOString();
          let cleanupOutcome: TrashDriveFileOutcome = 'trashed';
          let rawDeletionCompleted = false;
          try {
            const rawOutcome = await deleteFileFn(duplicate.id);
            rawDeletionCompleted = true;
            if (rawOutcome === 'unlinked' || rawOutcome === 'permission_denied') {
              cleanupOutcome = rawOutcome;
            }
            if (cleanupOutcome === 'permission_denied') {
              cleanupBlockedIds.add(duplicate.id);
              errors++;
              console.warn(`[Cleanup Raw] Không đủ quyền dọn raw ${duplicate.id} khỏi Google Drive.`);
              continue;
            }
            const markedProfile: HealthProfile = {
              ...prepared,
              sources: prepared.sources.map((source) =>
                source.driveFileId === duplicate.id
                  ? {
                      ...source,
                      status: 'processed' as const,
                      digitizedAt: source.digitizedAt || canonicalSource.digitizedAt,
                      ...(cleanupOutcome === 'trashed' || cleanupOutcome === 'unlinked'
                        ? { rawDeletedAt: deleteTime }
                        : {}),
                      mergedIntoFileId: canonical.id,
                      mergedIntoFileName: canonical.name,
                      mergedDisposition: 'duplicate' as const,
                      mergedReason: 'Trùng chính xác nội dung tệp gốc trên Drive',
                    }
                  : source,
              ),
              updatedAt: deleteTime,
            };
            const saved = await saveProfileFn(member.profileFileId, markedProfile);
            if (saved.syncPending) {
              prepared = saved;
              profile = saved;
              deletedRawFiles++;
              continue;
            }
            prepared = saved;
            profile = saved;
            deletedRawFiles++;
          } catch (error) {
            if (restoreFileFn && rawDeletionCompleted && cleanupOutcome === 'trashed') {
              try {
                await restoreFileFn(duplicate.id);
              } catch (restoreError) {
                errors++;
                console.error(
                  `[Cleanup Raw] Không thể khôi phục raw ${duplicate.id} sau lỗi lưu hồ sơ.`,
                  restoreError,
                );
              }
            }
            errors++;
            console.warn(`[Cleanup Raw] Không thể hoàn tất dọn raw ${duplicate.id}:`, error);
          }
        }
      }

      // 1b. Dọn dẹp các tệp raw có nội dung trùng lặp / bị bao trùm bởi bản đầy đủ hơn
      const removedRedundantIds = new Set<string>();
      const pendingContainedSources = profile.sources.filter((source) =>
        source.status === 'processed' &&
        source.subjectStatus !== 'unresolved' &&
        !source.rawDeletedAt &&
        Boolean(source.mergedIntoFileId) &&
        Boolean(source.mergedDisposition) &&
        !source.relocatedToMemberId &&
        Boolean(source.digitizedAt) &&
        !cleanupBlockedIds.has(source.driveFileId) &&
        rawFiles.some((file) => file.id === source.driveFileId && !file.trashed),
      );
      for (const redundant of pendingContainedSources) {
        const canonical = profile.sources.find((source) => source.driveFileId === redundant.mergedIntoFileId);
        const hasSavedContribution = canonical?.sourceContributions?.some(
          (item) => item.sourceDriveFileId === redundant.driveFileId,
        );
        const hasCanonicalEvent = profile.timeline.some((event) =>
          event.sourceFileId === canonical?.driveFileId ||
          event.additionalSources?.some((item) => item.driveFileId === canonical?.driveFileId),
        );
        if (
          !canonical ||
          canonical.rawDeletedAt ||
          canonical.mergedIntoFileId ||
          !hasSavedContribution ||
          !hasCanonicalEvent
        ) {
          cleanupBlockedIds.add(redundant.driveFileId);
          errors++;
          console.warn(
            `[Cleanup Raw] Không thể xác minh tài liệu chuẩn cho tệp đang chờ dọn ${redundant.driveFileId}.`,
          );
          continue;
        }
        if (!areSourceDocumentsSafelyContained(profile.timeline, redundant, canonical)) {
          cleanupBlockedIds.add(redundant.driveFileId);
          errors++;
          console.warn(
            `[Cleanup Raw] Tài liệu ${redundant.driveFileId} không còn đủ bằng chứng nhiều lớp để dọn; giữ nguyên bản gốc.`,
          );
          continue;
        }

        let cleanupOutcome: TrashDriveFileOutcome = 'trashed';
        let rawDeletionCompleted = false;
        try {
          const outcome = await deleteFileFn(redundant.driveFileId);
          rawDeletionCompleted = true;
          if (outcome === 'unlinked' || outcome === 'permission_denied') {
            cleanupOutcome = outcome;
          }
          if (cleanupOutcome === 'permission_denied') {
            cleanupBlockedIds.add(redundant.driveFileId);
            errors++;
            console.warn(
              `[Cleanup Raw] Không đủ quyền dọn tệp đang chờ ${redundant.driveFileId} khỏi Google Drive.`,
            );
            continue;
          }

          const deleteTime = new Date().toISOString();
          const markedProfile: HealthProfile = {
            ...profile,
            sources: profile.sources.map((source) =>
              source.driveFileId === redundant.driveFileId
                ? {
                    ...source,
                    ...(cleanupOutcome === 'trashed' || cleanupOutcome === 'unlinked'
                      ? { rawDeletedAt: deleteTime }
                      : {}),
                  }
                : source,
            ),
            updatedAt: deleteTime,
          };
          profile = await saveProfileFn(member.profileFileId, markedProfile);
          removedRedundantIds.add(redundant.driveFileId);
          deletedRawFiles++;
        } catch (error) {
          if (restoreFileFn && rawDeletionCompleted && cleanupOutcome === 'trashed') {
            try {
              await restoreFileFn(redundant.driveFileId);
            } catch (restoreError) {
              errors++;
              console.error(
                `[Cleanup Raw] Không thể khôi phục raw ${redundant.driveFileId} sau lỗi lưu trạng thái dọn.`,
                restoreError,
              );
            }
          }
          cleanupBlockedIds.add(redundant.driveFileId);
          errors++;
          console.warn(
            `[Cleanup Raw] Không thể hoàn tất dọn tệp đang chờ ${redundant.driveFileId}:`,
            error,
          );
        }
      }

      const activeProcessedSourceIds = profile.sources.filter((source) =>
        source.status === 'processed' &&
        source.subjectStatus !== 'unresolved' &&
        !source.rawDeletedAt &&
        !source.mergedIntoFileId &&
        !source.relocatedToMemberId &&
        !cleanupBlockedIds.has(source.driveFileId) &&
        Boolean(source.digitizedAt) &&
        profile.timeline.some((event) =>
          event.sourceFileId === source.driveFileId ||
          event.additionalSources?.some((item) => item.driveFileId === source.driveFileId),
        ),
      ).map((source) => source.driveFileId);
      for (let leftIdx = 0; leftIdx < activeProcessedSourceIds.length; leftIdx++) {
        let leftSource = profile.sources.find((source) => source.driveFileId === activeProcessedSourceIds[leftIdx]);
        if (!leftSource) continue;
        if (removedRedundantIds.has(leftSource.driveFileId) || cleanupBlockedIds.has(leftSource.driveFileId)) continue;
        for (let rightIdx = leftIdx + 1; rightIdx < activeProcessedSourceIds.length; rightIdx++) {
          leftSource = profile.sources.find((source) => source.driveFileId === activeProcessedSourceIds[leftIdx]);
          const rightSource = profile.sources.find((source) => source.driveFileId === activeProcessedSourceIds[rightIdx]);
          if (!leftSource || !rightSource) continue;
          if (removedRedundantIds.has(rightSource.driveFileId) || cleanupBlockedIds.has(rightSource.driveFileId)) continue;
          if (
            leftSource.rawDeletedAt ||
            leftSource.mergedIntoFileId ||
            rightSource.rawDeletedAt ||
            rightSource.mergedIntoFileId
          ) continue;

          let containmentRelation: 'left_contains_right' | 'right_contains_left' | 'equivalent' | null = null;
          const leftHashes = [leftSource.fileHash, leftSource.originalFileHash]
            .map((hash) => hash?.trim().toLowerCase())
            .filter((hash): hash is string => Boolean(hash && /^[a-f0-9]{64}$/.test(hash)));
          const rightHashes = [rightSource.fileHash, rightSource.originalFileHash]
            .map((hash) => hash?.trim().toLowerCase())
            .filter((hash): hash is string => Boolean(hash && /^[a-f0-9]{64}$/.test(hash)));
          const exactHashMatch = leftHashes.some((hash) => rightHashes.includes(hash));
          if (exactHashMatch) {
            containmentRelation = 'equivalent';
          } else {
            const leftIndex = createDocumentContentIndex(leftSource.contentIndexPages);
            leftIndex.complete = Boolean(
              leftSource.contentIndexComplete &&
              hasCompleteDocumentPageCoverage(leftIndex, leftSource.totalPages, leftSource.processedPages),
            );
            const rightIndex = createDocumentContentIndex(rightSource.contentIndexPages);
            rightIndex.complete = Boolean(
              rightSource.contentIndexComplete &&
              hasCompleteDocumentPageCoverage(rightIndex, rightSource.totalPages, rightSource.processedPages),
            );
            if (!leftIndex.complete || !rightIndex.complete) continue;
            const cmp = compareDocumentContainment(leftIndex, rightIndex);
            if (
              cmp.relation === 'left_contains_right' ||
              cmp.relation === 'right_contains_left' ||
              cmp.relation === 'equivalent'
            ) {
              if (
                (cmp.relation === 'left_contains_right' &&
                  isDocumentSafelyContained(rightIndex, leftIndex)) ||
                (cmp.relation === 'right_contains_left' &&
                  isDocumentSafelyContained(leftIndex, rightIndex)) ||
                (cmp.relation === 'equivalent' &&
                  isDocumentSafelyContained(leftIndex, rightIndex) &&
                  isDocumentSafelyContained(rightIndex, leftIndex))
              ) {
                containmentRelation = cmp.relation;
              }
            }
          }

          if (!containmentRelation) continue;

          let canonical = leftSource;
          let redundant = rightSource;
          if (containmentRelation === 'right_contains_left') {
            canonical = rightSource;
            redundant = leftSource;
          } else if (
            containmentRelation === 'equivalent' &&
            compareHealthSourceRetention(leftSource, rightSource) > 0
          ) {
            canonical = rightSource;
            redundant = leftSource;
          }

          if (
            !exactHashMatch &&
            !areSourceDocumentsSafelyContained(profile.timeline, redundant, canonical)
          ) continue;

          const now = new Date().toISOString();
          const disposition = (containmentRelation === 'equivalent' ? 'duplicate' : 'included') as 'duplicate' | 'included';
          const reason =
            disposition === 'duplicate'
              ? 'Trùng toàn bộ nội dung với tài liệu đã lưu'
              : 'Nội dung nằm trọn trong tài liệu đầy đủ hơn';
          const contribution = {
            fileName: redundant.fileName,
            fileHash: redundant.fileHash || '',
            ...(redundant.originalFileHash
              ? { originalFileHash: redundant.originalFileHash }
              : {}),
            hashAlgorithm: /^[a-f0-9]{32}$/i.test(redundant.fileHash || '') ? 'md5' as const : 'sha256' as const,
            uploadedAt: redundant.uploadedAt,
            disposition,
            reason,
            fileSize: redundant.fileSize,
            totalPages: redundant.totalPages,
            sourceDriveFileId: redundant.driveFileId,
          };
          const canonicalContributions = mergeHealthSourceContributions(
            canonical.sourceContributions,
            redundant.sourceContributions,
            [contribution],
          ) || [];
          const remappedTimeline = profile.timeline.map((event) => {
            if (event.sourceFileId !== redundant.driveFileId) return event;
            const additionalSources = new Map(
              (event.additionalSources || []).map((source) => [source.driveFileId, source]),
            );
            additionalSources.set(redundant.driveFileId, {
              driveFileId: redundant.driveFileId,
              fileName: redundant.fileName,
            });
            return {
              ...event,
              sourceFileId: canonical.driveFileId,
              sourceFileName: canonical.fileName,
              additionalSources: Array.from(additionalSources.values()),
            };
          });

          const remappedProfile: HealthProfile = {
            ...profile,
            timeline: remappedTimeline,
            sources: profile.sources.map((source) =>
              source.driveFileId === canonical.driveFileId
                ? { ...source, sourceContributions: canonicalContributions }
                : source,
            ),
            updatedAt: now,
          };
          const consolidated = applyTimelineConsolidationWithTombstones(remappedProfile, now);
          mergedEvents += consolidated.mergedCount;
          const preparedProfile = consolidated.profile;
          let prepared = await saveProfileFn(member.profileFileId, preparedProfile);
          if (prepared.syncPending) continue;
          const persistedCanonical = prepared.sources.find((source) => source.driveFileId === canonical.driveFileId);
          const persistedRedundant = prepared.sources.find((source) => source.driveFileId === redundant.driveFileId);
          if (
            !persistedCanonical ||
            !persistedRedundant ||
            persistedCanonical.rawDeletedAt ||
            persistedCanonical.mergedIntoFileId ||
            !persistedCanonical.sourceContributions?.some(
              (item) => item.sourceDriveFileId === redundant.driveFileId,
            ) ||
            (persistedRedundant.mergedIntoFileId &&
              persistedRedundant.mergedIntoFileId !== canonical.driveFileId)
          ) continue;
          profile = prepared;

          let cleanupOutcome: TrashDriveFileOutcome = 'trashed';
          let rawDeletionCompleted = false;
          try {
            const rawOutcome = await deleteFileFn(redundant.driveFileId);
            rawDeletionCompleted = true;
            if (rawOutcome === 'unlinked' || rawOutcome === 'permission_denied') {
              cleanupOutcome = rawOutcome;
            }
            if (cleanupOutcome === 'permission_denied') {
              cleanupBlockedIds.add(redundant.driveFileId);
              errors++;
              console.warn(
                `[Cleanup Raw] Không đủ quyền dọn tệp trùng nội dung ${redundant.driveFileId} khỏi Google Drive.`,
              );
              continue;
            }
            const deleteTime = new Date().toISOString();
            const markedProfile: HealthProfile = {
              ...prepared,
              sources: prepared.sources.map((source) =>
                source.driveFileId === redundant.driveFileId
                  ? {
                      ...source,
                      ...(cleanupOutcome === 'trashed' || cleanupOutcome === 'unlinked'
                        ? { rawDeletedAt: deleteTime }
                        : {}),
                      mergedIntoFileId: canonical.driveFileId,
                      mergedIntoFileName: canonical.fileName,
                      mergedDisposition: disposition,
                      mergedReason: reason,
                    }
                  : source,
              ),
              updatedAt: deleteTime,
            };
            const savedAfterTrash = await saveProfileFn(member.profileFileId, markedProfile);
            profile = savedAfterTrash;
            removedRedundantIds.add(redundant.driveFileId);
            deletedRawFiles++;
          } catch (error) {
            if (restoreFileFn && rawDeletionCompleted && cleanupOutcome === 'trashed') {
              try {
                await restoreFileFn(redundant.driveFileId);
              } catch {
                errors++;
              }
            }
            errors++;
            console.warn(`[Cleanup Raw] Không thể dọn tệp trùng nội dung ${redundant.driveFileId}:`, error);
          }

          if (redundant.driveFileId === leftSource.driveFileId) break;
        }
      }
    } catch (err) {
      errors++;
      console.warn(`[Cleanup Raw] Lỗi dọn tệp của ${member.name}:`, err);
    }
  }

  onProgress?.({ percent: 50, message: 'Đang dọn dẹp và hợp nhất sự kiện y tế trùng lặp trong dòng thời gian...' });

  // 2. Dọn dẹp và hợp nhất sự kiện trùng lặp trong hồ sơ từng thành viên
  for (let i = 0; i < members.length; i++) {
    const member = members[i];
    try {
      const profileRaw = await loadProfileFn(member.profileFileId);
      const profile = parseHealthProfile(profileRaw, member);
      const timeline = profile.timeline;

      if (!timeline || timeline.length <= 1) continue;

      const consolidationNow = new Date().toISOString();
      const consolidated = applyTimelineConsolidationWithTombstones(profile, consolidationNow);

      if (consolidated.mergedCount > 0 || consolidated.absorbedEventIds.length > 0) {
        mergedEvents += consolidated.mergedCount;
        await saveProfileFn(member.profileFileId, consolidated.profile);
      }
    } catch (err) {
      errors++;
      console.warn(`[Cleanup Timeline] Lỗi dọn hồ sơ của ${member.name}:`, err);
    }
  }

  onProgress?.({
    percent: 100,
    message: errors > 0
      ? `Đã rà soát xong nhưng có ${errors} lỗi cần kiểm tra.`
      : 'Đã dọn dẹp thành công toàn bộ thư mục về trạng thái duy nhất!',
  });
  return { deletedRawFiles, renamedRawFiles, mergedEvents, errors };
}
