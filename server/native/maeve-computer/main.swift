// maeve-computer — the native helper behind Maeve's `computer` MCP server (SPEC §4.23 "Control my computer").
// One subcommand per call, JSON on stdout (`{"error", "code"}` + exit 1 on failure). Coordinates are in SCREENSHOT space
// (the PNG `screenshot` returns, longest side ≤ 1456 px); this helper maps them back to screen points of the main display.
// Built by scripts/install.sh: swiftc -O main.swift -o ~/Maeve/bin/maeve-computer
//
//   screenshot <out.png>         PNG of the main display → {path, width, height, scale, display}
//   click|double_click|right_click <x> <y>    move <x> <y>    drag <x1> <y1> <x2> <y2>    scroll <dx> <dy> [<x> <y>]
//   type <text>                  unicode keystrokes ("\n" = Return, "\t" = Tab)
//   paste <text>                 through the clipboard (⌘V), then the owner's clipboard is put back unless they copied something meanwhile
//   key <combo>                  e.g. cmd+shift+t, return, escape, ctrl+alt+left
//   cursor_position | frontmost_app | list_windows | permissions | state (owner idle seconds, seconds since the last left click, frontmost app)
//   map <x> <y>                  the screen point an action at (x, y) would hit (no event; MAEVE_COMPUTER_DISPLAY=WxH fakes the display)
//   --points                     after the subcommand: x/y are global screen POINTS (any display), not screenshot pixels (SPEC §4.24 iPhone)
//   drag x1 y1 x2 y2 [ms]        optional duration (50–5000 ms, default ≈ 240)
//
// SPEC §4.24 iPhone Mirroring (an app's window, not the main display):
//   window <bundle_id>           {running, hidden, front, window: {id, x, y, width, height, title, onscreen} | null, texts: [AX strings] | null}
//   window_shot <id> <out.png> [top right bottom left]   PNG of that window only, cropped by the inset (points), longest side ≤ 1456 px
//                                → {path, width, height, factor, frame, window_id, uniform}
//   analyze <png>                {width, height, uniform}: share of the most common colour (≈1 = a blank/status screen)
//   activate <bundle_id>         bring a running app to the front → {front, app}
//   menu <bundle_id>             the app's menu bar items with their shortcuts (AX) → {items: [{menu, title, shortcut}]}
//   menu_press <bundle_id> <title>   AXPress that menu item (its own shortcut as fallback) → {pressed, menu, shortcut, via}
//
// Permissions: posting events needs Accessibility, screenshots and window titles need Screen Recording — both granted by macOS
// to the process that RUNS Maeve Core (bun, the terminal that started it, or launchd's bun), never to this file alone.
import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

let maxSide = 1456.0
/// Window titles of the Mac app's own overlays (capsule, glowing edge, notch panel): never part of what Maeve sees.
let overlayTitles: Set<String> = ["Maeve control capsule", "Maeve control glow", "Maeve command bar", "Maeve pointer"]

func emit(_ obj: [String: Any]) -> Never {
    let data = (try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys])) ?? Data("{\"error\":\"unencodable output\"}".utf8)
    FileHandle.standardOutput.write(data + Data("\n".utf8))
    exit(obj["error"] == nil ? 0 : 1)
}
func fail(_ code: String, _ message: String) -> Never { emit(["error": message, "code": code]) }

