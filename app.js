/* Daily Fruit Ops — front end. Plain JavaScript, no build step.
 * Talks to Supabase with the PUBLISHABLE key only; Row Level Security in the database decides
 * what each signed-in staff member can see and change. Never put a secret key in this repo. */
'use strict';

const APP_VERSION = '2026-12-17.1';   // also in version.json: bump BOTH on every release

// "A new version — Reload" (Shane, 16 Dec 2026: updates did not show; browsers keep app.js for ~10 minutes and an open tab keeps
// its copy). version.json is checked when the tab comes back into view and every 5 minutes; Reload fetches the files fresh first.
async function checkVersion() {
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const v = String((await r.json()).version || '');
    if (!v || v === APP_VERSION || document.getElementById('newver')) return;
    const bar = h('div', { id: 'newver', class: 'noprint', style: 'position:fixed;top:0;left:0;right:0;z-index:60;background:#1f6f43;color:#fff;padding:8px 14px;display:flex;gap:12px;align-items:center;justify-content:center;flex-wrap:wrap' },
      'A new version of the app is available.',
      h('button', { onclick: async (e) => {
        e.target.disabled = true; e.target.textContent = 'Loading…';
        await Promise.all(['index.html', 'app.js', 'schools.js', 'config.js'].map((f) => fetch(f, { cache: 'reload' }).catch(() => null)));
        location.reload();
      } }, 'Reload'));
    document.body.append(bar);
  } catch { /* offline: try again later */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });
setInterval(checkVersion, 5 * 60 * 1000);
setTimeout(checkVersion, 3000);

const sb = window.supabase.createClient(window.DFO_CONFIG.url, window.DFO_CONFIG.publishableKey, {
  auth: { flowType: 'implicit', persistSession: true, detectSessionInUrl: true },
});

