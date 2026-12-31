// Connects the microphone to the listening engine.
import { PianoEngine as Rules } from './engine.js';
import { PianoEngine as Ears } from './ears.js';
import { PianoNet } from './net.js';
import { toInt16 } from './take.js';

const MAX_SECONDS = 600; // stop recording a run after ten minutes

// The trained network, or null when it cannot be loaded or this device needs
// more than half of real time to run it. Then the older rules take over.
export const network = (async () => {
  try {
    const res = await fetch(new URL('./net.bin', import.meta.url));
    if (!res.ok) throw new Error(`weights: ${res.status}`);
    const weights = await res.arrayBuffer();
    const net = new PianoNet(weights), ring = new Float32Array(8192).map(() => Math.random() * 0.01 - 0.005);
    let best = Infinity;
    for (let k = 0; k < 40; k++) {
      if (k % 10 === 0) await new Promise((r) => setTimeout(r)); // keep the page responsive
      const t = performance.now();
      for (let i = 0; i < 4; i++) net.step(ring, 8191, 8192 + (k * 4 + i) * 160);
      best = Math.min(best, (performance.now() - t) / 4);
    }
    if (best > 5) throw new Error(`too slow here: ${best.toFixed(1)} ms per 10 ms`);
    return { weights, ms: best };
  } catch (err) {
    console.warn('Using the simpler listening engine.', err);
    return null;
  }
})();

export async function openListener(onEvent, { record = true } = {}) {
  const tape = { chunks: [], start: 0, length: 0 };
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no mic api'), { name: 'NoMicApi' });
  // Created inside the tap, before any waiting, or iPhones keep it silent.
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx({ latencyHint: 'interactive' });
  ctx.resume();
  let stream;
  try {
    // Speech clean-up features distort piano notes, so ask for all of them off.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
  } catch (err) {
    ctx.close();
    throw err;
  }
  const net = await network;
  const source = ctx.createMediaStreamSource(stream);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  mute.connect(ctx.destination);
  const keep = (block, at) => {
    if (!record) return;
    if (!tape.length) tape.start = at;
    if (tape.length > MAX_SECONDS * ctx.sampleRate) return;
    tape.chunks.push(toInt16(block));
    tape.length += block.length;
  };
  let setExpected, thread;
  try {
    await ctx.audioWorklet.addModule(new URL('./worklet.js', import.meta.url));
    const node = new AudioWorkletNode(ctx, 'piano-listener', { numberOfInputs: 1, numberOfOutputs: 1, processorOptions: { weights: net?.weights } });
    node.port.onmessage = (m) => (m.data.type === 'audio' ? keep(m.data.data, m.data.at) : onEvent(m.data));
    source.connect(node).connect(mute);
    setExpected = (expected) => node.port.postMessage({ expected });
    thread = 'audio thread';
  } catch (err) {
    console.warn('Audio thread unavailable, listening on the main thread instead.', err);
    let offset = 0, n = 0;
    const send = (e) => {
      const sec = (x) => (x === undefined ? undefined : x / ctx.sampleRate + offset);
      onEvent({ ...e, strike: sec(e.strike), at: sec(e.at) });
    };
    const engine = net ? new Ears(ctx.sampleRate, send, net.weights) : new Rules(ctx.sampleRate, send);
    const node = ctx.createScriptProcessor(512, 1, 1);
    node.onaudioprocess = (e) => {
      const block = e.inputBuffer.getChannelData(0);
      offset = ctx.currentTime - (engine.total + block.length) / ctx.sampleRate;
      keep(block, ctx.currentTime - block.length / ctx.sampleRate);
      engine.process(block);
      if (++n % 4 === 0) onEvent({ type: 'level', level: engine.level });
    };
    source.connect(node).connect(mute);
    setExpected = (expected) => engine.setExpected(expected);
    thread = 'main thread';
  }
  return {
    ctx, setExpected, thread, tape,
    engine: net ? `network, ${net.ms.toFixed(1)} ms per step` : 'rules',
    settings: stream.getAudioTracks()[0].getSettings?.() || {},
    close() {
      stream.getTracks().forEach((t) => t.stop());
      ctx.close();
    },
  };
}
