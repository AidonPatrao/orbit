export function calculateCartTotals(items, percentOff = 0) {
  const discountRate = Math.max(0, Math.min(100, Number(percentOff) || 0)) / 100;
  let subtotalCents = 0;

  // Finding 2 (v2): apply discount once and round at the end.
  const lineItems = items.map((item) => {
    const lineTotalCents = item.price_cents * item.qty;
    subtotalCents += lineTotalCents;
    return { ...item, line_total_cents: lineTotalCents };
  });
  const discountCents = Math.round(subtotalCents * discountRate);
  return {
    items: lineItems,
    subtotalCents,
    discountCents,
    totalCents: subtotalCents - discountCents,
  };
}
