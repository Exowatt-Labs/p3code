// p3-phonon-helper <model folder>
//
// Loads Phonon-2 once and serves line-delimited JSON over stdio so P3 Code's
// environment server can transcribe without paying the model load per request.
//
// stdout carries only protocol lines; diagnostics go to stderr.
//   events    {"event":"progress","phase":"compiling"|"loading enc_15s"|...,"t":seconds}
//             {"event":"ready","loadMs":n,"compileMs":n}
//             {"event":"fatal","error":"..."}            (then exit 1)
//   requests  {"id":"1","op":"transcribe","pcmPath":"/tmp/x.f32"}  16 kHz mono float32 LE
//             {"id":"4","op":"status"}
//   replies   {"id":"1","text":"...","ms":n,"audioS":n}
//             {"id":"4","ready":true,"functions":[15]}
//             {"id":"x","error":"..."}
// Requests are served one at a time, in order. EOF on stdin exits. A line
// over maxLineBytes is rejected rather than read in full: pcmPath requests
// are short, so an oversized line is either corrupt input or an attempt to
// make the helper buffer unbounded memory.
import CoreML
import Foundation
import PhononCoreML

let outLock = NSLock()
func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes]) else { return }
    outLock.lock(); defer { outLock.unlock() }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data([0x0A]))
}
func log(_ message: String) { FileHandle.standardError.write(Data("p3-phonon-helper: \(message)\n".utf8)) }
func ms(since start: Date) -> Int { Int((Date().timeIntervalSince(start) * 1000).rounded()) }

guard CommandLine.arguments.count == 2 else {
    log("usage: p3-phonon-helper <Phonon-2-CoreML folder>")
    exit(2)
}
let bundleURL = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)

// Compile beside the model (where Transcriber looks first) rather than in
// ~/Library/Caches, so deleting the model folder removes everything P3 wrote.
func compileBesideModel() throws -> Int {
    let manifestURL = bundleURL.appendingPathComponent("manifest.json")
    guard let manifest = try JSONSerialization.jsonObject(with: Data(contentsOf: manifestURL)) as? [String: Any],
          let packageName = manifest["multifunction"] as? String else {
        throw NSError(domain: "p3-phonon-helper", code: 1, userInfo: [NSLocalizedDescriptionKey: "manifest.json has no multifunction package"])
    }
    let compiled = bundleURL.appendingPathComponent((packageName as NSString).deletingPathExtension).appendingPathExtension("mlmodelc")
    if FileManager.default.fileExists(atPath: compiled.path) { return 0 }
    // A crashed or SIGKILL'd prior run can leave its staging dir behind; a
    // stale one would otherwise count toward the model's reported size forever.
    if let entries = try? FileManager.default.contentsOfDirectory(at: bundleURL, includingPropertiesForKeys: nil) {
        for entry in entries where entry.lastPathComponent.hasPrefix(".compiling-") {
            try? FileManager.default.removeItem(at: entry)
        }
    }
    let start = Date()
    emit(["event": "progress", "phase": "compiling", "t": 0])
    let temporary = try MLModel.compileModel(at: bundleURL.appendingPathComponent(packageName))
    let staging = bundleURL.appendingPathComponent(".compiling-\(ProcessInfo.processInfo.processIdentifier).mlmodelc")
    try? FileManager.default.removeItem(at: staging)
    try FileManager.default.moveItem(at: temporary, to: staging)
    try FileManager.default.moveItem(at: staging, to: compiled)
    return ms(since: start)
}

