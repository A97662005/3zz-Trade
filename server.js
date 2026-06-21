/*
  /*
    Clean, secure Express server for EzzTrade
    - Serves static files from /public1 (keep provided `index.html`)
    - Provides /api/market-data (forex + gold) using public APIs
    - Simple analysis, caching, rate limiting, and security headers
    - Run: `PORT=8080 node server.js` (or `npm start`)
  */

  const express = require('express');
  const helmet = require('helmet');
  const rateLimit = require('express-rate-limit');
  const cors = require('cors');
  const path = require('path');
  const NodeCache = require('node-cache');
  require('dotenv').config();

  const app = express();
  const port = Number(process.env.PORT || 8080);
  const isProduction = process.env.NODE_ENV === 'production';

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Security headers
  app.use(helmet());

  // CORS: restrict to same origin and localhost during development
  const allowedOrigins = isProduction
    ? [process.env.ORIGIN].filter(Boolean)
    : ['http://localhost:8080', 'http://127.0.0.1:8080'];

  app.use(cors({
    origin: (origin, cb) => {
    if (!origin) return cb(null, true);
    if (allowedOrigins.includes(origin)) return cb(null, true);
    return cb(new Error('Not allowed by CORS'));
    },
    methods: ['GET', 'OPTIONS'],
  }));

  // Rate limiter
  app.use(rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
  }));

  // Serve static (preserve provided index.html)
  app.use(express.static(path.join(__dirname, 'public1'), { maxAge: '1h' }));

  // Simple in-memory cache for API responses
  const cache = new NodeCache({ stdTTL: 55, checkperiod: 60 });

  // Helper: fetch with timeout (Node 18+ has global fetch)
  async function fetchWithTimeout(url, opts = {}, timeout = 10000) {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeout);
    try {
    const res = await fetch(url, { ...opts, signal: controller.signal });
    clearTimeout(id);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
    } catch (err) {
    clearTimeout(id);
    throw err;
    }
  }

  // Primary data fetchers
  async function fetchForex() {
    // exchangerate.host - public, no key
    const symbols = ['EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF'].join(',');
    const url = `https://api.exchangerate.host/latest?base=USD&symbols=${symbols}`;
    const data = await fetchWithTimeout(url, {}, 8000);
    if (!data || !data.rates) throw new Error('Invalid forex response');
    return data.rates; // { EUR: 0.9, GBP: ... }
  }

  async function fetchGoldUSD() {
  const url = 'https://api.coingecko.com/api/v3/coins/tether-gold/market_chart?vs_currency=usd&days=2&interval=hourly';
  const cg = await fetchWithTimeout(url, {}, 10000);
  if (!cg || !Array.isArray(cg.prices) || cg.prices.length < 2) {
    throw new Error('Invalid gold market data');
  }

  const prices = cg.prices.map(([timestamp, value]) => ({ timestamp, value }));
  const latest = prices[prices.length - 1].value;
  const previous = prices.length >= 24 ? prices[prices.length - 24].value : prices[0].value;
  const change = latest - previous;
  const pct = previous === 0 ? 0 : (change / previous) * 100;

  return {
    value: Number(latest.toFixed(2)),
    change: Number(change.toFixed(2)),
    pct: Number(pct.toFixed(2)),
    previous,
  };
}

function analyzeRates(latestRates, previousRates) {
  const result = {};
  Object.keys(latestRates).forEach((symbol) => {
    const latest = latestRates[symbol];
    const prev = previousRates ? previousRates[symbol] : null;
    const change = prev ? latest - prev : 0;
    const pct = prev ? (change / prev) * 100 : 0;
    result[`USD${symbol}`] = {
      value: Number(latest.toFixed(6)),
      change: Number(change.toFixed(6)),
      pct: Number(pct.toFixed(2)),
      signal: pct > 0.5 ? 'BULLISH' : pct < -0.5 ? 'BEARISH' : 'NEUTRAL',
      recommendation: pct > 0.8 ? 'BUY' : pct < -0.8 ? 'SELL' : 'HOLD',
    };
  });
  return result;
}

