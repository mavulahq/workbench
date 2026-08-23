import {
  assertRedisUrlAuthenticated,
  assertWorkerJobIntegrity,
  resolveJobSigningKey,
  signWorkerJob,
} from '../src/queue/job-integrity';
import { JobHandlersService } from '../src/worker/job-handlers.service';
import { JobStoreService } from '../src/queue/job-store.service';
import { WorkerService } from '../src/worker/worker.service';
import { WorkerJob } from '../src/types';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module';

function unsignedSettlementJob(tenantId: string): WorkerJob {
  return {
    id: 'forged-settlement',
    queue: 'payments',
    type: 'PAYMENT_SETTLEMENT',
    tenant_id: tenantId,
    payload: {
      provider_reference: 'pay_victim_001',
      provider_event_id: 'evt_forged_001',
      status: 'succeeded',
    },
    status: 'PROCESSING',
    attempts: 1,
    max_attempts: 1,
    created_at: '2026-08-23T00:00:00.000Z',
    updated_at: '2026-08-23T00:00:00.000Z',
  };
}

describe('worker job integrity', () => {
  const previousNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = previousNodeEnv;
    delete process.env.JOB_SIGNING_KEY;
  });

  it('rejects unsigned and tenant-tampered jobs', () => {
    const job = unsignedSettlementJob('tenant_victim');
    expect(() => assertWorkerJobIntegrity(job)).toThrow('worker job integrity check failed');

    job.integrity = signWorkerJob(job);
    expect(() => assertWorkerJobIntegrity(job)).not.toThrow();

    expect(() => assertWorkerJobIntegrity({ ...job, tenant_id: 'tenant_attacker' })).toThrow(
      'worker job integrity check failed',
    );
  });

  it('requires a Redis password and signing key in production', () => {
    expect(() => assertRedisUrlAuthenticated('redis://redis:6379', { NODE_ENV: 'production' })).toThrow(
      'REDIS_URL must include a password in production',
    );
    expect(() =>
      assertRedisUrlAuthenticated('redis://:secret@redis:6379', { NODE_ENV: 'production' }),
    ).not.toThrow();
    expect(() => resolveJobSigningKey({ NODE_ENV: 'production' })).toThrow(
      'JOB_SIGNING_KEY is required in production',
    );
    expect(resolveJobSigningKey({ NODE_ENV: 'production', JOB_SIGNING_KEY: 'prod-key' })).toBe('prod-key');
  });
});

describe('workbench worker rejects forged queue jobs', () => {
  let moduleFixture: TestingModule;
  let worker: WorkerService;

  beforeAll(async () => {
    process.env.WORKBENCH_QUEUE_BACKEND = 'memory';
    process.env.WORKBENCH_WORKER_ENABLED = 'false';
    process.env.WORKBENCH_QUEUES = 'payments,platform,legacy';
    process.env.LEDGER_CORE_URL = 'http://ledger-core.test';
    process.env.OIDC_ISSUER = 'https://identity.mavula.io';
    process.env.OIDC_AUDIENCE = 'urn:mavula:workbench';
    process.env.OIDC_JWKS_URI = 'https://identity.mavula.io/jwks';
    process.env.LEDGER_CORE_STATUS_ENABLED = 'false';
    process.env.WORKBENCH_PAYMENT_PROCESS_STORE = 'memory';
    process.env.WORKBENCH_LEGACY_BATCH_STORE = 'memory';

    moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleFixture.init();
    worker = moduleFixture.get(WorkerService);
  });

  afterAll(async () => {
    await moduleFixture.close();
  });

  it('does not handle an unsigned PAYMENT_SETTLEMENT job injected onto the queue', async () => {
    const store = moduleFixture.get(JobStoreService);
    const handlers = moduleFixture.get(JobHandlersService);
    const handle = jest.spyOn(handlers, 'handle');
    const fail = jest.spyOn(store, 'fail');
    const claim = jest.spyOn(store, 'claim').mockResolvedValueOnce(unsignedSettlementJob('tenant_victim'));

    await expect(worker.processOnce()).resolves.toBe(1);
    expect(handle).not.toHaveBeenCalled();
    expect(fail).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'forged-settlement', tenant_id: 'tenant_victim' }),
      expect.objectContaining({ message: 'worker job integrity check failed' }),
    );
    handle.mockRestore();
    fail.mockRestore();
    claim.mockRestore();
  });
});
