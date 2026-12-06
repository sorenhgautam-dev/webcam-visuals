# Models

Served from this project so the app makes no third-party requests at runtime.

| File | Source | SHA-256 |
| ---- | ------ | ------- |
| `hand_landmarker.task` | `https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task` | `fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1` |
| `face_landmarker.task` | `https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task` | `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff` |
| `pose_landmarker_lite.task` | `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task` | `59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a` |

All three are Google MediaPipe models, downloaded on 2026-12-06. Their model cards state the Apache License
2.0; check the current cards before redistributing. `latest` can change upstream, so compare checksums after
re-downloading. The pose model loads only when the tracking view opens.

- Hand landmarker: <https://ai.google.dev/edge/mediapipe/solutions/vision/hand_landmarker>
- Face landmarker: <https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker>
- Pose landmarker: <https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker>
