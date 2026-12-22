import cookieParser from 'cookie-parser';
import express from 'express';
import { z } from 'zod';
import {
  AUTH_COOKIE,
  hashPassword,
  loginRateLimit,
  requireAdmin,
  requireAuth,
  setAuthCookie,
  signToken,
  verifyPassword,
} from './auth.js';
import { config } from './config.js';
import { pool } from './db.js';
import {
  getMetricsSnapshot,
  isLocalAddress,
  metricsMiddleware,
} from './metrics.js';
import { calculateCartTotals } from './pricing.js';
import { ensureSchema } from './schema.js';
import { seedDatabase } from './seed.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const credentialsSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

const cartItemSchema = z.object({
  productId: z.number().int().positive(),
  qty: z.number().int().positive().max(50).default(1),
  size: z.string().min(1).max(16).default('M'),
});

const patchItemSchema = z.object({
  qty: z.number().int().positive().max(50),
});

const promoSchema = z.object({
  code: z.string().trim().min(1).max(32),
});

let trendingCache = { data: null, expiresAt: 0 };

async function getOrCreateCart(client, userId) {
  const res = await client.query(
    `INSERT INTO carts (user_id) VALUES ($1)
     ON CONFLICT (user_id) DO UPDATE SET updated_at = NOW()
     RETURNING id, user_id, promo_code`,
    [userId]
  );
  return res.rows[0];
}

