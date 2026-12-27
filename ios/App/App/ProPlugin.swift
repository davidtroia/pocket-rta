import Foundation
import UIKit
import Capacitor
import StoreKit

/// The one-time "Pro" unlock, a non-consumable in-app purchase handled with StoreKit 2.
/// The web app reaches this through window.PocketRTANative (js/native-bridge.js).
/// Ownership is always read from the App Store's entitlements, so a refund locks Pro again.
@objc(ProPlugin)
public class ProPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ProPlugin"
    public let jsName = "Pro"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getProduct", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isPro", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "buy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise)
    ]

    /// Must match the product created in App Store Connect.
    private let productID = "com.balancedigitalllc.pocketrta.pro"
    private var updates: Task<Void, Never>?

    public override func load() {
        // Purchases that finish outside the app (Ask to Buy approval, another device) arrive here.
        updates = Task.detached {
            for await result in Transaction.updates {
                if case .verified(let transaction) = result { await transaction.finish() }
            }
        }
    }

    deinit { updates?.cancel() }

    private func owned() async -> Bool {
        for await result in Transaction.currentEntitlements {
            if case .verified(let transaction) = result,
               transaction.productID == productID,
               transaction.revocationDate == nil {
                return true
            }
        }
        // currentEntitlements can lag a purchase that StoreKit already finished, and TestFlight
        // sometimes reports userCancelled for a purchase that actually went through.
        if let latest = await Transaction.latest(for: productID),
           case .verified(let transaction) = latest,
           transaction.revocationDate == nil {
            return true
        }
        return false
    }

    // Diagnostic build: every outcome that leaves Pro locked carries a short "diag" string with the exact
    // StoreKit result or error (domain, code, description), the storefront and the App Store environment,
    // so a screenshot of the Unlock Pro screen shows what Apple returned.
    private func describe(_ error: Error) -> String {
        let ns = error as NSError
        var text = "\(ns.domain) code=\(ns.code): \(ns.localizedDescription)"
        if let underlying = ns.userInfo[NSUnderlyingErrorKey] as? NSError {
            text += " (underlying \(underlying.domain) code=\(underlying.code): \(underlying.localizedDescription))"
        }
        return text
    }

    private func context() async -> String {
        let storefront = await Storefront.current?.countryCode ?? "nil"
        var env = "unavailable"
        if #available(iOS 16.0, *) {
            do {
                switch try await AppTransaction.shared {
                case .verified(let app): env = app.environment.rawValue
                case .unverified(let app, let error): env = "unverified(\(app.environment.rawValue): \(describe(error)))"
                }
            } catch {
                env = "error(\(describe(error)))"
            }
        }
        return "storefront=\(storefront) env=\(env) iOS=\(UIDevice.current.systemVersion)"
    }

    private func diag(_ outcome: String) async -> String {
        "\(outcome); \(await context())"
    }

    /// StoreKit presents the purchase sheet from the foreground window. Calling purchase() off the
    /// main actor, or with no scene, is a common reason the sheet closes and StoreKit reports cancel.
    @MainActor
    private func purchase(_ product: Product) async throws -> Product.PurchaseResult {
        if #available(iOS 18.2, *), let vc = bridge?.viewController {
            return try await product.purchase(confirmIn: vc)
        }
        if #available(iOS 17.0, *), let scene = bridge?.viewController?.view.window?.windowScene {
            return try await product.purchase(confirmIn: scene)
        }
        return try await product.purchase()
    }

    @objc func getProduct(_ call: CAPPluginCall) {
        Task {
            do {
                if let product = try await Product.products(for: [productID]).first {
                    call.resolve(["price": product.displayPrice])
                } else {
                    call.resolve([:])
                }
            } catch {
                call.reject("Could not load the product.")
            }
        }
    }

    @objc func isPro(_ call: CAPPluginCall) {
        Task { call.resolve(["pro": await owned()]) }
    }

    /// Resolves { pro, status, diag? }. status: "purchased", "pending" (Ask to Buy or Apple still confirming), "cancelled",
    /// "unverified" or "unavailable". The web app shows a message for each, and keeps checking isPro for a while after,
    /// so a purchase Apple finishes late still unlocks Pro.
    @objc func buy(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                if await owned() {
                    call.resolve(["pro": true, "status": "purchased"])
                    return
                }
                guard let product = try await Product.products(for: [productID]).first else {
                    call.resolve(["pro": false, "status": "unavailable", "diag": await diag("Product.products(for: [\(productID)]) returned no product")])
                    return
                }
                switch try await purchase(product) {
                case .success(let verification):
                    if case .verified(let transaction) = verification {
                        await transaction.finish()
                        call.resolve(["pro": true, "status": "purchased"])
                    } else if await owned() {
                        call.resolve(["pro": true, "status": "purchased"])
                    } else {
                        var why = "unverified"
                        if case .unverified(_, let error) = verification { why = "unverified(\(describe(error)))" }
                        call.resolve(["pro": false, "status": "unverified", "diag": await diag("success, transaction \(why)")])
                    }
                case .pending:
                    let ownedNow = await owned()
                    if ownedNow { call.resolve(["pro": true, "status": "purchased"]) }
                    else { call.resolve(["pro": false, "status": "pending", "diag": await diag("pending")]) }
                case .userCancelled:
                    // iOS 27 TestFlight can accept the Apple Account password and then drop the
                    // sandbox sign-in, which StoreKit reports as a cancel. Recheck before saying so.
                    if await owned() {
                        call.resolve(["pro": true, "status": "purchased"])
                    } else {
                        call.resolve(["pro": false, "status": "cancelled", "diag": await diag("userCancelled")])
                    }
                @unknown default:
                    let ownedNow = await owned()
                    if ownedNow { call.resolve(["pro": true, "status": "purchased"]) }
                    else { call.resolve(["pro": false, "status": "unverified", "diag": await diag("unknown purchase result")]) }
                }
            } catch {
                if await owned() {
                    call.resolve(["pro": true, "status": "purchased"])
                } else {
                    call.reject(await diag("buy threw \(describe(error))"))
                }
            }
        }
    }

    @objc func restore(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await AppStore.sync()
                let ownedNow = await owned()
                if ownedNow { call.resolve(["pro": true]) }
                else { call.resolve(["pro": false, "diag": await diag("AppStore.sync() ok, no Pro transaction for \(productID)")]) }
            } catch {
                // A failed sync can still leave a finished purchase in the local StoreKit cache.
                if await owned() { call.resolve(["pro": true]) }
                else { call.reject(await diag("AppStore.sync() threw \(describe(error))")) }
            }
        }
    }
}
