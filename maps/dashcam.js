/* Raasta dashcam and horn listener. Everything runs on the phone: no video or sound leaves it.
   The camera sees only what is in front of it, and the microphone only hears; neither can say the road is clear. */
'use strict';
(function () {
  const $ = s => document.querySelector(s);
  const VEH = { car: 'car', truck: 'truck', bus: 'bus', motorcycle: 'bike', bicycle: 'cycle', person: 'person' };
  const WIDTH_M = { car: 1.8, truck: 2.5, bus: 2.6, bike: 0.8, cycle: 0.6, person: 0.5 };
  const HFOV = 66 * Math.PI / 180; // typical phone main camera, landscape-ish; distances are estimates
  const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
  const dc = { role: 'front', pair: null, rear: [], rearAt: 0, view: localStorage.getItem('raasta.dcView') || 'road', on: false, model: null, stream: null, tracks: [], lastSay: 0, night: false, lightBase: null, horn: null };

  function speak(t, gap = 4000) {
    if (Date.now() - dc.lastSay < gap) return;
    dc.lastSay = Date.now(); window.say?.(t); navigator.vibrate?.([250, 80, 250]);
  }
  function banner(html, alert) { const b = $('#dcAlert'); b.innerHTML = html; b.classList.toggle('alert', !!alert); }

  async function start() {
    if (dc.on) return; dc.on = true;
    $('#dashcam').hidden = false; document.body.classList.add('dashcam');
    banner('<span class="spin"></span>Starting camera…');
    try {
      dc.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch (e) { banner('Camera not allowed. Allow camera for this site in Chrome settings.', true); return; }
    const v = $('#dcVideo'); v.srcObject = dc.stream; await v.play().catch(() => {});
    banner('<span class="spin"></span>Loading vehicle spotter (first time about 18 MB)…');
    try {
      if (!window.tf) await load('vendor/tf.min.js');
      if (!window.cocoSsd) await load('vendor/coco-ssd.min.js');
      dc.model = dc.model || await cocoSsd.load({ base: 'lite_mobilenet_v2', modelUrl: new URL('vendor/ssd/model.json', location.href).href });
    } catch (e) { banner('Could not load the vehicle spotter. Check your internet and try again.', true); return; }
    banner('Watching the road. Point the camera straight ahead.');
    loop();
  }
  function stop() {
    dc.on = false; dc.pair?.clients?.forEach(c => c.end(true)); dc.pair = null; dc.role = 'front'; dc.rear = []; clearInterval(dc.pairTimer); $('#dcPair').hidden = true; dc.stream?.getTracks().forEach(t => t.stop()); dc.stream = null; dc.tracks = []; dc.lightBase = null;
    $('#dashcam').hidden = true; document.body.classList.remove('dashcam');
    const c = $('#dcCanvas'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function load(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); }); }

  const iou = (a, b) => {
    const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
    const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1); return i / (a[2] * a[3] + b[2] * b[3] - i || 1);
  };
  const lum = document.createElement('canvas'); lum.width = 96; lum.height = 54;

  async function loop() {
    const v = $('#dcVideo'), c = $('#dcCanvas');
    while (dc.on) {
      const t0 = performance.now();
      if (v.readyState >= 2 && v.videoWidth) {
        const W = v.videoWidth, H = v.videoHeight;
        let preds = [];
        try { preds = await dc.model.detect(v, 12, 0.45); } catch { /* skip frame */ }
        const now = Date.now();
        // Track each vehicle across frames by overlap, keeping its size history.
        const dets = preds.filter(p => VEH[p.class]);
        const next = [];
        dets.forEach(p => {
          const prev = dc.tracks.find(t => !t.used && iou(t.box, p.bbox) > 0.25);
          const area = p.bbox[2] * p.bbox[3] / (W * H);
          const hist = prev ? [...prev.hist.filter(h => now - h.t < 1500), { t: now, a: area }] : [{ t: now, a: area }];
          if (prev) prev.used = true;
          next.push({ box: p.bbox, cls: VEH[p.class], hist, warned: prev?.warned, sd: prev?.d, sl: prev?.lat });
        });
        dc.tracks = next;
        // Draw
        c.width = c.clientWidth * devicePixelRatio; c.height = c.clientHeight * devicePixelRatio;
        const g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height);
        const s = Math.max(c.width / W, c.height / H), ox = (c.width - W * s) / 2, oy = (c.height - H * s) / 2; // object-fit: cover
        let worst = null;
        dc.tracks.forEach(t => {
          const h = t.hist, grow = h.length > 2 ? h[h.length - 1].a / h[0].a : 1;
          const cx = (t.box[0] + t.box[2] / 2) / W, area = h[h.length - 1].a;
          const closing = t.cls !== 'person' && grow > 1.3 && area > 0.012;
          const oncoming = closing && cx > 0.45; // India drives on the left: oncoming traffic is on the right
          t.state = oncoming ? 'oncoming' : closing ? 'closer' : area > 0.18 ? 'near' : 'seen';
          if (t.cls === 'person') t.state = area > 0.03 ? 'near' : 'seen';
          // Rough distance from the box width and the vehicle's usual width; side offset from its centre.
          const frac = Math.max(0.01, t.box[2] / W);
          const d = WIDTH_M[t.cls] / (2 * Math.tan(HFOV / 2) * frac);
          const lat = (cx - 0.5) * 2 * d * Math.tan(HFOV / 2);
          const prev = dc.prevPos?.get(t.box) || null;
          t.d = t.sd != null ? t.sd * 0.6 + d * 0.4 : d; t.lat = t.sl != null ? t.sl * 0.6 + lat * 0.4 : lat; t.sd = t.d; t.sl = t.lat;
          const rank = { oncoming: 3, closer: 2, near: 1, seen: 0 }[t.state];
          if (!worst || rank > worst.rank) worst = { ...t, rank };
          const col = { oncoming: '#ef4444', closer: '#f97316', near: '#facc15', seen: '#22c55e' }[t.state];
          if (dc.view !== 'camera') return;
          g.lineWidth = 3 * devicePixelRatio; g.strokeStyle = col; g.fillStyle = col;
          g.strokeRect(ox + t.box[0] * s, oy + t.box[1] * s, t.box[2] * s, t.box[3] * s);
          g.font = `${13 * devicePixelRatio}px system-ui`; g.fillText(t.cls + (t.state !== 'seen' ? ' · ' + t.state : ''), ox + t.box[0] * s + 4, oy + t.box[1] * s - 6);
        });
        if (dc.role === 'rear') { pairSend(); banner(`📷 Rear camera for code <b>${dc.pair?.code}</b>${dc.pair?.ok ? ' · linked' : ' · connecting…'}<small>Point this phone out of the back window. ${dc.tracks.length} on camera.</small>`); await sleep(Math.max(30, 220 - (performance.now() - t0))); continue; }
        drawRoad();
        const behind = rearLive() && dc.rear.filter(r => r.c !== 'person' && (r.s === 'closer' || r.s === 'oncoming') && r.d < 30).sort((a, b) => a.d - b.d)[0];
        // Night: headlights show up as bright spots before the vehicle does.
        const lg = lum.getContext('2d', { willReadFrequently: true }); lg.drawImage(v, 0, 0, 96, 54);
        const px = lg.getImageData(0, 0, 96, 36).data; let sum = 0, bright = 0;
        for (let i = 0; i < px.length; i += 4) { const y = 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]; sum += y; if (y > 235) bright++; }
        const mean = sum / (px.length / 4); dc.night = mean < 55;
        let lights = false;
        if (dc.night) {
          dc.lightBase = dc.lightBase == null ? bright : dc.lightBase * 0.97 + bright * 0.03;
          lights = bright > Math.max(6, dc.lightBase * 2.5);
        }
        // Speak and show the most urgent thing.
        if (behind && !(worst?.state === 'oncoming')) { const side = behind.l > 1 ? 'on your right' : behind.l < -1 ? 'on your left' : 'right behind you'; banner(`<b>⚠️ ${behind.c[0].toUpperCase() + behind.c.slice(1)} coming up ${side}</b><small>~${Math.round(behind.d / 5) * 5} m behind · rear phone</small>`, true); speak(`${behind.c} coming up ${side}.`, 5000); }
        else if (worst?.state === 'oncoming') { banner(`<b>⚠️ Oncoming ${worst.cls}</b><small>Keep left and slow down</small>`, true); if (!worst.warned) speak(`Oncoming ${worst.cls}. Keep left.`); dc.tracks.forEach(t => { if (t.box === worst.box) t.warned = true; }); }
        else if (worst?.state === 'closer') { banner(`<b>⚠️ ${worst.cls[0].toUpperCase() + worst.cls.slice(1)} ahead, getting closer</b><small>Slow down</small>`, true); if (!worst.warned) speak(`${worst.cls} ahead, getting closer.`); dc.tracks.forEach(t => { if (t.box === worst.box) t.warned = true; }); }
        else if (worst?.state === 'near' && worst.cls === 'person') { banner('<b>🚶 Person on the road ahead</b><small>Slow down</small>', true); speak('Person ahead.', 6000); }
        else if (lights) { banner('<b>💡 Headlights ahead</b><small>A vehicle may be coming around the bend</small>', true); speak('Headlights ahead. A vehicle may be coming.', 6000); }
        else banner(`${dc.tracks.length ? `👀 ${dc.tracks.length} on camera` : '👀 Watching the road'}${dc.night ? ' · night mode' : ''}<small>The camera can't see round a bend. Always expect oncoming traffic.</small>`);
      }
      await sleep(Math.max(30, 160 - (performance.now() - t0)));
    }
  }

  // Tesla-style road picture: your car at the bottom, the vehicles the camera found placed by lane and distance.
  function drawRoad() {
    const c = $('#dcRoad'); if (dc.view !== 'road') { c.hidden = true; return; } c.hidden = false;
    const dpr = devicePixelRatio, Wc = c.width = c.clientWidth * dpr, Hc = c.height = c.clientHeight * dpr;
    const g = c.getContext('2d');
    const linked = dc.pair && dc.role === 'front';
    const top = Hc * 0.30, bot = linked ? Hc * 0.58 : Hc - 190 * devicePixelRatio, cxs = Wc / 2, K = 9, MAXD = 70;
    const yAt = d => top + (bot - top) * (K / (d + K));            // perspective: far = high up
    const half = y => (Wc * 0.42) * ((y - top) / (bot - top)) + Wc * 0.02; // road half-width on screen
    const xAt = (lat, y) => cxs + lat / 5 * half(y);                // road is ~10 m wide, ±5 m
    const sky = g.createLinearGradient(0, 0, 0, Hc); sky.addColorStop(0, '#0b1220'); sky.addColorStop(1, '#1e293b');
    g.fillStyle = sky; g.fillRect(0, 0, Wc, Hc);
    // road surface
    const yTop = yAt(MAXD);
    g.fillStyle = '#273449'; g.beginPath(); g.moveTo(cxs - half(yTop), yTop); g.lineTo(cxs + half(yTop), yTop); g.lineTo(cxs + half(Hc), Hc); g.lineTo(cxs - half(Hc), Hc); g.fill();
    // edges and dashed centre line (left-hand traffic: you drive left of it)
    g.strokeStyle = '#94a3b8'; g.lineWidth = 3 * dpr;
    [-1, 1].forEach(sd => { g.beginPath(); g.moveTo(cxs + sd * half(yTop), yTop); g.lineTo(cxs + sd * half(Hc), Hc); g.stroke(); });
    g.strokeStyle = '#facc15';
    for (let d = 2; d < MAXD; d += 6) { const y1 = yAt(d + 3), y2 = yAt(d); g.lineWidth = Math.max(1.5, 4 * dpr * (y2 - top) / (bot - top)); g.beginPath(); g.moveTo(xAt(0, y1), y1); g.lineTo(xAt(0, y2), y2); g.stroke(); }
    // distance marks
    g.fillStyle = '#64748b'; g.font = `${11 * dpr}px system-ui`; g.textAlign = 'right';
    [10, 25, 50].forEach(d => { const y = yAt(d); g.fillText(`~${d} m`, cxs - half(y) - 8 * dpr, y + 4 * dpr); });
    // vehicles, far first
    const VCOL = { oncoming: '#ef4444', closer: '#f97316', near: '#facc15', seen: '#e2e8f0' };
    [...dc.tracks].filter(t => t.d != null && t.d < MAXD + 20).sort((a, b) => b.d - a.d).forEach(t => {
      const d = Math.min(t.d, MAXD), y = yAt(d), sc = half(y) / 5; // px per metre at that distance
      const w = Math.max(10 * dpr, WIDTH_M[t.cls] * sc), h = Math.max(14 * dpr, w * (t.cls === 'truck' || t.cls === 'bus' ? 1.6 : t.cls === 'bike' || t.cls === 'cycle' ? 1.7 : 1.25));
      const x = Math.min(Wc - w, Math.max(0, xAt(t.lat, y) - w / 2));
      g.fillStyle = VCOL[t.state]; g.shadowColor = t.state === 'oncoming' ? '#ef4444' : 'transparent'; g.shadowBlur = 18 * dpr;
      g.beginPath(); g.roundRect(x, y - h, w, h, Math.min(8 * dpr, w / 4)); g.fill(); g.shadowBlur = 0;
      g.fillStyle = '#0f172a'; g.fillRect(x + w * 0.15, y - h * 0.82, w * 0.7, h * 0.22); // windscreen
      g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `600 ${12 * dpr}px system-ui`;
      g.fillText(`${t.cls} ~${Math.round(t.d / 5) * 5} m`, x + w / 2, y - h - 6 * dpr);
    });
    // your car
    const yw = linked ? bot + 70 * dpr : Hc - 96 * dpr, w = 52 * dpr, h = 80 * dpr, x = (linked ? xAt(-2, bot) : xAt(-2, Hc)) - w / 2;
    if (linked) { // road behind you, seen by the rear phone (its left and right are swapped)
      const z0 = yw + 6 * dpr, z1 = Hc - 100 * dpr, hw = half(bot);
      g.fillStyle = '#1f2a3d'; g.fillRect(cxs - hw, z0, hw * 2, z1 - z0);
      g.fillStyle = '#94a3b8'; g.textAlign = 'left'; g.font = `${12 * dpr}px system-ui`;
      g.fillText(rearLive() ? '⬇ Behind you (rear phone)' : '⬇ Rear phone not sending', cxs - hw + 8 * dpr, z0 + 16 * dpr);
      if (rearLive()) dc.rear.filter(r => r.d < 45).forEach(r => {
        const yy = z0 + (z1 - z0) * Math.min(1, r.d / 45), sc = hw / 5, ww = Math.max(10 * dpr, WIDTH_M[r.c] * sc * 0.8), hh = ww * 1.3;
        const xx = Math.min(Wc - ww, Math.max(0, cxs - r.l / 5 * hw - ww / 2));
        g.fillStyle = VCOL[r.s] || VCOL.seen; g.beginPath(); g.roundRect(xx, yy, ww, hh, 6 * dpr); g.fill();
        g.fillStyle = '#fff'; g.textAlign = 'center'; g.font = `600 ${11 * dpr}px system-ui`; g.fillText(`${r.c} ~${Math.round(r.d / 5) * 5} m`, xx + ww / 2, yy + hh + 13 * dpr);
      });
    }
    g.fillStyle = '#14b8a6'; g.beginPath(); g.roundRect(x, yw - h, w, h, 14 * dpr); g.fill();
    g.fillStyle = '#0f172a'; g.fillRect(x + w * 0.14, yw - h * 0.8, w * 0.72, h * 0.22);
    g.fillStyle = '#e2e8f0'; g.textAlign = 'center'; g.font = `600 ${12 * dpr}px system-ui`; g.fillText('You', x + w / 2, yw - h * 0.35);
  }

  /* Horn listener (experiment): a horn is loud, steady and tonal, between about 300 and 3500 Hz. */
  async function hornStart() {
    if (dc.horn) return;
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch { window.toast?.('Microphone not allowed. Allow it for this site in Chrome settings.', 4000, true); return; }
    const ctx = new AudioContext(), src = ctx.createMediaStreamSource(stream), an = ctx.createAnalyser();
    an.fftSize = 2048; an.smoothingTimeConstant = 0.2; src.connect(an);
    const bins = new Float32Array(an.frequencyBinCount), hz = ctx.sampleRate / an.fftSize;
    const lo = Math.round(300 / hz), hi = Math.round(3500 / hz);
    let base = null, run = 0, last = 0;
    dc.horn = { stream, ctx, timer: setInterval(() => {
      an.getFloatFrequencyData(bins);
      let peak = -Infinity, mean = 0;
      for (let i = lo; i < hi; i++) { mean += bins[i]; if (bins[i] > peak) peak = bins[i]; }
      mean /= (hi - lo);
      // Compare the loudest tone with its usual level: a horn jumps well above the road and engine noise.
      if (run === 0) base = base == null ? peak : base * 0.97 + peak * 0.03;
      const loud = peak - base > 15 && peak > -60, tonal = peak - mean > 25;
      run = loud && tonal ? run + 1 : 0;
      $('#hornBtn')?.classList.toggle('hear', run > 0);
      if (run >= 5 && Date.now() - last > 5000) { // ~250 ms of horn
        last = Date.now(); window.toast?.('📯 Horn nearby. A vehicle may be coming.', 3500);
        speak('Horn nearby.', 3000);
      }
    }, 50) };
    $('#hornBtn')?.classList.add('on');
    window.toast?.('Listening for horns. Works best with windows down and music low.', 4000);
  }
  function hornStop() {
    if (!dc.horn) return; clearInterval(dc.horn.timer); dc.horn.stream.getTracks().forEach(t => t.stop()); dc.horn.ctx.close(); dc.horn = null;
    $('#hornBtn')?.classList.remove('on', 'hear');
  }
  /* Rear phone link: your second phone at the back window sends what it sees (only object type, rough
     distance and side, no video, no location) to this phone through a public relay, under a random code. */
  const rearLive = () => Date.now() - dc.rearAt < 2500;
  async function pairConnect(code) {
    if (!window.mqtt) await load('vendor/mqtt.min.js');
    dc.pair?.clients?.forEach(c => c.end(true));
    const topic = 'raasta/pair/v1/' + code;
    dc.pair = { code, topic, ok: false, clients: BROKERS.map(url => {
      const c = mqtt.connect(url, { clientId: 'rp_' + Math.random().toString(36).slice(2, 12), clean: true, reconnectPeriod: 3000, connectTimeout: 8000 });
      c.on('connect', () => { dc.pair.ok = true; if (dc.role === 'front') c.subscribe(topic, { qos: 0 }); paintPair(); });
      c.on('message', (t, buf) => { try { const m = JSON.parse(buf.toString()); if (Array.isArray(m.v)) { dc.rear = m.v; dc.rearAt = Date.now(); } } catch { /* ignore */ } });
      return c;
    }) };
  }
  let lastSend = 0;
  function pairSend() {
    if (!dc.pair || Date.now() - lastSend < 200) return; lastSend = Date.now();
    const v = dc.tracks.filter(t => t.d != null).map(t => ({ c: t.cls, d: Math.round(t.d), l: +t.lat.toFixed(1), s: t.state }));
    const msg = JSON.stringify({ v });
    dc.pair.clients.forEach(c => c.connected && c.publish(dc.pair.topic, msg, { qos: 0, retain: false }));
  }
  function paintPair() {
    const st = $('#pairStatus'); if (!st || $('#dcPair').hidden) return;
    st.textContent = dc.role === 'rear' ? '' : dc.pair ? (rearLive() ? '✅ rear phone linked' : 'waiting for the rear phone…') : '';
  }
  function buildPair(code) {
    const el = $('#dcPair');
    el.innerHTML = `<h3>🔗 Rear phone</h3>
      <p>Use a second phone of yours at the back window to see vehicles coming up behind you.</p>
      <p><b>This phone is in front.</b> Its code: <span class="code">${code}</span> <span id="pairStatus"></span></p>
      <p>On the second phone open Raasta, tap 🚗 Drive mode, then 📷, then 🔗, and type this code under "Be the rear camera".</p>
      <hr><p><b>Be the rear camera</b> (on the second phone):</p>
      <input id="rearCode" class="field" placeholder="Code from the front phone" autocapitalize="characters" autocomplete="off">
      <div class="row"><button class="primary" id="rearGo">Start as rear camera</button><button id="pairClose">Close</button></div>
      <p class="small">Both phones need mobile data. Only the type of vehicle, rough distance and side are sent, with a delay of about half a second.</p>`;
    $('#rearGo').onclick = async () => { const c = $('#rearCode').value.trim().toUpperCase(); if (c.length < 6) return window.toast?.('Type the code from the front phone', 3000, true); dc.role = 'rear'; await pairConnect(c); el.hidden = true; if (!dc.on) start(); };
    $('#pairClose').onclick = () => { el.hidden = true; };
  }
  async function pairOpen() {
    let code = localStorage.getItem('raasta.pairCode');
    if (!code) { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; code = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => A[b % A.length]).join(''); localStorage.setItem('raasta.pairCode', code); }
    buildPair(code); $('#dcPair').hidden = false; paintPair();
    if (dc.role === 'front' && !dc.pair) await pairConnect(code).catch(() => window.toast?.('Could not start the link', 3000, true));
    clearInterval(dc.pairTimer); dc.pairTimer = setInterval(paintPair, 1500);
  }
  function setView(v) { dc.view = v; localStorage.setItem('raasta.dcView', v); $('#dashcam').classList.toggle('roadview', v === 'road'); $('#dcView').textContent = v === 'road' ? '📹 Camera view' : '🛣️ Road view'; }
  document.addEventListener('DOMContentLoaded', () => {});
  setTimeout(() => { const pb = $('#dcPairBtn'); if (pb) pb.onclick = pairOpen; const b = $('#dcView'); if (b) { b.onclick = () => setView(dc.view === 'road' ? 'camera' : 'road'); setView(dc.view); } }, 0);
  window.dashcam = { start, stop, toggle: () => (dc.on ? stop() : start()), horn: () => (dc.horn ? hornStop() : hornStart()), get on() { return dc.on; } };
})();
