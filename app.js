/* Daily Fruit Ops — front end. Plain JavaScript, no build step.
 * Talks to Supabase with the PUBLISHABLE key only; Row Level Security in the database decides
 * what each signed-in staff member can see and change. Never put a secret key in this repo. */
'use strict';

const APP_VERSION = '2026-12-01.5';

const sb = window.supabase.createClient(window.DFO_CONFIG.url, window.DFO_CONFIG.publishableKey, {
  auth: { flowType: 'implicit', persistSession: true, detectSessionInUrl: true },
});

// Invite / password-reset links land here with #...&type=invite|recovery. Read it before
// supabase-js clears the address bar.
const LINK_TYPE = new URLSearchParams(location.hash.replace(/^#/, '')).get('type');

const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
const FREQ_LABEL = { once: 'Once off', weekly: 'Weekly', fortnightly: 'Fortnightly' };
const TABS = [
  ['home', 'Dashboard'], ['schedule', 'Schedule'], ['orders', 'Orders'], ['customers', 'Customers'],
  ['products', 'Products'], ['vehicles', 'Vehicles'], ['staff', 'Staff', 'admin'],
];

const state = { session: null, me: null, branches: [], branchId: null, tab: 'home', date: null, focusVehicle: null };

// ------------------------------------------------------------------------------------------------
// Small helpers
// ------------------------------------------------------------------------------------------------
function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
const $app = () => document.getElementById('app');
function mount(node) { const a = $app(); a.replaceChildren(node); }
function loading(text) { return h('div', { class: 'loading' }, text || 'Loading…'); }
function toast(msg, bad) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = bad ? 'bad' : ''; t.style.display = 'block';
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.style.display = 'none'; }, bad ? 6000 : 2500);
}
function fail(err) { console.error(err); toast(err && err.message ? err.message : String(err), true); }
async function q(promise) { const { data, error } = await promise; if (error) throw error; return data; }
const money = (n) => 'R ' + Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const isoToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
function addDays(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function niceDate(iso) {
  return iso ? new Date(iso + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
}
const daysLabel = (arr) => (arr || []).map((d) => WEEKDAYS[d - 1][1]).join(', ');
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function isAdmin() { return !!(state.me && state.me.is_admin); }

function dialog(title, body, actions) {
  const dlg = h('dialog', {}, h('div', { class: 'dhead' }, title), h('div', { class: 'dbody' }, body),
    h('div', { class: 'dfoot' }, actions.map((a) => h('button', {
      class: a.class, onclick: async (e) => {
        if (!a.run) { dlg.close(); return; }
        e.target.disabled = true;
        try { if ((await a.run()) !== false) dlg.close(); } catch (err) { fail(err); } finally { e.target.disabled = false; }
      },
    }, a.label))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
  return dlg;
}
const logo = () => h('img', { class: 'logo', src: 'icons/daily-fruit-logo.png?v=1', alt: 'Daily Fruit' });
const field = (label, input) => h('label', { class: 'field' }, label, input);

// ------------------------------------------------------------------------------------------------
// Sign in
// ------------------------------------------------------------------------------------------------
function showLogin(message) {
  const email = h('input', { type: 'email', autocomplete: 'username', required: true });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button.primary'); btn.disabled = true;
    try {
      const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value });
      if (error) throw error;
    } catch (err) { fail(err); } finally { btn.disabled = false; }
  } },
  field('E-mail', email), field('Password', pw),
  h('button', { class: 'primary', type: 'submit' }, 'Sign in'),
  h('button', { class: 'link', type: 'button', onclick: async () => {
    if (!email.value.trim()) { toast('Type your e-mail first', true); return; }
    try {
      const { error } = await sb.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: location.origin + location.pathname });
      if (error) throw error;
      toast('Check your e-mail for a link to set a new password.');
    } catch (err) { fail(err); }
  } }, 'Forgot password?'));
  mount(h('div', { class: 'login' }, logo(), h('h2', {}, 'Trays'), message ? h('p', { class: 'note' }, message) : null, form,
    h('p', { class: 'muted', style: 'font-size:12px;margin-top:18px;text-align:center' }, 'Version ' + APP_VERSION)));
}

function showSetPassword() {
  const pw = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const pw2 = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, required: true });
  const form = h('form', { class: 'stack', onsubmit: async (e) => {
    e.preventDefault();
    if (pw.value !== pw2.value) { toast('The two passwords are different', true); return; }
    try {
      const { error } = await sb.auth.updateUser({ password: pw.value });
      if (error) throw error;
      toast('Password saved.');
      history.replaceState(null, '', location.pathname);
      await start();
    } catch (err) { fail(err); }
  } }, field('New password (at least 8 characters)', pw), field('Type it again', pw2),
  h('button', { class: 'primary', type: 'submit' }, 'Save password'));
  mount(h('div', { class: 'login' }, logo(), h('h1', {}, 'Set your password'), form));
}

// ------------------------------------------------------------------------------------------------
// Shell
// ------------------------------------------------------------------------------------------------
async function start() {
  const { data } = await sb.auth.getSession();
  state.session = data.session;
  if (!state.session) { showLogin(); return; }
  mount(loading());
  try {
    const uid = state.session.user.id;
    state.me = (await q(sb.from('staff').select('*').eq('user_id', uid).maybeSingle())) || null;
    if (!state.me || !state.me.active) {
      mount(h('div', { class: 'login' }, logo(), h('h1', {}, 'No access yet'),
        h('p', {}, 'You are signed in as ', h('b', {}, state.session.user.email), ', but an admin has not given you access yet.'),
        h('button', { onclick: () => sb.auth.signOut() }, 'Sign out')));
      return;
    }
    state.branches = await q(sb.from('branches').select('id,code,name').order('id'));
    const saved = Number(localStorage.getItem('dfo.branch'));
    state.branchId = (state.branches.find((b) => b.id === saved) || state.branches[0] || {}).id;
    state.tab = 'home';   // the dashboard is always the landing page
    renderShell();
  } catch (err) { fail(err); showLogin('Could not load your access: ' + (err.message || err)); }
}

function renderShell() {
  const branchSel = state.branches.length > 1
    ? h('select', { onchange: (e) => { state.branchId = Number(e.target.value); localStorage.setItem('dfo.branch', state.branchId); renderTab(); } },
      state.branches.map((b) => h('option', { value: b.id, selected: b.id === state.branchId }, b.name)))
    : h('span', {}, (state.branches[0] || {}).name || '');
  const nav = h('nav', {}, TABS.filter((t) => !t[2] || isAdmin()).map(([key, label]) =>
    h('button', { class: state.tab === key ? 'active' : '', 'data-tab': key, onclick: () => {
goTab(key); } }, label)));
  const main = h('main', { id: 'main' });
  mount(h('div', {}, h('header', {}, h('div', { class: 'brand' }, h('img', { src: 'icons/daily-fruit-logo.png?v=1', alt: 'Daily Fruit' }), 'Trays'), branchSel, nav,
    h('div', { class: 'who' }, h('span', { class: 'hide-sm' }, state.me.full_name), h('button', { onclick: () => sb.auth.signOut() }, 'Sign out'))), main));
  renderTab();
}

// Switch tab from code (tiles, links) the same way the menu does.
function goTab(key) {
  state.tab = key;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === key));
  window.scrollTo(0, 0);
  renderTab();
}
// Open the schedule on a day (optionally scrolled to one vehicle's run).
function openDay(iso, vehicleKey) { state.date = iso; state.focusVehicle = vehicleKey || null; goTab('schedule'); }

