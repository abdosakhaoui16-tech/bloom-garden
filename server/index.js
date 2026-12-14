
// Bloom Garden Morocco — API server (Neon PostgreSQL)
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  db,
  transaction,
  initializeDatabase,
  hashPassword,
  verifyPassword,
  getSetting,
  setSetting
} from './db.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '200kb' }));

// Security headers
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
  });
  next();
});

// ---------- helpers ----------
const route = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

const j = (value, fallback = null) => {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
};

const setting = async (key, fallback) =>
  j(await getSetting(key, JSON.stringify(fallback)), fallback);

const langOf = (req) =>
  ['ar', 'fr', 'en'].includes(req.query.lang) ? req.query.lang : null;

function localizeProduct(p, lang) {
  if (!lang) return p;

  return {
    ...p,
    name: p['name_' + lang],
    description: p['desc_' + lang],
    variations: j(p.variations, []).map(v => ({
      label: v['name_' + lang] || v.name_fr,
      options: (v.options || []).map(o => ({
        label: o['label_' + lang] || o.label_fr,
        delta: o.price_delta,
        default: o.price_delta === 0,
      })),
    })),
  };
}

async function productQuery(req) {
  const lang = langOf(req);

  const result = await db.query(`
    SELECT p.*,
      c.slug AS category_slug,
      c.name_ar AS cat_ar,
      c.name_fr AS cat_fr,
      c.name_en AS cat_en
    FROM products p
    JOIN categories c ON c.id = p.category_id
    WHERE p.is_active = 1
  `);

  return result.rows.map(p =>
    lang
      ? { ...localizeProduct(p, lang), category: p['cat_' + lang] }
      : p
  );
}

const isPhone = (s) => {
  const value = String(s || '').replace(/[\s.-]/g, '');
  return /^(?:\+212|0)(?:5|6|7)\d{8}$/.test(value);
};

const orderNum = () =>
  'BG' +
  Date.now().toString(36).toUpperCase().slice(-6) +
  crypto.randomBytes(2).toString('hex').toUpperCase();

// ---------- public API ----------

app.get('/api/categories', route(async (req, res) => {
  const result = await db.query(
    'SELECT * FROM categories ORDER BY sort'
  );

  const lang = langOf(req);

  res.json(result.rows.map(c =>
    lang
      ? {
          id: c.id,
          slug: c.slug,
          image: c.image,
          name: c['name_' + lang],
        }
      : c
  ));
}));

app.get('/api/products', route(async (req, res) => {
  let rows = await productQuery(req);

  const {
    category, bestseller, is_new, is_offer,
    is_seasonal, q, sort
  } = req.query;

  if (category) rows = rows.filter(r => r.category_slug === category);
  if (bestseller) rows = rows.filter(r => r.is_bestseller);
  if (is_new) rows = rows.filter(r => r.is_new);
  if (is_offer) rows = rows.filter(r => r.is_offer || r.old_price);
  if (is_seasonal) rows = rows.filter(r => r.is_seasonal);

  if (q) {
    const t = String(q).toLowerCase();
    rows = rows.filter(r =>
      (r.name_fr + r.name_en + r.name_ar).toLowerCase().includes(t)
    );
  }

  if (sort === 'price_asc') rows.sort((a, b) => Number(a.price) - Number(b.price));
  if (sort === 'price_desc') rows.sort((a, b) => Number(b.price) - Number(a.price));
  if (sort === 'rating') rows.sort((a, b) => Number(b.rating) - Number(a.rating));

  res.json(rows);
}));

app.get('/api/products/:id', route(async (req, res) => {
  const result = await db.query(`
    SELECT p.*,
      c.slug AS category_slug,
      c.name_ar AS cat_ar,
      c.name_fr AS cat_fr,
      c.name_en AS cat_en
    FROM products p
    JOIN categories c ON c.id = p.category_id
    WHERE p.id = $1 AND p.is_active = 1
  `, [req.params.id]);

  const p = result.rows[0];

  if (!p) return res.status(404).json({ error: 'not_found' });

  const lang = langOf(req);
  const out = lang ? localizeProduct(p, lang) : { ...p };

  out.category = p['cat_' + (lang || 'fr')];

  const reviews = await db.query(`
    SELECT name, rating, comment, created_at
    FROM reviews
    WHERE product_id = $1
    ORDER BY id DESC
    LIMIT 20
  `, [p.id]);

  out.reviews = reviews.rows;

  const products = await productQuery(req);
  out.related = products
    .filter(r => r.category_slug === p.category_slug && r.id !== p.id)
    .slice(0, 4);

  res.json(out);
}));

