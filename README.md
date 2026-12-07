# Vivek_Telestrations

Offline-first, pass-and-play draw-and-guess game. One device is passed around: write a phrase, draw it, guess the drawing, repeat, then watch the chain fall apart in the reveal. Built as a PWA (Vite, React, TypeScript, IndexedDB). No backend, no accounts.

## Run locally

```bash
npm install
npm run dev        # open the printed URL (use your LAN address to test on a phone)
npm test           # unit tests for the rules and replay timeline
npm run build      # type-check + production build into dist/
```

## Deploy to GitHub Pages

1. Create a GitHub repo named **Vivek_Telestration** and push this project to the `main` branch.
2. In the repo go to **Settings > Pages** and set **Source** to **GitHub Actions**.
3. Each push to `main` builds and deploys. The app will be at `https://<your-username>.github.io/Vivek_Telestration/`.

If you name the repo something else, change `base` in `vite.config.ts` to `'/your-repo-name/'`. It must match the repo name exactly (case-sensitive).

## Install on a device (optional)

Open the link once while online so the app caches itself. After that it works offline.
- iPad/iPhone: Safari > Share > Add to Home Screen.
- Android: Chrome menu > Install app.

## Defaults

- Round size 5, odd sizes only, 3 to 19.
- Timers: write 30s, draw 40s, guess 30s, plus a 30s review limit on the previous page (all adjustable in Settings).
- Reveal replay speed 2x (1x, 1.5x, 2x, 2.5x, 3x).
- Only the current game is kept; games older than 24 hours are purged on launch.

## Hidden controls

On the "Pass the device" screen, long-press the faint circle at the bottom-right for 1.5 seconds. After turn 3, 5, 7 and so on it offers to end the round early. At any other point it offers to discard the round.

## Layout

- `src/lib/rules.ts` activity alternation, odd-size rule, `canEndRound`
- `src/lib/store.ts` IndexedDB behind a `GameStore` interface; contributions are write-once
- `src/lib/render.ts`, `timeline.ts` shared stroke renderer and replay timeline
- `src/components/` Home, Gate, NameStep, ReadyStep, Turn, DrawingCanvas, ReplayCanvas, Reveal

## Online play backend (in progress)

The `worker/` folder holds the Cloudflare Worker + Durable Object backend for online play. Pass-and-play does not use it and keeps working offline.

- Deployed automatically by `.github/workflows/deploy-worker.yml` when `worker/` changes. It needs two repository secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- Local run: `cd worker && npm install && npm run dev`, then `npm run test:smoke` in another terminal.
- Health check: `https://vivek-telestrations.vivek-telestrations.workers.dev/api/health`
