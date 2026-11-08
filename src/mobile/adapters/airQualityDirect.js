import {
  OBSERVATION_MAX_AGE_MS,
  airQualityColor,
  bandForValue,
  bandRiskText,
  valueLabel,
} from '../../layers/airQuality/model.js';

const ENDPOINT = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const PROVIDER = 'openMeteo';

// shortcut: fixed Brunei-area points, upgrade to view-based sampling if the
// app ever needs modelled air quality away from Brunei.
const POINTS = Object.freeze([
  ['bandar-seri-begawan', 'Bandar Seri Begawan', 4.89, 114.94],
  ['muara', 'Muara', 5.03, 115.07],
  ['tutong', 'Tutong', 4.8, 114.65],
  ['seria', 'Seria', 4.61, 114.33],
  ['kuala-belait', 'Kuala Belait', 4.58, 114.19],
  ['bangar', 'Bangar', 4.71, 115.07],
  ['miri', 'Miri', 4.4, 113.99],
  ['limbang', 'Limbang', 4.75, 115.0],
  ['kota-kinabalu', 'Kota Kinabalu', 5.98, 116.07],
]);

/**
 * Turn an Open-Meteo multi-point response into layer readings.
 * The grid cell it answers with is not the town, so the town's own coordinates
 * are kept for placement.
 * @param {object|Array<object>} payload One object for one point, else an array.
 * @param {number} nowMs Clock used to drop expired model hours.
 * @returns {Array<object>} Readings in the air-quality layer's shape.
 */
export function normalizeOpenMeteoAirQuality(payload, nowMs) {
  const rows = Array.isArray(payload) ? payload : [payload];
  if (rows.length !== POINTS.length || !rows.every((row) => row?.current))
    throw new Error('Malformed Open-Meteo air quality response');
  return POINTS.flatMap(([stationId, name, lat, lon], index) => {
    const { time, us_aqi: raw } = rows[index].current;
    const value = Number.isFinite(raw) ? Math.round(raw) : null;
    // Open-Meteo reports GMT without a zone suffix.
    const observedMs = Date.parse(`${time}Z`);
    const band = bandForValue(PROVIDER, value);
    if (
      !band ||
      !Number.isFinite(observedMs) ||
      nowMs - observedMs > OBSERVATION_MAX_AGE_MS
    )
      return [];
    return [
      {
        id: `${PROVIDER}:${stationId}`,
        provider: PROVIDER,
        scale: 'US AQI',
        value,
        band,
        stationId,
        name,
        zone: null,
        lat,
        lon,
        observedMs,
        color: airQualityColor(band),
        label: valueLabel(PROVIDER, value),
        risk: bandRiskText(band),
        note: 'Modelled estimate, not a station reading',
      },
    ];
  });
}

/**
 * Air-quality source for the phone: modelled Brunei-area readings next to any
 * source already serving another region, so either feed can fail alone.
 * @param {{fetchImpl?: Function, now?: () => number, alongside?: object}} options
 * @returns {{getSnapshot: Function}}
 */
export function createOpenMeteoAirQualitySource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  alongside = null,
} = {}) {
  const url = `${ENDPOINT}?${new URLSearchParams({
    latitude: POINTS.map((point) => point[2]).join(','),
    longitude: POINTS.map((point) => point[3]).join(','),
    current: 'us_aqi',
  })}`;
  const modelled = async (signal) => {
    const response = await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!response.ok) throw new Error(`Open-Meteo HTTP ${response.status}`);
    return normalizeOpenMeteoAirQuality(await response.json(), now());
  };
  return {
    async getSnapshot({ signal } = {}) {
      const [own, other] = await Promise.allSettled([
        modelled(signal),
        alongside ? alongside.getSnapshot({ signal }) : [],
      ]);
      if (own.status === 'rejected' && other.status === 'rejected')
        throw own.reason;
      return [own, other].flatMap((result) =>
        result.status === 'fulfilled' ? result.value : [],
      );
    },
  };
}
