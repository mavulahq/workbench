import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { JobsController } from '../src/controllers/jobs.controller';
import { StatusController } from '../src/controllers/status.controller';
import { PlatformStatusService } from '../src/status/platform-status.service';
import { PaymentOutboxPublisherService } from '../src/worker/payment-outbox-publisher.service';
import { PaymentProcessRuntimeService } from '../src/worker/payment-process-runtime.service';
import { WorkerService } from '../src/worker/worker.service';
import { ServiceTokenService } from '../src/auth/service-token.service';
import { LegacyBatchesController } from '../src/controllers/legacy-batches.controller';
import { LegacyBatchRuntimeService } from '../src/worker/legacy-batch-runtime.service';
import { readFileSync } from 'node:fs';
import { JobStoreService } from '../src/queue/job-store.service';

describe('workbench worker runtime', () => {
  let moduleFixture: TestingModule;
  let jobsController: JobsController;
  let statusController: StatusController;
  let paymentOutboxPublisher: PaymentOutboxPublisherService;
  let paymentRuntime: PaymentProcessRuntimeService;
  let worker: WorkerService;
  let legacyBatchesController: LegacyBatchesController;
  let legacyBatchRuntime: LegacyBatchRuntimeService;
  let jobStore: JobStoreService;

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
    process.env.FPAY_SETTLEMENT_OUTBOX_ENABLED = 'true';
    process.env.FPAY_OUTBOX_PUBLISHER_ENABLED = 'false';

    moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleFixture.init();
    jobsController = moduleFixture.get(JobsController);
    statusController = moduleFixture.get(StatusController);
    paymentOutboxPublisher = moduleFixture.get(PaymentOutboxPublisherService);
    paymentRuntime = moduleFixture.get(PaymentProcessRuntimeService);
    worker = moduleFixture.get(WorkerService);
    legacyBatchesController = moduleFixture.get(LegacyBatchesController);
    legacyBatchRuntime = moduleFixture.get(LegacyBatchRuntimeService);
    jobStore = moduleFixture.get(JobStoreService);
    jest.spyOn(moduleFixture.get(ServiceTokenService), 'forTenant').mockResolvedValue('test-service-token');
  });

  afterAll(async () => {
    await moduleFixture.close();
    delete process.env.WORKBENCH_QUEUE_BACKEND;
    delete process.env.WORKBENCH_WORKER_ENABLED;
    delete process.env.WORKBENCH_QUEUES;
    delete process.env.LEDGER_CORE_URL;
    delete process.env.LEDGER_CORE_STATUS_ENABLED;
    delete process.env.LEDGER_CORE_PROJECTION_STATUS_ENABLED;
    delete process.env.WORKBENCH_PAYMENT_PROCESS_STORE;
    delete process.env.WORKBENCH_LEGACY_BATCH_STORE;
    delete process.env.FPAY_SETTLEMENT_OUTBOX_ENABLED;
    delete process.env.FPAY_OUTBOX_PUBLISHER_ENABLED;
  });

  it('returns a public health payload', async () => {
    await expect(statusController.health()).resolves.toMatchObject({ status: 'ok', service: 'workbench' });
  });

  it('enqueues and processes payment jobs', async () => {
    const job = await jobsController.create({ tenantId: 'test_inst_001', identity: { sub: 'operator_001' } }, {
      type: 'PAYMENT_CAPTURE', payload: paymentPayload('idem_payment_job_001', 'provider_payment_job_001'),
    }, 'job-submit-payment-001', 'corr-job-submit-payment-001');
    expect(job.status).toBe('QUEUED');
    expect(await worker.processOnce()).toBe(1);
    await expect(jobsController.get({ tenantId: 'test_inst_001' }, job.id)).resolves.toMatchObject({
      status: 'COMPLETED', result: { accepted: true, state: 'PROVIDER_PENDING', type: 'PAYMENT_CAPTURE' },
    });
  });

  it('replays an identical public job submission without adding a second job', async () => {
    const request = { tenantId: 'tenant_job_replay', identity: { sub: 'operator_replay' } };
    const body = { type: 'PAYMENT_CAPTURE' as const, payload: paymentPayload('idem_payment_replay_001', 'provider_payment_replay_001') };
    const response = { setHeader: jest.fn() };
    const first = await jobsController.create(request, body, 'job-submit-replay-001', 'corr-job-replay-001');
    const replay = await jobsController.create(request, body, 'job-submit-replay-001', 'corr-job-replay-001', response);
    expect(replay.id).toBe(first.id);
    expect(response.setHeader).toHaveBeenCalledWith('Idempotency-Replayed', 'true');
    expect(await worker.processOnce()).toBe(1);
  });

  it('rejects reuse of a job submission key with a different request', async () => {
    const request = { tenantId: 'tenant_job_conflict', identity: { sub: 'operator_conflict' } };
    await jobsController.create(request, { type: 'PAYMENT_RECONCILIATION', payload: { limit: 10 } }, 'job-submit-conflict-001', 'corr-job-conflict-001');
    await expect(jobsController.create(request, { type: 'PAYMENT_RECONCILIATION', payload: { limit: 20 } }, 'job-submit-conflict-001', 'corr-job-conflict-001')).rejects.toMatchObject({ status: 409 });
  });

  it('does not disclose a job to another tenant', async () => {
    const job = await jobsController.create(
      { tenantId: 'tenant_job_owner', identity: { sub: 'operator_owner' } },
      { type: 'PAYMENT_RECONCILIATION', payload: { limit: 1 } },
      'job-submit-tenant-read-001', 'corr-job-tenant-read-001',
    );
    await expect(jobsController.get({ tenantId: 'tenant_job_other' }, job.id)).rejects.toMatchObject({ status: 404 });
  });

  it('generates a regulatory export through the legacy queue', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true, status: 200,
      json: async () => ({ records: [{
        record_id: 'regtxn_001', transaction_id: 'txn_001', transaction_type: 'LOAN_PAYMENT',
        instruction_method: 'BATCH', source_party_id: 'customer_001', source_account_id: 'account_001',
        destination_party_id: 'institution_001', destination_account_id: 'loan_001',
        counterparty_id: 'institution_001', amount_minor: '120000', currency: 'MZN',
        occurred_at: '2026-07-15T10:00:00.000Z', recorded_at: '2026-07-15T10:00:01.000Z',
        correlation_id: 'corr_txn_001', retention_until: '2036-07-15', legal_basis_code: 'MZ-AML-14-2023-ART-43',
      }], rejections: [] }),
    } as any);
    const request = { tenantId: 'tenant_legacy_001', institutionId: 'institution_001', identity: { sub: 'compliance_001' } };
    const body = { period_from: '2026-07-01', period_to: '2026-07-31', generated_at: '2026-08-01T08:00:00.000Z', legal_basis_code: 'MZ-AML-14-2023-ART-43', retention_until: '2036-07-31' };
    const receipt = await legacyBatchesController.requestExport(request, 'idem-export-001', 'corr-export-001', body);
    const replay = await legacyBatchesController.requestExport(request, 'idem-export-001', 'corr-export-001', body);
    expect(replay.id).toBe(receipt.id);
    expect(receipt).not.toHaveProperty('idempotency_key_digest');
    expect(await worker.processOnce()).toBe(1);
    await expect(legacyBatchRuntime.getManager().get(request.tenantId, receipt.id)).resolves.toMatchObject({ state: 'GENERATED', record_count: 1 });
    fetchMock.mockRestore();
  });

  it('replays a legacy export when the legacy queue is disabled', async () => {
    const queueSpy = jest.spyOn(jobStore, 'isQueueEnabled').mockReturnValue(false);
    const request = { tenantId: 'tenant_legacy_replay_disabled', institutionId: 'institution_replay', identity: { sub: 'compliance_replay' } };
    const body = { period_from: '2026-07-01', period_to: '2026-07-31', generated_at: '2026-08-01T08:00:00.000Z', legal_basis_code: 'MZ-AML-14-2023-ART-43', retention_until: '2036-07-31' };
    await expect(legacyBatchesController.requestExport(request, 'idem-export-disabled-replay', 'corr-export-disabled-replay', body)).rejects.toMatchObject({ status: 409 });

    queueSpy.mockReturnValue(true);
    const first = await legacyBatchesController.requestExport(request, 'idem-export-disabled-replay', 'corr-export-disabled-replay', body);
    queueSpy.mockReturnValue(false);
    await expect(legacyBatchesController.requestExport(request, 'idem-export-disabled-replay', 'corr-export-disabled-replay', body)).resolves.toMatchObject({ id: first.id });
    queueSpy.mockRestore();
  });

  it('stages and validates an imported artifact', async () => {
    const fixture = readFileSync('../legacy-connectors/contracts/regulatory-transaction-export/v1/examples/regulatory-transaction-export.v1.dat');
    const request = { tenantId: 'tenant_legacy_import', institutionId: 'institution_import', identity: { sub: 'compliance_import' } };
    const receipt = await legacyBatchesController.stageImport(request, 'idem-import-001', 'corr-import-001', { originalname: 'incoming.dat', buffer: fixture } as Express.Multer.File);
    expect(await worker.processOnce()).toBe(1);
    await expect(legacyBatchRuntime.getManager().get(request.tenantId, receipt.id)).resolves.toMatchObject({ state: 'VALIDATED', record_count: 1 });
  });

  it('dispatches ledger-core events through the authenticated callback', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({ accepted: true, executed_workflows: 1 }) } as any);
    const job = await jobStore.enqueue({ queue: 'platform', type: 'LEDGER_CORE_EVENT', tenant_id: 'test_inst_001', payload: { event_type: 'LOAN_APPROVED', loan_id: 'loan_001' } });
    expect(await worker.processOnce()).toBe(1);
    await expect(jobsController.get({ tenantId: 'test_inst_001' }, job.id)).resolves.toMatchObject({ status: 'COMPLETED', result: { accepted: true, executed_workflows: 1 } });
    fetchMock.mockRestore();
  });

  it('exposes queue stats in platform status', async () => {
    const status = await statusController.status();
    expect(status.queues.some((queue: any) => queue.queue === 'payments')).toBe(true);
  });

  it('exposes worker health metrics', async () => {
    const metrics = await statusController.metrics();
    expect(metrics.worker_enabled).toBe(false);
    expect(metrics.queues.some((queue: any) => queue.queue === 'payments')).toBe(true);
  });

  it('keeps worker health metrics when payment metrics fail', async () => {
    const spy = jest.spyOn(paymentRuntime, 'metrics').mockRejectedValueOnce(new Error('payment metrics unavailable'));
    const metrics = await statusController.metrics();
    expect(metrics).not.toHaveProperty('payment_processes');
    spy.mockRestore();
  });
});

function paymentPayload(idempotencyKey: string, providerReference: string) {
  return {
    idempotency_key: idempotencyKey,
    correlation_id: `corr_${idempotencyKey}`,
    rail: 'mpesa',
    amount: { currency: 'MZN', valueMinor: 15000 },
    payer: { accountRef: 'customer_001', phoneNumber: '+258840000000' },
    payee: { accountRef: 'merchant_001' },
    provider_reference: providerReference,
  };
}

function platformStatusService(): PlatformStatusService {
  process.env.LEDGER_CORE_STATUS_ENABLED = 'true';
  process.env.LEDGER_CORE_PROJECTION_STATUS_ENABLED = 'true';
  return new PlatformStatusService(
    { ping: jest.fn(), stats: jest.fn() } as any,
    { status: jest.fn() } as any,
    { list: jest.fn() } as any,
    { snapshot: jest.fn(), prometheus: jest.fn() } as any,
  );
}
