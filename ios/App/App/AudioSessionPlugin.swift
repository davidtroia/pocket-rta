import Foundation
import UIKit
import Capacitor
import AVFoundation

/// Sets up the audio session for measuring, and handles microphone permission.
/// Measurement mode turns off the system's automatic gain control and voice processing, and
/// defaultToSpeaker keeps playback (the signal generator) on the loudspeaker instead of the
/// earpiece while the microphone is active.
@objc(AudioSessionPlugin)
public class AudioSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AudioSessionPlugin"
    public let jsName = "AudioSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "prepare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "permission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise)
    ]

    @objc func prepare(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker, .allowBluetoothA2DP])
            try session.setActive(true)
            call.resolve(["category": session.category.rawValue, "mode": session.mode.rawValue])
        } catch {
            call.reject("Could not set up the audio session.")
        }
    }

    /// "granted", "denied" or "prompt" (not asked yet).
    private func micState() -> String {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return "granted"
            case .denied: return "denied"
            default: return "prompt"
            }
        }
        switch AVAudioSession.sharedInstance().recordPermission {
        case .granted: return "granted"
        case .denied: return "denied"
        default: return "prompt"
        }
    }

    @objc func permission(_ call: CAPPluginCall) {
        call.resolve(["state": micState()])
    }

    /// Shows the system microphone prompt (no tap needed). Resolves at once when already answered.
    @objc func requestPermission(_ call: CAPPluginCall) {
        let done: (Bool) -> Void = { granted in call.resolve(["state": granted ? "granted" : "denied"]) }
        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission(completionHandler: done)
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission(done)
        }
    }

    /// Opens this app's page in the Settings app, where the user can turn the microphone back on.
    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.reject("Settings are not available.")
                return
            }
            UIApplication.shared.open(url, options: [:]) { opened in call.resolve(["opened": opened]) }
        }
    }
}
