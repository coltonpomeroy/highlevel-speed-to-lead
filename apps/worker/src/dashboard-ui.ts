/**
 * The dashboard page. One self contained HTML document, no build step, no third party requests.
 * All dynamic text is written with textContent, never innerHTML, so lead data cannot inject markup.
 */
export function dashboardHtml(nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Lead response dashboard</title>
<style>
  :root { --navy:#0b2545; --ink:#1b2a41; --muted:#5c6b80; --line:#dde3ec; --bg:#f5f7fa; --good:#1a7f4b; --warn:#b26a00; --bad:#b3261e; --bar:#2f6fed; }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; color:var(--ink); background:var(--bg); }
  header { background:var(--navy); color:#fff; padding:18px 20px; }
  header h1 { margin:0 0 4px; font-size:20px; }
  header p { margin:0; color:#c8d3e6; font-size:13px; }
  .banner { background:#fff4d6; color:#5b4300; padding:8px 20px; font-size:13px; border-bottom:1px solid #ecd9a0; }
  main { max-width:1080px; margin:0 auto; padding:18px 16px 40px; }
  .controls { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin-bottom:16px; }
  select, input, button { font:inherit; padding:7px 10px; border:1px solid var(--line); border-radius:6px; background:#fff; }
  button { cursor:pointer; background:var(--navy); color:#fff; border-color:var(--navy); }
  .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; margin-bottom:18px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:8px; padding:14px; }
  .card .k { color:var(--muted); font-size:12px; text-transform:uppercase; letter-spacing:.04em; }
  .card .v { font-size:28px; font-weight:650; margin-top:2px; }
  .card .s { color:var(--muted); font-size:12px; }
  section { background:#fff; border:1px solid var(--line); border-radius:8px; padding:14px; margin-bottom:16px; overflow-x:auto; }
  h2 { margin:0 0 10px; font-size:16px; }
  table { width:100%; border-collapse:collapse; font-size:14px; }
  th, td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--line); white-space:nowrap; }
  th { color:var(--muted); font-weight:600; font-size:12px; text-transform:uppercase; letter-spacing:.04em; }
  td.num, th.num { text-align:right; }
  .bar { display:inline-block; height:8px; background:var(--bar); border-radius:4px; vertical-align:middle; }
  .good { color:var(--good); } .warn { color:var(--warn); } .bad { color:var(--bad); }
  .status { color:var(--muted); font-size:13px; }
  .error { color:var(--bad); }
  .empty { color:var(--muted); padding:8px 0; }
</style>
</head>
<body>
<header>
  <h1>Lead response dashboard</h1>
  <p>Median first response time by agent and by source. Built by Sooner Tech Solutions.</p>
</header>
<div class="banner" id="banner"></div>
<main>
  <div class="controls">
    <label>Data
      <select id="mode"><option value="sample">Sample data</option><option value="live">Live (HighLevel)</option></select>
    </label>
    <label>Window
      <select id="days"><option value="7">7 days</option><option value="14" selected>14 days</option><option value="30">30 days</option></select>
    </label>
    <span id="keywrap" hidden><input id="key" type="password" placeholder="Access key" autocomplete="off"></span>
    <button id="reload" type="button">Refresh</button>
    <span class="status" id="status"></span>
  </div>
  <div class="cards" id="cards"></div>
  <section><h2>By agent</h2><div id="agents"></div></section>
  <section><h2>By source</h2><div id="sources"></div></section>
  <section><h2>Still waiting</h2><div id="waiting"></div></section>
</main>
<script nonce="${nonce}">
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var modeEl = $("mode"), daysEl = $("days"), keyEl = $("key"), statusEl = $("status");
  var params = new URLSearchParams(location.search);
  if (params.get("mode") === "live") modeEl.value = "live";
  if (params.get("days")) daysEl.value = params.get("days");
  keyEl.value = sessionStorage.getItem("stl_key") || "";

  function el(tag, text, cls) {
    var n = document.createElement(tag);
    if (text !== undefined && text !== null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  }
  function fmt(m) { return m === null || m === undefined ? "n/a" : (m < 60 ? m + " min" : (Math.round(m / 6) / 10) + " h"); }
  function pct(p) { return p === null || p === undefined ? "n/a" : p + "%"; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }

  function card(k, v, s, cls) {
    var c = el("div", null, "card");
    c.appendChild(el("div", k, "k"));
    c.appendChild(el("div", v, "v" + (cls ? " " + cls : "")));
    c.appendChild(el("div", s, "s"));
    return c;
  }

  function table(host, rows, label, names, maxMedian, fast) {
    clear(host);
    if (!rows.length) { host.appendChild(el("div", "No data in this window.", "empty")); return; }
    var t = el("table");
    var head = el("tr");
    [[label, ""], ["Leads", "num"], ["Answered", "num"], ["Waiting", "num"], ["Median", "num"], ["", ""], ["Within target", "num"]].forEach(function (h) {
      head.appendChild(el("th", h[0], h[1]));
    });
    t.appendChild(head);
    rows.forEach(function (r) {
      var tr = el("tr");
      tr.appendChild(el("td", names ? (names[r.key] || r.key) : r.key));
      tr.appendChild(el("td", r.total, "num"));
      tr.appendChild(el("td", r.answered, "num"));
      tr.appendChild(el("td", r.waiting, "num"));
      var cls = r.medianMinutes === null ? "" : (r.medianMinutes <= fast ? "good" : (r.medianMinutes <= fast * 2 ? "warn" : "bad"));
      tr.appendChild(el("td", fmt(r.medianMinutes), "num " + cls));
      var barCell = el("td");
      var bar = el("span", null, "bar");
      bar.style.width = (maxMedian > 0 && r.medianMinutes !== null ? Math.max(4, Math.round(r.medianMinutes / maxMedian * 120)) : 0) + "px";
      barCell.appendChild(bar);
      tr.appendChild(barCell);
      tr.appendChild(el("td", pct(r.percentFast), "num"));
      t.appendChild(tr);
    });
    host.appendChild(t);
  }

  function render(d) {
    var m = d.metrics, fast = d.fastResponseMinutes;
    $("banner").textContent = d.source === "sample"
      ? "Sample data. Every lead, agent and number on this page is fictional (Red River Sample Realty). Nothing here is client data."
      : "Live data from the connected HighLevel demo sub-account. Intended for fictional sample data only.";
    var cards = $("cards"); clear(cards);
    cards.appendChild(card("Median first response", fmt(m.medianMinutes), "Target " + fast + " min", m.medianMinutes === null ? "" : (m.medianMinutes <= fast ? "good" : "warn")));
    cards.appendChild(card("Answered within target", pct(m.percentFast), "Share of answered leads", ""));
    cards.appendChild(card("Leads", m.total, m.answered + " answered, " + m.waiting + " waiting", ""));
    cards.appendChild(card("Waiting past " + d.escalationMinutes + " min", d.overdue, "Past the escalation threshold", d.overdue ? "bad" : "good"));
    var maxA = Math.max.apply(null, m.byAgent.map(function (r) { return r.medianMinutes || 0; }).concat([0]));
    var maxS = Math.max.apply(null, m.bySource.map(function (r) { return r.medianMinutes || 0; }).concat([0]));
    table($("agents"), m.byAgent, "Agent", d.agentNames, maxA, fast);
    table($("sources"), m.bySource, "Source", null, maxS, fast);
    var w = $("waiting"); clear(w);
    if (!m.waitingNow.length) { w.appendChild(el("div", "Nobody is waiting.", "empty")); }
    else {
      var t = el("table"), h = el("tr");
      ["Lead", "Agent", "Source", "Waiting"].forEach(function (x, i) { h.appendChild(el("th", x, i === 3 ? "num" : "")); });
      t.appendChild(h);
      m.waitingNow.slice(0, 25).forEach(function (r) {
        var tr = el("tr");
        tr.appendChild(el("td", r.name || r.contactId));
        tr.appendChild(el("td", d.agentNames[r.agentId] || r.agentId));
        tr.appendChild(el("td", r.source));
        tr.appendChild(el("td", fmt(r.minutesWaiting), "num " + (r.minutesWaiting >= d.escalationMinutes ? "bad" : "warn")));
        t.appendChild(tr);
      });
      w.appendChild(t);
    }
    statusEl.className = "status";
    statusEl.textContent = "Updated " + new Date(d.generatedAt).toLocaleTimeString() + (d.truncated ? ". Showing the first pages only." : "");
  }

  function load() {
    var live = modeEl.value === "live";
    $("keywrap").hidden = !live;
    var headers = {};
    if (live && keyEl.value) { headers.authorization = "Bearer " + keyEl.value; sessionStorage.setItem("stl_key", keyEl.value); }
    statusEl.className = "status"; statusEl.textContent = "Loading";
    fetch((live ? "/api/metrics" : "/api/metrics/sample") + "?days=" + encodeURIComponent(daysEl.value), { headers: headers })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); })
      .then(function (res) {
        if (!res.ok) { statusEl.className = "status error"; statusEl.textContent = res.status === 401 ? "Enter the access key." : (res.body && res.body.error) || "Could not load data."; return; }
        render(res.body);
      })
      .catch(function () { statusEl.className = "status error"; statusEl.textContent = "Could not load data."; });
  }

  modeEl.addEventListener("change", load);
  daysEl.addEventListener("change", load);
  $("reload").addEventListener("click", load);
  keyEl.addEventListener("keydown", function (e) { if (e.key === "Enter") load(); });
  load();
})();
</script>
</body>
</html>`;
}
