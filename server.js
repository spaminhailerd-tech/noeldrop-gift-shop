const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

// ---------------------------------------------------------------------------
// Load .env file if present (zero-dependency)
// ---------------------------------------------------------------------------
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!(key in process.env)) process.env[key] = val;
  }
}

const PORT = Number(process.env.PORT) || 3000;
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.VERCEL ? path.join('/tmp', 'noeldrop-data') : path.join(__dirname, 'data');

const FILES = {
  gifts: path.join(DATA_DIR, 'gifts.json'),
  users: path.join(DATA_DIR, 'users.json'),
  sessions: path.join(DATA_DIR, 'sessions.json'),
  transactions: path.join(DATA_DIR, 'transactions.json'),
  consents: path.join(DATA_DIR, 'consents.json')
};

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// JSON storage helpers
// ---------------------------------------------------------------------------
function readJson(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      return JSON.parse(raw);
    }
  } catch (err) {
    console.error(`Failed to read ${path.basename(filePath)}:`, err.message);
  }
  return fallback;
}

function writeJson(filePath, data) {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function httpsGetJson(targetUrl, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, { headers }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve({ status: res.statusCode, data: parsed });
        } catch {
          reject(new Error('Invalid JSON response from external service.'));
        }
      });
    });
    req.setTimeout(8000, () => {
      req.destroy(new Error('External request timed out.'));
    });
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Security & Auth helpers (crypto.scryptSync + HttpOnly cookies)
// ---------------------------------------------------------------------------
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, storedHash) {
  if (!salt || !storedHash) return false;
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const stored = Buffer.from(storedHash, 'hex');
  if (candidate.length !== stored.length) return false;
  return crypto.timingSafeEqual(candidate, stored);
}

function sanitizeUser(u) {
  if (!u) return null;
  const { passwordHash, passwordSalt, ...safe } = u;
  return safe;
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = decodeURIComponent(pair.slice(idx + 1).trim());
    out[key] = val;
  });
  return out;
}