function renderTab() {
  const main = document.getElementById('main');
  if (!main) return;
  const view = { home: viewHome, schedule: viewSchedule, orders: viewOrders, customers: viewCustomers, products: viewProducts,
    vehicles: viewVehicles, staff: viewStaff }[state.tab] || viewHome;
  main.replaceChildren(loading());
  Promise.resolve(view(main)).catch((err) => { fail(err); main.replaceChildren(h('div', { class: 'empty' }, 'Could not load: ' + (err.message || err))); });
}

// ------------------------------------------------------------------------------------------------
// Schedule (one day)
// ------------------------------------------------------------------------------------------------
async function viewSchedule(main) {
  if (!state.date) state.date = addDays(isoToday(), 1);
  const dateIn = h('input', { type: 'date', value: state.date, onchange: (e) => { state.date = e.target.value; renderTab(); } });
  const go = (n) => { state.date = addDays(state.date, n); renderTab(); };
  const [rows, needs, vehicles] = await Promise.all([
    q(sb.from('schedule_view').select('*').eq('branch_id', state.branchId).eq('delivery_date', state.date)
      .order('vehicle_number', { nullsFirst: false }).order('route_seq', { nullsFirst: false }).order('company_name').range(0, 4999)),
    q(sb.from('fruit_needs').select('item_name,quantity').eq('branch_id', state.branchId).eq('delivery_date', state.date).order('item_name')),
    q(sb.from('vehicles').select('id,number,name').eq('branch_id', state.branchId).eq('active', true).order('number')),
  ]);
  const live = rows.filter((r) => r.status === 'scheduled');
  const groups = new Map();
  for (const r of rows) {
    const key = vehicleKey(r);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const table = (list) => deliveryTable(list, vehicles, { seq: true });
  const toList = () => (main.querySelector('.panel[data-veh]') || main).scrollIntoView({ behavior: 'smooth' });
  const noVeh = live.filter((r) => !r.vehicle_id);
  main.replaceChildren(
    h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Deliveries'), h('button', { onclick: () => go(-1) }, '‹'), dateIn,
      h('button', { onclick: () => go(1) }, '›'), h('button', { onclick: () => { state.date = isoToday(); renderTab(); } }, 'Today'),
      h('span', { class: 'muted' }, niceDate(state.date))),
    h('div', { class: 'tiles' },
      tile('Deliveries', live.length, toList), tile('Trays / units', live.reduce((s, r) => s + r.quantity, 0), toList),
      tile('Value', money(live.reduce((s, r) => s + Number(r.amount), 0)), toList),
      tile('Locations', new Set(live.map((r) => r.location_id)).size, () => locationsDialog(live, state.date)),
      tile('No vehicle', noVeh.length, () => deliveriesDialog(`No vehicle — ${niceDate(state.date)}`, noVeh, vehicles), noVeh.length ? 'warn' : ''),
      tile('Skipped', rows.length - live.length, () => deliveriesDialog(`Skipped — ${niceDate(state.date)}`, rows.filter((r) => r.status === 'skipped'), vehicles))),
    h('div', { class: 'cols' },
      h('div', {}, rows.length ? [...groups].map(([name, list]) => h('div', { class: 'panel', 'data-veh': name },
        h('div', { class: 'head' }, name, h('span', { class: 'muted' }, `${list.filter((r) => r.status === 'scheduled').length} deliveries`),
          h('span', { class: 'spacer' }), h('button', { onclick: () => moveRun(name, list, vehicles) }, name === 'No vehicle assigned' ? 'Assign all…' : 'Move run…')), table(list)))
        : h('div', { class: 'panel' }, h('div', { class: 'empty' }, 'No deliveries on this day.'))),
      h('div', { class: 'panel' }, h('div', { class: 'head' }, 'Fruit needed'),
        needs.length ? h('table', {}, h('tbody', {}, needs.map((n) => h('tr', {}, h('td', {}, n.item_name), h('td', { class: 'num' }, n.quantity)))))
          : h('div', { class: 'empty' }, 'Nothing to pack.'))));
  if (state.focusVehicle) {
    const want = state.focusVehicle; state.focusVehicle = null;
    const el = [...main.querySelectorAll('.panel[data-veh]')].find((p) => p.dataset.veh === want);
    if (el) requestAnimationFrame(() => el.scrollIntoView({ block: 'start' }));
  }
}
// A stat tile; with onClick it opens the records behind the number (Shane's rule: every tile is clickable).
const tile = (label, value, onClick, cls) => h('div', { class: 'tile' + (onClick ? ' click' : '') + (cls ? ' ' + cls : ''),
  onclick: onClick || null, role: onClick ? 'button' : null, tabindex: onClick ? 0 : null,
  onkeydown: onClick ? (e) => { if (e.key === 'Enter') onClick(); } : null },
h('div', { class: 'label' }, label), h('div', { class: 'value' }, value));
const vehicleKey = (r) => (r.vehicle_id ? `(${r.vehicle_number}) ${r.vehicle_name}` : 'No vehicle assigned');

// Deliveries as a table; on a phone the location and notes fold under the customer.
function deliveryTable(list, vehicles, opt) {
  const o = opt || {};
  return h('table', {}, h('thead', {}, h('tr', {}, o.seq ? h('th', { class: 'num' }, '#') : null, o.date ? h('th', {}, 'Day') : null,
    h('th', {}, 'Customer'), h('th', { class: 'hide-sm' }, 'Location'), h('th', {}, 'Product'), h('th', { class: 'num' }, 'Qty'),
    h('th', { class: 'num hide-sm' }, 'Amount'), h('th', { class: 'hide-sm' }, 'Notes'))),
  h('tbody', {}, list.map((r) => h('tr', { class: 'click' + (r.status === 'skipped' ? ' skipped' : ''), onclick: () => editDelivery(r, vehicles) },
    o.seq ? h('td', { class: 'num muted' }, r.route_seq ?? '') : null, o.date ? h('td', {}, niceDate(r.delivery_date)) : null,
    h('td', {}, r.company_name, h('div', { class: 'muted show-sm' }, r.location_name), r.notes ? h('div', { class: 'muted show-sm' }, '📝 ', r.notes) : null),
    h('td', { class: 'hide-sm' }, r.location_name, h('div', { class: 'muted' }, r.location_address)),
    h('td', {}, r.product_name, r.is_manual ? h('span', { class: 'badge manual', title: 'Changed by hand' }, 'changed') : null),
    h('td', { class: 'num' }, r.quantity), h('td', { class: 'num hide-sm' }, money(r.amount)), h('td', { class: 'hide-sm' }, r.notes || '')))));
}
// A list of deliveries in a window; tapping one opens it for editing.
function deliveriesDialog(title, list, vehicles) {
  const dlg = dialog(title, list.length ? h('div', { class: 'dlist', onclick: () => dlg.close() }, deliveryTable(list, vehicles, { seq: true }))
    : h('div', { class: 'empty' }, 'None.'), [{ label: 'Close' }]);
  dlg.classList.add('wide');
}
function locationsDialog(live, iso) {
  const by = new Map();
  for (const r of live) {
    const k = r.location_id;
    if (!by.has(k)) by.set(k, { company: r.company_name, location: r.location_name, address: r.location_address, veh: vehicleKey(r), n: 0, trays: 0 });
    const x = by.get(k); x.n++; x.trays += r.quantity;
  }
  const list = [...by.values()].sort((a, b) => a.company.localeCompare(b.company));
  const dlg = dialog(`Locations — ${niceDate(iso)}`, h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Customer'),
    h('th', {}, 'Vehicle'), h('th', { class: 'num' }, 'Trays'))), h('tbody', {}, list.map((x) => h('tr', { class: 'click', onclick: () => { dlg.close(); openDay(iso, x.veh); } },
    h('td', {}, x.company, h('div', { class: 'muted' }, x.location)), h('td', {}, x.veh), h('td', { class: 'num' }, x.trays)))))), [{ label: 'Close' }]);
  dlg.classList.add('wide');
}

