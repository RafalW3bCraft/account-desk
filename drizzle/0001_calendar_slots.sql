CREATE UNIQUE INDEX desk_slot ON desks(owner, json_extract(payload,'$.booking')) WHERE json_extract(payload,'$.booking') IS NOT NULL;
