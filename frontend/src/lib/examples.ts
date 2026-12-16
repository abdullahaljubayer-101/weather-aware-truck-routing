import type { Place } from '../api/types'

/**
 * Demo trips under the truck router's ~930-mile limit that answer quickly. They fill in places only:
 * the departure stays the user's, and all weather is the live forecast.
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
]
