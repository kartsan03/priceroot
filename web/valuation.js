// Historical requests are anchored to the quoted second, not today's clock.
function supportsPoint({ question, decision, source, unit, evidence_window, evidence_cutoff, issued_at }) {
  const at = Date.parse(question.time);
  if (source.kind !== decision.tier || decision.explanation !== null ||
      !source.evidence_urls.some(url => url.trim()) || !evidence_cutoff ||
      Date.parse(evidence_cutoff) < at || Date.parse(issued_at) < at) return false;
  const scaleTime = unit.multiplier_effective_time;
  const status = unit.multiplier_effective_time_status;
  if (unit.multiplier !== null && !(unit.multiplier > 0)) return false;
  if (status === 'after_query' || (status === 'read' ? !scaleTime || Date.parse(scaleTime) > at : scaleTime !== null)) return false;
  if (decision.tier !== 'nearest_trades') return evidence_window === null;
  if (!evidence_window || !source.pools.some(pool => pool.trim()) ||
      new Set(source.trades.filter(tx => tx.trim())).size < 3) return false;
  const second = Math.floor(at / 1000) * 1000;
  const half = second - Date.parse(evidence_window.from);
  return [60000, 300000, 1800000].includes(half) && Date.parse(evidence_window.to) === second + half;
}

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
  // A correct digest alone cannot establish that the verdict agrees with the numbers.
  const ratio = request.price_usd / decision.price_usd;
  if (decision.tolerance !== 0.03 || Math.abs(ratio - 1) > 0.03 + 1e-12 ||
      decision.ratio === null || Math.abs(ratio - decision.ratio) > 1e-12 ||
      !['nearest_trades', 'exact_trade', 'counter_leg'].includes(decision.tier) ||
      decision.band !== null || receipt.refusal !== null || !supportsPoint(receipt)) {
    return { action: 'reject', reason: 'contradictory point evidence' };
  }
  return { action: 'accept', row: { mint: question.mint, time: question.time, usdPerDisplayUnit: decision.price_usd, sha256 } };
}
