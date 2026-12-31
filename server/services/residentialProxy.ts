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
    const workerConc = Math.max(1, Number(process.env.WORKER_CONCURRENCY || 50) || 50);
    agent = new HttpsProxyAgent(proxyUrl, {
      keepAlive: true,
      maxSockets: Math.max(200, workerConc * 6)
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
    h === 'linkedin.cn' ||
    h.endsWith('.linkedin.cn') ||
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

const TRANSIENT_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504, 999]);

function singleRequestViaProxy(
  targetUrl: string,
  customHeaders: Record<string, string>,
  proxyUrl: string,
  forceFreshConnection: boolean
): Promise<ProxyFetchResponse> {
  const parsed = new URL(targetUrl);
  if (!isAllowedProxyHost(parsed.hostname)) {
    throw new Error(`Blocked outbound host: ${parsed.hostname}`);
  }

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

export interface ProxyFetchOptions {
  retries?: number;
}

export async function fetchViaResidentialProxy(
  targetUrl: string,
  customHeaders: Record<string, string> = {},
  overrideProxyUrl?: string,
  redirectsLeft = 5,
  forceFreshConnection = false,
  options: ProxyFetchOptions = {}
): Promise<ProxyFetchResponse> {
  const maxAttempts = Math.max(1, options.retries ?? 3);
  const proxyUrl = overrideProxyUrl || getServerEnv().DATAIMPULSE_PROXY;

  let currentUrl = targetUrl.trim();
  if (!currentUrl.startsWith('http://') && !currentUrl.startsWith('https://')) {
    currentUrl = `https://${currentUrl}`;
  }
  currentUrl = currentUrl.replace(/^(https?:\/\/)(linkedin\.com)/i, '$1www.linkedin.com');
  let remainingRedirects = redirectsLeft;

  while (true) {
    const parsed = new URL(currentUrl);
    if (!isAllowedProxyHost(parsed.hostname)) {
      throw new Error(`Blocked outbound host: ${parsed.hostname}`);
    }

    let lastErr: Error | null = null;
    let res: ProxyFetchResponse | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // Force fresh TCP tunnel on retries so DataImpulse rotates to a new residential exit IP
      const useFresh = forceFreshConnection || attempt > 1;
      try {
        res = await singleRequestViaProxy(currentUrl, customHeaders, proxyUrl, useFresh);
        if (res.status === 404) {
          return res;
        }
        if (TRANSIENT_STATUS_CODES.has(res.status) && attempt < maxAttempts) {
          const backoffMs = 600 * attempt + Math.floor(Math.random() * 500);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
        break;
      } catch (err: any) {
        lastErr = err instanceof Error ? err : new Error(String(err));
        if (attempt < maxAttempts) {
          const backoffMs = 600 * attempt + Math.floor(Math.random() * 500);
          await new Promise((r) => setTimeout(r, backoffMs));
        }
      }
    }

    if (!res) {
      throw lastErr || new Error('Residential proxy request failed after retries');
    }

    const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;
    if (res.status >= 300 && res.status < 400 && location && remainingRedirects > 0) {
      remainingRedirects--;
      currentUrl = new URL(location, currentUrl)
        .toString()
        .replace(/^(https?:\/\/)(linkedin\.com)/i, '$1www.linkedin.com');
      continue;
    }

    return res;
  }
}
