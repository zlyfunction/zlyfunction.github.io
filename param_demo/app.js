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
  if (isFlipped) return [233, 30, 99];
  let t;
  if (energyType === 'arap') {
    t = Math.log1p(Math.max(0, psi) * 18.0) / Math.log1p(18.0 * 1.2);
  } else if (energyType === 'untangle') {
    t = Math.log1p(Math.max(0, psi - 1.0) * 1.2) / Math.log1p(1.2 * 10.0);
  } else {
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
      if (even) {
        ctx.fillStyle = '#f8fafc';
      } else {
        const major = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0;
        ctx.fillStyle = major ? '#3b82f6' : '#60a5fa';
      }
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= cells; i++) {
    const p = i * cell;
    ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, size); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(size, p); ctx.stroke();
  }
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
// Reusable 3D WebGL Viewport Class (supports synchronized Split Race cameras)
// ============================================================================

const sharedCheckerTex = makeCheckerTexture();

class Surface3DView {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 100);
    this.camera.position.set(0, 0.45, 2.3);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 0.2;
    this.controls.maxDistance = 12.0;

    this.hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.05);
    this.scene.add(this.hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(2.5, 4.0, 3.0);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xdbeafe, 0.55);
    fill.position.set(-3.0, 1.5, -2.0);
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight(0xfef3c7, 0.35);
    rim.position.set(0.0, -2.5, -3.0);
    this.scene.add(rim);

    this.matChecker = new THREE.MeshStandardMaterial({
      map: sharedCheckerTex,
      roughness: 0.46,
      metalness: 0.04,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.matDistortion = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.52,
      metalness: 0.03,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.matWire = new THREE.MeshBasicMaterial({
      color: 0x0f172a,
      wireframe: true,
      transparent: true,
      opacity: 0.14,
    });
    this.matSeam = new THREE.LineBasicMaterial({ color: 0xea4335 });

    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.mesh = null;
    this.wire = null;
    this.seam = null;
    this.geom = null;
  }

  setTheme(dark) {
    this.scene.background = new THREE.Color(dark ? 0x1a1c20 : 0xf4f6f9);
    this.matWire.color.setHex(dark ? 0xe2e8f0 : 0x0f172a);
    this.matWire.opacity = dark ? 0.16 : 0.13;
    this.hemi.intensity = dark ? 0.92 : 1.05;
  }

  rebuild(V, F, boundaryLoop, numVertices, numFaces, U, triEnergy, opts, refit = true) {
    this.group.clear();
    if (this.geom) this.geom.dispose();

    const pos = new Float32Array(numFaces * 9);
    const uv = new Float32Array(numFaces * 6);
    const col = new Float32Array(numFaces * 9);

    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let minZ = Infinity, maxZ = -Infinity;

    for (let t = 0; t < numFaces; t++) {
      const verts = [F[3 * t], F[3 * t + 1], F[3 * t + 2]];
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

    this.geom = new THREE.BufferGeometry();
    this.geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geom.setAttribute('color', new THREE.BufferAttribute(col, 3));

    // Smooth vertex normals averaged per original vertex
    const vNorm = new Float32Array(numVertices * 3);
    for (let t = 0; t < numFaces; t++) {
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
    for (let i = 0; i < numVertices; i++) {
      const nx = vNorm[3 * i], ny = vNorm[3 * i + 1], nz = vNorm[3 * i + 2];
      const len = Math.hypot(nx, ny, nz) || 1;
      vNorm[3 * i] = nx / len; vNorm[3 * i + 1] = ny / len; vNorm[3 * i + 2] = nz / len;
    }
    const nArr = new Float32Array(numFaces * 9);
    for (let t = 0; t < numFaces; t++) {
      const verts = [F[3 * t], F[3 * t + 1], F[3 * t + 2]];
      for (let k = 0; k < 3; k++) {
        const v = verts[k];
        nArr[9 * t + 3 * k] = vNorm[3 * v];
        nArr[9 * t + 3 * k + 1] = vNorm[3 * v + 1];
        nArr[9 * t + 3 * k + 2] = vNorm[3 * v + 2];
      }
    }
    this.geom.setAttribute('normal', new THREE.BufferAttribute(nArr, 3));

    this.mesh = new THREE.Mesh(this.geom, opts.shadeMode === 'checker' ? this.matChecker : this.matDistortion);
    this.group.add(this.mesh);

    this.wire = new THREE.Mesh(this.geom, this.matWire);
    this.wire.visible = opts.showWireframe;
    this.group.add(this.wire);

    const B = boundaryLoop.length;
    const seamPos = new Float32Array((B + 1) * 3);
    for (let i = 0; i <= B; i++) {
      const v = boundaryLoop[i % B];
      seamPos[3 * i] = V[3 * v] + vNorm[3 * v] * 0.0012;
      seamPos[3 * i + 1] = V[3 * v + 1] + vNorm[3 * v + 1] * 0.0012;
      seamPos[3 * i + 2] = V[3 * v + 2] + vNorm[3 * v + 2] * 0.0012;
    }
    const seamGeom = new THREE.BufferGeometry();
    seamGeom.setAttribute('position', new THREE.BufferAttribute(seamPos, 3));
    this.seam = new THREE.Line(seamGeom, this.matSeam);
    this.seam.visible = opts.showSeam;
    this.group.add(this.seam);

    this.updateAttributes(F, numFaces, U, triEnergy, opts);

    if (refit) {
      const cx = 0.5 * (minX + maxX);
      const cy = 0.5 * (minY + maxY);
      const cz = 0.5 * (minZ + maxZ);
      const radius = 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 0.5;
      this.controls.target.set(cx, cy, cz);
      const dist = radius * 2.45;
      this.camera.position.set(cx + dist * 0.35, cy + dist * 0.28, cz + dist * 0.92);
      this.camera.near = Math.max(0.002, radius * 0.01);
      this.camera.far = radius * 40;
      this.camera.updateProjectionMatrix();
      this.controls.update();
    }
  }

  updateAttributes(F, numFaces, U, triEnergy, opts) {
    if (!this.geom || !U || !triEnergy) return;
    const uvAttr = this.geom.getAttribute('uv');
    const colAttr = this.geom.getAttribute('color');
    const uvArr = uvAttr.array;
    const colArr = colAttr.array;
    const scale = opts.uvScale;

    for (let t = 0; t < numFaces; t++) {
      const i0 = F[3 * t], i1 = F[3 * t + 1], i2 = F[3 * t + 2];
      const u0x = U[2 * i0], u0y = U[2 * i0 + 1];
      const u1x = U[2 * i1], u1y = U[2 * i1 + 1];
      const u2x = U[2 * i2], u2y = U[2 * i2 + 1];

      const uBase = 6 * t;
      uvArr[uBase] = u0x * scale; uvArr[uBase + 1] = u0y * scale;
      uvArr[uBase + 2] = u1x * scale; uvArr[uBase + 3] = u1y * scale;
      uvArr[uBase + 4] = u2x * scale; uvArr[uBase + 5] = u2y * scale;

      const area2 = (u1x - u0x) * (u2y - u0y) - (u1y - u0y) * (u2x - u0x);
      const [r, g, b] = sampleDistortionRGB(triEnergy[t], opts.energyType, area2 <= 0);
      const rf = r / 255, gf = g / 255, bf = b / 255;
      const cBase = 9 * t;
      colArr[cBase] = rf; colArr[cBase + 1] = gf; colArr[cBase + 2] = bf;
      colArr[cBase + 3] = rf; colArr[cBase + 4] = gf; colArr[cBase + 5] = bf;
      colArr[cBase + 6] = rf; colArr[cBase + 7] = gf; colArr[cBase + 8] = bf;
    }
    uvAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }

  syncOptions(opts) {
    if (this.mesh) this.mesh.material = opts.shadeMode === 'checker' ? this.matChecker : this.matDistortion;
    if (this.wire) this.wire.visible = opts.showWireframe;
    if (this.seam) this.seam.visible = opts.showSeam;
  }

  resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    if (w <= 1 || h <= 1) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, true);
  }

  render() {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

// ============================================================================
// Application State
// ============================================================================

const urlParams = new URLSearchParams(window.location.search);
const initialPreset = urlParams.get('preset') || 'spot';
const initialCompare = urlParams.get('compare') === '1' || urlParams.get('compare') === 'true';
const initialOpponent = ['lbfgs', 'slim', 'diag_newton'].includes(urlParams.get('vs'))
  ? urlParams.get('vs')
  : 'lbfgs';

const SOLVER_LABELS = {
  neural: { en: 'Neural Multigrid', zh: '神经多重网格', shortEn: 'Neural', shortZh: '神经' },
  lbfgs: { en: 'L-BFGS (m=10)', zh: 'L-BFGS (m=10)', shortEn: 'L-BFGS', shortZh: 'L-BFGS' },
  slim: { en: 'SLIM (Global)', zh: 'SLIM (全局求解)', shortEn: 'SLIM', shortZh: 'SLIM' },
  diag_newton: { en: 'Diagonal Newton', zh: '对角牛顿法', shortEn: 'DiagNewton', shortZh: '对角牛顿' },
};

const state = {
  lang: 'en',
  theme: document.documentElement.getAttribute('data-theme') || 'light',
  preset: initialPreset,
  customObj: null,
  compareMode: initialCompare,
  compareView: 'uv', // 'uv' | '3d'
  opponentMethod: initialOpponent, // 'lbfgs' | 'slim' | 'diag_newton'
  method: 'neural',
  energyType: 'sd',
  useBoundaryRepulsion: false,
  shadeMode: 'checker',
  showWireframe: false,
  showSeam: true,
  uvScale: 1.5,
  running: false,
  meshData: null,
  history: [],
  baseHistory: [],
  lastStats: null,
  lastBaseStats: null,
  uvCam: { cx: 0, cy: 0, scale: 1.0, userMoved: false },
};

// ============================================================================
// Viewports Initialization & Camera Synchronization
// ============================================================================

const left3D = new Surface3DView(document.getElementById('view3dLeft'));
const right3D = new Surface3DView(document.getElementById('view3dRight'));
const leftUV = document.getElementById('uvCanvasLeft');
const rightUV = document.getElementById('uvCanvasRight');

let syncing3D = false;
function syncCameras(src, dst) {
  if (syncing3D) return;
  syncing3D = true;
  dst.camera.position.copy(src.camera.position);
  dst.camera.quaternion.copy(src.camera.quaternion);
  dst.controls.target.copy(src.controls.target);
  dst.controls.update();
  syncing3D = false;
}
left3D.controls.addEventListener('change', () => {
  if (state.compareMode && state.compareView === '3d') syncCameras(left3D, right3D);
});
right3D.controls.addEventListener('change', () => {
  if (state.compareMode && state.compareView === '3d') syncCameras(right3D, left3D);
});

// ============================================================================
// 2D UV Canvas Renderer (Shared camera for synced Split Compare pan/zoom)
// ============================================================================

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
  state.uvCam.scale = 0.76 / span;
}

function drawSingleUVCanvas(canvas, U, triEnergy) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 1 || rect.height <= 1) return;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(1, Math.round(rect.width * dpr));
  const H = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }

  const dark = state.theme === 'dark';
  ctx.fillStyle = dark ? '#1a1c20' : '#f8fafc';
  ctx.fillRect(0, 0, W, H);

  const minDim = Math.min(W, H);
  const pxScale = state.uvCam.scale * minDim;
  const toSX = (u) => W * 0.5 + (u - state.uvCam.cx) * pxScale;
  const toSY = (v) => H * 0.5 - (v - state.uvCam.cy) * pxScale;

  // Subtle background grid
  ctx.save();
  ctx.strokeStyle = dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.05)';
  ctx.lineWidth = dpr;
  const worldStep = Math.pow(2, Math.round(Math.log2(80 / Math.max(pxScale, 1e-6))));
  const leftW = state.uvCam.cx - (W * 0.5) / pxScale;
  const rightW = state.uvCam.cx + (W * 0.5) / pxScale;
  const botW = state.uvCam.cy - (H * 0.5) / pxScale;
  const topW = state.uvCam.cy + (H * 0.5) / pxScale;
  ctx.beginPath();
  for (let gx = Math.floor(leftW / worldStep) * worldStep; gx <= rightW; gx += worldStep) {
    const sx = toSX(gx); ctx.moveTo(sx, 0); ctx.lineTo(sx, H);
  }
  for (let gy = Math.floor(botW / worldStep) * worldStep; gy <= topW; gy += worldStep) {
    const sy = toSY(gy); ctx.moveTo(0, sy); ctx.lineTo(W, sy);
  }
  ctx.stroke();
  ctx.restore();

  const data = state.meshData;
  if (!data || !U || !triEnergy) return;

  const { F, boundaryLoop, numFaces: M } = data;
  const drawEdges = state.showWireframe || M <= 6500;
  const edgeAlpha = state.showWireframe ? (M > 10000 ? 0.25 : 0.42) : (M > 3500 ? 0.14 : 0.24);
  ctx.lineWidth = Math.max(0.55, 0.75 * dpr * (M > 8000 ? 0.65 : 1.0));
  const strokeCol = dark ? `rgba(15,23,42,${edgeAlpha + 0.12})` : `rgba(15,23,42,${edgeAlpha})`;

  const flippedTris = [];
  for (let t = 0; t < M; t++) {
    const i0 = F[3 * t], i1 = F[3 * t + 1], i2 = F[3 * t + 2];
    const u0x = U[2 * i0], u0y = U[2 * i0 + 1];
    const u1x = U[2 * i1], u1y = U[2 * i1 + 1];
    const u2x = U[2 * i2], u2y = U[2 * i2 + 1];
    const x0 = toSX(u0x), y0 = toSY(u0y);
    const x1 = toSX(u1x), y1 = toSY(u1y);
    const x2 = toSX(u2x), y2 = toSY(u2y);

    const area2 = (u1x - u0x) * (u2y - u0y) - (u1y - u0y) * (u2x - u0x);
    if (area2 <= 0) {
      flippedTris.push(x0, y0, x1, y1, x2, y2);
      continue;
    }
    const [r, g, b] = sampleDistortionRGB(triEnergy[t], state.energyType, false);
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.fill();
    if (drawEdges) {
      ctx.strokeStyle = strokeCol;
      ctx.stroke();
    }
  }

  // Second pass: render flipped triangles ON TOP in vivid translucent magenta so foldovers never hide beneath valid faces
  if (flippedTris.length > 0) {
    ctx.fillStyle = 'rgba(233, 30, 99, 0.72)';
    ctx.strokeStyle = 'rgba(136, 14, 79, 0.55)';
    for (let i = 0; i < flippedTris.length; i += 6) {
      ctx.beginPath();
      ctx.moveTo(flippedTris[i], flippedTris[i + 1]);
      ctx.lineTo(flippedTris[i + 2], flippedTris[i + 3]);
      ctx.lineTo(flippedTris[i + 4], flippedTris[i + 5]);
      ctx.closePath();
      ctx.fill();
      if (drawEdges) ctx.stroke();
    }
  }

  if (state.showSeam && boundaryLoop.length > 0) {
    ctx.save();
    ctx.strokeStyle = '#ea4335';
    ctx.lineWidth = 2.0 * dpr;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i <= boundaryLoop.length; i++) {
      const v = boundaryLoop[i % boundaryLoop.length];
      const sx = toSX(U[2 * v]), sy = toSY(U[2 * v + 1]);
      if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
    }
    ctx.stroke();
    ctx.restore();
  }
}

