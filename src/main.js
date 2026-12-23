import { createStandaloneApplication } from './standalone/application.js';
import { describeError } from './standalone/errors.js';
import { t } from './i18n/index.js';
import { installSameOriginXhrBypassWhenReady } from './mobile/capacitorXhrBypass.js';
import { installAiFetchShim } from './mobile/adapters/aiDirect.js';
import { createApplicationKeyReader } from './mobile/vaultKeys.js';
import { installViewMemory } from './mobile/viewMemory.js';

// Capacitor's native bridge patches XHR without a same-origin bypass (its
// fetch patch has one): absolute same-origin asset URLs would be proxied to
// a real localhost TLS connection and fail. Rewrite them to relative paths
// first so bundled assets take the local-server path. The bridge injects
// asynchronously around page load, so install when ready: nativeness is
// evaluated late inside the installer, never here at module-eval time.
// Fire-and-forget; resolves false on web with no behavior change.
void installSameOriginXhrBypassWhenReady();
// The phone has no local server: answer typed chat and voice-token routes
// on-device, with the user's ChatGPT sign-in or the keys saved in the vault.
installAiFetchShim({
  getKey: createApplicationKeyReader(),
  loadPlanChat: async () =>
    (await import('./mobile/adapters/chatgptDirect.js')).loadPlanChat(),
});
// Restore the last view and layers on a bare launch, before the share link
// reads the address.
installViewMemory();

// The Vite boundary exposes only undefined, null, or a validated URL.
const photonSetting = import.meta.env.PHOTON_URL;

const application = createStandaloneApplication({
  googleApiKey: import.meta.env.GOOGLE_MAPS_API_KEY,
  cesiumToken: import.meta.env.CESIUM_ION_TOKEN,
  geospatial:
    photonSetting === undefined ? {} : { endpoints: { photon: photonSetting } },
  allowQaRegistration: import.meta.env.DEV,
});

application.start().catch((error) => {
  console.error("God's Eye View initialization failed:", error);
  const loaderStatus = document.querySelector('#loading-screen .loader-status');
  loaderStatus.textContent = t('Error: {message}', {
    message: describeError(error),
  });
  loaderStatus.style.color = '#ff4444';
});

export { application };
