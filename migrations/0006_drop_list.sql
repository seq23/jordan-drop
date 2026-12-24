-- New box alerts: people who asked for a text. The shop never sends one; the owner does, by hand.
CREATE TABLE drop_list (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  consent_text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  stopped_at INTEGER
);