function drawActiveUVCanvases() {
  if (!state.meshData) return;
  if (state.compareMode) {
    if (state.compareView === 'uv') {
      drawSingleUVCanvas(leftUV, state.meshData.U, state.meshData.triEnergy);
      drawSingleUVCanvas(rightUV, state.meshData.baseU, state.meshData.baseTriEnergy);
    }
  } else {
    drawSingleUVCanvas(rightUV, state.meshData.U, state.meshData.triEnergy);
  }
}

function attachUVInteractions(canvas) {
  let dragging = false, lx = 0, ly = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true; lx = e.clientX; ly = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - lx, dy = e.clientY - ly;
    lx = e.clientX; ly = e.clientY;
    const rect = canvas.getBoundingClientRect();
    const pxScale = state.uvCam.scale * Math.min(rect.width, rect.height);
    state.uvCam.cx -= dx / pxScale;
    state.uvCam.cy += dy / pxScale;
    state.uvCam.userMoved = true;
    drawActiveUVCanvases();
  });
  canvas.addEventListener('pointerup', () => { dragging = false; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0014);
    state.uvCam.scale = Math.max(0.05, Math.min(40, state.uvCam.scale * factor));
    state.uvCam.userMoved = true;
    drawActiveUVCanvases();
  }, { passive: false });
  canvas.addEventListener('dblclick', () => {
    if (state.meshData) {
      state.uvCam.userMoved = false;
      fitUVCamera(state.meshData.U, true);
      drawActiveUVCanvases();
    }
  });
}
attachUVInteractions(leftUV);
attachUVInteractions(rightUV);

