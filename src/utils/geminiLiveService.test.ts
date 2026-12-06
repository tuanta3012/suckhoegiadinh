import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  base64Pcm16ToFloat32,
  buildLiveWebSocketUrl,
  computeAudioRms,
  downsampleFloat32To16k,
  float32PcmToBase64,
} from './geminiLiveService';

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
});
