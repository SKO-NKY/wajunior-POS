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

  var state = {
    sb: null, user: null, profile: null,
    products: [], cart: {},
    view: 'sell', category: 'All', search: '', pay: 'cash',
    invSearch: '', salesRange: 'today',
    busy: false, loginMsg: '', customer: ''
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
    var tabs = [['sell', 'Sell'], ['sales', 'Sales']];
    if (isAdmin()) tabs.push(['inventory', 'Inventory'], ['dashboard', 'Dashboard']);
    $('#app').innerHTML =
      '<header><div class="topline"><div><h1>' + esc(STORE) + '</h1>' +
      (PHONE ? '<div class="phone">📞 ' + esc(PHONE) + '</div>' : '') + '</div>' +
      '<div class="who">' + esc(state.profile.username || '') + (isAdmin() ? ' · admin' : '') +
      '<br><button class="linkbtn" data-action="logout">Log out</button></div></div>' +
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
      '<div class="total"><span>Total</span><span>KSH <span id="cartTotal">0.00</span></span></div>' +
      '<input id="custName" class="custname" placeholder="Customer name (optional)" maxlength="60" autocomplete="off" value="' + esc(state.customer) + '">' +
      '<div class="paybox">' +
      '<label class="radio"><input type="radio" name="pay" value="cash"' + (state.pay === 'cash' ? ' checked' : '') + '> Cash</label>' +
      '<label class="radio"><input type="radio" name="pay" value="mpesa"' + (state.pay === 'mpesa' ? ' checked' : '') + '> M-Pesa</label></div>' +
      '<div id="cashBox"' + (state.pay === 'cash' ? '' : ' hidden') + '>' +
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
    $('#checkoutBtn').disabled = !ids.length || state.busy;
    updateChange();
  }

  function updateChange() {
    var out = $('#changeOut'), inp = $('#cashIn'); if (!out || !inp) return;
    var total = cartTotal(), got = parseFloat(inp.value);
    if (!isFinite(got) || got <= 0 || total <= 0) { out.textContent = ''; out.className = 'change'; return; }
    if (got >= total) { out.textContent = 'Change: KSH ' + money(got - total); out.className = 'change ok'; }
    else { out.textContent = 'Short by KSH ' + money(total - got); out.className = 'change bad'; }
  }

  async function checkout() {
    var ids = Object.keys(state.cart).filter(function (id) { return state.cart[id] > 0 && byId(id); });
    if (!ids.length || state.busy) return;
    var ref = null;
    if (state.pay === 'mpesa') {
      ref = ($('#mpesaRef').value || '').trim().toUpperCase();
      if (!/^[A-Z0-9]{8,12}$/.test(ref)) { toast('Enter the M-Pesa confirmation code from the SMS (letters and numbers only).', 'err'); return; }
    }
    var tendered = null;
    if (state.pay === 'cash') {
      var got = parseFloat(($('#cashIn') || {}).value);
      if (isFinite(got) && got > 0) {
        if (got < cartTotal()) { toast('Cash received is less than the total. Check the amount.', 'err'); return; }
        tendered = round2(got);
      }
    }
    var customer = (($('#custName') || {}).value || '').trim();
    var items = ids.map(function (id) { return { id: Number(id), qty: state.cart[id] }; });
    state.busy = true;
    var btn = $('#checkoutBtn'); btn.disabled = true; btn.textContent = 'Processing…';
    var res = await state.sb.rpc('complete_sale', { p_items: items, p_method: state.pay, p_mpesa_ref: ref, p_customer: customer || null, p_tendered: tendered });
    if (res.error && /could not find the function|PGRST202/i.test(res.error.message + ' ' + (res.error.code || ''))) {
      // database not upgraded yet: fall back to the original 3-argument sale
      res = await state.sb.rpc('complete_sale', { p_items: items, p_method: state.pay, p_mpesa_ref: ref });
    }
    state.busy = false;
    if (res.error) {
      toast(friendly(res.error), 'err');
      await refreshProducts();
      btn = $('#checkoutBtn'); if (btn) { btn.textContent = 'Checkout'; btn.disabled = !Object.keys(state.cart).length; }
      return;
    }
    state.cart = {}; state.customer = '';
    var cashIn = $('#cashIn'); if (cashIn) cashIn.value = '';
    var mref = $('#mpesaRef'); if (mref) mref.value = '';
    var cn = $('#custName'); if (cn) cn.value = '';
    await loadProducts();
    if (state.view === 'sell' && $('#grid')) { renderChips(); renderGrid(); renderCart(); }
    btn = $('#checkoutBtn'); if (btn) btn.textContent = 'Checkout';
    toast('Sale recorded ✓', 'ok');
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

  var NOTES = cfg.RECEIPT_NOTES || ['Thank you for shopping with us', 'Goods once sold are not returnable'];

  function receiptModel(s) {
    var items = (s.sale_items || []).slice().sort(function (a, b) { return a.id - b.id; });
    var total = Number(s.total);
    var tend = s.amount_tendered == null ? null : Number(s.amount_tendered);
    var change = tend != null && tend > total ? round2(tend - total) : 0;
    var method = s.payment_method === 'mpesa' ? 'M-Pesa' : 'Cash';
    return { s: s, items: items, total: total, tend: tend, change: change, method: method };
  }

  function receiptText(m) {
    var s = m.s, L = [];
    L.push(STORE); if (PHONE) L.push('Tel: ' + PHONE);
    L.push('Receipt #' + s.id + '  ' + new Date(s.created_at).toLocaleString('en-KE'));
    if (s.cashier_name) L.push('Served by: ' + s.cashier_name);
    if (s.customer_name) L.push('Customer: ' + s.customer_name);
    L.push('------------------------');
    m.items.forEach(function (it) {
      L.push(it.name + '\n  ' + qtyFmt(it.qty) + unitLabel(it.unit) + ' x ' + money(it.price) + ' = ' + money(round2(it.price * it.qty)));
    });
    L.push('------------------------');
    L.push('TOTAL: KSH ' + money(m.total));
    L.push('Paid by ' + m.method + (s.mpesa_ref ? ' (' + s.mpesa_ref + ')' : ''));
    if (m.tend != null) { L.push('Cash received: KSH ' + money(m.tend)); L.push('Change: KSH ' + money(m.change)); }
    L.push('Balance: KSH 0.00');
    L.push(''); NOTES.forEach(function (n) { L.push(n); });
    return L.join('\n');
  }

  async function showReceipt(id) {
    var res = await state.sb.from('sales').select('*, sale_items(*)').eq('id', id).maybeSingle();
    if (res.error || !res.data) { toast(res.error ? friendly(res.error) : 'Receipt not found', 'err'); return; }
    var m = receiptModel(res.data), s = m.s;
    state.lastReceipt = receiptText(m);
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
        '<div><span>Status</span><b class="paid">PAID</b></div></div>' +
      '<table class="rgrid"><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Amount</th></tr></thead><tbody>' +
      m.items.map(function (it) {
        return '<tr><td>' + esc(it.name) + '</td><td class="r">' + qtyFmt(it.qty) + ' ' + unitLabel(it.unit) + '</td><td class="r">' + money(it.price) +
          '</td><td class="r">' + money(round2(it.price * it.qty)) + '</td></tr>';
      }).join('') + '</tbody></table>' +
      '<table class="rsum">' + srow('Sub total', money(m.total)) + srow('Total', 'KSH ' + money(m.total), 'grand') +
        srow('Paid by', esc(m.method) + (s.mpesa_ref ? ' (' + esc(s.mpesa_ref) + ')' : '')) +
        (m.tend != null ? srow('Cash received', money(m.tend)) + srow('Change', money(m.change)) : '') +
        srow('Balance', 'KSH 0.00') + '</table>' +
      '<div class="rfoot">' + NOTES.map(function (n) { return '<p>' + esc(n) + '</p>'; }).join('') + '</div></div>' +
      '<div class="modalbtns noprint"><button class="btn" data-action="print">Print</button>' +
      '<button class="btn" data-action="share">Share</button>' +
      '<button class="btn ghost" data-action="closeModal">Close</button></div>');
  }

  async function shareReceipt() {
    var text = state.lastReceipt || '';
    try {
      if (navigator.share) { await navigator.share({ title: STORE + ' receipt', text: text }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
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
    var total = 0, cash = 0, mpesa = 0;
    sales.forEach(function (s) {
      var t = Number(s.total); total += t;
      if (s.payment_method === 'mpesa') mpesa += t; else cash += t;
    });
    $('#salesSummary').innerHTML =
      stat('Sales', String(sales.length)) + stat('Total', 'KSH ' + money(total)) +
      stat('Cash', 'KSH ' + money(cash)) + stat('M-Pesa', 'KSH ' + money(mpesa));
    if (!sales.length) { list.innerHTML = '<div class="empty">No sales in this period.</div>'; return; }
    list.innerHTML = sales.map(function (s) {
      var items = (s.sale_items || []).slice().sort(function (a, b) { return a.id - b.id; });
      return '<details class="sale"><summary><span>' + esc(new Date(s.created_at).toLocaleString('en-KE', { dateStyle: 'short', timeStyle: 'short' })) +
        '<span class="badge ' + (s.payment_method === 'mpesa' ? 'mpesa' : '') + '">' + (s.payment_method === 'mpesa' ? 'M-Pesa' : 'Cash') + '</span></span>' +
        '<b>KSH ' + money(s.total) + '</b></summary>' +
        ((s.customer_name ? '<div class="sub">Customer: ' + esc(s.customer_name) + '</div>' : '') + (isAdmin() && s.cashier_name ? '<div class="sub">Served by ' + esc(s.cashier_name) + (s.mpesa_ref ? ' · ' + esc(s.mpesa_ref) : '') + '</div>' : '')) +
        items.map(function (it) {
          return '<div class="row2"><span>' + esc(it.name) + ' × ' + qtyFmt(it.qty) + unitLabel(it.unit) + '</span><span>' + money(round2(it.price * it.qty)) + '</span></div>';
        }).join('') +
        '<button class="linkbtn" data-action="receipt" data-id="' + esc(s.id) + '">View receipt</button></details>';
    }).join('');
  }

  function stat(k, v) { return '<div class="stat"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>'; }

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
      state.sb.from('sales').select('id,total,payment_method,created_at,sale_items(name,qty,price,unit)')
        .gte('created_at', start.toISOString()).order('created_at', { ascending: false }).limit(1000),
      loadProducts()
    ]);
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
        if (s.payment_method === 'mpesa') today.mpesa += t; else today.cash += t;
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
      case 'print':
        window.print(); break;
      case 'share':
        shareReceipt(); break;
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
    else if (t.id === 'cashIn') updateChange();
    else if (t.id === 'custName') state.customer = t.value;
    else if (t.id === 'mpesaRef') { t.value = t.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.name === 'pay') {
      state.pay = t.value;
      $('#cashBox').hidden = state.pay !== 'cash';
      $('#mpesaBox').hidden = state.pay !== 'mpesa';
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
  });

  boot();
})();
