import http from 'node:http';

// Deine Regeln
const R = { wartenSek: 60, maxAlterSek: 600, minKaeufe: 30, kaufVerhaeltnis: 1.5,
  einsatz: 10, gewinn: 30, verlust: 15, maxHalteMin: 10, maxOffen: 3,
  gebuehr: 2, startGeld: 100 };
const PASSWORT = process.env.PASSWORT;

let an = false, geld = R.startGeld, zuletztGesehen = 0, fehler = '';
const neu = new Map(), offen = new Map(), verlauf = [];

function verbinden() {
  const ws = new WebSocket('wss://pumpportal.fun/api/data');
  ws.onopen = () => ws.send(JSON.stringify({ method: 'subscribeNewToken' }));
  ws.onmessage = e => {
    try {
      const d = JSON.parse(e.data);
      if (an && d.mint) neu.set(d.mint, { name: d.symbol || d.mint.slice(0, 5), zeit: Date.now() });
      while (neu.size > 300) neu.delete(neu.keys().next().value);
    } catch {}
  };
  ws.onclose = () => setTimeout(verbinden, 3000);
  ws.onerror = () => {};
}

async function kurse(mints) {
  const res = await fetch('https://api.dexscreener.com/tokens/v1/solana/' + mints.join(','),
    { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('Kursdienst antwortet mit ' + res.status);
  const map = new Map();
  for (const p of await res.json())
    if (!map.has(p.baseToken.address)) map.set(p.baseToken.address, p);
  return map;
}

function verkaufen(mint, grund) {
  const p = offen.get(mint);
  const erloes = R.einsatz * (p.kurs / p.start) * (1 - R.gebuehr / 100);
  geld += erloes;
  offen.delete(mint);
  verlauf.unshift({ name: p.name, grund, ergebnis: erloes - R.einsatz });
  verlauf.length = Math.min(verlauf.length, 50);
}

function stoppen() {
  an = false;
  for (const m of [...offen.keys()]) verkaufen(m, 'Stopp');
  neu.clear();
}

async function takt() {
  if (!an) return;
  if (Date.now() - zuletztGesehen > 60000) return stoppen(); // Seite zu = Bot aus
  if (offen.size) {
    const k = await kurse([...offen.keys()]);
    for (const [m, p] of offen) {
      if (k.get(m)?.priceUsd) p.kurs = Number(k.get(m).priceUsd);
      p.prozent = (p.kurs / p.start - 1) * 100;
      if (p.prozent >= R.gewinn) verkaufen(m, 'Gewinnziel');
      else if (p.prozent <= -R.verlust) verkaufen(m, 'Verlustgrenze');
      else if (Date.now() - p.zeit > R.maxHalteMin * 60000) verkaufen(m, 'Zeit abgelaufen');
    }
  }
  for (const [m, c] of neu) if (Date.now() - c.zeit > R.maxAlterSek * 1000) neu.delete(m);
  const reif = [...neu].filter(([, c]) => Date.now() - c.zeit > R.wartenSek * 1000)
    .slice(-30).map(([m]) => m);
  if (!reif.length) return;
  const k = await kurse(reif);
  for (const m of reif) {
    if (!an || offen.size >= R.maxOffen || geld < R.einsatz) break;
    const d = k.get(m), t = d?.txns?.m5;
    if (!d?.priceUsd || !t || t.buys < R.minKaeufe || t.buys < t.sells * R.kaufVerhaeltnis) continue;
    const start = Number(d.priceUsd) * (1 + R.gebuehr / 100);
    offen.set(m, { name: neu.get(m).name, start, kurs: Number(d.priceUsd), prozent: -R.gebuehr, zeit: Date.now() });
    geld -= R.einsatz;
    neu.delete(m);
  }
}

async function schleife() {
  try { await takt(); fehler = ''; } catch (e) { fehler = e.message; }
  setTimeout(schleife, 5000);
}

const seite = `<!doctype html><html lang="de"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Paper-Bot</title>
<style>:root{color-scheme:light dark}body{font:17px system-ui;max-width:32rem;margin:auto;padding:1rem}
button{font:inherit;padding:.8rem 1rem;margin:.2rem 0;width:100%}h1{font-size:2.4rem;margin:.5rem 0}
li{margin:.4rem 0}</style>
<button id="modus">Modus: Paper Trading (Spielgeld)</button>
<h1 id="summe">–</h1><p id="status">Verbinde …</p>
<button id="start">Start</button><button id="stop">Stopp und alles verkaufen</button>
<h2>Offen</h2><ul id="offen"></ul><h2>Verkauft</h2><ul id="verlauf"></ul>
<script>
let pw = prompt('Passwort');
const $ = id => document.getElementById(id);
function liste(id, zeilen){ $(id).replaceChildren(...zeilen.map(z => {
  const li = document.createElement('li'); li.textContent = z; return li; })); }
async function ruf(pfad){
  try {
    const r = await fetch(pfad, {method:'POST', headers:{'x-pw':encodeURIComponent(pw)}});
    if (r.status === 401) { $('status').textContent = 'Falsches Passwort. Seite neu laden.'; return; }
    const s = await r.json();
    $('summe').textContent = s.wert.toFixed(2) + ' $ Spielgeld';
    $('status').textContent = s.fehler || (s.an ? 'Läuft, ' + s.beobachtet + ' Coins in Prüfung' : 'Aus');
    liste('offen', s.offen.map(p => p.name + ': ' + p.prozent.toFixed(1) + ' %'));
    liste('verlauf', s.verlauf.map(v => v.name + ': ' + v.ergebnis.toFixed(2) + ' $ (' + v.grund + ')'));
  } catch { $('status').textContent = 'Keine Verbindung zum Server'; }
}
$('start').onclick = () => ruf('/start');
$('stop').onclick = () => ruf('/stop');
$('modus').onclick = () => { $('modus').textContent = 'Echtgeld ist noch gesperrt. Modus: Paper Trading'; };
ruf('/status'); setInterval(() => ruf('/status'), 3000);
</script></html>`;

if (!PASSWORT) throw new Error('Bitte die Umgebungsvariable PASSWORT setzen');
http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(seite);
  }
  if (req.headers['x-pw'] !== encodeURIComponent(PASSWORT)) return res.writeHead(401).end();
  zuletztGesehen = Date.now();
  if (req.url === '/start') an = true;
  if (req.url === '/stop') stoppen();
  const wert = geld + [...offen.values()].reduce((s, p) => s + R.einsatz * p.kurs / p.start, 0);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ an, wert, fehler, beobachtet: neu.size, offen: [...offen.values()], verlauf }));
}).listen(process.env.PORT || 3000);
verbinden();
schleife();
