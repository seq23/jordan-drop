-- One-time links: the first setup link and "Forgot passcode?". Only the SHA-256 of a link's
-- token is kept, so a copy of this table cannot open the shop. Only adds.
CREATE TABLE links (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('setup', 'reset')),
  expires_at INTEGER NOT NULL
);
