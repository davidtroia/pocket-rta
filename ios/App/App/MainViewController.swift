import UIKit
import Capacitor
import AVFoundation

/// Registers the app's own native plugins with the Capacitor bridge: the share sheet (Export for Smaart) and the
/// Pro in-app purchase. The audio-session plugin is deliberately not registered: the microphone stays on WebKit's
/// own handling, exactly as in build 17.
/// Scene activation (Control Center, a call, Siri, the mic prompt) and the end of an audio interruption are
/// forwarded to the page: Capacitor's pause/resume only fire when the scene backgrounds, and WKWebView's
/// visibilitychange is not reliable on those paths.
class MainViewController: CAPBridgeViewController {
    private var observers: [NSObjectProtocol] = []

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SharePlugin())
        bridge?.registerPluginInstance(ProPlugin())
        let nc = NotificationCenter.default
        observers.append(nc.addObserver(forName: UIScene.didActivateNotification, object: nil, queue: .main) { [weak self] note in
            guard let scene = note.object as? UIWindowScene, scene === self?.view.window?.windowScene else { return }
            self?.reactivateAudioAndNotify()
        })
        observers.append(nc.addObserver(forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: .main) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            if raw.flatMap(AVAudioSession.InterruptionType.init(rawValue:)) == .ended {
                self?.reactivateAudioAndNotify()
            }
        })
    }

    deinit { observers.forEach { NotificationCenter.default.removeObserver($0) } }

    private func reactivateAudioAndNotify() {
        try? AVAudioSession.sharedInstance().setActive(true)
        bridge?.triggerWindowJSEvent(eventName: "pocket-foreground")
    }
}
