import type { IncomingMessage } from 'node:http';
import { isIP, SocketAddress } from 'node:net';

type RequestPeer = Pick<IncomingMessage, 'headers'> & { socket: Pick<IncomingMessage['socket'], 'remoteAddress'> };
export type ObservedIpResolver = (req: RequestPeer) => string | undefined;

function ipLiteral(value: string | undefined): string | undefined {
  const ip = value?.trim();
  if (!ip || ip.includes('%')) return;
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return;
  return new SocketAddress({ address: ip, family: 'ipv6' }).address.replace(/^::ffff:(?=\d+\.)/, '');
}

function publicIp(ip: string | undefined): string | undefined {
  if (!ip) return;
  if (isIP(ip) === 6) {
    const first = Number.parseInt(ip.split(':', 1)[0], 16);
    return first >= 0x2000 && first <= 0x3fff && !ip.startsWith('2001:db8:') && !ip.startsWith('3fff:') ? ip : undefined;
  }

  const [a, b, c] = ip.split('.').map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224 ||
      a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 ||
      a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2)) ||
      a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) ||
      a === 203 && b === 0 && c === 113) return;
  return ip;
}

export function createObservedIpResolver(env: NodeJS.ProcessEnv = process.env): ObservedIpResolver {
  const header = env.AGENT_INSIGHT_TRUSTED_PROXY_HEADER?.trim().toLowerCase();
  if (header && !['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip'].includes(header)) {
    throw new Error('Invalid AGENT_INSIGHT_TRUSTED_PROXY_HEADER');
  }
  const trusted = new Set((env.AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES ?? '').split(',').map(item => item.trim()).filter(Boolean).map(item => {
    const ip = ipLiteral(item);
    if (!ip) throw new Error('Invalid AGENT_INSIGHT_TRUSTED_PROXY_ADDRESSES');
    return ip;
  }));

  return req => {
    const peer = ipLiteral(req.socket.remoteAddress);
    if (!header || !peer || !trusted.has(peer)) return publicIp(peer);
    const supplied = req.headers[header];
    if (typeof supplied !== 'string') return;
    if (header !== 'x-forwarded-for') return publicIp(ipLiteral(supplied));
    // Walk backward from the socket peer through trusted hops, ignoring any client-supplied prefix.
    for (const hop of supplied.split(',').reverse()) {
      const ip = ipLiteral(hop);
      if (!ip) return;
      if (!trusted.has(ip)) return publicIp(ip);
    }
  };
}
