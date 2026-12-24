// All money is integer cents. The server is the only place a total is computed.
export const usd = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2).replace(/\.00$/, '');
export function parseCents(s) {
  const m = String(s ?? '').trim().replace(/^\$/, '');
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(m)) return null;
  return Math.round(Number(m) * 100);
}
export const MAX_QTY = 10;

// wanted: [{id, qty}] from the shopper (ids and quantities only; any price they send is never read).
export function priceBag(wanted, products, settings) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const merged = new Map();
  for (const w of wanted) {
    const id = Number(w.id), qty = Math.floor(Number(w.qty));
    const p = byId.get(id);
    if (!p || p.status !== 'live' || !p.in_stock || !(p.price_cents > 0) || !(qty >= 1)) continue;
    merged.set(id, Math.min(MAX_QTY, (merged.get(id) || 0) + qty));
  }
  const lines = [...merged].map(([id, qty]) => {
    const p = byId.get(id);
    return { id, qty, name: p.name, slug: p.slug, price_cents: p.price_cents, cost_cents: p.cost_cents, ship_days_min: p.ship_days_min, ship_days_max: p.ship_days_max };
  });
  const subtotal = lines.reduce((s, l) => s + l.price_cents * l.qty, 0);
  const flat = Math.max(0, Math.round(Number(settings.shipping_cents) || 0));
  const freeOver = Math.max(0, Math.round(Number(settings.free_shipping_over_cents) || 0));
  const shipping = !lines.length || (freeOver > 0 && subtotal >= freeOver) ? 0 : flat;
  return { lines, subtotal, shipping, total: subtotal + shipping };
}

// Stripe's standard US card rate, used only for the estimates Jordan sees.
export const cardFee = (total) => (total > 0 ? Math.round(total * 0.029) + 30 : 0);
export const marginPct = (price, cost) => (price > 0 ? Math.round(((price - cost - cardFee(price)) / price) * 100) : 0);

// Profit from paid orders (not refunded or canceled), minus what each item cost, card fees and ad/other spend.
export function profit(orders, expenses) {
  let sales = 0, cost = 0, fees = 0;
  for (const o of orders) {
    if (!o.paid_at || o.status === 'refunded' || o.status === 'canceled' || o.status === 'pending') continue;
    sales += o.total_cents;
    fees += cardFee(o.total_cents);
    cost += JSON.parse(o.items).reduce((s, l) => s + (l.cost_cents || 0) * l.qty, 0);
  }
  const spend = expenses.reduce((s, e) => s + e.cents, 0);
  return { sales, cost, fees, spend, profit: sales - cost - fees - spend };
}
