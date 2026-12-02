const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const os = require('os');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const DATA_DIR = path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const DEVICE_ONLINE_TIMEOUT_MS = 5000;
const CONTROL_GUARD_MS = 2500;
const MAX_HISTORY = 60;
const MAX_LOGS = 30;

app.use(cors());
app.use(express.json({ limit: '64kb' }));

/**
 * Clamp and round numeric value into inclusive [min, max] integer range.
 */
function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * Normalize manual_alarm input (0/1, boolean, or string) into integer 0 or 1.
 */
function normalizeManualAlarm(value, fallback = 0) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === 1 || value === '1' || value === 'true') return 1;
  if (value === 0 || value === '0' || value === 'false') return 0;
  return fallback;
}

/**
 * Format timestamp into compact HH:MM:SS local time string for logs.
 */
function formatTime(ms = Date.now()) {
  const d = new Date(ms);
  return d.toLocaleTimeString('id-ID', { hour12: false });
}

/**
 * Discover non-internal IPv4 addresses for LAN ESP32 SERVER_URL hints.
 */
function getLocalIPv4s() {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const iface of Object.values(nets)) {
    if (!iface) continue;
    for (const net of iface) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${PORT}/api/iot/sync`);
      }
    }
  }
  if (urls.length === 0) {
    urls.push(`http://127.0.0.1:${PORT}/api/iot/sync`);
  }
  return urls;
}

/**
 * Load persisted threshold and manual_alarm from disk if available.
 */
function loadPersistedConfig() {
  try {
    if (!fs.existsSync(STATE_FILE)) {
      return { threshold: 2000, manual_alarm: 0 };
    }
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      threshold: clampInt(parsed.threshold, 0, 4095, 2000),
      manual_alarm: normalizeManualAlarm(parsed.manual_alarm, 0)
    };
  } catch (err) {
    console.warn('[WARN] Gagal membaca state.json, menggunakan default:', err.message);
    return { threshold: 2000, manual_alarm: 0 };
  }
}

/**
 * Persist threshold and manual_alarm to disk so configuration survives restarts.
 */
function savePersistedConfig() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const payload = {
      threshold: state.threshold,
      manual_alarm: state.manual_alarm,
      updated_at: new Date().toISOString()
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(payload, null, 2), 'utf8');
  } catch (err) {
    console.error('[ERROR] Gagal menyimpan state.json:', err.message);
  }
}

const persisted = loadPersistedConfig();

const state = {
  sensor_value: 4095,
  threshold: persisted.threshold,
  manual_alarm: persisted.manual_alarm,
  esp_alarm_active: false,
  alarm_active: persisted.manual_alarm === 1,
  last_seen_ms: null,
  last_control_ms: 0,
  last_source: 'none',
  history: [],
  logs: [
    {
      time: formatTime(),
      level: 'info',
      message: 'Backend Node.js siap menerima sinkronisasi ESP32'
    }
  ]
};

function addLog(level, message) {
  state.logs.unshift({
    time: formatTime(),
    level,
    message
  });
  if (state.logs.length > MAX_LOGS) {
    state.logs.length = MAX_LOGS;
  }
}

function pushHistory(nowMs) {
  state.history.push({
    t: nowMs,
    value: state.sensor_value,
    threshold: state.threshold,
    alarm: state.alarm_active
  });
  if (state.history.length > MAX_HISTORY) {
    state.history.shift();
  }
}

function isDeviceOnline(nowMs = Date.now()) {
  return state.last_seen_ms !== null && (nowMs - state.last_seen_ms) < DEVICE_ONLINE_TIMEOUT_MS;
}

function computeAlarmActive(nowMs = Date.now()) {
  const computed = state.manual_alarm === 1 || state.sensor_value < state.threshold;
  if (nowMs - state.last_control_ms <= CONTROL_GUARD_MS) {
    return computed;
  }
  if (isDeviceOnline(nowMs)) {
    return Boolean(state.esp_alarm_active);
  }
  return computed;
}

function buildStatusPayload() {
  const nowMs = Date.now();
  const online = isDeviceOnline(nowMs);
  state.alarm_active = computeAlarmActive(nowMs);

  return {
    sensor_value: state.sensor_value,
    threshold: state.threshold,
    manual_alarm: state.manual_alarm,
    alarm_active: state.alarm_active,
    esp_alarm_active: state.esp_alarm_active,
    danger_by_sensor: state.sensor_value < state.threshold,
    device_online: online,
    last_seen: state.last_seen_ms ? new Date(state.last_seen_ms).toISOString() : null,
    last_seen_ago_ms: state.last_seen_ms ? Math.max(0, nowMs - state.last_seen_ms) : null,
    last_source: state.last_source,
    history: state.history,
    logs: state.logs,
    server_urls: getLocalIPv4s(),
    server_time: new Date(nowMs).toISOString()
  };
}

/**
 * Process incoming sensor telemetry from ESP32 or simulator.
 */
