CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE rate_limits (k TEXT PRIMARY KEY, window_start INTEGER NOT NULL, n INTEGER NOT NULL);
CREATE TABLE secrets (name TEXT PRIMARY KEY, iv TEXT NOT NULL, ciphertext TEXT NOT NULL, hint TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  inside TEXT NOT NULL DEFAULT '',
  who_for TEXT NOT NULL DEFAULT '',
  skin_notes TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL DEFAULT 0,
  cost_cents INTEGER NOT NULL DEFAULT 0,
  ship_days_min INTEGER NOT NULL DEFAULT 2,
  ship_days_max INTEGER NOT NULL DEFAULT 5,
  ship_from TEXT NOT NULL DEFAULT 'US',
  supplier TEXT NOT NULL DEFAULT '',
  supplier_url TEXT NOT NULL DEFAULT '',
  cj_vid TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  image_is_supplier INTEGER NOT NULL DEFAULT 0,
  share_image TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','live','archived')),
  saturation TEXT NOT NULL DEFAULT '',
  compliance TEXT NOT NULL DEFAULT 'check',
  score INTEGER NOT NULL DEFAULT 0,
  why TEXT NOT NULL DEFAULT '',
  is_sample INTEGER NOT NULL DEFAULT 0,
  in_stock INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE research_picks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, search_term TEXT NOT NULL, cost_cents INTEGER NOT NULL, price_cents INTEGER NOT NULL,
  ship_days INTEGER NOT NULL, saturation TEXT NOT NULL, compliance TEXT NOT NULL, score INTEGER NOT NULL,
  why TEXT NOT NULL, source TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'new', created_at INTEGER NOT NULL
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','new','sent','shipped','delivered','refunded','canceled')),
  email TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '{}', items TEXT NOT NULL,
  subtotal_cents INTEGER NOT NULL, shipping_cents INTEGER NOT NULL, total_cents INTEGER NOT NULL,
  delivered_at INTEGER,
  stripe_session_id TEXT UNIQUE, payment_intent TEXT NOT NULL DEFAULT '',
  paid_at INTEGER, test INTEGER NOT NULL DEFAULT 1, friend INTEGER NOT NULL DEFAULT 0,
  issue TEXT NOT NULL DEFAULT '',
  promised_by INTEGER, revised_by INTEGER, delay_notice_at INTEGER, delay_count INTEGER NOT NULL DEFAULT 0,
  delay_needs_consent INTEGER NOT NULL DEFAULT 0, delay_reply TEXT NOT NULL DEFAULT '',
  tracking TEXT NOT NULL DEFAULT '', supplier_ref TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL, product_id INTEGER NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body TEXT NOT NULL, name TEXT NOT NULL,
  friend_self INTEGER NOT NULL DEFAULT 0, friend INTEGER NOT NULL DEFAULT 0,
  test INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
  UNIQUE (order_id, product_id)
);
CREATE TABLE friends (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE,
  message TEXT NOT NULL, texted_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, kind TEXT NOT NULL, to_email TEXT NOT NULL,
  subject TEXT NOT NULL, body TEXT NOT NULL, sent_at INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, kind TEXT NOT NULL, cents INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '');
