import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

// ============================================================================
// Color Maps (YlOrRd distortion heatmap + inverted triangle magenta highlight)
// ============================================================================

const YLORRD = [
  [0.0, 254, 249, 219],
  [0.18, 254, 227, 145],
  [0.42, 254, 178, 76],
  [0.68, 240, 99, 43],
  [0.88, 203, 24, 29],
  [1.0, 128, 0, 38],
];

function sampleDistortionRGB(psi, energyType, isFlipped) {
  if (isFlipped) return [233, 30, 99]; // vivid magenta for flipped triangles
  let t;
  if (energyType === 'arap') {
    t = Math.log1p(Math.max(0, psi) * 18.0) / Math.log1p(18.0 * 1.2);
  } else if (energyType === 'untangle') {
    t = Math.log1p(Math.max(0, psi - 1.0) * 1.2) / Math.log1p(1.2 * 10.0);
  } else {
    // Symmetric Dirichlet: ideal = 2.0, map [2.0, 10.0+] smoothly via log compression
    t = Math.log1p(Math.max(0, psi - 2.0) * 0.9) / Math.log1p(0.9 * 8.0);
  }
  t = Math.max(0, Math.min(1, t));
  for (let i = 0; i < YLORRD.length - 1; i++) {
    const a = YLORRD[i], b = YLORRD[i + 1];
    if (t <= b[0]) {
      const f = (t - a[0]) / Math.max(b[0] - a[0], 1e-6);
      return [
        Math.round(a[1] + f * (b[1] - a[1])),
        Math.round(a[2] + f * (b[2] - a[2])),
        Math.round(a[3] + f * (b[3] - a[3])),
      ];
    }
  }
  const last = YLORRD[YLORRD.length - 1];
  return [last[1], last[2], last[3]];
}

function makeCheckerTexture() {
  const size = 1024;
  const cells = 16;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cell = size / cells;

  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const even = (x + y) % 2 === 0;
      // Subtle tint variation across U/V quadrants for clear orientation cue
      if (even) {
        ctx.fillStyle = '#f8fafc';
      } else {
        const major = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0;
        ctx.fillStyle = major ? '#3b82f6' : '#60a5fa';
      }
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  // Crisp thin grid lines
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= cells; i++) {
    const p = i * cell;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
  }
  // Bolder major grid lines every 4 cells
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.34)';
  ctx.lineWidth = 3.5;
  for (let i = 0; i <= cells; i += 4) {
    const p = i * cell;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  tex.needsUpdate = true;
  return tex;
}

// ============================================================================
// Application State
// ============================================================================

const state = {
  lang: 'en',
  theme: document.documentElement.getAttribute('data-theme') || 'light',
  preset: 'spot',
  customObj: null, // { name, text }
  method: 'neural', // 'neural' | 'diag_newton'
  energyType: 'sd', // 'sd' | 'arap' | 'untangle'
  useBoundaryRepulsion: false,
  shadeMode: 'checker', // 'checker' | 'distortion'
  showWireframe: false,
  showSeam: true,
  uvScale: 1.5,
  running: false,
  meshData: null, // { V, F, U, boundaryLoop, triEnergy, numVertices, numFaces, name, wasCut }
  history: [], // [{ iter, energy }]
  prevHistory: null, // { label, points: [{ iter, energy }] }
  prevMeshKey: '',
  // 2D UV pan/zoom camera
  uvCam: { cx: 0, cy: 0, scale: 1.0, userMoved: false },
};

// ============================================================================
// Three.js 3D Surface Viewport
// ============================================================================

const el3d = document.getElementById('view3d');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
el3d.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
camera.position.set(0, 0.45, 2.3);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.minDistance = 0.2;
controls.maxDistance = 12.0;

// Clean studio 3-point lighting
const hemiLight = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.05);
scene.add(hemiLight);
const keyLight = new THREE.DirectionalLight(0xffffff, 1.15);
keyLight.position.set(2.5, 4.0, 3.0);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.55);
fillLight.position.set(-3.0, 1.5, -2.0);
scene.add(fillLight);
const rimLight = new THREE.DirectionalLight(0xfef3c7, 0.35);
rimLight.position.set(0.0, -2.5, -3.0);
scene.add(rimLight);

