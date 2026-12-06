# CHROME GOD

A real-time, browser-based webcam experience. You steer a living liquid-chrome organism with your hands, eyes,
blinks, expressions and head. Everything runs locally in the browser; no video leaves the device.

**Status: foundation only.** The experience is not built yet. The app currently renders a capability report
(WebGPU, WebGL2, camera API, workers, audio) for the browser it runs in. See [SPEC.md](SPEC.md) for what is
intended, implemented and verified.

## Requirements

- Node.js `^20.19.0` or `>=22.12.0` (Vite 8). Node 20 reached end of life in April 2026, so prefer 22 or newer.
- npm
- A browser with WebGPU for development. See [docs/technical-decisions.md](docs/technical-decisions.md) for the
  support picture and what is still unverified.

## Quick start

```sh
npm install
npm run dev        # http://localhost:5173
```

The camera API only works on `localhost` or HTTPS.

## Commands

| Command             | What it does                                              |
| ------------------- | --------------------------------------------------------- |
| `npm run dev`       | Vite dev server with hot reload                           |
| `npm run typecheck` | Strict TypeScript check, no emit                          |
| `npm run build`     | Typecheck, then production build into `dist/`             |
| `npm run preview`   | Serve the production build locally                        |

Vite transpiles TypeScript without type-checking, so run `typecheck` (or `build`) before trusting a change.

## Where things are

- `src/main.ts`: entry point.
- `src/diagnostics/`: feature detection and the capability report.
- `SPEC.md`: product vision, behavior ledger, acceptance criteria.
- `docs/interaction-map.md`: body signals mapped to visual and audio responses.
- `docs/technical-decisions.md`: stack choices, alternatives, open questions.
- `docs/visual-direction.html`: open directly in a browser; a 2D reference for the look and palette.

New `src/` modules are added when they get their first real file, not in advance.
