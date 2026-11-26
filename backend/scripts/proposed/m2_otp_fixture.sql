-- Proposal only. Apply manually after Integration approves a disposable fixture.
-- As mathlogs_m1_owner over the fixture's private Unix socket:
-- psql -X -v ON_ERROR_STOP=1 -v marker=<fixture-isolation-id> -f <this-file>
BEGIN;
SET LOCAL search_path = pg_catalog;
SELECT set_config('mathlogs.otp_expected_fixture', :'marker', true);

DO $guard$
DECLARE
    marker text := current_setting('mathlogs.otp_expected_fixture', true);
BEGIN
    IF current_database() <> 'mathlogs_m1'
       OR current_user <> 'mathlogs_m1_owner'
       OR inet_server_addr() IS NOT NULL
       OR marker IS NULL
       OR marker !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR current_setting('mathlogs.m1_isolation_id', true) IS DISTINCT FROM marker
       OR current_setting('mathlogs.m2_auth_isolation_id', true) IS DISTINCT FROM marker
       OR NOT EXISTS (
           SELECT 1 FROM pg_roles
           WHERE rolname = 'mathlogs_m2_auth' AND rolcanlogin
             AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
       )
    THEN
        RAISE EXCEPTION 'Expected the disposable local M2 auth fixture';
    END IF;
END;
$guard$;

CREATE SCHEMA mathlogs_auth_fixture AUTHORIZATION mathlogs_m1_owner;
REVOKE ALL ON SCHEMA mathlogs_auth_fixture FROM PUBLIC;

-- Keep only bounded-time HMAC buckets. Identical timestamps are valid for separate requests.
CREATE TABLE mathlogs_auth_fixture.otp_reservation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    bucket bytea NOT NULL CHECK (octet_length(bucket) = 32),
    admitted_at timestamptz NOT NULL DEFAULT statement_timestamp() CHECK (isfinite(admitted_at))
);
CREATE INDEX otp_reservation_bucket_time
    ON mathlogs_auth_fixture.otp_reservation (bucket, admitted_at);
CREATE INDEX otp_reservation_expiry
    ON mathlogs_auth_fixture.otp_reservation (admitted_at, id);

REVOKE ALL ON TABLE mathlogs_auth_fixture.otp_reservation FROM PUBLIC;
GRANT USAGE ON SCHEMA mathlogs_auth_fixture TO mathlogs_m2_auth;
GRANT SELECT (bucket, admitted_at), INSERT (bucket)
    ON mathlogs_auth_fixture.otp_reservation TO mathlogs_m2_auth;

-- App roles can prune only old reservations, with a database-enforced work limit.
CREATE FUNCTION mathlogs_auth_fixture.prune_otp_reservations(batch_size integer)
RETURNS integer
LANGUAGE sql STRICT SECURITY DEFINER
SET search_path = pg_catalog
AS $cleanup$
    WITH expired AS (
        SELECT id FROM mathlogs_auth_fixture.otp_reservation
        WHERE admitted_at <= statement_timestamp() - interval '6 minutes'
        ORDER BY admitted_at, id
        LIMIT LEAST(GREATEST(batch_size, 0), 1024)
        FOR UPDATE SKIP LOCKED
    ),
    removed AS (
        DELETE FROM mathlogs_auth_fixture.otp_reservation AS reservation
        USING expired WHERE reservation.id = expired.id
        RETURNING reservation.id
    )
    SELECT count(*)::integer FROM removed
$cleanup$;
REVOKE ALL ON FUNCTION mathlogs_auth_fixture.prune_otp_reservations(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mathlogs_auth_fixture.prune_otp_reservations(integer)
    TO mathlogs_m2_auth;

COMMIT;

-- Rollback after stopping both workers and repeating the fixture guard as owner:
-- BEGIN;
-- DROP FUNCTION mathlogs_auth_fixture.prune_otp_reservations(integer);
-- DROP TABLE mathlogs_auth_fixture.otp_reservation;
-- DROP SCHEMA mathlogs_auth_fixture;
-- COMMIT;
-- Prefer stopping and discarding the disposable cluster when fixture state is no longer needed.
