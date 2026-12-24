import { h, shallowRef } from 'vue';
import { flightDetailModel } from './flightDetailModel.js';
import FlightDetailCard from './views/panels/FlightDetailCard.vue';

/** The sheet follows the live record; the record itself updates more slowly. */
const REFRESH_MS = 1000;
/** adsb.fi allows one request a second, shared with the live-feed fallback. */
const EXTRAS_MS = 10_000;
const EXTRAS_RETRY_MS = 60_000;
/** The tap that selects an aircraft also clicks the card it just opened. */
const SETTLE_MS = 400;

/**
 * The phone's flight detail sheet. It belongs to tracking: it opens small when
 * an aircraft is selected, grows on request, and closing it stops tracking.
 * CSS (styles/flight-detail.css) decides when the sheet may be seen; body
 * carries `data-flight-card` (`short` or `full`) for that.
 * @param {object} input
 * @param {Record<string, object>} input.layers Flight layers by layer id;
 *   `flights` also answers for the extras and the photo.
 * @param {{mount: Function}} input.ui View runtime.
 * @param {Document} [input.documentRef]
 * @param {Window} [input.windowRef]
 * @param {() => number} [input.now]
 * @returns {{destroy: () => void}}
 */
export function createFlightDetailCard({
  layers,
  ui,
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  now = () => Date.now(),
}) {
  const { body } = documentRef;
  const view = shallowRef(null);
  const expanded = shallowRef(false);
  /** Photos found this session, and `null` for aircraft that have none. */
  const photos = new Map();
  let selected = null;
  let timer = null;

  const host = documentRef.createElement('div');
  host.id = 'flight-detail';
  body.append(host);
  const visible = () => host.getClientRects().length > 0;

  // The map credits stay readable above the sheet, whatever its height.
  const measure = () => {
    if (!visible()) return body.style.removeProperty('--flight-card-cover');
    const cover = windowRef.innerHeight - host.getBoundingClientRect().top;
    body.style.setProperty('--flight-card-cover', `${Math.round(cover)}px`);
  };
  const resize = windowRef.ResizeObserver
    ? new windowRef.ResizeObserver(measure)
    : null;
  resize?.observe(host);

  async function loadPhoto(target, { registration, typeName, typeCode }) {
    if (!registration || target.photoFor === registration) return;
    target.photoFor = registration;
    try {
      if (!photos.has(registration))
        photos.set(
          registration,
          await layers.flights.getAircraftPhoto(registration, {
            type: typeName || typeCode,
            signal: target.lifetime.signal,
          }),
        );
      target.photo = photos.get(registration);
    } catch {
      // Not remembered: the next selection of this aircraft asks again.
    }
    if (selected === target) refresh();
  }

  async function loadExtras(target) {
    if (now() < target.extrasDue) return;
    target.extrasDue = Infinity; // One request at a time.
    try {
      target.extras = await layers.flights.getAircraftExtras(target.id, {
        signal: target.lifetime.signal,
      });
      target.extrasDue = now() + EXTRAS_MS;
    } catch {
      target.extras = null; // Old readings must not pass for live ones.
      target.extrasDue = now() + EXTRAS_RETRY_MS;
    }
    if (selected === target) refresh();
  }

  function refresh() {
    const info = layers[selected.layerId].getTrackedInfo?.();
    if (info?.icao24 !== selected.id) return clear();
    view.value = {
      ...flightDetailModel(info, selected.extras),
      photo: selected.photo,
    };
    if (documentRef.hidden || !visible()) return;
    void loadPhoto(
      selected,
      info.registration || !selected.extras ? info : selected.extras,
    );
    if (expanded.value) void loadExtras(selected);
  }

  function setExpanded(next) {
    expanded.value = next;
    body.dataset.flightCard = next ? 'full' : 'short';
    refresh();
  }

  function clear() {
    selected?.lifetime.abort();
    selected = null;
    view.value = null;
    windowRef.clearInterval(timer);
    timer = null;
    delete body.dataset.flightCard;
  }

  function stopTracking() {
    layers[selected.layerId].stopTracking({ origin: 'user' });
  }

  function onSelected({ detail }) {
    if (!detail || !Object.hasOwn(layers, detail.layerId)) return;
    if (selected?.id === detail.id && selected.layerId === detail.layerId)
      return;
    clear();
    selected = {
      layerId: detail.layerId,
      id: detail.id,
      since: now(),
      lifetime: new AbortController(),
      extras: null,
      extrasDue: 0,
      photo: null,
      photoFor: null,
    };
    timer = windowRef.setInterval(refresh, REFRESH_MS);
    setExpanded(false);
  }

  const settled = () => selected && now() - selected.since >= SETTLE_MS;

  function onCleared({ detail }) {
    if (selected?.id === detail?.id && selected?.layerId === detail?.layerId)
      clear();
  }

  /** Whether nothing covers the card's top edge, such as settings or voice. */
  const onTop = () => {
    const box = host.getBoundingClientRect();
    return host.contains(
      documentRef.elementFromPoint(box.left + box.width / 2, box.top + 8),
    );
  };

  // Android's Back button arrives as Escape (MainActivity.java). It is taken
  // before the flight layers see it: they stop tracking on any Escape, also
  // when it only makes the card small, and would leave the app behind.
  function onKey(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!selected || !onTop()) return;
    event.preventDefault();
    event.stopPropagation();
    if (expanded.value) setExpanded(false);
    else stopTracking();
  }

  windowRef.addEventListener('gev:awareness-subject-selected', onSelected);
  windowRef.addEventListener('gev:awareness-subject-cleared', onCleared);
  documentRef.addEventListener('keydown', onKey, true);

  const unmount = ui.mount(
    {
      setup: () => () =>
        view.value
          ? h(FlightDetailCard, {
              flight: view.value,
              expanded: expanded.value,
              onExpand: (next) => settled() && setExpanded(next),
              onClose: () => settled() && stopTracking(),
              onPhotoError: () => {
                if (!selected) return;
                photos.delete(selected.photoFor);
                selected.photo = null;
                refresh();
              },
            })
          : null,
    },
    host,
  );

  return {
    destroy() {
      clear();
      windowRef.removeEventListener(
        'gev:awareness-subject-selected',
        onSelected,
      );
      windowRef.removeEventListener('gev:awareness-subject-cleared', onCleared);
      documentRef.removeEventListener('keydown', onKey, true);
      resize?.disconnect();
      body.style.removeProperty('--flight-card-cover');
      unmount();
      host.remove();
    },
  };
}
