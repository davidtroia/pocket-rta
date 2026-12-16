import UIKit
import Capacitor

/// Registers the app's own native plugins with the Capacitor bridge.
/// Only the share sheet (Export for Smaart) is registered: audio and purchases stay exactly as they were in build 17,
/// where the page used WebKit's own microphone handling and none of the app's plugins were active.
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SharePlugin())
    }
}
