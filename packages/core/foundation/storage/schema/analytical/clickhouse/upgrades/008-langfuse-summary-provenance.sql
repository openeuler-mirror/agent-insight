ALTER TABLE observation_trace_summaries
  ADD COLUMN IF NOT EXISTS langfuse_has_query UInt8,
  ADD COLUMN IF NOT EXISTS langfuse_has_answer UInt8;
