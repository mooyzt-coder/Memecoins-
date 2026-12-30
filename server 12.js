// Trade Bot 2.0 – NUR PAPER-TRADING (Spielgeld, keine Wallet, keine Schlüssel)
// Render: PASSWORT (Pflicht) · optional GROQ_API_KEY, SOLANA_RPC · NODE_VERSION=22
import http from 'node:http';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

const PASSWORT = process.env.PASSWORT;
const KI_KEY = process.env.GROQ_API_KEY;
const KI_MODELL = process.env.GROQ_MODELL || 'openai/gpt-oss-120b';
const DATEI = process.env.DATEI || './stand.json';
const RPC = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';

const R = {
  startGeld: 1000,
  tagesLimit: 10,                                  // % Tagesverlust, dann keine neuen Käufe
  maxAnteil: { gross: 0.15, meme: 0.10, neu: 0.05 }, // höchster Einsatz je Trade
  kosten: { gross: 0.0015, meme: 0.013, neu: 0.02 }, // Gebühr + Slippage je Kauf bzw. Verkauf (Schätzung)
  minBeispiele: { gross: 200, meme: 60, neu: 300 },  // so viel Erfahrung braucht der Algorithmus
  maxBeispiele: 1500,
  liquiditaet: 30000, alterMinuten: 60, maxRisiko: 30
};
const GROSSE = { BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', XRP: 'ripple', DOGE: 'dogecoin', ADA: 'cardano',
  LINK: 'chainlink', AVAX: 'avalanche-2', SHIB: 'shiba-inu', PEPE: 'pepe', BONK: 'bonk', WIF: 'dogwifcoin' };
const KEINE_MEMES = new Set(['SOL', 'WSOL', 'USDC', 'USDT', 'USD1', 'PYUSD', 'JUP', 'WBTC', 'CBBTC', 'WETH', 'JITOSOL', 'MSOL']);
const ARTEN = ['neu', 'meme', 'gross'];
const MERKMALE = { neu: 7, meme: 9, gross: 8 };