const checkerTexture = makeCheckerTexture();
const matChecker = new THREE.MeshStandardMaterial({
  map: checkerTexture,
  roughness: 0.46,
  metalness: 0.04,
  side: THREE.DoubleSide,
  polygonOffset: true,
  polygonOffsetFactor: 1,
  polygonOffsetUnits: 1,
});
const matDistortion = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.52,
  metalness: 0.03,
  side: THREE.DoubleSide,
  polygonOffset: true,
  polygonOffsetFactor: 1,
  polygonOffsetUnits: 1,
});
const matWire = new THREE.MeshBasicMaterial({
  color: 0x0f172a,
  wireframe: true,
  transparent: true,
  opacity: 0.14,
});
const matSeam = new THREE.LineBasicMaterial({
  color: 0xea4335,
  linewidth: 2,
});

let meshGroup = new THREE.Group();
scene.add(meshGroup);
let threeMesh = null;
let threeWire = null;
let threeSeam = null;
let geomNonIndexed = null;

function sync3DTheme() {
  const dark = state.theme === 'dark';
  scene.background = new THREE.Color(dark ? 0x1a1c20 : 0xf4f6f9);
  matWire.color.setHex(dark ? 0xe2e8f0 : 0x0f172a);
  matWire.opacity = dark ? 0.16 : 0.13;
  hemiLight.intensity = dark ? 0.92 : 1.05;
}