// ───────────── geometry ─────────────
func displaySize() -> CGSize {
    if let fake = ProcessInfo.processInfo.environment["MAEVE_COMPUTER_DISPLAY"] {
        let p = fake.split(separator: "x").compactMap { Double($0) }
        if p.count == 2 { return CGSize(width: p[0], height: p[1]) }
    }
    return CGDisplayBounds(CGMainDisplayID()).size
}
/// Screenshot pixels per screen point (≤ 1): the longest side of the screenshot is at most 1456.
func factor(_ s: CGSize) -> Double { min(1, maxSide / max(s.width, s.height)) }
func shotSize(_ s: CGSize) -> (Int, Int) { let f = factor(s); return (Int((s.width * f).rounded()), Int((s.height * f).rounded())) }
/// Screenshot coordinates → global screen points (main display origin is 0,0). Out of range is an error, never clamped silently.
var pointsMode = false
func onSomeDisplay(_ p: CGPoint) -> Bool {
    if ProcessInfo.processInfo.environment["MAEVE_COMPUTER_DISPLAY"] != nil { return CGRect(origin: .zero, size: displaySize()).contains(p) }
    var ids = [CGDirectDisplayID](repeating: 0, count: 16)
    var n: UInt32 = 0
    CGGetActiveDisplayList(16, &ids, &n)
    return ids.prefix(Int(n)).contains { CGDisplayBounds($0).contains(p) }
}
func toPoint(_ x: Double, _ y: Double) -> CGPoint {
    if pointsMode {
        let p = CGPoint(x: x, y: y)
        guard onSomeDisplay(p) else { fail("out_of_bounds", "(\(x), \(y)) is not on any display") }
        return p
    }
    let s = displaySize()
    let (w, h) = shotSize(s)
    guard x >= 0, y >= 0, x <= Double(w), y <= Double(h) else { fail("out_of_bounds", "(\(x), \(y)) is outside the screenshot (\(w)×\(h))") }
    let f = factor(s)
    return CGPoint(x: min(x / f, s.width - 1), y: min(y / f, s.height - 1))
}
func toShot(_ p: CGPoint) -> [String: Double] { let f = factor(displaySize()); return ["x": (p.x * f).rounded(), "y": (p.y * f).rounded()] }

// ───────────── apps and windows ─────────────
func windowList() -> [[String: Any]] {
    (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [])
        .filter { ($0[kCGWindowLayer as String] as? Int) == 0 && !overlayTitles.contains($0[kCGWindowName as String] as? String ?? "") }
}
func frontApp() -> [String: Any] {
    guard let app = NSWorkspace.shared.frontmostApplication else { return ["name": NSNull(), "bundle_id": NSNull(), "pid": NSNull(), "title": NSNull()] }
    let title = windowList().filter { ($0[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier }
        .compactMap { $0[kCGWindowName as String] as? String }.first { !$0.isEmpty }
    return ["name": app.localizedName ?? NSNull(), "bundle_id": app.bundleIdentifier ?? NSNull(), "pid": Int(app.processIdentifier), "title": title ?? NSNull()]
}
/// Seconds since the last keyboard/mouse input of anyone (the owner's hands or this helper's own events).
func idleSeconds() -> Double {
    let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .leftMouseDragged, .keyDown, .flagsChanged, .scrollWheel]
    return types.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? 1e9
}

// ───────────── events ─────────────
func needAccessibility() { if !AXIsProcessTrusted() { fail("accessibility_denied", "macOS has not given Accessibility permission to the process running Maeve Core, so Maeve cannot use the mouse or keyboard.") } }
let source = CGEventSource(stateID: .hidSystemState)
func post(_ e: CGEvent?) { e?.post(tap: .cghidEventTap); usleep(12_000) }
func mouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton = .left, clicks: Int64 = 1) {
    let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button)
    e?.setIntegerValueField(.mouseEventClickState, value: clicks)
    post(e)
}
func click(_ p: CGPoint, button: CGMouseButton, count: Int64) {
    mouse(.mouseMoved, p)
    usleep(40_000)
    let (down, up): (CGEventType, CGEventType) = button == .right ? (.rightMouseDown, .rightMouseUp) : (.leftMouseDown, .leftMouseUp)
    for n in 1...count { mouse(down, p, button, clicks: n); mouse(up, p, button, clicks: n) }
}
let keyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33,
    "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
    "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "esc": 53, "forwarddelete": 117,
    "left": 123, "right": 124, "down": 125, "up": 126, "home": 115, "end": 119, "pageup": 116, "pagedown": 121,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
]
let modifiers: [String: CGEventFlags] = [
    "cmd": .maskCommand, "command": .maskCommand, "shift": .maskShift, "ctrl": .maskControl, "control": .maskControl,
    "alt": .maskAlternate, "option": .maskAlternate, "opt": .maskAlternate, "fn": .maskSecondaryFn,
]
func pressKey(_ code: CGKeyCode, _ flags: CGEventFlags = []) {
    for down in [true, false] {
        let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
        e?.flags = flags
        post(e)
    }
}
func typeText(_ text: String) {
    for ch in text {
        if ch == "\n" || ch == "\r\n" { pressKey(36); continue }
        if ch == "\t" { pressKey(48); continue }
        var units = Array(String(ch).utf16)
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
            e?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
            post(e)
        }
    }
}

