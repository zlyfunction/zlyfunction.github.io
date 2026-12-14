// Web Worker running the Neural Parameterization solver off the main thread.
import {
  parseOBJ,
  buildDiskMesh,
  generateProceduralMesh,
  NeuralParamModel,
  ParameterizationSession,
  countBoundaryIntersections,
  exportParameterizedOBJ,
} from './engine.js';

let model = null;
let currentMesh = null;
let session = null;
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

function sendMeshInit(mesh, sess, initMs) {
  const U32 = new Float32Array(sess.U);
  const V32 = new Float32Array(mesh.V);
  const F32 = new Int32Array(mesh.F);
  const bndLoop = new Int32Array(mesh.boundaryLoop);
  const triE = new Float32Array(sess.ev.triEnergy);
  const numCross = countBoundaryIntersections(sess.U, mesh.boundaryEdges);

  self.postMessage(
    {
      type: 'mesh_ready',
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
      stats: {
        iter: 0,
        maxIters: sess.maxIters,
        energy: sess.ev.energy,
        pureEnergy: sess.ev.energy,
        eInit: sess.eInit,
        numFlipped: sess.ev.numFlipped,
        numCrossings: numCross,
        minDet: sess.ev.minDet,
        safeguardTriggers: 0,
        dtMs: 0,
      },
    },
    [V32.buffer, F32.buffer, U32.buffer, bndLoop.buffer, triE.buffer]
  );
}

function sendStepUpdate(stats) {
  const U32 = new Float32Array(session.U);
  const triE = new Float32Array(session.ev.triEnergy);
  self.postMessage(
    {
      type: 'step',
      U: U32,
      triEnergy: triE,
      stats: {
        ...stats,
        maxIters: session.maxIters,
        eInit: session.eInit,
      },
    },
    [U32.buffer, triE.buffer]
  );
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
    sendStepUpdate(stats);
    if (session.iter >= session.maxIters) {
      running = false;
      self.postMessage({ type: 'done', iter: session.iter });
      return;
    }
    // Yield briefly so incoming pause/reset/upload messages are processed immediately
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
      if (msg.preset === 'spot' || msg.preset === 'ogre' || msg.preset === 'bunny') {
        const resp = await fetch(`./assets/meshes/${msg.preset}.obj`);
        if (!resp.ok) throw new Error(`Failed to fetch preset mesh ${msg.preset}.`);
        const text = await resp.text();
        const parsed = parseOBJ(text);
        const niceName =
          msg.preset === 'spot' ? 'Spot (5.9K)' :
          msg.preset === 'ogre' ? 'Ogre (5.1K)' : 'Bunny (18.6K)';
        mesh = buildDiskMesh(parsed.V, parsed.F, niceName);
      } else {
        mesh = generateProceduralMesh(msg.preset);
      }
      currentMesh = mesh;
      session = new ParameterizationSession(currentMesh, model, msg.options || {});
      sendMeshInit(currentMesh, session, performance.now() - t0);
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
      session = new ParameterizationSession(currentMesh, model, msg.options || {});
      sendMeshInit(currentMesh, session, performance.now() - t0);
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
      session = new ParameterizationSession(currentMesh, model, msg.options || {});
      sendMeshInit(currentMesh, session, performance.now() - t0);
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
      if (session.iter >= session.maxIters) session.maxIters = session.iter + 50;
      const stats = session.step();
      sendStepUpdate(stats);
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
