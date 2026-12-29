ALTER TABLE observation_trace_summaries
  ADD COLUMN IF NOT EXISTS trace_host Nullable(String) AFTER output_text;
