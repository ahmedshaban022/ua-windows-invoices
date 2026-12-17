-- When an issued invoice was last corrected by the user.
--
-- NULL means the invoice still reads exactly as it was issued. `updated_at`
-- cannot answer that: it also moves when an invoice goes to the trash and back.
ALTER TABLE invoices ADD COLUMN edited_at TEXT;
