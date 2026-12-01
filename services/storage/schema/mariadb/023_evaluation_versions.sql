CREATE TABLE evaluation_version_heads (
  workspace_id VARCHAR(256) NOT NULL,
  id VARCHAR(256) NOT NULL,
  owner_principal_id VARCHAR(256) NOT NULL,
  business_key CHAR(64) NOT NULL,
  business_id TEXT NOT NULL,
  kind VARCHAR(16) NOT NULL CHECK(kind IN ('agent','dataset','evaluator')),
  published_version BIGINT NOT NULL CHECK(published_version >= 0),
  revision BIGINT NOT NULL CHECK(revision >= 0),
  archived INTEGER NOT NULL CHECK(archived IN (0,1)),
  created_ms BIGINT NOT NULL,
  updated_ms BIGINT NOT NULL,
  PRIMARY KEY(workspace_id,id),
  UNIQUE(workspace_id,business_key)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_nopad_bin;

-- next statement

CREATE TABLE evaluation_versions (
  workspace_id VARCHAR(256) NOT NULL,
  id VARCHAR(256) NOT NULL,
  asset_id VARCHAR(256) NOT NULL,
  version BIGINT NOT NULL CHECK(version >= 1),
  content_hash CHAR(64) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  payload_ref TEXT NOT NULL,
  native_release_id VARCHAR(256),
  note TEXT NOT NULL,
  source VARCHAR(100) NOT NULL,
  created_ms BIGINT NOT NULL,
  PRIMARY KEY(workspace_id,id),
  UNIQUE(workspace_id,asset_id,version),
  FOREIGN KEY(workspace_id,asset_id) REFERENCES evaluation_version_heads(workspace_id,id)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_nopad_bin;

-- next statement

CREATE TABLE evaluation_version_drafts (
  workspace_id VARCHAR(256) NOT NULL,
  asset_id VARCHAR(256) NOT NULL,
  base_version BIGINT NOT NULL,
  revision BIGINT NOT NULL CHECK(revision >= 1),
  payload_hash CHAR(64) NOT NULL,
  payload_ref TEXT NOT NULL,
  updated_ms BIGINT NOT NULL,
  PRIMARY KEY(workspace_id,asset_id),
  FOREIGN KEY(workspace_id,asset_id,base_version) REFERENCES evaluation_versions(workspace_id,asset_id,version)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_nopad_bin;
