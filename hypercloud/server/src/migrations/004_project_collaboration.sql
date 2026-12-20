ALTER TABLE hypercloud.rooms ADD COLUMN project_id uuid;
CREATE UNIQUE INDEX project_rooms_unique ON hypercloud.rooms (workspace_id, project_id) WHERE project_id IS NOT NULL;

ALTER TABLE hypercloud.messages ADD COLUMN reply_to_seq bigint;
ALTER TABLE hypercloud.messages ADD COLUMN message_kind text NOT NULL DEFAULT 'chat' CHECK (message_kind IN ('chat', 'system', 'kanban'));
ALTER TABLE hypercloud.messages ADD COLUMN metadata jsonb;
ALTER TABLE hypercloud.messages ADD CONSTRAINT messages_reply_fk FOREIGN KEY (room_id, reply_to_seq) REFERENCES hypercloud.messages (room_id, seq);
CREATE INDEX messages_by_reply ON hypercloud.messages (room_id, reply_to_seq) WHERE reply_to_seq IS NOT NULL;

CREATE TABLE hypercloud.message_reactions (
  room_id uuid NOT NULL,
  seq bigint NOT NULL,
  user_id uuid NOT NULL,
  emoji text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (room_id, seq, user_id, emoji),
  FOREIGN KEY (room_id, seq) REFERENCES hypercloud.messages (room_id, seq) ON DELETE CASCADE
);

CREATE TABLE hypercloud.contacts (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  user_id uuid NULL,
  display_name text NOT NULL,
  email text NOT NULL,
  personal_email text NOT NULL DEFAULT '',
  work_phone text NOT NULL DEFAULT '',
  personal_phone text NOT NULL DEFAULT '',
  company text NOT NULL DEFAULT '',
  job_title text NOT NULL DEFAULT '',
  department text NOT NULL DEFAULT '',
  office text NOT NULL DEFAULT '',
  birthday text NOT NULL DEFAULT '',
  links jsonb NOT NULL DEFAULT '[]'::jsonb,
  tags text[] NOT NULL DEFAULT '{}',
  avatar_url text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('outlook', 'ad', 'workspace', 'manual')),
  favorite boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX contacts_workspace_email ON hypercloud.contacts (workspace_id, lower(email)) WHERE email <> '';
CREATE INDEX contacts_by_workspace ON hypercloud.contacts (workspace_id, display_name, id);

CREATE TABLE hypercloud.project_channels (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  room_id uuid NOT NULL UNIQUE REFERENCES hypercloud.rooms(id) ON DELETE CASCADE,
  project_name text NOT NULL,
  main_bot_enabled boolean NOT NULL DEFAULT true,
  kanban_sync_enabled boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, project_id)
);

CREATE TABLE hypercloud.project_contacts (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  contact_id uuid NOT NULL REFERENCES hypercloud.contacts(id) ON DELETE CASCADE,
  -- Set by a project manager only after Core confirms this address has access.
  access_email text CHECK (access_email <> ''),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'lead', 'member', 'viewer')),
  role_label text NOT NULL DEFAULT '',
  in_charge_of text NOT NULL DEFAULT '',
  responsibilities text[] NOT NULL DEFAULT '{}',
  favorite boolean NOT NULL DEFAULT false,
  added_by uuid NOT NULL,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, project_id, contact_id)
);
CREATE INDEX project_contacts_by_contact ON hypercloud.project_contacts (workspace_id, contact_id);

ALTER TABLE hypercloud.contributions ADD COLUMN is_main_bot boolean NOT NULL DEFAULT false;

CREATE FUNCTION hypercloud.can_manage_project(wid uuid, pid uuid, member uuid) RETURNS boolean
LANGUAGE plpgsql STABLE AS $$
BEGIN
  -- Even an owner must identify a live project in this workspace. AppFlowy
  -- stores af_collab.oid as uuid and af_collab_member.oid as text.
  RETURN EXISTS (
    SELECT 1 FROM public.af_workspace_member m
      JOIN public.af_user u ON u.uid = m.uid
      JOIN public.af_workspace w ON w.workspace_id = m.workspace_id
      JOIN public.af_roles r ON r.id = m.role_id
      JOIN public.af_collab c ON c.workspace_id = m.workspace_id AND c.oid = pid
    WHERE m.workspace_id = wid AND u.uuid = member
      AND u.deleted_at IS NULL AND w.deleted_at IS NULL AND c.deleted_at IS NULL
      AND (c.owner_uid = u.uid OR r.name = 'Owner' OR EXISTS (
        SELECT 1 FROM public.af_collab_member cm
          JOIN public.af_permissions p ON p.id = cm.permission_id
        WHERE cm.uid = u.uid AND cm.oid = pid::text AND p.name = 'Full access'
      ))
  );
END;
$$;