app.get('/api/cities', route(async (req, res) => {
  const lang = langOf(req);

  const result = await db.query(
    'SELECT * FROM delivery_cities ORDER BY fee'
  );

  res.json(result.rows.map(c =>
    lang
      ? {
          id: c.id,
          name: c['name_' + lang],
          fee: c.fee,
          eta: c.eta,
        }
      : c
  ));
}));

app.get('/api/i18n', route(async (req, res) => {
  const translations = await db.query(
    'SELECT key, lang, value FROM translations'
  );

  const contentResult = await db.query(
    'SELECT key, value FROM content'
  );

  const out = {};
  translations.rows.forEach(r => {
    (out[r.key] = out[r.key] || {})[r.lang] = r.value;
  });

  const content = {};
  contentResult.rows.forEach(r => {
    content[r.key] = j(r.value);
  });

  res.json({
    ui: out,
    content,
    settings: {
      free_threshold: await setting('free_delivery_threshold', 800),
      whatsapp: await setting('whatsapp', ''),
      email: await setting('site_email', ''),
    },
  });
}));

app.get('/api/promo/validate', route(async (req, res) => {
  const code = String(req.query.code || '').toUpperCase().trim();
  const subtotal = Number(req.query.subtotal) || 0;

  const result = await db.query(
    'SELECT * FROM discounts WHERE code = $1 AND active = 1',
    [code]
  );

  const d = result.rows[0];

  if (!d || (d.expires && d.expires < new Date().toISOString())) {
    return res.status(400).json({ error: 'invalid' });
  }

  if (subtotal < Number(d.min_subtotal)) {
    return res.status(400).json({
      error: 'min_subtotal',
      min: d.min_subtotal,
    });
  }

  res.json({ code: d.code, percent: d.percent });
}));

app.post('/api/newsletter', route(async (req, res) => {
  const email = String(req.body.email || '');

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return res.status(400).json({ error: 'invalid_email' });
  }

  const dataDir = path.resolve('data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.appendFileSync(
    path.join(dataDir, 'newsletter.txt'),
    email + '\n'
  );

  res.json({ ok: true });
}));

app.post('/api/reviews', route(async (req, res) => {
  const { product_id, name, rating, comment, lang } = req.body;

  const result = await db.query(`
    SELECT id FROM products
    WHERE id = $1 AND is_active = 1
  `, [product_id]);

  const p = result.rows[0];

  if (
    !p ||
    !name?.trim() ||
    !comment?.trim() ||
    !(rating >= 1 && rating <= 5)
  ) {
    return res.status(400).json({ error: 'invalid' });
  }

  await db.query(`
    INSERT INTO reviews(product_id, name, rating, comment, lang)
    VALUES($1, $2, $3, $4, $5)
  `, [
    p.id,
    String(name).slice(0, 80),
    Math.round(rating),
    String(comment).slice(0, 800),
    lang || 'fr',
  ]);

  const stats = await db.query(`
    SELECT COUNT(*)::int AS c, AVG(rating) AS a
    FROM reviews
    WHERE product_id = $1
  `, [p.id]);

  await db.query(`
    UPDATE products
    SET rating = $1, reviews_count = $2
    WHERE id = $3
  `, [
    Math.round(Number(stats.rows[0].a) * 10) / 10,
    stats.rows[0].c,
    p.id,
  ]);

  res.json({ ok: true });
}));

// ---------- orders ----------