// Invite / password-reset links land here with #...&type=invite|recovery. Read it before
// supabase-js clears the address bar.
const LINK_TYPE = new URLSearchParams(location.hash.replace(/^#/, '')).get('type');

const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
const FREQ_LABEL = { once: 'Once off', weekly: 'Weekly', fortnightly: 'Fortnightly' };
const TABS = [
  ['home', 'Dashboard', 'admin'], ['customers', 'Customers & Ordering'], ['stock', 'Stock schedule'], ['products', 'Products'],
  ['schedule', 'Delivery schedule'], ['vehicles', 'Vehicles'], ['invoicing', 'Invoicing'], ['holidays', 'Public holidays'], ['schools', 'Schools', 'schools'], ['staff', 'Users', 'admin'],
];

const state = { session: null, me: null, branches: [], branchId: null, tab: 'home', date: null, dashMonth: null, focusVehicle: null, schedMode: 'day', dayOnly: false, selected: new Set(), openTrucks: null, openTruck: null, productsSub: 'products', itemFilter: 'all', companyId: null, custFilter: '', custSort: 'name', custSearch: '', openLocs: new Set(), stockFrom: null, stockTo: null, prodFilter: 'active', prodSort: 'ordered', prodSearch: '', schedSearch: '' };

// ------------------------------------------------------------------------------------------------
// Small helpers
// ------------------------------------------------------------------------------------------------
// Never show "null": the browser's append / prepend / replaceChildren turn an empty slot (null, undefined, false) into text.
for (const m of ['append', 'prepend', 'replaceChildren']) {
  const orig = Element.prototype[m];
  Element.prototype[m] = function (...kids) { return orig.apply(this, kids.filter((k) => k != null && k !== false)); };
}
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
// Someone who only has Schools (e.g. the admin team printing the drivers' schedules): no branches, not an admin.
// Tabs this person may open (Shane, 16 Dec 2026: the Dashboard is for owners = admins only).
function tabAllowed(t) { return onlySchools() ? t[0] === 'schools' : !t[2] || (t[2] === 'schools' ? canSchoolsPrint() : isAdmin()); }
function firstTab() { return (TABS.find(tabAllowed) || TABS[1])[0]; }
function onlySchools() { return !isAdmin() && !(state.branches || []).length && canSchoolsPrint(); }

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
// Names follow Sage's rules (Shane 15 Dec 2026: the app and Sage always hold the same name). The database cleans every name on
// save (app.sage_text); this copy shows the person the cleaned name as soon as they leave the box. Keep the three in step:
// app.sage_text (migration 20261215210000), sageText (packing/trays.ts) and this.
const sageClean = (v) => String(v ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[‘’‚‛`´]/g, "'").replace(/[“”"]/g, "'").replace(/[‒-―−]/g, '-')
  .replace(/\(\s*pty\s*\)/gi, 'Pty')
  .replace(/\s*\(\s*([^()]*?)\s*\)/g, (_m, inner) => (inner ? ' - ' + inner : ''))
  .replace(/[^A-Za-z0-9 _.%,@:;/\\!&+?$=*'-]/g, ' ')
  .replace(/\s+/g, ' ').replace(/^[\s-]+|[\s-]+$/g, '').replace(/( - )+/g, ' - ');
const SAGE_CHARS = "Letters, numbers, spaces and _ . % , @ : ; / \\ ! & - + ? $ = * ' only (Sage's rule): brackets become \" - \", accents and other signs are dropped.";
/** A name box that follows Sage's rules: cleaned when the person leaves it, with a note saying what changed. */
function sageNameBox(input) {
  const note = h('div', { class: 'muted small', style: 'display:none;margin-top:3px' });
  const fix = () => {
    const was = input.value, now = sageClean(was);
    if (was.trim() && now !== was.trim()) { input.value = now; note.textContent = `Changed to "${now}" so it matches Sage. ${SAGE_CHARS}`; note.style.display = ''; }
    else if (!was.trim() || now === was) note.style.display = 'none';
  };
  input.addEventListener('change', fix);
  input.title = SAGE_CHARS;
  return h('span', { style: 'display:block' }, input, note);
}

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
    state.tab = firstTab();   // admins land on the Dashboard; everyone else on their first tab (Schools-only users: Schools)
    renderShell();
  } catch (err) { fail(err); showLogin('Could not load your access: ' + (err.message || err)); }
}

function renderShell() {
  const branchSel = state.branches.length > 1
    ? h('select', { onchange: (e) => { state.branchId = Number(e.target.value); localStorage.setItem('dfo.branch', state.branchId); renderTab(); } },
      state.branches.map((b) => h('option', { value: b.id, selected: b.id === state.branchId }, b.name)))
    : h('span', {}, (state.branches[0] || {}).name || '');
  const nav = h('nav', {}, TABS.filter(tabAllowed).map(([key, label]) =>
    h('button', { class: state.tab === key ? 'active' : '', 'data-tab': key, onclick: () => {
goTab(key); } }, label)));
  const main = h('main', { id: 'main' });
  mount(h('div', { class: 'shell' }, h('header', {}, h('div', { class: 'brand' }, h('img', { src: 'icons/daily-fruit-logo.png?v=1', alt: 'Daily Fruit', onload: () => fitNav() }), 'Trays'), nav,
    h('div', { class: 'who' }, branchSel, h('span', { class: 'hide-sm' }, state.me.full_name), h('button', { onclick: () => sb.auth.signOut() }, 'Sign out'))), main));
  fitNav();
  renderTab();
}

// Menu: a column on the left above 1000 px (CSS). 701-1000 px: one line next to the logo when it fits, else its own
// (wrapping) row - never a scroll bar. Phones keep the swipe row.
function fitNav() {
  const header = document.querySelector('header'), nav = header && header.querySelector('nav');
  if (!nav) return;
  header.classList.remove('navrow');
  if (window.innerWidth > 700 && window.innerWidth <= 1000 && nav.scrollWidth > nav.clientWidth + 1) header.classList.add('navrow');
}
window.addEventListener('resize', () => fitNav());

// Switch tab from code (tiles, links) the same way the menu does.
function goTab(key) {
  state.tab = key;
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === key));
  window.scrollTo(0, 0);
  renderTab();
}
// Open the schedule on a day (optionally scrolled to one vehicle's run).
function openDay(iso, vehicleKey) { state.date = iso; state.schedMode = 'day'; state.selected.clear(); state.focusVehicle = vehicleKey || null; goTab('schedule'); }

function renderTab() {
  const main = document.getElementById('main');
  if (!main) return;
  const tabRow = TABS.find((t) => t[0] === state.tab);   // a link to a tab this person may not open (e.g. the Dashboard) lands on their first tab
  if (tabRow && !tabAllowed(tabRow)) { state.tab = firstTab(); document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab)); }
  const view = { home: viewHome, schedule: viewSchedule, orders: viewCustomers, customers: viewCustomers, products: viewProducts,
    vehicles: viewVehicles, holidays: viewHolidays, invoicing: viewInvoicing, staff: viewStaff, stock: viewStock, schools: viewSchools }[state.tab] || viewHome;
  // Refreshing the tab that is already on screen (after a save, another day/week, ...): keep the page as it is until the new
  // one is ready, with a small "Updating…" note, so it doesn't blank out and jump to the top (Shane, 5 Dec 2026). Only a
  // different tab starts from "Loading…".
  const soft = main.dataset.tab === state.tab && main.childElementCount > 0 && !main.querySelector(':scope > .loading');
  const seq = ++renderSeq;
  const openDetails = soft ? [...main.querySelectorAll('details[open] > summary')].map((x) => x.textContent) : [];
  main.dataset.tab = state.tab;
  if (soft) { main.classList.add('busy'); clearTimeout(busyTimer); busyTimer = setTimeout(() => { if (seq === renderSeq) document.getElementById('busy').hidden = false; }, 250); }
  else main.replaceChildren(loading());
  return Promise.resolve(view(main)).catch((err) => { fail(err); main.replaceChildren(h('div', { class: 'empty' }, 'Could not load: ' + (err.message || err))); })
    .finally(() => {
      if (seq !== renderSeq) return;
      clearTimeout(busyTimer); main.classList.remove('busy'); document.getElementById('busy').hidden = true;
      if (openDetails.length) for (const x of main.querySelectorAll('details > summary')) if (openDetails.includes(x.textContent)) x.parentElement.open = true;
    });
}
let renderSeq = 0, busyTimer = 0;

// ------------------------------------------------------------------------------------------------
// Schedule (one day)
// ------------------------------------------------------------------------------------------------
async function viewSchedule(main) {
  if (!state.date) state.date = addDays(isoToday(), 1);
  if (state.openTrucks === null) state.openTrucks = new Set();
  const go = (n) => { state.date = addDays(state.date, state.schedMode === 'week' ? 7 * n : n); state.selected.clear(); renderTab(); };
  const dateIn = h('input', { type: 'date', value: state.date, onchange: (e) => { state.date = e.target.value; state.selected.clear(); renderTab(); } });
  const modeBtn = (m, label) => h('button', { class: state.schedMode === m ? 'primary' : '', onclick: () => { state.schedMode = m; renderTab(); } }, label);
  const toolbar = h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Delivery schedule'),
    h('button', { onclick: () => go(-1) }, '‹'), dateIn, h('button', { onclick: () => go(1) }, '›'),
    h('button', { onclick: () => { state.date = isoToday(); state.selected.clear(); renderTab(); } }, 'Today'),
    h('span', { class: 'muted' }, niceDate(state.date)), h('span', { class: 'spacer' }),
    h('span', { class: 'seg' }, modeBtn('day', 'Day'), modeBtn('week', 'Week')));
  if (state.schedMode === 'week') return viewScheduleWeek(main, toolbar);

  const [rows, needs, vehicles, holNote] = await Promise.all([
    q(sb.from('schedule_view').select('*').eq('branch_id', state.branchId).eq('delivery_date', state.date)
      .order('route_seq', { nullsFirst: false }).order('company_name').order('location_name').range(0, 4999)),
    q(sb.from('fruit_needs').select('item_name,quantity').eq('branch_id', state.branchId).eq('delivery_date', state.date).order('quantity', { ascending: false })),
    q(sb.from('vehicles').select('id,number,name,description').eq('branch_id', state.branchId).eq('active', true).order('number')),
    holidayNote(state.date),
  ]);
  // The locations' standing delivery notes (shown on each stop for the drivers).
  const locIds = [...new Set(rows.map((r) => r.location_id))];
  const locNotes = new Map();
  for (let i = 0; i < locIds.length; i += 300) {
    const part = await q(sb.from('locations').select('id,delivery_notes').in('id', locIds.slice(i, i + 300)).not('delivery_notes', 'is', null));
    for (const l of part) if ((l.delivery_notes || '').trim()) locNotes.set(l.id, l.delivery_notes.trim());
  }
  const live = rows.filter((r) => r.status === 'scheduled');
  // Stops: one per customer location per truck; products listed inside (skipped ones struck through).
  const stops = new Map();
  for (const r of rows) {
    const k = (r.vehicle_id || 0) + '|' + r.location_id;
    if (!stops.has(k)) stops.set(k, { key: k, loc: r.location_id, veh: r.vehicle_id || 0, company: r.company_name, location: r.location_name,
      address: r.location_address, seq: null, trays: 0, items: [] });
    const st = stops.get(k);
    st.items.push(r);
    if (r.status === 'scheduled') { st.trays += r.quantity; if (r.route_seq != null && (st.seq == null || r.route_seq < st.seq)) st.seq = r.route_seq; }
  }
  const stopList = [...stops.values()].filter((st) => st.items.some((r) => r.status === 'scheduled'));
  const byTruck = new Map([[0, []]]);
  for (const v of vehicles) byTruck.set(v.id, []);
  for (const st of stopList) { if (!byTruck.has(st.veh)) byTruck.set(st.veh, []); byTruck.get(st.veh).push(st); }
  for (const list of byTruck.values()) list.sort((a, b) => (a.seq ?? 1e9) - (b.seq ?? 1e9) || a.company.localeCompare(b.company) || a.location.localeCompare(b.location));
  const vehName = new Map(vehicles.map((v) => [v.id, `(${v.number}) ${v.name}`]));
  for (const r of rows) if (r.vehicle_id && !vehName.has(r.vehicle_id)) vehName.set(r.vehicle_id, `(${r.vehicle_number}) ${r.vehicle_name}`);
  const truckName = (id) => (id ? vehName.get(id) : NO_TRUCK);
  const stText = new Map(stopList.map((st) => [st.key, [st.company, st.location, st.address, locNotes.get(st.loc),
    ...st.items.flatMap((r) => [r.product_name, r.notes])].filter(Boolean).join(' | ').toLowerCase()]));
  const hit = (st) => { const w = schedWords(); return w.length > 0 && w.every((x) => stText.get(st.key).includes(x)); };
  const hitsOf = (vid) => (byTruck.get(vid) || []).filter(hit).length;
  // Selected stops survive a reload only if they are still on the page.
  for (const k of [...state.selected]) if (!stopList.some((st) => st.key === k)) state.selected.delete(k);

  const reload = () => renderTabKeepScroll();
  const doMove = async (keys, vehicleId) => {
    const list = stopList.filter((st) => keys.includes(st.key) && st.veh !== (vehicleId || 0));
    if (!list.length) return;
    const locs = [...new Set(list.map((st) => st.loc))];
    const n = await q(sb.rpc('move_stops', { p_date: state.date, p_location_ids: locs, p_vehicle_id: vehicleId || null, p_every_week: !state.dayOnly }));
    state.selected.clear();
    toast(`${locs.length} customer${locs.length === 1 ? '' : 's'} moved to ${truckName(vehicleId)}` +
      (state.dayOnly ? ' for this day only' : ` — every ${weekdayName(state.date)} from now on`) + ` (${n} deliveries)`);
    reload();
  };
  const doOrder = async (vehicleId, list) => {
    await q(sb.rpc('set_stop_order', { p_date: state.date, p_vehicle_id: vehicleId, p_location_ids: list.map((st) => st.loc), p_every_week: !state.dayOnly }));
    reload();
  };

  const stopRow = (st, list, i) => {
    const sel = state.selected.has(st.key);
    const box = h('input', { type: 'checkbox', checked: sel, onclick: (e) => e.stopPropagation(), onchange: () => toggle() });
    const toggle = () => { if (state.selected.has(st.key)) state.selected.delete(st.key); else state.selected.add(st.key); row.classList.toggle('sel'); box.checked = state.selected.has(st.key); renderStrip();
      if (state.selected.size === 1) { const r = strip.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) strip.scrollIntoView({ block: 'nearest' }); } };
    const arrows = st.veh ? h('span', { class: 'arrows' },
      h('button', { title: 'Earlier stop', disabled: i === 0, onclick: (e) => { e.stopPropagation(); const l = list.slice(); [l[i - 1], l[i]] = [l[i], l[i - 1]]; doOrder(st.veh, l).catch(fail); } }, '▲'),
      h('button', { title: 'Later stop', disabled: i === list.length - 1, onclick: (e) => { e.stopPropagation(); const l = list.slice(); [l[i + 1], l[i]] = [l[i], l[i + 1]]; doOrder(st.veh, l).catch(fail); } }, '▼')) : null;
    const row = h('div', { class: 'stop' + (sel ? ' sel' : ''), draggable: 'true', onclick: () => toggle(),
      ondragstart: (e) => { const keys = state.selected.has(st.key) ? [...state.selected] : [st.key]; e.dataTransfer.setData('text/plain', JSON.stringify(keys)); e.dataTransfer.effectAllowed = 'move'; } },
    box, h('span', { class: 'seq' }, st.veh ? (i + 1) : ''),
    h('div', { class: 'who' }, h('div', { class: 'co' }, st.company), h('div', { class: 'muted' }, st.location),
      locNotes.has(st.loc) ? h('div', { class: 'locnote' }, '📋 ', locNotes.get(st.loc)) : null,
      h('div', { class: 'prods' }, st.items.map((r) => h('button', { class: 'link prod' + (r.status === 'skipped' ? ' skipped' : ''), title: 'Change quantity, notes or skip',
        onclick: (e) => { e.stopPropagation(); editDelivery(r, truckName(st.veh)); } }, `${r.product_name} ×${r.quantity}`, r.notes ? ' 📝' : '')))),
    h('span', { class: 'trays' }, st.trays), arrows);
    return row;
  };
  const card = (vid, alone, only) => {
    const list = byTruck.get(vid) || [];
    const name = truckName(vid);
    const trays = list.reduce((s2, st) => s2 + st.trays, 0);
    const desc = vid ? (vehicles.find((v) => v.id === vid) || {}).description : '';
    const open = alone || vid === 0 || list.length > 0;
    const body = list.length ? h('div', { class: 'stops' }, list.map((st, i) => (only && !only(st) ? null : stopRow(st, list, i))))
      : h('div', { class: 'empty small' }, vid ? 'No stops' : 'Every customer is on a truck ✓');
    const el = h('details', { class: 'truck' + (vid ? '' : ' none') + (list.length ? '' : ' empty-truck'), open, 'data-veh': name,
      ondragover: (e) => { e.preventDefault(); el.classList.add('drop'); }, ondragleave: () => el.classList.remove('drop'),
      ondrop: (e) => { e.preventDefault(); el.classList.remove('drop'); let keys = []; try { keys = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return; } doMove(keys, vid).catch(fail); } },
    h('summary', {}, h('b', {}, name), desc ? h('span', { class: 'muted hide-sm' }, desc) : null, h('span', { class: 'spacer' }),
      h('span', { class: 'muted' }, (only ? `${list.filter(only).length} of ` : '') + `${list.length} stop${list.length === 1 ? '' : 's'} · ${trays} trays`)), body);
    return el;
  };
  const noTruck = (byTruck.get(0) || []);
  const truckIds = [...byTruck.keys()].filter((k) => k !== 0);
  truckIds.sort((a, b) => { const va = vehicles.find((v) => v.id === a), vb = vehicles.find((v) => v.id === b); return (va ? va.number : 999) - (vb ? vb.number : 999); });
  const skipped = rows.filter((r) => r.status === 'skipped');
  // Which truck's stops are shown below the strip: a truck id, 0 (not on a truck) or 'all'.
  if (state.focusVehicle) {
    const want = state.focusVehicle; state.focusVehicle = null;
    const id = want === NO_TRUCK ? 0 : [...vehName].find(([, n]) => n === want)?.[0];
    if (id !== undefined) state.openTruck = id;
  }
  if (state.openTruck !== 'all' && !(state.openTruck === 0 ? true : byTruck.has(state.openTruck))) state.openTruck = null;
  if (state.openTruck == null) state.openTruck = noTruck.length ? 0 : (truckIds.find((id) => (byTruck.get(id) || []).length) ?? 0);

  // Search: shows the matching stops on every truck (tick them and tap a truck to move them as usual).
  const sInfo = h('span', { class: 'muted sinfo' });
  let sTimer = 0;
  const sIn = h('input', { type: 'search', placeholder: 'Search customer, location, address or product…', value: state.schedSearch || '',
    oninput: () => { clearTimeout(sTimer); sTimer = setTimeout(() => { state.schedSearch = sIn.value; renderList(); renderStrip(); }, 150); } });
  // The truck strip (stays at the top): tap a truck to see its stops, or - with customers ticked - to move them there.
  const strip = h('div', { class: 'strip' });
  const listBox = h('div', { class: 'truckview' });
  const chip = (vid) => {
    const list = byTruck.get(vid) || [];
    const trays = list.reduce((s2, st) => s2 + st.trays, 0);
    const searching = schedWords().length > 0, hits = searching ? hitsOf(vid) : 0;
    const el = h('button', { class: 'chip' + (vid === 0 ? ' none' : '') + (list.length ? '' : ' empty') + (!searching && state.openTruck === vid ? ' active' : '')
      + (searching ? (hits ? ' hit' : ' nohit') : ''),
      onclick: () => {
        if (state.selected.size) { el.disabled = true; doMove([...state.selected], vid).catch((err) => { el.disabled = false; fail(err); }); return; }
        state.openTruck = vid; if (schedWords().length) { state.schedSearch = ''; sIn.value = ''; } renderList(); renderStrip();
      },
      ondragover: (e) => { e.preventDefault(); el.classList.add('drop'); }, ondragleave: () => el.classList.remove('drop'),
      ondrop: (e) => { e.preventDefault(); el.classList.remove('drop'); let keys = []; try { keys = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return; } doMove(keys, vid).catch(fail); } },
    h('span', { class: 'cn' }, truckName(vid)), h('span', { class: 'cc' }, list.length ? `${list.length} · ${trays}` : '–', hits ? h('b', { class: 'hitn' }, ` 🔍 ${hits}`) : null),
    state.selected.size ? h('span', { class: 'mv' }, vid === 0 ? 'Take off truck' : 'Move here →') : null);
    return el;
  };
  const renderStrip = () => {
    const n = state.selected.size;
    const dayOnly = h('input', { type: 'checkbox', checked: state.dayOnly, onchange: (e) => { state.dayOnly = e.target.checked; renderStrip(); } });
    strip.classList.toggle('moving', n > 0);
    strip.replaceChildren(
      h('div', { class: 'striphead' },
        n ? h('span', { class: 'movehint' }, h('b', {}, `${n} customer${n === 1 ? '' : 's'} ticked.`), ' Tap the truck to move ', n === 1 ? 'it' : 'them', ' to:') : h('span', { class: 'muted' }, window.innerWidth <= 700 ? 'Tap a truck to see its stops' : 'Tap a truck to see its stops. Stops · trays under each name.'),
        h('span', { class: 'spacer' }),
        h('label', { class: 'dayonly' }, dayOnly, ` This day only${state.dayOnly || window.innerWidth <= 700 ? '' : ` (otherwise every ${weekdayName(state.date)})`}`),
        n ? h('button', { onclick: () => { state.selected.clear(); renderList(); renderStrip(); } }, window.innerWidth <= 700 ? '✕' : 'Clear selection') : null),
      h('div', { class: 'chips' }, chip(0), truckIds.map(chip),
        n ? null : h('button', { class: 'chip all' + (state.openTruck === 'all' && !schedWords().length ? ' active' : ''), onclick: () => { state.openTruck = 'all'; if (schedWords().length) { state.schedSearch = ''; sIn.value = ''; } renderList(); renderStrip(); } },
          h('span', { class: 'cn' }, 'All trucks'), h('span', { class: 'cc' }, `${stopList.length} · ${live.reduce((s2, r) => s2 + r.quantity, 0)}`))));
  };
  const renderList = () => {
    if (schedWords().length) {
      const vids = [0, ...truckIds].filter((vid) => hitsOf(vid) > 0);
      const n = stopList.filter(hit).length;
      sInfo.replaceChildren(n ? `${n} customer${n === 1 ? '' : 's'} on this day` : 'No customer on this day matches',
        h('button', { class: 'link', onclick: otherDaysDialog }, 'Other days…'));
      listBox.replaceChildren(...(vids.length ? vids.map((vid) => card(vid, true, hit))
        : [h('div', { class: 'empty' }, `Nothing on ${niceDate(state.date)} matches "${state.schedSearch.trim()}". `, h('button', { class: 'link', onclick: otherDaysDialog }, 'Search other days'))]));
      return;
    }
    sInfo.replaceChildren();
    if (state.openTruck === 'all') { listBox.replaceChildren(card(0), ...truckIds.map((id) => card(id))); return; }
    const vid = state.openTruck;
    const list = byTruck.get(vid) || [];
    const allBox = h('input', { type: 'checkbox', checked: list.length > 0 && list.every((st) => state.selected.has(st.key)),
      onchange: (e) => { list.forEach((st) => { if (e.target.checked) state.selected.add(st.key); else state.selected.delete(st.key); }); renderList(); renderStrip(); } });
    const c = card(vid, true);
    if (list.length) c.querySelector('summary').prepend(h('label', { class: 'selall', title: 'Select all', onclick: (e) => e.stopPropagation() }, allBox));
    listBox.replaceChildren(c);
  };
  renderStrip(); renderList();

  const pdfCtx = { date: state.date, byTruck, truckIds, truckName, vehicles, locNotes };
  toolbar.append(
    h('button', { title: 'The day before: lay out the trays per truck', onclick: () => pdfDialog('packing', pdfCtx) }, '⬇ Packing schedule'),
    h('button', { title: 'On the day: goes with the driver', onclick: () => pdfDialog('delivery', pdfCtx) }, '⬇ Delivery schedule'));

  main.replaceChildren(toolbar, holNote,
    h('div', { class: 'tiles' },
      tile('Deliveries', live.length, () => deliveriesDialog(`Deliveries — ${niceDate(state.date)}`, live, truckName)),
      tile('Trays / units', live.reduce((s2, r) => s2 + r.quantity, 0), () => deliveriesDialog(`Deliveries — ${niceDate(state.date)}`, live, truckName)),
      tile('Value', money(live.reduce((s2, r) => s2 + Number(r.amount), 0)), () => deliveriesDialog(`Deliveries — ${niceDate(state.date)}`, live, truckName)),
      tile('Stops', stopList.length, () => locationsDialog(live, state.date)),
      tile(NO_TRUCK, noTruck.length, () => { state.openTruck = 0; state.selected.clear(); renderList(); renderStrip(); strip.scrollIntoView({ behavior: 'smooth' }); }, noTruck.length ? 'warn' : ''),
      tile('Skipped', skipped.length, () => deliveriesDialog(`Skipped — ${niceDate(state.date)}`, skipped, truckName))),
    h('div', { class: 'schedsearch' }, sIn, sInfo),
    strip,
    h('div', { class: 'help muted' }, 'Tick customers (or drag them onto a truck in the strip), then tap the truck. ▲▼ sets the stop order. Tap a product to change its quantity, notes or skip it.'),
    listBox,
    h('details', { class: 'panel fruit' }, h('summary', { class: 'head' }, 'Fruit needed (', needs.length, ' items)'),
      needs.length ? h('table', {}, h('tbody', {}, needs.map((n) => h('tr', {}, h('td', {}, n.item_name), h('td', { class: 'num' }, n.quantity)))))
        : h('div', { class: 'empty' }, 'Nothing to pack.')));
}
// ------------------------------------------------------------------------------------------------
// Packing schedule (the day before: lay out the trays per truck) and delivery schedule (on the day, with the driver), as PDFs.
// ------------------------------------------------------------------------------------------------
let pdfLib = null;
function loadPdfLib() {
  if (!pdfLib) pdfLib = (async () => {
    const add = (src) => new Promise((ok, bad) => { const sc = document.createElement('script'); sc.src = src; sc.onload = ok;
      sc.onerror = () => bad(new Error('Could not load the PDF maker - check the connection and try again')); document.head.append(sc); });
    await add('vendor/jspdf-4.2.1.min.js'); await add('vendor/jspdf-autotable-5.0.9.min.js');
    return window.jspdf.jsPDF;
  })().catch((e) => { pdfLib = null; throw e; });
  return pdfLib;
}
function pdfDialog(kind, ctx) {
  const withStops = ctx.truckIds.filter((id) => (ctx.byTruck.get(id) || []).length);
  const loose = (ctx.byTruck.get(0) || []).length;
  const pick = h('select', {}, h('option', { value: 'all' }, `All trucks (${withStops.length}), one page each`),
    withStops.map((id) => h('option', { value: id, selected: state.openTruck === id }, `${ctx.truckName(id)} - ${ctx.byTruck.get(id).length} stops`)),
    loose ? h('option', { value: '0', selected: state.openTruck === 0 }, `${NO_TRUCK} - ${loose} stops`) : null);
  const what = kind === 'packing' ? 'Packing schedule' : 'Delivery schedule';
  dialog(`${what} · ${niceDate(ctx.date)}`, h('div', { class: 'stack' },
    h('div', { class: 'muted' }, kind === 'packing'
      ? 'For the day before: per truck, the trays to lay out (totals per product) and each stop with its products and notes.'
      : 'For the driver on the day: the stops in order with address, products, delivery notes and a space for the time and signature.'),
    field('Trucks', pick),
    loose && kind === 'delivery' ? h('div', { class: 'warntext' }, `${loose} customer${loose === 1 ? ' is' : 's are'} not on a truck yet.`) : null),
  [{ label: 'Cancel' }, { label: 'Download PDF', class: 'primary', run: () => schedulePdf(kind, ctx, pick.value) }]);
}
async function schedulePdf(kind, ctx, which) {
  const JsPDF = await loadPdfLib();
  const ids = which === 'all' ? [...ctx.truckIds.filter((id) => (ctx.byTruck.get(id) || []).length), ...((ctx.byTruck.get(0) || []).length ? [0] : [])] : [Number(which)];
  if (!ids.length) throw new Error('No stops on this day');
  // Standard PDF fonts only know Latin-1: swap typographic dashes and quotes, drop the rest (emoji).
  const t = (x) => String(x ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\n\x20-\xff]/g, '').trim();
  let logoData = null;
  try { const b = await (await fetch('icons/daily-fruit-logo.png?v=1')).blob(); logoData = await new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(b); }); } catch { logoData = null; }
  const packing = kind === 'packing';
  const doc = new JsPDF({ orientation: packing ? 'portrait' : 'landscape', unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), M = 12;
  const title = packing ? 'Packing schedule' : 'Delivery schedule';
  const day = t(niceDate(ctx.date));
  const made = new Date().toLocaleString('en-ZA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const notesOf = (st) => {
    const out = [];
    if (ctx.locNotes.has(st.loc)) out.push(t(ctx.locNotes.get(st.loc)));
    for (const r of st.items) if (r.status === 'scheduled' && r.notes) out.push(`${t(r.product_name)}: ${t(r.notes)}`);
    return out.join('\n');
  };
  const prodsOf = (st) => st.items.filter((r) => r.status === 'scheduled').map((r) => `${t(r.product_name)} x ${r.quantity}`).join('\n');
  ids.forEach((vid, n) => {
    if (n) doc.addPage();
    const list = ctx.byTruck.get(vid) || [];
    const trays = list.reduce((a, st) => a + st.trays, 0);
    const v = vid ? ctx.vehicles.find((x) => x.id === vid) : null;
    let y = M;
    if (logoData) { try { doc.addImage(logoData, 'PNG', W - M - 40, y - 2, 40, 6.1); } catch { /* no logo */ } }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.text(`${title} - ${t(ctx.truckName(vid))}`, M, y + 3);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    y += 9; doc.text(`${packing ? 'For delivery on' : 'Delivery day:'} ${day}   |   ${list.length} stop${list.length === 1 ? '' : 's'}   |   ${trays} trays${v && v.description ? '   |   ' + t(v.description) : ''}`, M, y);
    y += 4;
    if (packing) {
      // Trays to lay out for this truck, per product.
      const per = new Map();
      for (const st of list) for (const r of st.items) if (r.status === 'scheduled') per.set(r.product_name, (per.get(r.product_name) || 0) + r.quantity);
      const tot = [...per].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      doc.autoTable({ startY: y + 2, margin: { left: M, right: M }, tableWidth: 110, theme: 'grid',
        head: [['Lay out for this truck', 'Qty', 'Done']], body: [...tot.map(([p, q]) => [t(p), q, '']), [{ content: 'Total', styles: { fontStyle: 'bold' } }, { content: trays, styles: { fontStyle: 'bold' } }, '']],
        styles: { fontSize: 9, cellPadding: 1.5 }, headStyles: { fillColor: [60, 60, 60] }, columnStyles: { 1: { halign: 'right', cellWidth: 14 }, 2: { cellWidth: 12 } } });
      y = doc.lastAutoTable.finalY + 4;
      doc.autoTable({ startY: y, margin: { left: M, right: M, bottom: 14 }, theme: 'grid',
        head: [['#', 'Customer', 'Products', 'Trays', 'Notes', 'Packed']],
        body: list.map((st, i) => [vid ? i + 1 : '', `${t(st.company)}\n${t(st.location)}`, prodsOf(st), st.trays, notesOf(st), '']),
        styles: { fontSize: 8.5, cellPadding: 1.5, valign: 'top' }, headStyles: { fillColor: [60, 60, 60] },
        columnStyles: { 0: { cellWidth: 8, halign: 'right' }, 1: { cellWidth: 52 }, 2: { cellWidth: 52 }, 3: { cellWidth: 12, halign: 'right' }, 5: { cellWidth: 14 } } });
    } else {
      doc.autoTable({ startY: y + 2, margin: { left: M, right: M, bottom: 14 }, theme: 'grid',
        head: [['#', 'Customer and address', 'Products', 'Trays', 'Delivery notes', 'Time', 'Name and signature']],
        body: list.map((st, i) => [vid ? i + 1 : '', `${t(st.company)}\n${t(st.location)}${st.address ? '\n' + t(st.address) : ''}`, prodsOf(st), st.trays, notesOf(st), '', '']),
        styles: { fontSize: 9, cellPadding: 1.8, valign: 'top' }, bodyStyles: { minCellHeight: 13 }, headStyles: { fillColor: [60, 60, 60] },
        columnStyles: { 0: { cellWidth: 8, halign: 'right' }, 1: { cellWidth: 70 }, 2: { cellWidth: 55 }, 3: { cellWidth: 13, halign: 'right' }, 5: { cellWidth: 18 }, 6: { cellWidth: 45 } } });
    }
  });
  // Page footers.
  const pages = doc.getNumberOfPages(), H = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i); doc.setFontSize(8); doc.setTextColor(120);
    doc.text(`${title} - ${day} - made ${made}`, M, H - 6); doc.text(`Page ${i} of ${pages}`, W - M, H - 6, { align: 'right' });
  }
  const one = ids.length === 1 ? ' ' + t(ctx.truckName(ids[0])).replace(/[^\w -]+/g, '').trim() : '';
  doc.save(`${title} ${ctx.date}${one}.pdf`);
  toast(`${title} downloaded`);
}
// ------------------------------------------------------------------------------------------------
// Stock schedule: how much of each item is needed per day for the scheduled deliveries in a date range
// ------------------------------------------------------------------------------------------------
async function viewStock(main) {
  const today = isoToday();
  const monday = (iso) => addDays(iso, -((new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7));
  const dow = (iso) => (new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7;   // Mon 0 .. Sun 6
  // Buying runs (Shane, 9 Dec 2026): stock for Mon-Tue is bought on the Fri/Sat before; for Wed-Fri on the Mon/Tue.
  const runMonTue = (mon) => ({ from: mon, to: addDays(mon, 1), buy: [addDays(mon, -3), addDays(mon, -2)], label: 'Mon–Tue', buyLabel: 'Fri/Sat' });
  const runWedFri = (mon) => ({ from: addDays(mon, 2), to: addDays(mon, 4), buy: [mon, addDays(mon, 1)], label: 'Wed–Fri', buyLabel: 'Mon/Tue' });
  const runAfter = (r) => (dow(r.from) === 0 ? runWedFri(monday(r.from)) : runMonTue(addDays(monday(r.from), 7)));
  const runBefore = (r) => (dow(r.from) === 0 ? runWedFri(addDays(r.from, -7)) : runMonTue(monday(r.from)));
  // The run being bought for now: Mon/Tue -> this Wed-Fri; Wed to Sun -> next Mon-Tue.
  const curRun = dow(today) <= 1 ? runWedFri(monday(today)) : runMonTue(addDays(monday(today), 7));
  if (!state.stockFrom) { state.stockFrom = curRun.from; state.stockTo = curRun.to; }
  if (state.stockTo < state.stockFrom) state.stockTo = state.stockFrom;
  const from = state.stockFrom, to = state.stockTo;
  const set = (f, t) => { state.stockFrom = f; state.stockTo = t; renderTab(); };
  const isRun = (dow(from) === 0 && to === addDays(from, 1)) || (dow(from) === 2 && to === addDays(from, 2));
  const selRun = isRun ? (dow(from) === 0 ? runMonTue(from) : runWedFri(monday(from))) : null;
  const DN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const shortDay = (iso) => `${DN[dow(iso)]} ${Number(iso.slice(8, 10))}`;
  const dayMon = (iso) => `${shortDay(iso)} ${MN[Number(iso.slice(5, 7)) - 1]}`;
  const runRange = (r) => `${shortDay(r.from)} – ${dayMon(r.to)}`;
  const runBtn = (r) => h('button', { class: r.from === from && r.to === to ? 'primary' : '', title: `Bought ${shortDay(r.buy[0])} / ${shortDay(r.buy[1])}`,
    onclick: () => set(r.from, r.to) }, runRange(r));
  const nextRun = runAfter(curRun);
  const runSeg = h('span', { class: 'runbar' }, h('b', {}, 'Buying for: '),
    h('span', { class: 'seg' },
      h('button', { title: 'Previous buying run', onclick: () => { const r = runBefore(selRun || curRun); set(r.from, r.to); } }, '‹'),
      runBtn(curRun), runBtn(nextRun),
      h('button', { title: 'Next buying run', onclick: () => { const r = runAfter(selRun || curRun); set(r.from, r.to); } }, '›')));
  const runNote = h('div', { class: 'help noprint', style: 'margin:-4px 0 8px' }, selRun ? h('span', { class: 'muted' }, `Stock for ${runRange(selRun)}: bought ${shortDay(selRun.buy[0])} and ${dayMon(selRun.buy[1])}`)
      : h('span', { class: 'muted' }, 'Mon–Tue stock is bought on the Fri/Sat before; Wed–Fri stock on the Mon/Tue.'));
  const fromIn = h('input', { type: 'date', value: from, onchange: (e) => set(e.target.value, to < e.target.value ? e.target.value : to) });
  const toIn = h('input', { type: 'date', value: to, onchange: (e) => set(from, e.target.value) });
  const quick = (label, f, t) => h('button', { class: f === from && t === to ? 'primary' : '', onclick: () => set(f, t) }, label);
  const days = [];
  for (let d = from; d <= to && days.length < 62; d = addDays(d, 1)) days.push(d);
  const toolbar = h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Stock schedule'), runSeg,
    h('span', { class: 'spacer' }), h('button', { onclick: () => window.print() }, '🖨 Print'), h('button', { onclick: () => csv() }, '⬇ CSV'));
  const otherBar = h('div', { class: 'toolbar noprint' }, h('span', { class: 'muted' }, 'Other days:'),
    h('label', { class: 'muted' }, 'From ', fromIn), h('label', { class: 'muted' }, 'to ', toIn),
    h('span', { class: 'seg' }, quick('Tomorrow', addDays(today, 1), addDays(today, 1)), quick('Next 7 days', addDays(today, 1), addDays(today, 7)),
      quick('This week', monday(today), addDays(monday(today), 6)), quick('Next week', addDays(monday(today), 7), addDays(monday(today), 13))));
  if (days.length && days[days.length - 1] < to) otherBar.append(h('span', { class: 'warntext' }, 'Showing the first 62 days'));
  const last = days[days.length - 1];
  const [needs, totals] = await Promise.all([
    qAll(() => sb.from('fruit_needs').select('item_id,item_name,delivery_date,quantity').eq('branch_id', state.branchId).gte('delivery_date', from).lte('delivery_date', last).order('item_name')),
    q(sb.from('daily_totals').select('delivery_date,deliveries,trays').eq('branch_id', state.branchId).gte('delivery_date', from).lte('delivery_date', last)),
  ]);
  const items = new Map();
  for (const n of needs) {
    if (!items.has(n.item_id)) items.set(n.item_id, { id: n.item_id, name: n.item_name, byDay: {}, total: 0 });
    const it = items.get(n.item_id); it.byDay[n.delivery_date] = (it.byDay[n.delivery_date] || 0) + Number(n.quantity); it.total += Number(n.quantity);
  }
  const list = [...items.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const dayTotal = (d) => list.reduce((s2, it) => s2 + (it.byDay[d] || 0), 0);
  const dayLabel = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const rangeLabel = from === last ? niceDate(from) : `${niceDate(from)} to ${niceDate(last)}`;
  const busiest = days.reduce((best, d) => (dayTotal(d) > dayTotal(best || d) ? d : (best || d)), null);
  const tot = new Map(totals.map((t) => [t.delivery_date, t]));

  // Which products need this item (and how many of them), for one day or the whole range.
  const breakdown = async (it, d) => {
    const f = d || from, t = d || last;
    const [prods, defs] = await Promise.all([
      q(sb.rpc('sales_by_product', { p_branch: state.branchId, p_from: f, p_to: t })),
      qAll(() => sb.from('product_items').select('product_id,item_id,quantity').eq('branch_id', state.branchId)),
    ]);
    const rows = [];
    for (const p of prods) {
      for (const x of defs.filter((y) => y.product_id === p.product_id && (!it || y.item_id === it.id))) {
        rows.push({ product: p.product_name, trays: Number(p.trays), each: x.quantity, need: Number(p.trays) * x.quantity, item: (items.get(x.item_id) || {}).name || '' });
      }
    }
    rows.sort((a, b) => b.need - a.need);
    const dlg = dialog(`${it ? it.name : 'All items'} — ${d ? niceDate(d) : rangeLabel}`, rows.length ? h('div', { class: 'dlist' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Product'), it ? null : h('th', {}, 'Item'), h('th', { class: 'num' }, 'Ordered'), h('th', { class: 'num' }, 'Each has'), h('th', { class: 'num' }, 'Needed'))),
      h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, r.product), it ? null : h('td', {}, r.item), h('td', { class: 'num' }, r.trays), h('td', { class: 'num' }, r.each), h('td', { class: 'num' }, r.need)))),
      h('tfoot', {}, h('tr', {}, h('th', {}, 'Total'), it ? null : h('th', {}), h('th', {}), h('th', {}), h('th', { class: 'num' }, rows.reduce((s2, r) => s2 + r.need, 0))))))
      : h('div', { class: 'empty' }, 'Nothing needed.'), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const dayDialog = (d) => {
    const rows = list.filter((it) => it.byDay[d]).sort((a, b) => b.byDay[d] - a.byDay[d]);
    const t = tot.get(d);
    const dlg = dialog(`Stock needed — ${niceDate(d)}`, h('div', {}, t ? h('div', { class: 'muted', style: 'margin-bottom:8px' }, `${t.deliveries} deliveries · ${t.trays} trays`) : null,
      rows.length ? h('div', { class: 'dlist' }, h('table', {}, h('tbody', {}, rows.map((it) => h('tr', { class: 'click', onclick: () => { dlg.close(); breakdown(it, d); } },
        h('td', {}, it.name), h('td', { class: 'num' }, it.byDay[d])))))) : h('div', { class: 'empty' }, 'Nothing needed.')),
    [{ label: 'Open delivery schedule', run: () => { openDay(d); } }, { label: 'Close' }]);
  };
  const csv = () => {
    const esc = (v) => (/[",\n]/.test(String(v)) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v));
    const lines = [['Item', ...days, 'Total'].map(esc).join(',')];
    for (const it of list) lines.push([it.name, ...days.map((d) => it.byDay[d] || 0), it.total].map(esc).join(','));
    lines.push(['Total', ...days.map(dayTotal), list.reduce((s2, it) => s2 + it.total, 0)].map(esc).join(','));
    const a = h('a', { href: URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv' })), download: `stock-schedule_${from}_${last}.csv` });
    document.body.append(a); a.click(); a.remove();
  };

  const grid = list.length ? h('div', { class: 'panel stockgrid' }, h('table', {},
    h('thead', {}, h('tr', {}, h('th', { class: 'stick' }, 'Item'), days.map((d) => h('th', { class: 'num click', onclick: () => dayDialog(d), title: 'What is needed this day' },
      dayLabel(d))), days.length > 1 ? h('th', { class: 'num tot' }, 'Total') : null)),
    h('tbody', {}, list.map((it) => h('tr', {}, h('td', { class: 'stick click', onclick: () => breakdown(it, null) }, it.name),
      days.map((d) => h('td', { class: 'num' + (it.byDay[d] ? ' click' : ' muted'), onclick: it.byDay[d] ? () => breakdown(it, d) : null }, it.byDay[d] || '–')),
      days.length > 1 ? h('td', { class: 'num tot' }, it.total) : null))),
    h('tfoot', {}, h('tr', {}, h('th', { class: 'stick' }, 'Total'), days.map((d) => h('th', { class: 'num' }, dayTotal(d) || '–')),
      days.length > 1 ? h('th', { class: 'num tot' }, list.reduce((s2, it) => s2 + it.total, 0)) : null))))
    : h('div', { class: 'panel' }, h('div', { class: 'empty' }, 'No deliveries scheduled in these days.'));
  main.replaceChildren(toolbar, runNote, otherBar,
    h('div', { class: 'tiles' },
      tile('Items needed', list.length, () => breakdown(null, null)),
      tile('Total units', list.reduce((s2, it) => s2 + it.total, 0), () => breakdown(null, null)),
      tile('Deliveries', totals.reduce((s2, t) => s2 + t.deliveries, 0), () => openDay(from)),
      tile('Busiest day', busiest && dayTotal(busiest) ? dayLabel(busiest) : '–', busiest ? () => dayDialog(busiest) : null)),
    h('div', { class: 'help muted noprint' }, `${rangeLabel}: scheduled deliveries × what is in each product (skipped days left out). Tap an item, day or number to see the products behind it.`),
    h('h2', { class: 'printonly' }, `Stock schedule — ${rangeLabel}`), grid);
}

const weekdayName = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'long', timeZone: 'UTC' });
function renderTabKeepScroll() { const y = window.scrollY; return Promise.resolve(renderTab()).then(() => { if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y); }); }

// Week grid: trucks down, Monday to Sunday across, stops · trays in each square.
async function viewScheduleWeek(main, toolbar) {
  const d = new Date(state.date + 'T12:00:00Z');
  const monday = addDays(state.date, -((d.getUTCDay() + 6) % 7));
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(monday, i));
  const [stops, vehicles, holNote] = await Promise.all([
    q(sb.from('tray_stops').select('delivery_date,vehicle_id,total_qty').eq('branch_id', state.branchId)
      .gte('delivery_date', days[0]).lte('delivery_date', days[6]).range(0, 9999)),
    q(sb.from('vehicles').select('id,number,name').eq('branch_id', state.branchId).eq('active', true).order('number')),
    holidayNote(monday),
  ]);
  const cell = new Map();
  for (const st of stops) {
    const k = (st.vehicle_id || 0) + '|' + st.delivery_date;
    const c = cell.get(k) || { n: 0, t: 0 }; c.n++; c.t += st.total_qty; cell.set(k, c);
  }
  const rowsOf = [{ id: 0, label: NO_TRUCK }, ...vehicles.map((v) => ({ id: v.id, label: `(${v.number}) ${v.name}` }))];
  const tot = (day) => stops.filter((s2) => s2.delivery_date === day);
  // Search: the week's matching customers per truck and day (🔍 n in the square); tapping it opens the day with the search kept.
  // Only the table is redrawn while typing, so the search box keeps its place.
  const sInfo = h('span', { class: 'muted sinfo' });
  const tableBox = h('div', { class: 'panel' });
  const draw = (found) => tableBox.replaceChildren(h('table', { class: 'week' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Truck'), days.map((day) => h('th', { class: 'num' + (day === state.date ? ' today' : '') },
      new Date(day + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', timeZone: 'UTC' }))))),
    h('tbody', {}, rowsOf.map((v) => h('tr', { class: v.id ? '' : 'warnrow' }, h('td', {}, v.label), days.map((day) => {
      const c = cell.get(v.id + '|' + day), f = found.get(v.id + '|' + day);
      return h('td', { class: 'num click' + (c && !v.id ? ' warntext' : '') + (f ? ' hit' : ''), onclick: () => openDay(day, v.label) },
        c ? [h('b', {}, c.n), h('div', { class: 'muted small' }, c.t)] : h('span', { class: 'muted' }, '–'), f ? h('div', { class: 'hitn' }, `🔍 ${f}`) : null);
    })))),
    h('tfoot', {}, h('tr', {}, h('th', {}, 'Total'), days.map((day) => { const l = tot(day);
      return h('th', { class: 'num' }, l.length ? [h('b', {}, l.length), h('div', { class: 'muted small' }, l.reduce((s2, x) => s2 + x.total_qty, 0))] : '–'); })))));
  let seq = 0;
  const search = async () => {
    const my = ++seq, found = new Map();
    if (!schedWords().length) { sInfo.replaceChildren(); draw(found); return; }
    sInfo.replaceChildren('Searching…');
    const list = await schedSearchStops(days[0], days[6]);
    if (my !== seq) return;
    for (const x of list) { const k = x.vid + '|' + x.date; found.set(k, (found.get(k) || 0) + 1); }
    sInfo.replaceChildren(list.length ? `${list.length} stop${list.length === 1 ? '' : 's'} this week` : 'Nothing this week matches',
      h('button', { class: 'link', onclick: otherDaysDialog }, 'Other days…'));
    draw(found);
  };
  let sTimer = 0;
  const sIn = h('input', { type: 'search', placeholder: 'Search customer, location, address or product…', value: state.schedSearch || '',
    oninput: () => { clearTimeout(sTimer); sTimer = setTimeout(() => { state.schedSearch = sIn.value; search().catch(fail); }, 350); } });
  await search();
  main.replaceChildren(toolbar, holNote,
    h('div', { class: 'schedsearch' }, sIn, sInfo),
    h('div', { class: 'help muted' }, 'Big number: stops; small number: trays. Tap a square to open that truck on that day.'),
    tableBox);
}
// A stat tile; with onClick it opens the records behind the number (Shane's rule: every tile is clickable).
const tile = (label, value, onClick, cls) => h('div', { class: 'tile' + (onClick ? ' click' : '') + (cls ? ' ' + cls : ''),
  onclick: onClick || null, role: onClick ? 'button' : null, tabindex: onClick ? 0 : null,
  onkeydown: onClick ? (e) => { if (e.key === 'Enter') onClick(); } : null },
h('div', { class: 'label' }, label), h('div', { class: 'value' }, value));
const NO_TRUCK = 'Not on a truck';
// Delivery schedule search (Shane, 17 Dec 2026): every word must appear somewhere in the stop (customer, location, address,
// product, notes). The same words go to the database for the week view and "Other days" (characters PostgREST's or() can't take dropped).
const schedWords = () => (state.schedSearch || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
// Every scheduled delivery matching the search from `from` to `to`, one row per day + truck + location. The database gets the
// longest word (characters PostgREST's or() can't take dropped); the other words are checked here.
async function schedSearchStops(from, to) {
  const words = schedWords(), longest = words.slice().sort((a, b) => b.length - a.length)[0].replace(/[%,()*\\"]/g, '');
  const cols = ['company_name', 'location_name', 'location_address', 'product_name'];
  const rows = await qAll(() => {
    let query = sb.from('schedule_view').select('delivery_date,vehicle_id,vehicle_number,vehicle_name,location_id,company_name,location_name,location_address,product_name,quantity')
      .eq('branch_id', state.branchId).eq('status', 'scheduled').gte('delivery_date', from).lte('delivery_date', to);
    if (longest) query = query.or(cols.map((c) => `${c}.ilike.*${longest}*`).join(','));
    return query.order('delivery_date').order('company_name');
  });
  const by = new Map();
  for (const r of rows) {
    const text = cols.map((c) => r[c] || '').join(' | ').toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    const k = r.delivery_date + '|' + (r.vehicle_id || 0) + '|' + r.location_id;
    if (!by.has(k)) by.set(k, { date: r.delivery_date, veh: vehicleKey(r), vid: r.vehicle_id || 0, company: r.company_name, location: r.location_name, trays: 0 });
    by.get(k).trays += r.quantity;
  }
  return [...by.values()];
}
function otherDaysDialog() {
  const from = addDays(isoToday(), -7), to = addDays(isoToday(), 56);
  const box = h('div', { class: 'dlist' }, loading('Searching…'));
  const dlg = dialog(`"${state.schedSearch.trim()}" — last week and the next 8 weeks`, box, [{ label: 'Close' }]);
  dlg.classList.add('wide');
  schedSearchStops(from, to).then((list) => {
    box.replaceChildren(list.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Truck'), h('th', {}, 'Customer'), h('th', { class: 'num' }, 'Trays'))),
      h('tbody', {}, list.map((x) => h('tr', { class: 'click' + (x.date === state.date ? ' sel' : ''), onclick: () => { dlg.close(); openDay(x.date, x.veh); } },
        h('td', {}, niceDate(x.date)), h('td', { class: x.vid ? '' : 'warntext' }, x.veh),
        h('td', {}, x.company, h('div', { class: 'muted' }, x.location)), h('td', { class: 'num' }, x.trays)))))
      : h('div', { class: 'empty' }, 'No deliveries match from ' + niceDate(from) + ' to ' + niceDate(to) + '.'));
  }).catch((err) => box.replaceChildren(h('div', { class: 'empty' }, 'Could not search: ' + (err.message || err))));
}
const vehicleKey = (r) => (r.vehicle_id ? `(${r.vehicle_number}) ${r.vehicle_name}` : NO_TRUCK);

// Deliveries as a table; on a phone the location and notes fold under the customer.
function deliveryTable(list, vehicles, opt) {
  const o = opt || {};
  return h('table', {}, h('thead', {}, h('tr', {}, o.seq ? h('th', { class: 'num' }, '#') : null, o.date ? h('th', {}, 'Day') : null,
    o.truck ? h('th', {}, 'Truck') : null,
    h('th', {}, 'Customer'), h('th', { class: 'hide-sm' }, 'Location'), h('th', {}, 'Product'), h('th', { class: 'num' }, 'Qty'),
    h('th', { class: 'num hide-sm' }, 'Amount'), h('th', { class: 'hide-sm' }, 'Notes'))),
  h('tbody', {}, list.map((r) => h('tr', { class: 'click' + (r.status === 'skipped' ? ' skipped' : ''), onclick: () => editDelivery(r, vehicles) },
    o.seq ? h('td', { class: 'num muted' }, r.route_seq ?? '') : null, o.date ? h('td', {}, niceDate(r.delivery_date)) : null,
    o.truck ? h('td', { class: r.vehicle_id ? '' : 'warntext' }, vehicleKey(r)) : null,
    h('td', {}, r.company_name, h('div', { class: 'muted show-sm' }, r.location_name), r.notes ? h('div', { class: 'muted show-sm' }, '📝 ', r.notes) : null),
    h('td', { class: 'hide-sm' }, r.location_name, h('div', { class: 'muted' }, r.location_address)),
    h('td', {}, r.product_name, r.is_manual ? h('span', { class: 'badge manual', title: 'Changed by hand' }, 'changed') : null),
    h('td', { class: 'num' }, r.quantity), h('td', { class: 'num hide-sm' }, money(r.amount)), h('td', { class: 'hide-sm' }, r.notes || '')))));
}
// A list of deliveries in a window; tapping one opens it for editing.
function deliveriesDialog(title, list, vehicles, opt) {
  const dlg = dialog(title, list.length ? h('div', { class: 'dlist', onclick: () => dlg.close() }, deliveryTable(list, vehicles, { truck: true, ...(opt || {}) }))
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
  if (!state.dashMonth) state.dashMonth = today.slice(0, 8) + '01';
  const mStart = state.dashMonth;
  const monthEndOf = (first) => addDays(addDays(first, 32).slice(0, 8) + '01', -1);
  const mEnd = monthEndOf(mStart);
  const prevStart = addDays(mStart, -1).slice(0, 8) + '01';
  const prevEnd = addDays(mStart, -1);
  let chartStart = mStart;
  for (let i = 0; i < 11; i++) chartStart = addDays(chartStart, -1).slice(0, 8) + '01';
  const weekEnd = addDays(today, 6);
  const b = state.branchId;
  const monthLabel = (first) => new Date(first + 'T12:00:00Z').toLocaleDateString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const shortMonth = (first) => new Date(first + 'T12:00:00Z').toLocaleDateString('en-ZA', { month: 'short', timeZone: 'UTC' });
  const [totals, custs, prods, changes, lines, overdueInv] = await Promise.all([
    qAll(() => sb.from('daily_totals').select('*').eq('branch_id', b).gte('delivery_date', chartStart).lte('delivery_date', mEnd).order('delivery_date')),
    q(sb.rpc('sales_by_customer', { p_branch: b, p_from: mStart, p_to: mEnd })),
    q(sb.rpc('sales_by_product', { p_branch: b, p_from: mStart, p_to: mEnd })),
    q(sb.rpc('customer_changes', { p_branch: b, p_from: mStart, p_to: mEnd })),
    qAll(() => sb.from('order_lines_view').select('*').eq('branch_id', b).eq('is_current', true).order('start_date')),
    // Invoices past their invoice day with deliveries on no Sage document (Shane: no order may go uninvoiced).
    qAll(() => sb.from('invoices_due').select('invoice_key,period_from,open_incl,first_open').eq('branch_id', b).gt('open_deliveries', 0).lt('ready_on', today).order('invoice_key').order('period_from')).catch(() => []),
  ]);
  const syncStuck = await sageSyncStuck(b);
  const sum = (list, k) => list.reduce((s2, t) => s2 + Number(t[k] || 0), 0);
  const inRange = (from, to) => totals.filter((t) => t.delivery_date >= from && t.delivery_date <= to);
  const month = inRange(mStart, mEnd);
  const cut = today < mStart ? addDays(mStart, -1) : (today > mEnd ? mEnd : today);
  const soFar = month.filter((t) => t.delivery_date <= cut);
  const ahead = month.filter((t) => t.delivery_date > cut);
  const prev = inRange(prevStart, prevEnd);
  // Same days of last month as "so far" this month (for a fair comparison).
  const dayNo = Number(cut.slice(8, 10)) || 0;
  const prevSameEnd = cut < mStart ? addDays(prevStart, -1) : (dayNo >= Number(prevEnd.slice(8, 10)) ? prevEnd : prevStart.slice(0, 8) + String(dayNo).padStart(2, '0'));
  const prevSame = inRange(prevStart, prevSameEnd);
  const pct = (a2, b2) => (b2 > 0 ? Math.round((a2 - b2) / b2 * 100) : null);
  const delta = (p) => (p == null ? null : h('div', { class: 'delta ' + (p >= 0 ? 'up' : 'down') }, (p >= 0 ? '▲ ' : '▼ ') + Math.abs(p) + '%'));
  const ftile = (label, value, sub, onClick, cls) => { const t = tile(label, value, onClick, cls); if (sub) t.append(...[].concat(sub).filter(Boolean)); return t; };
  const isCurrent = mStart === today.slice(0, 8) + '01';

  const dayTable = (title, list) => {
    const dlg = dialog(title, list.length ? h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Day'),
      h('th', { class: 'num' }, 'Deliveries'), h('th', { class: 'num' }, 'Trays'), h('th', { class: 'num' }, 'Value'), h('th', { class: 'num hide-sm' }, 'Skipped'))),
    h('tbody', {}, list.map((t) => h('tr', { class: 'click', onclick: () => { dlg.close(); openDay(t.delivery_date); } },
      h('td', {}, niceDate(t.delivery_date)), h('td', { class: 'num' }, t.deliveries), h('td', { class: 'num' }, t.trays), h('td', { class: 'num' }, money(t.value)),
      h('td', { class: 'num hide-sm' }, t.skipped ? `${t.skipped} (${money(t.skipped_value)})` : '')))),
    h('tfoot', {}, h('tr', {}, h('th', {}, 'Total'), h('th', { class: 'num' }, sum(list, 'deliveries')), h('th', { class: 'num' }, sum(list, 'trays')),
      h('th', { class: 'num' }, money(sum(list, 'value'))), h('th', { class: 'num hide-sm' }, money(sum(list, 'skipped_value'))))))) : h('div', { class: 'empty' }, 'No deliveries.'), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const companyDialog = async (c) => {
    const rows = await qAll(() => sb.from('schedule_view').select('*').eq('branch_id', b).eq('company_id', c.company_id)
      .gte('delivery_date', mStart).lte('delivery_date', mEnd).order('delivery_date').order('location_name'));
    deliveriesDialog(`${c.company_name} — ${monthLabel(mStart)} (${money(c.value)})`, rows, null, { date: true });
  };
  const productDialog = async (p) => {
    const rows = await qAll(() => sb.from('schedule_view').select('company_id,company_name,quantity,amount,status').eq('branch_id', b).eq('product_id', p.product_id)
      .eq('status', 'scheduled').gte('delivery_date', mStart).lte('delivery_date', mEnd));
    const by = new Map();
    for (const r of rows) { const x = by.get(r.company_id) || { company_id: r.company_id, company_name: r.company_name, deliveries: 0, trays: 0, value: 0 }; x.deliveries++; x.trays += r.quantity; x.value += Number(r.amount); by.set(r.company_id, x); }
    const list = [...by.values()].sort((x, y) => y.value - x.value);
    const dlg = dialog(`${p.product_name} — ${monthLabel(mStart)}`, h('div', { class: 'dlist' }, salesTable(list, 'Customer', (x) => { dlg.close(); companyDialog(x); })), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const salesTable = (list, what, onRow, nameKey) => h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, what), h('th', { class: 'num hide-sm' }, 'Deliveries'),
    h('th', { class: 'num' }, 'Trays'), h('th', { class: 'num' }, 'Value'))),
  h('tbody', {}, list.map((x) => h('tr', { class: 'click', onclick: () => onRow(x) }, h('td', {}, x[nameKey || 'company_name']),
    h('td', { class: 'num hide-sm' }, x.deliveries), h('td', { class: 'num' }, x.trays), h('td', { class: 'num' }, money(x.value))))));
  const allDialog = (title, list, what, onRow, nameKey) => {
    const dlg = dialog(title, h('div', { class: 'dlist' }, salesTable(list, what, (x) => { dlg.close(); onRow(x); }, nameKey)), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };

  // ---- Sales tiles
  const monthTotal = sum(month, 'value');
  const deliveriesN = sum(month, 'deliveries');
  const salesTiles = h('div', { class: 'tiles' },
    ftile(isCurrent ? 'Sales so far' : 'Sales', money(sum(soFar, 'value')),
      [delta(pct(sum(soFar, 'value'), sum(prevSame, 'value'))), h('div', { class: 'sub' }, isCurrent ? `to ${niceDate(cut)} · vs same days last month` : 'vs last month')],
      () => dayTable(`${monthLabel(mStart)}: delivered so far`, soFar)),
    ftile('Still scheduled', money(sum(ahead, 'value')), h('div', { class: 'sub' }, `${sum(ahead, 'deliveries')} deliveries to come`),
      () => dayTable(`${monthLabel(mStart)}: still scheduled`, ahead)),
    ftile('Month total', money(monthTotal), [delta(pct(monthTotal, sum(prev, 'value'))), h('div', { class: 'sub' }, 'vs ' + monthLabel(prevStart))],
      () => dayTable(`${monthLabel(mStart)}: every day`, month)),
    ftile(monthLabel(prevStart), money(sum(prev, 'value')), h('div', { class: 'sub' }, `${sum(prev, 'deliveries')} deliveries`),
      () => dayTable(`${monthLabel(prevStart)}: every day`, prev)),
    ftile('Average per delivery', money(deliveriesN ? monthTotal / deliveriesN : 0), h('div', { class: 'sub' }, `${deliveriesN} deliveries · ${sum(month, 'trays')} trays`),
      () => allDialog(`${monthLabel(mStart)}: sales per product`, prods, 'Product', productDialog, 'product_name')),
    ftile('Lost to skips', money(sum(month, 'skipped_value')), h('div', { class: 'sub' }, `${sum(month, 'skipped')} skipped deliveries`),
      async () => {
        const rows = await qAll(() => sb.from('schedule_view').select('*').eq('branch_id', b).eq('status', 'skipped').gte('delivery_date', mStart).lte('delivery_date', mEnd).order('delivery_date'));
        deliveriesDialog(`Skipped — ${monthLabel(mStart)}`, rows, null, { date: true });
      }, sum(month, 'skipped_value') ? 'warn' : ''));

  // ---- 12-month chart (single series; the current month split into delivered / still scheduled)
  const months = [];
  for (let m = chartStart; m <= mStart; m = addDays(monthEndOf(m), 1)) {
    const l = inRange(m, monthEndOf(m));
    const done = l.filter((t) => t.delivery_date <= today);
    months.push({ first: m, total: sum(l, 'value'), done: sum(done, 'value'), list: l });
  }
  const chart = salesChart(months, today, (m) => dayTable(`${monthLabel(m.first)}: every day`, m.list), shortMonth, Math.max(300, Math.min(1360, main.clientWidth || 760) - 26));

  // ---- Customers & orders
  const regular = lines.filter((l) => l.frequency !== 'once');
  const activeCos = new Map();
  for (const l of regular) {
    if (l.start_date > today) continue;
    const x = activeCos.get(l.company_id) || { company_id: l.company_id, company_name: l.company_name, lines: 0, locations: new Set() };
    x.lines++; x.locations.add(l.location_id); activeCos.set(l.company_id, x);
  }
  const starting = regular.filter((l) => l.start_date >= today && l.start_date <= weekEnd);
  const ending = regular.filter((l) => l.end_date && l.end_date >= today && l.end_date <= weekEnd);
  const onceMonth = lines.filter((l) => l.frequency === 'once' && l.start_date >= mStart && l.start_date <= mEnd);
  const newCos = changes.filter((c) => c.kind === 'new');
  const stopCos = changes.filter((c) => c.kind === 'stopping');
  const linesDialog = (title, list, dateKey) => {
    const dlg = dialog(title, list.length ? h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, dateKey === 'end_date' ? 'Last day' : 'From'),
      h('th', {}, 'Customer'), h('th', {}, 'Product'), h('th', { class: 'num' }, 'Qty'), h('th', { class: 'hide-sm' }, 'How often'))),
    h('tbody', {}, [...list].sort((x, y) => String(x[dateKey]).localeCompare(String(y[dateKey]))).map((r) => h('tr', { class: 'click',
      onclick: () => { dlg.close(); editLine(r, async () => renderTabKeepScroll()); } },
    h('td', {}, niceDate(r[dateKey])), h('td', {}, r.company_name, h('div', { class: 'muted' }, r.location_name)), h('td', {}, r.product_name),
    h('td', { class: 'num' }, r.quantity), h('td', { class: 'hide-sm' }, FREQ_LABEL[r.frequency], r.frequency !== 'once' ? h('div', { class: 'muted' }, daysLabel(r.weekdays)) : null))))))
      : h('div', { class: 'empty' }, 'None.'), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const changesDialog = (title, list) => {
    const dlg = dialog(title, list.length ? h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Customer'),
      h('th', {}, 'First delivery'), h('th', {}, 'Last delivery'), h('th', { class: 'num' }, 'This month'))),
    h('tbody', {}, list.map((c) => h('tr', { class: 'click', onclick: () => { dlg.close(); companyDialog(c); } }, h('td', {}, c.company_name),
      h('td', {}, niceDate(c.first_date)), h('td', {}, niceDate(c.last_date)), h('td', { class: 'num' }, money(c.value))))))) : h('div', { class: 'empty' }, 'None.'), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const activeList = [...activeCos.values()].sort((x, y) => x.company_name.localeCompare(y.company_name));
  const orderTiles = h('div', { class: 'tiles' },
    ftile('Active customers', activeList.length, h('div', { class: 'sub' }, `${new Set(activeList.flatMap((x) => [...x.locations])).size} delivery locations`), () => {
      const dlg = dialog('Active customers (regular orders running today)', h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Customer'),
        h('th', { class: 'num' }, 'Locations'), h('th', { class: 'num' }, 'Order lines'))), h('tbody', {}, activeList.map((x) => h('tr', { class: 'click',
        onclick: () => { dlg.close(); companyDialog(x); } }, h('td', {}, x.company_name), h('td', { class: 'num' }, x.locations.size), h('td', { class: 'num' }, x.lines)))))), [{ label: 'Close' }]);
      dlg.classList.add('wide');
    }),
    ftile('Regular order lines', regular.filter((l) => l.start_date <= today).length, h('div', { class: 'sub' }, 'weekly and fortnightly'), () => { state.custFilter = ''; goTab('customers'); }),
    ftile('New customers', newCos.length, h('div', { class: 'sub' }, 'first delivery this month'), () => changesDialog(`New customers — ${monthLabel(mStart)}`, newCos), newCos.length ? 'good' : ''),
    ftile('Customers stopping', stopCos.length, h('div', { class: 'sub' }, 'last delivery this month'), () => changesDialog(`Customers stopping — ${monthLabel(mStart)}`, stopCos), stopCos.length ? 'warn' : ''),
    ftile('Orders starting', starting.length, h('div', { class: 'sub' }, 'regular, next 7 days'), () => linesDialog('Regular orders starting in the next 7 days', starting, 'start_date')),
    ftile('Orders ending', ending.length, h('div', { class: 'sub' }, 'regular, next 7 days'), () => linesDialog('Regular orders ending in the next 7 days', ending, 'end_date'), ending.length ? 'warn' : ''),
    ftile('Once-off orders', onceMonth.length, h('div', { class: 'sub' }, 'this month'), () => linesDialog(`Once-off orders — ${monthLabel(mStart)}`, onceMonth, 'start_date')));

  const topPanel = (title, list, what, onRow, nameKey, allTitle) => h('div', { class: 'panel' },
    h('div', { class: 'head' }, title, h('span', { class: 'spacer' }), list.length > 10 ? h('button', { onclick: () => allDialog(allTitle, list, what, onRow, nameKey) }, `All ${list.length} ›`) : null),
    list.length ? salesTable(list.slice(0, 10), what, onRow, nameKey) : h('div', { class: 'empty' }, 'No sales.'));

  const goMonth = (n) => { let m = mStart; if (n < 0) m = prevStart; else m = addDays(mEnd, 1); state.dashMonth = m; renderTab(); };
  main.replaceChildren(
    h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Dashboard'), h('button', { onclick: () => goMonth(-1) }, '‹'),
      h('b', { class: 'monthname' }, monthLabel(mStart)), h('button', { onclick: () => goMonth(1) }, '›'),
      isCurrent ? null : h('button', { onclick: () => { state.dashMonth = null; renderTab(); } }, 'This month'),
      h('span', { class: 'spacer' }), h('button', { onclick: () => renderTab() }, '↻ Refresh')),
    overdueInv.length ? h('div', { class: 'alertbar click', onclick: () => { state.invMode = 'overdue'; goTab('invoicing'); } },
      h('b', {}, `⚠ ${overdueInv.length} invoice${overdueInv.length === 1 ? ' is' : 's are'} past the invoice day with deliveries not in Sage`),
      h('span', {}, `${money(overdueInv.reduce((t, r) => t + Number(r.open_incl), 0))} · oldest delivery ${shortDay(overdueInv.reduce((m, r) => (r.first_open < m ? r.first_open : m), overdueInv[0].first_open))}`),
      h('span', { class: 'spacer' }), h('button', {}, 'Open Invoicing')) : null,
    sageSyncBar(syncStuck, () => { state.invMode = 'sync'; goTab('invoicing'); }),
    h('h2', {}, 'Sales'), salesTiles,
    h('div', { class: 'panel' }, h('div', { class: 'head' }, 'Sales per month', h('span', { class: 'muted' }, 'last 12 months · tap a month for its days')), chart),
    h('div', { class: 'muted pad0' }, 'Scheduled deliveries at the price on each delivery (excl. skipped). Months before December 2026 come from Creator and are valued at today\'s prices; Books holds the invoiced figures.'),
    h('h2', {}, 'Customers and orders'), orderTiles,
    h('div', { class: 'grid2 wide2' },
      topPanel(`Top customers — ${monthLabel(mStart)}`, custs, 'Customer', companyDialog, 'company_name', `All customers — ${monthLabel(mStart)}`),
      topPanel(`Top products — ${monthLabel(mStart)}`, prods, 'Product', productDialog, 'product_name', `All products — ${monthLabel(mStart)}`)));
}

// All rows of a query, 1,000 at a time (the API returns at most 1,000 per request).
// Every row of a list. The server sends at most 1000 rows per request: after a full first page the next pages are asked for
// 3 at a time instead of one after another (each request is ~0.25-0.5 s from South Africa; Shane, 11 Dec 2026: pages slow).
async function qAll(make) {
  const out = await q(make().range(0, 999));
  for (let from = 1000; out.length === from; from += 3000) {
    const pages = await Promise.all([0, 1, 2].map((i) => q(make().range(from + i * 1000, from + i * 1000 + 999))));
    for (const page of pages) { out.push(...page); if (page.length < 1000) return out; }
  }
  return out;
}

// Monthly sales bars (SVG). One series; the current month shows delivered (solid) and still scheduled (hatched).
function salesChart(months, today, onPick, shortMonth, width) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = (tag, attrs, ...kids) => { const el = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v); kids.forEach((k) => k && el.append(k)); return el; };
  const W = width || 760, H = W < 500 ? 200 : 240, L = 46, R = 8, T = 20, B = 26;
  const max = Math.max(1, ...months.map((m) => m.total));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / step) * step;
  const y = (v) => T + (H - T - B) * (1 - v / top);
  const band = (W - L - R) / months.length;
  const bw = Math.min(24, band * 0.6);
  const short = (v) => (v >= 1e6 ? 'R' + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'm' : v >= 1e3 ? 'R' + Math.round(v / 1e3) + 'k' : 'R' + Math.round(v));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'chart', role: 'img', 'aria-label': 'Sales per month' },
    s('defs', {}, s('pattern', { id: 'hatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
      s('rect', { width: 6, height: 6, fill: '#fbeadf' }), s('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: '#DE6D2A', 'stroke-width': 2 }))));
  for (let i = 0; i <= 2; i++) {
    const v = top * i / 2;
    svg.append(s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: '#e1e5e1', 'stroke-width': 1 }),
      s('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'ax' }, document.createTextNode(short(v))));
  }
  const tip = h('div', { class: 'charttip' });
  const bar = (x, y0, y1, fill, rounded) => {
    const hgt = Math.max(0, y1 - y0);
    if (!hgt) return null;
    if (!rounded) return s('rect', { x, y: y0, width: bw, height: hgt, fill });
    const r = Math.min(4, hgt);
    return s('path', { d: `M${x},${y1} V${y0 + r} Q${x},${y0} ${x + r},${y0} H${x + bw - r} Q${x + bw},${y0} ${x + bw},${y0 + r} V${y1} Z`, fill });
  };
  const curMonth = today.slice(0, 8) + '01';
  months.forEach((m, i) => {
    const x = L + band * i + (band - bw) / 2;
    const base = y(0);
    const g = s('g', { class: 'barg' });
    const split = m.first === curMonth && m.total > m.done;
    if (split) {
      const yDone = y(m.done), yTot = y(m.total);
      g.append(...[bar(x, yTot, yDone - (m.done ? 2 : 0), 'url(#hatch)', true), bar(x, yDone, base, '#DE6D2A', false)].filter(Boolean));
    } else {
      const b2 = bar(x, y(m.total), base, '#DE6D2A', true); if (b2) g.append(b2);
    }
    g.append(s('rect', { x: L + band * i, y: T, width: band, height: H - T - B, fill: 'transparent' }));
    g.append(s('text', { x: x + bw / 2, y: H - 9, 'text-anchor': 'middle', class: 'ax' + (m.first === curMonth ? ' cur' : '') }, document.createTextNode(shortMonth(m.first))));
    if (m.first === curMonth || i === months.length - 1) g.append(s('text', { x: x + bw / 2, y: y(m.total) - 6, 'text-anchor': 'middle', class: 'val' }, document.createTextNode(short(m.total))));
    g.addEventListener('mouseenter', () => { tip.style.display = 'block'; tip.replaceChildren(h('b', {}, new Date(m.first + 'T12:00:00Z').toLocaleDateString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' })),
      h('div', {}, money(m.total)), split ? h('div', { class: 'muted' }, `${money(m.done)} delivered · ${money(m.total - m.done)} to come`) : null);
      const box = svg.getBoundingClientRect(); tip.style.left = Math.min(box.width - 170, Math.max(0, (x / W) * box.width - 60)) + 'px'; });
    g.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
    g.addEventListener('click', () => onPick(m));
    svg.append(g);
  });
  const key = h('div', { class: 'chartkey' }, h('span', { class: 'sw solid' }), 'Delivered', h('span', { class: 'sw hatch' }), 'Still scheduled (this month)');
  return h('div', { class: 'chartwrap' }, svg, tip, key);
}

// One delivery: quantity, notes, skip. The truck is chosen on the Delivery schedule (tick the customer, Move).
function editDelivery(r, truckLabel) {
  const qty = h('input', { type: 'number', min: 1, value: r.quantity });
  const notes = h('textarea', { rows: 2 }, r.notes || '');
  const skipped = r.status === 'skipped';
  const invoiced = r.invoicing_status === 'invoiced';
  const truck = typeof truckLabel === 'string' ? truckLabel : vehicleKey(r);
  dialog(`${r.company_name} — ${niceDate(r.delivery_date)}`,
    h('div', { class: 'stack', style: 'display:grid;gap:10px' },
      h('div', {}, h('b', {}, r.product_name), ' for ', r.location_name),
      h('div', { class: 'muted' }, 'Truck: ', h('b', {}, truck), ' — to change it, tick the customer on the Delivery schedule and Move.'),
      invoiced ? h('div', { class: 'note' }, 'Already invoiced: quantity cannot change.') : null,
      field('Quantity', qty), field('Notes', notes),
      h('div', { class: 'muted' }, 'These changes apply to this day only and are kept if the order is edited later.')),
    [
      { label: skipped ? 'Deliver after all' : 'Skip this day', class: 'danger', run: async () => {
        await q(sb.from('deliveries').update(skipped ? { status: 'scheduled', closure_id: null } : { status: 'skipped' }).eq('id', r.id));
        toast(skipped ? 'Delivery restored' : 'Day skipped'); renderTabKeepScroll();
      } },
      { label: 'Cancel' },
      { label: 'Save', class: 'primary', run: async () => {
        const upd = { notes: notes.value.trim() || null };
        if (!invoiced) upd.quantity = Math.max(1, Number(qty.value) || 1);
        await q(sb.from('deliveries').update(upd).eq('id', r.id));
        toast('Saved'); renderTabKeepScroll();
      } },
    ]);
}

async function productOptions(selectedId) {
  const products = await q(sb.from('products').select('id,name,price').eq('branch_id', state.branchId).eq('active', true).order('name'));
  return h('select', { required: true }, h('option', { value: '', disabled: true, hidden: true, selected: !products.some((p) => p.id === selectedId) }, '— choose —'),
    products.map((p) => h('option', { value: p.id, selected: p.id === selectedId }, `${p.name} (${money(p.price)})`)));
}
function lineFields(r) {
  const freq = h('select', {}, Object.entries(FREQ_LABEL).map(([k, v]) => h('option', { value: k, selected: r && r.frequency === k }, v)));
  const days = WEEKDAYS.map(([n, label]) => h('input', { type: 'checkbox', value: n, checked: !!(r && (r.weekdays || []).includes(n)) }));
  const daysBox = h('div', { class: 'days' }, days.map((c, i) => h('label', {}, c, WEEKDAYS[i][1])));
  const start = h('input', { type: 'date', value: r ? r.start_date : addDays(isoToday(), 1) });
  const end = h('input', { type: 'date', value: r && r.end_date && r.frequency !== 'once' ? r.end_date : '' });
  const daysField = field('Days', daysBox), endField = field('Until (leave empty for ongoing)', end), startField = field('From', start);
  const sync = () => { const once = freq.value === 'once'; daysField.style.display = once ? 'none' : ''; endField.style.display = once ? 'none' : '';
    startField.firstChild.textContent = once ? 'Delivery date' : 'From'; };
  freq.addEventListener('change', sync); sync();
  const read = () => {
    const f = freq.value, weekdays = days.filter((c) => c.checked).map((c) => Number(c.value));
    if (!start.value) throw new Error('Choose a start date');
    if (f !== 'once' && !weekdays.length) throw new Error('Choose at least one day');
    if (f !== 'once' && end.value && end.value < start.value) throw new Error('"Until" is before the start date');
    return { frequency: f, weekdays: f === 'once' ? [] : weekdays, start_date: start.value, end_date: f === 'once' ? start.value : (end.value || null) };
  };
  return { nodes: [field('How often', freq), daysField, h('div', { class: 'grid2' }, startField, endField)], read };
}

// The order for a NEW location, in the same window (Shane, 8 Dec 2026): one or more products with a quantity, delivered on the
// same schedule. read() returns the order lines (null when no product was chosen); save() writes the order + its lines.
async function orderSetup() {
  const products = await q(sb.from('products').select('id,name,price').eq('branch_id', state.branchId).eq('active', true).order('name'));
  const rows = h('div', { style: 'display:grid;gap:8px' }), list = [];
  const add = () => {
    const p = h('select', {}, h('option', { value: '', disabled: true, hidden: true, selected: true }, '— choose —'),
      products.map((x) => h('option', { value: x.id }, `${x.name} (${money(x.price)})`)));
    const qn = h('input', { type: 'number', min: 1, value: 1 });
    const r = { p, qn };
    r.row = h('div', { class: 'gridpq' }, field('Product', p), field('Quantity', qn),
      h('button', { type: 'button', class: 'linkbtn', title: 'Remove this product', onclick: () => { list.splice(list.indexOf(r), 1); r.row.remove(); } }, 'Remove'));
    list.push(r); rows.append(r.row);
  };
  add();
  const lf = lineFields({ frequency: 'weekly', weekdays: [], start_date: addDays(isoToday(), 1) });
  const nodes = [h('div', { class: 'formsec' }, h('span', { class: 'kind k-or' }, 'Order'), 'what we deliver here and when'), rows,
    h('div', {}, h('button', { type: 'button', onclick: add }, '+ Another product')), ...lf.nodes];
  const read = () => {
    const chosen = list.filter((r) => r.p.value);
    if (!chosen.length) return null;
    const line = lf.read();
    return chosen.map((r) => ({ product_id: Number(r.p.value), quantity: Math.max(1, Number(r.qn.value) || 1), ...line }));
  };
  const save = async (branchId, locationId, lines) => {
    const order = await q(sb.from('orders').insert({ branch_id: branchId, location_id: locationId }).select('id').single());
    await q(sb.from('order_lines').insert(lines.map((x) => ({ ...x, branch_id: branchId, order_id: order.id }))));
  };
  return { nodes, read, save };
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
    h('div', { class: 'gridpq' }, field('Product', product), field('Quantity', qty)), ...lf.nodes),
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
    h('div', { class: 'gridpq' }, field('Product', product), field('Quantity', qty)), ...lf.nodes,
    h('div', { class: 'muted' }, 'Saving updates deliveries from tomorrow on. Days changed by hand on the schedule are kept.')), actions);
}

// ------------------------------------------------------------------------------------------------
// Customers & orders: one page (Shane, 3 Dec 2026). Company -> client -> location -> the location's order lines.
// Filter tiles over all customers (starting / ending soon, once-off, closed days...), search on anything, a company list
// with its weekly trays and value, and the chosen company on the right. Closed days skip deliveries for some days.
// ------------------------------------------------------------------------------------------------
const linePerWeek = (r) => (r.frequency === 'weekly' ? (r.weekdays || []).length : r.frequency === 'fortnightly' ? (r.weekdays || []).length / 2 : 0);
const lineWeekVal = (r) => linePerWeek(r) * r.quantity * Number(r.product_price || 0);
const personName = (p) => (p ? `${p.first_name} ${p.last_name || ''}`.trim() : '');
function daysRun(days) {
  const d = [...days].sort((a, b) => a - b);
  if (!d.length) return '';
  const names = d.map((n) => WEEKDAYS[n - 1][1]);
  const run = d.every((n, i) => i === 0 || n === d[i - 1] + 1);
  return run && d.length >= 3 ? `${names[0]}–${names[names.length - 1]}` : names.join(', ');
}
function dateRange(a, b) { return a === b ? niceDate(a) : `${niceDate(a)} – ${niceDate(b)}`; }

async function viewCustomers(main) {
  const today = isoToday(), in30 = addDays(today, 30), ago30 = addDays(today, -30);
  const bid = state.branchId;
  const [cos, lines, locs, people, accts, closed] = await Promise.all([
    qAll(() => sb.from('companies').select('*').eq('branch_id', bid).order('id')),
    qAll(() => sb.from('order_lines_view').select('*').eq('branch_id', bid).order('id')),
    qAll(() => sb.from('locations').select('*').eq('branch_id', bid).order('id')),
    qAll(() => sb.from('contacts').select('*').eq('branch_id', bid).order('id')),
    qAll(() => sb.from('accounts').select('*').eq('branch_id', bid).order('id')),
    qAll(() => sb.from('closed_days_view').select('*').eq('branch_id', bid).gte('to_date', today).order('id')),
  ]);
  const reload = () => renderTabKeepScroll();
  const isRegular = (r) => r.frequency !== 'once';
  const live = (r) => r.is_current && (isRegular(r) || r.start_date >= today);   // running or still to come
  const recent = (r) => r.start_date < today && (!r.end_date || r.end_date >= ago30);   // delivered at some point in the last 30 days
  const ordered30 = (k) => k.lines.some((r) => live(r) || recent(r));
  // Per company: its accounts, locations, people, lines, weekly trays / value.
  const C = new Map(cos.map((c) => [c.id, { c, locs: [], lines: [], people: [], accounts: [], closed: [], trays: 0, value: 0 }]));
  for (const l of locs) if (C.has(l.company_id)) C.get(l.company_id).locs.push(l);
  for (const p of people) if (C.has(p.company_id)) C.get(p.company_id).people.push(p);
  for (const a of accts) if (C.has(a.company_id)) C.get(a.company_id).accounts.push(a);
  for (const x of closed) if (C.has(x.company_id)) C.get(x.company_id).closed.push(x);
  for (const r of lines) {
    const k = C.get(r.company_id); if (!k) continue;
    k.lines.push(r);
    if (r.is_current && r.start_date <= today) { k.trays += linePerWeek(r) * r.quantity; k.value += lineWeekVal(r); }
  }
  const FILTERS = {
    starting: { label: 'Starting soon', sub: 'a regular order starts in 30 days', test: (k) => k.lines.some((r) => isRegular(r) && r.start_date > today && r.start_date <= in30) },
    ending: { label: 'Ending soon', sub: 'a regular order ends in 30 days', warn: true, test: (k) => k.lines.some((r) => isRegular(r) && r.end_date && r.end_date >= today && r.end_date <= in30) },
    once: { label: 'Once-off orders', sub: 'still to deliver', test: (k) => k.lines.some((r) => r.frequency === 'once' && r.start_date >= today) },
    closed: { label: 'Changed days ahead', sub: 'a day with a different order', test: (k) => k.closed.length > 0 },
    quiet: { label: 'No orders in 30 days', sub: 'nothing delivered or coming', test: (k) => !ordered30(k) },
    noclient: { label: 'Location without a client', sub: 'needs a client', warn: true,
      test: (k) => k.locs.some((l) => l.active && !k.accounts.some((a) => a.id === l.account_id)) },
  };
  // Which lines a filter is about (opened and marked in the detail).
  const lineHit = {
    starting: (r) => isRegular(r) && r.start_date > today && r.start_date <= in30,
    ending: (r) => isRegular(r) && r.end_date && r.end_date >= today && r.end_date <= in30,
    once: (r) => r.frequency === 'once' && r.start_date >= today,
  };
  const searchIn = h('input', { type: 'search', placeholder: 'Search company, client, location, address or product…', value: state.custSearch, style: 'min-width:300px' });
  const sortSel = h('select', {}, h('option', { value: 'name', selected: state.custSort === 'name' }, 'Sort: A–Z'),
    h('option', { value: 'value', selected: state.custSort === 'value' }, 'Sort: biggest weekly value'));
  const tiles = h('div', { class: 'tiles' });
  const list = h('div', { class: 'panel' });
  const detail = h('div');
  const textOf = (k) => [k.c.name, ...k.locs.map((l) => `${l.name} ${l.address_line1 || ''} ${l.city || ''}`), ...k.people.map(personName),
    ...k.accounts.map((a) => `${a.name} ${a.reference || ''}`), ...k.lines.filter((r) => r.is_current).map((r) => r.product_name)].join(' | ').toLowerCase();
  const texts = new Map([...C].map(([id, k]) => [id, textOf(k)]));
  const open = (id) => {
    state.companyId = id;
    list.querySelectorAll('tr.sel').forEach((t) => t.classList.remove('sel'));
    const tr = list.querySelector(`tr[data-co="${id}"]`); if (tr) tr.classList.add('sel');
    showCompany(C.get(id), detail, { today, in30, reload, hit: lineHit[state.custFilter], search: state.custSearch.trim().toLowerCase() });
  };
  const render = () => {
    const f = FILTERS[state.custFilter];   // no tile chosen = every company
    const s = state.custSearch.trim().toLowerCase();
    tiles.replaceChildren(...Object.entries(FILTERS).map(([key, F]) => {
      const n = [...C.values()].filter(F.test).length;
      const t = tile(F.label, n, () => { state.custFilter = state.custFilter === key ? '' : key; render(); }, (state.custFilter === key ? 'on' : '') + (F.warn && n ? ' warn' : ''));
      t.append(h('div', { class: 'sub' }, F.sub)); return t;
    }));
    // A search looks through every company, whatever tile is chosen.
    let rows = s ? [...C.values()].filter((k) => texts.get(k.c.id).includes(s)) : f ? [...C.values()].filter(f.test) : [...C.values()];
    rows.sort(state.custSort === 'value' ? (x, y) => y.value - x.value || x.c.name.localeCompare(y.c.name) : (x, y) => x.c.name.localeCompare(y.c.name));
    list.replaceChildren(h('div', { class: 'pad muted' }, `${rows.length} compan${rows.length === 1 ? 'y' : 'ies'}${s ? ' (searched in all companies)' : f ? ` · ${f.label.toLowerCase()} (tap the tile again for all)` : ''}`),
      rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Company'), h('th', { class: 'num' }, 'Trays/wk'), h('th', { class: 'num' }, 'Per week'))),
        h('tbody', {}, rows.map((k) => {
          const nl = k.locs.filter((l) => l.active).length;
          return h('tr', { class: 'click' + (k.c.id === state.companyId ? ' sel' : ''), 'data-co': k.c.id, onclick: () => {
            open(k.c.id); if (window.innerWidth <= 900) detail.scrollIntoView({ behavior: 'smooth' }); } },
          h('td', {}, k.c.name, k.c.active ? null : h('span', { class: 'badge' }, 'inactive'),
            ordered30(k) ? null : h('span', { class: 'badge', title: 'nothing delivered in the last 30 days and nothing coming' }, 'no orders in 30 days'), k.closed.length ? h('span', { class: 'badge warn', title: 'changed days ahead' }, 'changed days') : null,
            nl > 1 ? h('div', { class: 'muted small' }, `${nl} locations`) : null),
          h('td', { class: 'num' }, k.trays ? Math.round(k.trays * 10) / 10 : ''),
          h('td', { class: 'num' }, k.value ? money(k.value) : ''));
        })))
        : h('div', { class: 'empty' }, s ? 'Nothing matches.' : 'No companies here.'));
    if (state.companyId && C.has(state.companyId)) open(state.companyId);
    else if (rows.length === 1) open(rows[0].c.id);
    else detail.replaceChildren(h('div', { class: 'panel' }, h('div', { class: 'empty' }, 'Choose a company on the left.')));
  };
  searchIn.addEventListener('input', debounce(() => {
    state.custSearch = searchIn.value;
    const s = state.custSearch.trim().toLowerCase();
    if (s && state.companyId && !texts.get(state.companyId).includes(s)) state.companyId = null;
    render();
  }, 250));
  sortSel.addEventListener('change', () => { state.custSort = sortSel.value; render(); });
  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Customers and Ordering'), searchIn, sortSel, h('span', { class: 'spacer' }),
    h('button', { onclick: () => newLine(null, reload) }, '+ Order line'),
    h('button', { class: 'primary', onclick: () => newCustomer(async (id) => { state.companyId = id; state.custSearch = ''; await reload(); }) }, '+ New customer')),
  tiles, h('div', { class: 'custcols' }, list, detail));
  render();
}

// One company. A company with one client and at most one location is shown as ONE card (client, location, orders, with
// "+ Location" / "+ Client" to grow it); otherwise company -> each client -> its locations -> each location's order lines.
function showCompany(k, box, o) {
  const { c, people: contacts, accounts } = k;
  const { today, reload, hit } = o;
  const locations = [...k.locs].sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  const accs = [...accounts].sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  const person = (pid) => personName(contacts.find((x) => x.id === pid)) || null;
  const live = locations.filter((l) => l.active);
  const liveAccs = accs.filter((a) => a.active);
  const linesAt = (lid) => k.lines.filter((r) => r.location_id === lid).sort((a, b) => (b.is_current - a.is_current) || a.product_name.localeCompare(b.product_name));
  const closedFor = (l) => k.closed.filter((x) => x.location_id === l.id || (!x.location_id && (!x.account_id || x.account_id === l.account_id)));
  const orphans = live.filter((l) => !accs.some((a) => a.id === l.account_id));
  const simple = liveAccs.length <= 1 && accs.length <= 1 && live.length <= 1 && locations.length <= 1 && !orphans.length;
  const addrOf = (l) => [l.address_line1, l.address_line2, l.city].filter(Boolean).join(', ');
  // Invoices a month for a client (Shane, 8 Dec 2026): one for the locations that are lines on it + one per own-invoice location.
  const invSplit = (a) => { const mine = live.filter((l) => l.account_id === a.id); const own = mine.filter((l) => l.own_invoice), shared = mine.filter((l) => !l.own_invoice);
    return { mine, own, shared, n: own.length + (shared.length ? 1 : 0) }; };
  const invText = (a) => { const v = invSplit(a); if (!v.mine.length) return 'no locations';
    return `${v.n} invoice${v.n === 1 ? '' : 's'} ${INV_PER[a.invoice_frequency] || 'a month'}` + (v.shared.length > 1 ? `, ${v.shared.length} locations on one` : '') + (v.own.length && v.shared.length ? ` + ${v.own.length} own` : ''); };
  const freqSummary = () => { const by = {}; for (const a of liveAccs) by[a.invoice_frequency] = (by[a.invoice_frequency] || 0) + 1;
    const keys = Object.keys(by); return keys.length === 1 ? invFreqLabel(keys[0]).toLowerCase() : INV_FREQ.filter(([f]) => by[f]).map(([f, l]) => `${by[f]} ${l.toLowerCase()}`).join(', '); };
  // After a change made from a window: reload, then open the same window again with fresh data.
  const redo = (win, kind, id) => async () => { if (win) win.close(); state.reopen = { co: c.id, kind, id }; await reload(); };
  const dayStrip = (r) => h('div', { class: 'wk' }, WEEKDAYS.map(([d, lab]) => {
    const on = r.frequency === 'once' ? (new Date(r.start_date + 'T12:00:00Z').getUTCDay() || 7) === d : (r.weekdays || []).includes(d);
    return h('span', { class: 'wd' + (on ? ' on' : ''), title: lab }, h('small', {}, lab.slice(0, 2)), on ? r.quantity : '·');
  }));
  const lineRow = (r, after) => h('div', { class: 'oline' + (r.is_current ? '' : ' ended') + (hit && hit(r) ? ' hit' : ''), onclick: () => editLine(r, after) },
    h('div', { class: 'prod' }, h('b', {}, r.product_name), h('div', { class: 'muted small' },
      r.frequency === 'once' ? `Once off · ${niceDate(r.start_date)}` : r.start_date > today ? FREQ_LABEL[r.frequency] + ' ' : `${FREQ_LABEL[r.frequency]} · from ${niceDate(r.start_date)}`,
      r.end_date && r.frequency !== 'once' ? h('span', { class: r.end_date <= o.in30 && r.end_date >= today ? 'warntext' : '' }, ` · until ${niceDate(r.end_date)}`) : null,
      r.start_date > today && r.frequency !== 'once' ? h('span', { class: 'badge green' }, 'starts ' + niceDate(r.start_date)) : null)),
    dayStrip(r),
    h('div', { class: 'num val hide-sm' }, linePerWeek(r) ? money(lineWeekVal(r)) + '/wk' : money(r.quantity * Number(r.product_price || 0))));
  const dayScope = (extra) => ({ lines: k.lines, closed: k.closed, locs: locations, company: c, ...extra });
  // Changed days list (company window: all; client / location window: the ones that touch it).
  const changedList = (list, win, kind, id) => list.length ? h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, '📅 Changed days ahead'),
    list.map((x) => h('div', { class: 'locrow' }, h('div', { class: 'grow' }, h('b', {}, dateRange(x.from_date, x.to_date)), ' · ',
      x.location_id ? `location ${x.location_name}` : x.account_id && !simple ? `client ${x.account_name}` : 'the whole customer',
      x.partial ? '' : h('span', { class: 'badge warn' }, 'everything cancelled'),
      x.reason ? h('span', { class: 'muted' }, ' · ' + x.reason) : null,
      x.partial ? h('div', { class: 'small' }, (x.lines || []).map((ln) => h('span', { class: 'chip-s', style: 'margin:2px 4px 0 0;display:inline-block' }, ln.product,
        x.location_id || !ln.location ? '' : ` (${ln.location})`, ': ', ln.quantity ? `${ln.usual} → ${ln.quantity}` : 'removed'))) : null),
    h('div', { class: 'btns' }, x.from_date === x.to_date ? h('button', { onclick: () => {
      const lids = x.location_id ? [x.location_id] : live.filter((l) => !x.account_id || l.account_id === x.account_id).map((l) => l.id);
      closeDaysDialog(dayScope({ account: x.account_id ? accs.find((a) => a.id === x.account_id) : null,
        location: x.location_id ? locations.find((l) => l.id === x.location_id) : null, locIds: lids,
        label: x.location_id ? `${x.location_name} (${c.name})` : x.account_id ? `${x.account_name} (${c.name})` : `all of ${c.name}` }), redo(win, kind, id), x.from_date);
    } }, 'Edit') : null, h('button', { onclick: async () => {
      if (!confirm(`Undo this change? The deliveries on ${dateRange(x.from_date, x.to_date)} go back to the usual order.`)) return;
      try { const n = await q(sb.rpc('reopen_days', { p_id: x.id })); toast(`${n} deliver${n === 1 ? 'y' : 'ies'} back to the usual order`); await redo(win, kind, id)(); } catch (err) { fail(err); }
    } }, 'Undo'))))) : null;
  const info = (rows) => h('div', { class: 'winfo' }, rows.filter(Boolean).map(([lab, val]) => h('div', {}, h('span', { class: 'muted' }, lab + ': '), val)));
  const put = (el, ...kids) => el.append(...kids.flat().filter((x) => x != null && x !== false));

  // Windows behind the tiles.
  const openCompany = () => {
    let win;
    const body = h('div', { class: 'wbody' });
    win = dialog(`Company · ${c.name}`, body, [{ label: 'Close' }]); win.classList.add('wide');
    put(body, info([
      ['Orders', k.trays ? `${Math.round(k.trays * 10) / 10} trays a week, ${money(k.value)} a week` : 'nothing running'],
      ['Invoicing', liveAccs.length ? freqSummary() + (simple ? '' : ' (set per client)') : 'no clients yet'],
      ['VAT number', c.vat_number || '—'],
      ['Address (invoices)', [c.billing_line1, c.billing_line2, c.billing_city, c.billing_postcode].filter(Boolean).join(', ') || h('span', { class: 'warntext' }, 'none yet')],
      c.accounting_ref ? ['Accounting ID', c.accounting_ref] : null,
      c.active ? null : ['Status', 'inactive']]),
    h('div', { class: 'btns wbtns' },
      h('button', { class: 'primary', onclick: () => editCompany(c, redo(win, 'co')) }, 'Edit company'),
      h('button', { onclick: () => editAccount(c, null, contacts, redo(win, 'co')) }, '+ Client')),
    changedList(k.closed, win, 'co'));
  };
  const openClient = (a) => {
    let win;
    const body = h('div', { class: 'wbody' });
    win = dialog(`Client · ${a.name}`, body, [{ label: 'Close' }]); win.classList.add('wide');
    const mine = live.filter((l) => l.account_id === a.id);
    put(body, info([
      ['Company', c.name],
      ['Invoices and statements to', a.invoice_email || h('span', { class: 'warntext' }, 'no e-mail yet')],
      ['Contact number', a.phone || '—'],
      a.reference ? ['Reference on the invoice', a.reference] : null,
      ['Invoiced', invFreqLabel(a.invoice_frequency) + ' · ' + (mine.length ? invText(a) : 'none (no locations yet)')],
      a.active ? null : ['Status', 'inactive']]),
    h('div', { class: 'btns wbtns' },
      h('button', { class: 'primary', onclick: () => editAccount(c, a, contacts, redo(win, 'acc', a.id)) }, 'Edit client'),
      h('button', { onclick: () => editLocation(c, { account_id: a.id, name: '', address_line1: '' }, accs, contacts, redo(win, 'acc', a.id)) }, '+ Location')),
    h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, `Locations (${mine.length})`),
      mine.length ? mine.map((l) => h('div', { class: 'locrow click', onclick: () => { win.close(); openLoc(l); } },
        h('div', { class: 'grow' }, h('b', {}, l.name), h('div', { class: 'muted small' }, addrOf(l))), h('span', { class: 'muted' }, '›'))) : h('div', { class: 'muted small' }, 'No locations yet.')),
    changedList(k.closed.filter((x) => !x.location_id ? (!x.account_id || x.account_id === a.id) : mine.some((l) => l.id === x.location_id)), win, 'acc', a.id));
  };
  const openLoc = (l) => {
    let win;
    const body = h('div', { class: 'wbody' });
    win = dialog(simple ? `Orders · ${c.name}` : `Location · ${l.name}`, body, [{ label: 'Close' }]); win.classList.add('wide');
    const after = redo(win, 'loc', l.id);
    const ls = linesAt(l.id), running = ls.filter((r) => r.is_current), ended = ls.filter((r) => !r.is_current);
    const acc = accs.find((a) => a.id === l.account_id);
    put(body, info([
      ['Delivers to', addrOf(l) || '—'], ['Client (invoiced)', acc ? acc.name + (l.own_invoice ? ' · its own invoice' : ' · a line on the client\'s invoice') : h('span', { class: 'warntext' }, 'none yet: Edit location')],
l.delivery_notes ? ['Delivery notes', h('span', { style: 'white-space:pre-line' }, l.delivery_notes)] : null,
      l.holiday_mode === 'cancel' ? ['On public holidays', 'keeps its normal schedule: only the holiday\'s delivery is cancelled'] : null,
      l.active ? null : ['Status', 'inactive']]),
    h('div', { class: 'btns wbtns' },
      l.active ? h('button', { class: 'primary', onclick: () => newLine({ id: l.id, label: `${c.name} — ${l.name}` }, after) }, '+ Order line') : null,
      l.active ? h('button', { onclick: () => closeDaysDialog(dayScope({ location: l, locIds: [l.id], label: `${l.name} (${c.name})` }), after) }, '📅 Edit a day') : null,
      h('button', { onclick: () => editLocation(c, l, accs, contacts, after) }, simple ? 'Edit address' : 'Edit location')),
    h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Orders'),
      running.length ? running.map((r) => lineRow(r, after)) : h('div', { class: 'muted small' }, 'No running orders.'),
      ended.length ? h('details', { class: 'endedlines' }, h('summary', {}, `Ended order lines (${ended.length})`), ended.map((r) => lineRow(r, after))) : null),
    changedList(closedFor(l), win, 'loc', l.id));
  };

  // The diagram.
  const locStats = (l) => {
    const reg = linesAt(l.id).filter((r) => r.is_current && r.frequency !== 'once' && r.start_date <= today);
    return { trays: reg.reduce((s2, r) => s2 + linePerWeek(r) * r.quantity, 0), days: new Set(reg.flatMap((r) => r.weekdays || [])),
      any: linesAt(l.id).some((r) => r.is_current) };
  };
  const locText = (l) => `${l.name} ${addrOf(l)} ${l.postcode || ''} ${person(l.delivery_contact_id) || ''} ${linesAt(l.id).filter((r) => r.is_current).map((r) => r.product_name).join(' ')}`.toLowerCase();
  const accText = (a) => `${a.name} ${a.invoice_email || ''} ${a.reference || ''} ${person(a.contact_id) || ''}`.toLowerCase();
  const leaf = (l) => {
    const st = locStats(l), cl = closedFor(l);
    return h('div', { class: 'tleaf' }, h('button', { type: 'button', class: 'tnode t-lo' + (hit && linesAt(l.id).some(hit) ? ' thit' : ''), title: addrOf(l), onclick: () => openLoc(l) },
      h('span', { class: 'tkind' }, 'Location'), h('b', {}, simple ? (l.address_line1 || l.name) : l.name),
      h('span', { class: 'tsub' }, st.trays ? `${Math.round(st.trays * 10) / 10} tray${st.trays === 1 ? '' : 's'}/wk · ${daysRun(st.days)}` : st.any ? 'once-off order' : 'no orders'),
      cl.length ? h('span', { class: 'tflag' }, (cl[0].partial ? 'less on ' : 'nothing on ') + niceDate(cl[0].from_date)) : null));
  };
  const addLeaf = (a) => h('div', { class: 'tleaf' }, h('button', { type: 'button', class: 'tnode t-add', onclick: () => editLocation(c, { account_id: a.id, name: '', address_line1: '' }, accs, contacts, reload) }, '+ Location'));
  // Under a client: its locations on one branch (lines on one invoice); a location with its own invoice gets its own branch.
  const clientBranches = (a, shown) => {
    const own = shown.filter((l) => l.own_invoice), shared = shown.filter((l) => !l.own_invoice);
    const add = drawWide || drawSearch ? null : addLeaf(a);
    if (!own.length) return [h('div', { class: 'tlocs' }, shared.map(leaf), add)];
    const inv = (label, sub) => h('div', { class: 'tnode t-inv' }, h('span', { class: 'tkind' }, '🧾 ' + label), sub ? h('span', { class: 'tsub' }, sub) : null);
    const sub = [];
    if (shared.length || add) sub.push(h('div', { class: 'tcol tsubcol' }, inv('Invoice', shared.length > 1 ? `${shared.length} locations as lines` : shared.length ? '1 location' : 'no locations yet'),
      h('div', { class: 'tlocs' }, shared.map(leaf), add)));
    for (const l of own) sub.push(h('div', { class: 'tcol tsubcol' }, inv('Own invoice'), h('div', { class: 'tlocs' }, leaf(l))));
    return [h('div', { class: 'tvline' }), h('div', { class: 'trow tsubrow' }, sub)];
  };
  let drawWide = false, drawSearch = false;
  const tq = h('input', { type: 'search', class: 'tsearch', placeholder: 'Search this customer: client, location, address, product…',
    value: state.treeQ && state.treeQ.co === c.id ? state.treeQ.q : (o.search && !c.name.toLowerCase().includes(o.search) ? o.search : '') });
  const treeBox = h('div', { class: 'tree' });
  const drawTree = () => {
    const s = tq.value.trim().toLowerCase();
    state.treeQ = { co: c.id, q: tq.value };
    const pick = (a, ls) => { if (!s || accText(a).includes(s)) return ls; return ls.filter((l) => locText(l).includes(s)); };
    const wide = liveAccs.length + (orphans.length ? 1 : 0) + 1 > 7;
    drawWide = wide; drawSearch = !!s;
    const cols = [];
    for (const a of liveAccs) {
      const mine = live.filter((l) => l.account_id === a.id), shown = pick(a, mine);
      if (s && !shown.length && !accText(a).includes(s)) continue;
      const off = locations.filter((l) => l.account_id === a.id && !l.active).length;
      cols.push(h('div', { class: 'tcol' + (mine.some((l) => l.own_invoice) ? ' tsplit' : '') }, h('button', { type: 'button', class: 'tnode t-cl', onclick: () => openClient(a) },
        h('span', { class: 'tkind' }, 'Client'), h('b', {}, a.name),
        h('span', { class: 'tsub' }, a.invoice_email ? '🧾 ' + a.invoice_email : 'no invoice e-mail'), a.phone ? h('span', { class: 'tsub' }, '📞 ' + a.phone) : null,
        h('span', { class: 'tsub' }, (() => { const v = invSplit(a); return v.mine.length ? `${v.n} invoice${v.n === 1 ? '' : 's'} ${INV_PER[a.invoice_frequency] || 'a month'}` : 'no locations'; })())),
      ...clientBranches(a, shown),
      s && shown.length < mine.length ? h('div', { class: 'tsub tcenter' }, `${mine.length - shown.length} more not matching`) : off && !s ? h('div', { class: 'tsub tcenter' }, `+ ${off} inactive location${off === 1 ? '' : 's'}`) : null));
    }
    const orph = orphans.filter((l) => !s || locText(l).includes(s));
    if (orph.length) cols.push(h('div', { class: 'tcol' }, h('div', { class: 'tnode t-bad' }, h('span', { class: 'tkind' }, 'No client'),
      h('b', {}, 'Locations without a client'), h('span', { class: 'tsub' }, 'Tap one, Edit location, choose its client')), h('div', { class: 'tlocs' }, orph.map(leaf))));
    if (!s) cols.push(h('div', { class: 'tcol' }, h('button', { type: 'button', class: 'tnode t-add', onclick: () => editAccount(c, null, contacts, reload) }, '+ Client')));
    const SHOW = 8;
    let moreBtn = null;
    if (wide && !s && cols.length > SHOW + 1) {
      cols.forEach((el, i) => { if (i >= SHOW && i < cols.length - 1) el.style.display = 'none'; });
      moreBtn = h('div', { class: 'tcenter' }, h('button', { type: 'button', onclick: () => { cols.forEach((el) => { el.style.display = ''; }); moreBtn.remove(); } },
        `Show all ${liveAccs.length} clients ▾`));
    }
    const offAccs = accs.length - liveAccs.length;
    treeBox.replaceChildren(...[
      h('button', { type: 'button', class: 'tnode t-co', onclick: openCompany }, h('span', { class: 'tkind' }, 'Company'), h('b', {}, c.name),
        h('span', { class: 'tsub' }, k.trays ? `${Math.round(k.trays * 10) / 10} trays a week · ${money(k.value)}` : 'nothing running'),
        k.closed.length ? h('span', { class: 'tflag' }, `${k.closed.length} changed day${k.closed.length === 1 ? '' : 's'} ahead`) : null),
      h('div', { class: 'tvline' }),
      s && !cols.length ? h('div', { class: 'empty' }, `Nothing at ${c.name} matches "${tq.value.trim()}".`) : h('div', { class: 'trow' + (wide && (!s || cols.length > 7) ? ' wrap' : '') }, cols),
      moreBtn,
      offAccs && !s ? h('div', { class: 'muted small tcenter' }, `+ ${offAccs} inactive client${offAccs === 1 ? '' : 's'}`) : null,
      h('div', { class: 'muted small tcenter', style: 'margin-top:10px' }, 'Client = who gets the invoices and statement · Location = where we deliver. Tap a tile to see or change it.')].filter(Boolean));
  };
  tq.addEventListener('input', debounce(drawTree, 150));
  drawTree();
  box.replaceChildren(h('div', { class: 'detail' }, h('div', { class: 'panel' }, h('div', { class: 'head' }, 'How the ordering is set up',
    h('span', { class: 'muted' }, `${liveAccs.length} client${liveAccs.length === 1 ? '' : 's'} · ${live.length} location${live.length === 1 ? '' : 's'} · invoiced ${liveAccs.length ? freqSummary() : '—'}`)),
  h('div', { class: 'tsearchbar' }, tq), treeBox)));
  // Re-open the window a change was made from.
  const r = state.reopen;
  if (r && r.co === c.id) {
    state.reopen = null;
    if (r.kind === 'co') openCompany();
    else if (r.kind === 'acc') { const a = accs.find((x) => x.id === r.id); if (a) openClient(a); }
    else if (r.kind === 'loc') { const l = locations.find((x) => x.id === r.id); if (l) openLoc(l); }
  }
}

// Edit a day (Shane, 3 Dec 2026): pick the day; that day's order is listed and staff change quantities, remove products
// or add products just for that day. Saved in one go (edit_day): changes to the usual products are a one-day change
// ("Changed days ahead", Undo = the usual order back); added products are once-off order lines of that day.
function closeDaysDialog(scope, after, startDay) {
  const day = h('input', { type: 'date', value: startDay || addDays(isoToday(), 1) });
  const reason = h('input', { placeholder: 'e.g. Half the team on leave, office closed, function on the day' });
  const list = h('div', { class: 'daylist' }, '…');
  const total = h('div', { class: 'note' });
  const addBox = h('div');
  const horizon = (() => { const d = new Date(isoToday() + 'T12:00:00Z'); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0)).toISOString().slice(0, 10); })();
  const lineInfo = new Map((scope.lines || []).map((r) => [r.id, r]));
  const manyLocs = scope.locIds.length > 1;
  const locName = (id) => ((scope.locs || []).find((l) => l.id === id) || {}).name || '';
  const sameScope = (x) => (x.account_id || null) === (scope.account ? scope.account.id : null) && (x.location_id || null) === (scope.location ? scope.location.id : null);
  let rows = []; let own = null; let loadedDay = null;
  // A row: {kind 'usual'|'extra', lineId, name, where, usual, price, input, locked}
  const val = (r) => Math.max(0, Number(r.input.value) || 0);
  const summary = () => {
    let diff = 0; const notes = [];
    for (const r of rows) {
      if (r.locked) continue;
      const v = val(r), base = r.kind === 'usual' ? r.usual : 0;
      diff += (v - base) * r.price;
      r.row.classList.toggle('gone', v === 0);
      r.row.classList.toggle('less', v > 0 && v !== base && r.kind === 'usual');
    }
    const usual = rows.filter((r) => r.kind === 'usual' && !r.locked);
    const off = usual.filter((r) => val(r) === 0).length, changed = usual.filter((r) => val(r) > 0 && val(r) !== r.usual).length;
    const extras = rows.filter((r) => r.kind === 'extra' && val(r) > 0).length;
    if (off) notes.push(`${off} removed`); if (changed) notes.push(`${changed} different quantit${changed === 1 ? 'y' : 'ies'}`);
    if (extras) notes.push(`${extras} extra product${extras === 1 ? '' : 's'}`);
    total.replaceChildren(!rows.length ? '' : notes.length ? h('span', {}, notes.join(', '), ` · ${diff < 0 ? money(-diff) + ' less' : diff > 0 ? money(diff) + ' more' : 'same value'} than usual.`)
      : 'The usual order. Change a quantity, Remove a product or add one.');
  };
  const makeRow = (r, current) => {
    r.start = current;
    r.input = h('input', { type: 'number', min: 0, step: 1, value: current, class: 'qty', disabled: !!r.locked });
    r.input.addEventListener('input', summary);
    const set = (v) => { r.input.value = v; summary(); };
    const sub = [manyLocs && r.where ? r.where : '', r.kind === 'usual' ? `usually ${r.usual}` : 'extra, this day only', r.locked || ''].filter(Boolean).join(' · ');
    r.row = h('div', { class: 'dayrow' + (r.locked ? ' locked' : '') }, h('div', { class: 'grow' }, h('b', {}, r.name), h('div', { class: 'muted small' }, sub)),
      h('label', { class: 'small muted' }, 'Deliver ', r.input),
      r.locked ? null : [
        h('button', { type: 'button', onclick: () => set(0) }, 'Remove'),
        r.kind === 'usual' ? h('button', { type: 'button', class: 'linkbtn', onclick: () => set(r.usual) }, 'Usual') : null]);
    return r;
  };
  const draw = () => {
    list.replaceChildren(...(rows.length ? rows.map((r) => r.row) : [h('div', { class: 'muted' }, 'Nothing is ordered for that day.')]),
      day.value < isoToday() ? h('div', { class: 'warntext' }, 'This day is in the past: only change it if the delivery really was different.') : '');
    summary();
  };
  const load = debounce(async () => {
    if (!day.value) { list.replaceChildren('Choose the day.'); rows = []; summary(); return; }
    list.replaceChildren('Loading…'); loadedDay = null;
    try {
      const dels = (await q(sb.from('deliveries').select('id,order_line_id,location_id,quantity,unit_price,status,invoicing_status,closure_id,closure_prev_qty')
        .in('location_id', scope.locIds).eq('delivery_date', day.value).limit(2000))).filter((d) => scope.locIds.includes(d.location_id));
      const closures = (scope.closed || []).filter((x) => x.from_date <= day.value && x.to_date >= day.value);
      own = closures.find((x) => x.from_date === x.to_date && sameScope(x)) || null;
      reason.value = own ? own.reason || '' : reason.value;
      rows = [];
      const seen = new Set();
      for (const d of dels) {
        const li = lineInfo.get(d.order_line_id) || {};
        seen.add(d.order_line_id);
        const r = { kind: li.frequency === 'once' ? 'extra' : 'usual', lineId: d.order_line_id, locId: d.location_id, name: li.product_name || 'Product',
          where: li.location_name || locName(d.location_id), usual: li.quantity || d.closure_prev_qty || d.quantity, price: Number(d.unit_price || li.product_price || 0) };
        const mine = own && d.closure_id === own.id;
        let current = d.status === 'skipped' ? 0 : d.quantity;
        if (d.invoicing_status === 'invoiced') r.locked = 'invoiced already';
        else if (d.closure_id && !mine) { const c = closures.find((x) => x.id === d.closure_id); r.locked = 'changed for ' + (c ? (c.location_id ? 'the location' : c.account_id ? 'the client' : 'the whole company') + ' ' + dateRange(c.from_date, c.to_date) : 'another change'); }
        else if (!d.closure_id && d.status === 'skipped' && r.kind === 'usual') r.locked = 'skipped on the delivery schedule';
        else if (r.kind === 'usual' && !mine) current = d.quantity;
        rows.push(makeRow(r, current));
      }
      if (day.value > horizon) { // not on the schedule yet: the running lines that deliver that weekday
        const wd = new Date(day.value + 'T12:00:00Z').getUTCDay() || 7;
        for (const li of scope.lines || []) {
          if (seen.has(li.id) || !scope.locIds.includes(li.location_id) || li.start_date > day.value || (li.end_date && li.end_date < day.value)) continue;
          if (li.frequency === 'once' ? li.start_date !== day.value : !(li.weekdays || []).includes(wd)) continue;
          const held = own && own.lines ? own.lines.find((x) => x.order_line_id === li.id) : null;
          const r = { kind: li.frequency === 'once' ? 'extra' : 'usual', lineId: li.id, locId: li.location_id, name: li.product_name, where: li.location_name, usual: li.quantity, price: Number(li.product_price || 0) };
          rows.push(makeRow(r, held ? held.quantity : own && !own.partial ? 0 : li.quantity));
        }
      }
      rows.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'usual' ? -1 : 1) || a.where.localeCompare(b.where) || a.name.localeCompare(b.name));
      loadedDay = day.value;
      draw();
    } catch (err) { list.replaceChildren(err.message); }
  }, 250);
  // The calendar (Shane, 16 Dec 2026: "show a calendar and you select a day and edit it"): a month at a time, each day showing
  // how many items go out, changed days in orange, public holidays marked; tap a day to edit it below.
  let month = day.value.slice(0, 8) + '01', marks = new Map(), holis = new Map(), calFor = '';
  const cal = h('div', { class: 'daycal' }), calHead = h('b', { class: 'monthname' }), dayTitle = h('div', { class: 'daytitle' });
  const calDays = () => {
    const wd = new Date(month + 'T12:00:00Z').getUTCDay() || 7, from = addDays(month, 1 - wd);
    const mEnd = addDays(addDays(month, 32).slice(0, 8) + '01', -1), endWd = new Date(mEnd + 'T12:00:00Z').getUTCDay() || 7;
    const out = []; for (let d = from; d <= addDays(mEnd, 7 - endWd); d = addDays(d, 1)) out.push(d);
    return out;
  };
  const drawCal = () => {
    calHead.textContent = invMonth(month);
    const today = isoToday();
    cal.replaceChildren(...['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => h('div', { class: 'calwd' }, x)), ...calDays().map((d) => {
      const m = marks.get(d), hol = holis.get(d);
      const cls = ['daycell', d.slice(0, 7) !== month.slice(0, 7) ? 'other' : '', d < today ? 'past' : '', d === today ? 'today' : '', d === day.value ? 'sel' : '',
        m && m.changed ? 'changed' : m && m.qty ? 'has' : ''].filter(Boolean).join(' ');
      return h('button', { type: 'button', class: cls, title: [hol ? 'Public holiday: ' + hol : '', m && m.changed ? 'Changed day' : '', m && m.qty ? `${m.qty} item${m.qty === 1 ? '' : 's'}` : 'Nothing ordered'].filter(Boolean).join(' · '),
        onclick: () => { if (d === day.value) return; day.value = d; if (d.slice(0, 7) !== month.slice(0, 7)) { month = d.slice(0, 8) + '01'; loadCal(); } else drawCal(); day.dispatchEvent(new Event('change')); } },
        h('span', { class: 'n' }, Number(d.slice(8))), h('span', { class: 'q' }, m && m.qty ? String(m.qty) : m && m.changed ? 'none' : ''), hol ? h('span', { class: 'hol' }, '●') : null);
    }));
    dayTitle.textContent = day.value ? niceDate(day.value) : '';
  };
  const loadCal = async () => {
    const ds = calDays(), from = ds[0], to = ds[ds.length - 1], key = scope.locIds.join(',') + from;
    if (calFor === key) { drawCal(); return; }
    calFor = key; marks = new Map(); drawCal();
    try {
      const [dels, hs] = await Promise.all([
        qAll(() => sb.from('deliveries').select('delivery_date,location_id,quantity,status,closure_id').in('location_id', scope.locIds).gte('delivery_date', from).lte('delivery_date', to).order('id')),
        q(sb.from('holidays').select('holiday_date,name').eq('branch_id', state.branchId).gte('holiday_date', from).lte('holiday_date', to))]);
      if (calFor !== key) return;
      const add = (d, qty, changed) => { const m = marks.get(d) || { qty: 0, changed: false }; m.qty += qty; m.changed = m.changed || changed; marks.set(d, m); };
      for (const x of dels) if (scope.locIds.includes(x.location_id)) add(x.delivery_date, x.status === 'skipped' ? 0 : Number(x.quantity) || 0, !!x.closure_id);
      // Past the delivery schedule (about two months ahead): the running order lines that deliver that weekday.
      for (const d of ds) {
        if (d <= horizon) continue;
        const wd = new Date(d + 'T12:00:00Z').getUTCDay() || 7;
        const held = (scope.closed || []).some((x) => x.from_date <= d && x.to_date >= d);
        for (const li of scope.lines || []) {
          if (!scope.locIds.includes(li.location_id) || li.start_date > d || (li.end_date && li.end_date < d)) continue;
          if (li.frequency === 'once' ? li.start_date !== d : !(li.weekdays || []).includes(wd)) continue;
          add(d, held ? 0 : Number(li.quantity) || 0, held);
        }
        if (held && !marks.has(d)) add(d, 0, true);
      }
      holis = new Map((hs || []).map((x) => [x.holiday_date, x.name]));
      drawCal();
    } catch (err) { cal.replaceChildren(h('div', { class: 'warntext' }, err.message || String(err))); }
  };
  const goCal = (n) => { month = n < 0 ? addDays(month, -1).slice(0, 8) + '01' : addDays(addDays(month, 32).slice(0, 8) + '01', 0); loadCal(); };
  day.addEventListener('change', drawCal);
  loadCal();
  let products = null;
  const addProduct = async () => {
    products = products || await q(sb.from('products').select('id,name,price').eq('branch_id', state.branchId).eq('active', true).order('name'));
    const prod = h('select', {}, h('option', { value: '', disabled: true, hidden: true, selected: true }, '— choose —'), products.map((p) => h('option', { value: p.id }, `${p.name} (${money(p.price)})`)));
    const qty = h('input', { type: 'number', min: 1, value: 1, class: 'qty' });
    const loc = manyLocs ? h('select', {}, scope.locIds.map((id) => h('option', { value: id }, locName(id) || 'Location ' + id))) : null;
    addBox.replaceChildren(h('div', { class: 'dayrow addrow' }, field('Product', prod), loc ? field('Location', loc) : null, field('Quantity', qty),
      h('button', { type: 'button', class: 'primary', onclick: () => {
        if (!prod.value) { toast('Choose a product'); return; }
        const p = products.find((x) => x.id === Number(prod.value));
        const lid = loc ? Number(loc.value) : scope.locIds[0];
        const r = { kind: 'extra', lineId: null, locId: lid, productId: p.id, name: p.name, where: locName(lid), usual: 0, price: Number(p.price || 0) };
        rows.push(makeRow(r, Math.max(1, Number(qty.value) || 1))); addBox.replaceChildren(addBtn); draw();
      } }, 'Add'),
      h('button', { type: 'button', class: 'linkbtn', onclick: () => addBox.replaceChildren(addBtn) }, 'cancel')));
  };
  const addBtn = h('button', { type: 'button', onclick: () => addProduct().catch(fail) }, '+ Add a product for this day');
  addBox.replaceChildren(addBtn);
  day.addEventListener('change', load);
  load();
  dialog('Edit a day', h('div', { style: 'display:grid;gap:10px' },
    h('div', {}, 'Order of ', h('b', {}, scope.label)),
    h('div', { class: 'toolbar', style: 'margin:0' }, h('button', { type: 'button', onclick: () => goCal(-1) }, '‹'), calHead, h('button', { type: 'button', onclick: () => goCal(1) }, '›')),
    cal,
    h('div', { class: 'muted small' }, 'Tap a day to change it. Number = items delivered that day · ', h('span', { class: 'calkey changed' }, 'orange'), ' = already changed · ',
      h('span', { style: 'color:var(--bad)' }, '●'), ' public holiday.'),
    h('div', { class: 'toolbar', style: 'margin:0' }, dayTitle, h('span', { class: 'spacer' }),
      h('button', { type: 'button', onclick: () => { rows.forEach((r) => { if (!r.locked) r.input.value = 0; }); summary(); } }, 'Nothing this day')),
    list, addBox, total,
    field('Reason (shows on the customer)', reason),
    h('div', { class: 'muted small' }, 'Only this day changes: the order carries on as usual afterwards. Undo it any time under "Changed days ahead".')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!day.value || loadedDay !== day.value) throw new Error('Wait for the day to load');
    const bad = rows.find((r) => !r.locked && (r.input.value === '' || !Number.isInteger(Number(r.input.value)) || Number(r.input.value) < 0));
    if (bad) throw new Error(`Type a whole number for ${bad.name} (0 = none)`);
    const usual = rows.filter((r) => r.kind === 'usual' && !r.locked);
    const extras = rows.filter((r) => r.kind === 'extra' && !r.locked);
    const changes = usual.filter((r) => val(r) !== r.usual);
    const keptExtras = extras.filter((r) => val(r) > 0);
    const all = usual.length > 0 && usual.every((r) => val(r) === 0) && !keptExtras.length;
    const extrasChanged = extras.some((r) => !r.lineId ? val(r) > 0 : val(r) !== r.start);
    if (!changes.length && !own && !extrasChanged) throw new Error('Nothing changed: change a quantity, Remove a product or add one');
    const r = await q(sb.rpc('edit_day', { p_company_id: scope.company.id, p_account_id: scope.account ? scope.account.id : null,
      p_location_id: scope.location ? scope.location.id : null, p_day: day.value, p_reason: reason.value.trim() || null, p_all: all,
      p_lines: all ? null : changes.map((x) => ({ order_line_id: x.lineId, quantity: val(x) })),
      p_once: extras.map((x) => ({ id: x.lineId, location_id: x.locId, product_id: x.productId || null, quantity: val(x) })) }));
    const said = [r.skipped ? `${r.skipped} removed` : '', r.changed ? `${r.changed} changed` : '', r.added ? `${r.added} added` : '',
      r.updated ? `${r.updated} extra changed` : '', r.removed ? `${r.removed} extra removed` : ''].filter(Boolean);
    toast(`${niceDate(day.value)}: ` + (said.join(', ') || 'back to the usual order')); await after();
  } }]);
}

// New customer in one go: the company, its client (by default named after the company) and its first location.
async function newCustomer(after) {
  let os;
  try { os = await orderSetup(); } catch (err) { fail(err); return; }
  const name = h('input', { required: true });
  const vatNo = h('input', { placeholder: 'empty if none' });
  const accName = h('input', { placeholder: 'empty = the company name' }), email = h('input', { type: 'email' }), phone = h('input', { type: 'tel', placeholder: 'e.g. 082 123 4567' });
  const b1 = h('input'), b2 = h('input'), bcity = h('input'), bpc = h('input');
  const newFreq = invFreqSelect('monthly');
  const locName = h('input', { placeholder: 'e.g. Head office (empty = the company name)' });
  const a1 = h('input'), a2 = h('input'), city = h('input'), pc = h('input');
  const same = h('input', { type: 'checkbox', checked: true });
  const otherAddr = h('div', { style: 'display:none;gap:10px' },
    field('Delivery address', a1), field('Address line 2', a2), h('div', { class: 'grid2' }, field('City', city), field('Postcode', pc)));
  same.addEventListener('change', () => { otherAddr.style.display = same.checked ? 'none' : 'grid'; });
  dialog('New customer', h('div', { style: 'display:grid;gap:10px' },
    h('div', { class: 'formsec' }, h('span', { class: 'kind k-co' }, 'Company'), 'the business, its address goes on the invoices'),
    h('div', { class: 'grid2' }, field('Company name', sageNameBox(name)), field('VAT number', vatNo)),
    field('Address (on the invoices)', b1), field('Address line 2', b2), h('div', { class: 'grid2' }, field('City', bcity), field('Postcode', bpc)),
    h('div', { class: 'formsec' }, h('span', { class: 'kind k-cl' }, 'Client'), 'who gets the invoices (the company itself, or e.g. a department or person)'),
    h('div', { class: 'grid2' }, field('Client name (on the invoices)', sageNameBox(accName)), field('Contact number', phone)),
    h('div', { class: 'grid2' }, field('E-mail for invoices and statements', email), field('Invoiced', newFreq)),
    h('div', { class: 'formsec' }, h('span', { class: 'kind k-lo' }, 'Location'), 'where we deliver'),
    field('Location name', locName), h('label', {}, same, ' Deliver to the company address'), otherAddr,
    ...os.nodes,
    h('div', { class: 'muted small' }, 'More locations or separately invoiced clients can be added afterwards.')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    const n = name.value.trim();
    if (!n) throw new Error('Company name is required');
    if (!b1.value.trim()) throw new Error('The company address is required (it goes on the invoices)');
    if (!same.checked && !a1.value.trim()) throw new Error('Type the delivery address, or tick "Deliver to the company address"');
    const invEmail = checkInvoiceEmails(email.value);
    const lines = os.read();
    if (!lines && !confirm('No order yet (no product chosen). Save the customer without an order?')) return false;
    const t = (x) => x.value.trim() || null;
    const addr = same.checked ? { address_line1: b1.value.trim(), address_line2: t(b2), city: t(bcity), postcode: t(bpc) }
      : { address_line1: a1.value.trim(), address_line2: t(a2), city: t(city), postcode: t(pc) };
    const bid = state.branchId;
    const co = await q(sb.from('companies').insert({ branch_id: bid, name: n,
      vat_number: vatNo.value.trim() || null,
      billing_line1: b1.value.trim(), billing_line2: t(b2), billing_city: t(bcity), billing_postcode: t(bpc) }).select('*').single());
    const acc = await q(sb.from('accounts').insert({ branch_id: bid, company_id: co.id, name: accName.value.trim() || n,
      invoice_email: invEmail, phone: phone.value.trim() || null, invoice_frequency: newFreq.value }).select('id').single());
    const loc = await q(sb.from('locations').insert({ branch_id: bid, company_id: co.id, account_id: acc.id, name: locName.value.trim() || n, ...addr }).select('id').single());
    if (lines) {
      try { await os.save(bid, loc.id, lines); }
      catch (err) { await after(co.id); throw new Error('The customer was saved, but not the order: ' + (err.message || err) + ' - add it with "+ Order line" on the location.'); }
    }
    toast(lines ? 'Customer and order saved: deliveries scheduled' : 'Customer saved: add their order on the location');
    sageFollow({ company: co.id }, null); await after(co.id);
  } }]);
}

function editCompany(c, after) {
  const name = h('input', { value: c.name, required: true });
  const vatNo = h('input', { value: c.vat_number || '', placeholder: 'empty if none' });
  const l1 = h('input', { value: c.billing_line1 || '' }), l2 = h('input', { value: c.billing_line2 || '' });
  const city = h('input', { value: c.billing_city || '' }), pc = h('input', { value: c.billing_postcode || '' });
  const active = h('input', { type: 'checkbox', checked: c.active });
  dialog('Edit company', h('div', { style: 'display:grid;gap:10px' }, field('Name', sageNameBox(name)),
    field('VAT number', vatNo),
    h('div', { class: 'small muted' }, 'How often invoices go out is set per client (Edit client).'),
    field('Address (on the invoices)', l1), field('Address line 2', l2), h('div', { class: 'grid2' }, field('City', city), field('Postcode', pc)),
    h('label', { class: 'muted' }, active, ' active')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!name.value.trim()) throw new Error('Name is required');
    await q(sb.from('companies').update({ name: name.value.trim(),
      vat_number: vatNo.value.trim() || null,
      billing_line1: l1.value.trim() || null, billing_line2: l2.value.trim() || null, billing_city: city.value.trim() || null, billing_postcode: pc.value.trim() || null, active: active.checked }).eq('id', c.id));
    await sageFollow({ company: c.id }, 'Saved'); await after(c.id);
  } }]);
}

// A client = a billing account: name (a person or a cost centre), the person it is for, where invoices and statements go,
// a reference for the invoice, one invoice or one per location.
// Invoice e-mail(s), comma separated: required, each must look like an address (Shane, 8 Dec 2026).
function checkInvoiceEmails(v) {
  const list = String(v || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (!list.length) throw new Error('Type the e-mail address the invoices and statements go to');
  const bad = list.find((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
  if (bad) throw new Error(`"${bad}" is not an e-mail address`);
  return list.join(', ');
}

// A client: who gets the invoices and statement. Just a name and where the invoices go (Shane, 5 Dec 2026: no separate
// "people"; old clients keep their link to a contact in the database, it is simply not shown).
function editAccount(company, a, contacts, after) {
  a = a || { name: '', active: true, invoice_per_location: false };
  const name = h('input', { value: a.name, placeholder: 'e.g. Susan Paul, Finance department, or the company name' });
  const email = h('input', { value: a.invoice_email || '', placeholder: 'several: separate with commas' });
  const ref = h('input', { value: a.reference || '', placeholder: 'cost centre / PO number (optional)' });
  const phone = h('input', { type: 'tel', value: a.phone || '', placeholder: 'e.g. 082 123 4567' });
  const freq = invFreqSelect(a.invoice_frequency || 'monthly');
  const active = h('input', { type: 'checkbox', checked: a.active });
  // Delete (admins, Shane 8 Dec 2026): only a client with no locations at all, so no order or delivery history is lost.
  const del = a.id && isAdmin() ? [{ label: 'Delete client', class: 'danger', run: async () => {
    const locs = await q(sb.from('locations').select('id,name,active').eq('account_id', a.id));
    if (locs.length) {
      throw new Error(`${a.name} still has ${locs.length} location${locs.length === 1 ? '' : 's'} (${locs.map((l) => l.name).slice(0, 3).join(', ')}${locs.length > 3 ? '…' : ''}). `
        + 'Move them to another client (Edit location) first, or untick "active" to hide this client instead.');
    }
    if (!confirm(`Delete the client "${a.name}"? This cannot be undone.`)) return false;
    await q(sb.from('accounts').delete().eq('id', a.id));
    toast('Client deleted'); await after();
  } }] : [];
  dialog(a.id ? 'Edit client' : 'New client', h('div', { style: 'display:grid;gap:10px' },
    h('div', { class: 'muted small' }, `A client of ${company.name} gets their own invoices and statement.`),
    h('div', { class: 'grid2' }, field('Client name (on the invoice and statement)', sageNameBox(name)), field('Contact number', phone)),
    h('div', { class: 'grid2' }, field('Invoices and statements e-mailed to', email), field('Reference on the invoice', ref)),
    field('Invoiced', freq),
    h('div', { class: 'small muted' }, 'Its locations are lines on one invoice (every delivery day, weekly Monday to Friday, or monthly). A location that needs its own invoice: tick "Own invoice" on that location.'),
    h('label', { class: 'muted' }, active, ' active')),
  [...del, { label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!name.value.trim()) throw new Error('Give the client a name');
    const row = { name: name.value.trim(), invoice_email: checkInvoiceEmails(email.value), phone: phone.value.trim() || null, reference: ref.value.trim() || null,
      invoice_frequency: freq.value, active: active.checked };
    if (a.id) await q(sb.from('accounts').update(row).eq('id', a.id));
    else await q(sb.from('accounts').insert({ ...row, branch_id: company.branch_id, company_id: company.id }));
    await sageFollow({ company: company.id }, 'Client saved'); await after();
  } }]);
}

async function editLocation(company, l, accounts, contacts, after) {
  l = { name: '', address_line1: '', active: true, ...(l || {}) };
  let os = null;
  if (!l.id) try { os = await orderSetup(); } catch (err) { fail(err); return; }
  const name = h('input', { value: l.name }), a1 = h('input', { value: l.address_line1 }), a2 = h('input', { value: l.address_line2 || '' });
  const city = h('input', { value: l.city || '' }), pc = h('input', { value: l.postcode || '' }), notes = h('textarea', { rows: 2 }, l.delivery_notes || '');
  const accs = accounts.filter((a) => a.active || a.id === l.account_id);
  const acc = h('select', {}, accs.length === 1 ? null : h('option', { value: '', disabled: true, hidden: true, selected: !accs.some((a) => a.id === l.account_id) }, '— choose —'),
    accs.map((a) => h('option', { value: a.id, selected: a.id === l.account_id || accs.length === 1 }, a.name)));
  const active = h('input', { type: 'checkbox', checked: l.active });
  const ownInv = h('select', {}, h('option', { value: 'no', selected: !l.own_invoice }, 'A line on the client\'s invoice'),
    h('option', { value: 'yes', selected: !!l.own_invoice }, 'Its own invoice'));
  const holMode = h('select', {}, h('option', { value: 'move', selected: l.holiday_mode !== 'cancel' }, 'Move with the standard (e.g. Tue holiday: Tue → Wed, Wed → Thu, Thu + Fri on Fri)'),
    h('option', { value: 'cancel', selected: l.holiday_mode === 'cancel' }, 'Keep the normal schedule: only cancel the holiday\'s delivery'));
  // Delete (admins, Shane 8 Dec 2026): the database refuses a location with history (deliveries today or earlier, invoiced).
  const del = l.id && isAdmin() ? [{ label: 'Delete location', class: 'danger', run: async () => {
    if (!confirm(`Delete the location "${l.name}"? Its order and future deliveries are removed too. This cannot be undone.`)) return false;
    await q(sb.rpc('delete_location', { p_id: l.id }));
    toast('Location deleted'); await after();
  } }] : [];
  dialog(l.id ? 'Edit location' : 'New location', h('div', { style: 'display:grid;gap:10px' }, field('Name (e.g. "Building A" or the name of the receiver)', name),
    company.billing_line1 ? h('div', {}, h('button', { type: 'button', onclick: () => {
      a1.value = company.billing_line1 || ''; a2.value = company.billing_line2 || ''; city.value = company.billing_city || ''; pc.value = company.billing_postcode || '';
    } }, 'Same as the company address'), h('span', { class: 'muted small' }, ' ' + [company.billing_line1, company.billing_city].filter(Boolean).join(', '))) : null,
    field('Address', a1), field('Address line 2', a2), h('div', { class: 'grid2' }, field('City', city), field('Postcode', pc)),
    h('div', { class: 'grid2' }, field('Client (invoiced for this location)', acc), field('Invoice', ownInv)),
    field('Delivery notes', notes), field('On public holidays', holMode),
    l.id ? h('label', { class: 'muted' }, active, ' active') : null, ...(os ? os.nodes : [])),
  [...del, { label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!name.value.trim() || !a1.value.trim()) throw new Error('Name and address are required');
    if (!acc.value) throw new Error('Choose the client this location belongs to');
    const lines = os ? os.read() : null;
    if (os && !lines && !confirm('No order for this location yet (no product chosen). Save the location without an order?')) return false;
    const row = { name: name.value.trim(), address_line1: a1.value.trim(), address_line2: a2.value.trim() || null, city: city.value.trim() || null,
      postcode: pc.value.trim() || null, delivery_notes: notes.value.trim() || null, account_id: Number(acc.value),
      own_invoice: ownInv.value === 'yes', holiday_mode: holMode.value, active: active.checked };
    if (l.id) { await q(sb.from('locations').update(row).eq('id', l.id)); toast('Saved'); await after(); return; }
    const loc = await q(sb.from('locations').insert({ ...row, branch_id: company.branch_id, company_id: company.id }).select('id').single());
    if (lines) {
      try { await os.save(company.branch_id, loc.id, lines); }
      catch (err) { await after(); throw new Error('The location was saved, but not its order: ' + (err.message || err) + ' - add it with "+ Order line" on the location.'); }
    }
    toast(lines ? 'Location and order saved: deliveries scheduled' : 'Location saved'); await after();
  } }]);
}

// ------------------------------------------------------------------------------------------------
// Products and items
// ------------------------------------------------------------------------------------------------
// Products tab: two sub-pages, Products and Items.
async function viewProducts(main) {
  const sub = state.productsSub === 'items' ? 'items' : 'products';
  const nav = h('div', { class: 'subtabs' }, [['products', 'Products'], ['items', 'Items']].map(([k, label]) =>
    h('button', { class: sub === k ? 'active' : '', onclick: () => { state.productsSub = k; renderTab(); } }, label)));
  return sub === 'items' ? viewItems(main, nav) : viewProductList(main, nav);
}

// Products: what each tray costs, what is in it, who orders it now and how much sells this month.
async function viewProductList(main, subnav) {
  const today = isoToday(), mStart = today.slice(0, 8) + '01', mEnd = addDays(addDays(mStart, 32).slice(0, 8) + '01', -1);
  const [products, items, lines, sales] = await Promise.all([
    qAll(() => sb.from('products').select('*, product_items(quantity, item_id, items(name))').eq('branch_id', state.branchId).order('name')),
    q(sb.from('items').select('id,name,active').eq('branch_id', state.branchId).order('name')),
    qAll(() => sb.from('order_lines_view').select('product_id,company_id,company_name,location_name,quantity,frequency,weekdays,start_date,end_date,is_current')
      .eq('branch_id', state.branchId).eq('is_current', true)),
    q(sb.rpc('sales_by_product', { p_branch: state.branchId, p_from: mStart, p_to: mEnd })),
  ]);
  const reload = () => renderTabKeepScroll();
  const perWeek = (r) => (r.frequency === 'weekly' ? (r.weekdays || []).length : r.frequency === 'fortnightly' ? (r.weekdays || []).length / 2 : 0);
  const byProd = new Map();
  for (const r of lines) {
    if (!byProd.has(r.product_id)) byProd.set(r.product_id, { lines: [], cos: new Set(), perWeek: 0 });
    const x = byProd.get(r.product_id); x.lines.push(r); x.cos.add(r.company_id); if (r.start_date <= today) x.perWeek += perWeek(r) * r.quantity;
  }
  const salesBy = new Map(sales.map((x) => [x.product_id, x]));
  const rows = products.map((p) => {
    const u = byProd.get(p.id) || { lines: [], cos: new Set(), perWeek: 0 };
    const sm = salesBy.get(p.id);
    return { ...p, use: u, customers: u.cos.size, perWeek: Math.round(u.perWeek * 10) / 10, monthQty: sm ? Number(sm.trays) : 0, monthValue: sm ? Number(sm.value) : 0 };
  });
  const FILTERS = {
    active: { label: 'Active products', test: (p) => p.active },
    ordered: { label: 'Ordered now', test: (p) => p.active && p.customers > 0, sub: 'in running orders' },
    unordered: { label: 'Not ordered', test: (p) => p.active && p.customers === 0, sub: 'active but nobody orders it' },
    empty: { label: 'Nothing inside', test: (p) => p.active && !p.product_items.length, sub: 'no items: missing from fruit needed' },
    inactive: { label: 'Inactive', test: (p) => !p.active },
  };
  const searchIn = h('input', { type: 'search', placeholder: 'Search products or items…', value: state.prodSearch });
  const sortSel = h('select', {}, [['ordered', 'Sort: most ordered'], ['sales', 'Sort: sales this month'], ['name', 'Sort: A–Z'], ['price', 'Sort: price']]
    .map(([v, l]) => h('option', { value: v, selected: state.prodSort === v }, l)));
  const tiles = h('div', { class: 'tiles' });
  const box = h('div', { class: 'panel' });
  const whoDialog = (p) => {
    const by = new Map();
    for (const r of p.use.lines) {
      const k = r.company_id;
      if (!by.has(k)) by.set(k, { id: k, name: r.company_name, locs: new Set(), perWeek: 0, once: 0 });
      const x = by.get(k); x.locs.add(r.location_name); if (r.frequency === 'once') x.once += r.quantity; else x.perWeek += perWeek(r) * r.quantity;
    }
    const list = [...by.values()].sort((x, y) => y.perWeek - x.perWeek || x.name.localeCompare(y.name));
    const dlg = dialog(`${p.name}: who orders it`, list.length ? h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Customer'),
      h('th', { class: 'num' }, 'Locations'), h('th', { class: 'num' }, 'Per week'), h('th', { class: 'num' }, 'Once-off'))),
    h('tbody', {}, list.map((x) => h('tr', { class: 'click', onclick: () => { dlg.close(); state.custSearch = x.name; state.custFilter = ''; state.companyId = x.id; goTab('customers'); } },
      h('td', {}, x.name), h('td', { class: 'num' }, x.locs.size), h('td', { class: 'num' }, Math.round(x.perWeek * 10) / 10 || ''), h('td', { class: 'num' }, x.once || ''))))))
      : h('div', { class: 'empty' }, 'Nobody has it in a running order.'), [{ label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const render = () => {
    const f = FILTERS[state.prodFilter] || FILTERS.active;
    tiles.replaceChildren(...Object.entries(FILTERS).map(([k, F]) => {
      const t = tile(F.label, rows.filter(F.test).length, () => { state.prodFilter = k; render(); },
        (state.prodFilter === k ? 'on' : '') + ((k === 'empty' || k === 'unordered') && rows.some(F.test) ? ' warn' : ''));
      if (F.sub) t.append(h('div', { class: 'sub' }, F.sub));
      return t;
    }));
    const s2 = state.prodSearch.trim().toLowerCase();
    let list = rows.filter(f.test);
    if (s2) list = list.filter((p) => p.name.toLowerCase().includes(s2) || p.product_items.some((x) => x.items.name.toLowerCase().includes(s2)));
    const cmp = { name: (a, b) => a.name.localeCompare(b.name), price: (a, b) => b.price - a.price || a.name.localeCompare(b.name),
      sales: (a, b) => b.monthValue - a.monthValue || a.name.localeCompare(b.name), ordered: (a, b) => b.perWeek - a.perWeek || b.customers - a.customers || a.name.localeCompare(b.name) }[state.prodSort] || ((a, b) => a.name.localeCompare(b.name));
    list.sort(cmp);
    box.replaceChildren(list.length ? h('table', { class: 'prodtable' }, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', { class: 'num' }, 'Price'),
      h('th', {}, 'What is in it'), h('th', { class: 'num' }, 'Customers'), h('th', { class: 'num' }, 'Per week'), h('th', { class: 'num hide-sm' }, 'This month'))),
    h('tbody', {}, list.map((p) => h('tr', { class: 'click', onclick: () => editProduct(p, items, reload) },
      h('td', {}, h('b', {}, p.name), p.active ? null : h('span', { class: 'badge' }, 'inactive'),
        h('div', { class: 'muted small' }, p.vat_type === 'vat_inclusive' ? 'VAT inclusive' : 'Zero rated')),
      h('td', { class: 'num' }, money(p.price)),
      h('td', {}, p.product_items.length ? h('div', { class: 'ichips' }, p.product_items.slice().sort((a, b) => a.items.name.localeCompare(b.items.name))
        .map((x) => h('span', { class: 'ichip' }, x.items.name, h('b', {}, '×' + x.quantity)))) : h('span', { class: 'warntext' }, 'nothing inside')),
      h('td', { class: 'num' }, p.customers ? h('button', { class: 'link', onclick: (e) => { e.stopPropagation(); whoDialog(p); } }, p.customers) : h('span', { class: 'muted' }, '–')),
      h('td', { class: 'num' }, p.perWeek || h('span', { class: 'muted' }, '–')),
      h('td', { class: 'num hide-sm' }, p.monthQty ? [String(p.monthQty), h('div', { class: 'muted small' }, money(p.monthValue))] : h('span', { class: 'muted' }, '–'))))))
      : h('div', { class: 'empty' }, s2 ? 'Nothing matches.' : 'No products here.'));
  };
  searchIn.addEventListener('input', debounce(() => { state.prodSearch = searchIn.value; render(); }, 200));
  sortSel.addEventListener('change', () => { state.prodSort = sortSel.value; render(); });
  main.replaceChildren(subnav, h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Products'), searchIn, sortSel,
    h('span', { class: 'spacer' }), h('button', { class: 'primary', onclick: () => editProduct(null, items, reload) }, '+ New product')),
  tiles, h('div', { class: 'help muted noprint' }, 'Per week: trays in running orders (fortnightly counts half). This month: scheduled deliveries this month. Tap a product to change it, the Customers number to see who orders it.'), box);
  render();
}

// Items: the fruit (and other things) products are made of. Fruit needed = deliveries x what is in each product.
async function viewItems(main, subnav) {
  const today = isoToday(), tomorrow = addDays(today, 1), weekTo = addDays(today, 7);
  const search = h('input', { type: 'search', placeholder: 'Search items…' });
  const showInactive = h('input', { type: 'checkbox' });
  const list = h('div', { class: 'panel' });
  const tilesBox = h('div', { class: 'tiles' });
  let all = [], products = [], needs = [];
  const load = async () => {
    list.replaceChildren(loading());
    [all, products, needs] = await Promise.all([
      q(sb.from('items').select('id,name,active').eq('branch_id', state.branchId).order('name')),
      qAll(() => sb.from('products').select('id,name,price,vat_type,accounting_ref,active,product_items(quantity,item_id,items(name))').eq('branch_id', state.branchId).order('name')),
      qAll(() => sb.from('fruit_needs').select('item_id,delivery_date,quantity').eq('branch_id', state.branchId).gte('delivery_date', tomorrow).lte('delivery_date', weekTo)),
    ]);
    render();
  };
  const usedBy = (id) => products.filter((p) => p.product_items.some((x) => x.item_id === id));
  const need = (id, from, to) => needs.filter((n) => n.item_id === id && n.delivery_date >= from && n.delivery_date <= to).reduce((s2, n) => s2 + Number(n.quantity), 0);
  const render = () => {
    const rows = all.map((i) => ({ ...i, used: usedBy(i.id), tomorrow: need(i.id, tomorrow, tomorrow), week: need(i.id, tomorrow, weekTo) }));
    const active = rows.filter((r) => r.active);
    const setFilter = (f) => { state.itemFilter = state.itemFilter === f ? 'all' : f; render(); };
    tilesBox.replaceChildren(
      tile('Active items', active.length, () => setFilter('all'), state.itemFilter === 'all' ? 'on' : ''),
      tile('Used in products', active.filter((r) => r.used.some((p) => p.active)).length, () => setFilter('used'), state.itemFilter === 'used' ? 'on' : ''),
      tile('Not in any product', active.filter((r) => !r.used.length).length, () => setFilter('unused'), (state.itemFilter === 'unused' ? 'on ' : '') + (active.some((r) => !r.used.length) ? 'warn' : '')),
      tile('Needed tomorrow', active.filter((r) => r.tomorrow > 0).length, () => setFilter('tomorrow'), state.itemFilter === 'tomorrow' ? 'on' : ''),
      tile('Inactive', rows.length - active.length, () => { showInactive.checked = true; setFilter('inactive'); }, state.itemFilter === 'inactive' ? 'on' : ''));
    const s2 = search.value.trim().toLowerCase();
    let shown = rows.filter((r) => (showInactive.checked || r.active) && (!s2 || r.name.toLowerCase().includes(s2)));
    if (state.itemFilter === 'used') shown = shown.filter((r) => r.used.some((p) => p.active));
    if (state.itemFilter === 'unused') shown = shown.filter((r) => !r.used.length);
    if (state.itemFilter === 'tomorrow') shown = shown.filter((r) => r.tomorrow > 0).sort((x, y) => y.tomorrow - x.tomorrow);
    if (state.itemFilter === 'inactive') shown = shown.filter((r) => !r.active);
    list.replaceChildren(shown.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', {}, 'Used in'),
      h('th', { class: 'num' }, 'Tomorrow'), h('th', { class: 'num hide-sm' }, 'Next 7 days'))),
    h('tbody', {}, shown.map((r) => h('tr', { class: 'click', onclick: () => editItem(r, r.used, items0(), load) },
      h('td', {}, r.name, r.active ? null : h('span', { class: 'badge' }, 'inactive')),
      h('td', { class: r.used.length ? 'muted' : 'warntext' }, r.used.length ? `${r.used.length} product${r.used.length === 1 ? '' : 's'}` : 'not in any product',
        r.used.length ? h('div', { class: 'small hide-sm' }, r.used.slice(0, 4).map((p) => p.name).join(', ') + (r.used.length > 4 ? ` +${r.used.length - 4} more` : '')) : null),
      h('td', { class: 'num' }, r.tomorrow || ''), h('td', { class: 'num hide-sm' }, r.week || ''))))) : h('div', { class: 'empty' }, s2 ? 'Nothing matches.' : 'No items here.'));
  };
  const items0 = () => all;
  search.addEventListener('input', debounce(render, 200));
  showInactive.addEventListener('change', () => { if (!showInactive.checked && state.itemFilter === 'inactive') state.itemFilter = 'all'; render(); });
  main.replaceChildren(subnav, h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Items'), search, h('label', { class: 'muted' }, showInactive, ' show inactive'),
    h('span', { class: 'spacer' }), h('button', { class: 'primary', onclick: () => editItem(null, [], all, load) }, '+ New item')),
  tilesBox, h('div', { class: 'help muted' }, 'Tomorrow / next 7 days: how many are needed for the scheduled deliveries (what is in each product × deliveries).'), list);
  await load();
}

// New item or edit one: name, active, and the products it is in (tap one to edit that product).
function editItem(it, used, items, after) {
  const isNew = !it;
  it = it || { name: '', active: true };
  const name = h('input', { value: it.name });
  const active = h('input', { type: 'checkbox', checked: it.active });
  const usedList = used.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', { class: 'num' }, 'In one unit'), h('th', { class: 'num' }, 'Price'))),
    h('tbody', {}, used.map((p) => h('tr', { class: 'click', onclick: () => { dlg.close(); editProduct(p, items, after); } },
      h('td', {}, p.name, p.active ? null : h('span', { class: 'badge' }, 'inactive')),
      h('td', { class: 'num' }, (p.product_items.find((x) => x.item_id === it.id) || {}).quantity), h('td', { class: 'num' }, money(p.price))))))
    : h('div', { class: 'muted' }, isNew ? '' : 'Not in any product yet: add it to a product on the Products page.');
  const actions = [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    const n = name.value.trim();
    if (!n) throw new Error('Name is required');
    if (items.some((x) => x.id !== it.id && x.name.trim().toLowerCase() === n.toLowerCase())) throw new Error(`There is already an item called "${n}"`);
    if (!isNew && !active.checked && it.active && used.some((p) => p.active)) {
      if (!confirm(`"${it.name}" is in ${used.filter((p) => p.active).length} active product(s). Switch it off anyway? Those products keep it until you edit them.`)) return false;
    }
    if (isNew) await q(sb.from('items').insert({ branch_id: state.branchId, name: n, active: active.checked }));
    else await q(sb.from('items').update({ name: n, active: active.checked }).eq('id', it.id));
    toast('Saved'); await after();
  } }];
  if (!isNew && !used.length && isAdmin()) actions.unshift({ label: 'Delete', class: 'danger', run: async () => {
    if (!confirm(`Delete "${it.name}"? It is not in any product.`)) return false;
    const { data, error } = await sb.from('items').delete().eq('id', it.id).select('id');
    if (error) throw new Error(/foreign key/i.test(error.message) ? 'It is still used by a product.' : error.message);
    if (!data || !data.length) throw new Error('Not deleted: only an admin can delete. Untick "active" instead.');
    toast('Deleted'); await after();
  } });
  const dlg = dialog(isNew ? 'New item' : it.name, h('div', { style: 'display:grid;gap:10px' }, field('Name (e.g. "Apple")', name),
    h('label', { class: 'muted' }, active, ' active (can be put in products)'),
    isNew ? null : h('div', { class: 'field' }, `Used in ${used.length} product${used.length === 1 ? '' : 's'}`, usedList),
    !isNew && used.length ? h('div', { class: 'muted' }, 'Renaming changes the name everywhere (fruit needed, Procurement\'s shopping list matches by name, so check its mapping after a rename).') : null),
  actions);
  if (used.length) dlg.classList.add('wide');
}

function editProduct(p, items, after) {
  p = p || { name: '', price: 0, vat_type: 'zero_rated', active: true, product_items: [] };
  const name = h('input', { value: p.name }), price = h('input', { type: 'number', min: 0, step: '0.01', value: p.price });
  const vat = h('select', {}, h('option', { value: 'zero_rated', selected: p.vat_type === 'zero_rated' }, 'Zero rated'), h('option', { value: 'vat_inclusive', selected: p.vat_type === 'vat_inclusive' }, 'VAT inclusive'));
  const sageCode = h('input', { value: p.accounting_ref || '', placeholder: 'empty: made in Sage with the next DF code' });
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
  dialog(p.id ? 'Edit product' : 'New product', h('div', { style: 'display:grid;gap:10px' }, field('Name', sageNameBox(name)),
    h('div', { class: 'grid2' }, field('Price (per unit, excl. VAT)', price), field('VAT', vat)),
    field('Sage item code (for invoices)', sageCode),
    h('div', { class: 'field' }, 'What is in one unit', rows, h('button', { type: 'button', onclick: () => addRow(null, 1) }, '+ Add fruit')),
    h('label', { class: 'muted' }, active, ' active (can be ordered)'),
    p.id ? h('div', { class: 'muted' }, 'A new price applies to deliveries from tomorrow that are not invoiced yet.') : null),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!name.value.trim()) throw new Error('Name is required');
    const make = [...rows.children].map((r) => r.read()).filter(Boolean);
    if (new Set(make.map((m) => m.item_id)).size !== make.length) throw new Error('Each fruit only once, please');
    const row = { name: name.value.trim(), price: Number(price.value) || 0, vat_type: vat.value, accounting_ref: sageCode.value.trim() || null, active: active.checked };
    const saved = p.id ? await q(sb.from('products').update(row).eq('id', p.id).select('id').single())
      : await q(sb.from('products').insert({ ...row, branch_id: state.branchId }).select('id').single());
    await q(sb.from('product_items').delete().eq('product_id', saved.id));
    if (make.length) await q(sb.from('product_items').insert(make.map((m) => ({ ...m, product_id: saved.id, branch_id: state.branchId }))));
    // The app is the master (Shane, 15 Dec 2026): the database puts every change Sage holds on the sync list; an admin's save
    // sends it at once (new product: linked to the Sage item with its name, else the next DF code), anyone else's within minutes.
    await sageFollow({ items: [p.id || saved.id] }, 'Saved');
    await after();
  } }]);
}

// ------------------------------------------------------------------------------------------------
// Vehicles
// ------------------------------------------------------------------------------------------------
async function viewVehicles(main) {
  const [rows, drivers, fleetList] = await Promise.all([
    q(sb.from('vehicles').select('*').eq('branch_id', state.branchId).order('active', { ascending: false }).order('number')),
    // Drivers from the master (Financials) app: active staff with job title Driver in this branch's company.
    sb.rpc('fin_drivers', { p_branch_id: state.branchId }).then((r) => (r.error ? null : r.data || [])),
    // Vehicles from the master app's register (code, registration, type).
    sb.rpc('fin_vehicles', { p_branch_id: state.branchId }).then((r) => (r.error ? null : r.data || [])),
  ]);
  // Same list as Dispatch: Johannesburg only (Cape Town's trucks are its own routes, typed here).
  const fleet = fleetList && fleetList.length ? fleetList : null;
  const fleetLabel = (f) => [f.code, f.registration, f.vehicle_type].filter(Boolean).join(' · ');
  const codeNumber = (code) => { const m = /^(?:CPT )?(\d+)$/i.exec(code || ''); return m ? Number(m[1]) : null; };
  const edit = (v, fromFleet) => {
    const next = rows.reduce((m, r) => Math.max(m, r.number), 0) + 1;
    if (!v) {
      const n = fromFleet ? codeNumber(fromFleet.code) : null;
      v = { number: n && !rows.some((r) => r.number === n) ? n : next, name: '', active: true, fleet_id: fromFleet ? fromFleet.fleet_id : null };
    }
    const num = h('input', { type: 'number', min: 1, value: v.number }), desc = h('input', { value: v.description || '' });
    const usedBy = (fid) => rows.find((r) => r.fleet_id === fid && r.id !== v.id);
    const veh = fleet ? h('select', { onchange: () => { const f = fleet.find((x) => x.fleet_id === veh.value), n = f && codeNumber(f.code);
      if (!v.id && n && !rows.some((r) => r.number === n)) num.value = n; } },
      h('option', { value: '', disabled: true, hidden: true, selected: !v.fleet_id }, 'Choose the vehicle'),
      fleet.map((f) => h('option', { value: f.fleet_id, selected: f.fleet_id === v.fleet_id }, fleetLabel(f) + (usedBy(f.fleet_id) ? ` (truck ${usedBy(f.fleet_id).number})` : ''))),
      h('option', { value: '__none', selected: v.fleet_id === 'none' }, 'Not in the master app (e.g. a rental)')) : null;
    const active = h('input', { type: 'checkbox', checked: v.active });
    const linked = drivers && drivers.find((d) => d.emp_no === v.driver_emp_no);
    // A name that is not (or no longer) in the driver list stays selectable until a driver is picked.
    const keep = drivers && v.name && !linked ? h('option', { value: '__keep', selected: true }, `${v.name} (not in the driver list)`) : null;
    const name = drivers
      ? h('select', {}, h('option', { value: '', disabled: true, hidden: true, selected: !v.name }, 'Choose a driver'), keep,
        drivers.map((d) => h('option', { value: d.emp_no, selected: !!linked && d.emp_no === linked.emp_no }, d.name)))
      : h('input', { value: v.name });
    dialog(v.id ? 'Edit vehicle' : 'New vehicle', h('div', { style: 'display:grid;gap:10px' },
      fleet ? field('Vehicle (from the master app, as in Dispatch)', veh) : fleetList === null ? h('div', { class: 'small warntext' }, 'Could not read the vehicle list from the master app.') : null,
      h('div', { class: 'grid2' }, field('Truck number', num), field('Driver', name)),
      drivers ? h('div', { class: 'small muted' }, `${drivers.length} drivers from the master app (job title Driver, still employed).`)
        : h('div', { class: 'small warntext' }, 'Could not read the driver list from the master app - type the name for now.'),
      field('Area', desc), h('label', { class: 'muted' }, active, ' active')),
    [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
      const row = { number: Number(num.value), description: desc.value.trim() || null, active: active.checked };
      if (fleet) {
        if (!veh.value) throw new Error('Choose the vehicle (or "Not in the master app")');
        row.fleet_id = veh.value === '__none' ? 'none' : veh.value;   // 'none' = chosen: not in the register
        const other = row.fleet_id && usedBy(row.fleet_id);
        if (other) throw new Error(`That vehicle is already truck ${other.number} (${other.name})`);
      }
      if (!drivers) row.name = name.value.trim();
      else if (name.value === '__keep') row.name = v.name;
      else { const d = drivers.find((x) => x.emp_no === name.value); if (d) { row.name = d.name; row.driver_emp_no = d.emp_no; } }
      if (!row.number || !row.name) throw new Error(drivers ? 'Choose the number and a driver' : 'Number and name are required');
      if (v.id) await q(sb.from('vehicles').update(row).eq('id', v.id)); else await q(sb.from('vehicles').insert({ ...row, branch_id: state.branchId }));
      toast('Saved'); renderTabKeepScroll();
    } }]);
  };
  const fleetOf = (v) => fleet && v.fleet_id && fleet.find((f) => f.fleet_id === v.fleet_id);
  const notUsed = fleet ? fleet.filter((f) => !rows.some((r) => r.fleet_id === f.fleet_id)) : [];
  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Vehicles'), h('span', { class: 'spacer' }),
    h('button', { class: 'primary', onclick: () => edit(null) }, '+ New vehicle')),
  h('div', { class: 'panel' }, rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', { class: 'num' }, 'No.'), h('th', {}, 'Vehicle'), h('th', {}, 'Driver'), h('th', {}, 'Area'))),
    h('tbody', {}, rows.map((v) => h('tr', { class: 'click', onclick: () => edit(v) }, h('td', { class: 'num' }, v.number),
      h('td', {}, fleetOf(v) ? fleetLabel(fleetOf(v)) : !fleet ? '' : v.fleet_id === 'none' ? h('span', { class: 'muted' }, 'not in the master app')
        : h('span', { class: 'badge warn', title: 'Open it and choose the vehicle' }, v.fleet_id ? 'no longer in the master app' : 'choose from vehicle list')),
      h('td', {}, v.name, v.active ? null : h('span', { class: 'badge' }, 'inactive'),
        drivers && !drivers.some((d) => d.emp_no === v.driver_emp_no) ? h('span', { class: 'badge warn', title: 'Open it and choose the driver from the list' }, 'choose from driver list') : null),
      h('td', {}, v.description || '')))))
    : h('div', { class: 'empty' }, 'No vehicles yet.')),
  notUsed.length ? h('details', { class: 'panel' }, h('summary', { class: 'head' }, `In the master app, not on this list (${notUsed.length})`),
    h('table', {}, h('tbody', {}, notUsed.map((f) => h('tr', {}, h('td', {}, fleetLabel(f)),
      h('td', { class: 'num' }, h('button', { onclick: () => edit(null, f) }, '+ Add')))))) ) : '');
}

// ------------------------------------------------------------------------------------------------
// Public holidays (Shane, 10 Dec 2026). The list comes from the master (Financials) app; the database moves the deliveries
// (Tue holiday: Mon stays, Tue -> Wed, Wed -> Thu, Thu + Fri on Fri). Locations can keep their schedule instead.
// ------------------------------------------------------------------------------------------------
const HOL_MODES = [['move', 'Move deliveries on (standard)'], ['cancel', 'Cancel that day\'s deliveries'], ['normal', 'Deliver as normal']];
const shortDay = (iso) => { const d = new Date(iso + 'T12:00:00Z');
  return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}`; };
const mondayOf = (iso) => addDays(iso, -((new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7));
const isoDow = (iso) => ((new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7) + 1;   // Mon 1 .. Sun 7

// Where each day of a holiday week goes, as the database works it out (app.holiday_map): Map(day -> day | null = cancelled).
function holidayMap(hols, mon, keepSchedule) {
  let hm = hols.filter((x) => x.mode === 'move').map((x) => x.holiday_date).sort();
  let hc = hols.filter((x) => x.mode === 'cancel').map((x) => x.holiday_date).sort();
  if (keepSchedule) { hc = [...hc, ...hm].sort(); hm = []; }
  const res = new Map(hc.map((d) => [d, null]));
  if (!hm.length) return res;
  const wk = [0, 1, 2, 3, 4].map((i) => addDays(mon, i)), off = new Set([...hm, ...hc]);
  const work = wk.filter((d) => !off.has(d));
  const first = hm.find((d) => isoDow(d) <= 5);
  if (first) {
    const srcs = wk.filter((d) => d >= first && !hc.includes(d)), aft = work.filter((d) => d > first), bef = work.filter((d) => d < first);
    srcs.forEach((d, i) => res.set(d, aft.length ? aft[Math.min(i, aft.length - 1)] : bef.length ? bef[bef.length - 1] : null));
  }
  hm.filter((d) => isoDow(d) > 5).forEach((d) => res.set(d, work.length ? work[work.length - 1] : null));
  return res;
}
// "Wed 16 Dec → Thu 17 Dec" lines for a map.
function holidayMoveLines(map) {
  const moved = [...map.entries()].filter(([a, b]) => a !== b && isoDow(a) !== 7).sort((x, y) => (x[0] < y[0] ? -1 : 1));   // no Sunday deliveries
  if (!moved.length) return [];
  const into = new Map();
  for (const [, b] of moved) if (b) into.set(b, (into.get(b) || 0) + 1);
  return moved.map(([a, b]) => {
    if (!b) return `${shortDay(a)}: cancelled`;
    const combined = into.get(b) > 1 || !map.has(b) || map.get(b) === b;
    return `${shortDay(a)} → ${shortDay(b)}` + (combined ? ` (together with ${shortDay(b).split(' ')[0]}'s)` : '');
  });
}

// Banner on the Delivery schedule for a day (or week) in a holiday week.
async function holidayNote(iso) {
  const mon = mondayOf(iso);
  const { data, error } = await sb.from('holidays').select('holiday_date,name,mode').eq('branch_id', state.branchId)
    .gte('holiday_date', mon).lte('holiday_date', addDays(mon, 6)).order('holiday_date');
  if (error || !data || !data.length) return '';
  const on = data.filter((x) => x.mode !== 'normal');
  const names = data.map((x) => `${x.name} (${shortDay(x.holiday_date)})`).join(', ');
  const lines = holidayMoveLines(holidayMap(data, mon, false));
  return h('div', { class: 'panel holnote click', onclick: () => goTab('holidays') },
    h('b', {}, '🎉 Public holiday week: ', names), ' ',
    !on.length ? h('span', {}, 'Delivering as normal.')
      : lines.length ? h('span', {}, 'Standard: ' + lines.join('; ') + '. Customers who keep their schedule only lose the holiday\'s delivery.')
      : h('span', {}, on.every((x) => x.mode === 'cancel') ? 'The holiday\'s deliveries are cancelled.' : 'Deliveries moved: see the Public holidays tab.'),
    h('span', { class: 'muted small' }, ' (Public holidays tab)'));
}

async function viewHolidays(main) {
  let syncErr = null;
  try { await q(sb.rpc('sync_holidays')); } catch (err) { syncErr = err; }
  const today = isoToday();
  const [hols, keep] = await Promise.all([
    q(sb.from('holidays_view').select('*').eq('branch_id', state.branchId).gt('holiday_date', today).order('holiday_date')),
    q(sb.from('locations').select('id,name,companies(name)').eq('branch_id', state.branchId).eq('active', true).eq('holiday_mode', 'cancel').order('name')),
  ]);
  const weeks = new Map();
  for (const x of hols) { if (!weeks.has(x.week)) weeks.set(x.week, []); weeks.get(x.week).push(x); }
  const horizon = addDays(today.slice(0, 8) + '01', 62).slice(0, 8) + '01';   // roughly the end of next month: scheduled up to there

  const keepDialog = () => dialog(`Customers who keep their schedule (${keep.length})`, keep.length
    ? h('div', {}, h('div', { class: 'small muted', style: 'margin-bottom:8px' }, 'On a public holiday only their holiday delivery is cancelled; their other days stay. Change it in Customers → the location → Edit location → "On public holidays".'),
      h('table', {}, h('tbody', {}, keep.map((l) => h('tr', {}, h('td', {}, (l.companies && l.companies.name) || ''), h('td', {}, l.name))))))
    : h('div', { class: 'muted' }, 'None: every customer moves with the standard. Set it per location in Customers → Edit location → "On public holidays".'),
  [{ label: 'Close' }]);

  const changesDialog = async (wk, title) => {
    const body = h('div', {}, loading());
    const dlg = dialog(title, body, [{ label: 'Close' }]); dlg.classList.add('wide');
    try {
      const rows = (await qAll(() => sb.from('deliveries').select('id,delivery_date,quantity,status,holiday_prev,locations(name,companies(name)),products(name)')
        .eq('branch_id', state.branchId).eq('holiday_week', wk).order('delivery_date'))).filter((r) => r.holiday_prev && 'to' in r.holiday_prev);
      const cust = (r) => `${(r.locations && r.locations.companies && r.locations.companies.name) || ''} — ${(r.locations && r.locations.name) || ''}`;
      rows.sort((a, b) => cust(a).localeCompare(cust(b)) || (a.delivery_date < b.delivery_date ? -1 : 1));
      body.replaceChildren(rows.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Customer'), h('th', {}, 'Product'), h('th', { class: 'num' }, 'Qty'), h('th', {}, 'Was on'), h('th', {}, 'Now'))),
        h('tbody', {}, rows.map((r) => h('tr', {}, h('td', {}, cust(r)), h('td', {}, (r.products && r.products.name) || ''), h('td', { class: 'num' }, r.holiday_prev.q),
          h('td', {}, shortDay(r.delivery_date)), h('td', {}, r.holiday_prev.to ? shortDay(r.holiday_prev.to) : h('span', { class: 'warntext' }, 'cancelled'))))))
        : h('div', { class: 'muted' }, 'Nothing moved or cancelled in this week.'));
    } catch (err) { body.replaceChildren(h('div', { class: 'warntext' }, err.message || String(err))); }
  };

  const setMode = async (x, sel, status) => {
    sel.disabled = true; status.replaceChildren(h('span', { class: 'muted small' }, ' Working out the deliveries…'));
    try {
      const n = await q(sb.rpc('set_holiday_mode', { p_branch_id: state.branchId, p_date: x.holiday_date, p_mode: sel.value }));
      toast(`${x.name}: ${HOL_MODES.find((m) => m[0] === sel.value)[1].toLowerCase()} (${n} deliveries changed)`);
      renderTabKeepScroll();
    } catch (err) { sel.value = x.mode; sel.disabled = false; status.replaceChildren(); fail(err); }
  };

  const weekPanel = ([wk, list]) => {
    const map = holidayMap(list, wk, false), lines = holidayMoveLines(map), first = list[0];
    const scheduled = wk < horizon;
    const stat = (n, label, title) => h('button', { class: 'holstat' + (n ? '' : ' zero'), onclick: () => changesDialog(wk, `${title} — week of ${shortDay(wk)}`) }, h('b', {}, n), ' ', label);
    return h('div', { class: 'panel holweek' },
      h('div', { class: 'head' }, 'Week of ', shortDay(wk), h('span', { class: 'spacer' }),
        scheduled ? [stat(first.moved, 'moved', 'Moved'), stat(first.cancelled, 'cancelled', 'Cancelled')] : h('span', { class: 'muted small' }, 'not scheduled yet')),
      h('div', { class: 'holbody' },
        list.map((x) => {
          const status = h('span');
          const sel = h('select', { onchange: () => setMode(x, sel, status) }, HOL_MODES.map(([v, label]) => h('option', { value: v, selected: x.mode === v }, label)));
          return h('div', { class: 'holrow' }, h('div', {}, h('b', {}, shortDay(x.holiday_date)), h('span', { class: 'holname' }, x.name),
            x.mode_set_by ? h('div', { class: 'muted small' }, `set by ${x.mode_set_by}`) : null), h('div', {}, sel, status));
        }),
        lines.length ? h('div', { class: 'holwhat' }, h('div', { class: 'muted small' }, 'What happens'), h('ul', {}, lines.map((t) => h('li', {}, t)))) : null,
        list.some((x) => x.mode !== 'normal') && keep.length ? h('div', { class: 'small muted' }, `${keep.length} customer${keep.length === 1 ? '' : 's'} keep their schedule: only the holiday's delivery is cancelled.`) : null,
        scheduled ? null : h('div', { class: 'small muted' }, 'The deliveries are moved by themselves when the schedule reaches this week.')));
  };

  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Public holidays'), h('span', { class: 'spacer' }),
    h('button', { onclick: keepDialog }, `Customers who keep their schedule (${keep.length})`)),
  syncErr ? h('div', { class: 'panel warntext' }, 'Could not check the master app\'s list just now: ', syncErr.message || String(syncErr)) : '',
  h('div', { class: 'help muted' }, 'The list comes from the master app (South African public holidays and the company days added there), so both apps match. ',
    'Standard: the holiday\'s deliveries and every later weekday move on one day, and what runs out of week goes together on the last working day ',
    '(Tuesday holiday: Monday stays, Tue → Wed, Wed → Thu, Thu + Fri on Friday; a Friday holiday goes to Thursday). ',
    'Customers set to keep their schedule only lose the holiday\'s delivery. Choose per holiday below.'),
  ...(weeks.size ? [...weeks.entries()].map(weekPanel) : [h('div', { class: 'panel empty' }, 'No public holidays in the next year.')]));
}

// ------------------------------------------------------------------------------------------------
// Invoicing (Shane, 11 Dec 2026). Each client is invoiced every delivery day (the invoice travels with the delivery for
// signature: made the working day before), weekly (Monday to Friday, made on the Friday), monthly (made on the last day of the month) or by
// hand (accounts.invoice_frequency); the database groups the deliveries not invoiced yet into the invoices they become
// (public.invoices_due / invoice_lines_due). They go to the branch's own Sage company (packing function, action traysSage),
// as QUOTES while this is being built; tax invoices once it works. Creator / Books stays the real invoicing until 1 March 2027.
// ------------------------------------------------------------------------------------------------
const INV_FREQ = [['daily', 'Every delivery day'], ['weekly', 'Weekly (Mon–Fri)'], ['monthly', 'Monthly']];
const invFreqLabel = (f) => (INV_FREQ.find((x) => x[0] === f) || [f, f])[1];
const INV_PER = { daily: 'each delivery day', weekly: 'a week', monthly: 'a month' };
const invMonth = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
// Weekly periods run Saturday to Friday (a rare weekend delivery lands on the next Friday's invoice): shown as Mon – Fri.
const invPeriod = (r) => r.frequency === 'daily' ? shortDay(r.period_from)
  : r.frequency === 'weekly' ? `${shortDay(addDays(r.period_from, 2))} – ${shortDay(r.period_to)}` : invMonth(r.period_from);
const invFreqSelect = (value) => h('select', {}, INV_FREQ.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
const docName = (k) => (k === 'invoice' ? 'Invoice' : 'Quote');
// What is in Sage for an invoice (docs = the Sage documents its deliveries are on), as badges.
const fmtStamp = (t) => new Date(t).toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });
// What happened to a document's e-mail (public.sage_doc_emails.status, updated from Resend every 5 minutes).
const MAIL_ST = {
  sending: ['sending', '', 'Being sent'], sent: ['sent', '', 'Handed to the mail service; waiting to hear it arrived (checked every 5 minutes)'],
  delivered: ['delivered', 'green', 'The client\'s mail server accepted it'], opened: ['opened', 'green', 'The client opened it'],
  delayed: ['delayed', 'warn', 'The client\'s mail server is slow to accept it; the mail service keeps trying'],
  bounced: ['bounced', 'red', 'The address does not exist or the mailbox refused it: check the client\'s invoice e-mail and send again'],
  complained: ['marked as spam', 'red', 'The client marked it as spam'], failed: ['failed', 'red', 'Not sent: see the reason, then send again'] };
const MAIL_BAD = new Set(['bounced', 'complained', 'failed']);
const mailState = (m) => (m.status === 'sending' && Date.now() - new Date(m.asked_at).getTime() > 15 * 60000 ? 'failed' : m.status);
function mailBadge(m) {
  if (!m) return h('span', { class: 'badge', title: 'This document has not been e-mailed: open the invoice → "✉ E-mail…"' }, '✉ not e-mailed');
  const [label, cls, help] = MAIL_ST[mailState(m)] || [m.status, '', ''];
  return h('span', { class: 'badge' + (cls ? ' ' + cls : ''), title: [help, m.to_list, fmtStamp(m.status_at || m.asked_at), m.error || ''].filter(Boolean).join(' · ') }, `✉ ${label}`);
}
// The latest e-mail of each document (client sends before tests), put on the docs as d.mail.
async function attachMail(rows) {
  const docs = rows.flatMap((r) => (r.docs || []).filter((d) => d.status === 'made'));
  const ids = [...new Set(docs.map((d) => d.id))];
  const best = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const part = await q(sb.from('sage_doc_emails').select('sage_doc_id,status,status_at,asked_at,to_list,test,error').in('sage_doc_id', ids.slice(i, i + 200)).order('asked_at'));
    for (const m of part) { const was = best.get(m.sage_doc_id); if (!was || !m.test || was.test) best.set(m.sage_doc_id, m); }
  }
  for (const d of docs) d.mail = best.get(d.id) || null;
}

