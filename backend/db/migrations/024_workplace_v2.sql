-- Welcome Wave - Workplace v2: AI Bill Forensics persistence, Leave handover briefs,
-- and next-generation Squad Chat (editing, interactive polls, metadata cards, bookmarks, live huddles).
-- Every new table is tenant-isolated under org_id with forced row-level security.

ALTER TABLE reimbursement_claims
    ADD COLUMN IF NOT EXISTS receipt_hash text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS ai_analysis jsonb;

ALTER TABLE reimbursement_claims
    DROP CONSTRAINT IF EXISTS reimbursement_claims_status_check;

ALTER TABLE reimbursement_claims
    ADD CONSTRAINT reimbursement_claims_status_check
    CHECK (status IN ('pending', 'approved', 'rejected', 'paid', 'withdrawn'));

CREATE INDEX IF NOT EXISTS reimbursement_claims_hash ON reimbursement_claims (org_id, receipt_hash)
    WHERE receipt_hash <> '';

ALTER TABLE leave_requests
    ADD COLUMN IF NOT EXISTS handover_notes text NOT NULL DEFAULT '' CHECK (length(handover_notes) <= 600);

ALTER TABLE team_messages
    ADD COLUMN IF NOT EXISTS edited_at timestamptz,
    ADD COLUMN IF NOT EXISTS poll jsonb,
    ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS team_message_bookmarks (
    org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    message_id  uuid NOT NULL REFERENCES team_messages(id) ON DELETE CASCADE,
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_message_bookmarks_user ON team_message_bookmarks (project_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS team_huddles (
    channel_id   uuid PRIMARY KEY REFERENCES team_channels(id) ON DELETE CASCADE,
    org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title        text NOT NULL DEFAULT '' CHECK (length(title) <= 140),
    started_by   uuid REFERENCES users(id) ON DELETE SET NULL,
    participants jsonb NOT NULL DEFAULT '[]',
    active       boolean NOT NULL DEFAULT false,
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS team_huddles_project ON team_huddles (project_id, active);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['team_message_bookmarks', 'team_huddles'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        IF NOT EXISTS (
            SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation'
        ) THEN
            EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
                USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
                WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$, t);
        END IF;
    END LOOP;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ww_live' AND tgrelid = 'team_huddles'::regclass) THEN
        CREATE TRIGGER ww_live AFTER INSERT OR UPDATE OR DELETE ON team_huddles
            FOR EACH ROW EXECUTE FUNCTION ww_live_notify('teamchat');
    END IF;
END $$;
