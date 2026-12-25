-- Two more kinds for the security log, both about TheCord's own second step: a backup code used to get in
-- (BACKUP_CODE_USED) and the second step locked after five wrong codes (SECOND_FACTOR_LOCKED). Each is a new value of the
-- existing enum: no row is rewritten, and the version that is running never writes either one, so a deploy that applies this
-- before the container swap leaves it exactly as it was. Run twice it changes nothing more.

ALTER TYPE "SecurityEventKind" ADD VALUE IF NOT EXISTS 'BACKUP_CODE_USED';
ALTER TYPE "SecurityEventKind" ADD VALUE IF NOT EXISTS 'SECOND_FACTOR_LOCKED';
