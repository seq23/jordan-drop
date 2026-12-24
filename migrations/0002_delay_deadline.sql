-- The date by which the buyer must say yes to a delay, else she gets her money back.
-- It is the date she already had when the note went out, not the first ship date.
ALTER TABLE orders ADD COLUMN delay_deadline INTEGER;
