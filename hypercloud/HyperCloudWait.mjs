import net from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';

function tcp(url) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: url.hostname, port: Number(url.port), timeout: 2000 });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
  });
}

async function reachable(url) {
  if (url.protocol === 'tcp:') return tcp(url);
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: 'manual' });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

const urls = process.argv.slice(2).map(value => new URL(value));
if (!urls.length || urls.some(url => !['tcp:', 'http:', 'https:'].includes(url.protocol))) process.exit(64);
while (!(await Promise.all(urls.map(reachable))).every(Boolean)) await wait(3000);