// ------------------------------------------------------------------------------------------------
// Dashboard (landing page)
// ------------------------------------------------------------------------------------------------
async function viewHome(main) {
  const today = isoToday();
  const tomorrow = addDays(today, 1);
  const weekEnd = addDays(today, 6);
  const monthStart = today.slice(0, 8) + '01';
  const monthEnd = addDays(addDays(monthStart, 32).slice(0, 8) + '01', -1);
  const until = monthEnd > addDays(today, 7) ? monthEnd : addDays(today, 7);
  const b = state.branchId;
  const [totals, rows, needs, vehicles, lines] = await Promise.all([
    q(sb.from('daily_totals').select('*').eq('branch_id', b).gte('delivery_date', monthStart).lte('delivery_date', until).order('delivery_date')),
    q(sb.from('schedule_view').select('*').eq('branch_id', b).gte('delivery_date', today).lte('delivery_date', tomorrow)
      .order('vehicle_number', { nullsFirst: false }).order('route_seq', { nullsFirst: false }).order('company_name').range(0, 4999)),
    q(sb.from('fruit_needs').select('item_name,quantity').eq('branch_id', b).eq('delivery_date', tomorrow).order('quantity', { ascending: false })),
    q(sb.from('vehicles').select('id,number,name').eq('branch_id', b).eq('active', true).order('number')),
    q(sb.from('order_lines_view').select('*').eq('branch_id', b)
      .or(`and(start_date.gte.${today},start_date.lte.${weekEnd}),and(end_date.gte.${today},end_date.lte.${weekEnd})`)
      .order('start_date').range(0, 1999)),
  ]);
  const tot = new Map(totals.map((t) => [t.delivery_date, t]));
  const blank = { deliveries: 0, trays: 0, value: 0, skipped: 0, no_vehicle: 0, locations: 0, vehicles: 0 };
  const dayTot = (d) => tot.get(d) || blank;

  // Today / tomorrow: tiles + the runs per vehicle.
  const dayCard = (iso, label) => {
    const all = rows.filter((r) => r.delivery_date === iso);
    const live = all.filter((r) => r.status === 'scheduled');
    const noVeh = live.filter((r) => !r.vehicle_id);
    const skipped = all.filter((r) => r.status === 'skipped');
    const runs = new Map();
    for (const r of live) {
      const k = vehicleKey(r);
      if (!runs.has(k)) runs.set(k, { stops: new Set(), trays: 0, n: 0, none: !r.vehicle_id, num: Number(r.vehicle_number) || 0 });
      const x = runs.get(k); x.stops.add(r.location_id); x.trays += r.quantity; x.n++;
    }
    return h('div', { class: 'panel' },
      h('div', { class: 'head' }, label, h('span', { class: 'muted' }, niceDate(iso)), h('span', { class: 'spacer' }),
        h('button', { onclick: () => openDay(iso) }, 'Open schedule ›')),
      h('div', { class: 'tiles in-panel' },
        tile('Deliveries', live.length, () => openDay(iso)),
        tile('Trays / units', live.reduce((s, r) => s + r.quantity, 0), () => openDay(iso)),
        tile('Value', money(live.reduce((s, r) => s + Number(r.amount), 0)), () => openDay(iso)),
        tile('Locations', new Set(live.map((r) => r.location_id)).size, () => locationsDialog(live, iso)),
        tile('No vehicle', noVeh.length, () => deliveriesDialog(`No vehicle — ${niceDate(iso)}`, noVeh, vehicles), noVeh.length ? 'warn' : ''),
        tile('Skipped', skipped.length, () => deliveriesDialog(`Skipped — ${niceDate(iso)}`, skipped, vehicles))),
      runs.size ? h('details', { class: 'runs', open: window.innerWidth > 700 },
        h('summary', {}, `Runs per vehicle (${runs.size})`),
        h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Vehicle'), h('th', { class: 'num' }, 'Stops'), h('th', { class: 'num' }, 'Trays'))),
          h('tbody', {}, [...runs].sort((a, b2) => (a[1].none ? -1 : a[1].num) - (b2[1].none ? -1 : b2[1].num)).map(([k, x]) =>
            h('tr', { class: 'click' + (x.none ? ' warnrow' : ''), onclick: () => openDay(iso, k) },
              h('td', {}, k), h('td', { class: 'num' }, x.stops.size), h('td', { class: 'num' }, x.trays))))))
        : h('div', { class: 'empty' }, 'No deliveries.'));
  };

  // Next 7 days.
  const week = [];
  for (let i = 0; i < 7; i++) week.push(addDays(today, i));
  const weekPanel = h('div', { class: 'panel' }, h('div', { class: 'head' }, 'Next 7 days'),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', { class: 'num' }, 'Deliveries'), h('th', { class: 'num' }, 'Trays'),
      h('th', { class: 'num hide-sm' }, 'Value'), h('th', { class: 'num' }, 'No vehicle'))),
    h('tbody', {}, week.map((d) => { const t = dayTot(d); return h('tr', { class: 'click', onclick: () => openDay(d) },
      h('td', {}, niceDate(d)), h('td', { class: 'num' }, t.deliveries), h('td', { class: 'num' }, t.trays),
      h('td', { class: 'num hide-sm' }, money(t.value)), h('td', { class: 'num' + (t.no_vehicle ? ' warntext' : '') }, t.no_vehicle || '')); }))));

  // This month.
  const monthDays = totals.filter((t) => t.delivery_date >= monthStart && t.delivery_date <= monthEnd);
  const sum = (list, k) => list.reduce((s, t) => s + Number(t[k]), 0);
  const done = monthDays.filter((t) => t.delivery_date < today);
  const ahead = monthDays.filter((t) => t.delivery_date >= today);
  const monthName = new Date(monthStart + 'T12:00:00Z').toLocaleDateString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const monthDialog = (title, list) => {
    const dlg = dialog(title, list.length ? h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Day'),
      h('th', { class: 'num' }, 'Deliveries'), h('th', { class: 'num' }, 'Trays'), h('th', { class: 'num' }, 'Value'))),
    h('tbody', {}, list.map((t) => h('tr', { class: 'click', onclick: () => { dlg.close(); openDay(t.delivery_date); } },
      h('td', {}, niceDate(t.delivery_date)), h('td', { class: 'num' }, t.deliveries), h('td', { class: 'num' }, t.trays), h('td', { class: 'num' }, money(t.value))))),
    h('tfoot', {}, h('tr', {}, h('th', {}, 'Total'), h('th', { class: 'num' }, sum(list, 'deliveries')), h('th', { class: 'num' }, sum(list, 'trays')),
      h('th', { class: 'num' }, money(sum(list, 'value'))))))) : h('div', { class: 'empty' }, 'No deliveries.'), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const monthPanel = h('div', { class: 'panel' }, h('div', { class: 'head' }, monthName),
    h('div', { class: 'tiles in-panel' },
      tile('Delivered so far', money(sum(done, 'value')), () => monthDialog(`${monthName}: delivered so far`, done)),
      tile('Still to deliver', money(sum(ahead, 'value')), () => monthDialog(`${monthName}: still to deliver`, ahead)),
      tile('Month total', money(sum(monthDays, 'value')), () => monthDialog(`${monthName}: every day`, monthDays)),
      tile('Trays this month', sum(monthDays, 'trays'), () => monthDialog(`${monthName}: every day`, monthDays))),
    h('div', { class: 'muted pad' }, 'Scheduled deliveries (skipped days left out), at the price on each delivery.'));

  // Orders starting / ending in the next 7 days.
  const starting = lines.filter((l) => l.start_date >= today && l.start_date <= weekEnd && l.frequency !== 'once');
  const onceOff = lines.filter((l) => l.start_date >= today && l.start_date <= weekEnd && l.frequency === 'once');
  const ending = lines.filter((l) => l.end_date && l.end_date >= today && l.end_date <= weekEnd && l.frequency !== 'once');
  const linesDialog = (title, list, dateKey) => {
    const dlg = dialog(title, list.length ? h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, dateKey === 'end_date' ? 'Last day' : 'From'),
      h('th', {}, 'Customer'), h('th', {}, 'Product'), h('th', { class: 'num' }, 'Qty'), h('th', { class: 'hide-sm' }, 'How often'))),
    h('tbody', {}, [...list].sort((a, b2) => String(a[dateKey]).localeCompare(String(b2[dateKey]))).map((r) => h('tr', { class: 'click',
      onclick: () => { dlg.close(); editLine(r, async () => renderTab()); } },
    h('td', {}, niceDate(r[dateKey])), h('td', {}, r.company_name, h('div', { class: 'muted' }, r.location_name)), h('td', {}, r.product_name),
    h('td', { class: 'num' }, r.quantity), h('td', { class: 'hide-sm' }, FREQ_LABEL[r.frequency], r.frequency !== 'once' ? h('div', { class: 'muted' }, daysLabel(r.weekdays)) : null))))))
      : h('div', { class: 'empty' }, 'None.'), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const ordersPanel = h('div', { class: 'panel' }, h('div', { class: 'head' }, 'Orders, next 7 days'),
    h('div', { class: 'tiles in-panel' },
      tile('Regular orders starting', starting.length, () => linesDialog('Regular orders starting in the next 7 days', starting, 'start_date')),
      tile('Regular orders ending', ending.length, () => linesDialog('Regular orders ending in the next 7 days', ending, 'end_date'), ending.length ? 'warn' : ''),
      tile('Once-off orders', onceOff.length, () => linesDialog('Once-off orders in the next 7 days', onceOff, 'start_date'))));

  // Fruit needed tomorrow (biggest first).
  const fruitPanel = h('div', { class: 'panel' }, h('div', { class: 'head' }, 'Fruit needed tomorrow', h('span', { class: 'spacer' }),
    h('button', { onclick: () => openDay(tomorrow) }, 'Open ›')),
  needs.length ? h('table', {}, h('tbody', {}, needs.map((n) => h('tr', { class: 'click', onclick: () => openDay(tomorrow) },
    h('td', {}, n.item_name), h('td', { class: 'num' }, n.quantity))))) : h('div', { class: 'empty' }, 'Nothing to pack.'));

  main.replaceChildren(
    h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Dashboard'), h('span', { class: 'muted' }, niceDate(today)), h('span', { class: 'spacer' }),
      h('button', { onclick: () => renderTab() }, '↻ Refresh')),
    h('div', { class: 'cols' },
      h('div', {}, dayCard(today, 'Today'), dayCard(tomorrow, 'Tomorrow'), weekPanel, monthPanel, ordersPanel),
      h('div', {}, fruitPanel)));
}

