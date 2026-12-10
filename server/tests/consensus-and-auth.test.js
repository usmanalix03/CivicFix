import './setup-env.js';
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { generateToken } from '../src/services/auth.service.js';
import { evaluateConsensus, getVerificationProgress } from '../src/services/report.service.js';
import { provisionRegion } from '../src/services/region.service.js';
import { authenticateToken, requireRole } from '../src/middleware/auth.js';

describe('Consensus engine (evaluateConsensus & getVerificationProgress)', () => {
  const nodeId = '11111111-1111-1111-1111-111111111111';

  it('computes quorum and keeps status unchanged below quorum', async () => {
    const queries = [];
    const client = {
      query: async (sql, params) => {
        queries.push({ sql, params });
        return {
          rows: [
            {
              status: 'NEEDS_VERIFICATION',
              density_score: 2,
              verification_cycle: 1,
              eligible_citizens: 6,
              confirm_count: 2,
              oppose_count: 0,
            },
          ],
        };
      },
    };

    const progress = await getVerificationProgress(client, nodeId);
    assert.equal(progress.quorum, 3);
    assert.equal(progress.totalVotes, 2);

    const next = await evaluateConsensus(client, nodeId);
    assert.equal(next, null);
    assert.equal(queries.length, 2);
  });

  it('resolves when confirms meet quorum', async () => {
    let updatedTo = null;
    const client = {
      query: async (sql) => {
        if (sql.includes('UPDATE issue_nodes')) {
          updatedTo = sql.includes("'RESOLVED'") ? 'RESOLVED' : 'ACTIVE';
          return { rows: [] };
        }
        return {
          rows: [
            {
              status: 'NEEDS_VERIFICATION',
              density_score: 3,
              verification_cycle: 2,
              eligible_citizens: 4,
              confirm_count: 2,
              oppose_count: 0,
            },
          ],
        };
      },
    };

    const next = await evaluateConsensus(client, nodeId);
    assert.equal(next, 'RESOLVED');
    assert.equal(updatedTo, 'RESOLVED');
  });

  it('returns to ACTIVE on opposes meeting quorum or dead-even tie', async () => {
    let updatedTo = null;
    const client = {
      query: async (sql) => {
        if (sql.includes('UPDATE issue_nodes')) {
          updatedTo = sql.includes("'ACTIVE'") ? 'ACTIVE' : 'RESOLVED';
          return { rows: [] };
        }
        return {
          rows: [
            {
              status: 'NEEDS_VERIFICATION',
              density_score: 4,
              verification_cycle: 1,
              eligible_citizens: 4,
              confirm_count: 2,
              oppose_count: 2,
            },
          ],
        };
      },
    };

    const next = await evaluateConsensus(client, nodeId);
    assert.equal(next, 'ACTIVE');
    assert.equal(updatedTo, 'ACTIVE');
  });
});

describe('Region provisioning cache-first lookup', () => {
  it('reuses existing LOCALITY boundary without calling Nominatim', async () => {
    const client = {
      query: async () => ({
        rows: [{ id: '33333333-3333-3333-3333-333333333333', name: 'Bandra West', type: 'LOCALITY' }],
      }),
    };
    const region = await provisionRegion(client, 19.06, 72.83);
    assert.deepEqual(region, {
      regionId: '33333333-3333-3333-3333-333333333333',
      regionName: 'Bandra West',
    });
  });
});

describe('Auth middleware DB verification', () => {
  it('rejects suspended users even with an unexpired JWT', async () => {
    const token = generateToken({
      id: '44444444-4444-4444-4444-444444444444',
      emailHash: 'hash',
      role: 'USER',
      regionId: '55555555-5555-5555-5555-555555555555',
    });

    const restore = mock.method(pool, 'query', async () => ({
      rows: [
        {
          id: '44444444-4444-4444-4444-444444444444',
          role: 'USER',
          status: 'SUSPENDED',
          region_id: '55555555-5555-5555-5555-555555555555',
        },
      ],
    }));

    try {
      const req = { headers: { authorization: `Bearer ${token}` } };
      let passedErr = null;
      await authenticateToken(req, {}, (err) => {
        passedErr = err;
      });
      assert.equal(passedErr.status, 403);
      assert.equal(passedErr.code, 'ACCOUNT_INACTIVE');
    } finally {
      restore.mock.restore();
    }
  });

  it('attaches latest role & region for active accounts and enforces requireRole', async () => {
    const token = generateToken({
      id: '44444444-4444-4444-4444-444444444444',
      emailHash: 'hash',
      role: 'USER',
      regionId: '55555555-5555-5555-5555-555555555555',
    });

    const restore = mock.method(pool, 'query', async () => ({
      rows: [
        {
          id: '44444444-4444-4444-4444-444444444444',
          role: 'ADMIN',
          status: 'ACTIVE',
          region_id: '66666666-6666-6666-6666-666666666666',
        },
      ],
    }));

    try {
      const req = { headers: { authorization: `Bearer ${token}` } };
      let passedErr = null;
      await authenticateToken(req, {}, (err) => {
        passedErr = err || null;
      });
      assert.equal(passedErr, null);
      assert.equal(req.user.role, 'ADMIN');
      assert.equal(req.user.regionId, '66666666-6666-6666-6666-666666666666');

      let roleErr = null;
      requireRole('SUPER_ADMIN')(req, {}, (err) => {
        roleErr = err || null;
      });
      assert.equal(roleErr.status, 403);
    } finally {
      restore.mock.restore();
    }
  });
});
