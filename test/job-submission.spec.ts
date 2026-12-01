import { JobSubmissionService } from '../src/idempotency/job-submission.service';
import type { WorkerJob } from '../src/types';

describe('JobSubmissionService', () => {
  it('uses a fresh queue job ID after an in-memory receipt is cleared', async () => {
    const service = new JobSubmissionService();
    const input = {
      tenantId: 'tenant-fresh-job-id', actorId: 'operator-1',
      correlationId: 'corr-fresh-job-id', idempotencyKey: 'job-submit-fresh-001',
      request: { type: 'PAYMENT_CAPTURE', payload: { limit: 1 } },
    };
    const enqueue = async (jobId: string): Promise<WorkerJob> => ({
      id: jobId, queue: 'payments', type: 'PAYMENT_CAPTURE', tenant_id: input.tenantId,
      payload: input.request, status: 'QUEUED', attempts: 0, max_attempts: 3,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    });

    const first = await service.submit(input, enqueue);
    (service as any).memory.clear();
    const next = await service.submit(input, enqueue);
    expect(next.job.id).not.toBe(first.job.id);
  });

  it('replays the existing queue job ID while the receipt is active', async () => {
    const service = new JobSubmissionService();
    const input = {
      tenantId: 'tenant-replayed-job-id', actorId: 'operator-1',
      correlationId: 'corr-replayed-job-id', idempotencyKey: 'job-submit-replay-001',
      request: { type: 'PAYMENT_CAPTURE', payload: { limit: 1 } },
    };
    const enqueue = async (jobId: string): Promise<WorkerJob> => ({
      id: jobId, queue: 'payments', type: 'PAYMENT_CAPTURE', tenant_id: input.tenantId,
      payload: input.request, status: 'QUEUED', attempts: 0, max_attempts: 3,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    });

    const first = await service.submit(input, enqueue);
    const replay = await service.submit(input, enqueue);
    expect(replay.replayed).toBe(true);
    expect(replay.job.id).toBe(first.job.id);
  });

  it('returns 503 when reserving a durable receipt fails', async () => {
    const service = new JobSubmissionService();
    (service as any).pool = {};
    jest.spyOn(service as any, 'reservePostgres').mockRejectedValue(new Error('database unavailable'));

    await expect(service.submit({
      tenantId: 'tenant-storage-reserve', actorId: 'operator-1',
      correlationId: 'corr-storage-reserve', idempotencyKey: 'job-submit-storage-001',
      request: { type: 'PAYMENT_RECONCILIATION', payload: { limit: 10 } },
    }, async () => { throw new Error('must not enqueue'); })).rejects.toMatchObject({
      status: 503,
      response: { code: 'JOB_RECEIPT_STORAGE_UNAVAILABLE' },
    });
  });

  it('returns 503 when completing a durable receipt fails', async () => {
    const service = new JobSubmissionService();
    (service as any).pool = {};
    jest.spyOn(service as any, 'reservePostgres').mockResolvedValue({
      requestHash: expect.anything(), jobId: 'job_storage_complete', state: 'PENDING', responseBody: null,
    });
    jest.spyOn(service as any, 'completePostgres').mockRejectedValue(new Error('database unavailable')); 

    await expect(service.submit({
      tenantId: 'tenant-storage-complete', actorId: 'operator-1',
      correlationId: 'corr-storage-complete', idempotencyKey: 'job-submit-storage-002',
      request: { type: 'PAYMENT_RECONCILIATION', payload: { limit: 10 } },
    }, async (jobId) => ({
      id: jobId, queue: 'payments', type: 'PAYMENT_RECONCILIATION', tenant_id: 'tenant-storage-complete',
      payload: { limit: 10 }, status: 'QUEUED', attempts: 0, max_attempts: 3,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })).rejects.toMatchObject({
      status: 503,
      response: { code: 'JOB_RECEIPT_STORAGE_UNAVAILABLE' },
    });
  });
});
