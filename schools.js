/* Schools feeding scheme (4 Dec 2026). A separate section: the department's quarterly schedules per contractor, the
 * week's products and prices, packing / driver lists, delivery notes on the contractor's letterhead, swaps, signed notes
 * back (photos) and the invoices (goods + delivery) made on the Thursday / Friday before the delivery week.
 * Uses the helpers in app.js (h, q, sb, dialog, field, tile, toast, money, niceDate, addDays, isoToday). */
'use strict';

const SCH_CATS = [['fruit', 'Fruit'], ['green', 'Green veg'], ['yellow', 'Yellow veg'], ['carrots', 'Carrots'], ['onions', 'Onions']];
const SCH_SETUP = [['schools', 'Schools'], ['routes', 'Routes'], ['contractors', 'Contractors'], ['products', 'Products'], ['import', 'Import schedule']];
const SCH_DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const DEPT_NAME = 'GAUTENG DEPARTMENT OF EDUCATION';
const DEPT_ADDRESS = '111 COMMISSIONER STREET, JOHANNESBURG';

function canSchools() { return !!(state.me && state.me.active && state.me.is_admin); }   // full Schools = owners (admins) only (Shane, 16 Dec 2026)
// Print only (the admin team): driver schedules and PODs of weeks Shane has released (prices confirmed, quotes in Sage).
function canSchoolsPrint() { return canSchools() || !!(state.me && state.me.active && state.me.schools_print); }
// replaceChildren() would print a null / false as text: drop them.
const schSet = (el, ...kids) => el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
const schNum = (n) => Number(n || 0).toLocaleString('en-ZA', { maximumFractionDigits: 2 });
const schPlural = (n, one, many) => `${schNum(n)} ${n === 1 ? one : (many || one + 's')}`;
function schQty(l) {
  if (l.bags != null) return `${schPlural(Number(l.bags), 'bag')} (${schNum(l.quantity)} kg)`;
  return l.unit === 'each' ? schNum(l.quantity) : `${schNum(l.quantity)} kg`;
}
const schShortQty = (l) => (l.bags != null ? schNum(l.bags) : schNum(l.quantity));
const schDeliveryDate = (weekStart, route) => (route ? addDays(weekStart, route.weekday - 1) : null);
const schCleanName = (s) => String(s == null ? '' : s).replace(/[​-‍﻿]/g, '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
function schWeekTitle(w) { return w ? `Week ${w.week_no || '?'} · ${niceDate(w.week_start)} – ${niceDate(addDays(w.week_start, 4))}` : ''; }

async function viewSchools(main) {
  if (!canSchools()) {
    if (canSchoolsPrint()) return await schPrintOnlyView(main);
    schSet(main, h('div', { class: 'empty' }, 'You do not have access to Schools. An admin can switch it on under Users.')); return;
  }
  const sub = state.schoolsSub || 'week', setup = sub !== 'week';
  const go = (k) => { state.schoolsSub = k; if (k !== 'week') state.schoolsSetup = k; renderTab(); };
  const nav = h('div', {}, h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Schools'),
    h('span', { class: 'seg schnav' }, h('button', { class: setup ? '' : 'primary', onclick: () => go('week') }, '📅 This week'),
      h('button', { class: setup ? 'primary' : '', onclick: () => go(state.schoolsSetup || 'schools') }, '⚙ Setup'))),
  setup ? h('div', { class: 'toolbar' }, h('span', { class: 'seg schnav' }, SCH_SETUP.map(([k, label]) => h('button', { class: sub === k ? 'primary' : '', onclick: () => go(k) }, label))),
    h('span', { class: 'muted' }, 'Done once a quarter, when the contractors send the department\'s new schedules.')) : null);
  const view = { week: schWeekView, schools: schSchoolsView, routes: schRoutesView, contractors: schContractorsView, products: schProductsView, import: schImportView }[sub] || schWeekView;
  await view(main, nav);
}

// ------------------------------------------------------------------------------------------------
// Shared data
// ------------------------------------------------------------------------------------------------
async function schBase() {
  const [weeks, schools, routes, contractors, products] = await Promise.all([
    q(sb.from('school_weeks').select('*').order('week_start')),
    q(sb.from('schools').select('*').order('name')),
    q(sb.from('school_routes').select('*').order('weekday').order('name')),
    q(sb.from('school_contractors').select('*').order('name')),
    q(sb.from('school_products').select('*').order('category').order('name')),
  ]);
  return { weeks, schools, routes, contractors, products,
    school: new Map(schools.map((s) => [s.id, s])), route: new Map(routes.map((r) => [r.id, r])),
    contractor: new Map(contractors.map((c) => [c.id, c])), product: new Map(products.map((p) => [p.id, p])) };
}
const conName = (c) => (c ? c.short_name || c.name : 'No contractor');

async function schWeekData(base, weekId) {
  const [sched, lines, invLines, wprods, proof, invoices] = await Promise.all([
    q(sb.from('school_schedule').select('*').eq('week_id', weekId).range(0, 4999)),
    q(sb.from('school_delivery_lines').select('*').eq('week_id', weekId).range(0, 9999)),
    q(sb.from('school_invoice_lines').select('*').eq('week_id', weekId).order('ord')),
    // print-only staff can't read school_week_products (it holds the money): the week's products without prices
    canSchools() ? q(sb.from('school_week_products').select('*').eq('week_id', weekId)) : q(sb.rpc('school_week_items', { p_week_id: weekId })),
    q(sb.from('school_proof').select('*').eq('week_id', weekId)),
    canSchools() ? q(sb.from('school_invoices').select('*').eq('week_id', weekId)) : [],
  ]);
  const week = base.weeks.find((w) => w.id === weekId);
  const bySchool = new Map();
  for (const sc of sched) bySchool.set(sc.school_id, { sc, school: base.school.get(sc.school_id), lines: [] });
  for (const l of lines) {
    if (!bySchool.has(l.school_id)) bySchool.set(l.school_id, { sc: null, school: base.school.get(l.school_id), lines: [] });
    bySchool.get(l.school_id).lines.push(l);
  }
  for (const v of bySchool.values()) v.lines.sort((a, b) => a.ord - b.ord || String(a.product).localeCompare(b.product));
  const proofBy = new Map(proof.map((p) => [p.school_id, p]));
  return { week, sched, lines, invLines, wprods, proof, proofBy, invoices, bySchool };
}

// Schools of the week grouped by route (route order = weekday, then name), stops in order.
function schByRoute(base, d) {
  const groups = new Map();
  for (const v of d.bySchool.values()) {
    const rid = (v.school && v.school.route_id) || 0;
    if (!groups.has(rid)) groups.set(rid, []);
    groups.get(rid).push(v);
  }
  const order = [...groups.keys()].sort((a, b) => {
    const ra = base.route.get(a), rb = base.route.get(b);
    if (!ra) return 1; if (!rb) return -1;
    return ra.weekday - rb.weekday || ra.name.localeCompare(rb.name);
  });
  return order.map((rid) => ({ route: base.route.get(rid) || null,
    list: groups.get(rid).sort((a, b) => ((a.school && a.school.stop) ?? 999) - ((b.school && b.school.stop) ?? 999)
      || String(a.school && a.school.name).localeCompare(String(b.school && b.school.name))) }));
}

// ------------------------------------------------------------------------------------------------
// This week: the four weekly steps (Shane, 5 Dec 2026). 1 Ricky's costs, 2 selling prices, 3 invoice the contractors
// (Thursday / Friday before the delivery week), 4 the admin team prints the driver delivery schedules and the PODs.
// ------------------------------------------------------------------------------------------------
const schWhen = (at, by) => (at ? `${niceDate(String(at).slice(0, 10))} ${new Date(at).toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' })}${by ? ' · ' + by : ''}` : '');
async function schMark(weekId, step) { try { await q(sb.rpc('school_week_mark', { p_week_id: weekId, p_step: step })); } catch (e) { console.warn(e); } }

function schPickWeek(base) {
  if (!base.weeks.some((w) => w.id === state.schoolWeek)) {
    // The week being worked on: the next delivery week (invoiced the Thursday / Friday before it).
    const today = isoToday();
    const cur = base.weeks.find((w) => addDays(w.week_start, 4) >= today) || base.weeks[base.weeks.length - 1];
    state.schoolWeek = cur.id;
  }
}

// The admin team's page: pick the week, print. Nothing about costs, prices or invoices (the database refuses those anyway).
async function schPrintOnlyView(main) {
  const base = await schBase();
  const title = h('div', { class: 'toolbar' }, h('h1', { style: 'margin:0' }, 'Schools'), h('span', { class: 'muted' }, 'Driver delivery schedules and PODs'));
  if (!base.weeks.length) { schSet(main, title, h('div', { class: 'empty' }, 'No schedule yet.')); return; }
  schPickWeek(base);
  const idx = base.weeks.findIndex((w) => w.id === state.schoolWeek), w = base.weeks[idx];
  const go = (n) => { const x = base.weeks[idx + n]; if (x) { state.schoolWeek = x.id; renderTab(); } };
  const bar = h('div', { class: 'toolbar' }, h('button', { onclick: () => go(-1), disabled: idx <= 0 }, '‹'),
    h('select', { onchange: (e) => { state.schoolWeek = Number(e.target.value); renderTab(); } },
      base.weeks.map((x) => h('option', { value: x.id, selected: x.id === w.id }, `Week ${x.week_no || '?'} · ${x.label || niceDate(x.week_start)}`))),
    h('button', { onclick: () => go(1), disabled: idx >= base.weeks.length - 1 }, '›'),
    h('span', { class: 'muted' }, `Delivery ${niceDate(w.week_start)} – ${niceDate(addDays(w.week_start, 4))}`));
  const status = await q(sb.rpc('school_week_status', { p_week_id: w.id }));
  if (!status || !status.released) {
    schSet(main, title, bar, h('div', { class: 'panel' }, h('div', { class: 'empty' }, h('b', {}, 'Not ready to print yet. '),
      status && status.prices ? 'The prices are confirmed; the quotes still have to go to Sage.' : 'The prices still have to be confirmed and the quotes sent to Sage.',
      h('div', { class: 'small muted', style: 'margin-top:6px' }, 'This week opens here as soon as that is done.'))));
    return;
  }
  const d = await schWeekData(base, w.id);
  const s4 = { n: '✓', title: 'Print for the drivers', done: !!(w.drivers_printed_at && w.pods_printed_at),
    text: [w.drivers_printed_at ? 'Schedules ' + schWhen(w.drivers_printed_at, w.drivers_printed_by) : 'Schedules not printed', w.pods_printed_at ? 'PODs ' + schWhen(w.pods_printed_at, w.pods_printed_by) : 'PODs not printed'].join(' · ') };
  const head = (s) => h('div', { class: 'head' }, s.title, h('span', { class: 'muted hide-sm' }, ' · ' + s.text));
  schSet(main, title, bar, schStepPrint(base, d, s4, head));
}

async function schWeekView(main, nav) {
  const base = await schBase();
  if (!base.weeks.length) {
    schSet(main, nav, h('div', { class: 'empty' }, 'No schedule yet. ', h('button', { class: 'primary', onclick: () => { state.schoolsSub = 'import'; state.schoolsSetup = 'import'; renderTab(); } }, 'Import a schedule')));
    return;
  }
  schPickWeek(base);
  const idx = base.weeks.findIndex((w) => w.id === state.schoolWeek);
  const prevWeek = base.weeks[idx - 1] || null;
  const [d, prevProds] = await Promise.all([schWeekData(base, state.schoolWeek),
    prevWeek ? q(sb.from('school_week_products').select('*').eq('week_id', prevWeek.id)) : []]);
  const w = d.week;
  const go = (n) => { const x = base.weeks[idx + n]; if (x) { state.schoolWeek = x.id; renderTab(); } };
  const weekSel = h('select', { onchange: (e) => { state.schoolWeek = Number(e.target.value); renderTab(); } },
    base.weeks.map((x) => h('option', { value: x.id, selected: x.id === w.id }, `Week ${x.week_no || '?'} · ${x.label || niceDate(x.week_start)}`)));
  const thu = addDays(w.week_start, -4), fri = addDays(w.week_start, -3);
  const bar = h('div', { class: 'toolbar' }, h('button', { onclick: () => go(-1), disabled: idx <= 0 }, '‹'), weekSel,
    h('button', { onclick: () => go(1), disabled: idx >= base.weeks.length - 1 }, '›'),
    h('span', { class: 'muted' }, `Delivery ${niceDate(w.week_start)} – ${niceDate(addDays(w.week_start, 4))} · invoice on ${niceDate(thu)} / ${niceDate(fri)}`),
    w.quarter ? h('span', { class: 'badge' }, w.quarter) : null);

  const inWeek = [...d.bySchool.values()].filter((v) => v.sc);
  const cats = SCH_CATS.filter(([c]) => inWeek.some((v) => Number(v.sc[c]) > 0));
  const wp = new Map(d.wprods.map((x) => [x.category, x]));

  // Step states
  const inv = schInvoiceNeeds(base, d);
  const st = [
    { n: 1, title: 'Costs from Ricky', done: !!w.costs_at, text: w.costs_at ? 'Entered ' + schWhen(w.costs_at, w.costs_by) : 'To do: enter this week\'s costs', id: 'sch-step-prices' },
    { n: 2, title: 'Selling prices', done: !!w.prices_at, text: w.prices_at ? 'Set ' + schWhen(w.prices_at, w.prices_by) : 'To do: check the margins, set the prices', id: 'sch-step-prices' },
    { n: 3, title: 'Quotes to Sage', done: inv.need > 0 && inv.done >= inv.need, text: inv.need ? `${inv.done} of ${inv.need} in Sage` : 'Nothing to invoice', id: 'sch-step-inv' },
    { n: 4, title: 'Print for the drivers', done: !!(w.drivers_printed_at && w.pods_printed_at),
      text: [w.drivers_printed_at ? 'Schedules ' + schWhen(w.drivers_printed_at, w.drivers_printed_by) : 'Schedules not printed', w.pods_printed_at ? 'PODs ' + schWhen(w.pods_printed_at, w.pods_printed_by) : 'PODs not printed'].join(' · '), id: 'sch-step-print' },
  ];
  const strip = h('div', { class: 'schsteps' }, st.map((s) => h('button', { class: 'schstep' + (s.done ? ' done' : ''), onclick: () => document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) },
    h('span', { class: 'stepnum' }, s.done ? '✓' : s.n), h('span', {}, h('b', {}, s.title), h('span', { class: 'small muted' }, s.text)))));
  const head = (s, extra) => h('div', { class: 'head' }, h('span', { class: 'stepnum' + (s.done ? ' done' : '') }, s.done ? '✓' : s.n), s.title, h('span', { class: 'muted hide-sm' }, ' · ' + s.text), h('span', { class: 'spacer' }), extra || null);

  schSet(main, nav, bar, strip,
    schStepPrices(base, d, cats, wp, prevProds, prevWeek, st[0], st[1], head),
    schStepInvoices(base, d, st[2], head, inv),
    schStepPrint(base, d, st[3], head, !!w.prices_at && inv.done >= inv.need),
    ...schWeekSchools(base, d, inWeek, cats, wp));
}

