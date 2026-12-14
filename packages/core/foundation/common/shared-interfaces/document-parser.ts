import type { CallContext } from '../context/call-context';

export interface UploadedDocument {
  readonly filename: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface DocumentParser {
  parse(context: CallContext, document: UploadedDocument): Promise<{ readonly content: string }>;
}
