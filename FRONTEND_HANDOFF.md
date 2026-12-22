# Orbit Demo Shop — Frontend Handoff (v1 & v2 API)

Handoff spec for building the **React + Vite** storefront against the running `shop-api` backend.
All endpoint paths, request bodies, status codes, and response shapes below match [apps/shop-api/src/server.js](apps/shop-api/src/server.js) verbatim.

> **Scope note:** Vendor price-match / market-analysis business logic is intentionally deferred to a separate agent later. Do not build vendor UI or assume vendor endpoints exist yet.

---

## 1. Seeded Accounts, Passwords & Roles

All accounts below are auto-seeded by [apps/shop-api/src/seed.js](apps/shop-api/src/seed.js) (defaults from [apps/shop-api/src/config.js](apps/shop-api/src/config.js)) when `AUTO_SEED=true` and `users` is empty:

| Email(s) | Password | `role` | Env Var Override | Purpose & Access |
| --- | --- | --- | --- | --- |
| `user1@test.com` … `user2000@test.com` | `test1234` | `user` | `TEST_USER_PASSWORD` | **Shoppers** — used by the storefront and k6 load tests. Can browse, search, manage their own cart, apply promos, check out, view their own orders, and purchase v2 limited drops (`POST /drops/:id/purchase`). Blocked (`403`) from `POST /admin/reset`. |
| `admin@test.com` | `admin1234` | `admin` | `ADMIN_PASSWORD` | **Operational / Testing Admin (NOT a vendor)** — has all authenticated shopper access **plus** `POST /admin/reset` (`requireAdmin`), which reseeds the database to a clean baseline before load-test runs. |
| *(Newly registered via `POST /auth/register`)* | *(User chosen, min 6 chars)* | `user` | — | Same shopper role and permissions as `user1`…`user2000`. |

> **No vendor role yet:** Vendor price-match / market-analysis accounts and endpoints are deferred to a separate agent later.

---

## 2. Running the Backend & Branches

```bash
docker compose up --build -d
```

- **v1 API:** `http://localhost:3001` (`APP_VERSION=v1`, `LOGIN_MODE=slow_async`, `PRICING_MODE=buggy`, `DB_POOL_MAX=5`, `CART_LOCK_DELAY_MS=80`)
- **v2 API:** `http://localhost:3002` (`APP_VERSION=v2`, `LOGIN_MODE=slow_sync`, `PRICING_MODE=fixed`, `DB_POOL_MAX=10`, `CART_LOCK_DELAY_MS=80`)
- **Postgres 16:** host `localhost:5433` (containers connect to `db:5432`; separate DBs `shop_v1` and `shop_v2`)
- **Repo branches:**
  - `feat/backend-api-latency` — unified feature-flagged codebase used to run **both** `api-v1` and `api-v2` side-by-side via Docker Compose.
  - `v1` — isolated v1 code snapshot.
  - `v2` — isolated v2 code snapshot (`git diff v1 v2` shows only the 4 planted findings).
- **Other seeded demo data (both DBs):**
  - `3000` products (`categories`: `tees`, `hoodies`, `caps`, `stickers`, `totes`)
  - Hot products & active drops (IDs **`1`** and **`2`**):
    - `1`: `ORBIT Limited Noon Drop Tee` (`1999` cents, stock `5000`)
    - `2`: `ORBIT Collector Hoodie` (`4499` cents, stock `5000`)
  - `10000` seeded orders (5 per shopper, staggered `created_at` timestamps)
  - Promo codes: **`FEST10`** (`10%`, active), **`FEST20`** (`20%`, active), **`EXPIRED`** (`50%`, inactive)

---

## 3. Important: Cookies & Vite Proxy (No CORS Headers on Backend)

The backend **does not enable CORS** and stores the JWT (15 min expiry) in an **`httpOnly`, `sameSite: 'lax'`** cookie named `token`.
If the React app runs on `http://localhost:5173`, configure a **Vite dev proxy** so requests are same-origin and cookies flow automatically (always send `credentials: 'include'` or same-origin `fetch`):

