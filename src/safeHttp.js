import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';

// Conservative IPv4-only policy. Reject IPv6 rather than risk mapped/reserved ranges.
export function publicIPv4(address) {
  if (isIP(address) !== 4) return false;
  const [a,b,c] = address.split('.').map(Number);
  return !(address === "168.63.129.16" || a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || b === 2 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
}
export async function restrictedGet(raw, { hosts = new Set(), allowPublicHosts = false, resolve = lookup, transport, timeoutMs = 4000, maxBytes = 32768, signal, rejectDownloads = false, allowQuery = false, googleDocsAccessToken } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once:true });
  if (signal?.aborted) abort();
  const timer = setTimeout(abort, timeoutMs);
  try {
    if (typeof raw !== "string" || raw.length > 2048) throw new Error();
    const url = new URL(raw);
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password || url.hash || (url.search&&!allowQuery) ||
        url.port || (!allowPublicHosts&&!hosts.has(url.hostname)) || isIP(url.hostname)) throw new Error();
    if(googleDocsAccessToken && (url.origin!=='https://docs.googleapis.com' || !/^\/v1\/documents\/[A-Za-z0-9_-]+$/.test(url.pathname)))throw new Error();
    // DNS itself is included in the deadline; pin the validated address into the socket lookup.
    const addresses = await Promise.race([resolve(url.hostname,{ all:true, verbatim:true }),
      new Promise((r,j) => { if (controller.signal.aborted) j(new Error()); else controller.signal.addEventListener('abort', () => j(new Error()), { once:true }); })]);
    if (!addresses.length || addresses.some(a => !publicIPv4(a.address))) throw new Error();
    return await new Promise((resolveResult,reject) => {
      const req = (transport || (url.protocol === 'https:' ? httpsRequest : httpRequest))(url, {
        method: 'GET', agent:false, signal:controller.signal,
        headers: { ...(googleDocsAccessToken?{Authorization:`Bearer ${googleDocsAccessToken}`} : {}), Accept:'text/plain, application/json', 'Accept-Encoding':'identity' },
        lookup: (host, options, callback) => callback(null, ...(options?.all ? [[{ address:addresses[0].address, family:4 }]] : [addresses[0].address,4])),
      }, res => {
        const chunks = []; let size = 0;
        if ((rejectDownloads && res.headers['content-disposition']) || Number(res.headers['content-length']) > maxBytes || res.statusCode < 200 || res.statusCode >= 300 || !/^(text\/|application\/json)/i.test(String(res.headers['content-type'] || '')) ||
            (res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity')) { res.destroy(); reject(new Error()); return; }
        res.on('data', chunk => { size += chunk.length; if (size > maxBytes) { res.destroy(); reject(new Error()); } else chunks.push(chunk); });
        res.on('end', () => resolveResult(Buffer.concat(chunks).toString('utf8')));
        res.on('error',reject); res.on('aborted', () => reject(new Error()));
      });
      req.on('error',reject); req.end();
    });
  } catch { throw new Error('HTTP GET blocked, unavailable, oversized, or timed out'); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort',abort); controller.abort(); }
}