function editDelivery(r, vehicles) {
  const qty = h('input', { type: 'number', min: 1, value: r.quantity });
  const veh = h('select', {}, h('option', { value: '' }, '— none —'),
    vehicles.map((v) => h('option', { value: v.id, selected: v.id === r.vehicle_id }, `(${v.number}) ${v.name}`)));
  const seq = h('input', { type: 'number', min: 0, value: r.route_seq ?? '' });
  const notes = h('textarea', { rows: 2 }, r.notes || '');
  const dayName = WEEKDAYS[(new Date(r.delivery_date + 'T12:00:00Z').getUTCDay() + 6) % 7][1];
  const scope = h('select', {}, h('option', { value: 'day' }, 'This day only'),
    h('option', { value: 'weekday' }, `This day and every later ${dayName}`),
    h('option', { value: 'all' }, 'This day and every later delivery'));
  const scopeRow = field('Vehicle / stop # change applies to', scope);
  const showScope = () => { scopeRow.style.display = (veh.value !== String(r.vehicle_id ?? '') || seq.value !== String(r.route_seq ?? '')) ? '' : 'none'; };
  veh.addEventListener('change', showScope); seq.addEventListener('input', showScope); showScope();
  const skipped = r.status === 'skipped';
  const invoiced = r.invoicing_status === 'invoiced';
  dialog(`${r.company_name} — ${niceDate(r.delivery_date)}`,
    h('div', { class: 'stack', style: 'display:grid;gap:10px' },
      h('div', {}, h('b', {}, r.product_name), ' for ', r.location_name),
      invoiced ? h('div', { class: 'note' }, 'Already invoiced: quantity cannot change.') : null,
      h('div', { class: 'grid2' }, field('Quantity', qty), field('Stop # on the run', seq)),
      field('Vehicle', veh), scopeRow, field('Notes', notes),
      h('div', { class: 'muted' }, 'Quantity, notes and skips apply to this day only and are kept if the order is edited later. ' +
        'A vehicle move for later days applies to every product this customer gets at this location, and new weeks follow it.')),
    [
      { label: skipped ? 'Deliver after all' : 'Skip this day', class: 'danger', run: async () => {
        await q(sb.from('deliveries').update({ status: skipped ? 'scheduled' : 'skipped' }).eq('id', r.id));
        toast(skipped ? 'Delivery restored' : 'Day skipped'); renderTab();
      } },
      { label: 'Cancel' },
      { label: 'Save', class: 'primary', run: async () => {
        const vehicleId = veh.value ? Number(veh.value) : null;
        const routeSeq = seq.value === '' ? null : Number(seq.value);
        const upd = { vehicle_id: vehicleId, route_seq: routeSeq, notes: notes.value.trim() || null };
        if (!invoiced) upd.quantity = Math.max(1, Number(qty.value) || 1);
        // The other products for this customer on this day go on the same vehicle.
        const vehicleChanged = scopeRow.style.display !== 'none';
        if (vehicleChanged) {
          await q(sb.from('deliveries').update({ vehicle_id: vehicleId, route_seq: routeSeq }).eq('location_id', r.location_id)
            .eq('delivery_date', r.delivery_date).neq('id', r.id).neq('invoicing_status', 'invoiced'));
        }
        await q(sb.from('deliveries').update(upd).eq('id', r.id));
        let moved = 0;
        if (scope.value !== 'day' && vehicleChanged) moved = await moveLater(r, vehicleId, routeSeq, scope.value === 'weekday');
        toast(moved ? `Saved: ${moved} later deliveries moved too` : 'Saved'); renderTab();
      } },
    ]);
}

// Every later, uninvoiced delivery to the location (optionally only on the same weekday) onto a vehicle.
async function moveLater(r, vehicleId, routeSeq, sameWeekday) {
  const later = await q(sb.from('deliveries').select('id,delivery_date').eq('location_id', r.location_id)
    .gt('delivery_date', r.delivery_date).eq('invoicing_status', 'pending').range(0, 4999));
  const wd = new Date(r.delivery_date + 'T12:00:00Z').getUTCDay();
  const ids = later.filter((d) => !sameWeekday || new Date(d.delivery_date + 'T12:00:00Z').getUTCDay() === wd).map((d) => d.id);
  for (let i = 0; i < ids.length; i += 200) {
    await q(sb.from('deliveries').update({ vehicle_id: vehicleId, route_seq: routeSeq }).in('id', ids.slice(i, i + 200)));
  }
  return ids.length;
}