function setSessionCookie(res, sessionId) {
  const maxAge = 60 * 60 * 24 * 7;
  res.setHeader('Set-Cookie', `nd_session=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `nd_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function createSession(userId) {
  const sessions = readJson(FILES.sessions, {});
  const sid = crypto.randomBytes(32).toString('hex');
  sessions[sid] = {
    userId,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
  };
  writeJson(FILES.sessions, sessions);
  return sid;
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const sid = cookies.nd_session;
  if (!sid) return null;
  const sessions = readJson(FILES.sessions, {});
  const session = sessions[sid];
  if (!session) return null;
  if (new Date(session.expiresAt) < new Date()) {
    delete sessions[sid];
    writeJson(FILES.sessions, sessions);
    return null;
  }
  const users = readJson(FILES.users, []);
  return users.find(u => u.id === session.userId) || null;
}

function destroySession(req) {
  const cookies = parseCookies(req);
  const sid = cookies.nd_session;
  if (!sid) return;
  const sessions = readJson(FILES.sessions, {});
  if (sessions[sid]) {
    delete sessions[sid];
    writeJson(FILES.sessions, sessions);
  }
}

// Optional env-configured initial admin (zero hardcoded credentials!)
function ensureEnvAdmin() {
  const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminPassword = String(process.env.ADMIN_PASSWORD || '');
  if (!adminEmail || adminPassword.length < 8) return;
  const users = readJson(FILES.users, []);
  if (!users.some(u => u.email === adminEmail)) {
    const pw = hashPassword(adminPassword);
    users.push({
      id: `usr-${crypto.randomBytes(5).toString('hex')}`,
      name: 'Administrator',
      email: adminEmail,
      role: 'admin',
      authProvider: 'password',
      passwordSalt: pw.salt,
      passwordHash: pw.hash,
      regionCode: 'US',
      exactLocation: null,
      locationLabel: '',
      locationSource: 'manual',
      locationConsent: false,
      marketingOptIn: false,
      cookieConsent: null,
      termsAcceptedAt: new Date().toISOString(),
      createdAt: new Date().toISOString()
    });
    writeJson(FILES.users, users);
  }
}

ensureEnvAdmin();

// ---------------------------------------------------------------------------
// Regions
// ---------------------------------------------------------------------------
const REGIONS = {
  ET: {
    code: 'ET',
    name: 'Ethiopia',
    flag: '🇪🇹',
    city: 'Addis Ababa Hub',
    center: { lat: 9.032, lng: 38.7469 },
    currency: 'ETB',
    symbol: 'ETB ',
    rate: 126.0,
    freeShippingThreshold: 9500,
    shippingFee: 350,
    expressEta: 'Same-Day Addis / 1–2 Days Regions',
    cutoffHours: 4,
    courier: 'NoelDrop Addis Express',
    taxNote: '15% VAT included',
    payments: ['Telebirr', 'CBE Birr', 'Chapa', 'Card'],
    bannerCopy: 'Same-day gift delivery in Addis Ababa on orders over ETB 9,500',
    regionalHeadline: 'Holiday Gifts & Artisan Edit — Ethiopia',
    regionalTagline: 'Local Addis Ababa courier delivery with Telebirr, CBE Birr & Chapa.'
  },
  US: {
    code: 'US',
    name: 'United States',
    flag: '🇺🇸',
    city: 'Chicago & Newark Hubs',
    center: { lat: 39.8283, lng: -98.5795 },
    currency: 'USD',
    symbol: '$',
    rate: 1.0,
    freeShippingThreshold: 75,
    shippingFee: 8.95,
    expressEta: 'Dec 23 – Dec 24',
    cutoffHours: 5,
    courier: 'UPS Holiday Express',
    taxNote: 'Sales tax calculated at claim',
    payments: ['Card', 'Apple Pay', 'Shop Pay'],
    bannerCopy: 'Free 2-day holiday shipping across all 50 states on orders $75+',
    regionalHeadline: 'Cozy Winter Fireside Edit — USA',
    regionalTagline: 'Fast domestic dispatch from Chicago & Newark with zero customs delays.'
  },
  GB: {
    code: 'GB',
    name: 'United Kingdom',
    flag: '🇬🇧',
    city: 'London Fulfillment Hub',
    center: { lat: 54.0, lng: -2.0 },
    currency: 'GBP',
    symbol: '£',
    rate: 0.79,
    freeShippingThreshold: 60,
    shippingFee: 5.95,
    expressEta: 'Dec 23 (Next Day)',
    cutoffHours: 4,
    courier: 'Royal Mail Special Delivery',
    taxNote: 'VAT included in all prices',
    payments: ['Card', 'Apple Pay', 'Klarna'],
    bannerCopy: 'Free Royal Mail next-day festive delivery across the UK over £60',
    regionalHeadline: 'British Hearth & Hamper Edit — UK',
    regionalTagline: 'Hand-packed in London and shipped via Royal Mail Special Delivery.'
  },
  EU: {
    code: 'EU',
    name: 'European Union',
    flag: '🇪🇺',
    city: 'Berlin & Amsterdam Hubs',
    center: { lat: 50.1109, lng: 8.6821 },
    currency: 'EUR',
    symbol: '€',
    rate: 0.92,
    freeShippingThreshold: 70,
    shippingFee: 6.95,
    expressEta: 'Dec 23 – Dec 24',
    cutoffHours: 6,
    courier: 'DHL GoGreen Express',
    taxNote: 'Duties & EU VAT included',
    payments: ['Card', 'iDEAL', 'SEPA'],
    bannerCopy: 'Duty-free express delivery across 27 EU countries over €70',
    regionalHeadline: 'Alpine Christmas Market Edit — Europe',
    regionalTagline: 'Duty-free Glühwein crates, stollen & winter gifts across 27 EU states.'
  },
  CA: {
    code: 'CA',
    name: 'Canada',
    flag: '🇨🇦',
    city: 'Toronto & Vancouver Hubs',
    center: { lat: 56.1304, lng: -106.3468 },
    currency: 'CAD',
    symbol: 'CA$',
    rate: 1.38,
    freeShippingThreshold: 95,
    shippingFee: 10.95,
    expressEta: 'Dec 23 – Dec 24',
    cutoffHours: 5,
    courier: 'Canada Post Xpresspost',
    taxNote: 'No border fees — ships domestically',
    payments: ['Card', 'Apple Pay', 'Interac'],
    bannerCopy: 'No customs delays! Free domestic shipping over CA$95',
    regionalHeadline: 'Northern Cabin Comfort Edit — Canada',
    regionalTagline: 'No cross-border duties — shipped directly from Toronto & Vancouver.'
  },
  AE: {
    code: 'AE',
    name: 'UAE & Gulf',
    flag: '🇦🇪',
    city: 'Dubai JLT Boutique',
    center: { lat: 24.4539, lng: 54.3773 },
    currency: 'AED',
    symbol: 'AED ',
    rate: 3.67,
    freeShippingThreshold: 260,
    shippingFee: 25,
    expressEta: 'Same-Day Dubai / Next-Day GCC',
    cutoffHours: 3,
    courier: 'NoelDrop Chauffeur Courier',
    taxNote: '5% VAT included',
    payments: ['Card', 'Apple Pay', 'Tabby'],
    bannerCopy: 'Same-day ribbon-wrapped delivery in Dubai & Abu Dhabi over AED 260',
    regionalHeadline: 'Golden Luxury Festive Edit — UAE & Gulf',
    regionalTagline: 'Oud & Medjool date hampers hand-delivered chilled in Dubai & Abu Dhabi.'
  },
  AU: {
    code: 'AU',
    name: 'Australia',
    flag: '🇦🇺',
    city: 'Sydney & Melbourne Hubs',
    center: { lat: -25.2744, lng: 133.7751 },
    currency: 'AUD',
    symbol: 'A$',
    rate: 1.54,
    freeShippingThreshold: 110,
    shippingFee: 11.95,
    expressEta: 'Dec 23 – Dec 24',
    cutoffHours: 7,
    courier: 'Australia Post Express',
    taxNote: 'GST included in all prices',
    payments: ['Card', 'Apple Pay', 'Afterpay'],
    bannerCopy: 'Warm-weather Christmas collection — free Express Post over A$110',
    regionalHeadline: 'Sunny Coastal Christmas Edit — Australia',
    regionalTagline: 'Picnic totes, spritz kits & summer festive gifts dispatched from Sydney.'
  }
};

const EU_COUNTRY_CODES = new Set([
  'AT','BE','BG','HR','CY','CZ','DK','EE','FI','FR','DE','GR','HU','IE',
  'IT','LV','LT','LU','MT','NL','PL','PT','RO','SK','SI','ES','SE','CH','NO'
]);

const GULF_COUNTRY_CODES = new Set(['AE','SA','QA','KW','BH','OM']);

function haversineKm(lat1, lon1, lat2, lon2) {
  const toRad = d => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function mapCountryToRegion(countryCode, lat, lng) {
  const cc = (countryCode || '').toUpperCase();
  if (cc === 'ET') return REGIONS.ET;
  if (cc === 'US') return REGIONS.US;
  if (cc === 'GB' || cc === 'UK') return REGIONS.GB;
  if (cc === 'CA') return REGIONS.CA;
  if (cc === 'AU' || cc === 'NZ') return REGIONS.AU;
  if (GULF_COUNTRY_CODES.has(cc)) return REGIONS.AE;
  if (EU_COUNTRY_CODES.has(cc)) return REGIONS.EU;
  if (typeof lat === 'number' && typeof lng === 'number') {
    let best = REGIONS.US;
    let minDist = Infinity;
    for (const r of Object.values(REGIONS)) {
      const d = haversineKm(lat, lng, r.center.lat, r.center.lng);
      if (d < minDist) { minDist = d; best = r; }
    }
    return best;
  }
  return REGIONS.US;
}

function sanitizeExactLocation(loc) {
  if (!loc || typeof loc !== 'object') return null;
  const lat = loc.lat != null && !Number.isNaN(Number(loc.lat)) ? Number(Number(loc.lat).toFixed(6)) : null;
  const lng = loc.lng != null && !Number.isNaN(Number(loc.lng)) ? Number(Number(loc.lng).toFixed(6)) : null;
  const accuracyMeters = loc.accuracyMeters != null && !Number.isNaN(Number(loc.accuracyMeters)) ? Math.round(Number(loc.accuracyMeters)) : null;
  const street = String(loc.street || '').trim();
  const city = String(loc.city || '').trim();
  const state = String(loc.state || '').trim();
  const postalCode = String(loc.postalCode || '').trim();
  const country = String(loc.country || '').trim();
  const countryCode = String(loc.countryCode || '').trim().toUpperCase();
  const formattedAddress = String(loc.formattedAddress || [street, city, state, postalCode, country].filter(Boolean).join(', ')).trim();
  return {
    lat,
    lng,
    accuracyMeters,
    pinAdjusted: Boolean(loc.pinAdjusted),
    street,
    city,
    state,
    postalCode,
    country,
    countryCode,
    formattedAddress,
    source: loc.source === 'gps_pin' ? 'gps_pin' : (loc.source === 'gps' ? 'gps' : 'manual'),
    updatedAt: new Date().toISOString()
  };
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------
const PRODUCTS = [
  {
    id: 'fireside-cashmere-box',
    name: 'Fireside Cashmere Gift Box',
    subtitle: 'Merino throw, cedarwood candle & spiced hot cocoa tin',
    category: 'Hampers',
    basePriceUsd: 88,
    compareAtUsd: 112,
    rating: 4.9,
    reviews: 342,
    image: '/images/gift-fireside.jpg',
    badge: 'Bestseller',
    regions: ['US', 'GB', 'EU', 'CA', 'AE', 'AU', 'ET'],
    regionalPriority: ['US', 'GB', 'CA', 'ET'],
    variants: ['Evergreen Pine', 'Cream Oat', 'Cranberry Velvet'],
    stock: 18
  },
  {
    id: 'winter-spice-candle-trio',
    name: 'Nordic Pine Candle Trio',
    subtitle: 'Hand-poured beeswax candles in embossed brass tins',
    category: 'Home',
    basePriceUsd: 52,
    compareAtUsd: 64,
    rating: 4.8,
    reviews: 219,
    image: '/images/gift-candles.jpg',
    badge: 'Top Rated',
    regions: ['US', 'GB', 'EU', 'CA', 'AE', 'AU', 'ET'],
    regionalPriority: ['GB', 'EU', 'US'],
    variants: ['Pine / Fig / Clove', 'Vanilla / Cedar / Amber', 'Orange / Cinnamon / Fir'],
    stock: 34
  },
  {
    id: 'artisan-chocolate-truffles',
    name: 'Royal Velvet Truffle Chest',
    subtitle: '24 handcrafted dark, praline & champagne truffles',
    category: 'Gourmet',
    basePriceUsd: 46,
    compareAtUsd: null,
    rating: 4.9,
    reviews: 486,
    image: '/images/gift-chocolate.jpg',
    badge: 'Gift Favorite',
    regions: ['US', 'GB', 'EU', 'CA', 'AE', 'AU', 'ET'],
    regionalPriority: ['EU', 'GB', 'AE', 'ET'],
    variants: ['Classic Assortment', 'Dairy-Free Dark', 'Alcohol-Free Selection'],
    stock: 27
  },
  {
    id: 'espresso-holiday-kit',
    name: 'Midnight Roasters Coffee Set',
    subtitle: 'Single-origin winter roast, ceramic mug & brass scoop',
    category: 'Gourmet',
    basePriceUsd: 64,
    compareAtUsd: 78,
    rating: 4.8,
    reviews: 174,
    image: '/images/gift-coffee.jpg',
    badge: 'Limited Batch',
    regions: ['US', 'GB', 'EU', 'CA', 'AE', 'AU', 'ET'],
    regionalPriority: ['ET', 'US', 'CA', 'AU'],
    variants: ['Whole Bean', 'Espresso Grind', 'Pour-Over Grind'],
    stock: 15
  },
  {
    id: 'silk-sleep-spa-set',
    name: 'Winter Solstice Spa Ritual',
    subtitle: 'Mulberry silk mask, eucalyptus bath salts & balm',
    category: 'Wellness',
    basePriceUsd: 74,
    compareAtUsd: 92,
    rating: 4.9,
    reviews: 263,
    image: '/images/gift-spa.jpg',
    badge: 'Selling Fast',
    regions: ['US', 'GB', 'EU', 'CA', 'AE', 'AU', 'ET'],
    regionalPriority: ['GB', 'AE', 'AU'],
    variants: ['Eucalyptus & Mint', 'Lavender & Bergamot', 'Rose & Sandalwood'],
    stock: 11
  },
  {
    id: 'digital-golden-pass',
    name: 'NoelDrop Choice Card',
    subtitle: 'Instant digital claim — they pick any gift in their region',
    category: 'Digital',
    basePriceUsd: 75,
    compareAtUsd: null,
    rating: 5.0,
    reviews: 612,
    image: '/images/gift-card.jpg',
    badge: 'Instant Link',
    regions: ['US', 'GB', 'EU', 'CA', 'AE', 'AU', 'ET'],
    regionalPriority: ['US', 'GB', 'EU', 'CA', 'AE', 'AU', 'ET'],
    variants: ['$50 / Local Eq.', '$75 / Local Eq.', '$120 / Local Eq.', '$200 / Local Eq.'],
    stock: 999
  },
  {
    id: 'berlin-gluhwein-crate',
    name: 'Alpine Glühwein & Stollen Crate',
    subtitle: 'Spiced berry mulled blend, marzipan stollen & glasses',
    category: 'Gourmet',
    basePriceUsd: 68,
    compareAtUsd: 82,
    rating: 4.9,
    reviews: 128,
    image: '/images/gift-gluhwein.jpg',
    badge: 'Regional Exclusive',
    regions: ['EU', 'GB', 'US', 'CA'],
    regionalPriority: ['EU', 'GB'],
    variants: ['Non-Alcoholic Mulled Berry', 'Classic Spiced Red'],
    stock: 9
  },
  {
    id: 'dubai-oud-date-hamper',
    name: 'Golden Oud & Stuffed Date Hamper',
    subtitle: 'Pistachio-filled Medjool dates, saffron honey & oud oil',
    category: 'Hampers',
    basePriceUsd: 98,
    compareAtUsd: 120,
    rating: 5.0,
    reviews: 94,
    image: '/images/gift-dates.jpg',
    badge: 'Regional Exclusive',
    regions: ['AE', 'GB', 'EU', 'US'],
    regionalPriority: ['AE'],
    variants: ['Gold Ribbon Box', 'Emerald Velvet Chest'],
    stock: 14
  },
  {
    id: 'summer-picnic-hamper',
    name: 'Southern Summer Picnic Tote',
    subtitle: 'Insulated canvas tote, linen napkins & sparkling citrus',
    category: 'Hampers',
    basePriceUsd: 82,
    compareAtUsd: 96,
    rating: 4.8,
    reviews: 87,
    image: '/images/gift-picnic.jpg',
    badge: 'Regional Exclusive',
    regions: ['AU', 'US', 'CA'],
    regionalPriority: ['AU'],
    variants: ['Sage Stripe', 'Coastal Sand'],
    stock: 12
  }
];

function formatPrice(baseUsd, region) {
  const raw = baseUsd * region.rate;
  let rounded;
  if (region.currency === 'ETB') {
    rounded = Math.round(raw / 50) * 50;
  } else if (region.currency === 'AED') {
    rounded = Math.round(raw / 5) * 5;
  } else {
    rounded = Math.round(raw) - 0.01;
    if (rounded < 0.99) rounded = 1;
  }
  const formatted = Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(2);
  return { amount: Number(formatted), display: `${region.symbol}${formatted}` };
}

function localizedProduct(product, region) {
  const price = formatPrice(product.basePriceUsd, region);
  const compareAt = product.compareAtUsd ? formatPrice(product.compareAtUsd, region) : null;
  const isRegionalHighlight = product.regionalPriority[0] === region.code;
  const isExclusiveForRegion = product.badge === 'Regional Exclusive' && product.regionalPriority.includes(region.code);
  return {
    ...product,
    price: price.amount,
    priceDisplay: price.display,
    usdEquivalent: product.basePriceUsd,
    compareAtPrice: compareAt ? compareAt.amount : null,
    compareAtDisplay: compareAt ? compareAt.display : null,
    currency: region.currency,
    isRegionalHighlight,
    isExclusiveForRegion,
    shipsFrom: region.city,
    eta: region.expressEta
  };
}

// ---------------------------------------------------------------------------
// HTTP Helpers
// ---------------------------------------------------------------------------
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
      if (body.length > 1e6) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function csvEscape(v) {
  const s = String(v == null ? '' : v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function generateToken() {
  return `noel-${crypto.randomBytes(4).toString('hex')}-${crypto.randomBytes(3).toString('hex')}`;
}

function generateOrderId() {
  return `ORD-2026-${crypto.randomInt(10000, 99999)}`;
}

function generateTracking(regionCode) {
  return `ND-${regionCode}-${crypto.randomInt(100000, 999999)}`;
}

function detectRegionFromHeader(req) {
  const acceptLang = (req.headers['accept-language'] || '').toLowerCase();
  if (acceptLang.includes('am') || acceptLang.includes('en-et')) return 'ET';
  if (acceptLang.includes('en-gb')) return 'GB';
  if (acceptLang.includes('en-ca') || acceptLang.includes('fr-ca')) return 'CA';
  if (acceptLang.includes('en-au')) return 'AU';
  if (acceptLang.includes('ar-ae') || acceptLang.includes('en-ae')) return 'AE';
  if (/(de|fr|es|it|nl|pt|sv|pl|da|fi)/.test(acceptLang)) return 'EU';
  return 'US';
}

// ---------------------------------------------------------------------------
// Server Router
// ---------------------------------------------------------------------------
async function requestHandler(req, res) {
  const parsed = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsed.pathname);

  // ---------- Public Runtime Config ----------
  if (pathname === '/api/config' && req.method === 'GET') {
    const users = readJson(FILES.users, []);
    const hasAdmin = users.some(u => u.role === 'admin');
    return sendJson(res, 200, {
      googleClientId: GOOGLE_CLIENT_ID,
      googleAuthEnabled: Boolean(GOOGLE_CLIENT_ID),
      hasAdmin
    });
  }

  // ---------- Regions & Exact Reverse Geolocation ----------
  if (pathname === '/api/regions' && req.method === 'GET') {
    return sendJson(res, 200, {
      detected: detectRegionFromHeader(req),
      regions: Object.values(REGIONS)
    });
  }

  if (pathname === '/api/geo/resolve' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const lat = Number(body.lat);
      const lng = Number(body.lng);
      const accuracyMeters = body.accuracy != null ? Math.round(Number(body.accuracy)) : null;
      if (Number.isNaN(lat) || Number.isNaN(lng)) {
        return sendJson(res, 400, { error: 'Valid latitude and longitude are required.' });
      }

      let addressInfo = {
        street: '',
        city: '',
        state: '',
        postalCode: '',
        country: '',
        countryCode: '',
        formattedAddress: `${lat.toFixed(6)}, ${lng.toFixed(6)}`
      };

      // Real reverse geocoding via OpenStreetMap Nominatim
      try {
        const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&addressdetails=1`;
        const nomRes = await httpsGetJson(nomUrl, {
          'User-Agent': 'NoelDropGiftShop/1.0 (https://noeldrop.local)'
        });
        if (nomRes.status === 200 && nomRes.data && nomRes.data.address) {
          const a = nomRes.data.address;
          const houseAndRoad = [a.house_number, a.road].filter(Boolean).join(' ');
          addressInfo = {
            street: houseAndRoad || a.suburb || a.neighbourhood || '',
            city: a.city || a.town || a.village || a.county || a.municipality || '',
            state: a.state || a.region || a.province || '',
            postalCode: a.postcode || '',
            country: a.country || '',
            countryCode: (a.country_code || '').toUpperCase(),
            formattedAddress: nomRes.data.display_name || `${lat.toFixed(6)}, ${lng.toFixed(6)}`
          };
        }
      } catch (geoErr) {
        console.warn('Nominatim reverse-geocode fallback:', geoErr.message);
      }

      const region = mapCountryToRegion(addressInfo.countryCode, lat, lng);
      const exactLocation = sanitizeExactLocation({
        lat,
        lng,
        accuracyMeters,
        ...addressInfo,
        source: 'gps'
      });

      return sendJson(res, 200, {
        region,
        exactLocation,
        locationLabel: exactLocation.formattedAddress
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // ---------- Cookie & Exact Location Consent Logging ----------
  if (pathname === '/api/consent' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const user = getSessionUser(req);
      const exactLocation = body.exactLocation ? sanitizeExactLocation(body.exactLocation) : null;
      const consent = {
        id: `cns-${crypto.randomBytes(4).toString('hex')}`,
        userId: user ? user.id : null,
        userEmail: user ? user.email : null,
        essential: true,
        personalization: Boolean(body.personalization),
        marketing: Boolean(body.marketing),
        locationConsent: Boolean(body.locationConsent),
        regionCode: (body.regionCode || '').toUpperCase() || null,
        locationLabel: (exactLocation && exactLocation.formattedAddress) || (body.locationLabel || '').trim() || null,
        exactLocation,
        locationSource: (exactLocation && exactLocation.source) || body.locationSource || 'manual',
        createdAt: new Date().toISOString()
      };
      const consents = readJson(FILES.consents, []);
      consents.unshift(consent);
      writeJson(FILES.consents, consents.slice(0, 1000));

      if (user) {
        const users = readJson(FILES.users, []);
        const idx = users.findIndex(u => u.id === user.id);
        if (idx !== -1) {
          users[idx].cookieConsent = {
            essential: true,
            personalization: consent.personalization,
            marketing: consent.marketing,
            updatedAt: consent.createdAt
          };
          if (consent.regionCode && REGIONS[consent.regionCode]) {
            users[idx].regionCode = consent.regionCode;
          }
          if (exactLocation) {
            users[idx].exactLocation = exactLocation;
            users[idx].locationLabel = exactLocation.formattedAddress;
            users[idx].locationSource = exactLocation.source;
            users[idx].locationConsent = true;
          } else if (consent.locationLabel) {
            users[idx].locationLabel = consent.locationLabel;
            users[idx].locationSource = consent.locationSource;
            users[idx].locationConsent = consent.locationConsent;
          }
          users[idx].marketingOptIn = consent.marketing;
          writeJson(FILES.users, users);
        }
      }
      return sendJson(res, 200, { ok: true, consent });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // ---------- Authentication ----------
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const user = getSessionUser(req);
    return sendJson(res, 200, { user: sanitizeUser(user) });
  }

  // First-time real Admin Setup (only works when ZERO admin users exist)
  if (pathname === '/api/auth/setup-admin' && req.method === 'POST') {
    try {
      const users = readJson(FILES.users, []);
      if (users.some(u => u.role === 'admin')) {
        return sendJson(res, 403, { error: 'An administrator account already exists.' });
      }
      const body = await readBody(req);
      const name = (body.name || '').trim();
      const email = (body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!name || !email.includes('@')) return sendJson(res, 400, { error: 'Provide your full name and a valid email.' });
      if (password.length < 8) return sendJson(res, 400, { error: 'Admin password must be at least 8 characters.' });

      const pw = hashPassword(password);
      const now = new Date().toISOString();
      const adminUser = {
        id: `usr-${crypto.randomBytes(5).toString('hex')}`,
        name,
        email,
        role: 'admin',
        authProvider: 'password',
        passwordSalt: pw.salt,
        passwordHash: pw.hash,
        regionCode: (body.regionCode || 'US').toUpperCase(),
        exactLocation: body.exactLocation ? sanitizeExactLocation(body.exactLocation) : null,
        locationLabel: (body.locationLabel || '').trim(),
        locationSource: body.locationSource || 'manual',
        locationConsent: Boolean(body.exactLocation),
        marketingOptIn: false,
        cookieConsent: { essential: true, personalization: true, marketing: false, updatedAt: now },
        termsAcceptedAt: now,
        createdAt: now
      };
      users.unshift(adminUser);
      writeJson(FILES.users, users);

      const sid = createSession(adminUser.id);
      setSessionCookie(res, sid);
      return sendJson(res, 201, { user: sanitizeUser(adminUser) });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // Real Google ID Token Sign-In Verification
  if (pathname === '/api/auth/google' && req.method === 'POST') {
    if (!GOOGLE_CLIENT_ID) {
      return sendJson(res, 501, { error: 'Google Sign-In is not configured on this server yet. Set GOOGLE_CLIENT_ID in .env.' });
    }
    try {
      const body = await readBody(req);
      const credential = String(body.credential || '').trim();
      if (!credential) return sendJson(res, 400, { error: 'Missing Google ID token.' });

      const tokenRes = await httpsGetJson(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
      if (tokenRes.status !== 200 || !tokenRes.data || tokenRes.data.error) {
        return sendJson(res, 401, { error: 'Invalid Google sign-in token.' });
      }
      const payload = tokenRes.data;
      if (payload.aud !== GOOGLE_CLIENT_ID) {
        return sendJson(res, 401, { error: 'Google token audience mismatch.' });
      }
      if (String(payload.email_verified) !== 'true') {
        return sendJson(res, 401, { error: 'Your Google email must be verified.' });
      }

      const email = String(payload.email).toLowerCase();
      const name = String(payload.name || email.split('@')[0]);
      const picture = String(payload.picture || '');
      const users = readJson(FILES.users, []);
      let user = users.find(u => u.email === email);
      const now = new Date().toISOString();
      const exactLocation = body.exactLocation ? sanitizeExactLocation(body.exactLocation) : null;

      if (!user) {
        user = {
          id: `usr-${crypto.randomBytes(5).toString('hex')}`,
          name,
          email,
          picture,
          role: 'customer',
          authProvider: 'google',
          googleSub: String(payload.sub || ''),
          regionCode: (body.regionCode || 'US').toUpperCase(),
          exactLocation,
          locationLabel: (exactLocation && exactLocation.formattedAddress) || (body.locationLabel || '').trim(),
          locationSource: (exactLocation && exactLocation.source) || 'manual',
          locationConsent: Boolean(exactLocation),
          marketingOptIn: Boolean(body.marketingOptIn),
          cookieConsent: body.cookieConsent || { essential: true, personalization: true, marketing: Boolean(body.marketingOptIn), updatedAt: now },
          termsAcceptedAt: now,
          createdAt: now
        };
        users.unshift(user);
      } else {
        user.authProvider = user.authProvider || 'google';
        if (picture) user.picture = picture;
        if (exactLocation && !user.exactLocation) {
          user.exactLocation = exactLocation;
          user.locationLabel = exactLocation.formattedAddress;
          user.locationSource = exactLocation.source;
          user.locationConsent = true;
        }
      }
      writeJson(FILES.users, users);

      const sid = createSession(user.id);
      setSessionCookie(res, sid);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    } catch (err) {
      return sendJson(res, 500, { error: `Google verification failed: ${err.message}` });
    }
  }

  if (pathname === '/api/auth/register' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const name = (body.name || '').trim();
      const email = (body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const acceptedTerms = Boolean(body.acceptedTerms);
      const regionCode = (body.regionCode || 'US').toUpperCase();
      const region = REGIONS[regionCode] || REGIONS.US;
      const exactLocation = body.exactLocation ? sanitizeExactLocation(body.exactLocation) : null;

      if (!name || !email || !email.includes('@')) {
        return sendJson(res, 400, { error: 'Please provide your full name and a valid email address.' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });
      }
      if (!acceptedTerms) {
        return sendJson(res, 400, { error: 'Please accept the Terms & Conditions and Privacy Policy.' });
      }

      const users = readJson(FILES.users, []);
      if (users.some(u => u.email === email)) {
        return sendJson(res, 409, { error: 'An account with this email already exists. Please sign in.' });
      }

      const pw = hashPassword(password);
      const now = new Date().toISOString();
      const newUser = {
        id: `usr-${crypto.randomBytes(5).toString('hex')}`,
        name,
        email,
        role: 'customer',
        authProvider: 'password',
        passwordSalt: pw.salt,
        passwordHash: pw.hash,
        regionCode: region.code,
        exactLocation,
        locationLabel: (exactLocation && exactLocation.formattedAddress) || (body.locationLabel || region.name).trim(),
        locationSource: (exactLocation && exactLocation.source) || body.locationSource || 'manual',
        locationConsent: Boolean(body.locationConsent || exactLocation),
        marketingOptIn: Boolean(body.marketingOptIn),
        cookieConsent: body.cookieConsent || { essential: true, personalization: true, marketing: Boolean(body.marketingOptIn), updatedAt: now },
        termsAcceptedAt: now,
        createdAt: now
      };
      users.unshift(newUser);
      writeJson(FILES.users, users);

      const sid = createSession(newUser.id);
      setSessionCookie(res, sid);
      return sendJson(res, 201, { user: sanitizeUser(newUser) });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const email = (body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const users = readJson(FILES.users, []);
      const user = users.find(u => u.email === email);
      if (!user || !user.passwordHash || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }
      const sid = createSession(user.id);
      setSessionCookie(res, sid);
      return sendJson(res, 200, { user: sanitizeUser(user) });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    destroySession(req);
    clearSessionCookie(res);
    return sendJson(res, 200, { ok: true });
  }

  // ---------- Regional Catalog ----------
  if (pathname === '/api/catalog' && req.method === 'GET') {
    const reqCode = (parsed.query.region || detectRegionFromHeader(req)).toUpperCase();
    const region = REGIONS[reqCode] || REGIONS.US;
    const category = parsed.query.category || 'All';
    const q = (parsed.query.q || '').trim().toLowerCase();

    let items = PRODUCTS.filter(p => p.regions.includes(region.code));
    if (category && category !== 'All') {
      items = items.filter(p => p.category === category);
    }
    if (q) {
      items = items.filter(p =>
        p.name.toLowerCase().includes(q) ||
        p.subtitle.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    }

    items.sort((a, b) => {
      const aExcl = a.badge === 'Regional Exclusive' && a.regionalPriority.includes(region.code) ? 2 : (a.regionalPriority[0] === region.code ? 1 : 0);
      const bExcl = b.badge === 'Regional Exclusive' && b.regionalPriority.includes(region.code) ? 2 : (b.regionalPriority[0] === region.code ? 1 : 0);
      return bExcl - aExcl || b.reviews - a.reviews;
    });

    const categories = ['All', ...Array.from(new Set(PRODUCTS.filter(p => p.regions.includes(region.code)).map(p => p.category)))];

    return sendJson(res, 200, {
      region,
      categories,
      products: items.map(p => localizedProduct(p, region))
    });
  }

  // ---------- Gifts & Transactions ----------
  if (pathname === '/api/gifts' && req.method === 'GET') {
    const user = getSessionUser(req);
    const gifts = readJson(FILES.gifts, []);
    if (user && user.role === 'admin') {
      return sendJson(res, 200, { gifts });
    }
    if (user) {
      const mine = gifts.filter(g => g.buyerUserId === user.id || g.buyerEmail === user.email);
      return sendJson(res, 200, { gifts: mine });
    }
    return sendJson(res, 200, { gifts: [] });
  }

  if (pathname === '/api/gifts' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const user = getSessionUser(req);
      const senderName = (body.senderName || (user && user.name) || '').trim();
      const buyerEmail = (body.buyerEmail || (user && user.email) || '').trim().toLowerCase();
      const recipientName = (body.recipientName || '').trim();
      const message = (body.message || '').trim();
      const regionCode = (body.regionCode || (user && user.regionCode) || 'US').toUpperCase();
      const region = REGIONS[regionCode] || REGIONS.US;
      const paymentMethod = (body.paymentMethod || region.payments[0] || 'Card').trim();
      const exactLocation = body.exactLocation ? sanitizeExactLocation(body.exactLocation) : (user && user.exactLocation ? user.exactLocation : null);
      const locationLabel = (exactLocation && exactLocation.formattedAddress) || (body.locationLabel || (user && user.locationLabel) || region.name).trim();
      const rawItems = Array.isArray(body.items) ? body.items : [];

      if (!senderName || !recipientName) {
        return sendJson(res, 400, { error: 'Please provide both your name and your recipient\'s name.' });
      }
      if (!user && (!buyerEmail || !buyerEmail.includes('@'))) {
        return sendJson(res, 400, { error: 'Please sign in or enter a valid email address for your order receipt.' });
      }
      if (rawItems.length === 0) {
        return sendJson(res, 400, { error: 'Please select at least one gift item.' });
      }

      const items = rawItems.map(item => {
        const product = PRODUCTS.find(p => p.id === item.id);
        if (!product) return null;
        const localized = localizedProduct(product, region);
        return {
          id: localized.id,
          name: localized.name,
          subtitle: localized.subtitle,
          image: localized.image,
          price: localized.price,
          priceUsd: localized.usdEquivalent,
          priceDisplay: localized.priceDisplay,
          qty: Math.max(1, Math.min(10, Number(item.qty) || 1)),
          variants: localized.variants,
          selectedVariant: item.selectedVariant || localized.variants[0]
        };
      }).filter(Boolean);

      if (items.length === 0) {
        return sendJson(res, 400, { error: 'Invalid gift items selected.' });
      }

      const total = Number(items.reduce((sum, i) => sum + i.price * i.qty, 0).toFixed(2));
      const totalUsd = Number(items.reduce((sum, i) => sum + i.priceUsd * i.qty, 0).toFixed(2));
      const totalDisplay = `${region.symbol}${region.currency === 'AED' || region.currency === 'ETB' ? Math.round(total) : total.toFixed(2)}`;
      const token = generateToken();
      const orderId = generateOrderId();
      const now = new Date().toISOString();
      const host = req.headers.host || `localhost:${PORT}`;
      const protocol = req.headers['x-forwarded-proto'] || 'http';

      const gift = {
        token,
        orderId,
        createdAt: now,
        buyerUserId: user ? user.id : null,
        buyerEmail: buyerEmail || (user ? user.email : ''),
        senderName,
        recipientName,
        recipientEmail: (body.recipientEmail || '').trim(),
        message: message || `Wishing you a joyful Christmas, ${recipientName}!`,
        wrapStyle: ['crimson', 'emerald', 'kraft', 'gold'].includes(body.wrapStyle) ? body.wrapStyle : 'crimson',
        allowSwap: Boolean(body.allowSwap),
        regionCode: region.code,
        currency: region.currency,
        symbol: region.symbol,
        items,
        total,
        totalUsd,
        totalDisplay,
        status: 'sent',
        viewedAt: null,
        claimedAt: null,
        claimDetails: null,
        trackingCode: null
      };

      const gifts = readJson(FILES.gifts, []);
      gifts.unshift(gift);
      writeJson(FILES.gifts, gifts);

      const txns = readJson(FILES.transactions, []);
      const transaction = {
        id: orderId,
        giftToken: token,
        buyerUserId: user ? user.id : null,
        buyerName: senderName,
        buyerEmail: gift.buyerEmail,
        recipientName,
        items: items.map(i => ({ id: i.id, name: i.name, qty: i.qty, priceDisplay: i.priceDisplay })),
        amount: total,
        amountUsd: totalUsd,
        currency: region.currency,
        amountDisplay: totalDisplay,
        regionCode: region.code,
        locationLabel,
        exactLocation,
        paymentMethod,
        paymentStatus: 'Pending Confirmation',
        createdAt: now
      };
      txns.unshift(transaction);
      writeJson(FILES.transactions, txns);

      return sendJson(res, 201, {
        gift,
        transaction,
        claimPath: `/claim/${token}`,
        claimUrl: `${protocol}://${host}/claim/${token}`
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  const giftMatch = pathname.match(/^\/api\/gifts\/([a-zA-Z0-9-]+)$/);
  if (giftMatch && req.method === 'GET') {
    const token = giftMatch[1];
    const gifts = readJson(FILES.gifts, []);
    const gift = gifts.find(g => g.token === token);
    if (!gift) return sendJson(res, 404, { error: 'Gift link not found or expired.' });

    if (gift.status === 'sent' && parsed.query.preview !== 'true') {
      gift.status = 'viewed';
      gift.viewedAt = new Date().toISOString();
      writeJson(FILES.gifts, gifts);
    }
    const region = REGIONS[gift.regionCode] || REGIONS.US;
    return sendJson(res, 200, { gift, region });
  }

  const claimMatch = pathname.match(/^\/api\/gifts\/([a-zA-Z0-9-]+)\/claim$/);
  if (claimMatch && req.method === 'POST') {
    try {
      const token = claimMatch[1];
      const body = await readBody(req);
      const gifts = readJson(FILES.gifts, []);
      const gift = gifts.find(g => g.token === token);
      if (!gift) return sendJson(res, 404, { error: 'Gift link not found.' });
      if (gift.status === 'claimed') {
        return sendJson(res, 409, { error: 'This gift has already been claimed.', gift });
      }

      const recipientRegion = REGIONS[(body.countryCode || gift.regionCode || 'US').toUpperCase()] || REGIONS[gift.regionCode] || REGIONS.US;
      const isDigitalOnly = gift.items.every(i => i.id === 'digital-golden-pass');

      const fullName = (body.fullName || gift.recipientName).trim();
      const email = (body.email || '').trim();
      const address = (body.address || '').trim();
      const city = (body.city || '').trim();
      const postal = (body.postal || '').trim();
      const exactLocation = body.exactLocation ? sanitizeExactLocation(body.exactLocation) : null;

      if (!fullName) return sendJson(res, 400, { error: 'Please enter your name.' });
      if (!isDigitalOnly && (!exactLocation || exactLocation.lat == null || exactLocation.lng == null)) {
        return sendJson(res, 400, { error: 'Exact location access is mandatory for delivery. Please share your GPS location and confirm your exact pin on the map.' });
      }
      if (!isDigitalOnly && (!address || !city)) {
        return sendJson(res, 400, { error: 'Please enter your delivery street address and city.' });
      }
      if (isDigitalOnly && !email) {
        return sendJson(res, 400, { error: 'Please enter your email address to receive your digital card.' });
      }

      if (body.selectedVariants && typeof body.selectedVariants === 'object') {
        gift.items = gift.items.map(item => ({
          ...item,
          selectedVariant: body.selectedVariants[item.id] || item.selectedVariant
        }));
      }

      gift.status = 'claimed';
      gift.claimedAt = new Date().toISOString();
      gift.trackingCode = generateTracking(recipientRegion.code);
      gift.claimDetails = {
        fullName,
        email,
        address: isDigitalOnly ? 'Instant Digital Delivery' : address,
        city: isDigitalOnly ? '' : city,
        postal: isDigitalOnly ? '' : postal,
        countryCode: recipientRegion.code,
        countryName: recipientRegion.name,
        exactLocation,
        eta: isDigitalOnly ? 'Delivered Instantly' : recipientRegion.expressEta,
        courier: isDigitalOnly ? 'NoelDrop Digital Vault' : recipientRegion.courier,
        thankYouNote: (body.thankYouNote || '').trim()
      };

      writeJson(FILES.gifts, gifts);
      return sendJson(res, 200, { gift, region: recipientRegion });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // ---------- Protected Admin APIs ----------
  if (pathname === '/api/admin/overview' && req.method === 'GET') {
    const user = getSessionUser(req);
    if (!user) return sendJson(res, 401, { error: 'Admin sign-in required.' });
    if (user.role !== 'admin') return sendJson(res, 403, { error: 'Admin privileges required.' });

    const users = readJson(FILES.users, []).map(sanitizeUser);
    const transactions = readJson(FILES.transactions, []);
    const gifts = readJson(FILES.gifts, []);
    const consents = readJson(FILES.consents, []);

    const giftsByToken = {};
    gifts.forEach(g => { giftsByToken[g.token] = g; });

    const enrichedTransactions = transactions.map(t => ({
      ...t,
      giftStatus: giftsByToken[t.giftToken]?.status || 'sent',
      trackingCode: giftsByToken[t.giftToken]?.trackingCode || null,
      claimAddress: giftsByToken[t.giftToken]?.claimDetails?.address || null
    }));

    const orderCounts = {};
    transactions.forEach(t => {
      const k = t.buyerEmail || t.buyerUserId;
      if (k) orderCounts[k] = (orderCounts[k] || 0) + 1;
    });

    const enrichedUsers = users.map(u => ({
      ...u,
      ordersCount: orderCounts[u.email] || 0
    }));

    const regionMap = {};
    Object.values(REGIONS).forEach(r => {
      regionMap[r.code] = {
        code: r.code, name: r.name, flag: r.flag, currency: r.currency,
        users: 0, marketingOptIns: 0, orders: 0, revenueUsd: 0
      };
    });

    users.forEach(u => {
      const b = regionMap[u.regionCode] || regionMap.US;
      b.users += 1;
      if (u.marketingOptIn) b.marketingOptIns += 1;
    });
    transactions.forEach(t => {
      const b = regionMap[t.regionCode] || regionMap.US;
      b.orders += 1;
      b.revenueUsd += Number(t.amountUsd || 0);
    });

    const totalRevenueUsd = Number(transactions.reduce((s, t) => s + Number(t.amountUsd || 0), 0).toFixed(2));
    const claimedCount = gifts.filter(g => g.status === 'claimed').length;
    const claimRate = gifts.length ? Math.round((claimedCount / gifts.length) * 100) : 0;

    return sendJson(res, 200, {
      kpis: {
        totalRevenueUsd,
        totalOrders: transactions.length,
        totalUsers: users.length,
        marketingOptIns: users.filter(u => u.marketingOptIn).length,
        claimedCount,
        totalGifts: gifts.length,
        claimRate,
        consentLogs: consents.length
      },
      regionBreakdown: Object.values(regionMap).sort((a, b) => b.revenueUsd - a.revenueUsd || b.users - a.users),
      transactions: enrichedTransactions,
      users: enrichedUsers,
      gifts
    });
  }

  const exportMatch = pathname.match(/^\/api\/admin\/export\/(users|transactions)$/);
  if (exportMatch && req.method === 'GET') {
    const user = getSessionUser(req);
    if (!user || user.role !== 'admin') {
      return sendJson(res, user ? 403 : 401, { error: 'Admin access required.' });
    }
    const kind = exportMatch[1];
    let csv = '';
    if (kind === 'users') {
      const users = readJson(FILES.users, []);
      csv = 'ID,Name,Email,AuthProvider,Role,Region,ExactAddress,Latitude,Longitude,LocationSource,MarketingOptIn,CreatedAt\n';
      csv += users.map(u => [
        u.id, u.name, u.email, u.authProvider || 'password', u.role, u.regionCode,
        (u.exactLocation && u.exactLocation.formattedAddress) || u.locationLabel || '',
        u.exactLocation && u.exactLocation.lat != null ? u.exactLocation.lat : '',
        u.exactLocation && u.exactLocation.lng != null ? u.exactLocation.lng : '',
        u.locationSource, u.marketingOptIn ? 'Yes' : 'No', u.createdAt
      ].map(csvEscape).join(',')).join('\n');
    } else {
      const txns = readJson(FILES.transactions, []);
      csv = 'OrderID,Date,BuyerName,BuyerEmail,Recipient,Items,Amount,Currency,USD_Eq,Region,ExactAddress,Latitude,Longitude,PaymentMethod,Status\n';
      csv += txns.map(t => [
        t.id, t.createdAt, t.buyerName, t.buyerEmail, t.recipientName,
        t.items.map(i => `${i.name} x${i.qty}`).join('; '),
        t.amount, t.currency, t.amountUsd, t.regionCode,
        (t.exactLocation && t.exactLocation.formattedAddress) || t.locationLabel || '',
        t.exactLocation && t.exactLocation.lat != null ? t.exactLocation.lat : '',
        t.exactLocation && t.exactLocation.lng != null ? t.exactLocation.lng : '',
        t.paymentMethod, t.paymentStatus
      ].map(csvEscape).join(',')).join('\n');
    }
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="noeldrop-${kind}.csv"`
    });
    return res.end(csv);
  }

  // ---------- SPA routes ----------
  if (
    pathname.startsWith('/claim/') ||
    pathname === '/terms' ||
    pathname === '/privacy' ||
    pathname === '/cookies' ||
    pathname === '/admin'
  ) {
    const indexPath = path.join(PUBLIC_DIR, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.createReadStream(indexPath).pipe(res);
    }
  }

  // ---------- Static files ----------
  const filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      const indexPath = path.join(PUBLIC_DIR, 'index.html');
      if (fs.existsSync(indexPath) && !path.extname(pathname)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return fs.createReadStream(indexPath).pipe(res);
      }
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(requestHandler);

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`NoelDrop server running at http://localhost:${PORT}`);
    if (!GOOGLE_CLIENT_ID) {
      console.log('Google Sign-In: not yet configured (set GOOGLE_CLIENT_ID in .env)');
    }
  });
}

module.exports = requestHandler;