// Steps 1 and 2: the week's products, Ricky's costs and the selling prices, with the margin worked out as you type.
// Once both are done the panel shows a short summary; "Change" opens the table again (Shane, 10 Dec 2026: "very busy").
function schStepPrices(base, d, cats, wp, prevProds, prevWeek, s1, s2, head) {
  const prev = new Map(prevProds.map((x) => [x.category, x]));
  const show = SCH_CATS.filter(([c]) => cats.some((k) => k[0] === c) || wp.has(c));
  const both = s1.done && s2.done, editing = !both || state.schPriceEdit === d.week.id;
  const totals = { sales: h('b'), cost: h('b'), profit: h('b'), pct: h('b') };
  const rows = show.map(([c, label]) => {
    const cur = wp.get(c), pv = prev.get(c);
    const opts = base.products.filter((p) => p.category === c && (p.active || (cur && cur.product_id === p.id)));
    const qty = d.invLines.filter((l) => l.category === c).reduce((s, l) => s + Number(l.quantity), 0);
    // The placeholder is only a prompt: it can't be picked (Shane, 5 Dec 2026).
    const hasCur = !!(cur && cur.product_id);
    const sel = h('select', { class: 'schprod' }, h('option', { value: '', disabled: true, hidden: true, selected: !hasCur }, qty ? '– choose –' : '– not needed –'),
      opts.map((p) => h('option', { value: p.id, selected: hasCur && cur.product_id === p.id }, p.name)));
    const cost = h('input', { type: 'number', step: '0.01', min: 0, class: 'schmoney' });
    const price = h('input', { type: 'number', step: '0.01', min: 0, class: 'schmoney', value: cur && cur.price != null ? Number(cur.price) : '' });
    const prod = () => base.product.get(Number(sel.value)) || {};
    const unitTxt = () => (prod().unit === 'each' ? 'each' : 'kg');
    const bagKg = () => (prod().unit === 'kg' && Number(prod().bag_size) > 0 ? Number(prod().bag_size) : null);
    // What to type for a week row x: the bag cost for bagged products (Ricky prices those per bag), else the cost per unit.
    const typed = (x) => { if (!x) return ''; if (bagKg()) return x.bag_cost != null ? Number(x.bag_cost) : x.cost != null ? Math.round(Number(x.cost) * bagKg() * 100) / 100 : ''; return x.cost != null ? Number(x.cost) : ''; };
    const margin = h('td', { class: 'num' }), unit = h('span', { class: 'muted small' }), costHint = h('div', { class: 'muted small' }),
      priceUnit = h('span', { class: 'muted small' }), priceHint = h('div', { class: 'muted small' });
    const r = { c, label, sel, cost, price, qty, pv, cur, margin, unit, bagKg, typed, unitTxt };
    cost.value = cur && cur.product_id ? (sel.value = String(cur.product_id), typed(cur)) : '';
    r.orig = { prod: sel.value, cost: cost.value === '' ? '' : String(cost.value), price: price.value };
    // Cost per unit (kg / each) from what was typed; 4 decimals like the table.
    r.unitCost = () => { if (cost.value === '') return null; const v = Number(cost.value); return bagKg() ? Math.round(v / bagKg() * 10000) / 10000 : v; };
    const samePv = () => pv && Number(sel.value) === pv.product_id;
    r.calc = () => {
      unit.textContent = bagKg() ? ` / ${schNum(bagKg())} kg bag` : ' / ' + unitTxt();
      priceUnit.textContent = ' / ' + unitTxt();
      const cv = r.unitCost(), pr = price.value === '' ? null : Number(price.value);
      // Under each box: per kg for a bag cost, and last week's figure (only when it differs, to keep it quiet).
      const pvCost = samePv() ? typed(pv) : '', pvPrice = samePv() && pv.price != null ? Number(pv.price) : '';
      costHint.textContent = [bagKg() && cv != null ? `${money(cv)} / kg` : '', pvCost !== '' && String(pvCost) !== String(cost.value) ? `last week ${money(pvCost)}` : ''].filter(Boolean).join(' · ');
      priceHint.textContent = pvPrice !== '' && String(pvPrice) !== String(price.value) ? `last week ${money(pvPrice)}` : '';
      r.sales = pr == null ? 0 : Math.round(qty * pr * 100) / 100; r.costAmt = cv == null ? null : Math.round(qty * cv * 100) / 100;
      r.pct = cv == null || pr == null || !pr ? null : Math.round((pr - cv) / pr * 1000) / 10;
      if (cv == null || pr == null) margin.replaceChildren(h('span', { class: 'muted' }, cv == null ? 'no cost' : 'no price'));
      else margin.replaceChildren(h('span', { class: pr < cv ? 'warntext' : '' }, `${r.pct}%`), h('div', { class: 'muted small' }, money(pr - cv) + ' / ' + unitTxt()));
    };
    for (const el of [cost, price]) el.addEventListener('input', () => { r.calc(); sum(); });
    sel.addEventListener('change', () => { cost.value = samePv() ? typed(pv) : ''; price.value = samePv() && pv.price != null ? Number(pv.price) : ''; r.calc(); sum(); });
    const qtyTxt = qty ? `${schNum(qty)}${unitTxt() === 'each' ? '' : ' kg'}` : '–';
    r.row = h('tr', {}, h('td', {}, h('div', { class: 'small muted' }, label), sel), h('td', { class: 'num' }, qtyTxt),
      h('td', { class: 'nowrap' }, 'R ', cost, unit, costHint), h('td', { class: 'nowrap' }, 'R ', price, priceUnit, priceHint), margin);
    return r;
  });
  function sum() {
    const sales = rows.reduce((s, r) => s + (r.sales || 0), 0), cost = rows.reduce((s, r) => s + (r.costAmt || 0), 0);
    totals.sales.textContent = money(sales); totals.cost.textContent = money(cost); totals.profit.textContent = money(sales - cost);
    totals.pct.textContent = sales ? Math.round((sales - cost) / sales * 1000) / 10 + '%' : '–';
  }
  rows.forEach((r) => r.calc()); sum();
  const totalsLine = h('div', { class: 'schtotals' }, h('span', {}, 'Goods this week (VAT 0%)'), h('span', {}, 'sales ', totals.sales), h('span', {}, 'cost ', totals.cost),
    h('span', {}, 'profit ', totals.profit), h('span', {}, 'margin ', totals.pct));

  if (!editing) {
    // Done: one quiet line per product.
    const done = rows.filter((r) => r.sel.value);
    return h('div', { class: 'panel', id: 'sch-step-prices' },
      h('div', { class: 'head' }, h('span', { class: 'stepnum done' }, '✓'), 'Costs and selling prices',
        h('span', { class: 'muted hide-sm' }, ' · costs ' + s1.text.replace(/^Entered /, '') + ' · prices ' + s2.text.replace(/^Set /, '')), h('span', { class: 'spacer' }),
        h('button', { onclick: () => { state.schPriceEdit = d.week.id; renderTabKeepScroll(); } }, 'Change')),
      h('div', { class: 'xscroll' }, h('table', { class: 'schsum' }, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', { class: 'num' }, 'Schedule'),
        h('th', { class: 'num' }, 'Cost'), h('th', { class: 'num' }, 'Price'), h('th', { class: 'num' }, 'Margin'), h('th', { class: 'num hide-sm' }, 'This week'))),
      h('tbody', {}, done.map((r) => { const cv = r.unitCost(), pr = r.price.value === '' ? null : Number(r.price.value), u = r.unitTxt();
        return h('tr', {}, h('td', {}, base.product.get(Number(r.sel.value))?.name || r.label, h('span', { class: 'muted small' }, ' · ' + r.label)),
          h('td', { class: 'num' }, r.qty ? `${schNum(r.qty)}${u === 'each' ? '' : ' kg'}` : '–'),
          h('td', { class: 'num' }, cv == null ? '–' : `${money(cv)} / ${u}`), h('td', { class: 'num' }, pr == null ? '–' : `${money(pr)} / ${u}`),
          h('td', { class: 'num' + (r.pct != null && r.pct < 0 ? ' warntext' : '') }, r.pct == null ? '–' : r.pct + '%'),
          h('td', { class: 'num hide-sm' }, r.qty && pr != null ? money(r.sales) : '–')); })))),
      totalsLine);
  }

  const fillPrev = () => {
    let n = 0;
    for (const r of rows) {
      if (!r.pv || (r.sel.value && Number(r.sel.value) !== r.pv.product_id)) continue;
      if (!r.sel.value && base.product.get(r.pv.product_id)) r.sel.value = r.pv.product_id;
      if (r.cost.value === '' && r.typed(r.pv) !== '') { r.cost.value = r.typed(r.pv); n++; }
      if (r.price.value === '' && r.pv.price != null) { r.price.value = Number(r.pv.price); n++; }
      r.calc();
    }
    sum(); toast(n ? `Filled ${n} empty box${n === 1 ? '' : 'es'} from last week` : 'Nothing empty to fill');
  };
  // One Save: a step is marked done (with time and name) when its figures changed, or when it was not done and is now complete.
  const save = async (btn) => {
    if (d.invoices.length && !confirm('Invoices for this week are already recorded in Sage. Change the products / prices anyway? (Re-do the invoices if the totals change.)')) return;
    const needed = rows.filter((r) => r.qty);
    const changed = (k) => rows.some((r) => String(r[k].value) !== r.orig[k] || (r.sel.value !== r.orig.prod && r[k].value !== ''));
    const complete = (k) => needed.every((r) => r.sel.value && r[k].value !== '');
    const markCosts = changed('cost') || (!s1.done && complete('cost'));
    const markPrices = changed('price') || (!s2.done && complete('price'));
    const missing = needed.filter((r) => !r.sel.value || r.cost.value === '' || r.price.value === '');
    if (missing.length && !confirm(`${missing.map((r) => r.label).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not complete yet (product, cost or price). Save anyway?`)) return;
    btn.disabled = true;
    try {
      const up = rows.filter((r) => r.sel.value).map((r) => ({ week_id: d.week.id, category: r.c, product_id: Number(r.sel.value),
        price: r.price.value === '' ? null : Number(r.price.value), cost: r.unitCost(),
        bag_cost: r.bagKg() && r.cost.value !== '' ? Number(r.cost.value) : null }));
      if (up.length) await q(sb.from('school_week_products').upsert(up, { onConflict: 'week_id,category' }));
      if (markCosts && complete('cost')) await schMark(d.week.id, 'costs');
      if (markPrices && complete('price')) await schMark(d.week.id, 'prices');
      state.schPriceEdit = null;
      toast('Saved'); renderTabKeepScroll();
    } catch (err) { fail(err); } finally { btn.disabled = false; }
  };
  return h('div', { class: 'panel', id: 'sch-step-prices' },
    h('div', { class: 'head' }, h('span', { class: 'stepnum' + (both ? ' done' : '') }, both ? '✓' : s1.done ? 2 : 1),
      'Costs and selling prices', h('span', { class: 'muted hide-sm' }, ' · ' + (!s1.done ? 'step 1: enter Ricky\'s costs' : !s2.done ? 'step 2: set the selling prices' : 'changing')), h('span', { class: 'spacer' }),
      prevWeek ? h('button', { title: 'Fills only empty boxes, for the same products as last week', onclick: fillPrev }, '↺ Fill from last week') : null),
    h('div', { class: 'xscroll' }, h('table', { class: 'schedit' }, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', { class: 'num' }, 'Schedule'),
      h('th', { title: 'Per bag for bagged veg, as Ricky sends them (the cost per kg comes from the bag size in Setup › Products); each for fruit' }, 'Cost (Ricky)'),
      h('th', { title: 'Per kg / each, excl. VAT, this week only' }, 'Selling price'), h('th', { class: 'num' }, 'Margin'))),
    h('tbody', {}, rows.map((r) => r.row)))),
    totalsLine,
    h('div', { class: 'pad', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
      h('span', { class: 'muted small' }, 'Costs per bag (veg) / each (fruit); prices per kg / each, excl. VAT. Schedule = the department\'s quantities, rounded per school.'),
      h('span', { class: 'spacer' }),
      both ? h('button', { onclick: () => { state.schPriceEdit = null; renderTabKeepScroll(); } }, 'Cancel') : null,
      h('button', { class: 'primary', onclick: (e) => save(e.target) }, 'Save')));
}

