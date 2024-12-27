const mqtt = require('mqtt');
const suncalc = require('suncalc');

function getEnv(name, defaultValue) {
    if (process.env[name]) {
        return process.env[name];
    } else if (defaultValue !== undefined) {
        return defaultValue;
    } else {
        throw new Error(`Missing required environment variable: ${name}`);
    }
}

const LAT = parseFloat(getEnv('LATITUDE'));
const LON = parseFloat(getEnv('LONGITUDE'));
const BROKER_HOST = getEnv('BROKER_HOST', 'localhost')
const BROKER_PORT = getEnv('BROKER_PORT', '1883')
const BROKER_URL = `mqtt://${BROKER_HOST}:${BROKER_PORT}`;
const ROOT_TOPIC = getEnv('ROOT_TOPIC', '');


function getSunEvents(date) {
    if (date === undefined) throw new Error('now is required');
    const times = suncalc.getTimes(date, LAT, LON);
    return {
        '/sun/sunrise': times.sunrise,
        '/sun/sunrise/start': times.sunrise,
        '/sun/sunrise/end': times.sunriseEnd,
        '/sun/noon': times.solarNoon,
        '/sun/sunset/start': times.sunsetStart,
        '/sun/sunset/end': times.sunset,
        '/sun/sunset': times.sunset,
        '/sun/nadir': times.nadir,
    };
}

function getNextSunEventTime(name, time) {
    const t0 = time.getTime();
    for (let h = -24; h < 365 * 24; h++) {
        const events = getSunEvents(new Date(t0 + h * 60 * 60 * 1000));
        if (events[name] !== null && events[name] > time) return events[name];
    }
    throw new Error(`Failed to find next ${name}`);
}

function publishEvent(name, time) {
    
    const delay = time - new Date();
    if (delay < 0) throw new Error('delay must be positive');

    const h = Math.trunc(delay / 1000 / 60 / 60);
    const m = Math.trunc(delay / 1000 / 60 % 60);
    const s = Math.trunc(delay / 1000 % 60);

    const msg = time.toJSON();
    let topic = ROOT_TOPIC
    topic = topic.startsWith('/') || topic.length === 0 ? topic : `/${topic}`;
    topic = topic.endsWith('/') ? topic.slice(0, -1) : topic;
    topic += name;
    
    console.log(`publishing ${msg} to ${topic} (${h}h ${m}m ${s}s until event)`);
    client.publish(topic, msg, { qos: 2, retain: true });

    const next = getNextSunEventTime(name, time);
    setTimeout(() => publishEvent(name, next), delay);
}

function on_client_connect() {
    console.log('Connected to broker');
    const now = new Date();
    Object.entries(getSunEvents(now)).forEach(([name, time]) => {
        if (time < now) time = getNextSunEventTime(name, time);
        publishEvent(name, time);
    });
}

function on_client_error(error) {
    console.error('Error:', error);
    throw error;
}

function on_client_close() {
    console.log('Connection closed');
    throw new Error('Connection closed');
}


console.log(`connecting to ${BROKER_URL}`);
const client = mqtt.connect(BROKER_URL, { connectTimeout: 5000 })
    .on('connect', on_client_connect)
    .on('error', on_client_error)
    .on('close', on_client_close);
