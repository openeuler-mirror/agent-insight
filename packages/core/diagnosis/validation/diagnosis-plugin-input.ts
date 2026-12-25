import type { DiagnosisJson, DiagnosisOptionsSchema, DiagnosisPluginDescriptor, DiagnosisPluginResult, DiagnosisPluginSubmission } from '../interfaces/diagnosis-plugin-service';
import { diagnosisError, diagnosisIdentifier, diagnosisInput, diagnosisObject } from './diagnosis-input';
export const pluginError = (message: string, code = 'DIAGNOSIS_PROTOCOL_INVALID') => diagnosisError(code, 'invalid-input', message);
export const validPluginKey = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value);
export function assertJson(value: unknown, depth = 0): void {
  if (depth > 24) throw pluginError('Diagnosis JSON nesting exceeds the limit.');
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || !value) throw pluginError('Diagnosis values must be JSON.');
  if (Object.getPrototypeOf(value) !== Object.prototype && !Array.isArray(value)) throw pluginError('Diagnosis values must be plain JSON objects.');
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__','prototype','constructor'].includes(key)) throw pluginError('Unsafe diagnosis JSON key.');
    assertJson(item, depth + 1);
  }
}
const schemaFields = new Set(['type','properties','required','additionalProperties','items','enum','minimum','maximum','minItems','maxItems','maxLength']);
export function validateOptionsSchema(schema: DiagnosisOptionsSchema, depth = 0): void {
  if (depth > 12 || !schema || !['object','array','string','number','integer','boolean','null'].includes(schema.type) || Object.keys(schema).some(key => !schemaFields.has(key))) throw pluginError('Unsupported diagnosis options schema.');
  assertJson(schema);
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || !schema.enum.length)) throw pluginError('Option enums must be nonempty arrays.');
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') throw pluginError('Invalid additionalProperties option.');
  if (schema.properties !== undefined && (schema.type !== 'object' || !schema.properties || Array.isArray(schema.properties) || typeof schema.properties !== 'object')) throw pluginError('Invalid option properties.');
  if (schema.required !== undefined && (schema.type !== 'object' || !Array.isArray(schema.required) || schema.required.some(key => typeof key !== 'string'))) throw pluginError('Invalid required options.');
  for (const key of ['minimum','maximum'] as const) if (schema[key] !== undefined && (!['number','integer'].includes(schema.type) || !Number.isFinite(schema[key]))) throw pluginError('Invalid numeric option constraint.');
  for (const key of ['minItems','maxItems','maxLength'] as const) if (schema[key] !== undefined && (!Number.isSafeInteger(schema[key]) || schema[key]! < 0 || schema.type !== (key === 'maxLength' ? 'string' : 'array'))) throw pluginError('Invalid option length constraint.');
  if (schema.minimum !== undefined && schema.maximum !== undefined && schema.minimum > schema.maximum || schema.minItems !== undefined && schema.maxItems !== undefined && schema.minItems > schema.maxItems) throw pluginError('Invalid option range.');
  for (const child of Object.values(schema.properties ?? {})) validateOptionsSchema(child, depth + 1);
  if (schema.items && schema.type !== 'array') throw pluginError('Only array option schemas support items.');
  if (schema.items) validateOptionsSchema(schema.items, depth + 1);
  if (schema.type === 'array' && !schema.items) throw pluginError('Array option schemas require items.');
  for (const key of schema.required ?? []) if (!schema.properties?.[key]) throw pluginError('Required diagnosis option is not declared.');
}
export function validateOptions(value: unknown, schema: DiagnosisOptionsSchema, path = 'options'): void {
  assertJson(value);
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (schema.type === 'integer' ? typeof value !== 'number' || !Number.isSafeInteger(value) : type !== schema.type) throw pluginError('Invalid diagnosis option: ' + path, 'DIAGNOSIS_OPTIONS_INVALID');
  if (schema.enum && !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) throw pluginError('Unsupported diagnosis option: ' + path, 'DIAGNOSIS_OPTIONS_INVALID');
  if (typeof value === 'number' && (schema.minimum !== undefined && value < schema.minimum || schema.maximum !== undefined && value > schema.maximum)) throw pluginError('Diagnosis option is out of range: ' + path, 'DIAGNOSIS_OPTIONS_INVALID');
  if (typeof value === 'string' && schema.maxLength !== undefined && value.length > schema.maxLength) throw pluginError('Diagnosis option is too long: ' + path, 'DIAGNOSIS_OPTIONS_INVALID');
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems || schema.maxItems !== undefined && value.length > schema.maxItems) throw pluginError('Invalid diagnosis option count: ' + path, 'DIAGNOSIS_OPTIONS_INVALID');
    for (const item of value) validateOptions(item, schema.items!, path + '[]');
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const required of schema.required ?? []) if (!Object.hasOwn(record, required)) throw pluginError('Missing diagnosis option: ' + path + '.' + required, 'DIAGNOSIS_OPTIONS_INVALID');
    for (const [key, item] of Object.entries(record)) {
      if (schema.properties?.[key]) validateOptions(item, schema.properties[key], path + '.' + key);
      else if (schema.additionalProperties !== true) throw pluginError('Unsupported diagnosis option: ' + path + '.' + key, 'DIAGNOSIS_OPTIONS_INVALID');
    }
  }
}
export function pluginSubmission(value: unknown): DiagnosisPluginSubmission {
  const body = diagnosisObject(value);
  if (Object.keys(body).some(key => !['protocolVersion','analyzer','evidence','options','executionId'].includes(key)) || body.protocolVersion !== undefined && body.protocolVersion !== 1) throw pluginError('Unsupported diagnosis protocol or fields.');
  if(body.analyzer !== undefined && Object.keys(diagnosisObject(body.analyzer)).some(key=>!['key','version'].includes(key)))throw pluginError('Unsupported analyzer fields.');
  const executionId = body.executionId === undefined ? undefined : diagnosisIdentifier(body.executionId, 'execution ID');
  const evidence = body.evidence === undefined ? [] : body.evidence;
  if (!Array.isArray(evidence) || !evidence.length && !executionId) throw pluginError('Select an execution or evidence.');
  const parsed = evidence.length ? diagnosisInput({ evidence, ...(body.analyzer !== undefined && { analyzer: body.analyzer }) }) : { evidence: [], ...(body.analyzer !== undefined && { analyzer: { key: diagnosisIdentifier(diagnosisObject(body.analyzer).key,'analyzer key'), version: diagnosisIdentifier(diagnosisObject(body.analyzer).version,'analyzer version') } }) };
  const options = body.options ?? {}; diagnosisObject(options); assertJson(options);
  if (Buffer.byteLength(JSON.stringify(options)) > 64 * 1024) throw pluginError('Diagnosis options exceed the size limit.');
  return { ...parsed, protocolVersion: 1, executionId, options: options as NonNullable<DiagnosisPluginSubmission['options']> };
}
export function validatePluginResult(value: DiagnosisPluginResult, descriptor: DiagnosisPluginDescriptor): void {
  assertJson(value);
  if (!value || typeof value.summary !== 'string' || !value.summary.trim() || !Array.isArray(value.findings) || !value.report ||
      value.report.type !== descriptor.report.type || value.report.version !== descriptor.report.version || value.report.renderer !== descriptor.report.renderer || !Array.isArray(value.report.sections)) throw pluginError('The analyzer returned an incompatible report.', 'DIAGNOSIS_RESULT_INVALID');
  if(value.report.payload!==undefined&&(!value.report.payload||typeof value.report.payload!=='object'||Array.isArray(value.report.payload)))throw pluginError('Invalid diagnosis report payload.','DIAGNOSIS_RESULT_INVALID');
  if(value.skills!==undefined&&(!Array.isArray(value.skills)||value.skills.some(skill=>!skill||typeof skill.name!=='string'||!Number.isSafeInteger(skill.version)||skill.version<=0)))throw pluginError('Invalid diagnosis skill baseline.','DIAGNOSIS_RESULT_INVALID');
  for (const finding of value.findings) {
    if (!finding || typeof finding.code !== 'string' || typeof finding.explanation !== 'string' ||
        (finding.correctionGuidance !== undefined && typeof finding.correctionGuidance !== 'string') ||
        !Array.isArray(finding.evidence)) throw pluginError('The analyzer returned an invalid finding.', 'DIAGNOSIS_RESULT_INVALID');
  }
  for (const section of value.report.sections) {
    if (!section || typeof section.title !== 'string' || !['markdown','table','metrics','evidence'].includes(section.type)) throw pluginError('Unsupported diagnosis report section.', 'DIAGNOSIS_RESULT_INVALID');
    if (section.type === 'markdown' && typeof section.content !== 'string' || section.type === 'table' && (!Array.isArray(section.columns) || section.columns.some(c => typeof c !== 'string') || !Array.isArray(section.rows) || section.rows.some(row => !Array.isArray(row) || row.length !== section.columns.length)) || section.type === 'metrics' && (!Array.isArray(section.values) || section.values.some(v => typeof v.label !== 'string' || !['string','number'].includes(typeof v.value))) || section.type === 'evidence' && !Array.isArray(section.references)) throw pluginError('Invalid diagnosis report section content.', 'DIAGNOSIS_RESULT_INVALID');
  }
  if (Buffer.byteLength(JSON.stringify(value)) > 4 * 1024 ** 2) throw pluginError('The diagnosis report exceeds its read limit.', 'DIAGNOSIS_RESULT_INVALID');
}
