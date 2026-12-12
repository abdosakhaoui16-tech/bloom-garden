// Bloom Garden Morocco — API server
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { db, hashPassword, verifyPassword, getSetting, setSetting } from './db.js';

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
const j = (s, d = null) => { try { return JSON.parse(s); } catch { return d; } };
const langOf = (req) => (['ar', 'fr', 'en'].includes(req.query.lang) ? req.query.lang : null);
function localizeProduct(p, lang) {
  if (!lang) return p;
  return {
    ...p,
    name: p['name_' + lang], description: p['desc_' + lang],
    variations: (j(p.variations, [])).map(v => ({
      label: v['name_' + lang] || v.name_fr,
      options: v.options.map(o => ({ label: o['label_' + lang] || o.label_fr, delta: o.price_delta, default: o.price_delta === 0 })),
    })),
  };
}
function productQuery(req) {
  const lang = langOf(req);
  const rows = db.prepare('SELECT p.*, c.slug AS category_slug, c.name_ar AS cat_ar, c.name_fr AS cat_fr, c.name_en AS cat_en FROM products p JOIN categories c ON c.id=p.category_id WHERE p.is_active=1').all();
  return rows.map(p => lang ? { ...localizeProduct(p, lang), category: p['cat_' + lang] } : p);
}
const isPhone = (s) => {
  const value = String(s || '').replace(/[\s.-]/g, '');
  return /^(?:\+212|0)(?:5|6|7)\d{8}$/.test(value);
};
const orderNum = () => 'BG' + Date.now().toString(36).toUpperCase().slice(-6) + crypto.randomBytes(2).toString('hex').toUpperCase();

// ---------- public API ----------
app.get('/api/categories', (req, res) => {
  const rows = db.prepare('SELECT * FROM categories ORDER BY sort').all();
  const lang = langOf(req);
  res.json(rows.map(c => lang ? { id: c.id, slug: c.slug, image: c.image, name: c['name_' + lang] } : c));
});

app.get('/api/products', (req, res) => {
  let rows = productQuery(req);
  const { category, bestseller, is_new, is_offer, is_seasonal, q, sort } = req.query;
  if (category) rows = rows.filter(r => r.category_slug === category);
  if (bestseller) rows = rows.filter(r => r.is_bestseller);
  if (is_new) rows = rows.filter(r => r.is_new);
  if (is_offer) rows = rows.filter(r => r.is_offer || r.old_price);
  if (is_seasonal) rows = rows.filter(r => r.is_seasonal);
  if (q) { const t = String(q).toLowerCase(); rows = rows.filter(r => (r.name_fr + r.name_en + r.name_ar).toLowerCase().includes(t)); }
  if (sort === 'price_asc') rows.sort((a, b) => a.price - b.price);
  if (sort === 'price_desc') rows.sort((a, b) => b.price - a.price);
  if (sort === 'rating') rows.sort((a, b) => b.rating - a.rating);
  res.json(rows);
});

app.get('/api/products/:id', (req, res) => {
  const p = db.prepare('SELECT p.*, c.slug AS category_slug, c.name_ar AS cat_ar, c.name_fr AS cat_fr, c.name_en AS cat_en FROM products p JOIN categories c ON c.id=p.category_id WHERE p.id=? AND p.is_active=1').get(req.params.id);
  if (!p) return res.status(404).json({ error: 'not_found' });
  const lang = langOf(req);
  const out = lang ? localizeProduct(p, lang) : p;
  out.category = p['cat_' + (lang || 'fr')];
  out.reviews = db.prepare('SELECT name, rating, comment, created_at FROM reviews WHERE product_id=? ORDER BY id DESC LIMIT 20').all(p.id);
  const related = productQuery(req).filter(r => r.category_slug === p.category_slug && r.id !== p.id).slice(0, 4);
  out.related = related;
  res.json(out);
});

app.get('/api/cities', (req, res) => {
  const lang = langOf(req);
  const rows = db.prepare('SELECT * FROM delivery_cities ORDER BY fee').all();
  res.json(rows.map(c => lang ? { id: c.id, name: c['name_' + lang], fee: c.fee, eta: c['eta_' + lang] || c.eta } : c));
});

app.get('/api/i18n', (req, res) => {
  const out = {};
  db.prepare('SELECT key, lang, value FROM translations').all().forEach(r => { (out[r.key] = out[r.key] || {})[r.lang] = r.value; });
  const content = {};
  db.prepare('SELECT key, value FROM content').all().forEach(r => content[r.key] = j(r.value));
  res.json({ ui: out, content, settings: { free_threshold: getSetting('free_delivery_threshold', 800), whatsapp: getSetting('whatsapp', ''), email: getSetting('site_email', '') } });
});

