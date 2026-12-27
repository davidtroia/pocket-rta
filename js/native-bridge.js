/* Defines window.PocketRTANative inside the iOS app (Capacitor). Does nothing in a browser.
   Must load before app.js: the app locks Pro features only where this object exists.

   Purchases only. Audio is left entirely to WebKit, as it has been since build 17: no audio-session plugin is called.

   The native shell injects Capacitor's low-level bridge (window.Capacitor.nativePromise) but not @capacitor/core,
   so there is no registerPlugin() here. Plugins are called through nativePromise(plugin, method, options) directly.
   If that bridge is missing, no PocketRTANative is defined and the app stays unlocked rather than locking out a
   paying customer it cannot check. */
(() => {
  'use strict';
  const C = window.Capacitor;
  if (!C || typeof C.isNativePlatform !== 'function' || !C.isNativePlatform()) return;
  if (typeof C.nativePromise !== 'function') return;
  const call = (method, opts) => C.nativePromise('Pro', method, opts || {});
  const N = {
    price: undefined,                                    // the store's localized price, filled in once loaded
    isPro: async () => !!((await call('isPro')) || {}).pro,
    // { pro, status }: status is purchased, pending (waiting for Apple), cancelled, unverified or unavailable
  buyPro: async () => { const r = (await call('buy')) || {}; return { pro: !!r.pro, status: r.status || (r.pro ? 'purchased' : 'cancelled'), diag: r.diag || '' }; },
    // { pro, diag }: diag is Apple's raw StoreKit detail, shown on the Unlock Pro screen by diagnostic builds
    restorePro: async () => { const r = (await call('restore')) || {}; return { pro: !!r.pro, diag: r.diag || '' }; },
  };
  call('getProduct').then(r => { if (r && r.price) N.price = r.price; }).catch(() => {});
  window.PocketRTANative = N;
})();
