-- CJ: the number of the TEST order CJ holds for a practice order. A test never ships anything.
ALTER TABLE orders ADD COLUMN cj_test_ref TEXT NOT NULL DEFAULT '';
