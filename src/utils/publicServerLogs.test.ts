import { describe, expect, it } from 'vitest';
import { redactPublicServerLogs } from './publicServerLogs';

describe('redactPublicServerLogs', () => {
  it('omits request identifiers, error text, and attached data from public diagnostics', () => {
    const [publicLog] = redactPublicServerLogs([{
      timestamp: '2026-12-01T10:00:00.000Z',
      level: 'error',
      stage: 'api_http_error',
      message: 'Provider error for member member-123',
      data: { memberId: 'member-123', errorMessage: 'private detail' },
      source: 'server',
    }]);

    expect(publicLog).toEqual({
      timestamp: '2026-12-01T10:00:00.000Z',
      level: 'error',
      stage: 'api_http_error',
      message: 'Backend diagnostic event.',
      source: 'server',
    });
  });

  it('caps the number of entries returned by the public diagnostics endpoint', () => {
    const logs = Array.from({ length: 501 }, (_, index) => ({
      timestamp: `2026-12-01T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
      level: 'info' as const,
      stage: 'request',
      message: `Request ${index}`,
    }));

    expect(redactPublicServerLogs(logs)).toHaveLength(500);
  });
});