let transcriber: Transcriber
let startedAt = Date()
do {
    let compileMs = try compileBesideModel()
    var options = Transcriber.Options()
    // One encoder function: each one costs about a minute of Neural Engine
    // preparation per Mac and model path, and 15 s windows cover any dictation
    // length (longer audio is cut at pauses), so the others buy little. With
    // only the 15 s function available, the single-shot limit must match its
    // capacity (Windower.windowSamples' 400-sample headroom) rather than the
    // manifest's 35 s default, or audio near/at 15 s overflows that function
    // instead of entering the windowed path.
    options.functions = [15]
    options.eagerFunctions = [15]
    options.singleShotMaxSeconds = options.windowSeconds - 400.0 / 16_000.0
    options.progress = { phase, t in emit(["event": "progress", "phase": phase, "t": t]) }
    transcriber = try Transcriber(bundle: bundleURL, options: options)
    emit(["event": "ready", "loadMs": ms(since: startedAt), "compileMs": compileMs])
} catch {
    emit(["event": "fatal", "error": error.localizedDescription])
    exit(1)
}

func readPcm(_ request: [String: Any]) throws -> [Float] {
    guard let path = request["pcmPath"] as? String else {
        throw NSError(domain: "p3-phonon-helper", code: 2, userInfo: [NSLocalizedDescriptionKey: "transcribe needs pcmPath"])
    }
    let data = try Data(contentsOf: URL(fileURLWithPath: path))
    guard data.count % 4 == 0 else {
        throw NSError(domain: "p3-phonon-helper", code: 3, userInfo: [NSLocalizedDescriptionKey: "PCM byte length is not a multiple of 4"])
    }
    var samples = [Float](repeating: 0, count: data.count / 4)
    _ = samples.withUnsafeMutableBytes { data.copyBytes(to: $0) }
    return samples
}

@MainActor func handle(_ request: [String: Any]) -> [String: Any] {
    let id = request["id"] ?? NSNull()
    do {
        switch request["op"] as? String {
        case "transcribe":
            let samples = try readPcm(request)
            let start = Date()
            let text = samples.isEmpty ? "" : try transcriber.transcribe(samples).text
            return ["id": id, "text": text, "ms": ms(since: start), "audioS": Double(samples.count) / 16000]
        case "status":
            return ["id": id, "ready": true, "functions": transcriber.loadedFunctions]
        case let op:
            return ["id": id, "error": "unknown op \(op ?? "<none>")"]
        }
    } catch {
        return ["id": id, "error": error.localizedDescription]
    }
}

// `readLine()`/`getline()` grow a single buffer unboundedly for input with no
// newline; this reads stdin in chunks and caps the line itself instead.
let maxLineBytes = 1 << 20
var stdinBuffer = Data()
var stdinAtEOF = false
var skippingOversizedLine = false

@MainActor func nextLine() -> String? {
    while true {
        if skippingOversizedLine {
            if let newline = stdinBuffer.firstIndex(of: 0x0A) {
                stdinBuffer.removeSubrange(stdinBuffer.startIndex...newline)
                skippingOversizedLine = false
                continue
            }
            stdinBuffer.removeAll()
            if stdinAtEOF { return nil }
            let chunk = FileHandle.standardInput.availableData
            if chunk.isEmpty { stdinAtEOF = true } else { stdinBuffer.append(chunk) }
            continue
        }
        if let newline = stdinBuffer.firstIndex(of: 0x0A) {
            let lineData = stdinBuffer.subdata(in: stdinBuffer.startIndex..<newline)
            stdinBuffer.removeSubrange(stdinBuffer.startIndex...newline)
            return String(data: lineData, encoding: .utf8) ?? ""
        }
        if stdinAtEOF {
            if stdinBuffer.isEmpty { return nil }
            let rest = stdinBuffer
            stdinBuffer.removeAll()
            return String(data: rest, encoding: .utf8) ?? ""
        }
        if stdinBuffer.count > maxLineBytes {
            emit(["id": NSNull(), "error": "request line exceeds \(maxLineBytes) bytes; dropping it"])
            skippingOversizedLine = true
            stdinBuffer.removeAll()
            continue
        }
        let chunk = FileHandle.standardInput.availableData
        if chunk.isEmpty { stdinAtEOF = true } else { stdinBuffer.append(chunk) }
    }
}

while let line = nextLine() {
    if line.isEmpty { continue }
    guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else {
        emit(["id": NSNull(), "error": "request is not a JSON object"])
        continue
    }
    autoreleasepool { emit(handle(object)) }
}
exit(0)
