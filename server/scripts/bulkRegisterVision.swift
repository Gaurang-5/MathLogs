import Foundation
import Vision

struct Request: Decodable {
    let path: String
}

struct Result: Encodable {
    let path: String
    let text: String
    let elapsedMs: Double
}

let manifest = URL(fileURLWithPath: CommandLine.arguments[1])
let files = try JSONDecoder().decode([Request].self, from: Data(contentsOf: manifest))
let results = try files.map { file -> Result in
    let started = ProcessInfo.processInfo.systemUptime
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["en-US"]
    let handler = VNImageRequestHandler(url: URL(fileURLWithPath: file.path))
    try handler.perform([request])
    let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
    return Result(path: file.path, text: text, elapsedMs: (ProcessInfo.processInfo.systemUptime - started) * 1000)
}
FileHandle.standardOutput.write(try JSONEncoder().encode(results))
