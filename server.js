import http from 'node:http';

const WERTE = Object.fromEntries('AAPL MSFT NVDA AMZN GOOGL META TSLA AMD AVGO NFLX PLTR COIN MSTR INTC MU SMCI ARM UBER SHOP PYPL SOFI HOOD RIVN NIO BABA DIS NKE BA JPM BAC V WMT COST KO XOM CVX PFE LLY CRM ORCL ADBE QCOM SPY QQQ'.split(' ').map(s => [s, s]));
Object.assign(WERTE, { 'GC=F': 'Gold', 'SI=F': 'Silber', 'CL=F': 'Öl', 'BTC-USD': 'Bitcoin', 'ETH-USD': 'Ethereum', 'SOL-USD': 'Solana', 'XRP-USD': 'XRP', 'DOGE-USD': 'Dogecoin', 'EURUSD=X': 'Euro/Dollar' });
// Deine Regeln (Prozentwerte)
const R = { schnell: 9, langsam: 21, gewinn: 3, verlust: 1.5, gebuehr: 0.1,
  einsatz: 150, maxOffen: 100, startGeld: 1000 };
const PASSWORT = process.env.PASSWORT;

let an = false, geld = R.startGeld, gesehen = 0, fehler = '';
const offen = new Map(), verlauf = [], kurs = {}, erster = {}, staerke = {};
let nummer = 0;

