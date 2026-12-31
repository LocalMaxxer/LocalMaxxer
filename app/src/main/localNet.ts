import { BlockList, isIP } from 'net';

const LOCAL = new BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) LOCAL.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]] as const) LOCAL.addSubnet(ip, bits, 'ipv6');

function localHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const v = isIP(h);
  if (v) return LOCAL.check(h, v === 6 ? 'ipv6' : 'ipv4');
  return !h.includes('.') || /\.(localhost|local)$/.test(h);
}

/** True when the address is invalid, or on this PC or its local network, by itself or through its name. */
export async function reachesLocal(url: string, lookup: (host: string) => Promise<string[]>): Promise<boolean> {
  if (/^(blob|data):/i.test(url)) return false;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return true;
  }
  if (localHost(host)) return true;
  if (/^\[|^[\d.]+$/.test(host)) return false;
  // shortcut: a name that changes its address between this lookup and the connection gets through, pin the address if that matters.
  // A name that cannot be looked up here may still work through a proxy, and otherwise the request fails by itself.
  return (await lookup(host).catch(() => [])).some(localHost);
}
