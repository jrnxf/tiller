import ExpoModulesCore
import TillerVault
import WebKit

/// A web page of a machine, signed in. The credential goes from the Keychain
/// into the cookie store here, so no JavaScript has it: not the one of the app
/// and not the one of the page. The page gets no bridge. The app only sees
/// the address, and what did not load.
final class PageView: ExpoView {
  /// The page takes longer than this only when the machine does not answer.
  private static let longest: TimeInterval = 15
  /// iOS ends the process of a page to free memory. A page that ends more
  /// often than this in a minute is too much for the phone.
  private static let mostEnds = 3

  var runner = ""
  var path = ""
  var agent = ""

  let onPlace = EventDispatcher()
  let onReady = EventDispatcher()
  let onFail = EventDispatcher()
  let onLink = EventDispatcher()

  private var web: WKWebView?
  private var rule: PageRule?
  private var start: URL?
  private var watches: [NSKeyValueObservation] = []
  private var told: (String, Bool)?
  private var ends: [Date] = []
  /// The process ended while the app was not in front. iOS would end it again.
  private var isDead = false
  /// The height of the page that the keyboard is over.
  private var covered: CGFloat = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    NotificationCenter.default.addObserver(
      self, selector: #selector(wake), name: UIApplication.didBecomeActiveNotification, object: nil)
    NotificationCenter.default.addObserver(
      self, selector: #selector(keyboardMoves), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    web?.frame = bounds.inset(by: UIEdgeInsets(top: 0, left: 0, bottom: covered, right: 0))
  }

  /// The page ends where the keyboard begins. WebKit alone only moves the line
  /// that the owner types into view, and the keyboard covers the buttons below.
  @objc private func keyboardMoves(_ note: Notification) {
    guard let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
    if let screen = window?.screen {
      covered = min(max(0, bounds.maxY - convert(end, from: screen.coordinateSpace).minY), bounds.height)
    } else {
      covered = 0
    }
    // In one step: with the animation of the keyboard, WebKit moves the whole
    // page down first.
    UIView.performWithoutAnimation {
      setNeedsLayout()
      layoutIfNeeded()
    }
  }

  /// Each view opens one page. Another page is another view.
  func open() {
    guard web == nil, !runner.isEmpty, path.hasPrefix("/"), !agent.isEmpty else { return }
    guard
      let machine = Vault.machine(runner),
      let credential = machine.credential,
      let origin = URL(string: machine.url),
      let rule = PageRule(origin: origin),
      let cookie = PageStore.cookie(credential, for: origin),
      let url = URL(string: machine.url + path),
      rule.isOwn(url)
    else {
      // The screen hears an event only after the view is in it.
      return DispatchQueue.main.async { [weak self] in self?.onFail() }
    }
    self.rule = rule
    start = url

    let store = PageStore.of(runner)
    let web = makeWeb(store)
    self.web = web
    addSubview(web)
    Task { [weak self, runner] in
      await PageStore.cleared(runner)
      await store.httpCookieStore.setCookie(cookie)
      self?.load(url)
    }
  }

  private func makeWeb(_ store: WKWebsiteDataStore) -> WKWebView {
    let settings = WKWebViewConfiguration()
    settings.websiteDataStore = store
    settings.applicationNameForUserAgent = agent
    // It would send the addresses of the page to Apple.
    settings.preferences.isFraudulentWebsiteWarningEnabled = false
    let web = WKWebView(frame: bounds, configuration: settings)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = true
    // The preview of a long press would load an address with no question.
    web.allowsLinkPreview = false
    // The screen shows its color until the page draws. No white frame comes.
    web.isOpaque = false
    web.backgroundColor = .clear
    web.scrollView.backgroundColor = .clear
    // The page scrolls inside itself, so the page as a whole does not move.
    web.scrollView.bounces = false
    // The page fills the screen and keeps its own space for the home indicator.
    // Without this, that strip is empty, and white during a swipe back.
    web.scrollView.contentInsetAdjustmentBehavior = .never
    #if DEBUG
      web.isInspectable = true
    #endif
    watches = [
      web.observe(\.url) { [weak self] _, _ in self?.tellPlace() },
      web.observe(\.canGoBack) { [weak self] _, _ in self?.tellPlace() },
    ]
    return web
  }

  private func load(_ url: URL) {
    web?.load(URLRequest(url: url, timeoutInterval: Self.longest))
  }

  private func tellPlace() {
    guard let web, let url = web.url, rule?.isOwn(url) == true else { return }
    let now = (url.absoluteString, web.canGoBack)
    if let told, told == now { return }
    told = now
    onPlace(["url": now.0, "canGoBack": now.1])
  }

  /// False: the page has no way back.
  func back() -> Bool {
    guard let web, web.canGoBack else { return false }
    web.goBack()
    return true
  }

  @objc private func wake() {
    guard isDead, let start else { return }
    isDead = false
    load(web?.url ?? start)
  }

  /// What the page may not keep in the view.
  private func go(_ url: URL, _ way: PageRule.Way) {
    switch way {
    case .stay: load(url)
    case .browser: onLink(["url": url.absoluteString])
    case .refuse: break
    }
  }
}

extension PageView: WKNavigationDelegate {
  func webView(
    _ web: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    guard let rule, let url = action.request.url, !action.shouldPerformDownload else {
      return decisionHandler(.cancel)
    }
    let place: PageRule.Place =
      switch action.targetFrame?.isMainFrame {
      case true?: .page
      case false?: .frame
      case nil: .window
      }
    let way = rule.way(to: url, in: place, isTap: action.navigationType == .linkActivated)
    if way == .stay, place != .window { return decisionHandler(.allow) }
    decisionHandler(.cancel)
    go(url, way)
  }

