/**
 * Phone app only: draw the globe as often as something on it moves.
 *
 * Moving layers hold the continuous render loop, which paints 60 frames a
 * second. Their contacts move far less often, so a phone lying still painted
 * the same picture over and over and got hot. Cesium reads
 * `viewer.targetFrameRate` on every screen refresh, so a new rate counts at
 * once and a touch is never late.
 */
import { continuousRenderHolds } from '../renderGovernor.js';

/**
 * Frames per second. Each sits just above a whole part of 60 Hz, because Cesium
 * skips a frame that arrives exactly on time. `drift` is one frame for each
 * step of the aircraft layers: any faster repeats a picture, and 15 would miss
 * every second step.
 */
export const PHONE_FRAME_RATES = Object.freeze({
  touch: 62,
  motion: 31,
  drift: 12.02,
});

/** Layers whose contacts move 12 times a second (aircraft) or once (satellites). */
const DRIFTING_LAYERS = new Set(['flights', 'military', 'satellites']);

/** Owners that keep the camera moving, so its motion is no flight to a place. */
const CAMERA_OWNERS = ['tracked-entity', 'camera-orbit', 'cockpit'];

/** Covers the glide after a finger leaves the globe. */
const TOUCH_LINGER_MS = 1500;

/** Two `motion` frames: wind asks on a clock of its own and can miss one. */
const ASKED_LINGER_MS = 70;

const TOUCH_EVENTS = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'wheel',
];

/**
 * @param {object} input
 * @param {boolean} input.touched A finger is on the globe or just left it.
 * @param {boolean} input.cameraMoving The camera changed in the last moment.
 * @param {boolean} input.asked Something asks for frames: wind, a fade, a map tile.
 * @param {Set<string>} input.holds Owners of a continuous-render hold.
 * @returns {number} Frames per second.
 */
export function phoneFrameRate({ touched, cameraMoving, asked, holds }) {
  if (touched || holds.has('camera-verb')) return PHONE_FRAME_RATES.touch;
  if (cameraMoving && !CAMERA_OWNERS.some((owner) => holds.has(owner)))
    return PHONE_FRAME_RATES.touch;
  if (asked) return PHONE_FRAME_RATES.motion;
  for (const owner of holds)
    if (!DRIFTING_LAYERS.has(owner)) return PHONE_FRAME_RATES.motion;
  return PHONE_FRAME_RATES.drift;
}

/**
 * @param {Cesium.Viewer} viewer
 * @param {() => number} [now] Clock in milliseconds.
 * @returns {() => void} Remove the listeners.
 */
export function installPhoneFrameRate(viewer, now = () => performance.now()) {
  const { scene } = viewer;
  const { camera, canvas } = scene;
  let touchedAt = -Infinity;
  let askedAt = -Infinity;
  let cameraMoving = false;

  const update = () => {
    const time = now();
    // Set by `scene.requestRender()`, cleared by the next drawn frame.
    if (scene._renderRequested) askedAt = time;
    const rate = phoneFrameRate({
      touched: time - touchedAt < TOUCH_LINGER_MS,
      cameraMoving,
      asked: time - askedAt < ASKED_LINGER_MS,
      holds: continuousRenderHolds(),
    });
    if (viewer.targetFrameRate !== rate) viewer.targetFrameRate = rate;
  };
  const onTouch = () => {
    touchedAt = now();
    update();
  };

  const options = { capture: true, passive: true };
  for (const type of TOUCH_EVENTS)
    canvas.addEventListener(type, onTouch, options);
  const removers = [
    // Raised on every pass of the loop, also when no frame is drawn.
    scene.preUpdate.addEventListener(update),
    camera.moveStart.addEventListener(() => {
      cameraMoving = true;
    }),
    camera.moveEnd.addEventListener(() => {
      cameraMoving = false;
    }),
  ];
  return () => {
    for (const type of TOUCH_EVENTS)
      canvas.removeEventListener(type, onTouch, options);
    for (const remove of removers) remove();
  };
}
