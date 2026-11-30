import Foundation
import Vision
// Only assert public text from the signed-out screen. Never print recognized account data.
guard CommandLine.arguments.count == 3 else { exit(2) }
let image = URL(fileURLWithPath: CommandLine.arguments[1])
let expected = CommandLine.arguments[2].lowercased()
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
try VNImageRequestHandler(url: image, options: [:]).perform([request])
let text = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string.lowercased() }.joined(separator: " ")
exit(text.contains(expected) ? 0 : 1)
