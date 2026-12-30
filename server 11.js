// Krypto- und Meme-Coin-Bot, NUR PAPER-TRADING (kein echtes Geld, keine Wallet)
// Umgebungsvariablen: PASSWORT (Pflicht), GROQ_API_KEY (optional, KI-Prüfung),
// GROQ_MODELL (optional), DATEI (optional, Pfad zum Speichern)
import http from 'node:http';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';

const PASSWORT = process.env.PASSWORT;
const KI_KEY = process.env.GROQ_API_KEY;
const KI_MODELL = process.env.GROQ_MODELL || 'openai/gpt-oss-120b';
const DATEI = process.env.DATEI || './stand.json';

const R = {
  startGeld: 1000, maxOffen: 5,
  notbremse: 25,                    // mehr Verlust lässt kein Stop zu (bei Kurssprüngen trotzdem möglich)
  maxAnteil: { gross: 0.15, meme: 0.10, neu: 0.05 }, // höchster Einsatz je Trade, Anteil vom Konto
  pauseStunden: 6,                  // nach Verlust denselben Coin nicht kaufen
  tagesLimit: 10,                   // % Tagesverlust, dann keine neuen Käufe
  maxStunden: 48,                   // länger halten wir nicht
  kosten: { gross: 0.0015, meme: 0.013, neu: 0.02 }, // Gebühr + Slippage je Kauf bzw. Verkauf
  liquiditaet: 150000, volumen: 250000, alterTage: 7, maxRisiko: 30
};
const GROSSE = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'LINK', 'AVAX', 'SHIB', 'PEPE', 'BONK', 'WIF'];
const KEINE_MEMES = new Set(['SOL', 'WSOL', 'USDC', 'USDT', 'USD1', 'PYUSD', 'JUP', 'WBTC', 'CBBTC', 'WETH', 'JITOSOL', 'MSOL']);

const neu = () => ({ an: false, geld: R.startGeld, offen: {}, verlauf: [], pause: {}, wieder: {}, tag: '', tagStart: R.startGeld, maxOffen: R.maxOffen, streng: 4, kurve: [], was: 'alle', sz: 120, sw: 15 });
let S = neu();
try { S = { ...S, ...JSON.parse(readFileSync(DATEI, 'utf8')) }; } catch {}
const speichern = () => {
  try { writeFileSync(DATEI + '.tmp', JSON.stringify(S)); renameSync(DATEI + '.tmp', DATEI); }
  catch (e) { melden('Speichern: ' + e.message); }
};