// ───────────── screenshot (ScreenCaptureKit) ─────────────
func screenshot(_ path: String) async {
    guard CGPreflightScreenCaptureAccess() else { fail("screen_recording_denied", "macOS has not given Screen Recording permission to the process running Maeve Core, so Maeve cannot see the screen.") }
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else { fail("no_display", "no display to capture") }
        let hide = content.windows.filter { overlayTitles.contains($0.title ?? "") }
        let size = CGSize(width: display.width, height: display.height)
        let (w, h) = shotSize(size)
        let cfg = SCStreamConfiguration()
        cfg.width = w
        cfg.height = h
        cfg.showsCursor = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: display, excludingWindows: hide), configuration: cfg)
        guard let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil) else { fail("write_failed", "cannot write \(path)") }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else { fail("write_failed", "cannot write \(path)") }
        emit(["path": path, "width": w, "height": h, "scale": factor(size), "display": ["width": size.width, "height": size.height], "app": frontApp()])
    } catch {
        fail("capture_failed", "screen capture failed: \(error.localizedDescription)")
    }
}

// ───────────── one app's window, AX texts and menus (SPEC §4.24 iPhone Mirroring) ─────────────
func runningApp(_ bundle: String) -> NSRunningApplication? { NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first }
func boundsOf(_ w: [String: Any]) -> [String: Double] { w[kCGWindowBounds as String] as? [String: Double] ?? [:] }
/// The app's largest normal window that is on screen; only when none is, its largest hidden one (so a minimised / other-Space
/// window is reported as `onscreen: false`). On-screen first: iPhone Mirroring keeps a hidden "Welcome" window that is larger
/// than the phone window, and picking by size alone found that one and never the phone.
func appWindow(_ pid: pid_t) -> [String: Any]? {
    let all = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let area = { (w: [String: Any]) -> Double in let b = boundsOf(w); return (b["Width"] ?? 0) * (b["Height"] ?? 0) }
    let mine = all.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 && area($0) > 400 }
    let shown = mine.filter { ($0[kCGWindowIsOnscreen as String] as? Bool) ?? false }
    guard let w = (shown.isEmpty ? mine : shown).max(by: { area($0) < area($1) }) else { return nil }
    let b = boundsOf(w)
    return ["id": w[kCGWindowNumber as String] as? Int ?? 0, "x": b["X"] ?? 0, "y": b["Y"] ?? 0, "width": b["Width"] ?? 0, "height": b["Height"] ?? 0,
            "title": w[kCGWindowName as String] as? String ?? NSNull(), "onscreen": (w[kCGWindowIsOnscreen as String] as? Bool) ?? false]
}
func axAttr(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, name as CFString, &v) == .success ? v : nil
}
func axApp(_ pid: pid_t) -> AXUIElement { let a = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(a, 1.5); return a }
/// Visible strings of the app's windows (status screens such as "iPhone in Use"); nil without Accessibility.
func axTexts(_ pid: pid_t, limit: Int = 60) -> [String]? {
    guard AXIsProcessTrusted() else { return nil }
    var out: [String] = []
    func walk(_ e: AXUIElement, _ depth: Int) {
        guard depth < 10, out.count < limit else { return }
        for a in [kAXValueAttribute, kAXTitleAttribute, kAXDescriptionAttribute] {
            if let s = axAttr(e, a) as? String, !s.isEmpty, !out.contains(s) { out.append(s) }
        }
        for c in (axAttr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [] { walk(c, depth + 1) }
    }
    for w in (axAttr(axApp(pid), kAXWindowsAttribute) as? [AXUIElement]) ?? [] { walk(w, 0) }
    return out
}
/// AXMenuItemCmdModifiers: bit 0 shift, 1 option, 2 control, 3 = no command key.
func shortcut(_ char: String?, _ mods: Int) -> String? {
    guard let char, !char.isEmpty else { return nil }
    var p: [String] = []
    if mods & 4 != 0 { p.append("ctrl") }
    if mods & 2 != 0 { p.append("alt") }
    if mods & 1 != 0 { p.append("shift") }
    if mods & 8 == 0 { p.append("cmd") }
    return (p + [char.lowercased()]).joined(separator: "+")
}
struct MenuItem { let element: AXUIElement; let menu: String; let title: String; let shortcut: String? }
func menuItems(_ pid: pid_t) -> [MenuItem] {
    guard let bar = axAttr(axApp(pid), kAXMenuBarAttribute) else { return [] }
    var out: [MenuItem] = []
    func walk(_ e: AXUIElement, _ menu: String, _ depth: Int) {
        guard depth < 4 else { return }
        for c in (axAttr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [] {
            let title = axAttr(c, kAXTitleAttribute) as? String ?? ""
            if (axAttr(c, kAXRoleAttribute) as? String) == kAXMenuItemRole, !title.isEmpty {
                out.append(MenuItem(element: c, menu: menu, title: title, shortcut: shortcut(axAttr(c, kAXMenuItemCmdCharAttribute) as? String, axAttr(c, kAXMenuItemCmdModifiersAttribute) as? Int ?? 0)))
            }
            walk(c, (axAttr(c, kAXRoleAttribute) as? String) == kAXMenuBarItemRole ? title : menu, depth + 1)
        }
    }
    walk(bar as! AXUIElement, "", 0)
    return out
}
func pressCombo(_ combo: String) -> Bool {
    let parts = combo.split(separator: "+").map(String.init)
    guard let last = parts.last, let code = keyCodes[last] else { return false }
    var flags: CGEventFlags = []
    for m in parts.dropLast() { if let f = modifiers[m] { flags.insert(f) } }
    pressKey(code, flags)
    return true
}
/// Share of the most common colour (4 bits per channel) in a 48×96 thumbnail: ≈1 for a blank or single-colour status screen.
func uniformity(_ image: CGImage) -> Double {
    let (w, h) = (48, 96)
    var px = [UInt8](repeating: 0, count: w * h * 4)
    guard let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 0 }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    var counts: [Int: Int] = [:]
    for i in stride(from: 0, to: px.count, by: 4) { counts[Int(px[i] >> 4) << 8 | Int(px[i + 1] >> 4) << 4 | Int(px[i + 2] >> 4), default: 0] += 1 }
    return (Double(counts.values.max() ?? 0) / Double(w * h) * 1000).rounded() / 1000
}
func writePNG(_ image: CGImage, _ path: String) {
    guard let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil) else { fail("write_failed", "cannot write \(path)") }
    CGImageDestinationAddImage(dest, image, nil)
    guard CGImageDestinationFinalize(dest) else { fail("write_failed", "cannot write \(path)") }
}
/// One window only (other windows, overlays and the desktop never appear), cropped by `inset` points: [top, right, bottom, left].
func windowShot(_ id: CGWindowID, _ path: String, _ inset: [Double]) async {
    // a command-line tool has no window-server connection until something asks for one; without it ScreenCaptureKit aborts
    // the process ("CGS_REQUIRE_INIT") instead of capturing
    _ = CGMainDisplayID()
    guard CGPreflightScreenCaptureAccess() else { fail("screen_recording_denied", "macOS has not given Screen Recording permission to the process running Maeve Core, so Maeve cannot see the screen.") }
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let win = content.windows.first(where: { $0.windowID == id }) else { fail("window_gone", "that window is not on screen any more") }
        let f = win.frame
        let src = CGRect(x: inset[3], y: inset[0], width: f.width - inset[1] - inset[3], height: f.height - inset[0] - inset[2])
        guard src.width > 20, src.height > 20 else { fail("bad_args", "the inset leaves nothing of the \(f.width)×\(f.height) window") }
        let k = min(2, maxSide / max(src.width, src.height))
        let cfg = SCStreamConfiguration()
        cfg.sourceRect = src
        cfg.width = Int((src.width * k).rounded())
        cfg.height = Int((src.height * k).rounded())
        cfg.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: win), configuration: cfg)
        writePNG(image, path)
        emit(["path": path, "width": cfg.width, "height": cfg.height, "factor": k, "window_id": Int(id), "uniform": uniformity(image),
              "frame": ["x": f.origin.x, "y": f.origin.y, "width": f.width, "height": f.height]])
    } catch {
        fail("capture_failed", "window capture failed: \(error.localizedDescription)")
    }
}

