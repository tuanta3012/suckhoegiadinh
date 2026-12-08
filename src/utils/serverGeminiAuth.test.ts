import { describe, expect, it, vi } from 'vitest';
import { resolveFirebaseRequestIdentity } from './serverGeminiAuth';

describe('Gemini backend Firebase authentication', () => {
  it('rejects missing bearer tokens without calling the verifier', async () => {
    const verify = vi.fn().mockResolvedValue('uid-1');

    await expect(resolveFirebaseRequestIdentity('', verify)).resolves.toEqual({
      error: 'missing',
    });
    expect(verify).not.toHaveBeenCalled();
  });

  it('rejects invalid tokens and verifier failures', async () => {
    await expect(resolveFirebaseRequestIdentity(
      'Bearer invalid-token',
      vi.fn().mockResolvedValue(null),
    )).resolves.toEqual({ error: 'invalid' });

    await expect(resolveFirebaseRequestIdentity(
      'Bearer verifier-error',
      vi.fn().mockRejectedValue(new Error('verification unavailable')),
    )).resolves.toEqual({ error: 'invalid' });
  });

  it('returns only the verified Firebase uid', async () => {
    const verify = vi.fn().mockResolvedValue('firebase-user-123');

    await expect(resolveFirebaseRequestIdentity('Bearer valid-token', verify))
      .resolves.toEqual({ uid: 'firebase-user-123' });
    expect(verify).toHaveBeenCalledWith('valid-token');
  });
});