// Which Sage invoices this week needs: per contractor a goods invoice (if any goods) and a delivery invoice (if schools).
function schInvoiceNeeds(base, d) {
  const delSchools = schDeliverySchools(d);
  const cons = [...new Set([...d.invLines.map((l) => l.contractor_id), ...delSchools.keys()])].map((id) => base.contractor.get(id)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  let need = 0, done = 0;
  for (const c of cons) for (const kind of ['goods', 'delivery']) {
    if (kind === 'goods' && !d.invLines.some((l) => l.contractor_id === c.id && Number(l.quantity) > 0)) continue;
    if (kind === 'delivery' && !delSchools.get(c.id)) continue;
    need++; if (d.invoices.some((x) => x.contractor_id === c.id && x.kind === kind && (x.sage_quote_number || x.sage_number))) done++;
  }
  return { cons, delSchools, need, done };
}

// Step 3: the invoices to make in Sage per contractor, and their Sage numbers once made.
function schStepInvoices(base, d, s3, head, info) {
  const w = d.week, { cons, delSchools } = info;
  const inv = (cid, kind) => d.invoices.find((x) => x.contractor_id === cid && x.kind === kind) || {};
  const inputs = [];
  const mk = (c, kind, total) => {
    const x = inv(c.id, kind);
    const num = h('input', { value: x.sage_number || '', placeholder: 'Invoice no. (optional)', style: 'width:150px' });
    const date = h('input', { type: 'date', value: x.invoice_date || addDays(w.week_start, -4) });
    inputs.push({ c, kind, total, num, date, had: !!x.sage_number });
    const differs = x.sage_quote_number && x.quote_total != null && total != null && Math.abs(Number(x.quote_total) - total) > 0.005;
    return h('div', {},
      h('div', { class: 'schinvno' }, x.sage_quote_number
        ? [h('span', { class: 'badge green' }, '✓ Quote ' + x.sage_quote_number), h('span', { class: 'small muted' }, `${money(x.quote_total)} · ${schWhen(x.quoted_at, x.quoted_by)}`)]
        : x.sage_number ? h('span', { class: 'badge green' }, '✓ Invoice ' + x.sage_number) : h('span', { class: 'badge' }, 'not in Sage yet')),
      differs ? h('div', { class: 'small warntext' }, `The quote was ${money(x.quote_total)}; it is now ${money(total)} - send it again, or fix it in Sage.`) : null,
      h('div', { class: 'schinvno' }, num, date));
  };
  const cards = cons.map((c) => {
    const lines = d.invLines.filter((l) => l.contractor_id === c.id);
    const goods = lines.reduce((s, l) => s + Number(l.amount), 0), cost = lines.reduce((s, l) => s + Number(l.cost_amount || 0), 0);
    const nSch = delSchools.get(c.id) || 0, fee = c.delivery_fee != null ? Number(c.delivery_fee) : null;
    const needKinds = [lines.length ? 'goods' : null, nSch ? 'delivery' : null].filter(Boolean);
    const quoted = needKinds.filter((k) => inv(c.id, k).sage_quote_number || inv(c.id, k).sage_number);
    const all = needKinds.length && quoted.length === needKinds.length;
    const send = h('button', { class: all ? '' : 'primary', disabled: !w.prices_at || !c.sage_customer || !needKinds.length,
      title: !w.prices_at ? 'Confirm the selling prices first (step 2)' : '',
      onclick: (e) => schSendQuotes(w, c, all, e.target) }, all ? '↻ Send again as new quotes' : quoted.length ? '📤 Send the rest to Sage' : '📤 Send to Sage as quotes');
    return h('div', { class: 'schinv' }, h('div', { class: 'wtitle', style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, h('span', {}, c.name, h('span', { class: 'muted' }, ' · Sage customer: ', c.sage_customer || h('span', { class: 'warntext' }, 'not set (Setup › Contractors)'))), h('span', { class: 'spacer' }), send),
      h('div', { class: 'schinvgrid' },
        h('div', {}, h('div', { class: 'schinvhead' }, h('b', {}, 'Goods'), h('b', {}, money(goods))),
          h('div', { class: 'xscroll' }, h('table', { class: 'compact' }, h('thead', {}, h('tr', {}, h('th', {}, 'Description'), h('th', { class: 'num' }, 'Quantity'), h('th', { class: 'num' }, 'Excl. price'), h('th', { class: 'num' }, 'Excl. total'))),
            h('tbody', {}, lines.map((l) => h('tr', {}, h('td', {}, l.invoice_desc || l.product), h('td', { class: 'num' }, schNum(l.quantity)),
              h('td', { class: 'num' }, l.price != null ? money(l.price) : h('span', { class: 'warntext' }, 'no price')), h('td', { class: 'num' }, money(l.amount))))))),
          h('div', { class: 'small muted' }, 'VAT 0%', cost ? ` · profit ${money(goods - cost)} (${goods ? Math.round((goods - cost) / goods * 100) : 0}%)` : ''),
          lines.length ? mk(c, 'goods', goods) : null),
        h('div', {}, h('div', { class: 'schinvhead' }, h('b', {}, 'Delivery'), h('b', {}, fee == null ? '–' : money(nSch * fee))),
          h('div', {}, fee == null ? h('span', { class: 'warntext' }, `${schPlural(nSch, 'school')} – set ${conName(c)}'s delivery fee under Setup › Contractors`)
            : `${schPlural(nSch, 'school')} × ${money(fee)} per school`),
          nSch ? mk(c, 'delivery', fee == null ? null : nSch * fee) : null)));
  });
  const save = async (btn) => {
    btn.disabled = true;
    try {
      const up = inputs.filter((x) => x.num.value.trim()).map((x) => ({ week_id: w.id, contractor_id: x.c.id, kind: x.kind, sage_number: x.num.value.trim(), invoice_date: x.date.value || null, total: x.total }));
      if (up.length) await q(sb.from('school_invoices').upsert(up, { onConflict: 'week_id,contractor_id,kind' }));
      for (const x of inputs.filter((y) => !y.num.value.trim() && y.had)) await q(sb.from('school_invoices').update({ sage_number: null, invoice_date: null }).eq('week_id', w.id).eq('contractor_id', x.c.id).eq('kind', x.kind));
      toast('Invoice numbers saved'); renderTabKeepScroll();
    } catch (err) { fail(err); } finally { btn.disabled = false; }
  };
  return h('div', { class: 'panel', id: 'sch-step-inv' }, head(s3, h('button', { onclick: () => schPrintInvoices(base, d) }, '🖨 Invoice details')),
    !w.prices_at ? h('div', { class: 'pad warntext' }, 'Confirm this week\'s selling prices first (step 2, "Save selling prices"): only then can the quotes go to Sage.') : null,
    cons.length ? h('div', { class: 'pad' }, h('p', { class: 'muted', style: 'margin-top:0' },
      `On ${niceDate(addDays(w.week_start, -4))} or ${niceDate(addDays(w.week_start, -3))}: send each contractor's goods and delivery to Sage (Pyroca) as quotes, check or adjust them in Sage, then turn them into invoices there. Once every quote is in Sage the admin team can print (step 4). Invoice numbers are optional, for your records.`), cards,
      h('div', { style: 'display:flex;gap:8px;margin-top:10px' }, h('button', { onclick: (e) => save(e.target) }, 'Save invoice numbers')))
      : h('div', { class: 'empty' }, 'Nothing on the schedule this week.'));
}

// Step 3: the packing function makes the quotes in Sage. It gets no figures from here: the database hands out a one-time
// ticket (Schools access checked there) and the server reads the week's lines itself.
const SCH_QUOTES_LIVE = true;   // the packing function's schoolsQuotePush goes live after 12:00 on 5 Dec 2026
async function schSendQuotes(w, c, again, btn) {
  if (!SCH_QUOTES_LIVE) { dialog('Sage quotes', h('p', {}, 'Sending quotes to Sage switches on today (5 Dec) after 12:00, when the server update goes out (no server updates while Dispatch is busy in the mornings).'), [{ label: 'OK' }]); return; }
  if (again && !confirm(`${conName(c)}'s quotes for this week are already in Sage. Make NEW quotes anyway? (Delete or ignore the old ones in Sage.)`)) return;
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = 'Sending to Sage…';
  try {
    const ticket = await q(sb.rpc('school_quote_ticket', { p_week_id: w.id, p_contractor_id: c.id, p_again: !!again }));
    const res = await fetch(window.DFO_CONFIG.url + '/functions/v1/packing', { method: 'POST', body: JSON.stringify({ action: 'schoolsQuotePush', ticket }) });
    const r = await res.json().catch(() => ({ ok: false, error: 'The server did not answer properly (HTTP ' + res.status + ').' }));
    const kindTxt = (k) => (k === 'goods' ? 'Goods' : 'Delivery');
    if (!r.ok) {
      dialog('Sage quotes: ' + conName(c), h('p', { class: 'warntext' }, r.error || 'Failed'), [{ label: 'Close' }]);
    } else {
      const d = r.data || {};
      dialog('Sage quotes: ' + conName(c), h('div', {},
        (d.made || []).map((m) => h('p', {}, h('b', {}, `${kindTxt(m.kind)}: quote ${m.number}`), ` · ${money(m.total)}`, m.check ? h('div', { class: 'warntext' }, m.check) : null)),
        (d.skipped || []).map((x) => h('p', { class: 'muted' }, `${kindTxt(x.kind)}: not sent again, ${x.reason}.`)),
        (d.made || []).length ? h('p', { class: 'muted' }, `In Sage (Pyroca) under Customers › Quotes, customer ${d.customer}. Check them, adjust if needed, then turn them into invoices.`) : null),
      [{ label: 'OK', class: 'primary' }]);
    }
  } catch (err) { fail(err); } finally { btn.disabled = false; btn.textContent = label; renderTabKeepScroll(); }
}

// Step 4: what the admin team prints, per route.
function schStepPrint(base, d, s4, head, released) {
  const groups = schByRoute(base, d);
  const w = d.week;
  const prnt = (kind, gs, list) => { if (kind === 'drivers') schPrintDrivers(base, d, gs); else schPrintNotes(base, d, list); schMark(w.id, kind === 'drivers' ? 'drivers' : 'pods').then(() => setTimeout(renderTabKeepScroll, 1500)); };
  const changedBy = (g) => new Set(d.lines.filter((l) => l.changed && g.list.some((v) => v.school && v.school.id === l.school_id)).map((l) => l.school_id)).size;
  const routed = groups.filter((g) => g.route);
  return h('div', { class: 'panel', id: 'sch-step-print' }, head(s4),
    released == null ? null : h('div', { class: 'pad small ' + (released ? 'muted' : 'warntext'), style: 'padding-bottom:0' }, released
      ? '✓ Released: the admin team (print-only users) can print this week.'
      : 'Not released yet: the admin team can print this week once the selling prices are confirmed (step 2) and every quote is in Sage (step 3).'),
    h('div', { class: 'pad', style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
      h('button', { class: 'primary', onclick: () => prnt('drivers', routed) }, '🚚 All driver delivery schedules'),
      h('button', { class: 'primary', onclick: () => prnt('pods', null, routed.flatMap((g) => g.list)) }, '📄 All PODs for signature'),
      h('button', { onclick: () => schPrintPacking(base, d) }, '📦 Packing list'),
      canSchools() ? h('span', { class: 'muted small' }, 'Swaps and shortages print on both: put them in first (tap a school under "Schools this week").') : null),
    h('div', { class: 'xscroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Day'), h('th', {}, 'Route'), h('th', { class: 'hide-sm' }, 'Driver'), h('th', { class: 'num' }, 'Schools'), h('th', { class: 'num' }, 'Swaps'), h('th', {}, 'Print'))),
      h('tbody', {}, groups.map((g) => {
        const date = g.route ? schDeliveryDate(w.week_start, g.route) : null, ch = changedBy(g);
        return h('tr', {}, h('td', {}, date ? niceDate(date) : '–'), h('td', {}, g.route ? g.route.name : h('span', { class: 'warntext' }, 'No route: give these schools a route under Setup › Schools')),
          h('td', { class: 'hide-sm' }, g.route ? g.route.driver || '' : ''), h('td', { class: 'num' }, g.list.length), h('td', { class: 'num' + (ch ? ' warntext' : '') }, ch || '–'),
          h('td', { style: 'white-space:nowrap' }, g.route ? [h('button', { onclick: () => prnt('drivers', [g]) }, '🚚 Schedule'), ' ', h('button', { onclick: () => prnt('pods', null, g.list) }, '📄 PODs')] : null));
      })))));
}