let log = [], kandidaten = [], backtestText = '', backtestLaeuft = false;
function melden(t) {
  log.unshift(new Date().toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin' }) + ' · ' + t);
  log = log.slice(0, 40);
}
const warte = ms => new Promise(f => setTimeout(f, ms));
async function holen(url, opt = {}) {
  const res = await fetch(url, { ...opt, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(new URL(url).host + ': Fehler ' + res.status);
  return res.json();
}
// GeckoTerminal erlaubt ohne Konto nur wenige Abfragen pro Minute
let geckoFrei = 0;
async function gecko(pfad) {
  const start = Math.max(Date.now(), geckoFrei);
  geckoFrei = start + 7000;
  await warte(start - Date.now());
  return holen('https://api.geckoterminal.com/api/v2/networks/solana' + pfad);
}

// ---------- Kurse ----------
const BIN = 'https://data-api.binance.vision/api/v3';
const kerze = k => ({ t: k[0] / 1000, h: +k[2], l: +k[3], c: +k[4], v: +k[5] });
const fertig = a => a.filter(k => k.t + 900 <= Date.now() / 1000);
const kerzenGross = async s => fertig((await holen(`${BIN}/klines?symbol=${s}USDT&interval=15m&limit=200`)).map(kerze));
async function kerzenMeme(pool) {
  const d = await gecko(`/pools/${pool}/ohlcv/minute?aggregate=15&limit=200&currency=usd`);
  return fertig(d.data.attributes.ohlcv_list.map(([t, , h, l, c, v]) => ({ t, h, l, c, v })).sort((a, b) => a.t - b.t));
}
async function preise(liste) {
  const aus = {};
  const g = liste.filter(x => x.art === 'gross'), m = liste.filter(x => x.art === 'meme');
  if (g.length) {
    const d = await holen(`${BIN}/ticker/price?symbols=` + encodeURIComponent(JSON.stringify(g.map(x => x.name + 'USDT'))));
    for (const x of d) aus[x.symbol.slice(0, -4)] = +x.price;
  }
  if (m.length) {
    const d = await holen('https://api.dexscreener.com/latest/dex/pairs/solana/' + m.map(x => x.pool).join(','));
    for (const p of d.pairs || []) {
      const x = m.find(y => y.pool === p.pairAddress);
      if (x && +p.priceUsd > 0) aus[x.id] = +p.priceUsd;
    }
  }
  return aus;
}

// ---------- Analyse ----------
function ema(werte, n) {
  const k = 2 / (n + 1);
  let e = werte[0];
  return werte.map(w => (e = w * k + e * (1 - k)));
}
function analyse(a) {
  if (a.length < 100) return null;
  const c = a.map(k => k.c), i = c.length - 1;
  const e20 = ema(c, 20), e50 = ema(c, 50);
  let plus = 0, minus = 0, atr = 0;
  for (let j = i - 13; j <= i; j++) {
    const d = c[j] - c[j - 1];
    if (d > 0) plus += d; else minus -= d;
    atr += Math.max(a[j].h - a[j].l, Math.abs(a[j].h - c[j - 1]), Math.abs(a[j].l - c[j - 1])) / 14;
  }
  const rsi = plus + minus ? 100 * plus / (plus + minus) : 50;
  const schnittVol = a.slice(i - 20, i).reduce((s, k) => s + k.v, 0) / 20;
  const vol = schnittVol ? a[i].v / schnittVol : 0;
  const abstand = atr ? (c[i] - e20[i]) / atr : 0;
  const pruefungen = {
    'Aufwärtstrend': e20[i] > e50[i] && e50[i] > e50[i - 10],
    'RSI 45 bis 68': rsi >= 45 && rsi <= 68,
    'Volumen über Schnitt': vol >= 1.3,
    'nicht überhitzt': abstand >= 0 && abstand <= 1.5,
    'Ausbruch': c[i] > Math.max(...c.slice(i - 12, i))
  };
  const punkte = Object.values(pruefungen).filter(Boolean).length;
  // Durchbruch: sehr viele kaufen auf einmal
  const durchbruch = pruefungen.Ausbruch && vol >= 2.5 && e20[i] > e50[i] && c[i] > c[i - 1];
  const staerke = Math.min(1, Math.max(0, (punkte - 4) * 0.5 + Math.min(0.5, Math.max(0, vol - 1) / 4)));
  // Muster zum Aussteigen
  const faellt = c[i] < c[i - 1];
  const muster = faellt && vol >= 2 && c[i - 1] - c[i] > atr ? 'starker Verkaufsdruck'
    : c[i] < e20[i] && c[i - 1] < e20[i - 1] ? 'Trend gebrochen'
    : c[i] < c[i - 1] && c[i - 1] < c[i - 2] && c[i - 2] < c[i - 3] && a[i].v < schnittVol * 0.6 ? 'Volumen weg, Kurs fällt' : null;
  return { preis: c[i], rsi, vol, abstand, punkte, staerke: durchbruch ? Math.max(0.5, staerke) : staerke, muster, durchbruch, trend: (e20[i] / e50[i] - 1) * 100,
    atr: atr / c[i] * 100, kauf: durchbruch || (pruefungen.Aufwärtstrend && punkte >= S.streng),
    ok: Object.keys(pruefungen).filter(k => pruefungen[k]) };
}

// ---------- Meme-Coins mit Sicherheitsfilter ----------
const rugCache = new Map();
async function sicher(mint) {
  const alt = rugCache.get(mint);
  if (alt && Date.now() - alt.zeit < 3600000) return alt.ok;
  const r = await holen(`https://api.rugcheck.xyz/v1/tokens/${mint}/report/summary`);
  // fehlt eine Angabe, gilt der Coin als unsicher
  const ok = typeof r.score_normalised === 'number' && r.score_normalised <= R.maxRisiko &&
    Array.isArray(r.risks) && !r.risks.some(x => x.level === 'danger');
  rugCache.set(mint, { ok, zeit: Date.now() });
  return ok;
}
async function memes() {
  const gefunden = new Map();
  for (const pfad of ['/trending_pools?page=1', '/pools?page=1&sort=h24_volume_usd_desc']) {
    for (const p of (await gecko(pfad)).data) {
      const x = p.attributes, mint = p.relationships.base_token.data.id.replace('solana_', '');
      const name = x.name.split(' / ')[0].replace(/[^\p{L}\p{N} $._-]/gu, '').slice(0, 20);
      if (KEINE_MEMES.has(name.toUpperCase()) || GROSSE.includes(name.toUpperCase())) continue;
      if (+x.reserve_in_usd < R.liquiditaet || +x.volume_usd.h24 < R.volumen) continue;
      if (!(Date.now() - Date.parse(x.pool_created_at) >= R.alterTage * 86400000)) continue;
      gefunden.set(mint, { id: mint, name, art: 'meme', pool: x.address });
    }
  }
  const gut = [];
  for (const m of [...gefunden.values()].slice(0, 12)) {
    try { if (await sicher(m.id)) gut.push(m); } catch (e) { melden(e.message); }
    await warte(1500);
  }
  return gut;
}

// ---------- Top-30-Trendliste: auch junge Coins, Kauf nach Schwung ----------
let trendListe = [], naechsterTrend = 0;
async function trendScan() {
  try {
    if (S.an && (S.was === 'alle' || S.was === 'meme') && Date.now() >= naechsterTrend && tagPruefen()) {
      naechsterTrend = Date.now() + 60000;
      const roh = [];
      for (const seite of [1, 2]) roh.push(...(await gecko('/trending_pools?page=' + seite)).data);
      const liste = [], gesehen = new Set();
      for (const p of roh) {
        const x = p.attributes, mint = p.relationships.base_token.data.id.replace('solana_', '');
        const name = x.name.split(' / ')[0].replace(/[^\p{L}\p{N} $._-]/gu, '').slice(0, 20);
        if (gesehen.has(mint) || KEINE_MEMES.has(name.toUpperCase()) || GROSSE.includes(name.toUpperCase())) continue;
        gesehen.add(mint);
        const m5 = +x.price_change_percentage?.m5, h1 = +x.price_change_percentage?.h1;
        const t = x.transactions?.m5 || {};
        liste.push({ id: mint, name, art: 'meme', pool: x.address, trend: true, m5, h1,
          liq: +x.reserve_in_usd, kaeufe: +t.buys, verkaeufe: +t.sells, alter: Date.now() - Date.parse(x.pool_created_at) });
        if (liste.length === 30) break;
      }
      trendListe = liste;
      for (const c of [...liste].sort((a, b) => b.h1 - a.h1)) {
        if (!S.an || Object.keys(S.offen).length >= S.maxOffen) break;
        // Schwung: in der letzten Stunde und jetzt gerade steigend, mehr Käufer als Verkäufer
        if (!(c.h1 >= 15 && c.m5 >= 2 && c.kaeufe >= 30 && c.kaeufe > c.verkaeufe * 1.2)) continue;
        if (!(c.liq >= 30000 && c.alter >= 3600000) || S.offen[c.id] || gesperrt(c.id)) continue;
        try {
          if (!await sicher(c.id)) continue;
          const preis = (await preise([c]))[c.id];
          if (preis && S.an && !S.offen[c.id] && !gesperrt(c.id, preis))
            kaufen({ id: c.id, name: c.name, art: 'meme', pool: c.pool, trend: true }, preis,
              `Trend +${c.h1.toFixed(0)} % in 1 h`, Math.min(1, c.h1 / 100), 20);
        } catch (e) { melden(e.message); }
      }
    }
  } catch (e) { melden(e.message); }
  setTimeout(trendScan, 3000);
}

// ---------- KI-Prüfung (kann nur ablehnen, nie selbst kaufen) ----------
let kiZuletzt = 0;
async function kiFragen(x, a) {
  if (!KI_KEY) return { kaufen: true, grund: 'ohne KI' };
  if (Date.now() - kiZuletzt < 15 * 60000) return null; // schont das Gratis-Limit
  kiZuletzt = Date.now();
  const daten = { art: x.art, rsi: a.rsi.toFixed(1), volumenFaktor: a.vol.toFixed(2),
    trendProzent: a.trend.toFixed(2), abstandInATR: a.abstand.toFixed(2),
    atrProzent: a.atr.toFixed(2), stopProzent: stopFuer(x.art, a).toFixed(1), durchbruch: a.durchbruch, erfuellt: a.ok };
  const d = await holen('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + KI_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ model: KI_MODELL, response_format: { type: 'json_object' }, messages: [
      { role: 'system', content: 'Du bist ein vorsichtiger Risikoprüfer für Paper-Trading. 15-Minuten-Daten. Lehne im Zweifel ab. Antworte nur als JSON: {"kaufen": true oder false, "grund": "ein kurzer deutscher Satz"}' },
      { role: 'user', content: JSON.stringify(daten) }] })
  });
  const j = JSON.parse(d.choices[0].message.content);
  return { kaufen: j.kaufen === true, grund: String(j.grund).slice(0, 140) };
}

