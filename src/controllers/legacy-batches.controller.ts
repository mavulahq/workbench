  @Post('legacy-imports')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_LEGACY_ARTIFACT_BYTES, files: 1 } }))
  async stageImport(
    @Req() req: any,
    @Headers('idempotency-key') idempotencyKey: string,
    @Headers('x-correlation-id') correlationId: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.translate(async () => {
      this.requiredHeaders(idempotencyKey, correlationId);
      if (!file?.buffer) throw new BadRequestException('A multipart file field is required');
      const existed = await this.hasLegacyReceipt(req.tenantId, 'IMPORT', idempotencyKey);
      if (!existed) this.requireLegacyQueue();
      const receipt = await this.runtime.getManager().stageImport({
        tenant_id: req.tenantId,
        institution_id: req.institutionId,
        idempotency_key: idempotencyKey,
        correlation_id: correlationId,
        requested_by: req.identity.sub,
        filename: file.originalname,
        content: file.buffer,
      });
      if (receipt.state === 'QUEUED' && !existed) {
        await this.enqueue(receipt.id, req.tenantId, 'LEGACY_IMPORT');
      }
      return this.present(receipt);
    });
  }
