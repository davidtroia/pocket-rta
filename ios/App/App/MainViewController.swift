import UIKit
import Capacitor

/// Registers the app's own native plugins with the Capacitor bridge: the share sheet (Export for Smaart) and the
/// Pro in-app purchase. The audio-session plugin is deliberately not registered: the microphone stays on WebKit's
/// own handling, exactly as in build 17.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SharePlugin())
        bridge?.registerPluginInstance(ProPlugin())
    }
}
