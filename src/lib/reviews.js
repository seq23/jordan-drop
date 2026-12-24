// Reviews come only from a buyer's own delivered order. Every rating is shown, none can be
// edited or deleted, and friends of the owner are always labelled (16 CFR 465).
import { all, one, run, now, clip } from './core.js';

// A refund after delivery does not take the right to review away.
export const canReview = (order) => !!(order && order.paid_at && order.delivered_at);
export const isFriend = (r) => !!(r.friend_self || r.friend);

export const reviewsFor = (env, productId, { includeTest = false } = {}) => all(env,
  'SELECT * FROM reviews WHERE product_id = ?1 AND (test = 0 OR ?2 = 1) ORDER BY created_at DESC LIMIT 200', productId, includeTest ? 1 : 0);

export const reviewedProducts = async (env, orderId) => new Set((await all(env, 'SELECT product_id FROM reviews WHERE order_id = ?1', orderId)).map((r) => r.product_id));

export function summary(reviews) {
  const count = reviews.length;
  return { count, average: count ? Math.round((reviews.reduce((s, r) => s + r.rating, 0) / count) * 10) / 10 : 0 };
}
// What search engines are told: real strangers who bought. No test rows, no friends.
export const searchSummary = (reviews) => summary(reviews.filter((r) => !r.test && !isFriend(r)));

export async function submitReview(env, order, { productId, rating, body, name, friendSelf }) {
  if (!canReview(order)) return { ok: false, error: 'Reviews open once your order is delivered.' };
  const id = Number(productId);
  if (!JSON.parse(order.items).some((l) => l.id === id)) return { ok: false, error: 'That product is not in this order.' };
  const stars = Number(rating);
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return { ok: false, error: 'Pick 1 to 5 stars.' };
  const text = clip(body, 1000);
  const who = clip(name, 40);
  if (!text || !who) return { ok: false, error: 'Add your first name and a few words.' };
  if (await one(env, 'SELECT id FROM reviews WHERE order_id = ?1 AND product_id = ?2', order.id, id)) return { ok: false, error: 'You already reviewed this. Thank you.' };
  await run(env, 'INSERT OR IGNORE INTO reviews (order_id,product_id,rating,body,name,friend_self,friend,test,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)',
    order.id, id, stars, text, who, friendSelf ? 1 : 0, order.friend ? 1 : 0, order.test ? 1 : 0, now());
  return { ok: true };
}

// Jordan can add the friend label to a review. She can never take off one the order or the buyer set.
export async function markFriend(env, reviewId) {
  await run(env, 'UPDATE reviews SET friend = 1 WHERE id = ?1', Number(reviewId) || 0);
}
