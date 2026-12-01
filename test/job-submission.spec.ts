import { JobSubmissionService } from '../src/idempotency/job-submission.service';
import type { WorkerJob } from '../src/types';

describe('JobSubmissionService', () => {
  it('uses a fresh queue job ID after an in-memory receipt is cleared', async () => {
    const service = new JobSubmissionService();
    const input = {
      tenantId: 'tenant-fresh-job-id',
      actorId: 'operator-1',
      correlationId: 'corr-fresh-job-id',
      idempotencyKey: 'job-submit-fresh-001',
      request: { type: 'PAYMENT_CAPTURE', payload: { limit: 1 } },
    };
    const enqueue = async (jobId: string): Promise<WorkerJob> => {
      const now = new Date().toISOString();
      return {
        id: jobId,
        queue: 'payments',
        type: 'PAYMENT_CAPTURE',
        tenant_id: input.tenantId,
        payload: input.request,
        status: 'QUEUED',
        attempts: 0,
        max_attempts: 3,
        created_at: now,
        updated_at: now,
      };
    };

    const first = await service.submit(input, enqueue);
    (service as any).memory.clear();
    const next = await service.submit(input, enqueue);

    expect(next.job.id).not.toBe(first.job.id);
  });

  it('replays the existing queue job ID while the receipt is active', async () => {
    const service = new JobSubmissionService();
    const input = {
      tenantId: 'tenant-replayed-job-id',
      actorId: 'operator-1',
      correlationId: 'corr-replayed-job-id',
      idempotencyKey: 'job-submit-replay-001',
      request: { type: 'PAYMENT_CAPTURE', payload: { limit: 1 } },
    };

    const first = await service.submit(input, async (jobId) => ({
      id: jobId,
      queue: 'payments',
      type: 'PAYMENT_CAPTURE',
      tenant_id: input.tenantId,
      payload: input.request,
      status: 'QUEUED',
      attempts: 0,
      max_attempts: 3,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }));
    const replay = await service.submit(input, async (jobId) => ({
      id: jobId,
      queue: 'payments',
      type: 'PAYMENT_CAPTURE',
      tenant_id: input.tenantId,
      payload: input.request,
      status: 'QUEUED',
      attempts: 0,
      max_attempts: 3,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }));

    expect(replay.replayed).toBe(true);
    expect(replay.job.id).toBe(first.job.id);
  });
});