function docBadges(r) {
  const out = (r.docs || []).flatMap((d) => d.status === 'made'
    ? [h('span', { class: 'badge green', title: [d.made_by, d.made_at ? fmtStamp(d.made_at) : ''].filter(Boolean).join(', ') }, `${docName(d.kind)} ${d.number}`), ...('mail' in d ? [mailBadge(d.mail)] : [])]
    : h('span', { class: 'badge warn', title: 'No clear answer from Sage when it was sent: look in Sage, then send it again or void it (Sage log)' }, 'check Sage'));
  if (r.open_deliveries > 0 && (r.docs || []).length) out.push(h('span', { class: 'badge warn', title: 'Deliveries added after it was sent: they go on another quote' }, `${money(r.open_incl)} still to send`));
  if (r.changed > 0) out.push(h('span', { class: 'badge warn', title: 'Quantity or price changed after it was sent: see the Sage log' }, `${r.changed} changed since sent`));
  return out;
}
// Where an invoice stands: everything in Sage, waiting on a check, or (partly) still to send - overdue / due today / early.
const invState = (r, today) => r.open_deliveries === 0 ? (r.checking ? 'check' : 'sent') : r.ready_on < today ? 'overdue' : r.ready_on === today ? 'today' : 'early';
function invStateCell(r, today) {
  const st = invState(r, today);
  const head = st === 'overdue' ? h('div', { class: 'badtext small' }, `Overdue · invoice day was ${shortDay(r.ready_on)}`)
    : st === 'today' ? h('div', { class: 'small' }, h('b', {}, 'Invoice day today'))
      : st === 'early' ? h('div', { class: 'muted small', title: 'Can be sent early when the customer asks: deliveries added later go on a second quote' }, `Invoice day ${shortDay(r.ready_on)}`) : null;
  return [head, ...docBadges(r)];
}

