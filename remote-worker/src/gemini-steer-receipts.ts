/** Process-local protocol idempotency. Durable platform drafts own recovery across
 * process loss; the execution layer never replays an uncertain previous process. */
export class GeminiSteerReceipts {
  private receipts = new Map<string, Promise<string>>();
  run(requestId: string, send: () => Promise<string>): Promise<string> {
    const existing = this.receipts.get(requestId); if (existing) return existing;
    if (this.receipts.size >= 128) return Promise.reject(new Error('本次任务的 Gemini 引导已达到128条，请等待完成后继续。'));
    const receipt = Promise.resolve().then(send);
    void receipt.catch(() => undefined);
    this.receipts.set(requestId, receipt);
    return receipt;
  }
}
