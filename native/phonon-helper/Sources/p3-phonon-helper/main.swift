// p3-phonon-helper <model folder>
//
// Loads Phonon-2 once and serves line-delimited JSON over stdio so P3 Code's
// desktop main process can dictate without paying the model load per request.
//
// stdout carries only protocol lines; diagnostics go to stderr.
//   events    {"event":"progress","phase":"compiling"|"loading enc_15s"|...,"t":seconds}
//             {"event":"ready","loadMs":n,"compileMs":n}
//             {"event":"fatal","error":"..."}            (then exit 1)
//   requests  {"id":"1","op":"transcribe","pcmPath":"/tmp/x.f32"}  16 kHz mono float32 LE
//             {"id":"2","op":"transcribe","pcmBase64":"..."}
//             {"id":"3","op":"warmup"}                    prepare every encoder function
//             {"id":"4","op":"status"}
//   replies   {"id":"1","text":"...","ms":n,"audioS":n}
//             {"id":"3","ok":true,"ms":n,"functions":[5,10,15,35]}
//             {"id":"4","ready":true,"functions":[15]}
//             {"id":"x","error":"..."}
// Requests are served one at a time, in order. EOF on stdin exits.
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
    // length (longer audio is cut at pauses), so the others buy little.
    options.functions = [15]
    options.eagerFunctions = [15]
    options.progress = { phase, t in emit(["event": "progress", "phase": phase, "t": t]) }
    transcriber = try Transcriber(bundle: bundleURL, options: options)
    emit(["event": "ready", "loadMs": ms(since: startedAt), "compileMs": compileMs])
} catch {
    emit(["event": "fatal", "error": error.localizedDescription])
    exit(1)
}

func readPcm(_ request: [String: Any]) throws -> [Float] {
    let data: Data
    if let path = request["pcmPath"] as? String {
        data = try Data(contentsOf: URL(fileURLWithPath: path))
    } else if let base64 = request["pcmBase64"] as? String, let decoded = Data(base64Encoded: base64) {
        data = decoded
    } else {
        throw NSError(domain: "p3-phonon-helper", code: 2, userInfo: [NSLocalizedDescriptionKey: "transcribe needs pcmPath or pcmBase64"])
    }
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
        case "warmup":
            let start = Date()
            try transcriber.preloadAllFunctions()
            return ["id": id, "ok": true, "ms": ms(since: start), "functions": transcriber.loadedFunctions]
        case "status":
            return ["id": id, "ready": true, "functions": transcriber.loadedFunctions]
        case let op:
            return ["id": id, "error": "unknown op \(op ?? "<none>")"]
        }
    } catch {
        return ["id": id, "error": error.localizedDescription]
    }
}

while let line = readLine(strippingNewline: true) {
    if line.isEmpty { continue }
    guard let object = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else {
        emit(["id": NSNull(), "error": "request is not a JSON object"])
        continue
    }
    autoreleasepool { emit(handle(object)) }
}
exit(0)