// ---------- Kleinkram ----------
let log = [];
function melden(t) {
  if (log[0]?.endsWith(' · ' + t)) return;
  log.unshift(new Date().toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin' }) + ' · ' + t);
  log = log.slice(0, 60);
}
const warte = ms => new Promise(f => setTimeout(f, ms));
const rund = x => Math.round(x * 1000) / 1000 || 0;
const grenze = (x, a, b) => Math.min(b, Math.max(a, x)) || 0;
const mittel = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const sauber = n => String(n || '').replace(/[^\p{L}\p{N} $._-]/gu, '').slice(0, 20) || '?';
const bildUrl = u => typeof u === 'string' && u.startsWith('https://') && !u.includes('missing') ? u : null;
async function holen(url, opt = {}) {
  const res = await fetch(url, { ...opt, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(new URL(url).host + ': Fehler ' + res.status);
  return res.json();
}

// ---------- Speicher: Spielstand und Erfahrung ----------
const frisch = () => ({ an: false, geld: R.startGeld, offen: {}, verlauf: [], pause: {}, wieder: {}, tag: '',
  tagStart: R.startGeld, maxOffen: 6, was: 'alle', mut: 1, sw: 15, sz: 120, kurve: [] });
const lesen = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const schreiben = (f, d) => {
  try { writeFileSync(f + '.tmp', JSON.stringify(d)); renameSync(f + '.tmp', f); }
  catch (e) { melden('Speichern: ' + e.message); }
};
let S = { ...frisch(), ...lesen(DATEI) };
if (S.was === 'sniper') S.was = 'neu';
const speichern = () => schreiben(DATEI, S);

const H = { neu: [], meme: [], gross: [], test: { neu: { ja: [], alle: [] }, meme: { ja: [], alle: [] }, gross: { ja: [], alle: [] } } };
const streuung = {};
let hirnNeu = false;
const zahlen = a => Array.isArray(a) && a.every(Number.isFinite);
function hirnSetzen(q) {
  for (const art of ARTEN) {
    if (Array.isArray(q?.[art]))
      H[art] = q[art].filter(z => zahlen(z) && z.length === MERKMALE[art] + 1).slice(-R.maxBeispiele);
    const t = q?.test?.[art];
    if (t && zahlen(t.ja) && zahlen(t.alle)) H.test[art] = { ja: t.ja.slice(-500), alle: t.alle.slice(-500) };
    delete streuung[art];
  }
}
hirnSetzen(lesen(DATEI + '.hirn'));
setInterval(() => { if (hirnNeu) { hirnNeu = false; schreiben(DATEI + '.hirn', H); } }, 30000);

// ================= DER ALGORITHMUS =================
// Er vergleicht jeden Coin mit den ähnlichsten früheren Fällen (k-nächste-Nachbarn)
// und schaut, was aus denen nach Gebühren geworden ist.
function schaetzen(art, m) {
  const d = H[art], n = MERKMALE[art];
  if (d.length < R.minBeispiele[art]) return null;
  streuung[art] ??= Array.from({ length: n }, (_, i) => {
    const w = d.map(z => z[i]), mw = mittel(w);
    return Math.sqrt(mittel(w.map(v => (v - mw) ** 2))) || 1;
  });
  const st = streuung[art];
  const nah = d.map(z => { let s = 0; for (let i = 0; i < n; i++) s += ((m[i] - z[i]) / st[i]) ** 2; return [s, z[n]]; })
    .sort((a, b) => a[0] - b[0]).slice(0, Math.min(60, Math.round(2 * Math.sqrt(d.length)))).map(a => a[1]);
  const mw = mittel(nah), sd = Math.sqrt(mittel(nah.map(y => (y - mw) ** 2)));
  // "sicher" zieht die Unsicherheit ab: je vorsichtiger eingestellt, desto mehr
  return { erwartet: mw, sicher: mw - S.mut * sd / Math.sqrt(nah.length), quote: nah.filter(y => y > 0).length / nah.length };
}
// lernt: zu wenig Erfahrung · pause: seine Ja-Entscheidungen machen im Test Minus · aktiv
function zustand(art) {
  if (H[art].length < R.minBeispiele[art]) return 'lernt';
  const ja = H.test[art].ja.slice(-150);
  return ja.length >= 30 && mittel(ja) <= 0 ? 'pause' : 'aktiv';
}
const darfKaufen = (art, u) => zustand(art) === 'aktiv' && !!u && u.sicher > 0;
const begruendung = u => `Algorithmus: erwartet ${u.erwartet > 0 ? '+' : ''}${u.erwartet.toFixed(1)} %, ${(u.quote * 100).toFixed(0)} % ähnlicher Fälle im Plus`;

// ---------- Ausstiegsregeln (gleich für echte und beobachtete Trades) ----------
function neuePosition(art, preis, atr) {
  const stop = art === 'neu' ? 15 : art === 'meme' ? 20 : grenze(3 * atr, 1.5, 8);
  return { art, start: preis, hoch: preis, stop, nachzieh: art === 'gross' ? stop * 0.6 : art === 'meme' ? 25 : 15, zeit: Date.now() };
}
const dauer = p => p.art === 'neu' ? S.sz * 1000 : p.art === 'meme' ? 6 * 3600000 : 48 * 3600000;
const laeuft = p => (p.hoch / p.start - 1) * 100 >= p.stop;
const sicherung = p => Math.max(p.hoch * (1 - p.nachzieh / 100), p.start * (1 + 2 * R.kosten[p.art] + 0.005));
function ausstieg(p, preis) {
  p.hoch = Math.max(p.hoch, preis);
  if ((preis / p.start - 1) * 100 <= -p.stop) return 'Verlustgrenze';
  if (laeuft(p) && preis <= sicherung(p)) return 'Gewinn gesichert';
  if (p.art === 'neu') {
    const l = p.letzte = [...(p.letzte || []), preis].slice(-20);
    if (!laeuft(p) && l.length >= 4 && l.at(-1) < l.at(-2) && l.at(-2) < l.at(-3) && l.at(-3) < l.at(-4) && l.at(-1) < l.at(-4) * 0.92)
      return 'Abwärtsmuster';
    if (l.length === 20 && l.every(x => x === preis)) return 'keine Käufe mehr';
  }
  // Gewinner haben kein Zeitlimit
  return !laeuft(p) && Date.now() - p.zeit > dauer(p) ? 'Zeit abgelaufen' : null;
}

// ---------- Beobachtete Trades: lernen ohne zu kaufen ----------
const schatten = new Map();
function schattenStart(art, x, merkmale, preis, u) {
  const key = art + ':' + x.id;
  if (!preis || schatten.has(key) || [...schatten.values()].filter(s => s.art === art).length >= (art === 'neu' ? 60 : 50)) return;
  schatten.set(key, { ...neuePosition(art, preis), key, id: x.id, pool: x.pool, kurve: x.kurve, m: merkmale, ja: u ? u.sicher > 0 : null });
}
function schattenPreis(s, preis) {
  const alter = Date.now() - s.zeit, ende = alter > (s.art === 'neu' ? 5 * 60000 : 60 * 60000);
  if (!preis) { if (ende) schatten.delete(s.key); return; }
  if (!ausstieg(s, preis) && !ende) return;
  schatten.delete(s.key);
  const k = R.kosten[s.art], y = (preis * (1 - k) / (s.start * (1 + k)) - 1) * 100;
  H[s.art].push([...s.m.map(rund), rund(grenze(y, -90, 100))]);
  if (H[s.art].length > R.maxBeispiele) H[s.art].shift();
  if (s.ja !== null) { // ehrlicher Test: die Entscheidung stand fest, bevor das Ergebnis bekannt war
    const t = H.test[s.art];
    t.alle = [...t.alle, rund(y)].slice(-500);
    if (s.ja) t.ja = [...t.ja, rund(y)].slice(-500);
  }
  delete streuung[s.art];
  hirnNeu = true;
}

// ---------- Handel mit Spielgeld ----------
const kurs = {};
const aktiv = art => S.an && (S.was === 'alle' || S.was === art);
const wertVon = p => p.einsatz / p.start * (kurs[p.id] || p.start) * (1 - R.kosten[p.art]);
const gesamt = () => S.geld + Object.values(S.offen).reduce((s, p) => s + wertVon(p), 0);
const offene = art => Object.values(S.offen).filter(p => p.art === art);
function tagPruefen() {
  const heute = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  if (S.tag !== heute) { S.tag = heute; S.tagStart = gesamt(); speichern(); }
  return (gesamt() / S.tagStart - 1) * 100 > -R.tagesLimit;
}
// nach dem Verkauf 10 Minuten Pause; nach Verlust 6 Stunden lang nur über dem Verkaufskurs
function gesperrt(id, preis) {
  if (S.pause[id] > Date.now()) return true;
  const w = S.wieder[id];
  return !!(preis && w && w.bis > Date.now() && preis <= w.kurs);
}
function kaufen(x, preis, grund, staerke, atr) {
  if (!aktiv(x.art) || S.offen[x.id] || Object.keys(S.offen).length >= S.maxOffen || gesperrt(x.id, preis) || !tagPruefen()) return false;
  if (x.art === 'neu' && S.was === 'alle' && offene('neu').length >= 2) return false;
  const anteil = 0.03 + grenze(staerke, 0, 1) * (R.maxAnteil[x.art] - 0.03);
  const einsatz = Math.min(gesamt() * anteil, S.geld / (1 + R.kosten[x.art]));
  if (einsatz < 10) return false;
  kurs[x.id] = preis;
  S.geld -= einsatz * (1 + R.kosten[x.art]);
  S.offen[x.id] = { ...x, ...neuePosition(x.art, preis, atr), einsatz, grund, spur: [preis], gesehen: Date.now() };
  melden(`Gekauft ${x.name} für ${einsatz.toFixed(0)} $`);
  speichern();
  return true;
}
function verkaufen(id, grund) {
  const p = S.offen[id];
  if (!p) return;
  const erloes = wertVon(p), ergebnis = erloes - p.einsatz * (1 + R.kosten[p.art]), preis = kurs[id] || p.start;
  S.geld += erloes;
  delete S.offen[id];
  delete kurs[id];
  S.pause[id] = Date.now() + 10 * 60000;
  if (ergebnis < 0) S.wieder[id] = { kurs: preis, bis: Date.now() + 6 * 3600000 };
  else delete S.wieder[id];
  S.verlauf.splice(999);
  S.verlauf.unshift({ zeit: new Date().toISOString(), id, name: p.name, art: p.art, img: p.img, uri: p.uri, pool: p.pool,
    grund, kaufgrund: p.grund, ergebnis, einsatz: p.einsatz, bewegung: (preis / p.start - 1) * 100, minuten: (Date.now() - p.zeit) / 60000 });
  melden(`Verkauft ${p.name}: ${ergebnis.toFixed(2)} $ (${grund})`);
  speichern();
}
function kursNeu(p, preis) {
  if (S.offen[p.id] !== p) return;
  kurs[p.id] = preis;
  p.gesehen = Date.now();
  if (Date.now() - (p.spurZeit || 0) > (p.art === 'neu' ? 2000 : 30000)) { p.spur = [...(p.spur || []), preis].slice(-60); p.spurZeit = Date.now(); }
  const grund = ausstieg(p, preis);
  if (grund) verkaufen(p.id, grund);
}

// ---------- Kursquellen ----------
const BIN = 'https://data-api.binance.vision/api/v3';
const kerze = k => ({ t: k[0] / 1000, h: +k[2], l: +k[3], c: +k[4], v: +k[5] });
const fertig = a => a.filter(k => k.t + 900 <= Date.now() / 1000);
const kerzen = async s => fertig((await holen(`${BIN}/klines?symbol=${s}USDT&interval=15m&limit=200`)).map(kerze));
async function preiseGross(namen) {
  const d = await holen(`${BIN}/ticker/price?symbols=` + encodeURIComponent(JSON.stringify(namen.map(n => n + 'USDT'))));
  return Object.fromEntries(d.map(x => [x.symbol.slice(0, -4), +x.price]));
}
async function preiseMeme(pools) {
  const aus = {};
  for (let i = 0; i < pools.length; i += 30) {
    const d = await holen('https://api.dexscreener.com/latest/dex/pairs/solana/' + pools.slice(i, i + 30).join(','));
    for (const p of d.pairs || []) if (+p.priceUsd > 0) aus[p.pairAddress] = { preis: +p.priceUsd, img: bildUrl(p.info?.imageUrl) };
  }
  return aus;
}
// Preis und SOL-Bestand direkt aus der Bonding-Curve von pump.fun
async function kurvenLesen(adressen) {
  const d = await holen(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts',
      params: [adressen, { encoding: 'base64', commitment: 'processed' }] }) });
  if (!d.result) throw new Error('Solana-RPC: ' + (d.error?.message || 'keine Antwort'));
  return d.result.value.map(k => {
    if (!k) return null;
    const b = Buffer.from(k.data[0], 'base64');
    if (b.length < 24) return null;
    const token = Number(b.readBigUInt64LE(8)), sol = Number(b.readBigUInt64LE(16));
    return token && sol ? { preis: sol / token, sol: b.length >= 40 ? Number(b.readBigUInt64LE(32)) / 1e9 : 0 } : null;
  });
}
let geckoFrei = 0;
async function gecko(pfad) {
  const start = Math.max(Date.now(), geckoFrei);
  geckoFrei = start + 7000;
  await warte(start - Date.now());
  return holen('https://api.geckoterminal.com/api/v2/networks/solana' + pfad);
}
const grossBild = {};
async function bilderLaden() {
  try {
    const d = await holen('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=' + Object.values(GROSSE).join(','));
    for (const c of d) {
      const s = Object.keys(GROSSE).find(k => GROSSE[k] === c.id);
      if (s) grossBild[s] = bildUrl(c.image);
    }
  } catch (e) { melden('Bilder: ' + e.message); setTimeout(bilderLaden, 180000); }
}

// ---------- Optionale KI (kann nur ablehnen oder verkaufen) ----------
async function ki(system, daten) {
  const d = await holen('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST', headers: { authorization: 'Bearer ' + KI_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: KI_MODELL, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(daten) }] }) });
  return JSON.parse(d.choices[0].message.content);
}
let kiZuletzt = 0, kiUrteil = 0;
async function kiErlaubt(daten) {
  if (!KI_KEY || Date.now() - kiZuletzt < 15 * 60000) return true;
  kiZuletzt = Date.now();
  try {
    const a = await ki('Du bist Risikoprüfer für Paper-Trading. Antworte nur als JSON: {"kaufen": true oder false}', daten);
    if (a.kaufen === false) melden('KI lehnt ab: ' + daten.name);
    return a.kaufen !== false;
  } catch (e) { melden(e.message); return true; }
}

