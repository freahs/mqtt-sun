const mqtt = require('mqtt');
const Astronomy = require('astronomy-engine');

function getEnv(name, defaultValue) {
    if (process.env[name]) return process.env[name];
    if (defaultValue !== undefined) return defaultValue;
    throw new Error(`Missing required environment variable: ${name}`);
}

const LAT = parseFloat(getEnv('LATITUDE'));
const LON = parseFloat(getEnv('LONGITUDE'));
const ELEVATION = parseFloat(getEnv('ELEVATION', '0'));
const BROKER_URL = `mqtt://${getEnv('BROKER_HOST', 'localhost')}:${getEnv('BROKER_PORT', '1883')}`;
const BASE_TOPIC = getEnv('BASE_TOPIC', 'sun').replace(/^\/+|\/+$/g, '');
const DRY_RUN = getEnv('DRY_RUN', 'false') === 'true';

const observer = new Astronomy.Observer(LAT, LON, ELEVATION);
const SEARCH_DAYS = 370;          // > 1 year, so polar day/night is covered
const MAX_SLEEP_MS = 60 * 1000;   // wake at least this often to refresh sun/state
const TRIGGER_WINDOW_MS = 5 * 60 * 1000;

// Each event: find(t, dir) returns the nearest occurrence after (dir=+1) or before (dir=-1) t, or null.
const rise = (dir, t) => Astronomy.SearchRiseSet('Sun', observer, +1, t, dir * SEARCH_DAYS);
const set = (dir, t) => Astronomy.SearchRiseSet('Sun', observer, -1, t, dir * SEARCH_DAYS);
const alt = (direction, degrees) => (dir, t) =>
    Astronomy.SearchAltitude('Sun', observer, direction, t, dir * SEARCH_DAYS, degrees);
const hourAngle = (h) => (dir, t) => Astronomy.SearchHourAngle('Sun', observer, h, t, dir).time;

// Ordered as they occur during a normal day.
const EVENTS = {
    astronomical_dawn: alt(+1, -18),
    nautical_dawn: alt(+1, -12),
    civil_dawn: alt(+1, -6),
    sunrise: rise,
    noon: hourAngle(0),
    sunset: set,
    civil_dusk: alt(-1, -6),
    nautical_dusk: alt(-1, -12),
    astronomical_dusk: alt(-1, -18),
    midnight: hourAngle(12),
};

function find(name, dir, t) {
    const r = EVENTS[name](dir, t);
    return r ? new Date(Math.round(r.date.getTime() / 1000) * 1000) : null;
}

// Phase derived from the events themselves (not elevation), so it always agrees with them:
// we're above a threshold if its most recent upward crossing is later than its most recent downward one.
const PHASES = [
    ['day', 'sunrise', 'sunset', -0.833],
    ['civil_twilight', 'civil_dawn', 'civil_dusk', -6],
    ['nautical_twilight', 'nautical_dawn', 'nautical_dusk', -12],
    ['astronomical_twilight', 'astronomical_dawn', 'astronomical_dusk', -18],
];

function phaseOf(events, elevation) {
    for (const [phase, up, down, degrees] of PHASES) {
        const u = events[up].prev, d = events[down].prev;
        const above = u || d ? (u ?? -Infinity) > (d ?? -Infinity) : elevation >= degrees;
        if (above) return phase;
    }
    return 'night';
}

function sunPosition(t) {
    const eq = Astronomy.Equator('Sun', t, observer, true, true);
    const hor = Astronomy.Horizon(t, observer, eq.ra, eq.dec); // geometric, matches twilight definitions
    return { elevation: hor.altitude, azimuth: hor.azimuth };
}

// Everything published is a pure function of `now`.
function computeState(now) {
    const events = {};
    for (const name of Object.keys(EVENTS)) {
        events[name] = { prev: find(name, -1, now), next: find(name, +1, now) };
    }
    const byTime = (a, b) => a.time - b.time;
    const all = (k) => Object.entries(events)
        .filter(([, e]) => e[k])
        .map(([event, e]) => ({ event, time: e[k] }));
    const next = all('next').sort(byTime)[0] || null;
    const prev = all('prev').sort(byTime).at(-1) || null;

    const { elevation, azimuth } = sunPosition(now);
    const soon = sunPosition(new Date(now.getTime() + 60 * 1000));
    return {
        events, next, prev,
        position: {
            elevation: +elevation.toFixed(2),
            azimuth: +azimuth.toFixed(2),
            rising: soon.elevation > elevation,
            phase: phaseOf(events, elevation),
        },
    };
}

const iso = (d) => (d ? d.toISOString() : '');
const published = new Map();
let client;

function publish(subtopic, payload, { retain = true, force = false } = {}) {
    const topic = `${BASE_TOPIC}/${subtopic}`;
    const msg = typeof payload === 'string' ? payload : JSON.stringify(payload);
    if (retain && !force && published.get(topic) === msg) return;
    if (retain) published.set(topic, msg);
    console.log(`${topic} ${msg}${retain ? '' : ' (trigger)'}`);
    if (!DRY_RUN) client.publish(topic, msg, { qos: 1, retain });
}

let lastPrev = null;
let timer = null;

function tick() {
    clearTimeout(timer);
    const now = new Date();
    const s = computeState(now);

    for (const [name, e] of Object.entries(s.events)) {
        publish(`${name}/prev`, iso(e.prev));
        publish(`${name}/next`, iso(e.next));
    }
    publish('next', s.next && { event: s.next.event, time: iso(s.next.time) });
    publish('prev', s.prev && { event: s.prev.event, time: iso(s.prev.time) });
    publish('phase', s.position.phase);
    publish('state', s.position);

    // Non-retained trigger when an event has just passed (not on startup, not after long downtime).
    if (lastPrev) {
        for (const [name, e] of Object.entries(s.events)) {
            const was = lastPrev[name];
            if (e.prev && (!was || e.prev > was) && now - e.prev < TRIGGER_WINDOW_MS) {
                publish('event', { event: name, time: iso(e.prev) }, { retain: false });
            }
        }
    }
    lastPrev = Object.fromEntries(Object.entries(s.events).map(([n, e]) => [n, e.prev]));

    // Wake just after the next event, or within a minute to refresh position.
    // Capping the sleep also sidesteps setTimeout's 24.8-day limit and clock jumps.
    const untilNext = s.next ? s.next.time - now + 50 : Infinity;
    timer = setTimeout(tick, Math.max(50, Math.min(untilNext, MAX_SLEEP_MS)));
}

if (DRY_RUN) {
    tick();
    clearTimeout(timer);
} else {
    console.log(`connecting to ${BROKER_URL}, base topic '${BASE_TOPIC}'`);
    client = mqtt.connect(BROKER_URL, {
        connectTimeout: 5000,
        will: { topic: `${BASE_TOPIC}/status`, payload: 'offline', qos: 1, retain: true },
    });
    client.on('connect', () => {
        console.log('connected');
        published.clear();     // republish everything after (re)connect
        publish('status', 'online');
        tick();
    });
    client.on('error', (err) => console.error('mqtt error:', err.message));
    client.on('offline', () => console.log('offline, reconnecting...'));
}
