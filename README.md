# NoelDrop — Regional Christmas Gift Shop & Claim Links

A full-stack Node.js Christmas gift shop with region-based pricing (including **Ethiopia / ETB**), mandatory exact-location delivery pins (high-accuracy GPS refinement + draggable Leaflet map), private single-use claim links, Google Sign-In, cookie/legal pages, and a protected admin dashboard.

## Features
- **Regional Catalog (7 Regions):** `ET` (`ETB`), `US` (`USD`), `GB` (`GBP`), `EU` (`EUR`), `CA` (`CAD`), `AE` (`AED`), and `AU` (`AUD`) with local hubs, currencies, payment badges (including Telebirr, CBE Birr, Chapa), and delivery cutoffs.
- **Exact Delivery Location Pin:** Uses `navigator.geolocation.watchPosition()` best-accuracy sampling + OpenStreetMap Nominatim reverse geocoding + a draggable Leaflet building-level pin. Mandatory before claiming physical gifts.
- **Private Claim Links (`/claim/:token`):** Recipients unwrap a styled gift box, select swap-friendly variants, confirm their exact delivery pin/address, and receive a tracking reference.
- **Real Accounts & Google Sign-In:** Salted `scrypt` password hashing, `HttpOnly; SameSite=Lax` sessions, and server-verified Google OAuth ID tokens (`GOOGLE_CLIENT_ID`).
- **Cookie Consent & Legal Center:** Banner + preferences modal, `/terms`, `/privacy`, and `/cookies`.
- **Protected Admin Dashboard (`/admin`):** First-time owner setup, regional marketing breakdown, orders/transactions with exact delivery map links, users table, and CSV exports.

## Local Run
```bash
npm start
```
Open `http://localhost:3000` (Admin setup at `http://localhost:3000/admin`).

## Environment Variables
Copy `.env.example` to `.env`:
- `PORT` — server port (default `3000`)
- `GOOGLE_CLIENT_ID` — Google OAuth 2.0 Web Client ID for live **Sign in with Google**
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` — optional initial admin account (otherwise create it at `/admin`)

## Deploy (Render)
This repo includes `render.yaml` for one-click deployment on [Render](https://render.com) as a Node.js web service.