app.post('/api/orders', route(async (req, res) => {
  try {
    const {
      customer, items, payment_method, promo_code
    } = req.body || {};

    const errors = [];

    if (
      !customer ||
      typeof customer.full_name !== 'string' ||
      customer.full_name.trim().length < 3
    ) errors.push('full_name');

    if (!isPhone(customer?.phone)) errors.push('phone');

    if (
      typeof customer?.city !== 'string' ||
      !customer.city.trim()
    ) errors.push('city');

    if (
      typeof customer?.address !== 'string' ||
      customer.address.trim().length < 5
    ) errors.push('address');

    if (!Array.isArray(items) || !items.length || items.length > 50) {
      errors.push('items');
    }

    if (errors.length) {
      return res.status(400).json({
        error: 'validation',
        fields: errors,
      });
    }

    const result = await transaction(async (client) => {
      let subtotal = 0;
      const snapshot = [];

      for (const it of items) {
        const productResult = await client.query(`
          SELECT * FROM products
          WHERE id = $1 AND is_active = 1
          FOR UPDATE
        `, [Number(it?.id)]);

        const p = productResult.rows[0];

        if (!p) {
          throw Object.assign(new Error('invalid_product'), {
            status: 400,
            fields: ['product_' + it?.id],
          });
        }

        const qty = Number(it.qty);

        if (!Number.isInteger(qty) || qty < 1 || qty > 30) {
          throw Object.assign(new Error('invalid_quantity'), {
            status: 400,
            fields: ['quantity_' + p.id],
          });
        }

        if (p.stock < qty) {
          throw Object.assign(new Error('stock'), {
            status: 409,
            product: p.name_fr,
            available: p.stock,
          });
        }

        const requestedDelta = Number(it.price_delta ?? 0);
        const variations = j(p.variations, []);

        const allowedDeltas = variations.flatMap(v =>
          (v.options || []).map(o => Number(o.price_delta) || 0)
        );

        if (
          !Number.isFinite(requestedDelta) ||
          (requestedDelta !== 0 && !allowedDeltas.includes(requestedDelta))
        ) {
          throw Object.assign(new Error('invalid_option'), {
            status: 400,
            fields: ['option_' + p.id],
          });
        }

        const unitPrice = Number(p.price) + requestedDelta;

        if (unitPrice < 0) {
          throw Object.assign(new Error('invalid_price'), {
            status: 400,
          });
        }

        subtotal += unitPrice * qty;

        snapshot.push({
          id: p.id,
          name: p.name_fr,
          name_en: p.name_en,
          name_ar: p.name_ar,
          price: unitPrice,
          qty,
          option: it.option || null,
          image: p.image,
        });

        const update = await client.query(`
          UPDATE products
          SET stock = stock - $1
          WHERE id = $2 AND stock >= $1
          RETURNING id
        `, [qty, p.id]);

        if (!update.rowCount) {
          throw Object.assign(new Error('stock'), {
            status: 409,
            product: p.name_fr,
            available: 0,
          });
        }
      }

      subtotal = Math.round(subtotal * 100) / 100;

      const cityResult = await client.query(`
        SELECT * FROM delivery_cities
        WHERE name_fr = $1 OR name_en = $1 OR name_ar = $1
        LIMIT 1
      `, [customer.city.trim()]);

      const city = cityResult.rows[0];

      if (!city) {
        throw Object.assign(new Error('invalid_city'), {
          status: 400,
          fields: ['city'],
        });
      }

      const thresholdResult = await client.query(
        'SELECT value FROM settings WHERE key = $1',
        ['free_delivery_threshold']
      );

      const threshold = j(
        thresholdResult.rows[0]?.value,
        800
      );

      const deliveryFee =
        subtotal >= Number(threshold) ? 0 : Number(city.fee);

      let discount = 0;

      if (promo_code) {
        const promoResult = await client.query(`
          SELECT * FROM discounts
          WHERE code = $1 AND active = 1
        `, [String(promo_code).toUpperCase().trim()]);

        const d = promoResult.rows[0];

        if (
          d &&
          subtotal >= Number(d.min_subtotal) &&
          (!d.expires || d.expires >= new Date().toISOString())
        ) {
          discount = Math.round(subtotal * d.percent) / 100;
        }
      }

      const total = Math.max(
        0,
        Math.round((subtotal + deliveryFee - discount) * 100) / 100
      );

      const num = orderNum();

      await client.query(`
        INSERT INTO orders(
          order_number, customer, items, subtotal,
          delivery_fee, discount, total,
          payment_method, status, note
        )
        VALUES(
          $1, $2::jsonb, $3::jsonb, $4,
          $5, $6, $7, $8, $9, $10
        )
      `, [
        num,
        JSON.stringify({ ...customer, city_name: city.name_fr }),
        JSON.stringify(snapshot),
        subtotal,
        deliveryFee,
        discount,
        total,
        payment_method === 'online' ? 'online_pending' : 'cod',
        'pending',
        String(customer.instructions || '').slice(0, 300),
      ]);

      await client.query(`
        INSERT INTO notifications(order_number, channel, message)
        VALUES($1, $2, $3)
      `, [
        num,
        'whatsapp',
        `Nouvelle commande ${num} — ${customer.full_name} (${customer.phone}) — ${total} MAD — ${city.name_fr}`,
      ]);

      return {
        ok: true,
        order_number: num,
        subtotal,
        delivery_fee: deliveryFee,
        discount,
        total,
      };
    });

    console.log(`[NOTIFY] New order ${result.order_number}`);
    res.json(result);

  } catch (e) {
    if (e.status) {
      return res.status(e.status).json({
        error: e.message,
        ...(e.fields ? { fields: e.fields } : {}),
        ...(e.product
          ? { product: e.product, available: e.available }
          : {}),
      });
    }

    console.error(e);
    res.status(500).json({ error: 'server' });
  }
}));

