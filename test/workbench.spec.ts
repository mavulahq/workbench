  it('replays a legacy export when the legacy queue is disabled', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ records: [], rejections: [] }),
    } as any);
    const queueSpy = jest.spyOn(jobStore, 'isQueueEnabled').mockReturnValue(false);
    const request = { tenantId: 'tenant_legacy_replay_disabled', institutionId: 'institution_replay', identity: { sub: 'compliance_replay' } };
    const body = {
      period_from: '2026-07-01', period_to: '2026-07-31', generated_at: '2026-08-01T08:00:00.000Z',
      legal_basis_code: 'MZ-AML-14-2023-ART-43', retention_until: '2036-07-31',
    };

    queueSpy.mockReturnValue(true);
    const first = await legacyBatchesController.requestExport(request, 'idem-export-disabled-replay', 'corr-export-disabled-replay', body);

    queueSpy.mockReturnValue(false);
    await expect(legacyBatchesController.requestExport(request, 'idem-export-disabled-replay', 'corr-export-disabled-replay', body))
      .resolves.toMatchObject({ id: first.id, state: 'QUEUED' });

    queueSpy.mockRestore();
    fetchMock.mockRestore();
  });
