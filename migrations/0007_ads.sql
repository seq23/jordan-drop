-- Ads: which ad an order came from, saved ad words, and what was made on Meta or TikTok.
-- Only adds. buyer_ua is kept only when the buyer did not send "do not share my data".
ALTER TABLE orders ADD COLUMN ad_src TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN ad_name TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN buyer_ua TEXT NOT NULL DEFAULT '';

CREATE TABLE ad_packs (
  product_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE ad_runs (
  product_id INTEGER NOT NULL,
  platform TEXT NOT NULL,
  ids TEXT NOT NULL DEFAULT '{}',
  cap_cents INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (product_id, platform)
);
