import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import { config } from './config.js';
import { pool } from './db.js';
import { ensureSchema } from './schema.js';

const CATEGORIES = ['tees', 'hoodies', 'caps', 'stickers', 'totes'];

// First two products are the "hot" items targeted by add-to-cart and Limited Drop.
const HOT_PRODUCTS = [
  {
    name: 'ORBIT Limited Noon Drop Tee',
    description: 'Heavyweight fest tee released at noon.',
    category: 'tees',
    priceCents: 1999,
    stock: 5000,
    imageUrl: 'https://placehold.co/400x400?text=Drop+Tee',
  },
  {
    name: 'ORBIT Collector Hoodie',
    description: 'Limited-run embroidered fest hoodie.',
    category: 'hoodies',
    priceCents: 4499,
    stock: 5000,
    imageUrl: 'https://placehold.co/400x400?text=Drop+Hoodie',
  },
];

async function insertBatch(client, table, columns, rows, chunkSize = 500) {
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const params = [];
    const tuples = chunk.map((row, rIdx) => {
      const placeholders = row.map((val, cIdx) => {
        params.push(val);
        return `$${rIdx * columns.length + cIdx + 1}`;
      });
      return `(${placeholders.join(', ')})`;
    });
    await client.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')}`,
      params
    );
  }
}

export async function seedDatabase() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ensureSchema(client);

    await client.query(
      `TRUNCATE order_items, orders, cart_items, carts, drops, refresh_tokens, products, promo_codes, users RESTART IDENTITY CASCADE`
    );

    const [testHash, adminHash] = await Promise.all([
      bcrypt.hash(config.testUserPassword, config.bcryptCost),
      bcrypt.hash(config.adminPassword, config.bcryptCost),
    ]);

    const userRows = [];
    for (let i = 1; i <= config.userCount; i++) {
      userRows.push([`user${i}@test.com`, testHash, 'user']);
    }
    userRows.push([config.adminEmail, adminHash, 'admin']);
    await insertBatch(client, 'users', ['email', 'password_hash', 'role'], userRows);

    const productRows = HOT_PRODUCTS.map((p) => [
      p.name,
      p.description,
      p.category,
      p.priceCents,
      p.stock,
      p.imageUrl,
    ]);
    for (let i = HOT_PRODUCTS.length + 1; i <= config.productCount; i++) {
      const category = CATEGORIES[i % CATEGORIES.length];
      productRows.push([
        `Fest Merch Item ${i}`,
        `Official college-fest ${category} item #${i}.`,
        category,
        499 + (i % 40) * 100,
        200 + (i % 50) * 10,
        `https://placehold.co/400x400?text=Item+${i}`,
      ]);
    }
    await insertBatch(
      client,
      'products',
      ['name', 'description', 'category', 'price_cents', 'stock', 'image_url'],
      productRows
    );

    await client.query(
      `INSERT INTO promo_codes (code, percent_off, active) VALUES
       ('FEST10', 10, TRUE),
       ('FEST20', 20, TRUE),
       ('EXPIRED', 50, FALSE)`
    );

    // Seed enough historical orders that the missing orders.user_id index in v1 shows up under load.
    const nowMs = Date.now();
    const orderRows = [];
    for (let u = 1; u <= config.userCount; u++) {
      for (let k = 0; k < 5; k++) {
        const createdAt = new Date(nowMs - ((u * 5 + k) * 60_000));
        orderRows.push([u, 1999 + k * 500, 'confirmed', createdAt]);
      }
    }
    await insertBatch(
      client,
      'orders',
      ['user_id', 'total_cents', 'status', 'created_at'],
      orderRows,
      1000
    );

    // Two active drops pointing at the two hot products (IDs 1 and 2).
    await client.query(
      `INSERT INTO drops (product_id, starts_at, qty_available) VALUES
       (1, NOW() - INTERVAL '5 minutes', 5000),
       (2, NOW() - INTERVAL '5 minutes', 5000)`
    );

    await client.query('COMMIT');
    return {
      version: config.version,
      users: userRows.length,
      products: productRows.length,
      orders: orderRows.length,
      hotProductIds: [1, 2],
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  seedDatabase()
    .then((summary) => {
      console.log('Seed complete:', summary);
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
