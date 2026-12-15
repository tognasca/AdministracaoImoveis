CREATE TABLE pdf_jobs (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES saas_tenants(id) ON DELETE CASCADE,
    filename text NOT NULL,
    model text NOT NULL CHECK (model IN ('auto','generic','kallas')),
    original_file bytea NOT NULL CHECK (octet_length(original_file) BETWEEN 5 AND 8000000),
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','ready','failed')),
    attempts int NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    created_at timestamptz NOT NULL DEFAULT now(),
    available_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
    lease_id uuid,
    result jsonb,
    error text
);

CREATE INDEX pdf_jobs_tenant_idx ON pdf_jobs(tenant_id, created_at DESC);
CREATE INDEX pdf_jobs_worker_idx ON pdf_jobs(available_at, created_at) WHERE state IN ('queued','running');
CREATE INDEX pdf_jobs_expiry_idx ON pdf_jobs(expires_at);