// ============================================================================
// Live Energy Convergence Chart (Single & Dual-Curve Split Race)
// ============================================================================

function drawSparkline() {
  const svg = document.getElementById('sparkSvg');
  if (!svg) return;
  const pts = state.history;
  const bPts = state.compareMode ? state.baseHistory : [];
  if (pts.length < 1) { svg.innerHTML = ''; return; }

  const W = 260, H = 68, padL = 6, padR = 6, padT = 8, padB = 8;
  const allPts = [...pts, ...bPts].filter((p) => Number.isFinite(p.energy));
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

  let html = `<line x1="${padL}" y1="${H - padB}" x2="${W - padR}" y2="${H - padB}" stroke="currentColor" stroke-opacity="0.15" stroke-dasharray="3,3" />`;

  if (bPts.length > 1) {
    const dBase = bPts.filter((p) => Number.isFinite(p.energy))
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(p.iter).toFixed(1)},${mapY(p.energy).toFixed(1)}`).join(' ');
    html += `<path d="${dBase}" fill="none" stroke="#f97316" stroke-width="2.0" stroke-dasharray="4,3" stroke-linecap="round" />`;
    const lb = bPts[bPts.length - 1];
    if (Number.isFinite(lb.energy)) {
      html += `<circle cx="${mapX(lb.iter).toFixed(1)}" cy="${mapY(lb.energy).toFixed(1)}" r="3.0" fill="#f97316" />`;
    }
  }

  if (pts.length > 1) {
    const dCur = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${mapX(p.iter).toFixed(1)},${mapY(p.energy).toFixed(1)}`).join(' ');
    html += `<path d="${dCur}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />`;
  }
  const last = pts[pts.length - 1];
  html += `<circle cx="${mapX(last.iter).toFixed(1)}" cy="${mapY(last.energy).toFixed(1)}" r="3.4" fill="var(--accent)" />`;
  svg.innerHTML = html;

  const legend = document.getElementById('sparkLegend');
  const oppMeta = SOLVER_LABELS[state.opponentMethod] || SOLVER_LABELS.lbfgs;
  if (state.compareMode) {
    const nLbl = state.lang === 'zh' ? '神经多重网格' : 'Neural';
    const bLbl = state.lang === 'zh' ? oppMeta.shortZh : oppMeta.shortEn;
    legend.innerHTML = `<span class="leg-cur">● ${nLbl}</span> <span class="leg-base">╌ ${bLbl}</span>`;
  } else {
    const curMeta = SOLVER_LABELS[state.method] || SOLVER_LABELS.neural;
    const curName = state.lang === 'zh' ? curMeta.shortZh : curMeta.shortEn;
    legend.innerHTML = `<span class="leg-cur">● ${curName}</span>`;
  }

  // Live advantage / parity callout badge in Split Compare mode
  const advEl = document.getElementById('raceAdvantage');
  if (state.compareMode && state.lastStats && state.lastBaseStats && state.lastStats.iter >= 3) {
    const sn = state.lastStats;
    const sb = state.lastBaseStats;
    let badgeText = '';
    if (state.energyType === 'untangle' && sb.numFlipped > sn.numFlipped) {
      badgeText = state.lang === 'zh'
        ? `神经 ${sn.numFlipped} 翻转 vs ${oppMeta.shortZh} ${sb.numFlipped} 翻转`
        : `${sn.numFlipped} flips vs. ${sb.numFlipped} flips`;
    } else if (state.energyType === 'sd') {
      const exN = Math.max(sn.pureEnergy - 2.0, 1e-4);
      const exB = Math.max(sb.pureEnergy - 2.0, 1e-4);
      const ratio = exB / exN;
      if (ratio >= 1.25) {
        badgeText = state.lang === 'zh'
          ? `超额扭曲低 ${ratio.toFixed(1)}×`
          : `${ratio.toFixed(1)}× lower distortion`;
      } else if (state.opponentMethod === 'slim' && sn.pureEnergy <= sb.pureEnergy * 1.08) {
        const pct = ((sn.pureEnergy / Math.max(sb.pureEnergy, 1e-6)) - 1.0) * 100;
        badgeText = state.lang === 'zh'
          ? `无稀疏求解 · 紧贴 SLIM (${pct <= 0.5 ? '≈' : '+' + pct.toFixed(1) + '%'})`
          : `Matrix-free · matches SLIM (${pct <= 0.5 ? '≈' : '+' + pct.toFixed(1) + '%'})`;
      }
    } else if (sb.pureEnergy > sn.pureEnergy * 1.15) {
      const ratio = sb.pureEnergy / Math.max(sn.pureEnergy, 1e-6);
      badgeText = state.lang === 'zh'
        ? `能量低 ${ratio.toFixed(1)}×`
        : `${ratio.toFixed(1)}× lower energy`;
    }
    if (badgeText) {
      advEl.textContent = badgeText;
      advEl.classList.add('show');
    } else {
      advEl.classList.remove('show');
    }
  } else {
    advEl.classList.remove('show');
  }
}

