# Pitch Monitor

A lightweight, zero-dependency static web app for real-time vocal and instrument pitch monitoring in the browser.

## Features

- **Real-time YIN pitch detection** via Web Audio API with parabolic interpolation and median glitch filtering
- **Full-height pitch-vs-time canvas graph** with note names, exact Hz labels, semitone grid, active note highlight, and playhead
- **Scale highlighting**: choose a root note and scale (Major, Minor, Pentatonic, Blues, Modes, etc.) to highlight in-scale notes and the tonic directly in the monitor
- **Vertical auto-scroll & interactive inspection**: vertical auto-scroll nudges only when pitch approaches the top/bottom edges; turning it off locks the vertical view while horizontal time continues scrolling. Drag vertically or scroll to shift octaves (double-click to re-enable auto-scroll)
- **Live readout**: note name, solfège, frequency (Hz), cents tuning meter, and stability detection (`Steady note`, `Vibrato`, `Gliding`)
- **Configurable settings**: A4 reference frequency (400–480 Hz), microphone input, vocal/instrument range presets, noise gate threshold, time window, and vertical note span

## Running Locally

Because browsers require a secure context (`localhost` or `https://`) for microphone access (`getUserMedia`), serve the folder with any static HTTP server:

```bash
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000) in your browser.
