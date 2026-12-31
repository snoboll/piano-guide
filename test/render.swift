// Renders MIDI-like events with the piano built into macOS, offline.
// usage: render <events.txt> <outdir>
import AVFoundation
let args = CommandLine.arguments
let text = try! String(contentsOfFile: args[1], encoding: .utf8)
let bank = URL(fileURLWithPath: "/System/Library/Components/CoreAudio.component/Contents/Resources/gs_instruments.dls")
struct Ev { let t: Double; let note: UInt8; let vel: UInt8 }
var scenes: [(String, Double, UInt8, Float, [Ev])] = []
for line in text.split(separator: "\n") {
  let p = line.split(separator: " ").map(String.init)
  if p[0] == "SCENE" { scenes.append((p[1], Double(p[2])!, UInt8(p[3])!, Float(p[4])!, [])) }
  else {
    let t = Double(p[0])!, n = UInt8(p[1])!, v = UInt8(p[2])!, d = Double(p[3])!
    scenes[scenes.count - 1].4.append(Ev(t: t, note: n, vel: v))
    scenes[scenes.count - 1].4.append(Ev(t: t + d, note: n, vel: 0))
  }
}
let fmt = AVAudioFormat(standardFormatWithSampleRate: 48000, channels: 2)!
for (name, dur, prog, cents, evs) in scenes {
  let engine = AVAudioEngine(), s = AVAudioUnitSampler()
  engine.attach(s); engine.connect(s, to: engine.mainMixerNode, format: fmt)
  try! engine.enableManualRenderingMode(.offline, format: fmt, maximumFrameCount: 512)
  try! engine.start()
  try! s.loadSoundBankInstrument(at: bank, program: prog, bankMSB: 0x79, bankLSB: 0)
  s.globalTuning = cents
  let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: 512)!
  var out = [Float](); let total = Int(dur * 48000)
  let sorted = evs.sorted { $0.t < $1.t }; var i = 0
  while out.count < total {
    while i < sorted.count && Int(sorted[i].t * 48000) <= out.count {
      let e = sorted[i]; i += 1
      if e.vel > 0 { s.startNote(e.note, withVelocity: e.vel, onChannel: 0) } else { s.stopNote(e.note, onChannel: 0) }
    }
    _ = try! engine.renderOffline(64, to: buf)
    let c = buf.floatChannelData!
    for k in 0..<Int(buf.frameLength) { out.append((c[0][k] + c[1][k]) * 0.5) }
  }
  engine.stop()
  let data = out.withUnsafeBufferPointer { Data(buffer: $0) }
  try! data.write(to: URL(fileURLWithPath: args[2] + "/" + name + ".f32"))
}
