import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { keepVertexBuffers } from './vertexBufferCompat.js';

/** Whether Cesium rebuilds the collection in: a move, a still frame, a move. */
function rebuilds(Collection) {
  const collection = new Collection();
  const contact = collection.add({ position: new Cesium.Cartesian3(1, 0, 0) });
  const frame = (x) => {
    if (x) contact.position = new Cesium.Cartesian3(x, 0, 0);
    const rebuild = collection.computeNewBuffersUsage();
    // `update` forgets the changes when it rebuilds.
    if (rebuild) collection._propertiesChanged.fill(0);
    return rebuild;
  };
  return [frame(2), frame(), frame(3)];
}

test('contacts that pause between moves no longer rebuild their collection', () => {
  const collections = [
    Cesium.BillboardCollection,
    Cesium.PointPrimitiveCollection,
  ];
  // The fault itself. Once this fails, Cesium has changed and the workaround
  // has to be checked again.
  for (const Collection of collections)
    assert.deepEqual(rebuilds(Collection), [true, true, true]);

  keepVertexBuffers();
  for (const Collection of collections)
    assert.deepEqual(rebuilds(Collection), [true, false, false]);
});
