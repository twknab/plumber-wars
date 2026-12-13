// Plumber Wars kill switch: a private Cloud Run service that Pub/Sub pushes budget and traffic alerts to.
// When spend reaches the budget, or traffic looks like a flood, it sets the game's ingress to "internal",
// which turns away all public traffic (unbilled) until someone turns it back on:
//   gcloud run services update plumber-wars --region us-west1 --ingress all
// Zero dependencies, like the game server. Only the game service is touched, nothing else in the project.
import http from 'node:http';
import { decide } from './decide.mjs';

const { PROJECT, REGION = 'us-west1', SERVICE = 'plumber-wars', PORT = 8080 } = process.env;
const CLOSED = 'INGRESS_TRAFFIC_INTERNAL_ONLY';
const service = () => `https://run.googleapis.com/v2/projects/${PROJECT}/locations/${REGION}/services/${SERVICE}`;

async function call(url, init = {}) {
  const t = await (await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } })).json();
  const r = await fetch(url, { ...init, headers: { Authorization: 'Bearer ' + t.access_token, 'Content-Type': 'application/json' } });
  if (!r.ok) throw new Error(`${init.method || 'GET'} ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r.json();
}
const setIngress = ingress => call(service() + '?updateMask=ingress', { method: 'PATCH', body: JSON.stringify({ ingress }) });

async function handle(msg) {
  const d = decide(msg);
  if (d.action === 'ignore') return console.log('no action:', d.why);
  const now = (await call(service())).ingress;
  if (d.action === 'selftest') { await setIngress(now); return console.log(`self-test ok: re-saved ingress ${now}`); }
  if (now === CLOSED) return console.log('already closed:', d.why);
  await setIngress(CLOSED);
  console.error(`KILL SWITCH TRIPPED: ${SERVICE} closed to public traffic (${d.why})`);
}

http.createServer(async (req, res) => {
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  try {
    let raw = ''; for await (const c of req) { raw += c; if (raw.length > 100000) { res.writeHead(413); return res.end(); } }
    let msg = null;
    try { msg = JSON.parse(Buffer.from(JSON.parse(raw).message.data, 'base64').toString()); } catch { /* junk is acknowledged and ignored */ }
    await handle(msg);
    res.writeHead(204); res.end();
  } catch (e) { console.error(e); res.writeHead(500); res.end(); } // non-2xx: Pub/Sub delivers it again
}).listen(PORT, () => console.log(`kill switch for ${SERVICE} on :${PORT}`));