// ---------- Automatischer Stop ----------
// richtet sich nach der Schwankung (ATR) des Coins
function stopFuer(art, a) {
  if (art === 'neu') return 15;
  const [min, max] = art === 'meme' ? [5, 20] : [1.5, 8];
  return Math.min(R.notbremse, max, Math.max(min, 3 * a.atr));
}

// ---------- Handel ----------
function gesperrt(id, preis) {
  if (S.pause[id] > Date.now()) return true;
  const w = S.wieder[id];
  return !!(preis && w && w.bis > Date.now() && preis <= w.kurs);
}
const kurs = {};
const wertVon = p => p.einsatz / p.start * (kurs[p.id] || p.start) * (1 - R.kosten[p.art]);
const gesamt = () => S.geld + Object.values(S.offen).reduce((s, p) => s + wertVon(p), 0);
function verkaufen(id, grund) {
  const p = S.offen[id];
  const erloes = wertVon(p), ergebnis = erloes - p.einsatz * (1 + R.kosten[p.art]);
  S.geld += erloes;
  delete S.offen[id];
  // kurze Sperre; danach wieder kaufbar, nach Verlust erst über dem Verkaufskurs
  S.pause[id] = Date.now() + 10 * 60000;
  if (ergebnis < 0) S.wieder[id] = { kurs: kurs[id] || p.start, bis: Date.now() + R.pauseStunden * 3600000 };
  else delete S.wieder[id];
  S.verlauf.splice(999);
  S.verlauf.unshift({ zeit: new Date().toISOString(), name: p.name, grund, ergebnis, einsatz: p.einsatz });
  melden(`Verkauft ${p.name}: ${ergebnis.toFixed(2)} $ (${grund})`);
  speichern();
}
// staerke 0 bis 1: je sicherer das Signal, desto höher der Einsatz
function kaufen(x, preis, grund, staerke, stop) {
  if (!tagPruefen()) return false;
  const anteil = 0.03 + staerke * (R.maxAnteil[x.art] - 0.03);
  const einsatz = Math.min(gesamt() * anteil, S.geld / (1 + R.kosten[x.art]));
  if (einsatz < 10) return false;
  kurs[x.id] = preis;
  S.geld -= einsatz * (1 + R.kosten[x.art]);
  S.offen[x.id] = { ...x, start: preis, hoch: preis, stop, einsatz, zeit: Date.now() };
  melden(`Gekauft ${x.name} für ${einsatz.toFixed(0)} $: ${grund}`);
  speichern();
  return true;
}
function tagPruefen() {
  const heute = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  if (S.tag !== heute) { S.tag = heute; S.tagStart = gesamt(); speichern(); }
  return (gesamt() / S.tagStart - 1) * 100 > -R.tagesLimit;
}

// Stop und nachziehender Stop, gleich für alle Coin-Arten
function preisRegeln(p, preis) {
  kurs[p.id] = preis;
  p.hoch = Math.max(p.hoch || p.start, preis);
  const stop = Math.min(p.stop || 10, R.notbremse);
  const proz = (preis / p.start - 1) * 100, gipfel = (p.hoch / p.start - 1) * 100;
  if (proz <= -stop) return verkaufen(p.id, 'Verlustgrenze'), true;
  // ab einem Gewinn in Höhe des Stops zieht der Stop nach
  if (gipfel >= stop && preis <= p.hoch * (1 - (p.trend ? 0.25 : stop * 0.006))) return verkaufen(p.id, 'Rückfall vom Hoch'), true;
  return false;
}

