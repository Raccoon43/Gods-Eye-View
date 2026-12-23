import { createDirectionsSource } from '../layers/directions/source.js';
import { createRecentImagerySource } from '../layers/recentImagery/source.js';
import { createOpenFreeMapSource } from '../sources/openFreeMap.js';
import {
  createFlightSource,
  createMilitarySource,
  createVesselSource,
} from '../sources/live/standalone.js';
import { createCctvSource } from '../layers/cctv/source.js';
import { createRadioSource } from '../layers/radio/source.js';
import { createTransitSource } from '../layers/transit/source.js';
import { createTrafficSource } from '../layers/traffic/source.js';
import { createBikeshareSource } from '../layers/bikeshare/source.js';
import { createInstallationSource } from '../layers/installations/source.js';
import { createSatelliteSource } from '../layers/satellites/source.js';
import { createLaunchSource } from '../layers/launches/source.js';
import { createDroneAirspaceSource } from '../layers/droneAirspace/source.js';
import { createAdsbGnssSource } from '../layers/gnss/source.js';
import { createCelestrakFetch } from '../mobile/adapters/celestrakDirect.js';
import { createSmallFeedsFetchShim } from '../mobile/adapters/smallFeedsDirect.js';
import { createWildlifeFetchShim } from '../mobile/adapters/wildlifeDirect.js';
import { createWildlifeSightingsSource } from '../layers/wildlifeSightings/source.js';
import { createAlprTileSource } from '../layers/alpr/source.js';
import { createWeatherSource } from '../layers/weather/source.js';
import { createCycloneSource } from '../layers/cyclones/source.js';
import { createWindSource } from '../layers/wind/source.js';
import { createFirmsSource } from '../layers/firms/source.js';
import { createGhostMapsSource } from '../layers/ghostMaps/source.js';
import { createMapillarySource } from '../layers/streetLevel/providers/mapillary/source.js';
import { createReferenceSources } from '../sources/reference.js';
import { shouldUseDirect } from '../mobile/sourcePolicy.js';
import { createDeviceFetch } from '../mobile/deviceFetch.js';
import { createRouteDirectSource } from '../mobile/adapters/geocodeDirect.js';
import {
  createCctvDirectLayerSource,
  createFlightsDirectLayerSource,
  createMilitaryDirectLayerSource,
  createTransitDirectLayerSource,
  createVesselDirectLayerSource,
  createWeatherDirectLayerSource,
  createWindDirectLayerSource,
} from '../mobile/adapters/heavyLayerSources.js';
import {
  createGooglePlacesDirect,
  createTomtomFetchShim,
} from '../mobile/adapters/meteredDirect.js';
import { createDailyBudget } from '../mobile/governors.js';
import { celestrakTleUrl } from '../data/spaceProviderRequests.js';
import {
  createCycloneDirectSource,
  createFirePerimeterDirectSource,
  createFirmsDirectSource,
  createGbfsDirectSource,
  createRadioDirectSource,
} from '../mobile/adapters/staticFeedsDirect.js';
import { createMapillaryDirectSource } from '../mobile/adapters/tileFeedsDirect.js';
import { createOpenMeteoAirQualitySource } from '../mobile/adapters/airQualityDirect.js';
import { createEcccAirQualitySource } from '../layers/airQuality/source.js';
export { createReferenceSources as createStandaloneReferenceSources } from '../sources/reference.js';

