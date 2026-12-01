CREATE FUNCTION hypercloud.is_workspace_member(wid uuid, member uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.af_workspace_member m
      JOIN public.af_user u ON u.uid = m.uid
      JOIN public.af_workspace w ON w.workspace_id = m.workspace_id
    WHERE m.workspace_id = wid AND u.uuid = member
      AND u.deleted_at IS NULL AND w.deleted_at IS NULL
  );
END;
$$;

CREATE TABLE hypercloud.rooms (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  name text NOT NULL,
  seq bigint NOT NULL DEFAULT 0 CHECK (seq BETWEEN 0 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE hypercloud.participants (
  room_id uuid NOT NULL REFERENCES hypercloud.rooms,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'member')),
  PRIMARY KEY (room_id, user_id)
);
CREATE UNIQUE INDEX room_owner ON hypercloud.participants (room_id) WHERE role = 'owner';
CREATE INDEX rooms_by_user ON hypercloud.participants (user_id, room_id);

CREATE TABLE hypercloud.contributions (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES hypercloud.rooms,
  owner_id uuid NOT NULL,
  bot_id text NOT NULL,
  display_name text NOT NULL,
  capabilities text[] NOT NULL,
  revoked_at timestamptz
);
CREATE UNIQUE INDEX active_room_bots ON hypercloud.contributions (room_id, owner_id, bot_id) WHERE revoked_at IS NULL;

CREATE TABLE hypercloud.messages (
  room_id uuid NOT NULL REFERENCES hypercloud.rooms,
  seq bigint NOT NULL,
  author_id uuid NOT NULL,
  text text NOT NULL,
  bot_id text,
  display_name text,
  run_id uuid UNIQUE,
  client_request_id text,
  mention_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (room_id, seq),
  UNIQUE (room_id, author_id, client_request_id),
  CHECK ((bot_id IS NULL) = (run_id IS NULL))
);

CREATE TABLE hypercloud.schedules (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  room_id uuid REFERENCES hypercloud.rooms,
  name text NOT NULL,
  bot_id text NOT NULL,
  prompt text NOT NULL,
  trigger jsonb NOT NULL,
  enabled boolean NOT NULL,
  missed_run_policy text NOT NULL CHECK (missed_run_policy IN ('run_once', 'skip')),
  next_run_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX due_schedules ON hypercloud.schedules (next_run_at, id) WHERE enabled AND next_run_at IS NOT NULL;
CREATE INDEX schedules_by_user ON hypercloud.schedules (owner_id, workspace_id, created_at);

CREATE TABLE hypercloud.runs (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  room_id uuid REFERENCES hypercloud.rooms,
  owner_id uuid NOT NULL,
  requested_by uuid NOT NULL,
  contribution_id uuid REFERENCES hypercloud.contributions,
  bot_id text NOT NULL,
  display_name text NOT NULL,
  capabilities text[],
  prompt text NOT NULL,
  trigger_seq bigint,
  schedule_id uuid,
  scheduled_for timestamptz,
  client_request_id text,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'claimed', 'awaiting_owner_approval', 'running', 'succeeded', 'failed', 'cancelled', 'expired')),
  progress integer CHECK (progress BETWEEN 0 AND 100),
  worker_id uuid,
  lease_token uuid,
  lease_until timestamptz,
  started_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (room_id, trigger_seq) REFERENCES hypercloud.messages (room_id, seq),
  UNIQUE (room_id, trigger_seq),
  UNIQUE (schedule_id, scheduled_for),
  UNIQUE (schedule_id, client_request_id)
);
CREATE INDEX runs_by_worker ON hypercloud.runs (owner_id, workspace_id, created_at)
  WHERE status IN ('queued', 'claimed', 'awaiting_owner_approval', 'running');
CREATE INDEX runs_by_room ON hypercloud.runs (room_id, created_at DESC);
CREATE INDEX live_runs_by_expiry ON hypercloud.runs (expires_at)
  WHERE status IN ('queued', 'claimed', 'awaiting_owner_approval', 'running');

CREATE TABLE hypercloud.workers (
  user_id uuid NOT NULL,
  worker_id uuid NOT NULL,
  session_id uuid NOT NULL,
  alive_until timestamptz NOT NULL,
  PRIMARY KEY (user_id, worker_id)
);
CREATE INDEX worker_expiry ON hypercloud.workers (alive_until);

CREATE TABLE hypercloud.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL,
  room_id uuid,
  user_id uuid,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (room_id IS NOT NULL OR user_id IS NOT NULL)
);
CREATE INDEX room_events ON hypercloud.events (room_id, id) WHERE user_id IS NULL;
CREATE INDEX user_events ON hypercloud.events (user_id, id) WHERE user_id IS NOT NULL;
CREATE INDEX events_by_age ON hypercloud.events (created_at);
