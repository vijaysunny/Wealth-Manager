/**
 * GoogleAuth.js - one Google sign-in shared by Gmail sync and Drive backup.
 * Android OAuth client + PKCE, no client secret. Tokens live in SecureStore (key kept from the
 * Gmail-only version so existing sign-ins carry over). Each feature asks for its own scope;
 * signing in again keeps the scopes already granted (include_granted_scopes).
 *
 * While the Google project is in "Testing", Google expires the refresh token after 7 days:
 * refresh then fails with invalid_grant and callers get 'token_expired' (reconnect needed). The
 * granted scopes are kept through that, so one reconnect brings back Gmail and Drive together.
 * Signing out forgets everything.
 */
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '../data/Storage';

WebBrowser.maybeCompleteAuthSession();

export const TOKEN_KEY = 'gmail_oauth_credentials';
export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const BASE_SCOPES = ['openid', 'email'];
// Android OAuth client: Google redirects to the package name as a custom scheme (needs
// 'Enable custom URI scheme' on the client). Registered in app.json `scheme`.
export const GOOGLE_REDIRECT_URI = 'com.vijay.wealthmanager:/oauthredirect';
const discovery = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
};
const clientId = () => process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID || '';
export const isGoogleConfigured = () => !!clientId();

let refreshing;

const load = async () => {
  await AsyncStorage.removeItem('gmail_oauth_token'); // pre-SecureStore leftover
  const raw = await SecureStore.getItemAsync(TOKEN_KEY);
  return raw ? JSON.parse(raw) : null;
};

const splitScopes = (s) => (s ? String(s).split(/\s+/).filter(Boolean) : []);

const store = async (response, previous = {}) => {
  const tokens = {
    accessToken: response.accessToken,
    refreshToken: response.refreshToken || previous.refreshToken,
    expiresAt: (response.issuedAt || Date.now() / 1000) * 1000 + (response.expiresIn || 3600) * 1000,
    // Refresh responses may omit `scope`; keep what was granted before.
    scopes: response.scope ? splitScopes(response.scope) : previous.scopes,
  };
  if (!tokens.refreshToken)
    throw new Error('No refresh token returned. Revoke Google app access and reconnect.');
  await SecureStore.setItemAsync(TOKEN_KEY, JSON.stringify(tokens));
  return tokens;
};

/** Granted scopes; a sign-in saved before scopes were recorded was Gmail-only. */
export const grantedScopes = async () => {
  const tokens = await load();
  if (!tokens?.refreshToken) return [];
  return tokens.scopes || [...BASE_SCOPES, GMAIL_SCOPE];
};
export const isGoogleConnected = async () => !!(await load())?.refreshToken;
export const hasScope = async (scope) => (await grantedScopes()).includes(scope);

/** Sign in (or add a scope to the existing sign-in). Returns { success, error? }. */
export const signInWithGoogle = async (wanted = []) => {
  if (!clientId()) return { success: false, error: 'not_configured' };
  try {
    const previous = (await load()) || {};
    const scopes = [...new Set([...BASE_SCOPES, ...(previous.scopes || []), ...wanted])];
    const request = new AuthSession.AuthRequest({
      clientId: clientId(),
      redirectUri: GOOGLE_REDIRECT_URI,
      responseType: AuthSession.ResponseType.Code,
      usePKCE: true,
      scopes,
      extraParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
    });
    const result = await request.promptAsync(discovery);
    if (result.type !== 'success' || !result.params.code) return { success: false, error: result.type };
    const tokens = await store(
      await AuthSession.exchangeCodeAsync(
        {
          clientId: clientId(),
          redirectUri: GOOGLE_REDIRECT_URI,
          code: result.params.code,
          extraParams: { code_verifier: request.codeVerifier },
        },
        discovery
      ),
      previous
    );
    // The consent screen lets the user untick a scope: report it instead of failing later.
    const missing = tokens.scopes ? wanted.filter((s) => !tokens.scopes.includes(s)) : [];
    if (missing.length) return { success: false, error: 'scope_denied' };
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
};

const refresh = () => {
  if (!refreshing)
    refreshing = (async () => {
      const previous = await load();
      if (!previous?.refreshToken) throw new Error('not_authenticated');
      try {
        return await store(
          await AuthSession.refreshAsync(
            { clientId: clientId(), refreshToken: previous.refreshToken },
            discovery
          ),
          previous
        );
      } catch (error) {
        if (error.code === 'invalid_grant') {
          // Drop the dead tokens but remember what was granted, so one reconnect (from Gmail or
          // from Drive) asks for every scope again instead of one sign-in per feature.
          await SecureStore.setItemAsync(
            TOKEN_KEY,
            JSON.stringify({ scopes: previous.scopes || [...BASE_SCOPES, GMAIL_SCOPE], expired: true })
          );
          throw new Error('token_expired');
        }
        throw error;
      }
    })().finally(() => {
      refreshing = null;
    });
  return refreshing;
};

export const getStoredToken = async () => (await load())?.accessToken || null;

/** Forget the sign-in on this phone and revoke it at Google (Gmail and Drive both stop). */
export const signOutGoogle = async () => {
  const tokens = await load();
  await SecureStore.deleteItemAsync(TOKEN_KEY);
  if (tokens) {
    try {
      await fetch(discovery.revocationEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `token=${encodeURIComponent(tokens.refreshToken || tokens.accessToken)}`,
      });
    } catch {
      /* local sign-out works offline */
    }
  }
};

/**
 * fetch() with a fresh access token; refreshes once on 401. Returns the Response.
 * Throws 'not_authenticated' / 'token_expired' when a reconnect is needed.
 */
export const googleFetch = async (url, init = {}) => {
  let tokens = await load();
  if (!tokens) throw new Error('not_authenticated');
  if (tokens.expiresAt <= Date.now() + 60000) tokens = await refresh();
  const send = (token) =>
    fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  let response = await send(tokens.accessToken);
  if (response.status === 401) response = await send((await refresh()).accessToken);
  if (response.status === 401) throw new Error('token_expired');
  return response;
};

/** True for errors that only a new sign-in fixes. */
export const needsReconnect = (error) =>
  ['token_expired', 'not_authenticated'].includes(error?.message || error);
