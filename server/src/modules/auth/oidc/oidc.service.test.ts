import { BadRequestException, Logger, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import { OidcErrorCode, Permission } from '@bookorbit/types';

import { OidcCallbackDto } from '../dto/oidc-callback.dto';
import { OidcService } from './oidc.service';

const APP_URL = 'http://localhost:6263';
const VALID_REDIRECT_URI = `${APP_URL}/oauth2-callback`;
const NATIVE_REDIRECT_URI = 'com.enve.library://oauth2-callback';

const PROVIDER = {
  id: 1,
  slug: 'keycloak',
  displayName: 'Keycloak',
  enabled: true,
  issuerUri: 'https://issuer.example',
  clientId: 'client-id',
  clientSecret: 'client-secret',
  scopes: 'openid profile email',
  iconUrl: null,
  claimMapping: { username: 'preferred_username', name: 'name', email: 'email', groups: 'groups' },
  autoProvision: { enabled: false, allowLocalLinking: false, defaultPermissionNames: [] },
  displayOrder: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const AUTO_PROVIDER = {
  ...PROVIDER,
  autoProvision: { enabled: true, allowLocalLinking: true, defaultPermissionNames: [Permission.LibraryDownload] },
};

function makeService() {
  const providerService = {
    findBySlugOrFail: vi.fn().mockResolvedValue(PROVIDER),
    findByIdOrFail: vi.fn().mockResolvedValue(PROVIDER),
    findByIssuerUri: vi.fn().mockResolvedValue(PROVIDER),
  };
  const discovery = {
    getDiscoveryDoc: vi.fn().mockResolvedValue({
      issuer: 'https://issuer.example',
      authorizationEndpoint: 'https://issuer.example/auth',
      tokenEndpoint: 'https://issuer.example/token',
      jwksUri: 'https://issuer.example/jwks',
    }),
  };
  const tokenClient = {
    exchangeCode: vi.fn().mockResolvedValue({ idToken: 'id-token', accessToken: 'access-token' }),
    fetchUserInfo: vi.fn().mockResolvedValue({}),
  };
  const tokenValidator = {
    validateIdToken: vi.fn().mockResolvedValue({ sub: 'sub-1' }),
  };
  const claimExtractor = {
    extract: vi.fn().mockReturnValue({ subject: 'sub-1', username: 'u1', name: 'User One', email: 'u1@example.com', groups: [] }),
  };
  const stateService = {
    generate: vi.fn().mockResolvedValue('state-token'),
    validateAndConsume: vi.fn().mockResolvedValue({ valid: true, providerId: 1 }),
  };

  const groupMapping = {
    syncUserGroups: vi.fn().mockResolvedValue(undefined),
    removeProviderGrants: vi.fn().mockResolvedValue(undefined),
  };
  const backchannelLogout = {
    handleLogout: vi.fn().mockResolvedValue(undefined),
  };
  const identityRepo = {
    findByProviderAndSubject: vi.fn().mockResolvedValue(null),
    findByIssuerAndSubject: vi.fn().mockResolvedValue(null),
    findByUser: vi.fn().mockResolvedValue([]),
    findByUserAndProvider: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue({ id: 1 }),
    remove: vi.fn().mockResolvedValue({ id: 1 }),
    countByUser: vi.fn().mockResolvedValue(1),
  };
  const userService = {
    findById: vi.fn(),
    findByUsernameExact: vi.fn(),
    linkOidcIdentity: vi.fn(),
    findPasswordHashById: vi.fn(),
    createOidcUser: vi.fn(),
    setPermissionsDirectly: vi.fn(),
  };
  const authService = {
    issueTokensForUser: vi.fn().mockResolvedValue({ accessToken: 'token', user: {} }),
  };
  const auditEvents = {
    emit: vi.fn(),
  };
  const appConfiguration = { appUrl: APP_URL, nativeRedirectUri: NATIVE_REDIRECT_URI };
  const authenticationPolicy = {
    isPasswordLoginEnabled: vi.fn().mockReturnValue(true),
  };

  const service = new OidcService(
    providerService as never,
    discovery as never,
    tokenClient as never,
    tokenValidator as never,
    claimExtractor as never,
    stateService as never,
    groupMapping as never,
    backchannelLogout as never,
    identityRepo as never,
    userService as never,
    authService as never,
    auditEvents as never,
    appConfiguration as never,
    authenticationPolicy as never,
  );

  return {
    service,
    providerService,
    claimExtractor,
    userService,
    authService,
    stateService,
    auditEvents,
    discovery,
    tokenClient,
    tokenValidator,
    identityRepo,
    groupMapping,
    authenticationPolicy,
  };
}

const BASE_CALLBACK = {
  code: 'code',
  codeVerifier: 'verifier',
  redirectUri: VALID_REDIRECT_URI,
  nonce: 'nonce',
  state: 'state',
};

describe('OidcService', () => {
  describe('generateState', () => {
    it('throws when provider is disabled', async () => {
      const { service, providerService } = makeService();
      providerService.findBySlugOrFail.mockResolvedValue({ ...PROVIDER, enabled: false });
      await expect(service.generateState('keycloak')).rejects.toThrow(UnauthorizedException);
    });

    it('returns state and authorizationEndpoint', async () => {
      const { service } = makeService();
      const result = await service.generateState('keycloak');
      expect(result).toMatchObject({ state: 'state-token', authorizationEndpoint: 'https://issuer.example/auth' });
    });
  });

  describe('generateLinkState', () => {
    it('generates state with link mode meta', async () => {
      const { service, stateService } = makeService();
      stateService.generate.mockResolvedValue('link-state');
      const result = await service.generateLinkState(42, 'keycloak');
      expect(stateService.generate).toHaveBeenCalledWith(1, { mode: 'link', userId: 42 });
      expect(result.state).toBe('link-state');
    });

    it('throws when already linked to provider', async () => {
      const { service, identityRepo } = makeService();
      identityRepo.findByUserAndProvider.mockResolvedValue({ id: 1 });
      await expect(service.generateLinkState(42, 'keycloak')).rejects.toThrow(BadRequestException);
    });
  });

  describe('generatePreviewState', () => {
    it('generates state with preview mode meta', async () => {
      const { service, stateService } = makeService();
      stateService.generate.mockResolvedValue('preview-state');
      const result = await service.generatePreviewState('keycloak');
      expect(stateService.generate).toHaveBeenCalledWith(1, { mode: 'preview' });
      expect(result.state).toBe('preview-state');
    });
  });

  describe('handleCallback', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('rejects callback when state is invalid', async () => {
      const { service, stateService } = makeService();
      stateService.validateAndConsume.mockResolvedValue({ valid: false });
      await expect(service.handleCallback(BASE_CALLBACK, {} as never)).rejects.toThrow(UnauthorizedException);
    });

    it('rejects callback when redirectUri does not match allowed app URL', async () => {
      const { service } = makeService();
      await expect(service.handleCallback({ ...BASE_CALLBACK, redirectUri: 'https://evil.example/callback' }, {} as never)).rejects.toThrow(
        BadRequestException,
      );
    });

    it.each(['iOS', 'Android'])('accepts a long authorization code for the Enve %s callback', async (deviceLabel) => {
      const { service, identityRepo, userService, authService, tokenClient } = makeService();
      const user = { id: 5, username: 'u1', active: true, permissions: [] };
      identityRepo.findByProviderAndSubject.mockResolvedValue({ userId: 5 });
      userService.findById.mockResolvedValue(user);
      authService.issueTokensForUser.mockResolvedValue({ accessToken: 'at', refreshToken: 'rt', user });

      const code = 'c'.repeat(3000);
      const callback = { ...BASE_CALLBACK, code, redirectUri: NATIVE_REDIRECT_URI, clientKind: 'native' as const, deviceLabel };
      const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
      const dto = await pipe.transform(callback, { type: 'body', metatype: OidcCallbackDto });
      const reply = {} as never;
      const result = await service.handleCallback(dto, reply);
      expect(tokenClient.exchangeCode).toHaveBeenCalledWith(expect.objectContaining({ code, redirectUri: NATIVE_REDIRECT_URI }));
      expect(authService.issueTokensForUser).toHaveBeenCalledWith(
        5,
        reply,
        'oidc',
        callback,
        expect.objectContaining({ providerId: expect.any(Number), oidcIssuer: expect.any(String), oidcSubject: expect.any(String) }),
      );

      expect(result).toMatchObject({ mode: 'login', accessToken: 'at', refreshToken: 'rt' });
    });

    it('rejects a private-use scheme that is not the configured native redirect URI', async () => {
      const { service } = makeService();
      await expect(service.handleCallback({ ...BASE_CALLBACK, redirectUri: 'evil://oauth2-callback' }, {} as never)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('rejects callback when extracted subject is missing', async () => {
      const { service, claimExtractor } = makeService();
      claimExtractor.extract.mockReturnValue({ subject: '', username: 'u1', name: 'User One', email: 'u1@example.com', groups: [] });
      await expect(service.handleCallback(BASE_CALLBACK, {} as never)).rejects.toThrow(UnauthorizedException);
    });

    it('returns login mode response for existing identity', async () => {
      const { service, identityRepo, userService, authService } = makeService();
      const user = { id: 5, username: 'u1', active: true, permissions: [] };
      identityRepo.findByProviderAndSubject.mockResolvedValue({ userId: 5 });
      userService.findById.mockResolvedValue(user);
      authService.issueTokensForUser.mockResolvedValue({ accessToken: 'at', user: { id: 5 } });

      const result = await service.handleCallback(BASE_CALLBACK, {} as never);
      expect(result).toMatchObject({ mode: 'login', accessToken: 'at' });
    });

    it.each(['matching username', 'existing identity'])('prevents shared account sign-in via %s before account changes', async (match) => {
      const { service, identityRepo, providerService, userService, groupMapping, authService, auditEvents } = makeService();
      const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      providerService.findByIdOrFail.mockResolvedValue(AUTO_PROVIDER);
      const user = { id: 5, username: 'u1', active: true, provisioningMethod: 'shared' };
      if (match === 'existing identity') {
        identityRepo.findByProviderAndSubject.mockResolvedValue({ userId: user.id });
        userService.findById.mockResolvedValue(user);
      } else {
        userService.findByUsernameExact.mockResolvedValue(user);
      }

      await expect(service.handleCallback(BASE_CALLBACK, {} as never)).rejects.toMatchObject({
        status: 401,
        response: {
          errorCode: OidcErrorCode.USER_NOT_PROVISIONED,
          message: 'Your account has not been set up. Contact your administrator for access.',
        },
      });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/providerId=1 userId=5 .*shared account requires a magic link/));
      expect(identityRepo.create).not.toHaveBeenCalled();
      expect(userService.linkOidcIdentity).not.toHaveBeenCalled();
      expect(userService.createOidcUser).not.toHaveBeenCalled();
      expect(userService.setPermissionsDirectly).not.toHaveBeenCalled();
      expect(groupMapping.syncUserGroups).not.toHaveBeenCalled();
      expect(authService.issueTokensForUser).not.toHaveBeenCalled();
      expect(auditEvents.emit).not.toHaveBeenCalled();
    });

    it('auto-links a local account and syncs groups without replacing its permissions', async () => {
      const { service, identityRepo, providerService, userService, groupMapping } = makeService();
      providerService.findByIdOrFail.mockResolvedValue(AUTO_PROVIDER);
      const user = { id: 5, username: 'u1', active: true, provisioningMethod: 'local' };
      userService.findByUsernameExact.mockResolvedValue(user);
      identityRepo.findByProviderAndSubject.mockResolvedValueOnce(null).mockResolvedValueOnce({ userId: user.id });
      userService.findById.mockResolvedValue(user);

      await expect(service.handleCallback(BASE_CALLBACK, {} as never)).resolves.toMatchObject({ mode: 'login' });
      expect(identityRepo.create).toHaveBeenCalledWith(expect.objectContaining({ userId: 5, providerId: 1, oidcSubject: 'sub-1' }));
      expect(userService.setPermissionsDirectly).not.toHaveBeenCalled();
      expect(groupMapping.syncUserGroups).toHaveBeenCalledWith(5, 1, []);
    });

    it('grants default permissions to a newly provisioned OIDC account', async () => {
      const { service, providerService, userService, groupMapping } = makeService();
      providerService.findByIdOrFail.mockResolvedValue(AUTO_PROVIDER);
      userService.createOidcUser.mockResolvedValue({ id: 5 });
      userService.findById.mockResolvedValue({ id: 5, username: 'u1', active: true, provisioningMethod: 'oidc' });

      await expect(service.handleCallback(BASE_CALLBACK, {} as never)).resolves.toMatchObject({ mode: 'login' });
      expect(userService.setPermissionsDirectly).toHaveBeenCalledWith(5, [Permission.LibraryDownload]);
      expect(groupMapping.syncUserGroups).toHaveBeenCalledWith(5, 1, []);
    });

    it('preserves existing permissions when another sign-in links the identity first', async () => {
      const { service, identityRepo, providerService, userService, groupMapping } = makeService();
      providerService.findByIdOrFail.mockResolvedValue(AUTO_PROVIDER);
      userService.createOidcUser.mockResolvedValue({ id: 5 });
      identityRepo.create.mockRejectedValue({ code: '23505' });
      identityRepo.findByProviderAndSubject.mockResolvedValueOnce(null).mockResolvedValueOnce({ userId: 7 });
      userService.findById.mockResolvedValue({ id: 7, username: 'u1', active: true, provisioningMethod: 'oidc' });

      await expect(service.handleCallback(BASE_CALLBACK, {} as never)).resolves.toMatchObject({ mode: 'login' });
      expect(userService.setPermissionsDirectly).not.toHaveBeenCalled();
      expect(groupMapping.syncUserGroups).toHaveBeenCalledWith(7, 1, []);
    });

    it('returns preview mode response with raw+mapped claims', async () => {
      const { service, stateService, claimExtractor, tokenValidator } = makeService();
      stateService.validateAndConsume.mockResolvedValue({ valid: true, providerId: 1, meta: { mode: 'preview' } });
      tokenValidator.validateIdToken.mockResolvedValue({ sub: 'sub-1', email: 'u1@example.com' });
      claimExtractor.extract.mockReturnValue({ subject: 'sub-1', username: 'u1', name: 'User One', email: 'u1@example.com', groups: ['g1'] });

      const result = await service.handleCallback(BASE_CALLBACK, {} as never);
      expect(result).toMatchObject({ mode: 'preview', claims: { mapped: { username: 'u1', email: 'u1@example.com' } } });
    });

    it('returns link mode response and creates identity', async () => {
      const { service, stateService, identityRepo, auditEvents } = makeService();
      stateService.validateAndConsume.mockResolvedValue({ valid: true, providerId: 1, meta: { mode: 'link', userId: 42 } });

      const result = await service.handleCallback(BASE_CALLBACK, {} as never);
      expect(result).toMatchObject({ mode: 'link', linked: true });
      expect(identityRepo.create).toHaveBeenCalled();
      expect(auditEvents.emit).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ action: 'auth.oidc.identity_linked' }));
    });

    it('rejects inactive user', async () => {
      const { service, identityRepo, userService } = makeService();
      identityRepo.findByProviderAndSubject.mockResolvedValue({ userId: 5 });
      userService.findById.mockResolvedValue({ id: 5, username: 'u1', active: false, permissions: [] });
      await expect(service.handleCallback(BASE_CALLBACK, {} as never)).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('getLinkedIdentities', () => {
    it('delegates to identityRepo.findByUser', async () => {
      const { service, identityRepo } = makeService();
      const identities = [{ id: 1, providerId: 1, oidcSubject: 'sub-1' }];
      identityRepo.findByUser.mockResolvedValue(identities);
      const result = await service.getLinkedIdentities(5);
      expect(identityRepo.findByUser).toHaveBeenCalledWith(5);
      expect(result).toEqual(identities);
    });
  });

  describe('unlinkIdentity', () => {
    it('lets an OIDC-authenticated session unlink without sending a password', async () => {
      const { service, userService, identityRepo } = makeService();
      userService.findById.mockResolvedValue({ id: 5, provisioningMethod: 'local' });
      identityRepo.findByUserAndProvider.mockResolvedValue({ id: 1, oidcSubject: 'sub-1', oidcIssuer: 'https://issuer.example' });

      await service.unlinkIdentity(5, 1, undefined, 'oidc');

      expect(userService.findPasswordHashById).not.toHaveBeenCalled();
      expect(identityRepo.remove).toHaveBeenCalledWith(5, 1);
    });

    it('lets an SSO-only session unlink without a password but leaves final-method checks to the repository', async () => {
      const { service, userService, identityRepo, authenticationPolicy } = makeService();
      authenticationPolicy.isPasswordLoginEnabled.mockReturnValue(false);
      userService.findById.mockResolvedValue({ id: 5, provisioningMethod: 'local' });
      identityRepo.findByUserAndProvider.mockResolvedValue({ id: 1, oidcSubject: 'sub-1', oidcIssuer: 'https://issuer.example' });

      await service.unlinkIdentity(5, 1, undefined, 'magic_link');

      expect(userService.findPasswordHashById).not.toHaveBeenCalled();
      expect(identityRepo.remove).toHaveBeenCalledWith(5, 1);
    });

    it('throws BadRequestException when password is incorrect', async () => {
      const { service, userService } = makeService();
      const bcrypt = await import('bcryptjs');
      const hash = await bcrypt.hash('correct-password', 4);
      userService.findPasswordHashById.mockResolvedValue(hash);

      await expect(service.unlinkIdentity(5, 1, 'wrong-password')).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when user not found', async () => {
      const { service, userService } = makeService();
      userService.findPasswordHashById.mockResolvedValue(null);

      await expect(service.unlinkIdentity(99, 1, 'any-password')).rejects.toThrow(BadRequestException);
    });

    it('unlinks identity on correct password and emits OidcIdentityUnlinked', async () => {
      const { service, userService, identityRepo, auditEvents } = makeService();
      const bcrypt = await import('bcryptjs');
      const hash = await bcrypt.hash('correct-password', 4);
      userService.findPasswordHashById.mockResolvedValue(hash);
      userService.findById.mockResolvedValue({ id: 5, provisioningMethod: 'local' });
      identityRepo.findByUserAndProvider.mockResolvedValue({ id: 1, oidcSubject: 'sub-1', oidcIssuer: 'https://issuer.example' });

      await service.unlinkIdentity(5, 1, 'correct-password');
      expect(identityRepo.remove).toHaveBeenCalledWith(5, 1);
      expect(auditEvents.emit).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ action: 'auth.oidc.identity_unlinked' }));
    });
  });
});