// ───────────── main ─────────────
var args = Array(CommandLine.arguments.dropFirst())
let cmd = args.isEmpty ? "" : args.removeFirst()
if args.first == "--points" { pointsMode = true; args.removeFirst() }
func num(_ i: Int) -> Double {
    guard i < args.count, let v = Double(args[i]), v.isFinite else { fail("bad_args", "\(cmd): argument \(i + 1) must be a number") }
    return v
}
let done: () -> Never = { emit(["ok": true, "app": frontApp()]) }

switch cmd {
case "screenshot":
    guard let path = args.first else { fail("bad_args", "screenshot <out.png>") }
    await screenshot(path)
case "click", "double_click", "right_click":
    let p = toPoint(num(0), num(1))
    needAccessibility()
    click(p, button: cmd == "right_click" ? .right : .left, count: cmd == "double_click" ? 2 : 1)
    done()
case "move":
    let p = toPoint(num(0), num(1))
    needAccessibility()
    mouse(.mouseMoved, p)
    done()
case "drag":
    let a = toPoint(num(0), num(1)), b = toPoint(num(2), num(3))
    let pause = args.count >= 5 ? UInt32(max(0, min(5000, max(50, num(4))) / 20 - 12) * 1000) : 0   // post() already waits 12 ms per step
    needAccessibility()
    mouse(.mouseMoved, a)
    mouse(.leftMouseDown, a)
    for i in 1...20 { let t = Double(i) / 20; mouse(.leftMouseDragged, CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)); usleep(pause) }
    mouse(.leftMouseUp, b)
    done()