function buildAnalysisSummary(forexAnalysis, goldData) {
  const positives = Object.entries(forexAnalysis).filter(([, item]) => item.pct > 0.25);
  const negatives = Object.entries(forexAnalysis).filter(([, item]) => item.pct < -0.25);

  const goldSignal = goldData.pct > 0.5 ? 'BUY' : goldData.pct < -0.5 ? 'SELL' : 'WAIT';
  const goldSignalAr = goldData.pct > 0.5 ? 'شراء' : goldData.pct < -0.5 ? 'بيع' : 'انتظار';

  const support = Number((goldData.value - Math.abs(goldData.change) * 2).toFixed(2));
  const resistance = Number((goldData.value + Math.abs(goldData.change) * 2).toFixed(2));

  const summaryEn = [];
  const summaryAr = [];

  summaryEn.push(`Gold is trading at $${goldData.value} with ${goldData.pct >= 0 ? 'positive' : 'negative'} momentum (${goldData.pct}%).`);
  summaryAr.push(`الذهب عند $${goldData.value} مع زخم ${goldData.pct >= 0 ? 'صاعد' : 'هابط'} (${goldData.pct}%).`);

  if (positives.length) {
    const pairs = positives.map(([pair]) => pair).slice(0, 2).join(', ');
    summaryEn.push(`Strong bullish momentum on ${pairs}.`);
    summaryAr.push(`زخم شرائي قوي على ${pairs}.`);
  }
  if (negatives.length) {
    const pairs = negatives.map(([pair]) => pair).slice(0, 2).join(', ');
    summaryEn.push(`Watch bearish pressure on ${pairs}.`);
    summaryAr.push(`رصد ضغط بيعي على ${pairs}.`);
  }

  summaryEn.push(`Key gold levels: support $${support}, resistance $${resistance}.`);
  summaryAr.push(`المستويات الرئيسية للذهب: دعم $${support}, مقاومة $${resistance}.`);

  summaryEn.push(`Recommended action: ${goldSignal}.`);
  summaryAr.push(`التوصية: ${goldSignalAr}.`);

  return {
    en: summaryEn.join(' '),
    ar: summaryAr.join(' '),
    goldSignal,
    goldSignalAr,
    support,
    resistance,
  };
}

async function getMarketData() {
  const cached = cache.get('market-data');
  if (cached) return cached;

    try {
    const [latestForex, yesterdayForexRaw] = await Promise.all([
      fetchForex(),
      (async () => {
      const d = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const symbols = ['EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF'].join(',');
      const url = `https://api.exchangerate.host/${d}?base=USD&symbols=${symbols}`;
      const r = await fetchWithTimeout(url, {}, 8000);
      return r.rates || null;
      })(),
    ]);

    const gold = await fetchGoldUSD().catch(() => null);
    const analysis = analyzeRates(latestForex, yesterdayForexRaw);

    const marketSummary = buildAnalysisSummary(analysis, gold || { value: 0, change: 0, pct: 0 });
    const payload = {
      timestamp: new Date().toISOString(),
      source: 'LIVE_APIS',
      forex: analysis,
      rates: analysis,
      gold: gold || { value: null, change: null, pct: null },
      goldUsd: gold || { value: null, change: null, pct: null },
      summary: marketSummary,
    };

    cache.set('market-data', payload);
    return payload;
    } catch (err) {
    // fallback: keep last cached or return a safe static snapshot
    const last = cache.get('market-data-fallback');
    if (last) return last;
    const fallback = {
      timestamp: new Date().toISOString(),
      source: 'FALLBACK',
      forex: {
        USDEUR: { value: 1.0892, change: 0.0037, pct: 0.34, signal: 'NEUTRAL', recommendation: 'HOLD' },
      },
      rates: {
        USDEUR: { value: 1.0892, change: 0.0037, pct: 0.34, signal: 'NEUTRAL', recommendation: 'HOLD' },
      },
      gold: { value: 2647.35, change: 21.65, pct: 0.82 },
      goldUsd: { value: 2647.35, change: 21.65, pct: 0.82 },
      summary: {
        ar: 'الأسواق تستخدم بيانات الوقوع الاحتياطية. الذهب يتماسك بالقرب من 2647.35$.',
        en: 'Markets use fallback data. Gold remains near 2647.35$.',
      },
    };
    cache.set('market-data-fallback', fallback, 3600);
    return fallback;
    }
  }

  // API endpoints
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() });
  });

  app.get('/api/market-data', async (req, res, next) => {
    try {
    const data = await getMarketData();
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
    } catch (err) {
    next(err);
    }
  });

  // Error handlers
  app.use((err, req, res, next) => {
    console.error(err && err.stack ? err.stack : err);
    res.status(500).json({ status: 'error', message: isProduction ? 'Internal server error' : String(err.message) });
  });

  app.use((req, res) => res.status(404).json({ status: 'not_found', path: req.path }));

  const server = app.listen(port, () => {
    console.log(`EzzTrade server started on port ${port} (env=${process.env.NODE_ENV || 'dev'})`);
    if (!isProduction) console.log(`Open http://localhost:${port}`);
  });

  process.on('SIGINT', () => {
    server.close(() => process.exit(0));
  });
