// Web Worker running Neural Parameterization (single or synchronized Split Race vs. Diagonal Newton).
import {
  parseOBJ,
  buildDiskMesh,
  generateProceduralMesh,
  NeuralParamModel,
  ParameterizationSession,
  countBoundaryIntersections,
  exportParameterizedOBJ,
} from './engine.js';

const OBJ_PRESETS = {
  spot: 'Spot (5.9K)',
  alligator: 'Alligator (6.0K)',
  elephant: 'Elephant (12.1K)',
  snail: 'Snail (1.7K)',
  bunny: 'Bunny (18.6K)',
};

let model = null;
let currentMesh = null;
let session = null;
let baseSession = null;
let compareMode = false;
let running = false;
let loopTimer = null;

async function ensureModel() {
  if (model) return model;
  const [mResp, wResp] = await Promise.all([
    fetch('./assets/manifest.json'),
    fetch('./assets/weights.bin'),
  ]);
  if (!mResp.ok || !wResp.ok) {
    throw new Error('Failed to load neural model weights.');
  }
  const manifest = await mResp.json();
  const buffer = await wResp.arrayBuffer();
  model = new NeuralParamModel(manifest, buffer);
  return model;
}

function stopLoop() {
  running = false;
  if (loopTimer !== null) {
    clearTimeout(loopTimer);
    loopTimer = null;
  }
}

function buildSessions(mesh, opts) {
  compareMode = !!opts.compareMode;
  if (compareMode) {
    const neuralOpts = { ...opts, method: 'neural' };
    session = new ParameterizationSession(mesh, model, neuralOpts);
    // Share exact same initial UInit (zero duplicate Tutte solve!)
    const oppMethod = opts.opponentMethod || 'lbfgs';
    const baseOpts = { ...opts, method: oppMethod, UInit: session.U };
    baseSession = new ParameterizationSession(mesh, null, baseOpts);
  } else {
    session = new ParameterizationSession(mesh, model, opts);
    baseSession = null;
  }
}

function sendMeshInit(mesh, initMs) {
  const U32 = new Float32Array(session.U);
  const V32 = new Float32Array(mesh.V);
  const F32 = new Int32Array(mesh.F);
  const bndLoop = new Int32Array(mesh.boundaryLoop);
  const triE = new Float32Array(session.ev.triEnergy);
  const numCross = countBoundaryIntersections(session.U, mesh.boundaryEdges);

  const initStats = {
    iter: 0,
    maxIters: session.maxIters,
    energy: session.ev.energy,
    pureEnergy: session.ev.energy,
    eInit: session.eInit,
    numFlipped: session.ev.numFlipped,
    numCrossings: numCross,
    minDet: session.ev.minDet,
    safeguardTriggers: 0,
    dtMs: 0,
  };

  const payload = {
    type: 'mesh_ready',
    compareMode,
    name: mesh.name,
    numVertices: mesh.numVertices,
    numFaces: mesh.numFaces,
    numLevels: mesh.coarseLevels.length,
    wasCut: mesh.wasCut,
    initMs,
    V: V32,
    F: F32,
    U: U32,
    boundaryLoop: bndLoop,
    triEnergy: triE,
    stats: initStats,
  };
  const transfers = [V32.buffer, F32.buffer, U32.buffer, bndLoop.buffer, triE.buffer];

  if (compareMode && baseSession) {
    const baseU32 = new Float32Array(baseSession.U);
    const baseTriE = new Float32Array(baseSession.ev.triEnergy);
    payload.baseU = baseU32;
    payload.baseTriEnergy = baseTriE;
    payload.baseStats = { ...initStats };
    transfers.push(baseU32.buffer, baseTriE.buffer);
  }

  self.postMessage(payload, transfers);
}

function sendStepUpdate(stats, baseStats) {
  const U32 = new Float32Array(session.U);
  const triE = new Float32Array(session.ev.triEnergy);
  const payload = {
    type: 'step',
    compareMode,
    U: U32,
    triEnergy: triE,
    stats: {
      ...stats,
      maxIters: session.maxIters,
      eInit: session.eInit,
    },
  };
  const transfers = [U32.buffer, triE.buffer];

  if (compareMode && baseSession && baseStats) {
    const baseU32 = new Float32Array(baseSession.U);
    const baseTriE = new Float32Array(baseSession.ev.triEnergy);
    payload.baseU = baseU32;
    payload.baseTriEnergy = baseTriE;
    payload.baseStats = {
      ...baseStats,
      maxIters: baseSession.maxIters,
      eInit: baseSession.eInit,
    };
    transfers.push(baseU32.buffer, baseTriE.buffer);
  }
  self.postMessage(payload, transfers);
}

