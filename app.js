(function () {
  'use strict';

  const PD = window.PitchDetector;

  // --- DOM Elements ---
  const canvasContainer = document.getElementById('canvas-container');
  const canvas = document.getElementById('pitch-canvas');
  const ctx = canvas.getContext('2d');

  const micSelect = document.getElementById('mic-select');
  const rangeSelect = document.getElementById('range-select');
  const scaleRootSelect = document.getElementById('scale-root-select');
  const scaleTypeSelect = document.getElementById('scale-type-select');
  const scalePillWrap = scaleTypeSelect.closest('.pill-scale-wrap');

  const noticeBanner = document.getElementById('notice-banner');
  const noticeText = document.getElementById('notice-text');
  const noticeDismiss = document.getElementById('notice-dismiss');

  const listeningTimeEl = document.getElementById('listening-time');
  const autoScrollToggle = document.getElementById('auto-scroll-toggle');

  const noteDisplay = document.getElementById('note-display');
  const solfegeDisplay = document.getElementById('solfege-display');
  const freqDisplay = document.getElementById('freq-display');
  const tuningStatus = document.getElementById('tuning-status');
  const tuningBarFill = document.getElementById('tuning-bar-fill');
  const stabilityStatus = document.getElementById('stability-status');

  const clearBtn = document.getElementById('clear-btn');
  const toggleBtn = document.getElementById('toggle-btn');
  const toggleBtnLabel = document.getElementById('toggle-btn-label');
  const toggleIconPlay = document.getElementById('toggle-icon-play');
  const toggleIconPause = document.getElementById('toggle-icon-pause');

  // Settings modal elements
  const settingsBtn = document.getElementById('settings-btn');
  const settingsModal = document.getElementById('settings-modal');
  const settingsClose = document.getElementById('settings-close');
  const a4Slider = document.getElementById('a4-slider');
  const a4Input = document.getElementById('a4-input');
  const a4Reset = document.getElementById('a4-reset');
  const gateSlider = document.getElementById('gate-slider');
  const gateValue = document.getElementById('gate-value');
  const windowSelect = document.getElementById('window-select');
  const spanSelect = document.getElementById('span-select');

  // --- Application State ---
  const state = {
    isRunning: false,
    a4Freq: 440.0,
    rangeKey: 'everything',
    scaleRoot: 0, // 0 = C
    scaleType: 'none',
    rmsThreshold: Math.pow(10, -48 / 20), // -48 dB (~0.004 RMS)
    windowSec: 12,
    visibleSemitones: 15,
    autoScroll: true, // Vertical auto-scroll; horizontal timeline always scrolls while running

    // Timeline & Viewport
    elapsedSec: 0,
    lastFrameTime: 0,
    viewStartSec: 0,
    viewCenterMidi: 65.5,
    targetCenterMidi: 65.5,

    // Recorded pitch points: { t, midi, freq } (midi: null means unvoiced gap)
    points: [],
    recentMidis: [],
    lastVoicedInfo: null,
    lastVoicedAt: 0,
    lastStableFreq: null,
    pendingOctaveJump: { count: 0, midis: [] },
    autoScrollEdge: { dir: 0, sinceMs: 0, samples: [] },

    // Audio nodes
    audioCtx: null,
    analyser: null,
    filterNode: null,
    mediaStream: null,
    sourceNode: null,
    audioBuffer: null,
    selectedDeviceId: '',

    // Canvas dimensions
    width: 0,
    height: 0,
    dpr: window.devicePixelRatio || 1,
  };

  const MAX_HISTORY_SEC = 300;
  const PLAYHEAD_ANCHOR = 0.85;
  const GUTTER_LEFT = 82;
  const GUTTER_RIGHT = 12;
  const GUTTER_TOP = 12;
  const GUTTER_BOTTOM = 22;
  const AUTO_SCROLL_DWELL_MS = 65;
  const AUTO_SCROLL_MIN_SAMPLES = 3;
  const AUTO_SCROLL_MIN_CLARITY = 0.76;

  // --- Helpers ---
  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function median(arr) {
    const sorted = arr.slice().sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  function resetAutoScrollEdge() {
    state.autoScrollEdge.dir = 0;
    state.autoScrollEdge.sinceMs = 0;
    state.autoScrollEdge.samples.length = 0;
  }

  function median3(a, b, c) {
    return [a, b, c].sort((x, y) => x - y)[1];
  }

  function showNotice(msg) {
    noticeText.textContent = msg;
    noticeBanner.classList.remove('hidden');
  }

  function hideNotice() {
    noticeBanner.classList.add('hidden');
  }

  function updateControls() {
    if (state.isRunning) {
      toggleBtnLabel.textContent = 'Pause';
      toggleIconPlay.classList.add('hidden');
      toggleIconPause.classList.remove('hidden');
    } else {
      toggleBtnLabel.textContent = state.elapsedSec > 0 ? 'Resume' : 'Start';
      toggleIconPlay.classList.remove('hidden');
      toggleIconPause.classList.add('hidden');
    }
  }

  function updateListeningTimer() {
    const secs = Math.floor(state.elapsedSec);
    listeningTimeEl.textContent = `${secs}s`;
  }

  function updateReadout(info, stabilityText) {
    if (!info) {
      noteDisplay.textContent = '—';
      noteDisplay.className = 'note-display muted';
      solfegeDisplay.textContent = '—';
      freqDisplay.textContent = '—';
      tuningStatus.innerHTML = '&nbsp;';
      tuningStatus.className = 'tuning-status';
      tuningBarFill.style.width = '0%';
      tuningBarFill.style.left = '0%';
      stabilityStatus.innerHTML = '&nbsp;';
      return;
    }

    const absCents = Math.abs(info.cents);
    const roundedCents = Math.round(info.cents);
    const sign = roundedCents > 0 ? '+' : '';

    noteDisplay.textContent = info.name;
    solfegeDisplay.textContent = info.solfege;
    freqDisplay.textContent = `${info.freq.toFixed(2)} Hz`;

    let toneClass = 'in-tune';
    let barColor = 'var(--accent)';
    if (absCents <= 10) {
      noteDisplay.className = 'note-display';
      tuningStatus.textContent = 'In tune';
      tuningStatus.className = 'tuning-status in-tune';
    } else if (absCents <= 25) {
      toneClass = 'warn';
      barColor = 'var(--warn)';
      noteDisplay.className = 'note-display warn';
      tuningStatus.textContent = `${sign}${roundedCents}¢`;
      tuningStatus.className = 'tuning-status warn';
    } else {
      toneClass = 'off';
      barColor = 'var(--danger)';
      noteDisplay.className = 'note-display off';
      tuningStatus.textContent = `${sign}${roundedCents}¢`;
      tuningStatus.className = 'tuning-status off';
    }

    const pct = clamp(50 + info.cents, 2, 100);
    tuningBarFill.style.left = '0%';
    tuningBarFill.style.width = `${pct}%`;
    tuningBarFill.style.backgroundColor = barColor;
    tuningBarFill.style.boxShadow =
      toneClass === 'in-tune'
        ? '0 0 10px rgba(0, 230, 153, 0.45)'
        : toneClass === 'warn'
        ? '0 0 10px rgba(251, 191, 36, 0.4)'
        : '0 0 10px rgba(248, 113, 113, 0.4)';

    stabilityStatus.textContent = stabilityText || '';
  }

  // --- Audio Setup ---
  async function populateMicrophones() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'audioinput');
      const currentVal = state.selectedDeviceId;

      micSelect.innerHTML = '';
      if (inputs.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = 'DEFAULT MIC';
        micSelect.appendChild(opt);
        return;
      }

      inputs.forEach((device, idx) => {
        const opt = document.createElement('option');
        opt.value = device.deviceId;
        const label = device.label ? device.label.replace(/\s*\([^)]*\)\s*$/, '').trim() : `Microphone ${idx + 1}`;
        opt.textContent = label.toUpperCase();
        micSelect.appendChild(opt);
      });

      if (currentVal && inputs.some((d) => d.deviceId === currentVal)) {
        micSelect.value = currentVal;
      } else if (inputs[0]) {
        state.selectedDeviceId = inputs[0].deviceId;
        micSelect.value = inputs[0].deviceId;
      }
    } catch (_) {
      // Ignore device enumeration errors before permission
    }
  }

  function stopMicStream() {
    if (state.sourceNode) {
      try { state.sourceNode.disconnect(); } catch (_) {}
      state.sourceNode = null;
    }
    if (state.filterNode) {
      try { state.filterNode.disconnect(); } catch (_) {}
      state.filterNode = null;
    }
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((t) => t.stop());
      state.mediaStream = null;
    }
  }

  function ensureAudioContext() {
    if (!state.audioCtx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      state.audioCtx = new AudioCtx();
    }
    if (state.audioCtx.state === 'suspended') {
      return state.audioCtx.resume();
    }
    return Promise.resolve();
  }

  async function startMicrophone() {
    hideNotice();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showNotice(
        'Microphone access requires HTTPS or localhost. Serve this folder locally (e.g. "python3 -m http.server").'
      );
      return false;
    }

    try {
      await ensureAudioContext();
      stopMicStream();

      const audioConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      if (state.selectedDeviceId) {
        audioConstraints.deviceId = { exact: state.selectedDeviceId };
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      state.mediaStream = stream;

      const highpass = state.audioCtx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 55;
      highpass.Q.value = 0.707;

      const analyser = state.audioCtx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;

      const source = state.audioCtx.createMediaStreamSource(stream);
      source.connect(highpass);
      highpass.connect(analyser);

      state.sourceNode = source;
      state.filterNode = highpass;
      state.analyser = analyser;
      state.audioBuffer = new Float32Array(analyser.fftSize);

      await populateMicrophones();
      return true;
    } catch (err) {
      const msg =
        err && err.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow microphone access in your browser.'
          : `Could not start microphone (${err.message || err.name}).`;
      showNotice(msg);
      return false;
    }
  }

  // --- Controls ---
  async function startMonitoring() {
    const ok = await startMicrophone();
    if (!ok) return;
    state.isRunning = true;
    state.lastFrameTime = performance.now();
    state.recentMidis = [];
    state.lastStableFreq = null;
    state.pendingOctaveJump = { count: 0, midis: [] };
    resetAutoScrollEdge();
    updateControls();
  }

  function pauseMonitoring() {
    state.isRunning = false;
    state.lastStableFreq = null;
    state.pendingOctaveJump = { count: 0, midis: [] };
    resetAutoScrollEdge();
    if (state.points.length > 0 && state.points[state.points.length - 1].midi !== null) {
      state.points.push({ t: state.elapsedSec, midi: null, freq: null });
    }
    updateControls();
  }

  async function toggleStartPause() {
    if (state.isRunning) {
      pauseMonitoring();
    } else {
      await startMonitoring();
    }
  }

  function clearHistory() {
    state.points = [];
    state.elapsedSec = 0;
    state.viewStartSec = 0;
    state.recentMidis = [];
    state.lastVoicedInfo = null;
    state.lastVoicedAt = 0;
    state.lastStableFreq = null;
    state.pendingOctaveJump = { count: 0, midis: [] };
    resetAutoScrollEdge();
    updateListeningTimer();
    updateControls();
    updateReadout(null);
  }

  // --- Canvas Sizing ---
  function resizeCanvas() {
    const rect = canvasContainer.getBoundingClientRect();
    state.dpr = window.devicePixelRatio || 1;
    state.width = rect.width;
    state.height = rect.height;
    canvas.width = Math.max(1, Math.round(rect.width * state.dpr));
    canvas.height = Math.max(1, Math.round(rect.height * state.dpr));
  }

  const resizeObserver = new ResizeObserver(resizeCanvas);
  resizeObserver.observe(canvasContainer);
  resizeCanvas();

  // --- Interactive Panning / Scrolling on Canvas ---
  let dragState = null;

  canvasContainer.addEventListener('pointerdown', (e) => {
    canvasContainer.setPointerCapture(e.pointerId);
    dragState = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origViewStartSec: state.viewStartSec,
      origCenterMidi: state.viewCenterMidi,
    };
  });

  canvasContainer.addEventListener('pointermove', (e) => {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    const plotW = Math.max(1, state.width - GUTTER_LEFT - GUTTER_RIGHT);
    const plotH = Math.max(1, state.height - GUTTER_TOP - GUTTER_BOTTOM);

    if (Math.abs(dx) > 6 && !state.isRunning) {
      const secDelta = -(dx / plotW) * state.windowSec;
      const maxStart = Math.max(0, state.elapsedSec - state.windowSec * 0.2);
      state.viewStartSec = clamp(dragState.origViewStartSec + secDelta, 0, maxStart);
    }

    if (Math.abs(dy) > 6) {
      if (state.autoScroll) {
        state.autoScroll = false;
        autoScrollToggle.checked = false;
      }
      const midiDelta = (dy / plotH) * state.visibleSemitones;
      const nextCenter = clamp(dragState.origCenterMidi + midiDelta, 34, 92);
      state.viewCenterMidi = nextCenter;
      state.targetCenterMidi = nextCenter;
    }
  });

  function endDrag(e) {
    if (dragState && dragState.pointerId === e.pointerId) {
      dragState = null;
    }
  }
  canvasContainer.addEventListener('pointerup', endDrag);
  canvasContainer.addEventListener('pointercancel', endDrag);

  canvasContainer.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if (state.autoScroll) {
        state.autoScroll = false;
        autoScrollToggle.checked = false;
      }
      const step = (e.deltaY / 120) * 1.5;
      const nextCenter = clamp(state.viewCenterMidi - step, 34, 92);
      state.viewCenterMidi = nextCenter;
      state.targetCenterMidi = nextCenter;
    },
    { passive: false }
  );

  canvasContainer.addEventListener('dblclick', () => {
    state.autoScroll = true;
    autoScrollToggle.checked = true;
  });

  // --- Main Sampling & Render Loop ---
  function sampleCurrentPitch(nowMs) {
    if (!state.isRunning) return;

    const dt = Math.min(0.1, (nowMs - state.lastFrameTime) / 1000);
    state.lastFrameTime = nowMs;
    state.elapsedSec += dt;

    let detectedFreq = null;
    let detectedClarity = 0;
    const range = PD.PITCH_RANGES[state.rangeKey] || PD.PITCH_RANGES.everything;

    if (state.analyser && state.audioBuffer) {
      state.analyser.getFloatTimeDomainData(state.audioBuffer);
      const prevFreq = nowMs - state.lastVoicedAt < 350 ? state.lastStableFreq : null;
      const res = PD.detectPitchYIN(state.audioBuffer, state.audioCtx.sampleRate, {
        rmsThreshold: state.rmsThreshold,
        yinThreshold: 0.22,
        minFreq: range.minHz,
        maxFreq: range.maxHz,
        prevFreq,
      });
      if (res) {
        detectedFreq = res.freq;
        detectedClarity = res.clarity;
      }
    }

    if (detectedFreq !== null) {
      let rawMidi = PD.freqToMidi(detectedFreq, state.a4Freq);

      // Guard against brief 1-2 frame octave jump glitches (±10.5 to ±13.5 semitones)
      if (state.lastStableFreq && nowMs - state.lastVoicedAt < 250) {
        const lastMidi = PD.freqToMidi(state.lastStableFreq, state.a4Freq);
        const jump = Math.abs(rawMidi - lastMidi);
        if (jump >= 10.5 && jump <= 13.5) {
          state.pendingOctaveJump.count++;
          state.pendingOctaveJump.midis.push(rawMidi);
          if (state.pendingOctaveJump.count < 3) {
            // Hold previous octave briefly until jump is confirmed across 3 consecutive frames
            rawMidi = lastMidi;
          } else {
            rawMidi = median(state.pendingOctaveJump.midis);
            state.pendingOctaveJump = { count: 0, midis: [] };
            state.recentMidis = [];
          }
        } else {
          state.pendingOctaveJump = { count: 0, midis: [] };
        }
      } else {
        state.pendingOctaveJump = { count: 0, midis: [] };
      }

      state.recentMidis.push(rawMidi);
      if (state.recentMidis.length > 3) {
        state.recentMidis.shift();
      }
      const smoothedMidi =
        state.recentMidis.length === 3
          ? median3(state.recentMidis[0], state.recentMidis[1], state.recentMidis[2])
          : rawMidi;

      const smoothedFreq = PD.midiToFreq(smoothedMidi, state.a4Freq);
      const info = PD.freqToNoteInfo(smoothedFreq, state.a4Freq, state.scaleRoot, state.scaleType);

      state.points.push({
        t: state.elapsedSec,
        midi: smoothedMidi,
        freq: smoothedFreq,
      });

      state.lastVoicedInfo = info;
      state.lastVoicedAt = nowMs;
      state.lastStableFreq = smoothedFreq;

      // Outlier-resistant vertical auto-scroll:
      // Require sustained, high-clarity pitch near/beyond the edge before nudging the view
      if (state.autoScroll) {
        const halfSpan = state.visibleSemitones / 2;
        const triggerMargin = 0.75;
        const settleMargin = 1.25;
        let edgeDir = 0;

        if (detectedClarity >= AUTO_SCROLL_MIN_CLARITY) {
          if (smoothedMidi > state.targetCenterMidi + halfSpan - triggerMargin) {
            edgeDir = 1;
          } else if (smoothedMidi < state.targetCenterMidi - halfSpan + triggerMargin) {
            edgeDir = -1;
          }
        }

        if (edgeDir === 0) {
          resetAutoScrollEdge();
        } else if (edgeDir !== state.autoScrollEdge.dir) {
          state.autoScrollEdge.dir = edgeDir;
          state.autoScrollEdge.sinceMs = nowMs;
          state.autoScrollEdge.samples = [smoothedMidi];
        } else {
          state.autoScrollEdge.samples.push(smoothedMidi);
          if (state.autoScrollEdge.samples.length > 20) {
            state.autoScrollEdge.samples.shift();
          }
          if (
            nowMs - state.autoScrollEdge.sinceMs >= AUTO_SCROLL_DWELL_MS &&
            state.autoScrollEdge.samples.length >= AUTO_SCROLL_MIN_SAMPLES
          ) {
            const stableMidi = median(state.autoScrollEdge.samples);
            if (edgeDir === 1) {
              state.targetCenterMidi = clamp(stableMidi - halfSpan + settleMargin, 34, 92);
            } else {
              state.targetCenterMidi = clamp(stableMidi + halfSpan - settleMargin, 34, 92);
            }
          }
        }
      } else {
        resetAutoScrollEdge();
      }

      // Stability over the last 0.45s of voiced points
      const cutoff = state.elapsedSec - 0.45;
      const recentVoiced = [];
      for (let i = state.points.length - 1; i >= 0; i--) {
        const pt = state.points[i];
        if (pt.t < cutoff) break;
        if (pt.midi === null) break;
        recentVoiced.push(pt);
      }
      recentVoiced.reverse();
      const stability = PD.classifyStability(recentVoiced);
      updateReadout(info, stability);
    } else {
      state.recentMidis = [];
      state.pendingOctaveJump = { count: 0, midis: [] };
      resetAutoScrollEdge();
      if (state.points.length > 0 && state.points[state.points.length - 1].midi !== null) {
        state.points.push({ t: state.elapsedSec, midi: null, freq: null });
      }
      if (nowMs - state.lastVoicedAt > 450) {
        state.lastVoicedInfo = null;
        state.lastStableFreq = null;
        updateReadout(null);
      }
    }

    // Prune old history
    const oldestAllowed = state.elapsedSec - MAX_HISTORY_SEC;
    while (state.points.length > 0 && state.points[0].t < oldestAllowed) {
      state.points.shift();
    }

    // Horizontal timeline always scrolls while running (even when vertical auto-scroll is off)
    const anchorSec = state.windowSec * PLAYHEAD_ANCHOR;
    if (state.elapsedSec > anchorSec) {
      state.viewStartSec = state.elapsedSec - anchorSec;
    } else {
      state.viewStartSec = 0;
    }

    updateListeningTimer();
  }

  function renderGraph() {
    const w = state.width;
    const h = state.height;
    if (w <= 0 || h <= 0) return;

    state.viewCenterMidi += (state.targetCenterMidi - state.viewCenterMidi) * 0.22;

    ctx.save();
    ctx.scale(state.dpr, state.dpr);
    ctx.clearRect(0, 0, w, h);

    const plotLeft = GUTTER_LEFT;
    const plotRight = w - GUTTER_RIGHT;
    const plotTop = GUTTER_TOP;
    const plotBottom = h - GUTTER_BOTTOM;
    const plotW = Math.max(1, plotRight - plotLeft);
    const plotH = Math.max(1, plotBottom - plotTop);

    const halfSpan = state.visibleSemitones / 2;
    const minMidi = state.viewCenterMidi - halfSpan;
    const maxMidi = state.viewCenterMidi + halfSpan;

    const midiToY = (midi) => plotBottom - ((midi - minMidi) / (maxMidi - minMidi)) * plotH;
    const timeToX = (t) => plotLeft + ((t - state.viewStartSec) / state.windowSec) * plotW;

    const rowHeight = plotH / state.visibleSemitones;
    const activeMidi = state.lastVoicedInfo ? state.lastVoicedInfo.midi : null;
    const hasScale = state.scaleType !== 'none';

    const firstMidi = Math.ceil(minMidi - 0.5);
    const lastMidi = Math.floor(maxMidi + 0.5);

    // 1. Scale highlight bands (clipped to plot area)
    if (hasScale) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotLeft, plotTop, plotW, plotH);
      ctx.clip();

      for (let m = firstMidi; m <= lastMidi; m++) {
        const role = PD.getScaleNoteRole(m, state.scaleRoot, state.scaleType);
        if (role !== 'root' && role !== 'scale') continue;

        const y = midiToY(m);
        const bandH = rowHeight * 0.84;
        ctx.fillStyle =
          role === 'root'
            ? 'rgba(56, 189, 248, 0.11)'
            : 'rgba(56, 189, 248, 0.045)';
        ctx.fillRect(plotLeft, y - bandH / 2, plotW, bandH);
      }

      ctx.restore();
    }

    // 2. Highlight band for active note row
    if (activeMidi !== null && activeMidi >= minMidi - 0.5 && activeMidi <= maxMidi + 0.5) {
      const yCenter = midiToY(activeMidi);
      const grad = ctx.createLinearGradient(plotLeft, yCenter - rowHeight * 0.85, plotLeft, yCenter + rowHeight * 0.85);
      grad.addColorStop(0, 'rgba(0, 230, 153, 0)');
      grad.addColorStop(0.5, 'rgba(0, 230, 153, 0.13)');
      grad.addColorStop(1, 'rgba(0, 230, 153, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(plotLeft, Math.max(plotTop, yCenter - rowHeight * 0.85), plotW, rowHeight * 1.7);
    }

    // 3. Horizontal semitone grid lines & Y-axis labels
    ctx.textBaseline = 'middle';
    for (let m = firstMidi; m <= lastMidi; m++) {
      const y = midiToY(m);
      if (y < plotTop - 2 || y > plotBottom + 2) continue;

      const isActive = activeMidi === m;
      const isNaturalC = ((m % 12) + 12) % 12 === 0;
      const scaleRole = hasScale ? PD.getScaleNoteRole(m, state.scaleRoot, state.scaleType) : null;

      // Grid line color
      let lineStroke;
      if (isActive) {
        lineStroke = 'rgba(0, 230, 153, 0.28)';
      } else if (scaleRole === 'root') {
        lineStroke = 'rgba(56, 189, 248, 0.32)';
      } else if (scaleRole === 'scale') {
        lineStroke = 'rgba(56, 189, 248, 0.14)';
      } else if (scaleRole === 'outside') {
        lineStroke = 'rgba(255, 255, 255, 0.025)';
      } else {
        lineStroke = isNaturalC ? 'rgba(255, 255, 255, 0.09)' : 'rgba(255, 255, 255, 0.045)';
      }

      ctx.beginPath();
      ctx.moveTo(plotLeft, Math.round(y) + 0.5);
      ctx.lineTo(plotRight, Math.round(y) + 0.5);
      ctx.strokeStyle = lineStroke;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Root marker bar on far left when scale is active
      if (scaleRole === 'root') {
        ctx.fillStyle = isActive ? '#00e699' : '#38bdf8';
        ctx.fillRect(3, y - 5, 2.5, 10);
      }

      // Note name
      const noteName = PD.midiToName(m, state.scaleRoot, state.scaleType);
      ctx.font = isActive || scaleRole === 'root'
        ? '700 11px -apple-system, BlinkMacSystemFont, "Inter", sans-serif'
        : '600 10.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';

      if (isActive) {
        ctx.fillStyle = '#00e699';
      } else if (scaleRole === 'root') {
        ctx.fillStyle = '#7dd3fc';
      } else if (scaleRole === 'scale') {
        ctx.fillStyle = '#e2e8f0';
      } else if (scaleRole === 'outside') {
        ctx.fillStyle = 'rgba(139, 153, 175, 0.32)';
      } else {
        ctx.fillStyle = '#c8d3e3';
      }
      ctx.textAlign = 'left';
      ctx.fillText(noteName, 11, y);

      // Frequency Hz
      const hz = Math.round(PD.midiToFreq(m, state.a4Freq));
      ctx.font = '500 10px ui-monospace, "SF Mono", Menlo, monospace';
      if (isActive) {
        ctx.fillStyle = 'rgba(0, 230, 153, 0.85)';
      } else if (scaleRole === 'root') {
        ctx.fillStyle = 'rgba(125, 211, 252, 0.75)';
      } else if (scaleRole === 'outside') {
        ctx.fillStyle = 'rgba(139, 153, 175, 0.24)';
      } else {
        ctx.fillStyle = 'rgba(139, 153, 175, 0.55)';
      }
      ctx.textAlign = 'right';
      ctx.fillText(String(hz), plotLeft - 9, y);
    }

    // 4. Vertical time grid lines & X-axis labels
    const tickStep = state.windowSec <= 8 ? 2 : state.windowSec <= 16 ? 4 : 6;
    const firstTick = Math.ceil(state.viewStartSec / tickStep) * tickStep;
    const endTime = state.viewStartSec + state.windowSec;

    ctx.font = '500 10px ui-monospace, "SF Mono", Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    for (let t = firstTick; t <= endTime + 0.01; t += tickStep) {
      const x = timeToX(t);
      if (x < plotLeft - 2 || x > plotRight + 2) continue;

      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, plotTop);
      ctx.lineTo(Math.round(x) + 0.5, plotBottom);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = 'rgba(139, 153, 175, 0.55)';
      const labelX = Math.max(plotLeft + 8, Math.min(plotRight - 10, x));
      ctx.fillText(`${Math.round(t)}s`, labelX, plotBottom + 6);
    }

    // 5. Clip to plot area for playhead & pitch trace
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotLeft, plotTop, plotW, plotH);
    ctx.clip();

    const playheadX = timeToX(state.elapsedSec);
    if (playheadX >= plotLeft && playheadX <= plotRight) {
      ctx.beginPath();
      ctx.moveTo(Math.round(playheadX) + 0.5, plotTop);
      ctx.lineTo(Math.round(playheadX) + 0.5, plotBottom);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    if (state.points.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#00e699';
      ctx.lineWidth = 2.2;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.shadowColor = 'rgba(0, 230, 153, 0.55)';
      ctx.shadowBlur = 9;

      let inSegment = false;
      let prevPt = null;

      ctx.beginPath();
      for (let i = 0; i < state.points.length; i++) {
        const pt = state.points[i];
        if (pt.t < state.viewStartSec - 0.5) continue;
        if (pt.t > endTime + 0.5) break;

        if (pt.midi === null) {
          inSegment = false;
          prevPt = null;
          continue;
        }

        const x = timeToX(pt.t);
        const y = midiToY(pt.midi);

        const shouldBreak =
          !inSegment ||
          !prevPt ||
          pt.t - prevPt.t > 0.16 ||
          Math.abs(pt.midi - prevPt.midi) > 10;

        if (shouldBreak) {
          ctx.moveTo(x, y);
          inSegment = true;
        } else {
          ctx.lineTo(x, y);
        }
        prevPt = pt;
      }
      ctx.stroke();
      ctx.restore();

      const lastPt = state.points[state.points.length - 1];
      if (lastPt && lastPt.midi !== null && state.elapsedSec - lastPt.t < 0.15) {
        const dotX = timeToX(lastPt.t);
        const dotY = midiToY(lastPt.midi);
        if (dotX >= plotLeft && dotX <= plotRight && dotY >= plotTop && dotY <= plotBottom) {
          ctx.save();
          ctx.beginPath();
          ctx.arc(dotX, dotY, 4.2, 0, Math.PI * 2);
          ctx.fillStyle = '#00e699';
          ctx.shadowColor = 'rgba(0, 230, 153, 0.9)';
          ctx.shadowBlur = 12;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(dotX, dotY, 2, 0, Math.PI * 2);
          ctx.fillStyle = '#eafff6';
          ctx.fill();
          ctx.restore();
        }
      }
    }

    ctx.restore();
    ctx.restore();
  }

  function frameLoop(nowMs) {
    sampleCurrentPitch(nowMs);
    renderGraph();
    requestAnimationFrame(frameLoop);
  }

  // --- Event Listeners ---
  toggleBtn.addEventListener('click', toggleStartPause);
  clearBtn.addEventListener('click', clearHistory);
  noticeDismiss.addEventListener('click', hideNotice);

  autoScrollToggle.addEventListener('change', () => {
    state.autoScroll = autoScrollToggle.checked;
  });

  micSelect.addEventListener('change', async () => {
    state.selectedDeviceId = micSelect.value;
    if (state.isRunning) {
      await startMicrophone();
    }
  });

  rangeSelect.addEventListener('change', () => {
    state.rangeKey = rangeSelect.value;
    const r = PD.PITCH_RANGES[state.rangeKey];
    if (r) {
      if (state.rangeKey === 'everything') {
        state.targetCenterMidi = 65.5;
      } else {
        state.targetCenterMidi = (r.minMidi + r.maxMidi) / 2;
      }
    }
  });

  function updateScaleUI() {
    const active = state.scaleType !== 'none';
    scaleRootSelect.classList.toggle('hidden', !active);
    scalePillWrap.classList.toggle('active', active);

    // Update root note labels to use proper sharp/flat spelling for this scale type
    for (let i = 0; i < scaleRootSelect.options.length; i++) {
      const opt = scaleRootSelect.options[i];
      const pc = parseInt(opt.value, 10);
      opt.textContent = PD.getScaleRootLabel(pc, state.scaleType);
    }

    // Refresh current readout spelling if a note is displayed
    if (state.lastVoicedInfo) {
      const refreshed = PD.freqToNoteInfo(
        state.lastVoicedInfo.freq,
        state.a4Freq,
        state.scaleRoot,
        state.scaleType
      );
      state.lastVoicedInfo = refreshed;
      updateReadout(refreshed, stabilityStatus.textContent);
    }
  }

  scaleRootSelect.addEventListener('change', () => {
    state.scaleRoot = parseInt(scaleRootSelect.value, 10) || 0;
    updateScaleUI();
  });

  scaleTypeSelect.addEventListener('change', () => {
    state.scaleType = scaleTypeSelect.value;
    updateScaleUI();
  });

  // Settings Modal
  function openSettings() {
    settingsModal.classList.remove('hidden');
  }
  function closeSettings() {
    settingsModal.classList.add('hidden');
  }

  settingsBtn.addEventListener('click', openSettings);
  settingsClose.addEventListener('click', closeSettings);
  settingsModal.addEventListener('click', (e) => {
    if (e.target === settingsModal) closeSettings();
  });

  function setA4(val) {
    const parsed = clamp(Number(val) || 440, 400, 480);
    state.a4Freq = parsed;
    a4Slider.value = clamp(parsed, 415, 466);
    a4Input.value = parsed.toFixed(2);
  }

  a4Slider.addEventListener('input', () => setA4(a4Slider.value));
  a4Input.addEventListener('change', () => setA4(a4Input.value));
  a4Reset.addEventListener('click', () => setA4(440));

  function setGateDb(db) {
    const clampedDb = clamp(Number(db), -68, -26);
    state.rmsThreshold = Math.pow(10, clampedDb / 20);
    gateValue.textContent = `${Math.round(clampedDb)} dB`;
  }

  gateSlider.addEventListener('input', () => {
    setGateDb(gateSlider.value);
  });

  windowSelect.addEventListener('change', () => {
    state.windowSec = parseInt(windowSelect.value, 10) || 12;
  });

  spanSelect.addEventListener('change', () => {
    state.visibleSemitones = parseInt(spanSelect.value, 10) || 15;
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !settingsModal.classList.contains('hidden')) {
      closeSettings();
      return;
    }
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;

    if (e.code === 'Space') {
      e.preventDefault();
      toggleStartPause();
    } else if (e.key === 'c' || e.key === 'C') {
      clearHistory();
    }
  });

  // --- Initialize ---
  populateMicrophones();
  updateScaleUI();
  updateControls();
  updateListeningTimer();
  updateReadout(null);
  requestAnimationFrame(frameLoop);
})();