  func webView(
    _ web: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
  ) {
    let answer = response.response as? HTTPURLResponse
    let isFile = answer?.value(forHTTPHeaderField: "Content-Disposition")?
      .lowercased().hasPrefix("attachment") == true
    guard response.canShowMIMEType, !isFile else { return decisionHandler(.cancel) }
    if response.isForMainFrame, let status = answer?.statusCode, status >= 400 {
      decisionHandler(.cancel)
      return onFail()
    }
    decisionHandler(.allow)
  }

  func webView(_ web: WKWebView, didFinish navigation: WKNavigation?) {
    // The page is loaded, but its app draws later: 0.1s to 0.5s with nothing on
    // the screen. So it is ready when its first text is drawn.
    web.callAsyncJavaScript(Self.drawn, in: nil, in: .defaultClient) { [weak self] _ in
      self?.onReady()
    }
  }

  /// A page that draws no text is ready after 3s.
  private static let drawn = """
    const frame = () => new Promise((done) => requestAnimationFrame(done))
    const end = Date.now() + 3000
    while (document.body.innerText.trim() === "" && Date.now() < end) await frame()
    await frame()
    await frame()
    """

  func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation?, withError error: any Error) {
    failed(error)
  }

  func webView(_ web: WKWebView, didFail navigation: WKNavigation?, withError error: any Error) {
    failed(error)
  }

  private func failed(_ error: any Error) {
    let error = error as NSError
    // This view stopped the load itself, or a newer load took its place.
    if error.domain == "WebKitErrorDomain" && error.code == 102 { return }
    if error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled { return }
    onFail()
  }

  func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
    guard UIApplication.shared.applicationState == .active else {
      isDead = true
      return
    }
    ends = ends.filter { $0.timeIntervalSinceNow > -60 } + [Date()]
    guard ends.count <= Self.mostEnds, let start else { return onFail() }
    load(web.url ?? start)
  }
}

extension PageView: WKUIDelegate {
  /// `window.open`. A link with a target comes to the policy above.
  func webView(
    _ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    if let rule, let url = action.request.url {
      // iOS lets a page open a window only after a touch.
      go(url, rule.way(to: url, in: .window, isTap: true))
    }
    return nil
  }

  func webView(
    _ web: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void
  ) {
    decisionHandler(.deny)
  }
}
