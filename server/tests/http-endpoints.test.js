import './setup-env.js';
import { describe, it, mock, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { createApp } from '../src/app.js';
import { generateToken, hashPassword, hashEmail } from '../src/services/auth.service.js';

describe('HTTP API integration (mocked DB)', () => {
  let server;
  let baseUrl;

  before(async () => {
    const app = createApp();
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('serves /api/public/feed with anonymized nodes', async () => {
    const restore = mock.method(pool, 'query', async () => ({
      rows: [
        {
          id: '11111111-1111-1111-1111-111111111111',
          title: 'Broken streetlight on 4th Ave',
          category: 'Streetlight',
          status: 'ACTIVE',
          density_score: 3,
          likes_count: 5,
          lat: 19.07,
          lng: 72.87,
          imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/civicfix_reports/a.jpg',
        },
      ],
    }));

    try {
      const res = await fetch(`${baseUrl}/api/public/feed`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.items.length, 1);
      assert.equal(data.items[0].title, 'Broken streetlight on 4th Ave');
    } finally {
      restore.mock.restore();
    }
  });

  it('enforces Turnstile on /api/auth/login and issues JWT on valid credentials', async () => {
    const passHash = await hashPassword('password123');
    const userId = '22222222-2222-2222-2222-222222222222';
    const regionId = '33333333-3333-3333-3333-333333333333';

    const restore = mock.method(pool, 'query', async () => ({
      rows: [
        {
          id: userId,
          email_hash: hashEmail('citizen@example.com'),
          password_hash: passHash,
          role: 'USER',
          status: 'ACTIVE',
          region_id: regionId,
          region_name: 'Downtown',
          name: 'Citizen One',
        },
      ],
    }));

    try {
      const bad = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'citizen@example.com', password: 'password123' }),
      });
      assert.equal(bad.status, 403);

      const ok = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'citizen@example.com',
          password: 'password123',
          turnstileToken: 'dev_dummy_token',
        }),
      });
      assert.equal(ok.status, 200);
      const body = await ok.json();
      assert.ok(body.token);
      assert.equal(body.user.role, 'USER');
    } finally {
      restore.mock.restore();
    }
  });

  it('requires proximity GPS for citizen verification actions and enforces 1 km radius', async () => {
    const userId = '22222222-2222-2222-2222-222222222222';
    const regionId = '33333333-3333-3333-3333-333333333333';
    const nodeId = '11111111-1111-1111-1111-111111111111';
    const token = generateToken({ id: userId, emailHash: 'h', role: 'USER', regionId });

    const restoreQuery = mock.method(pool, 'query', async (sql) => {
      if (sql.includes('FROM users WHERE id = $1')) {
        return { rows: [{ id: userId, role: 'USER', status: 'ACTIVE', region_id: regionId }] };
      }
      if (sql.includes('RegionTree')) {
        return { rows: [{ isAuthorized: true }] };
      }
      return { rows: [] };
    });

    const restoreConnect = mock.method(pool, 'connect', async () => ({
      query: async (sql) => {
        if (sql.includes('FOR UPDATE')) {
          return {
            rows: [
              {
                region_id: regionId,
                status: 'NEEDS_VERIFICATION',
                density_score: 2,
                title: 'Pothole',
                verification_cycle: 1,
              },
            ],
          };
        }
        if (sql.includes('ST_DWithin')) {
          return { rows: [{ isNear: false }] };
        }
        return { rows: [] };
      },
      release: () => {},
    }));

    try {
      // Missing GPS -> 400
      const noGps = await fetch(`${baseUrl}/api/reports/${nodeId}/action`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'CONFIRM_FIXED' }),
      });
      assert.equal(noGps.status, 400);

      // Too far (> 1 km) -> 403
      const far = await fetch(`${baseUrl}/api/reports/${nodeId}/action`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'CONFIRM_FIXED', lat: 19.07, lng: 72.87 }),
      });
      assert.equal(far.status, 403);
      const farBody = await far.json();
      assert.match(farBody.error, /within 1 km/i);
    } finally {
      restoreQuery.mock.restore();
      restoreConnect.mock.restore();
    }
  });

  it('restricts Super Admin user moderation endpoints to SUPER_ADMIN', async () => {
    const adminId = '77777777-7777-7777-7777-777777777777';
    const superId = '88888888-8888-8888-8888-888888888888';
    const targetId = '99999999-9999-9999-9999-999999999999';
    const regionId = '33333333-3333-3333-3333-333333333333';

    const adminToken = generateToken({ id: adminId, emailHash: 'a', role: 'ADMIN', regionId });
    const superToken = generateToken({ id: superId, emailHash: 's', role: 'SUPER_ADMIN', regionId: null });

    const restore = mock.method(pool, 'query', async (sql, params) => {
      if (sql.includes('FROM users WHERE id = $1 LIMIT 1')) {
        const id = params[0];
        return {
          rows: [
            {
              id,
              role: id === superId ? 'SUPER_ADMIN' : 'ADMIN',
              status: 'ACTIVE',
              region_id: id === superId ? null : regionId,
            },
          ],
        };
      }
      if (sql.includes('SELECT id, role FROM users WHERE id = $1')) {
        return { rows: [{ id: targetId, role: 'USER' }] };
      }
      return { rows: [] };
    });

    try {
      const denied = await fetch(`${baseUrl}/api/admin/super/users/${targetId}/status`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: 'SUSPENDED' }),
      });
      assert.equal(denied.status, 403);

      const allowed = await fetch(`${baseUrl}/api/admin/super/users/${targetId}/status`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${superToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: 'SUSPENDED' }),
      });
      assert.equal(allowed.status, 200);
    } finally {
      restore.mock.restore();
    }
  });
});
