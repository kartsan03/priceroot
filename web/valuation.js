// Apply only after the caller has verified the receipt digest.
export function valuationDecision(request, receipt) {
  const { question, decision, unit, sha256 } = receipt;
  if (!Number.isFinite(Date.parse(request.time)) || question.mint !== request.mint || Date.parse(question.time) !== Date.parse(request.time)
      || question.quoted_price_usd !== request.price_usd || question.declared_unit !== 'ui') {
    return { action: 'reject', reason: 'different request' };
  }
  if (decision.verdict === 'inconsistent') return { action: 'hold', reason: 'inconsistent quote' };
  if (decision.result_type !== 'point' || decision.verdict !== 'consistent' || unit.price_unit !== 'UI'
      || !(decision.price_usd > 0) || !(request.price_usd > 0)) {
    return { action: 'review', reason: receipt.refusal?.cause ?? decision.result_type };
  }
  return { action: 'accept', row: { mint: question.mint, time: question.time, usdPerDisplayUnit: decision.price_usd, sha256 } };
}