async function laden(sym) {
  const res = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(sym) + '?interval=5m&range=5d',
    { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('Kursdienst: Fehler ' + res.status);
  const d = (await res.json()).chart.result[0];
  return { jetzt: d.meta.regularMarketPrice,
    frisch: Date.now() / 1000 - d.meta.regularMarketTime < 900,
    zeiten: d.timestamp, werte: d.indicators.quote[0].close };
}
const schnitt = (a, n, ende) => a.slice(ende - n, ende).reduce((s, x) => s + x, 0) / n;

// richtung: 1 = auf steigend, -1 = auf fallend
const prozent = (sym, p) => (kurs[sym].jetzt / p.start - 1) * 100 * p.richtung;
const positionsWert = (sym, p) => Math.max(0, R.einsatz * (1 + prozent(sym, p) / 100));
function verkaufen(sym, grund) {
  const p = offen.get(sym);
  const erloes = positionsWert(sym, p) * (1 - R.gebuehr / 100);
  geld += erloes;
  offen.delete(sym);
  verlauf.unshift({ id: ++nummer, name: WERTE[sym], richtung: p.richtung, grund,
    ergebnis: erloes - R.einsatz * (1 + R.gebuehr / 100) });
}

function stoppen() {
  an = false;
  for (const s of [...offen.keys()]) verkaufen(s, 'Stopp');
}

function pruefen(sym, p) {
  const proz = prozent(sym, p);
  if (proz >= R.gewinn) verkaufen(sym, 'Ziel erreicht');
  else if (proz <= -R.verlust) verkaufen(sym, 'Verlustgrenze');
}

async function takt() {
  if (!an) return;
  const kandidaten = [];
  for (const sym of Object.keys(WERTE)) {
    if (Date.now() - gesehen > 60000) return stoppen();
    try {
      const d = await laden(sym);
      if (!an) return;
      kurs[sym] = d;
      delete staerke[sym];
      await new Promise(f => setTimeout(f, 200));
      if (!d.frisch) continue; // Börse zu
      erster[sym] ??= d.jetzt;
      const c = d.werte.filter((w, i) => w != null && d.zeiten[i] + 300 <= Date.now() / 1000), n = c.length;
      if (n <= R.langsam) continue;
      const oben = schnitt(c, R.schnell, n) > schnitt(c, R.langsam, n);
      staerke[sym] = (d.jetzt / c[n - 12] - 1) * 100; // etwa die letzte Stunde
      const p = offen.get(sym);
      if (p) pruefen(sym, p);
      else if (oben && staerke[sym] > 0.5) kandidaten.push([sym, 1]);
      else if (!oben && staerke[sym] < -0.5) kandidaten.push([sym, -1]);
    } catch (e) { fehler = WERTE[sym] + ': ' + e.message; }
  }
  // die stärksten zuerst kaufen
  kandidaten.sort((a, b) => Math.abs(staerke[b[0]]) - Math.abs(staerke[a[0]]));
  const kosten = R.einsatz * (1 + R.gebuehr / 100);
  for (const [sym, richtung] of kandidaten) {
    if (offen.size >= R.maxOffen || geld < kosten) break;
    offen.set(sym, { start: kurs[sym].jetzt, richtung });
    geld -= kosten;
  }
}

async function schleife() {
  fehler = '';
  await takt().catch(e => fehler = e.message);
  setTimeout(schleife, 30000);
}

const seite = `<!doctype html><html lang="de"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Trade Bot</title>
<style>
:root{color-scheme:dark;--g:#2dffa8;--r:#ff4d7d;--b:#7c6cff}
*{box-sizing:border-box}body{margin:0;font:16px system-ui;background:#07081a;color:#eef;padding:1rem;overflow-x:hidden}
.blob{position:fixed;width:60vmax;height:60vmax;border-radius:50%;filter:blur(90px);opacity:.35;z-index:-1;animation:flug 14s ease-in-out infinite alternate}
.blob.a{background:var(--b);top:-20vmax;left:-20vmax}.blob.b{background:#00c2ff;bottom:-25vmax;right:-20vmax;animation-delay:-7s}
@keyframes flug{to{transform:translate(18vmax,12vmax) scale(1.3)}}
main{max-width:40rem;margin:auto}
.karte{background:#ffffff0d;border:1px solid #ffffff22;border-radius:20px;padding:1rem;margin:.8rem 0;backdrop-filter:blur(14px);animation:rein .6s cubic-bezier(.2,1.4,.4,1) both}
@keyframes rein{from{opacity:0;transform:translateY(30px) scale(.92)}}
h1{font-size:3.2rem;margin:.2rem 0;background:linear-gradient(90deg,var(--g),#00c2ff,var(--b),var(--g));background-size:300%;-webkit-background-clip:text;background-clip:text;color:transparent;animation:farbe 5s linear infinite}
@keyframes farbe{to{background-position:300%}}
h2{font-size:1rem;letter-spacing:.15em;text-transform:uppercase;opacity:.7}
.punkt{display:inline-block;width:10px;height:10px;border-radius:50%;background:#777;margin-right:.5rem}
.an .punkt{background:var(--g);animation:puls 1.2s infinite}
@keyframes puls{0%{box-shadow:0 0 0 0 #2dffa8aa}100%{box-shadow:0 0 0 14px #2dffa800}}
canvas{width:100%;height:110px}
button{font:600 1.05rem system-ui;color:#07081a;border:0;border-radius:14px;padding:1rem;width:100%;margin:.3rem 0;transition:transform .15s}
button:active{transform:scale(.94)}
#start{background:linear-gradient(90deg,var(--g),#00c2ff)}#stop{background:linear-gradient(90deg,var(--r),#ff9a5c)}
input{width:100%;accent-color:var(--b)}
.zeile{display:flex;justify-content:space-between;gap:.5rem}
.plus{color:var(--g);text-shadow:0 0 12px #2dffa877}.minus{color:var(--r);text-shadow:0 0 12px #ff4d7d77}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
</style>
<div class="blob a"></div><div class="blob b"></div>
<main>
<section class="karte"><div id="kopf"><span class="punkt"></span><span id="status">Verbinde …</span></div>
<h1 id="summe">–</h1><div>Spielgeld · <span id="halten"></span></div><canvas id="linie" width="600" height="110"></canvas></section>
<section class="karte">
<label>Gewinnziel <b id="gt"></b><input id="g" type="range" min="0.2" max="20" step="0.1"></label>
<label>Verlustgrenze <b id="vt"></b><input id="v" type="range" min="0.2" max="20" step="0.1"></label>
<button id="start">▶ Start</button><button id="stop">■ Stopp und alles schließen</button></section>
<h2>Gekauft und stärkste</h2><div id="maerkte"></div>
<h2>Abgeschlossen</h2><div id="verlauf"></div>
</main>
<script>
const pw = prompt('Passwort');
const $ = id => document.getElementById(id);
let zahl = 0, geladen = false, punkte = [];
function karten(id, daten){
  const box = $(id), da = new Map([...box.children].map(e => [e.dataset.k, e]));
  daten.forEach((d, i) => {
    let e = da.get(d.k);
    if (!e) { e = document.createElement('div'); e.className = 'karte zeile'; e.dataset.k = d.k;
      e.append(document.createElement('span'), document.createElement('b')); }
    da.delete(d.k);
    e.children[0].textContent = d.links;
    e.children[1].textContent = d.rechts;
    e.children[1].className = d.wert > 0 ? 'plus' : d.wert < 0 ? 'minus' : '';
    if (box.children[i] !== e) box.insertBefore(e, box.children[i] || null);
  });
  da.forEach(e => e.remove());
}
function zaehlen(ziel){
  const von = zahl, t0 = performance.now(); zahl = ziel;
  function bild(t){ const x = Math.min(1, (t - t0) / 800);
    $('summe').textContent = (von + (ziel - von) * x).toFixed(2) + ' $';
    if (x < 1) requestAnimationFrame(bild); }
  requestAnimationFrame(bild);
}
function zeichnen(){
  const c = $('linie').getContext('2d'); c.clearRect(0, 0, 600, 110);
  if (punkte.length < 2) return;
  const min = Math.min(...punkte) - 1, max = Math.max(...punkte) + 1;
  c.beginPath();
  punkte.forEach((p, i) => c.lineTo(i / (punkte.length - 1) * 600, 100 - (p - min) / (max - min) * 90));
  c.strokeStyle = punkte.at(-1) >= punkte[0] ? '#2dffa8' : '#ff4d7d';
  c.lineWidth = 3; c.shadowBlur = 14; c.shadowColor = c.strokeStyle; c.stroke();
}
const regler = () => { $('gt').textContent = $('g').value + ' %'; $('vt').textContent = $('v').value + ' %'; };
async function ruf(pfad){
  try {
    const r = await fetch(pfad, {method:'POST', headers:{'x-pw':encodeURIComponent(pw)}});
    if (r.status === 401) { $('status').textContent = 'Falsches Passwort. Seite neu laden.'; return; }
    const s = await r.json();
    if (!geladen) { $('g').value = s.gewinn; $('v').value = s.verlust; regler(); geladen = true; }
    zaehlen(s.wert);
    punkte.push(s.wert); if (punkte.length > 120) punkte.shift(); zeichnen();
    $('halten').textContent = 'Nur halten: ' + s.halten.toFixed(2) + ' $';
    $('kopf').className = s.an ? 'an' : '';
    $('status').textContent = s.fehler || (s.an ? 'Läuft und sucht Signale' : 'Aus');
    karten('maerkte', s.maerkte);
    karten('verlauf', s.verlauf.map(v => ({ k: String(v.id), wert: v.ergebnis,
      links: (v.richtung > 0 ? '▲ ' : '▼ ') + v.name + ' · ' + v.grund,
      rechts: v.ergebnis.toFixed(2) + ' $' })));
  } catch { $('status').textContent = 'Keine Verbindung zum Server'; }
}
const setzen = () => ruf('/set?g=' + $('g').value + '&v=' + $('v').value);
$('g').oninput = $('v').oninput = regler;
$('g').onchange = $('v').onchange = setzen;
$('start').onclick = () => ruf('/start?g=' + $('g').value + '&v=' + $('v').value);
$('stop').onclick = () => ruf('/stop');
ruf('/status'); setInterval(() => ruf('/status'), 3000);
</script></html>`;

if (!PASSWORT) throw new Error('Bitte die Umgebungsvariable PASSWORT setzen');
http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(seite);
  }
  if (req.headers['x-pw'] !== encodeURIComponent(PASSWORT)) return res.writeHead(401).end();
  gesehen = Date.now();
  const url = new URL(req.url, 'http://x');
  const g = Number(url.searchParams.get('g')), v = Number(url.searchParams.get('v'));
  if (g >= 0.2 && g <= 20) R.gewinn = g;
  if (v >= 0.2 && v <= 20) R.verlust = v;
  if (url.pathname === '/start') an = true;
  if (url.pathname === '/stop') stoppen();
  for (const [m, p] of [...offen]) if (an) pruefen(m, p);
  const syms = Object.keys(WERTE);
  const wert = geld + [...offen].reduce((s, [m, p]) => s + positionsWert(m, p), 0);
  const halten = R.startGeld * syms.reduce((s, m) => s + (erster[m] ? kurs[m].jetzt / erster[m] : 1), 0) / syms.length;
  const top = Object.keys(staerke).sort((a, b) => staerke[b] - staerke[a]).slice(0, 5);
  const maerkte = [...new Set([...offen.keys(), ...top])].map(m => {
    const k = kurs[m], p = offen.get(m), stellen = m === 'EURUSD=X' ? 4 : 2;
    const proz = p ? prozent(m, p) : staerke[m] || 0;
    return { k: m, wert: proz,
      links: (p ? (p.richtung > 0 ? '▲ STEIGT ' : '▼ FÄLLT ') : '') + WERTE[m] + ' · ' + k.jetzt.toFixed(stellen) + ' $' +
        (p ? ' · Start ' + p.start.toFixed(stellen) : ' · 1 Std'),
      rechts: proz.toFixed(2) + ' %' };
  });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ gewinn: R.gewinn, verlust: R.verlust, an, wert, halten, fehler, maerkte, verlauf: verlauf.slice(0, 50) }));
}).listen(process.env.PORT || 3000);
schleife();
