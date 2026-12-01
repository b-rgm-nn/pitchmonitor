/**
 * Real-time monophonic pitch detection using the YIN algorithm
 * (de Cheveigné & Kawahara, 2002) with parabolic interpolation.
 */
(function (root) {
  'use strict';

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const SOLFEGE_NAMES = ['DO', 'DO#', 'RE', 'RE#', 'MI', 'FA', 'FA#', 'SOL', 'SOL#', 'LA', 'LA#', 'SI'];

  const PITCH_RANGES = {
    everything: { label: 'Everything', minMidi: 36, maxMidi: 88, minHz: 60, maxHz: 1400 },
    soprano:    { label: 'Soprano (C4–C6)', minMidi: 60, maxMidi: 84, minHz: 240, maxHz: 1150 },
    alto:       { label: 'Alto (F3–F5)', minMidi: 53, maxMidi: 77, minHz: 165, maxHz: 750 },
    tenor:      { label: 'Tenor (C3–C5)', minMidi: 48, maxMidi: 72, minHz: 120, maxHz: 560 },
    bass:       { label: 'Bass (E2–E4)', minMidi: 40, maxMidi: 64, minHz: 75, maxHz: 360 },
    guitar:     { label: 'Guitar (E2–E5)', minMidi: 40, maxMidi: 76, minHz: 75, maxHz: 700 },
  };

  function freqToMidi(freq, a4 = 440) {
    return 69 + 12 * Math.log2(freq / a4);
  }

  function midiToFreq(midi, a4 = 440) {
    return a4 * Math.pow(2, (midi - 69) / 12);
  }

  function freqToNoteInfo(freq, a4 = 440) {
    const midiFloat = freqToMidi(freq, a4);
    const midi = Math.round(midiFloat);
    const cents = (midiFloat - midi) * 100;
    const noteIndex = ((midi % 12) + 12) % 12;
    const octave = Math.floor(midi / 12) - 1;
    const name = `${NOTE_NAMES[noteIndex]}${octave}`;
    const solfege = SOLFEGE_NAMES[noteIndex];
    const exactFreq = midiToFreq(midi, a4);

    return {
      freq,
      midi,
      midiFloat,
      cents,
      name,
      noteName: NOTE_NAMES[noteIndex],
      octave,
      solfege,
      exactFreq,
    };
  }

  function midiToName(midi) {
    const noteIndex = ((midi % 12) + 12) % 12;
    const octave = Math.floor(midi / 12) - 1;
    return `${NOTE_NAMES[noteIndex]}${octave}`;
  }

  function computeRms(buffer) {
    let sum = 0;
    for (let i = 0; i < buffer.length; i++) {
      const v = buffer[i];
      sum += v * v;
    }
    return Math.sqrt(sum / buffer.length);
  }

  /**
   * YIN pitch detection on a Float32Array audio buffer.
   * Returns { freq, clarity, rms } or null if unvoiced / silent.
   */
  function detectPitchYIN(buffer, sampleRate, options = {}) {
    const {
      rmsThreshold = 0.012,
      yinThreshold = 0.15,
      minFreq = 60,
      maxFreq = 1400,
    } = options;

    const rms = computeRms(buffer);
    if (rms < rmsThreshold) {
      return null;
    }

    const bufferSize = buffer.length;
    const halfSize = Math.floor(bufferSize / 2);

    const minTau = Math.max(2, Math.floor(sampleRate / maxFreq));
    const maxTau = Math.min(halfSize - 1, Math.ceil(sampleRate / minFreq));

    if (minTau >= maxTau) {
      return null;
    }

    const yinBuffer = new Float32Array(maxTau + 1);
    yinBuffer[0] = 1;

    let runningSum = 0;
    for (let tau = 1; tau <= maxTau; tau++) {
      let sum = 0;
      for (let i = 0; i < halfSize; i++) {
        const delta = buffer[i] - buffer[i + tau];
        sum += delta * delta;
      }
      runningSum += sum;
      yinBuffer[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1;
    }

    let tauEstimate = -1;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (yinBuffer[tau] < yinThreshold) {
        while (tau + 1 <= maxTau && yinBuffer[tau + 1] < yinBuffer[tau]) {
          tau++;
        }
        tauEstimate = tau;
        break;
      }
    }

    if (tauEstimate === -1) {
      return null;
    }

    const clarity = 1 - yinBuffer[tauEstimate];

    let betterTau = tauEstimate;
    if (tauEstimate > 0 && tauEstimate < maxTau) {
      const s0 = yinBuffer[tauEstimate - 1];
      const s1 = yinBuffer[tauEstimate];
      const s2 = yinBuffer[tauEstimate + 1];
      const denom = 2 * s1 - s2 - s0;
      if (Math.abs(denom) > 1e-10) {
        betterTau = tauEstimate + (s2 - s0) / (2 * denom);
      }
    }

    const freq = sampleRate / betterTau;
    if (!Number.isFinite(freq) || freq < minFreq || freq > maxFreq) {
      return null;
    }

    return { freq, clarity, rms };
  }

  /**
   * Analyzes recent pitch points to classify stability ("Steady note", "Vibrato", "Gliding").
   */
  function classifyStability(recentPoints) {
    if (!recentPoints || recentPoints.length < 6) {
      return 'Listening…';
    }

    const midis = recentPoints.map((p) => p.midi);
    const first = midis[0];
    const last = midis[midis.length - 1];
    const mean = midis.reduce((a, b) => a + b, 0) / midis.length;

    let variance = 0;
    let min = Infinity;
    let max = -Infinity;
    let zeroCrossings = 0;

    for (let i = 0; i < midis.length; i++) {
      const diff = midis[i] - mean;
      variance += diff * diff;
      if (midis[i] < min) min = midis[i];
      if (midis[i] > max) max = midis[i];
      if (i > 0 && (midis[i - 1] - mean) * diff < 0) {
        zeroCrossings++;
      }
    }

    const stdCents = Math.sqrt(variance / midis.length) * 100;
    const spanCents = (max - min) * 100;
    const netDriftCents = Math.abs(last - first) * 100;

    if (netDriftCents > 65) {
      return 'Gliding';
    }
    if (stdCents <= 18 && spanCents <= 45) {
      return 'Steady note';
    }
    if (zeroCrossings >= 2 && spanCents <= 220) {
      return 'Vibrato';
    }
    if (spanCents > 220) {
      return 'Pitch shift';
    }
    return 'Unsteady';
  }

  const api = {
    NOTE_NAMES,
    SOLFEGE_NAMES,
    PITCH_RANGES,
    freqToMidi,
    midiToFreq,
    freqToNoteInfo,
    midiToName,
    computeRms,
    detectPitchYIN,
    classifyStability,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.PitchDetector = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
