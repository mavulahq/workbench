import { assertWorkerJobAuthenticated, signWorkerJob } from '../src/queue/job-auth';
import { createRedisConnection } from '../src/queue/redis-connection';
import { WorkerJob } from '../src/types';

describe('workbench job authenticity', () => {
  const previousRedisTls = process.env.REDIS_TLS;
  const previousQueueBackend = process.env.WORKBENCH_QUEUE_BACKEND;
  const previousNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    restoreEnv('REDIS_TLS', previousRedisTls);
    restoreEnv('WORKBENCH_QUEUE_BACKEND', previousQueueBackend);
    restoreEnv('NODE_ENV', previousNodeEnv);
  });

  it('accepts a signed job and rejects unsigned or tampered tenant bindings', () => {
    const job = sampleJob();
    const signed = { ...job, auth: signWorkerJob(job) };

    expect(() => assertWorkerJobAuthenticated(signed)).not.toThrow();
    expect(() => assertWorkerJobAuthenticated(job)).toThrow('worker job is not signed');
    expect(() => assertWorkerJobAuthenticated({ ...signed, tenant_id: 'victim_tenant' })).toThrow(
      'worker job signature is invalid',
    );
    expect(() =>
      assertWorkerJobAuthenticated({
        ...signed,
        payload: { ...signed.payload, provider_reference: 'forged' },
      }),
    ).toThrow('worker job signature is invalid');
  });

  it('requires Redis AUTH and TLS outside the memory/test backends', () => {
    process.env.NODE_ENV = 'development';
    process.env.WORKBENCH_QUEUE_BACKEND = 'redis';
    expect(() => createRedisConnection('redis://localhost:16379')).toThrow('REDIS_URL must include a password');

    process.env.NODE_ENV = 'production';
    expect(() => createRedisConnection('redis://:secret@localhost:16379')).toThrow('REDIS_URL must use rediss://');

    const connection = createRedisConnection('rediss://:secret@redis.internal:6379');
    expect(connection).toMatchObject({
      host: 'redis.internal',
      port: 6379,
      password: 'secret',
      tls: { rejectUnauthorized: true },
    });
  });
});

function sampleJob(): WorkerJob {
  return {
    id: 'job_payment_settlement_001',
    queue: 'payments',
    type: 'PAYMENT_SETTLEMENT',
    tenant_id: 'attacker_tenant',
    payload: { provider_reference: 'pay_001', provider_event_id: 'evt_001', status: 'succeeded' },
    status: 'QUEUED',
    attempts: 0,
    max_attempts: 3,
    created_at: '2026-08-23T10:00:00.000Z',
    updated_at: '2026-08-23T10:00:00.000Z',
  };
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}