// Kurse offener Trades alle 10 Sekunden prüfen
async function waechter() {
  try {
    const liste = Object.values(S.offen).filter(p => p.art !== 'neu');
    if (liste.length) {
      const neuKurse = await preise(liste);
      for (const p of liste) {
        if (!S.offen[p.id] || !neuKurse[p.id]) continue;
        if (!preisRegeln(p, neuKurse[p.id]) && !p.trend && Date.now() - p.zeit > R.maxStunden * 3600000) verkaufen(p.id, 'zu lange gehalten');
      }
    }
  } catch (e) { melden(e.message); }
  setTimeout(waechter, 10000);
}

// Muster in den Kerzen offener Trades suchen, dazu alle 10 Minuten das KI-Urteil
let kiUrteilZuletzt = 0;
async function analyst() {
  try {
    const daten = [];
    for (const p of Object.values(S.offen).filter(p => p.art !== 'neu' && !p.trend)) {
      try {
        const a = analyse(p.art === 'gross' ? await kerzenGross(p.name) : await kerzenMeme(p.pool));
        if (!a || !S.offen[p.id]) continue;
        // erst ab der ersten Kerze, die nach dem Kauf fertig wurde
        if (a.muster && Date.now() - p.zeit > 15 * 60000) {
          const preis = (await preise([p]))[p.id];
          if (preis && S.offen[p.id]) { kurs[p.id] = preis; verkaufen(p.id, a.muster); }
        } else daten.push({ id: p.id, name: p.name, seitKaufProzent: (((kurs[p.id] || p.start) / p.start - 1) * 100).toFixed(2),
          rsi: a.rsi.toFixed(0), volumenFaktor: a.vol.toFixed(2), trendProzent: a.trend.toFixed(2), punkte: a.punkte });
      } catch (e) { melden(e.message); }
    }
    if (KI_KEY && daten.length && Date.now() - kiUrteilZuletzt > 10 * 60000) {
      kiUrteilZuletzt = Date.now();
      const d = await holen('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + KI_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ model: KI_MODELL, response_format: { type: 'json_object' }, messages: [
          { role: 'system', content: 'Du prüfst offene Paper-Trades (15-Minuten-Daten). Nenne nur die Positionen, die klare Schwäche zeigen. Antworte nur als JSON: {"verkaufen": ["id"]}' },
          { role: 'user', content: JSON.stringify(daten) }] })
      });
      const ids = JSON.parse(d.choices[0].message.content).verkaufen;
      for (const id of Array.isArray(ids) ? ids : []) {
        if (!daten.some(x => x.id === id) || !S.offen[id]) continue;
        const preis = (await preise([S.offen[id]]))[id];
        if (preis && S.offen[id]) { kurs[id] = preis; verkaufen(id, 'KI-Urteil'); }
      }
    }
  } catch (e) { melden(e.message); }
  setTimeout(analyst, 60000);
}

// Wertverlauf für das Diagramm, ein Punkt pro Minute
setInterval(() => {
  if (!S.an && !Object.keys(S.offen).length) return;
  S.kurve.push(+gesamt().toFixed(2)); S.kurve = S.kurve.slice(-720); speichern();
}, 60000);

// Neue Chancen suchen
let naechsteSuche = 0;
async function sucher() {
  try {
    if (S.an && S.was !== 'sniper' && Date.now() >= naechsteSuche && tagPruefen()) {
      naechsteSuche = Date.now() + 180000;
      let liste = S.was === 'meme' ? [] : GROSSE.map(s => ({ id: s, name: s, art: 'gross' }));
      try { if (S.was !== 'gross') liste = liste.concat(await memes()); } catch (e) { melden(e.message); }
      const treffer = [], alle = [];
      for (const x of liste) {
        if (!S.an) break;
        try {
          const a = analyse(x.art === 'gross' ? await kerzenGross(x.name) : await kerzenMeme(x.pool));
          if (!a) continue;
          alle.push({ name: x.name, art: x.art, punkte: a.punkte, rsi: a.rsi });
          if (a.kauf && !S.offen[x.id] && !gesperrt(x.id)) treffer.push({ x, a });
        } catch (e) { melden(e.message); }
      }
      kandidaten = alle.sort((a, b) => b.punkte - a.punkte).slice(0, 6);
      treffer.sort((a, b) => b.a.staerke - a.a.staerke || b.a.vol - a.a.vol);
      // Ohne KI alle Treffer, mit KI höchstens eine Anfrage je 15 Minuten
      for (const { x, a } of treffer) {
        if (!S.an || Object.keys(S.offen).length >= S.maxOffen || !tagPruefen()) break;
        const ki = await kiFragen(x, a);
        if (!ki) break;
        if (!ki.kaufen) { melden(`KI lehnt ${x.name} ab: ${ki.grund}`); S.pause[x.id] = Date.now() + 3600000; continue; }
        const preis = (await preise([x]))[x.id]; // frischer Kurs statt Kerzenschluss
        if (preis && S.an && !S.offen[x.id] && !gesperrt(x.id, preis)) kaufen(x, preis, (a.durchbruch ? 'Durchbruch · ' : '') + ki.grund, a.staerke, stopFuer(x.art, a));
      }
    }
  } catch (e) { melden(e.message); }
  setTimeout(sucher, 3000);
}

// ---------- Sniper-Testmodus (nur Spielgeld) ----------
const RPC = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
const beobachtet = new Map(), namen = new Set();
let feed = null, feedStatus = 'aus', gesehenNeu = 0, gekauftNeu = 0;