// A whole day's run onto another vehicle (driver off, van in for repairs). This day only.
function moveRun(name, list, vehicles) {
  const todo = list.filter((r) => r.invoicing_status !== 'invoiced');
  const veh = h('select', {}, h('option', { value: '' }, '— choose —'),
    vehicles.filter((v) => vehicleKey({ vehicle_id: v.id, vehicle_number: v.number, vehicle_name: v.name }) !== name)
      .map((v) => h('option', { value: v.id }, `(${v.number}) ${v.name}`)));
  dialog(`${name} — ${niceDate(list[0] ? list[0].delivery_date : state.date)}`, h('div', { style: 'display:grid;gap:10px' },
    h('div', {}, `Move all ${todo.length} deliveries of this run to:`), field('Vehicle', veh),
    h('div', { class: 'muted' }, 'This day only; the stop numbers stay. To move one customer for good, open that delivery instead.')),
  [{ label: 'Cancel' }, { label: 'Move', class: 'primary', run: async () => {
    if (!veh.value) { toast('Choose a vehicle', true); return false; }
    const ids = todo.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 200) {
      await q(sb.from('deliveries').update({ vehicle_id: Number(veh.value) }).in('id', ids.slice(i, i + 200)));
    }
    toast(`${ids.length} deliveries moved`); renderTab();
  } }]);
}

// ------------------------------------------------------------------------------------------------
// Orders (order lines)
// ------------------------------------------------------------------------------------------------
async function viewOrders(main) {
  const search = h('input', { type: 'search', placeholder: 'Search customer or location…', style: 'min-width:280px' });
  const showEnded = h('input', { type: 'checkbox' });
  const list = h('div', { class: 'panel' }, loading());
  const load = async () => {
    list.replaceChildren(loading());
    let query = sb.from('order_lines_view').select('*').eq('branch_id', state.branchId)
      .order('company_name').order('location_name').order('start_date').range(0, 999);
    if (!showEnded.checked) query = query.eq('is_current', true);
    const s = search.value.trim().replace(/[%,()*]/g, ' ');
    if (s) query = query.or(`company_name.ilike.*${s}*,location_name.ilike.*${s}*,product_name.ilike.*${s}*`);
    const rows = await q(query);
    list.replaceChildren(rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Customer'), h('th', {}, 'Location'),
      h('th', {}, 'Product'), h('th', { class: 'num' }, 'Qty'), h('th', {}, 'How often'), h('th', {}, 'From'), h('th', {}, 'Until'))),
    h('tbody', {}, rows.map((r) => h('tr', { class: 'click', onclick: () => editLine(r, load) },
      h('td', {}, r.company_name), h('td', {}, r.location_name), h('td', {}, r.product_name), h('td', { class: 'num' }, r.quantity),
      h('td', {}, FREQ_LABEL[r.frequency], r.frequency !== 'once' ? h('div', { class: 'muted' }, daysLabel(r.weekdays)) : null),
      h('td', {}, niceDate(r.start_date)),
      h('td', {}, r.end_date ? niceDate(r.end_date) : h('span', { class: 'badge green' }, 'ongoing'))))))
      : h('div', { class: 'empty' }, s ? 'Nothing matches.' : 'No orders yet.'));
    if (rows.length === 1000) list.prepend(h('div', { class: 'note' }, 'Showing the first 1,000 lines: search to narrow it down.'));
  };
  search.addEventListener('input', debounce(() => load().catch(fail), 300));
  showEnded.addEventListener('change', () => load().catch(fail));
  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Orders'), search,
    h('label', { class: 'muted' }, showEnded, ' show ended'), h('span', { class: 'spacer' }),
    h('button', { class: 'primary', onclick: () => newLine(null, load) }, '+ New order line')), list);
  await load();
}

async function productOptions(selectedId) {
  const products = await q(sb.from('products').select('id,name,price').eq('branch_id', state.branchId).eq('active', true).order('name'));
  return h('select', { required: true }, h('option', { value: '' }, '— choose —'),
    products.map((p) => h('option', { value: p.id, selected: p.id === selectedId }, `${p.name} (${money(p.price)})`)));
}
function lineFields(r) {
  const freq = h('select', {}, Object.entries(FREQ_LABEL).map(([k, v]) => h('option', { value: k, selected: r && r.frequency === k }, v)));
  const days = WEEKDAYS.map(([n, label]) => h('input', { type: 'checkbox', value: n, checked: !!(r && (r.weekdays || []).includes(n)) }));
  const daysBox = h('div', { class: 'days' }, days.map((c, i) => h('label', {}, c, WEEKDAYS[i][1])));
  const start = h('input', { type: 'date', value: r ? r.start_date : addDays(isoToday(), 1) });
  const end = h('input', { type: 'date', value: r && r.end_date && r.frequency !== 'once' ? r.end_date : '' });
  const daysField = field('Days', daysBox), endField = field('Until (leave empty for ongoing)', end);
  const sync = () => { const once = freq.value === 'once'; daysField.style.display = once ? 'none' : ''; endField.style.display = once ? 'none' : ''; };
  freq.addEventListener('change', sync); sync();
  const read = () => {
    const f = freq.value, weekdays = days.filter((c) => c.checked).map((c) => Number(c.value));
    if (!start.value) throw new Error('Choose a start date');
    if (f !== 'once' && !weekdays.length) throw new Error('Choose at least one day');
    if (f !== 'once' && end.value && end.value < start.value) throw new Error('"Until" is before the start date');
    return { frequency: f, weekdays: f === 'once' ? [] : weekdays, start_date: start.value, end_date: f === 'once' ? start.value : (end.value || null) };
  };
  return { nodes: [field('How often', freq), daysField, h('div', { class: 'grid2' }, field(r && r.frequency === 'once' ? 'Delivery date' : 'From', start), endField)], read };
}

async function newLine(location, reload) {
  const results = h('select', { size: 6, style: 'width:100%' });
  const search = h('input', { type: 'search', placeholder: 'Type a company or location…' });
  const find = debounce(async () => {
    const s = search.value.trim().replace(/[%,()*]/g, ' ');
    if (s.length < 2) { results.replaceChildren(); return; }
    try {
      const comps = await q(sb.from('companies').select('id').eq('branch_id', state.branchId).ilike('name', `%${s}%`).limit(50));
      let lq = sb.from('locations').select('id,name,address_line1,companies(name)').eq('branch_id', state.branchId).eq('active', true).limit(100);
      lq = comps.length ? lq.or(`name.ilike.*${s}*,company_id.in.(${comps.map((c) => c.id).join(',')})`) : lq.ilike('name', `%${s}%`);
      const locs = await q(lq);
      results.replaceChildren(...locs.map((l) => h('option', { value: l.id }, `${l.companies.name} — ${l.name} (${l.address_line1})`)));
    } catch (err) { fail(err); }
  }, 300);
  search.addEventListener('input', find);
  const product = await productOptions(null);
  const qty = h('input', { type: 'number', min: 1, value: 1 });
  const lf = lineFields(null);
  dialog('New order line', h('div', { style: 'display:grid;gap:10px' },
    location ? h('div', {}, 'For ', h('b', {}, location.label)) : [field('Customer location', search), results],
    h('div', { class: 'grid2' }, field('Product', product), field('Quantity', qty)), ...lf.nodes),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    const locationId = location ? location.id : Number(results.value);
    if (!locationId) throw new Error('Choose the customer location');
    if (!product.value) throw new Error('Choose a product');
    const line = lf.read();
    let order = await q(sb.from('orders').select('id').eq('location_id', locationId).order('id').limit(1).maybeSingle());
    if (!order) order = await q(sb.from('orders').insert({ branch_id: state.branchId, location_id: locationId }).select('id').single());
    await q(sb.from('order_lines').insert({ branch_id: state.branchId, order_id: order.id, product_id: Number(product.value),
      quantity: Math.max(1, Number(qty.value) || 1), ...line }));
    toast('Order line saved: deliveries scheduled'); await reload();
  } }]);
}

