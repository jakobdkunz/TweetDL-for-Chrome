// TweetDL Photos: a native messaging helper for the TweetDL extension.
//
// The browser starts it, sends one message, and it replies once and exits:
//   { "action": "ping" }                  -> { ok, version, access }
//   { "action": "import", "path": "..." } -> adds that file to Photos, then moves it to the Trash
//
// Safety:
// - It asks macOS for "add only" Photos access. With that, macOS doesn't let this app
//   read, change or delete anything already in your library. It can only add.
// - Files go in through PhotoKit, Apple's own API for adding to Photos (the same thing
//   apps use to "Save to Photos"). Photos copies the file into the library itself; this
//   never touches the library's files.
// - The downloaded file is only moved to the Trash (never deleted) and only after Photos
//   confirms the import finished. If anything fails, the file stays where it is.
// - It only accepts files the extension makes: tweet-*.gif / .mp4 / .png, directly in
//   ~/Downloads, saved in the last 15 minutes.

import Foundation
import Photos

let version = "1.0"

// MARK: native messaging framing (4-byte native-endian length + UTF-8 JSON)

func readMessage() -> [String: Any]? {
  let stdin = FileHandle.standardInput
  let header = stdin.readData(ofLength: 4)
  guard header.count == 4 else { return nil }
  let length = header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) }
  guard length > 0, length < 1_000_000 else { return nil }
  let body = stdin.readData(ofLength: Int(length))
  guard body.count == Int(length) else { return nil }
  return (try? JSONSerialization.jsonObject(with: body)) as? [String: Any]
}

func reply(_ message: [String: Any]) -> Never {
  let body = (try? JSONSerialization.data(withJSONObject: message)) ?? Data("{}".utf8)
  var length = UInt32(body.count)
  let out = FileHandle.standardOutput
  out.write(Data(bytes: &length, count: 4))
  out.write(body)
  exit(0)
}

func fail(_ error: String, _ extra: [String: Any] = [:]) -> Never {
  reply(["ok": false, "error": error].merging(extra) { a, _ in a })
}

// MARK: checks

func accessName(_ s: PHAuthorizationStatus) -> String {
  switch s {
  case .authorized: return "allowed"
  case .limited: return "allowed"
  case .denied: return "denied"
  case .restricted: return "restricted"
  case .notDetermined: return "not asked yet"
  @unknown default: return "unknown"
  }
}

// The file the extension just saved, or a reason to leave it alone.
func checkedFile(_ raw: String) -> (URL, PHAssetResourceType) {
  let fm = FileManager.default
  let downloads = fm.homeDirectoryForCurrentUser.appendingPathComponent("Downloads").resolvingSymlinksInPath().standardizedFileURL
  let url = URL(fileURLWithPath: raw).standardizedFileURL
  guard raw.hasPrefix("/"), url.deletingLastPathComponent().resolvingSymlinksInPath().standardizedFileURL.path == downloads.path else {
    fail("Only files saved directly in your Downloads folder are sent to Photos.")
  }
  let name = url.lastPathComponent
  guard let match = name.range(of: #"^tweet-[A-Za-z0-9_-]+( \(\d+\))?\.(gif|mp4|png)$"#, options: .regularExpression), match.lowerBound == name.startIndex else {
    fail("Not a file TweetDL saved (\(name)).")
  }
  guard let attrs = try? fm.attributesOfItem(atPath: url.path) else { fail("Can't read \(name).") }
  guard (attrs[.type] as? FileAttributeType) == .typeRegular else { fail("\(name) isn't a regular file.") }
  guard let size = attrs[.size] as? NSNumber, size.int64Value > 0 else { fail("\(name) is empty.") }
  guard let modified = attrs[.modificationDate] as? Date, Date().timeIntervalSince(modified) < 15 * 60 else {
    fail("\(name) isn't a fresh download, so it was left alone.")
  }
  let type: PHAssetResourceType = url.pathExtension.lowercased() == "mp4" ? .video : .photo
  return (url, type)
}

// MARK: actions

func ping() -> Never {
  reply(["ok": true, "version": version, "access": accessName(PHPhotoLibrary.authorizationStatus(for: .addOnly))])
}

func importFile(_ raw: String) {
  let (url, type) = checkedFile(raw)
  PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
    guard status == .authorized || status == .limited else {
      fail("Photos access is \(accessName(status)). Allow it in System Settings → Privacy & Security → Photos → TweetDL Photos.")
    }
    var localId: String?
    PHPhotoLibrary.shared().performChanges({
      let request = PHAssetCreationRequest.forAsset()
      let options = PHAssetResourceCreationOptions()
      options.originalFilename = url.lastPathComponent
      options.shouldMoveFile = false // Photos makes its own copy; ours stays until it's confirmed
      request.addResource(with: type, fileURL: url, options: options)
      localId = request.placeholderForCreatedAsset?.localIdentifier
    }) { success, error in
      guard success else {
        fail("Photos didn't take it: \(error?.localizedDescription ?? "unknown error"). The file is still in Downloads.")
      }
      // Imported. Now the download can go to the Trash (recoverable, like dragging it there).
      do {
        try FileManager.default.trashItem(at: url, resultingItemURL: nil)
        reply(["ok": true, "imported": true, "trashed": true, "id": localId ?? ""])
      } catch {
        reply(["ok": true, "imported": true, "trashed": false, "error": "Added to Photos, but couldn't move the file to the Trash: \(error.localizedDescription)"])
      }
    }
  }
}

// MARK: main

guard let message = readMessage() else { fail("bad message") }
switch message["action"] as? String {
case "ping":
  ping()
case "import":
  guard let path = message["path"] as? String else { fail("no path") }
  importFile(path)
  // Wait for Photos on the main queue; every path out calls exit().
  DispatchQueue.main.asyncAfter(deadline: .now() + 600) { fail("Timed out waiting for Photos. The file is still in Downloads.") }
  dispatchMain()
default:
  fail("unknown action")
}