// Preis direkt aus der Bonding-Curve von pump.fun lesen
async function kurvenPreise(adressen) {
  const d = await holen(RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts',
      params: [adressen, { encoding: 'base64', commitment: 'processed' }] }) });
  if (!d.result) throw new Error('Solana-RPC: ' + (d.error?.message || 'keine Antwort'));
  return d.result.value.map(k => {
    if (!k) return null;
    const b = Buffer.from(k.data[0], 'base64');
    if (b.length < 24) return null;
    const token = Number(b.readBigUInt64LE(8)), sol = Number(b.readBigUInt64LE(16));
    return token && sol ? sol / token : null;
  });
}
const sniperAktiv = () => S.an && (S.was === 'alle' || S.was === 'sniper');

// Neuer Coin: noch nicht kaufen, erst beobachten
function snipen(m) {
  if (!sniperAktiv() || !m.mint || !m.bondingCurveKey) return;
  gesehenNeu++;
  const name = String(m.symbol || 'NEU').replace(/[^\p{L}\p{N} $._-]/gu, '').slice(0, 20) || 'NEU';
  const schluessel = name.toUpperCase();
  if (namen.has(schluessel)) return;            // Kopien desselben Namens auslassen
  namen.add(schluessel);
  if (namen.size > 5000) namen.clear();
  if (+m.solAmount > 3) return;                 // Ersteller hält viel: Abverkauf-Risiko
  if (beobachtet.size < 80) beobachtet.set(m.mint, { id: m.mint, name, kurve: m.bondingCurveKey, seit: Date.now() });
}

// Nach der Wartezeit nur kaufen, was steigt und nicht schon wieder fällt
function entscheiden(c, preis) {
  if (preis) { c.erster ??= preis; c.hoch = Math.max(c.hoch || 0, preis); }
  if (Date.now() - c.seit < S.sw * 1000) return;
  beobachtet.delete(c.id);
  const offeneNeue = Object.values(S.offen).filter(p => p.art === 'neu').length;
  const grenze = S.was === 'alle' ? Math.min(2, S.maxOffen) : S.maxOffen;
  if (!preis || offeneNeue >= grenze || Object.keys(S.offen).length >= S.maxOffen) return;
  const plus = (preis / c.erster - 1) * 100, vomHoch = (1 - preis / c.hoch) * 100;
  if (plus < 15 || plus > 150 || vomHoch > 10) return;
  if (kaufen({ id: c.id, name: c.name, art: 'neu', kurve: c.kurve }, preis, `neuer Coin, +${plus.toFixed(0)} % in ${S.sw} s`,
    Math.min(1, (plus - 15) / 60), stopFuer('neu'))) gekauftNeu++;
}
function feedStarten() {
  if (typeof WebSocket === 'undefined') { feedStatus = 'Node 22 nötig'; return; }
  feed = new WebSocket('wss://pumpportal.fun/api/data');
  feedStatus = 'verbindet';
  feed.onopen = () => { feedStatus = 'verbunden'; feed.send(JSON.stringify({ method: 'subscribeNewToken' })); };
  feed.onmessage = e => { try { snipen(JSON.parse(e.data)); } catch (err) { melden(err.message); } };
  feed.onerror = () => melden('Sniper-Datenstrom: Verbindungsfehler');
  feed.onclose = () => { feed = null; feedStatus = 'getrennt'; };
}
async function sniperWaechter() {
  try {
    if (sniperAktiv() && !feed) feedStarten();
    if (!sniperAktiv() && feed) feed.close();
    if (!sniperAktiv()) beobachtet.clear();
    const liste = Object.values(S.offen).filter(p => p.art === 'neu');
    const warten = [...beobachtet.values()].slice(0, 100 - liste.length);
    if (liste.length || warten.length) {
      let neuePreise = [];
      try { neuePreise = await kurvenPreise([...liste, ...warten].map(p => p.kurve)); } catch (e) { melden(e.message); }
      liste.forEach((p, i) => {
        if (!S.offen[p.id]) return;
        const preis = neuePreise[i];
        if (preis) {
          p.letzte = [...(p.letzte || []), preis].slice(-20);
          if (preisRegeln(p, preis)) return;
          const l = p.letzte;
          // Muster: drei Rückgänge in Folge, oder niemand handelt mehr
          if (l.length >= 4 && l.at(-1) < l.at(-2) && l.at(-2) < l.at(-3) && l.at(-3) < l.at(-4) && l.at(-1) < l.at(-4) * 0.92)
            return verkaufen(p.id, 'Abwärtsmuster');
          if (l.length === 20 && l.every(x => x === preis)) return verkaufen(p.id, 'keine Käufe mehr');
        }
        if (Date.now() - p.zeit > S.sz * 1000) verkaufen(p.id, 'Zeit abgelaufen');
      });
      warten.forEach((c, i) => { if (sniperAktiv() && beobachtet.has(c.id)) entscheiden(c, neuePreise[liste.length + i]); });
    }
  } catch (e) { melden(e.message); }
  setTimeout(sniperWaechter, 1000);
}

async function stoppen() {
  S.an = false;
  const liste = Object.values(S.offen);
  if (liste.length) {
    try { Object.assign(kurs, await preise(liste)); } catch (e) { melden('Stopp mit letztem Kurs: ' + e.message); }
    for (const p of liste) if (S.offen[p.id]) verkaufen(p.id, 'Stopp');
  }
  speichern();
}

