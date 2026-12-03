// reticle-hud: what the person at the machine sees of the realm.
//
//   - The HUD is the browser HUD. This program shows the page `hud-web/index.html`, which is the
//     browser HUD itself (`mountNativeHud` in @reticlehq/browser): the mark, the dock, the panels,
//     the settings, the drag and the exit. Its window is only as big as the HUD, and follows it
//     when it opens, closes or is dragged. A window as big as the screen took the mouse
//     everywhere while the mouse was over the HUD, and the realm then read every point of the
//     screen as covered, and refused each action.
//   - The pointer is the same arrow as in a page (presenter-effects.ts draws it from the same
//     outline): a black body with an edge from orange to blue that turns. It is in a window of its
//     own that never takes the mouse, so a click and the realm's check of a point go through it.
//     A ring spreads from its tip when the realm acts. The glow round the application's window is
//     drawn the same way.
//
// The program draws and reports. It never reads an application and never acts on one.
//
// One line of JSON on standard input for each thing to show:
//   {"t":"app","name":"Notes"}
//   {"t":"move","x":120,"y":300,"ms":180}   the middle of the element, in points from the top left
//   {"t":"act","text":"press button \"Save\""}
//   {"t":"effect","text":"2 changes","kind":"ok"}      kind: ok | none | refused
//   {"t":"glow","x":80,"y":80,"w":450,"h":320}   a ring round the window the realm works in
//   {"t":"hide"}                          the pointer goes away
//   {"t":"open"}                          the HUD opens
//   {"t":"turn","state":"ended","tone":"ask","text":"Type the 2FA code"}   the person's turn
// One line on standard output when the person uses the HUD: {"paused":true} or false for the
// pause, {"stopped":true} for End or for "Kill Reticle", {"done":true} at the end of their turn,
// and {"pointer":[x,y]} where the pointer went. After a stop the realm leaves the application.
// The program ends when standard input closes.
import AppKit
import WebKit

func hex(_ value: UInt32, _ alpha: CGFloat = 1) -> NSColor {
  NSColor(
    srgbRed: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
    blue: CGFloat(value & 0xff) / 255, alpha: alpha)
}

/// The design values of the pointer and the glow: the tokens of the browser HUD
/// (`presenter-design-tokens.ts`, --reticle-pointer-*), so the pointer is the same in a page.
enum Token {
  static let text = hex(0xf5f3ef)
  static let brand = hex(0xf0872e)
  static let active = hex(0x3b82f6)
  static let ended = hex(0xef4444)
  static let pointerFill = hex(0x0b0b0c)
  static let pointerEdge: CGFloat = 2.2
  static let pointerTurn = 2.0
  static let radiusLarge: CGFloat = 14
  static let glide = 0.12
  static let ease = CAMediaTimingFunction(controlPoints: 0.22, 1, 0.36, 1)
  static let ripple = 0.45
  static let glowDepth = 22
  static let glowIn = 0.25
  static let glowRest = 1.4
  static let pointerBox: CGFloat = 64
  /// The tip of the arrow, from the top left of its box: the ring spreads from here.
  static let tip = NSPoint(x: 20, y: 20)
  /// Room between the HUD and the edge of the screen when it moves out of the realm's way.
  static let edge: CGFloat = 20
  /// The tip beside the pointer, as the page draws it (pointer-tip.ts): ground, strong border,
  /// radius-md, 13 px medium type, 22 px right of and 24 px below the point of the arrow.
  static let tipGround = hex(0x0b0b0c)
  static let tipBorder = hex(0x3a3941)
  static let tipRadius: CGFloat = 10
  static let tipOffset = NSPoint(x: 22, y: 24)
  static let tipPad = NSSize(width: 10, height: 6)
  static let tipMaxWidth: CGFloat = 340
  static let tipFont: CGFloat = 13
  /// How long a finished step stays beside the pointer before the tip goes.
  static let tipRest = 1.6
}

