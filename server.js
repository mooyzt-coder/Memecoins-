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
  startGeld: 1000, anteil: 0.1, maxOffen: 5,
  gewinn: 8, verlust: 4,            // Prozent, per Regler änderbar
  pauseStunden: 6,                  // nach Verlust denselben Coin nicht kaufen
  tagesLimit: 5,                    // % Tagesverlust, dann keine neuen Käufe
  maxStunden: 48,                   // länger halten wir nicht
  kosten: { gross: 0.0015, meme: 0.013 }, // Gebühr + Slippage je Kauf bzw. Verkauf
  liquiditaet: 150000, volumen: 250000, alterTage: 7, maxRisiko: 30
};
const GROSSE = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'LINK', 'AVAX', 'SHIB', 'PEPE', 'BONK', 'WIF'];
const KEINE_MEMES = new Set(['SOL', 'WSOL', 'USDC', 'USDT', 'USD1', 'PYUSD', 'JUP', 'WBTC', 'CBBTC', 'WETH', 'JITOSOL', 'MSOL']);

const neu = () => ({ an: false, geld: R.startGeld, offen: {}, verlauf: [], pause: {}, tag: '', tagStart: R.startGeld, gewinn: R.gewinn, verlust: R.verlust });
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
    atr: atr / c[i] * 100, kauf: pruefungen.Aufwärtstrend && punkte >= 4,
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
    atrProzent: a.atr.toFixed(2), gewinnziel: S.gewinn, verlustgrenze: S.verlust, erfuellt: a.ok };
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
  S.verlauf.unshift({ zeit: new Date().toISOString(), name: p.name, grund, ergebnis });
  melden(`Verkauft ${p.name}: ${ergebnis.toFixed(2)} $ (${grund})`);
  speichern();
}
function kaufen(x, preis, grund) {
  const einsatz = Math.min(gesamt() * R.anteil, S.geld / (1 + R.kosten[x.art]));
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
    const liste = Object.values(S.offen);
    if (liste.length) {
      const neuKurse = await preise(liste);
      Object.assign(kurs, neuKurse);
      for (const p of liste) {
        if (!S.offen[p.id] || !neuKurse[p.id]) continue;
        const proz = (neuKurse[p.id] / p.start - 1) * 100;
        if (proz >= S.gewinn) verkaufen(p.id, 'Ziel erreicht');
        else if (proz <= -S.verlust) verkaufen(p.id, 'Verlustgrenze');
        else if (Date.now() - p.zeit > R.maxStunden * 3600000) verkaufen(p.id, 'zu lange gehalten');
      }
    }
  } catch (e) { melden(e.message); }
  setTimeout(waechter, 15000);
}

