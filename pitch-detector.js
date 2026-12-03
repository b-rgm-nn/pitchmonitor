/**
 * Real-time monophonic pitch detection using the YIN algorithm
 * (de Cheveigné & Kawahara, 2002) with parabolic interpolation.
 */
(function (root) {
  'use strict';

  const NOTE_NAMES_SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const NOTE_NAMES_FLAT  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  const NOTE_NAMES = NOTE_NAMES_SHARP;

  const SOLFEGE_SHARP = ['DO', 'DO#', 'RE', 'RE#', 'MI', 'FA', 'FA#', 'SOL', 'SOL#', 'LA', 'LA#', 'SI'];
  const SOLFEGE_FLAT  = ['DO', 'REb', 'RE', 'MIb', 'MI', 'FA', 'SOLb', 'SOL', 'LAb', 'LA', 'SIb', 'SI'];
  const SOLFEGE_NAMES = SOLFEGE_SHARP;

  // Major keys whose standard key signature uses flats: F (5), Bb (10), Eb (3), Ab (8), Db (1)
  const FLAT_MAJOR_KEYS = new Set([5, 10, 3, 8, 1]);

  const SCALES = {
    none:             { label: 'None', intervals: null, relMajorOffset: 0 },
    major:            { label: 'Major', intervals: [0, 2, 4, 5, 7, 9, 11], relMajorOffset: 0 },
    minor:            { label: 'Natural Minor', intervals: [0, 2, 3, 5, 7, 8, 10], relMajorOffset: 3 },
    harmonic_minor:   { label: 'Harmonic Minor', intervals: [0, 2, 3, 5, 7, 8, 11], relMajorOffset: 3 },
    melodic_minor:    { label: 'Melodic Minor', intervals: [0, 2, 3, 5, 7, 9, 11], relMajorOffset: 3 },
    major_pentatonic: { label: 'Major Pentatonic', intervals: [0, 2, 4, 7, 9], relMajorOffset: 0 },
    minor_pentatonic: { label: 'Minor Pentatonic', intervals: [0, 3, 5, 7, 10], relMajorOffset: 3 },
    blues:            { label: 'Blues', intervals: [0, 3, 5, 6, 7, 10], relMajorOffset: 3 },
    dorian:           { label: 'Dorian', intervals: [0, 2, 3, 5, 7, 9, 10], relMajorOffset: 10 },
    mixolydian:       { label: 'Mixolydian', intervals: [0, 2, 4, 5, 7, 9, 10], relMajorOffset: 5 },
    lydian:           { label: 'Lydian', intervals: [0, 2, 4, 6, 7, 9, 11], relMajorOffset: 7 },
    phrygian:         { label: 'Phrygian', intervals: [0, 1, 3, 5, 7, 8, 10], relMajorOffset: 8 },
  };

  function scaleUsesFlats(rootPitchClass, scaleKey) {
    const scale = SCALES[scaleKey];
    if (!scale || !scale.intervals) return false;
    const relMajor = ((rootPitchClass + scale.relMajorOffset) % 12 + 12) % 12;
    if (relMajor === 6 && scale.relMajorOffset === 3) return true; // Prefer Eb minor over D# minor
    return FLAT_MAJOR_KEYS.has(relMajor);
  }

  function getScaleRootLabel(rootPitchClass, scaleKey) {
    const pc = ((rootPitchClass % 12) + 12) % 12;
    return scaleUsesFlats(pc, scaleKey) ? NOTE_NAMES_FLAT[pc] : NOTE_NAMES_SHARP[pc];
  }

  function getNoteSpelling(midi, scaleRoot = 0, scaleType = 'none') {
    const pc = ((midi % 12) + 12) % 12;
    const octave = Math.floor(midi / 12) - 1;
    let useFlat = scaleUsesFlats(scaleRoot, scaleType);

    // Raised leading tone in harmonic/melodic minor (e.g. F# in G harmonic minor, C# in D harmonic minor)
    if (useFlat && (scaleType === 'harmonic_minor' || scaleType === 'melodic_minor')) {
      const interval = ((pc - scaleRoot) % 12 + 12) % 12;
      if (interval === 11) {
        useFlat = false;
      }
    }

    const noteName = useFlat ? NOTE_NAMES_FLAT[pc] : NOTE_NAMES_SHARP[pc];
    const solfege = useFlat ? SOLFEGE_FLAT[pc] : SOLFEGE_SHARP[pc];
    return {
      noteName,
      solfege,
      name: `${noteName}${octave}`,
      octave,
    };
  }

  function getScaleNoteRole(midi, rootPitchClass, scaleKey) {
    const scale = SCALES[scaleKey];
    if (!scale || !scale.intervals) return null;
    const pc = ((midi % 12) + 12) % 12;
    const interval = ((pc - rootPitchClass) % 12 + 12) % 12;
    if (interval === 0) return 'root';
    if (scale.intervals.includes(interval)) return 'scale';
    return 'outside';
  }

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

  function freqToNoteInfo(freq, a4 = 440, scaleRoot = 0, scaleType = 'none') {
    const midiFloat = freqToMidi(freq, a4);
    const midi = Math.round(midiFloat);
    const cents = (midiFloat - midi) * 100;
    const spelling = getNoteSpelling(midi, scaleRoot, scaleType);
    const exactFreq = midiToFreq(midi, a4);

    return {
      freq,
      midi,
      midiFloat,
      cents,
      name: spelling.name,
      noteName: spelling.noteName,
      octave: spelling.octave,
      solfege: spelling.solfege,
      exactFreq,
    };
  }

  function midiToName(midi, scaleRoot = 0, scaleType = 'none') {
    return getNoteSpelling(midi, scaleRoot, scaleType).name;
  }

  function computeRms(buffer) {
    let mean = 0;
    for (let i = 0; i < buffer.length; i++) {
      mean += buffer[i];
    }
    mean /= buffer.length;

    let sum = 0;
    for (let i = 0; i < buffer.length; i++) {
      const v = buffer[i] - mean;
      sum += v * v;
    }
    return Math.sqrt(sum / buffer.length);
  }

  function findLocalMinNear(yinBuffer, centerTau, radius, minTau, maxTau) {
    const start = Math.max(minTau, Math.floor(centerTau - radius));
    const end = Math.min(maxTau, Math.ceil(centerTau + radius));
    let bestTau = -1;
    let bestVal = Infinity;
    for (let t = start; t <= end; t++) {
      if (yinBuffer[t] < bestVal) {
        bestVal = yinBuffer[t];
        bestTau = t;
      }
    }
    if (bestTau === -1) return -1;
    // Refine to exact local trough if on a slope
    while (bestTau > minTau && yinBuffer[bestTau - 1] < yinBuffer[bestTau]) {
      bestTau--;
    }
    while (bestTau < maxTau && yinBuffer[bestTau + 1] < yinBuffer[bestTau]) {
      bestTau++;
    }
    return bestTau;
  }

  /**
   * YIN pitch detection on a Float32Array audio buffer with octave-jump protection.
   * Returns { freq, clarity, rms } or null if unvoiced / silent.
   */
  function detectPitchYIN(buffer, sampleRate, options = {}) {
    const {
      rmsThreshold = 0.004,
      yinThreshold = 0.22,
      minFreq = 60,
      maxFreq = 1400,
      prevFreq = null,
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

    // Soft fallback for quiet/breathy tones whose CMNDF dips just above yinThreshold
    if (tauEstimate === -1) {
      let bestTau = -1;
      let bestVal = Math.min(0.28, yinThreshold + 0.06);
      for (let tau = minTau; tau <= maxTau; tau++) {
        if (yinBuffer[tau] < bestVal) {
          bestVal = yinBuffer[tau];
          bestTau = tau;
        }
      }
      if (bestTau !== -1) {
        tauEstimate = bestTau;
      }
    }

    if (tauEstimate === -1) {
      return null;
    }

    // Guard 1: Check if 2*tauEstimate is a much deeper fundamental (prevents 2nd-harmonic octave-up lock)
    const doubleTauTarget = tauEstimate * 2;
    if (doubleTauTarget <= maxTau) {
      const tauDouble = findLocalMinNear(
        yinBuffer,
        doubleTauTarget,
        Math.max(2, doubleTauTarget * 0.06),
        minTau,
        maxTau
      );
      if (
        tauDouble !== -1 &&
        yinBuffer[tauDouble] < yinBuffer[tauEstimate] * 0.7 &&
        yinBuffer[tauEstimate] - yinBuffer[tauDouble] > 0.035
      ) {
        tauEstimate = tauDouble;
      }
    }

    // Guard 2: Temporal octave continuity when previous frequency is known
    if (prevFreq && prevFreq >= minFreq && prevFreq <= maxFreq) {
      const prevTau = sampleRate / prevFreq;
      const ratio = tauEstimate / prevTau;

      // Possible erroneous octave-down jump (tau doubled because fundamental slightly exceeded yinThreshold)
      if (ratio >= 1.82 && ratio <= 2.18) {
        const tauNearPrev = findLocalMinNear(
          yinBuffer,
          prevTau,
          Math.max(2, prevTau * 0.12),
          minTau,
          maxTau
        );
        if (
          tauNearPrev !== -1 &&
          yinBuffer[tauNearPrev] < Math.min(0.26, yinBuffer[tauEstimate] + 0.12)
        ) {
          tauEstimate = tauNearPrev;
        }
      }
      // Possible erroneous octave-up jump (2nd harmonic dipped below threshold, but prevTau is clearly cleaner)
      else if (ratio >= 0.45 && ratio <= 0.55) {
        const tauNearPrev = findLocalMinNear(
          yinBuffer,
          prevTau,
          Math.max(2, prevTau * 0.12),
          minTau,
          maxTau
        );
        if (
          tauNearPrev !== -1 &&
          yinBuffer[tauNearPrev] + 0.025 < yinBuffer[tauEstimate]
        ) {
          tauEstimate = tauNearPrev;
        }
      }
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
      return '';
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
    NOTE_NAMES_SHARP,
    NOTE_NAMES_FLAT,
    SOLFEGE_NAMES,
    PITCH_RANGES,
    SCALES,
    scaleUsesFlats,
    getScaleRootLabel,
    getNoteSpelling,
    getScaleNoteRole,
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
