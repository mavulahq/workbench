import { createServer, type Server } from 'node:http';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request = require('supertest');
import { AppModule } from '../src/app.module';
import { loadJose } from '../src/auth/access-token.guard';

describe('workbench jobs HTTP tenant boundary', () => {
  let app: INestApplication;
  let jwksServer: Server;
  let privateKey: CryptoKey;
  let jose: typeof import('jose');

  beforeAll(async () => {
    jose = await loadJose();
    const pair = await jose.generateKeyPair('PS256', { modulusLength: 2048, extractable: true });
    privateKey = pair.privateKey;
    const publicKey = await jose.exportJWK(pair.publicKey);
    jwksServer = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys: [{ ...publicKey, kid: 'jobs-http-test', alg: 'PS256', use: 'sig' }] }));
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', resolve));
    const address = jwksServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    process.env.WORKBENCH_QUEUE_BACKEND = 'memory';
    process.env.WORKBENCH_WORKER_ENABLED = 'false';
    process.env.WORKBENCH_SCHEDULER_ENABLED = 'false';
    process.env.WORKBENCH_QUEUES = 'payments,platform,legacy';
    process.env.LEDGER_CORE_URL = 'http://ledger-core.test';
    process.env.LEDGER_CORE_STATUS_ENABLED = 'false';
    process.env.WORKBENCH_PAYMENT_PROCESS_STORE = 'memory';
    process.env.WORKBENCH_LEGACY_BATCH_STORE = 'memory';
    process.env.OIDC_ISSUER = 'https://identity.mavula.io';
    process.env.OIDC_AUDIENCE = 'urn:mavula:workbench';
    process.env.OIDC_JWKS_URI = `http://127.0.0.1:${port}/jwks`;

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve, reject) => {
      jwksServer.close((error) => error ? reject(error) : resolve());
    });
  });

  it('returns HTTP 404 without a job record when tenant B reads tenant A job', async () => {
    const ownerToken = await accessToken('tenant_a', ['workbench.read', 'workbench.jobs.write']);
    const otherToken = await accessToken('tenant_b', ['workbench.read']);
    const created = await request(app.getHttpServer())
      .post('/api/jobs')
      .set('authorization', `Bearer ${ownerToken}`)
      .send({
        queue: 'payments',
        type: 'PAYMENT_CAPTURE',
        payload: {
          idempotency_key: 'idem_http_cross_tenant_get',
          correlation_id: 'corr_http_cross_tenant_get',
          rail: 'mpesa',
          amount: { currency: 'MZN', valueMinor: 15000 },
          payer: { accountRef: 'customer_http_a', phoneNumber: '+258841111111' },
          payee: { accountRef: 'merchant_http_a' },
          provider_reference: 'provider_http_cross_tenant_get',
        },
      })
      .expect(201);

    const job = created.body;
    expect(job).toMatchObject({ tenant_id: 'tenant_a', type: 'PAYMENT_CAPTURE' });
    expect(typeof job.id).toBe('string');

    const denied = await request(app.getHttpServer())
      .get(`/api/jobs/${job.id}`)
      .set('authorization', `Bearer ${otherToken}`)
      .expect(404);

    expect(denied.body).toEqual({
      statusCode: 404,
      message: `Job not found: ${job.id}`,
      error: 'Not Found',
    });
    expect(Object.keys(denied.body).sort()).toEqual(['error', 'message', 'statusCode']);
    expect(denied.body).not.toHaveProperty('id');
    expect(denied.body).not.toHaveProperty('tenant_id');
    expect(denied.body).not.toHaveProperty('status');
    expect(denied.body).not.toHaveProperty('queue');
    expect(denied.body).not.toHaveProperty('type');
    expect(denied.body).not.toHaveProperty('payload');
    expect(denied.body).not.toHaveProperty('result');
    expect(denied.body).not.toHaveProperty('created_at');
    expect(denied.body).not.toHaveProperty('updated_at');
    expect(JSON.stringify(denied.body)).not.toContain('tenant_a');
    expect(JSON.stringify(denied.body)).not.toContain('QUEUED');
    expect(JSON.stringify(denied.body)).not.toContain('+258841111111');
    expect(JSON.stringify(denied.body)).not.toContain('customer_http_a');

    await request(app.getHttpServer())
      .get(`/api/jobs/${job.id}`)
      .set('authorization', `Bearer ${ownerToken}`)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ id: job.id, tenant_id: 'tenant_a' });
      });
  });

  async function accessToken(tenantId: string, permissions: string[]) {
    return new jose.SignJWT({
      tenant_id: tenantId,
      institution_id: `institution_${tenantId}`,
      roles: ['operations_maker'],
      permissions,
    })
      .setProtectedHeader({ alg: 'PS256', kid: 'jobs-http-test', typ: 'at+jwt' })
      .setSubject(`operator_${tenantId}`)
      .setIssuer('https://identity.mavula.io')
      .setAudience('urn:mavula:workbench')
      .setIssuedAt()
      .setExpirationTime('5m')
      .setJti(`token_${tenantId}`)
      .sign(privateKey);
  }
});