app.get('/api/promo/validate', (req, res) => {
  const code = String(req.query.code || '').toUpperCase().trim();
  const subtotal = Number(req.query.subtotal) || 0;
  const d = db.prepare('SELECT * FROM discounts WHERE code=? AND active=1').get(code);
  if (!d || (d.expires && d.expires < new Date().toISOString())) return res.status(400).json({ error: 'invalid' });
  if (subtotal < d.min_subtotal) return res.status(400).json({ error: 'min_subtotal', min: d.min_subtotal });
  res.json({ code: d.code, percent: d.percent });
});

app.post('/api/newsletter', (req, res) => {
  const email = String(req.body.email || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: 'invalid_email' });
  fs.appendFileSync(path.resolve('data/newsletter.txt'), email + '\n');
  res.json({ ok: true });
});

app.post('/api/reviews', (req, res) => {
  const { product_id, name, rating, comment, lang } = req.body;
  const p = db.prepare('SELECT id, rating, reviews_count FROM products WHERE id=? AND is_active=1').get(product_id);
  if (!p || !name?.trim() || !comment?.trim() || !(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'invalid' });
  db.prepare('INSERT INTO reviews(product_id,name,rating,comment,lang) VALUES(?,?,?,?,?)').run(p.id, String(name).slice(0, 80), Math.round(rating), String(comment).slice(0, 800), lang || 'fr');
  const rc = db.prepare('SELECT COUNT(*) c, AVG(rating) a FROM reviews WHERE product_id=?').get(p.id);
  db.prepare('UPDATE products SET rating=?, reviews_count=? WHERE id=?').run(Math.round(rc.a * 10) / 10, rc.c, p.id);
  res.json({ ok: true });
});

// ---------- orders (public create, protected manage) ----------
app.post('/api/orders', (req, res) => {
  let transactionOpen = false;
  try {
    const { customer, items, payment_method, promo_code } = req.body || {};
    const errors = [];
    if (!customer || typeof customer.full_name !== 'string' || customer.full_name.trim().length < 3) errors.push('full_name');
    if (!isPhone(customer?.phone)) errors.push('phone');
    if (typeof customer?.city !== 'string' || !customer.city.trim()) errors.push('city');
    if (typeof customer?.address !== 'string' || customer.address.trim().length < 5) errors.push('address');
    if (!Array.isArray(items) || !items.length || items.length > 50) errors.push('items');
    if (errors.length) return res.status(400).json({ error: 'validation', fields: errors });

    // All stock checks, deductions and order writes are atomic.
    db.exec('BEGIN IMMEDIATE');
    transactionOpen = true;
    let subtotal = 0;
    const snapshot = [];
    for (const it of items) {
      const p = db.prepare('SELECT * FROM products WHERE id=? AND is_active=1').get(Number(it?.id));
      if (!p) throw Object.assign(new Error('invalid_product'), { status: 400, fields: ['product_' + it?.id] });
      const qty = Number(it.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 30) throw Object.assign(new Error('invalid_quantity'), { status: 400, fields: ['quantity_' + p.id] });
      if (p.stock < qty) throw Object.assign(new Error('stock'), { status: 409, product: p.name_fr, available: p.stock });

      const requestedDelta = Number(it.price_delta ?? 0);
      const variations = j(p.variations, []);
      const allowedDeltas = variations.flatMap(v => (v.options || []).map(o => Number(o.price_delta) || 0));
      if (!Number.isFinite(requestedDelta) || (requestedDelta !== 0 && !allowedDeltas.includes(requestedDelta))) {
        throw Object.assign(new Error('invalid_option'), { status: 400, fields: ['option_' + p.id] });
      }
      const unitPrice = p.price + requestedDelta;
      if (unitPrice < 0) throw Object.assign(new Error('invalid_price'), { status: 400 });
      subtotal += unitPrice * qty;
      snapshot.push({ id: p.id, name: p.name_fr, name_en: p.name_en, name_ar: p.name_ar, price: unitPrice, qty, option: it.option || null, image: p.image });
      const update = db.prepare('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?').run(qty, p.id, qty);
      if (!update.changes) throw Object.assign(new Error('stock'), { status: 409, product: p.name_fr, available: 0 });
    }
    subtotal = Math.round(subtotal * 100) / 100;

    const city = db.prepare('SELECT * FROM delivery_cities WHERE name_fr=? OR name_en=? OR name_ar=?').get(customer.city.trim(), customer.city.trim(), customer.city.trim());
    if (!city) throw Object.assign(new Error('invalid_city'), { status: 400, fields: ['city'] });
    const threshold = getSetting('free_delivery_threshold', 800);
    const deliveryFee = subtotal >= threshold ? 0 : city.fee;

    let discount = 0;
    if (promo_code) {
      const d = db.prepare('SELECT * FROM discounts WHERE code=? AND active=1').get(String(promo_code).toUpperCase().trim());
      if (d && subtotal >= d.min_subtotal && (!d.expires || d.expires >= new Date().toISOString())) discount = Math.round(subtotal * d.percent) / 100;
    }
    const total = Math.max(0, Math.round((subtotal + deliveryFee - discount) * 100) / 100);
    const num = orderNum();
    db.prepare('INSERT INTO orders(order_number,customer,items,subtotal,delivery_fee,discount,total,payment_method,status,note) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(num, JSON.stringify({ ...customer, city_name: city.name_fr }), JSON.stringify(snapshot), subtotal, deliveryFee, discount, total,
        payment_method === 'online' ? 'online_pending' : 'cod', 'pending', String(customer.instructions || '').slice(0, 300));
    db.prepare('INSERT INTO notifications(order_number,channel,message) VALUES(?,?,?)').run(
      num, 'whatsapp',
      `Nouvelle commande ${num} — ${customer.full_name} (${customer.phone}) — ${total} MAD — ${city.name_fr}`);
    db.exec('COMMIT');
    transactionOpen = false;
    console.log(`[NOTIFY] New order ${num} for ${customer.phone}`);
    res.json({ ok: true, order_number: num, subtotal, delivery_fee: deliveryFee, discount, total });
  } catch (e) {
    if (transactionOpen) { try { db.exec('ROLLBACK'); } catch {} }
    if (e.status) return res.status(e.status).json({ error: e.message, ...(e.fields ? { fields: e.fields } : {}), ...(e.product ? { product: e.product, available: e.available } : {}) });
    console.error(e);
    res.status(500).json({ error: 'server' });
  }
});

