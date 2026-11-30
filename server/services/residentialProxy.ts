import https from 'https';
import http from 'http';
import zlib from 'zlib';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { getServerEnv } from '../env.ts';

export const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const BOT_USER_AGENTS = [
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Twitterbot/1.0',
  'LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)'
];

let botIndex = 0;
export function nextBotUserAgent(): string {
  const ua = BOT_USER_AGENTS[botIndex % BOT_USER_AGENTS.length];
  botIndex++;
  return ua;
}

const agentCache = new Map<string, HttpsProxyAgent<string>>();
function getProxyAgent(proxyUrl: string, forceFreshConnection = false): HttpsProxyAgent<string> {
  // DataImpulse rotates residential exit IPs on fresh TCP tunnels; un-pooled agent guarantees a new IP on retries
  if (forceFreshConnection) {
    return new HttpsProxyAgent(proxyUrl, { keepAlive: false });
  }
  let agent = agentCache.get(proxyUrl);
  if (!agent) {
    agent = new HttpsProxyAgent(proxyUrl, {
      keepAlive: true,
      maxSockets: 200
    });
    agentCache.set(proxyUrl, agent);
  }
  return agent;
}

export function isAllowedProxyHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'linkedin.com' ||
    h.endsWith('.linkedin.com') ||
    h === 'api.ipify.org' ||
    h === 'www.bing.com' ||
    h === 'bing.com'
  );
}

export interface ProxyFetchResponse {
  status: number;
  body: string;
  headers: Record<string, string | string[] | undefined>;
}

function decodeBody(buffer: Buffer, contentEncoding: string | undefined): string {
  const enc = (contentEncoding || '').toLowerCase();
  try {
    if (enc === 'gzip') return zlib.gunzipSync(buffer).toString('utf-8');
    if (enc === 'deflate') return zlib.inflateSync(buffer).toString('utf-8');
    if (enc === 'br') return zlib.brotliDecompressSync(buffer).toString('utf-8');
  } catch {
    // Fall back to raw UTF-8 if compressed framing is partial
  }
  return buffer.toString('utf-8');
}

export async function fetchViaResidentialProxy(
  targetUrl: string,
  customHeaders: Record<string, string> = {},
  overrideProxyUrl?: string,
  redirectsLeft = 5,
  forceFreshConnection = false
): Promise<ProxyFetchResponse> {
  const parsed = new URL(targetUrl);
  if (!isAllowedProxyHost(parsed.hostname)) {
    throw new Error(`Blocked outbound host: ${parsed.hostname}`);
  }

  const proxyUrl = overrideProxyUrl || getServerEnv().DATAIMPULSE_PROXY;
  const agent = getProxyAgent(proxyUrl, forceFreshConnection);
  const lib = parsed.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        agent,
        timeout: 25_000,
        headers: {
          'User-Agent': CHROME_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br',
          ...(forceFreshConnection ? { Connection: 'close' } : {}),
          ...customHeaders
        }
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if (status >= 300 && status < 400 && location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(location, targetUrl).toString();
          fetchViaResidentialProxy(nextUrl, customHeaders, proxyUrl, redirectsLeft - 1, forceFreshConnection)
            .then(resolve)
            .catch(reject);
          return;
        }

        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const enc = typeof res.headers['content-encoding'] === 'string' ? res.headers['content-encoding'] : undefined;
          resolve({
            status,
            body: decodeBody(buffer, enc),
            headers: res.headers as Record<string, string | string[] | undefined>
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Residential proxy request timed out'));
    });
    req.on('error', reject);
    req.end();
  });
}
