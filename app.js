/**
 * FuzzTomato Frontend Application Controller
 * Handles live webcam/image inspection, temporal smoothing, 8-stage visual debugger,
 * interactive Mamdani FIS charts, and real-time config tuning.
 */
(function (global) {
  const STAGE_META = {
    "1_raw": { title: "1. Input Frame", note: "Downscaled source frame" },
    "2_blurred": { title: "2. Gaussian Blur", note: "Noise-suppressed RGB image" },
    "3_foreground_mask": { title: "3. HSV Foreground", note: "Background & shadow mask + hole fill" },
    "4_split_labels": { title: "4. Watershed Split", note: "Distance-transform component labels" },
    "5_ripe_mask": { title: "5. Ripe Hue Mask", note: "Red/orange surface regions" },
    "6_unripe_mask": { title: "6. Unripe Hue Mask", note: "Green/yellow-green regions" },
    "7_glare_excluded": { title: "7. Glare Excluded", note: "Specular highlights removed from ratios" },
    "8_annotated": { title: "8. Annotated Output", note: "Bounding boxes & fuzzy scores" },
  };

  const LABEL_COLORS = {
    Ripe: "#c84331",
    Unripe: "#357038",
    Uncertain: "#c47614",
  };

  const state = {
    activeTab: "live",
    config: global.FuzzConfig.cloneDefault(),
    preset: "default",
    liveMode: "idle", // 'idle' | 'camera' | 'image'
    frozen: false,
    smoothing: true,
    stream: null,
    tracks: [],
    lastResult: null,
    fpsHistory: [],
    inspSourceCanvas: document.createElement("canvas"),
    inspResult: null,
    liveImageCanvas: document.createElement("canvas"),
  };

  const $ = (id) => document.getElementById(id);

  function setStatus(text, mode = "idle") {
    $("global-status-text").textContent = text;
    const dot = $("global-status-dot");
    dot.className = "status-dot" + (mode === "paused" ? " paused" : mode === "idle" ? " idle" : "");
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll(".nav-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tab);
    });
    document.querySelectorAll(".view-panel").forEach((p) => {
      p.classList.toggle("hidden", p.id !== `view-${tab}`);
    });
    if (window.location.hash !== `#${tab}`) {
      history.replaceState(null, "", `#${tab}`);
    }
  }

  function applySmoothing(list) {
    if (!state.smoothing) {
      list.forEach((d) => { d.shown = d.label; });
      return;
    }
    const nt = [];
    for (const d of list) {
      const cx = d.box[0] + d.box[2] / 2;
      const cy = d.box[1] + d.box[3] / 2;
      let best = null;
      let bd = 1e9;
      for (const k of state.tracks) {
        const dd = Math.hypot(k.cx - cx, k.cy - cy);
        if (dd < bd && dd < 60) {
          bd = dd;
          best = k;
        }
      }
      const hist = (best ? best.hist : []).concat(d.label).slice(-5);
      const cnt = {};
      hist.forEach((l) => { cnt[l] = (cnt[l] || 0) + 1; });
      d.shown = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0];
      nt.push({ cx, cy, hist });
    }
    state.tracks = nt;
  }

  function drawOverlay(res) {
    const overlay = $("live-overlay");
    const box = $("live-stage-box");
    const rect = box.getBoundingClientRect();
    const cw = Math.max(1, Math.round(rect.width));
    const ch = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    overlay.width = cw * dpr;
    overlay.height = ch * dpr;
    const g = overlay.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);

    if (!res || !res.size || !res.size[0]) return;

    const [imgW, imgH] = res.size;
    const scale = Math.min(cw / imgW, ch / imgH);
    const ox = (cw - imgW * scale) / 2;
    const oy = (ch - imgH * scale) / 2;

    g.font = "600 12px system-ui, -apple-system, sans-serif";
    for (const d of res.tomatoes) {
      const label = d.shown || d.label;
      if (!state.config.show_uncertain && label === "Uncertain") continue;
      const col = LABEL_COLORS[label];
      const [bx, by, bw, bh] = d.box;
      const x = ox + bx * scale;
      const y = oy + by * scale;
      const w = bw * scale;
      const h = bh * scale;

      g.fillStyle = label === "Ripe" ? "rgba(239,68,68,0.08)" : label === "Unripe" ? "rgba(34,197,94,0.08)" : "rgba(245,158,11,0.08)";
      g.fillRect(x, y, w, h);
      g.strokeStyle = col;
      g.lineWidth = 2;
      g.strokeRect(x, y, w, h);

      const tick = Math.min(12, w * 0.25, h * 0.25);
      g.lineWidth = 3.2;
      g.beginPath();
      g.moveTo(x, y + tick); g.lineTo(x, y); g.lineTo(x + tick, y);
      g.moveTo(x + w - tick, y); g.lineTo(x + w, y); g.lineTo(x + w, y + tick);
      g.moveTo(x, y + h - tick); g.lineTo(x, y + h); g.lineTo(x + tick, y + h);
      g.moveTo(x + w - tick, y + h); g.lineTo(x + w, y + h); g.lineTo(x + w, y + h - tick);
      g.stroke();

      const text = `#${d.id} ${label} · ${Math.round(d.score)}`;
      const tw = g.measureText(text).width;
      const px = Math.max(4, Math.min(x, cw - tw - 14));
      const py = Math.max(4, y - 22);
      g.fillStyle = "rgba(10, 13, 17, 0.88)";
      g.beginPath();
      g.roundRect(px, py, tw + 12, 19, 5);
      g.fill();
      g.strokeStyle = col;
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = "#f8fafc";
      g.fillText(text, px + 6, py + 13.5);
    }
  }

  function renderLiveTelemetry(res) {
    const list = res.tomatoes || [];
    let ripeN = 0, unripeN = 0;
    for (const d of list) {
      const lbl = d.shown || d.label;
      if (lbl === "Ripe") ripeN++;
      else if (lbl === "Unripe") unripeN++;
    }

    $("kpi-total").textContent = list.length;
    $("kpi-ripe").textContent = ripeN;
    $("kpi-unripe").textContent = unripeN;
    $("kpi-latency").textContent = `${res.latency_ms.toFixed(1)} ms`;

    const now = performance.now();
    state.fpsHistory.push(now);
    while (state.fpsHistory.length > 20 || (state.fpsHistory.length && now - state.fpsHistory[0] > 2000)) {
      state.fpsHistory.shift();
    }
    const fps = state.liveMode === "camera" && !state.frozen && state.fpsHistory.length > 1
      ? ((state.fpsHistory.length - 1) * 1000) / Math.max(1, now - state.fpsHistory[0])
      : 1000 / Math.max(1, res.latency_ms);
    $("hud-fps").textContent = state.liveMode === "camera" ? `${fps.toFixed(1)} FPS` : `~${Math.round(1000 / Math.max(1, res.latency_ms))} max FPS`;
    $("hud-lat").textContent = `${res.latency_ms.toFixed(1)} ms`;
    $("hud-res").textContent = `${res.size[0]}×${res.size[1]}`;

    const tbody = $("live-table-body");
    if (list.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" style="color:var(--text-dim);text-align:center;padding:1.25rem;">No tomatoes matched current thresholds.</td></tr>`;
      return;
    }

    tbody.innerHTML = list.map((d) => {
      const lbl = d.shown || d.label;
      const col = LABEL_COLORS[lbl];
      return `<tr>
        <td class="mono">#${d.id}</td>
        <td><span class="badge badge-${lbl}">${lbl}</span></td>
        <td>
          <div class="score-cell">
            <span class="score-tag" style="background:${col}">${d.score.toFixed(1)}</span>
            <span class="score-bar-track"><span class="score-bar-fill" style="width:${Math.min(100, d.score)}%;background:${col}"></span></span>
          </div>
        </td>
        <td class="mono">${(d.ripe_ratio * 100).toFixed(0)}%</td>
        <td class="mono">${(d.unripe_ratio * 100).toFixed(0)}%</td>
        <td class="mono">${(d.coverage * 100).toFixed(0)}%</td>
      </tr>`;
    }).join("");
  }

  function processLiveSourceOnce() {
    let src = null;
    if (state.liveMode === "camera") {
      if (state.frozen) {
        const fc = $("live-source");
        if (fc.width > 0) src = fc;
      } else {
        const v = $("live-video");
        if (v.readyState >= 2 && v.videoWidth > 0) src = v;
      }
    } else if (state.liveMode === "image") {
      src = state.liveImageCanvas;
    }
    if (!src) return;

    const res = global.FuzzPipeline.processSource(src, state.config, false);
    if (state.liveMode === "camera" && !state.frozen) applySmoothing(res.tomatoes);
    else res.tomatoes.forEach((d) => { d.shown = d.label; });

    state.lastResult = res;
    drawOverlay(res);
    renderLiveTelemetry(res);
    setStatus(
      state.liveMode === "camera"
        ? (state.frozen ? `Frozen · ${res.latency_ms} ms` : `Live · ${res.latency_ms} ms`)
        : `Image · ${res.latency_ms} ms`,
      state.frozen ? "paused" : "ok"
    );
  }

  function liveLoop() {
    if (state.liveMode === "camera" && !state.frozen && state.activeTab === "live") {
      processLiveSourceOnce();
    }
    requestAnimationFrame(liveLoop);
  }

  function stopCamera() {
    if (state.stream) {
      state.stream.getTracks().forEach((t) => t.stop());
      state.stream = null;
    }
    $("live-video").srcObject = null;
  }

  function updateLiveUI() {
    const isIdle = state.liveMode === "idle";
    $("live-placeholder").classList.toggle("hidden", !isIdle);
    $("live-stage-box").classList.toggle("hidden", isIdle);
    $("live-hud").classList.toggle("hidden", isIdle);
    $("btn-send-inspector").disabled = isIdle;
    $("src-cam-btn").classList.toggle("active-pill", state.liveMode === "camera");
    $("src-upload-btn").classList.toggle("active-pill", state.liveMode === "image");
  }

  async function startCamera(deviceId) {
    const camBanner = $("cam-banner");
    camBanner.classList.add("hidden");
    try {
      stopCamera();
      const vc = { width: { ideal: 1280 }, height: { ideal: 720 } };
      if (deviceId) vc.deviceId = { exact: deviceId };

      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
      } catch (e) {
        if (!deviceId) throw e;
        delete vc.deviceId;
        stream = await navigator.mediaDevices.getUserMedia({ video: vc, audio: false });
      }

      state.stream = stream;
      const v = $("live-video");
      v.srcObject = stream;
      await v.play();

      const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
      const curId = stream.getVideoTracks()[0].getSettings().deviceId;
      const sel = $("cam-select");
      sel.innerHTML = devices.map((d, i) => `<option value="${d.deviceId}" ${d.deviceId === curId ? "selected" : ""}>${d.label || `Camera ${i + 1}`}</option>`).join("");
      sel.classList.toggle("hidden", devices.length === 0);
      localStorage.setItem("fuzztomato_cam", curId || "");

      state.liveMode = "camera";
      state.frozen = false;
      state.tracks = [];
      $("live-video").classList.remove("hidden");
      $("live-source").classList.add("hidden");
      $("btn-freeze").classList.remove("hidden");
      $("btn-freeze").textContent = "Freeze Frame";
      updateLiveUI();
      setStatus("Live", "ok");
    } catch (err) {
      $("cam-banner-msg").textContent = `Camera unavailable (${err.name || "Permission denied"}). Upload or drop an image to inspect.`;
      camBanner.classList.remove("hidden");
      if (state.liveMode === "camera") {
        state.liveMode = "idle";
        updateLiveUI();
        setStatus("Ready", "idle");
      }
    }
  }

  function loadImageFile(file, targetMode) {
    if (!file || !file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (targetMode === "live") {
        stopCamera();
        state.liveMode = "image";
        state.tracks = [];
        state.liveImageCanvas.width = img.naturalWidth;
        state.liveImageCanvas.height = img.naturalHeight;
        state.liveImageCanvas.getContext("2d").drawImage(img, 0, 0);

        const viewCanvas = $("live-source");
        viewCanvas.width = img.naturalWidth;
        viewCanvas.height = img.naturalHeight;
        viewCanvas.getContext("2d").drawImage(img, 0, 0);

        $("live-video").classList.add("hidden");
        viewCanvas.classList.remove("hidden");
        $("btn-freeze").classList.add("hidden");
        $("cam-select").classList.add("hidden");
        $("cam-banner").classList.add("hidden");
        updateLiveUI();
        processLiveSourceOnce();
      } else {
        state.inspSourceCanvas.width = img.naturalWidth;
        state.inspSourceCanvas.height = img.naturalHeight;
        state.inspSourceCanvas.getContext("2d").drawImage(img, 0, 0);
        runInspector();
      }
    };
    img.src = url;
  }

  function sendLiveToInspector() {
    let src = null;
    if (state.liveMode === "camera") {
      if (state.frozen && $("live-source").width > 0) {
        src = $("live-source");
      } else {
        const v = $("live-video");
        if (v.readyState >= 2 && v.videoWidth > 0) {
          state.inspSourceCanvas.width = v.videoWidth;
          state.inspSourceCanvas.height = v.videoHeight;
          state.inspSourceCanvas.getContext("2d").drawImage(v, 0, 0);
          src = state.inspSourceCanvas;
        }
      }
    } else if (state.liveMode === "image") {
      src = state.liveImageCanvas;
    }
    if (!src) return;
    if (src !== state.inspSourceCanvas) {
      state.inspSourceCanvas.width = src.width;
      state.inspSourceCanvas.height = src.height;
      state.inspSourceCanvas.getContext("2d").drawImage(src, 0, 0);
    }
    switchTab("inspector");
    runInspector();
  }

  function drawDefuzzCanvas(canvas, tomato) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = canvas.clientWidth || 380;
    const h = canvas.clientHeight || 120;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    const padL = 26, padR = 14, padT = 16, padB = 22;
    const pw = w - padL - padR;
    const ph = h - padT - padB;
    const xOf = (val) => padL + (val / 100) * pw;
    const yOf = (mu) => padT + (1 - mu) * ph;

    g.strokeStyle = "rgba(80,30,24,0.10)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(padL, yOf(0)); g.lineTo(w - padR, yOf(0));
    g.moveTo(padL, yOf(0.5)); g.lineTo(w - padR, yOf(0.5));
    g.moveTo(padL, yOf(1)); g.lineTo(w - padR, yOf(1));
    g.stroke();

    const outlines = [
      { pts: [[0, 1], [50, 0]], col: "rgba(53,112,56,0.45)" },
      { pts: [[30, 0], [50, 1], [70, 0]], col: "rgba(196,118,20,0.48)" },
      { pts: [[50, 0], [100, 1]], col: "rgba(200,67,49,0.45)" },
    ];
    g.lineWidth = 1.25;
    for (const o of outlines) {
      g.strokeStyle = o.col;
      g.beginPath();
      o.pts.forEach(([vx, vy], i) => {
        if (i === 0) g.moveTo(xOf(vx), yOf(vy));
        else g.lineTo(xOf(vx), yOf(vy));
      });
      g.stroke();
    }

    const agg = tomato.fuzzy.agg;
    const step = tomato.fuzzy.y_step || 0.25;
    const grad = g.createLinearGradient(xOf(0), 0, xOf(100), 0);
    grad.addColorStop(0, "rgba(53, 112, 56, 0.36)");
    grad.addColorStop(0.5, "rgba(196, 118, 20, 0.36)");
    grad.addColorStop(1, "rgba(200, 67, 49, 0.36)");

    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(xOf(0), yOf(0));
    for (let i = 0; i < agg.length; i++) {
      g.lineTo(xOf(i * step), yOf(agg[i]));
    }
    g.lineTo(xOf(100), yOf(0));
    g.closePath();
    g.fill();

    const cutX = xOf(state.config.ripe_threshold);
    g.strokeStyle = "rgba(80,30,24,0.36)";
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(cutX, padT); g.lineTo(cutX, yOf(0));
    g.stroke();
    g.setLineDash([]);

    const cx = xOf(tomato.score);
    const col = LABEL_COLORS[tomato.label];
    g.strokeStyle = col;
    g.lineWidth = 2.2;
    g.beginPath();
    g.moveTo(cx, padT - 4); g.lineTo(cx, yOf(0));
    g.stroke();

    g.fillStyle = col;
    g.beginPath();
    g.arc(cx, padT - 4, 3.8, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#684942";
    g.font = "10px ui-monospace, monospace";
    g.textAlign = "center";
    [0, 25, 50, 75, 100].forEach((tick) => {
      g.fillText(String(tick), xOf(tick), h - 6);
    });
    g.textAlign = "right";
    g.fillText("1.0", padL - 4, yOf(1) + 3);
    g.fillText("0.0", padL - 4, yOf(0) + 3);
  }

  function runInspector() {
    if (!state.inspSourceCanvas.width) return;
    const res = global.FuzzPipeline.processSource(state.inspSourceCanvas, state.config, true);
    state.inspResult = res;

    $("insp-placeholder").classList.add("hidden");
    $("stages-grid").classList.remove("hidden");
    $("insp-stats").classList.remove("hidden");
    $("insp-stats").textContent = `${res.tomatoes.length} tomato(es) · ${res.latency_ms} ms · ${res.size[0]}×${res.size[1]}`;

    const stageEntries = Object.entries(res.stages || {});
    $("stages-grid").innerHTML = stageEntries.map(([key, url]) => {
      const meta = STAGE_META[key] || { title: key, note: "" };
      return `<div class="stage-card" data-stage-key="${key}">
        <div class="stage-img-box"><img src="${url}" alt="${meta.title}"></div>
        <div class="stage-meta">
          <div class="stage-title">${meta.title}</div>
          <div class="stage-note">${meta.note}</div>
        </div>
      </div>`;
    }).join("");

    document.querySelectorAll(".stage-card").forEach((card) => {
      card.onclick = () => {
        const key = card.dataset.stageKey;
        const meta = STAGE_META[key];
        openModal(meta.title, res.stages[key], meta.note);
      };
    });

    const cardsEl = $("fuzzy-cards");
    if (res.tomatoes.length === 0) {
      cardsEl.innerHTML = `<div class="card"><div class="card-body" style="color:var(--text-muted)">No tomatoes detected under current thresholds. Try lowering Min Area Fraction or adjusting background saturation.</div></div>`;
      return;
    }

    cardsEl.innerHTML = res.tomatoes.map((d, idx) => {
      const rMu = d.fuzzy.ripe_mu;
      const uMu = d.fuzzy.unripe_mu;
      const col = LABEL_COLORS[d.label];
      return `<div class="fuzzy-card">
        <div class="fuzzy-card-head">
          <div style="display:flex;align-items:center;gap:0.55rem">
            <span class="mono" style="font-weight:700;color:var(--text-muted)">#${d.id}</span>
            <span class="badge badge-${d.label}">${d.label}</span>
            <span class="mono" style="font-size:0.95rem;font-weight:700;color:${col}">${d.score.toFixed(1)}<span style="font-size:0.74rem;color:var(--text-dim)"> / 100</span></span>
          </div>
          <div class="mono" style="font-size:0.76rem;color:var(--text-muted)">
            conf ${(d.confidence * 100).toFixed(0)}% · cov ${(d.coverage * 100).toFixed(1)}% · sol ${d.solidity.toFixed(2)}
          </div>
        </div>

        <div class="mu-grid">
          <div class="mu-box">
            <div class="mu-box-head"><span>Ripe Ratio</span><span class="mono">${(d.ripe_ratio * 100).toFixed(1)}%</span></div>
            ${["low", "med", "high"].map((t) => `
              <div class="mu-row">
                <span class="mono">${t}</span>
                <div class="mu-bar"><div style="width:${(rMu[t] * 100).toFixed(1)}%;background:var(--ripe)"></div></div>
                <span class="mono" style="text-align:right">${rMu[t].toFixed(2)}</span>
              </div>`).join("")}
          </div>
          <div class="mu-box">
            <div class="mu-box-head"><span>Unripe Ratio</span><span class="mono">${(d.unripe_ratio * 100).toFixed(1)}%</span></div>
            ${["low", "med", "high"].map((t) => `
              <div class="mu-row">
                <span class="mono">${t}</span>
                <div class="mu-bar"><div style="width:${(uMu[t] * 100).toFixed(1)}%;background:var(--unripe)"></div></div>
                <span class="mono" style="text-align:right">${uMu[t].toFixed(2)}</span>
              </div>`).join("")}
          </div>
        </div>

        <div>
          <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:0.35rem;font-weight:600">Fired Rules</div>
          <div class="rules-chips">
            ${d.fuzzy.fired.map((f) => `<span class="rule-chip mono">R${f.rule}: ${f.ripe}∧${f.unripe} → <b>${f.out}</b> (${f.strength.toFixed(2)})</span>`).join("")}
          </div>
        </div>

        <div>
          <div style="font-size:0.75rem;color:var(--text-muted);margin-bottom:0.35rem;font-weight:600">Centroid Defuzzification</div>
          <canvas class="defuzz-canvas" id="defuzz-${idx}"></canvas>
        </div>
      </div>`;
    }).join("");

    res.tomatoes.forEach((d, idx) => {
      const c = $(`defuzz-${idx}`);
      if (c) drawDefuzzCanvas(c, d);
    });
  }

  function renderTuningPanel() {
    const grid = $("tuning-grid");
    grid.innerHTML = global.FuzzConfig.CONFIG_GROUPS.map((grp) => `
      <div class="card">
        <div class="card-header"><h3 class="card-title">${grp.title}</h3></div>
        <div class="card-body">
          ${grp.items.map((item) => {
            const val = state.config[item.key];
            if (item.type === "bool") {
              return `<div class="param-item">
                <div class="param-top">
                  <span>${item.label}</span>
                  <label class="switch-label">
                    <input type="checkbox" data-cfg="${item.key}" ${val ? "checked" : ""}>
                    <span class="mono">${val ? "ON" : "OFF"}</span>
                  </label>
                </div>
                <p class="param-desc">${item.desc}</p>
              </div>`;
            }
            return `<div class="param-item">
              <div class="param-top">
                <span>${item.label}</span>
                <span class="mono" id="cfg-val-${item.key}">${val}${item.unit ? " " + item.unit : ""}</span>
              </div>
              <p class="param-desc">${item.desc}</p>
              <input type="range" data-cfg="${item.key}" min="${item.min}" max="${item.max}" step="${item.step}" value="${val}">
            </div>`;
          }).join("")}
        </div>
      </div>`).join("");

    grid.querySelectorAll("[data-cfg]").forEach((el) => {
      el.oninput = () => {
        const key = el.dataset.cfg;
        if (el.type === "checkbox") {
          state.config[key] = el.checked;
          el.nextElementSibling.textContent = el.checked ? "ON" : "OFF";
          if (key === "show_uncertain") $("chk-uncertain").checked = el.checked;
        } else {
          const num = parseFloat(el.value);
          state.config[key] = num;
          const item = global.FuzzConfig.CONFIG_GROUPS.flatMap((g) => g.items).find((x) => x.key === key);
          $(`cfg-val-${key}`).textContent = `${num}${item && item.unit ? " " + item.unit : ""}`;
        }
        state.preset = "custom";
        updatePresetButtons();
        if (state.liveMode === "image" || (state.liveMode === "camera" && state.frozen)) processLiveSourceOnce();
        if (state.inspSourceCanvas.width) runInspector();
      };
    });
  }

  function updatePresetButtons() {
    $("preset-default").classList.toggle("active-pill", state.preset === "default");
    $("preset-tuned").classList.toggle("active-pill", state.preset === "tuned");
  }

  function openModal(title, imgSrc, note) {
    $("modal-title").textContent = title;
    $("modal-img").src = imgSrc;
    $("modal-note").textContent = note || "";
    $("modal").classList.remove("hidden");
  }

  function closeModal() {
    $("modal").classList.add("hidden");
  }

  function bindDropzone(el, targetMode) {
    el.ondragover = (e) => { e.preventDefault(); el.classList.add("drag-over"); };
    el.ondragleave = () => el.classList.remove("drag-over");
    el.ondrop = (e) => {
      e.preventDefault();
      el.classList.remove("drag-over");
      if (e.dataTransfer.files[0]) loadImageFile(e.dataTransfer.files[0], targetMode);
    };
  }

  function bindEvents() {
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });

    const triggerCam = () => startCamera(localStorage.getItem("fuzztomato_cam"));
    const triggerLiveUpload = () => $("live-file-input").click();

    $("src-cam-btn").onclick = triggerCam;
    $("ph-cam-btn").onclick = triggerCam;
    $("src-upload-btn").onclick = triggerLiveUpload;
    $("ph-upload-btn").onclick = triggerLiveUpload;

    $("live-file-input").onchange = (e) => {
      if (e.target.files[0]) loadImageFile(e.target.files[0], "live");
      e.target.value = "";
    };

    $("cam-select").onchange = (e) => startCamera(e.target.value);

    $("btn-freeze").onclick = async () => {
      const v = $("live-video");
      const viewCanvas = $("live-source");
      state.frozen = !state.frozen;
      $("btn-freeze").textContent = state.frozen ? "Resume Live" : "Freeze Frame";
      if (state.frozen) {
        if (v.readyState >= 2 && v.videoWidth > 0) {
          viewCanvas.width = v.videoWidth;
          viewCanvas.height = v.videoHeight;
          viewCanvas.getContext("2d").drawImage(v, 0, 0);
        }
        v.pause();
        v.classList.add("hidden");
        viewCanvas.classList.remove("hidden");
        processLiveSourceOnce();
      } else {
        viewCanvas.classList.add("hidden");
        v.classList.remove("hidden");
        try { await v.play(); } catch {}
        state.tracks = [];
        setStatus("Live", "ok");
      }
    };

    $("btn-send-inspector").onclick = sendLiveToInspector;

    $("chk-uncertain").onchange = (e) => {
      state.config.show_uncertain = e.target.checked;
      renderTuningPanel();
      if (state.liveMode === "image" || (state.liveMode === "camera" && state.frozen)) processLiveSourceOnce();
      if (state.inspSourceCanvas.width) runInspector();
    };

    bindDropzone($("live-viewport"), "live");
    bindDropzone($("insp-dropzone"), "inspector");

    const triggerInspCam = () => {
      const v = $("live-video");
      if (state.liveMode === "camera" && (state.frozen || v.readyState >= 2)) {
        sendLiveToInspector();
      } else {
        switchTab("live");
        triggerCam();
      }
    };
    const triggerInspUpload = () => $("insp-file-input").click();

    $("insp-capture-btn").onclick = triggerInspCam;
    $("insp-ph-cam").onclick = triggerInspCam;
    $("insp-upload-btn").onclick = triggerInspUpload;
    $("insp-ph-upload").onclick = triggerInspUpload;

    $("insp-file-input").onchange = (e) => {
      if (e.target.files[0]) loadImageFile(e.target.files[0], "inspector");
      e.target.value = "";
    };

    $("preset-default").onclick = () => {
      state.config = global.FuzzConfig.cloneDefault();
      state.preset = "default";
      $("chk-uncertain").checked = state.config.show_uncertain;
      updatePresetButtons();
      renderTuningPanel();
      if (state.liveMode === "image" || (state.liveMode === "camera" && state.frozen)) processLiveSourceOnce();
      if (state.inspSourceCanvas.width) runInspector();
    };
    $("preset-tuned").onclick = () => {
      state.config = global.FuzzConfig.cloneTuned();
      state.preset = "tuned";
      $("chk-uncertain").checked = state.config.show_uncertain;
      updatePresetButtons();
      renderTuningPanel();
      if (state.liveMode === "image" || (state.liveMode === "camera" && state.frozen)) processLiveSourceOnce();
      if (state.inspSourceCanvas.width) runInspector();
    };
    $("btn-export-cfg").onclick = async () => {
      const json = JSON.stringify(state.config, null, 2);
      try {
        await navigator.clipboard.writeText(json);
        $("export-msg").textContent = "Copied!";
        setTimeout(() => { $("export-msg").textContent = ""; }, 2000);
      } catch {
        $("export-msg").textContent = "Clipboard blocked";
      }
    };

    // Paste image shortcut (Ctrl+V)
    document.addEventListener("paste", (e) => {
      const item = Array.from(e.clipboardData?.items || []).find((i) => i.type.startsWith("image/"));
      if (item) {
        loadImageFile(item.getAsFile(), state.activeTab === "inspector" ? "inspector" : "live");
      }
    });

    $("modal-close").onclick = closeModal;
    $("modal").onclick = (e) => { if (e.target.id === "modal") closeModal(); };
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
    window.addEventListener("resize", () => {
      if (state.lastResult && state.liveMode !== "idle") drawOverlay(state.lastResult);
      if (state.inspResult) {
        state.inspResult.tomatoes.forEach((d, idx) => {
          const c = $(`defuzz-${idx}`);
          if (c) drawDefuzzCanvas(c, d);
        });
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    renderTuningPanel();
    updatePresetButtons();
    updateLiveUI();

    const hashTab = window.location.hash.replace("#", "");
    if (["live", "inspector", "tuning"].includes(hashTab)) {
      switchTab(hashTab);
    }
    requestAnimationFrame(liveLoop);
  });
})(window);