// ---------- admin auth ----------

const RATE = new Map();

function loginLimiter(req, res, next) {
  const key = req.ip + req.body?.username;
  const rec = RATE.get(key) || { n: 0, t: Date.now() };

  if (Date.now() - rec.t > 15 * 60000) {
    rec.n = 0;
    rec.t = Date.now();
  }

  rec.n++;
  RATE.set(key, rec);

  if (rec.n > 8) {
    return res.status(429).json({ error: 'too_many_attempts' });
  }

  next();
}

app.post('/api/admin/login', loginLimiter, route(async (req, res) => {
  const result = await db.query(
    'SELECT * FROM admins WHERE username = $1',
    [String(req.body.username || '').toLowerCase()]
  );

  const a = result.rows[0];

  if (
    !a ||
    !verifyPassword(
      String(req.body.password || ''),
      a.pass_hash,
      a.salt
    )
  ) {
    return res.status(401).json({ error: 'bad_credentials' });
  }

  const token = crypto.randomBytes(32).toString('hex');

  await db.query(`
    INSERT INTO sessions(token, admin_id, expires_at)
    VALUES($1, $2, $3)
  `, [
    token,
    a.id,
    Date.now() + 12 * 3600 * 1000,
  ]);

  res.json({ token, name: a.name });
}));

const auth = route(async (req, res, next) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');

  const result = await db.query(
    'SELECT * FROM sessions WHERE token = $1',
    [token]
  );

  const s = result.rows[0];

  if (!s || Number(s.expires_at) < Date.now()) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  await db.query(
    'DELETE FROM sessions WHERE expires_at < $1',
    [Date.now()]
  );

  req.token = token;
  req.adminId = s.admin_id;
  next();
});

app.post('/api/admin/logout', auth, route(async (req, res) => {
  await db.query(
    'DELETE FROM sessions WHERE token = $1',
    [req.token]
  );

  res.json({ ok: true });
}));

const A = express.Router();
A.use(auth);

// ---------- dashboard stats ----------