/// The arrow of a mouse: a black body with an edge that goes from orange to blue, and the colours
/// move round the edge all the time, so a person sees at once which pointer is Reticle's.
final class ArrowView: NSView {
  var ring: CGFloat = 0 { didSet { needsDisplay = true } }
  var ringColor = Token.text
  /// Where the colours of the edge are in their turn, 0 to 1.
  var turn: CGFloat = 0
  var turning: Timer?
  override var isFlipped: Bool { true }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    turning?.invalidate()
    let started = Date()
    turning = Timer.scheduledTimer(withTimeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
      // Drawn again only while the pointer can be seen: a hidden pointer costs nothing.
      guard let self, (self.window?.alphaValue ?? 0) > 0 else { return }
      self.turn = CGFloat(Date().timeIntervalSince(started) / Token.pointerTurn)
        .truncatingRemainder(dividingBy: 1)
      self.needsDisplay = true
    }
  }
  override func draw(_ dirtyRect: NSRect) {
    let tip = Token.tip
    if ring > 0 {
      let reach = 6 + ring * 18
      ringColor.withAlphaComponent(0.55 * (1 - ring)).setStroke()
      let circle = NSBezierPath(
        ovalIn: NSRect(x: tip.x - reach, y: tip.y - reach, width: reach * 2, height: reach * 2))
      circle.lineWidth = 2
      circle.stroke()
    }
    // The outline of a pointer: the tip, down the left edge, the notch, the tail, and back. The
    // same points as POINTER_OUTLINE in presenter-effects.ts.
    let shape: [(CGFloat, CGFloat)] = [
      (0, 0), (0, 21), (5.6, 16), (9.4, 24.6), (13, 23), (9.2, 14.6), (16.4, 14.6),
    ]
    let arrow = NSBezierPath()
    let outline = CGMutablePath()
    for (index, point) in shape.enumerated() {
      let at = NSPoint(x: tip.x + point.0, y: tip.y + point.1)
      if index == 0 {
        arrow.move(to: at)
        outline.move(to: at)
      } else {
        arrow.line(to: at)
        outline.addLine(to: at)
      }
    }
    arrow.close()
    outline.closeSubpath()
    NSGraphicsContext.saveGraphicsState()
    let shadow = NSShadow()
    shadow.shadowColor = NSColor.black.withAlphaComponent(0.45)
    shadow.shadowBlurRadius = 5
    shadow.shadowOffset = NSSize(width: 0, height: -2)
    shadow.set()
    Token.pointerFill.setFill()
    arrow.fill()
    NSGraphicsContext.restoreGraphicsState()
    guard let context = NSGraphicsContext.current?.cgContext,
      let gradient = NSGradient(colors: [Token.brand, Token.active, Token.brand])
    else { return }
    let edge = outline.copy(
      strokingWithWidth: Token.pointerEdge, lineCap: .round, lineJoin: .round, miterLimit: 10)
    NSGraphicsContext.saveGraphicsState()
    context.addPath(edge)
    context.clip()
    gradient.draw(in: arrow.bounds.insetBy(dx: -4, dy: -4), angle: turn * 360)
    NSGraphicsContext.restoreGraphicsState()
  }
}

/// The glow round the window the realm works in, as the glow at the edge of a page in a
/// browser: a thin ring and a soft light inside it, in the colour of the state.
final class GlowView: NSView {
  var color = Token.active { didSet { needsDisplay = true } }
  override func draw(_ dirtyRect: NSRect) {
    let corner = Token.radiusLarge - 4
    for step in 0..<Token.glowDepth {
      let inset = CGFloat(step) + 1
      let part = 1 - CGFloat(step) / CGFloat(Token.glowDepth)
      color.withAlphaComponent(0.26 * part * part).setStroke()
      let ring = NSBezierPath(
        roundedRect: bounds.insetBy(dx: inset, dy: inset), xRadius: corner, yRadius: corner)
      ring.lineWidth = 1
      ring.stroke()
    }
    color.withAlphaComponent(0.7).setStroke()
    let edge = NSBezierPath(
      roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: corner, yRadius: corner)
    edge.lineWidth = 2
    edge.stroke()
  }
}

/// The page, beside this program: `build/reticle-hud` reads `../hud-web/index.html`.
let pagePath: URL = {
  let program = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
  let beside = program.deletingLastPathComponent()
  for candidate in [
    beside.appendingPathComponent("hud-web"),
    beside.deletingLastPathComponent().appendingPathComponent("hud-web"),
  ] where FileManager.default.fileExists(atPath: candidate.appendingPathComponent("index.html").path) {
    return candidate
  }
  return beside.appendingPathComponent("hud-web")
}()