// Below the steps: the schools of the week per route (swaps / shortages, signed PODs back).
function schWeekSchools(base, d, inWeek, cats, wp) {
  const w = d.week;
  const signed = inWeek.filter((v) => { const p = d.proofBy.get(v.school.id); return p && p.photo_path; }).length;
  const changes = d.lines.filter((l) => l.changed);
  const changedSchools = new Set(changes.map((l) => l.school_id)).size;
  const learners = inWeek.reduce((s, v) => s + (v.sc.learners || 0), 0);
  const tiles = h('div', { class: 'tiles' },
    tile('Schools', schNum(inWeek.length), () => schSchoolsDialog(base, d, 'Schools this week', inWeek)),
    tile('Learners', schNum(learners), () => schSchoolsDialog(base, d, 'Learners per school', inWeek)),
    tile('Swaps / shortages', schNum(changedSchools), () => schChangesDialog(base, d, changes)),
    tile('Signed PODs back', `${signed} / ${inWeek.length}`, () => schProofDialog(base, d, inWeek), signed < inWeek.length && w.week_start < isoToday() ? 'warn' : ''));
  const colName = (c) => { const x = wp.get(c); const p = x && base.product.get(x.product_id); return p ? p.name + (p.bag_size ? ' (bags)' : '') : SCH_CATS.find((k) => k[0] === c)[1]; };
  const panels = schByRoute(base, d).map((g) => {
    const date = g.route ? schDeliveryDate(w.week_start, g.route) : null;
    const tot = {};
    const ch = g.list.filter((v) => v.lines.some((l) => l.changed)).length;
    const back = g.list.filter((v) => { const p = d.proofBy.get(v.school.id); return p && p.photo_path; }).length;
    const key = 'r' + (g.route ? g.route.id : 0);
    state.schOpen = state.schOpen || new Set();
    const det = h('details', { class: 'panel', open: state.schOpen.has(key) || null, ontoggle: (e) => { if (e.target.open) state.schOpen.add(key); else state.schOpen.delete(key); } },
      h('summary', { class: 'head', style: 'cursor:pointer' }, g.route ? `${SCH_DAYS[g.route.weekday]} · ${g.route.name}` : 'No route',
        h('span', { class: 'muted' }, [date ? niceDate(date) : '', g.route && g.route.driver ? g.route.driver : '', schPlural(g.list.length, 'school'), ch ? `${ch} with swaps` : '', `${back} POD${back === 1 ? '' : 's'} back`].filter(Boolean).join(' · '))),
      h('div', { class: 'xscroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', { class: 'num' }, 'Stop'), h('th', {}, 'School'), h('th', { class: 'hide-sm' }, 'Contractor'),
        h('th', { class: 'num hide-sm' }, 'Learners'), cats.map(([c]) => h('th', { class: 'num' }, colName(c))), h('th', {}, 'Swaps / shortages'), h('th', {}, 'Signed POD'))),
      h('tbody', {}, g.list.map((v) => {
        const p = d.proofBy.get(v.school.id);
        const extra = v.lines.filter((l) => l.changed);
        return h('tr', { class: 'click', onclick: () => schSchoolWeek(base, d, v) },
          h('td', { class: 'num' }, v.school.stop ?? '–'), h('td', {}, v.school.name, !v.sc ? h('span', { class: 'badge manual' }, 'not on the schedule') : null),
          h('td', { class: 'hide-sm' }, conName(base.contractor.get(v.sc ? v.sc.contractor_id : v.school.contractor_id))),
          h('td', { class: 'num hide-sm' }, v.sc ? schNum(v.sc.learners) : ''),
          cats.map(([c]) => {
            const x = wp.get(c);
            const l = x && v.lines.find((y) => y.product_id === x.product_id);
            if (l) tot[c] = (tot[c] || 0) + Number(l.bags != null ? l.bags : l.quantity);
            return h('td', { class: 'num' + (l && l.changed ? ' warntext' : '') }, l ? schShortQty(l) : '–');
          }),
          h('td', {}, extra.length ? extra.map((l) => h('div', { class: 'small warntext' }, `${l.product}: ${schQty(l)}`)) : h('span', { class: 'muted' }, '')),
          h('td', {}, p && p.photo_path ? h('span', { class: 'badge green' }, '✓ back') : p && p.delivered ? h('span', { class: 'badge' }, 'delivered') : h('span', { class: 'muted' }, '–')));
      })),
      h('tfoot', {}, h('tr', {}, h('th', {}), h('th', {}, 'Total'), h('th', { class: 'hide-sm' }), h('th', { class: 'num hide-sm' }, schNum(g.list.reduce((s, v) => s + (v.sc ? v.sc.learners || 0 : 0), 0))),
        cats.map(([c]) => h('th', { class: 'num' }, schNum(tot[c] || 0))), h('th', {}), h('th', {}))))));
    return det;
  });
  return [h('h2', { class: 'schh2' }, 'Schools this week', h('span', { class: 'muted small' }, ' · tap a route, then a school, for swaps, shortages and the signed POD')), tiles, ...panels];
}

// Schools per contractor that get a delivery this week (for the delivery invoice).
function schDeliverySchools(d) {
  const m = new Map();
  for (const v of d.bySchool.values()) {
    if (!v.sc) continue;
    if (!(Number(v.sc.fruit) + Number(v.sc.green) + Number(v.sc.yellow) + Number(v.sc.carrots) + Number(v.sc.onions) > 0)) continue;
    m.set(v.sc.contractor_id, (m.get(v.sc.contractor_id) || 0) + 1);
  }
  return m;
}

function schSchoolsDialog(base, d, title, list) {
  const sorted = [...list].sort((a, b) => a.school.name.localeCompare(b.school.name));
  const dlg = dialog(title, h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'School'), h('th', {}, 'Contractor'), h('th', {}, 'Type'), h('th', { class: 'num' }, 'Learners'), h('th', {}, 'Route'))),
    h('tbody', {}, sorted.map((v) => h('tr', { class: 'click', onclick: () => { dlg.close(); schSchoolWeek(base, d, v); } }, h('td', {}, v.school.name),
      h('td', {}, conName(base.contractor.get(v.sc.contractor_id))), h('td', {}, v.school.phase || ''), h('td', { class: 'num' }, schNum(v.sc.learners)),
      h('td', {}, (base.route.get(v.school.route_id) || {}).name || '–')))),
    h('tfoot', {}, h('tr', {}, h('th', {}, `${sorted.length} schools`), h('th', {}), h('th', {}), h('th', { class: 'num' }, schNum(sorted.reduce((s, v) => s + (v.sc.learners || 0), 0))), h('th', {}))))),
  [{ label: 'Close' }]);
  dlg.classList.add('wide');
}

function schChangesDialog(base, d, changes) {
  const dlg = dialog('Swaps and shortages this week', changes.length ? h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'School'), h('th', {}, 'Product'), h('th', {}, 'Planned'), h('th', {}, 'Delivering'), h('th', {}, 'Note'))),
    h('tbody', {}, changes.map((l) => { const v = d.bySchool.get(l.school_id);
      return h('tr', { class: 'click', onclick: () => { dlg.close(); schSchoolWeek(base, d, v); } }, h('td', {}, v.school.name), h('td', {}, l.product),
        h('td', {}, l.planned_qty != null ? schQty({ quantity: l.planned_qty, bags: l.planned_bags, unit: l.unit }) : 'not planned'), h('td', { class: 'warntext' }, schQty(l)), h('td', {}, l.note || '')); }))))
    : h('p', { class: 'muted' }, 'No changes this week. Tap a school to enter a swap or shortage.'), [{ label: 'Close' }]);
  dlg.classList.add('wide');
}

function schProofDialog(base, d, inWeek) {
  const rows = [...inWeek].sort((a, b) => a.school.name.localeCompare(b.school.name));
  const dlg = dialog('Signed delivery notes', h('div', { class: 'dlist' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'School'), h('th', {}, 'Route'), h('th', {}, 'Status'))),
    h('tbody', {}, rows.map((v) => { const p = d.proofBy.get(v.school.id);
      return h('tr', { class: 'click', onclick: () => { dlg.close(); schSchoolWeek(base, d, v); } }, h('td', {}, v.school.name), h('td', {}, (base.route.get(v.school.route_id) || {}).name || '–'),
        h('td', {}, p && p.photo_path ? h('span', { class: 'badge green' }, '✓ signed note back') : p && p.delivered ? h('span', { class: 'badge' }, 'delivered, no photo yet') : h('span', { class: 'warntext' }, 'not back'))); })))),
  [{ label: 'Close' }]);
  dlg.classList.add('wide');
}

// One school in the week: what goes, swaps, signed note.
function schSchoolWeek(base, d, v) {
  const s = v.school, w = d.week, route = base.route.get(s.route_id);
  const date = schDeliveryDate(w.week_start, route);
  const proof = d.proofBy.get(s.id) || {};
  const rows = v.lines.map((l) => {
    const p = base.product.get(l.product_id) || {};
    const inp = h('input', { type: 'number', min: 0, step: p.bag_size ? '1' : '0.01', style: 'width:90px',
      value: p.bag_size ? (l.bags ?? 0) : Number(l.quantity) });
    const note = h('input', { value: l.note || '', placeholder: 'note', style: 'width:100%' });
    return { l, p, inp, note };
  });
  const tbody = h('tbody');
  const draw = () => tbody.replaceChildren(...rows.map((r) => h('tr', {}, h('td', {}, r.l.product || r.p.name),
    h('td', { class: 'muted' }, r.l.planned_qty != null ? schQty({ quantity: r.l.planned_qty, bags: r.l.planned_bags, unit: r.l.unit }) : 'extra'),
    h('td', {}, r.inp, ' ', r.p.bag_size ? `bags of ${schNum(r.p.bag_size)} ${r.p.unit === 'each' ? '' : 'kg'}` : (r.p.unit === 'each' ? 'each' : 'kg')),
    h('td', {}, r.note))));
  draw();
  const addSel = h('select', {}, h('option', { value: '' }, '+ Add a product (swap)'),
    base.products.filter((p) => p.active && !rows.some((r) => r.p.id === p.id)).map((p) => h('option', { value: p.id }, p.name)));
  addSel.addEventListener('change', () => {
    const p = base.product.get(Number(addSel.value)); if (!p) return;
    rows.push({ l: { product_id: p.id, product: p.name, unit: p.unit, planned_qty: null, quantity: 0, bags: null }, p,
      inp: h('input', { type: 'number', min: 0, step: p.bag_size ? '1' : '0.01', style: 'width:90px', value: '' }),
      note: h('input', { value: '', placeholder: 'note', style: 'width:100%' }) });
    addSel.querySelector(`option[value="${p.id}"]`).remove(); addSel.value = ''; draw();
  });
  const delivered = h('input', { type: 'checkbox', checked: !!proof.delivered });
  const recBy = h('input', { value: proof.received_by || '', placeholder: 'name on the note' });
  const pnote = h('input', { value: proof.note || '' });
  const file = h('input', { type: 'file', accept: 'image/*,application/pdf', capture: 'environment' });
  const photoBox = h('div', { class: 'muted' }, proof.photo_path ? 'Loading photo…' : 'No photo yet.');
  if (proof.photo_path) schShowFile(photoBox, proof.photo_path);

  const body = h('div', {},
    h('div', { class: 'winfo' },
      h('div', {}, h('b', {}, s.name), ` · EMIS ${s.emis} · ${s.phase || ''} · ${schNum(v.sc ? v.sc.learners : s.learners)} learners`),
      h('div', { class: 'muted' }, conName(base.contractor.get(v.sc ? v.sc.contractor_id : s.contractor_id)), ' · ',
        route ? `${route.name}, stop ${s.stop ?? '?'} · ${niceDate(date)}` : 'no route yet', s.address ? ' · ' + s.address : ''),
      s.map_url ? h('a', { href: s.map_url, target: '_blank', rel: 'noopener' }, 'Map') : null),
    h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'What goes (change a number for a swap or shortage)'),
      h('div', { class: 'xscroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', {}, 'Schedule'), h('th', {}, 'Delivering'), h('th', {}, 'Note'))), tbody)), h('div', { style: 'margin-top:8px' }, addSel)),
    h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Signed delivery note'),
      h('label', { class: 'muted' }, delivered, ' delivered'), h('div', { class: 'grid2', style: 'margin-top:8px' }, field('Received by', recBy), field('Note', pnote)),
      h('div', { style: 'margin-top:8px' }, field(proof.photo_path ? 'Replace the photo / scan' : 'Photo or scan of the signed note', file)), photoBox));

  const dlg = dialog(s.name, body, [
    { label: 'Close' },
    { label: '📄 Delivery note', run: () => { schPrintNotes(base, d, [v]); return false; } },
    { label: 'Save', class: 'primary', run: async () => {
      // Swaps: a row equal to the plan with no note is not a change.
      const ups = [], dels = [];
      for (const r of rows) {
        const n = r.inp.value === '' ? 0 : Number(r.inp.value);
        if (n < 0) throw new Error('Quantities cannot be negative');
        const qty = r.p.bag_size ? n * Number(r.p.bag_size) : n;
        const same = r.l.planned_qty != null && (r.p.bag_size ? n === Number(r.l.planned_bags) : qty === Number(r.l.planned_qty));
        if (same && !r.note.value.trim()) dels.push(r.p.id);
        else if (r.l.planned_qty == null && qty === 0) dels.push(r.p.id);
        else ups.push({ week_id: w.id, school_id: s.id, product_id: r.p.id, quantity: same ? Number(r.l.planned_qty) : qty, note: r.note.value.trim() || null });
      }
      if (dels.length) await q(sb.from('school_changes').delete().eq('week_id', w.id).eq('school_id', s.id).in('product_id', dels));
      if (ups.length) await q(sb.from('school_changes').upsert(ups, { onConflict: 'week_id,school_id,product_id' }));
      let photo = proof.photo_path || null;
      if (file.files[0]) {
        photo = await schUpload(file.files[0], `proof/${w.week_start}/${s.id}-${Date.now()}`);
        if (proof.photo_path) sb.storage.from('schools').remove([proof.photo_path]).catch(() => {});
      }
      await q(sb.from('school_proof').upsert({ week_id: w.id, school_id: s.id, delivered: delivered.checked || !!photo, received_by: recBy.value.trim() || null,
        note: pnote.value.trim() || null, photo_path: photo, updated_at: new Date().toISOString() }, { onConflict: 'week_id,school_id' }));
      toast('Saved'); renderTabKeepScroll();
    } }]);
  dlg.classList.add('wide');
}

