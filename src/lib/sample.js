// Three sample kits so the store is not empty on day one. They are marked is_sample: they can't be
// published when real money is on, and scripts/handover.mjs removes them.
import { now, run, one } from './core.js';

export const SAMPLES = [
  {
    slug: 'outside-box', name: 'The Outside box', price_cents: 5900, cost_cents: 2100,
    tagline: 'Everything for a night out, in one box.',
    description: 'I picked every piece in this kit myself.\n\nClip your hair up while you get ready, tie it down in satin after, press the nails on in ten minutes and grab the hoops on your way out.',
    inside: 'Two claw clips, one large and one small\nSatin bonnet, one size, stretch band\nPress-on nail set with glue tabs\nGold-tone hoop earrings\nPocket compact mirror',
    who_for: 'For the girl who says she is staying in and then is outside by eleven.',
    skin_notes: 'The nails are a clear base with a white tip, so your own skin and nail tone show through. The hoops are gold tone.',
    image: '/art/outside.svg',
  },
  {
    slug: 'pull-up-set', name: 'The Pull Up set', price_cents: 2200, cost_cents: 700,
    tagline: 'Two clips and a mirror for your bag.',
    description: 'I picked every piece in this kit myself.\n\nThe small set that lives in your bag: hair up, lip check, out the door.',
    inside: 'Two claw clips, one large and one small\nPocket compact mirror',
    who_for: 'A small gift, or your own spare set.',
    skin_notes: '', image: '/art/pullup.svg',
  },
  {
    slug: 'main-event-box', name: 'The Main Event box', price_cents: 11900, cost_cents: 4600,
    tagline: 'The birthday-night box.',
    description: 'I picked every piece in this kit myself.\n\nFor the night that is about you: the bag, the jewelry, the nails and the bonnet for when you get home.',
    inside: 'Mini shoulder bag\nSatin bonnet, one size, stretch band\nPress-on nail set with glue tabs\nLayered necklace and hoop earrings\nPocket compact mirror',
    who_for: 'Birthdays, graduations, first night in a new city.',
    skin_notes: 'The nails are a clear base with a white tip, so your own skin and nail tone show through. The jewelry is gold tone.',
    image: '/art/main.svg',
  },
];

export async function seedSamples(env) {
  if (await one(env, 'SELECT id FROM products LIMIT 1')) return 0;
  for (const p of SAMPLES) {
    await run(env, `INSERT INTO products (slug,name,tagline,description,inside,who_for,skin_notes,price_cents,cost_cents,ship_days_min,ship_days_max,ship_from,supplier,supplier_url,image,status,saturation,compliance,score,why,is_sample,in_stock,created_at)
      VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,2,5,'US','CJdropshipping US warehouse','https://cjdropshipping.com/search/claw+clip.html',?10,'live','med','ok',0,'Sample kit',1,1,?11)`,
    p.slug, p.name, p.tagline, p.description, p.inside, p.who_for, p.skin_notes, p.price_cents, p.cost_cents, p.image, now());
  }
  return SAMPLES.length;
}