```js
// vite.config.js (recommended)
export default {
  server: {
    proxy: {
      '/api/v1': {
        target: 'http://localhost:3001',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/v1/, ''),
      },
      '/api/v2': {
        target: 'http://localhost:3002',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/v2/, ''),
      },
    },
  },
};
```

This also lets the UI include a clean **v1 / v2 switcher** (changing the API base between `/api/v1` and `/api/v2`). Note that `shop_v1` and `shop_v2` are separate databases, so switching versions requires logging in against that version.

---

## 4. v1 vs v2 Differences the UI Should Handle Gracefully

| Area | v1 (`:3001`) | v2 (`:3002`) | UI Impact |
| --- | --- | --- | --- |
| **Version identity** | `GET /version` → `{ "version": "v1" }` | `GET /version` → `{ "version": "v2" }` | Display active version badge (`v1` / `v2`) |
| **Auth login** | Async `bcrypt.compare` (~`780 ms` single login; other routes stay fast) | Sync `bcrypt.compareSync` (~`780 ms` single login; concurrent logins stall all routes) | Show loading state on login; avoid firing duplicate login calls |
| **Cart pricing** | **Buggy:** discounts & rounds per line, then discounts total again (`1999¢` + `FEST20` → **`1279¢`**) | **Fixed:** single discount rounded at the end (`1999¢` + `FEST20` → **`1599¢`**) | Render server-returned `subtotalCents`, `discountCents`, `totalCents` — do **not** recompute totals client-side, or the v1 bug won't be visible |
| **Limited Drop** | `GET /drops/current` and `POST /drops/:id/purchase` return **`404`** | `200` / `201` (shares locked `products` stock row with `POST /cart/items`) | Treat `404` on `GET /drops/current` as "no drops in this version" and hide the drop banner |
| **Orders (`GET /orders`)** | No index on `orders.user_id`, `DB_POOL_MAX=5` | Indexed `orders.user_id`, `DB_POOL_MAX=10` | Normal UX; difference shows up under load |

---

## 5. Complete API Contract

All payloads and responses are JSON. Prices are integer **cents** (`price_cents`, `subtotalCents`, `discountCents`, `totalCents`, `total_cents`, `unit_price_cents`). Watch the mixed casing: DB row fields are `snake_case`, computed/wrapper fields are `camelCase` — exact shapes below.

Errors follow `{ "error": "<message>" }`.

### Operations

| Method & Path | Auth | Success Response |
| --- | --- | --- |
| `GET /health` | No | `200` `{ status: "ok", version: "v1" \| "v2" }` (`503` `{ status: "error" }`) |
| `GET /version` | No | `200` `{ version: "v1" \| "v2" }` |
| `GET /metrics` | Local only | `200` `{ version, cpuPercent, memoryMb, eventLoopLagMs, pool: { total, idle, waiting }, endpoints: [{ route, p95Ms, errorRate }] }` (`403` non-local) |
| `POST /admin/reset` | Admin cookie | `200` `{ status: "reset", version, users, products, orders, hotProductIds }` |

### Auth

| Method & Path | Auth | Request Body | Success / Errors |
| --- | --- | --- | --- |
| `POST /auth/register` | No | `{ email, password }` (`password` min 6 chars) | `201` `{ user: { id, email, role } }` + sets `token` cookie; `400`, `409` |
| `POST /auth/login` | No | `{ email, password }` | `200` `{ user: { id, email, role } }` + sets `token` cookie; `401`, `429` |
| `POST /auth/logout` | Cookie | — | `200` `{ ok: true }` + clears `token` cookie; `401` |
| `GET /auth/me` | Cookie | — | `200` `{ user: { id, email, role, iat, exp } }`; `401` |

### Catalogue

