import { pool } from '../config/db.js';
import { verifyToken } from '../services/auth.service.js';
import { HttpError } from '../utils/validators.js';

/**
 * Extracts and verifies the Bearer JWT, then confirms the account is still
 * active in PostgreSQL so suspended or deleted users lose access immediately.
 */
export const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Access denied. No token provided.', 'TOKEN_INVALID'));

  let payload;
  try {
    payload = verifyToken(token);
  } catch {
    return next(new HttpError(401, 'Invalid or expired token. Please log in again.', 'TOKEN_INVALID'));
  }

  try {
    const { rows } = await pool.query(
      'SELECT id, role, status, region_id FROM users WHERE id = $1 LIMIT 1',
      [payload.id],
    );
    const account = rows[0];
    if (!account) {
      return next(new HttpError(401, 'Account no longer exists. Please sign in again.', 'TOKEN_INVALID'));
    }
    if (account.status !== 'ACTIVE') {
      return next(new HttpError(403, 'Your account is suspended or inactive.', 'ACCOUNT_INACTIVE'));
    }

    req.user = {
      ...payload,
      id: account.id,
      role: account.role,
      regionId: account.region_id,
    };
    return next();
  } catch (err) {
    return next(err);
  }
};

/** Role gate: requireRole('ADMIN') or requireRole('ADMIN','SUPER_ADMIN'). */
export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) {
    return next(new HttpError(403, 'You do not have permission to perform this action.'));
  }
  return next();
};
