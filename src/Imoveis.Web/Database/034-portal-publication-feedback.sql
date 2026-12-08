ALTER TABLE olx_feeds ADD COLUMN callback_key_hash bytea;
ALTER TABLE olx_listings ADD COLUMN submitted_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE olx_listings ADD COLUMN result_at timestamptz;
ALTER TABLE olx_listings ADD COLUMN result_status text
    CHECK (result_status IN ('published','rejected','removed'));
ALTER TABLE olx_listings ADD COLUMN result_detail text;
