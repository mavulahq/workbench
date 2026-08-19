import { JobHandlersService } from '../src/worker/job-handlers.service';
import type { WorkerJob } from '../src/types';

describe('JobHandlersService payment settlement validation', () => {
  const manager = {
    recordWebhook: jest.fn(),
  };
  const handlers = new JobHandlersService(
    { getManager: () => manager } as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    manager.recordWebhook.mockReset();
  });

  it('rejects a settlement without a provider event id instead of using the job id', async () => {
    await expect(handlers.handle(settlementJob({
      provider_reference: 'provider-payment-1',
      status: 'succeeded',
    }))).rejects.toThrow('provider_event_id is required');

    expect(manager.recordWebhook).not.toHaveBeenCalled();
  });

  it('rejects a settlement without an explicit status instead of marking it succeeded', async () => {
    await expect(handlers.handle(settlementJob({
      provider_reference: 'provider-payment-1',
      provider_event_id: 'provider-event-1',
    }))).rejects.toThrow('status must be one of pending, succeeded, or failed');

    expect(manager.recordWebhook).not.toHaveBeenCalled();
  });

  it('forwards an explicitly identified settlement status', async () => {
    manager.recordWebhook.mockResolvedValue({ id: 'payment-process-1', state: 'SETTLED' });

    await expect(handlers.handle(settlementJob({
      provider_reference: 'provider-payment-1',
      provider_event_id: 'provider-event-1',
      status: 'succeeded',
    }))).resolves.toMatchObject({
      accepted: true,
      process_id: 'payment-process-1',
      state: 'SETTLED',
    });

    expect(manager.recordWebhook).toHaveBeenCalledWith(expect.objectContaining({
      providerReference: 'provider-payment-1',
      providerEventId: 'provider-event-1',
      status: 'succeeded',
    }));
  });
});

function settlementJob(payload: Record<string, unknown>): WorkerJob {
  return {
    id: 'worker-job-1',
    queue: 'payments',
    type: 'PAYMENT_SETTLEMENT',
    tenant_id: 'tenant-1',
    payload,
    status: 'PROCESSING',
    attempts: 1,
    max_attempts: 3,
    created_at: '2026-08-19T11:00:00.000Z',
    updated_at: '2026-08-19T11:00:00.000Z',
  };
}