// ---------- admin auth ----------
const RATE = new Map();
function loginLimiter(req, res, next) {
  const key = req.ip + req.body?.username;
  const rec = RATE.get(key) || { n: 0, t: Date.now() };
  if (Date.now() - rec.t > 15 * 60000) { rec.n = 0; rec.t = Date.now(); }
  rec.n++; RATE.set(key, rec);
  if (rec.n > 8) return res.status(429).json({ error: 'too_many_attempts' });
  next();
}
app.post('/api/admin/login', loginLimiter, (req, res) => {
  const a = db.prepare('SELECT * FROM admins WHERE username=?').get(String(req.body.username || '').toLowerCase());
  if (!a || !verifyPassword(String(req.body.password || ''), a.pass_hash, a.salt)) return res.status(401).json({ error: 'bad_credentials' });
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token,admin_id,expires_at) VALUES(?,?,?)').run(token, a.id, Date.now() + 12 * 3600 * 1000);
  res.json({ token, name: a.name });
});
app.post('/api/admin/logout', auth, (req, res) => { db.prepare('DELETE FROM sessions WHERE token=?').run(req.token); res.json({ ok: true }); });

function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const s = db.prepare('SELECT * FROM sessions WHERE token=?').get(token);
  if (!s || s.expires_at < Date.now()) return res.status(401).json({ error: 'unauthorized' });
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  req.token = token; req.adminId = s.admin_id;
  next();
}
const A = express.Router();
A.use(auth);

// dashboard stats
A.get('/stats', (req, res) => {
  const sums = db.prepare("SELECT COUNT(*) orders, COALESCE(SUM(total),0) revenue FROM orders").get();
  const today = db.prepare("SELECT COUNT(*) c, COALESCE(SUM(total),0) rev FROM orders WHERE date(created_at)=date('now')").get();
  const products = db.prepare('SELECT COUNT(*) c FROM products WHERE is_active=1').get().c;
  const customers = db.prepare('SELECT COUNT(DISTINCT json_extract(customer,"$.phone")) c FROM orders').get().c;
  const lowStock = db.prepare('SELECT id,name_fr,name_en,name_ar,stock FROM products WHERE stock<=10 ORDER BY stock LIMIT 10').all();
  const byStatus = db.prepare('SELECT status, COUNT(*) c FROM orders GROUP BY status').all();
  const recent = db.prepare('SELECT id,order_number,customer,total,status,created_at FROM orders ORDER BY id DESC LIMIT 15').all()
    .map(o => ({ ...o, customer: j(o.customer) }));
  const lastDays = db.prepare("SELECT date(created_at) d, SUM(total) rev, COUNT(*) c FROM orders WHERE created_at > datetime('now','-14 days') GROUP BY d ORDER BY d").all();
  res.json({ ...sums, today, products, customers, lowStock, byStatus, recent, lastDays });
});

