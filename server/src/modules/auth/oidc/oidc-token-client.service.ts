import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';

export interface TokenResponse {
  accessToken: string;
  idToken: string;
  refreshToken?: string;
  expiresIn?: number;
}

interface TokenEndpointResponse {
  access_token: string;
  id_token: string;
  refresh_token?: string;
  expires_in?: number;
}

@Injectable()
export class OidcTokenClientService {
  private readonly logger = new Logger(OidcTokenClientService.name);
  private readonly tokenExchangeTimeoutMs: number;

  constructor(private readonly configService: ConfigService) {
    this.tokenExchangeTimeoutMs = this.configService.get<number>('oidcRuntime.tokenExchangeTimeoutMs') ?? 10_000;
  }

  async exchangeCode(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    tokenEndpoint: string;
    clientId: string;
    clientSecret: string;
  }): Promise<TokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      code_verifier: params.codeVerifier,
      redirect_uri: params.redirectUri,
      client_id: params.clientId,
    });

    // Some providers treat even an empty secret as client_secret_post.
    if (params.clientSecret) {
      body.set('client_secret', params.clientSecret);
    }

    const data = await this.requestJson<TokenEndpointResponse>('token_exchange', params.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(this.tokenExchangeTimeoutMs),
    });

    return {
      accessToken: data.access_token,
      idToken: data.id_token,
      refreshToken: data.refresh_token,
      expiresIn: data.expires_in,
    };
  }

  fetchUserInfo(userinfoEndpoint: string, accessToken: string): Promise<Record<string, unknown>> {
    return this.requestJson('userinfo', userinfoEndpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
  }

  private async requestJson<T>(operation: 'token_exchange' | 'userinfo', endpoint: string, options: RequestInit): Promise<T> {
    const startedAt = Date.now();
    let status: number | undefined;
    let reason = 'provider returned an error';
    try {
      const response = await fetch(endpoint, options);
      status = response.status;
      if (response.ok) return (await response.json()) as T;
      await response.body?.cancel();
    } catch (error) {
      reason = error instanceof SyntaxError ? 'invalid JSON response' : 'request failed';
      if (options.signal?.aborted) reason = 'request timed out';
    }

    this.logger.warn(
      `[auth.oidc_${operation}] [fail] status=${status ?? 'none'} durationMs=${Date.now() - startedAt} errorClass=InternalServerErrorException error="${sanitizeLogValue(reason)}" - OIDC request failed`,
    );
    throw new InternalServerErrorException(
      operation === 'token_exchange' ? 'Token exchange with OIDC provider failed' : 'Failed to fetch OIDC userinfo',
    );
  }
}
