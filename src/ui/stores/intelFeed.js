import { defineStore } from 'pinia';
import { markRaw, shallowRef } from 'vue';

/**
 * The intel feed's link to the app: `readLayer(id)` returns a registered
 * layer and `flyTo(lat, lon)` moves the camera. The shell connects it.
 */
export const useIntelFeedStore = defineStore('gev-intel-feed', () => {
  const app = shallowRef(null);

  /** @param {?object} next The app link, or null to disconnect. */
  function connect(next) {
    app.value = next && markRaw(next);
  }

  return { app, connect };
});
