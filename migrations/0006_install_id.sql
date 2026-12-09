-- A stable per-phone id (kept in the iOS keychain, so it survives a reinstall).
-- A sign-in from the same install reuses its device row instead of adding one.
ALTER TABLE devices ADD COLUMN install_id TEXT;
CREATE INDEX devices_user_install ON devices (user_id, install_id);
ALTER TABLE login_codes ADD COLUMN install_id TEXT;
