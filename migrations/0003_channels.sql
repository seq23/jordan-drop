-- Other places she sells. Additive only: her own shop's orders keep source NULL.
ALTER TABLE products ADD COLUMN shopify_id TEXT;
ALTER TABLE products ADD COLUMN shopify_variant_id TEXT;
ALTER TABLE orders ADD COLUMN source TEXT;
ALTER TABLE orders ADD COLUMN external_id TEXT;
-- One row for one outside order, however many times it is sent to us.
CREATE UNIQUE INDEX orders_external ON orders(source, external_id) WHERE external_id IS NOT NULL;
