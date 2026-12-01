# Pitch Monitor

A lightweight, zero-dependency static web app for real-time vocal and instrument pitch monitoring in the browser.

## Features

- **Real-time YIN pitch detection** via Web Audio API with parabolic interpolation and median glitch filtering
- **Live pitch-vs-time canvas graph** with note names, exact Hz labels, semitone grid, active note highlight, and playhead
- **Auto-scroll & interactive inspection**: drag horizontally to scrub history, drag vertically or scroll to shift octaves (double-click to re-center)
- **Live readout**: note name, solfège, frequency (Hz), cents tuning meter, and stability detection (`Steady note`, `Vibrato`, `Gliding`)
- **Configurable settings**: A4 reference frequency (400–480 Hz), microphone input, vocal/instrument range presets, noise gate threshold, time window, and vertical note span
- **Built-in Demo mode**: test the graph and readout immediately without a microphone

## Running Locally

Because browsers require a secure context (`localhost` or `https://`) for microphone access (`getUserMedia`), serve the folder with any static HTTP server:

```bash
python3 -m http.server 8000
```

Then open [http://localhost:8000](http://localhost:8000) in your browser.

You can also open `index.html` directly via `file://` to use Demo mode (or live mic in browsers that allow `file://` microphone access).
