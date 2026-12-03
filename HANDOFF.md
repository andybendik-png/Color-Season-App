# Handoff: verify, then add accounts

Status as of 15 Nov 2026. Live at **https://andybendik-png.github.io/Color-Season-App/**. Every push to `main` runs the tests, builds and deploys (`.github/workflows/deploy.yml`).

## 1. What exists

| Area | Where | State |
|---|---|---|
| Live colour scanner, calibration, saved colours, compare, HEX analyser | `src/components`, `src/engine` | Done; e2e-tested with a synthetic camera feed |
| 12-season palette database (637 colours) | `src/data/palettes`, `src/data/PROVENANCE.md` | Done; illustrative digital approximations, not measured swatches |
| Selfie season analysis (Me tab) | `src/engine/faceAnalysis.ts`, `src/components/SelfieStudio.tsx` | Done; heuristic thresholds, not validated against draped people |
| Virtual drape test | `src/components/DrapeTest.tsx` | Done |
| Eyebrow mapping | `src/engine/brows.ts`, `src/components/BrowStudio.tsx` | Done; tested on one low-res photo only |
| Face landmarks (MediaPipe) | `src/engine/faceLandmarks.ts` | The model is downloaded in CI (`npm run fetch-model`) and served from the app's own origin |
| Accounts + sync (Firebase) | `src/cloud/`, `src/firebaseConfig.ts`, `firestore.rules` | **Code done, not switched on.** `firebaseConfig` is `null` |
| Research notes with sources | Claude project doc `research-selfie-season-and-brows.md` | Done |

## 2. Verification checklist

### Automated
1. `npm ci && npm test`: expect **109 tests passing**. These cover colour maths against published references, all 34 Sharma CIEDE2000 pairs, colour correction, season matching, palette coherence, selfie scoring and brow geometry.
2. `npm run build` should finish with no TypeScript errors.
3. Check the GitHub Actions run is green, and that `/models/face_landmarker.task` and `/mediapipe-wasm/` are served on the Pages site.

### Manual, on an iPhone in Safari (not done yet, highest priority)
1. **Scan tab:** camera starts, the sampling circle and Stable chip update, the season chip shows on the camera, and Freeze → tap-to-pick works.
2. **Camera controls panel:** check which controls iOS actually reports. Expect white-balance and exposure locks to show as unavailable.
3. **Calibrate:** create a profile, adjust it and save. The Scan tab then shows that profile name and a corrected value next to the raw one.
4. **Add to Home Screen:** the app opens full-screen. Turn on Airplane mode, reopen, and confirm it still loads.
5. **Me tab:** a front-camera selfie is found automatically and the points land on their targets. Drag one point and confirm the results change. Tick the white-reference box and drag the White point onto white paper.
6. **Selfie orientation:** check that iPhone photos come in the right way up, and whether front-camera photos are mirrored. Brow labels say "left/right of the photo" for this reason.
7. **Drape test:** the 9 steps complete and the ranking changes.
8. **Brows:** check the Map, After and Before views on a sharp, straight-on photo. Look for false "trim" areas from eye-socket shadow.
9. **Saved:** saving and reopening an analysis works, and data survives an app restart.

### Things worth challenging
- **Season scoring for selfies** (`faceAnalysis.ts`): the thresholds (skin hue centre 57°, contrast centre 38 L*, and so on) are educated guesses. The best check is photos of people with a known, professionally draped season.
- **Brow hair detection** uses luminance. On blurry or very light brows it can mistake shadow for hair. Mitigations are in `computeMasks` in `BrowStudio.tsx`.
- **Palette bias:** Soft Summer has 77 reference colours and the other seasons 50–55, which slightly favours Soft Summer in close calls.
- **Undertone model:** two earlier versions were rejected. The current approach is documented in `src/engine/attributes.ts`.

## 3. Turning on Firebase accounts
Follow **`FIREBASE_SETUP.md`**. In short:
1. Create a Firebase project on the free Spark plan.
2. Enable Email/Password and Google sign-in, and add `andybendik-png.github.io` to the authorised domains.
3. Create a Firestore database (EU location) and publish the rules from `firestore.rules`.
4. Paste the web config into `src/firebaseConfig.ts`, then push.

Design choices already made:
- **Photos are stored in Firestore**, compressed to a JPEG under 1 MiB. Cloud Storage would need the paid Blaze plan.
- **Google sign-in uses a popup**, because Safari breaks redirect sign-in on non-Firebase domains.
- **Sync is a two-way merge by id, and the newer copy wins** (`src/cloud/sync.ts`). Deletes are pushed as they happen; there are no tombstones yet. So if two devices are offline, something deleted on one can come back from the other.

## 4. Alternatives to Firebase
Everything backend-specific is in **`src/cloud/cloud.ts`** and `src/cloud/sync.ts`. An alternative backend only has to provide the same exports:
- auth: `watchUser`, `signUp`, `signIn`, `signInGoogle`, `resetPassword`, `signOut`
- push/remove for samples, profiles and analyses
- `pullAll`, `deleteAccountAndData`

The UI (`AccountPanel.tsx`) and the local IndexedDB store stay as they are.

| Option | Pros | Cons |
|---|---|---|
| **Supabase** (Postgres + Auth + Storage) | Row-level security; EU region; photos can go in Storage on the free tier; SQL access | New schema and policies to write; free projects pause after inactivity |
| **PocketBase** (self-hosted, single binary) | Full control; auth and file storage built in | You run and patch a server (e.g. a small VPS or Fly.io) |
| **No accounts: iCloud/Drive via file export** | No backend and maximum privacy; Export/Import JSON already exists | Manual; photos are not in the export yet |
| **Cloudflare (Workers + D1 + R2)** | Cheap, fast, EU-friendly | Auth must be built or added (e.g. via a third-party provider) |