// One call to the packing function with a one-time ticket (admins).
async function traysSage(kind, payload) {
  const ticket = await q(sb.rpc('sage_ticket', { p_branch: state.branchId, p_kind: kind, p_payload: payload || {} }));
  const res = await fetch(window.DFO_CONFIG.url + '/functions/v1/packing', { method: 'POST', body: JSON.stringify({ action: 'traysSage', ticket }) });
  const r = await res.json().catch(() => ({ ok: false, error: 'The server did not answer properly (HTTP ' + res.status + ').' }));
  if (!r.ok) throw new Error(r.error || 'Sage did not answer');
  return r.data;
}

// Send invoices to Sage (quotes for now) in small batches; Sage allows about 100 calls a minute, so long runs pause.
function sendToSage(rows, again, after) {
  const label = (r) => `${r.company_name}${r.account_name && r.account_name !== r.company_name ? ' · ' + r.account_name : ''}${r.location_id && r.account_id ? ' · ' + r.location_name : ''}`;
  const byKey = new Map(rows.map((r) => [r.invoice_key + '|' + r.period_from, r]));
  const status = h('div', { class: 'muted' }, 'Starting…');
  const bar = h('progress', { max: rows.length, value: 0, style: 'width:100%' });
  const tb = h('tbody');
  let stop = false, made = 0, skipped = 0, failed = 0, mailed = 0, unmailed = 0;
  const dlg = dialog(`Sending ${rows.length}: quote${rows.length === 1 ? '' : 's'} made in Sage and e-mailed`, h('div', {}, status, bar, h('div', { class: 'tablewrap', style: 'max-height:50vh;overflow:auto;margin-top:8px' },
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Client'), h('th', {}, 'Period'), h('th', {}, 'Result'))), tb))),
  [{ label: 'Stop', run: () => { stop = true; status.textContent = 'Stopping after this batch…'; return false; } }, { label: 'Close' }]);
  dlg.classList.add('wide');
  dlg.addEventListener('close', () => { stop = true; after(); });
  (async () => {
    let queue = rows.map((r) => ({ key: r.invoice_key, from: r.period_from }));
    const recent = [];   // [time, calls]
    while (queue.length && !stop) {
      const used = recent.filter(([t]) => Date.now() - t < 60000).reduce((s, [, n]) => s + n, 0);
      if (used > 40) {
        const wait = 60000 - (Date.now() - recent.find(([t]) => Date.now() - t < 60000)[0]);
        for (let s = Math.ceil(wait / 1000); s > 0 && !stop; s--) { status.textContent = `Waiting ${s} s for Sage (it allows about 100 calls a minute)… ${queue.length} to go`; await new Promise((ok) => setTimeout(ok, 1000)); }
        continue;
      }
      status.textContent = `Sending… ${made + skipped + failed} of ${rows.length} done`;
      const batch = queue.slice(0, 20);
      let d;
      try { d = await traysSage('push', { invoices: batch, again: !!again, email: true }); }
      catch (err) { status.replaceChildren(h('span', { class: 'warntext' }, err.message || String(err))); return; }
      recent.push([Date.now(), d.calls || 0]);
      for (const x of d.results) {
        const r = byKey.get(x.key + '|' + x.from) || {};
        if (x.number) { made++; if (x.mailedTo) mailed++; else unmailed++; } else if (x.skipped) skipped++; else failed++;
        tb.append(h('tr', {}, h('td', {}, label(r)), h('td', {}, invPeriod(r)),
          h('td', {}, x.number ? [h('b', {}, `Quote ${x.number}`), ` · ${money(x.total)} · ${x.deliveries} deliver${x.deliveries === 1 ? 'y' : 'ies'}`, x.earlier ? ` (the rest after ${x.earlier})` : '',
            x.customerCreated ? h('span', { class: 'badge' }, 'new Sage customer') : null,
            x.itemsMade ? h('span', { class: 'badge' }, `${x.itemsMade} new Sage item${x.itemsMade === 1 ? '' : 's'}`) : null,
            x.check ? h('div', { class: 'warntext small' }, x.check) : null,
            x.mailedTo ? h('div', { class: 'small' }, `✉ e-mailed to ${x.mailedTo.join(', ')}${x.redirected ? ` (safety: instead of ${x.redirected.join(', ')})` : ''}`)
              : h('div', { class: 'warntext small' }, `✉ ${x.mailError || 'not e-mailed'} - use "✉ E-mail…" on the invoice once fixed`)]
            : x.skipped ? h('span', { class: 'muted' }, `not sent again: ${x.skipped}`) : h('span', { class: 'warntext' }, x.error))));
      }
      bar.value = made + skipped + failed;
      const done = new Set(d.results.map((x) => x.key + '|' + x.from));
      queue = [...(d.remaining || []), ...queue.slice(batch.length)].filter((x) => !done.has(x.key + '|' + x.from));
      if (d.stopped) { status.replaceChildren(h('span', { class: 'warntext' }, d.stopped)); return; }
    }
    status.replaceChildren(h('b', {}, `${made} quote${made === 1 ? '' : 's'} made in Sage, ${mailed} e-mailed`), unmailed ? h('span', { class: 'warntext' }, ` · ${unmailed} not e-mailed (see why below)`) : '', skipped ? ` · ${skipped} already there` : '',
      failed ? h('span', { class: 'warntext' }, ` · ${failed} not sent (see why below)`) : '', stop && queue.length ? ` · stopped, ${queue.length} not sent` : '');
  })();
}

// Setup: products / clients not linked to Sage yet - linked to the one with the same name in Sage, else created there
// (products: next free DF code, Sage's default accounts; active ones only). A dry run shows it all before anything is written.
function sageCreate(what, after) {
  const noun = what === 'items' ? ['product', 'products'] : ['client', 'clients'];
  const body = h('div', {}, loading('Asking Sage what is already there…'));
  let go = false;
  const dlg = dialog(what === 'items' ? 'Products → Sage items' : 'Clients → Sage customers', body, [{ label: 'Close' }]);
  dlg.classList.add('wide');
  dlg.addEventListener('close', () => { go = false; after(); });
  const row = (x) => h('tr', {}, h('td', {}, x.name), what === 'items' ? h('td', {}, x.vat || '') : null,
    h('td', {}, x.action === 'problem' ? h('span', { class: 'warntext' }, x.error)
      : x.action === 'link' ? `link to ${what === 'items' ? x.code : 'the Sage customer with this name'}`
        : x.action === 'create' ? (what === 'items' ? h('span', {}, 'create as ', h('b', {}, x.code)) : 'create in Sage')
          : x.action === 'linked' ? h('span', {}, '✓ linked ', what === 'items' ? x.code : '') : h('span', {}, h('b', {}, '✓ created'), what === 'items' ? ' ' + x.code : '',
            x.warn ? h('div', { class: 'warntext small' }, x.warn) : null)));
  const table = (rows) => h('div', { class: 'tablewrap', style: 'max-height:50vh;overflow:auto;margin-top:8px' },
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, noun[0][0].toUpperCase() + noun[0].slice(1)), what === 'items' ? h('th', {}, 'VAT') : null, h('th', {}, 'In Sage'))), h('tbody', {}, rows)));
  (async () => {
    let d;
    try { d = await traysSage('create', { what, dry: true }); }
    catch (err) { body.replaceChildren(h('div', { class: 'warntext' }, err.message || String(err))); return; }
    const by = (a) => d.results.filter((x) => x.action === a);
    const link = by('link'), make = by('create'), bad = by('problem');
    if (!d.results.length) { body.replaceChildren(h('p', {}, `Every active ${noun[0]} is already linked to Sage.`)); return; }
    const goBtn = h('button', { class: 'primary', disabled: !link.length && !make.length }, `Link ${link.length} and create ${make.length} in Sage`);
    const status = h('div', { class: 'muted' });
    body.replaceChildren(
      h('p', {}, `${d.results.length} active ${d.results.length === 1 ? noun[0] : noun[1]} not linked to ${d.company || 'Sage'} yet: `,
        h('b', {}, `${link.length} already in Sage with the same name`), ' (only linked), ', h('b', {}, `${make.length} to create`),
        what === 'items' ? ' (next free DF code, the product\'s price and VAT, Sage\'s default accounts)' : ' (name, e-mail, phone, VAT number, address)',
        bad.length ? h('span', { class: 'warntext' }, ` · ${bad.length} need a look first (left alone)`) : '', '.'),
      h('div', { class: 'btns' }, goBtn, status), table(d.results.map(row)));
    goBtn.addEventListener('click', async () => {
      goBtn.disabled = true; go = true;
      const tb = h('tbody'), recent = [], seen = new Set();
      let made = 0, linked = 0, problems = 0;
      body.replaceChildren(status, h('div', { class: 'tablewrap', style: 'max-height:50vh;overflow:auto;margin-top:8px' },
        h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, noun[0][0].toUpperCase() + noun[0].slice(1)), what === 'items' ? h('th', {}, 'VAT') : null, h('th', {}, 'In Sage'))), tb)));
      for (let round = 0; go && round < 100; round++) {
        const used = recent.filter(([t]) => Date.now() - t < 60000).reduce((s, [, n]) => s + n, 0);
        if (used > 40) {
          const wait = 60000 - (Date.now() - recent.find(([t]) => Date.now() - t < 60000)[0]);
          for (let s = Math.ceil(wait / 1000); s > 0 && go; s--) { status.textContent = `Waiting ${s} s for Sage (it allows about 100 calls a minute)… ${made + linked} done`; await new Promise((ok) => setTimeout(ok, 1000)); }
          continue;
        }
        status.replaceChildren(loading(`Working… ${made} created, ${linked} linked so far`));
        let r;
        try { r = await traysSage('create', { what }); }
        catch (err) { status.replaceChildren(h('span', { class: 'warntext' }, err.message || String(err))); return; }
        recent.push([Date.now(), r.calls || 0]);
        for (const x of r.results) {
          if (x.action === 'created') { made++; tb.append(row(x)); } else if (x.action === 'linked') { linked++; tb.append(row(x)); }
          else if (!seen.has(x.id)) { seen.add(x.id); problems++; tb.append(row(x)); }
        }
        if (r.stopped) { status.replaceChildren(h('span', { class: 'warntext' }, r.stopped)); return; }
        if (!r.left) break;
      }
      status.replaceChildren(h('b', {}, `${made} created in Sage, ${linked} linked`), problems ? h('span', { class: 'warntext' }, ` · ${problems} left alone (see why below)`) : '',
        go ? '' : ' · stopped');
      go = false;
    });
  })();
}

