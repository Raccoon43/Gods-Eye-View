import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import {
  installPhoneFrameRate,
  phoneFrameRate,
  PHONE_FRAME_RATES,
} from './phoneFrameRate.js';
import {
  holdContinuousRender,
  _resetRenderGovernorForTest,
} from '../renderGovernor.js';
import { FLEET_DR_INTERVAL_MS as FLIGHTS_STEP_MS } from '../layers/flights/policy.js';
import { FLEET_DR_INTERVAL_MS as MILITARY_STEP_MS } from '../layers/military/policy.js';

const { touch, motion, drift } = PHONE_FRAME_RATES;
const still = { touched: false, cameraMoving: false, asked: false };
const rate = (state, ...owners) =>
  phoneFrameRate({ ...still, ...state, holds: new Set(owners) });

afterEach(() => _resetRenderGovernorForTest());

test('the frame rate follows what moves on the globe', () => {
  assert.equal(rate({}), drift);
  assert.equal(rate({}, 'flights', 'satellites'), drift);
  assert.equal(rate({ asked: true }, 'flights'), motion);
  assert.equal(rate({ cameraMoving: true }, 'flights'), touch);
  assert.equal(rate({ cameraMoving: true }, 'flights', 'traffic'), touch);
  assert.equal(rate({ touched: true }, 'flights'), touch);
  // The camera of a followed aircraft never rests.
  assert.equal(
    rate({ cameraMoving: true }, 'flights', 'tracked-entity'),
    motion,
  );
  assert.equal(rate({ touched: true }, 'tracked-entity'), touch);
  assert.equal(rate({}, 'camera-verb', 'tracked-entity'), touch);
  assert.equal(rate({}, 'a-layer-added-later'), motion);
});

test('a drifting frame is long enough for every aircraft step', () => {
  for (const step of [FLIGHTS_STEP_MS, MILITARY_STEP_MS]) {
    assert.ok(1000 / drift >= step, 'a shorter frame would skip the step');
    assert.ok(1000 / drift < step * 1.1, 'a longer frame would lose steps');
  }
});

test('touch, asked frames and rest set the rate of the viewer', () => {
  let time = 0;
  const canvas = new EventTarget();
  const event = () => new Cesium.Event();
  const scene = {
    canvas,
    preUpdate: event(),
    camera: { moveStart: event(), moveEnd: event() },
  };
  const viewer = { scene, targetFrameRate: 60 };
  const at = (ms) => {
    time = ms;
    scene.preUpdate.raiseEvent();
    return viewer.targetFrameRate;
  };
  const remove = installPhoneFrameRate(viewer, () => time);
  holdContinuousRender('flights');

  assert.equal(at(0), drift);
  // Cesium's own method, so a renamed field fails here.
  Cesium.Scene.prototype.requestRender.call(scene);
  assert.equal(at(1_000), motion);
  scene._renderRequested = false; // what drawing the frame does
  assert.equal(at(1_032), motion, 'wind may miss one frame');
  assert.equal(at(1_070), drift);

  time = 20_000;
  canvas.dispatchEvent(new Event('pointerdown'));
  assert.equal(viewer.targetFrameRate, touch, 'without waiting for a frame');
  assert.equal(at(21_499), touch);
  assert.equal(at(21_500), drift);

  scene.camera.moveStart.raiseEvent();
  assert.equal(at(22_000), touch);
  scene.camera.moveEnd.raiseEvent();
  assert.equal(at(22_100), drift);

  remove();
  canvas.dispatchEvent(new Event('pointerdown'));
  assert.equal(at(22_200), drift);
});
