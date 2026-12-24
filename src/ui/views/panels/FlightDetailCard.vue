<script setup>
import { t } from '../../../i18n/index.js';

// The tracked aircraft's details. Small it names the flight and its route;
// full it adds the photo and every reading. The controller supplies the text.
const props = defineProps({
  flight: { type: Object, required: true },
  expanded: { type: Boolean, required: true },
});
const emit = defineEmits(['expand', 'close', 'photo-error']);
const PHOTO_SITE = 'Wikimedia Commons'; // i18n-ignore: name of the site
const fail = () => emit('photo-error');

// The handle can be tapped or swiped, like the sheet it stands for.
const SWIPE_PX = 30;
let startY = 0;
function endSwipe(event) {
  const pulled = event.changedTouches[0].clientY - startY;
  if (Math.abs(pulled) < SWIPE_PX) return;
  // The tap that would follow must not undo the swipe.
  if (event.cancelable) event.preventDefault();
  if (pulled < 0 !== props.expanded) emit('expand', pulled < 0);
}
</script>

<template>
  <section class="flight-detail" :class="{ full: expanded }" :aria-label="t('Flight details')">
    <header class="flight-detail-head" @touchstart.passive="startY = $event.touches[0].clientY" @touchend="endSwipe">
      <button type="button" class="flight-detail-toggle" :aria-expanded="String(expanded)" :aria-label="t('All flight details')" @click="emit('expand', !expanded)"></button>
      <img v-if="flight.photo && !expanded" class="flight-detail-thumb" :src="flight.photo.src" alt="" referrerpolicy="no-referrer" @error="fail" />
      <div class="flight-detail-name">
        <h2>{{ flight.title }} <small v-if="flight.callsign">{{ flight.callsign }}</small> <em v-if="flight.stale">{{ t('STALE') }}</em></h2>
        <p v-if="flight.airline">{{ flight.airline }}</p>
        <p v-if="flight.aircraft">{{ flight.aircraft }}</p>
      </div>
      <button type="button" class="flight-detail-close" :aria-label="t('Stop tracking')" @click="emit('close')"><span class="material-symbols-outlined" aria-hidden="true">close</span></button>
    </header>
    <p v-if="flight.emergency" class="flight-detail-alert" role="alert">{{ flight.emergency }}</p>
    <div class="flight-detail-body">
      <figure v-if="flight.photo && expanded" class="flight-detail-photo">
        <a :href="flight.photo.link" target="_blank" rel="noopener noreferrer">
          <img :src="flight.photo.src" :alt="t('Photo of {name}', { name: flight.title })" referrerpolicy="no-referrer" @error="fail" />
          <figcaption><bdi dir="ltr">© {{ [flight.photo.author, flight.photo.year].filter(Boolean).join(', ') }} · {{ flight.photo.licence }} · {{ PHOTO_SITE }}</bdi></figcaption>
        </a>
      </figure>
      <div v-if="flight.route" class="flight-detail-route">
        <div class="flight-detail-airport">
          <strong>{{ flight.route.from.code }}</strong>
          <span>{{ flight.route.from.name }}</span>
          <small v-if="expanded">{{ flight.route.from.airport }}</small>
        </div>
        <div class="flight-detail-airport to">
          <strong>{{ flight.route.to.code }}</strong>
          <span>{{ flight.route.to.name }}</span>
          <small v-if="expanded">{{ flight.route.to.airport }}</small>
        </div>
        <div v-if="flight.route.percent !== null" class="flight-detail-progress" :style="{ '--flown': `${flight.route.percent}%` }" aria-hidden="true"><span class="material-symbols-outlined">flight</span></div>
        <p v-if="flight.route.left">{{ flight.route.left }}</p>
      </div>
      <p v-else class="flight-detail-note">{{ t('ROUTE DATA UNAVAILABLE') }}</p>
      <template v-if="expanded">
        <dl v-for="(rows, part) in [flight.live, flight.airframe]" :key="part" class="flight-detail-readings">
          <div v-for="row in rows" :key="row.label">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </div>
        </dl>
        <p v-if="flight.route" class="flight-detail-note">{{ t('The route is looked up by flight number and can differ today.') }}</p>
      </template>
    </div>
  </section>
</template>
