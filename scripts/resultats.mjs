// Porra de la Penya: llegeix laliga.com i, sense que ningú hi toqui,
// 1) posa l'hora oficial de cada partit (les apostes es tanquen 5 minuts abans)
// 2) 15 minuts després del final, hi posa el resultat i reparteix els punts.
import admin from 'firebase-admin';

const SA = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!SA) { console.error('Falta el secret FIREBASE_SERVICE_ACCOUNT'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(SA)) });
const db = admin.firestore();

const SLUG = {
  ALM: 'ud-almeria', CAS: 'cd-castellon', GRA: 'granada-cf', GIR: 'girona-fc', BUR: 'burgos',
  COR: 'cordoba-cf', EIB: 'sd-eibar', MLL: 'rcd-mallorca', LPA: 'ud-las-palmas', SPO: 'real-sporting',
  VLL: 'r-valladolid-cf', OVI: 'real-oviedo', SAB: 'ce-sabadell', ELD: 'eldense', TEN: 'cd-tenerife',
  LEG: 'cd-leganes', ALB: 'albacete-bp', RSB: 'r-sociedad-b', CEF: 'rc-celta-b', CAD: 'cadiz-cf',
  AND: 'fc-andorra', CEU: 'ad-ceuta-fc',
};
const SEASON = 'temporada-2026-2027-laliga-hypermotion';
const MIN = 60 * 1000, DAY = 24 * 60 * MIN;
const WAIT_AFTER_END = 15 * MIN;
const LOCK_BEFORE = 5 * MIN;
const now = Date.now();
const DRY = process.env.DRY_RUN === '1';

async function laliga(p) {
  const url = `https://www.laliga.com/partido/${SEASON}-${SLUG[p.home]}-${SLUG[p.away]}-${p.j}`;
  const res = await fetch(url, { headers: {
    'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    'accept-language': 'es-ES,es;q=0.9,ca;q=0.8',
  } });
  if (!res.ok) throw new Error(`HTTP ${res.status} a ${url}`);
  const html = await res.text();
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error(`La pàgina no porta dades (${url})`);
  const match = JSON.parse(m[1])?.props?.pageProps?.match;
  if (!match) throw new Error(`No hi ha partit a ${url}`);
  return match;
}

const snap = await db.collection('porres').get();
const porres = snap.docs.map(d => ({ id: d.id, ...d.data() }))
  .filter(p => p.j && p.type === 'score' && p.result == null && SLUG[p.home] && SLUG[p.away])
  .sort((a, b) => a.j - b.j);

// Partits ja començats sense resultat + els 3 propers (per tenir l'hora a punt)
const started = porres.filter(p => p.kickoff && p.kickoff <= now);
const upcoming = porres.filter(p => !p.kickoff || p.kickoff > now).slice(0, 3);
const todo = [...started, ...upcoming];
console.log(`Porres a revisar: ${todo.map(p => 'J' + p.j).join(', ') || 'cap'}`);

for (const p of todo) {
  try {
    const m = await laliga(p);
    const kickoff = Date.parse(m.date || m.time);
    const upd = {};
    if (Number.isFinite(kickoff) && kickoff !== p.kickoff && (m.status === 'PreMatch' || !p.kickoff)) {
      upd.kickoff = kickoff;
      upd.deadline = kickoff - LOCK_BEFORE;
      upd.kickoffSource = 'laliga';
      console.log(`J${p.j}: hora oficial ${new Date(kickoff).toISOString()}`);
    }
    if (m.status === 'FullTime' && Number.isInteger(m.home_score) && Number.isInteger(m.away_score)) {
      const stop = Date.parse(m.period_started?.SecondHalf?.stop || '') || (kickoff + 115 * MIN);
      if (now >= stop + WAIT_AFTER_END) {
        upd.result = { a: m.home_score, b: m.away_score };
        upd.resolvedAt = now;
        upd.resolvedBy = 'laliga';
        console.log(`J${p.j}: resultat final ${m.home_score}-${m.away_score}`);
      } else {
        console.log(`J${p.j}: acabat, esperant els 15 minuts`);
      }
    } else {
      console.log(`J${p.j}: estat ${m.status}`);
    }
    if (Object.keys(upd).length && !DRY) await db.doc('porres/' + p.id).update(upd);
  } catch (e) {
    console.error(`J${p.j}: ${e.message}`);
    process.exitCode = 1;
  }
}
