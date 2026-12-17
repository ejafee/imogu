# Third-party sources and notices

The public source contains the code, build instructions and asset hashes, not
the downloaded binaries or model. npm run assets downloads these two verified
artifacts over HTTPS and does not run package scripts.

- [Google MediaPipe Tasks Vision](https://www.npmjs.com/package/@mediapipe/tasks-vision),
  exact release **1.4.0** from the npm registry. The package declares
  Apache-2.0 and supplies the full license and third-party notices. The asset
  fetcher preserves both as vendor/mediapipe/LICENSE and
  vendor/mediapipe/NOTICE, and the static build includes them.
- [Google MediaPipe Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker),
  the official float16 model, pinned to [model revision 1](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task).
  Refer to Google’s distribution and model documentation for terms.

[vendor.lock.json](vendor.lock.json) pins the registry SRI (SHA-512), model
SHA-256, and each delivered asset’s SHA-256. Runtime and styles are served by the application. In the hosted profile only the immutable model is instead downloaded directly from Google, verified locally, and never redistributed by this project. No person’s photo,
camera frame, or voice is bundled.
