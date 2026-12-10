// Sets deterministic test defaults before env.js is evaluated so the suite
// works in CI without a real .env file.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/civicfix_test';
process.env.JWT_SECRET ??= 'test-jwt-secret-key-32-chars-minimum!';
process.env.EMAIL_ENCRYPTION_KEY ??= 'test-email-encryption-key-32-chars!';
process.env.CLOUDINARY_CLOUD_NAME ??= 'test-cloud';
process.env.CLOUDINARY_API_KEY ??= 'test-key';
process.env.CLOUDINARY_API_SECRET ??= 'test-secret';
process.env.GEMINI_API_KEY ??= 'test-gemini-key';
process.env.TURNSTILE_SECRET_KEY ??= 'test-turnstile-secret';
process.env.TURNSTILE_DEV_BYPASS = 'true';
process.env.SYSTEM_EMAIL ??= 'noreply@civicfix.test';
process.env.SUPER_ADMIN_EMAIL ??= 'superadmin@civicfix.test';
process.env.EMAIL_ENABLED = 'false';
