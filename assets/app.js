(() => {
  'use strict';

  const API_BASE = 'api.php';
  const POLL_INTERVAL_MS = 1000;
  const MAX_ADC = 4095;
  const SEGMENT_COUNT = 48;

  // Knob geometry: 270 degree sweep from 135 deg (bottom-left) clockwise to 45 deg (bottom-right)
  const KNOB_CX = 110;
  const KNOB_CY = 110;
  const KNOB_R = 80;
  const KNOB_DOT_R = 52;
  const START_DEG = 135;
  const SWEEP_DEG = 270;

  // Gauge geometry
  const GAUGE_CX = 120;
  const GAUGE_CY = 120;
  const GAUGE_R_INNER = 70;
  const GAUGE_R_OUTER = 92;

  const state = Object.assign(
    {
      sensor_value: 4095,
      threshold: 2000,
      manual_alarm: 0,
      alarm_active: false,
      esp_alarm_active: false,
      danger_by_sensor: false,
      device_online: false,
      last_seen: null,
      last_seen_ago_ms: null,
      last_source: 'none',
      history: [],
      logs: [],
      server_urls: []
    },
    window.__INITIAL_STATE__ || {}
  );

  let nodeOnline = Boolean(window.__NODE_ONLINE__);
  let isFetching = false;
  let isDraggingKnob = false;
  let localEditUntil = 0;
  let controlDebounceTimer = null;

  // DOM References
  const el = {
    body: document.body,
    badgeNode: document.getElementById('badge-node'),
    badgeEsp: document.getElementById('badge-esp'),
    badgeAlarm: document.getElementById('badge-alarm'),
    nodeOfflineBanner: document.getElementById('node-offline-banner'),
    alarmBanner: document.getElementById('alarm-banner'),
    alarmBannerReason: document.getElementById('alarm-banner-reason'),

    // Knob & Threshold
    knobSvg: document.getElementById('threshold-knob'),
    knobTrack: document.getElementById('knob-track'),
    knobProgress: document.getElementById('knob-progress'),
    knobDot: document.getElementById('knob-dot'),
    knobDisplayValue: document.getElementById('knob-display-value'),
    thresholdSlider: document.getElementById('threshold-slider'),
    thresholdInput: document.getElementById('threshold-input'),
    presetButtons: document.querySelectorAll('[data-preset]'),

    // Sensor Gauge
    cardSensor: document.querySelector('.card-sensor'),
    gaugeSegments: document.getElementById('gauge-segments'),
    gaugeThresholdMarker: document.getElementById('gauge-threshold-marker'),
    sensorDisplayValue: document.getElementById('sensor-display-value'),
    sensorStatusLabel: document.getElementById('sensor-status-label'),
    sensorSourceChip: document.getElementById('sensor-source-chip'),
    metricFireStatus: document.getElementById('metric-fire-status'),
    metricDelta: document.getElementById('metric-delta'),
    metricLastSeen: document.getElementById('metric-last-seen'),

    // Switch & LED
    alarmSwitchBtn: document.getElementById('alarm-switch-btn'),
    alarmModeChip: document.getElementById('alarm-mode-chip'),
    manualStateText: document.getElementById('manual-state-text'),
    virtualLed: document.getElementById('virtual-led'),
    hwStateDesc: document.getElementById('hw-state-desc'),

    // Chart, URL, Sim, Logs
    chartCanvas: document.getElementById('sensor-chart'),
    serverUrlSelect: document.getElementById('server-url-select'),
    copyUrlBtn: document.getElementById('copy-url-btn'),
    simSlider: document.getElementById('sim-slider'),
    simPreviewVal: document.getElementById('sim-preview-val'),
    simSendBtn: document.getElementById('sim-send-btn'),
    simQuickButtons: document.querySelectorAll('[data-sim]'),
    logList: document.getElementById('log-list'),
    clearLogsBtn: document.getElementById('clear-logs-btn')
  };

  function clampInt(val, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function describeArc(cx, cy, r, startDeg, sweepDeg) {
    const start = polarToCartesian(cx, cy, r, startDeg);
    const end = polarToCartesian(cx, cy, r, startDeg + sweepDeg);
    const largeArc = sweepDeg > 180 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  }

  // Initialize static knob track & 48 radial gauge segments once
  const segmentElements = [];
  function initSvgWidgets() {
    el.knobTrack.setAttribute('d', describeArc(KNOB_CX, KNOB_CY, KNOB_R, START_DEG, SWEEP_DEG));
    el.knobProgress.setAttribute('d', describeArc(KNOB_CX, KNOB_CY, KNOB_R, START_DEG, SWEEP_DEG));
    const arcLength = (2 * Math.PI * KNOB_R * SWEEP_DEG) / 360;
    el.knobProgress.dataset.arcLen = String(arcLength);
    el.knobProgress.style.strokeDasharray = `${arcLength.toFixed(2)} ${arcLength.toFixed(2)}`;

    const svgNs = 'http://www.w3.org/2000/svg';
    el.gaugeSegments.innerHTML = '';
    for (let i = 0; i < SEGMENT_COUNT; i++) {
      const ratio = i / (SEGMENT_COUNT - 1);
      const deg = START_DEG + ratio * SWEEP_DEG;
      const p1 = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R_INNER, deg);
      const p2 = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R_OUTER, deg);
      const line = document.createElementNS(svgNs, 'line');
      line.setAttribute('x1', p1.x.toFixed(2));
      line.setAttribute('y1', p1.y.toFixed(2));
      line.setAttribute('x2', p2.x.toFixed(2));
      line.setAttribute('y2', p2.y.toFixed(2));
      line.setAttribute('stroke-width', '4');
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('stroke', 'rgba(255, 255, 255, 0.08)');
      el.gaugeSegments.appendChild(line);
      segmentElements.push(line);
    }
  }

  function renderKnob(thresholdValue) {
    const val = clampInt(thresholdValue, 0, MAX_ADC);
    const ratio = val / MAX_ADC;
    const arcLen = Number(el.knobProgress.dataset.arcLen || 377);
    const offset = arcLen * (1 - ratio);
    el.knobProgress.style.strokeDashoffset = offset.toFixed(2);

    const deg = START_DEG + ratio * SWEEP_DEG;
    const dotPos = polarToCartesian(KNOB_CX, KNOB_CY, KNOB_DOT_R, deg);
    el.knobDot.setAttribute('cx', dotPos.x.toFixed(2));
    el.knobDot.setAttribute('cy', dotPos.y.toFixed(2));

    el.knobDisplayValue.textContent = String(val);
    el.knobSvg.setAttribute('aria-valuenow', String(val));
    el.thresholdSlider.value = String(val);
    if (document.activeElement !== el.thresholdInput) {
      el.thresholdInput.value = String(val);
    }
  }

  function renderGauge(sensorVal, thresholdVal) {
    const val = clampInt(sensorVal, 0, MAX_ADC);
    const thresh = clampInt(thresholdVal, 0, MAX_ADC);
    const activeCount = Math.round((val / MAX_ADC) * SEGMENT_COUNT);
    const isDanger = val < thresh;
    const isWarn = !isDanger && val < thresh + 400;

    el.cardSensor.classList.remove('state-warn', 'state-danger');
    if (isDanger) {
      el.cardSensor.classList.add('state-danger');
    } else if (isWarn) {
      el.cardSensor.classList.add('state-warn');
    }

    const activeColor = isDanger ? '#f87171' : isWarn ? '#fbbf24' : '#38bdf8';
    for (let i = 0; i < SEGMENT_COUNT; i++) {
      const seg = segmentElements[i];
      if (i < activeCount) {
        seg.setAttribute('stroke', activeColor);
      } else {
        seg.setAttribute('stroke', 'rgba(255, 255, 255, 0.08)');
      }
    }

    // Threshold marker on outer edge of gauge
    const threshDeg = START_DEG + (thresh / MAX_ADC) * SWEEP_DEG;
    const mInner = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R_INNER - 5, threshDeg);
    const mOuter = polarToCartesian(GAUGE_CX, GAUGE_CY, GAUGE_R_OUTER + 5, threshDeg);
    el.gaugeThresholdMarker.innerHTML = `<line x1="${mInner.x.toFixed(2)}" y1="${mInner.y.toFixed(2)}" x2="${mOuter.x.toFixed(2)}" y2="${mOuter.y.toFixed(2)}" stroke="#fbbf24" stroke-width="2.5" stroke-linecap="round"/>`;

    el.sensorDisplayValue.textContent = String(val);
    el.sensorStatusLabel.textContent = isDanger ? 'BAHAYA' : 'AMAN';
    el.metricFireStatus.textContent = isDanger ? 'BAHAYA' : 'AMAN';
    el.metricFireStatus.style.color = isDanger ? '#fca5a5' : '#6ee7b7';

    const delta = val - thresh;
    el.metricDelta.textContent = `${delta >= 0 ? '+' : ''}${delta}`;
    el.metricDelta.style.color = delta < 0 ? '#fca5a5' : '#e2e8f0';
  }

  function renderAlarmAndStatus() {
    const manualOn = Number(state.manual_alarm) === 1;
    const alarmOn = Boolean(state.alarm_active);
    const dangerSensor = Number(state.sensor_value) < Number(state.threshold);

    el.body.classList.toggle('is-alarm', alarmOn);

    // Badges (null-safe)
    if (el.badgeNode) {
      el.badgeNode.className = `badge ${nodeOnline ? 'badge-ok' : 'badge-err'}`;
      const txt = el.badgeNode.querySelector('.badge-text');
      if (txt) txt.textContent = nodeOnline ? 'Node.js' : 'Node.js Offline';
    }
    if (el.nodeOfflineBanner) {
      el.nodeOfflineBanner.classList.toggle('hidden', nodeOnline);
    }

    if (el.badgeEsp) {
      el.badgeEsp.className = `badge ${state.device_online ? 'badge-ok' : 'badge-muted'}`;
      const txt = el.badgeEsp.querySelector('.badge-text');
      if (txt) {
        txt.textContent = state.device_online
          ? state.last_source === 'simulation'
            ? 'Simulasi'
            : 'ESP32'
          : 'ESP32 Offline';
      }
    }

    if (el.badgeAlarm) {
      el.badgeAlarm.className = `badge ${alarmOn ? 'badge-danger' : 'badge-safe'}`;
      const txt = el.badgeAlarm.querySelector('.badge-text');
      if (txt) txt.textContent = alarmOn ? 'Bahaya' : 'Aman';
    }

    if (el.alarmBanner) {
      el.alarmBanner.classList.toggle('hidden', !alarmOn);
    }
    if (alarmOn && el.alarmBannerReason) {
      if (manualOn && dangerSensor) {
        el.alarmBannerReason.textContent = 'Manual ON & sensor di bawah threshold';
      } else if (manualOn) {
        el.alarmBannerReason.textContent = 'Alarm manual aktif';
      } else {
        el.alarmBannerReason.textContent = `Sensor (${state.sensor_value}) di bawah threshold (${state.threshold})`;
      }
    }

    // Source & Last Seen
    el.sensorSourceChip.textContent = state.device_online
      ? state.last_source === 'simulation'
        ? 'Simulasi'
        : 'ESP32'
      : 'Standby';

    if (state.last_seen_ago_ms === null || state.last_seen_ago_ms === undefined) {
      el.metricLastSeen.textContent = '—';
    } else if (state.last_seen_ago_ms < 2500) {
      el.metricLastSeen.textContent = 'Baru saja';
    } else {
      el.metricLastSeen.textContent = `${Math.round(state.last_seen_ago_ms / 1000)}s`;
    }

    // Switch & LED
    el.alarmSwitchBtn.classList.toggle('is-on', manualOn);
    el.alarmSwitchBtn.setAttribute('aria-pressed', manualOn ? 'true' : 'false');
    el.alarmModeChip.textContent = manualOn ? 'Manual' : 'Otomatis';
    el.manualStateText.textContent = manualOn ? 'Manual ON' : 'Mode Otomatis';
    el.virtualLed.classList.toggle('is-lit', alarmOn);
    el.hwStateDesc.textContent = alarmOn ? 'Menyala' : 'Mati';
  }

  function renderLogs() {
    const logs = Array.isArray(state.logs) ? state.logs : [];
    el.logList.innerHTML = '';
    for (const item of logs) {
      const li = document.createElement('li');
      const lvl = ['info', 'success', 'warning', 'danger'].includes(item.level) ? item.level : 'info';
      li.className = `log-item log-${lvl}`;

      const dotSpan = document.createElement('span');
      dotSpan.className = 'log-dot';
      dotSpan.setAttribute('aria-hidden', 'true');

      const timeSpan = document.createElement('span');
      timeSpan.className = 'log-time';
      timeSpan.textContent = item.time || '';

      const msgSpan = document.createElement('span');
      msgSpan.className = 'log-msg';
      msgSpan.textContent = item.message || '';

      li.appendChild(dotSpan);
      li.appendChild(timeSpan);
      li.appendChild(msgSpan);
      el.logList.appendChild(li);
    }
  }

  function renderChart() {
    const canvas = el.chartCanvas;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(280, Math.floor(rect.width));
    const height = 230;
    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }

    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const pad = { top: 16, right: 12, bottom: 24, left: 42 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const yForVal = (v) => pad.top + plotH * (1 - clampInt(v, 0, MAX_ADC) / MAX_ADC);

    // Subtle danger zone shading below threshold
    const threshY = yForVal(state.threshold);
    ctx.fillStyle = 'rgba(248, 113, 113, 0.06)';
    ctx.fillRect(pad.left, threshY, plotW, pad.top + plotH - threshY);

    // Hairline horizontal grid lines & Y labels
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const ticks = [0, 1024, 2048, 3072, 4095];
    for (const t of ticks) {
      const y = yForVal(t);
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + plotW, y);
      ctx.stroke();
      ctx.fillText(String(t), pad.left - 8, y);
    }

    // Threshold dashed line
    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.78)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pad.left, threshY);
    ctx.lineTo(pad.left + plotW, threshY);
    ctx.stroke();
    ctx.restore();

    const history = Array.isArray(state.history) ? state.history : [];
    if (history.length === 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.42)';
      ctx.font = '12.5px Inter, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Menunggu data…', pad.left + plotW / 2, pad.top + plotH / 2);
      return;
    }

    const last = history[history.length - 1];
    const isDangerLatest = last.value < state.threshold;
    const strokeHex = isDangerLatest ? '#f87171' : '#38bdf8';

    // Build point coordinates
    const pts = history.map((pt, idx) => ({
      x: history.length === 1
        ? pad.left + plotW
        : pad.left + (idx / (history.length - 1)) * plotW,
      y: yForVal(pt.value)
    }));

    // Soft vertical gradient fill under sensor curve
    if (pts.length >= 2) {
      const areaGrad = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
      areaGrad.addColorStop(0, isDangerLatest ? 'rgba(248, 113, 113, 0.20)' : 'rgba(56, 189, 248, 0.20)');
      areaGrad.addColorStop(1, 'rgba(56, 189, 248, 0.0)');

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pad.top + plotH);
      pts.forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.lineTo(pts[pts.length - 1].x, pad.top + plotH);
      ctx.closePath();
      ctx.fillStyle = areaGrad;
      ctx.fill();
    }

    // Sensor polyline
    ctx.strokeStyle = strokeHex;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();

    // Highlight latest point
    const lastPt = pts[pts.length - 1];
    ctx.fillStyle = strokeHex;
    ctx.beginPath();
    ctx.arc(lastPt.x, lastPt.y, 4, 0, Math.PI * 2);
    ctx.fill();

    // X-axis sample count
    ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.font = '10.5px "JetBrains Mono", Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(`${history.length}/60`, pad.left + plotW, height - 8);
  }

  function renderAll(forceKnob = false) {
    if (forceKnob || (!isDraggingKnob && Date.now() > localEditUntil)) {
      renderKnob(state.threshold);
    }
    renderGauge(state.sensor_value, state.threshold);
    renderAlarmAndStatus();
    renderLogs();
    renderChart();
  }

  function applyServerState(payload) {
    if (!payload || typeof payload !== 'object') return;
    const editingThreshold = isDraggingKnob || Date.now() <= localEditUntil;
    const savedThreshold = state.threshold;
    Object.assign(state, payload);
    if (editingThreshold) {
      state.threshold = savedThreshold;
    }
    nodeOnline = true;
    renderAll(false);
  }

  async function apiRequest(action, method = 'GET', bodyObj = null) {
    const opts = { method, headers: {} };
    if (bodyObj !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(bodyObj);
    }
    const resp = await fetch(`${API_BASE}?action=${encodeURIComponent(action)}`, opts);
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    return data;
  }

  async function sendControl(patch) {
    try {
      const updated = await apiRequest('control', 'POST', patch);
      applyServerState(updated);
    } catch (err) {
      console.error('Gagal kirim kontrol:', err.message);
      nodeOnline = false;
      renderAlarmAndStatus();
    }
  }

  function scheduleThresholdCommit(val, immediate = false) {
    const clamped = clampInt(val, 0, MAX_ADC);
    state.threshold = clamped;
    state.alarm_active = Number(state.manual_alarm) === 1 || Number(state.sensor_value) < clamped;
    localEditUntil = Date.now() + 1800;

    renderKnob(clamped);
    renderGauge(state.sensor_value, clamped);
    renderAlarmAndStatus();
    renderChart();

    if (controlDebounceTimer) {
      clearTimeout(controlDebounceTimer);
      controlDebounceTimer = null;
    }

    if (immediate) {
      sendControl({ threshold: clamped });
    } else {
      controlDebounceTimer = setTimeout(() => {
        sendControl({ threshold: clamped });
      }, 120);
    }
  }

  // Convert pointer position on knob SVG into 0..4095 threshold value
  function updateKnobFromPointer(clientX, clientY, immediate = false) {
    const rect = el.knobSvg.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;

    // Angle in degrees [0..360) clockwise from 3 o'clock
    let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (deg < 0) deg += 360;

    // Normalize relative to START_DEG (135 deg)
    let rel = (deg - START_DEG + 360) % 360;
    // Dead zone is 270..360 (bottom gap between 45 deg and 135 deg)
    if (rel > SWEEP_DEG) {
      rel = rel > SWEEP_DEG + (360 - SWEEP_DEG) / 2 ? 0 : SWEEP_DEG;
    }

    const newVal = Math.round((rel / SWEEP_DEG) * MAX_ADC);
    scheduleThresholdCommit(newVal, immediate);
  }

  function bindEvents() {
    // Rotary knob pointer interaction
    el.knobSvg.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      isDraggingKnob = true;
      el.knobSvg.classList.add('is-dragging');
      el.knobSvg.setPointerCapture(e.pointerId);
      updateKnobFromPointer(e.clientX, e.clientY, false);
    });

    el.knobSvg.addEventListener('pointermove', (e) => {
      if (!isDraggingKnob) return;
      updateKnobFromPointer(e.clientX, e.clientY, false);
    });

    const endKnobDrag = (e) => {
      if (!isDraggingKnob) return;
      isDraggingKnob = false;
      el.knobSvg.classList.remove('is-dragging');
      if (e && typeof e.clientX === 'number') {
        updateKnobFromPointer(e.clientX, e.clientY, true);
      } else {
        scheduleThresholdCommit(state.threshold, true);
      }
    };

    el.knobSvg.addEventListener('pointerup', endKnobDrag);
    el.knobSvg.addEventListener('pointercancel', endKnobDrag);

    // Keyboard accessibility for knob
    el.knobSvg.addEventListener('keydown', (e) => {
      let step = 0;
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') step = 50;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') step = -50;
      else if (e.key === 'PageUp') step = 200;
      else if (e.key === 'PageDown') step = -200;
      if (step !== 0) {
        e.preventDefault();
        scheduleThresholdCommit(Number(state.threshold) + step, true);
      }
    });

    // Slider & numeric input
    el.thresholdSlider.addEventListener('input', (e) => {
      scheduleThresholdCommit(e.target.value, false);
    });
    el.thresholdSlider.addEventListener('change', (e) => {
      scheduleThresholdCommit(e.target.value, true);
    });

    el.thresholdInput.addEventListener('change', (e) => {
      scheduleThresholdCommit(e.target.value, true);
    });

    // Presets
    el.presetButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        scheduleThresholdCommit(btn.dataset.preset, true);
      });
    });

    // Manual alarm switch
    el.alarmSwitchBtn.addEventListener('click', () => {
      const nextVal = Number(state.manual_alarm) === 1 ? 0 : 1;
      state.manual_alarm = nextVal;
      state.alarm_active = nextVal === 1 || Number(state.sensor_value) < Number(state.threshold);
      renderAlarmAndStatus();
      sendControl({ manual_alarm: nextVal });
    });

    // Copy SERVER_URL
    el.copyUrlBtn.addEventListener('click', async () => {
      const text = el.serverUrlSelect.value;
      try {
        await navigator.clipboard.writeText(text);
        el.copyUrlBtn.textContent = 'Tersalin!';
        setTimeout(() => {
          el.copyUrlBtn.textContent = 'Salin';
        }, 1500);
      } catch {
        el.copyUrlBtn.textContent = 'Pilih Manual';
      }
    });

    // Simulation controls
    el.simSlider.addEventListener('input', (e) => {
      el.simPreviewVal.textContent = e.target.value;
    });

    const triggerSimulation = async (val) => {
      const simVal = clampInt(val, 0, MAX_ADC);
      el.simSlider.value = String(simVal);
      el.simPreviewVal.textContent = String(simVal);
      try {
        const updated = await apiRequest('simulate', 'POST', { sensor_value: simVal });
        applyServerState(updated);
      } catch (err) {
        console.error('Simulasi gagal:', err.message);
      }
    };

    el.simSendBtn.addEventListener('click', () => {
      triggerSimulation(el.simSlider.value);
    });

    el.simQuickButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        triggerSimulation(btn.dataset.sim);
      });
    });

    // Clear logs
    el.clearLogsBtn.addEventListener('click', async () => {
      try {
        const updated = await apiRequest('clear_logs', 'POST', {});
        applyServerState(updated);
      } catch (err) {
        console.error('Gagal membersihkan log:', err.message);
      }
    });

    window.addEventListener('resize', renderChart);
  }

  async function pollStatus() {
    if (isFetching) return;
    isFetching = true;
    try {
      const data = await apiRequest('status', 'GET');
      applyServerState(data);
    } catch {
      nodeOnline = false;
      renderAlarmAndStatus();
    } finally {
      isFetching = false;
    }
  }

  initSvgWidgets();
  bindEvents();
  renderAll(true);
  setInterval(pollStatus, POLL_INTERVAL_MS);
})();
