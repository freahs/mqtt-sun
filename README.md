# mqtt-sun

Publishes sun events (sunrise, sunset, twilight, noon, midnight) to MQTT so the previous
and next occurrence of every event is always available as a retained message.

Calculations use [astronomy-engine](https://github.com/cosinekitty/astronomy), searching
forward/backward in time from "now", so polar day/night is handled (next sunrise may be months away).

## Configuration

| Env          | Default     |                                         |
|--------------|-------------|-----------------------------------------|
| `LATITUDE`   | (required)  |                                         |
| `LONGITUDE`  | (required)  |                                         |
| `ELEVATION`  | `0`         | metres above sea level                  |
| `BROKER_HOST`| `localhost` |                                         |
| `BROKER_PORT`| `1883`      |                                         |
| `BASE_TOPIC` | `sun`       |                                         |
| `DRY_RUN`    | `false`     | `true` prints the current state and exits |

## Topics

All retained unless noted. Times are ISO 8601 UTC; empty payload = no occurrence within ~1 year.

| Topic                    | Payload |
|--------------------------|---------|
| `sun/<event>/prev`       | `2026-03-20T05:52:10.000Z` |
| `sun/<event>/next`       | `2026-03-21T05:49:31.000Z` |
| `sun/prev`               | `{"event":"sunrise","time":"..."}` most recent event of any kind |
| `sun/next`               | `{"event":"noon","time":"..."}` upcoming event of any kind |
| `sun/phase`              | `day` \| `civil_twilight` \| `nautical_twilight` \| `astronomical_twilight` \| `night` |
| `sun/state`              | `{"elevation":12.3,"azimuth":180.1,"rising":true,"phase":"day"}` (every minute) |
| `sun/event`              | `{"event":"sunset","time":"..."}` **not retained**, fired as an event happens |
| `sun/status`             | `online` / `offline` (last will) |

`<event>` is one of `astronomical_dawn`, `nautical_dawn`, `civil_dawn`, `sunrise`, `noon`,
`sunset`, `civil_dusk`, `nautical_dusk`, `astronomical_dusk`, `midnight`.

Twilight thresholds: civil −6°, nautical −12°, astronomical −18°. Sunrise/sunset is the upper
limb on the horizon with standard refraction. Elevation in `sun/state` is geometric (no refraction).