function handleSensorIngest(sensorValue, espAlarmActive, source) {
  const nowMs = Date.now();
  const prevOnline = isDeviceOnline(nowMs);
  const prevDanger = state.sensor_value < state.threshold;
  const prevAlarm = state.alarm_active;
  const prevSource = state.last_source;

  state.sensor_value = clampInt(sensorValue, 0, 4095, state.sensor_value);
  state.esp_alarm_active = Boolean(espAlarmActive);
  state.last_seen_ms = nowMs;
  state.last_source = source;
  state.alarm_active = computeAlarmActive(nowMs);

  const nowDanger = state.sensor_value < state.threshold;

  if (!prevOnline || prevSource !== source) {
    addLog(
      'success',
      source === 'esp32'
        ? 'ESP32 terhubung dan mulai mengirim data sensor'
        : 'Mode simulasi sensor diaktifkan dari dashboard'
    );
  }

  if (nowDanger !== prevDanger) {
    if (nowDanger) {
      addLog(
        'danger',
        `Api terdeteksi! Nilai sensor ${state.sensor_value} < threshold ${state.threshold}`
      );
    } else {
      addLog(
        'success',
        `Kondisi sensor kembali aman (${state.sensor_value} >= ${state.threshold})`
      );
    }
  } else if (state.alarm_active !== prevAlarm) {
    addLog(
      state.alarm_active ? 'warning' : 'info',
      state.alarm_active ? 'Alarm aktif (Buzzer & LED ON)' : 'Alarm nonaktif (Buzzer & LED OFF)'
    );
  }

  pushHistory(nowMs);
}

// Endpoint utama untuk komunikasi HTTP POST dari ESP32 Arduino IDE
app.post('/api/iot/sync', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.sensor_value === undefined && body.alarm_active === undefined) {
    return res.status(400).json({ error: 'Payload sensor_value diperlukan' });
  }

  const incomingVal = clampInt(body.sensor_value, 0, 4095, state.sensor_value);
  const incomingAlarm = Boolean(body.alarm_active);
  handleSensorIngest(incomingVal, incomingAlarm, 'esp32');

  // Respons JSON kompak tanpa spasi agar kompatibel 100% dengan indexOf() di ESP32
  res
    .type('application/json')
    .send(JSON.stringify({ threshold: state.threshold, manual_alarm: state.manual_alarm }));
});

// Endpoint status lengkap untuk PHP SSR & polling dashboard
app.get('/api/status', (_req, res) => {
  res.json(buildStatusPayload());
});

// Endpoint kontrol threshold & manual alarm dari dashboard
app.post('/api/control', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const nowMs = Date.now();
  let changed = false;

  if (body.threshold !== undefined) {
    const nextThreshold = clampInt(body.threshold, 0, 4095, state.threshold);
    if (nextThreshold !== state.threshold) {
      state.threshold = nextThreshold;
      changed = true;
      addLog('info', `Threshold diubah ke ${state.threshold}`);
    }
  }

  if (body.manual_alarm !== undefined) {
    const nextManual = normalizeManualAlarm(body.manual_alarm, state.manual_alarm);
    if (nextManual !== state.manual_alarm) {
      state.manual_alarm = nextManual;
      changed = true;
      addLog(
        nextManual === 1 ? 'warning' : 'info',
        nextManual === 1
          ? 'Tombol Alarm Manual diaktifkan (ON)'
          : 'Tombol Alarm Manual dimatikan (Mode Otomatis)'
      );
    }
  }

  state.last_control_ms = nowMs;
  state.alarm_active = computeAlarmActive(nowMs);

  if (changed) {
    savePersistedConfig();
  }

  res.json(buildStatusPayload());
});

// Endpoint simulasi nilai sensor untuk uji coba tanpa hardware ESP32
app.post('/api/simulate', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (body.sensor_value === undefined) {
    return res.status(400).json({ error: 'Payload sensor_value diperlukan' });
  }

  const simVal = clampInt(body.sensor_value, 0, 4095, state.sensor_value);
  const simAlarm = state.manual_alarm === 1 || simVal < state.threshold;
  handleSensorIngest(simVal, simAlarm, 'simulation');

  res.json(buildStatusPayload());
});

// Endpoint membersihkan log aktivitas
app.post('/api/logs/clear', (_req, res) => {
  state.logs = [];
  addLog('info', 'Log aktivitas dibersihkan');
  res.json(buildStatusPayload());
});

app.use((err, _req, res, _next) => {
  console.error('[ERROR]', err.message);
  res.status(400).json({ error: 'Format request JSON tidak valid' });
});

app.listen(PORT, HOST, () => {
  console.log('==================================================');
  console.log(`FlameGuard IoT Node.js Backend berjalan di port ${PORT}`);
  console.log('Endpoint ESP32 (SERVER_URL):');
  for (const url of getLocalIPv4s()) {
    console.log(`  -> ${url}`);
  }
  console.log('==================================================');
});