// ============================================================================
// Layout Mode Switching (Studio 3D|2D vs. Split Race Neural|Local)
// ============================================================================

function applyPaneVisibility() {
  const isCompare = state.compareMode;
  const show3DLeft = !isCompare || state.compareView === '3d';
  const showUVLeft = isCompare && state.compareView === 'uv';
  const show3DRight = isCompare && state.compareView === '3d';
  const showUVRight = !isCompare || state.compareView === 'uv';

  document.getElementById('view3dLeft').style.display = show3DLeft ? 'block' : 'none';
  leftUV.style.display = showUVLeft ? 'block' : 'none';
  document.getElementById('view3dRight').style.display = show3DRight ? 'block' : 'none';
  rightUV.style.display = showUVRight ? 'block' : 'none';

  // Show/hide Split Compare specific controls
  document.getElementById('compareViewWrap').style.display = isCompare ? 'inline-flex' : 'none';
  document.getElementById('opponentWrap').style.display = isCompare ? 'inline-flex' : 'none';
  document.getElementById('singleSolverWrap').style.display = isCompare ? 'none' : 'inline-flex';
  document.getElementById('btnCompare').classList.toggle('active', isCompare);
  document.getElementById('sparkCard').classList.toggle('centered', isCompare);

  // Update pane headers & hints
  const leftTitle = document.getElementById('leftPaneTitle');
  const rightTitle = document.getElementById('rightPaneTitle');
  const leftHint = document.getElementById('leftPaneHint');
  const rightHint = document.getElementById('rightPaneHint');
  const oppMeta = SOLVER_LABELS[state.opponentMethod] || SOLVER_LABELS.lbfgs;

  if (isCompare) {
    leftTitle.innerHTML = `<span class="dot dot-neural"></span><span>${state.lang === 'zh' ? '神经多重网格' : 'Neural Multigrid'}</span>`;
    rightTitle.innerHTML = `<span class="dot dot-base"></span><span>${state.lang === 'zh' ? oppMeta.zh : oppMeta.en}</span>`;
    leftHint.textContent = state.compareView === '3d'
      ? (state.lang === 'zh' ? '双侧同步旋转缩放' : 'Synchronized 3D orbit')
      : (state.lang === 'zh' ? '双侧同步平移缩放 · 双击居中' : 'Synchronized UV pan & zoom · Double-click to fit');
    rightHint.style.display = 'none';
  } else {
    leftTitle.textContent = state.lang === 'zh' ? '3D 曲面' : '3D Surface';
    rightTitle.textContent = state.lang === 'zh' ? '2D UV 参数化' : '2D UV Parameterization';
    leftHint.textContent = state.lang === 'zh' ? '左键旋转 · 滚轮缩放 · 可直接拖入任意 .obj 网格' : 'Drag to orbit · Scroll to zoom · Drop any .obj file here';
    rightHint.style.display = '';
    rightHint.textContent = state.lang === 'zh' ? '拖拽平移 · 滚轮缩放 · 双击自适应居中' : 'Drag to pan · Scroll to zoom · Double-click to fit';
  }

  document.getElementById('leftMetricBadge').style.display = isCompare ? 'inline-flex' : 'none';
  document.getElementById('rightMetricBadge').style.display = isCompare ? 'inline-flex' : 'none';
  document.getElementById('meshInfoBadge').style.display = isCompare ? 'none' : 'inline';

  requestAnimationFrame(() => {
    left3D.resize();
    right3D.resize();
    if (isCompare && state.compareView === '3d') syncCameras(left3D, right3D);
    drawActiveUVCanvases();
  });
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

function updateStatsUI(stats, baseStats) {
  state.lastStats = stats;
  state.lastBaseStats = baseStats || null;

  document.getElementById('statIter').textContent = `${stats.iter}`;
  document.getElementById('statEnergy').textContent = `${formatEnergy(stats.eInit)} → ${formatEnergy(stats.pureEnergy)}`;

  const flipsEl = document.getElementById('statFlips');
  flipsEl.textContent = `${stats.numFlipped}`;
  flipsEl.className = 'pill-val ' + (stats.numFlipped === 0 ? 'ok' : 'warn');

  const crossEl = document.getElementById('statCross');
  crossEl.textContent = `${stats.numCrossings}`;
  crossEl.className = 'pill-val ' + (stats.numCrossings === 0 ? 'ok' : 'warn');

  document.getElementById('statSpeed').textContent = stats.dtMs > 0 ? `${stats.dtMs.toFixed(0)} ms/it` : '—';

  if (state.compareMode && baseStats) {
    const lBadge = document.getElementById('leftMetricBadge');
    const rBadge = document.getElementById('rightMetricBadge');
    const fLbl = state.lang === 'zh' ? '翻转' : 'flips';
    lBadge.innerHTML = `E: <b>${formatEnergy(stats.pureEnergy)}</b> · <span class="${stats.numFlipped === 0 ? 'ok' : 'warn'}">${stats.numFlipped} ${fLbl}</span>`;
    rBadge.innerHTML = `E: <b>${formatEnergy(baseStats.pureEnergy)}</b> · <span class="${baseStats.numFlipped === 0 ? 'ok' : 'warn'}">${baseStats.numFlipped} ${fLbl}</span>`;
  }
}

function setStatus(msg, isError = false) {
  const el = document.getElementById('statusToast');
  if (!msg) { el.classList.remove('show', 'error'); return; }
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(setStatus._t);
  if (!isError) setStatus._t = setTimeout(() => el.classList.remove('show'), 4200);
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
    compareMode: state.compareMode,
    opponentMethod: state.opponentMethod,
    method: state.method,
    energyType: state.energyType,
    useBoundaryRepulsion: state.useBoundaryRepulsion,
    maxIters: state.energyType === 'untangle' ? 100 : 120,
  };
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
      baseU: msg.baseU || null,
      boundaryLoop: msg.boundaryLoop,
      triEnergy: msg.triEnergy,
      baseTriEnergy: msg.baseTriEnergy || null,
      numVertices: msg.numVertices,
      numFaces: msg.numFaces,
      wasCut: msg.wasCut,
    };
    state.history = [{ iter: 0, energy: msg.stats.pureEnergy }];
    state.baseHistory = msg.baseStats ? [{ iter: 0, energy: msg.baseStats.pureEnergy }] : [];
    state.uvCam.userMoved = false;
    fitUVCamera(msg.U, true);

    const viewOpts = {
      shadeMode: state.shadeMode,
      showWireframe: state.showWireframe,
      showSeam: state.showSeam,
      uvScale: state.uvScale,
      energyType: state.energyType,
    };
    left3D.rebuild(msg.V, msg.F, msg.boundaryLoop, msg.numVertices, msg.numFaces, msg.U, msg.triEnergy, viewOpts, true);
    if (msg.compareMode && msg.baseU) {
      right3D.rebuild(msg.V, msg.F, msg.boundaryLoop, msg.numVertices, msg.numFaces, msg.baseU, msg.baseTriEnergy, viewOpts, true);
      syncCameras(left3D, right3D);
    }

    applyPaneVisibility();
    drawActiveUVCanvases();
    updateStatsUI(msg.stats, msg.baseStats);
    drawSparkline();

    const meshBadge = document.getElementById('meshInfoBadge');
    const cutTag = msg.wasCut ? (state.lang === 'zh' ? ' · 自动切缝' : ' · Auto-cut seam') : '';
    meshBadge.textContent = `${msg.numVertices.toLocaleString()} V · ${msg.numFaces.toLocaleString()} F${cutTag}`;

    if (msg.numFaces > 22000) {
      setStatus(
        state.lang === 'zh'
          ? `已加载较大网格 (${msg.numFaces.toLocaleString()} 面)：浏览器端纯前端逐代求解中。`
          : `Large mesh loaded (${msg.numFaces.toLocaleString()} faces): solving steadily in browser.`
      );
    } else if (msg.wasCut) {
      setStatus(
        state.lang === 'zh'
          ? `封闭亏格 0 网格已自动沿直径路径切开为圆盘拓扑 (${msg.initMs.toFixed(0)} ms)。`
          : `Closed genus-0 mesh auto-cut along a diameter seam (${msg.initMs.toFixed(0)} ms).`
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
    if (msg.compareMode && msg.baseU && msg.baseStats) {
      state.meshData.baseU = msg.baseU;
      state.meshData.baseTriEnergy = msg.baseTriEnergy;
      state.baseHistory.push({ iter: msg.baseStats.iter, energy: msg.baseStats.pureEnergy });
    }

    fitUVCamera(msg.U, false);
    const viewOpts = {
      shadeMode: state.shadeMode,
      showWireframe: state.showWireframe,
      showSeam: state.showSeam,
      uvScale: state.uvScale,
      energyType: state.energyType,
    };
    left3D.updateAttributes(state.meshData.F, state.meshData.numFaces, msg.U, msg.triEnergy, viewOpts);
    if (msg.compareMode && msg.baseU) {
      right3D.updateAttributes(state.meshData.F, state.meshData.numFaces, msg.baseU, msg.baseTriEnergy, viewOpts);
    }
    drawActiveUVCanvases();
    updateStatsUI(msg.stats, msg.baseStats);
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
  if (preset === 'flip_patch') {
    state.energyType = 'untangle';
    state.useBoundaryRepulsion = false;
    state.shadeMode = 'distortion';
    if (state.compareMode) {
      state.compareView = 'uv';
      if (state.opponentMethod === 'slim') state.opponentMethod = 'lbfgs';
    }
  } else if (preset === 'slit_saddle') {
    state.energyType = 'sd';
    state.useBoundaryRepulsion = true;
    state.shadeMode = 'distortion';
    if (state.compareMode) state.compareView = 'uv';
  } else {
    if (state.energyType === 'untangle') state.energyType = 'sd';
    state.useBoundaryRepulsion = false;
    state.shadeMode = 'checker';
  }
  syncControlInputs();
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
    state.running = true;
    syncPlayButton();
    setStatus(state.lang === 'zh' ? `正在解析 ${file.name}...` : `Parsing ${file.name} & computing Tutte initialization...`);
    worker.postMessage({ type: 'load_obj', name, text, options: currentSolverOptions(), autoStart: true });
  };
  reader.readAsText(file);
}

