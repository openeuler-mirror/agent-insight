CREATE TABLE IF NOT EXISTS evaluation_dataset_reference_points (
  cache_key varchar(64) PRIMARY KEY,
  points_json LONGTEXT NOT NULL
);
