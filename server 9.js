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
  gewinn: 8, verlust: 4,            // Prozent, per Regler änderbar
  pauseStunden: 6,                  // nach Verlust denselben Coin nicht kaufen
  tagesLimit: 5,                    // % Tagesverlust, dann keine neuen Käufe
  maxStunden: 48,                   // länger halten wir nicht
  kosten: { gross: 0.0015, meme: 0.013, neu: 0.02 }, // Gebühr + Slippage je Kauf bzw. Verkauf
  liquiditaet: 150000, volumen: 250000, alterTage: 7, maxRisiko: 30
};
const GROSSE = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'LINK', 'AVAX', 'SHIB', 'PEPE', 'BONK', 'WIF'];
const KEINE_MEMES = new Set(['SOL', 'WSOL', 'USDC', 'USDT', 'USD1', 'PYUSD', 'JUP', 'WBTC', 'CBBTC', 'WETH', 'JITOSOL', 'MSOL']);

const neu = () => ({ an: false, geld: R.startGeld, offen: {}, verlauf: [], pause: {}, tag: '', tagStart: R.startGeld, gewinn: R.gewinn, verlust: R.verlust, einsatz: 100, maxOffen: R.maxOffen, streng: 4, kurve: [], mg: 20, mv: 10, was: 'alle', sg: 5, sv: 10, sz: 60 });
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
  return { preis: c[i], rsi, vol, abstand, punkte, trend: (e20[i] / e50[i] - 1) * 100,
    atr: atr / c[i] * 100, kauf: pruefungen.Aufwärtstrend && punkte >= S.streng,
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

// ---------- KI-Prüfung (kann nur ablehnen, nie selbst kaufen) ----------
let kiZuletzt = 0;
async function kiFragen(x, a) {
  if (!KI_KEY) return { kaufen: true, grund: 'ohne KI' };
  if (Date.now() - kiZuletzt < 15 * 60000) return null; // schont das Gratis-Limit
  kiZuletzt = Date.now();
  const daten = { art: x.art, rsi: a.rsi.toFixed(1), volumenFaktor: a.vol.toFixed(2),
    trendProzent: a.trend.toFixed(2), abstandInATR: a.abstand.toFixed(2),
    atrProzent: a.atr.toFixed(2), gewinnziel: x.art === 'meme' ? S.mg : S.gewinn, verlustgrenze: x.art === 'meme' ? S.mv : S.verlust, erfuellt: a.ok };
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

// ---------- Handel ----------
const kurs = {};
const wertVon = p => p.einsatz / p.start * (kurs[p.id] || p.start) * (1 - R.kosten[p.art]);
const gesamt = () => S.geld + Object.values(S.offen).reduce((s, p) => s + wertVon(p), 0);
function verkaufen(id, grund) {
  const p = S.offen[id];
  const erloes = wertVon(p), ergebnis = erloes - p.einsatz * (1 + R.kosten[p.art]);
  S.geld += erloes;
  delete S.offen[id];
  if (ergebnis < 0) S.pause[id] = Date.now() + R.pauseStunden * 3600000;
  S.verlauf.splice(999);
  S.verlauf.unshift({ zeit: new Date().toISOString(), name: p.name, grund, ergebnis, einsatz: p.einsatz });
  melden(`Verkauft ${p.name}: ${ergebnis.toFixed(2)} $ (${grund})`);
  speichern();
}
function kaufen(x, preis, grund) {
  const einsatz = Math.min(S.einsatz, S.geld / (1 + R.kosten[x.art]));
  if (einsatz < 10) return;
  kurs[x.id] = preis;
  S.geld -= einsatz * (1 + R.kosten[x.art]);
  S.offen[x.id] = { ...x, start: preis, einsatz, zeit: Date.now() };
  melden(`Gekauft ${x.name}: ${grund}`);
  speichern();
}
function tagPruefen() {
  const heute = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  if (S.tag !== heute) { S.tag = heute; S.tagStart = gesamt(); speichern(); }
  return (gesamt() / S.tagStart - 1) * 100 > -R.tagesLimit;
}

// Stop-Loss und Gewinnziel alle 15 Sekunden
async function waechter() {
  try {
    const liste = Object.values(S.offen).filter(p => p.art !== 'neu');
    if (liste.length) {
      const neuKurse = await preise(liste);
      Object.assign(kurs, neuKurse);
      for (const p of liste) {
        if (!S.offen[p.id] || !neuKurse[p.id]) continue;
        const proz = (neuKurse[p.id] / p.start - 1) * 100;
        const meme = p.art === 'meme';
        if (proz >= (meme ? S.mg : S.gewinn)) verkaufen(p.id, 'Ziel erreicht');
        else if (proz <= -(meme ? S.mv : S.verlust)) verkaufen(p.id, 'Verlustgrenze');
        else if (Date.now() - p.zeit > R.maxStunden * 3600000) verkaufen(p.id, 'zu lange gehalten');
      }
    }
  } catch (e) { melden(e.message); }
  setTimeout(waechter, 15000);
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
    if (S.an && S.was !== 'sniper' && Date.now() >= naechsteSuche) {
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
          if (a.kauf && !S.offen[x.id] && !(S.pause[x.id] > Date.now())) treffer.push({ x, a });
        } catch (e) { melden(e.message); }
      }
      kandidaten = alle.sort((a, b) => b.punkte - a.punkte).slice(0, 6);
      treffer.sort((a, b) => b.a.punkte - a.a.punkte || b.a.vol - a.a.vol);
      // Ohne KI alle Treffer, mit KI höchstens eine Anfrage je 15 Minuten
      for (const { x, a } of treffer) {
        if (!S.an || Object.keys(S.offen).length >= S.maxOffen || !tagPruefen()) break;
        const ki = await kiFragen(x, a);
        if (!ki) break;
        if (!ki.kaufen) { melden(`KI lehnt ${x.name} ab: ${ki.grund}`); S.pause[x.id] = Date.now() + 3600000; continue; }
        const preis = (await preise([x]))[x.id]; // frischer Kurs statt Kerzenschluss
        if (preis && S.an) kaufen(x, preis, ki.grund);
      }
    }
  } catch (e) { melden(e.message); }
  setTimeout(sucher, 3000);
}