async function editLine(r, reload) {
  const product = await productOptions(r.product_id);
  const qty = h('input', { type: 'number', min: 1, value: r.quantity });
  const lf = lineFields(r);
  const actions = [{ label: 'Cancel' }];
  if (r.frequency !== 'once' && !r.end_date) {
    actions.unshift({ label: 'End after today', class: 'danger', run: async () => {
      if (!confirm('Stop this order after today? Future deliveries that were not changed by hand are removed.')) return false;
      await q(sb.from('order_lines').update({ end_date: isoToday() < r.start_date ? r.start_date : isoToday() }).eq('id', r.id));
      toast('Order line ended'); await reload();
    } });
  }
  actions.push({ label: 'Save', class: 'primary', run: async () => {
    const line = lf.read();
    await q(sb.from('order_lines').update({ product_id: Number(product.value), quantity: Math.max(1, Number(qty.value) || 1), ...line }).eq('id', r.id));
    toast('Saved: future deliveries updated'); await reload();
  } });
  dialog(`${r.company_name} — ${r.location_name}`, h('div', { style: 'display:grid;gap:10px' },
    h('div', { class: 'grid2' }, field('Product', product), field('Quantity', qty)), ...lf.nodes,
    h('div', { class: 'muted' }, 'Saving updates deliveries from tomorrow on. Days changed by hand on the schedule are kept.')), actions);
}

// ------------------------------------------------------------------------------------------------
// Customers
// ------------------------------------------------------------------------------------------------
async function viewCustomers(main) {
  const search = h('input', { type: 'search', placeholder: 'Search companies…', style: 'min-width:280px' });
  const list = h('div', { class: 'panel' });
  const detail = h('div');
  const load = async () => {
    list.replaceChildren(loading());
    let query = sb.from('companies').select('id,name,invoicing,vat_treatment,active,locations(count)').eq('branch_id', state.branchId).order('name').range(0, 999);
    const s = search.value.trim();
    if (s) query = query.ilike('name', `%${s}%`);
    const rows = await q(query);
    list.replaceChildren(rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Company'), h('th', {}, 'Invoicing'), h('th', {}, 'VAT'), h('th', { class: 'num' }, 'Locations'))),
      h('tbody', {}, rows.map((c) => h('tr', { class: 'click', onclick: () => showCompany(c.id, detail, load) },
        h('td', {}, c.name, c.active ? null : h('span', { class: 'badge' }, 'inactive')), h('td', {}, c.invoicing === 'manual' ? 'By hand' : 'Monthly'),
        h('td', {}, c.vat_treatment === 'registered' ? 'Registered' : 'Not registered'), h('td', { class: 'num' }, c.locations[0] ? c.locations[0].count : 0)))))
      : h('div', { class: 'empty' }, s ? 'Nothing matches.' : 'No customers yet.'));
  };
  search.addEventListener('input', debounce(() => load().catch(fail), 300));
  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Customers'), search, h('span', { class: 'spacer' }),
    h('button', { class: 'primary', onclick: () => editCompany(null, async (id) => { await load(); showCompany(id, detail, load); }) }, '+ New company')),
  h('div', { class: 'cols' }, list, detail));
  await load();
}

async function showCompany(id, box, reloadList) {
  box.replaceChildren(h('div', { class: 'panel' }, loading()));
  const [c, contacts, locations] = await Promise.all([
    q(sb.from('companies').select('*').eq('id', id).single()),
    q(sb.from('contacts').select('*').eq('company_id', id).order('is_primary', { ascending: false }).order('first_name')),
    q(sb.from('locations').select('*').eq('company_id', id).order('active', { ascending: false }).order('name')),
  ]);
  const refresh = () => showCompany(id, box, reloadList);
  box.replaceChildren(h('div', { class: 'detail' },
    h('div', { class: 'panel' }, h('div', { class: 'head' }, c.name, h('span', { class: 'spacer', style: 'flex:1' }),
      h('button', { onclick: () => editCompany(c, async () => { await reloadList(); refresh(); }) }, 'Edit')),
    h('div', { style: 'padding:12px 14px;display:grid;gap:4px' },
      h('div', {}, h('span', { class: 'muted' }, 'Invoicing: '), c.invoicing === 'manual' ? 'by hand' : 'monthly'),
      h('div', {}, h('span', { class: 'muted' }, 'VAT: '), c.vat_treatment === 'registered' ? `registered (${c.vat_number || 'no number'})` : 'not registered'),
      h('div', {}, h('span', { class: 'muted' }, 'Billing address: '), [c.billing_line1, c.billing_city, c.billing_postcode].filter(Boolean).join(', ') || '—'),
      c.accounting_ref ? h('div', { class: 'muted' }, 'Accounting ID: ' + c.accounting_ref) : null)),
    h('div', { class: 'panel' }, h('div', { class: 'head' }, 'Contacts', h('span', { style: 'flex:1' }),
      h('button', { onclick: () => editContact(c, null, refresh) }, '+ Add')),
    contacts.length ? h('table', {}, h('tbody', {}, contacts.map((p) => h('tr', { class: 'click', onclick: () => editContact(c, p, refresh) },
      h('td', {}, `${p.first_name} ${p.last_name || ''}`, p.is_primary ? h('span', { class: 'badge green' }, 'primary') : null, p.active ? null : h('span', { class: 'badge' }, 'inactive')),
      h('td', {}, p.email || ''), h('td', {}, p.phone || ''))))) : h('div', { class: 'empty' }, 'No contacts.')),
    h('div', { class: 'panel' }, h('div', { class: 'head' }, 'Delivery locations', h('span', { style: 'flex:1' }),
      h('button', { onclick: () => editLocation(c, null, contacts, refresh) }, '+ Add')),
    locations.length ? h('table', {}, h('tbody', {}, locations.map((l) => h('tr', {},
      h('td', {}, l.name, l.active ? null : h('span', { class: 'badge' }, 'inactive'), h('div', { class: 'muted' }, l.address_line1)),
      h('td', { style: 'white-space:nowrap' }, h('button', { onclick: () => newLine({ id: l.id, label: `${c.name} — ${l.name}` }, async () => {}) }, '+ Order'), ' ',
        h('button', { onclick: () => editLocation(c, l, contacts, refresh) }, 'Edit')))))) : h('div', { class: 'empty' }, 'No locations.'))));
}