function rebuild3DMesh(data, refitCamera = true) {
  meshGroup.clear();
  if (geomNonIndexed) geomNonIndexed.dispose();

  const { V, F, U, boundaryLoop, triEnergy, numFaces: M } = data;
  // Non-indexed triangle soup so per-triangle distortion colors are crisp flat-shaded per face
  const pos = new Float32Array(M * 9);
  const uv = new Float32Array(M * 6);
  const col = new Float32Array(M * 9);

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  for (let t = 0; t < M; t++) {
    const i0 = F[3 * t], i1 = F[3 * t + 1], i2 = F[3 * t + 2];
    const verts = [i0, i1, i2];
    for (let k = 0; k < 3; k++) {
      const v = verts[k];
      const x = V[3 * v], y = V[3 * v + 1], z = V[3 * v + 2];
      const pIdx = 9 * t + 3 * k;
      pos[pIdx] = x; pos[pIdx + 1] = y; pos[pIdx + 2] = z;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }

  geomNonIndexed = new THREE.BufferGeometry();
  geomNonIndexed.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geomNonIndexed.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geomNonIndexed.setAttribute('color', new THREE.BufferAttribute(col, 3));

  // Compute smooth vertex normals averaged per original vertex so 3D shading looks silky smooth!
  const vNorm = new Float32Array(data.numVertices * 3);
  for (let t = 0; t < M; t++) {
    const i0 = F[3 * t], i1 = F[3 * t + 1], i2 = F[3 * t + 2];
    const e1x = V[3 * i1] - V[3 * i0], e1y = V[3 * i1 + 1] - V[3 * i0 + 1], e1z = V[3 * i1 + 2] - V[3 * i0 + 2];
    const e2x = V[3 * i2] - V[3 * i0], e2y = V[3 * i2 + 1] - V[3 * i0 + 1], e2z = V[3 * i2 + 2] - V[3 * i0 + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    for (const v of [i0, i1, i2]) {
      vNorm[3 * v] += nx; vNorm[3 * v + 1] += ny; vNorm[3 * v + 2] += nz;
    }
  }
  for (let i = 0; i < data.numVertices; i++) {
    const nx = vNorm[3 * i], ny = vNorm[3 * i + 1], nz = vNorm[3 * i + 2];
    const len = Math.hypot(nx, ny, nz) || 1;
    vNorm[3 * i] = nx / len; vNorm[3 * i + 1] = ny / len; vNorm[3 * i + 2] = nz / len;
  }
  const nArr = new Float32Array(M * 9);
  for (let t = 0; t < M; t++) {
    const verts = [F[3 * t], F[3 * t + 1], F[3 * t + 2]];
    for (let k = 0; k < 3; k++) {
      const v = verts[k];
      nArr[9 * t + 3 * k] = vNorm[3 * v];
      nArr[9 * t + 3 * k + 1] = vNorm[3 * v + 1];
      nArr[9 * t + 3 * k + 2] = vNorm[3 * v + 2];
    }
  }
  geomNonIndexed.setAttribute('normal', new THREE.BufferAttribute(nArr, 3));

  threeMesh = new THREE.Mesh(geomNonIndexed, state.shadeMode === 'checker' ? matChecker : matDistortion);
  meshGroup.add(threeMesh);

  threeWire = new THREE.Mesh(geomNonIndexed, matWire);
  threeWire.visible = state.showWireframe;
  meshGroup.add(threeWire);

  // Boundary / Seam Loop in 3D
  const B = boundaryLoop.length;
  const seamPos = new Float32Array((B + 1) * 3);
  for (let i = 0; i <= B; i++) {
    const v = boundaryLoop[i % B];
    // Slight normal offset so boundary line never z-fights
    seamPos[3 * i] = V[3 * v] + vNorm[3 * v] * 0.0012;
    seamPos[3 * i + 1] = V[3 * v + 1] + vNorm[3 * v + 1] * 0.0012;
    seamPos[3 * i + 2] = V[3 * v + 2] + vNorm[3 * v + 2] * 0.0012;
  }
  const seamGeom = new THREE.BufferGeometry();
  seamGeom.setAttribute('position', new THREE.BufferAttribute(seamPos, 3));
  threeSeam = new THREE.Line(seamGeom, matSeam);
  threeSeam.visible = state.showSeam;
  meshGroup.add(threeSeam);

  update3DAttributes(data);

  if (refitCamera) {
    const cx = 0.5 * (minX + maxX);
    const cy = 0.5 * (minY + maxY);
    const cz = 0.5 * (minZ + maxZ);
    const radius = 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 0.5;
    controls.target.set(cx, cy, cz);
    const dist = radius * 2.45;
    camera.position.set(cx + dist * 0.35, cy + dist * 0.28, cz + dist * 0.92);
    camera.near = Math.max(0.002, radius * 0.01);
    camera.far = radius * 40;
    camera.updateProjectionMatrix();
    controls.update();
  }
}

function update3DAttributes(data) {
  if (!geomNonIndexed) return;
  const { F, U, triEnergy, numFaces: M } = data;
  const uvAttr = geomNonIndexed.getAttribute('uv');
  const colAttr = geomNonIndexed.getAttribute('color');
  const uvArr = uvAttr.array;
  const colArr = colAttr.array;
  const scale = state.uvScale;

  for (let t = 0; t < M; t++) {
    const i0 = F[3 * t], i1 = F[3 * t + 1], i2 = F[3 * t + 2];
    const u0x = U[2 * i0], u0y = U[2 * i0 + 1];
    const u1x = U[2 * i1], u1y = U[2 * i1 + 1];
    const u2x = U[2 * i2], u2y = U[2 * i2 + 1];

    const uBase = 6 * t;
    uvArr[uBase] = u0x * scale; uvArr[uBase + 1] = u0y * scale;
    uvArr[uBase + 2] = u1x * scale; uvArr[uBase + 3] = u1y * scale;
    uvArr[uBase + 4] = u2x * scale; uvArr[uBase + 5] = u2y * scale;

    const area2 = (u1x - u0x) * (u2y - u0y) - (u1y - u0y) * (u2x - u0x);
    const [r, g, b] = sampleDistortionRGB(triEnergy[t], state.energyType, area2 <= 0);
    const rf = r / 255, gf = g / 255, bf = b / 255;
    const cBase = 9 * t;
    colArr[cBase] = rf; colArr[cBase + 1] = gf; colArr[cBase + 2] = bf;
    colArr[cBase + 3] = rf; colArr[cBase + 4] = gf; colArr[cBase + 5] = bf;
    colArr[cBase + 6] = rf; colArr[cBase + 7] = gf; colArr[cBase + 8] = bf;
  }
  uvAttr.needsUpdate = true;
  colAttr.needsUpdate = true;
}

// ============================================================================
// 2D UV Canvas Viewport (Interactive Pan / Zoom + Distortion & Boundary View)
// ============================================================================

const uvCanvas = document.getElementById('uvCanvas');
const uvCtx = uvCanvas.getContext('2d');

function fitUVCamera(U, force = false) {
  if (!force && state.uvCam.userMoved) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < U.length; i += 2) {
    const x = U[i], y = U[i + 1];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-4);
  state.uvCam.cx = 0.5 * (minX + maxX);
  state.uvCam.cy = 0.5 * (minY + maxY);
  state.uvCam.scale = 0.78 / span; // fraction of min(w, h)
}

function drawUVCanvas() {
  const rect = uvCanvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(1, Math.round(rect.width * dpr));
  const H = Math.max(1, Math.round(rect.height * dpr));
  if (uvCanvas.width !== W || uvCanvas.height !== H) {
    uvCanvas.width = W;
    uvCanvas.height = H;
  }

  const dark = state.theme === 'dark';
  uvCtx.fillStyle = dark ? '#1a1c20' : '#f8fafc';
  uvCtx.fillRect(0, 0, W, H);

  // Subtle background UV grid
  const minDim = Math.min(W, H);
  const pxScale = state.uvCam.scale * minDim;
  const toSX = (u) => W * 0.5 + (u - state.uvCam.cx) * pxScale;
  const toSY = (v) => H * 0.5 - (v - state.uvCam.cy) * pxScale;

  uvCtx.save();
  uvCtx.strokeStyle = dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.05)';
  uvCtx.lineWidth = dpr;
  const worldStep = Math.pow(2, Math.round(Math.log2(80 / Math.max(pxScale, 1e-6))));
  const leftW = state.uvCam.cx - (W * 0.5) / pxScale;
  const rightW = state.uvCam.cx + (W * 0.5) / pxScale;
  const botW = state.uvCam.cy - (H * 0.5) / pxScale;
  const topW = state.uvCam.cy + (H * 0.5) / pxScale;
  uvCtx.beginPath();
  for (let gx = Math.floor(leftW / worldStep) * worldStep; gx <= rightW; gx += worldStep) {
    const sx = toSX(gx);
    uvCtx.moveTo(sx, 0); uvCtx.lineTo(sx, H);
  }
  for (let gy = Math.floor(botW / worldStep) * worldStep; gy <= topW; gy += worldStep) {
    const sy = toSY(gy);
    uvCtx.moveTo(0, sy); uvCtx.lineTo(W, sy);
  }
  uvCtx.stroke();
  uvCtx.restore();

  const data = state.meshData;
  if (!data) return;

  const { F, U, triEnergy, boundaryLoop, numFaces: M } = data;
  const drawEdges = state.showWireframe || M <= 6500;
  const edgeAlpha = state.showWireframe ? (M > 10000 ? 0.25 : 0.42) : (M > 3500 ? 0.14 : 0.24);
  uvCtx.lineWidth = Math.max(0.55, 0.75 * dpr * (M > 8000 ? 0.65 : 1.0));
  const strokeCol = dark ? `rgba(15,23,42,${edgeAlpha + 0.12})` : `rgba(15,23,42,${edgeAlpha})`;

  for (let t = 0; t < M; t++) {
    const i0 = F[3 * t], i1 = F[3 * t + 1], i2 = F[3 * t + 2];
    const u0x = U[2 * i0], u0y = U[2 * i0 + 1];
    const u1x = U[2 * i1], u1y = U[2 * i1 + 1];
    const u2x = U[2 * i2], u2y = U[2 * i2 + 1];
    const x0 = toSX(u0x), y0 = toSY(u0y);
    const x1 = toSX(u1x), y1 = toSY(u1y);
    const x2 = toSX(u2x), y2 = toSY(u2y);

    const area2 = (u1x - u0x) * (u2y - u0y) - (u1y - u0y) * (u2x - u0x);
    const [r, g, b] = sampleDistortionRGB(triEnergy[t], state.energyType, area2 <= 0);
    uvCtx.fillStyle = `rgb(${r},${g},${b})`;
    uvCtx.beginPath();
    uvCtx.moveTo(x0, y0);
    uvCtx.lineTo(x1, y1);
    uvCtx.lineTo(x2, y2);
    uvCtx.closePath();
    uvCtx.fill();
    if (drawEdges) {
      uvCtx.strokeStyle = strokeCol;
      uvCtx.stroke();
    }
  }

  // Highlight boundary loop
  if (state.showSeam && boundaryLoop.length > 0) {
    uvCtx.save();
    uvCtx.strokeStyle = '#ea4335';
    uvCtx.lineWidth = 2.0 * dpr;
    uvCtx.lineJoin = 'round';
    uvCtx.beginPath();
    for (let i = 0; i <= boundaryLoop.length; i++) {
      const v = boundaryLoop[i % boundaryLoop.length];
      const sx = toSX(U[2 * v]), sy = toSY(U[2 * v + 1]);
      if (i === 0) uvCtx.moveTo(sx, sy);
      else uvCtx.lineTo(sx, sy);
    }
    uvCtx.stroke();
    uvCtx.restore();
  }
}

