
// Bloom Garden Morocco — Neon PostgreSQL database
import pg from 'pg';
import crypto from 'node:crypto';
import { SEED } from './seed.js';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

pool.on('error', (err) => {
  console.error('PostgreSQL error:', err.message);
});

export const db = pool;

export async function query(text, params = []) {
  return pool.query(text, params);
}

export async function transaction(callback) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Password helpers
export function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}

export function verifyPassword(password, hash, salt) {
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(
    Buffer.from(check, 'hex'),
    Buffer.from(hash, 'hex')
  );
}

// Settings
export async function getSetting(key, defaultValue = null) {
  const result = await pool.query(
    'SELECT value FROM settings WHERE key = $1',
    [key]
  );

  return result.rows.length ? result.rows[0].value : defaultValue;
}

export async function setSetting(key, value) {
  await pool.query(
    `INSERT INTO settings(key, value)
     VALUES($1, $2)
     ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(value)]
  );
}

// Create PostgreSQL tables
export async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS categories (
      id SERIAL PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name_ar TEXT NOT NULL,
      name_fr TEXT NOT NULL,
      name_en TEXT NOT NULL,
      image TEXT NOT NULL,
      sort INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS products (
      id SERIAL PRIMARY KEY,
      category_id INTEGER NOT NULL REFERENCES categories(id),
      name_ar TEXT NOT NULL,
      name_fr TEXT NOT NULL,
      name_en TEXT NOT NULL,
      desc_ar TEXT,
      desc_fr TEXT,
      desc_en TEXT,
      price NUMERIC(12,2) NOT NULL,
      old_price NUMERIC(12,2),
      image TEXT NOT NULL,
      gallery JSONB DEFAULT '[]'::jsonb,
      stock INTEGER NOT NULL DEFAULT 10,
      rating NUMERIC(3,2) DEFAULT 0,
      reviews_count INTEGER DEFAULT 0,
      is_bestseller INTEGER DEFAULT 0,
      is_new INTEGER DEFAULT 0,
      is_offer INTEGER DEFAULT 0,
      is_seasonal INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      variations JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id SERIAL PRIMARY KEY,
      product_id INTEGER NOT NULL REFERENCES products(id),
      name TEXT NOT NULL,
      rating INTEGER NOT NULL,
      comment TEXT NOT NULL,
      lang TEXT DEFAULT 'fr',
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      order_number TEXT UNIQUE NOT NULL,
      customer JSONB NOT NULL,
      items JSONB NOT NULL,
      subtotal NUMERIC(12,2) NOT NULL,
      delivery_fee NUMERIC(12,2) NOT NULL,
      discount NUMERIC(12,2) DEFAULT 0,
      total NUMERIC(12,2) NOT NULL,
      payment_method TEXT DEFAULT 'cod',
      status TEXT NOT NULL DEFAULT 'pending',
      note TEXT,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS delivery_cities (
      id SERIAL PRIMARY KEY,
      name_ar TEXT NOT NULL,
      name_fr TEXT NOT NULL,
      name_en TEXT NOT NULL,
      fee NUMERIC(12,2) NOT NULL,
      eta TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS discounts (
      id SERIAL PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      percent INTEGER NOT NULL,
      min_subtotal NUMERIC(12,2) DEFAULT 0,
      active INTEGER DEFAULT 1,
      expires TEXT
    );

    CREATE TABLE IF NOT EXISTS translations (
      id SERIAL PRIMARY KEY,
      key TEXT NOT NULL,
      lang TEXT NOT NULL,
      value TEXT NOT NULL,
      UNIQUE(key, lang)
    );

    CREATE TABLE IF NOT EXISTS content (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admins (
      id SERIAL PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      pass_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      name TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL REFERENCES admins(id),
      expires_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      order_number TEXT,
      channel TEXT,
      message TEXT,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
  `);

  console.log('PostgreSQL tables are ready.');

  await seedIfEmpty();
}