export function createApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use(metricsMiddleware);

  // --- Operations ---
  app.get('/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      return res.json({ status: 'ok', version: config.version });
    } catch {
      return res.status(503).json({ status: 'error' });
    }
  });

  app.get('/version', (_req, res) => {
    res.json({ version: config.version });
  });

  app.get('/metrics', (req, res) => {
    if (!isLocalAddress(req.socket.remoteAddress)) {
      return res.status(403).json({ error: 'Local access only' });
    }
    return res.json(getMetricsSnapshot());
  });

  app.post('/admin/reset', requireAdmin, async (_req, res, next) => {
    try {
      trendingCache = { data: null, expiresAt: 0 };
      const summary = await seedDatabase();
      return res.json({ status: 'reset', ...summary });
    } catch (err) {
      return next(err);
    }
  });

  // --- Auth ---
  app.post('/auth/register', async (req, res, next) => {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid email or password' });
    }
    try {
      const email = parsed.data.email.toLowerCase();
      const passwordHash = await hashPassword(parsed.data.password);
      const result = await pool.query(
        `INSERT INTO users (email, password_hash, role)
         VALUES ($1, $2, 'user')
         RETURNING id, email, role`,
        [email, passwordHash]
      );
      const user = result.rows[0];
      setAuthCookie(res, signToken(user));
      return res.status(201).json({ user });
    } catch (err) {
      if (err.code === '23505') {
        return res.status(409).json({ error: 'Account already exists' });
      }
      return next(err);
    }
  });

  app.post('/auth/login', loginRateLimit, async (req, res, next) => {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    try {
      const email = parsed.data.email.toLowerCase();
      const result = await pool.query(
        'SELECT id, email, password_hash, role FROM users WHERE email = $1',
        [email]
      );
      const user = result.rows[0];
      if (!user) {
        return res.status(401).json({ error: 'Invalid email or password' });
      }
      const ok = await verifyPassword(parsed.data.password, user.password_hash);
      if (!ok) {
        return res.status(401).json({ error: 'Invalid email or password' });
      }
      const publicUser = { id: user.id, email: user.email, role: user.role };
      setAuthCookie(res, signToken(publicUser));
      return res.json({ user: publicUser });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/auth/logout', requireAuth, (_req, res) => {
    res.clearCookie(AUTH_COOKIE);
    res.json({ ok: true });
  });

  app.get('/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // --- Catalogue ---
  app.get('/products/trending', async (_req, res, next) => {
    try {
      if (trendingCache.data && Date.now() < trendingCache.expiresAt) {
        return res.json({ items: trendingCache.data });
      }
      const result = await pool.query(
        'SELECT id, name, category, price_cents, stock, image_url FROM products ORDER BY id ASC LIMIT 8'
      );
      trendingCache = {
        data: result.rows,
        expiresAt: Date.now() + 60_000,
      };
      return res.json({ items: result.rows });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/products', async (req, res, next) => {
    try {
      const category = req.query.category ? String(req.query.category) : null;
      const sortMap = {
        price_asc: 'price_cents ASC',
        price_desc: 'price_cents DESC',
        newest: 'id DESC',
      };
      const orderBy = sortMap[req.query.sort] || 'id ASC';
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = 24;
      const offset = (page - 1) * limit;

      const params = [];
      let where = '';
      if (category) {
        params.push(category);
        where = `WHERE category = $${params.length}`;
      }
      params.push(limit, offset);
      const result = await pool.query(
        `SELECT id, name, description, category, price_cents, stock, image_url
         FROM products ${where}
         ORDER BY ${orderBy}
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );
      return res.json({ page, items: result.rows });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/products/:id', async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid product id' });
    }
    try {
      const result = await pool.query(
        'SELECT id, name, description, category, price_cents, stock, image_url FROM products WHERE id = $1',
        [id]
      );
      if (!result.rows[0]) {
        return res.status(404).json({ error: 'Product not found' });
      }
      return res.json({ item: result.rows[0] });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/search', async (req, res, next) => {
    const q = String(req.query.q || '').trim();
    if (!q) {
      return res.json({ items: [] });
    }
    try {
      const result = await pool.query(
        `SELECT id, name, category, price_cents, stock, image_url
         FROM products
         WHERE name ILIKE $1
         ORDER BY id ASC
         LIMIT 50`,
        [`%${q}%`]
      );
      return res.json({ items: result.rows });
    } catch (err) {
      return next(err);
    }
  });

  // --- Cart ---
  app.get('/cart', requireAuth, async (req, res, next) => {
    try {
      const cart = await getOrCreateCart(pool, req.user.id);
      const itemsRes = await pool.query(
        `SELECT ci.id, ci.product_id, ci.qty, ci.size, p.name, p.price_cents, p.image_url
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.cart_id = $1
         ORDER BY ci.id ASC`,
        [cart.id]
      );
      let percentOff = 0;
      if (cart.promo_code) {
        const promoRes = await pool.query(
          'SELECT percent_off FROM promo_codes WHERE code = $1 AND active = TRUE',
          [cart.promo_code]
        );
        percentOff = promoRes.rows[0]?.percent_off || 0;
      }
      const totals = calculateCartTotals(itemsRes.rows, percentOff);
      return res.json({
        promoCode: cart.promo_code,
        percentOff,
        ...totals,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/cart/items', requireAuth, async (req, res, next) => {
    const parsed = cartItemSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid cart item' });
    }
    const { productId, qty, size } = parsed.data;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Finding 3: lock the product's stock row and hold it for CART_LOCK_DELAY_MS.
      const productRes = await client.query(
        'SELECT id, stock FROM products WHERE id = $1 FOR UPDATE',
        [productId]
      );
      const product = productRes.rows[0];
      if (!product) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Product not found' });
      }
      if (product.stock < qty) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Insufficient stock' });
      }

      if (config.cartLockDelayMs > 0) {
        await sleep(config.cartLockDelayMs);
      }

      const cart = await getOrCreateCart(client, req.user.id);
      const itemRes = await client.query(
        `INSERT INTO cart_items (cart_id, product_id, qty, size)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (cart_id, product_id, size)
         DO UPDATE SET qty = cart_items.qty + EXCLUDED.qty
         RETURNING id, product_id, qty, size`,
        [cart.id, productId, qty, size]
      );
      await client.query('COMMIT');
      return res.status(201).json({ item: itemRes.rows[0] });
    } catch (err) {
      await client.query('ROLLBACK');
      return next(err);
    } finally {
      client.release();
    }
  });

  app.patch('/cart/items/:id', requireAuth, async (req, res, next) => {
    const itemId = Number(req.params.id);
    const parsed = patchItemSchema.safeParse(req.body);
    if (!Number.isInteger(itemId) || itemId <= 0 || !parsed.success) {
      return res.status(400).json({ error: 'Invalid request' });
    }
    try {
      const result = await pool.query(
        `UPDATE cart_items ci
         SET qty = $1
         FROM carts c
         WHERE ci.id = $2 AND ci.cart_id = c.id AND c.user_id = $3
         RETURNING ci.id, ci.product_id, ci.qty, ci.size`,
        [parsed.data.qty, itemId, req.user.id]
      );
      if (!result.rows[0]) {
        return res.status(404).json({ error: 'Cart item not found' });
      }
      return res.json({ item: result.rows[0] });
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/cart/items/:id', requireAuth, async (req, res, next) => {
    const itemId = Number(req.params.id);
    if (!Number.isInteger(itemId) || itemId <= 0) {
      return res.status(400).json({ error: 'Invalid item id' });
    }
    try {
      const result = await pool.query(
        `DELETE FROM cart_items ci
         USING carts c
         WHERE ci.id = $1 AND ci.cart_id = c.id AND c.user_id = $2
         RETURNING ci.id`,
        [itemId, req.user.id]
      );
      if (!result.rows[0]) {
        return res.status(404).json({ error: 'Cart item not found' });
      }
      return res.json({ deleted: true });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/cart/promo', requireAuth, async (req, res, next) => {
    const parsed = promoSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid promo code' });
    }
    const code = parsed.data.code.toUpperCase();
    try {
      const promoRes = await pool.query(
        'SELECT code, percent_off FROM promo_codes WHERE code = $1 AND active = TRUE',
        [code]
      );
      if (!promoRes.rows[0]) {
        return res.status(400).json({ error: 'Promo code not valid' });
      }
      const cart = await getOrCreateCart(pool, req.user.id);
      await pool.query(
        'UPDATE carts SET promo_code = $1, updated_at = NOW() WHERE id = $2',
        [code, cart.id]
      );
      return res.json({
        promoCode: promoRes.rows[0].code,
        percentOff: promoRes.rows[0].percent_off,
      });
    } catch (err) {
      return next(err);
    }
  });

  // --- Checkout & Orders ---
  app.post('/checkout', requireAuth, async (req, res, next) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cart = await getOrCreateCart(client, req.user.id);
      const itemsRes = await client.query(
        `SELECT ci.product_id, ci.qty, p.price_cents
         FROM cart_items ci
         JOIN products p ON p.id = ci.product_id
         WHERE ci.cart_id = $1`,
        [cart.id]
      );
      if (itemsRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Cart is empty' });
      }
      let percentOff = 0;
      if (cart.promo_code) {
        const promoRes = await client.query(
          'SELECT percent_off FROM promo_codes WHERE code = $1 AND active = TRUE',
          [cart.promo_code]
        );
        percentOff = promoRes.rows[0]?.percent_off || 0;
      }
      const totals = calculateCartTotals(itemsRes.rows, percentOff);
      const orderRes = await client.query(
        `INSERT INTO orders (user_id, total_cents, status)
         VALUES ($1, $2, 'confirmed')
         RETURNING id, total_cents, status, created_at`,
        [req.user.id, totals.totalCents]
      );
      const order = orderRes.rows[0];
      for (const item of itemsRes.rows) {
        await client.query(
          `INSERT INTO order_items (order_id, product_id, qty, unit_price_cents)
           VALUES ($1, $2, $3, $4)`,
          [order.id, item.product_id, item.qty, item.price_cents]
        );
      }
      await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cart.id]);
      await client.query(
        'UPDATE carts SET promo_code = NULL, updated_at = NOW() WHERE id = $1',
        [cart.id]
      );
      await client.query('COMMIT');
      return res.status(201).json({ order });
    } catch (err) {
      await client.query('ROLLBACK');
      return next(err);
    } finally {
      client.release();
    }
  });

  app.get('/orders', requireAuth, async (req, res, next) => {
    try {
      // Finding 4: orders(user_id) has no index in v1, indexed in v2.
      const result = await pool.query(
        `SELECT id, total_cents, status, created_at
         FROM orders
         WHERE user_id = $1
         ORDER BY created_at DESC`,
        [req.user.id]
      );
      return res.json({ items: result.rows });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/orders/:id', requireAuth, async (req, res, next) => {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ error: 'Invalid order id' });
    }
    try {
      const orderRes = await pool.query(
        'SELECT id, total_cents, status, created_at FROM orders WHERE id = $1 AND user_id = $2',
        [orderId, req.user.id]
      );
      const order = orderRes.rows[0];
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }
      const itemsRes = await pool.query(
        `SELECT oi.product_id, p.name, oi.qty, oi.unit_price_cents
         FROM order_items oi
         JOIN products p ON p.id = oi.product_id
         WHERE oi.order_id = $1`,
        [order.id]
      );
      return res.json({ order: { ...order, items: itemsRes.rows } });
    } catch (err) {
      return next(err);
    }
  });

  // --- Limited Drop (v2 only; 404 in v1) ---
  if (config.version === 'v2') {
    app.get('/drops/current', async (_req, res, next) => {
      try {
        const result = await pool.query(
          `SELECT d.id, d.product_id, d.starts_at, d.qty_available, p.name, p.price_cents, p.stock
           FROM drops d
           JOIN products p ON p.id = d.product_id
           ORDER BY d.id ASC`
        );
        return res.json({ drops: result.rows });
      } catch (err) {
        return next(err);
      }
    });

    app.post('/drops/:id/purchase', requireAuth, async (req, res, next) => {
      const dropId = Number(req.params.id);
      if (!Number.isInteger(dropId) || dropId <= 0) {
        return res.status(400).json({ error: 'Invalid drop id' });
      }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const dropRes = await client.query(
          'SELECT id, product_id, qty_available FROM drops WHERE id = $1',
          [dropId]
        );
        const drop = dropRes.rows[0];
        if (!drop) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Drop not found' });
        }
        // Touches the same products stock row locked by POST /cart/items.
        const productRes = await client.query(
          `UPDATE products
           SET stock = stock - 1
           WHERE id = $1 AND stock > 0
           RETURNING id, price_cents, stock`,
          [drop.product_id]
        );
        if (!productRes.rows[0]) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'Sold out' });
        }
        await client.query(
          'UPDATE drops SET qty_available = GREATEST(0, qty_available - 1) WHERE id = $1',
          [dropId]
        );
        const orderRes = await client.query(
          `INSERT INTO orders (user_id, total_cents, status)
           VALUES ($1, $2, 'confirmed')
           RETURNING id, total_cents, status, created_at`,
          [req.user.id, productRes.rows[0].price_cents]
        );
        await client.query(
          `INSERT INTO order_items (order_id, product_id, qty, unit_price_cents)
           VALUES ($1, $2, 1, $3)`,
          [orderRes.rows[0].id, drop.product_id, productRes.rows[0].price_cents]
        );
        await client.query('COMMIT');
        return res.status(201).json({
          order: orderRes.rows[0],
          remainingStock: productRes.rows[0].stock,
        });
      } catch (err) {
        await client.query('ROLLBACK');
        return next(err);
      } finally {
        client.release();
      }
    });
  }

  app.use((err, _req, res, _next) => {
    console.error('Unhandled error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

const isMain = process.argv[1]?.endsWith('server.js');
if (isMain) {
  ensureSchema()
    .then(async () => {
      if (process.env.AUTO_SEED === 'true') {
        const { rows } = await pool.query('SELECT COUNT(*)::int AS count FROM users');
        if (rows[0].count === 0) {
          const summary = await seedDatabase();
          console.log(`Auto-seeded ${config.version}:`, summary);
        }
      }
      const app = createApp();
      app.listen(config.port, () => {
        console.log(
          `shop-api ${config.version} listening on :${config.port} (login=${config.loginMode}, pricing=${config.pricingMode}, pool=${config.dbPoolMax}, lockDelay=${config.cartLockDelayMs}ms)`
        );
      });
    })
    .catch((err) => {
      console.error('Failed to start shop-api:', err);
      process.exit(1);
    });
}