// 2D UV pan & zoom interactions
let uvDragging = false, uvLastX = 0, uvLastY = 0;
uvCanvas.addEventListener('pointerdown', (e) => {
  uvDragging = true;
  uvLastX = e.clientX;
  uvLastY = e.clientY;
  uvCanvas.setPointerCapture(e.pointerId);
});
uvCanvas.addEventListener('pointermove', (e) => {
  if (!uvDragging) return;
  const dx = e.clientX - uvLastX;
  const dy = e.clientY - uvLastY;
  uvLastX = e.clientX;
  uvLastY = e.clientY;
  const rect = uvCanvas.getBoundingClientRect();
  const minDim = Math.min(rect.width, rect.height);
  const pxScale = state.uvCam.scale * minDim;
  state.uvCam.cx -= dx / pxScale;
  state.uvCam.cy += dy / pxScale;
  state.uvCam.userMoved = true;
  drawUVCanvas();
});
uvCanvas.addEventListener('pointerup', () => { uvDragging = false; });
uvCanvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = Math.exp(-e.deltaY * 0.0014);
  state.uvCam.scale = Math.max(0.05, Math.min(40, state.uvCam.scale * factor));
  state.uvCam.userMoved = true;
  drawUVCanvas();
}, { passive: false });
uvCanvas.addEventListener('dblclick', () => {
  if (state.meshData) {
    state.uvCam.userMoved = false;
    fitUVCamera(state.meshData.U, true);
    drawUVCanvas();
  }
});

