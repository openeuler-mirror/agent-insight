CREATE TABLE IF NOT EXISTS platform_setting_documents (
  project_id varchar(128) NOT NULL,
  owner_id varchar(256) NOT NULL,
  setting_key varchar(80) NOT NULL,
  payload_json text NOT NULL,
  PRIMARY KEY (project_id, owner_id, setting_key)
);
