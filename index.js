const mqtt = require('mqtt');
const Astronomy = require('astronomy-engine');

function getEnv(name, defaultValue) {
    if (process.env[name]) return process.env[name];
    if (defaultValue !== undefined) return defaultValue;
    throw new Error(`Missing required environment variable: ${name}`);
}
const topicEnv = (name, def) => getEnv(name, def).replace(/^\/+|\/+$/g, '');

const LAT = parseFloat(getEnv('LATITUDE'));
const LON = parseFloat(getEnv('LONGITUDE'));
const ELEVATION = parseFloat(getEnv('ELEVATION', '0'));
const BROKER_URL = `mqtt://${getEnv('BROKER_HOST', 'localhost')}:${getEnv('BROKER_PORT', '1883')}`;
const DRY_RUN = getEnv('DRY_RUN', 'false') === 'true';

const observer = new Astronomy.Observer(LAT, LON, ELEVATION);
const SEARCH_DAYS = 370;          // > 1 year, so polar day/night is covered
const MAX_SLEEP_MS = 60 * 1000;   // wake at least this often to refresh <body>/state
const TRIGGER_WINDOW_MS = 5 * 60 * 1000;

// Event finders: (dir, t) => nearest AstroTime after (dir=+1) or before (dir=-1) t, or null.
const rise = (body) => (dir, t) => Astronomy.SearchRiseSet(body, observer, +1, t, dir * SEARCH_DAYS);
const set = (body) => (dir, t) => Astronomy.SearchRiseSet(body, observer, -1, t, dir * SEARCH_DAYS);
const alt = (body, direction, degrees) => (dir, t) =>
    Astronomy.SearchAltitude(body, observer, direction, t, dir * SEARCH_DAYS, degrees);
const hourAngle = (body, h) => (dir, t) => Astronomy.SearchHourAngle(body, observer, h, t, dir).time;
const moonPhase = (lon) => (dir, t) => Astronomy.SearchMoonPhase(lon, t, dir * 40);

function position(body, t) {
    const eq = Astronomy.Equator(body, t, observer, true, true);
    const hor = Astronomy.Horizon(t, observer, eq.ra, eq.dec); // geometric (no refraction)
    return { elevation: hor.altitude, azimuth: hor.azimuth };
}

// True if the most recent `up` event is later than the most recent `down` event.
// Falls back to `fallback` if neither happened within the search window.
function isAbove(events, up, down, fallback) {
    const u = events[up].prev, d = events[down].prev;
    return u || d ? (u ?? -Infinity) > (d ?? -Infinity) : fallback;
}

const round = (x, n = 2) => +x.toFixed(n);

const SUN = {
    name: 'sun',
    topic: topicEnv('SUN_TOPIC', topicEnv('BASE_TOPIC', 'sun')),
    // Ordered as they occur during a normal day.
    events: {
        astronomical_dawn: alt('Sun', +1, -18),
        nautical_dawn: alt('Sun', +1, -12),
        civil_dawn: alt('Sun', +1, -6),
        sunrise: rise('Sun'),
        noon: hourAngle('Sun', 0),
        sunset: set('Sun'),
        civil_dusk: alt('Sun', -1, -6),
        nautical_dusk: alt('Sun', -1, -12),
        astronomical_dusk: alt('Sun', -1, -18),
        midnight: hourAngle('Sun', 12),
    },
    // Phase is derived from the events, so it always agrees with them.
    state(now, events) {
        const { elevation, azimuth } = position('Sun', now);
        const soon = position('Sun', new Date(now.getTime() + 60 * 1000));
        const above = (up, down, deg) => isAbove(events, up, down, elevation >= deg);
        const phase =
            above('sunrise', 'sunset', -0.833) ? 'day' :
            above('civil_dawn', 'civil_dusk', -6) ? 'civil_twilight' :
            above('nautical_dawn', 'nautical_dusk', -12) ? 'nautical_twilight' :
            above('astronomical_dawn', 'astronomical_dusk', -18) ? 'astronomical_twilight' :
            'night';
        return {
            phase,
            state: {
                elevation: round(elevation),
                azimuth: round(azimuth),
                rising: soon.elevation > elevation,
                up: phase === 'day',
                phase,
            },
        };
    },
};

const MOON_PHASES = [
    'new_moon', 'waxing_crescent', 'first_quarter', 'waxing_gibbous',
    'full_moon', 'waning_gibbous', 'last_quarter', 'waning_crescent',
];
const SYNODIC_MONTH_DAYS = 29.530588;