function editCompany(c, after) {
  c = c || { name: '', invoicing: 'monthly', vat_treatment: 'not_registered', active: true };
  const name = h('input', { value: c.name, required: true });
  const inv = h('select', {}, h('option', { value: 'monthly', selected: c.invoicing === 'monthly' }, 'Monthly'), h('option', { value: 'manual', selected: c.invoicing === 'manual' }, 'By hand'));
  const vat = h('select', {}, h('option', { value: 'not_registered', selected: c.vat_treatment !== 'registered' }, 'Not VAT registered'), h('option', { value: 'registered', selected: c.vat_treatment === 'registered' }, 'VAT registered'));
  const vatNo = h('input', { value: c.vat_number || '' });
  const l1 = h('input', { value: c.billing_line1 || '' }), city = h('input', { value: c.billing_city || '' }), pc = h('input', { value: c.billing_postcode || '' });
  const active = h('input', { type: 'checkbox', checked: c.active });
  dialog(c.id ? 'Edit company' : 'New company', h('div', { style: 'display:grid;gap:10px' }, field('Name', name),
    h('div', { class: 'grid2' }, field('Invoicing', inv), field('VAT', vat)), field('VAT number', vatNo),
    field('Billing address', l1), h('div', { class: 'grid2' }, field('City', city), field('Postcode', pc)),
    h('label', { class: 'muted' }, active, ' active')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!name.value.trim()) throw new Error('Name is required');
    const row = { name: name.value.trim(), invoicing: inv.value, vat_treatment: vat.value,
      vat_number: vat.value === 'registered' ? (vatNo.value.trim() || null) : null,
      billing_line1: l1.value.trim() || null, billing_city: city.value.trim() || null, billing_postcode: pc.value.trim() || null, active: active.checked };
    const saved = c.id ? await q(sb.from('companies').update(row).eq('id', c.id).select('id').single())
      : await q(sb.from('companies').insert({ ...row, branch_id: state.branchId }).select('id').single());
    toast('Saved'); await after(saved.id);
  } }]);
}

function editContact(company, p, after) {
  p = p || { first_name: '', active: true, is_primary: false };
  const first = h('input', { value: p.first_name }), last = h('input', { value: p.last_name || '' });
  const email = h('input', { type: 'email', value: p.email || '' }), phone = h('input', { value: p.phone || '' });
  const primary = h('input', { type: 'checkbox', checked: p.is_primary }), active = h('input', { type: 'checkbox', checked: p.active });
  dialog(p.id ? 'Edit contact' : 'New contact', h('div', { style: 'display:grid;gap:10px' },
    h('div', { class: 'grid2' }, field('First name', first), field('Last name', last)), h('div', { class: 'grid2' }, field('E-mail', email), field('Phone', phone)),
    h('label', { class: 'muted' }, primary, ' primary contact'), h('label', { class: 'muted' }, active, ' active')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!first.value.trim()) throw new Error('First name is required');
    const row = { first_name: first.value.trim(), last_name: last.value.trim() || null, email: email.value.trim() || null, phone: phone.value.trim() || null,
      is_primary: primary.checked, active: active.checked };
    if (row.is_primary && !p.is_primary) await q(sb.from('contacts').update({ is_primary: false }).eq('company_id', company.id).eq('is_primary', true));
    if (p.id) await q(sb.from('contacts').update(row).eq('id', p.id));
    else await q(sb.from('contacts').insert({ ...row, branch_id: company.branch_id, company_id: company.id }));
    toast('Saved'); await after();
  } }]);
}

function editLocation(company, l, contacts, after) {
  l = l || { name: '', address_line1: '', active: true };
  const name = h('input', { value: l.name }), a1 = h('input', { value: l.address_line1 }), a2 = h('input', { value: l.address_line2 || '' });
  const city = h('input', { value: l.city || '' }), pc = h('input', { value: l.postcode || '' }), notes = h('textarea', { rows: 2 }, l.delivery_notes || '');
  const contact = h('select', {}, h('option', { value: '' }, '— none —'), contacts.filter((c) => c.active).map((c) =>
    h('option', { value: c.id, selected: c.id === l.contact_id }, `${c.first_name} ${c.last_name || ''}`)));
  const active = h('input', { type: 'checkbox', checked: l.active });
  dialog(l.id ? 'Edit location' : 'New location', h('div', { style: 'display:grid;gap:10px' }, field('Name (who / where)', name),
    field('Address', a1), field('Address line 2', a2), h('div', { class: 'grid2' }, field('City', city), field('Postcode', pc)),
    field('Contact', contact), field('Delivery notes', notes), h('label', { class: 'muted' }, active, ' active')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!name.value.trim() || !a1.value.trim()) throw new Error('Name and address are required');
    const row = { name: name.value.trim(), address_line1: a1.value.trim(), address_line2: a2.value.trim() || null, city: city.value.trim() || null,
      postcode: pc.value.trim() || null, delivery_notes: notes.value.trim() || null, contact_id: contact.value ? Number(contact.value) : null, active: active.checked };
    if (l.id) await q(sb.from('locations').update(row).eq('id', l.id));
    else await q(sb.from('locations').insert({ ...row, branch_id: company.branch_id, company_id: company.id }));
    toast('Saved'); await after();
  } }]);
}

// ------------------------------------------------------------------------------------------------
// Products and items
// ------------------------------------------------------------------------------------------------
async function viewProducts(main) {
  const showInactive = h('input', { type: 'checkbox' });
  const search = h('input', { type: 'search', placeholder: 'Search products…' });
  const list = h('div', { class: 'panel' });
  let items = [];
  const load = async () => {
    list.replaceChildren(loading());
    let query = sb.from('products').select('*, product_items(quantity, item_id, items(name))').eq('branch_id', state.branchId).order('name');
    if (!showInactive.checked) query = query.eq('active', true);
    if (search.value.trim()) query = query.ilike('name', `%${search.value.trim()}%`);
    const [rows, its] = await Promise.all([q(query), q(sb.from('items').select('id,name,active').eq('branch_id', state.branchId).order('name'))]);
    items = its;
    list.replaceChildren(rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', { class: 'num' }, 'Price'), h('th', {}, 'VAT'), h('th', {}, 'What is in it'))),
      h('tbody', {}, rows.map((p) => h('tr', { class: 'click', onclick: () => editProduct(p, items, load) },
        h('td', {}, p.name, p.active ? null : h('span', { class: 'badge' }, 'inactive')), h('td', { class: 'num' }, money(p.price)),
        h('td', {}, p.vat_type === 'vat_inclusive' ? 'VAT inclusive' : 'Zero rated'),
        h('td', { class: 'muted' }, p.product_items.map((x) => `${x.quantity} ${x.items.name}`).join(', ') || '—')))))
      : h('div', { class: 'empty' }, 'No products.'));
  };
  search.addEventListener('input', debounce(() => load().catch(fail), 300));
  showInactive.addEventListener('change', () => load().catch(fail));
  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Products'), search, h('label', { class: 'muted' }, showInactive, ' show inactive'),
    h('span', { class: 'spacer' }), h('button', { onclick: () => newItem(load) }, '+ New fruit item'),
    h('button', { class: 'primary', onclick: () => editProduct(null, items, load) }, '+ New product')), list);
  await load();
}

function newItem(after) {
  const name = h('input', {});
  dialog('New fruit item', field('Name (e.g. "Apple")', name), [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!name.value.trim()) throw new Error('Name is required');
    await q(sb.from('items').insert({ branch_id: state.branchId, name: name.value.trim() })); toast('Saved'); await after();
  } }]);
}