/** Select standalone providers without starting their acquisition. */
export function createStandaloneLayerSources(overrides = {}, options = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))
    throw new TypeError('Source overrides must be an object');
  const {
    fetchImpl,
    getKey,
    direct,
    mapillaryToken: mapillaryTokenOption,
    createMapTiles = createOpenFreeMapSource,
  } = options ?? {};
  // On-device without a backend, keyless sources fetch upstreams directly;
  // everywhere else the legacy same-origin proxies are built untouched.
  const useDirect = direct ?? shouldUseDirect();
  // Without an explicit transport, on-device sources share the native
  // registry-enforced device fetch; web/backend callers are unaffected.
  const deviceFetch =
    fetchImpl ?? (useDirect ? createDeviceFetch() : undefined);
  const transport = deviceFetch ? { fetchImpl: deviceFetch } : {};
  const mapillaryToken =
    mapillaryTokenOption || import.meta.env?.MAPILLARY_CLIENT_TOKEN || '';
  const firmsKey =
    typeof getKey === 'function' ? () => getKey('FIRMS_MAP_KEY') : undefined;
  const openskyId =
    typeof getKey === 'function' ? () => getKey('OPENSKY_CLIENT_ID') : null;
  const openskySecret =
    typeof getKey === 'function' ? () => getKey('OPENSKY_CLIENT_SECRET') : null;
  const aisKey =
    typeof getKey === 'function' ? () => getKey('AISSTREAM_API_KEY') : null;
  const tomtomKey =
    typeof getKey === 'function' ? () => getKey('TOMTOM_API_KEY') : null;
  // TomTom daily tile budget persists in memory per page; the vault key is
  // the operator's own, so a reload resetting the count is acceptable.
  const tomtomBudget = useDirect ? createDailyBudget({ limit: 6000 }) : null;
  const tomtomFetch =
    useDirect && deviceFetch
      ? createTomtomFetchShim({
          fetchImpl: deviceFetch,
          getKey: tomtomKey,
          budget: tomtomBudget,
        })
      : undefined;
  const googlePlaces =
    useDirect && deviceFetch
      ? createGooglePlacesDirect({
          fetchImpl: deviceFetch,
          getKey:
            typeof getKey === 'function'
              ? () => getKey('GOOGLE_MAPS_API_KEY')
              : null,
        })
      : null;
  // Launches, FAA SUA, and GNSS clients keep their /api paths; on-device the
  // shim answers them from the upstreams directly.
  // Satellites and Space Missions share one saved copy per CelesTrak group.
  const tleFetch =
    useDirect && deviceFetch
      ? createCelestrakFetch({ fetchImpl: deviceFetch })
      : null;
  const smallFeeds = tleFetch
    ? { fetchImpl: createSmallFeedsFetchShim({ fetchImpl: tleFetch }) }
    : null;
  const trafficTiles = createMapTiles({
    selectDecoded: ({ roads }) => ({ roads }),
  });
  const installationTiles = createMapTiles({
    selectDecoded: ({ military }) => ({ military }),
  });
  const defaults = {
    ...createReferenceSources(),
    // On-device sources with no direct route are omitted (null) so their
    // layers show "unavailable" instead of failing on missing /api routes.
    ...(useDirect
      ? {
          'fire-perimeters': createFirePerimeterDirectSource(transport),
          'air-quality': createOpenMeteoAirQualitySource({
            ...transport,
            alongside: createEcccAirQualitySource(),
          }),
          'drone-airspace': smallFeeds
            ? createDroneAirspaceSource(smallFeeds)
            : null,
          'wildlife-sightings': deviceFetch
            ? createWildlifeSightingsSource({
                fetchImpl: createWildlifeFetchShim({ fetchImpl: deviceFetch }),
              })
            : null,
          'gnss-integrity': smallFeeds
            ? createAdsbGnssSource(smallFeeds)
            : null,
        }
      : {}),
    directions: useDirect
      ? createRouteDirectSource(transport)
      : createDirectionsSource(transport),
    'recent-imagery': createRecentImagerySource(),
    flights: useDirect
      ? createFlightsDirectLayerSource({
          ...transport,
          getClientId: openskyId,
          getClientSecret: openskySecret,
        })
      : createFlightSource(),
    military: useDirect
      ? createMilitaryDirectLayerSource(transport)
      : createMilitarySource(),
    vessels: useDirect
      ? createVesselDirectLayerSource({ ...transport, getKey: aisKey })
      : createVesselSource({
          apiUrl: import.meta.env?.VITE_AIS_LIVE_API_URL || '/api/vessels',
          // Resolved against the document's address, which a panel host may
          // serve from its own scheme.
          origin: () => globalThis.document?.baseURI ?? 'http://localhost',
        }),
    cctv: useDirect
      ? createCctvDirectLayerSource(transport)
      : createCctvSource(),
    radio: useDirect
      ? createRadioDirectSource(transport)
      : createRadioSource(transport),
    traffic:
      useDirect && tomtomFetch
        ? createTrafficSource({
            fetchImpl: tomtomFetch,
            mapTiles: trafficTiles,
          })
        : createTrafficSource({ mapTiles: trafficTiles }),
    transit: useDirect
      ? createTransitDirectLayerSource(transport)
      : createTransitSource(),
    bikeshare: useDirect
      ? createGbfsDirectSource(transport)
      : createBikeshareSource(transport),
    installations: createInstallationSource({
      mapTiles: installationTiles,
      overpass: !useDirect,
      nearbySearch: googlePlaces
        ? async ({ latitude, longitude, radiusM }, { signal } = {}) => {
            const found = await googlePlaces.textSearch({
              query: 'military installation',
              latitude,
              longitude,
              radiusM,
              signal,
            });
            // Without a Google key nothing was searched, so it is not "none here".
            if (found?.unavailable)
              throw new Error('Google Places needs an API key');
            return found;
          }
        : null,
    }),
    satellites: useDirect
      ? createSatelliteSource({
          ...(tleFetch ? { fetchImpl: tleFetch } : {}),
          groupUrl: (group) => celestrakTleUrl(group).href,
        })
      : createSatelliteSource(),
    launches: useDirect
      ? smallFeeds && createLaunchSource(smallFeeds)
      : createLaunchSource(),
    alpr: createAlprTileSource(),
    firms: useDirect
      ? createFirmsDirectSource({ ...transport, getKey: firmsKey })
      : createFirmsSource(transport),
    's2-ghostmaps': useDirect ? null : createGhostMapsSource(),
    wind: useDirect
      ? createWindDirectLayerSource(transport)
      : createWindSource(),
    weather: useDirect
      ? createWeatherDirectLayerSource(transport)
      : createWeatherSource(transport),
    cyclones: useDirect
      ? createCycloneDirectSource(transport)
      : createCycloneSource(transport),
    mapillary: useDirect
      ? createMapillaryDirectSource({ ...transport, token: mapillaryToken })
      : createMapillarySource({
          token: mapillaryToken,
        }),
  };
  for (const name of Object.keys(overrides)) {
    if (!Object.hasOwn(defaults, name))
      throw new TypeError(`Unknown source: ${name}`);
  }
  return { ...defaults, ...overrides };
}