const MOON = {
    name: 'moon',
    topic: topicEnv('MOON_TOPIC', 'moon'),
    events: {
        moonrise: rise('Moon'),
        moonset: set('Moon'),
        new_moon: moonPhase(0),
        first_quarter: moonPhase(90),
        full_moon: moonPhase(180),
        last_quarter: moonPhase(270),
    },
    state(now, events) {
        const { elevation, azimuth } = position('Moon', now);
        const soon = position('Moon', new Date(now.getTime() + 60 * 1000));
        // Ecliptic longitude difference Moon - Sun: 0 = new, 90 = first quarter, 180 = full, 270 = last quarter.
        const angle = Astronomy.MoonPhase(now);
        const phase = MOON_PHASES[Math.floor(((angle + 22.5) % 360) / 45)];
        const illumination = Astronomy.Illumination('Moon', now).phase_fraction;
        return {
            phase,
            state: {
                elevation: round(elevation),
                azimuth: round(azimuth),
                rising: soon.elevation > elevation,
                up: isAbove(events, 'moonrise', 'moonset', elevation > 0),
                phase,
                phase_angle: round(angle, 1),
                illumination: round(illumination * 100, 1),
                // Days since the last new moon.
                age_days: events.new_moon.prev
                    ? round((now - events.new_moon.prev) / 864e5, 1)
                    : round((angle / 360) * SYNODIC_MONTH_DAYS, 1),
            },
        };
    },
};

const iso = (d) => (d ? d.toISOString() : '');
const toDate = (r) => (r ? new Date(Math.round(r.date.getTime() / 1000) * 1000) : null);

// One publisher per body, each with its own connection and last will on <topic>/status.
function run(body) {
    const published = new Map();
    let client = null;
    let lastPrev = null;
    let timer = null;

    function publish(subtopic, payload, { retain = true } = {}) {
        const topic = `${body.topic}/${subtopic}`;
        const msg = payload === null ? '' : typeof payload === 'string' ? payload : JSON.stringify(payload);
        if (retain && published.get(topic) === msg) return;
        if (retain) published.set(topic, msg);
        if (subtopic !== 'state' || DRY_RUN) console.log(`${topic} ${msg}${retain ? '' : ' (trigger)'}`);
        if (client) client.publish(topic, msg, { qos: 1, retain });
    }

    // Everything published is a pure function of `now`.
    function tick() {
        clearTimeout(timer);
        const now = new Date();

        const events = {};
        for (const [name, find] of Object.entries(body.events)) {
            events[name] = { prev: toDate(find(-1, now)), next: toDate(find(+1, now)) };
        }
        const all = (k) => Object.entries(events)
            .filter(([, e]) => e[k])
            .map(([event, e]) => ({ event, time: e[k] }))
            .sort((a, b) => a.time - b.time);
        const next = all('next')[0] || null;
        const prev = all('prev').at(-1) || null;
        const { phase, state } = body.state(now, events);

        for (const [name, e] of Object.entries(events)) {
            publish(`${name}/prev`, iso(e.prev));
            publish(`${name}/next`, iso(e.next));
        }
        publish('next', next && { event: next.event, time: iso(next.time) });
        publish('prev', prev && { event: prev.event, time: iso(prev.time) });
        publish('phase', phase);
        publish('state', state);

        // Non-retained trigger when an event has just passed (not on startup, not after long downtime).
        if (lastPrev) {
            for (const [name, e] of Object.entries(events)) {
                const was = lastPrev[name];
                if (e.prev && (!was || e.prev > was) && now - e.prev < TRIGGER_WINDOW_MS) {
                    publish('event', { event: name, time: iso(e.prev) }, { retain: false });
                }
            }
        }
        lastPrev = Object.fromEntries(Object.entries(events).map(([n, e]) => [n, e.prev]));

        // Wake just after the next event, or within a minute to refresh position.
        // Capping the sleep also sidesteps setTimeout's 24.8-day limit and clock jumps.
        const untilNext = next ? next.time - now + 50 : Infinity;
        timer = setTimeout(tick, Math.max(50, Math.min(untilNext, MAX_SLEEP_MS)));
    }

    if (DRY_RUN) {
        tick();
        clearTimeout(timer);
        return;
    }

    console.log(`[${body.name}] connecting to ${BROKER_URL}, topic '${body.topic}'`);
    client = mqtt.connect(BROKER_URL, {
        connectTimeout: 5000,
        will: { topic: `${body.topic}/status`, payload: 'offline', qos: 1, retain: true },
    });
    client.on('connect', () => {
        console.log(`[${body.name}] connected`);
        published.clear();     // republish everything after (re)connect
        publish('status', 'online');
        tick();
    });
    client.on('error', (err) => console.error(`[${body.name}] mqtt error:`, err.message));
    client.on('offline', () => console.log(`[${body.name}] offline, reconnecting...`));
}

const enabled = getEnv('BODIES', 'sun,moon').split(',').map((s) => s.trim().toLowerCase());
for (const body of [SUN, MOON]) {
    if (enabled.includes(body.name)) run(body);
}
