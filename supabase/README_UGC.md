# UGC compliance migrations — run order

Apply these files to the Supabase project **in this exact order**. Every file is
idempotent (safe to re-run), but they must be run in order because
`ugc_reports_v2.sql` depends on the enum value added by `ugc_reports_v1b_enum.sql`,
and PostgreSQL cannot use a new enum value in the same transaction that adds it.

## Order

1. `ugc_compliance.sql`  
   Creates `content_reports` and `user_blocks` tables, RLS policies, the
   `private.either_blocked()` helper, and patches `send_message` /
   `start_conversation` with block enforcement.

2. `ugc_reports_v1b_enum.sql`  
   Adds `'content_report'` to the `notification_type` enum.  
   **Must be committed before step 3** (separate transaction).

3. `ugc_reports_v2.sql`  
   Adds columns to `content_reports`, creates the `report_content()` and
   `get_blocked_users()` RPCs, and schedules the 12-month retention cron job.

## Notes

- Re-running `ugc_compliance.sql` is safe: it no longer creates the
  direct-insert policy (that policy was removed in this file; only the
  `report_content()` RPC can insert reports).
- The retention cron job (`fb-purge-content-reports`) requires `pg_cron` to be
  enabled on the Supabase project (Database → Extensions → pg_cron).
- Block semantics: a block by **any** family member stops the teacher from
  messaging the family. The other parent in the same family can still write to
  the teacher. This is by design; document it in support notes.