// ============================================================================
// Live Energy Convergence Sparkline (SVG)
// ============================================================================

function drawSparkline() {
  const svg = document.getElementById('sparkSvg');
  if (!svg) return;
  const pts = state.history;
  const prev = state.prevHistory;
  if (pts.length < 1) { svg.innerHTML = ''; return; }

  const W = 230, H = 64, padL = 6, padR = 6, padT = 8, padB = 8;
  const allPts = prev ? [...pts, ...prev.points] : pts;
  const maxIter = Math.max(10, ...allPts.map((p) => p.iter));
  const floorE = state.energyType === 'sd' ? 1.99 : 0.0;
  const ys = allPts.map((p) => Math.log10(Math.max(p.energy - floorE, 1e-4)));
  const minY = Math.min(...ys, state.energyType === 'sd' ? -2.0 : -3.0);
  const maxY = Math.max(...ys, minY + 0.5);

  const mapX = (it) => padL + (it / maxIter) * (W - padL - padR);
  const mapY = (e) => {
    const ly = Math.log10(Math.max(e - floorE, 1e-4));
    const norm = (ly - minY) / Math.max(maxY - minY, 1e-6);
    return H - padB - norm * (H - padT - padB);
  };

  let html = '';
  // Reference floor line
  const yFloor = H - padB;
  html += `<line x1="${padL}" y1="${yFloor}" x2="${W - padR}" y2="${yFloor}" stroke="currentColor" stroke-opacity="0.15" stroke-dasharray="3,3" />`;

  if (prev && prev.points.length > 1) {
    const dPrev = prev.points.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(p.iter).toFixed(1)},${mapY(p.energy).toFixed(1)}`).join(' ');
    html += `<path d="${dPrev}" fill="none" stroke="var(--text-tertiary)" stroke-width="1.6" stroke-dasharray="4,3" opacity="0.75" />`;
  }

  if (pts.length > 1) {
    const dCur = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(p.iter).toFixed(1)},${mapY(p.energy).toFixed(1)}`).join(' ');
    html += `<path d="${dCur}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />`;
  }
  const last = pts[pts.length - 1];
  html += `<circle cx="${mapX(last.iter).toFixed(1)}" cy="${mapY(last.energy).toFixed(1)}" r="3.2" fill="var(--accent)" />`;
  svg.innerHTML = html;

  const legend = document.getElementById('sparkLegend');
  if (legend) {
    const curName = state.method === 'neural' ? (state.lang === 'zh' ? '神经网络' : 'Neural') : 'DiagNewton';
    legend.innerHTML = prev
      ? `<span class="leg-cur">● ${curName}</span> <span class="leg-prev">╌ ${prev.label}</span>`
      : `<span class="leg-cur">● ${curName}</span>`;
  }
}

// ============================================================================
// Worker Wiring & UI Controls
// ============================================================================

const worker = new Worker('./solver-worker.js', { type: 'module' });

function formatEnergy(e) {
  if (!Number.isFinite(e)) return '—';
  if (e >= 10000) return e.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (e >= 100) return e.toFixed(1);
  if (e >= 10) return e.toFixed(2);
  return e.toFixed(4);
}