// ---------- Rug-Check ----------
const rugCache = new Map();
async function sicher(mint) {
  const alt = rugCache.get(mint);
  if (alt && Date.now() - alt.zeit < 3600000) return alt.ok;
  const r = await holen(`https://api.rugcheck.xyz/v1/tokens/${mint}/report/summary`);
  const ok = typeof r.score_normalised === 'number' && r.score_normalised <= R.maxRisiko &&
    Array.isArray(r.risks) && !r.risks.some(x => x.level === 'danger');
  rugCache.set(mint, { ok, zeit: Date.now() });
  return ok;
}

// ---------- Top-30-Trend-Memes ----------
let trendListe = [], naechsterTrend = 0;
const zuletztBeobachtet = new Map();
const merkmaleMeme = c => [grenze(c.m5, -50, 100), grenze(c.h1, -90, 500), grenze(c.h6, -90, 1000),
  c.kaeufe / (c.kaeufe + c.verkaeufe || 1), c.kaeufe1 / (c.kaeufe1 + c.verkaeufe1 || 1), c.leute / (c.leute + c.weg || 1),
  Math.log10(c.liq + 1), grenze(c.vol1 / (c.liq || 1), 0, 50), Math.log10(c.alter / 3600000 + 1)];

async function trendLaden() {
  const liste = [], gesehen = new Set();
  for (const seite of [1, 2]) {
    const d = await gecko('/trending_pools?include=base_token&duration=1h&page=' + seite);
    const bilder = new Map((d.included || []).map(t => [t.id, bildUrl(t.attributes?.image_url)]));
    for (const p of d.data) {
      const x = p.attributes, tid = p.relationships.base_token.data.id, mint = tid.replace('solana_', '');
      const name = sauber(x.name.split(' / ')[0]);
      if (liste.length >= 30 || gesehen.has(mint) || KEINE_MEMES.has(name.toUpperCase()) || GROSSE[name.toUpperCase()]) continue;
      gesehen.add(mint);
      const t5 = x.transactions?.m5 || {}, t1 = x.transactions?.h1 || {}, w = x.price_change_percentage || {};
      liste.push({ id: mint, name, pool: x.address, img: bilder.get(tid), m5: +w.m5 || 0, h1: +w.h1 || 0, h6: +w.h6 || 0,
        kaeufe: +t5.buys || 0, verkaeufe: +t5.sells || 0, kaeufe1: +t1.buys || 0, verkaeufe1: +t1.sells || 0,
        leute: +t1.buyers || 0, weg: +t1.sellers || 0, liq: +x.reserve_in_usd || 0, vol1: +x.volume_usd?.h1 || 0,
        alter: Date.now() - Date.parse(x.pool_created_at) || 0 });
    }
  }
  return liste;
}
async function trendPruefen(c, dex) {
  const preis = dex?.preis;
  c.img ||= dex?.img;
  if (!(c.liq >= R.liquiditaet && c.alter >= R.alterMinuten * 60000)) { c.status = 'zu neu oder zu klein'; return; }
  const m = merkmaleMeme(c), u = schaetzen('meme', m);
  if (!(Date.now() - zuletztBeobachtet.get(c.id) < 15 * 60000)) {
    zuletztBeobachtet.set(c.id, Date.now());
    schattenStart('meme', c, m, preis, u);
  }
  const z = zustand('meme');
  const regel = c.h1 >= 15 && c.m5 >= 2 && c.kaeufe >= 30 && c.kaeufe > c.verkaeufe * 1.2;
  const kauf = z === 'lernt' ? regel : darfKaufen('meme', u);
  c.status = S.offen[c.id] ? 'im Depot' : kauf ? 'Kaufsignal' : z === 'pause' ? 'kein Vorteil' : 'beobachtet';
  if (!kauf || !preis || S.offen[c.id] || gesperrt(c.id, preis) || Object.keys(S.offen).length >= S.maxOffen) return;
  if (!await sicher(c.id)) { c.status = 'Rug-Check nicht bestanden'; return; }
  if (!await kiErlaubt({ name: c.name, merkmale: m })) return;
  kaufen({ id: c.id, name: c.name, art: 'meme', pool: c.pool, img: c.img }, preis,
    z === 'lernt' ? `Lernphase: Trend +${c.h1.toFixed(0)} % in 1 h` : begruendung(u), z === 'lernt' ? 0 : u.sicher / 10);
}
async function trendScan() {
  try {
    if (aktiv('meme') && Date.now() >= naechsterTrend) {
      naechsterTrend = Date.now() + 75000;
      trendListe = await trendLaden();
      const dex = await preiseMeme(trendListe.map(c => c.pool));
      for (const c of [...trendListe].sort((a, b) => b.h1 - a.h1)) {
        if (!aktiv('meme')) break;
        try { await trendPruefen(c, dex[c.pool]); } catch (e) { melden(e.message); }
      }
    }
  } catch (e) { melden(e.message); }
  setTimeout(trendScan, 3000);
}

