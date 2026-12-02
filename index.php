<?php
declare(strict_types=1);

const NODE_STATUS_URL = 'http://127.0.0.1:3000/api/status';

$defaultState = [
    'sensor_value' => 4095,
    'threshold' => 2000,
    'manual_alarm' => 0,
    'alarm_active' => false,
    'esp_alarm_active' => false,
    'danger_by_sensor' => false,
    'device_online' => false,
    'last_seen' => null,
    'last_seen_ago_ms' => null,
    'last_source' => 'none',
    'history' => [],
    'logs' => [
        [
            'time' => date('H:i:s'),
            'level' => 'warning',
            'message' => 'Menunggu koneksi Node.js (port 3000)...'
        ]
    ],
    'server_urls' => ['http://127.0.0.1:3000/api/iot/sync'],
    'server_time' => date('c'),
];

$nodeOnline = false;
$initialState = $defaultState;

$ctx = stream_context_create([
    'http' => [
        'method' => 'GET',
        'header' => "Accept: application/json\r\nConnection: close\r\n",
        'timeout' => 1.5,
        'ignore_errors' => true,
    ],
]);

$raw = @file_get_contents(NODE_STATUS_URL, false, $ctx);
if ($raw !== false) {
    $decoded = json_decode($raw, true);
    if (is_array($decoded) && isset($decoded['sensor_value'])) {
        $initialState = array_merge($defaultState, $decoded);
        $nodeOnline = true;
    }
}

$sensorVal = (int)($initialState['sensor_value'] ?? 4095);
$thresholdVal = (int)($initialState['threshold'] ?? 2000);
$manualAlarm = (int)($initialState['manual_alarm'] ?? 0);
$alarmActive = (bool)($initialState['alarm_active'] ?? false);
$deviceOnline = (bool)($initialState['device_online'] ?? false);
$lastSource = (string)($initialState['last_source'] ?? 'none');
$serverUrls = is_array($initialState['server_urls'] ?? null) && count($initialState['server_urls']) > 0
    ? $initialState['server_urls']
    : ['http://127.0.0.1:3000/api/iot/sync'];

