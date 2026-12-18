CREATE TABLE IF NOT EXISTS evaluation_dataset_version_aliases (
  alias_key varchar(64) PRIMARY KEY,
  dataset_id varchar(36) NOT NULL,
  revision varchar(19) NOT NULL,
  digest varchar(71) NOT NULL
);