// ---------- Große Coins: Analyse und Lernen aus alten Kursen ----------
function ema(werte, n) {
  const k = 2 / (n + 1);
  let e = werte[0];
  return werte.map(w => (e = w * k + e * (1 - k)));
}
function analyse(a) {
  if (a.length < 100) return null;
  const c = a.map(k => k.c), i = c.length - 1, e20 = ema(c, 20), e50 = ema(c, 50);
  let plus = 0, minus = 0, atr = 0;
  for (let j = i - 13; j <= i; j++) {
    const d = c[j] - c[j - 1];
    if (d > 0) plus += d; else minus -= d;
    atr += Math.max(a[j].h - a[j].l, Math.abs(a[j].h - c[j - 1]), Math.abs(a[j].l - c[j - 1])) / 14;
  }
  const rsi = plus + minus ? 100 * plus / (plus + minus) : 50;
  const schnittVol = a.slice(i - 20, i).reduce((s, k) => s + k.v, 0) / 20;
  const vol = schnittVol ? a[i].v / schnittVol : 0;
  const abstand = atr ? (c[i] - e20[i]) / atr : 0, trend = (e20[i] / e50[i] - 1) * 100, atrP = atr / c[i] * 100;
  const muster = c[i] < c[i - 1] && vol >= 2 && c[i - 1] - c[i] > atr ? 'starker Verkaufsdruck'
    : c[i] < e20[i] && c[i - 1] < e20[i - 1] && trend < 0 ? 'Trend gebrochen' : null;
  return { atr: atrP, muster, rsi,
    x: [rsi, Math.log1p(vol), abstand, trend, atrP, (c[i] / Math.max(...c.slice(i - 48, i)) - 1) * 100,
      (c[i] / c[i - 12] - 1) * 100, (c[i] / c[i - 96] - 1) * 100] };
}
async function historie(sym) {
  let a = [], ende = Date.now();
  for (let i = 0; i < 3; i++) {
    const teil = await holen(`${BIN}/klines?symbol=${sym}USDT&interval=15m&limit=1000&endTime=${ende}`);
    if (!teil.length) break;
    a = teil.map(kerze).concat(a);
    ende = teil[0][0] - 1;
  }
  return fertig(a);
}
let grossGelernt = 0, grossText = '';
async function grossLernen() {
  const proben = [], k = R.kosten.gross;
  for (const sym of Object.keys(GROSSE)) {
    grossText = 'Lernt aus alten Kursen: ' + sym;
    const a = await historie(sym);
    if (a.length < 500) continue;
    const an = [];
    for (let i = 199; i < a.length; i++) { an[i] = analyse(a.slice(i - 199, i + 1)); if (i % 50 === 0) await warte(0); }
    for (let i = 199; i < a.length - 1; i += 12) {
      const p = { ...neuePosition('gross', a[i].c, an[i].atr), zeit: a[i].t * 1000 };
      for (let j = i + 1; j < a.length; j++) {
        const linie = Math.max(p.start * (1 - p.stop / 100), laeuft(p) ? sicherung(p) : 0);
        const raus = a[j].l <= linie ? linie : an[j].muster || (!laeuft(p) && a[j].t * 1000 - p.zeit > dauer(p)) ? a[j].c : null;
        if (raus) { proben.push({ start: p.zeit, ende: a[j].t * 1000, m: an[i].x, y: (raus * (1 - k) / (p.start * (1 + k)) - 1) * 100 }); break; }
        p.hoch = Math.max(p.hoch, a[j].h);
      }
    }
  }
  grossText = '';
  if (proben.length < 600) throw new Error('Zu wenig Kursdaten zum Lernen');
  proben.sort((a, b) => a.start - b.start);
  const schnitt = proben[Math.floor(proben.length * 2 / 3)].start;
  const zeile = p => [...p.m.map(rund), rund(grenze(p.y, -90, 100))];
  // Test: aus den ersten zwei Dritteln lernen, auf dem letzten Drittel prüfen
  H.gross = proben.filter(p => p.ende < schnitt).slice(-R.maxBeispiele).map(zeile);
  delete streuung.gross;
  const ja = [], alle = [], test = proben.filter(p => p.start >= schnitt);
  for (let i = 0; i < test.length; i += 2) {
    const u = schaetzen('gross', test[i].m);
    if (!u) break;
    alle.push(rund(test[i].y));
    if (u.sicher > 0) ja.push(rund(test[i].y));
    if (i % 40 === 0) await warte(0);
  }
  H.test.gross = { ja: ja.slice(-500), alle: alle.slice(-500) };
  H.gross = proben.slice(-R.maxBeispiele).map(zeile);
  delete streuung.gross;
  hirnNeu = true;
  grossGelernt = Date.now();
}
let grossInfo = [], naechsteSuche = 0;
async function grossSuche() {
  try {
    if (aktiv('gross') && Date.now() >= naechsteSuche) {
      naechsteSuche = Date.now() + 180000;
      if (Date.now() - grossGelernt > 6 * 3600000) await grossLernen();
      const info = [], treffer = [];
      for (const sym of Object.keys(GROSSE)) {
        const a = analyse(await kerzen(sym));
        if (!a) continue;
        const u = schaetzen('gross', a.x);
        info.push({ name: sym, erwartet: u ? u.erwartet : null, rsi: a.rsi });
        if (darfKaufen('gross', u) && !S.offen[sym] && !gesperrt(sym)) treffer.push({ sym, u, a });
      }
      grossInfo = info.sort((a, b) => b.erwartet - a.erwartet);
      for (const { sym, u, a } of treffer.sort((a, b) => b.u.sicher - a.u.sicher)) {
        if (!aktiv('gross') || Object.keys(S.offen).length >= S.maxOffen) break;
        if (!await kiErlaubt({ name: sym, merkmale: a.x })) continue;
        const preis = (await preiseGross([sym]))[sym];
        if (preis) kaufen({ id: sym, name: sym, art: 'gross' }, preis, begruendung(u), u.sicher, a.atr);
      }
    }
  } catch (e) { grossText = ''; melden(e.message); }
  setTimeout(grossSuche, 3000);
}
async function analyst() {
  try {
    for (const p of offene('gross')) {
      const a = analyse(await kerzen(p.name));
      if (!a?.muster || Date.now() - p.zeit < 15 * 60000) continue;
      const preis = (await preiseGross([p.name]))[p.name];
      if (preis && S.offen[p.id] === p) { kurs[p.id] = preis; verkaufen(p.id, a.muster); }
    }
    const daten = Object.values(S.offen).filter(p => p.art !== 'neu').map(p => ({ id: p.id, name: p.name,
      seitKaufProzent: (((kurs[p.id] || p.start) / p.start - 1) * 100).toFixed(1), trend: trendListe.find(c => c.id === p.id) }));
    if (KI_KEY && daten.length && Date.now() - kiUrteil > 10 * 60000) {
      kiUrteil = Date.now();
      const a = await ki('Du prüfst offene Paper-Trades. Nenne nur Positionen mit klarer Schwäche. Antworte nur als JSON: {"verkaufen": ["id"]}', daten);
      for (const id of Array.isArray(a.verkaufen) ? a.verkaufen : [])
        if (daten.some(d => d.id === id) && S.offen[id] && kurs[id]) verkaufen(id, 'KI-Urteil');
    }
  } catch (e) { melden(e.message); }
  setTimeout(analyst, 60000);
}

// ---------- Brandneue Coins ----------
const beobachtet = new Map(), namen = new Set();
let feed = null, feedStatus = 'aus', feedPause = 0, gesehenNeu = 0;
function neuerCoin(m) {
  if (!aktiv('neu') || !m.mint || !m.bondingCurveKey) return;
  gesehenNeu++;
  const name = sauber(m.symbol);
  if (namen.has(name.toUpperCase())) return;   // Kopien desselben Namens auslassen
  namen.add(name.toUpperCase());
  if (namen.size > 5000) namen.clear();
  if (+m.solAmount > 3 || beobachtet.size >= 30) return; // Ersteller hält viel: Abverkauf-Risiko
  const uri = typeof m.uri === 'string' && /^(https|ipfs):\/\//.test(m.uri) ? m.uri.slice(0, 300) : null;
  beobachtet.set(m.mint, { id: m.mint, name, kurve: m.bondingCurveKey, uri, dev: +m.solAmount || 0, seit: Date.now(), n: 0, wechsel: 0, auf: 0 });
}
function beobachten(c, r) {
  if (r) {
    if (c.erster === undefined) { c.erster = c.hoch = c.letzter = r.preis; c.sol0 = r.sol; }
    else { c.n++; if (r.preis !== c.letzter) { c.wechsel++; if (r.preis > c.letzter) c.auf++; } }
    c.letzter = r.preis;
    c.hoch = Math.max(c.hoch, r.preis);
  }
  const sek = (Date.now() - c.seit) / 1000;
  if (sek < S.sw) return;
  beobachtet.delete(c.id);
  if (!r || !c.n) return;
  const m = [grenze((r.preis / c.erster - 1) * 100, -90, 300), (1 - r.preis / c.hoch) * 100, c.wechsel / c.n,
    c.wechsel ? c.auf / c.wechsel : 0, Math.log1p(Math.max(0, r.sol)), grenze((r.sol - c.sol0) / sek, -5, 5), Math.log1p(c.dev)];
  const u = schaetzen('neu', m);
  schattenStart('neu', c, m, r.preis, u);
  if (darfKaufen('neu', u)) kaufen({ id: c.id, name: c.name, art: 'neu', kurve: c.kurve, uri: c.uri }, r.preis, begruendung(u), u.sicher / 10);
}
function feedPflegen() {
  if (!aktiv('neu')) { beobachtet.clear(); feed?.close(); return; }
  if (feed || Date.now() < feedPause) return;
  if (typeof WebSocket === 'undefined') { feedStatus = 'Node 22 nötig'; return; }
  feed = new WebSocket('wss://pumpportal.fun/api/data');
  feedStatus = 'verbindet';
  feed.onopen = () => { feedStatus = 'verbunden'; feed.send(JSON.stringify({ method: 'subscribeNewToken' })); };
  feed.onmessage = e => { try { neuerCoin(JSON.parse(e.data)); } catch (err) { melden(err.message); } };
  feed.onerror = () => melden('Neue Coins: Verbindungsfehler');
  feed.onclose = () => { feed = null; feedStatus = 'getrennt'; feedPause = Date.now() + 5000; };
}
async function schnellTakt() {
  try {
    feedPflegen();
    const pos = offene('neu'), sch = [...schatten.values()].filter(s => s.art === 'neu');
    const warten = [...beobachtet.values()];
    const alle = [...pos, ...sch, ...warten].slice(0, 100);
    if (alle.length) {
      const r = await kurvenLesen(alle.map(x => x.kurve));
      const wert = new Map(alle.map((x, i) => [x, r[i]]));
      for (const p of pos) {
        if (wert.get(p)) kursNeu(p, wert.get(p).preis);
        else if (Date.now() - p.gesehen > 30000) verkaufen(p.id, 'Kurs nicht mehr abrufbar');
      }
      for (const s of sch) schattenPreis(s, wert.get(s)?.preis);
      for (const c of warten) if (beobachtet.has(c.id) && wert.has(c)) beobachten(c, wert.get(c));
    }
  } catch (e) { melden(e.message); }
  setTimeout(schnellTakt, 1000);
}
// große und Trend-Coins alle 10 Sekunden
async function takt() {
  try {
    const g = offene('gross');
    if (g.length) {
      const d = await preiseGross(g.map(p => p.name));
      for (const p of g) if (d[p.name]) kursNeu(p, d[p.name]);
    }
    const m = offene('meme'), sch = [...schatten.values()].filter(s => s.art === 'meme');
    if (m.length || sch.length) {
      const d = await preiseMeme([...new Set([...m, ...sch].map(x => x.pool))]);
      for (const p of m) {
        p.img ||= d[p.pool]?.img;
        if (d[p.pool]) kursNeu(p, d[p.pool].preis);
        else if (Date.now() - p.gesehen > 30 * 60000) verkaufen(p.id, 'Kurs nicht mehr abrufbar');
      }
      for (const s of sch) schattenPreis(s, d[s.pool]?.preis);
    }
  } catch (e) { melden(e.message); }
  setTimeout(takt, 10000);
}
setInterval(() => {
  if (!S.an && !Object.keys(S.offen).length) return;
  S.kurve = [...S.kurve, +gesamt().toFixed(2)].slice(-720);
  speichern();
}, 60000);

