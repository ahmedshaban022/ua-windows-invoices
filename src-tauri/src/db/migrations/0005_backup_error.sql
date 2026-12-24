-- Why a backup attempt failed, in the words shown to the user.
--
-- `backup_history` already records every attempt with its result. Without the
-- reason, a failed automatic backup could only be reported as "it failed".
ALTER TABLE backup_history ADD COLUMN error TEXT;
