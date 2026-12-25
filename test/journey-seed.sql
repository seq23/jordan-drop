-- One made-up paid TEST order for the journey walk on this machine only (journeys.yml). Never run it on the live database.
INSERT OR IGNORE INTO orders (token, status, email, name, address, items, subtotal_cents, shipping_cents, total_cents, paid_at, test, promised_by, created_at, updated_at)
VALUES ('journey-test-order', 'new', 'test-buyer@example.com', 'TEST Buyer', 'TEST 1 Test Street' || char(10) || 'Austin, TX 78701',
  '[{"id":1,"name":"TEST box","qty":1,"price_cents":5800,"ship_days_max":5}]', 5800, 695, 6495,
  unixepoch() * 1000, 1, unixepoch() * 1000 + 432000000, unixepoch() * 1000, unixepoch() * 1000);

-- The made-up setup link "journey-setup-token" (only its SHA-256 is stored), good for one day.
INSERT OR REPLACE INTO links (token_hash, kind, expires_at)
VALUES ('d136980b75f241d212ef71f6874c9799db80f51f54cb11e09b356b6078949a11', 'setup', unixepoch() * 1000 + 86400000);