// ------------------------------------------------------------------------------------------------
// Sage follows the app (Shane, 15 Dec 2026: "build it so the app is the master"). Every change Sage holds - a product's name,
// price, VAT, on/off; a client's name, e-mail, phone, contact, on/off; a company's name, VAT number, address - is put on the
// sync list by the database, whoever saves it. The server sends the list to Sage every 5 minutes; an admin's save sends it at
// once. Invoicing → Sage sync shows what is waiting, what Sage refused and what was sent.
// ------------------------------------------------------------------------------------------------
const SAGE_KIND = { item: 'Product', customer: 'Client' };
// After a save: what of it is waiting for Sage (items: product ids, company: its clients), sent now when the user is an admin.
async function sageFollow(what, saidOk) {
  const say = (msg, bad) => { if (saidOk !== null || bad) toast(msg, bad); };
  let ids = what.items || null;
  try {
    if (what.company) ids = (await q(sb.from('accounts').select('id').eq('company_id', what.company))).map((a) => a.id);
    const kind = what.items ? 'item' : 'customer';
    const waiting = ids && ids.length ? await q(sb.from('sage_sync').select('ref_id').eq('kind', kind).in('ref_id', ids)) : [];
    if (!waiting.length) { say(saidOk || 'Saved'); return; }
    if (!isAdmin()) { say(`${saidOk || 'Saved'} · Sage is updated within a few minutes`); return; }
    say(`${saidOk || 'Saved'} · updating Sage…`);
    const d = await traysSage('create', { what: 'sync', ...(what.items ? { items: what.items } : { company: what.company }) });
    const res = d.results || [];
    const bad = res.filter((x) => x.action === 'problem');
    if (bad.length) { say(`${saidOk || 'Saved'}, but Sage refused: ${bad[0].name ? bad[0].name + ': ' : ''}${bad[0].error} (the red bar on Invoicing shows it)`, true); return; }
    const err = res.find((x) => x.action === 'error');
    if (err || d.stopped) { say(`${saidOk || 'Saved'} · Sage did not answer now; it is tried again by itself (${err ? err.error : d.stopped})`); return; }
    const done = res.filter((x) => x.action !== 'same');
    const one = (x) => x.action === 'created' ? `made in Sage as ${x.code || 'a new customer'}` : x.action === 'linked' ? `linked to Sage ${x.code || ''}`.trim()
      : `${(x.fields || []).join(', ') || 'details'} updated in Sage`;
    say(!done.length ? `${saidOk || 'Saved'} · Sage already matches` : done.length === 1 ? `${saidOk || 'Saved'} · ${one(done[0])}` : `${saidOk || 'Saved'} · ${done.length} updated in Sage`);
    const warn = res.find((x) => x.warn);
    if (warn) setTimeout(() => toast(warn.warn, true), 2500);
  } catch (err) {
    // Saved either way; the change stays on the list and the server sends it.
    say(`${saidOk || 'Saved'} · Sage not reached now (${err.message || err}); it is tried again by itself`);
  }
}

