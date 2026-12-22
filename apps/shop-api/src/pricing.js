export function calculateCartTotals(items, percentOff = 0) {
  const discountRate = Math.max(0, Math.min(100, Number(percentOff) || 0)) / 100;
  let subtotalCents = 0;

  // Finding 2 (v1): apply discount per line with rounding, then apply again to total.
  let discountedSum = 0;
  const lineItems = items.map((item) => {
    const rawLine = item.price_cents * item.qty;
    subtotalCents += rawLine;
    const lineTotalCents = Math.round(rawLine * (1 - discountRate));
    discountedSum += lineTotalCents;
    return { ...item, line_total_cents: lineTotalCents };
  });
  const extraDiscount = Math.round(discountedSum * discountRate);
  const totalCents = discountedSum - extraDiscount;
  return {
    items: lineItems,
    subtotalCents,
    discountCents: subtotalCents - totalCents,
    totalCents,
  };
}
