import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { ApplicationError } from './errors/runtime';
import type { ErrorCategory } from './errors/error-code';
import type { DocumentParser } from './shared-interfaces/document-parser';

export function documentError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

async function extractEmbeddedPdf(data: Uint8Array, maxCharacters: number, signal?: AbortSignal) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    data,
    isEvalSupported: false,
    disableFontFace: true,
    standardFontDataUrl: join(assets, 'standard_fonts') + sep,
    cMapUrl: join(assets, 'cmaps') + sep,
    cMapPacked: true,
  });
  const cancel = () => { void task.destroy().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    signal?.throwIfAborted();
    const document = await task.promise;
    const pages: string[] = [];
    let length = 0;
    for (let number = 1; number <= document.numPages; number++) {
      signal?.throwIfAborted();
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();
      const text = items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
      page.cleanup();
      length += text.length + 1;
      if (length > maxCharacters + 1) {
        throw documentError('DOCUMENT_TEXT_TOO_LARGE', 'payload-too-large', 'The extracted text exceeds the size limit.');
      }
      if (text) pages.push(text);
    }
    return pages.join('\n');
  } finally {
    signal?.removeEventListener('abort', cancel);
    await task.destroy();
  }
}

export function createDocumentParser(pdfExecutable?: string, embeddedPdfMaxCharacters?: number): DocumentParser {
  if (pdfExecutable && !isAbsolute(pdfExecutable)) throw new Error('PLATFORM_PDFTOTEXT_BINARY must be an absolute path');
  const invalid = () => documentError('DOCUMENT_TEXT_INVALID', 'invalid-content', 'The upload is not valid UTF-8 text.');
  const pdfInvalid = () => documentError('DOCUMENT_PDF_INVALID', 'invalid-content', 'Text could not be extracted from the PDF.');
  const limit = 8 * 1024 ** 2;
  return {
    async parse(context, { filename, mediaType, bytes }) {
      const header = Buffer.from(bytes.subarray(0, 5)).toString('ascii');
      if (header === '%PDF-' || filename.toLowerCase().endsWith('.pdf') || mediaType === 'application/pdf') {
        if (header !== '%PDF-') throw pdfInvalid();
        if (!pdfExecutable && embeddedPdfMaxCharacters) {
          try {
            const timeout = AbortSignal.timeout(15_000);
            const signal = context.signal ? AbortSignal.any([context.signal, timeout]) : timeout;
            const content = await extractEmbeddedPdf(bytes, embeddedPdfMaxCharacters, signal);
            if (!content) throw pdfInvalid();
            return { content };
          } catch (error) {
            if (error instanceof ApplicationError || context.signal?.aborted) throw error;
            throw pdfInvalid();
          }
        }
        if (!pdfExecutable) throw documentError('DOCUMENT_PDF_PARSER_UNAVAILABLE', 'unavailable', 'The PDF parser is unavailable.');
        return new Promise((resolve, reject) => {
          const signal = AbortSignal.timeout(15_000);
          const child = spawn(pdfExecutable, ['-enc', 'UTF-8', '-nopgbrk', '-', '-'], {
            env: { LANG: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'ignore'],
            signal: context.signal ? AbortSignal.any([context.signal, signal]) : signal, killSignal: 'SIGKILL',
          });
          const chunks: Buffer[] = [];
          let size = 0;
          child.stdout.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > limit) child.kill('SIGKILL');
            else chunks.push(chunk);
          });
          child.stdin.on('error', () => {});
          child.once('error', error => reject('code' in error && error.code === 'ENOENT' ?
            documentError('DOCUMENT_PDF_PARSER_UNAVAILABLE', 'unavailable', 'The PDF parser is unavailable.') : pdfInvalid()));
          child.once('close', status => {
            if (status === 0 && size <= limit) resolve({ content: Buffer.concat(chunks).toString('utf8') });
            else reject(pdfInvalid());
          });
          child.stdin.end(bytes);
        });
      }
      if (bytes.includes(0)) throw invalid();
      try { return { content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; }
      catch { throw invalid(); }
    },
  };
}