function resetAndRun(autoStart = true) {
  state.running = autoStart;
  syncPlayButton();
  worker.postMessage({ type: 'reset', options: currentSolverOptions(), autoStart });
}

function syncControlInputs() {
  document.querySelectorAll('.preset-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === state.preset);
  });
  document.getElementById('selMethod').value = state.method;
  document.getElementById('selOpponent').value = state.opponentMethod;
  document.getElementById('selEnergy').value = state.energyType;
  document.getElementById('chkBijective').checked = state.useBoundaryRepulsion;
  document.getElementById('chkWire').checked = state.showWireframe;
  document.getElementById('chkSeam').checked = state.showSeam;
  document.querySelectorAll('.shade-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.shade === state.shadeMode);
  });
  document.querySelectorAll('.cview-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.cview === state.compareView);
  });
  const viewOpts = { shadeMode: state.shadeMode, showWireframe: state.showWireframe, showSeam: state.showSeam };
  left3D.syncOptions(viewOpts);
  right3D.syncOptions(viewOpts);
}

// ============================================================================
// Event Listeners
// ============================================================================

document.querySelectorAll('.preset-chip').forEach((btn) => {
  btn.addEventListener('click', () => loadPreset(btn.dataset.preset, true));
});

document.getElementById('btnCompare').addEventListener('click', () => {
  state.compareMode = !state.compareMode;
  applyPaneVisibility();
  resetAndRun(true);
});