// ---------- Backtest (nur große Coins, ca. 31 Tage, ohne KI) ----------
async function backtest() {
  backtestLaeuft = true;
  try {
    let summe = 0, anzahl = 0, gewonnen = 0, halten = 0, coins = 0;
    const k = R.kosten.gross;
    for (const s of GROSSE) {
      backtestText = 'Backtest läuft: ' + s;
      let a = [], ende = Date.now();
      for (let i = 0; i < 3; i++) {
        const teil = await holen(`${BIN}/klines?symbol=${s}USDT&interval=15m&limit=1000&endTime=${ende}`);
        if (!teil.length) break;
        a = teil.map(kerze).concat(a); ende = teil[0][0] - 1;
      }
      a = fertig(a);
      if (a.length < 400) continue;
      coins++;
      halten += (a.at(-1).c / a[200].c - 1) * 100;
      let p = null, frei = 0;
      for (let i = 200; i < a.length; i++) {
        const an = i >= 199 ? analyse(a.slice(i - 199, i + 1)) : null;
        if (p) {
          const stopKurs = p.start * (1 - p.stop / 100);
          const nachzieh = (p.hoch / p.start - 1) * 100 >= p.stop ? p.hoch * (1 - p.stop * 0.006) : 0;
          const grenze = Math.max(stopKurs, nachzieh);
          let raus = null;
          if (a[i].l <= grenze) raus = grenze;
          else if (an.muster || i - p.i >= R.maxStunden * 4) raus = a[i].c;
          if (raus) {
            const e = (raus * (1 - k) / (p.start * (1 + k)) - 1) * 100;
            summe += e; anzahl++; if (e > 0) gewonnen++; else frei = i + R.pauseStunden * 4;
            p = null;
          } else p.hoch = Math.max(p.hoch, a[i].h);
        } else if (i >= frei && an?.kauf) p = { i, start: a[i].c, hoch: a[i].c, stop: stopFuer('gross', an) };
        if (i % 200 === 0) await warte(0);
      }
    }
    backtestText = anzahl
      ? `Automatik: ${anzahl} Trades, ${(100 * gewonnen / anzahl).toFixed(0)} % Gewinner, im Schnitt ${(summe / anzahl).toFixed(2)} % je Trade. Nur halten: ${(halten / coins).toFixed(1)} % je Coin.`
      : 'Keine Trades im Zeitraum.';
  } catch (e) { backtestText = 'Backtest abgebrochen: ' + e.message; }
  backtestLaeuft = false;
}

