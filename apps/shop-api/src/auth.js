import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { config } from './config.js';

// Browsers share cookies across ports on the same host.
export const AUTH_COOKIE = `token_${config.version}`;

export async function hashPassword(password) {
  return bcrypt.hash(password, config.bcryptCost);
}

// Finding 1: v1 uses slow async compare; v2 uses sync compare that blocks the event loop.
export async function verifyPassword(password, hash) {
  if (config.loginMode === 'slow_sync') {
    return bcrypt.compareSync(password, hash);
  }
  return bcrypt.compare(password, hash);
}

export function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role },
    config.jwtSecret,
    { expiresIn: '15m' }
  );
}

export function setAuthCookie(res, token) {
  res.cookie(AUTH_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 15 * 60 * 1000,
  });
}

export function requireAuth(req, res, next) {
  const token = req.cookies?.[AUTH_COOKIE];
  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    req.user = jwt.verify(token, config.jwtSecret);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

export function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    return next();
  });
}

const loginHits = new Map();

export function loginRateLimit(req, res, next) {
  const key = req.ip || 'unknown';
  const now = Date.now();
  const entry = loginHits.get(key);
  if (!entry || now - entry.windowStart >= 60_000) {
    loginHits.set(key, { count: 1, windowStart: now });
    return next();
  }
  entry.count += 1;
  if (entry.count > config.loginRateLimitMax) {
    return res.status(429).json({ error: 'Too many login attempts' });
  }
  return next();
}
