(function () {
  'use strict';

  const PD = window.PitchDetector;

  // --- DOM Elements ---
  const canvasContainer = document.getElementById('canvas-container');
  const canvas = document.getElementById('pitch-canvas');
  const ctx = canvas.getContext('2d');

  const statusBadge = document.getElementById('status-badge');
  const a4RefLabel = document.getElementById('a4-ref-label');
  const micSelect = document.getElementById('mic-select');
  const rangeSelect = document.getElementById('range-select');
  const demoBtn = document.getElementById('demo-btn');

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
  const demoAudioToggle = document.getElementById('demo-audio-toggle');

  // --- Application State ---
  const state = {
    mode: 'idle', // 'idle' | 'live' | 'demo'
    isRunning: false,
    a4Freq: 440.0,
    rangeKey: 'everything',
    rmsThreshold: 0.012,
    windowSec: 12,
    visibleSemitones: 11,
    autoScroll: true,
    demoAudio: false,

    // Timeline & Viewport
    elapsedSec: 0,
    lastFrameTime: 0,
    viewStartSec: 0,
    viewCenterMidi: 65.5, // Centered around F4 (shows C4..A#4 initially)
    targetCenterMidi: 65.5,
    manualYOverride: false,

    // Recorded pitch points: { t, midi, freq } (midi: null means unvoiced gap)
    points: [],
    recentMidis: [], // for 3-point median smoothing
    lastVoicedInfo: null,
    lastVoicedAt: 0,

    // Audio nodes
    audioCtx: null,
    analyser: null,
    mediaStream: null,
    sourceNode: null,
    audioBuffer: null,
    selectedDeviceId: '',

    // Demo synth nodes
    demoOsc: null,
    demoGain: null,

    // Canvas dimensions
    width: 0,
    height: 0,
    dpr: window.devicePixelRatio || 1,
  };

  const MAX_HISTORY_SEC = 300; // Keep up to 5 minutes of history
  const PLAYHEAD_ANCHOR = 0.82; // Playhead pins at 82% across plot when scrolling
  const GUTTER_LEFT = 84;
  const GUTTER_RIGHT = 12;
  const GUTTER_TOP = 14;
  const GUTTER_BOTTOM = 24;

  // --- Helpers ---
  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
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

  function updateHeaderStatus() {
    a4RefLabel.textContent = `A4 reference: ${state.a4Freq.toFixed(2)} Hz`;

    statusBadge.classList.remove('paused', 'ready');
    if (state.isRunning) {
      statusBadge.textContent = state.mode === 'demo' ? 'DEMO' : 'LIVE';
    } else if (state.elapsedSec > 0) {
      statusBadge.textContent = 'PAUSED';
      statusBadge.classList.add('paused');
    } else {
      statusBadge.textContent = 'READY';
      statusBadge.classList.add('ready');
    }

    demoBtn.classList.toggle('active', state.mode === 'demo' && state.isRunning);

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
    listeningTimeEl.textContent = `${secs} ${secs === 1 ? 'second' : 'seconds'} of listening`;
  }

  function updateReadout(info, stabilityText) {
    if (!info) {
      noteDisplay.textContent = '—';
      noteDisplay.className = 'note-display muted';
      solfegeDisplay.textContent = '—';
      freqDisplay.textContent = '0.00 Hz';
      tuningStatus.textContent = state.isRunning ? 'Listening…' : (state.elapsedSec > 0 ? 'Paused' : 'Ready to listen');
      tuningStatus.className = 'tuning-status';
      tuningBarFill.style.width = '0%';
      tuningBarFill.style.left = '0%';
      stabilityStatus.textContent = state.isRunning ? 'Waiting for pitch' : 'Tap Start or press Space';
      return;
    }

    const absCents = Math.abs(info.cents);
    const roundedCents = Math.round(info.cents);
    const sign = roundedCents > 0 ? '+' : '';

    noteDisplay.textContent = info.name;
    solfegeDisplay.textContent = info.solfege;
    freqDisplay.textContent = `${info.freq.toFixed(2)} Hz`;

    // Tuning color & status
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
      tuningStatus.textContent = `${sign}${roundedCents} cents · ${roundedCents > 0 ? 'Slightly sharp' : 'Slightly flat'}`;
      tuningStatus.className = 'tuning-status warn';
    } else {
      toneClass = 'off';
      barColor = 'var(--danger)';
      noteDisplay.className = 'note-display off';
      tuningStatus.textContent = `${sign}${roundedCents} cents · ${roundedCents > 0 ? 'Sharp' : 'Flat'}`;
      tuningStatus.className = 'tuning-status off';
    }

    // Update horizontal tuning bar: maps -50..+50 cents onto 0%..100%
    // When in tune, fills smoothly from left up to the mapped position (matches the clean bar look)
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

    stabilityStatus.textContent = stabilityText || 'Steady note';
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
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((t) => t.stop());
      state.mediaStream = null;
    }
  }

  function stopDemoSynth() {
    if (state.demoOsc) {
      try { state.demoOsc.stop(); state.demoOsc.disconnect(); } catch (_) {}
      state.demoOsc = null;
    }
    if (state.demoGain) {
      try { state.demoGain.disconnect(); } catch (_) {}
      state.demoGain = null;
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
    stopDemoSynth();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showNotice(
        'Microphone access requires HTTPS or localhost. Serve this folder locally (e.g. "python3 -m http.server") or click Demo to try the visualizer.'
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

      const analyser = state.audioCtx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;

      const source = state.audioCtx.createMediaStreamSource(stream);
      source.connect(analyser);

      state.sourceNode = source;
      state.analyser = analyser;
      state.audioBuffer = new Float32Array(analyser.fftSize);

      // Update mic list now that labels are unlocked
      await populateMicrophones();
      return true;
    } catch (err) {
      const msg =
        err && err.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow microphone access in your browser or click Demo.'
          : `Could not start microphone (${err.message || err.name}). Try clicking Demo instead.`;
      showNotice(msg);
      return false;
    }
  }

  // --- Demo Signal Generator ---
  // Creates a realistic vocal-like phrase (G4 vibrato -> gap -> E4 gliding up to G4 with vibrato -> A4 -> G4)
  function getDemoPitchMidi(t) {
    const cycle = t % 12;
    if (cycle < 0.8) {
      return null;
    }
    if (cycle < 2.4) {
      // G4 (MIDI 67) with crisp vibrato
      const vib = Math.sin(cycle * 2 * Math.PI * 5.6) * 0.22;
      return 67 + vib;
    }
    if (cycle < 3.4) {
      // Breath gap
      return null;
    }
    if (cycle < 5.9) {
      // E4 (MIDI 64) steady with gentle vibrato
      const vib = Math.sin(cycle * 2 * Math.PI * 5.2) * 0.08;
      return 64 + vib;
    }
    if (cycle < 6.5) {
      // Smooth portamento glide E4 -> G4
      const u = (cycle - 5.9) / 0.6;
      const smooth = u * u * (3 - 2 * u);
      return 64 + smooth * 3;
    }
    if (cycle < 9.4) {
      // G4 (MIDI 67) with steady vocal vibrato
      const vib = Math.sin(cycle * 2 * Math.PI * 5.5) * 0.14;
      return 67 + vib;
    }
    if (cycle < 10.0) {
      // Brief breath
      return null;
    }
    if (cycle < 11.4) {
      // F#4 -> G4 scoop
      const u = clamp((cycle - 10.0) / 0.35, 0, 1);
      const vib = Math.sin(cycle * 2 * Math.PI * 5.4) * 0.1;
      return 66 + u + vib;
    }
    return null;
  }

  function updateDemoSynth(freq) {
    if (!state.demoAudio || !state.isRunning || state.mode !== 'demo') {
      stopDemoSynth();
      return;
    }
    if (!state.audioCtx) return;

    if (!state.demoOsc) {
      const osc = state.audioCtx.createOscillator();
      const gain = state.audioCtx.createGain();
      osc.type = 'triangle';
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(state.audioCtx.destination);
      osc.start();
      state.demoOsc = osc;
      state.demoGain = gain;
    }

    const now = state.audioCtx.currentTime;
    if (freq) {
      state.demoOsc.frequency.setTargetAtTime(freq, now, 0.015);
      state.demoGain.gain.setTargetAtTime(0.08, now, 0.025);
    } else {
      state.demoGain.gain.setTargetAtTime(0.0, now, 0.03);
    }
  }

  // --- Controls ---
  async function startLive() {
    const ok = await startMicrophone();
    if (!ok) return;
    state.mode = 'live';
    state.isRunning = true;
    state.lastFrameTime = performance.now();
    state.recentMidis = [];
    updateHeaderStatus();
  }

  async function startDemo() {
    hideNotice();
    stopMicStream();
    if (state.demoAudio) {
      await ensureAudioContext();
    }
    state.mode = 'demo';
    state.isRunning = true;
    state.lastFrameTime = performance.now();
    state.recentMidis = [];
    state.manualYOverride = false;
    updateHeaderStatus();
  }

  function pauseMonitoring() {
    state.isRunning = false;
    stopDemoSynth();
    // Insert a gap marker so resuming doesn't connect old line to new line
    if (state.points.length > 0 && state.points[state.points.length - 1].midi !== null) {
      state.points.push({ t: state.elapsedSec, midi: null, freq: null });
    }
    updateHeaderStatus();
    if (!state.lastVoicedInfo) {
      updateReadout(null);
    }
  }

  async function toggleStartPause() {
    if (state.isRunning) {
      pauseMonitoring();
    } else if (state.mode === 'demo') {
      await startDemo();
    } else {
      await startLive();
    }
  }

  function clearHistory() {
    state.points = [];
    state.elapsedSec = 0;
    state.viewStartSec = 0;
    state.recentMidis = [];
    state.lastVoicedInfo = null;
    state.lastVoicedAt = 0;
    updateListeningTimer();
    updateHeaderStatus();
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
      movedX: false,
      movedY: false,
    };
  });

  canvasContainer.addEventListener('pointermove', (e) => {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    const plotW = Math.max(1, state.width - GUTTER_LEFT - GUTTER_RIGHT);
    const plotH = Math.max(1, state.height - GUTTER_TOP - GUTTER_BOTTOM);

    if (Math.abs(dx) > 6) {
      dragState.movedX = true;
      if (state.autoScroll) {
        state.autoScroll = false;
        autoScrollToggle.checked = false;
      }
      const secDelta = -(dx / plotW) * state.windowSec;
      const maxStart = Math.max(0, state.elapsedSec - state.windowSec * 0.2);
      state.viewStartSec = clamp(dragState.origViewStartSec + secDelta, 0, maxStart);
    }

    if (Math.abs(dy) > 6) {
      dragState.movedY = true;
      state.manualYOverride = true;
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
      state.manualYOverride = true;
      const step = (e.deltaY / 120) * 1.5;
      const nextCenter = clamp(state.viewCenterMidi - step, 34, 92);
      state.viewCenterMidi = nextCenter;
      state.targetCenterMidi = nextCenter;
    },
    { passive: false }
  );

  // Double-click canvas to re-enable auto vertical centering
  canvasContainer.addEventListener('dblclick', () => {
    state.manualYOverride = false;
  });

  // --- Main Sampling & Render Loop ---
  function sampleCurrentPitch(nowMs) {
    if (!state.isRunning) return;

    const dt = Math.min(0.1, (nowMs - state.lastFrameTime) / 1000);
    state.lastFrameTime = nowMs;
    state.elapsedSec += dt;

    let detectedFreq = null;
    const range = PD.PITCH_RANGES[state.rangeKey] || PD.PITCH_RANGES.everything;

    if (state.mode === 'demo') {
      const demoMidi = getDemoPitchMidi(state.elapsedSec);
      if (demoMidi !== null) {
        detectedFreq = PD.midiToFreq(demoMidi, state.a4Freq);
      }
      updateDemoSynth(detectedFreq);
    } else if (state.mode === 'live' && state.analyser && state.audioBuffer) {
      state.analyser.getFloatTimeDomainData(state.audioBuffer);
      const res = PD.detectPitchYIN(state.audioBuffer, state.audioCtx.sampleRate, {
        rmsThreshold: state.rmsThreshold,
        yinThreshold: 0.15,
        minFreq: range.minHz,
        maxFreq: range.maxHz,
      });
      if (res) {
        detectedFreq = res.freq;
      }
    }

    if (detectedFreq !== null) {
      const rawMidi = PD.freqToMidi(detectedFreq, state.a4Freq);
      state.recentMidis.push(rawMidi);
      if (state.recentMidis.length > 3) {
        state.recentMidis.shift();
      }
      const smoothedMidi =
        state.recentMidis.length === 3
          ? median3(state.recentMidis[0], state.recentMidis[1], state.recentMidis[2])
          : rawMidi;

      const smoothedFreq = PD.midiToFreq(smoothedMidi, state.a4Freq);
      const info = PD.freqToNoteInfo(smoothedFreq, state.a4Freq);

      state.points.push({
        t: state.elapsedSec,
        midi: smoothedMidi,
        freq: smoothedFreq,
      });

      state.lastVoicedInfo = info;
      state.lastVoicedAt = nowMs;

      // Auto-follow vertical view if pitch nears top/bottom edge
      if (!state.manualYOverride) {
        const halfSpan = state.visibleSemitones / 2;
        const margin = Math.max(1.5, state.visibleSemitones * 0.22);
        if (smoothedMidi > state.targetCenterMidi + halfSpan - margin) {
          state.targetCenterMidi = clamp(smoothedMidi - halfSpan + margin + 1, 34, 92);
        } else if (smoothedMidi < state.targetCenterMidi - halfSpan + margin) {
          state.targetCenterMidi = clamp(smoothedMidi + halfSpan - margin - 1, 34, 92);
        }
      }

      // Compute stability over the last 0.45s of voiced points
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
      if (state.points.length > 0 && state.points[state.points.length - 1].midi !== null) {
        state.points.push({ t: state.elapsedSec, midi: null, freq: null });
      }
      // Keep last note visible briefly (350ms) so short staccato notes are readable
      if (nowMs - state.lastVoicedAt > 450) {
        state.lastVoicedInfo = null;
        updateReadout(null);
      }
    }

    // Prune old history beyond MAX_HISTORY_SEC
    const oldestAllowed = state.elapsedSec - MAX_HISTORY_SEC;
    while (state.points.length > 0 && state.points[0].t < oldestAllowed) {
      state.points.shift();
    }

    // Auto-scroll timeline
    if (state.autoScroll) {
      const anchorSec = state.windowSec * PLAYHEAD_ANCHOR;
      if (state.elapsedSec > anchorSec) {
        state.viewStartSec = state.elapsedSec - anchorSec;
      } else {
        state.viewStartSec = 0;
      }
    }

    updateListeningTimer();
  }

  function renderGraph() {
    const w = state.width;
    const h = state.height;
    if (w <= 0 || h <= 0) return;

    // Smooth vertical camera glide
    state.viewCenterMidi += (state.targetCenterMidi - state.viewCenterMidi) * 0.12;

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

    // 1. Highlight band for active note row
    if (activeMidi !== null && activeMidi >= minMidi - 0.5 && activeMidi <= maxMidi + 0.5) {
      const yCenter = midiToY(activeMidi);
      const grad = ctx.createLinearGradient(plotLeft, yCenter - rowHeight * 0.85, plotLeft, yCenter + rowHeight * 0.85);
      grad.addColorStop(0, 'rgba(0, 230, 153, 0)');
      grad.addColorStop(0.5, 'rgba(0, 230, 153, 0.11)');
      grad.addColorStop(1, 'rgba(0, 230, 153, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(plotLeft, Math.max(plotTop, yCenter - rowHeight * 0.85), plotW, rowHeight * 1.7);
    }

    // 2. Horizontal semitone grid lines & Y-axis labels
    const firstMidi = Math.ceil(minMidi - 0.2);
    const lastMidi = Math.floor(maxMidi + 0.2);

    ctx.textBaseline = 'middle';
    for (let m = firstMidi; m <= lastMidi; m++) {
      const y = midiToY(m);
      if (y < plotTop - 4 || y > plotBottom + 4) continue;

      const isActive = activeMidi === m;
      const isNaturalC = ((m % 12) + 12) % 12 === 0;

      // Horizontal grid line
      ctx.beginPath();
      ctx.moveTo(plotLeft, Math.round(y) + 0.5);
      ctx.lineTo(plotRight, Math.round(y) + 0.5);
      ctx.strokeStyle = isActive
        ? 'rgba(0, 230, 153, 0.22)'
        : isNaturalC
        ? 'rgba(255, 255, 255, 0.09)'
        : 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Note name (left)
      const noteName = PD.midiToName(m);
      ctx.font = isActive
        ? '700 11px -apple-system, BlinkMacSystemFont, "Inter", sans-serif'
        : '600 10.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      ctx.fillStyle = isActive ? '#00e699' : '#c8d3e3';
      ctx.textAlign = 'left';
      ctx.fillText(noteName, 12, y);

      // Frequency Hz (right side of gutter)
      const hz = Math.round(PD.midiToFreq(m, state.a4Freq));
      ctx.font = '500 10px ui-monospace, "SF Mono", Menlo, monospace';
      ctx.fillStyle = isActive ? 'rgba(0, 230, 153, 0.85)' : 'rgba(139, 153, 175, 0.55)';
      ctx.textAlign = 'right';
      ctx.fillText(String(hz), plotLeft - 10, y);
    }

    // 3. Vertical time grid lines & X-axis labels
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
      ctx.fillText(`${Math.round(t)}s`, labelX, plotBottom + 7);
    }

    // 4. Clip to plot area for playhead & pitch trace
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotLeft, plotTop, plotW, plotH);
    ctx.clip();

    // Playhead vertical line
    const playheadX = timeToX(state.elapsedSec);
    if (playheadX >= plotLeft && playheadX <= plotRight) {
      ctx.beginPath();
      ctx.moveTo(Math.round(playheadX) + 0.5, plotTop);
      ctx.lineTo(Math.round(playheadX) + 0.5, plotBottom);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Pitch trace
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

        // Break segment on time gap or sudden >10-semitone jump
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

      // Current active dot on the playhead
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

    ctx.restore(); // unclip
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

  demoBtn.addEventListener('click', async () => {
    if (state.mode === 'demo' && state.isRunning) {
      pauseMonitoring();
      state.mode = 'idle';
      updateHeaderStatus();
    } else {
      await startDemo();
    }
  });

  noticeDismiss.addEventListener('click', hideNotice);

  autoScrollToggle.addEventListener('change', () => {
    state.autoScroll = autoScrollToggle.checked;
    if (state.autoScroll) {
      const anchorSec = state.windowSec * PLAYHEAD_ANCHOR;
      state.viewStartSec = state.elapsedSec > anchorSec ? state.elapsedSec - anchorSec : 0;
    }
  });

  micSelect.addEventListener('change', async () => {
    state.selectedDeviceId = micSelect.value;
    if (state.mode === 'live' && state.isRunning) {
      await startMicrophone();
    }
  });

  rangeSelect.addEventListener('change', () => {
    state.rangeKey = rangeSelect.value;
    const r = PD.PITCH_RANGES[state.rangeKey];
    if (r) {
      state.manualYOverride = false;
      if (state.rangeKey === 'everything') {
        state.targetCenterMidi = 65.5;
      } else {
        state.targetCenterMidi = (r.minMidi + r.maxMidi) / 2;
      }
    }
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
    updateHeaderStatus();
  }

  a4Slider.addEventListener('input', () => setA4(a4Slider.value));
  a4Input.addEventListener('change', () => setA4(a4Input.value));
  a4Reset.addEventListener('click', () => setA4(440));

  function updateGateLabel(val) {
    if (val <= 0.007) return 'High sensitivity';
    if (val <= 0.018) return 'Medium';
    if (val <= 0.032) return 'Low sensitivity';
    return 'Strict gate';
  }

  gateSlider.addEventListener('input', () => {
    state.rmsThreshold = parseFloat(gateSlider.value);
    gateValue.textContent = updateGateLabel(state.rmsThreshold);
  });

  windowSelect.addEventListener('change', () => {
    state.windowSec = parseInt(windowSelect.value, 10) || 12;
  });

  spanSelect.addEventListener('change', () => {
    state.visibleSemitones = parseInt(spanSelect.value, 10) || 11;
  });

  demoAudioToggle.addEventListener('change', async () => {
    state.demoAudio = demoAudioToggle.checked;
    if (state.demoAudio && state.mode === 'demo' && state.isRunning) {
      await ensureAudioContext();
    } else if (!state.demoAudio) {
      stopDemoSynth();
    }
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
  updateHeaderStatus();
  updateListeningTimer();
  updateReadout(null);
  requestAnimationFrame(frameLoop);
})();
