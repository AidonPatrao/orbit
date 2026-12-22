const version = process.env.APP_VERSION === 'v2' ? 'v2' : 'v1';

export const config = {
  version,
  port: Number(process.env.PORT || (version === 'v2' ? 3002 : 3001)),
  databaseUrl:
    process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/shop',
  dbPoolMax: Number(process.env.DB_POOL_MAX || (version === 'v2' ? 10 : 5)),
  loginMode:
    process.env.LOGIN_MODE || (version === 'v2' ? 'slow_sync' : 'slow_async'),
  pricingMode:
    process.env.PRICING_MODE || (version === 'v2' ? 'fixed' : 'buggy'),
  cartLockDelayMs: Number(process.env.CART_LOCK_DELAY_MS ?? 80),
  // High cost tuned as a starting point to reach ~2s per login; tune on target hardware.
  bcryptCost: Number(process.env.BCRYPT_COST || 14),
  jwtSecret: process.env.JWT_SECRET || 'dev-demo-secret-change-me',
  loginRateLimitMax: Number(process.env.LOGIN_RATE_LIMIT_MAX || 1000),
  testUserPassword: process.env.TEST_USER_PASSWORD || 'test1234',
  adminEmail: process.env.ADMIN_EMAIL || 'admin@test.com',
  adminPassword: process.env.ADMIN_PASSWORD || 'admin1234',
  productCount: Number(process.env.SEED_PRODUCTS || 3000),
  userCount: Number(process.env.SEED_USERS || 2000),
};