function runTick() {
  if (!running || !session) return;
  if (session.iter >= session.maxIters) {
    running = false;
    self.postMessage({ type: 'done', iter: session.iter });
    return;
  }
  try {
    const stats = session.step();
    const baseStats = compareMode && baseSession ? baseSession.step() : null;
    sendStepUpdate(stats, baseStats);
    if (session.iter >= session.maxIters) {
      running = false;
      self.postMessage({ type: 'done', iter: session.iter });
      return;
    }
    loopTimer = setTimeout(runTick, 0);
  } catch (err) {
    running = false;
    self.postMessage({ type: 'error', message: err.message || String(err) });
  }
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      await ensureModel();
      self.postMessage({ type: 'ready' });
      return;
    }

    if (msg.type === 'load_preset') {
      stopLoop();
      await ensureModel();
      const t0 = performance.now();
      let mesh;
      if (OBJ_PRESETS[msg.preset]) {
        const resp = await fetch(`./assets/meshes/${msg.preset}.obj`);
        if (!resp.ok) throw new Error(`Failed to fetch preset mesh ${msg.preset}.`);
        const text = await resp.text();
        const parsed = parseOBJ(text);
        mesh = buildDiskMesh(parsed.V, parsed.F, OBJ_PRESETS[msg.preset]);
      } else {
        mesh = generateProceduralMesh(msg.preset);
      }
      currentMesh = mesh;
      buildSessions(currentMesh, msg.options || {});
      sendMeshInit(currentMesh, performance.now() - t0);
      if (msg.autoStart) {
        running = true;
        loopTimer = setTimeout(runTick, 0);
      }
      return;
    }

    if (msg.type === 'load_obj') {
      stopLoop();
      await ensureModel();
      const t0 = performance.now();
      const parsed = parseOBJ(msg.text);
      currentMesh = buildDiskMesh(parsed.V, parsed.F, msg.name || 'Uploaded Mesh');
      buildSessions(currentMesh, msg.options || {});
      sendMeshInit(currentMesh, performance.now() - t0);
      if (msg.autoStart) {
        running = true;
        loopTimer = setTimeout(runTick, 0);
      }
      return;
    }

    if (msg.type === 'reset') {
      stopLoop();
      if (!currentMesh) return;
      await ensureModel();
      const t0 = performance.now();
      buildSessions(currentMesh, msg.options || {});
      sendMeshInit(currentMesh, performance.now() - t0);
      if (msg.autoStart) {
        running = true;
        loopTimer = setTimeout(runTick, 0);
      }
      return;
    }

    if (msg.type === 'start') {
      if (!session) return;
      if (session.iter >= session.maxIters) {
        session.maxIters = session.iter + 100;
        if (baseSession) baseSession.maxIters = session.maxIters;
      }
      if (!running) {
        running = true;
        loopTimer = setTimeout(runTick, 0);
      }
      return;
    }

    if (msg.type === 'pause') {
      stopLoop();
      self.postMessage({ type: 'paused' });
      return;
    }

    if (msg.type === 'step_once') {
      stopLoop();
      if (!session) return;
      if (session.iter >= session.maxIters) {
        session.maxIters = session.iter + 50;
        if (baseSession) baseSession.maxIters = session.maxIters;
      }
      const stats = session.step();
      const baseStats = compareMode && baseSession ? baseSession.step() : null;
      sendStepUpdate(stats, baseStats);
      return;
    }

    if (msg.type === 'export_obj') {
      if (!currentMesh || !session) return;
      const objText = exportParameterizedOBJ(currentMesh, session.U);
      self.postMessage({
        type: 'export_ready',
        filename: `${currentMesh.name.replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase()}_uv.obj`,
        text: objText,
      });
      return;
    }
  } catch (err) {
    stopLoop();
    self.postMessage({ type: 'error', message: err.message || String(err) });
  }
};
