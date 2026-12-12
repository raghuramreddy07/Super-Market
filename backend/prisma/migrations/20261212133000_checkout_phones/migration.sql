BEGIN;
-- Preserve all legacy contact names and never replace a populated supplier number.
UPDATE suppliers SET phone = btrim(contact_name)
WHERE coalesce(phone, '') ~ '^[[:space:]]*$'
  AND contact_name ~ '^[+]?[-0-9 ()]+$'
  AND length(regexp_replace(contact_name, '[^0-9]', '', 'g')) BETWEEN 7 AND 15
  AND length(btrim(contact_name)) <= 40;

UPDATE customers SET phone = NULL WHERE phone ~ '^[[:space:]]*$';
-- The existing unique index aborts this transaction on conflicting identities.
WITH normalized AS (
  SELECT id, regexp_replace(phone, '[-[:space:]()]', '', 'g') AS digits FROM customers
)
UPDATE customers c SET phone = '+91' || right(n.digits, 10)
FROM normalized n WHERE c.id = n.id
  AND n.digits ~ '^([+]?91|0)?[6-9][0-9]{9}$'
  AND c.phone <> '+91' || right(n.digits, 10);

-- Leave unrecognized historical numbers untouched, enforce canonical new writes.
ALTER TABLE customers ADD CONSTRAINT customers_mobile_format
  CHECK (phone IS NULL OR phone ~ '^[+]91[6-9][0-9]{9}$') NOT VALID;
COMMIT;
