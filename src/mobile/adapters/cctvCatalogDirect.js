import { directionToHeading } from '../../data/directionText.js';

/**
 * Public still-image traffic cameras for the phone, which has no server to
 * build the list. Ids, image hosts and credits match the loaders for the same
 * cities in server/providers/cctv/sources.js, a module that needs Node.
 *
 * shortcut: the four keyless city lists that take one small request each; port
 * more of those loaders if another region matters.
 *
 * @module mobile/adapters/cctvCatalogDirect
 */

/** Cameras kept per city, nearest its centre first. */
const MAX_PER_CITY = 100;
const LIST_CAP_BYTES = 4 * 1024 * 1024;

/** An image URL on the city's own host, over HTTPS, or null. */
function pinned(raw, prefix) {
  try {
    const { href } = new URL(String(raw).replace(/^http:/, 'https:'));
    return href.startsWith(prefix) ? href : null;
  } catch {
    return null;
  }
}

const CITIES = [
  {
    list: 'https://data.austintexas.gov/resource/b4k4-adkb.json?$limit=2000',
    centre: { lat: 30.2672, lon: -97.7431 },
    shared: {
      pack: 'austin',
      city: 'Austin',
      cityId: 'austin',
      provider: 'Austin Transportation & Public Works',
      groundElevationM: 150,
      sourceKind: 'austin-open-data',
      license: 'Public city traffic camera frame',
    },
    cameras: (rows) =>
      rows.map((row) => {
        const id = String(row.camera_id ?? '').trim();
        const status = String(row.camera_status ?? '')
          .trim()
          .toUpperCase();
        // Planned and removed cameras stay listed, but their frames never load.
        if (!/^\d+$/.test(id) || (status && status !== 'TURNED_ON'))
          return null;
        const name = String(row.location_name ?? '').trim();
        const [lon, lat] = row.location?.coordinates ?? [];
        return {
          id,
          name: name || `Austin Camera ${id}`,
          lat,
          lon,
          url: `https://cctv.austinmobility.io/image/${id}.jpg`,
          heading: directionToHeading(name),
        };
      }),
  },
  {
    list: 'https://api.tfl.gov.uk/Place/Type/JamCam',
    centre: { lat: 51.5074, lon: -0.1278 },
    shared: {
      pack: 'tfl',
      city: 'London',
      cityId: 'london',
      provider: 'Transport for London',
      groundElevationM: 15,
      sourceKind: 'tfl-open-data',
      license: 'Powered by TfL Open Data',
    },
    cameras: (places) =>
      places.map((place) => {
        const props = Object.fromEntries(
          (place.additionalProperties ?? []).map((p) => [p.key, p.value]),
        );
        const id = String(place.id ?? '').replace(/^JamCams_/, '');
        const url = pinned(
          props.imageUrl,
          'https://s3-eu-west-1.amazonaws.com/jamcams.tfl.gov.uk/',
        );
        if (!id || !url || String(props.available) !== 'true') return null;
        return {
          id: `tfl-${id}`,
          name: String(place.commonName || `JamCam ${id}`),
          lat: place.lat,
          lon: place.lon,
          url,
        };
      }),
  },
  {
    list: 'https://data.calgary.ca/resource/k7p9-kppz.json?$limit=500',
    centre: { lat: 51.0461, lon: -114.0626 },
    shared: {
      pack: 'calgary',
      city: 'Calgary',
      cityId: 'calgary',
      provider: 'The City of Calgary',
      groundElevationM: 1045,
      sourceKind: 'calgary-open-data',
      license:
        'Contains information licensed under the Open Government Licence – City of Calgary',
    },
    cameras: (rows) =>
      rows.map((row) => {
        const url = pinned(
          row.camera_url?.url,
          'https://trafficcam.calgary.ca/',
        );
        // The file name is the only stable id the list carries.
        const number = url?.match(/loc(\d+)\.jpg$/i)?.[1];
        if (!number) return null;
        const [lon, lat] = row.point?.coordinates ?? [];
        // `quadrant` is part of the street address, not where the camera looks.
        return {
          id: `calgary-${number}`,
          name: String(row.camera_location || `Calgary Camera ${number}`),
          lat,
          lon,
          url,
        };
      }),
  },
  {
    list: 'https://data.livetraffic.com/cameras/traffic-cam.json',
    centre: { lat: -33.8688, lon: 151.2093 },
    shared: {
      pack: 'nsw',
      cityId: 'nsw',
      provider: 'Live Traffic NSW',
      groundElevationM: 25,
      sourceKind: 'nsw-livetraffic',
      license: 'Live Traffic NSW — Transport for NSW, CC BY 4.0',
    },
    cameras: ({ features }) =>
      features.map((feature) => {
        const props = feature.properties ?? {};
        const url = pinned(props.href, 'https://webcams.transport.nsw.gov.au/');
        if (!feature.id || !url) return null;
        const [lon, lat] = feature.geometry?.coordinates ?? [];
        return {
          id: `nsw-${feature.id}`,
          name: String(props.title || `NSW ${feature.id}`),
          city: String(props.region || 'New South Wales').replace(/_/g, ' '),
          lat,
          lon,
          url,
          // "N-E" reads as "NE".
          heading: directionToHeading(
            String(props.direction ?? '').replace(/-/g, ''),
            true,
          ),
        };
      }),
  },
];

/** Nearest the centre first. Rows without a position in the region drop out. */
function nearest(cameras, centre) {
  const squeeze = Math.cos((centre.lat * Math.PI) / 180);
  const away = ({ lat, lon }) =>
    Math.hypot(lat - centre.lat, (lon - centre.lon) * squeeze);
  return cameras
    .filter((camera) => camera && away(camera) < 3)
    .sort((a, b) => away(a) - away(b))
    .slice(0, MAX_PER_CITY);
}

/** Starting pose, as on the server: a guess unless the list names a heading. */
const pose = (heading) =>
  Number.isFinite(heading)
    ? {
        headingDeg: heading,
        headingConfidence: 'high',
        pitchDeg: -24,
        fovDeg: 56,
        rangeM: 210,
        mountHeightM: 10,
      }
    : {
        headingConfidence: 'low',
        pitchDeg: -18,
        fovDeg: 44,
        rangeM: 145,
        mountHeightM: 8,
      };

/**
 * Load the city camera lists. One failing city leaves the others.
 * @param {{ fetchImpl: Function, signal?: AbortSignal }} options Transport and caller signal.
 * @returns {Promise<object[]>} Camera records for `cctvDirect`, empty when every list failed.
 */
export async function loadCameraPacks({ fetchImpl, signal }) {
  const results = await Promise.allSettled(
    CITIES.map(async ({ list, centre, shared, cameras }) => {
      const response = await fetchImpl(list, {
        signal,
        headers: { Accept: 'application/json' },
        capBytes: LIST_CAP_BYTES,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return nearest(cameras(await response.json()), centre).map(
        ({ heading, ...camera }) => ({
          ...shared,
          ...camera,
          feedType: 'image',
          code: camera.name.toUpperCase().slice(0, 28),
          ...pose(heading),
        }),
      );
    }),
  );
  signal?.throwIfAborted();
  results.forEach(({ reason }, index) => {
    if (reason)
      console.warn(`[CCTV] ${CITIES[index].shared.pack} list failed:`, reason);
  });
  return results.flatMap(({ value }) => value ?? []);
}
