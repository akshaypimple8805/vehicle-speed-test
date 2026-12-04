(() => {
  "use strict";

  const UNIT_CONFIG = {
    kmh: { label: "km/h", factor: 3.6, scales: [160, 240, 320], distLabel: "km", distFactor: 0.001 },
    mph: { label: "mph", factor: 2.23693629, scales: [100, 160, 220], distLabel: "mi", distFactor: 0.000621371 },
    ms: { label: "m/s", factor: 1, scales: [50, 80, 120], distLabel: "m", distFactor: 1 },
    knots: { label: "knots", factor: 1.94384449, scales: [80, 140, 200], distLabel: "nm", distFactor: 0.000539957 }
  };

  const STORAGE_KEY_TRIPS = "speedmeter_trips_v1";
  const STORAGE_KEY_UNIT = "speedmeter_unit_v1";
  const STORAGE_KEY_LIMIT = "speedmeter_limit_v1";
  const STORAGE_KEY_DISPLAY = "vst_display_v1";

  const TEXT = Object.assign(
    {
      gpsReady: "GPS Ready",
      gpsSearching: "Searching GPS...",
      gpsGood: "GPS ±{m}m",
      gpsWeak: "Weak ±{m}m",
      gpsStale: "Tunnel / Weak Signal",
      gpsDenied: "GPS Permission Denied",
      gpsUnsupported: "GPS Not Supported",
      demoMode: "Demo Simulation",
      startGps: "Start Live GPS",
      runningGps: "Tracking Live",
      pause: "Pause",
      resume: "Resume",
      errDenied: "Location permission was denied. Enable Precise Location in browser settings or try Demo Drive.",
      errUnavailable: "GPS signal unavailable indoors. Move near a window/outdoors or try Demo Drive.",
      errTimeout: "GPS satellite lock timed out. Retrying automatically...",
      errUnsupported: "Your browser does not support Geolocation API. Use Demo Drive to preview the tool.",
      flipVertical: "Flip: Vertical",
      flipHorizontal: "Flip: Horizontal",
      noTripsYet: "No real GPS trips saved yet. Start Live GPS and tap Stop & Card to save ride stats locally."
    },
    window.SPEEDMETER_I18N || {}
  );

  const $ = (id) => document.getElementById(id);

  const dom = {
    cockpit: $("cockpitSection"),
    gpsPill: $("gpsPill"),
    gpsPillText: $("gpsPillText"),
    statusAlert: $("statusAlert"),
    statusAlertText: $("statusAlertText"),
    dismissAlertBtn: $("dismissAlertBtn"),
    soundToggleBtn: $("soundToggleBtn"),
    soundOnIcon: $("soundOnIcon"),
    soundOffIcon: $("soundOffIcon"),
    demoBadge: $("demoBadge"),
    wakeBadge: $("wakeBadge"),
    gaugeTrack: $("gaugeTrack"),
    gaugeProgress: $("gaugeProgress"),
    gaugeTicks: $("gaugeTicks"),
    gaugeNeedleGroup: $("gaugeNeedleGroup"),
    speedValue: $("speedValue"),
    speedUnitLabel: $("speedUnitLabel"),
    digitalSpeedValue: $("digitalSpeedValue"),
    digitalUnitLabel: $("digitalUnitLabel"),
    digitalBarFill: $("digitalBarFill"),
    accel60Val: $("accel60Val"),
    accel100Val: $("accel100Val"),
    headingVal: $("headingVal"),
    altitudeVal: $("altitudeVal"),
    startBtn: $("startBtn"),
    startBtnText: $("startBtnText"),
    pauseBtn: $("pauseBtn"),
    stopSaveBtn: $("stopSaveBtn"),
    hudBtn: $("hudBtn"),
    demoBtn: $("demoBtn"),
    hudBanner: $("hudBanner"),
    hudFlipAxisBtn: $("hudFlipAxisBtn"),
    exitHudBtn: $("exitHudBtn"),
    maxSpeedVal: $("maxSpeedVal"),
    avgSpeedVal: $("avgSpeedVal"),
    distanceVal: $("distanceVal"),
    durationVal: $("durationVal"),
    accuracyVal: $("accuracyVal"),
    speedLimitSelect: $("speedLimitSelect"),
    customLimitInput: $("customLimitInput"),
    historyList: $("historyList"),
    clearHistoryBtn: $("clearHistoryBtn"),
    tripModal: $("tripModal"),
    tripCardCanvas: $("tripCardCanvas"),
    closeModalBtn: $("closeModalBtn"),
    shareCardBtn: $("shareCardBtn"),
    downloadCardBtn: $("downloadCardBtn"),
    newTripBtn: $("newTripBtn")
  };

  if (!dom.cockpit) return;

  const state = {
    mode: "idle", // idle | live | demo
    paused: false,
    displayMode: localStorage.getItem(STORAGE_KEY_DISPLAY) || "analog",
    unit: localStorage.getItem(STORAGE_KEY_UNIT) || "kmh",
    limitKmh: Number(localStorage.getItem(STORAGE_KEY_LIMIT) || 80),
    soundEnabled: true,
    hudActive: false,
    hudFlip: "vertical",
    prevTheme: "night",
    watchId: null,
    demoTimer: null,
    watchdogTimer: null,
    rafId: null,
    wakeLock: null,
    audioCtx: null,
    lastBeepAt: 0,
    targetMps: 0,
    displayMps: 0,
    maxMps: 0,
    distanceMeters: 0,
    movingSeconds: 0,
    movingDistanceMeters: 0,
    elapsedMs: 0,
    lastTickAt: 0,
    lastFixAt: 0,
    lastPoint: null,
    zeroStreak: 0,
    currentScale: 160,
    launchState: "armed", // armed | running | done
    launchStartAt: 0,
    timeTo60: null,
    timeTo100: null,
    headingDeg: null,
    altitudeM: null,
    accuracyM: null
  };

  const GAUGE_CX = 180;
  const GAUGE_CY = 175;
  const GAUGE_R = 132;
  const START_ANGLE = 150; // degrees (bottom-left)
  const SWEEP_ANGLE = 240; // degrees (ends at 390 -> bottom-right)

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function describeArc(cx, cy, r, startDeg, endDeg) {
    const start = polarToCartesian(cx, cy, r, startDeg);
    const end = polarToCartesian(cx, cy, r, endDeg);
    const largeArcFlag = endDeg - startDeg <= 180 ? "0" : "1";
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  }

  function buildGaugeDial(maxScale) {
    state.currentScale = maxScale;
    dom.gaugeTrack.setAttribute("d", describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, START_ANGLE, START_ANGLE + SWEEP_ANGLE));

    const majorSteps = 8;
    const minorPerMajor = 2;
    const totalTicks = majorSteps * minorPerMajor;
    let html = "";

    for (let i = 0; i <= totalTicks; i++) {
      const ratio = i / totalTicks;
      const angle = START_ANGLE + ratio * SWEEP_ANGLE;
      const isMajor = i % minorPerMajor === 0;
      const innerR = isMajor ? GAUGE_R - 22 : GAUGE_R - 14;
      const outerR = GAUGE_R - 8;
      const p1 = polarToCartesian(GAUGE_CX, GAUGE_CY, innerR, angle);
      const p2 = polarToCartesian(GAUGE_CX, GAUGE_CY, outerR, angle);

      html += `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" class="tick-line" stroke-width="${isMajor ? 2.2 : 1.2}" opacity="${isMajor ? 0.9 : 0.45}"/>`;

      if (isMajor) {
        const labelR = GAUGE_R - 36;
        const lp = polarToCartesian(GAUGE_CX, GAUGE_CY, labelR, angle);
        const val = Math.round(ratio * maxScale);
        html += `<text x="${lp.x.toFixed(1)}" y="${lp.y.toFixed(1)}" class="tick-label">${val}</text>`;
      }
    }
    dom.gaugeTicks.innerHTML = html;
  }

  function pickScale(convertedSpeed) {
    const scales = UNIT_CONFIG[state.unit].scales;
    for (let i = 0; i < scales.length; i++) {
      if (convertedSpeed <= scales[i] * 0.96) return scales[i];
    }
    return scales[scales.length - 1];
  }

  function convertSpeed(mps) {
    return mps * UNIT_CONFIG[state.unit].factor;
  }

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
  }

  function compassDirection(deg) {
    if (typeof deg !== "number" || Number.isNaN(deg)) return "--";
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    return `${dirs[Math.round(deg / 45) % 8]} ${Math.round(deg)}°`;
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function setGpsPill(pillState, message) {
    dom.gpsPill.dataset.state = pillState;
    dom.gpsPillText.textContent = message;
  }

  function showAlert(msg) {
    dom.statusAlertText.textContent = msg;
    dom.statusAlert.hidden = false;
  }

  function hideAlert() {
    dom.statusAlert.hidden = true;
  }

  function triggerBeep() {
    if (!state.soundEnabled) return;
    const now = Date.now();
    if (now - state.lastBeepAt < 3000) return;
    state.lastBeepAt = now;

    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!state.audioCtx) state.audioCtx = new Ctx();
      if (state.audioCtx.state === "suspended") state.audioCtx.resume();

      const osc = state.audioCtx.createOscillator();
      const gain = state.audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, state.audioCtx.currentTime);
      gain.gain.setValueAtTime(0.08, state.audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, state.audioCtx.currentTime + 0.18);
      osc.connect(gain);
      gain.connect(state.audioCtx.destination);
      osc.start();
      osc.stop(state.audioCtx.currentTime + 0.19);
    } catch (_) {
      // Ignore Web Audio restrictions
    }
  }

  async function requestWakeLock() {
    if (!("wakeLock" in navigator)) return;
    try {
      state.wakeLock = await navigator.wakeLock.request("screen");
      dom.wakeBadge.hidden = false;
      state.wakeLock.addEventListener("release", () => {
        dom.wakeBadge.hidden = true;
      });
    } catch (_) {
      dom.wakeBadge.hidden = true;
    }
  }

  async function releaseWakeLock() {
    if (state.wakeLock) {
      try {
        await state.wakeLock.release();
      } catch (_) {}
      state.wakeLock = null;
    }
    dom.wakeBadge.hidden = true;
  }

  function updateAccelerationTimer(mps, nowMs) {
    const kmh = mps * 3.6;
    if (state.launchState === "armed") {
      if (kmh >= 3) {
        state.launchState = "running";
        state.launchStartAt = nowMs;
      }
    } else if (state.launchState === "running") {
      const dtSec = (nowMs - state.launchStartAt) / 1000;
      if (state.timeTo60 === null && kmh >= 60) {
        state.timeTo60 = dtSec;
      }
      if (state.timeTo100 === null && kmh >= 100) {
        state.timeTo100 = dtSec;
        state.launchState = "done";
      }
      if (kmh < 1.2 && dtSec > 2) {
        state.launchState = "armed";
      }
    } else if (state.launchState === "done" && kmh < 1.2) {
      state.launchState = "armed";
    }
  }

  function processSpeedSample(rawMps, accuracy, heading, altitude, nowMs, coords) {
    state.lastFixAt = nowMs;
    state.accuracyM = accuracy;
    if (typeof heading === "number" && !Number.isNaN(heading)) state.headingDeg = heading;
    if (typeof altitude === "number" && !Number.isNaN(altitude)) state.altitudeM = altitude;

    if (state.mode === "live") {
      if (accuracy > 45) {
        setGpsPill("weak", TEXT.gpsWeak.replace("{m}", Math.round(accuracy)));
        renderStats();
        return;
      }
      setGpsPill("good", TEXT.gpsGood.replace("{m}", Math.round(accuracy)));
    }

    let speedMps = typeof rawMps === "number" && !Number.isNaN(rawMps) && rawMps >= 0 ? rawMps : null;

    if (coords && state.lastPoint) {
      const dt = (nowMs - state.lastPoint.t) / 1000;
      const dist = haversineMeters(state.lastPoint.lat, state.lastPoint.lon, coords.latitude, coords.longitude);
      const minMove = Math.max(2.5, accuracy * 0.35);

      if (dt > 0.2 && dist / dt < 140) {
        if (speedMps === null && dt >= 0.5 && dt <= 6 && accuracy <= 25) {
          speedMps = dist >= minMove ? dist / dt : 0;
        }
        if (dist >= minMove && !state.paused) {
          state.distanceMeters += dist;
          if (speedMps !== null && speedMps >= 0.8) {
            state.movingDistanceMeters += dist;
          }
        }
      }
    }

    if (coords && accuracy <= 35) {
      state.lastPoint = { lat: coords.latitude, lon: coords.longitude, t: nowMs };
    }

    if (speedMps === null) speedMps = 0;

    // Stationary GPS drift deadband
    if (speedMps < 0.45 && (accuracy > 8 || speedMps === 0)) {
      state.zeroStreak += 1;
      speedMps = 0;
    } else {
      state.zeroStreak = 0;
    }

    if (!state.paused) {
      if (state.lastTickAt > 0) {
        const dtMs = Math.min(4000, nowMs - state.lastTickAt);
        state.elapsedMs += dtMs;
        if (speedMps >= 0.8) state.movingSeconds += dtMs / 1000;
      }
      state.lastTickAt = nowMs;

      if (speedMps > state.maxMps) state.maxMps = speedMps;
      updateAccelerationTimer(speedMps, nowMs);
    }

    state.targetMps = speedMps;
    renderStats();
  }

  function renderStats() {
    const unitCfg = UNIT_CONFIG[state.unit];
    const maxConv = Math.round(convertSpeed(state.maxMps));
    const avgMps = state.movingSeconds > 1 ? state.movingDistanceMeters / state.movingSeconds : 0;
    const avgConv = Math.round(convertSpeed(avgMps));
    const distConv = state.distanceMeters * unitCfg.distFactor;

    dom.maxSpeedVal.innerHTML = `${maxConv} <small class="unit-inline">${unitCfg.label}</small>`;
    dom.avgSpeedVal.innerHTML = `${avgConv} <small class="unit-inline">${unitCfg.label}</small>`;
    dom.distanceVal.innerHTML = `${distConv.toFixed(2)} <small>${unitCfg.distLabel}</small>`;
    dom.durationVal.textContent = formatDuration(state.elapsedMs);
    dom.accuracyVal.textContent = state.accuracyM !== null ? `±${Math.round(state.accuracyM)} m` : "--";
    dom.headingVal.textContent = compassDirection(state.headingDeg);
    dom.altitudeVal.textContent = state.altitudeM !== null ? `${Math.round(state.altitudeM)} m` : "--";
    dom.accel60Val.textContent = state.timeTo60 !== null ? `${state.timeTo60.toFixed(1)}s` : "--";
    dom.accel100Val.textContent = state.timeTo100 !== null ? `${state.timeTo100.toFixed(1)}s` : "--";
    dom.speedUnitLabel.textContent = unitCfg.label;
    if (dom.digitalUnitLabel) dom.digitalUnitLabel.textContent = unitCfg.label;
  }

  function ensureAnimationRunning() {
    if (state.rafId === null) {
      state.rafId = requestAnimationFrame(animationTick);
    }
  }

  function animationTick() {
    if (state.zeroStreak >= 2 || state.targetMps === 0) {
      state.displayMps += (0 - state.displayMps) * 0.38;
      if (state.displayMps < 0.05) state.displayMps = 0;
    } else {
      const alpha = state.targetMps < state.displayMps ? 0.42 : 0.28;
      state.displayMps += (state.targetMps - state.displayMps) * alpha;
    }

    const shownVal = convertSpeed(state.displayMps);
    const neededScale = pickScale(shownVal);
    if (neededScale !== state.currentScale) {
      buildGaugeDial(neededScale);
    }

    const clampedRatio = Math.max(0, Math.min(1, shownVal / state.currentScale));
    const rounded = Math.round(shownVal);

    if (state.displayMode === "analog") {
      const progressEnd = START_ANGLE + Math.max(0.5, clampedRatio * SWEEP_ANGLE);
      dom.gaugeProgress.setAttribute("d", describeArc(GAUGE_CX, GAUGE_CY, GAUGE_R, START_ANGLE, progressEnd));
      const needleDeg = -120 + clampedRatio * SWEEP_ANGLE;
      dom.gaugeNeedleGroup.setAttribute("transform", `rotate(${needleDeg.toFixed(2)} ${GAUGE_CX} ${GAUGE_CY})`);
      dom.speedValue.textContent = rounded;
    } else {
      if (dom.digitalSpeedValue) dom.digitalSpeedValue.textContent = rounded;
      if (dom.digitalBarFill) dom.digitalBarFill.style.width = `${(clampedRatio * 100).toFixed(1)}%`;
    }

    const kmh = state.displayMps * 3.6;
    if (state.limitKmh > 0 && kmh > state.limitKmh && state.mode !== "idle" && !state.paused) {
      dom.cockpit.classList.add("overspeed");
      triggerBeep();
    } else {
      dom.cockpit.classList.remove("overspeed");
    }

    // Stop RAF loop cleanly when idle and settled at 0 so CPU stays 0%
    if (state.mode === "idle" && state.displayMps === 0) {
      state.rafId = null;
      return;
    }
    state.rafId = requestAnimationFrame(animationTick);
  }

  function resetTripMetrics() {
    state.targetMps = 0;
    state.displayMps = 0;
    state.maxMps = 0;
    state.distanceMeters = 0;
    state.movingSeconds = 0;
    state.movingDistanceMeters = 0;
    state.elapsedMs = 0;
    state.lastTickAt = 0;
    state.lastPoint = null;
    state.zeroStreak = 0;
    state.launchState = "armed";
    state.timeTo60 = null;
    state.timeTo100 = null;
    state.headingDeg = null;
    state.altitudeM = null;
    state.accuracyM = null;
    renderStats();
  }

  function stopAllTracking() {
    if (state.watchId !== null) {
      navigator.geolocation.clearWatch(state.watchId);
      state.watchId = null;
    }
    if (state.demoTimer) {
      clearInterval(state.demoTimer);
      state.demoTimer = null;
    }
    if (state.watchdogTimer) {
      clearInterval(state.watchdogTimer);
      state.watchdogTimer = null;
    }
    releaseWakeLock();
    state.mode = "idle";
    state.paused = false;
    state.targetMps = 0;
    dom.demoBadge.hidden = true;
    dom.startBtnText.textContent = TEXT.startGps;
    dom.startBtn.disabled = false;
    dom.pauseBtn.disabled = true;
    dom.pauseBtn.textContent = TEXT.pause;
    dom.stopSaveBtn.disabled = true;
    setGpsPill("idle", TEXT.gpsReady);
  }

  function startLiveGps() {
    if (!("geolocation" in navigator)) {
      showAlert(TEXT.errUnsupported);
      setGpsPill("error", TEXT.gpsUnsupported);
      return;
    }
    stopAllTracking();
    resetTripMetrics();
    hideAlert();

    state.mode = "live";
    state.lastTickAt = Date.now();
    state.lastFixAt = Date.now();
    dom.startBtnText.textContent = TEXT.runningGps;
    dom.startBtn.disabled = true;
    dom.pauseBtn.disabled = false;
    dom.stopSaveBtn.disabled = false;
    setGpsPill("searching", TEXT.gpsSearching);
    requestWakeLock();
    ensureAnimationRunning();

    state.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (state.paused) return;
        const c = pos.coords;
        processSpeedSample(c.speed, c.accuracy || 20, c.heading, c.altitude, Date.now(), c);
      },
      (err) => {
        if (err.code === 1) {
          showAlert(TEXT.errDenied);
          setGpsPill("error", TEXT.gpsDenied);
          stopAllTracking();
        } else if (err.code === 2) {
          showAlert(TEXT.errUnavailable);
          setGpsPill("weak", TEXT.gpsStale);
        } else if (err.code === 3) {
          showAlert(TEXT.errTimeout);
          setGpsPill("searching", TEXT.gpsSearching);
        }
      },
      { enableHighAccuracy: true, maximumAge: 500, timeout: 10000 }
    );

    state.watchdogTimer = setInterval(() => {
      if (state.mode === "live" && !state.paused && Date.now() - state.lastFixAt > 5500) {
        setGpsPill("weak", TEXT.gpsStale);
        state.targetMps = Math.max(0, state.targetMps * 0.5);
      }
    }, 2000);
  }

  function startDemoDrive() {
    stopAllTracking();
    resetTripMetrics();
    hideAlert();

    state.mode = "demo";
    state.lastTickAt = Date.now();
    dom.demoBadge.hidden = false;
    dom.pauseBtn.disabled = false;
    dom.stopSaveBtn.disabled = false;
    setGpsPill("demo", TEXT.demoMode);
    ensureAnimationRunning();

    let step = 0;
    const profileKmh = [
      0, 8, 22, 39, 58, 66, 79, 94, 105, 114, 118, 110, 96, 84, 72, 60, 48, 35, 18, 5, 0
    ];

    state.demoTimer = setInterval(() => {
      if (state.paused) return;
      const now = Date.now();
      const targetKmh = profileKmh[step % profileKmh.length];
      const mps = targetKmh / 3.6;
      state.distanceMeters += mps * 0.6;
      if (mps >= 0.8) state.movingDistanceMeters += mps * 0.6;
      processSpeedSample(mps, 4, (45 + step * 6) % 360, 560, now, null);
      step += 1;
    }, 600);
  }

  function togglePause() {
    if (state.mode === "idle") return;
    state.paused = !state.paused;
    dom.pauseBtn.textContent = state.paused ? TEXT.resume : TEXT.pause;
    if (!state.paused) state.lastTickAt = Date.now();
  }

  function saveTripToStorage() {
    if (state.mode !== "live" || state.distanceMeters < 10) return;
    try {
      const existing = JSON.parse(localStorage.getItem(STORAGE_KEY_TRIPS) || "[]");
      const avgMps = state.movingSeconds > 1 ? state.movingDistanceMeters / state.movingSeconds : 0;
      existing.unshift({
        ts: new Date().toISOString(),
        maxKmh: Math.round(state.maxMps * 3.6),
        avgKmh: Math.round(avgMps * 3.6),
        distKm: Number((state.distanceMeters / 1000).toFixed(2)),
        duration: formatDuration(state.elapsedMs),
        t60: state.timeTo60 ? Number(state.timeTo60.toFixed(1)) : null,
        t100: state.timeTo100 ? Number(state.timeTo100.toFixed(1)) : null
      });
      localStorage.setItem(STORAGE_KEY_TRIPS, JSON.stringify(existing.slice(0, 10)));
      renderHistory();
    } catch (_) {}
  }

  function renderHistory() {
    let trips = [];
    try {
      trips = JSON.parse(localStorage.getItem(STORAGE_KEY_TRIPS) || "[]");
    } catch (_) {}

    if (!trips.length) {
      dom.clearHistoryBtn.hidden = true;
      dom.historyList.innerHTML = "";
      const p = document.createElement("p");
      p.className = "empty-note";
      p.textContent = TEXT.noTripsYet;
      dom.historyList.appendChild(p);
      return;
    }

    dom.clearHistoryBtn.hidden = false;
    dom.historyList.innerHTML = trips
      .map((t) => {
        const dateStr = new Date(t.ts).toLocaleString();
        return `<div class="history-item">
          <span>${dateStr}</span>
          <div class="history-stats">
            <strong>Top: ${t.maxKmh} km/h</strong>
            <span>Avg: ${t.avgKmh} km/h</span>
            <span>Dist: ${t.distKm} km</span>
            <span>Time: ${t.duration}</span>
          </div>
        </div>`;
      })
      .join("");
  }

  function renderSummaryCard() {
    const ctx = dom.tripCardCanvas.getContext("2d");
    const w = 1080;
    const h = 1200;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, "#060b16");
    grad.addColorStop(1, "#0f1c36");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "rgba(34, 211, 238, 0.35)";
    ctx.lineWidth = 4;
    ctx.strokeRect(38, 38, w - 76, h - 76);

    ctx.fillStyle = "#22d3ee";
    ctx.font = "bold 40px system-ui, sans-serif";
    ctx.fillText("VEHICLE SPEED TEST • TRIP CARD", 86, 125);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "28px system-ui, sans-serif";
    ctx.fillText(
      `${new Date().toLocaleDateString()} • ${state.mode === "demo" ? "DEMO SIMULATION" : "LIVE GPS"}`,
      86,
      175
    );

    const unitCfg = UNIT_CONFIG[state.unit];
    const topVal = Math.round(convertSpeed(state.maxMps));
    const avgMps = state.movingSeconds > 1 ? state.movingDistanceMeters / state.movingSeconds : 0;
    const avgVal = Math.round(convertSpeed(avgMps));
    const distVal = (state.distanceMeters * unitCfg.distFactor).toFixed(2);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "800 180px system-ui, sans-serif";
    ctx.fillText(`${topVal}`, 86, 410);
    ctx.fillStyle = "#10b981";
    ctx.font = "bold 48px system-ui, sans-serif";
    ctx.fillText(`${unitCfg.label} TOP SPEED`, 86, 470);

    const rows = [
      ["Average Moving Speed", `${avgVal} ${unitCfg.label}`],
      ["Distance Covered", `${distVal} ${unitCfg.distLabel}`],
      ["Trip Duration", formatDuration(state.elapsedMs)],
      ["0–60 km/h", state.timeTo60 ? `${state.timeTo60.toFixed(1)} s` : "--"],
      ["0–100 km/h", state.timeTo100 ? `${state.timeTo100.toFixed(1)} s` : "--"]
    ];

    let y = 590;
    rows.forEach(([label, val]) => {
      ctx.fillStyle = "rgba(255,255,255,0.05)";
      ctx.fillRect(86, y - 55, w - 172, 86);
      ctx.fillStyle = "#94a3b8";
      ctx.font = "600 30px system-ui, sans-serif";
      ctx.fillText(label, 114, y);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "bold 36px system-ui, sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(val, w - 114, y);
      ctx.textAlign = "left";
      y += 106;
    });

    ctx.fillStyle = "#64748b";
    ctx.font = "600 28px system-ui, sans-serif";
    ctx.fillText("speed.maharashtraboardsolutions.net • 100% Free & Private", 86, 1125);
  }

  function stopAndShowCard() {
    const wasMode = state.mode;
    if (wasMode === "live") saveTripToStorage();
    renderSummaryCard();
    stopAllTracking();
    dom.tripModal.hidden = false;
    if (navigator.canShare) {
      dom.shareCardBtn.hidden = false;
    }
  }

  function toggleHud(enable) {
    state.hudActive = typeof enable === "boolean" ? enable : !state.hudActive;
    const html = document.documentElement;
    if (state.hudActive) {
      state.prevTheme = html.dataset.theme === "hud" ? "night" : html.dataset.theme || "night";
      html.dataset.theme = "hud";
      html.dataset.hudFlip = state.hudFlip;
      dom.hudBanner.hidden = false;
    } else {
      html.dataset.theme = state.prevTheme || "night";
      delete html.dataset.hudFlip;
      dom.hudBanner.hidden = true;
    }
  }

  // Display Mode (Analog vs Digital)
  dom.cockpit.dataset.display = state.displayMode;
  document.querySelectorAll(".mode-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.display === state.displayMode);
    btn.addEventListener("click", () => {
      state.displayMode = btn.dataset.display;
      localStorage.setItem(STORAGE_KEY_DISPLAY, state.displayMode);
      dom.cockpit.dataset.display = state.displayMode;
      document.querySelectorAll(".mode-btn").forEach((b) =>
        b.classList.toggle("active", b.dataset.display === state.displayMode)
      );
      ensureAnimationRunning();
    });
  });

  // Event Bindings
  document.querySelectorAll(".unit-btn").forEach((btn) => {
    if (btn.dataset.unit === state.unit) btn.classList.add("active");
    else btn.classList.remove("active");

    btn.addEventListener("click", () => {
      document.querySelectorAll(".unit-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.unit = btn.dataset.unit;
      localStorage.setItem(STORAGE_KEY_UNIT, state.unit);
      buildGaugeDial(pickScale(convertSpeed(state.displayMps)));
      renderStats();
    });
  });

  dom.startBtn.addEventListener("click", startLiveGps);
  dom.demoBtn.addEventListener("click", startDemoDrive);
  dom.pauseBtn.addEventListener("click", togglePause);
  dom.stopSaveBtn.addEventListener("click", stopAndShowCard);
  dom.hudBtn.addEventListener("click", () => toggleHud(true));
  dom.exitHudBtn.addEventListener("click", () => toggleHud(false));
  dom.hudFlipAxisBtn.addEventListener("click", () => {
    state.hudFlip = state.hudFlip === "vertical" ? "horizontal" : "vertical";
    document.documentElement.dataset.hudFlip = state.hudFlip;
    dom.hudFlipAxisBtn.textContent = state.hudFlip === "vertical" ? TEXT.flipVertical : TEXT.flipHorizontal;
  });

  dom.soundToggleBtn.addEventListener("click", () => {
    state.soundEnabled = !state.soundEnabled;
    dom.soundToggleBtn.setAttribute("aria-pressed", String(state.soundEnabled));
    dom.soundOnIcon.toggleAttribute("hidden", !state.soundEnabled);
    dom.soundOffIcon.toggleAttribute("hidden", state.soundEnabled);
  });

  dom.dismissAlertBtn.addEventListener("click", hideAlert);

  dom.speedLimitSelect.addEventListener("change", () => {
    const val = dom.speedLimitSelect.value;
    if (val === "custom") {
      dom.customLimitInput.hidden = false;
      dom.customLimitInput.focus();
    } else {
      dom.customLimitInput.hidden = true;
      state.limitKmh = Number(val);
      localStorage.setItem(STORAGE_KEY_LIMIT, String(state.limitKmh));
    }
  });

  dom.customLimitInput.addEventListener("input", () => {
    const val = Number(dom.customLimitInput.value);
    if (val >= 5 && val <= 400) {
      state.limitKmh = val;
      localStorage.setItem(STORAGE_KEY_LIMIT, String(val));
    }
  });

  dom.clearHistoryBtn.addEventListener("click", () => {
    localStorage.removeItem(STORAGE_KEY_TRIPS);
    renderHistory();
  });

  dom.closeModalBtn.addEventListener("click", () => (dom.tripModal.hidden = true));
  dom.newTripBtn.addEventListener("click", () => {
    dom.tripModal.hidden = true;
    resetTripMetrics();
  });

  dom.downloadCardBtn.addEventListener("click", () => {
    const a = document.createElement("a");
    a.download = `speedmeter-trip-${Date.now()}.png`;
    a.href = dom.tripCardCanvas.toDataURL("image/png");
    a.click();
  });

  dom.shareCardBtn.addEventListener("click", () => {
    dom.tripCardCanvas.toBlob(async (blob) => {
      if (!blob || !navigator.share) return;
      const file = new File([blob], "speedmeter-trip.png", { type: "image/png" });
      try {
        await navigator.share({ title: "My Vehicle Speed Trip Card", files: [file] });
      } catch (_) {}
    });
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.mode === "live") {
      requestWakeLock();
    }
  });

  // Restore saved speed limit UI
  const savedLimit = String(state.limitKmh);
  const hasPreset = Array.from(dom.speedLimitSelect.options).some((o) => o.value === savedLimit);
  if (hasPreset) {
    dom.speedLimitSelect.value = savedLimit;
  } else {
    dom.speedLimitSelect.value = "custom";
    dom.customLimitInput.hidden = false;
    dom.customLimitInput.value = savedLimit;
  }

  buildGaugeDial(UNIT_CONFIG[state.unit].scales[0]);
  renderStats();
  renderHistory();
  animationTick();
})();
