/* Defines window.PocketRTANative inside the iOS app (Capacitor). Does nothing in a browser.
   Must load before app.js: the app locks Pro features, and starts the microphone on its own, only where this object exists. */
(() => {
  'use strict';
  const C = window.Capacitor;
  if (!C || !C.isNativePlatform || !C.isNativePlatform()) return;
  // Capacitor's registerPlugin() lives in @capacitor/core, which this no-bundler app does not load; the native shell
  // injects only the low-level bridge. So call the plugins through that bridge directly (the same calls registerPlugin
  // makes): nativePromise(plugin, method, options) and addListener(plugin, event, callback).
  const plugin = name => (typeof C.registerPlugin === 'function' ? C.registerPlugin(name) : new Proxy({}, {
    get: (t, m) => (m === 'then' ? undefined
      : m === 'addListener' ? (ev, cb) => C.addListener(name, ev, cb)
      : opts => C.nativePromise(name, String(m), opts || {})),
  }));
  const Pro = plugin('Pro'), Audio = plugin('AudioSession');
  const N = {
    price: undefined,                                    // the store's localized price, filled in once loaded
    isPro: async () => !!(await Pro.isPro()).pro,
    buyPro: async () => !!(await Pro.buy()).pro,
    restorePro: async () => !!(await Pro.restore()).pro,
    prepareAudio: async () => { try { await Audio.prepare(); } catch (e) { /* carry on with the default session */ } },
    // Microphone permission: 'granted', 'denied' or 'undetermined'. requestMic shows the system prompt the first time.
    micPermission: async () => { try { return (await Audio.micPermission()).state; } catch (e) { return 'undetermined'; } },
    requestMic: async () => { try { return (await Audio.requestMic()).state; } catch (e) { return 'undetermined'; } },
    openSettings: async () => { try { await Audio.openSettings(); } catch (e) { /* nothing more to do */ } },
    // Calls, Siri and alarms interrupt the audio session: cb('began') then cb('ended').
    onInterruption: cb => { try { Audio.addListener('interruption', d => cb(d && d.state)); } catch (e) { /* older shell */ } },
  };
  Pro.getProduct().then(r => { if (r && r.price) N.price = r.price; }).catch(() => {});
  window.PocketRTANative = N;
})();