| Method & Path | Auth | Query Params | Success / Errors |
| --- | --- | --- | --- |
| `GET /products/trending` | No | — | `200` `{ items: [{ id, name, category, price_cents, stock, image_url }] }` (top 8, cached 60s) |
| `GET /products` | No | `category` (`tees` \| `hoodies` \| `caps` \| `stickers` \| `totes`), `sort` (`price_asc` \| `price_desc` \| `newest`), `page` (default `1`, `24`/page) | `200` `{ page, items: [{ id, name, description, category, price_cents, stock, image_url }] }` |
| `GET /products/:id` | No | — | `200` `{ item: { id, name, description, category, price_cents, stock, image_url } }`; `400`, `404` |
| `GET /search` | No | `q` | `200` `{ items: [{ id, name, category, price_cents, stock, image_url }] }` (limit 50; blank `q` → `{ items: [] }`) |

### Cart

| Method & Path | Auth | Request Body | Success / Errors |
| --- | --- | --- | --- |
| `GET /cart` | Cookie | — | `200` `{ promoCode: string \| null, percentOff: number, items: [{ id, product_id, qty, size, name, price_cents, image_url, line_total_cents }], subtotalCents, discountCents, totalCents }` |
| `POST /cart/items` | Cookie | `{ productId, qty?, size? }` (`qty` default `1`, `1..50`; `size` default `"M"`, `1..16` chars) | `201` `{ item: { id, product_id, qty, size } }`; `400`, `404`, `409` (insufficient stock) |
| `PATCH /cart/items/:id` | Cookie | `{ qty }` (`1..50`) | `200` `{ item: { id, product_id, qty, size } }`; `400`, `404` |
| `DELETE /cart/items/:id` | Cookie | — | `200` `{ deleted: true }`; `400`, `404` |
| `POST /cart/promo` | Cookie | `{ code }` (uppercased server-side) | `200` `{ promoCode, percentOff }`; `400` |

### Checkout & Orders

| Method & Path | Auth | Request Body | Success / Errors |
| --- | --- | --- | --- |
| `POST /checkout` | Cookie | None required (fake payment; extra fields like address are ignored) | `201` `{ order: { id, total_cents, status, created_at } }`; `400` (empty cart) |
| `GET /orders` | Cookie | — | `200` `{ items: [{ id, total_cents, status, created_at }] }` |
| `GET /orders/:id` | Cookie | — | `200` `{ order: { id, total_cents, status, created_at, items: [{ product_id, name, qty, unit_price_cents }] } }`; `400`, `404` |

*(Note: `POST /checkout` clears the cart and promo code and records `orders.total_cents` using the server's active `PRICING_MODE`. It does not decrement `products.stock`.)*

### Limited Drop (v2 only — `404` on v1)

| Method & Path | Auth | Request Body | Success / Errors |
| --- | --- | --- | --- |
| `GET /drops/current` | No | — | `200` `{ drops: [{ id, product_id, starts_at, qty_available, name, price_cents, stock }] }` |
| `POST /drops/:id/purchase` | Cookie | — | `201` `{ order: { id, total_cents, status, created_at }, remainingStock }`; `400`, `404`, `409` (sold out) |

---

## 6. Planned Pages (from Backend Spec §8)

1. **Store:** Product grid, search bar, category filter, sort selector, pagination, trending strip, login/register modal, optional v1/v2 switcher.
   - Calls: `GET /version`, `GET /products`, `GET /search?q=`, `GET /products/trending`, `/auth/*`
2. **Product & Cart:** Product detail, size picker (`S`/`M`/`L`/`XL`), stock count, add-to-cart, cart drawer/section with qty edit/remove, promo code input (shows server totals verbatim), and **Drop banner (v2 only, hidden if `404`)** with one-click purchase.
   - Calls: `GET /products/:id`, `GET /cart`, `POST /cart/items`, `PATCH /cart/items/:id`, `DELETE /cart/items/:id`, `POST /cart/promo`, `GET /drops/current`, `POST /drops/:id/purchase`
3. **Checkout & Orders:** Shipping address form (client-side UX only), order summary, confirmation state, order history list, order detail view.
   - Calls: `POST /checkout`, `GET /orders`, `GET /orders/:id`
