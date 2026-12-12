# Bloom Garden Morocco 🌷

A complete, production-ready Moroccan e-commerce application for flowers, plants, and botanical products. Trilingual (Arabic RTL / French / English), prices in MAD, Cash-on-Delivery checkout, and a secure admin dashboard.

## Stack
- **Frontend:** React 18 + Vite + React Router (mobile-first, sticky nav, reveal animations)
- **Backend:** Node.js + Express (security headers, rate-limited login, server-side price validation)
- **Database:** SQLite via `node:sqlite` (zero native dependencies) — auto-seeded on first run

## Run

```bash
npm install
npm run build     # build the frontend
npm start         # serves API + site at http://localhost:3000
# Optional: npm run seed  (DELETES the local database and recreates demo data)
```

Dev mode (hot reload): `npm run dev` (API :3000, Vite :5173 with proxy).

## Admin panel
`http://localhost:3000/admin` — demo login **admin / bloom2026**.
Set `ADMIN_USER` and `ADMIN_PASSWORD` before the first run for a private deployment. Do not publish the demo credentials.

Modules: dashboard stats & 14-day sales chart, products, categories, inventory (inline stock editing), orders (status workflow: pending → confirmed → processing → shipped → delivered / cancelled, stock auto-restored on cancel), customers, delivery fees per Moroccan city, discount codes, homepage content, and live translation management (AR/FR/EN).

## Storefront
- Home: hero, featured collections, bestsellers, new arrivals, special offers, seasonal, testimonials, newsletter
- Shop: category filters, search, sorting, sale strip
- Product: gallery, variations with price deltas, stock status, ratings & reviews, related products, Add to Cart / Buy Now
- Cart: quantity update, remove, promo codes, free-delivery progress
- Checkout: Moroccan phone validation, city-based delivery fees & ETA, cash on delivery. Online payment is a placeholder and does not process payments.
- Order confirmation with unique `BG…` order number + WhatsApp support link
- Delivery information page with per-city fee table

## Data & files
- `data/bloom.db` — SQLite database (created & seeded automatically)
- `data/newsletter.txt` — newsletter signups
- Reset everything: run `npm run seed` (this deletes the existing local database and recreates demo data). Back up `data/` first if it contains real orders.

## Security notes
- scrypt password hashing with per-user salt, timing-safe comparison
- Session tokens (12h expiry) in DB, `Authorization: Bearer` only on `/api/admin/*`
- Server-side validation & re-pricing of every order line (prices never trusted from client)
- Login rate limiting, JSON body size cap, XSS-safe React rendering, security headers
