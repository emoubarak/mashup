// Live pitch preview: delay-line pitch shifter (two Hann-windowed taps half a cycle apart).
// Lower quality than Rubber Band, but instant: "Apply" then renders the clean version on the server.
class PitchShift extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: "semitones", defaultValue: 0, minValue: -12, maxValue: 12, automationRate: "k-rate" }]; }
  constructor() {
    super();
    this.W = Math.round(sampleRate * 0.05);          // 50 ms window
    this.N = this.W * 4; this.buf = [new Float32Array(this.N), new Float32Array(this.N)];
    this.w = 0; this.ph = 0;
  }
  process(inputs, outputs, params) {
    const inp = inputs[0], out = outputs[0], semi = params.semitones[0];
    const ratio = Math.pow(2, semi / 12), W = this.W, N = this.N, step = (1 - ratio) / W;
    const n = out[0].length;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < out.length; c++) this.buf[c & 1][this.w] = inp[c] ? inp[c][i] : (inp[0] ? inp[0][i] : 0);
      if (semi === 0) { for (let c = 0; c < out.length; c++) out[c][i] = this.buf[c & 1][this.w]; }
      else {
        for (let c = 0; c < out.length; c++) {
          let s = 0;
          for (const o of [0, 0.5]) {
            const p = (this.ph + o) % 1, d = p * W + 1, r = (this.w - d + N) % N;
            const i0 = Math.floor(r), f = r - i0, b = this.buf[c & 1];
            const x = b[i0] + (b[(i0 + 1) % N] - b[i0]) * f;
            s += x * Math.sin(Math.PI * p) ** 2;
          }
          out[c][i] = s;
        }
        this.ph = ((this.ph + step) % 1 + 1) % 1;
      }
      this.w = (this.w + 1) % N;
    }
    return true;
  }
}
registerProcessor("pitch-shift", PitchShift);
