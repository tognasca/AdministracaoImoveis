CREATE INDEX properties_tenant_sync_idx ON properties(tenant_id, modified_at, id);

CREATE FUNCTION imoveis_touch_gallery_property() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE properties SET modified_at = clock_timestamp()
    WHERE id = COALESCE(NEW.property_id, OLD.property_id);
    RETURN NULL;
END;
$$;

CREATE TRIGGER imoveis_touch_gallery_property_trigger
AFTER INSERT OR UPDATE OF slot, content_type OR DELETE ON photos
FOR EACH ROW EXECUTE FUNCTION imoveis_touch_gallery_property();