// Refused by Sage, or waiting longer than an hour (the 5-minute send is not running): shown on the Dashboard and Invoicing.
async function sageSyncStuck(branch) {
  try {
    const hourAgo = new Date(Date.now() - 3600e3).toISOString();
    return await q(sb.from('sage_sync').select('kind,ref_id,problem').eq('branch_id', branch).or(`problem.eq.true,queued_at.lt.${hourAgo}`).limit(500));
  } catch { return []; }
}
function sageSyncBar(stuck, onClick) {
  if (!stuck || !stuck.length) return '';
  const bad = stuck.filter((x) => x.problem).length, late = stuck.length - bad;
  return h('div', { class: 'alertbar click', onclick: onClick },
    h('b', {}, bad ? `⚠ Sage refused ${bad} change${bad === 1 ? '' : 's'} made in the app` : `⚠ ${late} change${late === 1 ? ' has' : 's have'} been waiting for Sage for over an hour`),
    h('span', {}, bad && late ? `and ${late} waiting for over an hour` : 'Sage does not match the app until this is sorted out'),
    h('span', { class: 'spacer' }), h('button', {}, 'Show them'));
}

// Sends everything waiting, in paced rounds (Sage allows about 100 calls a minute). show(x) gets each result.
async function sageSyncRun(what, status, show, isGoing) {
  const recent = [];
  let n = 0;
  for (let round = 0; isGoing() && round < 200; round++) {
    const used = recent.filter(([t]) => Date.now() - t < 60000).reduce((s, [, c]) => s + c, 0);
    if (used > 40) {
      const wait = 60000 - (Date.now() - recent.find(([t]) => Date.now() - t < 60000)[0]);
      for (let s = Math.ceil(wait / 1000); s > 0 && isGoing(); s--) { status.textContent = `Waiting ${s} s for Sage (it allows about 100 calls a minute)… ${n} done`; await new Promise((ok) => setTimeout(ok, 1000)); }
      continue;
    }
    status.replaceChildren(loading(`Sending to Sage… ${n} done`));
    const r = await traysSage('create', what);
    recent.push([Date.now(), r.calls || 0]);
    for (const x of r.results || []) { n++; show(x); }
    if (r.stopped) throw new Error(r.stopped);
    if (!r.left || !(r.results || []).length) break;
  }
  return n;
}

const syncWhat = (x) => x.action === 'created' ? 'made in Sage' : x.action === 'linked' ? 'linked' + ((x.fields || []).length ? ' · ' + x.fields.join(', ') : '')
  : x.action === 'updated' ? (x.fields || []).join(', ') || 'updated' : x.action === 'same' ? 'already the same' : x.action;