Whichever you choose: face photos are biometric-adjacent personal data. Keep them private per user, offer deletion (already in the UI) and choose an EU data location.

## 4b. Changes 16 Nov 2026: capture, item types, selfie camera
- **Capture & save** on the Scan tab saves a small photo (480 px max JPEG) of what is on screen, with the sampled spot circled. A save sheet then asks for a name, an item type (Top, Knitwear, Trousers / jeans, Shoes, Bag, Makeup, Home / paint and so on) and an optional note. The photo is stored inline in the sample (`SavedSample.photo`), so it syncs with no new Firestore collection.
- **Saved tab:** photo thumbnails, an item-type filter, item type editable per colour, a full-size photo view and "Remove photo, keep colour".
- **Selfie camera:** a Rear/Selfie switch on the camera view. The front-camera preview and the frozen frame are both mirrored, so tap-to-pick matches what you see (e2e-tested with a split-colour feed). Samples record `camera: 'front' | 'rear'`.
- Samples now carry `updatedAt`, so edits sync as the newer copy.
- **⚠ Firestore rules fix, needs redeploying:** `request.resource.size()` is not valid on a resource. It is now `request.resource.data.size()`. If the old rules are what's deployed, every cloud write may be denied. Redeploy with `firebase deploy --only firestore:rules --project color-season-app`, then confirm one signed-in save shows up in the Firestore console.
- Not tested on a real iPhone: front camera switching, and Safari's handling of `facingMode: 'user'`.

## 4c. Changes 16 Nov 2026 (evening): Face tab, tab consolidation
- **Tabs reduced from 7 to 5:** Scan (Camera/HEX/Calibrate), My colours, Face, Saved (Colours/Compare), Guide. A single photo session (`src/hooks/useFaceSession.ts`) is shared by My colours and Face.
- **Face tab:** perceived thirds and fifths (`src/engine/proportions.ts`), style tips (`src/engine/faceStyling.ts`), draggable lines and brow handles, saved per-user options, and progress history.
- **Data:** `SavedAnalysis` gained optional `pose`, `proportions` and `browOverrides` fields inside the existing `analyses` collection. No new Firestore collection.
- **Tested** on one real photo (woman, hair back, tilted, turned head, smiling), a fringe and a beard painted into that photo, synthetic faces (including a low fringe and a grey beard), and 6 sample photos for eye spacing. 123 unit tests pass.
- **Eye-spacing threshold:** the gap-to-eye ratio ran 1.17–1.38 across the sample photos, because the mesh's eye corners sit inside the true corners and real gaps are usually wider than the canon. "Balanced" is therefore centred on 1.22; wide-set means > 1.45 and close-set < 0.98. **Not tested** on a real iPhone selfie or on a range of hair and skin colours. Hairline and beard detection use colour edges, so hair close in colour to the skin or blurred edges need manual dragging.
- Hair / face-skin labels now come from the SegFormer garment parser (`selfieLabels`); the MediaPipe multiclass selfie model was removed.

## 5. Known gaps / next steps
1. Test everything in section 2 on a real iPhone.
2. Add selfie-analysis photos to the JSON export (capture photos are already included, because they are stored inside the samples).
3. Add delete tombstones to sync.
4. Validate the selfie scoring against real draped results and tune the thresholds in `faceAnalysis.ts`.
5. Optionally add a calibration-card workflow (colour checker) for objective camera correction.

## 6. Repo map
```
src/engine/      colour maths, sampling, correction, matching, selfie scoring, brows, landmarks
src/data/        seasons + palettes (+ PROVENANCE.md)
src/components/  UI
src/storage/     IndexedDB (samples, profiles, analyses, settings)
src/cloud/       Firebase auth + Firestore sync (lazy-loaded)
src/tests/       vitest suites
scripts/         copy-assets.mjs (MediaPipe WASM → public/)
```

## Model benchmark (Dec 2026)

One segmentation model for the whole app: SegFormer-B2 clothes (quantised ONNX), run in a Web Worker (`tryon/segformer.worker.ts`).
Input is 512 px for still photos and 384 px for the live camera. The MediaPipe selfie_multiclass model was removed.

Segmentation: 200 human-parsing photos, 453 recoloured garments, garment-class mIoU, single-thread WASM. These photos are in the models' training set, so the absolute scores are optimistic; the ranking is what matters.

| Model @ input | mIoU | ms/img |
|---|---|---|
| B0 q @384 | 0.633 | 191 |
| B0 fp32 @512 | 0.682 | 369 |
| B2 q @384 (live) | 0.777 | 975 |
| B2 fp16 @384 | 0.794 | 1192 |
| B2 q @512 (stills) | **0.811** | 1868 |

Colour extraction (B2 @512 masks; season agreement with the true colour's top season, using `analyseColour`):

| Method | Median ΔE00 | Season agreement |
|---|---|---|
| plain trimmed median | 0.96 | 80.8% |
| outfit clusters, old merge | 2.36 | 65.1% |
| outfit clusters + shading merge (`shadeAB` 14, `shadeL` 40) | 0.78 | 76.3% |
| garmentReading, old | 3.05 | 62.2% |
| garmentReading + shading merge | 1.12 | 74.3% |

The plain median wins on solid garments, but it averages prints into mud, so the cluster methods stay, with the shading merge.

Season classifier: leave-one-out on the 637 reference colours. `analyseColour` (ΔE00 3-NN + fit) scores 34.5% top-1, 79.3% top-3 and 85.6% warm/cool. The OKLCH gates as a classifier score 21.7% / 56.0% / 69.2%. Parameter sweeps found nothing better than noise. `analyseColour` stays the classifier everywhere; the gates only generate and filter colours.
