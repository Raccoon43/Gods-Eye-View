/**
 * Workaround for Cesium moving a resting camera by a rounding error.
 *
 * Reading `camera.heading`, `pitch` or `roll` turns the camera into another
 * frame and back, which changes its axes in the last digits. The compass and
 * the HUD read them many times a second. At about 6% of all views the change
 * passes Cesium's own tolerance over and over, so the camera counted as moving
 * for good: `moveEnd` never came and the globe was drawn without end, although
 * nothing moved.
 *
 * Here a reading leaves the camera's position and axes exactly as they were.
 *
 * @module app/cameraRestCompat
 */
import * as Cesium from 'cesium';

/** The vectors a reading rounds, with the copies Cesium compares them to. */
const VECTORS = ['position', 'direction', 'up', 'right'].flatMap((name) => [
  name,
  `_${name}`,
  `_${name}WC`,
]);

/** @param {Cesium.Camera} camera */
export function keepCameraAtRest(camera) {
  for (const name of ['heading', 'pitch', 'roll']) {
    const { get } = Object.getOwnPropertyDescriptor(
      Cesium.Camera.prototype,
      name,
    );
    Object.defineProperty(camera, name, {
      configurable: true,
      enumerable: true,
      get() {
        // Brings Cesium's copies up to date, so all of them can be put back.
        void this.positionWC;
        const before = VECTORS.map((key) => Cesium.Cartesian3.clone(this[key]));
        const angle = get.call(this);
        VECTORS.forEach((key, index) =>
          Cesium.Cartesian3.clone(before[index], this[key]),
        );
        return angle;
      },
    });
  }
}
