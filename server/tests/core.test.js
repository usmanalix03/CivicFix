import './setup-env.js';
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';

import { env } from '../src/config/env.js';
import { sendEmail } from '../src/services/email.service.js';
import { encryptEmail, decryptEmail } from '../src/services/encryption.service.js';
import {
  hashEmail,
  generateToken,
  verifyToken,
  hashPassword,
  comparePassword,
  safeCompare,
} from '../src/services/auth.service.js';
import { extractPublicIdFromUrl } from '../src/services/cloudinary.service.js';
import { getH3Index, getNeighborCells } from '../src/services/h3.service.js';
import { parseCoordinates, isValidUuid, isValidEmail } from '../src/utils/validators.js';
import { cleanText, cleanTitle, normalizePhone, escapeHTML } from '../src/utils/sanitize.js';
import { hasValidImageSignature } from '../src/middleware/upload.js';

describe('Encryption & Auth helpers', () => {
  it('round-trips email encryption and rejects tampered payloads', () => {
    const email = 'citizen@example.com';
    const encrypted = encryptEmail(email);
    assert.ok(encrypted && encrypted.split(':').length === 3);
    assert.equal(decryptEmail(encrypted), email);

    const [iv, tag, cipher] = encrypted.split(':');
    const flipped = (cipher[0] === '0' ? 'f' : '0') + cipher.slice(1);
    const tampered = `${iv}:${tag}:${flipped}`;
    assert.equal(decryptEmail(tampered), null);
    assert.equal(decryptEmail('malformed'), null);
  });

  it('normalizes email hashes and verifies JWTs & bcrypt passwords', async () => {
    assert.equal(hashEmail('  User@Example.COM '), hashEmail('user@example.com'));

    const token = generateToken({
      id: '11111111-1111-1111-1111-111111111111',
      emailHash: hashEmail('user@example.com'),
      role: 'USER',
      regionId: '22222222-2222-2222-2222-222222222222',
    });
    const decoded = verifyToken(token);
    assert.equal(decoded.role, 'USER');

    const hashed = await hashPassword('secret123');
    assert.equal(await comparePassword('secret123', hashed), true);
    assert.equal(await comparePassword('wrong123', hashed), false);

    assert.equal(safeCompare('123456', '123456'), true);
    assert.equal(safeCompare('123456', '123457'), false);
    assert.equal(safeCompare('123', '123456'), false);
  });
});

describe('Spatial, Cloudinary & Validators', () => {
  it('computes H3 index and 7-cell k=1 disk', () => {
    const cell = getH3Index(19.076, 72.8777);
    const ring = getNeighborCells(cell, 1);
    assert.equal(typeof cell, 'string');
    assert.equal(ring.length, 7);
    assert.ok(ring.includes(cell));
  });

  it('extracts Cloudinary public_id from secure URLs', () => {
    assert.equal(
      extractPublicIdFromUrl('https://res.cloudinary.com/demo/image/upload/v1700000000/civicfix_reports/abc123.jpg'),
      'civicfix_reports/abc123',
    );
    assert.equal(
      extractPublicIdFromUrl('https://res.cloudinary.com/demo/image/upload/civicfix_reports/xyz.webp'),
      'civicfix_reports/xyz',
    );
    assert.equal(extractPublicIdFromUrl('https://example.com/photo.jpg'), null);
  });

  it('validates coordinates, UUIDs, emails, and image magic bytes', () => {
    assert.deepEqual(parseCoordinates('19.07', '72.87'), { lat: 19.07, lng: 72.87 });
    assert.equal(parseCoordinates(95, 72), null);
    assert.equal(isValidUuid('11111111-1111-1111-1111-111111111111'), true);
    assert.equal(isValidUuid('not-a-uuid'), false);
    assert.equal(isValidEmail('a@b.co'), true);
    assert.equal(isValidEmail('invalid'), false);

    assert.equal(cleanTitle('   Big   pothole\nhere  ', 100), 'Big pothole here');
    assert.equal(cleanText('hello', 3), 'hel');
    assert.equal(normalizePhone('+91 98765 43210'), '+919876543210');
    assert.equal(normalizePhone('abc'), null);
    assert.equal(escapeHTML('<script>'), '&lt;script&gt;');

    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const fake = Buffer.from('not an image at all!');
    assert.equal(hasValidImageSignature(jpeg), true);
    assert.equal(hasValidImageSignature(png), true);
    assert.equal(hasValidImageSignature(fake), false);
  });
});

describe('Brevo email delivery retries', () => {
  it('retries transient HTTP 503 responses and succeeds when Brevo recovers', async () => {
    const prevEnabled = env.emailEnabled;
    const prevKey = env.brevoApiKey;
    env.emailEnabled = true;
    env.brevoApiKey = 'test-brevo-key';

    let calls = 0;
    const restore = mock.method(axios, 'post', async () => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('Service Unavailable');
        err.response = { status: 503, data: { message: 'temporary outage' } };
        throw err;
      }
      return { data: { messageId: 'ok-123' } };
    });

    try {
      const res = await sendEmail({
        to: 'citizen@example.com',
        subject: 'OTP',
        body: 'Code',
        code: '123456',
      });
      assert.equal(calls, 2);
      assert.deepEqual(res, { messageId: 'ok-123' });
    } finally {
      restore.mock.restore();
      env.emailEnabled = prevEnabled;
      env.brevoApiKey = prevKey;
    }
  });
});