// "Make Sage match the app": every product and client compared with Sage; the differences listed, then sent.
function sageMatch(after) {
  const body = h('div', {}, loading('Comparing every product and client with Sage…'));
  let go = false;
  const dlg = dialog('Make Sage match the app', body, [{ label: 'Close' }]);
  dlg.classList.add('wide');
  dlg.addEventListener('close', () => { go = false; after(); });
  const row = (x) => h('tr', {}, h('td', {}, SAGE_KIND[x.kind] || ''), h('td', {}, x.name), h('td', { class: 'small' }, x.code || ''),
    h('td', {}, x.action === 'problem' ? h('span', { class: 'warntext' }, x.error) : x.action === 'create' ? 'create in Sage' : x.action === 'update' ? 'change ' + (x.fields || []).join(', ')
      : x.action === 'error' ? h('span', { class: 'warntext' }, x.error) : h('span', {}, h('b', {}, '✓ '), syncWhat(x)), x.warn ? h('div', { class: 'warntext small' }, x.warn) : null));
  const table = (tb) => h('div', { class: 'tablewrap', style: 'max-height:50vh;overflow:auto;margin-top:8px' },
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Name in the app'), h('th', {}, 'Sage'), h('th', {}, ''))), tb));
  (async () => {
    let d;
    try { d = await traysSage('create', { what: 'match', dry: true }); }
    catch (err) { body.replaceChildren(h('div', { class: 'warntext' }, err.message || String(err))); return; }
    const todo = d.results.filter((x) => x.action !== 'problem'), bad = d.results.filter((x) => x.action === 'problem');
    if (!d.results.length) { body.replaceChildren(h('p', {}, `${d.company || 'Sage'} already matches the app: every product and client is the same.`)); return; }
    const status = h('div', { class: 'muted' });
    const goBtn = h('button', { class: 'primary', disabled: !todo.length }, `Send ${todo.length} change${todo.length === 1 ? '' : 's'} to Sage`);
    body.replaceChildren(h('p', {}, `${todo.length} product${todo.length === 1 ? '' : 's'} / client${todo.length === 1 ? '' : 's'} in ${d.company || 'Sage'} differ from the app. `,
      'The app is the master: Sage gets the app\'s values (an empty field in the app leaves Sage\'s as it is).',
      bad.length ? h('span', { class: 'warntext' }, ` ${bad.length} need a look in the app first.`) : ''),
    h('div', { class: 'btns' }, goBtn, status), table(h('tbody', {}, [...bad, ...todo].map(row))));
    goBtn.addEventListener('click', async () => {
      goBtn.disabled = true; go = true;
      const tb = h('tbody');
      let done = 0, problems = 0;
      body.replaceChildren(status, table(tb));
      try {
        status.replaceChildren(loading('Putting them on the sync list…'));
        await traysSage('create', { what: 'match' });
        await sageSyncRun({ what: 'sync' }, status, (x) => { if (x.action === 'problem' || x.action === 'error') problems++; else done++; if (x.action !== 'same') tb.append(row(x)); }, () => go);
      } catch (err) { status.replaceChildren(h('span', { class: 'warntext' }, (err.message || String(err)) + ' - the rest stays on the list and is sent by itself.')); go = false; return; }
      status.replaceChildren(h('b', {}, `${done} sent to Sage`), problems ? h('span', { class: 'warntext' }, ` · ${problems} refused (see why below)`) : '', go ? '' : ' · stopped (the rest is sent by itself)');
      go = false;
    });
  })();
}

// Invoicing → Sage sync: waiting / refused / sent.
async function sageSyncView(main, head) {
  const b = state.branchId;
  const [list, log] = await Promise.all([
    qAll(() => sb.from('sage_sync_list').select('*').eq('branch_id', b).order('problem', { ascending: false }).order('queued_at')),
    q(sb.from('sage_sync_log').select('*').eq('branch_id', b).order('at', { ascending: false }).limit(300)),
  ]);
  const reload = () => renderTab();
  const show = state.syncShow || '';
  const refused = list.filter((x) => x.problem), waiting = list.filter((x) => !x.problem);
  const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString();
  const week = log.filter((x) => x.at >= weekAgo && x.action !== 'problem' && x.action !== 'error');
  const set = (v) => { state.syncShow = state.syncShow === v ? '' : v; reload(); };
  const t = (v, label, value, cls) => { const el = tile(label, value, () => set(v), cls); if (show === v) el.classList.add('on'); return el; };
  const retry = async (x, btn) => {
    btn.disabled = true;
    try { await q(sb.from('sage_sync').update({ problem: false, next_try: new Date().toISOString() }).eq('kind', x.kind).eq('ref_id', x.ref_id));
      if (isAdmin()) await sageFollow(x.kind === 'item' ? { items: [x.ref_id] } : { company: (await q(sb.from('accounts').select('company_id').eq('id', x.ref_id).single())).company_id }, 'Sent again');
      reload(); } catch (err) { fail(err); btn.disabled = false; }
  };
  const status = h('span', { class: 'muted small' });
  const sendNow = h('button', { class: 'primary', disabled: !waiting.length, onclick: async () => {
    sendNow.disabled = true;
    try { const n = await sageSyncRun({ what: 'sync' }, status, () => {}, () => true); toast(`${n} sent to Sage`); } catch (err) { fail(err); }
    reload();
  } }, 'Send the waiting ones now');
  const qRows = (show === 'refused' ? refused : show === 'waiting' ? waiting : list);
  const parts = [];
  if (show !== 'sent') {
    parts.push(h('div', { class: 'panel' }, h('div', { class: 'head' }, show === 'refused' ? 'Refused by Sage' : show === 'waiting' ? 'Waiting to go to Sage' : 'Not in Sage yet', h('span', { class: 'spacer' }),
      h('span', { class: 'muted' }, `${qRows.length}`)),
      qRows.length ? h('div', { class: 'tablewrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Name'), h('th', { class: 'hide-sm' }, 'Sage'), h('th', {}, 'Changed'), h('th', {}, 'Status'), isAdmin() ? h('th', {}, '') : null)),
        h('tbody', {}, qRows.map((x) => h('tr', { class: x.problem ? 'overdue' : '' },
          h('td', {}, SAGE_KIND[x.kind]), h('td', {}, x.name || (x.gone ? `(deleted ${SAGE_KIND[x.kind].toLowerCase()})` : '')), h('td', { class: 'hide-sm small' }, x.sage_ref || ''),
          h('td', { class: 'small' }, x.why || '', h('div', { class: 'muted' }, fmtStamp(x.queued_at))),
          h('td', { class: 'small' }, x.problem ? h('span', { class: 'warntext' }, x.last_error || 'refused')
            : x.tries ? h('span', {}, `Sage did not answer (${x.tries}×), trying again ${fmtStamp(x.next_try)}`, h('div', { class: 'muted' }, x.last_error || '')) : 'waiting (sent within 5 minutes)'),
          isAdmin() ? h('td', {}, x.problem ? h('button', { onclick: (e) => retry(x, e.target) }, 'Try again') : '') : null))))) : h('div', { class: 'empty' }, 'Nothing waiting: Sage matches every change made in the app.')));
  }
  if (!show || show === 'sent') {
    const rows = show === 'sent' ? week : log.slice(0, 100);
    parts.push(h('div', { class: 'panel' }, h('div', { class: 'head' }, show === 'sent' ? 'Sent to Sage in the last 7 days' : 'Last sent to Sage', h('span', { class: 'spacer' }), h('span', { class: 'muted' }, `${rows.length}`)),
      rows.length ? h('div', { class: 'tablewrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'When'), h('th', {}, ''), h('th', {}, 'Name'), h('th', { class: 'hide-sm' }, 'Sage'), h('th', {}, 'What'), h('th', { class: 'hide-sm' }, 'By'))),
        h('tbody', {}, rows.map((x) => h('tr', {}, h('td', { class: 'small' }, fmtStamp(x.at)), h('td', {}, SAGE_KIND[x.kind] || ''), h('td', {}, x.name || ''),
          h('td', { class: 'hide-sm small' }, x.sage_ref || ''),
          h('td', { class: 'small' }, x.action === 'problem' || x.action === 'error' ? h('span', { class: 'warntext' }, x.error || x.action) : [syncWhat({ action: x.action, fields: x.fields ? x.fields.split(', ') : [] }),
            x.error ? h('div', { class: 'warntext' }, x.error) : null]),
          h('td', { class: 'hide-sm small' }, x.by_name || 'automatic')))))) : h('div', { class: 'empty' }, 'Nothing sent yet.')));
  }
  main.replaceChildren(...head,
    h('div', { class: 'help muted' }, 'The app is the master copy of products and clients: change them here, never in Sage. Every change Sage holds ',
      '(product name, price, VAT, on/off; client name, e-mail, phone, contact, on/off; company name, VAT number, address) goes to Sage by itself within 5 minutes, ',
      'at once when an admin saves it. Anything typed on a customer or item in Sage is overwritten the next time it changes in the app. ',
      'Refused = Sage said no (the reason is shown): fix it in the app, or "Try again". Payments, credit notes and credit limits are still done in Sage.'),
    sageSyncBar(refused.length ? refused : [], () => set('refused')),
    h('div', { class: 'tiles' }, t('waiting', 'Waiting', waiting.length), t('refused', 'Refused by Sage', refused.length, refused.length ? 'warn' : null), t('sent', 'Sent in the last 7 days', week.length)),
    isAdmin() ? h('div', { class: 'toolbar' }, sendNow, status, h('span', { class: 'spacer' }), h('button', { onclick: () => sageMatch(reload) }, 'Make Sage match the app…')) : '',
    ...parts);
}

// Sage set-up for the branch: which Sage company, each product's Sage item, each client's Sage customer.
// Veg / Pyroca / Blendid: Packing imports their Sage invoices as orders, so tray documents must never go there (the server refuses too).
const SAGE_OTHER = new Set(['804613', '562531', '561989']);
async function sageSetup(after) {
  const body = h('div', {}, loading('Asking Sage…'));
  const dlg = dialog('Sage setup · ' + ((state.branches.find((b) => b.id === state.branchId) || {}).name || ''), body, [{ label: 'Close' }]);
  dlg.classList.add('wide');
  dlg.addEventListener('close', () => after());
  try {
    const [d, prods, names] = await Promise.all([traysSage('setup'),
      qAll(() => sb.from('products').select('id,name,vat_type,accounting_ref,active').eq('branch_id', state.branchId).order('name')),
      qAll(() => sb.from('account_sage_names').select('*').eq('branch_id', state.branchId).eq('active', true).order('sage_name'))]);
    const coSel = h('select', {}, h('option', { value: '' }, '— choose —'), d.companies.map((c) => h('option', { value: c.id, selected: d.company && d.company.id === c.id, disabled: SAGE_OTHER.has(c.id) }, c.name + (SAGE_OTHER.has(c.id) ? ' (not for trays: Packing imports its invoices)' : ''))));
    const coMsg = h('span', { class: 'muted small' });
    coSel.addEventListener('change', async () => {
      const c = d.companies.find((x) => x.id === coSel.value); if (!c) return;
      if (SAGE_OTHER.has(c.id)) { coSel.value = d.company ? d.company.id : ''; return; }
      coMsg.textContent = 'Saving…'; coSel.disabled = true;
      try { await q(sb.from('sage_settings').upsert({ branch_id: state.branchId, company_id: c.id, company_name: c.name })); dlg.close(); sageSetup(after); }
      catch (err) { fail(err); coMsg.textContent = ''; coSel.disabled = false; }
    });
    const parts = [h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Sage company for this branch'), field('Tray invoices go to', coSel), coMsg,
      d.company ? h('div', { class: 'small muted' }, `Making: ${d.company.docKind === 'invoice' ? 'tax invoices' : 'quotes (while this is being built; tax invoices later)'}.`) : null)];
    // The Sage log (which delivery is on which Sage document) lives here, not in Invoicing's menu (Shane, 16 Dec 2026: keep it simple).
    parts.push(h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Sage log'),
      h('div', { class: 'small muted' }, 'Every quote / invoice made in Sage from the app, with the deliveries on it, and any delivery changed or deleted after it was sent.'),
      h('div', { class: 'btns' }, h('button', { onclick: () => { state.invMode = 'log'; dlg.close(); } }, 'Open the Sage log'))));
    if (d.company) {
      // Bank details: Sage's API leaves a document's Notes box empty (Sage's own default note is not used), so the app writes them.
      const ss = await q(sb.from('sage_settings').select('bank_details').eq('branch_id', state.branchId).maybeSingle());
      const bank = h('textarea', { rows: 5, maxlength: 400, style: 'width:100%;font:inherit', placeholder: 'e.g.\nBank: FNB\nAccount name: Daily Fruit Jhb Pty Ltd\nAccount number: ...\nBranch code: ...\nReference: the quote / invoice number' }, (ss && ss.bank_details) || '');
      const bankMsg = h('span', { class: 'muted small' });
      bank.addEventListener('change', () => {
        const was = bank.value, now = was.split(/\r?\n/).map(sageClean).filter(Boolean).join('\n');
        if (now !== was.trim()) { bank.value = now; bankMsg.textContent = 'Changed so Sage takes it. ' + SAGE_CHARS; }
      });
      parts.push(h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Bank details on every quote and invoice'),
        h('div', { class: 'small muted' }, 'Printed in the Notes box of every document this branch sends to Sage, under the period (Sage does not add its own default note to documents the app makes).'),
        bank, h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: async (e) => {
          // Blank lines are kept (one at most) so the Notes box can be spaced out; none at the start or end.
          const v = bank.value.split(/\r?\n/).map((l) => sageClean(l).trim()).filter((l, i, all) => l || (i > 0 && all[i - 1] !== '')).join('\n').trim();
          e.target.disabled = true; bankMsg.textContent = 'Saving…';
          try { await q(sb.from('sage_settings').update({ bank_details: v || null }).eq('branch_id', state.branchId)); bank.value = v; bankMsg.textContent = v ? 'Saved: the next quote carries them.' : 'Saved (no bank details).'; }
          catch (err) { fail(err); bankMsg.textContent = ''; } finally { e.target.disabled = false; }
        } }, 'Save bank details'), bankMsg)));
      // E-mailing quotes / invoices: sender + the switch for customers (Shane: tests only until he switches it on).
      const es = await q(sb.from('sage_settings').select('email_from,email_from_name,email_live,email_subject,email_body,email_redirect').eq('branch_id', state.branchId).maybeSingle());
      const fromName = h('input', { value: (es && es.email_from_name) || 'Accounts - Daily Fruit', maxlength: 80 });
      const fromAddr = h('input', { type: 'email', value: (es && es.email_from) || 'accounts@dailyfruit.co.za' });
      const liveBox = h('input', { type: 'checkbox', checked: !!(es && es.email_live) });
      const mailMsg = h('span', { class: 'muted small' });
      // The e-mail's subject + text (NULL = the standard, same as the server's MAIL_SUBJECT / MAIL_BODY in trays.ts).
      const subj = h('input', { value: (es && es.email_subject) || MAIL_SUBJECT, maxlength: 200, style: 'width:100%' });
      const body = h('textarea', { rows: 11, maxlength: 3000, style: 'width:100%;font:inherit' }, (es && es.email_body) || MAIL_BODY);
      parts.push(h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'E-mailing quotes and invoices'),
        h('div', { class: 'small muted' }, 'Each Sage document in Invoicing has "✉ E-mail…": Sage\'s own PDF goes out from this sender (an address @dailyfruit.co.za); replies come back to it.'),
        h('div', { class: 'grid2' }, field('Sender name', fromName), field('Sender address', fromAddr)),
        h('label', { class: 'small' }, liveBox, ' Send to customers (off: tests only)'),
        es && es.email_redirect ? h('div', { class: 'warntext small' }, `Safety: every e-mail goes ONLY to ${es.email_redirect} (not to customers), with the real recipients on its first line.`) : null,
        field('Subject', subj), field('Text of the e-mail', body),
        h('div', { class: 'small muted' }, 'Words in curly brackets are filled in for each e-mail: ', MAIL_WORDS.map((w, i) => [i ? ', ' : '', h('b', {}, `{${w[0]}}`), ' ' + w[1]]),
          '. ', h('a', { href: '#', onclick: (e) => { e.preventDefault(); subj.value = MAIL_SUBJECT; body.value = MAIL_BODY; mailMsg.textContent = 'Standard text put back - press Save to keep it.'; } }, 'Put the standard text back')),
        h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: async (e) => {
          const addr = fromAddr.value.trim().toLowerCase();
          if (!/^[^@\s<>]+@dailyfruit\.co\.za$/.test(addr)) { mailMsg.textContent = 'The sender must be an address @dailyfruit.co.za.'; return; }
          const sv = subj.value.replace(/\s+/g, ' ').trim(), bv = body.value.replace(/\r\n?/g, '\n').trim();
          if (!sv || !bv) { mailMsg.textContent = 'The subject and the text cannot be empty (use "Put the standard text back").'; return; }
          const unknown = [...new Set([...(sv + bv).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((w) => !MAIL_WORDS.some((x) => x[0] === w)))];
          if (unknown.length) { mailMsg.textContent = `Not a fill-in word: ${unknown.map((w) => `{${w}}`).join(', ')} (check the spelling; capitals matter).`; return; }
          if (liveBox.checked && !(es && es.email_live) && !confirm('Switch on e-mailing to customers? From now on "Send to the client" e-mails the real customer.')) return;
          e.target.disabled = true; mailMsg.textContent = 'Saving…';
          try { await q(sb.from('sage_settings').update({ email_from_name: fromName.value.trim() || 'Accounts - Daily Fruit', email_from: addr, email_live: liveBox.checked,
            email_subject: sv === MAIL_SUBJECT ? null : sv, email_body: bv === MAIL_BODY ? null : bv }).eq('branch_id', state.branchId));
            if (es) es.email_live = liveBox.checked; mailMsg.textContent = liveBox.checked ? 'Saved: customers can be e-mailed.' : 'Saved: tests only.'; }
          catch (err) { fail(err); mailMsg.textContent = ''; } finally { e.target.disabled = false; }
        } }, 'Save e-mail settings'), mailMsg)));
      // Products -> Sage items.
      const items = new Map(d.items.map((i) => [i.code.trim().toLowerCase(), i]));
      const byDesc = new Map(d.items.map((i) => [i.description.trim().toLowerCase(), i]));
      const vatOf = (i) => (Number(i.excl) > 0 && Number(i.incl) > 0 ? (Math.abs(i.incl / i.excl - 1) > 0.01 ? 'vat_inclusive' : 'zero_rated') : null);
      const list = h('datalist', { id: 'sageitems' }, d.items.filter((i) => i.active).map((i) => h('option', { value: i.code }, i.description)));
      const live = prods.filter((p) => p.active || p.accounting_ref);
      const inputs = new Map();
      const stateOf = (p, code) => {
        const it = code ? items.get(code.trim().toLowerCase()) : null;
        if (!code) return h('span', { class: 'warntext small' }, 'no code');
        if (!it) return h('span', { class: 'warntext small' }, 'not in Sage');
        const v = vatOf(it);
        if (v && v !== p.vat_type) return h('span', { class: 'warntext small' }, 'VAT differs');
        return h('span', { class: 'small' }, '✓ ' + it.description);
      };
      const prodRows = live.map((p) => {
        const inp = h('input', { value: p.accounting_ref || '', list: 'sageitems', style: 'width:130px' }), st = h('span', {}, stateOf(p, p.accounting_ref));
        inp.addEventListener('input', () => st.replaceChildren(stateOf(p, inp.value)));
        inputs.set(p.id, { p, inp, st });
        return h('tr', {}, h('td', {}, p.name, p.active ? '' : h('span', { class: 'badge' }, 'inactive')), h('td', {}, p.vat_type === 'vat_inclusive' ? '15%' : '0%'), h('td', {}, inp), h('td', {}, st));
      });
      const suggest = [...inputs.values()].filter((x) => !x.inp.value.trim() && byDesc.get(x.p.name.trim().toLowerCase()));
      const prodMsg = h('span', { class: 'muted small' });
      const missing = [...inputs.values()].filter((x) => !x.inp.value.trim()).length;
      const missingActive = live.filter((p) => p.active && !(p.accounting_ref || '').trim()).length;
      parts.push(h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, `Products → Sage items (${live.length - missing} of ${live.length} have a code)`), list,
        h('div', { class: 'small muted' }, 'The app is the master: a new product is made in Sage by itself (linked to the Sage item with the same name, else the next DF code), and a change to a product\'s name, price, VAT or on/off goes to Sage by itself within 5 minutes. Should Sage refuse one, a red bar shows on the Dashboard and Invoicing.'),
        h('div', { class: 'btns' },
          missingActive ? h('button', { class: 'primary', onclick: () => { dlg.close(); sageCreate('items', after); } }, `Create the ${missingActive} missing in Sage…`) : null,
          suggest.length ? h('button', { onclick: (e) => { for (const x of suggest) { x.inp.value = byDesc.get(x.p.name.trim().toLowerCase()).code; x.st.replaceChildren(stateOf(x.p, x.inp.value)); } e.target.disabled = true; } },
            `Fill in ${suggest.length} with the same name in Sage`) : null,
          h('button', { class: 'primary', onclick: async (e) => {
            const changed = [...inputs.values()].filter((x) => (x.inp.value.trim() || null) !== (x.p.accounting_ref || null));
            if (!changed.length) { prodMsg.textContent = 'Nothing changed.'; return; }
            e.target.disabled = true; prodMsg.textContent = 'Saving…';
            try { for (const x of changed) { await q(sb.from('products').update({ accounting_ref: x.inp.value.trim() || null }).eq('id', x.p.id)); x.p.accounting_ref = x.inp.value.trim() || null; }
              prodMsg.textContent = `${changed.length} saved.`; } catch (err) { fail(err); prodMsg.textContent = ''; } finally { e.target.disabled = false; }
          } }, 'Save codes'), prodMsg),
        h('div', { class: 'tablewrap', style: 'max-height:40vh;overflow:auto' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'VAT'), h('th', {}, 'Sage item code'), h('th', {}, ''))), h('tbody', {}, prodRows)))));
      // Clients -> Sage customers.
      const custIds = new Set(d.customers.map((c) => c.id));
      const custByName = new Map(d.customers.map((c) => [c.name.trim().toLowerCase(), c]));
      const linked = names.filter((a) => a.accounting_ref && custIds.has(String(a.accounting_ref)));
      const gone = names.filter((a) => a.accounting_ref && !custIds.has(String(a.accounting_ref)));
      const match = names.filter((a) => !a.accounting_ref && custByName.get(a.sage_name.trim().toLowerCase()));
      const create = names.filter((a) => !a.accounting_ref && !custByName.get(a.sage_name.trim().toLowerCase()));
      const custMsg = h('span', { class: 'muted small' });
      const showList = (title, arr) => dialog(`${title} (${arr.length})`, h('table', {}, h('tbody', {}, arr.map((a) => h('tr', {}, h('td', {}, a.sage_name))))), [{ label: 'Close' }]);
      parts.push(h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Clients → Sage customers'),
        h('div', { class: 'small muted' }, 'Every client is its own customer in Sage (its own statement). Name in Sage: the company\'s name, or "Company - Client" when the company has more than one client.'),
        h('ul', {},
          h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); showList('Linked to a Sage customer', linked); } }, `${linked.length} linked`),
            linked.length ? [' ', h('button', { onclick: () => { dlg.close(); sageMatch(after); } }, 'Make Sage match the app…')] : null),
          match.length ? h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); showList('Same name already in Sage', match); } }, `${match.length} have the same name in Sage`), ' ',
            h('button', { onclick: async (e) => {
              e.target.disabled = true; custMsg.textContent = 'Linking…';
              try { for (const a of match) { const c = custByName.get(a.sage_name.trim().toLowerCase()); await q(sb.from('accounts').update({ accounting_ref: c.id, sage_customer_name: c.name }).eq('id', a.account_id)); }
                custMsg.textContent = `${match.length} linked.`; } catch (err) { fail(err); custMsg.textContent = ''; e.target.disabled = false; }
            } }, 'Link them'), ' ', custMsg) : null,
          h('li', {}, h('a', { href: '#', onclick: (e) => { e.preventDefault(); showList('Not in Sage yet', create); } }, `${create.length} not in Sage yet`), ': created there by themselves within 5 minutes, or now: ',
            create.length ? h('button', { class: 'primary', onclick: () => { dlg.close(); sageCreate('customers', after); } }, `Create the ${create.length} in Sage…`) : null),
          gone.length ? h('li', { class: 'warntext' }, h('a', { href: '#', onclick: (e) => { e.preventDefault(); showList('Linked to a customer no longer in Sage', gone); } }, `${gone.length} linked to a customer that is no longer in Sage`)) : null)));
    }
    body.replaceChildren(...parts);
  } catch (err) { body.replaceChildren(h('div', { class: 'warntext' }, err.message || String(err))); }
}

// One invoice: who, where it goes, every delivery on it (and the Sage document each one is on), totals.
async function invoicePreview(r, after) {
  const today = isoToday();
  const body = h('div', {}, loading());
  const acts = [{ label: 'Close' }];
  if (isAdmin() && r.account_id && (r.open_deliveries > 0 || r.checking > 0)) {
    acts.unshift({ label: r.checking && !r.open_deliveries ? 'Send again (after checking Sage)' : (r.docs || []).length ? `Send the rest (${money(r.open_incl)}): Sage + e-mail` : 'Send: make in Sage + e-mail', class: 'primary',
      run: () => { if (sendPicked([r], after) === false) return false; } });
  }
  const dlg = dialog(`Invoice · ${r.account_name || r.location_name} · ${invPeriod(r)}`, body, acts); dlg.classList.add('wide');
  try {
    const [lines, co] = await Promise.all([
      qAll(() => sb.from('invoice_lines_due').select('delivery_id,delivery_date,location_id,location_name,product_name,vat_type,quantity,unit_price,amount_excl,vat,doc_id,doc_number,doc_status,doc_changed')
        .eq('branch_id', r.branch_id).eq('invoice_key', r.invoice_key).eq('period_from', r.period_from).order('delivery_date').order('location_name').order('product_name').order('delivery_id')),
      q(sb.from('companies').select('name,vat_number,billing_line1,billing_line2,billing_city,billing_postcode').eq('id', r.company_id).single()),
    ]);
    const addr = [co.billing_line1, co.billing_line2, co.billing_city, co.billing_postcode].filter(Boolean).join(', ');
    const many = new Set(lines.map((l) => l.location_id)).size > 1;
    const sum = (k) => lines.reduce((s, l) => s + Number(l[k] || 0), 0);
    const freq = invFreqSelect(r.frequency), saved = h('span', { class: 'muted small' });
    freq.addEventListener('change', async () => {
      saved.textContent = 'Saving…'; freq.disabled = true;
      try { await q(sb.from('accounts').update({ invoice_frequency: freq.value }).eq('id', r.account_id)); dlg.close(); toast(`${r.account_name}: invoiced ${INV_PER[freq.value]}`); await after(); }
      catch (err) { fail(err); saved.textContent = ''; freq.disabled = false; }
    });
    const st = invState(r, today);
    const docLine = (d) => h('div', {}, d.status === 'made' ? h('b', {}, `${docName(d.kind)} ${d.number}`) : h('span', { class: 'warntext' }, 'No clear answer from Sage (check Sage)'),
      ` · ${money(d.total)}`, d.made_by ? ` · ${d.made_by}, ${fmtStamp(d.made_at)}` : '', d.status === 'made' && 'mail' in d ? [' ', mailBadge(d.mail)] : null,
      isAdmin() && d.status === 'made' ? h('button', { class: 'link', style: 'margin-left:10px', onclick: () => emailDoc(d, r) }, '✉ E-mail…') : null,
      isAdmin() ? h('button', { class: 'link', style: 'margin-left:10px', onclick: () => { dlg.close(); voidDoc(d, after); } }, 'Void…') : null);
    const lineState = (l) => l.doc_id ? (l.doc_status === 'made' ? h('span', { class: 'badge green' }, l.doc_number) : h('span', { class: 'badge warn' }, 'check Sage'))
      : h('span', { class: 'badge' + (st === 'overdue' ? ' warn' : '') }, 'not yet');
    body.replaceChildren(
      h('div', { class: 'winfo' },
        h('div', {}, h('span', { class: 'muted' }, 'Company: '), co.name, co.vat_number ? ` · VAT ${co.vat_number}` : ''),
        h('div', {}, h('span', { class: 'muted' }, 'Address: '), addr || h('span', { class: 'warntext' }, 'none yet (Customers → Edit company)')),
        r.account_id ? h('div', {}, h('span', { class: 'muted' }, 'Client: '), r.account_name, r.location_id ? ` · ${r.location_name} (its own invoice)` : '')
          : h('div', { class: 'warntext' }, `${r.location_name} has no client: Customers → the location → Edit location`),
        h('div', {}, h('span', { class: 'muted' }, 'E-mailed to: '), r.invoice_email || h('span', { class: 'warntext' }, 'no e-mail yet')),
        r.reference ? h('div', {}, h('span', { class: 'muted' }, 'Reference: '), r.reference) : null,
        h('div', {}, h('span', { class: 'muted' }, 'Period: '), invPeriod(r), ` · invoice day ${shortDay(r.ready_on)}`, r.frequency === 'daily' ? ' (goes with the delivery for signature)' : '',
          st === 'overdue' ? h('span', { class: 'badtext' }, ' · overdue') : st === 'early' ? h('span', { class: 'muted' }, ' · can be sent early') : ''),
        (r.docs || []).length ? h('div', {}, h('span', { class: 'muted' }, 'In Sage: '), (r.docs || []).map(docLine)) : null,
        r.open_deliveries > 0 && (r.docs || []).length ? h('div', { class: 'warntext' }, `${r.open_deliveries} deliver${r.open_deliveries === 1 ? 'y' : 'ies'} (${money(r.open_incl)}) not on a Sage quote yet: they go on another one.`) : null,
        r.changed > 0 ? h('div', { class: 'warntext' }, `${r.changed} changed after ${r.changed === 1 ? 'it was' : 'they were'} sent (see the Sage log): correct the quote in Sage.`) : null,
        r.account_id ? h('div', {}, h('span', { class: 'muted' }, 'Invoiced: '), freq, ' ', saved) : null),
      h('div', { class: 'tablewrap' }, h('table', { class: 'invlines' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Delivered'), many ? h('th', {}, 'Location') : null, h('th', {}, 'Product'),
          h('th', { class: 'num' }, 'Qty'), h('th', { class: 'num' }, 'Price'), h('th', { class: 'num' }, 'Excl. VAT'), h('th', { class: 'num' }, 'VAT'), h('th', {}, 'In Sage'))),
        h('tbody', {}, lines.map((l) => h('tr', {}, h('td', {}, shortDay(l.delivery_date)), many ? h('td', {}, l.location_name) : null,
          h('td', {}, l.product_name), h('td', { class: 'num' }, l.quantity), h('td', { class: 'num' }, money(l.unit_price)),
          h('td', { class: 'num' }, money(l.amount_excl)), h('td', { class: 'num' }, Number(l.vat) ? money(l.vat) : '–'),
          h('td', {}, lineState(l), l.doc_changed ? h('span', { class: 'badge warn' }, 'changed since') : null)))),
        h('tfoot', {},
          h('tr', {}, h('th', { colspan: many ? 5 : 4 }, `${lines.length} line${lines.length === 1 ? '' : 's'}`), h('th', { class: 'num' }, money(sum('amount_excl'))), h('th', { class: 'num' }, money(sum('vat'))), h('th', {})),
          h('tr', {}, h('th', { colspan: many ? 6 : 5 }, 'Total incl. VAT'), h('th', { class: 'num' }, money(sum('amount_excl') + sum('vat'))), h('th', {}))))),
      h('div', { class: 'small muted', style: 'margin-top:8px' }, 'Prices are excluding VAT; VAT 15% on VAT-inclusive products, zero-rated products none. Skipped deliveries are not on it.'));
  } catch (err) { body.replaceChildren(h('div', { class: 'warntext' }, err.message || String(err))); }
}

// Send the chosen invoices: only their deliveries that are on no Sage document yet go on the new quotes. Asks first when some
// are early (before their invoice day) or got no clear answer from Sage last time. Returns false when nothing was sent.
function sendPicked(rows, after) {
  const today = isoToday();
  if (!confirm(`Make ${rows.length === 1 ? 'this quote' : rows.length + ' quotes'} in Sage and e-mail ${rows.length === 1 ? 'it to the client' : 'each to its client'}?`)) return false;
  const early = rows.filter((r) => r.open_deliveries > 0 && r.ready_on > today);
  if (early.length && !confirm(`${early.length === rows.length ? (rows.length === 1 ? 'This is' : 'These are') : early.length + ' of these are'} before the invoice day (sent early, e.g. the customer asked). `
    + 'Deliveries added to the period afterwards are not on it: they show as "still to send" and go on another quote. Send now?')) return false;
  const fresh = rows.filter((r) => !r.checking), redo = rows.filter((r) => r.checking);
  if (redo.length && !confirm(`${redo.length} got no clear answer from Sage last time. Did you check in Sage that ${redo.length === 1 ? 'it was' : 'they were'} NOT made? `
    + `OK = send ${redo.length === 1 ? 'it' : 'them'} again. Cancel = leave ${redo.length === 1 ? 'it' : 'them'} out.`)) {
    if (!fresh.length) return false; sendToSage(fresh, false, after); return true;
  }
  if (!redo.length) sendToSage(fresh, false, after);
  else if (!fresh.length) sendToSage(redo, true, after);
  else sendToSage(fresh, false, () => sendToSage(redo, true, after));
  return true;
}

// Void a Sage document in the app (admins): it was deleted in Sage, or never made. The log keeps it; its deliveries are
// "still to send" again.
// The standard e-mail text: keep in step with MAIL_SUBJECT / MAIL_BODY in the server (dailyfruit-ops trays.ts).
const MAIL_SUBJECT = '{Document} {number} from {company}';
const MAIL_BODY = 'Dear {name},\n\nPlease find attached {document} {number} for {period}, total {total}.\n\n' +
  'Please contact us should you have any queries.\n\nRegards\n{sender}\n{company}\n{email}';
const MAIL_WORDS = [['name', "the client's contact"], ['document', 'quote / tax invoice'], ['Document', 'Quote / Tax invoice'], ['number', 'e.g. QUO0000091'],
  ['period', 'e.g. December 2026'], ['total', 'e.g. R2,007.00'], ['company', 'the Sage company'], ['sender', 'the sender name'], ['email', 'the sender address']];
// E-mail one Sage document (Shane, 16 Dec 2026): Sage's own PDF, unchanged, from the branch's sender (Accounts - Daily Fruit
// <accounts@dailyfruit.co.za>). Tests go to any address; the client only once "Send to customers" is on in Sage setup.
async function emailDoc(d, r) {
  const body = h('div', {}, loading('Loading…'));
  const dlg = dialog(`E-mail ${docName(d.kind)} ${d.number}`, body, [{ label: 'Close' }]);
  try {
    const [set, acc, sent] = await Promise.all([
      q(sb.from('sage_settings').select('email_from,email_from_name,email_live,email_redirect').eq('branch_id', state.branchId).maybeSingle()),
      r.account_id ? q(sb.from('accounts').select('name,invoice_email').eq('id', r.account_id).maybeSingle()) : null,
      q(sb.from('sage_doc_emails').select('*').eq('sage_doc_id', d.id).order('asked_at', { ascending: false }))]);
    const from = set ? `${set.email_from_name} <${set.email_from}>` : '';
    const msg = h('div', { class: 'muted small' });
    const go = async (btn, payload, what) => {
      btn.disabled = true; msg.textContent = 'Getting the PDF from Sage and sending…'; msg.className = 'muted small';
      try { const x = await traysSage('email', { doc_id: d.id, ...payload }); toast(`${docName(d.kind)} ${d.number} e-mailed to ${x.to.join(', ')}${x.redirected ? ` (instead of ${x.redirected.join(', ')})` : x.test ? ' (test)' : ''}`); dlg.close(); }
      catch (err) { msg.textContent = err.message || String(err); msg.className = 'warntext small'; btn.disabled = false; }
    };
    const testTo = h('input', { type: 'email', value: (state.session && state.session.user && state.session.user.email) || '', style: 'min-width:260px' });
    const testBtn = h('button', { class: set && set.email_live ? '' : 'primary', onclick: (e) => go(e.target, { test_to: testTo.value.trim() }, 'test') }, 'Send a test');
    const clientTo = acc && acc.invoice_email ? acc.invoice_email : '';
    const live = set && set.email_live
      ? h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'To the client'),
        clientTo ? h('div', {}, clientTo) : h('div', { class: 'warntext' }, `${(acc && acc.name) || 'The client'} has no invoice e-mail address (Customers → the client).`),
        clientTo ? h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: (e) => { if (confirm(`E-mail ${docName(d.kind)} ${d.number} to ${clientTo}?`)) go(e.target, {}, 'client'); } }, 'Send to the client')) : null)
      : h('div', { class: 'small muted' }, 'Sending to customers is switched off (Invoicing → ⚙ Sage setup → E-mailing), so only tests go out.');
    body.replaceChildren(
      set && set.email_redirect ? h('div', { class: 'warntext' }, `Safety: this e-mail goes ONLY to ${set.email_redirect}, not to the client.`) : null,
      h('div', { class: 'small muted' }, `From ${from}, replies to ${set ? set.email_from : ''}. Attached: Sage's own PDF of ${d.number}, exactly as Sage makes it.`),
      live,
      h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Test'), h('div', { class: 'btns' }, testTo, testBtn)),
      msg,
      sent.length ? h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Sent before'), h('table', {}, h('tbody', {}, sent.map((x) => h('tr', {},
        h('td', {}, fmtStamp(x.asked_at)), h('td', {}, x.to_list), h('td', {}, x.test ? 'test' : 'client'), h('td', {}, x.sent_by || ''),
        h('td', {}, mailBadge(x), x.error ? h('div', { class: 'warntext small' }, x.error) : null)))))) : null);
  } catch (err) { body.replaceChildren(h('div', { class: 'warntext' }, err.message || String(err))); }
}