document.querySelectorAll('.cview-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.compareView = btn.dataset.cview;
    syncControlInputs();
    applyPaneVisibility();
  });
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
  state.method = e.target.value;
  if (state.method === 'slim' && state.energyType === 'untangle') {
    state.energyType = 'sd';
    syncControlInputs();
    setStatus(state.lang === 'zh' ? 'SLIM 需要无翻转初始解，已切回 Symmetric Dirichlet。' : 'SLIM requires flip-free initialization — switched to Symmetric Dirichlet.');
  }
  resetAndRun(true);
});

document.getElementById('selOpponent').addEventListener('change', (e) => {
  state.opponentMethod = e.target.value;
  if (state.opponentMethod === 'slim' && state.energyType === 'untangle') {
    state.opponentMethod = 'lbfgs';
    syncControlInputs();
    setStatus(state.lang === 'zh' ? 'SLIM 不支持带翻转网格的解缠绕，已保留 L-BFGS 对比。' : 'SLIM requires flip-free meshes; keeping L-BFGS for foldover untangling.');
    return;
  }
  applyPaneVisibility();
  resetAndRun(true);
});

document.getElementById('selEnergy').addEventListener('change', (e) => {
  state.energyType = e.target.value;
  if (state.energyType === 'untangle') {
    if (state.compareMode && state.opponentMethod === 'slim') {
      state.opponentMethod = 'lbfgs';
      syncControlInputs();
      applyPaneVisibility();
    } else if (!state.compareMode && state.method === 'slim') {
      state.method = 'lbfgs';
      syncControlInputs();
    }
  }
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
    drawActiveUVCanvases();
  });
});

