import { afterEach, describe, expect, it, vi } from 'vitest';
import { compressImageIfNeeded } from './imageCompressor';

describe('compressImageIfNeeded', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps scan resolution and JPEG quality high while applying contrast enhancement', async () => {
    const drawImage = vi.fn();
    const context = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      filter: 'none',
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage,
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => context),
      toBlob: vi.fn((callback: BlobCallback, _type?: string, quality?: number) => {
        expect(quality).toBe(0.96);
        callback(new Blob(['prepared'], { type: 'image/jpeg' }));
      }),
    };
    class MockImage {
      width = 5000;
      height = 4000;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }

    vi.stubGlobal('Image', MockImage);
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:scan',
      revokeObjectURL: vi.fn(),
    });

    const prepared = await compressImageIfNeeded(
      new File(['scan'], 'scan.png', { type: 'image/png' }),
    );

    expect(canvas.width).toBe(3600);
    expect(canvas.height).toBe(2880);
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(16_000_000);
    expect(context.filter).toBe('none');
    expect(drawImage).toHaveBeenCalledOnce();
    expect(prepared.name).toBe('scan.jpg');
    expect(prepared.type).toBe('image/jpeg');
  });

  it('preserves the short-axis detail of tall scanned pages within the pixel limit', async () => {
    const context = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      filter: 'none',
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => context),
      toBlob: vi.fn((callback: BlobCallback) => callback(new Blob(['prepared'], { type: 'image/jpeg' }))),
    };
    class MockImage {
      width = 1200;
      height = 9000;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        this.onload?.();
      }
    }

    vi.stubGlobal('Image', MockImage);
    vi.stubGlobal('document', { createElement: () => canvas });
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:scan',
      revokeObjectURL: vi.fn(),
    });

    await compressImageIfNeeded(new File(['scan'], 'long-scan.jpg', { type: 'image/jpeg' }));

    expect(canvas.width).toBe(960);
    expect(canvas.height).toBe(7200);
  });
});