A.get('/stats', route(async (req, res) => {
  const sums = await db.query(`
    SELECT
      COUNT(*)::int AS orders,
      COALESCE(SUM(total), 0) AS revenue
    FROM orders
  `);

  const today = await db.query(`
    SELECT
      COUNT(*)::int AS c,
      COALESCE(SUM(total), 0) AS rev
    FROM orders
    WHERE created_at::date = CURRENT_DATE
  `);

  const products = await db.query(`
    SELECT COUNT(*)::int AS c
    FROM products
    WHERE is_active = 1
  `);

  const customers = await db.query(`
    SELECT COUNT(DISTINCT customer->>'phone')::int AS c
    FROM orders
  `);

  const lowStock = await db.query(`
    SELECT id, name_fr, name_en, name_ar, stock
    FROM products
    WHERE stock <= 10
    ORDER BY stock
    LIMIT 10
  `);

  const byStatus = await db.query(`
    SELECT status, COUNT(*)::int AS c
    FROM orders
    GROUP BY status
  `);

  const recent = await db.query(`
    SELECT id, order_number, customer, total, status, created_at
    FROM orders
    ORDER BY id DESC
    LIMIT 15
  `);

  const lastDays = await db.query(`
    SELECT
      created_at::date AS d,
      SUM(total) AS rev,
      COUNT(*)::int AS c
    FROM orders
    WHERE created_at > NOW() - INTERVAL '14 days'
    GROUP BY created_at::date
    ORDER BY d
  `);

  res.json({
    ...sums.rows[0],
    today: today.rows[0],
    products: products.rows[0].c,
    customers: customers.rows[0].c,
    lowStock: lowStock.rows,
    byStatus: byStatus.rows,
    recent: recent.rows.map(o => ({
      ...o,
      customer: j(o.customer),
    })),
    lastDays: lastDays.rows,
  });
}));

// ---------- generic CRUD ----------

function crud(name, table, reqToRow, validators = {}) {
  A.get(`/${name}`, route(async (req, res) => {
    const result = await db.query(
      `SELECT * FROM ${table} ORDER BY id`
    );

    res.json(result.rows);
  }));

  A.post(`/${name}`, route(async (req, res) => {
    const row = reqToRow(req.body);

    for (const [f, fn] of Object.entries(validators)) {
      if (row[f] !== undefined && !fn(row[f])) {
        return res.status(400).json({
          error: 'invalid_field',
          field: f,
        });
      }
    }

    const keys = Object.keys(row);

    if (!keys.length) {
      return res.status(400).json({ error: 'empty_record' });
    }

    const values = keys.map(k => row[k]);
    const placeholders = keys.map((_, i) => `$${i + 1}`).join(',');

    const result = await db.query(`
      INSERT INTO ${table}(${keys.join(',')})
      VALUES(${placeholders})
      RETURNING id
    `, values);

    res.json({ id: result.rows[0].id });
  }));

  A.put(`/${name}/:id`, route(async (req, res) => {
    const row = reqToRow(req.body);
    const keys = Object.keys(row);

    if (!keys.length) return res.json({ ok: true });

    for (const [f, fn] of Object.entries(validators)) {
      if (row[f] !== undefined && !fn(row[f])) {
        return res.status(400).json({
          error: 'invalid_field',
          field: f,
        });
      }
    }

    const values = keys.map(k => row[k]);

    const assignments = keys
      .map((k, i) => `${k} = $${i + 1}`)
      .join(',');

    await db.query(`
      UPDATE ${table}
      SET ${assignments}
      WHERE id = $${keys.length + 1}
    `, [...values, req.params.id]);

    res.json({ ok: true });
  }));

  A.delete(`/${name}/:id`, route(async (req, res) => {
    if (table === 'products') {
      await db.query(
        'UPDATE products SET is_active = 0 WHERE id = $1',
        [req.params.id]
      );
    } else {
      await db.query(
        `DELETE FROM ${table} WHERE id = $1`,
        [req.params.id]
      );
    }

    res.json({ ok: true });
  }));
}

const opt = (v) =>
  v === undefined
    ? undefined
    : typeof v === 'number'
      ? v
      : String(v);

crud('products', 'products', (b) => {
  const row = {};

  const map = {
    name_ar: 'name_ar',
    name_fr: 'name_fr',
    name_en: 'name_en',
    desc_ar: 'desc_ar',
    desc_fr: 'desc_fr',
    desc_en: 'desc_en',
    price: 'price',
    old_price: 'old_price',
    image: 'image',
    stock: 'stock',
    category_id: 'category_id',
    is_bestseller: 'is_bestseller',
    is_new: 'is_new',
    is_offer: 'is_offer',
    is_seasonal: 'is_seasonal',
    is_active: 'is_active',
  };

  for (const [k, col] of Object.entries(map)) {
    if (b[k] !== undefined) {
      row[col] =
        b[k] === '' && col === 'old_price'
          ? null
          : opt(b[k]);
    }
  }

  if (b.variations !== undefined) {
    row.variations = JSON.stringify(b.variations);
  }

  if (b.gallery !== undefined) {
    row.gallery = JSON.stringify(b.gallery);
  }

  return row;
}, {
  price: v => Number(v) > 0,
  stock: v => Number(v) >= 0,
  name_fr: v => String(v).trim().length > 1,
});

