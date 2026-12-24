-- Whop: the box's product and price there, its checkout link, and the copy of her photo Whop holds.
ALTER TABLE products ADD COLUMN whop_id TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN whop_variant_id TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN whop_url TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN whop_file TEXT NOT NULL DEFAULT '';
