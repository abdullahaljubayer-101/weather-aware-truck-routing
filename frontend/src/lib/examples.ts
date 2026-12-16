import type { Place } from '../api/types'

/**
 * Demo trips under the truck router's ~930-mile limit that answer quickly. They fill in places only:
 * the departure stays the user's, and all weather is the live forecast. Albany → Portland crosses
 * northern New England, where winter storms often bring heavy snow (used in the demo video).
 */
export const EXAMPLES: { name: string; origin: Place; destination: Place }[] = [
  {
    name: 'Chicago → Minneapolis',
    origin: { label: 'Chicago, Illinois', lat: 41.8781, lon: -87.6298, timezone: 'America/Chicago' },
    destination: { label: 'Minneapolis, Minnesota', lat: 44.9778, lon: -93.265 },
  },
  {
    name: 'Dallas → Denver',
    origin: { label: 'Dallas, Texas', lat: 32.7767, lon: -96.797, timezone: 'America/Chicago' },
    destination: { label: 'Denver, Colorado', lat: 39.7392, lon: -104.9903 },
  },
  {
    name: 'Albany → Portland, ME',
    origin: { label: 'Albany, New York', lat: 42.6526, lon: -73.7562, timezone: 'America/New_York' },
    destination: { label: 'Portland, Maine', lat: 43.6591, lon: -70.2568 },
  },
]
