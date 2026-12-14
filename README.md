# mqtt-sun

Publishes sun and moon events to MQTT. The previous and next time of every event is always
available as a retained message.

Calculations use [astronomy-engine](https://github.com/cosinekitty/astronomy). The service searches
forward and backward in time from "now", so polar day and night work (the next sunrise can be months away).

## Configuration

| Env           | Default     |                                           |
|---------------|-------------|-------------------------------------------|
| `LATITUDE`    | (required)  |                                           |
| `LONGITUDE`   | (required)  |                                           |
| `ELEVATION`   | `0`         | meters above sea level                    |
| `BROKER_HOST` | `localhost` |                                           |
| `BROKER_PORT` | `1883`      |                                           |
| `BODIES`      | `sun,moon`  | which bodies to publish                   |
| `SUN_TOPIC`   | `sun`       | `BASE_TOPIC` is accepted as an older name |
| `MOON_TOPIC`  | `moon`      |                                           |
| `DRY_RUN`     | `false`     | `true` prints the current state and exits |

## Topics

Each body has the same topic layout. All topics are retained unless noted. Times are ISO 8601 UTC.
An empty payload means that the event does not occur within the search window.

| Topic               | Payload |
|---------------------|---------|
| `<body>/<event>/prev` | `2026-03-20T05:52:10.000Z` |
| `<body>/<event>/next` | `2026-03-21T05:49:31.000Z` |
| `<body>/prev`       | `{"event":"sunrise","time":"..."}`, the most recent event of any kind |
| `<body>/next`       | `{"event":"noon","time":"..."}`, the next event of any kind |
| `<body>/phase`      | see below |
| `<body>/state`      | JSON, updated every minute, see below |
| `<body>/event`      | `{"event":"sunset","time":"..."}`, not retained, sent when an event occurs |
| `<body>/status`     | `online` / `offline` (last will) |

### Sun

Events: `astronomical_dawn`, `nautical_dawn`, `civil_dawn`, `sunrise`, `noon`, `sunset`,
`civil_dusk`, `nautical_dusk`, `astronomical_dusk`, `midnight`.

`sun/phase`: `day`, `civil_twilight`, `nautical_twilight`, `astronomical_twilight` or `night`.

`sun/state`: `{"elevation":12.3,"azimuth":180.1,"rising":true,"up":true,"phase":"day"}`

Twilight thresholds: civil −6°, nautical −12°, astronomical −18°. Sunrise and sunset are when the
upper edge of the sun touches the horizon, with standard refraction.

### Moon

Events: `moonrise`, `moonset`, `new_moon`, `first_quarter`, `full_moon`, `last_quarter`.

`moon/phase`: `new_moon`, `waxing_crescent`, `first_quarter`, `waxing_gibbous`, `full_moon`,
`waning_gibbous`, `last_quarter` or `waning_crescent`. Each name covers 45° of `phase_angle`,
centered on 0°, 45°, 90° and so on.

`moon/state`:

```json
{"elevation":2.4,"azimuth":237.6,"rising":false,"up":true,"phase":"waxing_crescent",
 "phase_angle":62.4,"illumination":27,"age_days":5.8}
```

- `phase_angle`: 0 is new moon, 90 is first quarter, 180 is full moon, 270 is last quarter.
- `illumination`: the lit part of the disk, in percent.
- `age_days`: days since the last new moon.

Elevation in `<body>/state` is geometric (no refraction). `up` follows the rise and set events.
