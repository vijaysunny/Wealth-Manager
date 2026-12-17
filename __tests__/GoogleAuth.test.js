let mockTokens = null;
const mockPrompt = jest.fn();
const mockRequest = jest.fn().mockImplementation((options) => ({
  codeVerifier: 'v',
  promptAsync: mockPrompt,
  options,
}));
const mockExchange = jest.fn();
const mockRefresh = jest.fn();
jest.mock('expo-auth-session', () => ({
  AuthRequest: mockRequest,
  ResponseType: { Code: 'code' },
  exchangeCodeAsync: mockExchange,
  refreshAsync: mockRefresh,
}));
jest.mock('expo-web-browser', () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => mockTokens,
  setItemAsync: async (k, v) => {
    mockTokens = v;
  },
  deleteItemAsync: async () => {
    mockTokens = null;
  },
}));
jest.mock('../data/Storage', () => ({
  __esModule: true,
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));

const GMAIL = 'https://www.googleapis.com/auth/gmail.readonly';
const DRIVE = 'https://www.googleapis.com/auth/drive.file';
let auth;
beforeAll(() => {
  process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID = 'test-client';
  auth = require('../utils/GoogleAuth');
});
afterAll(() => delete process.env.EXPO_PUBLIC_GOOGLE_CLIENT_ID);
beforeEach(() => {
  jest.clearAllMocks();
  mockTokens = null;
  mockPrompt.mockResolvedValue({ type: 'success', params: { code: 'c' } });
});
const granted = (scope) =>
  mockExchange.mockResolvedValueOnce({
    accessToken: 'a',
    refreshToken: 'r',
    issuedAt: Date.now() / 1000,
    expiresIn: 3600,
    scope,
  });

test('adding Drive keeps Gmail: the request asks for both and include_granted_scopes', async () => {
  granted(`openid email ${GMAIL}`);
  expect(await auth.signInWithGoogle([GMAIL])).toEqual({ success: true });
  granted(`openid email ${GMAIL} ${DRIVE}`);
  expect(await auth.signInWithGoogle([DRIVE])).toEqual({ success: true });
  const second = mockRequest.mock.calls[1][0];
  expect(second.scopes).toEqual(expect.arrayContaining(['openid', 'email', GMAIL, DRIVE]));
  expect(second.extraParams).toMatchObject({ include_granted_scopes: 'true', access_type: 'offline' });
  expect(second.redirectUri).toBe('com.vijay.wealthmanager:/oauthredirect');
  expect(await auth.hasScope(GMAIL)).toBe(true);
  expect(await auth.hasScope(DRIVE)).toBe(true);
});

test('unticking Drive on the consent screen is reported', async () => {
  granted(`openid email ${GMAIL}`);
  expect(await auth.signInWithGoogle([DRIVE])).toEqual({ success: false, error: 'scope_denied' });
  expect(await auth.hasScope(DRIVE)).toBe(false);
});

test('a sign-in saved before scopes were recorded counts as Gmail only', async () => {
  mockTokens = JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600000 });
  expect(await auth.hasScope(GMAIL)).toBe(true);
  expect(await auth.hasScope(DRIVE)).toBe(false);
});

test('a refresh without scope keeps the granted scopes', async () => {
  granted(`openid email ${DRIVE}`);
  await auth.signInWithGoogle([DRIVE]);
  mockTokens = JSON.stringify({ ...JSON.parse(mockTokens), expiresAt: 0 });
  mockRefresh.mockResolvedValueOnce({ accessToken: 'b', issuedAt: Date.now() / 1000, expiresIn: 3600 });
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200 });
  await auth.googleFetch('https://example.test/x', { method: 'POST', headers: { A: '1' } });
  expect(global.fetch).toHaveBeenCalledWith('https://example.test/x', {
    method: 'POST',
    headers: { A: '1', Authorization: 'Bearer b' },
  });
  expect(await auth.hasScope(DRIVE)).toBe(true);
});

test('cancelled sign-in, missing client and reconnect errors', async () => {
  mockPrompt.mockResolvedValueOnce({ type: 'cancel' });
  expect(await auth.signInWithGoogle([DRIVE])).toEqual({ success: false, error: 'cancel' });
  expect(auth.needsReconnect(new Error('token_expired'))).toBe(true);
  expect(auth.needsReconnect('Google Drive error 500')).toBe(false);
  await expect(auth.googleFetch('https://example.test')).rejects.toThrow('not_authenticated');
});

test('after the 7-day expiry one reconnect asks for Gmail and Drive together', async () => {
  granted(`openid email ${GMAIL} ${DRIVE}`);
  await auth.signInWithGoogle([GMAIL, DRIVE]);
  mockTokens = JSON.stringify({ ...JSON.parse(mockTokens), expiresAt: 0 });
  mockRefresh.mockRejectedValueOnce(Object.assign(new Error('expired'), { code: 'invalid_grant' }));
  global.fetch = jest.fn();
  await expect(auth.googleFetch('https://example.test/x')).rejects.toThrow('token_expired');
  // signed out: nothing works until reconnect, no token kept
  expect(await auth.isGoogleConnected()).toBe(false);
  expect(await auth.hasScope(GMAIL)).toBe(false);
  expect(JSON.parse(mockTokens)).toEqual({ scopes: ['openid', 'email', GMAIL, DRIVE], expired: true });
  // reconnect from Gmail only: the request still includes Drive
  granted(`openid email ${GMAIL} ${DRIVE}`);
  expect(await auth.signInWithGoogle([GMAIL])).toEqual({ success: true });
  expect(mockRequest.mock.calls.at(-1)[0].scopes).toEqual(expect.arrayContaining([GMAIL, DRIVE]));
  expect(await auth.hasScope(DRIVE)).toBe(true);
  // signing out forgets the scopes too
  await auth.signOutGoogle();
  expect(mockTokens).toBeNull();
});
