export const messageFacts = Object.freeze({
  total_lines: 2000,
  root_ssh_failures: 351,
  top_source: '192.0.2.10',
  top_source_failures: 80,
});

const sources = [
  [messageFacts.top_source, 80],
  ['192.0.2.11', 69],
  ['192.0.2.12', 68],
  ['192.0.2.13', 67],
  ['192.0.2.14', 67],
];
const failures = sources.flatMap(([source, count]) => Array.from({ length: count }, () =>
  'sshd: pam_unix(sshd:auth): authentication failure; rhost=' + source + ' user=root'));
const otherEvents = Array.from({ length: messageFacts.total_lines - failures.length }, (_, index) => index % 2
  ? 'sshd: Accepted publickey for root from 198.51.100.20'
  : 'sshd: pam_unix(sshd:auth): authentication failure; rhost=203.0.113.30 user=guest');
export const messageLog = [...failures, ...otherEvents]
  .map((message, index) => 'Jan 10 09:00:00 e2e-host event=' + (index + 1) + ' ' + message)
  .join('\n') + '\n';