$cssVer = @filemtime(__DIR__ . '/assets/style.css') ?: 2;
$jsVer = @filemtime(__DIR__ . '/assets/app.js') ?: 2;
?>
<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>FlameGuard</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=JetBrains+Mono:wght@500;600&family=Plus+Jakarta+Sans:wght@500;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="assets/style.css?v=<?= $cssVer ?>">
</head>
<body class="<?= $alarmActive ? 'is-alarm' : '' ?>">
  <div class="ambient-bg" aria-hidden="true">
    <span class="orb orb-1"></span>
    <span class="orb orb-2"></span>
    <span class="orb orb-3"></span>
  </div>

  <div class="app-shell">
    <header class="brand-header">
      <h1 class="brand-wordmark">Flame<span>Guard</span></h1>
    </header>

    <div id="node-offline-banner" class="glass-panel banner banner-warn <?= $nodeOnline ? 'hidden' : '' ?>">
      Backend Node.js offline — jalankan <code>npm start</code>
    </div>

    <div id="alarm-banner" class="glass-panel banner banner-danger <?= $alarmActive ? '' : 'hidden' ?>" role="alert">
      <div class="banner-danger-inner">
        <span class="pulse-ring" aria-hidden="true"></span>
        <span id="alarm-banner-reason">
          <?= $manualAlarm === 1 ? 'Alarm manual aktif' : 'Nilai sensor di bawah threshold' ?>
        </span>
      </div>
    </div>

    <main class="dashboard-grid">
      <!-- Threshold -->
      <section class="glass-panel card card-threshold" aria-labelledby="title-threshold">
        <div class="card-header">
          <h2 id="title-threshold">Threshold</h2>
          <span class="chip">0–4095</span>
        </div>

        <div class="knob-wrapper">
          <svg id="threshold-knob" class="knob-svg" viewBox="0 0 220 220" tabindex="0" role="slider"
               aria-label="Threshold" aria-valuemin="0" aria-valuemax="4095" aria-valuenow="<?= $thresholdVal ?>">
            <defs>
              <linearGradient id="knobArcGrad" x1="0%" y1="100%" x2="100%" y2="0%">
                <stop offset="0%" stop-color="#e0f2fe"/>
                <stop offset="100%" stop-color="#38bdf8"/>
              </linearGradient>
              <radialGradient id="knobBodyGrad" cx="50%" cy="28%" r="72%">
                <stop offset="0%" stop-color="rgba(255,255,255,0.12)"/>
                <stop offset="100%" stop-color="rgba(12,18,30,0.65)"/>
              </radialGradient>
            </defs>
            <circle cx="110" cy="110" r="95" class="knob-outer-ring"/>
            <path id="knob-track" class="knob-track" fill="none" stroke-linecap="round"/>
            <path id="knob-progress" class="knob-progress" fill="none" stroke="url(#knobArcGrad)" stroke-linecap="round"/>
            <circle cx="110" cy="110" r="65" fill="url(#knobBodyGrad)" class="knob-center-plate"/>
            <circle id="knob-dot" cx="110" cy="58" r="4.5" class="knob-dot"/>
            <text x="110" y="114" text-anchor="middle" class="knob-value" id="knob-display-value"><?= $thresholdVal ?></text>
            <text x="110" y="135" text-anchor="middle" class="knob-unit">BATAS</text>
          </svg>
        </div>

        <div class="control-stack">
          <div class="slider-row">
            <input id="threshold-slider" type="range" min="0" max="4095" step="1" value="<?= $thresholdVal ?>" aria-label="Slider Threshold">
            <input id="threshold-input" type="number" min="0" max="4095" step="1" value="<?= $thresholdVal ?>" aria-label="Nilai Threshold">
          </div>
          <div class="preset-row">
            <button type="button" class="btn-chip" data-preset="1000">1000</button>
            <button type="button" class="btn-chip" data-preset="2000">2000</button>
            <button type="button" class="btn-chip" data-preset="3000">3000</button>
          </div>
        </div>
      </section>

      <!-- Sensor -->
      <section class="glass-panel card card-sensor" aria-labelledby="title-sensor">
        <div class="card-header">
          <h2 id="title-sensor">Sensor</h2>
          <span id="sensor-source-chip" class="chip"><?= $deviceOnline ? ($lastSource === 'simulation' ? 'Simulasi' : 'ESP32') : 'Standby' ?></span>
        </div>

        <div class="gauge-wrapper">
          <svg id="sensor-gauge" class="gauge-svg" viewBox="0 0 240 240" aria-label="Gauge Sensor">
            <circle cx="120" cy="120" r="105" class="gauge-bezel"/>
            <circle cx="120" cy="120" r="57" class="gauge-core"/>
            <g id="gauge-segments"></g>
            <g id="gauge-threshold-marker"></g>
            <text x="120" y="116" text-anchor="middle" class="gauge-value" id="sensor-display-value"><?= $sensorVal ?></text>
            <text x="120" y="138" text-anchor="middle" class="gauge-unit" id="sensor-status-label">
              <?= $sensorVal < $thresholdVal ? 'BAHAYA' : 'AMAN' ?>
            </text>
          </svg>
        </div>

        <div class="metrics-strip">
          <div class="metric-cell">
            <span class="metric-label">Status</span>
            <strong id="metric-fire-status" class="metric-val"><?= $sensorVal < $thresholdVal ? 'BAHAYA' : 'AMAN' ?></strong>
          </div>
          <div class="metric-cell">
            <span class="metric-label">Selisih</span>
            <strong id="metric-delta" class="metric-val"><?= ($sensorVal - $thresholdVal >= 0 ? '+' : '') . ($sensorVal - $thresholdVal) ?></strong>
          </div>
          <div class="metric-cell">
            <span class="metric-label">Sync</span>
            <strong id="metric-last-seen" class="metric-val">—</strong>
          </div>
        </div>
      </section>

      <!-- Alarm -->
      <section class="glass-panel card card-alarm" aria-labelledby="title-alarm">
        <div class="card-header">
          <h2 id="title-alarm">Alarm</h2>
          <span id="alarm-mode-chip" class="chip"><?= $manualAlarm === 1 ? 'Manual' : 'Otomatis' ?></span>
        </div>

        <div class="switch-stage">
          <button id="alarm-switch-btn" type="button"
                  class="round-switch <?= $manualAlarm === 1 ? 'is-on' : '' ?>"
                  aria-pressed="<?= $manualAlarm === 1 ? 'true' : 'false' ?>"
                  aria-label="Toggle Manual Alarm">
            <span class="switch-ring"></span>
            <span class="switch-cap">
              <span class="switch-mark-on">I</span>
              <span class="switch-divider"></span>
              <span class="switch-mark-off">0</span>
            </span>
          </button>
          <div class="switch-caption">
            <strong id="manual-state-text"><?= $manualAlarm === 1 ? 'Manual ON' : 'Mode Otomatis' ?></strong>
          </div>
        </div>

        <div class="hw-pill">
          <span id="virtual-led" class="virtual-led <?= $alarmActive ? 'is-lit' : '' ?>" aria-hidden="true"></span>
          <span class="hw-label">LED &amp; Buzzer</span>
          <strong id="hw-state-desc" class="hw-state"><?= $alarmActive ? 'Menyala' : 'Mati' ?></strong>
        </div>
      </section>
    </main>

    <section class="secondary-grid">
      <!-- Grafik -->
      <section class="glass-panel card card-chart" aria-labelledby="title-chart">
        <div class="card-header">
          <h2 id="title-chart">Grafik</h2>
          <div class="chart-legend">
            <span class="legend-item"><i class="swatch swatch-sensor"></i>Sensor</span>
            <span class="legend-item"><i class="swatch swatch-thresh"></i>Threshold</span>
          </div>
        </div>
        <div class="chart-box">
          <canvas id="sensor-chart" height="230"></canvas>
        </div>
      </section>

      <!-- Aktivitas -->
      <section class="glass-panel card card-ops" aria-labelledby="title-ops">
        <div class="card-header">
          <h2 id="title-ops">Aktivitas</h2>
          <button id="clear-logs-btn" type="button" class="btn-link">Bersihkan</button>
        </div>

        <ul id="log-list" class="log-list">
          <?php foreach (($initialState['logs'] ?? []) as $log): ?>
            <li class="log-item log-<?= htmlspecialchars((string)($log['level'] ?? 'info'), ENT_QUOTES, 'UTF-8') ?>">
              <span class="log-dot" aria-hidden="true"></span>
              <span class="log-time"><?= htmlspecialchars((string)($log['time'] ?? ''), ENT_QUOTES, 'UTF-8') ?></span>
              <span class="log-msg"><?= htmlspecialchars((string)($log['message'] ?? ''), ENT_QUOTES, 'UTF-8') ?></span>
            </li>
          <?php endforeach; ?>
        </ul>

        <details class="glass-drawer">
          <summary>Simulasi &amp; Endpoint</summary>
          <div class="drawer-body">
            <div class="endpoint-row">
              <select id="server-url-select" aria-label="Endpoint Server">
                <?php foreach ($serverUrls as $url): ?>
                  <option value="<?= htmlspecialchars($url, ENT_QUOTES, 'UTF-8') ?>"><?= htmlspecialchars($url, ENT_QUOTES, 'UTF-8') ?></option>
                <?php endforeach; ?>
              </select>
              <button id="copy-url-btn" type="button" class="btn-glass">Salin</button>
            </div>

            <div class="sim-controls">
              <button type="button" class="btn-glass" data-sim="4095">4095</button>
              <button type="button" class="btn-glass" data-sim="2200">2200</button>
              <button type="button" class="btn-glass btn-glass-danger" data-sim="800">800</button>
            </div>

            <div class="slider-row">
              <input id="sim-slider" type="range" min="0" max="4095" step="1" value="800" aria-label="Slider Simulasi">
              <span id="sim-preview-val" class="chip">800</span>
              <button id="sim-send-btn" type="button" class="btn-glass btn-glass-accent">Uji</button>
            </div>
          </div>
        </details>
      </section>
    </section>
  </div>

  <script>
    window.__INITIAL_STATE__ = <?= json_encode($initialState, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) ?>;
    window.__NODE_ONLINE__ = <?= $nodeOnline ? 'true' : 'false' ?>;
  </script>
  <script src="assets/app.js?v=<?= $jsVer ?>"></script>
</body>
</html>
