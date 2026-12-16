import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The trusted job has no npm dependencies. Never pass its token as an argument,
// send it to the CDN or include the signed redirect in diagnostic output.
function request(method, url, body, binary = false) {
  const token = process.env.ATOMGIT_TOKEN;
  if (!token || /[\r\n"\\]/.test(token)) throw Error('Invalid ATOMGIT_TOKEN');
  const api = url.origin === 'https://api.atomgit.com';
  if (!api && !(binary && url.origin === 'https://actions-artifacts-cdn.atomgit.com')) throw Error('Invalid destination');
  if (url.username || url.password || /["\\]/.test(url.href)) throw Error('Invalid URL');
  const dir = mkdtempSync(join(tmpdir(), 'atomgit-comment-'));
  try {
    const config = join(dir, 'request'), headers = join(dir, 'headers'), response = join(dir, 'response');
    const header = api ? 'header = "Authorization: Bearer ' + token + '"\n' : '';
    writeFileSync(config, header + 'url = "' + url.href + '"\n', { mode: 0o600 });
    const args = ['-q', '-s', '--max-time', '25', '--max-filesize', '8388608', '-K', config,
      '-X', method, '-D', headers, '-o', response, '-w', '%{http_code}'];
    if (body) {
      const file = join(dir, 'payload');
      writeFileSync(file, JSON.stringify(body), { mode: 0o600 });
      args.push('-H', 'Content-Type: application/json', '--data-binary', '@' + file);
    }
    const status = Number(execFileSync('curl', args, { env: { PATH: process.env.PATH } }));
    if (status >= 200 && status < 300) {
      const bytes = readFileSync(response);
      return binary ? { bytes } : bytes.length ? JSON.parse(bytes) : null;
    }
    if (binary && api && status >= 300 && status < 400) {
      const location = readFileSync(headers, 'utf8').match(/^location:\s*(.+)$/im)?.[1].trim();
      const redirect = new URL(location);
      if (redirect.origin !== 'https://actions-artifacts-cdn.atomgit.com') throw Error('Unexpected artifact CDN');
      return request('GET', redirect, undefined, true);
    }
    throw Object.assign(Error('AtomGit HTTP ' + status), { status });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function atomGit(repository) {
  if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repository)) throw Error('Invalid repository');
  const url = (version, route) => new URL('https://api.atomgit.com/api/v' + version + '/repos/' + repository + route);
  return {
    get: async route => request('GET', url(route.startsWith('/actions/') ? 8 : 5, route)),
    save: async (number, id, body) => {
      if (!Number.isSafeInteger(number) || number < 1 || (id != null && !/^[1-9]\d*$/.test(id))) throw Error('Invalid comment target');
      return request(id ? 'PATCH' : 'POST', url(5, id ? '/pulls/comments/' + id : '/pulls/' + number + '/comments'), { body });
    },
    download: async id => {
      if (!/^\d{1,24}$/.test(id)) throw Error('Invalid artifact ID');
      return request('GET', url(8, '/actions/artifacts/' + id + '/zip'), undefined, true).bytes;
    },
  };
}