// ---------- Webseite ----------
const seite = `<!doctype html><html lang="de"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Trade Bot</title>
<style>
:root{color-scheme:dark;--k:#1f1e27;--l:#ab9ff2;--g:#3ddc84;--r:#ff6b6b;--t:#8f8d9c}
*{box-sizing:border-box}body{margin:0;font:15px system-ui;background:#131218;color:#f4f3f8;padding:16px 16px 100px}
main{max-width:30rem;margin:auto}[hidden]{display:none!important}
.kopf{display:flex;justify-content:space-between;align-items:center}
.pille{background:var(--k);border-radius:99px;padding:6px 12px;font-size:13px}
.hero{text-align:center;padding:22px 0 8px}
#summe{font-size:3rem;font-weight:700;margin:0}
#diff{display:inline-block;border-radius:8px;padding:3px 10px;background:var(--k);font-weight:600}
canvas{width:100%;height:100px;margin:8px 0}
.reihe{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:8px 0}
.kachel{background:var(--k);border-radius:16px;padding:12px 6px;text-align:center;font-size:12px;color:var(--t)}
.kachel b{display:block;font-size:16px;color:#f4f3f8}
button{font:600 15px system-ui;border:0;border-radius:16px;padding:14px;background:var(--k);color:#f4f3f8}
button:active{transform:scale(.96)}.gross{width:100%;margin:4px 0}#start{background:var(--l);color:#16141f}
.z{display:flex;align-items:center;gap:12px;background:var(--k);border-radius:16px;padding:12px;margin:8px 0}
.icon{width:40px;height:40px;border-radius:50%;background:linear-gradient(135deg,var(--l),#534bb1);display:grid;place-items:center;font-weight:700;flex:none}
.mitte{flex:1;min-width:0}.rechts{text-align:right}small{display:block;color:var(--t)}
.z button{padding:6px 10px;font-size:12px;background:#34323f;margin-top:4px}
b.plus,.plus{color:var(--g)!important}b.minus,.minus{color:var(--r)!important}
label{display:block;background:var(--k);border-radius:16px;padding:12px;margin:8px 0}
input{width:100%;accent-color:var(--l)}select{width:100%;margin-top:8px;padding:10px;border-radius:10px;font:15px system-ui;background:#34323f;color:#f4f3f8;border:0}h2{font-size:15px;margin:18px 0 4px}
nav{position:fixed;left:0;right:0;bottom:0;display:flex;background:#1a1921;padding:8px 8px calc(8px + env(safe-area-inset-bottom))}
nav button{flex:1;background:none;color:var(--t)}nav button.aktiv{color:var(--l)}
#log div{font-size:12px;color:var(--t);padding:3px 0}
</style>
<main>
<div class="kopf"><span class="pille" id="status">Verbinde …</span><span class="pille" id="ki">ohne KI</span></div>
<section data-tab="home">
<div class="hero"><p id="summe">–</p><span id="diff">–</span></div>
<canvas id="linie" width="600" height="100"></canvas>
<div class="reihe"><div class="kachel"><b id="frei">–</b>Frei</div><div class="kachel"><b id="quote">–</b>Gewinner</div><div class="kachel"><b id="fertig">–</b>Realisiert</div></div>
<button class="gross" id="start">▶ Start</button><button class="gross" id="stop">■ Stopp und alles verkaufen</button>
<small id="sniper"></small><h2>Offene Trades</h2><div id="offen"></div>
</section>
<section data-tab="verlauf" hidden>
<div class="reihe"><div class="kachel"><b id="anzahl">0</b>Trades</div><div class="kachel"><b id="beste">–</b>Bester</div><div class="kachel"><b id="schlecht">–</b>Schlechtester</div></div>
<div id="verlauf"></div><button class="gross" id="export">Als CSV speichern</button>
</section>
<section data-tab="markt" hidden><h2>Top 30 Trend-Memes</h2><div id="trend"></div><h2>Beste Kandidaten</h2><div id="kand"></div><h2>Protokoll</h2><div id="log"></div></section>
<section data-tab="setup" hidden>
<small>Einsatz und Stop stellt der Bot selbst ein: 3 bis 15 % vom Konto, bei Memes höchstens 10 %, bei neuen Coins 5 %.</small>
<label>Trades gleichzeitig <b id="mt"></b><input id="m" type="range" min="1" max="10" step="1"></label>
<label>Was handeln?<select id="was"><option value="alle">Alles zusammen</option><option value="gross">Nur große Coins</option><option value="meme">Nur Meme-Coins</option><option value="sniper">Nur brandneue Coins</option></select></label>
<label>Neue Coins: erst beobachten <b id="swt"></b><input id="sw" type="range" min="5" max="60" step="5"></label>
<label>Neue Coins: spätestens verkaufen nach <b id="szt"></b><input id="sz" type="range" min="5" max="600" step="5"></label>
<label>Strenge: Checks zum Kaufen <b id="st"></b><input id="s" type="range" min="4" max="5" step="1"></label>
<button class="gross" id="test">Backtest (nur große Coins)</button><div id="bt"></div>
<button class="gross" id="reset">Spielgeld zurücksetzen</button>
</section>
</main>
<nav><button data-ziel="home" class="aktiv">Start</button><button data-ziel="verlauf">Verlauf</button><button data-ziel="markt">Markt</button><button data-ziel="setup">Setup</button></nav>
<script>
const pw = prompt('Passwort') || '';
const $ = id => document.getElementById(id);
let geladen = false, verlauf = [];
const dollar = x => x.toFixed(2) + ' $';
const vz = x => (x > 0 ? '+' : '') + dollar(x);
const farbe = x => x > 0.004 ? 'plus' : x < -0.004 ? 'minus' : '';
const el = (tag, klasse, text) => { const e = document.createElement(tag); e.className = klasse; e.textContent = text || ''; return e; };
function zeile(name, unter, rechts, rechtsUnter, wert, knopf){
  const z = el('div','z'), mitte = el('div','mitte'), r = el('div','rechts');
  mitte.append(el('b','',name), el('small','',unter));
  r.append(el('b', farbe(wert), rechts), el('small','',rechtsUnter));
  if (knopf) r.append(knopf);
  z.append(el('div','icon', name.slice(0,1)), mitte, r); return z;
}
const leer = (id, zeilen, text) => $(id).replaceChildren(...(zeilen.length ? zeilen : [el('small','',text)]));
function zeichnen(p){
  const c = $('linie').getContext('2d'); c.clearRect(0,0,600,100);
  if (p.length < 2) return;
  const min = Math.min(...p) - .5, max = Math.max(...p) + .5;
  c.beginPath();
  p.forEach((w,i) => c.lineTo(i/(p.length-1)*600, 95-(w-min)/(max-min)*90));
  c.strokeStyle = p.at(-1) >= p[0] ? '#3ddc84' : '#ff6b6b'; c.lineWidth = 3; c.stroke();
}
const regler = () => {
  $('mt').textContent = $('m').value; $('st').textContent = $('s').value + ' von 5';
  $('swt').textContent = $('sw').value + ' s'; $('szt').textContent = $('sz').value + ' s';
};
async function ruf(pfad){
  try {
    const r = await fetch(pfad, {method:'POST', headers:{'x-pw':encodeURIComponent(pw)}});
    if (r.status === 401) { $('status').textContent = 'Falsches Passwort, neu laden'; return; }
    const s = await r.json();
    if (!geladen || pfad === '/reset') {
      for (const [id, w] of [['m',s.maxOffen],['s',s.streng],['was',s.was],['sz',s.sz],['sw',s.sw]]) $(id).value = w;
      regler(); geladen = true;
    }
    verlauf = s.verlauf;
    $('status').textContent = s.bremse ? '🟠 Tagesbremse' : s.an ? '🟢 Läuft' : '⚪ Aus';
    $('ki').textContent = s.ki ? 'KI an' : 'ohne KI';
    $('summe').textContent = dollar(s.wert);
    const d = s.wert - 1000;
    $('diff').textContent = vz(d) + ' (' + (d/10).toFixed(2) + ' %)'; $('diff').className = farbe(d);
    $('frei').textContent = dollar(s.frei);
    const erg = s.verlauf.map(v => v.ergebnis), real = erg.reduce((a,b) => a+b, 0);
    $('quote').textContent = erg.length ? Math.round(100*erg.filter(x => x > 0).length/erg.length) + ' %' : '–';
    $('fertig').textContent = vz(real); $('fertig').className = farbe(real);
    $('anzahl').textContent = erg.length;
    $('beste').textContent = erg.length ? vz(Math.max(...erg)) : '–';
    $('schlecht').textContent = erg.length ? vz(Math.min(...erg)) : '–';
    zeichnen([...s.kurve, s.wert]);
    leer('offen', s.offen.map(p => {
      const b = el('button','','Verkaufen');
      b.onclick = () => confirm(p.name + ' jetzt verkaufen?') && ruf('/sell?id=' + encodeURIComponent(p.id));
      return zeile(p.name, 'Einsatz ' + dollar(p.einsatz) + ' · Kurs ' + (p.proz > 0 ? '+' : '') + p.proz.toFixed(2) + ' %', vz(p.gewinn), 'Wert ' + dollar(p.jetzt), p.gewinn, b);
    }), 'Gerade nichts offen.');
    leer('verlauf', s.verlauf.slice(0,100).map(v => zeile(v.name, v.grund + ' · ' + new Date(v.zeit).toLocaleString('de-DE'), vz(v.ergebnis), v.einsatz ? 'Einsatz ' + dollar(v.einsatz) : '', v.ergebnis)), 'Noch keine Trades.');
    leer('kand', s.kandidaten.map(k => zeile(k.name, k.art === 'meme' ? 'Meme-Coin' : 'Krypto', k.punkte + '/5', 'RSI ' + k.rsi.toFixed(0), 0)), 'Noch keine Daten.');
    leer('trend', s.trend.map(c => zeile(c.name, '5 Min: ' + c.m5.toFixed(1) + ' %', (c.h1 > 0 ? '+' : '') + c.h1.toFixed(0) + ' %', 'letzte Stunde', c.h1)), 'Noch keine Daten (erst nach Start).');
    leer('log', s.log.map(t => el('div','',t)), 'Leer.');
    $('bt').textContent = s.backtest;
    $('sniper').textContent = s.sniper;
  } catch { $('status').textContent = 'Keine Verbindung'; }
}
const werte = () => '?' + ['m','s','was','sz','sw'].map(id => id + '=' + $(id).value).join('&');
for (const id of ['m','s','was','sz','sw']) { $(id).oninput = regler; $(id).onchange = () => ruf('/set' + werte()); }
$('start').onclick = () => ruf(geladen ? '/start' + werte() : '/start');
$('stop').onclick = () => confirm('Alles verkaufen und stoppen?') && ruf('/stop');
$('test').onclick = () => ruf('/backtest' + werte());
$('reset').onclick = () => confirm('Wirklich alles löschen? Verlauf ist dann weg.') && ruf('/reset');
for (const b of document.querySelectorAll('nav button')) b.onclick = () => {
  for (const x of document.querySelectorAll('nav button')) x.classList.toggle('aktiv', x === b);
  for (const t of document.querySelectorAll('section[data-tab]')) t.hidden = t.dataset.tab !== b.dataset.ziel;
};
$('export').onclick = () => {
  const csv = 'Zeit;Coin;Grund;Einsatz;Ergebnis\\n' + verlauf.map(v => [v.zeit, v.name, v.grund, (v.einsatz || 0).toFixed(2), v.ergebnis.toFixed(2)].join(';')).join('\\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], {type:'text/csv'})); a.download = 'trades.csv'; a.click();
};
ruf('/status'); setInterval(() => ruf('/status'), 2000);
</script></html>`;

