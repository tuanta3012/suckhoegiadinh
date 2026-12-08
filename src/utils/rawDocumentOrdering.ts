import type { HealthProfile } from '../types';

export interface RawDocumentSortFields {
  eventDate?: string;
  groupKey?: string;
  isErrorOrPending: boolean;
  isMergedAway: boolean;
  fileName: string;
}

export const MERGED_RAW_ENTRY_RETENTION_MS = 3 * 60 * 60 * 1000;

export function isExpiredMergedRawEntry(
  ocrCompletedAt: string | undefined,
  now = Date.now(),
): boolean {
  if (!ocrCompletedAt) return false;
  const ocrCompletedAtMs = Date.parse(ocrCompletedAt);
  return Number.isFinite(ocrCompletedAtMs) &&
    now - ocrCompletedAtMs >= MERGED_RAW_ENTRY_RETENTION_MS;
}

export function resolveRawDocumentEventDate(
  profile: HealthProfile | undefined,
  sourceId: string,
  linkedEventId?: string,
): string | undefined {
  if (!profile) return undefined;
  const dates = profile.timeline
    .filter((event) =>
      event.id === linkedEventId ||
      event.sourceFileId === sourceId ||
      event.additionalSources?.some((source) => source.driveFileId === sourceId),
    )
    .map((event) => event.date)
    .filter((date) => Boolean(date) && Number.isFinite(Date.parse(date)));

  for (const source of profile.sources) {
    for (const contribution of source.sourceContributions || []) {
      if (contribution.sourceDriveFileId !== sourceId || !contribution.mergedIntoEventId) continue;
      const event = profile.timeline.find((item) => item.id === contribution.mergedIntoEventId);
      if (event?.date && Number.isFinite(Date.parse(event.date))) dates.push(event.date);
    }
  }

  return dates.sort((left, right) => right.localeCompare(left))[0];
}

export function sortRawDocumentsByEventDate<T extends RawDocumentSortFields>(entries: T[]): T[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((left, right) => {
      const leftDate = left.entry.eventDate;
      const rightDate = right.entry.eventDate;
      if (leftDate && !rightDate) return -1;
      if (!leftDate && rightDate) return 1;
      if (leftDate && rightDate && leftDate !== rightDate) {
        return rightDate.localeCompare(leftDate);
      }
      const leftGroup = left.entry.groupKey || '';
      const rightGroup = right.entry.groupKey || '';
      if (leftGroup !== rightGroup) return leftGroup.localeCompare(rightGroup);
      if (left.entry.isErrorOrPending !== right.entry.isErrorOrPending) {
        return left.entry.isErrorOrPending ? -1 : 1;
      }
      if (left.entry.isMergedAway !== right.entry.isMergedAway) {
        return left.entry.isMergedAway ? 1 : -1;
      }
      return left.entry.fileName.localeCompare(right.entry.fileName) || left.index - right.index;
    })
    .map(({ entry }) => entry);
}