function editProduct(p, items, after) {
  p = p || { name: '', price: 0, vat_type: 'zero_rated', active: true, product_items: [] };
  const name = h('input', { value: p.name }), price = h('input', { type: 'number', min: 0, step: '0.01', value: p.price });
  const vat = h('select', {}, h('option', { value: 'zero_rated', selected: p.vat_type === 'zero_rated' }, 'Zero rated'), h('option', { value: 'vat_inclusive', selected: p.vat_type === 'vat_inclusive' }, 'VAT inclusive'));
  const active = h('input', { type: 'checkbox', checked: p.active });
  const rows = h('div', { style: 'display:grid;gap:6px' });
  const addRow = (itemId, qty) => {
    const sel = h('select', {}, h('option', { value: '' }, '— item —'), items.filter((i) => i.active || i.id === itemId).map((i) => h('option', { value: i.id, selected: i.id === itemId }, i.name)));
    const n = h('input', { type: 'number', min: 1, value: qty || 1, style: 'width:80px' });
    const row = h('div', { style: 'display:flex;gap:6px' }, n, sel, h('button', { type: 'button', onclick: () => row.remove() }, '✕'));
    row.read = () => (sel.value ? { item_id: Number(sel.value), quantity: Math.max(1, Number(n.value) || 1) } : null);
    rows.append(row);
  };
  (p.product_items || []).forEach((x) => addRow(x.item_id, x.quantity));
  if (!p.id) addRow(null, 1);
  dialog(p.id ? 'Edit product' : 'New product', h('div', { style: 'display:grid;gap:10px' }, field('Name', name),
    h('div', { class: 'grid2' }, field('Price (per unit)', price), field('VAT', vat)),
    h('div', { class: 'field' }, 'What is in one unit', rows, h('button', { type: 'button', onclick: () => addRow(null, 1) }, '+ Add fruit')),
    h('label', { class: 'muted' }, active, ' active (can be ordered)'),
    p.id ? h('div', { class: 'muted' }, 'A new price applies to deliveries from tomorrow that are not invoiced yet.') : null),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!name.value.trim()) throw new Error('Name is required');
    const make = [...rows.children].map((r) => r.read()).filter(Boolean);
    if (new Set(make.map((m) => m.item_id)).size !== make.length) throw new Error('Each fruit only once, please');
    const row = { name: name.value.trim(), price: Number(price.value) || 0, vat_type: vat.value, active: active.checked };
    const saved = p.id ? await q(sb.from('products').update(row).eq('id', p.id).select('id').single())
      : await q(sb.from('products').insert({ ...row, branch_id: state.branchId }).select('id').single());
    await q(sb.from('product_items').delete().eq('product_id', saved.id));
    if (make.length) await q(sb.from('product_items').insert(make.map((m) => ({ ...m, product_id: saved.id, branch_id: state.branchId }))));
    toast('Saved'); await after();
  } }]);
}

// ------------------------------------------------------------------------------------------------
// Vehicles
// ------------------------------------------------------------------------------------------------
async function viewVehicles(main) {
  const rows = await q(sb.from('vehicles').select('*').eq('branch_id', state.branchId).order('active', { ascending: false }).order('number'));
  const edit = (v) => {
    v = v || { number: (rows.reduce((m, r) => Math.max(m, r.number), 0) + 1), name: '', active: true };
    const num = h('input', { type: 'number', min: 1, value: v.number }), name = h('input', { value: v.name }), desc = h('input', { value: v.description || '' });
    const active = h('input', { type: 'checkbox', checked: v.active });
    dialog(v.id ? 'Edit vehicle' : 'New vehicle', h('div', { style: 'display:grid;gap:10px' }, h('div', { class: 'grid2' }, field('Number', num), field('Driver / name', name)),
      field('Area', desc), h('label', { class: 'muted' }, active, ' active')),
    [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
      const row = { number: Number(num.value), name: name.value.trim(), description: desc.value.trim() || null, active: active.checked };
      if (!row.number || !row.name) throw new Error('Number and name are required');
      if (v.id) await q(sb.from('vehicles').update(row).eq('id', v.id)); else await q(sb.from('vehicles').insert({ ...row, branch_id: state.branchId }));
      toast('Saved'); renderTab();
    } }]);
  };
  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Vehicles'), h('span', { class: 'spacer' }),
    h('button', { class: 'primary', onclick: () => edit(null) }, '+ New vehicle')),
  h('div', { class: 'panel' }, rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { class: 'num' }, 'No.'), h('th', {}, 'Driver / name'), h('th', {}, 'Area'))),
    h('tbody', {}, rows.map((v) => h('tr', { class: 'click', onclick: () => edit(v) }, h('td', { class: 'num' }, v.number),
      h('td', {}, v.name, v.active ? null : h('span', { class: 'badge' }, 'inactive')), h('td', {}, v.description || '')))))
    : h('div', { class: 'empty' }, 'No vehicles yet.')));
}

// ------------------------------------------------------------------------------------------------
// Staff (admins)
// ------------------------------------------------------------------------------------------------
async function viewStaff(main) {
  const rows = await q(sb.rpc('staff_directory'));
  const branchName = (id) => (state.branches.find((b) => b.id === id) || {}).code || id;
  const edit = (r) => {
    const name = h('input', { value: r.full_name || '' }), admin = h('input', { type: 'checkbox', checked: r.is_admin });
    const active = h('input', { type: 'checkbox', checked: r.full_name ? r.active : true });
    const boxes = state.branches.map((b) => h('input', { type: 'checkbox', value: b.id, checked: (r.branch_ids || []).includes(b.id) }));
    dialog(r.email, h('div', { style: 'display:grid;gap:10px' }, field('Name', name),
      h('div', { class: 'field' }, 'Branches', h('div', { class: 'days' }, boxes.map((c, i) => h('label', {}, c, state.branches[i].name)))),
      h('label', { class: 'muted' }, admin, ' admin (can manage staff and delete records)'), h('label', { class: 'muted' }, active, ' active (can sign in to the app)')),
    [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
      if (!name.value.trim()) throw new Error('Name is required');
      await q(sb.rpc('set_staff_access', { p_user_id: r.user_id, p_full_name: name.value.trim(), p_is_admin: admin.checked, p_active: active.checked,
        p_branch_ids: boxes.filter((c) => c.checked).map((c) => Number(c.value)) }));
      toast('Saved'); renderTab();
    } }]);
  };
  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Staff')),
    h('p', { class: 'note' }, 'To add someone: in Supabase go to Authentication → Users → Invite user and enter their e-mail. They then appear below without access: click them to give them a name and branches.'),
    h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'E-mail'), h('th', {}, 'Branches'), h('th', {}, 'Last signed in'))),
      h('tbody', {}, rows.map((r) => h('tr', { class: 'click', onclick: () => edit(r) },
        h('td', {}, r.full_name || h('i', { class: 'muted' }, 'no access yet'), r.is_admin ? h('span', { class: 'badge green' }, 'admin') : null, r.full_name && !r.active ? h('span', { class: 'badge' }, 'inactive') : null),
        h('td', {}, r.email), h('td', {}, (r.branch_ids || []).map(branchName).join(', ')),
        h('td', { class: 'muted' }, r.last_sign_in_at ? new Date(r.last_sign_in_at).toLocaleString('en-ZA') : 'never')))))));
}

// ------------------------------------------------------------------------------------------------
sb.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT') { state.session = null; state.me = null; showLogin(); return; }
  if (event === 'PASSWORD_RECOVERY') { showSetPassword(); return; }
  if (event === 'SIGNED_IN' && (!state.session || state.session.user.id !== session.user.id)) {
    state.session = session;
    if (LINK_TYPE === 'invite' || LINK_TYPE === 'recovery') showSetPassword(); else setTimeout(start, 0);
  }
});
if (LINK_TYPE === 'invite' || LINK_TYPE === 'recovery') {
  sb.auth.getSession().then(({ data }) => { if (data.session) { state.session = data.session; showSetPassword(); } else start(); });
} else {
  start();
}