// Photos are made smaller before upload (a phone photo is 3-6 MB); PDFs go as they are.
async function schUpload(f, pathNoExt) {
  let blob = f, ext = (f.name.split('.').pop() || 'bin').toLowerCase();
  if (f.type.startsWith('image/') && window.createImageBitmap) {
    try {
      const bmp = await createImageBitmap(f);
      const k = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
      cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
      blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.82)); ext = 'jpg';
    } catch (e) { blob = f; }
  }
  const path = `${pathNoExt}.${ext}`;
  await q(sb.storage.from('schools').upload(path, blob, { contentType: blob.type || f.type || 'application/octet-stream', upsert: true }));
  return path;
}
// A letterhead logo is kept in the contractor row itself (a small data URL), so every printout has it at once.
async function schLogoData(f) {
  if (!f.type.startsWith('image/')) throw new Error('The logo must be a picture (PNG or JPG)');
  const bmp = await createImageBitmap(f);
  const k = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
  const g = cv.getContext('2d');
  const png = /png|gif|svg|webp/.test(f.type);
  if (!png) { g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); }
  g.drawImage(bmp, 0, 0, cv.width, cv.height);
  let d = cv.toDataURL(png ? 'image/png' : 'image/jpeg', 0.9);
  if (d.length > 590000) d = cv.toDataURL('image/jpeg', 0.8);
  if (d.length > 590000) throw new Error('That logo is too big; use a smaller picture');
  return d;
}
async function schSignedUrl(path) {
  if (!path) return null;
  schSignedUrl.cache = schSignedUrl.cache || new Map();
  const hit = schSignedUrl.cache.get(path);
  if (hit && hit.until > Date.now()) return hit.url;
  const r = await q(sb.storage.from('schools').createSignedUrl(path, 3600));
  schSignedUrl.cache.set(path, { url: r.signedUrl, until: Date.now() + 50 * 60000 });
  return r.signedUrl;
}
async function schShowFile(box, path) {
  try {
    const url = await schSignedUrl(path);
    box.replaceChildren(/\.pdf$/i.test(path) ? h('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open the scan (PDF)')
      : h('a', { href: url, target: '_blank', rel: 'noopener' }, h('img', { src: url, alt: 'Signed delivery note', style: 'max-width:100%;max-height:320px;border:1px solid var(--line);border-radius:6px;margin-top:8px' })));
  } catch (err) { box.textContent = 'Could not load the photo: ' + (err.message || err); }
}

// ------------------------------------------------------------------------------------------------
// Printouts (rendered into #printdoc; everything else is hidden while printing)
// ------------------------------------------------------------------------------------------------
async function schPrint(pages, title) {
  document.getElementById('printdoc')?.remove();
  const box = h('div', { id: 'printdoc' }, pages);
  document.body.append(box); document.body.classList.add('printing-doc');
  await Promise.all([...box.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((res) => { img.onload = res; img.onerror = res; }))));
  // Pages are fixed A4 boxes: lay them out off screen and tighten any page whose content does not fit.
  box.classList.add('pp-measure');
  const over = (p) => p.scrollHeight > p.clientHeight + 2 || [...p.querySelectorAll('.pp-grow')].some((g) => g.scrollHeight > g.clientHeight + 2);
  for (const p of box.querySelectorAll('.pp')) for (const k of ['pp-dense', 'pp-denser', 'pp-densest']) { if (!over(p)) break; p.classList.add(k); }
  box.classList.remove('pp-measure');
  const old = document.title; document.title = title || old;
  const done = () => { document.body.classList.remove('printing-doc'); box.remove(); document.title = old; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 50);
}

// Every printout is a full A4 page (210 x 297 mm, our own margins; the browser's date / title / address / page number are
// switched off by @page margin 0). Pages: .pp > header, body (.pp-grow takes the spare space), footer.
const ppCap = (t) => h('div', { class: 'pp-cap' }, t);
const ppKv = (k, v) => h('div', { class: 'pp-kv' }, h('span', {}, k), h('b', {}, v == null || v === '' ? '–' : v));
async function schLogoSrc(c) { return c.logo_data || (c.logo_path ? await schSignedUrl(c.logo_path).catch(() => null) : null); }

async function schLetterhead(c) {
  const logo = await schLogoSrc(c);
  const ids = [c.reg_no ? 'Reg. ' + c.reg_no : null, c.vat_no ? 'VAT ' + c.vat_no : null, c.csd_no ? 'CSD ' + c.csd_no : null, c.bbbee_no ? 'B-BBEE ' + c.bbbee_no : null].filter(Boolean);
  return h('div', { class: 'pp-head' },
    h('div', { class: 'pp-logo' }, logo ? h('img', { src: logo, alt: '' }) : h('div', { class: 'pp-logoname' }, c.name || '')),
    h('div', { class: 'pp-from' }, h('div', { class: 'pp-fromname' }, c.name || ''),
      c.address ? h('div', {}, c.address.split('\n').join(', ')) : null,
      h('div', {}, [c.contact_person, c.phone].filter(Boolean).join(' · ')), c.email ? h('div', {}, c.email) : null,
      ids.length ? h('div', { class: 'pp-ids' }, ids.join('  ·  ')) : null));
}

async function schPrintNotes(base, d, list) {
  const w = d.week, heads = new Map();
  const pages = [];
  for (const v of list) {
    const c = base.contractor.get(v.sc ? v.sc.contractor_id : v.school.contractor_id) || { name: '' };
    if (!heads.has(c.id)) heads.set(c.id, await schLetterhead(c));
    const route = base.route.get(v.school.route_id);
    const date = schDeliveryDate(w.week_start, route);
    const lines = v.lines.filter((l) => Number(l.quantity) > 0);
    const notes = v.lines.filter((l) => l.changed).map((l) => `${l.product}: ${l.planned_qty != null ? 'scheduled ' + schQty({ quantity: l.planned_qty, bags: l.planned_bags, unit: l.unit }) + ', ' : ''}delivered ${schQty(l)}${l.note ? ' (' + l.note + ')' : ''}`);
    const learners = v.sc ? v.sc.learners : v.school.learners;
    pages.push(h('section', { class: 'pp' }, heads.get(c.id).cloneNode(true),
      h('div', { class: 'pp-titlebar' }, h('div', { class: 'pp-title' }, 'Delivery note'),
        h('div', { class: 'pp-meta' }, ppKv('Delivery date', date ? niceDate(date) : 'Week of ' + niceDate(w.week_start)), ppKv('Week', w.week_no || ''),
          ppKv('Route', route ? `${route.name} · stop ${v.school.stop ?? '–'}` : ''))),
      h('div', { class: 'pp-cards' },
        h('div', { class: 'pp-card' }, ppCap('Deliver to'), h('div', { class: 'pp-big' }, v.school.name), h('div', {}, v.school.address || ''),
          h('div', { class: 'pp-row' }, ppKv('EMIS', String(v.school.emis)), ppKv('Learners', schNum(learners)), ppKv('Type', v.school.phase || ''))),
        h('div', { class: 'pp-card' }, ppCap('On behalf of'), h('div', { class: 'pp-big' }, DEPT_NAME), h('div', {}, DEPT_ADDRESS),
          h('div', { class: 'pp-muted' }, 'National School Nutrition Programme'))),
      h('table', { class: 'pp-table pp-lines' }, h('thead', {}, h('tr', {}, h('th', { class: 'c' }, '#'), h('th', {}, 'Product'), h('th', { class: 'c' }, 'Unit'),
        h('th', { class: 'r' }, 'Quantity'), h('th', { class: 'r' }, 'Bags / packs'), h('th', { class: 'c', style: 'width:26mm' }, 'Received ✓'))),
      h('tbody', {}, lines.map((l, i) => h('tr', {}, h('td', { class: 'c' }, i + 1), h('td', {}, h('b', {}, l.product), l.changed ? h('span', { class: 'pp-flag' }, ' changed') : null),
        h('td', { class: 'c' }, l.unit === 'each' ? 'each' : 'kg'), h('td', { class: 'r num-big' }, schNum(l.quantity)), h('td', { class: 'r num-big' }, l.bags != null ? schNum(l.bags) : '–'), h('td', {}))))),
      h('div', { class: 'pp-box pp-grow' }, ppCap('Comments'), notes.length ? h('div', {}, notes.join('; ')) : null, h('div', { class: 'pp-ruled' })),
      h('div', { class: 'pp-sign' },
        h('div', { class: 'pp-box' }, ppCap('Received in good condition by the school'),
          ['Name', 'Designation', 'Signature', 'Date & time'].map((k) => h('div', { class: 'pp-field' }, h('span', {}, k)))),
        h('div', { class: 'pp-box pp-stamp' }, ppCap('School stamp'))),
      h('div', { class: 'pp-box pp-driver' }, ppCap('Delivered by'), h('div', { class: 'pp-fields2' }, ['Driver', 'Signature'].map((k) => h('div', { class: 'pp-field' }, h('span', {}, k))))),
      h('div', { class: 'pp-foot' }, h('span', {}, `${c.name || ''} · Delivery note`), h('span', {}, `Week ${w.week_no || ''} · EMIS ${v.school.emis}`))));
  }
  if (!pages.length) { toast('No schools to print', true); return; }
  schPrint(pages, `PODs ${w.label || w.week_start}`);
}

function schDriverCols(base, d) {
  const wp = new Map(d.wprods.map((x) => [x.category, x]));
  // Always all five items (Shane, 5 Dec 2026): a week without fruit shows Fruit with 0s, so the drivers see it is on purpose.
  return SCH_CATS.map(([c, label]) => { const x = wp.get(c); const p = x && base.product.get(x.product_id);
    return p ? { c, id: p.id, label: p.name, unit: p.bag_size ? 'bags' : p.unit === 'each' ? 'each' : 'kg' } : { c, id: null, label, unit: c === 'fruit' ? 'each' : 'bags' }; });
}
const ppDate = (w) => `Week ${w.week_no || ''} · ${niceDate(w.week_start)} – ${niceDate(addDays(w.week_start, 4))}`;
const ppPlain = (title, sub, right) => h('div', { class: 'pp-head pp-plain' }, h('div', {}, h('div', { class: 'pp-kicker' }, 'Daily Fruit · Schools'), h('div', { class: 'pp-title' }, title), sub ? h('div', { class: 'pp-sub' }, sub) : null),
  h('div', { class: 'pp-meta' }, right));

function schPrintDrivers(base, d, groups) {
  const w = d.week, cols = schDriverCols(base, d);
  const pages = groups.map((g) => {
    const tot = new Map();
    const date = schDeliveryDate(w.week_start, g.route);
    const rows = g.list.map((v) => {
      const other = v.lines.filter((l) => (l.changed && !cols.some((x) => x.id === l.product_id)) && Number(l.quantity) > 0);
      return h('tr', {}, h('td', { class: 'c num-big' }, v.school.stop ?? ''), h('td', {}, h('b', {}, v.school.name), h('div', { class: 'pp-small' }, v.school.address || '')),
        cols.map((x) => { const l = x.id != null ? v.lines.find((y) => y.product_id === x.id) : null; const n = l ? Number(l.bags != null ? l.bags : l.quantity) : 0;
          tot.set(x.c, (tot.get(x.c) || 0) + n); return h('td', { class: 'r num-big' + (l && l.changed ? ' pp-changed' : '') }, schNum(n)); }),
        h('td', { class: 'pp-small' }, other.map((l) => `${l.product} ${schQty(l)}`).join('; ')), h('td'), h('td'));
    });
    return h('section', { class: 'pp pp-land' },
      ppPlain(`Delivery schedule · ${g.route.name}`, date ? niceDate(date) : SCH_DAYS[g.route.weekday], [ppKv('Week', w.week_no || ''), ppKv('Drivers', g.route.driver || ''), ppKv('Schools', g.list.length)]),
      h('div', { class: 'pp-grow pp-tablewrap' }, h('table', { class: 'pp-table pp-fill pp-fixed' },
        h('colgroup', {}, h('col', { style: 'width:10mm' }), h('col'), cols.map(() => h('col', { style: `width:${18}mm` })), h('col', { style: 'width:28mm' }), h('col', { style: 'width:14mm' }), h('col', { style: 'width:36mm' })),
        h('thead', {}, h('tr', {}, h('th', { class: 'c' }, '#'), h('th', {}, 'School'), cols.map((x) => h('th', { class: 'r' }, x.label, h('div', { class: 'pp-unit' }, x.unit))),
          h('th', {}, 'Other'), h('th', {}, 'Time'), h('th', {}, 'Signature'))),
        h('tbody', {}, rows),
        h('tfoot', {}, h('tr', {}, h('td'), h('td', {}, 'Total'), cols.map((x) => h('td', { class: 'r' }, schNum(tot.get(x.c) || 0))), h('td'), h('td'), h('td'))))),
      h('div', { class: 'pp-sign2' }, ['Loaded by', 'Checked by', 'Driver'].map((k) => h('div', { class: 'pp-field' }, h('span', {}, k)))),
      h('div', { class: 'pp-foot' }, h('span', {}, g.route.map_url ? 'Route map: ' + g.route.map_url : ''), h('span', {}, 'Shaded = changed from the schedule (swap or shortage)')));
  });
  if (!pages.length) { toast('No routes to print', true); return; }
  schPrint(pages, `Driver delivery schedules ${w.label || w.week_start}`);
}

