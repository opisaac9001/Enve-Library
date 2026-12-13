import { InternalServerErrorException, Logger } from '@nestjs/common';

import { OidcTokenClientService } from './oidc-token-client.service';

const CODE_PARAMS = {
  code: 'auth-code-123',
  codeVerifier: 'verifier-abc',
  redirectUri: 'https://app.example.com/callback',
  tokenEndpoint: 'https://idp.example.com/token',
  clientId: 'client-id',
  clientSecret: 'client-secret',
};

describe('OidcTokenClientService', () => {
  let service: OidcTokenClientService;
  let fetchMock: vi.Mock;

  beforeEach(() => {
    service = new OidcTokenClientService({ get: vi.fn().mockReturnValue(undefined) } as never);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe.each(['token_exchange', 'userinfo'])('%s diagnostics', (operation) => {
    function request() {
      return operation === 'token_exchange' ? service.exchangeCode(CODE_PARAMS) : service.fetchUserInfo('https://idp.example.com/userinfo', 'token');
    }

    it('discards failed response bodies and logs only safe diagnostics', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const response = new Response('sensitive-provider-body\nextra line', { status: 401 });
      fetchMock.mockResolvedValue(response);

      await expect(request()).rejects.toThrow(InternalServerErrorException);
      expect(response.bodyUsed).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`[auth.oidc_${operation}] [fail] status=401`));
      expect(JSON.stringify(warn.mock.calls)).not.toContain('sensitive-provider-body');
    });

    it('keeps network errors and malformed responses out of logs', async () => {
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      fetchMock.mockRejectedValueOnce(new Error('private-network-message')).mockResolvedValueOnce(new Response('private-response'));

      await expect(request()).rejects.toThrow(InternalServerErrorException);
      await expect(request()).rejects.toThrow(InternalServerErrorException);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('error="request failed"'));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('error="invalid JSON response"'));
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private-');
    });
  });

  describe('exchangeCode', () => {
    it('returns token response on success', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            access_token: 'access-token',
            id_token: 'id-token',
            refresh_token: 'refresh-token',
            expires_in: 3600,
          }),
      });

      const result = await service.exchangeCode(CODE_PARAMS);
      expect(result.accessToken).toBe('access-token');
      expect(result.idToken).toBe('id-token');
      expect(result.refreshToken).toBe('refresh-token');
      expect(result.expiresIn).toBe(3600);
    });

    it('sends correct grant_type and parameters', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ access_token: 'a', id_token: 'i' }),
      });

      await service.exchangeCode(CODE_PARAMS);

      const [url, options] = fetchMock.mock.calls[0];
      expect(url).toBe(CODE_PARAMS.tokenEndpoint);
      expect(options.method).toBe('POST');
      const body = options.body as string;
      expect(body).toContain('grant_type=authorization_code');
      expect(body).toContain(`code=${CODE_PARAMS.code}`);
      expect(body).toContain(`client_id=${CODE_PARAMS.clientId}`);
      expect(body).toContain(`client_secret=${CODE_PARAMS.clientSecret}`);
    });

    it('omits client_secret for public clients (empty secret)', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ access_token: 'a', id_token: 'i' }),
      });

      await service.exchangeCode({ ...CODE_PARAMS, clientSecret: '' });

      const body = fetchMock.mock.calls[0][1].body as string;
      expect(body).not.toContain('client_secret');
      expect(body).toContain(`client_id=${CODE_PARAMS.clientId}`);
    });

    it('handles missing optional fields in response', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ access_token: 'a', id_token: 'i' }),
      });

      const result = await service.exchangeCode(CODE_PARAMS);
      expect(result.refreshToken).toBeUndefined();
      expect(result.expiresIn).toBeUndefined();
    });
  });

  describe('fetchUserInfo', () => {
    it('returns parsed user info on success', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ sub: 'u1', email: 'user@example.com' }),
      });

      const result = await service.fetchUserInfo('https://idp.example.com/userinfo', 'access-token');
      expect(result.sub).toBe('u1');
      expect(result.email).toBe('user@example.com');
    });

    it('sends Authorization Bearer header', async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({}),
      });

      await service.fetchUserInfo('https://idp.example.com/userinfo', 'my-token');
      const options = fetchMock.mock.calls[0][1];
      expect(options.headers.Authorization).toBe('Bearer my-token');
    });
  });
});
