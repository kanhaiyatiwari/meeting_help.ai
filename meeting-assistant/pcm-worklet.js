// Converts float32 audio to 16-bit PCM and posts ~100 ms chunks to the main thread.
class PcmWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = [];
    this.len = 0;
    this.chunk = sampleRate / 10; // 100 ms
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    this.buf.push(Float32Array.from(ch));
    this.len += ch.length;
    if (this.len >= this.chunk) {
      const out = new Int16Array(this.len);
      let o = 0;
      for (const b of this.buf) {
        for (let i = 0; i < b.length; i++) {
          const s = Math.max(-1, Math.min(1, b[i]));
          out[o++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
      }
      this.port.postMessage(out.buffer, [out.buffer]);
      this.buf = [];
      this.len = 0;
    }
    return true;
  }
}
registerProcessor('pcm-worklet', PcmWorklet);
