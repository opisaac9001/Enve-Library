import { isAllowedRedirectUri } from './redirect-uri';

const POLICY = {
  appUrl: 'http://localhost:6263',
  nativeRedirectUri: 'com.enve.library://oauth2-callback',
};

describe('isAllowedRedirectUri', () => {
  describe('web redirect URI', () => {
    it('accepts the exact web callback', () => {
      expect(isAllowedRedirectUri('http://localhost:6263/oauth2-callback', POLICY)).toBe(true);
    });

    it('accepts a web callback carrying a query string', () => {
      expect(isAllowedRedirectUri('http://localhost:6263/oauth2-callback?redirect=/library', POLICY)).toBe(true);
    });

    it('tolerates a trailing slash on the configured app URL', () => {
      expect(isAllowedRedirectUri('http://localhost:6263/oauth2-callback', { ...POLICY, appUrl: 'http://localhost:6263/' })).toBe(true);
    });

    it('rejects a different origin', () => {
      expect(isAllowedRedirectUri('https://evil.example/oauth2-callback', POLICY)).toBe(false);
    });

    it('rejects a different path on the right origin', () => {
      expect(isAllowedRedirectUri('http://localhost:6263/somewhere-else', POLICY)).toBe(false);
    });

    it('rejects embedded credentials on the web callback', () => {
      expect(isAllowedRedirectUri('http://other@localhost:6263/oauth2-callback', POLICY)).toBe(false);
    });
  });

  describe('native redirect URI', () => {
    it('accepts the configured private-use scheme', () => {
      expect(isAllowedRedirectUri('com.enve.library://oauth2-callback', POLICY)).toBe(true);
    });

    it.each([
      'bookorbit://oauth2-callback',
      'other://oauth2-callback',
      'com.enve.library://other',
      'com.enve.library://oauth2-callback.example',
      'com.enve.library://oauth2-callback/',
      'com.enve.library://oauth2-callback/other',
      'com.enve.library://oauth2-callback?next=/library',
      'com.enve.library://oauth2-callback#fragment',
    ])('rejects a non-matching native callback %s', (candidate) => {
      expect(isAllowedRedirectUri(candidate, POLICY)).toBe(false);
    });

    it('honours a reconfigured native scheme', () => {
      const policy = { ...POLICY, nativeRedirectUri: 'myfork://cb' };
      expect(isAllowedRedirectUri('myfork://cb', policy)).toBe(true);
      expect(isAllowedRedirectUri('com.enve.library://oauth2-callback', policy)).toBe(false);
    });
  });

  it('rejects unparseable junk', () => {
    expect(isAllowedRedirectUri('', POLICY)).toBe(false);
    expect(isAllowedRedirectUri('not a uri', POLICY)).toBe(false);
  });
});