/// The panel's page. A person works in another application while the agent runs, so the panel's
/// window is never the key window when they reach for it: a web view takes no first click in such a
/// window, and a click on Answer, Pause or Stop did nothing at all. This one takes it.
final class PanelWebView: WKWebView {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// The HUD's window can take the keyboard (a setting) without making Reticle the app in front.
final class HudWindow: NSPanel {
  override var canBecomeKey: Bool { true }
  override var canBecomeMain: Bool { false }
}

final class Hud: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
  var hudWindow: HudWindow!
  var web: WKWebView!
  var pointer: NSWindow!
  var glow: NSWindow!
  let arrow = ArrowView()
  let glowView = GlowView()
  var rippling: Timer?
  var glowRest: Timer?
  /// The tip beside the pointer: what the step does, then whether it worked.
  var tip: NSWindow!
  let tipLabel = NSTextField(labelWithString: "")
  var tipRest: Timer?
  /// Messages that came before the page was ready, shown in order when it is.
  var waiting: [String] = []
  var ready = false
  var paused = false
  var stopped = false
  var screen = NSRect.zero
  /// Where the panel may be: the screen without the Dock and the menu bar. The panel's window is a
  /// floating window, which is under the Dock, so a panel at the bottom of the whole screen was
  /// drawn behind the Dock and could not be seen.
  var area = NSRect.zero

