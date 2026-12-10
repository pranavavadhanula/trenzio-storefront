const OAUTH_STATE_KEY = 'trevori_google_oauth_state';

export function createGoogleOAuthState(storage = window.sessionStorage, cryptoProvider = window.crypto) {
  const bytes = new Uint8Array(32);
  cryptoProvider.getRandomValues(bytes);
  const state = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  storage.setItem(OAUTH_STATE_KEY, state);
  return state;
}

export function consumeGoogleOAuthState(returnedState, storage) {
  let expectedState;
  try {
    const stateStorage = storage || window.sessionStorage;
    expectedState = stateStorage.getItem(OAUTH_STATE_KEY);
    stateStorage.removeItem(OAUTH_STATE_KEY);
  } catch {
    return false;
  }
  if (!returnedState || !expectedState || returnedState.length !== expectedState.length) return false;

  let difference = 0;
  for (let index = 0; index < expectedState.length; index += 1) {
    difference |= expectedState.charCodeAt(index) ^ returnedState.charCodeAt(index);
  }
  return difference === 0;
}

export function buildGoogleOAuthRedirectUrl({ clientId, redirectUri, state }) {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'token');
  url.searchParams.set('scope', 'email profile openid');
  url.searchParams.set('prompt', 'select_account');
  url.searchParams.set('state', state);
  return url.toString();
}