async function stoppen() {
  S.an = false;
  const liste = Object.values(S.offen);
  try {
    const g = offene('gross'), m = offene('meme'), n = offene('neu');
    if (g.length) { const d = await preiseGross(g.map(p => p.name)); for (const p of g) if (d[p.name]) kurs[p.id] = d[p.name]; }
    if (m.length) { const d = await preiseMeme(m.map(p => p.pool)); for (const p of m) if (d[p.pool]) kurs[p.id] = d[p.pool].preis; }
    if (n.length) { const d = await kurvenLesen(n.map(p => p.kurve)); n.forEach((p, i) => { if (d[i]) kurs[p.id] = d[i].preis; }); }
  } catch (e) { melden('Stopp mit letztem Kurs: ' + e.message); }
  for (const p of liste) verkaufen(p.id, 'Stopp');
  speichern();
}

// ---------- Daten für die Webseite ----------
const bildVon = x => x.art === 'gross' ? grossBild[x.name] : x.img;
function status() {
  const alle = S.verlauf, erg = alle.map(v => v.ergebnis);
  const summe = art => alle.filter(v => v.art === art).reduce((s, v) => s + v.ergebnis, 0);
  return {
    an: S.an, bremse: S.an && !tagPruefen(), wert: gesamt(), frei: S.geld, kurve: S.kurve, ki: !!KI_KEY,
    maxOffen: S.maxOffen, was: S.was, mut: S.mut, sw: S.sw, sz: S.sz,
    offen: Object.values(S.offen).map(p => {
      const preis = kurs[p.id] || p.start;
      return { id: p.id, name: p.name, art: p.art, img: bildVon(p), uri: p.uri, pool: p.pool, einsatz: p.einsatz, wert: wertVon(p),
        gewinn: wertVon(p) - p.einsatz * (1 + R.kosten[p.art]), proz: (preis / p.start - 1) * 100, spur: [...(p.spur || []), preis],
        grund: p.grund, stop: p.stop, zeit: p.zeit };
    }),
    verlauf: alle.slice(0, 80).map(v => ({ ...v, img: bildVon(v) })),
    stat: { n: erg.length, gewinner: erg.filter(x => x > 0).length, summe: erg.reduce((a, b) => a + b, 0),
      beste: erg.length ? Math.max(...erg) : 0, schlecht: erg.length ? Math.min(...erg) : 0,
      neu: summe('neu'), meme: summe('meme'), gross: summe('gross') },
    algo: Object.fromEntries(ARTEN.map(a => {
      const t = H.test[a], ja = t.ja.slice(-150);
      return [a, { n: H[a].length, min: R.minBeispiele[a], zustand: zustand(a), ja: ja.length, jaSchnitt: mittel(ja), alle: t.alle.length, alleSchnitt: mittel(t.alle) }];
    })),
    trend: trendListe.map(c => ({ id: c.id, name: c.name, img: c.img, pool: c.pool, h1: c.h1, m5: c.m5, status: c.status || '' })),
    gross: grossInfo.map(g => ({ ...g, img: grossBild[g.name] })), grossText,
    feed: aktiv('neu') ? `Neue Coins: ${feedStatus} · ${gesehenNeu} gesehen · ${schatten.size} Test-Trades laufen` : '',
    log
  };
}

