import type { DigitizationLogEntry } from './digitizationLogger';

const MAX_PUBLIC_LOG_ENTRIES = 500;

export function redactPublicServerLogs(logs: DigitizationLogEntry[]): DigitizationLogEntry[] {
  return logs.slice(-MAX_PUBLIC_LOG_ENTRIES).map(({ timestamp, level, stage, durationMs }) => ({
    timestamp,
    level,
    stage,
    message: 'Backend diagnostic event.',
    ...(durationMs !== undefined ? { durationMs } : {}),
    source: 'server',
  }));
}
