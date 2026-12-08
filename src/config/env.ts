/**
 * Public, build-time client configuration.
 *
 * Only values that are safe to ship in the browser bundle belong here.
 * Never add a secret or a server-only key to this file.
 */
export const publicEnv = {
  /**
   * Google OAuth client IDs are public identifiers, not secrets. The value is
   * still configuration so it can differ between local, preview and production.
   */
  googleClientId: (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim(),
};

export function isGoogleSignInConfigured(): boolean {
  return publicEnv.googleClientId.length > 0;
}
