import { formatCockpitEmergency } from '../cockpitMath.js';
import { roundHeadingDegrees } from '../data/headingDegrees.js';
import { greatCircleMeters } from '../geoDistance.js';
import { formatNumber, isolate, t } from '../i18n/index.js';
import { LOCALIZED_EMERGENCY } from './cockpitInstruments.js';
import {
  compassPointLabel,
  formatCockpitCoordinate,
} from './cockpitPresentation.js';
import { formatQuantity, routeDurationText } from './unitLabels.js';

const FEET_PER_METRE = 1 / 0.3048;
const KNOTS_PER_MPS = 3600 / 1852;

/** Below this height a far aircraft is still climbing, so its speed says little. */
const CRUISE_ALTITUDE_M = 5000;
/** The last stretch, flown slower and not in a straight line... */
const APPROACH_M = 200_000;
/**
 * ...costs about this much on top of the plain distance. Chosen to fit 22
 * landings at five busy airports, whose estimates came four minutes short.
 */
const APPROACH_EXTRA_S = 780;
/** Slower than any airliner in flight. */
const MIN_FLIGHT_SPEED_MPS = 60;

/**
 * How far along its route the aircraft is.
 * shortcut: a straight line at the present speed plus a fixed allowance for
 * the approach; use real arrival times once a free source has them.
 * @param {object} info `getTrackedInfo()` of a flight layer.
 * @returns {{fraction: number, leftM: number, secondsLeft: number|null}|null}
 *   Null without a route whose airports have positions.
 */
export function routeProgress(info) {
  const here = { lat: info.latitude, lon: info.longitude };
  const flownM = greatCircleMeters(info.route?.origin, here);
  const leftM = greatCircleMeters(here, info.route?.destination);
  if (!Number.isFinite(flownM + leftM) || flownM + leftM === 0) return null;
  const steady =
    !info.onGround &&
    info.velocityMps > MIN_FLIGHT_SPEED_MPS &&
    (info.altitudeM >= CRUISE_ALTITUDE_M || leftM <= APPROACH_M);
  return {
    fraction: flownM / (flownM + leftM),
    leftM,
    secondsLeft: steady
      ? leftM / info.velocityMps +
        APPROACH_EXTRA_S * Math.min(1, leftM / APPROACH_M)
      : null,
  };
}

const whole = { maximumFractionDigits: 0, useGrouping: true };

const feet = (metres) => formatQuantity(metres * FEET_PER_METRE, 'ft', whole);
const knots = (mps) => formatQuantity(mps * KNOTS_PER_MPS, 'kt', whole);

/** "296° NW" */
function direction(degrees) {
  const codes = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const heading = roundHeadingDegrees(degrees);
  const point = compassPointLabel(codes[Math.round(heading / 45) % 8]);
  return isolate(`${formatNumber(heading)}° ${point}`);
}

/** Label and text of every reading that exists; the rest leaves no gap. */
function readings(rows) {
  return rows
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([label, value, present = String]) => ({
      label,
      value: present(value),
    }));
}

function leftText({ leftM, secondsLeft }) {
  const distance = formatQuantity(leftM / 1000, 'km', whole);
  if (secondsLeft === null) return t('{distance} left', { distance });
  // An estimate to the minute would promise too much on a long flight.
  const step = secondsLeft > 1800 ? 300 : 60;
  const time = routeDurationText(
    Math.max(1, Math.round(secondsLeft / step)) * step,
  );
  return t('{distance} left · about {time} (estimate)', { distance, time });
}

/**
 * Everything the flight detail sheet shows, as text in the UI language.
 * @param {object} info `getTrackedInfo()` of a flight layer.
 * @param {object|null} [extras] `getAircraftExtras()` of the flights layer.
 * @returns {object} View of the sheet.
 */
export function flightDetailModel(info, extras = null) {
  const registration = info.registration || extras?.registration || null;
  const hex = String(info.icao24).toUpperCase();
  const title = info.flightNumber || info.callsign || registration || hex;
  const typeCode = info.typeCode || extras?.typeCode || null;
  const type = info.typeName || extras?.typeName || typeCode;
  const progress = info.route && routeProgress(info);
  const speed = Number.isFinite(info.velocityMps) ? info.velocityMps : null;
  return {
    title,
    callsign: info.callsign !== title ? info.callsign : null,
    airline: info.airline || null,
    aircraft: [type, registration !== title && registration]
      .filter(Boolean)
      .join(' · '),
    stale: info.stale === true,
    emergency: formatCockpitEmergency(info.emergency, LOCALIZED_EMERGENCY),
    route: info.route
      ? {
          from: info.route.origin,
          to: info.route.destination,
          percent: progress && Math.round(progress.fraction * 100),
          left: progress && !info.onGround ? leftText(progress) : null,
        }
      : null,
    live: readings([
      [
        t('ALTITUDE'),
        info.onGround ? t('On the ground') : info.altitudeM,
        (value) =>
          Number.isFinite(value)
            ? `${feet(value)} · ${formatQuantity(value, 'm', whole)}`
            : value,
      ],
      [t('GPS ALTITUDE'), extras?.geoAltitudeM, feet],
      [
        t('VERTICAL SPEED'),
        info.onGround ? null : info.verticalRateMps,
        (value) =>
          formatQuantity(value * FEET_PER_METRE * 60, 'ft/min', {
            ...whole,
            signDisplay: 'exceptZero',
          }),
      ],
      [
        t('GROUND SPEED'),
        speed,
        (value) =>
          `${knots(value)} · ${formatQuantity(value * 3.6, 'km/h', whole)}`,
      ],
      [t('DIRECTION'), info.track, direction],
      [t('TRUE AIRSPEED'), extras?.trueAirspeedMps, knots],
      [t('INDICATED AIRSPEED'), extras?.indicatedAirspeedMps, knots],
      [
        t('MACH'),
        extras?.mach,
        (value) => formatNumber(value, { minimumFractionDigits: 2 }),
      ],
      [
        t('WIND'),
        Number.isFinite(extras?.windFromDeg) ? extras.windMps : null,
        (value) =>
          t('{speed} from {direction}', {
            speed: knots(value),
            direction: direction(extras.windFromDeg),
          }),
      ],
      [
        t('OUTSIDE TEMPERATURE'),
        extras?.outsideTemperatureC,
        (value) => formatQuantity(value, '°C', whole),
      ],
      [t('SELECTED ALTITUDE'), extras?.selectedAltitudeM, feet],
      [
        t('POSITION'),
        info.latitude,
        (value) =>
          `${formatCockpitCoordinate(value, 'N', 'S')} ${formatCockpitCoordinate(info.longitude, 'E', 'W')}`,
      ],
      [t('SQUAWK'), info.squawk],
    ]),
    airframe: readings([
      [
        t('AIRCRAFT TYPE'),
        type,
        (value) =>
          typeCode && typeCode !== value ? `${value} (${typeCode})` : value,
      ],
      [t('REGISTRATION'), registration],
      [t('CALLSIGN'), info.callsign],
      [t('ICAO ADDRESS'), hex],
    ]),
  };
}