// ---------- Sniper-Testmodus (nur Spielgeld) ----------
const RPC = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
const VERZOEGERUNG = 1000; // ms, so spät wäre ein echter Kauf mindestens
const wartend = new Set();
let feed = null, feedStatus = 'aus', gesehenNeu = 0;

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
const sniperAktiv = () => S.an && S.was === 'sniper';
async function snipen(m) {
  if (!sniperAktiv() || !m.mint || !m.bondingCurveKey || S.offen[m.mint]) return;
  gesehenNeu++;
  const belegt = Object.keys(S.offen).length + wartend.size;
  if (belegt >= S.maxOffen || S.geld < 10) return;
  wartend.add(m.mint);
  try {
    await warte(VERZOEGERUNG);
    const [preis] = await kurvenPreise([m.bondingCurveKey]);
    const name = String(m.symbol || 'NEU').replace(/[^\p{L}\p{N} $._-]/gu, '').slice(0, 20) || 'NEU';
    if (preis && sniperAktiv()) kaufen({ id: m.mint, name, art: 'neu', kurve: m.bondingCurveKey }, preis, 'neuer Coin');
  } catch (e) { melden(e.message); }
  wartend.delete(m.mint);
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
    const liste = Object.values(S.offen).filter(p => p.art === 'neu');
    if (liste.length) {
      let neuePreise = [];
      try { neuePreise = await kurvenPreise(liste.map(p => p.kurve)); } catch (e) { melden(e.message); }
      liste.forEach((p, i) => {
        if (!S.offen[p.id]) return;
        if (neuePreise[i]) kurs[p.id] = neuePreise[i];
        const proz = ((kurs[p.id] || p.start) / p.start - 1) * 100;
        if (neuePreise[i] && proz >= S.sg) verkaufen(p.id, 'Ziel erreicht');
        else if (neuePreise[i] && proz <= -S.sv) verkaufen(p.id, 'Verlustgrenze');
        else if (Date.now() - p.zeit > S.sz * 1000) verkaufen(p.id, 'Zeit abgelaufen');
      });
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
    const k = R.kosten.gross, g = S.gewinn, v = S.verlust;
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
        if (p) {
          const stop = p.start * (1 - v / 100), ziel = p.start * (1 + g / 100);
          let raus = null;
          if (a[i].l <= stop) raus = stop;        // vorsichtig: Stop zählt zuerst
          else if (a[i].h >= ziel) raus = ziel;
          else if (i - p.i >= R.maxStunden * 4) raus = a[i].c;
          if (raus) {
            const e = (raus * (1 - k) / (p.start * (1 + k)) - 1) * 100;
            summe += e; anzahl++; if (e > 0) gewonnen++; else frei = i + R.pauseStunden * 4;
            p = null;
          }
        } else if (i >= frei && analyse(a.slice(i - 199, i + 1))?.kauf) p = { i, start: a[i].c };
        if (i % 200 === 0) await warte(0);
      }
    }
    backtestText = anzahl
      ? `Ziel ${g} % / Stop ${v} %: ${anzahl} Trades, ${(100 * gewonnen / anzahl).toFixed(0)} % Gewinner, im Schnitt ${(summe / anzahl).toFixed(2)} % je Trade. Nur halten: ${(halten / coins).toFixed(1)} % je Coin.`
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
<section data-tab="markt" hidden><h2>Beste Kandidaten</h2><div id="kand"></div><h2>Protokoll</h2><div id="log"></div></section>
<section data-tab="setup" hidden>
<label>Einsatz pro Trade <b id="et"></b><input id="e" type="range" min="10" max="1000" step="10"></label>
<label>Trades gleichzeitig <b id="mt"></b><input id="m" type="range" min="1" max="10" step="1"></label>
<label>Was handeln?<select id="was"><option value="alle">Große Coins und Memes</option><option value="gross">Nur große Coins</option><option value="meme">Nur Meme-Coins</option><option value="sniper">Sniper-Test: brandneue Coins</option></select></label>
<label>Sniper: Gewinnziel <b id="sgt"></b><input id="sg" type="range" min="2" max="100" step="1"></label>
<label>Sniper: Verlustgrenze <b id="svt"></b><input id="sv" type="range" min="2" max="50" step="1"></label>
<label>Sniper: spätestens verkaufen nach <b id="szt"></b><input id="sz" type="range" min="5" max="600" step="5"></label>
<label>Meme: Gewinnziel <b id="mgt"></b><input id="mg" type="range" min="5" max="60" step="1"></label>
<label>Meme: Verlustgrenze <b id="mvt"></b><input id="mv" type="range" min="3" max="30" step="1"></label>
<label>Große Coins: Gewinnziel <b id="gt"></b><input id="g" type="range" min="1" max="30" step="0.5"></label>
<label>Große Coins: Verlustgrenze <b id="vt"></b><input id="v" type="range" min="1" max="20" step="0.5"></label>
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
  $('et').textContent = $('e').value + ' $'; $('mt').textContent = $('m').value;
  $('gt').textContent = $('g').value + ' %'; $('vt').textContent = $('v').value + ' %';
  $('st').textContent = $('s').value + ' von 5';
  $('sgt').textContent = $('sg').value + ' %'; $('svt').textContent = $('sv').value + ' %'; $('szt').textContent = $('sz').value + ' s';
  $('mgt').textContent = $('mg').value + ' %'; $('mvt').textContent = $('mv').value + ' %';
};
async function ruf(pfad){
  try {
    const r = await fetch(pfad, {method:'POST', headers:{'x-pw':encodeURIComponent(pw)}});
    if (r.status === 401) { $('status').textContent = 'Falsches Passwort, neu laden'; return; }
    const s = await r.json();
    if (!geladen || pfad === '/reset') {
      for (const [id, w] of [['e',s.einsatz],['m',s.maxOffen],['g',s.gewinn],['v',s.verlust],['s',s.streng],['mg',s.mg],['mv',s.mv],['was',s.was],['sg',s.sg],['sv',s.sv],['sz',s.sz]]) $(id).value = w;
      regler(); geladen = true;
    }
    verlauf = s.verlauf;
    $('status').textContent = s.an ? '🟢 Läuft' : '⚪ Aus';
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
    leer('log', s.log.map(t => el('div','',t)), 'Leer.');
    $('bt').textContent = s.backtest;
    $('sniper').textContent = s.sniper;
  } catch { $('status').textContent = 'Keine Verbindung'; }
}
const werte = () => '?' + ['e','m','g','v','s','mg','mv','was','sg','sv','sz'].map(id => id + '=' + $(id).value).join('&');
for (const id of ['e','m','g','v','s','mg','mv','was','sg','sv','sz']) { $(id).oninput = regler; $(id).onchange = () => ruf('/set' + werte()); }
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
    const g = Number(url.searchParams.get('g')), v = Number(url.searchParams.get('v'));
    if (g >= 1 && g <= 30) S.gewinn = g;
    if (v >= 1 && v <= 20) S.verlust = v;
    if (url.pathname === '/start') { S.an = true; naechsteSuche = 0; speichern(); }
    const e = Number(url.searchParams.get('e')), m = Number(url.searchParams.get('m')), q = Number(url.searchParams.get('s'));
    if (e >= 10 && e <= 1000) S.einsatz = e;
    if (Number.isInteger(m) && m >= 1 && m <= 10) S.maxOffen = m;
    if (q === 4 || q === 5) S.streng = q;
    const mg = Number(url.searchParams.get('mg')), mv = Number(url.searchParams.get('mv')), was = url.searchParams.get('was');
    if (mg >= 5 && mg <= 60) S.mg = mg;
    if (mv >= 3 && mv <= 30) S.mv = mv;
    if (['alle', 'gross', 'meme', 'sniper'].includes(was)) { if (was !== S.was) naechsteSuche = 0; S.was = was; }
    const sg = Number(url.searchParams.get('sg')), sv = Number(url.searchParams.get('sv')), sz = Number(url.searchParams.get('sz'));
    if (sg >= 2 && sg <= 100) S.sg = sg;
    if (sv >= 2 && sv <= 50) S.sv = sv;
    if (sz >= 5 && sz <= 600) S.sz = sz;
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
      an: S.an, gewinn: S.gewinn, verlust: S.verlust, wert: gesamt(), ki: !!KI_KEY, backtest: backtestText,
      einsatz: S.einsatz, maxOffen: S.maxOffen, streng: S.streng, mg: S.mg, mv: S.mv, was: S.was, sg: S.sg, sv: S.sv, sz: S.sz, sniper: S.was === 'sniper' ? `Datenstrom ${feedStatus} · ${gesehenNeu} neue Coins gesehen` : '', frei: S.geld, kurve: S.kurve,
      offen: Object.values(S.offen).map(p => ({ id: p.id, name: p.name, art: p.art, einsatz: p.einsatz,
        jetzt: wertVon(p), gewinn: wertVon(p) - p.einsatz * (1 + R.kosten[p.art]),
        proz: ((kurs[p.id] || p.start) / p.start - 1) * 100 })),
      kandidaten, verlauf: S.verlauf.slice(0, 1000), log
    }));
  } catch (e) { melden(e.message); res.writeHead(500).end(); }
}).listen(process.env.PORT || 3000);
waechter();
sucher();
sniperWaechter();