function schPrintPacking(base, d) {
  const w = d.week;
  const groups = schByRoute(base, d);
  const days = [...new Set(groups.map((g) => (g.route ? g.route.weekday : 0)))].sort((a, b) => (a || 9) - (b || 9));
  const pages = days.map((day) => {
    const gs = groups.filter((g) => (g.route ? g.route.weekday : 0) === day);
    const prods = new Map();
    for (const g of gs) for (const v of g.list) for (const l of v.lines) {
      if (!(Number(l.quantity) > 0)) continue;
      if (!prods.has(l.product_id)) prods.set(l.product_id, { name: l.product, unit: l.unit, bagged: l.bags != null, bagSize: l.bag_size, ord: l.ord, total: 0, bags: 0, by: new Map() });
      const p = prods.get(l.product_id);
      p.total += Number(l.quantity); p.bags += Number(l.bags || 0);
      const k = g.route ? g.route.id : 0; p.by.set(k, (p.by.get(k) || 0) + Number(l.bags != null ? l.bags : l.quantity));
    }
    const list = [...prods.values()].sort((a, b) => a.ord - b.ord || a.name.localeCompare(b.name));
    const schools = gs.reduce((s, g) => s + g.list.length, 0);
    const date = day ? addDays(w.week_start, day - 1) : null;
    return h('section', { class: 'pp' }, ppPlain('Packing list', day ? niceDate(date) : 'Schools without a route', [ppKv('Week', w.week_no || ''), ppKv('Routes', gs.length), ppKv('Schools', schools)]),
      h('div', { class: 'pp-section' }, 'Total to pack'),
      h('table', { class: 'pp-table pp-lines' }, h('thead', {}, h('tr', {}, h('th', {}, 'Product'), h('th', { class: 'r' }, 'Bags / packs'), h('th', { class: 'r' }, 'Total'), h('th', { class: 'c', style: 'width:24mm' }, 'Packed ✓'))),
        h('tbody', {}, list.map((p) => h('tr', {}, h('td', {}, h('b', {}, p.name), p.bagSize ? h('span', { class: 'pp-muted' }, ` · bags of ${schNum(p.bagSize)} ${p.unit === 'each' ? '' : 'kg'}`) : null),
          h('td', { class: 'r num-big' }, p.bagged ? schNum(p.bags) : '–'), h('td', { class: 'r num-big' }, schNum(p.total) + (p.unit === 'each' ? '' : ' kg')), h('td'))))),
      h('div', { class: 'pp-section' }, 'Per route (bags, or each / kg where not bagged)'),
      h('table', { class: 'pp-table pp-lines' }, h('thead', {}, h('tr', {}, h('th', {}, 'Route'), h('th', { class: 'r' }, 'Schools'), list.map((p) => h('th', { class: 'r' }, p.name)), h('th', { class: 'c', style: 'width:22mm' }, 'Loaded ✓'))),
        h('tbody', {}, gs.map((g) => h('tr', {}, h('td', {}, h('b', {}, g.route ? g.route.name : 'No route'), g.route && g.route.driver ? h('div', { class: 'pp-small' }, g.route.driver) : null),
          h('td', { class: 'r' }, g.list.length), list.map((p) => h('td', { class: 'r num-big' }, schNum(p.by.get(g.route ? g.route.id : 0) || 0))), h('td'))))),
      h('div', { class: 'pp-box pp-grow' }, ppCap('Notes: shortages, substitutes, stock left over'), h('div', { class: 'pp-ruled' })),
      h('div', { class: 'pp-sign2' }, ['Packed by', 'Checked by', 'Date & time'].map((k) => h('div', { class: 'pp-field' }, h('span', {}, k)))),
      h('div', { class: 'pp-foot' }, h('span', {}, 'Whole bags per school, rounded to the nearest (at least 1). Swaps and shortages included.'), h('span', {}, ppDate(w))));
  });
  if (!pages.length) { toast('Nothing to pack this week', true); return; }
  schPrint(pages, `Packing list ${w.label || w.week_start}`);
}

function schPrintInvoices(base, d) {
  const w = d.week, delSchools = schDeliverySchools(d);
  const cons = [...new Set([...d.invLines.map((l) => l.contractor_id), ...delSchools.keys()])].map((id) => base.contractor.get(id)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  const pages = cons.map((c) => {
    const lines = d.invLines.filter((l) => l.contractor_id === c.id);
    const goods = lines.reduce((s, l) => s + Number(l.amount), 0), n = delSchools.get(c.id) || 0;
    const fee = c.delivery_fee != null ? Number(c.delivery_fee) : null;
    const inv = (kind) => (d.invoices.find((x) => x.contractor_id === c.id && x.kind === kind) || {}).sage_number || '';
    return h('section', { class: 'pp' }, ppPlain('Invoice details', 'For capturing in Sage (Pyroca) · not a tax invoice', [ppKv('Week', w.week_no || ''), ppKv('Invoice date', niceDate(addDays(w.week_start, -4))), ppKv('Delivery week', w.label || niceDate(w.week_start))]),
      h('div', { class: 'pp-cards' }, h('div', { class: 'pp-card' }, ppCap('Customer'), h('div', { class: 'pp-big' }, c.sage_customer || c.name), h('div', {}, c.name),
        c.vat_no ? h('div', {}, 'VAT ' + c.vat_no) : null, c.address ? h('div', {}, c.address.split('\n').join(', ')) : null),
      h('div', { class: 'pp-card' }, ppCap('Summary'), ppKv('Goods', money(goods)), ppKv('Delivery', fee == null ? 'fee not set' : money(n * fee)), ppKv('Schools', n),
        ppKv('Sage invoices', [inv('goods'), inv('delivery')].filter(Boolean).join(' / ') || 'not recorded yet'))),
      h('div', { class: 'pp-section' }, 'Goods invoice'),
      h('table', { class: 'pp-table pp-lines' }, h('thead', {}, h('tr', {}, h('th', {}, 'Description'), h('th', { class: 'r' }, 'Quantity'), h('th', { class: 'r' }, 'Excl. price'), h('th', { class: 'r' }, 'VAT'), h('th', { class: 'r' }, 'Excl. total'))),
        h('tbody', {}, lines.map((l) => h('tr', {}, h('td', {}, h('b', {}, l.invoice_desc || l.product)), h('td', { class: 'r' }, schNum(l.quantity)), h('td', { class: 'r' }, money(l.price)), h('td', { class: 'r' }, '0%'), h('td', { class: 'r' }, money(l.amount))))),
        h('tfoot', {}, h('tr', {}, h('td', { colspan: 4 }, 'Total'), h('td', { class: 'r' }, money(goods))))),
      h('div', { class: 'pp-section' }, 'Delivery invoice (separate)'),
      h('table', { class: 'pp-table pp-lines' }, h('thead', {}, h('tr', {}, h('th', {}, 'Description'), h('th', { class: 'r' }, 'Schools'), h('th', { class: 'r' }, 'Fee per school'), h('th', { class: 'r' }, 'Excl. total'))),
        h('tbody', {}, h('tr', {}, h('td', {}, h('b', {}, `School deliveries, week ${w.week_no || ''}`)), h('td', { class: 'r' }, n), h('td', { class: 'r' }, fee == null ? 'not set' : money(fee)), h('td', { class: 'r' }, fee == null ? '–' : money(n * fee))))),
      h('div', { class: 'pp-grow' }),
      h('div', { class: 'pp-foot' }, h('span', {}, 'Quantities: the department\'s schedule, rounded per school (onions up, the rest to the nearest whole).'), h('span', {}, ppDate(w))));
  });
  schPrint(pages, `Invoices ${w.label || w.week_start}`);
}

// ------------------------------------------------------------------------------------------------
// Schools, routes, contractors, products
// ------------------------------------------------------------------------------------------------
async function schSchoolsView(main, nav) {
  const base = await schBase();
  const search = h('input', { type: 'search', placeholder: 'Search school, EMIS, area…', value: state.schSearch || '', style: 'min-width:240px' });
  const conSel = h('select', {}, h('option', { value: '' }, 'All contractors'), base.contractors.map((c) => h('option', { value: c.id, selected: String(c.id) === String(state.schCon || '') }, conName(c))));
  const body = h('tbody');
  const draw = () => {
    state.schSearch = search.value; state.schCon = conSel.value;
    const t = search.value.trim().toLowerCase();
    const list = base.schools.filter((s) => (!conSel.value || String(s.contractor_id) === conSel.value)
      && (!t || [s.name, s.emis, s.address, s.district, (base.route.get(s.route_id) || {}).name].join(' ').toLowerCase().includes(t)));
    body.replaceChildren(...list.map((s) => h('tr', { class: 'click', onclick: () => schEditSchool(base, s) },
      h('td', {}, s.name, s.active ? null : h('span', { class: 'badge' }, 'inactive')), h('td', { class: 'hide-sm' }, s.emis), h('td', {}, s.phase || ''),
      h('td', { class: 'num' }, schNum(s.learners)), h('td', {}, conName(base.contractor.get(s.contractor_id))),
      h('td', {}, (base.route.get(s.route_id) || {}).name || h('span', { class: 'warntext' }, 'no route')), h('td', { class: 'num' }, s.stop ?? ''),
      h('td', { class: 'hide-sm muted' }, s.address || ''))));
    count.textContent = `${list.length} of ${base.schools.length}`;
  };
  const count = h('span', { class: 'muted' });
  search.addEventListener('input', debounce(draw, 150)); conSel.addEventListener('change', draw);
  schSet(main, nav, h('div', { class: 'toolbar' }, search, conSel, count),
    h('p', { class: 'help muted' }, 'Schools come in with the department\'s schedule (matched by EMIS number). Tap a school for its address, map link, route and stop.'),
    h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'School'), h('th', { class: 'hide-sm' }, 'EMIS'), h('th', {}, 'Type'), h('th', { class: 'num' }, 'Learners'),
      h('th', {}, 'Contractor'), h('th', {}, 'Route'), h('th', { class: 'num' }, 'Stop'), h('th', { class: 'hide-sm' }, 'Address'))), body)));
  draw();
}

function schEditSchool(base, s) {
  const f = {
    name: h('input', { value: s.name }), address: h('input', { value: s.address || '' }), map: h('input', { value: s.map_url || '', placeholder: 'https://maps…' }),
    phase: h('select', {}, ['Primary', 'Secondary', 'Special'].map((x) => h('option', { selected: s.phase === x }, x))),
    learners: h('input', { type: 'number', min: 0, value: s.learners ?? '' }),
    route: h('select', {}, h('option', { value: '' }, '– no route –'), base.routes.map((r) => h('option', { value: r.id, selected: r.id === s.route_id }, `${r.name} (${SCH_DAYS[r.weekday]})`))),
    stop: h('input', { type: 'number', min: 1, value: s.stop ?? '' }),
    con: h('select', {}, base.contractors.map((c) => h('option', { value: c.id, selected: c.id === s.contractor_id }, c.name))),
    notes: h('textarea', { rows: 2 }, s.notes || ''), active: h('input', { type: 'checkbox', checked: s.active }),
  };
  dialog(`${s.name} · EMIS ${s.emis}`, h('div', { style: 'display:grid;gap:10px' }, field('Name', f.name), field('Address', f.address), field('Map link', f.map),
    h('div', { class: 'grid2' }, field('Type', f.phase), field('Learners', f.learners)), h('div', { class: 'grid2' }, field('Route', f.route), field('Stop', f.stop)),
    field('Contractor', f.con), field('Notes', f.notes), h('label', { class: 'muted' }, f.active, ' active'),
    h('p', { class: 'muted', style: 'margin:0' }, 'Learners and type are updated by the next schedule import.')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!f.name.value.trim()) throw new Error('Name is required');
    await q(sb.from('schools').update({ name: f.name.value.trim(), address: f.address.value.trim() || null, map_url: f.map.value.trim() || null, phase: f.phase.value,
      learners: f.learners.value === '' ? null : Number(f.learners.value), route_id: f.route.value ? Number(f.route.value) : null,
      contractor_id: Number(f.con.value), notes: f.notes.value.trim() || null, active: f.active.checked }).eq('id', s.id));
    // Put the school at the stop asked for on its route and number the route 1, 2, 3 … again (no two on one stop).
    const rid = f.route.value ? Number(f.route.value) : null;
    if (!rid) await q(sb.from('schools').update({ stop: null }).eq('id', s.id));
    else {
      const rest = base.schools.filter((x) => x.route_id === rid && x.id !== s.id).sort((a, b) => (a.stop ?? 999) - (b.stop ?? 999) || a.name.localeCompare(b.name));
      const want = f.stop.value === '' ? rest.length + 1 : Math.max(1, Math.min(rest.length + 1, Math.round(Number(f.stop.value))));
      rest.splice(want - 1, 0, { ...s, stop: -1 });
      for (let i = 0; i < rest.length; i++) if (rest[i].id === s.id || rest[i].stop !== i + 1) await q(sb.from('schools').update({ stop: i + 1 }).eq('id', rest[i].id));
      if (s.route_id && s.route_id !== rid) {
        const old = base.schools.filter((x) => x.route_id === s.route_id && x.id !== s.id).sort((a, b) => (a.stop ?? 999) - (b.stop ?? 999) || a.name.localeCompare(b.name));
        for (let i = 0; i < old.length; i++) if (old[i].stop !== i + 1) await q(sb.from('schools').update({ stop: i + 1 }).eq('id', old[i].id));
      }
    }
    toast('Saved'); renderTabKeepScroll();
  } }]);
}

async function schRoutesView(main, nav) {
  const base = await schBase();
  const n = (rid) => base.schools.filter((s) => s.route_id === rid && s.active).length;
  schSet(main, nav, h('div', { class: 'toolbar' }, h('button', { class: 'primary', onclick: () => schEditRoute(base, null) }, '+ Route'), h('span', { class: 'muted' }, 'Tap a route to change its day, driver, the order of its stops, or to move schools between routes.')),
    h('div', { class: 'panel' }, base.routes.length ? h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Route'), h('th', {}, 'Day'), h('th', {}, 'Driver'), h('th', { class: 'num' }, 'Schools'), h('th', {}, 'Map'))),
      h('tbody', {}, base.routes.map((r) => h('tr', { class: 'click', onclick: () => schEditRoute(base, r) }, h('td', {}, r.name, r.active ? null : h('span', { class: 'badge' }, 'inactive')),
        h('td', {}, SCH_DAYS[r.weekday]), h('td', {}, r.driver || ''), h('td', { class: 'num' }, n(r.id)), h('td', {}, r.map_url ? '✓' : '')))))
      : h('div', { class: 'empty' }, 'No routes yet.')),
    base.schools.some((s) => s.active && !s.route_id) ? h('p', { class: 'note' }, `${base.schools.filter((s) => s.active && !s.route_id).length} schools have no route yet (Schools → tap a school).`) : null);
}

