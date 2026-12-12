import { PolicyError } from './policy.js';
import { getService } from './utils.js';

export const BASE_PATH = '/plugins/subagent-hub';
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Allow loopback HTTP/HTTPS origins and Electron dsh-app://app.
 * Missing Origin is permitted unless Sec-Fetch-Site is cross-site.
 * @param {string | undefined | null} origin
 * @returns {boolean}
 */
export function isAllowedOrigin(origin) {
  if (origin === undefined) return true;
  if (typeof origin !== 'string') return false;
  const trimmed = origin.trim();
  if (!trimmed || trimmed === 'null') return false;
  if (trimmed === 'dsh-app://app') return true;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) return false;

  const host = parsed.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

function sendJson(res, statusCode, payload, extraHeaders = {}, isHead = false) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  if (isHead) res.end();
  else res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Request body exceeds 64 KB limit');
        err.statusCode = 413;
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });
    req.on('error', (err) => reject(err));
  });
}

/**
 * Create the HTTP handler for /plugins/subagent-hub/*.
 * @param {{ ctx?: any, runtime: import('./runtime.js').CrewRuntime }} options
 */
export function createHubHandler({ ctx, runtime }) {
  return async function hubHandler(req, res) {
    const method = (req.method || 'GET').toUpperCase();
    const isHead = method === 'HEAD';

    const origin = req.headers?.origin;
    const secFetchSite = String(req.headers?.['sec-fetch-site'] || '').toLowerCase();
    if (!isAllowedOrigin(origin) || secFetchSite === 'cross-site') {
      sendJson(res, 403, { error: 'Forbidden origin', code: 'FORBIDDEN_ORIGIN' }, {}, isHead);
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      sendJson(res, 400, { error: 'Malformed URL', code: 'BAD_REQUEST' }, {}, isHead);
      return;
    }

    const pathname = url.pathname;
    if (pathname !== BASE_PATH && !pathname.startsWith(`${BASE_PATH}/`)) {
      sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' }, {}, isHead);
      return;
    }

    const subPath = pathname.slice(BASE_PATH.length);

    if (subPath === '/state') {
      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, { error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, HEAD' }, isHead);
        return;
      }
      try {
        const cwd = url.searchParams.get('cwd') || undefined;
        const snapshot = await runtime.listSubagentsSnapshot({
          includeRoles: true,
          includeModels: true,
          includeHistory: true,
          cwd,
        });
        sendJson(res, 200, {
          generatedAt: new Date().toISOString(),
          config: runtime.config,
          roles: snapshot.roles,
          availableModels: snapshot.availableModels,
          members: snapshot.members,
          history: snapshot.history,
        }, {}, isHead);
      } catch (err) {
        sendJson(res, 500, { error: err?.message || String(err), code: 'INTERNAL_ERROR' }, {}, isHead);
      }
      return;
    }

    if (subPath === '/config') {
      if (method !== 'PUT') {
        sendJson(res, 405, { error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'PUT' }, isHead);
        return;
      }
      try {
        const body = await readJsonBody(req);
        const saved = await runtime.updateConfig(body);
        sendJson(res, 200, { ok: true, config: saved });
      } catch (err) {
        const status = err instanceof PolicyError ? 400 : (err?.statusCode || 400);
        sendJson(res, status, { error: err?.message || String(err), code: err?.code || 'INVALID_CONFIG' });
      }
      return;
    }

    const overrideMatch = /^\/members\/([^/]+)\/override$/.exec(subPath);
    if (overrideMatch) {
      if (method !== 'POST') {
        sendJson(res, 405, { error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST' }, isHead);
        return;
      }
      let memberName;
      try {
        memberName = decodeURIComponent(overrideMatch[1]);
      } catch {
        sendJson(res, 400, { error: 'Invalid member name encoding', code: 'BAD_REQUEST' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const updated = await runtime.overrideMemberModel(memberName, {
          model: body.model,
          effort: body.effort,
        });
        sendJson(res, 200, { ok: true, member: updated });
      } catch (err) {
        let status = err?.statusCode || 400;
        if (err instanceof PolicyError) {
          status = err.code === 'MEMBER_NOT_FOUND' ? 404 : (err.code === 'MEMBER_ACTIVE' ? 409 : 400);
        }
        sendJson(res, status, { error: err?.message || String(err), code: err?.code || 'OVERRIDE_FAILED' });
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' }, {}, isHead);
  };
}

/**
 * Register /plugins/subagent-hub prefix route on ctx.webServer.
 */
export function registerHubRoutes(ctx, runtime) {
  const webServer = getService(ctx, 'webServer');
  if (!webServer || typeof webServer.register !== 'function') {
    throw new Error('dsh-subagent-hub: webServer service is unavailable');
  }
  return webServer.register({
    kind: 'prefix',
    path: BASE_PATH,
    handler: createHubHandler({ ctx, runtime }),
  });
}
