import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  getAnonServerSupabase,
  getServiceRoleSupabase,
  getAuthenticatedServerSupabase,
  isServiceRoleConfigured,
  resetServerSupabaseClients,
} from '../src/server/db.ts';
import { handleApiRequest } from '../src/server/router.ts';

function createMockReqRes(method: string, url: string, headers: Record<string, string> = {}) {
  const req = new EventEmitter() as IncomingMessage & {
    method: string;
    url: string;
    headers: Record<string, string>;
    readableEnded: boolean;
  };
  req.method = method;
  req.url = url;
  req.headers = { host: 'localhost:5173', ...headers };
  req.readableEnded = true;

  let statusCode = 0;
  let responseHeaders: Record<string, any> = {};
  let bodyText = '';

  const res = {
    writeHead(code: number, hdrs?: Record<string, any>) {
      statusCode = code;
      responseHeaders = hdrs || {};
      return res;
    },
    end(chunk?: any) {
      if (chunk !== undefined) {
        bodyText += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      }
      return res;
    },
  } as unknown as ServerResponse;

  return {
    req,
    res,
    getStatus: () => statusCode,
    getHeaders: () => responseHeaders,
    getJson: () => JSON.parse(bodyText),
  };
}

test('OSL-05: getAnonServerSupabase never uses SUPABASE_SERVICE_ROLE_KEY', () => {
  const prev = { ...process.env };
  try {
    process.env.SUPABASE_URL = 'https://example-test-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-test-value';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-secret-should-never-be-used';
    resetServerSupabaseClients();

    const anonClient: any = getAnonServerSupabase();
    const fallbackClient: any = getAuthenticatedServerSupabase(undefined);

    assert.equal(anonClient, fallbackClient);
    assert.equal(anonClient.supabaseKey, 'anon-key-test-value');
    assert.notEqual(anonClient.supabaseKey, 'service-role-secret-should-never-be-used');
  } finally {
    process.env = prev;
    resetServerSupabaseClients();
  }
});

test('OSL-05: getServiceRoleSupabase throws when SUPABASE_SERVICE_ROLE_KEY is missing or placeholder', () => {
  const prev = { ...process.env };
  try {
    process.env.SUPABASE_URL = 'https://example-test-project.supabase.co';
    process.env.SUPABASE_ANON_KEY = 'anon-key-test-value';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    resetServerSupabaseClients();

    assert.equal(isServiceRoleConfigured(), false);
    assert.throws(() => getServiceRoleSupabase(), /SUPABASE_SERVICE_ROLE_KEY/);

    process.env.SUPABASE_SERVICE_ROLE_KEY = 'your-server-only-service-role-key-here';
    resetServerSupabaseClients();
    assert.equal(isServiceRoleConfigured(), false);
    assert.throws(() => getServiceRoleSupabase(), /SUPABASE_SERVICE_ROLE_KEY/);

    process.env.SUPABASE_SERVICE_ROLE_KEY = 'real-service-role-key-value-for-test';
    resetServerSupabaseClients();
    assert.equal(isServiceRoleConfigured(), true);
    const serviceClient: any = getServiceRoleSupabase();
    assert.equal(serviceClient.supabaseKey, 'real-service-role-key-value-for-test');
  } finally {
    process.env = prev;
    resetServerSupabaseClients();
  }
});

test('OSL-05: public read routes and auth helper do not import service-role client', () => {
  const anonOnlyFiles = [
    'src/server/auth.ts',
    'src/server/routes/lotRoutes.ts',
    'src/server/routes/playerRoutes.ts',
    'src/server/routes/poolRoutes.ts',
    'src/server/routes/teamRoutes.ts',
  ];

  for (const filePath of anonOnlyFiles) {
    const content = readFileSync(filePath, 'utf8');
    assert.doesNotMatch(content, /getServiceRoleSupabase|serviceRoleSupabase/);
    assert.doesNotMatch(content, /\bserverSupabase\b|\bgetServerSupabase\b/);
  }
});

test('OSL-04: router catch-all never leaks raw internal exception messages in 500 responses', async () => {
  const routerSource = readFileSync('src/server/router.ts', 'utf8');
  assert.doesNotMatch(
    routerSource,
    /message:\s*err\.message\s*\|\|\s*'An unexpected server error occurred\.'/
  );
  assert.match(routerSource, /if \(statusCode >= 500 && typeof data\.message === 'string'\)/);
  assert.match(
    routerSource,
    /error:\s*'Internal Server Error',\s*message:\s*'An unexpected server error occurred\.'/
  );
});

test('OSL-04: intentional 404 responses preserve expected structure', async () => {
  const mock = createMockReqRes('GET', '/api/does-not-exist');
  await handleApiRequest(mock.req, mock.res);
  assert.equal(mock.getStatus(), 404);
  const body = mock.getJson();
  assert.equal(body.error, 'Not Found');
  assert.match(body.message, /GET \/api\/does-not-exist/);
});

test('OSL-01/02/03: release artifacts and headers are properly configured', () => {
  assert.equal(existsSync('LICENSE'), true);
  assert.equal(existsSync('SECURITY.md'), true);

  const license = readFileSync('LICENSE', 'utf8');
  assert.match(license, /^MIT License/);
  assert.match(license, /Copyright \(c\) 2026 Revan Kumar Goud Bommagoni/);

  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
  const globalHeaders = vercel.headers.find((h: any) => h.source === '/(.*)')?.headers || [];
  const apiHeaders = vercel.headers.find((h: any) => h.source === '/api/(.*)')?.headers || [];
  const headerNames = globalHeaders.map((h: any) => h.key);

  for (const required of [
    'X-Content-Type-Options',
    'X-Frame-Options',
    'Referrer-Policy',
    'Strict-Transport-Security',
    'Content-Security-Policy',
  ]) {
    assert.ok(headerNames.includes(required), `Missing security header: ${required}`);
  }
  assert.ok(
    apiHeaders.some((h: any) => h.key === 'Cache-Control' && h.value.includes('no-store')),
    'Missing /api/(.*) Cache-Control no-store header'
  );

  const envExample = readFileSync('.env.example', 'utf8');
  for (const v of [
    'VITE_SUPABASE_URL',
    'VITE_SUPABASE_ANON_KEY',
    'VITE_API_BASE_URL',
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'PUBLISHABLE_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'CORS_ALLOWED_ORIGINS',
    'PORT',
    'HOST',
  ]) {
    assert.ok(envExample.includes(v), `.env.example missing ${v}`);
  }
});
