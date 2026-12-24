/**
 * Workaround for Cesium rebuilding a whole billboard or point collection each
 * time its contacts pause.
 *
 * `computeNewBuffersUsage` marks a property 'stream' in a frame that changed it
 * and 'static' again in the first frame that did not. `update` destroys every
 * vertex buffer and rewrites all contacts whenever a mark changes. Aircraft
 * step 12 times a second, so each step is followed by a still frame: a
 * worldwide fleet of 8,700 aircraft was rebuilt 24 times a second, which made
 * the globe stutter under a finger and heated phones.
 *
 * Here a property that changed once stays 'stream'. The mark is only a hint to
 * the graphics driver, so the picture is the same.
 *
 * @module app/vertexBufferCompat
 */
import * as Cesium from 'cesium';

function computeNewBuffersUsage() {
  const usage = this._buffersUsage;
  const changes = this._propertiesChanged;
  const { STREAM_DRAW } = Cesium.BufferUsage;
  let marked = false;
  for (let k = 0; k < changes.length; k++) {
    if (changes[k] === 0 || usage[k] === STREAM_DRAW) continue;
    usage[k] = STREAM_DRAW;
    marked = true;
  }
  return marked;
}

/** Applies to every billboard, label and point collection. Idempotent. */
export function keepVertexBuffers() {
  for (const { prototype } of [
    Cesium.BillboardCollection,
    Cesium.PointPrimitiveCollection,
  ])
    prototype.computeNewBuffersUsage = computeNewBuffersUsage;
}
