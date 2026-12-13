import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { OidcCallbackDto } from './oidc-callback.dto';

const callback = {
  codeVerifier: 'v'.repeat(43),
  redirectUri: 'https://library.example/oauth2-callback',
  nonce: 'nonce',
  state: 'state',
};

describe('OidcCallbackDto', () => {
  it.each([3000, 8192])('accepts a %i-character authorization code intact', async (length) => {
    const code = 'c'.repeat(length);
    const dto = plainToInstance(OidcCallbackDto, { ...callback, code });
    expect(await validate(dto)).toEqual([]);
    expect(dto.code).toBe(code);
  });

  it('rejects codes over 8192 characters', async () => {
    const dto = plainToInstance(OidcCallbackDto, { ...callback, code: 'c'.repeat(8193) });
    expect(await validate(dto)).toMatchObject([{ property: 'code', constraints: { maxLength: expect.any(String) } }]);
  });

  it('keeps the smaller limits for the verifier and redirect URI', async () => {
    const longValue = 'a'.repeat(3000);
    const dto = plainToInstance(OidcCallbackDto, { ...callback, code: longValue, codeVerifier: longValue, redirectUri: longValue });
    const errors = await validate(dto);
    expect(errors.map((error) => error.property).sort()).toEqual(['codeVerifier', 'redirectUri']);
  });
});
