import { observationError } from './observation-errors';
import type { TraceTagDraft } from '../interfaces/trace-service';

export function parseTraceTagDraft(input: unknown): TraceTagDraft {
  const invalid = () => observationError('TRACE_TAG_INVALID', 'invalid-input', 'Provide a tag name, description, kind and RGB color.');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid();
  const { name, description, kind, color } = input as Record<string, unknown>;
  if (Object.keys(input).length !== 4 || typeof name !== 'string' || !name.trim() ||
      (description !== null && typeof description !== 'string') ||
      (kind !== 'version' && kind !== 'business') ||
      typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw invalid();
  return { name: name.trim(), description: description?.trim() || null, kind, color: color.toLowerCase() };
}

export function parseTraceTagId(input: unknown): string {
  if (typeof input !== 'string' || !input || input !== input.trim() || /[\u0000-\u001f\u007f/]/u.test(input)) {
    throw observationError('TRACE_TAG_ID_INVALID', 'invalid-input', 'Provide a valid tag ID.');
  }
  return input;
}

export function parseExecutionTagIds(input: unknown): string[] {
  const invalid = () => observationError('TRACE_TAG_BINDINGS_INVALID', 'invalid-input', 'Provide an array of unique tag IDs.');
  if (!input || typeof input !== 'object' || Array.isArray(input) || !('tagIds' in input) ||
      Object.keys(input).length !== 1 || !Array.isArray(input.tagIds)) throw invalid();
  const ids = input.tagIds.map(parseTraceTagId);
  if (new Set(ids).size !== ids.length) throw invalid();
  return ids;
}
