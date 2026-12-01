// Copies the MediaPipe WASM runtime into public/ so it is served from this origin (offline-capable).
import { cpSync, mkdirSync, existsSync } from 'node:fs';
const src = 'node_modules/@mediapipe/tasks-vision/wasm', dst = 'public/mediapipe-wasm';
if (existsSync(src)) { mkdirSync(dst, { recursive: true }); cpSync(src, dst, { recursive: true }); console.log('copied mediapipe wasm'); }
// onnxruntime-web (garment parsing): plain single-thread WASM runtime, served from this origin.
const ortSrc = 'node_modules/onnxruntime-web/dist', ortDst = 'public/ort-wasm';
if (existsSync(ortSrc)) { mkdirSync(ortDst, { recursive: true }); for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) cpSync(`${ortSrc}/${f}`, `${ortDst}/${f}`); console.log('copied ort wasm'); }
if (!existsSync('public/models/segformer_b2_clothes_q.onnx')) console.warn('NOTE: public/models/segformer_b2_clothes_q.onnx missing; garments fall back to the basic clothes mask. CI downloads it.');
if (!existsSync('public/models/face_landmarker.task')) console.warn('NOTE: public/models/face_landmarker.task missing; automatic face finding will fall back to manual points. CI downloads it.');