// ---------- Webseite ----------
const seite = String.raw`<!doctype html><html lang="de"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#121117"><title>Trade Bot</title>
<style>
:root{color-scheme:dark;--bg:#121117;--k:#1d1c25;--k2:#2a2933;--l:#ab9ff2;--g:#2ee58a;--r:#ff6a6a;--t:#96949f;--w:#f5f4fa}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;min-height:100vh;font:15px/1.35 system-ui,-apple-system,sans-serif;background:var(--bg) radial-gradient(80% 340px at 50% 0,#ab9ff233,transparent) no-repeat;color:var(--w);padding:calc(14px + env(safe-area-inset-top)) 16px calc(100px + env(safe-area-inset-bottom))}
main{max-width:34rem;margin:auto}[hidden]{display:none!important}
.kopf{display:flex;justify-content:space-between;gap:8px}
.pille{display:inline-flex;align-items:center;gap:8px;background:var(--k);border-radius:99px;padding:7px 13px;font-size:13px;font-weight:600}
.punkt{width:8px;height:8px;border-radius:50%;background:var(--t)}.an .punkt{background:var(--g);box-shadow:0 0 0 4px #2ee58a33}
.hero{text-align:center;padding:26px 0 4px}
#summe{font-size:3.1rem;font-weight:800;letter-spacing:-.03em;margin:0 0 4px;font-variant-numeric:tabular-nums}
.chip{display:inline-block;border-radius:8px;padding:2px 9px;font-weight:700;font-size:13px;background:var(--k2)}
.plus{color:var(--g)!important}.minus{color:var(--r)!important}.chip.plus{background:#2ee58a1f}.chip.minus{background:#ff6a6a1f}
canvas{display:block;width:100%;height:110px;margin:10px 0}
button,input{font:inherit;color:inherit}
button{font-weight:700;border:0;border-radius:16px;padding:14px;background:var(--k2);cursor:pointer}button:active{transform:scale(.97)}
.lila{background:var(--l);color:#17151f}.breit{width:100%;margin:6px 0}
.zwei{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:8px 0 12px}
.drei{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:8px 0}
.kachel{background:var(--k);border-radius:16px;padding:12px 4px;text-align:center;color:var(--t);font-size:12px}
.kachel b{display:block;font-size:16px;color:var(--w);font-variant-numeric:tabular-nums}
h2{font-size:17px;margin:22px 0 8px}small{color:var(--t);font-size:12.5px}
.z{display:flex;align-items:center;gap:12px;background:var(--k);border-radius:18px;padding:12px 14px;margin:7px 0;cursor:pointer}
.av{position:relative;width:44px;height:44px;border-radius:50%;flex:none;display:grid;place-items:center;font-weight:800;background:linear-gradient(135deg,#ab9ff2,#4b41a8)}
.av img{position:absolute;inset:0;width:100%;height:100%;border-radius:50%;object-fit:cover;background:var(--k2)}
.av i{position:absolute;right:-4px;bottom:-3px;z-index:1;width:19px;height:19px;border-radius:50%;background:var(--bg);display:grid;place-items:center;font-style:normal;font-size:10px}
.mitte{flex:1;min-width:0}.mitte b,.mitte small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.rechts{text-align:right;font-variant-numeric:tabular-nums}.rechts b,.rechts small{display:block}
.spur{width:52px;height:28px;flex:none}
.karte{background:var(--k);border-radius:18px;padding:14px;margin:8px 0}
.zeile{display:flex;justify-content:space-between;align-items:center;gap:10px}
.balken{height:8px;border-radius:9px;background:var(--k2);overflow:hidden;margin:10px 0 6px}.balken div{height:100%;background:var(--l)}
.wahl{display:flex;gap:4px;background:var(--bg);border-radius:14px;padding:4px;margin-top:10px}
.wahl button{flex:1;padding:9px 2px;font-size:13px;background:none;color:var(--t);border-radius:11px}.wahl button.aktiv{background:var(--l);color:#17151f}
input[type=range]{width:100%;accent-color:var(--l)}
input[type=password]{width:100%;background:var(--k2);border:0;border-radius:14px;padding:15px}
nav{position:fixed;left:0;right:0;bottom:0;display:flex;justify-content:center;background:#121117ee;backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-top:1px solid #ffffff12;padding:8px 6px calc(8px + env(safe-area-inset-bottom));z-index:3}
nav button{flex:1;max-width:7rem;background:none;color:var(--t);font-size:11px;padding:5px 0;display:flex;flex-direction:column;align-items:center;gap:3px}
nav button.aktiv{color:var(--l)}nav svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#schleier{position:fixed;inset:0;background:#000b;display:flex;align-items:flex-end;justify-content:center;z-index:5}
#blatt{width:100%;max-width:34rem;max-height:90vh;overflow:auto;background:var(--k);border-radius:26px 26px 0 0;padding:18px 18px calc(24px + env(safe-area-inset-bottom))}
#blatt .spur{width:100%;height:120px;margin:14px 0}
.paar{display:flex;justify-content:space-between;gap:16px;padding:9px 0;border-bottom:1px solid #ffffff10}.paar span{color:var(--t)}.paar b{text-align:right;overflow-wrap:anywhere}
a{display:block;text-align:center;color:var(--l);padding:14px;font-weight:700;text-decoration:none}
#login{position:fixed;inset:0;background:var(--bg);display:grid;place-items:center;z-index:9;padding:24px;text-align:center}
#log div{font-size:12px;color:var(--t);padding:3px 0}
</style>
<div id="login"><form id="form" style="width:100%;max-width:20rem"><h2>Trade Bot</h2><input id="pw" type="password" placeholder="Passwort" autocomplete="current-password"><button class="lila breit">Entsperren</button><small id="falsch"></small></form></div>
<main>
<div class="kopf"><span class="pille" id="status"><span class="punkt"></span><span id="statustext">Verbinde …</span></span><span class="pille">Spielgeld</span></div>
<section data-tab="start">
<div class="hero"><p id="summe">–</p><span class="chip" id="diff">–</span></div>
<canvas id="linie" width="640" height="220"></canvas>
<div class="zwei"><button class="lila" id="start">▶ Start</button><button id="stop">■ Alles verkaufen</button></div>
<div class="drei"><div class="kachel"><b id="frei">–</b>Frei</div><div class="kachel"><b id="quote">–</b>Gewinner</div><div class="kachel"><b id="fertig">–</b>Realisiert</div></div>
<div class="karte zeile" id="kurz" style="cursor:pointer"></div>
<div id="banner"></div>
<h2>Offene Trades</h2><div id="offen"></div>
</section>
<section data-tab="markt" hidden><h2>🔥 Top-30-Trend-Memes</h2><div id="trend"></div><h2>★ Große Coins</h2><div id="gross"></div></section>
<section data-tab="algo" hidden><h2>Algorithmus</h2><small>Er merkt sich bei jedem Coin, wie er aussah, und was danach passiert ist, auch ohne zu kaufen. Gekauft wird nur, wenn ähnliche Fälle nach Gebühren im Plus waren.</small><div id="algo"></div><h2>Protokoll</h2><small id="feed"></small><div id="log"></div></section>
<section data-tab="verlauf" hidden>
<h2>Verlauf</h2>
<div class="drei"><div class="kachel"><b id="anzahl">0</b>Trades</div><div class="kachel"><b id="beste">–</b>Bester</div><div class="kachel"><b id="schlecht">–</b>Schlechtester</div></div>
<div class="drei"><div class="kachel"><b id="s_neu">–</b>⚡ Neue</div><div class="kachel"><b id="s_meme">–</b>🔥 Trend</div><div class="kachel"><b id="s_gross">–</b>★ Große</div></div>
<div id="verlauf"></div><button class="breit" id="export">Als CSV speichern</button>
</section>
<section data-tab="setup" hidden>
<h2>Einstellungen</h2>
<div class="karte">Was handeln?<div class="wahl" data-p="was"><button data-v="alle">Alles</button><button data-v="gross">Große</button><button data-v="meme">Trend</button><button data-v="neu">Neue</button></div></div>
<div class="karte">Wie vorsichtig?<div class="wahl" data-p="mut"><button data-v="0">Mutig</button><button data-v="1">Normal</button><button data-v="2">Streng</button></div></div>
<div class="karte">Trades gleichzeitig <b id="mt"></b><input id="m" type="range" min="1" max="10" step="1"></div>
<div class="karte">Neue Coins: erst beobachten <b id="swt"></b><input id="sw" type="range" min="5" max="60" step="5"></div>
<div class="karte">Neue Coins: ohne Gewinn raus nach <b id="szt"></b><input id="sz" type="range" min="30" max="600" step="30"></div>
<button class="breit" id="reset">Spielgeld zurücksetzen (Gelerntes bleibt)</button>
</section>
</main>
<nav>
<button data-ziel="start" class="aktiv"><svg viewBox="0 0 24 24"><path d="M3 11l9-8 9 8v9a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1z"/></svg>Start</button>
<button data-ziel="markt"><svg viewBox="0 0 24 24"><path d="M3 17l6-6 4 4 8-8M15 7h6v6"/></svg>Markt</button>
<button data-ziel="algo"><svg viewBox="0 0 24 24"><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/><rect x="6" y="6" width="12" height="12" rx="3"/></svg>Algo</button>
<button data-ziel="verlauf"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>Verlauf</button>
<button data-ziel="setup"><svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>Setup</button>
</nav>
<div id="schleier" hidden><div id="blatt"></div></div>
<script>
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
let pw = '', s = null, offenes = null, angemeldet = false;
try { pw = sessionStorage.getItem('pw') || ''; } catch {}
const zahl = x => x.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dollar = x => zahl(x) + ' $';
const vz = x => (x > 0.004 ? '+' : '') + dollar(x);
const pz = x => (x > 0 ? '+' : '') + x.toFixed(1).replace('.', ',') + ' %';
const farbe = x => x > 0.004 ? 'plus' : x < -0.004 ? 'minus' : '';
const ICON = { neu: '⚡', meme: '🔥', gross: '★' }, ART = { neu: 'Neue Coins', meme: 'Trend-Memes', gross: 'Große Coins' };
const post = (pfad, body) => fetch(pfad, { method: 'POST', headers: { 'x-pw': encodeURIComponent(pw) }, body });

/* Coin-Bilder: nie ein fremdes, ohne Bild bleibt der Anfangsbuchstabe */
const avatare = new Map(), meta = new Map();
const tor = u => u && u.startsWith('ipfs://') ? 'https://ipfs.io/ipfs/' + u.slice(7).replace(/^ipfs\//, '') : u;
function metaBild(uri) {
  if (!meta.has(uri)) meta.set(uri, fetch(tor(uri), { referrerPolicy: 'no-referrer' }).then(r => r.json()).then(j => tor(String(j.image || '')))
    .catch(() => { setTimeout(() => meta.delete(uri), 30000); return ''; }));
  return meta.get(uri);
}
function bild(c, wo) {
  const key = wo + (c.id || c.name) + (c.zeit || '');
  let a = avatare.get(key);
  if (!a) {
    if (avatare.size > 600) avatare.clear();
    a = el('div', 'av', c.name.replace('$', '').slice(0, 1).toUpperCase());
    if (c.art) a.append(el('i', '', ICON[c.art]));
    avatare.set(key, a);
  }
  const setzen = url => {
    if (!url || !url.startsWith('https://') || a.dataset.url === url) return;
    a.dataset.url = url;
    const i = new Image(); i.alt = ''; i.referrerPolicy = 'no-referrer'; i.onerror = () => i.remove(); i.src = url; a.append(i);
  };
  if (c.img) setzen(c.img); else if (c.uri && !a.dataset.url) metaBild(c.uri).then(setzen);
  return a;
}
function spur(w) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'polyline');
  svg.setAttribute('viewBox', '0 0 100 40'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('class', 'spur');
  const min = Math.min(...w), d = Math.max(...w) - min || 1;
  p.setAttribute('points', w.map((v, i) => (i / Math.max(1, w.length - 1) * 100) + ',' + (37 - (v - min) / d * 34)).join(' '));
  p.setAttribute('fill', 'none'); p.setAttribute('stroke', w[w.length - 1] >= w[0] ? '#2ee58a' : '#ff6a6a');
  p.setAttribute('stroke-width', '2'); p.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(p); return svg;
}
function zeile(av, titel, unter, rechts, rechtsUnter, wert, klick, mini) {
  const z = el('div', 'z'), m = el('div', 'mitte'), r = el('div', 'rechts');
  m.append(el('b', '', titel), el('small', '', unter));
  r.append(el('b', farbe(wert), rechts), el('small', '', rechtsUnter));
  z.append(av, m); if (mini) z.append(mini); z.append(r);
  if (klick) z.onclick = klick;
  return z;
}
/* nur neu bauen, wenn sich etwas geändert hat, damit Antippen zuverlässig geht */
function liste(id, daten, bauen, leer) {
  const box = $(id), sig = JSON.stringify(daten);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.replaceChildren(...(daten.length ? daten.map(bauen) : [el('small', '', leer)]));
}
const paar = (l, r, cls) => { const d = el('div', 'paar'); d.append(el('span', '', l), el('b', cls || '', r)); return d; };
function adresse(c) {
  return c.art === 'neu' ? ['Auf pump.fun ansehen', 'https://pump.fun/coin/' + encodeURIComponent(c.id)]
    : c.art === 'gross' ? ['Auf CoinGecko suchen', 'https://www.coingecko.com/en/search?query=' + encodeURIComponent(c.name)]
    : ['Auf DexScreener ansehen', 'https://dexscreener.com/solana/' + encodeURIComponent(c.pool || c.id)];
}
function blatt() {
  if (!offenes || !s) { $('schleier').hidden = true; return; }
  const p = offenes.zeit ? s.verlauf.find(v => v.zeit === offenes.zeit) : s.offen.find(o => o.id === offenes.id);
  if (!p) { offenes = null; $('schleier').hidden = true; return; }
  const zu = !offenes.zeit, teile = [], kopf = el('div', 'zeile'), links = el('div', 'zeile'), x = el('button', '', '✕');
  links.append(bild(p, 'blatt'), el('b', '', p.name)); x.onclick = () => { offenes = null; blatt(); };
  kopf.append(links, x); teile.push(kopf);
  if (zu) teile.push(spur(p.spur), paar('Gewinn', vz(p.gewinn), farbe(p.gewinn)), paar('Kurs seit Kauf', pz(p.proz), farbe(p.proz)),
    paar('Einsatz', dollar(p.einsatz)), paar('Wert jetzt', dollar(p.wert)), paar('Warum gekauft', p.grund || '–'),
    paar('Verlustgrenze', pz(-p.stop)), paar('Gehalten', Math.round((Date.now() - p.zeit) / 60000) + ' Min'));
  else teile.push(paar('Ergebnis', vz(p.ergebnis), farbe(p.ergebnis)), paar('Kurs', pz(p.bewegung || 0), farbe(p.bewegung)),
    paar('Einsatz', dollar(p.einsatz)), paar('Warum gekauft', p.kaufgrund || '–'), paar('Warum verkauft', p.grund),
    paar('Gehalten', Math.round(p.minuten || 0) + ' Min'));
  if (p.art !== 'gross') {
    teile.push(paar('Adresse', p.id));
    const k = el('button', 'breit', 'Adresse kopieren'); k.onclick = () => navigator.clipboard.writeText(p.id).then(() => k.textContent = 'Kopiert ✓'); teile.push(k);
  }
  const [t, url] = adresse(p), a = el('a', '', t); a.href = url; a.target = '_blank'; a.rel = 'noreferrer'; teile.push(a);
  if (zu) { const v = el('button', 'lila breit', 'Jetzt verkaufen'); v.onclick = () => { if (confirm(p.name + ' verkaufen?')) { offenes = null; blatt(); ruf('/sell?id=' + encodeURIComponent(p.id)); } }; teile.push(v); }
  $('blatt').replaceChildren(...teile); $('schleier').hidden = false;
}
function diagramm(w) {
  const c = $('linie').getContext('2d'); c.clearRect(0, 0, 640, 220);
  if (w.length < 2) return;
  const min = Math.min(...w) - .5, max = Math.max(...w) + .5, f = w[w.length - 1] >= w[0] - .01 ? '46,229,138' : '255,106,106';
  const pt = w.map((v, i) => [i / (w.length - 1) * 640, 205 - (v - min) / (max - min) * 190]);
  c.beginPath(); pt.forEach(p => c.lineTo(p[0], p[1]));
  c.strokeStyle = 'rgb(' + f + ')'; c.lineWidth = 5; c.lineJoin = 'round'; c.stroke();
  c.lineTo(640, 220); c.lineTo(0, 220); c.closePath();
  const g = c.createLinearGradient(0, 0, 0, 220); g.addColorStop(0, 'rgba(' + f + ',.28)'); g.addColorStop(1, 'rgba(' + f + ',0)');
  c.fillStyle = g; c.fill();
}
const ZUSTAND = { lernt: 'Lernt', aktiv: 'Aktiv', pause: 'Pausiert' };
const ERKLAERT = { lernt: { neu: 'Kauft noch nichts, schaut erst zu.', meme: 'Kauft solange klein nach festen Regeln.', gross: 'Lernt aus alten Kursen, sobald er läuft.' },
  aktiv: { neu: 'Kauft, wenn er einen Vorteil sieht.', meme: 'Kauft, wenn er einen Vorteil sieht.', gross: 'Kauft, wenn er einen Vorteil sieht.' },
  pause: { neu: 'Kein Vorteil im Test, er kauft nicht.', meme: 'Kein Vorteil im Test, er kauft nicht.', gross: 'Kein Vorteil im Test, er kauft nicht.' } };
function algoKarte(art) {
  const a = s.algo[art], k = el('div', 'karte'), oben = el('div', 'zeile');
  oben.append(el('b', '', ICON[art] + ' ' + ART[art]), el('span', 'chip ' + (a.zustand === 'aktiv' ? 'plus' : a.zustand === 'pause' ? 'minus' : ''), ZUSTAND[a.zustand]));
  k.append(oben, el('small', '', (art === 'gross' && s.grossText) || ERKLAERT[a.zustand][art]));
  if (a.zustand === 'lernt') {
    const b = el('div', 'balken'), f = el('div'); f.style.width = Math.min(100, 100 * a.n / a.min) + '%'; b.append(f);
    k.append(b, el('small', '', a.n + ' von ' + a.min + ' Beispielen'));
  } else {
    k.append(paar('Test: wenn er Ja sagt', a.ja ? pz(a.jaSchnitt) + ' (' + a.ja + ')' : 'noch keine Fälle', a.ja ? farbe(a.jaSchnitt) : ''),
      paar('Test: alle Coins', a.alle ? pz(a.alleSchnitt) + ' (' + a.alle + ')' : '–', a.alle ? farbe(a.alleSchnitt) : ''));
  }
  return k;
}
function zeichnen() {
  $('status').className = 'pille' + (s.an ? ' an' : '');
  $('statustext').textContent = (s.bremse ? 'Tagesbremse' : s.an ? 'Läuft' : 'Aus') + (s.ki ? ' · mit KI' : '');
  $('summe').textContent = dollar(s.wert);
  const d = s.wert - 1000; $('diff').textContent = vz(d) + ' (' + pz(d / 10) + ')'; $('diff').className = 'chip ' + farbe(d);
  diagramm([1000, ...s.kurve, s.wert]);
  $('frei').textContent = zahl(s.frei) + ' $';
  $('quote').textContent = s.stat.n ? Math.round(100 * s.stat.gewinner / s.stat.n) + ' %' : '–';
  for (const [id, w] of [['fertig', s.stat.summe], ['beste', s.stat.beste], ['schlecht', s.stat.schlecht], ['s_neu', s.stat.neu], ['s_meme', s.stat.meme], ['s_gross', s.stat.gross]]) {
    $(id).textContent = vz(w); $(id).className = farbe(w);
  }
  $('anzahl').textContent = s.stat.n;
  $('kurz').replaceChildren(el('b', '', 'Algorithmus'), el('small', '', ['neu', 'meme', 'gross'].map(a => ICON[a] + ' ' + ZUSTAND[s.algo[a].zustand] +
    (s.algo[a].zustand === 'lernt' ? ' ' + Math.min(99, Math.floor(100 * s.algo[a].n / s.algo[a].min)) + ' %' : '')).join('  ·  ')));
  liste('offen', s.offen, p => zeile(bild(p, 'offen'), p.name, Math.round(p.einsatz) + ' $ · Kurs ' + pz(p.proz), vz(p.gewinn), dollar(p.wert), p.gewinn,
    () => { offenes = { id: p.id }; blatt(); }, spur(p.spur)), 'Gerade nichts offen.');
  liste('verlauf', s.verlauf, v => zeile(bild(v, 'verlauf'), v.name, v.grund + ' · ' + new Date(v.zeit).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }),
    vz(v.ergebnis), pz(v.bewegung || 0), v.ergebnis, () => { offenes = { zeit: v.zeit }; blatt(); }), 'Noch keine Trades.');
  liste('trend', s.trend, (c, i) => zeile(bild({ ...c, art: 'meme' }, 'trend'), (i + 1) + '. ' + c.name, c.status, pz(c.h1), '5 Min ' + pz(c.m5), c.h1,
    () => window.open(adresse({ ...c, art: 'meme' })[1], '_blank', 'noreferrer')), 'Kommt nach dem Start.');
  liste('gross', s.gross, g => zeile(bild({ ...g, art: 'gross' }, 'gross'), g.name, 'RSI ' + g.rsi.toFixed(0),
    g.erwartet === null ? '–' : pz(g.erwartet), 'erwartet', g.erwartet || 0), 'Kommt nach dem Start.');
  liste('algo', ['neu', 'meme', 'gross'].map(a => ({ a, d: s.algo[a], t: s.grossText })), x => algoKarte(x.a), '');
  $('feed').textContent = s.feed;
  liste('log', s.log, t => el('div', '', t), 'Leer.');
  for (const id of ['m', 'sw', 'sz']) if (document.activeElement !== $(id)) $(id).value = id === 'm' ? s.maxOffen : s[id];
  regler();
  for (const w of document.querySelectorAll('.wahl')) for (const b of w.children) b.classList.toggle('aktiv', b.dataset.v === String(s[w.dataset.p]));
  if (offenes) blatt();
  wissen();
}
const regler = () => { $('mt').textContent = $('m').value; $('swt').textContent = $('sw').value + ' s'; $('szt').textContent = $('sz').value + ' s'; };

/* Gelerntes zusätzlich im Browser sichern, falls der Server neu startet */
let gesichert = 0;
async function wissen() {
  if (Date.now() - gesichert < 60000) return;
  gesichert = Date.now();
  try {
    const n = s.algo.neu.n + s.algo.meme.n, alt = JSON.parse(localStorage.getItem('wissen') || 'null');
    if (alt && alt.n > n + 100) {
      const b = el('button', 'breit', 'Gelerntes wiederherstellen (' + alt.n + ' Beispiele)');
      b.onclick = async () => { await post('/hirn-laden', alt.h); b.remove(); ruf('/status'); };
      $('banner').replaceChildren(b);
    } else if (n) {
      const r = await post('/hirn');
      localStorage.setItem('wissen', JSON.stringify({ n, h: await r.text() }));
    }
  } catch {}
}
function sperren(text) { angemeldet = false; $('login').hidden = false; $('falsch').textContent = text; }
async function ruf(pfad) {
  try {
    const r = await post(pfad);
    if (r.status === 401) return sperren(pw ? 'Falsches Passwort' : '');
    if (!r.ok) throw new Error();
    s = await r.json(); angemeldet = true; $('login').hidden = true;
    try { sessionStorage.setItem('pw', pw); } catch {}
  } catch { $('statustext').textContent = 'Keine Verbindung'; return; }
  zeichnen();
}
$('form').onsubmit = e => { e.preventDefault(); pw = $('pw').value; ruf('/status'); };
$('start').onclick = () => ruf('/start');
$('stop').onclick = () => confirm('Alles verkaufen und stoppen?') && ruf('/stop');
$('reset').onclick = () => confirm('Spielgeld und Verlauf löschen?') && ruf('/reset');
for (const id of ['m', 'sw', 'sz']) { $(id).oninput = regler; $(id).onchange = () => ruf('/set?' + id + '=' + $(id).value); }
for (const w of document.querySelectorAll('.wahl')) for (const b of w.children) b.onclick = () => ruf('/set?' + w.dataset.p + '=' + b.dataset.v);
function tab(ziel) {
  for (const x of document.querySelectorAll('nav button')) x.classList.toggle('aktiv', x.dataset.ziel === ziel);
  for (const t of document.querySelectorAll('section[data-tab]')) t.hidden = t.dataset.tab !== ziel;
  scrollTo(0, 0);
}
for (const b of document.querySelectorAll('nav button')) b.onclick = () => tab(b.dataset.ziel);
$('kurz').onclick = () => tab('algo');
$('schleier').onclick = e => { if (e.target === $('schleier')) { offenes = null; blatt(); } };
$('export').onclick = async () => {
  const v = await (await post('/verlauf')).json(), t = x => String(x || '').replace(/;/g, ',');
  const csv = 'Zeit;Coin;Art;Kaufgrund;Verkaufgrund;Einsatz;Kursbewegung %;Minuten;Ergebnis\n' + v.map(x =>
    [x.zeit, t(x.name), x.art, t(x.kaufgrund), t(x.grund), x.einsatz.toFixed(2), (x.bewegung || 0).toFixed(1), (x.minuten || 0).toFixed(1), x.ergebnis.toFixed(2)].join(';')).join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'trades.csv'; a.click();
};
if (pw) ruf('/status');
setInterval(() => { if (angemeldet) ruf('/status'); }, 2000);
</script></html>`;

