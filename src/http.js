// 抓取底层：限速 + 磁盘缓存 + 重试，不猛扫。
// 站点曾出现分类页 / 详情页连续超时，因此默认单并发、按域名限速、失败不写脏缓存。
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export function createFetcher(options = {}) {
  const {
    cacheDir = 'data/cache',
    rateLimitMs = 1200,
    timeoutMs = 20000,
    retries = 2,
    cacheMaxAgeMs = 7 * 24 * 3600 * 1000,
    fetchImpl = globalThis.fetch,
    verbose = false,
  } = options;
  if (cacheDir) mkdirSync(cacheDir, { recursive: true });
  const queue = new Map(); // host -> Promise chain
  const stats = { requests: 0, cacheHits: 0, failures: 0 };

  function cachePath(url) {
    const h = createHash('sha256').update(url).digest('hex').slice(0, 32);
    return join(cacheDir, `${h}.json`);
  }

  function readCache(url, force) {
    if (!cacheDir || force) return null;
    const p = cachePath(url);
    if (!existsSync(p)) return null;
    try {
      const obj = JSON.parse(readFileSync(p, 'utf8'));
      if (Date.now() - obj.fetchedAt > cacheMaxAgeMs) return null;
      return obj;
    } catch {
      return null;
    }
  }

  function writeCache(url, status, body) {
    if (!cacheDir || status < 200 || status >= 300) return;
    writeFileSync(cachePath(url), JSON.stringify({ url, status, body, fetchedAt: Date.now() }), 'utf8');
  }

  function throttled(host, task) {
    const prev = queue.get(host) ?? Promise.resolve();
    const next = prev.then(async () => {
      const gap = Math.max(0, rateLimitMs - (Date.now() - (queue.get(`${host}:last`) ?? 0)));
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      queue.set(`${host}:last`, Date.now());
      return task();
    });
    queue.set(host, next.catch(() => {}));
    return next;
  }

  async function get(url, { force = false } = {}) {
    const hit = readCache(url, force);
    if (hit) {
      stats.cacheHits++;
      return { ...hit, fromCache: true };
    }
    const host = new URL(url).host;
    return throttled(host, async () => {
      let lastErr;
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const res = await fetchImpl(url, {
              signal: controller.signal,
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                'Accept-Language': 'zh-CN,zh;q=0.9',
              },
            });
            const body = await res.text();
            stats.requests++;
            if (res.status >= 500 || res.status === 429) {
              lastErr = new Error(`HTTP ${res.status} ${url}`);
              if (attempt < retries) {
                await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
                continue;
              }
              throw lastErr;
            }
            if (res.status >= 400) throw new Error(`HTTP ${res.status} ${url}`);
            writeCache(url, res.status, body);
            if (verbose) console.error(`[fetch] ${url} ${res.status} ${body.length}B`);
            return { url, status: res.status, body, fetchedAt: Date.now(), fromCache: false };
          } finally {
            clearTimeout(timer);
          }
        } catch (e) {
          lastErr = e;
          stats.failures++;
          if (verbose) console.error(`[fetch fail ${attempt + 1}/${retries + 1}] ${url}: ${e.message}`);
          if (attempt < retries) await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        }
      }
      throw lastErr;
    });
  }

  return { get, stats };
}
