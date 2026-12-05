import { describe, expect, it } from 'vitest';
import {
  GeminiQuotaScheduler,
  getMsUntilNextPacificMidnight,
  parseGeminiProjects,
} from './geminiQuotaScheduler';
import { createGeminiRequestContext } from './geminiRequestContext';

const quota = { rpm: 1 };

describe('parseGeminiProjects', () => {
  it('parses list of independent API keys into project objects', () => {
    const keys = Array.from({ length: 6 }, (_, index) => `project-api-key-${index + 1}`);
    const projects = parseGeminiProjects(keys, undefined);
    expect(projects).toHaveLength(6);
    expect(projects[0]).toEqual({ id: 'account-1', apiKey: 'project-api-key-1' });
  });

  it('deduplicates API keys and appends defaultKey if distinct', () => {
    expect(parseGeminiProjects(['key-1', 'key-1', 'key-2'], 'key-3')).toEqual([
      { id: 'account-1', apiKey: 'key-1' },
      { id: 'account-2', apiKey: 'key-2' },
      { id: 'account-3', apiKey: 'key-3' },
    ]);
  });
});

describe('GeminiQuotaScheduler', () => {
  it('rotates calls across independent projects and waits when per-project RPM is exhausted', async () => {
    const scheduler = new GeminiQuotaScheduler([
      { id: 'one', apiKey: 'first-project-api-key' },
      { id: 'two', apiKey: 'second-project-api-key' },
    ]);

    const first = await scheduler.acquire('analysis', 'model-a', quota, new Set(), 100);
    const second = await scheduler.acquire('analysis', 'model-a', quota, new Set(), 100);
    expect(first.project.id).not.toBe(second.project.id);
    await expect(scheduler.acquire('analysis', 'model-a', quota, new Set(), 100))
      .rejects.toThrow('Timed out waiting for an available analysis Gemini quota slot.');
    first.release();
    second.release();
  });

  it('skips a rate-limited project and continues on the same model elsewhere', async () => {
    const scheduler = new GeminiQuotaScheduler([
      { id: 'one', apiKey: 'first-project-api-key' },
      { id: 'two', apiKey: 'second-project-api-key' },
    ]);
    scheduler.markRateLimited('one', 'model-a', 60_000);

    const lease = await scheduler.acquire('analysis', 'model-a', quota, new Set(), 100);
    expect(lease.project.id).toBe('two');
    lease.release();
  });

  it('can reserve a fallback model on the same project and accounts for that model separately', async () => {
    const scheduler = new GeminiQuotaScheduler([
      { id: 'one', apiKey: 'first-project-api-key' },
      { id: 'two', apiKey: 'second-project-api-key' },
    ]);

    const primary = await scheduler.acquire('digitization', 'model-primary', quota, new Set(), 100);
    primary.release();
    const fallback = await scheduler.acquire(
      'digitization',
      'model-fallback',
      quota,
      new Set(),
      100,
      primary.project.id,
    );

    expect(fallback.project.id).toBe(primary.project.id);
    fallback.release();
  });

  it('skips a project during its temporary cooldown', async () => {
    const scheduler = new GeminiQuotaScheduler([
      { id: 'one', apiKey: 'first-project-api-key' },
      { id: 'two', apiKey: 'second-project-api-key' },
    ]);
    scheduler.markProjectCooldown('one', 10_000);

    const lease = await scheduler.acquire('digitization', 'model-a', quota, new Set(), 100);
    expect(lease.project.id).toBe('two');
    lease.release();
  });

  it('skips a project whose API key is invalid', async () => {
    const scheduler = new GeminiQuotaScheduler([
      { id: 'one', apiKey: 'first-project-api-key' },
      { id: 'two', apiKey: 'second-project-api-key' },
    ]);
    scheduler.markProjectUnavailable('one');

    const lease = await scheduler.acquire('analysis', 'model-a', quota, new Set(), 100);
    expect(lease.project.id).toBe('two');
    lease.release();
  });

  it('does not bypass an upstream rate-limit cooldown after the acquire timeout', async () => {
    const scheduler = new GeminiQuotaScheduler([{ id: 'one', apiKey: 'first-project-api-key' }]);
    scheduler.markRateLimited('one', 'model-a', 60_000);

    await expect(scheduler.acquire('assistant', 'model-a', quota, new Set(), 25))
      .rejects.toThrow('Timed out waiting for an available assistant Gemini quota slot.');
  });

  it('cancels a request while it is waiting for RPM capacity', async () => {
    const scheduler = new GeminiQuotaScheduler([{ id: 'one', apiKey: 'first-project-api-key' }]);
    const active = await scheduler.acquire('assistant', 'model-a', quota, new Set(), 100);
    const controller = new AbortController();
    const waiting = scheduler.acquire(
      'assistant',
      'model-a',
      quota,
      new Set(),
      10_000,
      undefined,
      controller.signal,
    );
    controller.abort(new Error('Client disconnected.'));

    await expect(waiting).rejects.toThrow('Client disconnected.');
    active.release();
  });

  it('limits each key to one active request and releases the slot after completion', async () => {
    const scheduler = new GeminiQuotaScheduler([{ id: 'one', apiKey: 'first-project-api-key' }]);
    const active = await scheduler.acquire('assistant', 'model-a', { rpm: 2 }, new Set(), 100);
    const waiting = scheduler.acquire('assistant', 'model-a', { rpm: 2 }, new Set(), 1_000);
    setTimeout(active.release, 20);

    const next = await waiting;
    expect(next.project.id).toBe('one');
    next.release();
  });

  it('refunds an RPM token when released with refundRpm=true and captures diagnostics snapshot', async () => {
    const scheduler = new GeminiQuotaScheduler([{ id: 'one', apiKey: 'first-project-api-key' }]);
    const failedAttempt = await scheduler.acquire('analysis', 'gemini-4-hydrogen', { rpm: 1 }, new Set(), 100);
    failedAttempt.release({ refundRpm: true });

    const snapshot = scheduler.getDiagnosticsSnapshot('gemini-4-hydrogen', { rpm: 1 });
    expect(snapshot.totalProjects).toBe(1);
    expect(snapshot.rpmUsed.one).toBe(0);

    const retry = await scheduler.acquire('analysis', 'gemini-4-hydrogen', { rpm: 1 }, new Set(), 50);
    expect(retry.project.id).toBe('one');
    retry.release();
  });

  it('allows concurrent tasks in shared request context so OCR does not starve assistant calls', async () => {
    const { scheduler } = createGeminiRequestContext(['AIzaSy-shared-key-01234567890123456789012345678901']);
    const ocrLease = await scheduler.acquire('digitization', 'gemini-3.5-flash-lite', { rpm: 15 }, new Set(), 50);
    const assistantLease = await scheduler.acquire('assistant', 'gemini-3.5-flash-lite', { rpm: 15 }, new Set(), 50);
    expect(ocrLease.project.id).toBe(assistantLease.project.id);
    ocrLease.release();
    assistantLease.release();
  });

  it('calculates remaining milliseconds until Pacific midnight within valid range', () => {
    const msUntilMidnight = getMsUntilNextPacificMidnight();
    expect(msUntilMidnight).toBeGreaterThanOrEqual(60_000);
    expect(msUntilMidnight).toBeLessThanOrEqual(86_405_000);
  });

  it('blocks only the affected model on a project upon RPD error and leaves other models active', async () => {
    const scheduler = new GeminiQuotaScheduler([
      { id: 'one', apiKey: 'test-api-key-for-rpd-blocking-001' },
      { id: 'two', apiKey: 'test-api-key-for-rpd-blocking-002' },
    ]);

    // Block only model-a on project 'one'
    scheduler.markModelUnavailable('one', 'model-a', 60_000);

    // Project 'one' should still be available for model-b
    const leaseModelB = await scheduler.acquire('analysis', 'model-b', quota, new Set(), 100, 'one');
    expect(leaseModelB.project.id).toBe('one');
    leaseModelB.release();

    // Project 'one' should be unavailable for model-a, so it acquires project 'two'
    const leaseModelA = await scheduler.acquire('assistant', 'model-a', quota, new Set(), 100);
    expect(leaseModelA.project.id).toBe('two');
    leaseModelA.release();
  });

  it('prefers idle projects over busy projects when maxConcurrentPerProject > 1', async () => {
    const scheduler = new GeminiQuotaScheduler(
      [
        { id: 'proj-1', apiKey: 'key-1' },
        { id: 'proj-2', apiKey: 'key-2' },
      ],
      3,
    );

    // Lease 1 on proj-1 (active = 1)
    const lease1 = await scheduler.acquire('digitization', 'model-a', { rpm: 10 }, new Set(), 100);
    expect(lease1.project.id).toBe('proj-1');

    // Next acquire should pick idle proj-2 (active = 0) rather than stacking on proj-1 (active = 1)
    const lease2 = await scheduler.acquire('digitization', 'model-a', { rpm: 10 }, new Set(), 100);
    expect(lease2.project.id).toBe('proj-2');

    lease1.release();
    lease2.release();
  });

  it('caps aggregate active requests across projects', async () => {
    const projects = Array.from({ length: 7 }, (_, index) => ({
      id: `project-${index + 1}`,
      apiKey: `project-api-key-${index + 1}`,
    }));
    const scheduler = new GeminiQuotaScheduler(projects, 3, 6);
    const leases = await Promise.all(
      Array.from({ length: 6 }, () =>
        scheduler.acquire('digitization', 'model-a', { rpm: 20 }, new Set(), 500),
      ),
    );

    expect(new Set(leases.map((lease) => lease.project.id)).size).toBe(6);
    const waiting = scheduler.acquire('digitization', 'model-a', { rpm: 20 }, new Set(), 1_000);
    leases[0].release();
    const next = await waiting;
    expect(next.project.id).toBe(leases[0].project.id);

    leases.slice(1).forEach((lease) => lease.release());
    next.release();
  });
});


