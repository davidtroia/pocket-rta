import Foundation
import UIKit
import Capacitor

/// Shows the iOS share sheet for files the page made (Export: a picture of the analyzer and a CSV of the band levels).
/// The page sends each file as base64; they are written to a temporary folder and handed to UIActivityViewController,
/// so the user can AirDrop them, save to Files or Photos, or send them in Messages or Mail.
@objc(SharePlugin)
public class SharePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SharePlugin"
    public let jsName = "Share"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise)
    ]

    @objc func share(_ call: CAPPluginCall) {
        let files = call.getArray("files") ?? []
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("export-\(UUID().uuidString)", isDirectory: true)
        var urls: [URL] = []
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            for case let file as JSObject in files {
                guard let name = file["name"] as? String, let b64 = file["data"] as? String,
                      let data = Data(base64Encoded: b64) else { continue }
                let url = dir.appendingPathComponent(name.replacingOccurrences(of: "/", with: "-"))
                try data.write(to: url, options: .atomic)
                urls.append(url)
            }
        } catch {
            call.reject("Could not prepare the files.")
            return
        }
        if urls.isEmpty { call.reject("Nothing to share."); return }
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController else { call.reject("No screen to show the share sheet on."); return }
            let sheet = UIActivityViewController(activityItems: urls, applicationActivities: nil)
            sheet.completionWithItemsHandler = { _, completed, _, _ in call.resolve(["completed": completed]) }
            if let pop = sheet.popoverPresentationController {   // iPad: anchor the sheet near the bottom of the screen
                pop.sourceView = host.view
                pop.sourceRect = CGRect(x: host.view.bounds.midX, y: host.view.bounds.maxY - 120, width: 1, height: 1)
            }
            host.present(sheet, animated: true)
        }
    }
}
