CREATE INDEX runs_by_schedule ON hypercloud.runs (schedule_id, created_at DESC, id DESC) WHERE schedule_id IS NOT NULL;