// Insert initial store data only when products table is empty
async function seedIfEmpty() {
  const countResult = await pool.query(
    'SELECT COUNT(*)::int AS count FROM products'
  );

  if (countResult.rows[0].count > 0) {
    console.log('Existing products found. Seed skipped.');
    return;
  }

  console.log('Seeding Bloom Garden database...');

  await transaction(async (client) => {
    const categoryIds = {};

    for (let i = 0; i < SEED.categories.length; i++) {
      const c = SEED.categories[i];

      const result = await client.query(
        `INSERT INTO categories
         (slug, name_ar, name_fr, name_en, image, sort)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id`,
        [c.slug, c.name_ar, c.name_fr, c.name_en, c.image, i]
      );

      categoryIds[c.slug] = result.rows[0].id;
    }

    const productIds = {};

    for (let i = 0; i < SEED.products.length; i++) {
      const p = SEED.products[i];

      const result = await client.query(
        `INSERT INTO products (
          category_id, name_ar, name_fr, name_en,
          desc_ar, desc_fr, desc_en, price, old_price,
          image, gallery, stock, rating, reviews_count,
          is_bestseller, is_new, is_offer, is_seasonal, variations
        )
        VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
          $11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19::jsonb
        )
        RETURNING id`,
        [
          categoryIds[p.category],
          p.name_ar, p.name_fr, p.name_en,
          p.desc_ar || null, p.desc_fr || null, p.desc_en || null,
          p.price, p.old_price || null,
          p.image,
          JSON.stringify(p.gallery || []),
          p.stock ?? 10,
          p.rating || 0,
          p.reviews_count || 0,
          p.bestseller ? 1 : 0,
          p.is_new ? 1 : 0,
          p.is_offer ? 1 : 0,
          p.seasonal ? 1 : 0,
          JSON.stringify(p.variations || [])
        ]
      );

      productIds[i + 1] = result.rows[0].id;
    }

    for (const c of SEED.cities) {
      await client.query(
        `INSERT INTO delivery_cities
         (name_ar, name_fr, name_en, fee, eta)
         VALUES ($1,$2,$3,$4,$5)`,
        [c.ar, c.fr, c.en, c.fee, c.eta]
      );
    }

    for (const [key, trio] of Object.entries(SEED.ui)) {
      for (const lang of ['ar', 'fr', 'en']) {
        await client.query(
          `INSERT INTO translations(key, lang, value)
           VALUES($1,$2,$3)
           ON CONFLICT(key, lang) DO NOTHING`,
          [key, lang, trio[lang]]
        );
      }
    }

    for (const [key, value] of Object.entries(SEED.content)) {
      await client.query(
        `INSERT INTO content(key, value)
         VALUES($1,$2::jsonb)
         ON CONFLICT(key) DO NOTHING`,
        [key, JSON.stringify(value)]
      );
    }

    for (const r of SEED.reviews) {
      const productId = productIds[r.product_id];

      if (!productId) continue;

      await client.query(
        `INSERT INTO reviews(product_id, name, rating, comment, lang)
         VALUES($1,$2,$3,$4,$5)`,
        [productId, r.name, r.rating, r.comment, r.lang]
      );
    }

    const { hash, salt } = hashPassword(
      process.env.ADMIN_PASSWORD || 'bloom2026'
    );

    await client.query(
      `INSERT INTO admins(username, pass_hash, salt, name)
       VALUES($1,$2,$3,$4)
       ON CONFLICT(username) DO NOTHING`,
      [
        process.env.ADMIN_USER || 'admin',
        hash,
        salt,
        'Bloom Admin'
      ]
    );

    const settings = [
      ['free_delivery_threshold', 800],
      ['whatsapp', '+212600000000'],
      ['site_email', 'hello@bloomgarden.ma']
    ];

    for (const [key, value] of settings) {
      await client.query(
        `INSERT INTO settings(key, value)
         VALUES($1,$2)
         ON CONFLICT(key) DO NOTHING`,
        [key, JSON.stringify(value)]
      );
    }

    await client.query(
      `INSERT INTO discounts(code, percent, min_subtotal, active)
       VALUES
       ('BLOOM10', 10, 0, 1),
       ('SPRING20', 20, 500, 1)
       ON CONFLICT(code) DO NOTHING`
    );
  });

  console.log('Bloom Garden seed completed.');
}
