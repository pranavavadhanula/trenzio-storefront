export function createGoogleOAuthState(
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  cryptoProvider?: Crypto
): string;

export function consumeGoogleOAuthState(
  returnedState: string | null,
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): boolean;

export function buildGoogleOAuthRedirectUrl(options: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string;
