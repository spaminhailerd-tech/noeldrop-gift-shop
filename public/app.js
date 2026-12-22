(() => {
  'use strict';

  const state = {
    config: { googleClientId: '', googleAuthEnabled: false, hasAdmin: false },
    user: null,
    regions: [],
    currentRegion: null,
    regionCode: localStorage.getItem('noeldrop_region') || '',
    exactLocation: JSON.parse(localStorage.getItem('noeldrop_exact_location') || 'null'),
    locationConfirmed: localStorage.getItem('noeldrop_location_confirmed') === 'true',
    cookieConsent: JSON.parse(localStorage.getItem('noeldrop_cookie_consent') || 'null'),
    categories: ['All'],
    activeCategory: 'All',
    searchQuery: '',
    products: [],
    allProductsById: {},
    bag: JSON.parse(localStorage.getItem('noeldrop_bag') || '[]'),
    sentGifts: [],
    builderItems: [],
    activeClaimGift: null,
    adminData: null
  };

  const $ = id => document.getElementById(id);
  const esc = str => String(str == null ? '' : str).replace(/[&<>"']/g, s => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[s]));

  function showToast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add('hidden'), 3200);
  }

  function formatMoney(amount, region) {
    const r = region || state.currentRegion;
    if (!r) return `$${Number(amount).toFixed(2)}`;
    const num = Number(amount) || 0;
    const isWhole = r.currency === 'AED' || r.currency === 'ETB';
    return `${r.symbol}${isWhole ? Math.round(num).toLocaleString() : num.toFixed(2)}`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }); }
    catch { return iso; }
  }

  function getDisplayLocation() {
    if (state.exactLocation && state.exactLocation.formattedAddress) {
      return state.exactLocation.city || state.exactLocation.formattedAddress.split(',')[0];
    }
    return state.currentRegion ? state.currentRegion.name : 'Set Location';
  }

  function saveBag() {
    localStorage.setItem('noeldrop_bag', JSON.stringify(state.bag));
    updateBagBadge();
  }

  function updateBagBadge() {
    $('bag-count').textContent = state.bag.reduce((s, i) => s + i.qty, 0);
  }

  function openModal(id) {
    $(id).classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }
  function closeModal(id) {
    $(id).classList.add('hidden');
    document.body.style.overflow = '';
  }

  // ---------------------------------------------------------------------------
  // Countdown & Subtle Snow
  // ---------------------------------------------------------------------------
  function initCountdown() {
    const now = new Date();
    let christmas = new Date(now.getFullYear(), 11, 25);
    if (now > christmas) christmas = new Date(now.getFullYear() + 1, 11, 25);
    const diffDays = Math.max(0, Math.ceil((christmas - now) / (1000 * 60 * 60 * 24)));
    $('countdown-days').textContent = diffDays === 0 ? 'Today!' : String(diffDays);
  }

  function initSnow() {
    const canvas = $('snow-canvas');
    if (!canvas || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = canvas.getContext('2d');
    let w = canvas.width = window.innerWidth;
    let h = canvas.height = window.innerHeight;
    const flakes = Array.from({ length: 36 }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      r: Math.random() * 2 + 0.8, s: Math.random() * 0.55 + 0.25, d: Math.random() * 0.4 - 0.2
    }));
    window.addEventListener('resize', () => { w = canvas.width = window.innerWidth; h = canvas.height = window.innerHeight; });
    function frame() {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.beginPath();
      for (const f of flakes) {
        ctx.moveTo(f.x, f.y);
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        f.y += f.s; f.x += f.d + Math.sin(f.y * 0.01) * 0.2;
        if (f.y > h) { f.y = -5; f.x = Math.random() * w; }
        if (f.x > w) f.x = 0; if (f.x < 0) f.x = w;
      }
      ctx.fill();
      requestAnimationFrame(frame);
    }
    frame();
  }

  // ---------------------------------------------------------------------------
  // Runtime Config & Google Sign-In
  // ---------------------------------------------------------------------------
  async function fetchConfig() {
    const res = await fetch('/api/config');
    state.config = await res.json();
    initGoogleSignIn();
  }

  function initGoogleSignIn() {
    const container = $('google-btn-container');
    const note = $('google-not-configured');
    if (!state.config.googleAuthEnabled || !state.config.googleClientId) {
      container.innerHTML = '';
      note.classList.remove('hidden');
      return;
    }
    note.classList.add('hidden');
    const renderBtn = () => {
      if (!window.google || !window.google.accounts || !window.google.accounts.id) {
        setTimeout(renderBtn, 300);
        return;
      }
      window.google.accounts.id.initialize({
        client_id: state.config.googleClientId,
        callback: handleGoogleCredential
      });
      container.innerHTML = '';
      window.google.accounts.id.renderButton(container, {
        theme: 'outline', size: 'large', width: 320, shape: 'pill', text: 'continue_with'
      });
    };
    renderBtn();
  }

  async function handleGoogleCredential(response) {
    try {
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          credential: response.credential,
          regionCode: state.regionCode || 'US',
          exactLocation: state.exactLocation,
          locationLabel: state.exactLocation?.formattedAddress || '',
          marketingOptIn: Boolean(state.cookieConsent?.marketing),
          cookieConsent: state.cookieConsent
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Google Sign-In failed.');
      state.user = data.user;
      applyAuthUI();
      closeModal('auth-modal');
      await fetchSentGifts();
      showToast(`Signed in with Google as ${data.user.name}`);
      if (window.location.pathname === '/admin') await loadAdminView();
    } catch (err) {
      showToast(err.message);
    }
  }

  // ---------------------------------------------------------------------------
  // Legal Pages
  // ---------------------------------------------------------------------------
  const LEGAL_DOCS = {
    terms: {
      title: 'Terms & Conditions',
      updated: 'Effective Date: December 22, 2026',
      html: `
        <h2>1. Agreement to Terms</h2>
        <p>By accessing NoelDrop, creating an account, or placing an order, you agree to these Terms &amp; Conditions. These terms cover purchases, private claim links, regional fulfillment, user accounts, and site use.</p>
        <h2>2. Regional Fulfillment &amp; Pricing</h2>
        <p>Product availability, local currency pricing, taxes/duties, and delivery windows are determined by the exact location or fulfillment region you confirm.</p>
        <h2>3. Single-Use Claim Links</h2>
        <ul>
          <li>Each gift order creates a unique claim link (<code>/claim/&lt;token&gt;</code>) for the intended recipient.</li>
          <li>Recipients select their preferred option (where enabled) and confirm their exact delivery address.</li>
          <li>Once claimed and queued for dispatch, the link cannot be reused.</li>
        </ul>
        <h2>4. Accounts &amp; Google Sign-In</h2>
        <p>You may register with email/password or Google Sign-In. Passwords are stored using salted cryptographic hashing. Keep your credentials secure.</p>
        <h2>5. Orders, Refunds &amp; Support</h2>
        <p>Damaged or defective deliveries qualify for replacement or refund within 14 days of receipt. Contact <strong>support@noeldrop.com</strong> for assistance.</p>
      `
    },
    privacy: {
      title: 'Privacy & Location Policy',
      updated: 'Effective Date: December 22, 2026',
      html: `
        <h2>1. Exact Location Data</h2>
        <p>When you agree to share your exact location (via browser GPS or manual address entry), NoelDrop stores your coordinates (when granted), reverse-geocoded street address, city, postal code, and country to show local holiday goods, calculate accurate delivery, and assist order fulfillment.</p>
        <h2>2. Account &amp; Order Data</h2>
        <p>We store your name, email address, authentication method, saved location, order receipts, and recipient delivery addresses entered at claim time.</p>
        <h2>3. Marketing &amp; Consent Choices</h2>
        <p>Marketing emails and analytics cookies are optional. You may update your preferences anytime via <strong>Manage Cookie Settings</strong> in the footer.</p>
      `
    },
    cookies: {
      title: 'Cookie Policy',
      updated: 'Effective Date: December 22, 2026',
      html: `
        <h2>1. Essential Cookies</h2>
        <p>Always active for secure session authentication (<code>nd_session</code> HttpOnly cookie), gift bag persistence, and claim links.</p>
        <h2>2. Location &amp; Personalization Cookies</h2>
        <p>With your consent, stores your exact delivery location, region, and local currency.</p>
        <h2>3. Marketing &amp; Analytics Cookies</h2>
        <p>When enabled, helps us measure regional demand and send optional localized seasonal promotions.</p>
      `
    }
  };

  function showLegalPage(kind) {
    const doc = LEGAL_DOCS[kind] || LEGAL_DOCS.terms;
    $('storefront-view').classList.add('hidden');
    $('claim-view').classList.add('hidden');
    $('admin-view').classList.add('hidden');
    $('legal-view').classList.remove('hidden');
    document.querySelectorAll('.legal-tab').forEach(tab => tab.classList.toggle('active', tab.dataset.legalTab === kind));
    $('legal-content').innerHTML = `<span class="eyebrow">NoelDrop Legal</span><h1>${esc(doc.title)}</h1><p class="legal-updated">${esc(doc.updated)}</p>${doc.html}`;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---------------------------------------------------------------------------
  // Auth
  // ---------------------------------------------------------------------------
  async function fetchCurrentUser() {
    try {
      const res = await fetch('/api/auth/me');
      const data = await res.json();
      state.user = data.user || null;
      if (state.user && state.user.exactLocation && !state.exactLocation) {
        state.exactLocation = state.user.exactLocation;
        state.locationConfirmed = true;
        localStorage.setItem('noeldrop_exact_location', JSON.stringify(state.exactLocation));
        localStorage.setItem('noeldrop_location_confirmed', 'true');
      }
      applyAuthUI();
    } catch {
      state.user = null;
      applyAuthUI();
    }
  }

  function applyAuthUI() {
    const u = state.user;
    if (u) {
      const first = u.name.split(' ')[0];
      $('header-auth-label').textContent = first;
      $('nav-admin-link').classList.toggle('hidden', u.role !== 'admin');
      $('auth-forms-wrap').classList.add('hidden');
      $('auth-profile-wrap').classList.remove('hidden');
      $('auth-modal-title').textContent = 'Your Account';
      $('profile-avatar').textContent = first.charAt(0).toUpperCase();
      $('profile-name').textContent = u.name;
      $('profile-email').textContent = u.email;
      $('profile-role').textContent = u.role === 'admin' ? 'Administrator' : 'Customer';
      $('profile-region').textContent = (u.exactLocation && u.exactLocation.formattedAddress) || u.locationLabel || u.regionCode;
      $('profile-loc-source').textContent = u.locationSource === 'gps' ? 'Exact GPS' : 'Manual Address';
      $('profile-auth-provider').textContent = u.authProvider === 'google' ? 'Google Account' : 'Email & Password';
      $('profile-marketing').textContent = u.marketingOptIn ? 'Opted In' : 'Opted Out';
      $('profile-admin-btn').classList.toggle('hidden', u.role !== 'admin');
    } else {
      $('header-auth-label').textContent = 'Sign In';
      $('nav-admin-link').classList.add('hidden');
      $('auth-forms-wrap').classList.remove('hidden');
      $('auth-profile-wrap').classList.add('hidden');
      $('auth-modal-title').textContent = 'Sign in';
    }
  }

  function switchAuthTab(tab) {
    document.querySelectorAll('.auth-tab').forEach(b => b.classList.toggle('active', b.dataset.authTab === tab));
    $('login-form').classList.toggle('hidden', tab !== 'login');
    $('register-form').classList.toggle('hidden', tab !== 'register');
    $('login-error').classList.add('hidden');
    $('reg-error').classList.add('hidden');
  }

  async function handleLogin(e) {
    e.preventDefault();
    const err = $('login-error');
    err.classList.add('hidden');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: $('login-email').value.trim(), password: $('login-password').value })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sign-in failed.');
      state.user = data.user;
      applyAuthUI();
      closeModal('auth-modal');
      await fetchSentGifts();
      showToast(`Welcome back, ${data.user.name.split(' ')[0]}!`);
      if (window.location.pathname === '/admin') await loadAdminView();
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  }

  async function handleRegister(e) {
    e.preventDefault();
    const err = $('reg-error');
    err.classList.add('hidden');
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: $('reg-name').value.trim(),
          email: $('reg-email').value.trim(),
          password: $('reg-password').value,
          regionCode: $('reg-region').value || state.regionCode,
          exactLocation: state.exactLocation,
          locationLabel: state.exactLocation?.formattedAddress || '',
          locationSource: state.exactLocation?.source || 'manual',
          locationConsent: state.locationConfirmed,
          acceptedTerms: $('reg-terms').checked,
          marketingOptIn: $('reg-marketing').checked,
          cookieConsent: state.cookieConsent
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Registration failed.');
      state.user = data.user;
      applyAuthUI();
      closeModal('auth-modal');
      await fetchSentGifts();
      showToast(`Account created for ${data.user.name}.`);
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  }

  async function handleSetupAdmin(e) {
    e.preventDefault();
    const err = $('setup-admin-error');
    err.classList.add('hidden');
    try {
      const res = await fetch('/api/auth/setup-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: $('setup-admin-name').value.trim(),
          email: $('setup-admin-email').value.trim(),
          password: $('setup-admin-password').value,
          regionCode: state.regionCode || 'US',
          exactLocation: state.exactLocation,
          locationLabel: state.exactLocation?.formattedAddress || ''
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create admin account.');
      state.config.hasAdmin = true;
      state.user = data.user;
      applyAuthUI();
      showToast('Admin account created successfully.');
      await loadAdminView();
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    state.user = null;
    applyAuthUI();
    closeModal('auth-modal');
    await fetchSentGifts();
    showToast('Signed out.');
    if (window.location.pathname === '/admin') await loadAdminView();
  }

  // ---------------------------------------------------------------------------
  // Cookie Consent
  // ---------------------------------------------------------------------------
  async function saveCookieConsent({ personalization, marketing }) {
    const payload = {
      essential: true,
      personalization: Boolean(personalization),
      marketing: Boolean(marketing),
      locationConsent: state.locationConfirmed,
      regionCode: state.regionCode,
      exactLocation: state.exactLocation,
      locationLabel: state.exactLocation?.formattedAddress || '',
      locationSource: state.exactLocation?.source || 'manual',
      savedAt: new Date().toISOString()
    };
    state.cookieConsent = payload;
    localStorage.setItem('noeldrop_cookie_consent', JSON.stringify(payload));
    $('cookie-banner').classList.add('hidden');
    closeModal('cookie-modal');

    try {
      await fetch('/api/consent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      await fetchCurrentUser();
    } catch { /* non-fatal */ }

    showToast('Cookie preferences saved.');
    if (window.location.pathname === '/' && !state.locationConfirmed) {
      setTimeout(() => openModal('location-modal'), 350);
    }
  }

  // ---------------------------------------------------------------------------
  // Exact Location (GPS Reverse Geocode + Manual Exact Address)
  // ---------------------------------------------------------------------------
  async function fetchRegions() {
    const res = await fetch('/api/regions');
    const data = await res.json();
    state.regions = data.regions;
    if (!state.regionCode || !state.regions.some(r => r.code === state.regionCode)) {
      state.regionCode = data.detected || 'US';
    }
    renderRegionOptions();
    renderFooterRegions();
    populateRegionSelects();
  }

  function populateRegionSelects() {
    const opts = state.regions.map(r => `<option value="${r.code}" ${r.code === state.regionCode ? 'selected' : ''}>${r.flag} ${esc(r.name)}</option>`).join('');
    if ($('reg-region')) $('reg-region').innerHTML = opts;
    if ($('manual-region')) $('manual-region').innerHTML = opts;
  }

  async function saveExactLocation(regionCode, exactLocation, showBanner = true) {
    state.regionCode = regionCode;
    state.exactLocation = exactLocation;
    state.locationConfirmed = true;
    localStorage.setItem('noeldrop_region', regionCode);
    localStorage.setItem('noeldrop_exact_location', JSON.stringify(exactLocation));
    localStorage.setItem('noeldrop_location_confirmed', 'true');

    state.activeCategory = 'All';
    closeModal('location-modal');
    renderRegionOptions();
    populateRegionSelects();
    await fetchCatalog();

    try {
      await fetch('/api/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          personalization: state.cookieConsent ? state.cookieConsent.personalization : true,
          marketing: state.cookieConsent ? state.cookieConsent.marketing : false,
          locationConsent: true,
          regionCode,
          exactLocation,
          locationLabel: exactLocation.formattedAddress,
          locationSource: exactLocation.source
        })
      });
      if (state.user) await fetchCurrentUser();
    } catch { /* non-fatal */ }

    if (showBanner) {
      showToast(`Exact location saved: ${exactLocation.city || exactLocation.formattedAddress}`);
    }
  }

  // ---------------------------------------------------------------------------
  // High-Accuracy GPS Refinement (watchPosition) + Draggable Exact-Pin Maps
  // ---------------------------------------------------------------------------
  const mapCtx = {
    modal: { map: null, marker: null, circle: null, pending: null },
    claim: { map: null, marker: null, circle: null, pending: null }
  };

  async function reverseGeocode(lat, lng, accuracy, pinAdjusted = false) {
    const res = await fetch('/api/geo/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lng, accuracy })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not resolve your exact address.');
    if (pinAdjusted) {
      data.exactLocation.pinAdjusted = true;
      data.exactLocation.source = 'gps_pin';
    }
    return data;
  }

  function renderExactPinMap(slot, mapId, wrapId, lat, lng, accuracy, onPinMoved) {
    const wrap = $(wrapId);
    if (!wrap) return;
    wrap.classList.remove('hidden');
    if (!window.L) return;

    const ctx = mapCtx[slot];
    if (!ctx.map) {
      ctx.map = window.L.map(mapId, { zoomControl: true }).setView([lat, lng], 18);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 20,
        attribution: '© OpenStreetMap'
      }).addTo(ctx.map);

      ctx.marker = window.L.marker([lat, lng], { draggable: true }).addTo(ctx.map);
      ctx.circle = window.L.circle([lat, lng], {
        radius: Math.max(5, Number(accuracy) || 15),
        color: '#b52b36',
        fillColor: '#b52b36',
        fillOpacity: 0.12,
        weight: 1.5
      }).addTo(ctx.map);

      const handleMove = async (newLat, newLng) => {
        ctx.marker.setLatLng([newLat, newLng]);
        ctx.circle.setLatLng([newLat, newLng]);
        ctx.circle.setRadius(5); // User manually pinpointed exact building
        try {
          const data = await reverseGeocode(newLat, newLng, 5, true);
          ctx.pending = data;
          if (onPinMoved) onPinMoved(data);
        } catch (err) {
          showToast(err.message);
        }
      };

      ctx.marker.on('dragend', () => {
        const p = ctx.marker.getLatLng();
        handleMove(p.lat, p.lng);
      });
      ctx.map.on('click', ev => {
        handleMove(ev.latlng.lat, ev.latlng.lng);
      });
    } else {
      ctx.map.setView([lat, lng], 18);
      ctx.marker.setLatLng([lat, lng]);
      ctx.circle.setLatLng([lat, lng]);
      ctx.circle.setRadius(Math.max(5, Number(accuracy) || 15));
    }

    setTimeout(() => ctx.map && ctx.map.invalidateSize(), 150);
  }

  function refineGpsLocation(statusEl, onResolved) {
    if (statusEl) {
      statusEl.classList.remove('hidden');
      statusEl.textContent = 'Acquiring high-accuracy GPS signal…';
    }
    if (!navigator.geolocation) {
      if (statusEl) statusEl.textContent = 'Geolocation is not supported in this browser.';
      return;
    }

    let bestPos = null;
    let finished = false;
    let watchId = null;

    const finalize = async () => {
      if (finished) return;
      finished = true;
      if (watchId != null) navigator.geolocation.clearWatch(watchId);
      if (!bestPos) {
        if (statusEl) statusEl.textContent = 'Could not lock GPS signal. Please try again.';
        return;
      }
      const { latitude, longitude, accuracy } = bestPos.coords;
      const acc = Math.round(accuracy || 0);
      if (statusEl) statusEl.textContent = `GPS locked (±${acc}m). Resolving exact street address…`;
      try {
        const data = await reverseGeocode(latitude, longitude, acc, false);
        if (statusEl) {
          statusEl.textContent = acc > 40
            ? `GPS accuracy is ±${acc}m (desktop Wi-Fi/IP drift). Drag the pin to your exact building below.`
            : `Locked to ±${acc}m: ${data.exactLocation.formattedAddress}`;
        }
        onResolved(data);
      } catch (err) {
        if (statusEl) statusEl.textContent = err.message;
        showToast(err.message);
      }
    };

    const timer = setTimeout(finalize, 5500);

    watchId = navigator.geolocation.watchPosition(
      pos => {
        if (!bestPos || pos.coords.accuracy < bestPos.coords.accuracy) {
          bestPos = pos;
          const acc = Math.round(pos.coords.accuracy || 0);
          if (statusEl) statusEl.textContent = `Refining GPS accuracy… currently ±${acc}m`;
        }
        if (pos.coords.accuracy <= 15) {
          clearTimeout(timer);
          finalize();
        }
      },
      err => {
        clearTimeout(timer);
        if (watchId != null) navigator.geolocation.clearWatch(watchId);
        finished = true;
        const msg = err.code === 1
          ? 'Location access denied. Please allow location permission in your browser to continue.'
          : 'Unable to detect GPS location. Check device location services and try again.';
        if (statusEl) statusEl.textContent = msg;
        showToast(msg);
      },
      { enableHighAccuracy: true, timeout: 14000, maximumAge: 0 }
    );
  }

  function detectExactGps(onSuccess) {
    refineGpsLocation($('loc-detect-status'), data => {
      mapCtx.modal.pending = data;
      const loc = data.exactLocation;
      if (onSuccess) {
        onSuccess(data);
        return;
      }
      renderExactPinMap('modal', 'location-map', 'location-map-wrap', loc.lat, loc.lng, loc.accuracyMeters, updated => {
        $('loc-detect-status').textContent = `Pin updated: ${updated.exactLocation.formattedAddress} (${updated.exactLocation.lat.toFixed(5)}, ${updated.exactLocation.lng.toFixed(5)})`;
        $('location-map-hint').textContent = 'Exact delivery pin set! Click "Confirm This Exact Delivery Pin" below.';
      });
    });
  }

  async function handleManualAddressSubmit(e) {
    e.preventDefault();
    const regionCode = $('manual-region').value || 'US';
    const region = state.regions.find(r => r.code === regionCode);
    const street = $('manual-street').value.trim();
    const city = $('manual-city').value.trim();
    const stateProv = $('manual-state').value.trim();
    const postalCode = $('manual-postal').value.trim();
    const country = region ? region.name : regionCode;
    const formattedAddress = [street, city, stateProv, postalCode, country].filter(Boolean).join(', ');
    await saveExactLocation(regionCode, {
      lat: null, lng: null, accuracyMeters: null,
      street, city, state: stateProv, postalCode, country, countryCode: regionCode,
      formattedAddress, source: 'manual'
    });
  }

  function applyRegionCopy(region) {
    const locSummary = getDisplayLocation();
    $('announcement-copy').textContent = state.exactLocation
      ? `${region.flag} Delivering to ${locSummary} · ${region.bannerCopy}`
      : `${region.flag} ${region.bannerCopy}`;
    $('announcement-eta').textContent = `Est. arrival: ${region.expressEta}`;
    $('header-region-flag').textContent = region.flag;
    $('header-region-code').textContent = state.exactLocation ? `${locSummary} · ${region.currency}` : `${region.code} · ${region.currency}`;
    $('hero-region-tag').textContent = state.exactLocation
      ? `Delivering near ${state.exactLocation.formattedAddress}`
      : `Ships locally from ${region.city}`;
    $('hero-eta').textContent = region.expressEta.replace(' (Next Day)', '');
    $('hero-courier').textContent = region.courier;
    $('hero-cutoff').textContent = `${region.cutoffHours}h left`;
    $('value-region-copy').textContent = `Dispatched from ${region.city} with ${region.taxNote.toLowerCase()}.`;
    $('shop-eyebrow').textContent = state.exactLocation ? `Custom For ${locSummary}` : `Localized For ${region.name}`;
    $('shop-headline').textContent = region.regionalHeadline || `Holiday Gifts for ${region.name}`;
    $('shop-subcopy').textContent = `${region.regionalTagline} · Prices in ${region.currency} (${region.taxNote})`;
    $('shop-region-flag').textContent = region.flag;
    $('shop-region-name').textContent = locSummary;
    $('promo-title').textContent = region.bannerCopy;
    $('promo-meta').textContent = `Fulfilled from ${region.city} · ${region.courier}`;
    $('region-payments').innerHTML = region.payments.map(p => `<span class="pay-tag">${esc(p)}</span>`).join('');
    $('builder-region-label').textContent = `${region.flag} ${region.code} · ${region.currency}`;
    $('builder-exact-loc').textContent = state.exactLocation ? state.exactLocation.formattedAddress : 'Not set';
    $('gift-payment-method').innerHTML = region.payments.map(p => `<option value="${esc(p)}">${esc(p)}</option>`).join('');
  }

  function renderRegionOptions() {
    $('region-grid').innerHTML = state.regions.map(r => `
      <button type="button" class="region-option ${r.code === state.regionCode ? 'active' : ''}" data-region="${r.code}">
        <span class="flag">${r.flag}</span>
        <div>
          <strong>${esc(r.name)} (${r.currency})</strong>
          <small>${esc(r.city)} · Free over ${r.symbol}${r.freeShippingThreshold}</small>
          <span class="eta-chip">Arrives ${esc(r.expressEta)}</span>
        </div>
      </button>
    `).join('');
    $('region-grid').querySelectorAll('.region-option').forEach(btn => {
      btn.addEventListener('click', async () => {
        const r = state.regions.find(x => x.code === btn.dataset.region);
        await saveExactLocation(btn.dataset.region, {
          lat: null, lng: null, accuracyMeters: null,
          street: '', city: '', state: '', postalCode: '',
          country: r ? r.name : btn.dataset.region,
          countryCode: btn.dataset.region,
          formattedAddress: r ? r.name : btn.dataset.region,
          source: 'manual'
        });
      });
    });
  }

  function renderFooterRegions() {
    $('footer-region-links').innerHTML = state.regions.map(r => `
      <button type="button" class="footer-region-btn" data-region="${r.code}">${r.flag} ${esc(r.name)}</button>
    `).join('');
    $('footer-region-links').querySelectorAll('.footer-region-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const r = state.regions.find(x => x.code === btn.dataset.region);
        await saveExactLocation(btn.dataset.region, {
          lat: null, lng: null, accuracyMeters: null,
          street: '', city: '', state: '', postalCode: '',
          country: r ? r.name : btn.dataset.region, countryCode: btn.dataset.region,
          formattedAddress: r ? r.name : btn.dataset.region, source: 'manual'
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Catalog
  // ---------------------------------------------------------------------------
  async function fetchCatalog() {
    const params = new URLSearchParams({ region: state.regionCode, category: state.activeCategory, q: state.searchQuery });
    const res = await fetch(`/api/catalog?${params.toString()}`);
    const data = await res.json();
    state.currentRegion = data.region;
    state.categories = data.categories;
    state.products = data.products;
    data.products.forEach(p => { state.allProductsById[p.id] = p; });
    applyRegionCopy(data.region);
    renderCategories();
    renderProducts();
    renderBag();
  }

  function renderCategories() {
    $('category-bar').innerHTML = state.categories.map(cat => `
      <button type="button" class="cat-chip ${cat === state.activeCategory ? 'active' : ''}" data-cat="${esc(cat)}">${esc(cat)}</button>
    `).join('');
    $('category-bar').querySelectorAll('.cat-chip').forEach(btn => {
      btn.addEventListener('click', () => { state.activeCategory = btn.dataset.cat; fetchCatalog(); });
    });
  }

  function renderProducts() {
    const grid = $('product-grid');
    if (state.products.length === 0) {
      grid.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1;"><p>No gifts matched your search.</p></div>`;
      return;
    }
    grid.innerHTML = state.products.map(p => {
      const isExcl = p.isExclusiveForRegion;
      const badgeClass = isExcl ? 'product-badge exclusive' : 'product-badge';
      const badgeText = isExcl ? `${state.currentRegion.flag} ${state.currentRegion.code} Exclusive` : (p.isRegionalHighlight ? `Top Pick · ${state.currentRegion.code}` : p.badge);
      return `
        <article class="product-card">
          <div class="product-media">
            <img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy" />
            <span class="${badgeClass}">${esc(badgeText)}</span>
            <span class="product-stock">${p.category === 'Digital' ? 'Instant Link' : (p.stock <= 12 ? `Only ${p.stock} left` : 'In Stock')}</span>
          </div>
          <div class="product-body">
            <div class="product-meta"><span>${esc(p.category)}</span><span class="product-rating">★ ${p.rating.toFixed(1)} (${p.reviews})</span></div>
            <h3 class="product-title">${esc(p.name)}</h3>
            <p class="product-desc">${esc(p.subtitle)}</p>
            <div class="product-price-row">
              <div><span class="price-current">${esc(p.priceDisplay)}</span>${p.compareAtDisplay ? `<span class="price-compare">${esc(p.compareAtDisplay)}</span>` : ''}</div>
              <span class="product-eta">${esc(p.category === 'Digital' ? 'Instant' : p.eta.split(' ')[0] + ' ' + (p.eta.split(' ')[1] || ''))}</span>
            </div>
            <div class="product-actions">
              <button type="button" class="btn btn-primary" data-gift="${esc(p.id)}">Gift to a Friend</button>
              <button type="button" class="btn btn-outline" data-add="${esc(p.id)}">+ Bag</button>
            </div>
          </div>
        </article>`;
    }).join('');
    grid.querySelectorAll('[data-gift]').forEach(btn => btn.addEventListener('click', () => {
      const prod = state.allProductsById[btn.dataset.gift];
      if (prod) openGiftBuilder([{ ...prod, qty: 1 }]);
    }));
    grid.querySelectorAll('[data-add]').forEach(btn => btn.addEventListener('click', () => addToBag(btn.dataset.add)));
  }

  // ---------------------------------------------------------------------------
  // Bag & Gift Builder
  // ---------------------------------------------------------------------------
  function addToBag(productId) {
    const existing = state.bag.find(i => i.id === productId);
    if (existing) existing.qty = Math.min(10, existing.qty + 1);
    else state.bag.push({ id: productId, qty: 1 });
    saveBag(); renderBag();
    showToast('Added gift to your bag');
  }

  function renderBag() {
    updateBagBadge();
    const container = $('bag-items');
    const region = state.currentRegion;
    if (!region) return;
    const hydrated = state.bag.map(entry => { const prod = state.allProductsById[entry.id]; return prod ? { ...prod, qty: entry.qty } : null; }).filter(Boolean);
    if (hydrated.length === 0) {
      container.innerHTML = `<div class="empty-state"><p>Your gift bag is empty.</p></div>`;
      $('bag-subtotal').textContent = formatMoney(0, region);
      $('bag-shipping').textContent = formatMoney(0, region);
      $('bag-ship-text').textContent = `Free ${region.courier} shipping over ${region.symbol}${region.freeShippingThreshold}`;
      $('bag-ship-fill').style.width = '0%';
      $('bag-send-friend-btn').disabled = true;
      return;
    }
    $('bag-send-friend-btn').disabled = false;
    const subtotal = hydrated.reduce((s, item) => s + item.price * item.qty, 0);
    const remaining = Math.max(0, region.freeShippingThreshold - subtotal);
    const shipping = remaining === 0 ? 0 : region.shippingFee;
    $('bag-ship-text').textContent = remaining === 0 ? `FREE ${region.courier} shipping unlocked!` : `Add ${formatMoney(remaining, region)} more for FREE ${region.name} shipping`;
    $('bag-ship-fill').style.width = `${Math.min(100, (subtotal / region.freeShippingThreshold) * 100)}%`;
    $('bag-subtotal').textContent = formatMoney(subtotal, region);
    $('bag-shipping').textContent = shipping === 0 ? 'FREE' : formatMoney(shipping, region);
    container.innerHTML = hydrated.map(item => `
      <div class="bag-item">
        <img src="${esc(item.image)}" alt="${esc(item.name)}" />
        <div class="bag-item-details">
          <strong>${esc(item.name)}</strong><span class="price">${esc(item.priceDisplay)}</span>
          <div class="qty-row">
            <button type="button" class="qty-btn" data-dec="${esc(item.id)}">−</button><span>${item.qty}</span>
            <button type="button" class="qty-btn" data-inc="${esc(item.id)}">+</button>
            <button type="button" class="remove-btn" data-rem="${esc(item.id)}">Remove</button>
          </div>
        </div>
      </div>`).join('');
    container.querySelectorAll('[data-dec]').forEach(b => b.addEventListener('click', () => {
      const e = state.bag.find(i => i.id === b.dataset.dec);
      if (e) { e.qty -= 1; if (e.qty <= 0) state.bag = state.bag.filter(i => i.id !== e.id); saveBag(); renderBag(); }
    }));
    container.querySelectorAll('[data-inc]').forEach(b => b.addEventListener('click', () => {
      const e = state.bag.find(i => i.id === b.dataset.inc);
      if (e) { e.qty = Math.min(10, e.qty + 1); saveBag(); renderBag(); }
    }));
    container.querySelectorAll('[data-rem]').forEach(b => b.addEventListener('click', () => {
      state.bag = state.bag.filter(i => i.id !== b.dataset.rem); saveBag(); renderBag();
    }));
  }

  function openGiftBuilder(items) {
    state.builderItems = items;
    $('gift-builder-form').classList.remove('hidden');
    $('gift-created-screen').classList.add('hidden');
    $('gift-builder-error').classList.add('hidden');
    if (state.user) {
      $('gift-sender').value = state.user.name;
      $('gift-buyer-email').value = state.user.email;
      $('preview-sender').textContent = state.user.name;
    }
    const total = items.reduce((s, i) => s + i.price * i.qty, 0);
    $('builder-items-list').innerHTML = items.map(i => `
      <div class="builder-item-row"><img src="${esc(i.image)}" alt="${esc(i.name)}" /><div class="builder-item-info"><strong>${esc(i.name)}</strong><small>Qty ${i.qty} · ${esc(i.priceDisplay)}</small></div></div>
    `).join('');
    $('builder-total-price').textContent = formatMoney(total, state.currentRegion);
    $('builder-region-label').textContent = `${state.currentRegion.flag} ${state.currentRegion.code} · ${state.currentRegion.currency}`;
    $('builder-exact-loc').textContent = state.exactLocation ? state.exactLocation.formattedAddress : 'Not set';
    openModal('gift-modal');
  }

  async function handleCreateGift(e) {
    e.preventDefault();
    const errBox = $('gift-builder-error');
    errBox.classList.add('hidden');
    const btn = $('create-claim-link-btn');
    btn.disabled = true; btn.textContent = 'Creating order…';
    try {
      const res = await fetch('/api/gifts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          senderName: $('gift-sender').value.trim(),
          buyerEmail: $('gift-buyer-email').value.trim(),
          recipientName: $('gift-recipient').value.trim(),
          recipientEmail: $('gift-email').value.trim(),
          message: $('gift-message').value.trim(),
          wrapStyle: $('gift-wrap-select').value,
          paymentMethod: $('gift-payment-method').value,
          allowSwap: $('gift-allow-swap').checked,
          regionCode: state.currentRegion.code,
          exactLocation: state.exactLocation,
          locationLabel: state.exactLocation?.formattedAddress || state.currentRegion.name,
          items: state.builderItems.map(i => ({ id: i.id, qty: i.qty }))
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not create order.');
      if (state.builderItems === state._bagRef) { state.bag = []; saveBag(); renderBag(); }
      $('gift-builder-form').classList.add('hidden');
      $('gift-created-screen').classList.remove('hidden');
      $('created-order-id').textContent = data.transaction.id;
      $('created-recipient').textContent = data.gift.recipientName;
      $('created-claim-url').value = data.claimUrl;
      $('preview-created-link-btn').href = data.claimPath;
      $('share-whatsapp-btn').href = `https://wa.me/?text=${encodeURIComponent(`Merry Christmas ${data.gift.recipientName}! Open your NoelDrop claim link to unwrap your gift: ${data.claimUrl}`)}`;
      await fetchSentGifts();
      showToast(`Order ${data.transaction.id} created.`);
    } catch (err) {
      errBox.textContent = err.message; errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false; btn.textContent = 'Submit Order & Create Claim Link';
    }
  }

  // ---------------------------------------------------------------------------
  // Sent Gifts Drawer
  // ---------------------------------------------------------------------------
  async function fetchSentGifts() {
    try {
      const res = await fetch('/api/gifts');
      const data = await res.json();
      state.sentGifts = data.gifts || [];
      $('sent-count').textContent = state.sentGifts.length;
      renderSentGifts();
    } catch { /* ignore */ }
  }

  function renderSentGifts() {
    const el = $('sent-gifts-list');
    if (state.sentGifts.length === 0) {
      el.innerHTML = `<div class="empty-state"><p>${state.user ? 'No gifts sent yet.' : 'Sign in to view your sent gifts.'}</p></div>`;
      return;
    }
    el.innerHTML = state.sentGifts.map(g => {
      const claimUrl = `${window.location.origin}/claim/${g.token}`;
      const statusLabel = g.status === 'claimed' ? 'Claimed' : (g.status === 'viewed' ? 'Opened' : 'Unopened');
      return `
        <div class="sent-card">
          <div class="sent-card-top"><strong>For ${esc(g.recipientName)}</strong><span class="status-pill ${esc(g.status)}">${statusLabel}</span></div>
          <div class="sent-card-meta">${esc(g.items.map(i => i.name).join(', '))} · ${esc(g.totalDisplay)} (${esc(g.regionCode)})</div>
          <div class="sent-card-actions">
            <button type="button" class="btn btn-outline" data-copy-url="${esc(claimUrl)}">Copy Link</button>
            <a href="/claim/${esc(g.token)}" class="btn btn-pine">Open Claim Page</a>
          </div>
        </div>`;
    }).join('');
    el.querySelectorAll('[data-copy-url]').forEach(btn => btn.addEventListener('click', () => {
      navigator.clipboard?.writeText(btn.dataset.copyUrl); showToast('Claim link copied!');
    }));
  }

  // ---------------------------------------------------------------------------
  // Claim Page
  // ---------------------------------------------------------------------------
  async function loadClaimView(token) {
    $('storefront-view').classList.add('hidden'); $('legal-view').classList.add('hidden'); $('admin-view').classList.add('hidden');
    $('claim-view').classList.remove('hidden'); $('claim-token-display').textContent = token;
    $('claim-loading').classList.remove('hidden'); $('claim-error').classList.add('hidden');
    $('claim-wrapped-stage').classList.add('hidden'); $('claim-reveal-stage').classList.add('hidden');
    try {
      const res = await fetch(`/api/gifts/${encodeURIComponent(token)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Gift link not found.');
      state.activeClaimGift = data.gift;
      $('claim-loading').classList.add('hidden');
      if (data.gift.status === 'claimed') {
        populateRevealStage(data.gift, data.region);
        $('claim-reveal-stage').classList.remove('hidden');
      } else {
        $('unwrap-recipient-name').textContent = data.gift.recipientName;
        $('unwrap-sender-name').textContent = data.gift.senderName;
        $('gift-box-visual').setAttribute('data-wrap', data.gift.wrapStyle || 'crimson');
        $('claim-wrapped-stage').classList.remove('hidden');
      }
    } catch (err) {
      $('claim-loading').classList.add('hidden'); $('claim-error-msg').textContent = err.message; $('claim-error').classList.remove('hidden');
    }
  }

  function triggerUnwrap() {
    const box = $('gift-box-visual');
    box.classList.add('opening');
    setTimeout(() => {
      $('claim-wrapped-stage').classList.add('hidden'); box.classList.remove('opening');
      const g = state.activeClaimGift;
      const region = state.regions.find(r => r.code === g.regionCode) || state.currentRegion || state.regions[0];
      populateRevealStage(g, region);
      $('claim-reveal-stage').classList.remove('hidden');
    }, 620);
  }

  function populateRevealStage(gift, region) {
    $('reveal-sender-label').textContent = gift.senderName;
    $('reveal-recipient-label').textContent = gift.recipientName;
    $('reveal-message').textContent = `"${gift.message}"`;
    $('claim-paid-by').textContent = gift.senderName;
    $('claim-fullname').value = gift.recipientName;
    $('claim-email').value = gift.recipientEmail || '';
    const isDigitalOnly = gift.items.every(i => i.id === 'digital-golden-pass');
    $('physical-address-fields').classList.toggle('hidden', isDigitalOnly);
    $('reveal-swap-banner').classList.toggle('hidden', !gift.allowSwap);
    $('claim-country').innerHTML = state.regions.map(r => `<option value="${r.code}" ${r.code === gift.regionCode ? 'selected' : ''}>${r.flag} ${esc(r.name)}</option>`).join('');
    $('claim-eta-preview').textContent = isDigitalOnly ? 'Instant Digital Delivery' : (region ? region.expressEta : 'Dec 23 – Dec 24');
    $('reveal-items-list').innerHTML = gift.items.map(item => `
      <div class="reveal-item-card"><img src="${esc(item.image)}" alt="${esc(item.name)}" /><div class="reveal-item-info">
        <h4>${esc(item.name)}</h4><p>${esc(item.subtitle)} · Qty ${item.qty}</p>
        ${gift.status === 'claimed'
          ? `<span class="status-pill claimed">Selected: ${esc(item.selectedVariant || item.variants[0])}</span>`
          : (gift.allowSwap && item.variants?.length ? `<select class="variant-select" data-item-id="${esc(item.id)}">${item.variants.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('')}</select>` : `<span class="status-pill">${esc(item.selectedVariant || 'Standard')}</span>`)}
      </div></div>`).join('');
    if (gift.status === 'claimed') {
      $('reveal-status-pill').textContent = 'Claimed'; $('reveal-status-pill').className = 'status-pill claimed';
      $('claim-form').classList.add('hidden'); $('claimed-confirmation').classList.remove('hidden');
      $('confirm-sender-name').textContent = gift.senderName;
      $('confirm-tracking').textContent = gift.trackingCode || 'Processing';
      $('confirm-eta').textContent = gift.claimDetails?.eta || '';
      $('confirm-courier').textContent = gift.claimDetails?.courier || '';
      $('confirm-address').textContent = isDigitalOnly ? gift.claimDetails?.email : `${gift.claimDetails?.address}, ${gift.claimDetails?.city} ${gift.claimDetails?.postal}`;
    } else {
      $('reveal-status-pill').textContent = 'Ready to Claim'; $('reveal-status-pill').className = 'status-pill viewed';
      $('claim-form').classList.remove('hidden'); $('claimed-confirmation').classList.add('hidden');
      // Mandatory exact GPS location gate for physical gifts
      const hasGps = state.exactLocation && state.exactLocation.lat != null && state.exactLocation.lng != null;
      const mandatoryBox = $('claim-mandatory-box');
      if (mandatoryBox) {
        mandatoryBox.classList.toggle('hidden', isDigitalOnly);
        mandatoryBox.classList.toggle('verified', hasGps);
      }
      if (!isDigitalOnly && !hasGps) {
        $('claim-submit-btn').disabled = true;
        $('claim-submit-btn').textContent = 'Grant Location Access First';
      } else {
        $('claim-submit-btn').disabled = false;
        $('claim-submit-btn').textContent = 'Claim My Gift';
      }
    }
  }

  async function handleClaimSubmit(e) {
    e.preventDefault();
    const errBox = $('claim-form-error'); errBox.classList.add('hidden');
    try {
      const selectedVariants = {};
      document.querySelectorAll('.variant-select').forEach(sel => { selectedVariants[sel.dataset.itemId] = sel.value; });
      const res = await fetch(`/api/gifts/${encodeURIComponent(state.activeClaimGift.token)}/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: $('claim-fullname').value.trim(),
          email: $('claim-email').value.trim(),
          countryCode: $('claim-country').value,
          address: $('claim-address').value.trim(),
          city: $('claim-city').value.trim(),
          postal: $('claim-postal').value.trim(),
          exactLocation: state.exactLocation,
          thankYouNote: $('claim-thankyou').value.trim(),
          selectedVariants
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not claim gift.');
      state.activeClaimGift = data.gift;
      populateRevealStage(data.gift, data.region);
      await fetchSentGifts();
      showToast('Gift claimed successfully!');
    } catch (err) {
      errBox.textContent = err.message; errBox.classList.remove('hidden');
    }
  }

  // ---------------------------------------------------------------------------
  // Admin Dashboard
  // ---------------------------------------------------------------------------
  async function loadAdminView() {
    $('storefront-view').classList.add('hidden'); $('claim-view').classList.add('hidden'); $('legal-view').classList.add('hidden');
    $('admin-view').classList.remove('hidden');

    if (!state.config.hasAdmin) {
      $('admin-setup-gate').classList.remove('hidden');
      $('admin-gate').classList.add('hidden');
      $('admin-dashboard').classList.add('hidden');
      return;
    }

    if (!state.user || state.user.role !== 'admin') {
      $('admin-setup-gate').classList.add('hidden');
      $('admin-gate').classList.remove('hidden');
      $('admin-dashboard').classList.add('hidden');
      return;
    }

    $('admin-setup-gate').classList.add('hidden');
    $('admin-gate').classList.add('hidden');
    $('admin-dashboard').classList.remove('hidden');

    const res = await fetch('/api/admin/overview');
    if (!res.ok) {
      $('admin-gate').classList.remove('hidden'); $('admin-dashboard').classList.add('hidden'); return;
    }
    const data = await res.json();
    state.adminData = data;
    renderAdminDashboard(data);
  }

  function renderLocationCell(loc, fallbackLabel, regionCode) {
    const label = (loc && loc.formattedAddress) || fallbackLabel || regionCode || '—';
    const mapLink = loc && loc.lat != null && loc.lng != null
      ? `<a class="map-link" href="https://www.google.com/maps?q=${loc.lat},${loc.lng}" target="_blank" rel="noopener">View on Map (${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)})</a>`
      : '';
    const src = loc && loc.source === 'gps' ? '<span class="cell-sub">Exact GPS</span>' : '<span class="cell-sub">Manual Entry</span>';
    return `<strong>${esc(regionCode)}</strong><span class="cell-sub">${esc(label)}</span>${src}${mapLink}`;
  }

  function renderAdminDashboard(data) {
    const k = data.kpis;
    $('admin-kpis').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Order Volume (USD Eq.)</div><div class="kpi-value">$${k.totalRevenueUsd.toFixed(2)}</div><div class="kpi-sub">${k.totalOrders} orders</div></div>
      <div class="kpi-card"><div class="kpi-label">Registered Users</div><div class="kpi-value">${k.totalUsers}</div><div class="kpi-sub">${k.marketingOptIns} marketing opt-ins</div></div>
      <div class="kpi-card"><div class="kpi-label">Gift Claim Rate</div><div class="kpi-value">${k.claimRate}%</div><div class="kpi-sub">${k.claimedCount} of ${k.totalGifts} claimed</div></div>
      <div class="kpi-card"><div class="kpi-label">Consent Logs</div><div class="kpi-value">${k.consentLogs}</div><div class="kpi-sub">Cookie &amp; location consents</div></div>
    `;
    const maxRev = Math.max(1, ...data.regionBreakdown.map(r => r.revenueUsd));
    $('admin-regions-chart').innerHTML = data.regionBreakdown.map(r => `
      <div class="region-bar-row">
        <div class="region-bar-top"><strong>${r.flag} ${esc(r.name)} (${r.code})</strong><strong>$${r.revenueUsd.toFixed(0)} · ${r.orders} orders</strong></div>
        <div class="progress-track"><div class="progress-fill" style="width:${r.revenueUsd > 0 ? Math.max(4, Math.round((r.revenueUsd / maxRev) * 100)) : 0}%"></div></div>
        <div class="region-bar-meta">${r.users} users · ${r.marketingOptIns} marketing opt-ins</div>
      </div>`).join('');
    $('admin-txn-region-filter').innerHTML = `<option value="ALL">All Regions</option>` + data.regionBreakdown.map(r => `<option value="${r.code}">${r.flag} ${esc(r.name)}</option>`).join('');
    renderAdminTransactions();

    $('admin-users-tbody').innerHTML = data.users.length === 0
      ? `<tr><td colspan="8" style="text-align:center;color:var(--muted);padding:1.5rem;">No registered users yet.</td></tr>`
      : data.users.map(u => `
        <tr>
          <td><strong>${esc(u.name)}</strong><span class="cell-sub">${esc(u.email)}</span></td>
          <td>${u.authProvider === 'google' ? 'Google' : 'Email'}</td>
          <td><span class="status-pill ${u.role === 'admin' ? 'viewed' : ''}">${esc(u.role)}</span></td>
          <td>${renderLocationCell(u.exactLocation, u.locationLabel, u.regionCode)}</td>
          <td><span class="status-pill ${u.marketingOptIn ? 'claimed' : ''}">${u.marketingOptIn ? 'Opted In' : 'Opted Out'}</span></td>
          <td>${u.cookieConsent?.marketing ? 'All' : (u.cookieConsent?.personalization ? 'Personalized' : 'Essential')}</td>
          <td>${u.ordersCount || 0}</td>
          <td>${formatDate(u.createdAt)}</td>
        </tr>`).join('');
  }

  function renderAdminTransactions() {
    if (!state.adminData) return;
    const regionFilter = $('admin-txn-region-filter').value;
    const q = ($('admin-txn-search').value || '').trim().toLowerCase();
    const rows = state.adminData.transactions.filter(t => {
      if (regionFilter !== 'ALL' && t.regionCode !== regionFilter) return false;
      if (q && !`${t.id} ${t.buyerName} ${t.buyerEmail} ${t.recipientName} ${t.locationLabel}`.toLowerCase().includes(q)) return false;
      return true;
    });
    $('admin-txn-tbody').innerHTML = rows.length === 0
      ? `<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:1.5rem;">No orders recorded yet.</td></tr>`
      : rows.map(t => `
        <tr>
          <td><strong>${esc(t.id)}</strong></td>
          <td><strong>${esc(t.buyerName)}</strong><span class="cell-sub">${esc(t.buyerEmail)}</span></td>
          <td>${esc(t.recipientName)}</td>
          <td>${esc(t.items.map(i => `${i.name} ×${i.qty}`).join(', '))}</td>
          <td><strong>${esc(t.amountDisplay)}</strong><span class="cell-sub">~$${Number(t.amountUsd || 0).toFixed(2)} USD</span></td>
          <td>${renderLocationCell(t.exactLocation, t.locationLabel, t.regionCode)}</td>
          <td>${esc(t.paymentMethod)}<span class="cell-sub">${esc(t.paymentStatus)}</span></td>
          <td><span class="status-pill ${esc(t.giftStatus)}">${esc(t.giftStatus)}</span></td>
          <td>${formatDate(t.createdAt)}</td>
        </tr>`).join('');
  }

  // ---------------------------------------------------------------------------
  // Events & Boot
  // ---------------------------------------------------------------------------
  function wireEvents() {
    ['region-pill', 'open-region-bar-btn', 'open-region-shop-btn', 'hero-detect-loc-btn'].forEach(id => {
      $(id)?.addEventListener('click', () => openModal('location-modal'));
    });
    $('agree-gps-location-btn').addEventListener('click', () => detectExactGps());
    $('confirm-map-pin-btn')?.addEventListener('click', async () => {
      const pending = mapCtx.modal.pending;
      if (!pending) return;
      await saveExactLocation(pending.region.code, pending.exactLocation);
    });
    $('manual-address-form').addEventListener('submit', handleManualAddressSubmit);

    $('open-auth-btn').addEventListener('click', () => openModal('auth-modal'));
    $('admin-open-login-btn').addEventListener('click', () => { switchAuthTab('login'); openModal('auth-modal'); });
    $('admin-setup-form').addEventListener('submit', handleSetupAdmin);
    document.querySelectorAll('.auth-tab').forEach(btn => btn.addEventListener('click', () => switchAuthTab(btn.dataset.authTab)));
    $('login-form').addEventListener('submit', handleLogin);
    $('register-form').addEventListener('submit', handleRegister);
    $('logout-btn').addEventListener('click', handleLogout);

    $('cookie-accept-all-btn').addEventListener('click', () => saveCookieConsent({ personalization: true, marketing: true }));
    $('cookie-essential-btn').addEventListener('click', () => saveCookieConsent({ personalization: false, marketing: false }));
    $('cookie-manage-btn').addEventListener('click', () => openModal('cookie-modal'));
    $('footer-cookie-prefs-btn').addEventListener('click', () => openModal('cookie-modal'));
    $('cookie-save-essential-btn').addEventListener('click', () => saveCookieConsent({ personalization: false, marketing: false }));
    $('cookie-save-prefs-btn').addEventListener('click', () => saveCookieConsent({ personalization: $('pref-personalization').checked, marketing: $('pref-marketing').checked }));

    $('open-bag-btn').addEventListener('click', () => { renderBag(); openModal('bag-drawer'); });
    $('open-sent-btn').addEventListener('click', () => { fetchSentGifts(); openModal('sent-drawer'); });
    document.querySelectorAll('[data-close]').forEach(btn => btn.addEventListener('click', () => closeModal(btn.dataset.close)));
    document.querySelectorAll('[data-close-link]').forEach(a => a.addEventListener('click', () => closeModal(a.dataset.closeLink)));
    document.querySelectorAll('.modal-backdrop, .drawer-backdrop').forEach(bd => bd.addEventListener('click', e => { if (e.target === bd) closeModal(bd.id); }));

    let searchTimer;
    $('search-input').addEventListener('input', e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.searchQuery = e.target.value; fetchCatalog(); }, 180); });

    $('bag-send-friend-btn').addEventListener('click', () => {
      const items = state.bag.map(entry => { const p = state.allProductsById[entry.id]; return p ? { ...p, qty: entry.qty } : null; }).filter(Boolean);
      if (items.length === 0) return;
      state._bagRef = items; closeModal('bag-drawer'); openGiftBuilder(items);
    });
    $('cta-choice-card-btn').addEventListener('click', () => {
      const card = state.allProductsById['digital-golden-pass'];
      if (card) openGiftBuilder([{ ...card, qty: 1 }]);
    });

    $('gift-sender').addEventListener('input', e => { $('preview-sender').textContent = e.target.value.trim() || 'You'; });
    $('gift-recipient').addEventListener('input', e => { $('preview-recipient').textContent = e.target.value.trim() || 'Recipient'; });
    $('gift-wrap-select').addEventListener('change', e => { $('builder-wrap-preview').setAttribute('data-wrap', e.target.value); });
    $('gift-builder-form').addEventListener('submit', handleCreateGift);
    $('copy-link-btn').addEventListener('click', () => { navigator.clipboard?.writeText($('created-claim-url').value); showToast('Claim link copied!'); });
    $('copy-message-btn').addEventListener('click', () => {
      navigator.clipboard?.writeText(`Merry Christmas ${$('created-recipient').textContent}! Unwrap & claim your gift here: ${$('created-claim-url').value}`);
      showToast('Message copied!');
    });

    $('unwrap-box-btn').addEventListener('click', triggerUnwrap);
    $('unwrap-trigger-btn').addEventListener('click', triggerUnwrap);
    $('claim-form').addEventListener('submit', handleClaimSubmit);
    $('claim-gps-fill-btn').addEventListener('click', () => {
      refineGpsLocation($('claim-loc-status'), data => {
        const applyClaimPin = d => {
          const loc = d.exactLocation;
          state.exactLocation = loc;
          localStorage.setItem('noeldrop_exact_location', JSON.stringify(loc));
          $('claim-country').value = d.region.code;
          $('claim-address').value = loc.street || loc.formattedAddress;
          $('claim-city').value = loc.city || '';
          $('claim-postal').value = loc.postalCode || '';
          $('claim-eta-preview').textContent = d.region.expressEta;
          $('claim-mandatory-box').classList.add('verified');
          $('claim-submit-btn').disabled = false;
          $('claim-submit-btn').textContent = 'Claim My Gift';
          $('claim-loc-status').textContent = `Verified exact pin: ${loc.formattedAddress} (${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)})`;
        };
        applyClaimPin(data);
        renderExactPinMap('claim', 'claim-map', 'claim-map-wrap', data.exactLocation.lat, data.exactLocation.lng, data.exactLocation.accuracyMeters, updated => {
          applyClaimPin(updated);
          $('claim-map-hint').textContent = 'Pin adjusted to your exact building/gate!';
        });
        showToast('Exact delivery location verified! Drag the pin if needed.');
      });
    });
    $('claim-country').addEventListener('change', e => {
      const r = state.regions.find(x => x.code === e.target.value);
      if (r) $('claim-eta-preview').textContent = r.expressEta;
    });

    $('admin-txn-region-filter').addEventListener('change', renderAdminTransactions);
    $('admin-txn-search').addEventListener('input', renderAdminTransactions);
  }

  async function init() {
    initCountdown();
    initSnow();
    wireEvents();
    await fetchConfig();
    await fetchCurrentUser();
    await fetchRegions();
    await fetchCatalog();
    await fetchSentGifts();

    const path = window.location.pathname;
    const claimMatch = path.match(/^\/claim\/([a-zA-Z0-9-]+)$/);
    if (claimMatch) {
      await loadClaimView(claimMatch[1]);
    } else if (path === '/terms') {
      showLegalPage('terms');
    } else if (path === '/privacy') {
      showLegalPage('privacy');
    } else if (path === '/cookies') {
      showLegalPage('cookies');
    } else if (path === '/admin') {
      await loadAdminView();
    } else {
      if (!state.cookieConsent) {
        $('cookie-banner').classList.remove('hidden');
      } else if (!state.locationConfirmed) {
        setTimeout(() => openModal('location-modal'), 500);
      }
    }
  }

  init();
})();
