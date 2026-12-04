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
// - After the import, it sets the new item's caption to the post's link by asking Photos
//   over AppleScript (PhotoKit can't set captions). That needs macOS's permission to
//   control Photos, which is broader than add-only: the script could read the library and
//   edit captions, titles, keywords and albums. Photos' scripting can't delete photos.
//   The script here only touches the one item just added, by its ID, and only fills in
//   its caption if it's empty. If the caption step fails, the import still counts.

import AppKit
import Foundation
import Photos

let version = "1.2"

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

// A short record of what happened, for when something goes wrong:
// ~/Library/Logs/TweetDL Photos.log (file names and errors only).
func log(_ line: String) {
  let url = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/TweetDL Photos.log")
  let data = Data("\(ISO8601DateFormatter().string(from: Date())) \(line)\n".utf8)
  if let h = try? FileHandle(forWritingTo: url) {
    h.seekToEndOfFile()
    h.write(data)
    try? h.close()
  } else {
    try? data.write(to: url)
  }
}

let replyLock = NSLock()

// Only the first reply is sent; anything replying after it waits here until exit.
func reply(_ message: [String: Any]) -> Never {
  replyLock.lock()
  log("reply: \(message)")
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
      DispatchQueue.global().async {
        // Imported. Now the download can go to the Trash (recoverable, like dragging it there).
        var result: [String: Any] = ["ok": true, "imported": true, "id": localId ?? ""]
        do {
          try FileManager.default.trashItem(at: url, resultingItemURL: nil)
          result["trashed"] = true
        } catch {
          result["trashed"] = false
          result["error"] = "Added to Photos, but couldn't move the file to the Trash: \(error.localizedDescription)"
        }
        result.merge(captionWithin(150, localId, url.lastPathComponent)) { a, _ in a }
        reply(result)
      }
    }
  }
}

// MARK: caption

// The post's link, from the name the extension gave the file: tweet-<post id>[-n].ext
func postLink(_ fileName: String) -> String? {
  let id = fileName.dropFirst("tweet-".count).prefix { $0.isASCII && $0.isNumber }
  return id.isEmpty ? nil : "https://x.com/i/status/\(id)"
}

// Starts Photos hidden if it isn't running, so a caption doesn't pop its window up.
func startPhotosIfNeeded() {
  let bundleId = "com.apple.Photos"
  guard NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).isEmpty,
        let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else { return }
  let config = NSWorkspace.OpenConfiguration()
  config.activates = false
  config.hides = true
  let started = DispatchSemaphore(value: 0)
  NSWorkspace.shared.openApplication(at: appURL, configuration: config) { _, _ in started.signal() }
  _ = started.wait(timeout: .now() + 30)
}

// NSAppleScript has to run on the main thread, with its run loop going (see main below).
// Returns the script's result as text.
func runAppleScript(_ source: String) -> (ok: Bool, code: Int, message: String) {
  DispatchQueue.main.sync {
    var err: NSDictionary?
    let result = NSAppleScript(source: source)?.executeAndReturnError(&err)
    guard let err else { return (true, 0, result?.stringValue ?? "") }
    return (false, (err[NSAppleScript.errorNumber] as? Int) ?? 0, (err[NSAppleScript.errorMessage] as? String) ?? "unknown error")
  }
}

// Fills in the caption of the item just added, if it's still empty. Never fails the import.
func setCaption(_ localId: String?, _ fileName: String) -> [String: Any] {
  // Both go into the script, so only allow the characters they're made of.
  guard let localId, localId.range(of: #"^[A-Za-z0-9/-]+$"#, options: .regularExpression) != nil,
        let link = postLink(fileName) else { return [:] }
  startPhotosIfNeeded()
  // Sets the caption if it's empty and returns what it is afterwards.
  let script = """
  tell application id "com.apple.Photos"
    with timeout of 20 seconds
      set m to media item id "\(localId)"
      set d to description of m
      if d is missing value or d is "" then
        set description of m to "\(link)"
        set d to description of m
      end if
      if d is missing value then return ""
      return d
    end timeout
  end tell
  """
  // Retry for a while in case Photos is busy or still starting.
  var last = ""
  let deadline = Date().addingTimeInterval(90)
  while Date() < deadline {
    let r = runAppleScript(script)
    if r.code == -1743 || r.code == -1744 {
      log("\(fileName): not allowed to control Photos")
      return ["captioned": false, "captionError": "TweetDL Photos isn't allowed to control Photos. Allow it in System Settings → Privacy & Security → Automation."]
    }
    if r.ok && !r.message.isEmpty { return ["captioned": true] }
    last = r.ok ? "the caption didn't stick" : r.message
    log("\(fileName): caption attempt failed (\(r.code)): \(last)")
    Thread.sleep(forTimeInterval: 3)
  }
  return ["captioned": false, "captionError": last.isEmpty ? "Photos didn't respond in time." : last]
}

// The caption step, but give up after a while so a stuck Photos doesn't hold up the reply.
func captionWithin(_ seconds: Double, _ localId: String?, _ fileName: String) -> [String: Any] {
  let lock = NSLock()
  var result: [String: Any] = ["captioned": false, "captionError": "Photos didn't respond in time."]
  let done = DispatchSemaphore(value: 0)
  DispatchQueue.global().async {
    let r = setCaption(localId, fileName)
    lock.lock(); result = r; lock.unlock()
    done.signal()
  }
  _ = done.wait(timeout: .now() + seconds)
  lock.lock(); defer { lock.unlock() }
  return result
}

// MARK: main

guard let message = readMessage() else { fail("bad message") }
switch message["action"] as? String {
case "ping":
  ping()
case "import":
  guard let path = message["path"] as? String else { fail("no path") }
  importFile(path)
  // Keep the real main thread alive with a run loop until a reply calls exit(). Not
  // dispatchMain(): that lets the main thread exit, and AppleScript needs a main run loop
  // to get Photos' reply. Without one, the caption step randomly hung until it timed out.
  // The timer also keeps the run loop from returning early.
  Timer.scheduledTimer(withTimeInterval: 600, repeats: false) { _ in
    fail("Timed out waiting for Photos. The file is still in Downloads.")
  }
  while true { RunLoop.main.run() }
default:
  fail("unknown action")
}
