// Bloom Garden Morocco — database layer (node:sqlite, zero native deps)
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { SEED } from './seed.js';

const DATA_DIR = path.resolve(process.cwd(), 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
export const db = new DatabaseSync(path.join(DATA_DIR, 'bloom.db'));

db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  name_ar TEXT NOT NULL, name_fr TEXT NOT NULL, name_en TEXT NOT NULL,
  image TEXT NOT NULL, sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name_ar TEXT NOT NULL, name_fr TEXT NOT NULL, name_en TEXT NOT NULL,
  desc_ar TEXT, desc_fr TEXT, desc_en TEXT,
  price REAL NOT NULL, old_price REAL,
  image TEXT NOT NULL, gallery TEXT DEFAULT '[]',
  stock INTEGER NOT NULL DEFAULT 10,
  rating REAL DEFAULT 0, reviews_count INTEGER DEFAULT 0,
  is_bestseller INTEGER DEFAULT 0, is_new INTEGER DEFAULT 0, is_offer INTEGER DEFAULT 0,
  is_seasonal INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1,
  variations TEXT DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  name TEXT NOT NULL, rating INTEGER NOT NULL, comment TEXT NOT NULL,
  lang TEXT DEFAULT 'fr', created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT UNIQUE NOT NULL,
  customer TEXT NOT NULL,           -- JSON
  items TEXT NOT NULL,              -- JSON snapshot
  subtotal REAL NOT NULL, delivery_fee REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0, total REAL NOT NULL,
  payment_method TEXT DEFAULT 'cod',
  status TEXT NOT NULL DEFAULT 'pending',
  note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS delivery_cities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name_ar TEXT NOT NULL, name_fr TEXT NOT NULL, name_en TEXT NOT NULL,
  fee REAL NOT NULL, eta TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS discounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL, percent INTEGER NOT NULL,
  min_subtotal REAL DEFAULT 0, active INTEGER DEFAULT 1, expires TEXT
);
CREATE TABLE IF NOT EXISTS translations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL, lang TEXT NOT NULL, value TEXT NOT NULL,
  UNIQUE(key, lang)
);
CREATE TABLE IF NOT EXISTS content (key TEXT PRIMARY KEY, value TEXT NOT NULL); -- JSON per-lang
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL, pass_hash TEXT NOT NULL, salt TEXT NOT NULL, name TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, admin_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT, channel TEXT, message TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
`);

// ---------- helpers ----------
export function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash, salt };
}
export function verifyPassword(password, hash, salt) {
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(check, 'hex'), Buffer.from(hash, 'hex'));
}
const getSetting = (k, dflt) => {
  const row = db.prepare('SELECT value FROM settings WHERE key=?').get(k);
  return row ? JSON.parse(row.value) : dflt;
};
export const setSetting = (k, v) =>
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, JSON.stringify(v));

// ---------- seed ----------
function seedIfEmpty() {
  const count = db.prepare('SELECT COUNT(*) c FROM products').get().c;
  if (count > 0) return;
  console.log('Seeding database...');
  const insCat = db.prepare('INSERT INTO categories(slug,name_ar,name_fr,name_en,image,sort) VALUES(?,?,?,?,?,?)');
  const catIds = {};
  SEED.categories.forEach((c, i) => { catIds[c.slug] = insCat.run(c.slug, c.name_ar, c.name_fr, c.name_en, c.image, i).lastInsertRowid; });
  const insProd = db.prepare(`INSERT INTO products(category_id,name_ar,name_fr,name_en,desc_ar,desc_fr,desc_en,price,old_price,image,gallery,stock,rating,reviews_count,is_bestseller,is_new,is_offer,is_seasonal,variations) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  SEED.products.forEach(p => insProd.run(catIds[p.category], p.name_ar, p.name_fr, p.name_en, p.desc_ar, p.desc_fr, p.desc_en, p.price, p.old_price || null, p.image, JSON.stringify(p.gallery || []), p.stock, p.rating || 0, p.reviews_count || 0, p.bestseller ? 1 : 0, p.is_new ? 1 : 0, p.is_offer ? 1 : 0, p.seasonal ? 1 : 0, JSON.stringify(p.variations || [])));
  const insCity = db.prepare('INSERT INTO delivery_cities(name_ar,name_fr,name_en,fee,eta) VALUES(?,?,?,?,?)');
  SEED.cities.forEach(c => insCity.run(c.ar, c.fr, c.en, c.fee, c.eta));
  const insTr = db.prepare('INSERT OR IGNORE INTO translations(key,lang,value) VALUES(?,?,?)');
  Object.entries(SEED.ui).forEach(([key, trio]) => ['ar', 'fr', 'en'].forEach(l => insTr.run(key, l, trio[l])));
  const insContent = db.prepare('INSERT OR IGNORE INTO content(key,value) VALUES(?,?)');
  Object.entries(SEED.content).forEach(([k, v]) => insContent.run(k, JSON.stringify(v)));
  const { hash, salt } = hashPassword(process.env.ADMIN_PASSWORD || 'bloom2026');
  db.prepare('INSERT INTO admins(username,pass_hash,salt,name) VALUES(?,?,?,?)').run(process.env.ADMIN_USER || 'admin', hash, salt, 'Bloom Admin');
  setSetting('free_delivery_threshold', 800);
  setSetting('whatsapp', '+212600000000');
  setSetting('site_email', 'hello@bloomgarden.ma');
  const insDisc = db.prepare('INSERT INTO discounts(code,percent,min_subtotal,active) VALUES(?,?,?,1)');
  insDisc.run('BLOOM10', 10, 0); insDisc.run('SPRING20', 20, 500);
  const insReview = db.prepare('INSERT INTO reviews(product_id,name,rating,comment,lang) VALUES(?,?,?,?,?)');
  SEED.reviews.forEach(r => insReview.run(r.product_id, r.name, r.rating, r.comment, r.lang));
  console.log('Seed complete. Admin login: ' + (process.env.ADMIN_USER || 'admin') + ' / ' + (process.env.ADMIN_PASSWORD || 'bloom2026'));
}
seedIfEmpty();

export { getSetting };
