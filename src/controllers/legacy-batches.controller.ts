  private async requireBatch(tenantId: string, batchId: string) {
    const receipt = await this.runtime.getManager().get(tenantId, batchId);
    if (!receipt) throw new NotFoundException('Legacy batch not found');
    return receipt;
  }