function updateStatsUI(stats) {
  document.getElementById('statIter').textContent = `${stats.iter}`;
  document.getElementById('statEnergy').textContent = `${formatEnergy(stats.eInit)} → ${formatEnergy(stats.pureEnergy)}`;

  const flipsEl = document.getElementById('statFlips');
  flipsEl.textContent = `${stats.numFlipped}`;
  flipsEl.className = 'pill-val ' + (stats.numFlipped === 0 ? 'ok' : 'warn');

  const crossEl = document.getElementById('statCross');
  crossEl.textContent = `${stats.numCrossings}`;
  crossEl.className = 'pill-val ' + (stats.numCrossings === 0 ? 'ok' : 'warn');

  document.getElementById('statSpeed').textContent = stats.dtMs > 0 ? `${stats.dtMs.toFixed(0)} ms/it` : '—';
}

function setStatus(msg, isError = false) {
  const el = document.getElementById('statusToast');
  if (!msg) {
    el.classList.remove('show', 'error');
    return;
  }
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(setStatus._t);
  if (!isError) {
    setStatus._t = setTimeout(() => el.classList.remove('show'), 4200);
  }
}

function syncPlayButton() {
  const btn = document.getElementById('btnPlay');
  const icon = state.running
    ? `<svg viewBox="0 0 24 24" fill="currentColor" width="15" height="15"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="currentColor" width="15" height="15"><path d="M8 5.14v14l11-7-11-7z"/></svg>`;
  const label = state.running
    ? (state.lang === 'zh' ? '暂停' : 'Pause')
    : (state.lang === 'zh' ? '开始优化' : 'Optimize');
  btn.innerHTML = `${icon}<span>${label}</span>`;
  btn.classList.toggle('running', state.running);
}

function currentSolverOptions() {
  return {
    method: state.method,
    energyType: state.energyType,
    useBoundaryRepulsion: state.useBoundaryRepulsion,
    maxIters: state.energyType === 'untangle' ? 100 : 120,
  };
}

function maybeSavePrevCurve(meshKey) {
  if (state.prevMeshKey === meshKey && state.history.length > 3) {
    const lbl = state.method === 'neural' ? 'Neural' : 'DiagNewton';
    state.prevHistory = { label: lbl, points: state.history.slice() };
  } else if (state.prevMeshKey !== meshKey) {
    state.prevHistory = null;
  }
  state.prevMeshKey = meshKey;
}

