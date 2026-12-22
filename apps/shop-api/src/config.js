const version = 'v1';

export const config = {
  version,
  port: Number(process.env.PORT || 3001),
  databaseUrl:
    process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/shop_v1',
  dbPoolMax: Number(process.env.DB_POOL_MAX || 5),
  loginMode: 'slow_async',
  pricingMode: 'buggy',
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