if (!PASSWORT) throw new Error('Bitte die Umgebungsvariable PASSWORT setzen');
http.createServer(async (req, res) => {
  try {
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(seite);
    }
    if (req.headers['x-pw'] !== encodeURIComponent(PASSWORT)) return res.writeHead(401).end();
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/start') { S.an = true; naechsteSuche = 0; naechsterTrend = 0; speichern(); }
    const m = Number(url.searchParams.get('m')), q = Number(url.searchParams.get('s'));
    const sz = Number(url.searchParams.get('sz')), sw = Number(url.searchParams.get('sw')), was = url.searchParams.get('was');
    if (Number.isInteger(m) && m >= 1 && m <= 10) S.maxOffen = m;
    if (q === 4 || q === 5) S.streng = q;
    if (sz >= 5 && sz <= 600) S.sz = sz;
    if (sw >= 5 && sw <= 60) S.sw = sw;
    if (['alle', 'gross', 'meme', 'sniper'].includes(was)) { if (was !== S.was) naechsteSuche = 0; S.was = was; }
    if (url.pathname === '/set') speichern();
    if (url.pathname === '/sell') {
      const id = url.searchParams.get('id');
      if (Object.hasOwn(S.offen, id)) {
        try { Object.assign(kurs, await preise([S.offen[id]])); } catch (err) { melden(err.message); }
        if (S.offen[id]) { S.pause[id] = Date.now() + 3600000; verkaufen(id, 'von Hand'); }
      }
    }
    if (url.pathname === '/reset') { S = neu(); kandidaten = []; log = []; speichern(); }
    if (url.pathname === '/stop') await stoppen();
    if (url.pathname === '/backtest' && !backtestLaeuft) backtest();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      an: S.an, bremse: S.an && !tagPruefen(), wert: gesamt(), ki: !!KI_KEY, backtest: backtestText,
      maxOffen: S.maxOffen, streng: S.streng, was: S.was, sz: S.sz, sw: S.sw, sniper: S.was === 'alle' || S.was === 'sniper' ? `Datenstrom ${feedStatus} · ${gesehenNeu} gesehen · ${beobachtet.size} beobachtet · ${gekauftNeu} gekauft` : '', frei: S.geld, kurve: S.kurve,
      offen: Object.values(S.offen).map(p => ({ id: p.id, name: p.name, art: p.art, einsatz: p.einsatz,
        jetzt: wertVon(p), gewinn: wertVon(p) - p.einsatz * (1 + R.kosten[p.art]),
        proz: ((kurs[p.id] || p.start) / p.start - 1) * 100 })),
      trend: trendListe.map(c => ({ name: c.name, h1: c.h1, m5: c.m5 })), kandidaten, verlauf: S.verlauf.slice(0, 1000), log
    }));
  } catch (e) { melden(e.message); res.writeHead(500).end(); }
}).listen(process.env.PORT || 3000);
waechter();
analyst();
trendScan();
sucher();
sniperWaechter();