function schEditRoute(base, r) {
  const x = r || { name: '', weekday: 1, driver: '', map_url: '', active: true };
  const f = { name: h('input', { value: x.name }), day: h('select', {}, [1, 2, 3, 4, 5, 6].map((dd) => h('option', { value: dd, selected: dd === x.weekday }, SCH_DAYS[dd]))),
    driver: h('input', { value: x.driver || '' }), map: h('input', { value: x.map_url || '' }), active: h('input', { type: 'checkbox', checked: x.active }) };
  const schools = r ? base.schools.filter((s) => s.route_id === r.id).sort((a, b) => (a.stop ?? 999) - (b.stop ?? 999)) : [];
  const routeSel = (cur) => h('select', {}, h('option', { value: '' }, '– no route –'),
    base.routes.map((o) => h('option', { value: o.id, selected: o.id === cur }, o.id === (r && r.id) ? `${o.name} (this route)` : `→ ${o.name} (${SCH_DAYS[o.weekday]})`)));
  // Stops are kept in display order and always numbered 1, 2, 3 … (no two schools on one number). Typing a number
  // moves that school to that place; ▲▼ move it one place. Schools being moved to another route are not numbered.
  const stops = [];
  const tbody = h('tbody');
  const staying = (x) => x.sel.value === String(r && r.id);
  const draw = () => {
    let n = 0;
    for (const x of stops) {
      const on = staying(x);
      x.inp.disabled = !on; x.inp.value = on ? ++n : '';
      x.tr.classList.toggle('warnrow', !on);
    }
    tbody.replaceChildren(...stops.map((x) => x.tr));
  };
  const moveTo = (x, pos) => {
    const list = stops.filter(staying);
    pos = Math.max(1, Math.min(list.length, Math.round(pos) || 1));
    const target = list.filter((y) => y !== x)[pos - 1];
    stops.splice(stops.indexOf(x), 1);
    stops.splice(target ? stops.indexOf(target) : stops.length, 0, x);
    draw();
  };
  const addRow = (s, isNew) => {
    const x = { s, isNew, inp: h('input', { type: 'number', min: 1, style: 'width:64px' }), sel: routeSel(r ? r.id : null) };
    const step = (dir) => { const list = stops.filter(staying); const i = list.indexOf(x); if (i >= 0) moveTo(x, i + 1 + dir); };
    x.inp.addEventListener('change', () => moveTo(x, Number(x.inp.value)));
    x.inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); x.inp.blur(); } });
    x.tr = h('tr', {}, h('td', { style: 'white-space:nowrap' }, x.inp, ' ', h('button', { class: 'mini', title: 'Up', onclick: () => step(-1) }, '▲'), h('button', { class: 'mini', title: 'Down', onclick: () => step(1) }, '▼')),
      h('td', {}, s.name, isNew ? h('span', { class: 'badge manual' }, 'moving here from ' + ((base.route.get(s.route_id) || {}).name || 'no route')) : null,
        h('div', { class: 'small muted' }, s.address || '')), h('td', {}, x.sel));
    x.sel.addEventListener('change', draw);
    stops.push(x);
  };
  schools.forEach((s) => addRow(s, false));
  draw();
  const others = r ? base.schools.filter((s) => s.active && s.route_id !== r.id).sort((a, b) => a.name.localeCompare(b.name)) : [];
  const addSel = h('select', {}, h('option', { value: '' }, '+ Move a school onto this route…'),
    others.map((s) => h('option', { value: s.id }, `${s.name} (${(base.route.get(s.route_id) || {}).name || 'no route'})`)));
  addSel.addEventListener('change', () => { const s = base.school.get(Number(addSel.value)); if (s) { addRow(s, true); draw(); addSel.querySelector(`option[value="${s.id}"]`).remove(); } addSel.value = ''; });
  const dlg = dialog(r ? r.name : 'New route', h('div', { style: 'display:grid;gap:10px' }, field('Name', f.name), h('div', { class: 'grid2' }, field('Delivery day', f.day), field('Driver(s)', f.driver)),
    field('Map link (whole route)', f.map), h('label', { class: 'muted' }, f.active, ' active'),
    r ? h('div', { class: 'wsec' }, h('div', { class: 'wtitle' }, 'Stops'),
      h('p', { class: 'muted small', style: 'margin:0 0 6px' }, 'Type a stop number (or use ▲▼) to put a school in that place; the others move up or down. To move a school to another route, pick that route next to it; it goes to the end of that route\'s stops. Moving a school changes it for every week from now on.'),
      h('div', { class: 'xscroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Stop'), h('th', {}, 'School'), h('th', {}, 'Route'))), tbody)), h('div', { style: 'margin-top:8px' }, addSel))
      : h('p', { class: 'muted' }, 'Save the route first, then add its schools.')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!f.name.value.trim()) throw new Error('Name is required');
    const row = { name: f.name.value.trim(), weekday: Number(f.day.value), driver: f.driver.value.trim() || null, map_url: f.map.value.trim() || null, active: f.active.checked };
    if (r) await q(sb.from('school_routes').update(row).eq('id', r.id)); else await q(sb.from('school_routes').insert(row));
    const lastStop = new Map();
    const nextStop = (rid) => { if (!lastStop.has(rid)) lastStop.set(rid, Math.max(0, ...base.schools.filter((s) => s.route_id === rid && s.stop != null).map((s) => s.stop))); lastStop.set(rid, lastStop.get(rid) + 1); return lastStop.get(rid); };
    // Stops staying on (or moving onto) this route first, so new schools without a number go after them.
    let pos = 0;
    for (const x of stops.filter(staying)) {
      pos++;
      if (x.isNew || pos !== x.s.stop) await q(sb.from('schools').update({ route_id: r.id, stop: pos }).eq('id', x.s.id));
    }
    for (const x of stops.filter((y) => y.sel.value !== String(r.id))) {
      const to = x.sel.value ? Number(x.sel.value) : null;
      await q(sb.from('schools').update({ route_id: to, stop: to ? nextStop(to) : null }).eq('id', x.s.id));
    }
    // Schools moved onto this route left a gap on their old route: number those routes 1, 2, 3 … again.
    const movedIn = stops.filter((y) => y.isNew && staying(y));
    for (const rid of new Set(movedIn.map((y) => y.s.route_id).filter(Boolean))) {
      const left = base.schools.filter((x) => x.route_id === rid && !movedIn.some((y) => y.s.id === x.id)).sort((a, b) => (a.stop ?? 999) - (b.stop ?? 999) || a.name.localeCompare(b.name));
      for (let i = 0; i < left.length; i++) if (left[i].stop !== i + 1) await q(sb.from('schools').update({ stop: i + 1 }).eq('id', left[i].id));
    }
    toast('Saved'); renderTabKeepScroll();
  } }]);
  dlg.classList.add('wide');
}

async function schContractorsView(main, nav) {
  const base = await schBase();
  schSet(main, nav, h('div', { class: 'toolbar' }, h('button', { class: 'primary', onclick: () => schEditContractor(null) }, '+ Contractor'),
    h('span', { class: 'muted' }, 'Their details print as the letterhead on the delivery notes.')),
  h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Contractor'), h('th', { class: 'num' }, 'Schools'), h('th', {}, 'Sage customer'), h('th', { class: 'num' }, 'Delivery fee per school'), h('th', {}, 'Logo'))),
    h('tbody', {}, base.contractors.map((c) => h('tr', { class: 'click', onclick: () => schEditContractor(c) }, h('td', {}, c.name),
      h('td', { class: 'num' }, base.schools.filter((s) => s.contractor_id === c.id && s.active).length), h('td', {}, c.sage_customer || h('span', { class: 'warntext' }, 'not set')),
      h('td', { class: 'num' }, c.delivery_fee != null ? money(c.delivery_fee) : h('span', { class: 'warntext' }, 'not set')), h('td', {}, c.logo_data || c.logo_path ? '✓' : h('span', { class: 'warntext' }, 'none'))))))));
}

function schEditContractor(c) {
  const x = c || {};
  const inp = (k, ph) => h('input', { value: x[k] || '', placeholder: ph || '' });
  const f = { name: inp('name', 'as on the department\'s schedule'), short_name: inp('short_name'), reg_no: inp('reg_no'), csd_no: inp('csd_no'), bbbee_no: inp('bbbee_no'), vat_no: inp('vat_no'),
    address: h('textarea', { rows: 3 }, x.address || ''), contact_person: inp('contact_person'), phone: inp('phone'), email: inp('email'), sage_customer: inp('sage_customer'),
    delivery_fee: h('input', { type: 'number', step: '0.01', min: 0, value: x.delivery_fee ?? '' }) };
  const logo = h('input', { type: 'file', accept: 'image/*' });
  const logoBox = h('div', { class: 'muted' }, x.logo_data ? h('img', { src: x.logo_data, alt: '', style: 'max-height:80px;max-width:260px' }) : x.logo_path ? '' : 'No logo yet.');
  if (!x.logo_data && x.logo_path) schShowFile(logoBox, x.logo_path);
  logo.onchange = async () => { const d = logo.files[0] ? await schLogoData(logo.files[0]).catch(() => null) : null; if (d) logoBox.replaceChildren(h('img', { src: d, alt: '', style: 'max-height:80px;max-width:260px' })); };
  const dlg = dialog(c ? c.name : 'New contractor', h('div', { style: 'display:grid;gap:10px' }, field('Name', f.name), h('div', { class: 'grid2' }, field('Short name', f.short_name), field('Registration no.', f.reg_no)),
    h('div', { class: 'grid2' }, field('CSD no.', f.csd_no), field('B-BBEE no.', f.bbbee_no)), h('div', { class: 'grid2' }, field('VAT no.', f.vat_no), field('Contact person', f.contact_person)),
    field('Address (letterhead)', f.address), h('div', { class: 'grid2' }, field('Phone', f.phone), field('E-mail', f.email)),
    h('div', { class: 'grid2' }, field('Customer name in Sage', f.sage_customer), field('Delivery fee per school per week (R, excl. VAT)', f.delivery_fee)),
    field('Logo (letterhead)', logo), logoBox),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!f.name.value.trim()) throw new Error('Name is required');
    const row = {};
    for (const k of ['name', 'short_name', 'reg_no', 'csd_no', 'bbbee_no', 'vat_no', 'address', 'contact_person', 'phone', 'email', 'sage_customer']) row[k] = f[k].value.trim() || null;
    row.delivery_fee = f.delivery_fee.value === '' ? null : Number(f.delivery_fee.value);
    let id = x.id;
    if (id) await q(sb.from('school_contractors').update(row).eq('id', id));
    else id = (await q(sb.from('school_contractors').insert(row).select('id').single())).id;
    if (logo.files[0]) {
      const data = await schLogoData(logo.files[0]);
      await q(sb.from('school_contractors').update({ logo_data: data, logo_path: null }).eq('id', id));
      if (x.logo_path) sb.storage.from('schools').remove([x.logo_path]).catch(() => {});
    }
    toast('Saved'); renderTabKeepScroll();
  } }]);
  dlg.classList.add('wide');
}

async function schProductsView(main, nav) {
  const base = await schBase();
  const catLabel = (c) => (SCH_CATS.find((x) => x[0] === c) || [c, 'Other (swaps)'])[1];
  schSet(main, nav, h('div', { class: 'toolbar' }, h('button', { class: 'primary', onclick: () => schEditProduct(null) }, '+ Product'),
    h('span', { class: 'muted' }, 'Costs and selling prices are set each week under This week (steps 1 and 2).')),
  h('div', { class: 'panel' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', {}, 'Product'), h('th', {}, 'Sage item'), h('th', {}, 'Unit'), h('th', { class: 'num' }, 'Bag size'),
    h('th', {}, 'Rounding'))),
  h('tbody', {}, base.products.map((p) => h('tr', { class: 'click', onclick: () => schEditProduct(p) }, h('td', {}, catLabel(p.category)),
    h('td', {}, p.name, p.is_default ? h('span', { class: 'badge green' }, 'default') : null, p.active ? null : h('span', { class: 'badge' }, 'inactive')),
    h('td', {}, p.invoice_desc || ''), h('td', {}, p.unit), h('td', { class: 'num' }, p.bag_size ? schNum(p.bag_size) + (p.unit === 'each' ? '' : ' kg') : '–'),
    h('td', {}, p.rounding === 'up' ? 'up' : 'nearest')))))));
}

