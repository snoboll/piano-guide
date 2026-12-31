// Runs the listening engine on the audio thread, away from the drawing code.
import { PianoEngine as Rules } from './engine.js';
import { PianoEngine as Ears } from './ears.js';

class Listener extends AudioWorkletProcessor {
  constructor({ processorOptions: { weights } = {} }) {
    super();
    this.offset = 0; // engine sample 0, in audio-clock frames
    this.count = 0;
    this.tape = new Float32Array(4096);
    this.taped = 0;
    const send = (e) => {
      const sec = (n) => (n + this.offset) / sampleRate;
      this.port.postMessage({ ...e, strike: e.strike === undefined ? undefined : sec(e.strike), at: sec(e.at) });
    };
    this.engine = weights ? new Ears(sampleRate, send, weights) : new Rules(sampleRate, send);
    this.port.onmessage = (m) => this.engine.setExpected(m.data.expected);
  }
  process(inputs) {
    const ch = inputs[0][0];
    if (ch) {
      this.offset = currentFrame - this.engine.total;
      this.engine.process(ch);
      this.tape.set(ch, this.taped);
      this.taped += ch.length;
      if (this.taped === this.tape.length) {
        const at = (currentFrame + ch.length - this.taped) / sampleRate;
        this.port.postMessage({ type: 'audio', at, data: this.tape }, [this.tape.buffer]);
        this.tape = new Float32Array(4096);
        this.taped = 0;
      }
      if (++this.count % 16 === 0) this.port.postMessage({ type: 'level', level: this.engine.level });
    }
    return true;
  }
}
registerProcessor('piano-listener', Listener);
