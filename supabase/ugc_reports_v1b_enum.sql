-- ugc_reports_v1b_enum.sql
-- Run this AFTER ugc_compliance.sql and BEFORE ugc_reports_v2.sql.
-- PostgreSQL cannot use a new enum value in the same transaction that adds it,
-- so this must be a separate statement / file.

alter type public.notification_type add value if not exists 'content_report';
