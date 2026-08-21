import { describe, it, expect } from 'vitest';

/**
 * PURE UNIT TESTS for the admin-gated Swagger/OpenAPI docs surface:
 *   - GET /admin/docs                      (standalone Swagger-UI HTML page)
 *   - GET /api/admin/docs/spec             (docs/openapi.yaml)
 *   - GET /api/admin/docs/assets/[file]    (whitelisted swagger-ui-dist assets)
 *
 * No mocks needed — none of the routes touch Prisma. Admin auth (jwt +
 * admin_session cookie) runs for real via __tests__/helpers/request.ts
 * (JWT_SECRET comes from vitest.config.ts). The spec route reads the real
 * docs/openapi.yaml from the repo; the assets route reads the real
 * node_modules/swagger-ui-dist files — both are exactly the prod code path.
 */

import { GET as pageGet } from '@/app/admin/docs/route';
import { GET as specGet } from '@/app/api/admin/docs/spec/route';
import { GET as assetGet } from '@/app/api/admin/docs/assets/[file]/route';
import { makeRequest, adminCookieRequest, ADMIN_COOKIE_NAME } from './helpers/request';

const ADMIN_ID = 'admin-user-1';

function assetParams(file: string) {
  return { params: Promise.resolve({ file }) };
}

// MARK: - /admin/docs (HTML page)

describe('GET /admin/docs', () => {
  it('redirects to /admin-login without a cookie', async () => {
    const res = await pageGet(makeRequest('/admin/docs'));
    expect(res.status).toBe(307);
    expect(res.headers.get('Location')).toContain('/admin-login');
  });

  it('redirects to /admin-login with a garbage cookie (middleware only checks presence — the route must verify the signature)', async () => {
    const res = await pageGet(
      makeRequest('/admin/docs', { cookies: { [ADMIN_COOKIE_NAME]: 'not-a-jwt' } }),
    );
    expect(res.status).toBe(307);
    expect(res.headers.get('Location')).toContain('/admin-login');
  });

  it('serves the Swagger-UI HTML for a valid admin session', async () => {
    const res = await pageGet(adminCookieRequest('/admin/docs', ADMIN_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('id="swagger-ui"');
    expect(html).toContain('/api/admin/docs/spec');
    expect(html).toContain('/api/admin/docs/assets/swagger-ui-bundle.js');
  });
});

// MARK: - /api/admin/docs/spec

describe('GET /api/admin/docs/spec', () => {
  it('401 ADMIN_UNAUTHORIZED without a cookie', async () => {
    const res = await specGet(makeRequest('/api/admin/docs/spec'));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe('ADMIN_UNAUTHORIZED');
  });

  it('serves docs/openapi.yaml as YAML for a valid admin session', async () => {
    const res = await specGet(adminCookieRequest('/api/admin/docs/spec', ADMIN_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/yaml');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const yaml = await res.text();
    expect(yaml.startsWith('openapi: 3.0.3')).toBe(true);
    expect(yaml).toContain('/api/auth/login:');
  });
});

// MARK: - /api/admin/docs/assets/[file]

describe('GET /api/admin/docs/assets/[file]', () => {
  it('401 ADMIN_UNAUTHORIZED without a cookie', async () => {
    const res = await assetGet(
      makeRequest('/api/admin/docs/assets/swagger-ui.css'),
      assetParams('swagger-ui.css'),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.code).toBe('ADMIN_UNAUTHORIZED');
  });

  it('serves the whitelisted CSS with the right content type', async () => {
    const res = await assetGet(
      adminCookieRequest('/api/admin/docs/assets/swagger-ui.css', ADMIN_ID),
      assetParams('swagger-ui.css'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/css');
    expect((await res.text()).length).toBeGreaterThan(0);
  });

  it('serves the whitelisted JS bundle with the right content type', async () => {
    const res = await assetGet(
      adminCookieRequest('/api/admin/docs/assets/swagger-ui-bundle.js', ADMIN_ID),
      assetParams('swagger-ui-bundle.js'),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/javascript');
    expect((await res.text()).length).toBeGreaterThan(0);
  });

  it('404 for non-whitelisted files — including traversal attempts', async () => {
    for (const file of ['package.json', '../../package.json', 'swagger-ui.css/../package.json', 'oauth2-redirect.html']) {
      const res = await assetGet(
        adminCookieRequest(`/api/admin/docs/assets/${encodeURIComponent(file)}`, ADMIN_ID),
        assetParams(file),
      );
      expect(res.status).toBe(404);
    }
  });
});
