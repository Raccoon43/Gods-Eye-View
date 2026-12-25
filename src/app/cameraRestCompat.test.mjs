import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { keepCameraAtRest } from './cameraRestCompat.js';

const { toDegrees, toRadians } = Cesium.Math;
const scene = {
  mapProjection: new Cesium.GeographicProjection(),
  mode: Cesium.SceneMode.SCENE3D,
  drawingBufferWidth: 411,
  drawingBufferHeight: 855,
  cameraEventWaitTime: 500,
};

/** Frames in which Cesium's own check sees the camera move, of 120. */
function movingFrames(camera) {
  const view = { camera, _cameraClone: new Cesium.Camera(scene) };
  const { checkForCameraUpdates } = Cesium.View.prototype;
  checkForCameraUpdates.call(view, scene);
  let moving = 0;
  for (let frame = 0; frame < 120; frame++) {
    // What the compass and the HUD do.
    void camera.heading;
    void camera.pitch;
    void camera.roll;
    if (checkForCameraUpdates.call(view, scene)) moving++;
  }
  return moving;
}

test('reading the heading no longer moves a resting camera', () => {
  const camera = new Cesium.Camera(scene);
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(148.31, 29.08, 11943),
    orientation: { heading: toRadians(290), pitch: toRadians(-52), roll: 0 },
  });
  // The fault itself. Once this fails, Cesium has changed and the workaround
  // has to be checked again.
  assert.notEqual(movingFrames(camera), 0);

  keepCameraAtRest(camera);
  assert.equal(movingFrames(camera), 0);
  assert.ok(Math.abs(toDegrees(camera.heading) - 290) < 1e-6);
  assert.ok(Math.abs(toDegrees(camera.pitch) + 52) < 1e-6);

  // A real move still counts, and the next reading does not take it back.
  const before = Cesium.Cartesian3.clone(camera.position);
  camera.moveForward(10);
  void camera.heading;
  const moved = Cesium.Cartesian3.distance(before, camera.position);
  assert.ok(Math.abs(moved - 10) < 1e-6);
});