case "scroll":
    // dy > 0 scrolls down (content moves up), dx > 0 scrolls right; in lines
    let (dx, dy) = (num(0), num(1))
    let at = args.count >= 4 ? toPoint(num(2), num(3)) : nil
    needAccessibility()
    if let at { mouse(.mouseMoved, at) }
    post(CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: Int32(-dy.rounded()), wheel2: Int32(-dx.rounded()), wheel3: 0))
    done()
case "type":
    guard let text = args.first, !text.isEmpty else { fail("bad_args", "type <text>") }
    needAccessibility()
    typeText(text)
    done()
case "paste":
    guard let text = args.first, !text.isEmpty else { fail("bad_args", "paste <text>") }
    needAccessibility()
    let pb = NSPasteboard.general
    let saved = (pb.pasteboardItems ?? []).map { item in item.types.compactMap { t in item.data(forType: t).map { (t, $0) } } }
    pb.clearContents()
    pb.setString(text, forType: .string)
    let ours = pb.changeCount
    pressKey(keyCodes["v"]!, .maskCommand)
    usleep(800_000)   // the app reads the clipboard after the keystroke (Electron apps a beat later)
    if pb.changeCount == ours {
        pb.clearContents()
        pb.writeObjects(saved.map { pairs -> NSPasteboardItem in let item = NSPasteboardItem(); for (t, d) in pairs { item.setData(d, forType: t) }; return item })
    }
    done()
case "key":
    let parts = (args.first ?? "").lowercased().split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }
    guard let last = parts.last, let code = keyCodes[last] else { fail("bad_args", "unknown key in \"\(args.first ?? "")\"") }
    var flags: CGEventFlags = []
    for m in parts.dropLast() { guard let f = modifiers[m] else { fail("bad_args", "unknown modifier \"\(m)\"") }; flags.insert(f) }
    needAccessibility()
    pressKey(code, flags)
    done()
case "cursor_position":
    emit(toShot(CGEvent(source: nil)?.location ?? .zero))
case "frontmost_app":
    emit(frontApp())
