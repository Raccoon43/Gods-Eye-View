import { createUsgsEarthquakeSource } from '../layers/earthquakes/source.js';
import { createEcccAirQualitySource } from '../layers/airQuality/source.js';
import { createWfigsPerimeterSource } from '../layers/perimeters/source.js';
import { createDroneAirspaceSource } from '../layers/droneAirspace/source.js';
import { createBundledCableSource } from '../layers/submarineCables/bundledSource.js';
import { createAdsbGnssSource } from '../layers/gnss/source.js';
import {
  createAirportDelaysSource,
  createDisasterAlertsSource,
  createInternetOutagesSource,
  createSpaceWeatherSource,
} from '../layers/eventPoints/feeds.js';
import { createWildlifeSightingsSource } from '../layers/wildlifeSightings/source.js';

/** Construct the existing reference feeds independently of application setup. */
export function createReferenceSources() {
  return {
    earthquakes: createUsgsEarthquakeSource(),
    'air-quality': createEcccAirQualitySource(),
    'fire-perimeters': createWfigsPerimeterSource(),
    'drone-airspace': createDroneAirspaceSource(),
    'wildlife-sightings': createWildlifeSightingsSource(),
    cables: createBundledCableSource(),
    'gnss-integrity': createAdsbGnssSource(),
    'disaster-alerts': createDisasterAlertsSource(),
    'space-weather': createSpaceWeatherSource(),
    'internet-outages': createInternetOutagesSource(),
    'airport-delays': createAirportDelaysSource(),
  };
}
