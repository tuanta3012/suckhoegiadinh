export type FirebaseTokenVerification = (idToken: string) => Promise<string | null>;

export async function resolveFirebaseRequestIdentity(
  authorization: string,
  verifyFirebaseIdToken: FirebaseTokenVerification,
): Promise<{ uid: string } | { error: 'missing' | 'invalid' }> {
  const match = authorization.match(/^Bearer\s+(\S+)$/i);
  if (!match) return { error: 'missing' };

  try {
    const uid = await verifyFirebaseIdToken(match[1]);
    return uid ? { uid } : { error: 'invalid' };
  } catch {
    return { error: 'invalid' };
  }
}