worker.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'ready') {
    loadPreset(state.preset, true);
    return;
  }
  if (msg.type === 'mesh_ready') {
    state.meshData = {
      name: msg.name,
      V: msg.V,
      F: msg.F,
      U: msg.U,
      boundaryLoop: msg.boundaryLoop,
      triEnergy: msg.triEnergy,
      numVertices: msg.numVertices,
      numFaces: msg.numFaces,
      wasCut: msg.wasCut,
    };
    state.history = [{ iter: 0, energy: msg.stats.pureEnergy }];
    state.uvCam.userMoved = false;
    fitUVCamera(msg.U, true);
    rebuild3DMesh(state.meshData, true);
    drawUVCanvas();
    updateStatsUI(msg.stats);
    drawSparkline();

    const meshBadge = document.getElementById('meshInfoBadge');
    const cutTag = msg.wasCut
      ? (state.lang === 'zh' ? ' · 已自动沿缝切开' : ' · Auto-cut seam')
      : '';
    meshBadge.textContent = `${msg.numVertices.toLocaleString()} V · ${msg.numFaces.toLocaleString()} F${cutTag}`;

    if (msg.numFaces > 22000) {
      setStatus(
        state.lang === 'zh'
          ? `已加载较大网格 (${msg.numFaces.toLocaleString()} 面)：浏览器端纯前端逐代求解中，可随时暂停。`
          : `Large mesh loaded (${msg.numFaces.toLocaleString()} faces): solving steadily step-by-step in browser.`
      );
    } else if (msg.wasCut) {
      setStatus(
        state.lang === 'zh'
          ? `检测到封闭亏格 0 网格，已自动沿直径路径切开为圆盘拓扑 (${msg.initMs.toFixed(0)} ms)。`
          : `Closed genus-0 mesh detected — automatically cut along a diameter seam into a disk (${msg.initMs.toFixed(0)} ms).`
      );
    } else {
      setStatus('');
    }
    return;
  }
  if (msg.type === 'step') {
    if (!state.meshData) return;
    state.meshData.U = msg.U;
    state.meshData.triEnergy = msg.triEnergy;
    state.history.push({ iter: msg.stats.iter, energy: msg.stats.pureEnergy });
    fitUVCamera(msg.U, false);
    update3DAttributes(state.meshData);
    drawUVCanvas();
    updateStatsUI(msg.stats);
    drawSparkline();
    return;
  }
  if (msg.type === 'done' || msg.type === 'paused') {
    state.running = false;
    syncPlayButton();
    return;
  }
  if (msg.type === 'export_ready') {
    const blob = new Blob([msg.text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = msg.filename;
    a.click();
    URL.revokeObjectURL(url);
    setStatus(state.lang === 'zh' ? `已导出带 UV 坐标的 ${msg.filename}` : `Exported parameterized mesh ${msg.filename}`);
    return;
  }
  if (msg.type === 'error') {
    state.running = false;
    syncPlayButton();
    setStatus(msg.message, true);
  }
};

function loadPreset(preset, autoStart = true) {
  state.preset = preset;
  state.customObj = null;
  // Auto-select appropriate energy & bijectivity defaults for signature presets
  if (preset === 'flip_patch') {
    state.energyType = 'untangle';
    state.useBoundaryRepulsion = false;
    state.shadeMode = 'distortion';
  } else if (preset === 'slit_saddle') {
    state.energyType = 'sd';
    state.useBoundaryRepulsion = true;
    state.shadeMode = 'distortion';
  } else {
    if (state.energyType === 'untangle') state.energyType = 'sd';
    if (preset === 'spot' || preset === 'ogre' || preset === 'bunny') {
      state.useBoundaryRepulsion = false;
      state.shadeMode = 'checker';
    }
  }
  syncControlInputs();
  maybeSavePrevCurve(`preset:${preset}:${state.energyType}`);
  state.running = autoStart;
  syncPlayButton();
  setStatus(state.lang === 'zh' ? '正在初始化网格与 Tutte 嵌入...' : 'Preparing mesh & flip-free Tutte initialization...');
  worker.postMessage({ type: 'load_preset', preset, options: currentSolverOptions(), autoStart });
}

function loadUploadedOBJ(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const text = String(reader.result || '');
    const name = file.name.replace(/\.obj$/i, '');
    state.customObj = { name, text };
    state.preset = '__custom__';
    if (state.energyType === 'untangle') state.energyType = 'sd';
    state.shadeMode = 'checker';
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    syncControlInputs();
    maybeSavePrevCurve(`custom:${name}`);
    state.running = true;
    syncPlayButton();
    setStatus(state.lang === 'zh' ? `正在解析 ${file.name}...` : `Parsing ${file.name} & computing Tutte initialization...`);
    worker.postMessage({ type: 'load_obj', name, text, options: currentSolverOptions(), autoStart: true });
  };
  reader.readAsText(file);
}

function resetAndRun(autoStart = false) {
  const key = state.customObj ? `custom:${state.customObj.name}` : `preset:${state.preset}:${state.energyType}`;
  maybeSavePrevCurve(key);
  state.running = autoStart;
  syncPlayButton();
  worker.postMessage({ type: 'reset', options: currentSolverOptions(), autoStart });
}

function syncControlInputs() {
  document.querySelectorAll('.preset-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === state.preset);
  });
  document.getElementById('selMethod').value = state.method;
  document.getElementById('selEnergy').value = state.energyType;
  document.getElementById('chkBijective').checked = state.useBoundaryRepulsion;
  document.getElementById('chkWire').checked = state.showWireframe;
  document.getElementById('chkSeam').checked = state.showSeam;
  document.querySelectorAll('.shade-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.shade === state.shadeMode);
  });
  if (threeMesh) threeMesh.material = state.shadeMode === 'checker' ? matChecker : matDistortion;
  if (threeWire) threeWire.visible = state.showWireframe;
  if (threeSeam) threeSeam.visible = state.showSeam;
}

// ============================================================================
// Event Listeners
// ============================================================================

document.querySelectorAll('.preset-chip').forEach((btn) => {
  btn.addEventListener('click', () => loadPreset(btn.dataset.preset, true));
});

document.getElementById('btnPlay').addEventListener('click', () => {
  if (state.running) {
    state.running = false;
    worker.postMessage({ type: 'pause' });
  } else {
    state.running = true;
    worker.postMessage({ type: 'start' });
  }
  syncPlayButton();
});

