CREATE TABLE catalog_sync_sources (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES saas_tenants(id) ON DELETE CASCADE,
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('json','demo')),
    enabled boolean NOT NULL DEFAULT true,
    minutes int NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
    token_hash bytea,
    revision bigint NOT NULL DEFAULT 0,
    payload jsonb,
    applied_revision bigint NOT NULL DEFAULT 0,
    attempts int NOT NULL DEFAULT 0,
    due_at timestamptz NOT NULL DEFAULT now(),
    result jsonb,
    finished_at timestamptz
);
CREATE UNIQUE INDEX catalog_sync_source_name ON catalog_sync_sources (tenant_id, lower(name));
CREATE INDEX catalog_sync_due ON catalog_sync_sources (due_at) WHERE enabled AND revision > applied_revision;
CREATE TABLE catalog_sync_baseline (
    source_id uuid NOT NULL REFERENCES catalog_sync_sources(id) ON DELETE CASCADE,
    code text NOT NULL,
    property_id uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
    fields jsonb NOT NULL,
    PRIMARY KEY (source_id, code)
);
