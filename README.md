# imogu

**A small, on-device camera check for lips that look closed, slightly open, or open.**

imogu is a browser prototype for trying lip-opening detection and reminders. A
webcam can see lip position, but it **cannot measure airflow or tell whether
you’re breathing through your mouth or nose**. It’s not for medical or sleep
monitoring. Breathe normally, never hold your breath for the app, and stop
whenever you like.

## Run it on your computer

Use [Node.js 22 or later](https://nodejs.org/) and a current browser with a
camera and WebGL support. These commands work in PowerShell, Command Prompt, or a terminal:

    npm run assets
    npm run build
    npm test
    npm start

Open **http://127.0.0.1:8788/** in the same computer’s browser. Camera access
requires **HTTPS or localhost**. Double-clicking index.html or opening a plain
HTTP URL on another device is not supported. The local server listens only on
loopback; a mobile test needs an HTTPS deployment.

The first command downloads the pinned official MediaPipe runtime and model,
then checks their cryptographic hashes. No npm dependencies are installed and
no dependency install scripts run. The default local build serves the assets from your own computer. The build
output is dist/; serve its WASM files as application/wasm. The camera won’t
run without the runtime assets.

### Deploy without redistributing the model

    npm run assets -- --hosted
    npm run build -- --hosted

Serve dist/ from HTTPS. This profile omits the model file and downloads only
the exact pinned 3.8 MB Face Landmarker model from Google on first camera use.
The browser makes a credential-free, referrer-free read-only GET and verifies
its SHA-256 before use. WASM still ships from your own app origin. The model
download does not contain webcam frames, audio, or any application data. If
that download is blocked, the detector shows an error and releases the camera.

## Try the detector

1. Select **Start camera**, then allow camera access. No camera is requested
   before you select Start.
2. Face the camera in good light, one person in view. Let your lips rest
   together comfortably during calibration. Breathe normally. A few blurry or
   slow frames won’t reset progress. If calibration can’t collect enough clear
   views in about 14 seconds, it turns the camera off and gives a retry hint.
3. Part your lips slightly for a moment, then relax them closed. Look for
   **Slightly open**, **Open**, and **Closed**. If you want an audible cue,
   turn **Sound on**. A clearly detected opening held for about 0.4 seconds
   can produce one quiet beep. Unclear, missing, or slow frames don’t count
   toward an audible reminder; a recent slow frame may still show a visual result.
4. Select **Stop camera** any time. Hiding or closing the tab also stops the
   camera. Start again to recalibrate if your lighting or camera angle changes.

Speaking, facial hair, low light, or a tilted or partly hidden face can affect
the result. Early prototypes may miss very small movements or give an
incorrect reading. The cue is optional; the visible reading always works
without sound.

## Privacy and scope

- Video frames are processed by MediaPipe/WebAssembly in the browser. imogu
  doesn’t upload camera frames, request a microphone, or record audio or video.
- Only one face is evaluated. The app gives no opening alerts when faces are
  missing, multiple, or too unclear to track.
- No account, analytics, history, scores, timers, or browser storage. The
  current observation and sound preference are held in memory while the page
  is open.

## Tests

    npm test

Run the build before the tests. They cover camera geometry and calibration with synthetic
landmarks, including sparse/noisy samples and timeout cleanup; slight and wider openings under the same alert debounce; gaps,
uncertain frames, and repeated alerts; and the fact that confirmed closure
rearms the cue. Cloud Chrome confirmed that the page opens, the sound switch changes state,
camera Start handles a missing device, and the hosted model download checks
its hash. The cloud browser had neither a compatible webcam nor the WebGL
support needed for frame inference. A real-world webcam run across different
lighting, faces and phones is still needed.

See [third-party sources and notices](THIRD_PARTY.md) and
[vendor.lock.json](vendor.lock.json) for pinned asset origins and hashes.