  func applicationDidFinishLaunching(_ notification: Notification) {
    screen = NSScreen.main?.frame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    area = NSScreen.main?.visibleFrame ?? screen
    let around: NSWindow.CollectionBehavior = [
      .canJoinAllSpaces, .stationary, .ignoresCycle, .fullScreenAuxiliary,
    ]

    // The HUD: a window the size of the HUD. The page in it is as big as the screen, so the HUD
    // lays itself out, moves and is dragged in screen points; the window shows its part.
    hudWindow = HudWindow(
      contentRect: NSRect(x: screen.maxX - 80, y: screen.minY + 20, width: 76, height: 76),
      styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    hudWindow.level = .floating
    hudWindow.collectionBehavior = around
    hudWindow.isOpaque = false
    hudWindow.backgroundColor = .clear
    hudWindow.hasShadow = false
    hudWindow.hidesOnDeactivate = false
    let content = NSView(frame: NSRect(origin: .zero, size: hudWindow.frame.size))
    hudWindow.contentView = content
    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: "reticle")
    web = PanelWebView(frame: NSRect(origin: .zero, size: area.size), configuration: config)
    web.setValue(false, forKey: "drawsBackground")
    web.navigationDelegate = self
    content.addSubview(web)
    web.loadFileURL(pagePath.appendingPathComponent("index.html"), allowingReadAccessTo: pagePath)

    // The pointer: over every window, and a click goes through it to what is under it.
    pointer = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: Token.pointerBox, height: Token.pointerBox),
      styleMask: .borderless, backing: .buffered, defer: false)
    pointer.isOpaque = false
    pointer.backgroundColor = .clear
    pointer.hasShadow = false
    pointer.ignoresMouseEvents = true
    pointer.level = .screenSaver
    pointer.collectionBehavior = around
    pointer.contentView = arrow
    pointer.alphaValue = 0

    // The tip: its own window over every window, beside the point of the arrow. A click goes through.
    tip = NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
    tip.isOpaque = false
    tip.backgroundColor = .clear
    tip.hasShadow = true
    tip.ignoresMouseEvents = true
    tip.level = .screenSaver
    tip.collectionBehavior = around
    tip.alphaValue = 0
    let tipBox = NSView()
    tipBox.wantsLayer = true
    tipBox.layer?.backgroundColor = Token.tipGround.cgColor
    tipBox.layer?.borderColor = Token.tipBorder.cgColor
    tipBox.layer?.borderWidth = 1
    tipBox.layer?.cornerRadius = Token.tipRadius
    tipLabel.font =
      NSFont(name: "Hanken Grotesk Medium", size: Token.tipFont)
      ?? NSFont.systemFont(ofSize: Token.tipFont, weight: .medium)
    tipLabel.textColor = Token.text
    tipLabel.lineBreakMode = .byTruncatingTail
    tipBox.addSubview(tipLabel)
    tip.contentView = tipBox

    glow = NSWindow(
      contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
    glow.isOpaque = false
    glow.backgroundColor = .clear
    glow.hasShadow = false
    glow.ignoresMouseEvents = true
    glow.level = .floating
    glow.collectionBehavior = around
    glow.contentView = glowView
    glow.alphaValue = 0

    // One line of JSON for each thing to show. Read off the main thread; shown on it.
    Thread.detachNewThread {
      while let line = readLine() {
        DispatchQueue.main.async { self.show(line) }
      }
      DispatchQueue.main.async { NSApp.terminate(nil) }
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    ready = true
    waiting.forEach { toPage($0) }
    waiting.removeAll()
  }

  func toPage(_ json: String) {
    guard ready else {
      waiting.append(json)
      return
    }
    web.evaluateJavaScript("window.reticleNative && window.reticleNative.receive(\(json))")
  }

  func say(_ body: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: body),
      let line = String(data: data, encoding: .utf8)
    else { return }
    print(line)
    fflush(stdout)
  }

  /// A ring that spreads from the tip of the pointer, once.
  func ripple(_ color: NSColor) {
    rippling?.invalidate()
    arrow.ringColor = color
    let started = Date()
    rippling = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { timer in
      let part = CGFloat(Date().timeIntervalSince(started) / Token.ripple)
      self.arrow.ring = part >= 1 ? 0 : max(part, 0.01)
      if part >= 1 { timer.invalidate() }
    }
  }

  /// Where the tip goes for the pointer at `frame`: beside the point of the arrow.
  func tipFrame(for frame: NSRect) -> NSRect {
    let size = tipLabel.fittingSize
    let width = min(size.width + 2 * Token.tipPad.width, Token.tipMaxWidth)
    let height = size.height + 2 * Token.tipPad.height
    let point = NSPoint(x: frame.minX + Token.tip.x, y: frame.maxY - Token.tip.y)
    return NSRect(
      x: point.x + Token.tipOffset.x, y: point.y - Token.tipOffset.y - height, width: width,
      height: height)
  }

  /// Say what the step does beside the pointer. It stays until the step is done.
  func showTip(_ text: String) {
    guard !text.isEmpty, pointer.alphaValue > 0 else { return }
    tipRest?.invalidate()
    tipLabel.stringValue = text
    let frame = tipFrame(for: pointer.frame)
    tip.setFrame(frame, display: true)
    tipLabel.frame = NSRect(
      x: Token.tipPad.width, y: Token.tipPad.height,
      width: frame.width - 2 * Token.tipPad.width, height: frame.height - 2 * Token.tipPad.height)
    tip.orderFrontRegardless()
    tip.animator().alphaValue = 1
  }

  /// The step is done: say so for a moment, then the tip goes.
  func endTip(_ mark: String) {
    guard tip.alphaValue > 0 else { return }
    showTip("\(mark) \(tipLabel.stringValue)")
    tipRest = Timer.scheduledTimer(withTimeInterval: Token.tipRest, repeats: false) { _ in
      self.hideTip()
    }
  }

  func hideTip() {
    tipRest?.invalidate()
    NSAnimationContext.runAnimationGroup { fade in
      fade.duration = Token.glowIn
      tip.animator().alphaValue = 0
    }
  }

  func show(_ line: String) {
    // Only JSON objects are shown, and as data: a line that does not parse is dropped.
    guard let data = line.data(using: .utf8),
      let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    else { return }
    switch message["t"] as? String {
    case "app":
      toPage(line)
      hudWindow.orderFrontRegardless()
      // While computer use is live, its pointer is on the desktop: it comes at the join, where
      // the person's own pointer is, and it stays between actions until End.
      if pointer.alphaValue == 0, !stopped {
        let at = NSEvent.mouseLocation
        pointer.setFrameOrigin(
          NSPoint(x: at.x - Token.tip.x, y: at.y - (Token.pointerBox - Token.tip.y)))
        pointer.orderFrontRegardless()
        pointer.animator().alphaValue = 1
      }
    case "move":
      guard let x = message["x"] as? Double, let y = message["y"] as? Double else { return }
      // The realm gives points from the top left. AppKit counts from the bottom left.
      let target = NSPoint(x: x, y: screen.maxY - y)
      // The HUD must not lie over what the realm acts on: the realm presses only what a person
      // could press, and it would refuse a control under the HUD. So the HUD goes to the other
      // side of the screen when the target is under it.
      if hudWindow.frame.contains(target) {
        let corner = hudWindow.frame.midX > screen.midX ? "bottom-left" : "bottom-right"
        toPage("{\"t\":\"corner\",\"corner\":\"\(corner)\"}")
      }
      let to = NSPoint(x: target.x - Token.tip.x, y: target.y - (Token.pointerBox - Token.tip.y))
      pointer.orderFrontRegardless()
      NSAnimationContext.runAnimationGroup { move in
        // The realm says how long the way takes, and waits for it before it acts.
        let glide = (message["ms"] as? Double).map { $0 / 1000 } ?? Token.glide
        move.duration = pointer.alphaValue > 0 ? glide : 0
        move.timingFunction = Token.ease
        // The frame, not the origin: AppKit animates the frame of a window, and an animated
        // setFrameOrigin does nothing.
        pointer.animator().setFrame(NSRect(origin: to, size: pointer.frame.size), display: true)
        pointer.animator().alphaValue = 1
        // The tip goes with the pointer.
        if tip.alphaValue > 0 {
          tip.animator().setFrame(
            tipFrame(for: NSRect(origin: to, size: pointer.frame.size)), display: true)
        }
      }
      say(["pointer": [x, y]])
    case "glow":
      guard !paused, !stopped, let x = message["x"] as? Double, let y = message["y"] as? Double,
        let w = message["w"] as? Double, let h = message["h"] as? Double
      else { return }
      glow.setFrame(NSRect(x: x, y: screen.maxY - y - h, width: w, height: h), display: true)
      glowView.color = Token.active
      glow.orderFrontRegardless()
      NSAnimationContext.runAnimationGroup { fade in
        fade.duration = Token.glowIn
        glow.animator().alphaValue = 1
      }
      glowRest?.invalidate()
    case "act":
      toPage(line)
      guard !paused, !stopped else { return }
      ripple(Token.text)
      showTip(message["text"] as? String ?? "")
    case "effect":
      toPage(line)
      let refused = message["kind"] as? String == "refused"
      if refused { ripple(Token.ended) }
      endTip(refused ? "✗" : "✓")
      // The glow says what the action did, and then goes: it lies over the person's application.
      glowView.color = refused ? Token.ended : Token.active
      glowRest?.invalidate()
      glowRest = Timer.scheduledTimer(withTimeInterval: Token.glowRest, repeats: false) { _ in
        NSAnimationContext.runAnimationGroup { fade in
          fade.duration = Token.glowIn * 2
          self.glow.animator().alphaValue = 0
        }
      }
    case "hide":
      pointer.animator().alphaValue = 0
      hideTip()
    case "event":
      // The panel alone (`--panel`) joins no application, so no "app" line brings its window:
      // a run's first event from any realm does.
      toPage(line)
      if !hudWindow.isVisible { hudWindow.orderFrontRegardless() }
    default:
      toPage(line)
    }
  }

  /// The page tells what the person did, and where the HUD is.
  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard let body = message.body as? [String: Any] else { return }
    if let box = body["box"] as? [Double], box.count == 4 {
      place(box)
      return
    }
    if let pause = body["paused"] as? Bool {
      paused = pause
      if pause { hideTip() }
    }
    if body["stopped"] as? Bool == true {
      stopped = true
      hideTip()
      pointer.animator().alphaValue = 0
      glow.animator().alphaValue = 0
    }
    say(body)
  }

  /// The window round the HUD's box (x, y, width, height in page points from the top left). The
  /// page is as big as the screen and stays where it is on the screen, so it moves the other way.
  func place(_ box: [Double]) {
    let (x, y, w, h) = (CGFloat(box[0]), CGFloat(box[1]), CGFloat(box[2]), CGFloat(box[3]))
    hudWindow.setFrame(
      NSRect(x: area.minX + x, y: area.maxY - y - h, width: w, height: h), display: true)
    web.setFrameOrigin(NSPoint(x: -x, y: -(area.height - y - h)))
    // WebKit learns where its view is in the window from a change of size, not of origin. The
    // size here never changes, so after the panel grew or moved, a click was hit-tested at the old
    // place: a person chose "Bold" and the agent was told "Bold and larger". A change of size by
    // one point and back makes WebKit read the place again. Nothing is drawn differently.
    let size = web.frame.size
    web.setFrameSize(NSSize(width: size.width, height: size.height + 1))
    web.setFrameSize(size)
  }
}

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
let hud = Hud()
application.delegate = hud
application.run()