case "list_windows":
    let f = factor(displaySize())
    emit(["windows": windowList().prefix(40).map { w -> [String: Any] in
        let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
        return ["app": w[kCGWindowOwnerName as String] ?? NSNull(), "title": w[kCGWindowName as String] ?? NSNull(), "pid": w[kCGWindowOwnerPID as String] ?? NSNull(),
                "x": ((b["X"] ?? 0) * f).rounded(), "y": ((b["Y"] ?? 0) * f).rounded(), "width": ((b["Width"] ?? 0) * f).rounded(), "height": ((b["Height"] ?? 0) * f).rounded()]
    }])
case "permissions":
    emit(["accessibility": AXIsProcessTrusted(), "screen_recording": CGPreflightScreenCaptureAccess()])
case "request":
    // Asks macOS for both permissions: it shows its own prompts and adds the program that runs Maeve Core to the two lists
    // in System Settings, so the owner only turns the switch on (the file picker there cannot reach a hidden folder like ~/.bun).
    let ax = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    let screen = CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
    emit(["accessibility": ax, "screen_recording": screen])
case "state":
    emit(["idle_s": idleSeconds(), "click_s": CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .leftMouseDown), "app": frontApp()])
case "map":
    let p = toPoint(num(0), num(1))
    let (w, h) = shotSize(displaySize())
    emit(["x": p.x, "y": p.y, "scale": factor(displaySize()), "width": w, "height": h])
case "window":
    guard let bundle = args.first else { fail("bad_args", "window <bundle_id>") }
    guard let app = runningApp(bundle) else { emit(["running": false, "hidden": false, "front": false, "window": NSNull(), "texts": NSNull()]) }
    emit(["running": true, "hidden": app.isHidden, "front": app.isActive, "window": appWindow(app.processIdentifier) ?? NSNull(), "texts": axTexts(app.processIdentifier) ?? NSNull()])
case "window_shot":
    guard args.count >= 2, let id = UInt32(args[0]) else { fail("bad_args", "window_shot <window_id> <out.png> [top right bottom left]") }
    await windowShot(CGWindowID(id), args[1], args.count >= 6 ? (2...5).map { max(0, num($0)) } : [0, 0, 0, 0])
case "analyze":
    guard let path = args.first, let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil), let image = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("bad_args", "analyze <png>: unreadable image") }
    emit(["width": image.width, "height": image.height, "uniform": uniformity(image)])
case "activate":
    guard let bundle = args.first, let app = runningApp(bundle) else { fail("not_running", "\(args.first ?? "that app") is not running") }
    app.activate()
    for _ in 0..<20 where !app.isActive { usleep(50_000) }
    emit(["front": app.isActive, "app": frontApp()])
case "menu":
    guard let bundle = args.first, let app = runningApp(bundle) else { fail("not_running", "\(args.first ?? "that app") is not running") }
    needAccessibility()
    emit(["items": menuItems(app.processIdentifier).map { ["menu": $0.menu, "title": $0.title, "shortcut": $0.shortcut ?? NSNull()] as [String: Any] }])
case "menu_press":
    guard args.count >= 2, let app = runningApp(args[0]) else { fail("not_running", "\(args.first ?? "that app") is not running") }
    needAccessibility()
    let items = menuItems(app.processIdentifier)
    guard let item = items.first(where: { $0.title.caseInsensitiveCompare(args[1]) == .orderedSame }) else {
        fail("no_menu_item", "no menu item \"\(args[1])\"; the menus have: \(items.map(\.title).joined(separator: ", "))")
    }
    var via = "ax"
    if AXUIElementPerformAction(item.element, kAXPressAction as CFString) != .success {
        guard let combo = item.shortcut else { fail("press_failed", "\"\(item.title)\" could not be pressed and has no shortcut") }
        app.activate()
        usleep(200_000)
        guard pressCombo(combo) else { fail("press_failed", "unknown shortcut \(combo)") }
        via = "key"
    }
    emit(["pressed": item.title, "menu": item.menu, "shortcut": item.shortcut ?? NSNull(), "via": via, "app": frontApp()])
default:
    fail("bad_args", "unknown subcommand \"\(cmd)\"")
}