// Neue Chancen suchen
let naechsteSuche = 0;
async function sucher() {
  try {
    if (S.an && Date.now() >= naechsteSuche) {
      naechsteSuche = Date.now() + 180000;
      let liste = GROSSE.map(s => ({ id: s, name: s, art: 'gross' }));
      try { liste = liste.concat(await memes()); } catch (e) { melden(e.message); }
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
        if (!S.an || Object.keys(S.offen).length >= R.maxOffen || !tagPruefen()) break;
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
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Trade Bot</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;font:15px system-ui;background:#07081a;color:#eef;padding:16px}
main{max-width:40rem;margin:auto}
.karte{background:#ffffff10;border:1px solid #ffffff22;border-radius:16px;padding:12px;margin:8px 0}
h1{font-size:2.8rem;margin:4px 0;color:#2dffa8}h2{font-size:.85rem;text-transform:uppercase;opacity:.6}
button{font:600 1rem system-ui;width:100%;border:0;border-radius:12px;padding:14px;margin:4px 0;background:#7c6cff;color:#fff}
#start{background:#14a86b}#stop{background:#d6386a}input{width:100%}
.z{display:flex;justify-content:space-between;gap:8px;border-bottom:1px solid #ffffff14;padding:6px 0}
.plus{color:#2dffa8}.minus{color:#ff4d7d}
</style>
<main>
<section class="karte"><div id="status">Verbinde …</div><h1 id="summe">–</h1><div>Spielgeld · Start 1000 $ · <span id="ki"></span></div></section>
<section class="karte">
<label>Gewinnziel <b id="gt"></b><input id="g" type="range" min="1" max="30" step="0.5"></label>
<label>Verlustgrenze <b id="vt"></b><input id="v" type="range" min="1" max="20" step="0.5"></label>
<button id="start">▶ Start</button><button id="stop">■ Stopp und alles schließen</button>
<button id="test">Backtest mit diesen Werten</button><div id="bt"></div></section>
<h2>Offen</h2><div id="offen"></div>
<h2>Beste Kandidaten</h2><div id="kand"></div>
<h2>Abgeschlossen</h2><div id="verlauf"></div><button id="export">Verlauf als CSV speichern</button>
<h2>Protokoll</h2><div id="log"></div>
</main>
<script>
const pw = prompt('Passwort') || '';
const $ = id => document.getElementById(id);
let geladen = false, verlauf = [];
function liste(id, zeilen){
  $(id).replaceChildren(...zeilen.map(([l, r, w]) => {
    const d = document.createElement('div'), a = document.createElement('span'), b = document.createElement('b');
    d.className = 'z'; a.textContent = l; b.textContent = r || '';
    b.className = w > 0 ? 'plus' : w < 0 ? 'minus' : ''; d.append(a, b); return d;
  }));
}
const regler = () => { $('gt').textContent = $('g').value + ' %'; $('vt').textContent = $('v').value + ' %'; };
async function ruf(pfad){
  try {
    const r = await fetch(pfad, {method:'POST', headers:{'x-pw':encodeURIComponent(pw)}});
    if (r.status === 401) { $('status').textContent = 'Falsches Passwort. Seite neu laden.'; return; }
    const s = await r.json();
    if (!geladen) { $('g').value = s.gewinn; $('v').value = s.verlust; regler(); geladen = true; }
    $('status').textContent = s.an ? 'Läuft (Suche alle paar Minuten)' : 'Aus';
    $('summe').textContent = s.wert.toFixed(2) + ' $';
    $('ki').textContent = s.ki ? 'KI-Prüfung an' : 'ohne KI';
    $('bt').textContent = s.backtest;
    verlauf = s.verlauf;
    liste('offen', s.offen.map(p => [p.name, p.proz.toFixed(2) + ' %', p.proz]));
    liste('kand', s.kandidaten.map(k => [k.name + (k.art === 'meme' ? ' (Meme)' : ''), k.punkte + '/5 · RSI ' + k.rsi.toFixed(0)]));
    liste('verlauf', s.verlauf.slice(0, 50).map(v => [v.name + ' · ' + v.grund, v.ergebnis.toFixed(2) + ' $', v.ergebnis]));
    liste('log', s.log.map(t => [t]));
  } catch { $('status').textContent = 'Keine Verbindung zum Server'; }
}
const werte = () => '?g=' + $('g').value + '&v=' + $('v').value;
$('g').oninput = $('v').oninput = regler;
$('g').onchange = $('v').onchange = () => ruf('/set' + werte());
$('start').onclick = () => ruf('/start' + werte());
$('stop').onclick = () => ruf('/stop');
$('test').onclick = () => ruf('/backtest' + werte());
$('export').onclick = () => {
  const csv = 'Zeit;Coin;Grund;Ergebnis\\n' + verlauf.map(v => [v.zeit, v.name, v.grund, v.ergebnis.toFixed(2)].join(';')).join('\\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], {type:'text/csv'})); a.download = 'trades.csv'; a.click();
};
ruf('/status'); setInterval(() => ruf('/status'), 5000);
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
    if (url.pathname === '/set') speichern();
    if (url.pathname === '/stop') await stoppen();
    if (url.pathname === '/backtest' && !backtestLaeuft) backtest();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      an: S.an, gewinn: S.gewinn, verlust: S.verlust, wert: gesamt(), ki: !!KI_KEY, backtest: backtestText,
      offen: Object.values(S.offen).map(p => ({ name: p.name, proz: ((kurs[p.id] || p.start) / p.start - 1) * 100 })),
      kandidaten, verlauf: S.verlauf.slice(0, 1000), log
    }));
  } catch (e) { melden(e.message); res.writeHead(500).end(); }
}).listen(process.env.PORT || 3000);
waechter();
sucher();
