/**
 * Public, build-time client configuration.
 *
 * Only values that are safe to ship in the browser bundle belong here.
 * Never add a secret or a server-only key to this file.
 */
const EXISTING_GOOGLE_CLIENT_ID =
  '491926857800-qum2kh5u71v903plsge7oej2btaevsvr.apps.googleusercontent.com';

export const publicEnv = {
  /**
   * Google OAuth client IDs are public identifiers, not secrets. The value is
   * still configuration so it can differ between local, preview and production,
   * while falling back to the existing Trevori OAuth client when a host omits
   * VITE_GOOGLE_CLIENT_ID at build time.
   */
  googleClientId:
    (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim() || EXISTING_GOOGLE_CLIENT_ID,
};

export function isGoogleSignInConfigured(): boolean {
  return publicEnv.googleClientId.length > 0;
}
