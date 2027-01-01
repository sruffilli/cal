-- Idempotent migration normalizing legacy Italian meal slot IDs to canonical English IDs.
-- Safe to run repeatedly on both Node.js node:sqlite and Cloudflare D1.

UPDATE entries
SET slot = CASE lower(trim(slot))
  WHEN 'colazione' THEN 'breakfast'
  WHEN 'pranzo' THEN 'lunch'
  WHEN 'cena' THEN 'dinner'
  WHEN 'spuntini' THEN 'snacks'
  ELSE slot
END
WHERE lower(trim(slot)) IN ('colazione', 'pranzo', 'cena', 'spuntini');

UPDATE templates
SET default_slot = CASE lower(trim(default_slot))
  WHEN 'colazione' THEN 'breakfast'
  WHEN 'pranzo' THEN 'lunch'
  WHEN 'cena' THEN 'dinner'
  WHEN 'spuntini' THEN 'snacks'
  ELSE default_slot
END
WHERE default_slot IS NOT NULL
  AND lower(trim(default_slot)) IN ('colazione', 'pranzo', 'cena', 'spuntini');
