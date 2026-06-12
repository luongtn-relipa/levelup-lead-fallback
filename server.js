// Lead-capture fallback server. Runs standalone on AWS so leads still land
// when the company network (and the main BE) is unreachable.
//
//   POST /api/v1/lp-orders   — same path + response shape as the main BE, so
//                              the LP form only needs a different base URL.
//                              Appends one JSON line to data/leads-YYYY-MM-DD.txt
//   GET  /leads?date=YYYY-MM-DD — returns that day's file verbatim (text/plain).
//                              Protected by x-api-key when API_KEY is set.
//   GET  /health             — liveness check.

const express = require('express');
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 3000);
const API_KEY = process.env.API_KEY || '';
const DATA_DIR = path.join(__dirname, 'data');

const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

// CORS — submits come cross-origin from the published LP domains.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

/** Today as YYYY-MM-DD in Asia/Ho_Chi_Minh (files are bucketed by VN day). */
function todayVN() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
}

function fileFor(date) {
  return path.join(DATA_DIR, `leads-${date}.txt`);
}

app.get('/health', (req, res) => res.json({ ok: true }));

app.post('/api/v1/lp-orders', async (req, res) => {
  const id = crypto.randomUUID();
  const ref = `ORD-${id.slice(0, 8).toUpperCase()}`;
  const line =
    JSON.stringify({
      receivedAt: new Date().toISOString(),
      id,
      ref,
      ip: req.ip,
      userAgent: req.headers['user-agent'] ?? null,
      body: req.body,
    }) + '\n';

  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.appendFile(fileFor(todayVN()), line, 'utf8');
  } catch (err) {
    console.error('write failed:', err);
    return res.status(500).json({ status: 500, message: 'write failed' });
  }
  // Mirror the main BE envelope: { status, data: { id, ref, status } }
  res.status(201).json({ status: 201, data: { id, ref, status: 'NEW' } });
});

app.get('/leads', async (req, res) => {
  if (API_KEY && req.headers['x-api-key'] !== API_KEY) {
    return res.status(401).type('text/plain').send('unauthorized');
  }
  const date = String(req.query.date || todayVN());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).type('text/plain').send('date must be YYYY-MM-DD');
  }
  try {
    res.type('text/plain').send(await fs.readFile(fileFor(date), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return res.type('text/plain').send(''); // no leads that day
    console.error('read failed:', err);
    res.status(500).type('text/plain').send('read failed');
  }
});

app.listen(PORT, () => console.log(`lead-fallback listening on :${PORT}`));
