/* UK PAYE fortnightly pay calculator (income tax + employee Class 1 NI + optional pension).
   Rates: 2025/26 and 2026/27 tax years. Later years fall back to the latest known year. */
(function (g) {
  const RUK = [[37700, 0.20], [125140, 0.40], [Infinity, 0.45]];
  const YEARS = {
    2025: {
      label: '2025/26', pa: 12570, ruk: RUK,
      sco: [[2827, .19], [14921, .20], [31092, .21], [62430, .42], [125140, .45], [Infinity, .48]],
      ni: { pt: 484, uel: 1934, main: 0.08, upper: 0.02 },
      niM: { pt: 1048, uel: 4189 },
      ae: { lower: 240, upper: 1934 },
      aeM: { lower: 520, upper: 4189 }
    },
    2026: {
      label: '2026/27', pa: 12570, ruk: RUK,
      sco: [[3967, .19], [16956, .20], [31092, .21], [62430, .42], [125140, .45], [Infinity, .48]],
      ni: { pt: 484, uel: 1934, main: 0.08, upper: 0.02 },
      niM: { pt: 1048, uel: 4189 },
      ae: { lower: 240, upper: 1934 },
      aeM: { lower: 520, upper: 4189 }
    }
  };
  const KNOWN = Object.keys(YEARS).map(Number).sort((a, b) => a - b);
  function rates(y) {
    if (YEARS[y]) return { ...YEARS[y], year: y, exact: true };
    const k = y < KNOWN[0] ? KNOWN[0] : KNOWN[KNOWN.length - 1];
    return { ...YEARS[k], year: y, exact: false, label: y + '/' + String((y + 1) % 100).padStart(2, '0') };
  }

  const r2 = x => Math.round((x + Number.EPSILON) * 100) / 100;

  // --- dates as day numbers (UTC days) ---
  function dn(s) { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 864e5; }
  function ymd(n) { const d = new Date(n * 864e5); return d.toISOString().slice(0, 10); }
  function taxYearOf(n) {
    const d = new Date(n * 864e5), y = d.getUTCFullYear();
    return n >= Date.UTC(y, 3, 6) / 864e5 ? y : y - 1;
  }

  // --- tax code ---
  function parseCode(raw) {
    let c = String(raw || '').toUpperCase().replace(/\s+/g, '');
    const out = { raw: c, nonCum: false, region: 'ruk', valid: true };
    const m = c.match(/(W1|M1|X)$/);
    if (m) { out.nonCum = true; c = c.slice(0, -m[1].length); }
    if (c[0] === 'S') { out.region = 'sco'; c = c.slice(1); }
    else if (c[0] === 'C') { out.region = 'wal'; c = c.slice(1); }
    const flat = { BR: [.20, .20], D0: [.40, .21], D1: [.45, .42], D2: [null, .45], D3: [null, .48] };
    if (c === 'NT') return { ...out, type: 'nt' };
    if (flat[c]) {
      const rate = flat[c][out.region === 'sco' ? 1 : 0];
      if (rate != null) return { ...out, type: 'flat', rate };
    }
    if (c === '0T') return { ...out, type: 'std', allowance: 0 };
    let k = c.match(/^K(\d{1,4})$/);
    if (k) return { ...out, type: 'std', allowance: -(Number(k[1]) * 10 + 9), k: true };
    k = c.match(/^(\d{1,4})[LMNT]$/);
    if (k) return { ...out, type: 'std', allowance: Number(k[1]) * 10 + 9 };
    return { ...parseCode('1257L'), raw: c, valid: false };
  }

  function bandTax(taxable, bands, f) {
    let tax = 0, lo = 0;
    for (const [top, rate] of bands) {
      const hi = top === Infinity ? Infinity : top * f;
      if (taxable > lo) tax += (Math.min(taxable, hi) - lo) * rate;
      lo = hi;
    }
    return tax;
  }

  // Tax for one pay period. Fortnightly: period 1..27. Monthly (monthly=true): tax month 1..12.
  function incomeTax({ year, period, gross, prePension, cum, code, monthly }) {
    const R = rates(year), tc = parseCode(code);
    const bands = tc.region === 'sco' ? R.sco : R.ruk;
    let nonCum = tc.nonCum || (!monthly && period > 26);
    const f = monthly ? (nonCum ? 1 / 12 : period / 12) : (nonCum ? 2 / 52 : (2 * period) / 52);
    const basis = nonCum ? gross - prePension : cum.pay + gross - cum.pre - prePension;
    let due;
    if (tc.type === 'nt') due = 0;
    else if (tc.type === 'flat') due = Math.floor(Math.max(0, basis)) * tc.rate;
    else {
      const taxable = Math.floor(Math.max(0, basis - tc.allowance * f));
      due = bandTax(taxable, bands, f);
    }
    let tax = nonCum ? due : due - cum.tax;
    if (tc.k) tax = Math.min(tax, gross * 0.5);
    return { tax: r2(tax), nonCum, code: tc };
  }

  function nationalInsurance({ year, gross, exempt, monthly }) {
    if (exempt) return 0;
    const R = rates(year), n = monthly ? { ...R.ni, ...R.niM } : R.ni;
    const main = Math.max(0, Math.min(gross, n.uel) - n.pt) * n.main;
    const up = Math.max(0, gross - n.uel) * n.upper;
    return r2(main + up);
  }

  function pension({ year, gross, s }) {
    if (!s.pensionOn) return { pre: 0, post: 0 };
    const a = s.freq === 'monthly' ? rates(year).aeM : rates(year).ae;
    const q = Math.max(0, Math.min(gross, a.upper) - a.lower);
    const c = q * (Number(s.pensionPct) || 0) / 100;
    return s.pensionMethod === 'ras' ? { pre: 0, post: r2(c * 0.8) } : { pre: r2(c), post: 0 };
  }

  function shiftHours(sh) {
    if (sh.type === 'leave') return Math.max(0, Number(sh.hours) || 0);
    let a = toMin(sh.start), b = toMin(sh.end);
    if (a == null || b == null) return 0;
    if (b <= a) b += 1440;
    return Math.max(0, (b - a - (Number(sh.brk) || 0)) / 60);
  }
  function toMin(t) { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; }
  function shiftPay(sh, s) {
    const h = shiftHours(sh), rate = Number(sh.rate) || Number(s.rate) || 0;
    const base = h * rate;
    const hol = s.holiday && sh.type !== 'leave' ? base * 0.1207 : 0;
    return { hours: h, base: r2(base), holiday: r2(hol), extra: r2(Number(sh.extra) || 0), pay: r2(base + hol + (Number(sh.extra) || 0)) };
  }

  // --- schedule ---
  function sched(s) {
    if (s.freq === 'monthly') return schedMonthly(s);
    const a = dn(s.anchor), off = Number(s.offset) || 0;
    return {
      kOf: date => Math.floor((dn(date) - a) / 14),
      start: k => a + 14 * k,
      end: k => a + 14 * k + 13,
      payday: k => a + 14 * k + 13 + off,
      periodNo(k) {
        const pd = a + 14 * k + 13 + off, y = taxYearOf(pd), apr6 = Date.UTC(y, 3, 6) / 864e5;
        const k0 = Math.ceil((apr6 - (a + 13 + off)) / 14);
        return { year: y, no: k - k0 + 1 };
      }
    };
  }

  // Monthly: period k = months since year 0, running from day `monthDay` to the day before it next month.
  function schedMonthly(s) {
    const md = Math.min(28, Math.max(1, Number(s.monthDay) || 1)), off = Number(s.offset) || 0;
    const start = k => Date.UTC(Math.floor(k / 12), ((k % 12) + 12) % 12, md) / 864e5;
    const end = k => start(k + 1) - 1;
    const payday = k => end(k) + off;
    return {
      monthly: true,
      kOf(date) { const [y, m, d] = date.split('-').map(Number); let k = y * 12 + m - 1; if (d < md) k--; return k; },
      start, end, payday,
      periodNo(k) {
        const pd = new Date(payday(k) * 864e5), y = taxYearOf(payday(k));
        const mo = pd.getUTCMonth(), day = pd.getUTCDate();
        const no = ((mo - (day >= 6 ? 3 : 4)) % 12 + 12) % 12 + 1;
        return { year: y, no };
      }
    };
  }

  // Compute every period that has shifts (plus extraKs). Returns map k -> breakdown.
  function computeAll(shifts, s, extraKs = []) {
    const S = sched(s), byK = new Map();
    for (const sh of shifts) {
      const k = S.kOf(sh.date);
      if (!byK.has(k)) byK.set(k, []);
      byK.get(k).push(sh);
    }
    for (const k of extraKs) if (!byK.has(k)) byK.set(k, []);
    const ks = [...byK.keys()].sort((a, b) => a - b);
    const cums = {}, out = new Map();
    for (const k of ks) {
      const { year, no } = S.periodNo(k);
      if (!cums[year]) {
        const usePrev = Number(s.prevYear) === year;
        cums[year] = { pay: usePrev ? Number(s.prevPay) || 0 : 0, tax: usePrev ? Number(s.prevTax) || 0 : 0, pre: 0 };
      }
      const cum = cums[year], list = byK.get(k);
      let hours = 0, leaveHours = 0, leavePay = 0, base = 0, holiday = 0, extra = 0;
      for (const sh of list) {
        const p = shiftPay(sh, s);
        if (sh.type === 'leave') { leaveHours += p.hours; leavePay += p.base; } else hours += p.hours;
        base += p.base; holiday += p.holiday; extra += p.extra;
      }
      const gross = r2(base + holiday + extra);
      const pen = pension({ year, gross, s });
      const monthly = s.freq === 'monthly';
      const t = incomeTax({ year, period: no, gross, prePension: pen.pre, cum, code: s.code, monthly });
      const ni = nationalInsurance({ year, gross, exempt: s.niExempt, monthly });
      const net = r2(gross - t.tax - ni - pen.pre - pen.post);
      cum.pay += gross; cum.pre += pen.pre; cum.tax += t.tax;
      out.set(k, {
        k, year, yearLabel: rates(year).label, exactRates: rates(year).exact, periodNo: no,
        start: ymd(S.start(k)), end: ymd(S.end(k)), payday: ymd(S.payday(k)),
        shifts: list, hours: Math.round(hours * 100) / 100, leaveHours: Math.round(leaveHours * 100) / 100, leavePay: r2(leavePay), base: r2(base), holiday: r2(holiday), extra: r2(extra),
        monthly, gross, tax: t.tax, ni, pension: r2(pen.pre + pen.post), net, nonCum: t.nonCum
      });
    }
    return out;
  }

  const api = { YEARS, rates, parseCode, incomeTax, nationalInsurance, pension, shiftHours, shiftPay, sched, computeAll, dn, ymd, taxYearOf, r2 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else g.UKPay = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
