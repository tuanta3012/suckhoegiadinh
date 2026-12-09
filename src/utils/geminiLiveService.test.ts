import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  base64Pcm16ToFloat32,
  buildLiveWebSocketUrl,
  computeAudioRms,
  createVoiceTurnLookupTracker,
  downsampleFloat32To16k,
  float32PcmToBase64,
} from './geminiLiveService';
import { createGeminiRequestContext } from './geminiRequestContext';
import { recordLiveProjectFailure } from './geminiUnifiedExecutor';

describe('geminiLiveService helpers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('round-trips 16-bit PCM Float32 <-> Base64 accurately', () => {
    const input = new Float32Array([0, 0.5, -0.5, 0.99, -0.99]);
    const encoded = float32PcmToBase64(input);
    const decoded = base64Pcm16ToFloat32(encoded);
    expect(decoded.length).toBe(input.length);
    for (let i = 0; i < input.length; i++) {
      expect(decoded[i]).toBeCloseTo(input[i], 3);
    }
  });

  it('downsamples 48kHz PCM to 16kHz preserving approximate signal duration', () => {
    const samples48k = new Float32Array(4800).fill(0.25);
    const downsampled = downsampleFloat32To16k(samples48k, 48000);
    expect(downsampled.length).toBe(1600);
    expect(downsampled[0]).toBeCloseTo(0.25, 5);
    expect(computeAudioRms(downsampled)).toBeGreaterThan(0.5);
  });

  it('builds WebSocket URLs correctly for both relative web origins and HTTPS backend origins', () => {
    expect(buildLiveWebSocketUrl('/api/gemini/live?session=abc', 'https://example.run.app')).toBe(
      'wss://example.run.app/api/gemini/live?session=abc',
    );
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.suckhoegiadinh.app');
    expect(buildLiveWebSocketUrl('/api/gemini/live?session=xyz')).toBe(
      'wss://api.suckhoegiadinh.app/api/gemini/live?session=xyz',
    );
  });

  it('prioritizes healthy API keys after 429 or invalid-key live failures', () => {
    const ctx = createGeminiRequestContext(['AIzaKeyOne1234567890', 'AIzaKeyTwo1234567890', 'AIzaKeyThree12345678']);
    recordLiveProjectFailure(
      ctx.scheduler,
      'account-1',
      new Error('429 RESOURCE_EXHAUSTED: You exceeded your current quota, check your plan and billing details'),
    );
    recordLiveProjectFailure(ctx.scheduler, 'account-2', new Error('403 API_KEY_INVALID'));

    const { available, coolingDown } = ctx.scheduler.getPrioritizedProjects('gemini-4-live');
    expect(available.map((p) => p.id)).toEqual(['account-3']);
    expect(coolingDown.map((p) => p.id)).toEqual(['account-1']);
  });

  it('triggers voice lookup recovery once when a turn claims no data without calling lookupFamilyHealthDetails', () => {
    const tracker = createVoiceTurnLookupTracker();

    // Turn 1: AI answers no-data without calling tool -> should recover once
    tracker.recordInput('Chu kỳ kinh nguyệt gần nhất của vợ tôi khi nào?');
    tracker.recordOutput('Hiện tại hồ sơ chưa có dữ liệu về chu kỳ kinh nguyệt.');
    expect(tracker.consumeTurnCompletion()).toEqual({
      shouldRecover: true,
      question: 'Chu kỳ kinh nguyệt gần nhất của vợ tôi khi nào?',
      answer: 'Hiện tại hồ sơ chưa có dữ liệu về chu kỳ kinh nguyệt.',
    });

    // Follow-up recovery completion must NOT trigger a second recovery loop
    tracker.recordOutput('Sau khi kiểm tra lại vẫn chưa có dữ liệu.');
    expect(tracker.consumeTurnCompletion()).toMatchObject({
      shouldRecover: false,
    });

    // Turn 2: AI calls lookupFamilyHealthDetails during the turn -> no recovery needed
    tracker.recordInput('Huyết áp của Tuấn thế nào?');
    tracker.markLookupCalled();
    tracker.recordOutput('Không tìm thấy dữ liệu bất thường mới.');
    expect(tracker.consumeTurnCompletion()).toMatchObject({
      shouldRecover: false,
    });

    // Turn 3: Interrupted clears partial state cleanly
    tracker.recordInput('Đơn thuốc gần nhất');
    tracker.recordOutput('Hiện chưa có dữ liệu');
    tracker.markInterrupted();
    expect(tracker.consumeTurnCompletion()).toMatchObject({
      shouldRecover: false,
      question: '',
    });
  });
});