crud('categories', 'categories', (b) => {
  const row = {};

  for (const k of [
    'slug', 'name_ar', 'name_fr',
    'name_en', 'image', 'sort'
  ]) {
    if (b[k] !== undefined) row[k] = opt(b[k]);
  }

  return row;
}, {
  slug: v => /^[a-z0-9-]+$/.test(v),
  name_fr: v => String(v).trim().length > 1,
});

crud('cities', 'delivery_cities', (b) => {
  const row = {};

  for (const k of [
    'name_ar', 'name_fr', 'name_en', 'fee', 'eta'
  ]) {
    if (b[k] !== undefined) row[k] = opt(b[k]);
  }

  return row;
}, {
  fee: v => Number(v) >= 0,
});

crud('discounts', 'discounts', (b) => {
  const row = {};

  for (const k of [
    'code', 'percent', 'min_subtotal', 'active', 'expires'
  ]) {
    if (b[k] !== undefined) row[k] = opt(b[k]);
  }

  if (row.code) row.code = String(row.code).toUpperCase();

  if (row.active !== undefined) {
    row.active = row.active ? 1 : 0;
  }

  return row;
}, {
  code: v => /^[A-Z0-9]{3,16}$/.test(String(v)),
  percent: v => Number(v) > 0 && Number(v) <= 90,
});

// ---------- orders management ----------

A.get('/orders', route(async (req, res) => {
  const result = await db.query(
    'SELECT * FROM orders ORDER BY id DESC'
  );

  res.json(result.rows.map(o => ({
    ...o,
    customer: j(o.customer),
    items: j(o.items, []),
  })));
}));

const STATUSES = [
  'pending',
  'confirmed',
  'processing',
  'shipped',
  'delivered',
  'cancelled',
];

A.put('/orders/:id', route(async (req, res) => {
  const { status } = req.body;

  if (!STATUSES.includes(status)) {
    return res.status(400).json({ error: 'bad_status' });
  }

  const result = await transaction(async (client) => {
    const orderResult = await client.query(`
      SELECT id, items, status
      FROM orders
      WHERE id = $1
      FOR UPDATE
    `, [req.params.id]);

    const order = orderResult.rows[0];

    if (!order) {
      return { error: 'not_found', status: 404 };
    }

    if (order.status === 'cancelled' && status !== 'cancelled') {
      return { error: 'cancelled_order_locked', status: 409 };
    }

    if (order.status === 'delivered' && status === 'cancelled') {
      return {
        error: 'delivered_order_cannot_be_cancelled',
        status: 409,
      };
    }

    if (status === 'cancelled' && order.status !== 'cancelled') {
      const items = j(order.items, []);

      for (const item of items) {
        await client.query(`
          UPDATE products
          SET stock = stock + $1
          WHERE id = $2
        `, [item.qty, item.id]);
      }
    }

    await client.query(
      'UPDATE orders SET status = $1 WHERE id = $2',
      [status, req.params.id]
    );

    return { ok: true };
  });

  if (result.error) {
    return res.status(result.status).json({
      error: result.error,
    });
  }

  res.json({ ok: true });
}));

// ---------- customers ----------

A.get('/customers', route(async (req, res) => {
  const result = await db.query(`
    SELECT customer, total, created_at, order_number
    FROM orders
    ORDER BY id
  `);

  const map = {};

  result.rows.forEach(o => {
    const c = j(o.customer) || {};
    const k = c.phone || o.order_number;

    map[k] = map[k] || {
      name: c.full_name,
      phone: c.phone,
      city: c.city_name || c.city,
      orders: 0,
      spent: 0,
      last: o.created_at,
    };

    map[k].orders++;
    map[k].spent =
      Math.round((map[k].spent + Number(o.total)) * 100) / 100;
    map[k].last = o.created_at;
  });

  res.json(
    Object.values(map).sort((a, b) => b.spent - a.spent)
  );
}));

