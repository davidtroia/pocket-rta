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
  const Pro = plugin('Pro'), Audio = plugin('AudioSession'), Share = plugin('Share');
  const toB64 = async f => { const b = new Uint8Array(await f.arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return btoa(s); };
  const N = {
    price: undefined,                                    // the store's localized price, filled in once loaded
    isPro: async () => !!(await Pro.isPro()).pro,
    // { pro, status }: status is 'purchased', 'cancelled', 'pending', 'unverified' or 'failed'; throws if the store fails
    buyPro: async () => { const r = await Pro.buy(); return { pro: !!(r && r.pro), status: (r && r.status) || (r && r.pro ? 'purchased' : 'cancelled') }; },
    restorePro: async () => !!(await Pro.restore()).pro,
    // the App Store's localized price for Pro, or undefined if the store can't be reached
    getPrice: async () => { try { const r = await Pro.getProduct(); if (r && r.price) N.price = r.price; } catch (e) { /* offline */ } return N.price; },
    // the iOS share sheet for exported files (File objects)
    shareFiles: async files => (await Share.share({ files: await Promise.all(files.map(async f => ({ name: f.name, data: await toB64(f) }))) })).completed,
    // called when a purchase or refund happens outside the app (Ask to Buy approval, another device)
    onEntitlement: cb => { try { Pro.addListener('entitlement', d => cb(!!(d && d.pro))); } catch (e) { /* older shell */ } },
    prepareAudio: async () => { try { await Audio.prepare(); } catch (e) { /* carry on with the default session */ } },
    // Microphone permission: 'granted', 'denied' or 'undetermined'. requestMic shows the system prompt the first time.
    micPermission: async () => { try { return (await Audio.micPermission()).state; } catch (e) { return 'undetermined'; } },
    requestMic: async () => { try { return (await Audio.requestMic()).state; } catch (e) { return 'undetermined'; } },
    openSettings: async () => { try { await Audio.openSettings(); } catch (e) { /* nothing more to do */ } },
    // Calls, Siri and alarms interrupt the audio session: cb('began') then cb('ended').
    onInterruption: cb => { try { Audio.addListener('interruption', d => cb(d && d.state)); } catch (e) { /* older shell */ } },
  };
  N.getPrice();
  window.PocketRTANative = N;
})();
