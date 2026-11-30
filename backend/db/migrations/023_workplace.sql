-- Welcome Wave - employee reimbursements & bill portal, strict leave planner, and team-scoped chat.
-- Every table is tenant-isolated under org_id with forced row-level security and live SSE notifications.

CREATE TABLE reimbursement_policies (
    org_id              uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    category            text NOT NULL CHECK (category IN ('equipment', 'learning', 'workspace', 'travel')),
    annual_limit_cents  integer NOT NULL CHECK (annual_limit_cents >= 0),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, category)
);

CREATE TABLE reimbursement_claims (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category      text NOT NULL CHECK (category IN ('equipment', 'learning', 'workspace', 'travel')),
    merchant      text NOT NULL CHECK (length(merchant) BETWEEN 1 AND 160),
    description   text NOT NULL DEFAULT '' CHECK (length(description) <= 600),
    amount_cents  integer NOT NULL CHECK (amount_cents > 0 AND amount_cents <= 10000000),
    currency      text NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
    incurred_on   date NOT NULL,
    receipt_uri   text NOT NULL,
    receipt_name  text NOT NULL DEFAULT 'receipt.pdf',
    receipt_mime  text NOT NULL DEFAULT 'application/pdf',
    status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'paid')),
    reviewer_id   uuid REFERENCES users(id) ON DELETE SET NULL,
    review_note   text NOT NULL DEFAULT '',
    reviewed_at   timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reimbursement_claims_project ON reimbursement_claims (project_id, created_at DESC);
CREATE INDEX reimbursement_claims_user ON reimbursement_claims (user_id, created_at DESC);

CREATE TABLE leave_policies (
    org_id                uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    leave_type            text NOT NULL CHECK (leave_type IN ('annual', 'sick', 'personal')),
    annual_days           numeric(5, 1) NOT NULL CHECK (annual_days >= 0),
    max_consecutive_days  integer NOT NULL DEFAULT 10 CHECK (max_consecutive_days >= 1),
    min_notice_days       integer NOT NULL DEFAULT 0 CHECK (min_notice_days >= 0),
    updated_at            timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, leave_type)
);

CREATE TABLE leave_requests (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    leave_type   text NOT NULL CHECK (leave_type IN ('annual', 'sick', 'personal')),
    start_date   date NOT NULL,
    end_date     date NOT NULL CHECK (end_date >= start_date),
    half_day     boolean NOT NULL DEFAULT false,
    days         numeric(4, 1) NOT NULL CHECK (days > 0),
    reason       text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
    handover_to  uuid REFERENCES users(id) ON DELETE SET NULL,
    status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
    reviewer_id  uuid REFERENCES users(id) ON DELETE SET NULL,
    review_note  text NOT NULL DEFAULT '',
    reviewed_at  timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leave_requests_project ON leave_requests (project_id, start_date DESC);
CREATE INDEX leave_requests_user ON leave_requests (user_id, start_date DESC);

CREATE TABLE team_channels (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id       uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    team_id          uuid REFERENCES teams(id) ON DELETE CASCADE,
    kind             text NOT NULL CHECK (kind IN ('project', 'team', 'dm')),
    slug             text NOT NULL CHECK (length(slug) BETWEEN 1 AND 120),
    name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    topic            text NOT NULL DEFAULT '' CHECK (length(topic) <= 300),
    dm_key           text,
    dm_participants  text[] NOT NULL DEFAULT '{}',
    created_by       uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (project_id, slug)
);
CREATE INDEX team_channels_project ON team_channels (project_id, kind, created_at);

CREATE TABLE team_messages (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    channel_id  uuid NOT NULL REFERENCES team_channels(id) ON DELETE CASCADE,
    sender_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
    parent_id   uuid REFERENCES team_messages(id) ON DELETE SET NULL,
    attachment  jsonb,
    reactions   jsonb NOT NULL DEFAULT '{}',
    pinned      boolean NOT NULL DEFAULT false,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_messages_channel ON team_messages (channel_id, created_at);

CREATE TABLE team_channel_reads (
    org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    channel_id    uuid NOT NULL REFERENCES team_channels(id) ON DELETE CASCADE,
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id)
);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY[
        'reimbursement_policies', 'reimbursement_claims',
        'leave_policies', 'leave_requests',
        'team_channels', 'team_messages', 'team_channel_reads'
    ] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
            USING (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
            WITH CHECK (org_id = nullif(current_setting('app.org_id', true), '')::uuid)$p$, t);
    END LOOP;
END $$;

DO $$
DECLARE pair text[];
BEGIN
    FOREACH pair SLICE 1 IN ARRAY ARRAY[
        ['reimbursement_policies', 'wallet'],
        ['reimbursement_claims', 'wallet'],
        ['leave_policies', 'leave'],
        ['leave_requests', 'leave'],
        ['team_channels', 'teamchat'],
        ['team_messages', 'teamchat']
    ] LOOP
        EXECUTE format(
            'CREATE TRIGGER ww_live AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION ww_live_notify(%L)',
            pair[1], pair[2]
        );
    END LOOP;
END $$;
