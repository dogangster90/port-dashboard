// 주기 수집기: PortWatch(지수·30일 추이) + AISStream(정박 선박) → public/data.json
// 실행: AISSTREAM_API_KEY=... [SLACK_WEBHOOK_URL=...] node scripts/collect.js
const fs = require("fs"), path = require("path"), WebSocket = require("ws");
const DIR = path.join(__dirname, "..", "public");
const PORTS = JSON.parse(fs.readFileSync(path.join(DIR, "ports.json"), "utf8"));
const OUT = path.join(DIR, "data.json");
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { ports: {} };
const D = 0.6, WINDOW_MS = 60000, ALERT_IDX = 115;
const PW = "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Trade_Data/FeatureServer/0/query";
const avg = a => a.reduce((s, v) => s + v, 0) / (a.length || 1);

async function portwatch(p) {
  try {
    const since = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
    const qs = new URLSearchParams({
      where: `portname LIKE '${p.q}%' AND date >= timestamp '${since}'`,
      outFields: "date,portid,portcalls", orderByFields: "date ASC",
      resultRecordCount: "1000", f: "json"
    });
    const j = await (await fetch(PW + "?" + qs)).json();
    const by = {};
    (j.features || []).forEach(f => (by[f.attributes.portid] = by[f.attributes.portid] || []).push(f.attributes.portcalls || 0));
    // 이름이 겹치면 입출항이 가장 많은 포트ID 사용
    const s = Object.values(by).sort((a, b) => avg(b) * b.length - avg(a) * a.length)[0];
    if (!s || s.length < 30) return null;
    const ma7 = s.map((_, i) => avg(s.slice(Math.max(0, i - 6), i + 1)));
    const idx = Math.round(avg(s.slice(-7)) / (avg(s.slice(-60)) || 1) * 100);
    return { idx, series: ma7.slice(-30).map(v => +v.toFixed(1)) };
  } catch (e) { return null; }
}

function ais() {
  const key = process.env.AISSTREAM_API_KEY, seen = {};
  PORTS.forEach(p => seen[p.q] = {});
  if (!key) return Promise.resolve(seen);
  return new Promise(resolve => {
    const ws = new WebSocket("wss://stream.aisstream.io/v0/stream");
    const done = () => { try { ws.close(); } catch (e) {} resolve(seen); };
    setTimeout(done, WINDOW_MS);
    ws.on("open", () => ws.send(JSON.stringify({
      APIKey: key, FilterMessageTypes: ["PositionReport"],
      BoundingBoxes: PORTS.map(p => [[p.lat - D, p.lon - D], [p.lat + D, p.lon + D]])
    })));
    ws.on("message", buf => {
      try {
        const r = JSON.parse(buf).Message.PositionReport;
        const idle = r.NavigationalStatus === 1 || r.NavigationalStatus === 5 || r.Sog < 0.5;
        PORTS.forEach(p => {
          if (Math.abs(r.Latitude - p.lat) <= D && Math.abs(r.Longitude - p.lon) <= D) seen[p.q][r.UserID] = idle;
        });
      } catch (e) {}
    });
    ws.on("error", done); ws.on("close", () => resolve(seen));
  });
}

(async () => {
  const [pw, seen] = await Promise.all([Promise.all(PORTS.map(portwatch)), ais()]);
  const today = new Date().toISOString().slice(0, 10), ports = {}, alerts = [], fresh = [];
  PORTS.forEach((p, i) => {
    const old = (prev.ports && prev.ports[p.q]) || {};
    const v = Object.values(seen[p.q]), anchored = v.filter(Boolean).length;
    const daily = Object.assign({}, old.aisDaily);
    if (process.env.AISSTREAM_API_KEY) daily[today] = Math.max(daily[today] || 0, anchored);
    const keep = Object.keys(daily).sort().slice(-30), aisDaily = {};
    keep.forEach(k => aisDaily[k] = daily[k]);
    const idx = pw[i] ? pw[i].idx : (old.idx ?? null);
    ports[p.q] = {
      idx, series: pw[i] ? pw[i].series : (old.series || []),
      anchored: process.env.AISSTREAM_API_KEY ? anchored : null,
      total: process.env.AISSTREAM_API_KEY ? v.length : null, aisDaily
    };
    if (idx >= ALERT_IDX) {
      alerts.push({ q: p.q, n: p.n, idx });
      if (!(old.idx >= ALERT_IDX)) fresh.push(`${p.n}(${idx})`);   // 새로 혼잡 진입
    }
  });
  fs.writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), alerts, ports }));
  if (fresh.length && process.env.SLACK_WEBHOOK_URL) {
    await fetch(process.env.SLACK_WEBHOOK_URL, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `🚨 항만 혼잡 진입: ${fresh.join(", ")} (지수 ${ALERT_IDX} 이상)` })
    });
  }
  console.log("done", alerts.length, "alerts");
})();