document.getElementById('chkWire').addEventListener('change', (e) => {
  state.showWireframe = e.target.checked;
  syncControlInputs();
  drawActiveUVCanvases();
});

document.getElementById('chkSeam').addEventListener('change', (e) => {
  state.showSeam = e.target.checked;
  syncControlInputs();
  drawActiveUVCanvases();
});

document.getElementById('rngUvScale').addEventListener('input', (e) => {
  state.uvScale = parseFloat(e.target.value);
  if (state.meshData) {
    const viewOpts = { uvScale: state.uvScale, energyType: state.energyType };
    left3D.updateAttributes(state.meshData.F, state.meshData.numFaces, state.meshData.U, state.meshData.triEnergy, viewOpts);
    if (state.compareMode && state.meshData.baseU) {
      right3D.updateAttributes(state.meshData.F, state.meshData.numFaces, state.meshData.baseU, state.meshData.baseTriEnergy, viewOpts);
    }
  }
});

// File upload & Drag-and-Drop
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
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragCounter++; dropOverlay.classList.add('active'); });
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

// Theme & Language toggles
function applyTheme(t) {
  state.theme = t;
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('theme', t); } catch {}
  left3D.setTheme(t === 'dark');
  right3D.setTheme(t === 'dark');
  drawActiveUVCanvases();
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
  applyPaneVisibility();
  if (state.lastStats) updateStatsUI(state.lastStats, state.lastBaseStats);
  drawSparkline();
}

document.getElementById('btnLang').addEventListener('click', () => {
  applyLang(state.lang === 'en' ? 'zh' : 'en');
});

// Resize & Render Loop
function handleResize() {
  left3D.resize();
  right3D.resize();
  drawActiveUVCanvases();
}
window.addEventListener('resize', handleResize);
new ResizeObserver(handleResize).observe(document.querySelector('.stage'));

function animate() {
  requestAnimationFrame(animate);
  if (!state.compareMode || state.compareView === '3d') left3D.render();
  if (state.compareMode && state.compareView === '3d') right3D.render();
}

// Boot
left3D.setTheme(state.theme === 'dark');
right3D.setTheme(state.theme === 'dark');
applyPaneVisibility();
handleResize();
syncPlayButton();
animate();
worker.postMessage({ type: 'init' });
