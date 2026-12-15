CREATE TABLE whatsapp_accounts (
    tenant_id uuid PRIMARY KEY REFERENCES saas_tenants(id) ON DELETE CASCADE,
    phone_id text NOT NULL UNIQUE,
    graph_version text NOT NULL,
    template_name text NOT NULL,
    template_language text NOT NULL,
    secrets text NOT NULL,
    enabled boolean NOT NULL
);

CREATE TABLE whatsapp_messages (
    id uuid NOT NULL,
    tenant_id uuid NOT NULL REFERENCES saas_tenants(id) ON DELETE CASCADE,
    lead_id uuid NOT NULL,
    provider_id text,
    direction text NOT NULL CHECK(direction IN ('in','out')),
    state text NOT NULL CHECK(state IN ('received','sending','accepted','sent','delivered','read','failed','unknown')),
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    status_at timestamptz,
    FOREIGN KEY (tenant_id,lead_id) REFERENCES saas_leads(tenant_id,id) ON DELETE CASCADE,
    PRIMARY KEY (tenant_id,id),
    UNIQUE (tenant_id,provider_id)
);
CREATE INDEX whatsapp_messages_lead ON whatsapp_messages(tenant_id,lead_id,created_at DESC);

CREATE TABLE whatsapp_contacts (
    tenant_id uuid NOT NULL,
    phone text NOT NULL,
    lead_id uuid NOT NULL,
    PRIMARY KEY (tenant_id,phone),
    FOREIGN KEY (tenant_id,lead_id) REFERENCES saas_leads(tenant_id,id) ON DELETE CASCADE
);