// generic CRUD
function crud(name, table, fields, reqToRow, validators = {}) {
  A.get(`/${name}`, (req, res) => res.json(db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()));
  A.post(`/${name}`, (req, res) => {
    const row = reqToRow(req.body);
    for (const [f, fn] of Object.entries(validators)) if (row[f] !== undefined && !fn(row[f])) return res.status(400).json({ error: 'invalid_field', field: f });
    const keys = Object.keys(row);
    const r = db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map(k => row[k]));
    res.json({ id: Number(r.lastInsertRowid) });
  });
  A.put(`/${name}/:id`, (req, res) => {
    const row = reqToRow(req.body);
    const keys = Object.keys(row);
    if (!keys.length) return res.json({ ok: true });
    for (const [f, fn] of Object.entries(validators)) if (row[f] !== undefined && !fn(row[f])) return res.status(400).json({ error: 'invalid_field', field: f });
    db.prepare(`UPDATE ${table} SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...keys.map(k => row[k]), req.params.id);
    res.json({ ok: true });
  });
  A.delete(`/${name}/:id`, (req, res) => {
    if (table === 'products') db.prepare('UPDATE products SET is_active=0 WHERE id=?').run(req.params.id);
    else db.prepare(`DELETE FROM ${table} WHERE id=?`).run(req.params.id);
    res.json({ ok: true });
  });
}

const opt = (v) => v === undefined ? undefined : typeof v === 'number' ? v : String(v);
crud('products', 'products', [], (b) => {
  const row = {};
  const map = { name_ar: 'name_ar', name_fr: 'name_fr', name_en: 'name_en', desc_ar: 'desc_ar', desc_fr: 'desc_fr', desc_en: 'desc_en', price: 'price', old_price: 'old_price', image: 'image', stock: 'stock', category_id: 'category_id', is_bestseller: 'is_bestseller', is_new: 'is_new', is_offer: 'is_offer', is_seasonal: 'is_seasonal', is_active: 'is_active' };
  for (const [k, col] of Object.entries(map)) if (b[k] !== undefined) row[col] = b[k] === '' && (col === 'old_price') ? null : opt(b[k]);
  if (b.variations !== undefined) row.variations = JSON.stringify(b.variations);
  return row;
}, { price: v => Number(v) > 0, stock: v => Number(v) >= 0, name_fr: v => String(v).trim().length > 1 });

crud('categories', 'categories', [], (b) => {
  const row = {};
  for (const k of ['slug', 'name_ar', 'name_fr', 'name_en', 'image', 'sort']) if (b[k] !== undefined) row[k] = opt(b[k]);
  return row;
}, { slug: v => /^[a-z0-9-]+$/.test(v), name_fr: v => String(v).trim().length > 1 });

crud('cities', 'delivery_cities', [], (b) => {
  const row = {};
  for (const k of ['name_ar', 'name_fr', 'name_en', 'fee', 'eta']) if (b[k] !== undefined) row[k] = opt(b[k]);
  return row;
}, { fee: v => Number(v) >= 0 });

crud('discounts', 'discounts', [], (b) => {
  const row = {};
  for (const k of ['code', 'percent', 'min_subtotal', 'active', 'expires']) if (b[k] !== undefined) row[k] = opt(b[k]);
  if (row.code) row.code = String(row.code).toUpperCase();
  if (row.active !== undefined) row.active = row.active ? 1 : 0;
  return row;
}, { code: v => /^[A-Z0-9]{3,16}$/.test(String(v)), percent: v => Number(v) > 0 && Number(v) <= 90 });

// orders management
A.get('/orders', (req, res) => {
  const rows = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
  res.json(rows.map(o => ({ ...o, customer: j(o.customer), items: j(o.items, []) })));
});
const STATUSES = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'];
A.put('/orders/:id', (req, res) => {
  const { status } = req.body;
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'bad_status' });
  const order = db.prepare('SELECT id, items, status FROM orders WHERE id=?').get(req.params.id);
  if (!order) return res.status(404).json({ error: 'not_found' });
  if (order.status === 'cancelled' && status !== 'cancelled') return res.status(409).json({ error: 'cancelled_order_locked' });
  if (order.status === 'delivered' && status === 'cancelled') return res.status(409).json({ error: 'delivered_order_cannot_be_cancelled' });
  db.exec('BEGIN IMMEDIATE');
  try {
    if (status === 'cancelled' && order.status !== 'cancelled') {
      j(order.items, []).forEach(it => db.prepare('UPDATE products SET stock=stock+? WHERE id=?').run(it.qty, it.id));
    }
    db.prepare('UPDATE orders SET status=? WHERE id=?').run(status, req.params.id);
    db.exec('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
});

// customers (derived from orders)
A.get('/customers', (req, res) => {
  const map = {};
  db.prepare('SELECT customer, total, created_at, order_number FROM orders ORDER BY id').all().forEach(o => {
    const c = j(o.customer) || {};
    const k = c.phone || o.order_number;
    map[k] = map[k] || { name: c.full_name, phone: c.phone, city: c.city_name || c.city, orders: 0, spent: 0, last: o.created_at };
    map[k].orders++; map[k].spent = Math.round((map[k].spent + o.total) * 100) / 100; map[k].last = o.created_at;
  });
  res.json(Object.values(map).sort((a, b) => b.spent - a.spent));
});

// translations management
A.get('/translations', (req, res) => res.json(db.prepare('SELECT * FROM translations ORDER BY key, lang').all()));
A.put('/translations', (req, res) => {
  const { key, lang, value } = req.body;
  if (!key || !['ar', 'fr', 'en'].includes(lang)) return res.status(400).json({ error: 'invalid' });
  db.prepare('INSERT INTO translations(key,lang,value) VALUES(?,?,?) ON CONFLICT(key,lang) DO UPDATE SET value=excluded.value').run(key, lang, String(value).slice(0, 500));
  res.json({ ok: true });
});

// homepage content
A.get('/content', (req, res) => {
  const out = {};
  db.prepare('SELECT * FROM content').all().forEach(r => out[r.key] = j(r.value));
  res.json(out);
});
A.put('/content/:key', (req, res) => {
  db.prepare('INSERT INTO content(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(req.params.key, JSON.stringify(req.body));
  res.json({ ok: true });
});

// settings
A.get('/settings', (req, res) => res.json({
  free_threshold: getSetting('free_delivery_threshold', 800),
  whatsapp: getSetting('whatsapp', ''), email: getSetting('site_email', ''),
}));
A.put('/settings', (req, res) => {
  const { free_threshold, whatsapp, email } = req.body;
  if (free_threshold !== undefined) setSetting('free_delivery_threshold', Math.max(0, Number(free_threshold) || 0));
  if (whatsapp !== undefined) setSetting('whatsapp', String(whatsapp).slice(0, 20));
  if (email !== undefined) setSetting('site_email', String(email).slice(0, 80));
  res.json({ ok: true });
});

A.get('/notifications', (req, res) => res.json(db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 50').all()));
app.use('/api/admin', A);

// JSON 404 for unknown API routes (never leak the SPA HTML to API consumers)
app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

// ---------- static frontend (checked per request so the server works even
// if it was started before `npm run build`, or dist is rebuilt live) ----------
const DIST = path.resolve('dist');
const staticMw = express.static(DIST, {
  maxAge: '7d',
  setHeaders: (res, fp) => { if (fp.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache'); },
});
app.use((req, res, next) => {
  if (fs.existsSync(DIST)) return staticMw(req, res, next);
  next();
});

// SPA fallback: real navigation routes get index.html; missing hashed assets
// return a true 404 (returning HTML for a .js request is a classic cause of
// blank pages after a rebuild, because the browser parses HTML as a module).
app.get(/^(?!\/api).*/, (req, res) => {
  const looksLikeAsset = /\.[a-zA-Z0-9]{2,10}$/.test(req.path);
  if (looksLikeAsset) return res.status(404).json({ error: 'asset_not_found' });
  const idx = path.join(DIST, 'index.html');
  if (!fs.existsSync(idx)) {
    return res.status(503).send('Frontend not built yet. Run: npm run build');
  }
  res.sendFile(idx);
});
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌿 Bloom Garden Morocco on http://localhost:${PORT}`));