document.getElementById('btnStep').addEventListener('click', () => {
  state.running = false;
  syncPlayButton();
  worker.postMessage({ type: 'step_once' });
});

document.getElementById('btnReset').addEventListener('click', () => resetAndRun(false));

document.getElementById('btnExport').addEventListener('click', () => {
  worker.postMessage({ type: 'export_obj' });
});

document.getElementById('selMethod').addEventListener('change', (e) => {
  const prevMethod = state.method;
  const key = state.customObj ? `custom:${state.customObj.name}` : `preset:${state.preset}:${state.energyType}`;
  if (state.history.length > 3) {
    state.prevHistory = {
      label: prevMethod === 'neural' ? 'Neural' : 'DiagNewton',
      points: state.history.slice(),
    };
    state.prevMeshKey = key;
  }
  state.method = e.target.value;
  state.running = true;
  syncPlayButton();
  worker.postMessage({ type: 'reset', options: currentSolverOptions(), autoStart: true });
});

document.getElementById('selEnergy').addEventListener('change', (e) => {
  state.energyType = e.target.value;
  resetAndRun(true);
});

document.getElementById('chkBijective').addEventListener('change', (e) => {
  state.useBoundaryRepulsion = e.target.checked;
  resetAndRun(true);
});

document.querySelectorAll('.shade-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.shadeMode = btn.dataset.shade;
    syncControlInputs();
    drawUVCanvas();
  });
});

document.getElementById('chkWire').addEventListener('change', (e) => {
  state.showWireframe = e.target.checked;
  if (threeWire) threeWire.visible = state.showWireframe;
  drawUVCanvas();
});

document.getElementById('chkSeam').addEventListener('change', (e) => {
  state.showSeam = e.target.checked;
  if (threeSeam) threeSeam.visible = state.showSeam;
  drawUVCanvas();
});

document.getElementById('rngUvScale').addEventListener('input', (e) => {
  state.uvScale = parseFloat(e.target.value);
  if (state.meshData) update3DAttributes(state.meshData);
});

// File upload & Drag-and-Drop anywhere
const fileInput = document.getElementById('objFileInput');
document.getElementById('btnUpload').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (e) => {
  if (e.target.files && e.target.files[0]) {
    loadUploadedOBJ(e.target.files[0]);
    e.target.value = '';
  }
});

const dropOverlay = document.getElementById('dropOverlay');
let dragCounter = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragCounter++;
  dropOverlay.classList.add('active');
});
window.addEventListener('dragover', (e) => { e.preventDefault(); });
window.addEventListener('dragleave', () => {
  dragCounter = Math.max(0, dragCounter - 1);
  if (dragCounter === 0) dropOverlay.classList.remove('active');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragCounter = 0;
  dropOverlay.classList.remove('active');
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    if (!file.name.toLowerCase().endsWith('.obj')) {
      setStatus(state.lang === 'zh' ? '请上传 .obj 格式的三角网格文件。' : 'Please drop an .obj triangle mesh file.', true);
      return;
    }
    loadUploadedOBJ(file);
  }
});

// Theme & Language toggles (synced with homepage localStorage)
function applyTheme(t) {
  state.theme = t;
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('theme', t); } catch {}
  sync3DTheme();
  drawUVCanvas();
}

document.getElementById('btnTheme').addEventListener('click', () => {
  applyTheme(state.theme === 'dark' ? 'light' : 'dark');
});

function applyLang(lang) {
  state.lang = lang;
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-en]').forEach((el) => {
    el.textContent = lang === 'zh' ? (el.dataset.zh || el.dataset.en) : el.dataset.en;
  });
  document.getElementById('btnLang').textContent = lang === 'zh' ? 'EN' : '中文';
  syncPlayButton();
  drawSparkline();
}

document.getElementById('btnLang').addEventListener('click', () => {
  applyLang(state.lang === 'en' ? 'zh' : 'en');
});

// Resize & Render Loop
function handleResize() {
  const w = Math.max(1, el3d.clientWidth);
  const h = Math.max(1, el3d.clientHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, true);
  drawUVCanvas();
}
window.addEventListener('resize', handleResize);
new ResizeObserver(handleResize).observe(el3d);

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}

// Boot
sync3DTheme();
handleResize();
syncPlayButton();
animate();
worker.postMessage({ type: 'init' });
