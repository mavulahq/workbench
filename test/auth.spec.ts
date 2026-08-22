import { UnauthorizedException } from '@nestjs/common';
import { ServiceTokenService } from '../src/auth/service-token.service';
import { AccessTokenGuard, loadJose } from '../src/auth/access-token.guard';
import { METRICS_ROUTE } from '../src/auth/metrics.decorator';
import { PUBLIC_ROUTE } from '../src/auth/public.decorator';

describe('ServiceTokenService', () => {
  it('uses private_key_jwt and caches a short-lived token per tenant', async () => {
    const { exportJWK, generateKeyPair } = await loadJose();
    const { privateKey } = await generateKeyPair('PS256', { modulusLength: 2048, extractable: true });
    const jwk = await exportJWK(privateKey);
    process.env.OIDC_TOKEN_ENDPOINT = 'https://identity.mavula.io/token';
    process.env.WORKBENCH_OIDC_CLIENT_ID = 'workbench-service';
    process.env.WORKBENCH_PRIVATE_JWK_JSON = JSON.stringify({
      ...jwk,
      alg: 'PS256',
      kid: 'workbench-test',
      use: 'sig',
    });
    process.env.LEDGER_CORE_AUDIENCE = 'urn:mavula:ledger-core';
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'signed-access-token', expires_in: 300 }),
    } as any);
    const service = new ServiceTokenService();
    await expect(service.forTenant('tenant-1')).resolves.toBe('signed-access-token');
    await expect(service.forTenant('tenant-1')).resolves.toBe('signed-access-token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = fetchMock.mock.calls[0][1]!;
    const body = request.body as URLSearchParams;
    expect(body.get('grant_type')).toBe('client_credentials');
    expect(body.get('tenant_id')).toBe('tenant-1');
    expect(body.get('resource')).toBe('urn:mavula:ledger-core');
    expect(body.get('client_assertion')).toBeTruthy();
    fetchMock.mockRestore();
  });
});

describe('AccessTokenGuard metrics scrape', () => {
  const previousToken = process.env.WORKBENCH_METRICS_TOKEN;

  beforeAll(() => {
    process.env.OIDC_ISSUER = 'https://identity.mavula.io';
    process.env.OIDC_AUDIENCE = 'urn:mavula:workbench';
    process.env.OIDC_JWKS_URI = 'https://identity.mavula.io/jwks';
    process.env.WORKBENCH_METRICS_TOKEN = 'scrape-token';
  });

  afterAll(() => {
    if (previousToken === undefined) delete process.env.WORKBENCH_METRICS_TOKEN;
    else process.env.WORKBENCH_METRICS_TOKEN = previousToken;
  });

  function guard(isMetrics = true, isPublic = false) {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) => {
        if (key === PUBLIC_ROUTE) return isPublic;
        if (key === METRICS_ROUTE) return isMetrics;
        return undefined;
      }),
    };
    return new AccessTokenGuard(reflector as any);
  }

  function context(authorization?: string) {
    const request = { headers: authorization ? { authorization } : {}, identity: undefined, tenantId: undefined };
    return {
      request,
      ctx: {
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({ getRequest: () => request }),
      } as any,
    };
  }

  it('accepts the configured metrics scrape token', async () => {
    const { request, ctx } = context('Bearer scrape-token');
    await expect(guard().canActivate(ctx)).resolves.toBe(true);
    expect(request.identity).toMatchObject({ permissions: ['observability.read'] });
  });

  it('rejects unauthenticated metrics scrapes', async () => {
    const { ctx } = context();
    await expect(guard().canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a non-matching bearer token on metrics', async () => {
    const { ctx } = context('Bearer wrong-token');
    await expect(guard().canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('still allows public health without a token', async () => {
    const { ctx } = context();
    await expect(guard(false, true).canActivate(ctx)).resolves.toBe(true);
  });

  it('does not treat a scrape token as a tenant access token', async () => {
    const { ctx } = context('Bearer scrape-token');
    await expect(guard(false, false).canActivate(ctx)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
