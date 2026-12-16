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
        CAPPluginMethod(name: "micPermission", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestMic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openSettings", returnType: CAPPluginReturnPromise)
    ]

    private var interruptionObserver: NSObjectProtocol?

    override public func load() {
        // Tell the page when a call, Siri or an alarm takes the audio and when it gives it back, so the app can
        // reopen the microphone instead of reading a dead stream.
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: AVAudioSession.sharedInstance(), queue: .main
        ) { [weak self] note in
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
            self?.notifyListeners("interruption", data: ["state": type == .began ? "began" : "ended"])
        }
    }

    deinit {
        if let o = interruptionObserver { NotificationCenter.default.removeObserver(o) }
    }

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

    /// "granted", "denied" or "undetermined" (never asked yet).
    private func permissionState() -> String {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return "granted"
            case .denied: return "denied"
            default: return "undetermined"
            }
        } else {
            switch AVAudioSession.sharedInstance().recordPermission {
            case .granted: return "granted"
            case .denied: return "denied"
            default: return "undetermined"
            }
        }
    }

    @objc func micPermission(_ call: CAPPluginCall) {
        call.resolve(["state": permissionState()])
    }

    /// Shows the system microphone prompt if it has never been answered; otherwise returns the saved answer at once.
    @objc func requestMic(_ call: CAPPluginCall) {
        let done: (Bool) -> Void = { granted in
            DispatchQueue.main.async { call.resolve(["granted": granted, "state": granted ? "granted" : "denied"]) }
        }
        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission(completionHandler: done)
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission(done)
        }
    }

    /// Opens this app's page in the Settings app, where the user can turn the microphone back on.
    @objc func openSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else { call.reject("No Settings URL."); return }
            UIApplication.shared.open(url, options: [:]) { ok in call.resolve(["opened": ok]) }
        }
    }
}