// ---------- Server ----------
async function koerper(req) {
  let t = '';
  for await (const teil of req) { t += teil; if (t.length > 3e6) throw new Error('Datei zu groß'); }
  return t;
}
async function bearbeiten(req, res) {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(seite);
  }
  if (req.headers['x-pw'] !== encodeURIComponent(PASSWORT)) return res.writeHead(401).end();
  const url = new URL(req.url, 'http://x'), p = url.searchParams, pfad = url.pathname;
  const json = d => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(d)); };
  const wert = (k, min, max) => { const v = Number(p.get(k)); return p.has(k) && v >= min && v <= max ? v : undefined; };
  if (pfad === '/verlauf') return json(S.verlauf);
  if (pfad === '/hirn') return json(H);
  if (pfad === '/hirn-laden') { hirnSetzen(JSON.parse(await koerper(req))); hirnNeu = true; melden('Gelerntes wiederhergestellt'); }
  if (pfad === '/set') {
    S.maxOffen = Math.round(wert('m', 1, 10) ?? S.maxOffen);
    S.sw = wert('sw', 5, 60) ?? S.sw;
    S.sz = wert('sz', 30, 600) ?? S.sz;
    S.mut = wert('mut', 0, 2) ?? S.mut;
    if (['alle', 'gross', 'meme', 'neu'].includes(p.get('was'))) { S.was = p.get('was'); naechsteSuche = naechsterTrend = 0; }
    speichern();
  }
  if (pfad === '/start') { S.an = true; naechsteSuche = naechsterTrend = 0; speichern(); }
  if (pfad === '/stop') await stoppen();
  if (pfad === '/sell' && Object.hasOwn(S.offen, p.get('id'))) verkaufen(p.get('id'), 'von Hand');
  if (pfad === '/reset') { S = frisch(); speichern(); }
  json(status());
}

if (!PASSWORT) throw new Error('Bitte die Umgebungsvariable PASSWORT setzen');
http.createServer((req, res) => bearbeiten(req, res).catch(e => { melden(e.message); res.writeHead(500).end(); }))
  .listen(process.env.PORT || 3000);
bilderLaden();
takt();
schnellTakt();
trendScan();
grossSuche();
analyst();