async function voidDoc(d, after) {
  const what = d.status === 'made' ? `${docName(d.kind)} ${d.number}` : 'this send (no clear answer from Sage)';
  const note = prompt(`Void ${what}? Only when it was deleted in Sage or never made there: its deliveries become "still to send" again. The log keeps it.\n\nWhy (optional):`, '');
  if (note === null) return;
  try { await q(sb.rpc('sage_doc_void', { p_id: d.id, p_note: note || null })); toast(`${what} voided`); await after(); } catch (err) { fail(err); }
}

// The Sage log: every Sage document made from the app with the deliveries on it (as they were sent) and what changed since.
async function sageLog(main, mStart, mEnd, head) {
  const log = await qAll(() => sb.from('sage_doc_log').select('*').eq('branch_id', state.branchId).gte('delivery_date', mStart).lte('delivery_date', mEnd)
    .order('made_at', { ascending: false }).order('doc_id').order('delivery_date').order('delivery_id'));
  const docs = new Map();
  for (const l of log) {
    if (!docs.has(l.doc_id)) docs.set(l.doc_id, { ...l, lines: [] });
    docs.get(l.doc_id).lines.push(l);
  }
  const all = [...docs.values()];
  const reload = () => renderTab();
  const CHG = { deleted: () => 'deleted since', skipped: () => 'skipped since', cancelled: () => 'cancelled since', quantity: (l) => `qty now ${l.now_quantity}`,
    price: (l) => `price now ${money(l.now_price)}`, date: (l) => `moved to ${shortDay(l.now_date)}`, location: () => 'moved to another location' };
  const chg = (l) => (l.changed ? (CHG[l.changed] || (() => l.changed + ' since'))(l) : '');
  const who = (d) => `${d.company_name || ''}${d.account_name && d.account_name !== d.company_name ? ' · ' + d.account_name : ''}`;
  const docTitle = (d) => d.status === 'void' ? `${docName(d.kind)} ${d.sage_number || '(not made)'} · voided` : d.status === 'made' ? `${docName(d.kind)} ${d.sage_number}` : 'No clear answer from Sage';
  const open = (d) => {
    const dlg = dialog(`${docTitle(d)} · ${who(d)}`, h('div', {},
      h('div', { class: 'winfo' },
        h('div', {}, h('span', { class: 'muted' }, 'Period: '), invPeriod(d), ` · ${invFreqLabel(d.frequency)}`),
        h('div', {}, h('span', { class: 'muted' }, 'Made: '), `${d.made_by || ''}, ${fmtStamp(d.made_at)}`, ` · ${money(d.doc_total)}`, d.sage_total != null && Math.abs(Number(d.sage_total) - Number(d.doc_total)) > 0.02 ? h('span', { class: 'warntext' }, ` (Sage: ${money(d.sage_total)})`) : ''),
        d.voided_at ? h('div', { class: 'warntext' }, `Voided by ${d.voided_by}, ${fmtStamp(d.voided_at)}`) : null,
        d.note ? h('div', { class: 'muted small' }, d.note) : null),
      h('div', { class: 'tablewrap' }, h('table', { class: 'invlines' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Delivered'), h('th', {}, 'Location'), h('th', {}, 'Product'), h('th', { class: 'num' }, 'Qty'), h('th', { class: 'num' }, 'Price'),
          h('th', { class: 'num' }, 'Excl. VAT'), h('th', {}, 'Since then'))),
        h('tbody', {}, d.lines.map((l) => h('tr', {}, h('td', {}, shortDay(l.delivery_date)), h('td', {}, l.location_name), h('td', {}, l.product_name),
          h('td', { class: 'num' }, l.quantity), h('td', { class: 'num' }, money(l.unit_price)), h('td', { class: 'num' }, money(l.amount_excl)),
          h('td', {}, l.changed ? h('span', { class: 'badge warn' }, chg(l)) : h('span', { class: 'muted small' }, 'unchanged')))))))),
    [...(isAdmin() && d.status !== 'void' ? [{ label: 'Void…', run: () => { dlg.close(); voidDoc({ id: d.doc_id, kind: d.kind, number: d.sage_number, status: d.status }, reload); } }] : []), { label: 'Close' }]);
    dlg.classList.add('wide');
  };
  const search = h('input', { type: 'search', placeholder: 'Search number, client, location, product', value: state.logSearch || '' });
  const onlyChanged = h('input', { type: 'checkbox', checked: !!state.logChanged });
  const showVoid = h('input', { type: 'checkbox', checked: !!state.logVoid });
  const box = h('div');
  let onlyCheck = false;
  const csv = () => {
    const esc = (v) => (/[",\n]/.test(String(v ?? '')) ? '"' + String(v).replace(/"/g, '""') + '"' : String(v ?? ''));
    const rows = [['Document', 'Status', 'Made', 'By', 'Company', 'Client', 'Period from', 'Period to', 'Delivery date', 'Location', 'Product', 'Qty', 'Price', 'Excl VAT', 'VAT', 'Since then']];
    for (const l of log) rows.push([l.sage_number || '', l.status, fmtStamp(l.made_at), l.made_by, l.company_name, l.account_name, l.period_from, l.period_to, l.delivery_date,
      l.location_name, l.product_name, l.quantity, l.unit_price, l.amount_excl, l.vat, chg(l)]);
    const a = h('a', { href: URL.createObjectURL(new Blob([rows.map((r) => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv' })), download: `sage-log_${mStart.slice(0, 7)}.csv` });
    document.body.append(a); a.click(); a.remove();
  };
  const draw = () => {
    state.logSearch = search.value; state.logChanged = onlyChanged.checked; state.logVoid = showVoid.checked;
    const s = search.value.trim().toLowerCase();
    const list = all.filter((d) => (!onlyCheck || d.status === 'sending' || d.status === 'unknown') && (showVoid.checked || d.status !== 'void') && (!onlyChanged.checked || (d.status !== 'void' && d.lines.some((l) => l.changed)))
      && (!s || `${d.sage_number || ''} ${who(d)} ${d.lines.map((l) => l.location_name + ' ' + l.product_name).join(' ')}`.toLowerCase().includes(s)));
    const SHOW = 400;
    box.replaceChildren(h('div', { class: 'panel' },
      h('div', { class: 'head' }, 'Sage documents', h('span', { class: 'spacer' }), h('span', { class: 'muted' }, `${list.length} · ${list.reduce((t, d) => t + d.lines.length, 0)} deliveries`)),
      list.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'invtable' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Document'), h('th', {}, 'Company · client'), h('th', {}, 'Period'), h('th', { class: 'hide-sm' }, 'Made'),
          h('th', { class: 'num hide-sm' }, 'Deliveries'), h('th', { class: 'num' }, 'Total'))),
        h('tbody', {}, list.slice(0, SHOW).map((d) => {
          const changed = d.lines.filter((l) => l.changed).length;
          return h('tr', { class: 'click' + (d.status === 'void' ? ' muted' : ''), onclick: () => open(d) },
            h('td', {}, d.status === 'made' ? h('b', {}, `${docName(d.kind)} ${d.sage_number}`) : d.status === 'void' ? h('s', {}, `${docName(d.kind)} ${d.sage_number || ''}`) : h('span', { class: 'badge warn' }, 'check Sage'),
              d.status === 'void' ? h('span', { class: 'badge' }, 'voided') : null, changed && d.status !== 'void' ? h('span', { class: 'badge warn' }, `${changed} changed since`) : null),
            h('td', {}, who(d)), h('td', {}, invPeriod(d)), h('td', { class: 'hide-sm small' }, `${fmtStamp(d.made_at)} · ${d.made_by || ''}`),
            h('td', { class: 'num hide-sm' }, d.lines.length), h('td', { class: 'num' }, money(d.doc_total)));
        })))) : h('div', { class: 'empty' }, all.length ? 'Nothing matches.' : 'Nothing sent to Sage for deliveries in this month yet.'),
      list.length > SHOW ? h('div', { class: 'muted small pad0' }, `Showing the first ${SHOW}: search to see the rest.`) : null));
  };
  search.addEventListener('input', debounce(draw, 150));
  onlyChanged.addEventListener('change', draw); showVoid.addEventListener('change', draw);
  const changedDocs = all.filter((d) => d.status !== 'void' && d.lines.some((l) => l.changed)).length;
  const checkDocs = all.filter((d) => d.status === 'sending' || d.status === 'unknown').length;
  main.replaceChildren(...head,
    h('div', { class: 'help muted' }, 'Every quote made from this screen, with the deliveries on it as they were sent (deliveries of the month above). ',
      '"Changed since" = the delivery was changed, skipped or deleted after it went to Sage: correct the quote in Sage. Void a document here only when it was deleted in Sage or never made: its deliveries go back to "still to send".'),
    h('div', { class: 'tiles' }, tile('Documents', all.filter((d) => d.status !== 'void').length, () => { onlyCheck = false; onlyChanged.checked = false; search.value = ''; draw(); }),
      tile('Deliveries on them', log.filter((l) => l.status !== 'void').length, csv),
      tile('Changed since sent', changedDocs, () => { onlyCheck = false; onlyChanged.checked = true; draw(); }, changedDocs ? 'warn' : null),
      tile('Waiting on a check in Sage', checkDocs, () => { onlyCheck = true; onlyChanged.checked = false; draw(); }, checkDocs ? 'warn' : null)),
    h('div', { class: 'toolbar' }, h('label', { class: 'small' }, onlyChanged, ' only changed since sent'), h('label', { class: 'small' }, showVoid, ' show voided'),
      h('span', { class: 'spacer' }), search, h('button', { onclick: csv }, 'Download CSV')),
    box);
  draw();
}

async function viewInvoicing(main) {
  const today = isoToday(), b = state.branchId;
  const mode = ['overdue', 'log', 'sync'].includes(state.invMode) ? state.invMode : 'month';
  if (!state.invMonth) state.invMonth = today.slice(0, 8) + '01';
  const mStart = state.invMonth, mEnd = addDays(addDays(mStart, 32).slice(0, 8) + '01', -1);
  const reload = () => renderTab();
  const overdueQ = () => sb.from('invoices_due').select('invoice_key,period_from,open_incl,first_open').eq('branch_id', b).gt('open_deliveries', 0).lt('ready_on', today).order('invoice_key').order('period_from');
  const goMonth = (n) => { state.invMonth = n < 0 ? addDays(mStart, -1).slice(0, 8) + '01' : addDays(mEnd, 1); renderTab(); };
  const modeBtn = (m, label) => h('button', { class: m === mode ? 'primary' : '', onclick: () => { state.invMode = m; renderTab(); } }, label);
  const head = (overdue) => [
    h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Invoicing'),
      mode !== 'overdue' && mode !== 'sync' ? [h('button', { onclick: () => goMonth(-1) }, '‹'), h('b', { class: 'monthname' }, invMonth(mStart)), h('button', { onclick: () => goMonth(1) }, '›'),
        mStart !== today.slice(0, 8) + '01' ? h('button', { onclick: () => { state.invMonth = null; renderTab(); } }, 'This month') : null] : null,
      h('span', { class: 'seg' }, modeBtn('month', 'Invoices'), modeBtn('overdue', `Overdue${overdue && overdue.length ? ' (' + overdue.length + ')' : ''}`), mode === 'log' ? modeBtn('log', 'Sage log') : null,   // opened from ⚙ Sage setup (Shane, 16 Dec 2026)
        // Sage sync runs by itself: its page only shows while something needs a person (Shane, 16 Dec 2026: keep it simple).
        stuck.length || mode === 'sync' ? modeBtn('sync', `Sage problems${stuck.length ? ' (' + stuck.length + ')' : ''}`) : null),
      h('span', { class: 'spacer' }), isAdmin() ? h('button', { onclick: () => sageSetup(reload) }, '⚙ Sage setup') : null)];
  const stuck = await sageSyncStuck(b);
  if (mode === 'log') return sageLog(main, mStart, mEnd, [...head(await qAll(overdueQ)), sageSyncBar(stuck, () => { state.invMode = 'sync'; renderTab(); })]);
  if (mode === 'sync') return sageSyncView(main, head(await qAll(overdueQ)));

  const sel = 'branch_id,invoice_key,account_id,account_name,company_id,company_name,location_id,location_name,frequency,period_from,period_to,ready_on,deliveries,locations,'
    + 'total_excl,vat,total_incl,invoice_email,reference,has_address,open_deliveries,open_excl,open_vat,open_incl,first_open,checking,changed,docs';
  const [due, overdue, accs, sageSet] = await Promise.all([
    qAll(() => { const x = sb.from('invoices_due').select(sel).eq('branch_id', b);
      return (mode === 'overdue' ? x.gt('open_deliveries', 0).lt('ready_on', today) : x.gte('period_to', mStart).lte('period_to', mEnd))
        .order('ready_on').order('company_name').order('account_name').order('invoice_key').order('period_from'); }),
    qAll(overdueQ),
    qAll(() => sb.from('accounts').select('id,name,invoice_frequency,invoice_email,companies(name)').eq('branch_id', b).eq('active', true).order('name')),
    q(sb.from('sage_settings').select('company_name,doc_kind').eq('branch_id', b).maybeSingle()),
  ]);
  await attachMail(due).catch(() => {});   // e-mail badges are extra: the list still shows if this fails
  const coName = (a) => (a.companies && a.companies.name) || '';

  // Clients per frequency: tap a tile to see them and change how often each is invoiced.
  const freqDialog = (f) => {
    const list = accs.filter((a) => a.invoice_frequency === f).sort((a, c) => coName(a).localeCompare(coName(c)) || a.name.localeCompare(c.name));
    const search = h('input', { type: 'search', placeholder: 'Search clients' });
    const tb = h('tbody');
    let changed = false;
    const draw = () => {
      const s = search.value.trim().toLowerCase();
      tb.replaceChildren(...list.filter((a) => !s || `${coName(a)} ${a.name}`.toLowerCase().includes(s)).slice(0, 300).map((a) => {
        const fs = invFreqSelect(a.invoice_frequency), st = h('span', { class: 'muted small' });
        fs.addEventListener('change', async () => {
          st.textContent = 'Saving…'; fs.disabled = true;
          try { await q(sb.from('accounts').update({ invoice_frequency: fs.value }).eq('id', a.id)); a.invoice_frequency = fs.value; st.textContent = 'saved'; changed = true; }
          catch (err) { fail(err); st.textContent = ''; } finally { fs.disabled = false; }
        });
        return h('tr', {}, h('td', {}, coName(a)), h('td', {}, a.name), h('td', {}, fs, ' ', st));
      }));
    };
    search.addEventListener('input', debounce(draw, 150));
    const dlg = dialog(`${invFreqLabel(f)} (${list.length} client${list.length === 1 ? '' : 's'})`, h('div', {},
      h('div', { class: 'small muted', style: 'margin-bottom:8px' }, 'Change how often a client is invoiced here or in Customers → the client → Edit client. Deliveries not in Sage yet follow the new choice.'),
      list.length > 8 ? h('div', { style: 'margin-bottom:8px' }, search) : '',
      list.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Company'), h('th', {}, 'Client'), h('th', {}, 'Invoiced'))), tb) : h('div', { class: 'muted' }, 'No clients.')),
    [{ label: 'Close' }]);
    dlg.classList.add('wide');
    dlg.addEventListener('close', () => { if (changed) reload(); });
    draw();
  };
  const count = (f) => accs.filter((a) => a.invoice_frequency === f).length;
  const sum = (list, k) => list.reduce((t, r) => t + Number(r[k] || 0), 0);
  // Tiles filter the list below (tap again, or "All", to clear). One filter at a time: f:<frequency>, sent, open, changed,
  // check, noclient, noemail.
  const FILTERS = {
    sent: (r) => invState(r, today) === 'sent', open: (r) => r.open_deliveries > 0, changed: (r) => r.changed > 0, check: (r) => r.checking > 0,
    noclient: (r) => !r.account_id, noemail: (r) => r.account_id && !r.invoice_email,
    mailbad: (r) => (r.docs || []).some((d) => d.mail && MAIL_BAD.has(mailState(d.mail))),
    nomail: (r) => (r.docs || []).some((d) => d.status === 'made' && 'mail' in d && !d.mail) };
  const match = (f, r) => (!f ? true : f.startsWith('f:') ? r.frequency === f.slice(2) : FILTERS[f] ? FILTERS[f](r) : true);
  const setShow = (v) => { state.invShow = state.invShow === v && v ? '' : v; draw(); };
  const tiles = h('div', { class: 'tiles' });
  const drawTiles = () => {
    const cur = state.invShow || '';
    const t = (v, label, value, sub, cls) => { const el = tile(label, value, () => setShow(v), cls); if (sub) el.append(h('div', { class: 'muted small' }, sub)); if (cur === v) el.classList.add('on'); return el; };
    const n = (f) => due.filter((r) => match(f, r)).length;
    tiles.replaceChildren(
      ...INV_FREQ.map(([f, l]) => t('f:' + f, l, n('f:' + f), `${count(f)} client${count(f) === 1 ? '' : 's'}`)),
      ...(mode === 'month' ? [t('sent', 'In Sage', `${n('sent')} of ${due.length}`), t('open', 'Still to send', money(sum(due.filter(FILTERS.open), 'open_incl')), `${n('open')} invoice${n('open') === 1 ? '' : 's'}`)] : []),
      ...[['mailbad', 'E-mails bounced / failed'], ['nomail', 'In Sage, not e-mailed'], ['changed', 'Changed since sent'], ['check', 'Waiting on a check in Sage'], ['noclient', 'Locations without a client'], ['noemail', 'Clients with no invoice e-mail']]
        .filter(([v]) => n(v) || cur === v).map(([v, l]) => t(v, l, n(v), null, 'warn')));
  };

  const overdueBar = overdue.length && mode !== 'overdue' ? h('div', { class: 'alertbar click', onclick: () => { state.invMode = 'overdue'; renderTab(); } },
    h('b', {}, `⚠ ${overdue.length} invoice${overdue.length === 1 ? ' is' : 's are'} past the invoice day with deliveries not in Sage`),
    h('span', {}, `${money(sum(overdue, 'open_incl'))} · oldest delivery ${shortDay(overdue.reduce((m, r) => (r.first_open < m ? r.first_open : m), overdue[0].first_open))}`),
    h('span', { class: 'spacer' }), h('button', {}, 'Show them')) : '';

  const canSend = isAdmin() && !!sageSet;
  const picked = new Set();
  const k = (r) => r.invoice_key + '|' + r.period_from;
  const sendable = (r) => r.account_id && (r.open_deliveries > 0 || r.checking > 0);
  const search = h('input', { type: 'search', placeholder: 'Search company or client', value: state.invSearch || '' });
  const showBar = h('span', { class: 'seg' }, [['', 'All'], ['open', 'Still to send'], ['sent', 'In Sage']].map(([v, l]) =>
    h('button', { 'data-v': v, onclick: () => { state.invShow = v; draw(); } }, l)));
  const sendBtn = h('button', { class: 'primary', disabled: true, onclick: () => sendPicked(due.filter((r) => picked.has(k(r))), reload) }, 'Send: Sage + e-mail');
  const updSend = () => { sendBtn.disabled = !picked.size; sendBtn.textContent = picked.size ? `Send ${picked.size}: Sage + e-mail` : 'Send: Sage + e-mail'; };
  const box = h('div');
  const section = (label, rows) => {
    const SHOW = 400;
    const shown = rows.slice(0, SHOW);
    const all = canSend ? h('input', { type: 'checkbox', title: 'Pick every one shown that still has deliveries to send', onclick: (e) => {
      e.stopPropagation();
      for (const r of shown) if (sendable(r) && !r.checking) { if (e.target.checked) picked.add(k(r)); else picked.delete(k(r)); }
      box.querySelectorAll('input[data-k]').forEach((c) => { c.checked = picked.has(c.dataset.k); }); updSend();
    } }) : null;
    const open = sum(rows, 'open_incl');
    return h('div', { class: 'panel' },
      h('div', { class: 'head' }, label, h('span', { class: 'spacer' }),
        h('span', { class: 'muted' }, `${rows.length} invoice${rows.length === 1 ? '' : 's'} · ${money(sum(rows, 'total_incl'))} incl. VAT`, open ? ` · ${money(open)} still to send` : '')),
      h('div', { class: 'tablewrap' }, h('table', { class: 'invtable' },
        h('thead', {}, h('tr', {}, canSend ? h('th', {}, all) : null, h('th', {}, 'Company · client'), h('th', {}, 'Period'),
          h('th', { class: 'num hide-sm' }, 'Deliveries'), h('th', { class: 'num' }, 'Total'), h('th', {}, 'Sage'))),
        h('tbody', {}, shown.map((r) => h('tr', { class: 'click' + (invState(r, today) === 'overdue' ? ' overdue' : ''), onclick: () => invoicePreview(r, reload) },
          canSend ? h('td', { onclick: (e) => e.stopPropagation() }, sendable(r) ? h('input', { type: 'checkbox', 'data-k': k(r), checked: picked.has(k(r)),
            onchange: (e) => { if (e.target.checked) picked.add(k(r)); else picked.delete(k(r)); updSend(); } }) : '') : null,
          h('td', {}, h('b', {}, r.company_name), h('div', { class: 'muted small' }, r.account_id ? r.account_name : r.location_name, r.account_id && r.location_id ? ` · ${r.location_name} (own invoice)` : '',
            r.locations > 1 ? ` · ${r.locations} locations` : ''),
            !r.account_id ? h('span', { class: 'badge warn' }, 'no client') : null, r.account_id && !r.invoice_email ? h('span', { class: 'badge warn' }, 'no e-mail') : null,
            !r.has_address ? h('span', { class: 'badge warn' }, 'no address') : null),
          h('td', {}, invPeriod(r), mode === 'overdue' ? h('div', { class: 'muted small' }, invFreqLabel(r.frequency)) : null),
          h('td', { class: 'num hide-sm' }, r.open_deliveries && r.open_deliveries < r.deliveries ? `${r.open_deliveries} of ${r.deliveries}` : r.deliveries),
          h('td', { class: 'num' }, money(r.total_incl)),
          h('td', {}, invStateCell(r, today))))))),
      rows.length > SHOW ? h('div', { class: 'muted small pad0' }, `Showing the first ${SHOW}: search to see the rest.`) : null);
  };
  const draw = () => {
    state.invSearch = search.value;
    const s = search.value.trim().toLowerCase(), show = state.invShow || '';
    drawTiles();
    showBar.querySelectorAll('button').forEach((x) => x.classList.toggle('primary', x.dataset.v === show));
    const rows = due.filter((r) => match(show, r)
      && (!s || `${r.company_name} ${r.account_name || ''} ${r.location_name || ''}`.toLowerCase().includes(s)));
    const parts = mode === 'overdue' ? (rows.length ? [section('Past the invoice day, not (all) in Sage', rows)] : [])
      : INV_FREQ.map(([f, l]) => [f, l, rows.filter((r) => r.frequency === f)]).filter(([, , list]) => list.length).map(([f, l, list]) =>
        section([`${l}${f === 'monthly' ? ' · ' + invMonth(mStart) : ''}`,
          h('button', { class: 'link small', style: 'margin-left:10px', onclick: () => freqDialog(f) }, 'change clients\' invoicing')], list));
    box.replaceChildren(...(parts.length ? parts : [h('div', { class: 'panel' }, h('div', { class: 'empty' },
      mode === 'overdue' ? 'Nothing overdue: every invoice past its invoice day is in Sage.' : due.length ? 'No invoices match this filter.' : 'No deliveries to invoice in this month.'))]));
  };
  search.addEventListener('input', debounce(draw, 150));
  main.replaceChildren(...head(overdue),
    h('div', { class: 'help muted' }, mode === 'overdue'
      ? 'Invoices whose invoice day has passed and that still have deliveries on no Sage quote. Nothing may stay here: send them (or fix why they cannot go).'
      : ['Every invoice of the month, split by how the client is invoiced: every delivery day (invoice day = the working day before, so it goes with the delivery), ',
        'weekly (Monday to Friday, invoice day Friday) or monthly (invoice day = the last day of the month). Each send makes the quote in Sage and e-mails it to the client. Any invoice can be sent early when the customer asks: ',
        'deliveries added afterwards show as "still to send" and go on another quote. Once the invoice day has passed, anything not in Sage shows as overdue. ',
        sageSet ? `Quotes go to Sage (${sageSet.company_name}) while this is being built. ` : 'Sage is not set up for this branch yet (⚙ Sage setup). ',
        'Zoho Creator / Books still makes the real invoices until 1 March 2027. Tap an invoice to see its lines.']),
    overdueBar, sageSyncBar(stuck, () => { state.invMode = 'sync'; renderTab(); }), tiles,
    h('div', { class: 'toolbar' }, showBar, h('span', { class: 'spacer' }), search),
    canSend ? h('div', { class: 'toolbar' }, sendBtn) : '',
    box);
  draw();
}

// ------------------------------------------------------------------------------------------------
// Staff (admins)
// ------------------------------------------------------------------------------------------------
async function viewStaff(main) {
  const rows = await q(sb.rpc('staff_directory'));
  const schLevel = new Map((await q(sb.from('staff').select('user_id,schools,schools_print'))).map((x) => [x.user_id, x.schools || x.schools_print ? 'print' : 'none']));
  // Full Schools (prices, quotes, setup) is for owners = admins only (Shane, 16 Dec 2026); anyone else at most prints the drivers window.
  const SCH_LEVELS = [['none', 'No access'], ['print', 'Print the drivers window: driver schedules and PODs (no prices; a week once it is released)']];
  const branchName = (id) => (state.branches.find((b) => b.id === id) || {}).code || id;
  const edit = (r) => {
    const name = h('input', { value: r.full_name || '' }), admin = h('input', { type: 'checkbox', checked: r.is_admin });
    const active = h('input', { type: 'checkbox', checked: r.full_name ? r.active : true });
    const curLevel = schLevel.get(r.user_id) || 'none';
    const schools = h('select', {}, SCH_LEVELS
      .map(([v, l]) => h('option', { value: v, selected: v === curLevel }, l)));
    const boxes = state.branches.map((b) => h('input', { type: 'checkbox', value: b.id, checked: (r.branch_ids || []).includes(b.id) }));
    dialog(r.email, h('div', { style: 'display:grid;gap:10px' }, field('Name', name),
      h('div', { class: 'field' }, 'Branches', h('div', { class: 'days' }, boxes.map((c, i) => h('label', {}, c, state.branches[i].name)))),
      h('label', { class: 'muted' }, admin, ' admin = owner (Dashboard, full Schools, Sage setup, can manage users and delete records)'), h('label', { class: 'muted' }, active, ' active (can sign in to the app)'),
      field('Schools (admins always have full access; everyone else at most prints the drivers window)', schools),
      h('div', { class: 'small muted' }, 'Print-only users who have no branches see only the Schools tab.')),
    [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
      if (!name.value.trim()) throw new Error('Name is required');
      await q(sb.rpc('set_staff_access', { p_user_id: r.user_id, p_full_name: name.value.trim(), p_is_admin: admin.checked, p_active: active.checked,
        p_branch_ids: boxes.filter((c) => c.checked).map((c) => Number(c.value)) }));
      if (schools.value !== curLevel) await q(sb.rpc('set_staff_schools_level', { p_user_id: r.user_id, p_level: schools.value }));
      toast('Saved'); renderTabKeepScroll();
    } }]);
  };
  // Add a user (or send a new sign-in link): the database hands out a one-time ticket (admins only), the staff function
  // makes the login, gives the access and e-mails the link (Shane, 5 Dec 2026).
  const sendInvite = async (args) => {
    const ticket = await q(sb.rpc('staff_invite_ticket', args));
    const res = await fetch(window.DFO_CONFIG.url + '/functions/v1/staff', { method: 'POST', body: JSON.stringify({ action: 'invite', ticket }) });
    const r = await res.json().catch(() => ({ ok: false, error: 'The server did not answer properly (HTTP ' + res.status + ').' }));
    if (!r.ok) throw new Error(r.error || 'Failed');
    const d = r.data || {};
    const copy = h('button', { onclick: async () => { try { await navigator.clipboard.writeText(d.link); toast('Link copied'); } catch { toast('Could not copy - select the link and copy it', true); } } }, 'Copy link');
    dialog(d.resend ? 'New sign-in link: ' + d.email : 'User added: ' + (d.name || d.email), h('div', { style: 'display:grid;gap:10px' },
      d.emailed ? h('p', {}, `E-mailed to ${d.email}. They click the link, choose a password and are in.`)
        : h('p', { class: 'warntext' }, `The e-mail did not go out${d.mailError ? ' (' + d.mailError + ')' : ''}. Send them this link yourself (WhatsApp is fine):`),
      d.link ? h('div', { class: 'small muted', style: 'word-break:break-all;user-select:all' }, d.link) : null,
      d.link ? h('div', { class: 'small muted' }, 'The link works once and does not last long (it can run out within an hour). If it has, "Send a new link" on their row makes a fresh one.') : null),
      [...(d.link ? [{ label: 'Copy link', run: async () => { copy.click(); return false; } }] : []), { label: 'Close', class: 'primary' }]);
    renderTab();
  };
  const add = () => {
    const email = h('input', { type: 'email', autocomplete: 'off' }), name = h('input', {}), admin = h('input', { type: 'checkbox' });
    const schools = h('select', {}, SCH_LEVELS
      .map(([v, l]) => h('option', { value: v }, l)));
    const boxes = state.branches.map((b) => h('input', { type: 'checkbox', value: b.id }));
    dialog('Add a user', h('div', { style: 'display:grid;gap:10px' }, field('E-mail (their login)', email), field('Name', name),
      h('div', { class: 'field' }, 'Branches', h('div', { class: 'days' }, boxes.map((c, i) => h('label', {}, c, state.branches[i].name)))),
      h('label', { class: 'muted' }, admin, ' admin = owner (Dashboard, full Schools, Sage setup, can manage users and delete records)'),
      field('Schools (admins always have full access; everyone else at most prints the drivers window)', schools),
      h('div', { class: 'small muted' }, 'For the admin team who print the drivers\' schedules and PODs: no branches, Schools "Print only". They see only the Schools tab, and a week only once you have confirmed the prices and sent the quotes to Sage.'),
      h('div', { class: 'small muted' }, 'They get an e-mail with a link to choose their password.')),
    [{ label: 'Cancel' }, { label: 'Add and send the link', class: 'primary', run: async () => {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.value.trim())) throw new Error('Type their e-mail address');
      if (!name.value.trim()) throw new Error('Name is required');
      const branchIds = boxes.filter((c) => c.checked).map((c) => Number(c.value));
      if (!admin.checked && !branchIds.length && schools.value === 'none') throw new Error('Give them at least one branch or Schools access');
      await sendInvite({ p_email: email.value.trim(), p_full_name: name.value.trim(), p_is_admin: admin.checked, p_branch_ids: branchIds, p_schools: schools.value, p_resend: false });
    } }]);
  };
  const resend = (r) => dialog('Send a new sign-in link', h('p', {}, `Send ${r.full_name || r.email} a new link to ${r.email}? Their access stays as it is.`),
    [{ label: 'Cancel' }, { label: 'Send', class: 'primary', run: () => sendInvite({ p_email: r.email, p_full_name: r.full_name || '', p_is_admin: false, p_branch_ids: [], p_schools: 'none', p_resend: true }) }]);
  main.replaceChildren(h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Users'), h('span', { class: 'spacer' }),
    h('button', { class: 'primary', onclick: add }, '+ Add user')),
    h('p', { class: 'note' }, 'Click a user to change their access. Someone who has never signed in can be sent a new link from their row.'),
    h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'E-mail'), h('th', {}, 'Branches'), h('th', {}, 'Last signed in'))),
      h('tbody', {}, rows.map((r) => h('tr', { class: 'click', onclick: () => edit(r) },
        h('td', {}, r.full_name || h('i', { class: 'muted' }, 'no access yet'), r.is_admin ? h('span', { class: 'badge green' }, 'admin') : null, !r.is_admin && schLevel.get(r.user_id) === 'print' ? h('span', { class: 'badge' }, 'schools: print') : null, r.full_name && !r.active ? h('span', { class: 'badge' }, 'inactive') : null),
        h('td', {}, r.email), h('td', {}, (r.branch_ids || []).map(branchName).join(', ')),
        h('td', { class: 'muted' }, r.last_sign_in_at ? new Date(r.last_sign_in_at).toLocaleString('en-ZA')
          : h('span', {}, 'never ', h('button', { class: 'link', onclick: (e) => { e.stopPropagation(); resend(r); } }, 'Send a new link')))))))));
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
