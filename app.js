/* Wa Junior POS — cloud version. Static front end; data + logins live in Supabase. */
(function () {
  'use strict';

  var cfg = window.WAJUNIOR_CONFIG || {};
  var STORE = cfg.STORE_NAME || 'Wa Junior Store';
  var PHONE = cfg.STORE_PHONE || '';
  var LOGIN_DOMAIN = cfg.LOGIN_DOMAIN || 'wajunior.shop';
  var LOW = Object.assign({ kg: 20, pc: 3 }, cfg.LOW_STOCK || {});

  // ---------- small helpers ----------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function money(n) {
    return Number(n || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function round2(n) { return Math.round(Number(n) * 100) / 100; }
  function qtyFmt(n) { return String(round2(n)); }
  function unitLabel(u) { return u === 'pc' ? 'pc' : 'kg'; }
  function hasStock(p) { return p.stock !== null && p.stock !== undefined; }
  function isLow(p) { return hasStock(p) && p.stock <= (LOW[p.unit] != null ? LOW[p.unit] : 0); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function dayKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  // ---------- seasonal theme (Christmas look: automatic 25 Nov - 6 Jan, switch with the tree button) ----------
  function xmasOn() {
    try { var o = localStorage.getItem('wj_xmas'); if (o === 'on') return true; if (o === 'off') return false; } catch (e) {}
    var d = new Date(), m = d.getMonth(), day = d.getDate();
    return (m === 11) || (m === 10 && day >= 25) || (m === 0 && day <= 6);
  }
  function applyTheme() {
    document.body.classList.toggle('xmas', xmasOn());
    var snow = document.getElementById('snow');
    if (xmasOn() && !snow) { snow = document.createElement('div'); snow.id = 'snow'; snow.setAttribute('aria-hidden', 'true'); document.body.appendChild(snow); }
    if (!xmasOn() && snow) snow.parentNode.removeChild(snow);
  }
  function toggleTheme() {
    try { localStorage.setItem('wj_xmas', xmasOn() ? 'off' : 'on'); } catch (e) {}
    applyTheme();
  }

  var state = {
    sb: null, user: null, profile: null,
    products: [], cart: {},
    view: 'sell', category: 'All', search: '', pay: 'cash',
    invSearch: '', salesRange: 'today',
    busy: false, loginMsg: '', customer: '', payMode: 'full'
  };

  function byId(id) {
    for (var i = 0; i < state.products.length; i++) {
      if (String(state.products[i].id) === String(id)) return state.products[i];
    }
    return null;
  }
  function isAdmin() { return !!(state.profile && state.profile.role === 'admin'); }

  function toast(msg, kind) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.className = 'toast show ' + (kind || '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.className = 'toast'; }, kind === 'err' ? 6000 : 2800);
  }

  function friendly(err) {
    var m = (err && err.message) ? err.message : String(err || 'Something went wrong');
    if (/sales_mpesa_ref_key|duplicate key.*mpesa/i.test(m)) return 'That M-Pesa code has already been recorded on another sale.';
    if (/products_name_key|duplicate key.*name/i.test(m)) return 'A product with that name already exists.';
    if (/Cash received \(KSH/i.test(m)) return m;
    if (/could not find the function|PGRST202/i.test(m)) return 'The database needs the balances upgrade first (run migration_credit_v3.sql in Supabase).';
    if (/failed to fetch|networkerror|load failed/i.test(m)) return 'No internet connection. Check your data or wifi and try again.';
    return m;
  }

  // ---------- boot ----------
  function configured() {
    return cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY &&
      String(cfg.SUPABASE_URL).indexOf('YOUR-PROJECT') === -1 &&
      String(cfg.SUPABASE_ANON_KEY).indexOf('YOUR-ANON') === -1;
  }

  function setupNeeded() {
    $('#app').innerHTML =
      '<div class="setup"><h1>Almost there</h1>' +
      '<p>This till isn\'t connected to its database yet. Open <code>config.js</code>, paste your Supabase ' +
      '<b>Project URL</b> and <b>anon public key</b>, save, and reload this page.</p>' +
      '<p>Step-by-step instructions are in <code>README.md</code>.</p></div>';
  }

  async function boot() {
    if (!configured()) { setupNeeded(); return; }
    if (!window.supabase || !window.supabase.createClient) {
      $('#app').innerHTML = '<div class="center-msg">Could not load the app. Check your internet connection and reload.</div>';
      return;
    }
    state.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY);
    state.sb.auth.onAuthStateChange(function (event) {
      if (event === 'SIGNED_OUT') {
        state.user = null; state.profile = null; state.cart = {};
        renderLogin();
      }
    });
    var res = await state.sb.auth.getSession();
    if (res.data && res.data.session) await onSignedIn(res.data.session.user);
    else renderLogin();
  }

  // ---------- login ----------
  function renderLogin(msg) {
    var note = msg || state.loginMsg || '';
    closeModal();
    $('#app').innerHTML =
      '<div class="loginwrap"><form id="loginForm" class="loginbox">' +
      '<h1>' + esc(STORE) + '</h1><div class="sub">Sign in to the till</div>' +
      (note ? '<div class="err">' + esc(note) + '</div>' : '') +
      '<input id="lUser" name="username" placeholder="Username" autocomplete="username" autocapitalize="none" autocorrect="off" required>' +
      '<input id="lPass" name="password" type="password" placeholder="Password" autocomplete="current-password" required>' +
      '<button type="submit" id="lBtn">Log in</button></form></div>';
  }

  async function doLogin() {
    var u = $('#lUser').value.trim();
    var p = $('#lPass').value;
    if (!u || !p) return;
    state.loginMsg = '';
    var email = u.indexOf('@') > -1 ? u : (u.toLowerCase() + '@' + LOGIN_DOMAIN);
    var btn = $('#lBtn');
    btn.disabled = true; btn.textContent = 'Signing in…';
    var res = await state.sb.auth.signInWithPassword({ email: email, password: p });
    if (res.error) {
      state.loginMsg = /invalid login/i.test(res.error.message) ? 'Wrong username or password.' : friendly(res.error);
      renderLogin();
      return;
    }
    await onSignedIn(res.data.user);
  }

  async function onSignedIn(user) {
    state.user = user;
    var res = await state.sb.from('profiles').select('username, role').eq('id', user.id).maybeSingle();
    if (res.error || !res.data) {
      state.loginMsg = res.error ? friendly(res.error) : 'Your account is not set up yet. Ask the owner.';
      await state.sb.auth.signOut();
      renderLogin();
      return;
    }
    state.profile = res.data;
    state.view = 'sell';
    state.cart = {};
    await loadProducts();
    renderShell();
  }

  // ---------- shell ----------
  function renderShell() {
    var tabs = [['sell', 'Sell'], ['sales', 'Sales'], ['owing', 'Owing']];
    if (isAdmin()) tabs.push(['inventory', 'Inventory'], ['dashboard', 'Dashboard']);
    $('#app').innerHTML =
      '<header><div class="topline"><div><h1>' + esc(STORE) + '</h1>' +
      (PHONE ? '<div class="phone">📞 ' + esc(PHONE) + '</div>' : '') + '</div>' +
      '<div class="who">' + esc(state.profile.username || '') + (isAdmin() ? ' · admin' : '') +
      '<br><button class="linkbtn" data-action="theme" title="Christmas look on/off" aria-label="Christmas look on or off">🎄</button> <button class="linkbtn" data-action="logout">Log out</button></div></div>' +
      '<nav>' + tabs.map(function (t) {
        return '<button data-action="nav" data-view="' + t[0] + '">' + t[1] + '</button>';
      }).join('') + '</nav></header><main id="view"></main>';
    renderView();
  }

  function renderView() {
    var v = state.view;
    if (v === 'inventory' && !isAdmin()) v = state.view = 'sell';
    if (v === 'dashboard' && !isAdmin()) v = state.view = 'sell';
    $$('nav button').forEach(function (b) { b.classList.toggle('active', b.dataset.view === v); });
    if (v === 'sales') viewSales();
    else if (v === 'owing') viewOwing();
    else if (v === 'inventory') viewInventory();
    else if (v === 'dashboard') viewDashboard();
    else viewSell();
  }

  async function loadProducts() {
    var res = await state.sb.from('products').select('*')
      .order('category', { nullsFirst: false }).order('name');
    if (res.error) { toast(friendly(res.error), 'err'); return false; }
    state.products = (res.data || []).map(function (p) {
      return Object.assign({}, p, { price: Number(p.price), stock: p.stock === null ? null : Number(p.stock) });
    });
    return true;
  }

  async function refreshProducts() {
    var ok = await loadProducts();
    if (!ok) return;
    if (state.view === 'sell' && $('#grid')) { renderChips(); renderGrid(); renderCart(); }
    if (state.view === 'inventory' && $('#invRows')) renderInvRows();
  }

  // ---------- SELL ----------
  function viewSell() {
    $('#view').innerHTML =
      '<div class="searchrow"><input id="search" type="search" placeholder="Search products…" value="' + esc(state.search) + '"></div>' +
      '<div id="chips" class="chips"></div><div id="grid" class="grid"></div>' +
      '<div class="cart"><h2>Cart</h2><div id="cartRows"></div>' +
      '<div class="kgline"><span>Total kg</span><span><span id="cartKg">0</span> kg</span></div>' +
      '<div class="total"><span>Total</span><span>KSH <span id="cartTotal">0.00</span></span></div>' +
      '<input id="custName" class="custname" placeholder="Customer name (optional)" maxlength="60" autocomplete="off" value="' + esc(state.customer) + '">' +
      '<div class="paymode"><label class="radio"><input type="radio" name="paymode" value="full"' + (state.payMode === 'full' ? ' checked' : '') + '> Paid in full</label>' +
      '<label class="radio"><input type="radio" name="paymode" value="part"' + (state.payMode === 'part' ? ' checked' : '') + '> Part payment (balance owed)</label></div>' +
      '<div id="partBox"' + (state.payMode === 'part' ? '' : ' hidden') + '>' +
      '<input id="paidNow" type="number" inputmode="decimal" min="0" step="any" placeholder="Amount paid now (0 if nothing yet)">' +
      '<div id="balOut" class="change"></div><div class="hint">The customer name above is needed. The balance is kept in the Owing tab until paid.</div></div>' +
      '<div class="paybox">' +
      '<label class="radio"><input type="radio" name="pay" value="cash"' + (state.pay === 'cash' ? ' checked' : '') + '> Cash</label>' +
      '<label class="radio"><input type="radio" name="pay" value="mpesa"' + (state.pay === 'mpesa' ? ' checked' : '') + '> M-Pesa</label></div>' +
      '<div id="cashBox"' + (state.pay === 'cash' && state.payMode === 'full' ? '' : ' hidden') + '>' +
      '<input id="cashIn" type="number" inputmode="decimal" min="0" step="any" placeholder="Cash received (optional)">' +
      '<div id="changeOut" class="change"></div></div>' +
      '<div id="mpesaBox"' + (state.pay === 'mpesa' ? '' : ' hidden') + '>' +
      '<input id="mpesaRef" placeholder="M-Pesa code, e.g. SJK4ABC123" autocapitalize="characters" autocomplete="off" maxlength="12">' +
      '<div class="hint">First confirm the payment arrived on the shop phone, then type the code from the SMS.</div></div>' +
      '<button id="checkoutBtn" class="checkout" data-action="checkout" disabled>Checkout</button></div>';
    renderChips(); renderGrid(); renderCart();
  }

  function renderChips() {
    var el = $('#chips'); if (!el) return;
    var seen = {}, cats = ['All'];
    state.products.forEach(function (p) { if (p.category && !seen[p.category]) { seen[p.category] = 1; cats.push(p.category); } });
    if (cats.indexOf(state.category) === -1) state.category = 'All';
    el.innerHTML = cats.map(function (c) {
      return '<button type="button" class="chip' + (c === state.category ? ' active' : '') + '" data-action="chip" data-c="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('');
  }

  function renderGrid() {
    var el = $('#grid'); if (!el) return;
    if (!state.products.length) {
      el.innerHTML = '<div class="empty">No products yet.' + (isAdmin() ? ' Add some in the Inventory tab.' : ' Ask the owner to add some.') + '</div>';
      return;
    }
    var q = state.search.trim().toLowerCase();
    var list = state.products.filter(function (p) {
      return (state.category === 'All' || p.category === state.category) && (!q || p.name.toLowerCase().indexOf(q) > -1);
    });
    if (!list.length) { el.innerHTML = '<div class="empty">No products found.</div>'; return; }
    el.innerHTML = list.map(function (p) {
      var out = hasStock(p) && p.stock <= 0;
      var st = out ? 'Out of stock' : (hasStock(p) ? 'Stock: ' + qtyFmt(p.stock) + ' ' + unitLabel(p.unit) : '');
      return '<button type="button" class="pcard" data-action="add" data-id="' + esc(p.id) + '"' + (out ? ' disabled' : '') + '>' +
        '<div class="nm">' + esc(p.name) + '</div>' +
        '<div class="pr">KSH ' + money(p.price) + ' /' + unitLabel(p.unit) + '</div>' +
        '<div class="st' + (isLow(p) ? ' low' : '') + '">' + esc(st) + '</div></button>';
    }).join('');
  }

  function stepFor(p) { return p.unit === 'kg' ? 0.5 : 1; }

  function setQty(id, q) {
    var p = byId(id); if (!p) return;
    q = round2(q);
    if (!(q > 0)) { delete state.cart[id]; return; }
    if (hasStock(p) && q > p.stock) {
      q = p.stock;
      toast('Only ' + qtyFmt(p.stock) + ' ' + unitLabel(p.unit) + ' of ' + p.name + ' in stock', 'err');
    }
    if (q > 0) state.cart[id] = q; else delete state.cart[id];
  }

  function cartTotal() {
    var t = 0;
    Object.keys(state.cart).forEach(function (id) {
      var p = byId(id); if (p) t += round2(p.price * state.cart[id]);
    });
    return round2(t);
  }

  function renderCart() {
    var rows = $('#cartRows'); if (!rows) return;
    Object.keys(state.cart).forEach(function (id) { if (!byId(id) || !(state.cart[id] > 0)) delete state.cart[id]; });
    var ids = Object.keys(state.cart);
    if (!ids.length) {
      rows.innerHTML = '<div class="empty">Cart is empty — tap a product to add it.</div>';
    } else {
      rows.innerHTML = ids.map(function (id) {
        var p = byId(id), q = state.cart[id];
        return '<div class="crow"><div class="nm">' + esc(p.name) + '<span class="u">KSH ' + money(p.price) + '/' + unitLabel(p.unit) + '</span></div>' +
          '<div class="qty"><button type="button" data-action="dec" data-id="' + esc(id) + '">−</button>' +
          '<input type="number" step="any" min="0" inputmode="decimal" value="' + qtyFmt(q) + '" data-action="setqty" data-id="' + esc(id) + '">' +
          '<button type="button" data-action="inc" data-id="' + esc(id) + '">+</button></div>' +
          '<div class="line-total">' + money(p.price * q) + '</div>' +
          '<button type="button" class="linkbtn danger" data-action="rm" data-id="' + esc(id) + '" aria-label="Remove">✕</button></div>';
      }).join('');
    }
    $('#cartTotal').textContent = money(cartTotal());
    var kg = 0; ids.forEach(function (id) { if (byId(id).unit !== 'pc') kg += state.cart[id]; });
    $('#cartKg').textContent = qtyFmt(kg);
    $('#checkoutBtn').disabled = !ids.length || state.busy;
    updateChange();
  }

  function syncPayBoxes() {
    var part = state.payMode === 'part';
    if ($('#cashBox')) $('#cashBox').hidden = !(state.pay === 'cash' && !part);
    if ($('#mpesaBox')) $('#mpesaBox').hidden = state.pay !== 'mpesa';
    if ($('#partBox')) $('#partBox').hidden = !part;
    updateChange();
  }

  function updateChange() {
    var bo = $('#balOut'), pn = $('#paidNow');
    if (bo && pn) {
      var t = cartTotal(), p = parseFloat(pn.value); if (!isFinite(p) || p < 0) p = 0;
      if (t <= 0) { bo.textContent = ''; bo.className = 'change'; }
      else if (p >= t) { bo.textContent = 'That covers the full total. Use "Paid in full" instead.'; bo.className = 'change bad'; }
      else { bo.textContent = 'Balance owed: KSH ' + money(t - p); bo.className = 'change warn'; }
    }
    var out = $('#changeOut'), inp = $('#cashIn'); if (!out || !inp) return;
    var total = cartTotal(), got = parseFloat(inp.value);
    if (!isFinite(got) || got <= 0 || total <= 0) { out.textContent = ''; out.className = 'change'; return; }
    if (got >= total) { out.textContent = 'Change: KSH ' + money(got - total); out.className = 'change ok'; }
    else { out.textContent = 'Short by KSH ' + money(total - got); out.className = 'change bad'; }
  }

  async function checkout() {
    var ids = Object.keys(state.cart).filter(function (id) { return state.cart[id] > 0 && byId(id); });
    if (!ids.length || state.busy) return;
    var total = cartTotal();
    var customer = (($('#custName') || {}).value || '').trim();
    var part = state.payMode === 'part', paid = null, tendered = null, ref = null;
    if (part) {
      var pn = parseFloat(($('#paidNow') || {}).value);
      paid = isFinite(pn) && pn > 0 ? round2(pn) : 0;
      if (!customer) { toast('Enter the customer\'s name so the balance can be tracked.', 'err'); return; }
      if (paid >= total) { toast('That covers the full total. Choose "Paid in full" instead.', 'err'); return; }
    }
    if (state.pay === 'mpesa' && (!part || paid > 0)) {
      ref = ($('#mpesaRef').value || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{8,12}$/.test(ref)) { toast('Enter the M-Pesa confirmation code from the SMS (letters and numbers only).', 'err'); return; }
    }
    if (!part && state.pay === 'cash') {
      var got = parseFloat(($('#cashIn') || {}).value);
      if (isFinite(got) && got > 0) {
        if (got < total) { toast('Cash received is less than the total. Check the amount, or choose "Part payment".', 'err'); return; }
        tendered = round2(got);
      }
    }
    var items = ids.map(function (id) { return { id: Number(id), qty: state.cart[id] }; });
    state.busy = true;
    var btn = $('#checkoutBtn'); btn.disabled = true; btn.textContent = 'Processing…';
    var base = { p_items: items, p_method: state.pay, p_mpesa_ref: ref };
    var res = await state.sb.rpc('complete_sale', Object.assign({}, base, { p_customer: customer || null, p_tendered: tendered, p_paid: paid }));
    if (res.error && /could not find the function|PGRST202/i.test(res.error.message + ' ' + (res.error.code || '')) && !part) {
      // database not upgraded yet: fall back to the older checkout versions
      res = await state.sb.rpc('complete_sale', Object.assign({}, base, { p_customer: customer || null, p_tendered: tendered }));
      if (res.error && /could not find the function|PGRST202/i.test(res.error.message + ' ' + (res.error.code || ''))) {
        res = await state.sb.rpc('complete_sale', base);
      }
    }
    state.busy = false;
    if (res.error) {
      toast(friendly(res.error), 'err');
      await refreshProducts();
      btn = $('#checkoutBtn'); if (btn) { btn.textContent = 'Checkout'; btn.disabled = !Object.keys(state.cart).length; }
      return;
    }
    state.cart = {}; state.customer = ''; state.payMode = 'full';
    await loadProducts();
    if (state.view === 'sell' && $('#grid')) viewSell();
    toast(part ? 'Sale recorded. Balance saved in Owing.' : 'Sale recorded ✓', 'ok');
    showReceipt(res.data);
  }

  // ---------- modal + receipt ----------
  function openModal(html) {
    $('#modalRoot').innerHTML = '<div class="overlay"><div class="modal">' + html + '</div></div>';
    document.body.classList.add('modal-open');
  }
  function closeModal() {
    var r = $('#modalRoot'); if (r) r.innerHTML = '';
    document.body.classList.remove('modal-open');
  }

  var XMAS_LINE = 'Merry Christmas & Happy New Year!';
  var NOTES = cfg.RECEIPT_NOTES || ['Thank you for shopping with us', 'Goods once sold are not returnable'];

  function sumKg(rows) {
    var t = 0; rows.forEach(function (r) { if (r.unit !== 'pc') t += Number(r.qty); }); return round2(t);
  }

  function receiptModel(s) {
    var items = (s.sale_items || []).slice().sort(function (a, b) { return a.id - b.id; });
    var total = Number(s.total);
    var tend = s.amount_tendered == null ? null : Number(s.amount_tendered);
    var change = tend != null && tend > total ? round2(tend - total) : 0;
    var method = s.payment_method === 'mpesa' ? 'M-Pesa' : 'Cash';
    var paidAmt = s.amount_paid == null ? total : Number(s.amount_paid);
    var owed = round2(Math.max(0, total - paidAmt));
    return { s: s, items: items, kg: sumKg(items), total: total, paid: paidAmt, owed: owed, tend: tend, change: change, method: method };
  }

  // The text version is for forwarding on WhatsApp/SMS. *stars* make bold and _underscores_ italics in WhatsApp.
  function receiptText(m) {
    var s = m.s, L = [], LINE = '━━━━━━━━━━━━━━━━━━';
    var d = new Date(s.created_at);
    var when = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' +
      d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    L.push('🧾 *' + STORE.toUpperCase() + '*');
    if (PHONE) L.push('📞 ' + PHONE);
    L.push(LINE);
    L.push('*Receipt #' + s.id + '*');
    L.push('📅 ' + when);
    if (s.customer_name) L.push('👤 Customer: ' + s.customer_name);
    if (s.cashier_name) L.push('🧑‍💼 Served by: ' + s.cashier_name);
    L.push(LINE);
    L.push('*ITEMS*');
    m.items.forEach(function (it, i) {
      L.push((i + 1) + '. *' + it.name + '*');
      L.push('     ' + qtyFmt(it.qty) + ' ' + unitLabel(it.unit) + ' × ' + money(it.price) + ' = *' + money(round2(it.price * it.qty)) + '*');
    });
    L.push(LINE);
    if (m.kg > 0) L.push('Total weight: ' + qtyFmt(m.kg) + ' kg');
    L.push('*TOTAL: KSH ' + money(m.total) + '*');
    L.push('Paid by: ' + m.method + (s.mpesa_ref ? ' (' + s.mpesa_ref + ')' : ''));
    if (m.owed > 0) {
      L.push('Paid so far: KSH ' + money(m.paid));
      L.push('⚠️ *BALANCE DUE: KSH ' + money(m.owed) + '*');
    } else {
      if (m.tend != null) { L.push('Cash received: KSH ' + money(m.tend)); L.push('Change: KSH ' + money(m.change)); }
      L.push('✅ *PAID IN FULL*');
    }
    L.push(LINE);
    if (xmasOn()) L.push('🎄 ' + XMAS_LINE);
    NOTES.forEach(function (n, i) { L.push(i === NOTES.length - 1 ? '_' + n + '_' : n + (i === 0 ? ' 🙏' : '')); });
    return L.join('\n');
  }

  async function showReceipt(id) {
    var res = await state.sb.from('sales').select('*, sale_items(*)').eq('id', id).maybeSingle();
    if (res.error || !res.data) { toast(res.error ? friendly(res.error) : 'Receipt not found', 'err'); return; }
    var m = receiptModel(res.data), s = m.s;
    state.lastReceipt = receiptText(m); state.lastModel = m;
    var d = new Date(s.created_at);
    function meta(k, v) { return '<div><span>' + k + '</span><b>' + esc(v) + '</b></div>'; }
    function srow(k, v, cls) { return '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td>' + k + '</td><td class="r">' + v + '</td></tr>'; }
    openModal(
      '<div id="receipt" class="receipt">' +
      '<div class="rhead"><h2>' + esc(STORE) + '</h2>' + (PHONE ? '<div class="tel">Tel: ' + esc(PHONE) + '</div>' : '') + '</div>' +
      '<div class="rmeta">' + meta('Receipt #', String(s.id)) +
        meta('Date', d.toLocaleDateString('en-KE') + ' ' + d.toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' })) +
        meta('Served by', s.cashier_name || '-') + '</div>' +
      '<div class="rbill"><div><span>Bill to</span><b>' + esc(s.customer_name || 'Walk-in customer') + '</b></div>' +
        '<div><span>Status</span><b class="paid' + (m.owed > 0 ? ' due' : '') + '">' + (m.owed > 0 ? 'BALANCE DUE' : 'PAID') + '</b></div></div>' +
      '<table class="rgrid"><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Amount</th></tr></thead><tbody>' +
      m.items.map(function (it) {
        return '<tr><td>' + esc(it.name) + '</td><td class="r">' + qtyFmt(it.qty) + ' ' + unitLabel(it.unit) + '</td><td class="r">' + money(it.price) +
          '</td><td class="r">' + money(round2(it.price * it.qty)) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<table class="rsum">' + (m.kg > 0 ? srow('Total kg', qtyFmt(m.kg) + ' kg', 'kgrow') : '') + srow('Sub total', money(m.total)) + srow('Total', 'KSH ' + money(m.total), 'grand') +
        srow('Paid by', esc(m.method) + (s.mpesa_ref ? ' (' + esc(s.mpesa_ref) + ')' : '')) +
        (m.owed > 0 ? srow('Paid so far', 'KSH ' + money(m.paid)) + srow('BALANCE DUE', 'KSH ' + money(m.owed), 'duerow')
          : (m.tend != null ? srow('Cash received', money(m.tend)) + srow('Change', money(m.change)) : '') + srow('Balance', 'KSH 0.00')) + '</table>' +
      '<div class="rfoot">' + (xmasOn() ? '<p class="xline">' + esc(XMAS_LINE) + '</p>' : '') + NOTES.map(function (n) { return '<p>' + esc(n) + '</p>'; }).join('') + '</div></div>' +
      '<div class="modalbtns noprint"><button class="btn" data-action="print">Print</button>' +
      '<button class="btn" data-action="share">Share</button>' +
      '<button class="btn ghost" data-action="closeModal">Close</button></div>' +
      '<div class="noprint sharetxt"><button class="linkbtn" data-action="shareText">Send as text instead</button></div>');
  }

  function shareText() {
    var text = state.lastReceipt || '';
    (async function () {
      try { if (navigator.share) { await navigator.share({ title: STORE + ' receipt', text: text }); return; } }
      catch (e) { if (e && e.name === 'AbortError') return; }
      window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
    })();
  }

  // Draws the receipt as a picture: same layout as the printed one (header, bill-to box, item grid, totals, footer).
  function receiptCanvas(m) {
    var s = m.s, SC = 2, W = 520, P = 22, BIG = 2600;
    var F = '-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
    var c = document.createElement('canvas'); c.width = W * SC; c.height = BIG * SC;
    var x = c.getContext('2d'); x.scale(SC, SC);
    function font(sz, b) { x.font = (b ? '700 ' : '400 ') + sz + 'px ' + F; }
    function text(t, px, py, sz, b, al, col) { font(sz, b); x.textAlign = al || 'left'; x.fillStyle = col || '#000'; x.textBaseline = 'alphabetic'; x.fillText(t, px, py); }
    function hline(py, w, dash) { x.strokeStyle = '#000'; x.lineWidth = w || 1; x.setLineDash(dash || []); x.beginPath(); x.moveTo(P, py); x.lineTo(W - P, py); x.stroke(); x.setLineDash([]); }
    function wrap(t, maxW, sz, b) {
      font(sz, b); var words = String(t).split(' '), lines = [], cur = '';
      words.forEach(function (w) { var test = cur ? cur + ' ' + w : w; if (x.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; } else cur = test; });
      if (cur) lines.push(cur); return lines;
    }
    x.fillStyle = '#fff'; x.fillRect(0, 0, W, BIG);
    var y = P;
    if (xmasOn()) {
      for (var sx = 0; sx < W; sx += 48) { x.fillStyle = '#b91c1c'; x.fillRect(sx, 0, 18, 8); x.fillStyle = '#166534'; x.fillRect(sx + 24, 0, 18, 8); }
      y += 8;
    }
    // header
    text(STORE, W / 2, y + 24, 27, true, 'center'); y += 34;
    if (PHONE) { text('Tel: ' + PHONE, W / 2, y + 14, 15, false, 'center'); y += 24; }
    y += 4; hline(y, 2.5); y += 20;
    // meta
    var d = new Date(s.created_at);
    var meta = [['Receipt #', String(s.id)],
      ['Date', d.toLocaleDateString('en-KE') + ' ' + d.toLocaleTimeString('en-KE', { hour: '2-digit', minute: '2-digit' })],
      ['Served by', s.cashier_name || '-']];
    meta.forEach(function (r) { text(r[0], P, y, 15, false, 'left', '#444'); text(r[1], W - P, y, 15, true, 'right'); y += 24; });
    y += 4;
    // bill to / status box
    x.strokeStyle = '#000'; x.lineWidth = 1.2; x.strokeRect(P, y, W - 2 * P, 62);
    text('Bill to', P + 10, y + 23, 15, false, 'left', '#444'); text(s.customer_name || 'Walk-in customer', W - P - 10, y + 23, 15, true, 'right');
    text('Status', P + 10, y + 49, 15, false, 'left', '#444');
    var due = m.owed > 0, label = due ? 'BALANCE DUE' : 'PAID';
    font(14, true); var lw = x.measureText(label).width + 18;
    if (due) { x.fillStyle = '#000'; x.fillRect(W - P - 10 - lw, y + 33, lw, 22); text(label, W - P - 10 - lw / 2, y + 49, 14, true, 'center', '#fff'); }
    else { x.strokeStyle = '#000'; x.strokeRect(W - P - 10 - lw, y + 33, lw, 22); text(label, W - P - 10 - lw / 2, y + 49, 14, true, 'center'); }
    y += 62 + 16;
    // item grid
    var IW = W - 2 * P, cw = [IW - 270, 80, 90, 100], cx = [P];
    cw.forEach(function (w, i) { cx.push(cx[i] + w); });
    function gridRow(cells, bold, fill) {
      var lines = wrap(cells[0], cw[0] - 12, 15, bold), h = lines.length * 19 + 11;
      if (fill) { x.fillStyle = fill; x.fillRect(P, y, IW, h); }
      x.strokeStyle = '#000'; x.lineWidth = 1;
      for (var i = 0; i < 4; i++) x.strokeRect(cx[i], y, cw[i], h);
      lines.forEach(function (ln, k) { text(ln, cx[0] + 6, y + 20 + k * 19, 15, bold, 'left'); });
      for (var j = 1; j < 4; j++) text(cells[j], cx[j] + cw[j] - 6, y + 20, 15, bold, 'right');
      y += h;
    }
    gridRow(['Item', 'Qty', 'Price', 'Amount'], true, '#eeeeee');
    m.items.forEach(function (it) { gridRow([it.name, qtyFmt(it.qty) + ' ' + unitLabel(it.unit), money(it.price), money(round2(it.price * it.qty))], false); });
    y += 10;
    // totals
    function srow(k, v, bold) { text(k, P, y + 16, 15, !!bold, 'left'); text(v, W - P, y + 16, 15, !!bold, 'right'); y += 24; }
    if (m.kg > 0) srow('Total kg', qtyFmt(m.kg) + ' kg', true);
    srow('Sub total', money(m.total));
    y += 2; hline(y, 2); text('Total', P, y + 25, 19, true, 'left'); text('KSH ' + money(m.total), W - P, y + 25, 19, true, 'right'); y += 36; hline(y, 2); y += 8;
    srow('Paid by', m.method + (s.mpesa_ref ? ' (' + s.mpesa_ref + ')' : ''));
    if (due) {
      srow('Paid so far', 'KSH ' + money(m.paid));
      y += 2; hline(y, 2); text('BALANCE DUE', P, y + 25, 18, true, 'left'); text('KSH ' + money(m.owed), W - P, y + 25, 18, true, 'right'); y += 36; hline(y, 2); y += 6;
    } else {
      if (m.tend != null) { srow('Cash received', money(m.tend)); srow('Change', money(m.change)); }
      srow('Balance', 'KSH 0.00');
    }
    // footer
    y += 8; hline(y, 1, [5, 4]); y += 24;
    if (xmasOn()) { text(XMAS_LINE, W / 2, y, 15, true, 'center'); y += 22; }
    NOTES.forEach(function (n) { text(n, W / 2, y, 14, false, 'center'); y += 21; });
    y += P - 6;
    var f = document.createElement('canvas'); f.width = W * SC; f.height = Math.ceil(y * SC);
    var fx = f.getContext('2d'); fx.drawImage(c, 0, 0);
    fx.scale(SC, SC); fx.strokeStyle = '#000'; fx.lineWidth = 1.5; fx.strokeRect(0.75, 0.75, W - 1.5, y - 1.5);
    return f;
  }

  async function shareReceipt() {
    var m = state.lastModel; if (!m) return;
    try {
      var blob = await new Promise(function (res) { receiptCanvas(m).toBlob(res, 'image/png'); });
      if (!blob) throw new Error('no image');
      var file = new File([blob], 'receipt-' + m.s.id + '.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: STORE + ' receipt #' + m.s.id });
        return;
      }
      // this phone/browser cannot share a picture directly: save it so it can be attached in WhatsApp
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      toast('Receipt picture saved. Attach it in WhatsApp.', 'ok');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      toast('Could not make the picture, sending as text instead.', 'err');
      shareText();
    }
  }

  // ---------- SALES ----------
  function rangeStart(r) {
    var d = new Date(); d.setHours(0, 0, 0, 0);
    if (r === 'today') return d;
    if (r === '7d') { d.setDate(d.getDate() - 6); return d; }
    if (r === '30d') { d.setDate(d.getDate() - 29); return d; }
    return null;
  }

  function viewSales() {
    var opts = [['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['all', 'Latest 300']];
    $('#view').innerHTML =
      '<div class="filters"><select id="salesRange">' + opts.map(function (o) {
        return '<option value="' + o[0] + '"' + (state.salesRange === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select></div><div id="salesSummary" class="summary"></div>' +
      '<div id="salesList"><div class="empty">Loading…</div></div>';
    loadSales();
  }

  async function loadSales() {
    var q = state.sb.from('sales').select('*, sale_items(*)').order('created_at', { ascending: false }).limit(300);
    var start = rangeStart(state.salesRange);
    if (start) q = q.gte('created_at', start.toISOString());
    var res = await q;
    var list = $('#salesList'); if (!list) return;
    if (res.error) { list.innerHTML = '<div class="empty">' + esc(friendly(res.error)) + '</div>'; return; }
    var sales = res.data || [];
    var total = 0, cash = 0, mpesa = 0, owed = 0;
    sales.forEach(function (s) {
      var t = Number(s.total), pd = s.amount_paid == null ? t : Number(s.amount_paid); total += t; owed += t - pd;
      if (s.payment_method === 'mpesa') mpesa += pd; else cash += pd;
    });
    $('#salesSummary').innerHTML =
      stat('Sales', String(sales.length)) + stat('Total', 'KSH ' + money(total)) +
      stat('Cash', 'KSH ' + money(cash)) + stat('M-Pesa', 'KSH ' + money(mpesa)) +
      (owed > 0.004 ? stat('Still owed', 'KSH ' + money(owed)) : '');
    if (!sales.length) { list.innerHTML = '<div class="empty">No sales in this period.</div>'; return; }
    list.innerHTML = sales.map(function (s) {
      var items = (s.sale_items || []).slice().sort(function (a, b) { return a.id - b.id; });
      return '<details class="sale"><summary><span>' + esc(new Date(s.created_at).toLocaleString('en-KE', { dateStyle: 'short', timeStyle: 'short' })) +
        '<span class="badge ' + (s.payment_method === 'mpesa' ? 'mpesa' : '') + '">' + (s.payment_method === 'mpesa' ? 'M-Pesa' : 'Cash') + '</span>' +
        (owedOf(s) > 0 ? '<span class="badge due">Owing</span>' : '') + '</span>' +
        '<b>KSH ' + money(s.total) + '</b></summary>' +
        (owedOf(s) > 0 ? '<div class="sub due">Owing KSH ' + money(owedOf(s)) + ' (paid ' + money(s.amount_paid) + ')</div>' : '') +
        ((s.customer_name ? '<div class="sub">Customer: ' + esc(s.customer_name) + '</div>' : '') + (isAdmin() && s.cashier_name ? '<div class="sub">Served by ' + esc(s.cashier_name) + (s.mpesa_ref ? ' · ' + esc(s.mpesa_ref) : '') + '</div>' : '')) +
        items.map(function (it) {
          return '<div class="row2"><span>' + esc(it.name) + ' × ' + qtyFmt(it.qty) + unitLabel(it.unit) + '</span><span>' + money(round2(it.price * it.qty)) + '</span></div>';
        }).join('') +
        '<button class="linkbtn" data-action="receipt" data-id="' + esc(s.id) + '">View receipt</button></details>';
    }).join('');
  }

  function owedOf(s) { return s.amount_paid == null ? 0 : round2(Math.max(0, Number(s.total) - Number(s.amount_paid))); }

  function stat(k, v) { return '<div class="stat"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>'; }

  // ---------- OWING (balances) ----------
  async function viewOwing() {
    $('#view').innerHTML = '<div class="empty">Loading…</div>';
    var res = await state.sb.from('sales').select('*').eq('status', 'owing').order('created_at', { ascending: true }).limit(500);
    var view = $('#view'); if (!view || state.view !== 'owing') return;
    if (res.error) { view.innerHTML = '<div class="empty">' + esc(friendly(res.error)) + '</div>'; return; }
    var rows = (res.data || []).filter(function (s) { return owedOf(s) > 0; });
    state.owing = rows;
    if (!rows.length) { view.innerHTML = '<div class="empty">Nobody owes anything right now. 🎉</div>'; return; }
    var groups = {}, order = [], grand = 0;
    rows.forEach(function (s) {
      var key = (s.customer_name || 'No name').trim().toLowerCase();
      if (!groups[key]) { groups[key] = { name: s.customer_name || 'No name', sales: [], owed: 0 }; order.push(key); }
      groups[key].sales.push(s); groups[key].owed += owedOf(s); grand += owedOf(s);
    });
    order.sort(function (a, b) { return groups[b].owed - groups[a].owed; });
    view.innerHTML = '<div class="summary">' + stat('Total owed', 'KSH ' + money(grand)) + stat('Customers', String(order.length)) + '</div>' +
      order.map(function (k) {
        var g = groups[k];
        return '<div class="card owegroup"><div class="row2"><b>' + esc(g.name) + '</b><b class="due">KSH ' + money(g.owed) + '</b></div>' +
          g.sales.map(function (s) {
            return '<div class="oweline"><div class="sub">#' + esc(s.id) + ' · ' + esc(new Date(s.created_at).toLocaleDateString('en-KE', { day: 'numeric', month: 'short' })) +
              ' · total ' + money(s.total) + ' · paid ' + money(s.amount_paid) + '</div>' +
              '<div class="oweact"><b>KSH ' + money(owedOf(s)) + '</b>' +
              '<button class="btn small" data-action="payBalance" data-id="' + esc(s.id) + '">Record payment</button>' +
              '<button class="linkbtn" data-action="receipt" data-id="' + esc(s.id) + '">Receipt</button></div></div>';
          }).join('') + '</div>';
      }).join('');
  }

  function payModal(s) {
    var bal = owedOf(s);
    openModal('<form id="payForm" data-id="' + esc(s.id) + '" data-bal="' + bal + '"><h2>Record payment — ' + esc(s.customer_name || 'Receipt #' + s.id) + '</h2>' +
      '<div class="hint" style="margin:-4px 0 12px">Receipt #' + esc(s.id) + ' · balance KSH ' + money(bal) + '</div>' +
      '<label>Amount received (KSH)<input name="amount" type="number" step="any" min="0" inputmode="decimal" required value="' + bal + '"></label>' +
      '<label>Paid by<select name="method"><option value="cash">Cash</option><option value="mpesa">M-Pesa</option></select></label>' +
      '<label id="payRefRow" hidden>M-Pesa code<input name="ref" maxlength="12" autocapitalize="characters" autocomplete="off" placeholder="e.g. SJK4ABC123"></label>' +
      '<div class="modalbtns"><button class="btn" type="submit">Save payment</button>' +
      '<button type="button" class="btn ghost" data-action="closeModal">Cancel</button></div></form>');
  }

  async function savePayment(form) {
    var fd = new FormData(form), amount = parseFloat(fd.get('amount')), method = fd.get('method');
    var ref = String(fd.get('ref') || '').trim().toUpperCase(), bal = parseFloat(form.dataset.bal);
    if (!isFinite(amount) || amount <= 0) { toast('Enter the amount received.', 'err'); return; }
    if (amount > bal + 0.001) { toast('That is more than the balance (KSH ' + money(bal) + ').', 'err'); return; }
    if (method === 'mpesa' && !/^[A-Z0-9]{8,12}$/.test(ref)) { toast('Enter the M-Pesa confirmation code from the SMS.', 'err'); return; }
    var btn = $('button[type="submit"]', form); btn.disabled = true;
    var res = await state.sb.rpc('record_payment', { p_sale_id: Number(form.dataset.id), p_amount: round2(amount), p_method: method, p_mpesa_ref: method === 'mpesa' ? ref : null });
    if (res.error) { toast(friendly(res.error), 'err'); btn.disabled = false; return; }
    closeModal();
    var left = Number(res.data);
    toast(left > 0 ? 'Payment saved. Balance left: KSH ' + money(left) : 'Fully paid ✓', 'ok');
    if (state.view === 'owing') viewOwing();
  }

  // ---------- INVENTORY (admin) ----------
  function viewInventory() {
    $('#view').innerHTML =
      '<div class="invbar"><input id="invSearch" type="search" placeholder="Search products…" value="' + esc(state.invSearch) + '">' +
      '<button class="btn" data-action="addProduct">+ Add</button></div><div id="invRows"></div>';
    renderInvRows();
    refreshProducts();
  }

  function renderInvRows() {
    var el = $('#invRows'); if (!el) return;
    var q = state.invSearch.trim().toLowerCase();
    var list = state.products.filter(function (p) {
      return !q || p.name.toLowerCase().indexOf(q) > -1 || (p.category || '').toLowerCase().indexOf(q) > -1;
    });
    if (!list.length) { el.innerHTML = '<div class="empty">No products found.</div>'; return; }
    el.innerHTML = list.map(function (p) {
      return '<div class="item"><div class="top"><span class="nm">' + esc(p.name) + '</span><b>KSH ' + money(p.price) + '/' + unitLabel(p.unit) + '</b></div>' +
        '<div class="meta' + (isLow(p) ? ' low' : '') + '">' + esc(p.category || 'No category') + ' · ' +
        (hasStock(p) ? 'Stock: ' + qtyFmt(p.stock) + ' ' + unitLabel(p.unit) + (isLow(p) ? ' (low)' : '') : 'Stock not tracked') + '</div>' +
        '<div class="acts"><button class="linkbtn" data-action="editProduct" data-id="' + esc(p.id) + '">Edit</button>' +
        '<button class="linkbtn" data-action="restock" data-id="' + esc(p.id) + '">+ Stock</button>' +
        '<button class="linkbtn danger" data-action="delProduct" data-id="' + esc(p.id) + '">Delete</button></div></div>';
    }).join('');
  }

  function productModal(p) {
    var seen = {}, cats = [];
    state.products.forEach(function (x) { if (x.category && !seen[x.category]) { seen[x.category] = 1; cats.push(x.category); } });
    openModal(
      '<form id="productForm" data-id="' + (p ? esc(p.id) : '') + '"><h2>' + (p ? 'Edit product' : 'Add product') + '</h2>' +
      '<label>Name<input name="name" required value="' + esc(p ? p.name : '') + '"></label>' +
      '<label>Category<input name="category" list="catlist" value="' + esc(p ? (p.category || '') : '') + '">' +
      '<datalist id="catlist">' + cats.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist></label>' +
      '<div class="two"><label>Price (KSH)<input name="price" type="number" step="0.01" min="0" inputmode="decimal" required value="' + (p ? esc(p.price) : '') + '"></label>' +
      '<label>Sold per<select name="unit"><option value="kg"' + (!p || p.unit !== 'pc' ? ' selected' : '') + '>kg</option>' +
      '<option value="pc"' + (p && p.unit === 'pc' ? ' selected' : '') + '>piece</option></select></label></div>' +
      '<label>Stock<input name="stock" type="number" step="0.01" min="0" inputmode="decimal" placeholder="Leave blank = don\'t track" value="' + (p && hasStock(p) ? esc(p.stock) : '') + '"></label>' +
      '<div class="modalbtns"><button class="btn" type="submit">Save</button>' +
      '<button type="button" class="btn ghost" data-action="closeModal">Cancel</button></div></form>');
  }

  async function saveProduct(form) {
    var fd = new FormData(form);
    var name = String(fd.get('name') || '').trim();
    var price = parseFloat(fd.get('price'));
    var unit = fd.get('unit') === 'pc' ? 'pc' : 'kg';
    var category = String(fd.get('category') || '').trim() || null;
    var stockRaw = String(fd.get('stock') || '').trim();
    var stock = stockRaw === '' ? null : parseFloat(stockRaw);
    if (!name) { toast('Enter a product name.', 'err'); return; }
    if (!isFinite(price) || price < 0) { toast('Enter a valid price.', 'err'); return; }
    if (stock !== null && (!isFinite(stock) || stock < 0)) { toast('Stock must be 0 or more (or blank).', 'err'); return; }
    var row = { name: name, price: price, unit: unit, category: category, stock: stock };
    var id = form.dataset.id;
    var btn = $('button[type="submit"]', form); btn.disabled = true;
    var res = id ? await state.sb.from('products').update(row).eq('id', id) : await state.sb.from('products').insert(row);
    if (res.error) { toast(friendly(res.error), 'err'); btn.disabled = false; return; }
    closeModal();
    toast(id ? 'Product updated ✓' : 'Product added ✓', 'ok');
    await refreshProducts();
  }

  function restockModal(p) {
    openModal(
      '<form id="restockForm" data-id="' + esc(p.id) + '"><h2>Add stock — ' + esc(p.name) + '</h2>' +
      '<div class="hint" style="margin:-4px 0 12px">' + (hasStock(p) ? 'In stock now: ' + qtyFmt(p.stock) + ' ' + unitLabel(p.unit) : 'Stock is not tracked yet — adding an amount starts tracking it.') + '</div>' +
      '<label>Amount to add (' + unitLabel(p.unit) + ')<input name="amount" type="number" step="any" inputmode="decimal" required placeholder="e.g. 50"></label>' +
      '<div class="hint">Use a minus sign to remove stock (spoilage, count correction).</div>' +
      '<div class="modalbtns"><button class="btn" type="submit">Save</button>' +
      '<button type="button" class="btn ghost" data-action="closeModal">Cancel</button></div></form>');
  }

  async function saveRestock(form) {
    var amount = parseFloat(new FormData(form).get('amount'));
    if (!isFinite(amount) || amount === 0) { toast('Enter an amount.', 'err'); return; }
    var btn = $('button[type="submit"]', form); btn.disabled = true;
    var res = await state.sb.rpc('adjust_stock', { p_product_id: Number(form.dataset.id), p_amount: amount });
    if (res.error) { toast(friendly(res.error), 'err'); btn.disabled = false; return; }
    closeModal();
    toast('Stock updated ✓', 'ok');
    await refreshProducts();
  }

  async function deleteProduct(id) {
    var p = byId(id); if (!p) return;
    if (!window.confirm('Delete "' + p.name + '"? Past sales keep their records.')) return;
    var res = await state.sb.from('products').delete().eq('id', id);
    if (res.error) { toast(friendly(res.error), 'err'); return; }
    toast('Product deleted', 'ok');
    await refreshProducts();
  }

  // ---------- DASHBOARD (admin) ----------
  async function viewDashboard() {
    $('#view').innerHTML = '<div class="empty">Loading…</div>';
    var start = rangeStart('7d');
    var results = await Promise.all([
      state.sb.from('sales').select('*, sale_items(name,qty,price,unit)')
        .gte('created_at', start.toISOString()).order('created_at', { ascending: false }).limit(1000),
      loadProducts(),
      state.sb.from('sales').select('total, amount_paid').eq('status', 'owing')
    ]);
    var oweRes = results[2], oweTotal = 0, oweN = 0;
    if (oweRes && !oweRes.error) (oweRes.data || []).forEach(function (o) { var b = Number(o.total) - Number(o.amount_paid || 0); if (b > 0) { oweTotal += b; oweN++; } });
    var res = results[0];
    var view = $('#view'); if (!view || state.view !== 'dashboard') return;
    if (res.error) { view.innerHTML = '<div class="empty">' + esc(friendly(res.error)) + '</div>'; return; }
    var sales = res.data || [];

    var days = [], byDay = {}, i, d;
    for (i = 0; i < 7; i++) {
      d = new Date(start); d.setDate(start.getDate() + i);
      days.push(d); byDay[dayKey(d)] = 0;
    }
    var todayKey = dayKey(new Date());
    var today = { n: 0, total: 0, cash: 0, mpesa: 0 };
    var top = {};
    sales.forEach(function (s) {
      var t = Number(s.total), k = dayKey(new Date(s.created_at));
      if (k in byDay) byDay[k] += t;
      if (k === todayKey) {
        today.n++; today.total += t;
        var pd = s.amount_paid == null ? t : Number(s.amount_paid);
        if (s.payment_method === 'mpesa') today.mpesa += pd; else today.cash += pd;
      }
      (s.sale_items || []).forEach(function (it) {
        var o = top[it.name] || (top[it.name] = { rev: 0, qty: 0, unit: it.unit });
        o.rev += Number(it.price) * Number(it.qty); o.qty += Number(it.qty);
      });
    });
    var max = Math.max.apply(null, days.map(function (x) { return byDay[dayKey(x)]; }).concat([1]));
    var topList = Object.keys(top).map(function (n) { return { name: n, rev: top[n].rev, qty: top[n].qty, unit: top[n].unit }; })
      .sort(function (a, b) { return b.rev - a.rev; }).slice(0, 5);
    var low = state.products.filter(isLow).sort(function (a, b) { return a.stock - b.stock; });
    var weekTotal = days.reduce(function (s, x) { return s + byDay[dayKey(x)]; }, 0);

    view.innerHTML =
      '<h3 style="margin-top:0">Today</h3><div class="summary">' +
      stat('Sales', String(today.n)) + stat('Total', 'KSH ' + money(today.total)) +
      stat('Cash', 'KSH ' + money(today.cash)) + stat('M-Pesa', 'KSH ' + money(today.mpesa)) + '</div>' +
      (oweN ? '<div class="card owebanner"><div class="row2"><span>Customers owe you (' + oweN + ' sale' + (oweN > 1 ? 's' : '') + ')</span><b class="due">KSH ' + money(oweTotal) + '</b></div></div>' : '') +
      '<h3>Last 7 days — KSH ' + money(weekTotal) + '</h3>' +
      '<div class="bars">' + days.map(function (x) {
        var v = byDay[dayKey(x)];
        return '<div class="barcol' + (dayKey(x) === todayKey ? ' today' : '') + '"><div class="bar" style="height:' + Math.round(v / max * 100) + '%" title="KSH ' + money(v) + '"></div></div>';
      }).join('') + '</div>' +
      '<div class="barlabels">' + days.map(function (x) {
        var v = byDay[dayKey(x)];
        return '<div>' + esc(x.toLocaleDateString('en-KE', { weekday: 'short' })) + '<b>' + (v >= 1000 ? Math.round(v / 100) / 10 + 'k' : Math.round(v)) + '</b></div>';
      }).join('') + '</div>' +
      '<h3>Top sellers (7 days)</h3><div class="card">' + (topList.length ? topList.map(function (t) {
        return '<div class="row2"><span>' + esc(t.name) + ' <span class="sub" style="color:var(--muted);font-size:12px">' + qtyFmt(t.qty) + unitLabel(t.unit) + '</span></span><b>KSH ' + money(t.rev) + '</b></div>';
      }).join('') : '<div class="empty">No sales yet.</div>') + '</div>' +
      '<h3>Low stock</h3><div class="card">' + (low.length ? low.map(function (p) {
        return '<div class="row2"><span>' + esc(p.name) + '</span><b style="color:var(--warn)">' + qtyFmt(p.stock) + ' ' + unitLabel(p.unit) + '</b></div>';
      }).join('') : '<div class="empty">Nothing running low (only items with tracked stock are checked).</div>') + '</div>';
  }

  // ---------- events ----------
  document.addEventListener('click', function (e) {
    var ov = e.target;
    if (ov.classList && ov.classList.contains('overlay')) { closeModal(); return; }
    var el = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!el) return;
    var a = el.dataset.action, id = el.dataset.id, cur;
    switch (a) {
      case 'nav':
        state.view = el.dataset.view; renderView(); break;
      case 'logout':
        state.sb.auth.signOut().then(function () { renderLogin(); }); break;
      case 'chip':
        state.category = el.dataset.c; renderChips(); renderGrid(); break;
      case 'add':
        cur = state.cart[id] || 0; setQty(id, cur + 1); renderCart(); break;
      case 'inc':
        cur = state.cart[id] || 0; setQty(id, cur + stepFor(byId(id))); renderCart(); break;
      case 'dec':
        cur = state.cart[id] || 0; setQty(id, cur - stepFor(byId(id))); renderCart(); break;
      case 'rm':
        delete state.cart[id]; renderCart(); break;
      case 'checkout':
        checkout(); break;
      case 'receipt':
        showReceipt(id); break;
      case 'payBalance':
        var sale = (state.owing || []).filter(function (x) { return String(x.id) === String(id); })[0];
        if (sale) payModal(sale); break;
      case 'theme':
        toggleTheme(); break;
      case 'print':
        window.print(); break;
      case 'share':
        shareReceipt(); break;
      case 'shareText':
        shareText(); break;
      case 'closeModal':
        closeModal(); break;
      case 'addProduct':
        productModal(null); break;
      case 'editProduct':
        productModal(byId(id)); break;
      case 'restock':
        restockModal(byId(id)); break;
      case 'delProduct':
        deleteProduct(id); break;
    }
  });

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'search') { state.search = t.value; renderGrid(); }
    else if (t.id === 'invSearch') { state.invSearch = t.value; renderInvRows(); }
    else if (t.id === 'cashIn' || t.id === 'paidNow') updateChange();
    else if (t.id === 'custName') state.customer = t.value;
    else if (t.id === 'mpesaRef') { t.value = t.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.name === 'pay') {
      state.pay = t.value; syncPayBoxes();
    } else if (t.name === 'paymode') {
      state.payMode = t.value; syncPayBoxes();
    } else if (t.name === 'method' && t.form && t.form.id === 'payForm') {
      $('#payRefRow').hidden = t.value !== 'mpesa';
    } else if (t.dataset && t.dataset.action === 'setqty') {
      setQty(t.dataset.id, parseFloat(t.value)); renderCart();
    } else if (t.id === 'salesRange') {
      state.salesRange = t.value;
      $('#salesList').innerHTML = '<div class="empty">Loading…</div>';
      loadSales();
    }
  });

  document.addEventListener('submit', function (e) {
    var f = e.target;
    e.preventDefault();
    if (f.id === 'loginForm') doLogin();
    else if (f.id === 'productForm') saveProduct(f);
    else if (f.id === 'restockForm') saveRestock(f);
    else if (f.id === 'payForm') savePayment(f);
  });

  applyTheme();
  boot();
})();