function schEditProduct(p) {
  const x = p || { category: 'green', unit: 'kg', rounding: 'nearest', active: true };
  const f = { category: h('select', {}, SCH_CATS.concat([['other', 'Other (swaps only)']]).map(([c, l]) => h('option', { value: c, selected: c === x.category }, l))),
    name: h('input', { value: x.name || '' }), invoice_desc: h('input', { value: x.invoice_desc || '', placeholder: 'e.g. Cabbage FS - KG' }),
    unit: h('select', {}, ['kg', 'each'].map((u) => h('option', { selected: u === x.unit }, u))), bag: h('input', { type: 'number', step: '0.01', min: 0, value: x.bag_size ?? '' }),
    rounding: h('select', {}, [['nearest', 'to the nearest whole'], ['up', 'up (e.g. onions)']].map(([v, l]) => h('option', { value: v, selected: v === x.rounding }, l))),
    def: h('input', { type: 'checkbox', checked: !!x.is_default }), active: h('input', { type: 'checkbox', checked: x.active }) };
  dialog(p ? p.name : 'New product', h('div', { style: 'display:grid;gap:10px' }, h('div', { class: 'grid2' }, field('Item on the schedule', f.category), field('Name', f.name)),
    field('Sage item (invoice description)', f.invoice_desc), h('div', { class: 'grid2' }, field('Unit', f.unit), field('Bag size in kg (blank = not bagged)', f.bag)),
    h('div', { class: 'muted small' }, 'Green veg, yellow veg, carrots and onions: Ricky prices them per bag, so give the kg in a bag. Each week\'s cost is typed per bag and the cost per kg is worked out from this. Fruit is costed each (no bag size).'),
    field('Rounding per school', f.rounding),
    h('label', { class: 'muted' }, f.def, ' default for a new week'), h('label', { class: 'muted' }, f.active, ' active')),
  [{ label: 'Cancel' }, { label: 'Save', class: 'primary', run: async () => {
    if (!f.name.value.trim()) throw new Error('Name is required');
    if (f.unit.value === 'kg' && ['green', 'yellow', 'carrots', 'onions'].includes(f.category.value) && !(Number(f.bag.value) > 0)) throw new Error('Give the bag size in kg: Ricky\'s cost is per bag.');
    const row = { category: f.category.value, name: f.name.value.trim(), invoice_desc: f.invoice_desc.value.trim() || null, unit: f.unit.value,
      bag_size: f.bag.value === '' ? null : Number(f.bag.value), rounding: f.rounding.value, is_default: f.def.checked, active: f.active.checked };
    if (row.is_default) await q(sb.from('school_products').update({ is_default: false }).eq('category', row.category).neq('id', x.id || 0));
    if (p) await q(sb.from('school_products').update(row).eq('id', p.id)); else await q(sb.from('school_products').insert(row));
    toast('Saved'); renderTabKeepScroll();
  } }]);
}

// ------------------------------------------------------------------------------------------------
// Import the department's schedule (xlsx, read in the browser)
// ------------------------------------------------------------------------------------------------
async function schImportView(main, nav) {
  const base = await schBase();
  const file = h('input', { type: 'file', accept: '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const out = h('div');
  file.addEventListener('change', async () => {
    const f = file.files[0]; if (!f) return;
    schSet(out, loading('Reading the file…'));
    try { schImportPreview(base, await schReadSchedule(await f.arrayBuffer()), out); } catch (err) { schSet(out, h('p', { class: 'note' }, 'Could not read the file: ' + (err.message || err))); }
  });
  schSet(main, nav, h('div', { class: 'panel' }, h('div', { class: 'head' }, 'Import a schedule'),
    h('div', { class: 'pad', style: 'font-size:14px;display:grid;gap:10px' },
      h('div', {}, 'Choose the department\'s schedule the contractor sent (e.g. "SUPPLIER SUMMARY FRESH GT 2026 Quarter 3 …xlsx"), one contractor per file. You see what changes before anything is saved.'),
      file)), out);
}

async function schImportPreview(base, sch, out) {
  const norm = (s) => schCleanName(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  let con = base.contractors.find((c) => norm(c.name) === norm(sch.contractor))
    || base.contractors.find((c) => norm(sch.contractor).startsWith(norm(c.short_name || c.name)) || norm(c.name).startsWith(norm(sch.contractor).slice(0, 10)));
  const conSel = h('select', {}, h('option', { value: '', disabled: true, hidden: true, selected: !con }, '– choose –'), base.contractors.map((c) => h('option', { value: c.id, selected: con && c.id === con.id }, c.name)),
    h('option', { value: 'new' }, `+ Add "${sch.contractor}" as a new contractor`));
  const weeks = new Map();
  for (const r of sch.rows) {
    if (!weeks.has(r.week_start)) weeks.set(r.week_start, { no: r.week_no, label: r.label, n: 0, learners: 0, fruit: 0, green: 0, yellow: 0, carrots: 0, onions: 0 });
    const x = weeks.get(r.week_start); x.n++; x.learners += r.learners || 0;
    for (const c of ['fruit', 'green', 'yellow', 'carrots', 'onions']) x[c] += Number(r[c] || 0);
  }
  const report = h('div');
  const check = async () => {
    report.replaceChildren();
    if (!conSel.value || conSel.value === 'new') return;
    report.append(loading('Checking against the schools on file…'));
    try {
      const r = await q(sb.rpc('school_import', { p_contractor_id: Number(conSel.value), p_quarter: sch.quarter, p_rows: sch.rows, p_dry: true }));
      const list = (title, arr, fmt, cls) => (arr.length ? h('div', { class: 'wsec' }, h('div', { class: 'wtitle' + (cls ? ' ' + cls : '') }, `${title} (${arr.length})`),
        h('div', { class: 'small' }, arr.map(fmt).join(' · '))) : null);
      schSet(report, h('div', { class: 'pad', style: 'font-size:14px' },
        list('New schools', r.new, (x) => `${x.name} (${x.learners})`),
        list('Learner numbers changed', r.changed, (x) => `${x.name} ${x.from} → ${x.to}`),
        list('Moving from another contractor', r.moved, (x) => `${x.name} (was ${x.from || 'none'})`, 'warntext'),
        list('Not on this schedule any more (they leave these weeks)', r.dropped, (x) => x.name, 'warntext'),
        !r.new.length && !r.changed.length && !r.moved.length && !r.dropped.length ? h('p', { class: 'muted' }, 'Same schools and learner numbers as before.') : null));
    } catch (err) { schSet(report, h('p', { class: 'note' }, err.message || String(err))); }
  };
  conSel.addEventListener('change', check);
  const btn = h('button', { class: 'primary', onclick: async () => {
    btn.disabled = true;
    try {
      let cid = conSel.value;
      if (!cid) throw new Error('Choose the contractor');
      if (cid === 'new') cid = (await q(sb.from('school_contractors').insert({ name: sch.contractor, short_name: sch.contractor.split(' ')[0] }).select('id').single())).id;
      const r = await q(sb.rpc('school_import', { p_contractor_id: Number(cid), p_quarter: sch.quarter, p_rows: sch.rows }));
      toast(`Imported ${r.weeks} weeks, ${r.rows} school-weeks`);
      state.schoolsSub = 'week'; state.schoolWeek = null; renderTab();
    } catch (err) { fail(err); btn.disabled = false; }
  } }, 'Import');
  schSet(out, h('div', { class: 'panel' }, h('div', { class: 'head' }, sch.contractor, h('span', { class: 'muted' }, ' · ' + sch.quarter)),
    h('div', { class: 'pad', style: 'font-size:14px' }, field('Contractor', conSel)),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Week'), h('th', {}, 'Dates'), h('th', { class: 'num' }, 'Schools'), h('th', { class: 'num' }, 'Learners'),
      h('th', { class: 'num' }, 'Fruit'), h('th', { class: 'num' }, 'Green kg'), h('th', { class: 'num' }, 'Yellow kg'), h('th', { class: 'num' }, 'Carrots kg'), h('th', { class: 'num' }, 'Onions kg'))),
    h('tbody', {}, [...weeks.entries()].map(([ws, x]) => h('tr', {}, h('td', {}, x.no || ''), h('td', {}, `${x.label || ''} (${niceDate(ws)})`), h('td', { class: 'num' }, x.n),
      h('td', { class: 'num' }, schNum(x.learners)), ['fruit', 'green', 'yellow', 'carrots', 'onions'].map((c) => h('td', { class: 'num' }, schNum(Math.round(x[c] * 10) / 10))))))),
    report, h('div', { class: 'pad' }, btn, h('span', { class: 'muted', style: 'margin-left:10px' }, 'Weeks already imported for this contractor are replaced.'))));
  check();
}

// Minimal xlsx reader: zip (DecompressionStream) + the first sheet's cells. Returns rows of cell values.
async function schReadXlsx(buf) {
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('this is not an Excel (.xlsx) file');
  const entries = {};
  let p = dv.getUint32(eocd + 16, true);
  for (let n = dv.getUint16(eocd + 10, true); n > 0; n--) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const nlen = dv.getUint16(p + 28, true);
    entries[new TextDecoder().decode(new Uint8Array(buf, p + 46, nlen))] = { method: dv.getUint16(p + 10, true), size: dv.getUint32(p + 20, true), off: dv.getUint32(p + 42, true) };
    p += 46 + nlen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  const read = async (name) => {
    const e = entries[name.replace(/^\//, '')]; if (!e) return null;
    const start = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true);
    const data = new Uint8Array(buf, start, e.size);
    if (e.method === 0) return new TextDecoder().decode(data);
    return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
  const xml = (s) => new DOMParser().parseFromString(s, 'application/xml');
  const all = (el, tag) => [...el.getElementsByTagNameNS('*', tag)];
  const wb = xml(await read('xl/workbook.xml'));
  const sheet = all(wb, 'sheet')[0];
  const rid = sheet && (sheet.getAttribute('r:id') || [...sheet.attributes].find((a) => a.localName === 'id')?.value);
  let path = 'xl/worksheets/sheet1.xml';
  const rels = await read('xl/_rels/workbook.xml.rels');
  if (rels && rid) {
    const rel = all(xml(rels), 'Relationship').find((r) => r.getAttribute('Id') === rid);
    if (rel) { const t = rel.getAttribute('Target'); path = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''); }
  }
  const ssText = await read('xl/sharedStrings.xml');
  const shared = ssText ? all(xml(ssText), 'si').map((si) => all(si, 't').map((t) => t.textContent).join('')) : [];
  const doc = xml(await read(path));
  const rows = [];
  for (const row of all(doc, 'row')) {
    const r = Number(row.getAttribute('r')) - 1, cells = [];
    for (const c of all(row, 'c')) {
      const ref = c.getAttribute('r') || '';
      let col = 0; for (const ch of ref.replace(/\d+/g, '')) col = col * 26 + (ch.charCodeAt(0) - 64);
      const t = c.getAttribute('t'), v = all(c, 'v')[0];
      let val = null;
      if (t === 's') val = v ? shared[Number(v.textContent)] : null;
      else if (t === 'inlineStr') val = all(c, 't').map((x) => x.textContent).join('');
      else if (t === 'str' || t === 'b' || t === 'e') val = v ? v.textContent : null;
      else if (v && v.textContent !== '') val = Number(v.textContent);
      cells[col - 1] = val;
    }
    rows[r] = cells;
  }
  return rows;
}

const SCH_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
async function schReadSchedule(buf) {
  const rows = await schReadXlsx(buf);
  const text = (v) => schCleanName(v);
  const title = String((rows[0] || []).find((v) => v != null && String(v).trim()) || '');
  const tl = title.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const hi = rows.findIndex((r) => r && r.some((v) => /emis/i.test(String(v || ''))));
  if (hi < 0) throw new Error('no "EMIS" column found - is this the department\'s schedule?');
  const head = rows[hi].map((v) => String(v || '').toLowerCase());
  const col = (re) => head.findIndex((x) => re.test(x));
  const C = { week: col(/week/), dates: col(/date/), emis: col(/emis/), name: col(/school/), district: col(/district/), learners: col(/learner/),
    phase: col(/allocation|type|phase/), fruit: col(/fruit/), green: col(/green/), yellow: col(/yellow/), carrots: col(/carrot/), onions: col(/onion/) };
  for (const k of ['emis', 'name', 'learners', 'dates']) if (C[k] < 0) throw new Error(`no "${k}" column found`);
  const yearM = title.match(/20\d\d/), year = yearM ? Number(yearM[0]) : new Date().getFullYear();
  const titleMonths = SCH_MONTHS.map((m, i) => (new RegExp('\\b' + m, 'i').test(title) ? i + 1 : 0)).filter(Boolean);
  const out = [];
  let wk = null, label = null;
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i]; if (!r) continue;
    if (C.week >= 0 && typeof r[C.week] === 'number') wk = r[C.week];
    if (r[C.dates] != null && String(r[C.dates]).trim()) label = text(r[C.dates]);
    const emis = Number(r[C.emis]);
    if (!emis || !r[C.name]) continue;
    const m = String(label || '').match(/(\d{1,2})\s+([A-Za-z]{3})/);
    if (!m) throw new Error(`row ${i + 1}: no week dates`);
    const mon = SCH_MONTHS.indexOf(m[2].toLowerCase()) + 1;
    let y = year;
    if (titleMonths.length && !titleMonths.includes(mon)) { if (mon === 12 && titleMonths.includes(1)) y = year - 1; else if (mon === 1 && titleMonths.includes(12)) y = year + 1; }
    const dt = new Date(Date.UTC(y, mon - 1, Number(m[1]), 12));
    const dow = dt.getUTCDay() || 7; dt.setUTCDate(dt.getUTCDate() - (dow - 1));   // the Monday of that week
    const n = (k) => (C[k] >= 0 && typeof r[C[k]] === 'number' ? Math.round(r[C[k]] * 100) / 100 : 0);
    out.push({ week_no: wk, week_start: dt.toISOString().slice(0, 10), label, emis, name: text(r[C.name]), district: C.district >= 0 ? text(r[C.district]) || null : null,
      learners: C.learners >= 0 && typeof r[C.learners] === 'number' ? Math.round(r[C.learners]) : null, phase: C.phase >= 0 ? text(r[C.phase]) || null : null,
      fruit: n('fruit'), green: n('green'), yellow: n('yellow'), carrots: n('carrots'), onions: n('onions') });
  }
  if (!out.length) throw new Error('no schools found under the header row');
  return { contractor: tl[0] || 'Unknown contractor', quarter: tl.slice(1).filter((s) => /quarter|20\d\d/i.test(s)).join(' ') || tl[1] || '', rows: out };
}
