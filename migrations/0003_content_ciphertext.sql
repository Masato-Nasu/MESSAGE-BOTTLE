-- Additive migration. Existing rows retain their plaintext until a separate, approved backfill.
ALTER TABLE bottles ADD COLUMN message_ciphertext TEXT;
ALTER TABLE bottles ADD COLUMN reply_ciphertext TEXT;