// ---------- translations ----------

A.get('/translations', route(async (req, res) => {
  const result = await db.query(
    'SELECT * FROM translations ORDER BY key, lang'
  );

  res.json(result.rows);
}));

A.put('/translations', route(async (req, res) => {
  const { key, lang, value } = req.body;

  if (!key || !['ar', 'fr', 'en'].includes(lang)) {
    return res.status(400).json({ error: 'invalid' });
  }

  await db.query(`
    INSERT INTO translations(key, lang, value)
    VALUES($1, $2, $3)
    ON CONFLICT(key, lang)
    DO UPDATE SET value = EXCLUDED.value
  `, [key, lang, String(value).slice(0, 500)]);

  res.json({ ok: true });
}));

// ---------- homepage content ----------

A.get('/content', route(async (req, res) => {
  const result = await db.query(
    'SELECT * FROM content'
  );

  const out = {};

  result.rows.forEach(r => {
    out[r.key] = j(r.value);
  });

  res.json(out);
}));

A.put('/content/:key', route(async (req, res) => {
  await db.query(`
    INSERT INTO content(key, value)
    VALUES($1, $2::jsonb)
    ON CONFLICT(key)
    DO UPDATE SET value = EXCLUDED.value
  `, [req.params.key, JSON.stringify(req.body)]);

  res.json({ ok: true });
}));

// ---------- settings ----------

A.get('/settings', route(async (req, res) => {
  res.json({
    free_threshold: await setting('free_delivery_threshold', 800),
    whatsapp: await setting('whatsapp', ''),
    email: await setting('site_email', ''),
  });
}));

A.put('/settings', route(async (req, res) => {
  const { free_threshold, whatsapp, email } = req.body;

  if (free_threshold !== undefined) {
    await setSetting(
      'free_delivery_threshold',
      Math.max(0, Number(free_threshold) || 0)
    );
  }

  if (whatsapp !== undefined) {
    await setSetting(
      'whatsapp',
      String(whatsapp).slice(0, 20)
    );
  }

  if (email !== undefined) {
    await setSetting(
      'site_email',
      String(email).slice(0, 80)
    );
  }

  res.json({ ok: true });
}));

A.get('/notifications', route(async (req, res) => {
  const result = await db.query(`
    SELECT *
    FROM notifications
    ORDER BY id DESC
    LIMIT 50
  `);

  res.json(result.rows);
}));

app.use('/api/admin', A);

// ---------- API 404 ----------

app.use('/api', (req, res) =>
  res.status(404).json({ error: 'not_found' })
);

// ---------- static frontend ----------

const DIST = path.resolve('dist');

const staticMw = express.static(DIST, {
  maxAge: '7d',
  setHeaders: (res, fp) => {
    if (fp.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  },
});

app.use((req, res, next) => {
  if (fs.existsSync(DIST)) {
    return staticMw(req, res, next);
  }
  next();
});

// SPA fallback
app.get(/^(?!\/api).*/, (req, res) => {
  const looksLikeAsset = /\.[a-zA-Z0-9]{2,10}$/.test(req.path);

  if (looksLikeAsset) {
    return res.status(404).json({ error: 'asset_not_found' });
  }

  const idx = path.join(DIST, 'index.html');

  if (!fs.existsSync(idx)) {
    return res.status(503).send(
      'Frontend not built yet. Run: npm run build'
    );
  }

  res.sendFile(idx);
});

// ---------- error handler ----------

app.use((err, req, res, next) => {
  console.error('Server error:', err.message);

  if (res.headersSent) return next(err);

  res.status(500).json({ error: 'server' });
});

// ---------- start server ----------

const PORT = process.env.PORT || 3000;

async function startServer() {
  try {
    await initializeDatabase();

    app.listen(PORT, () => {
      console.log(
        `🌿 Bloom Garden Morocco running on port ${PORT}`
      );
    });
  } catch (error) {
    console.error('Database startup failed:', error.message);
    process.exit(1);
  }
}

startServer();
