// Usage: node tests/govee.test.mjs GoveeFixed.js [1|2]    (2 also runs the phase 1 checks)
// Loads the add-on against stubbed SignalRGB globals. No network, no lights needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const [file, phase = '2'] = process.argv.slice(2);
const sent = [];
globalThis.__udp = {createSocket: () => ({
	BoundState: 1, state: 1, on() {}, bind() {}, connect() {}, write() {}, disconnect() {}, close() {},
	send(m) { sent.push(JSON.parse(m).msg); return 1; }, address: () => ({port: 1}), remoteAddress: () => ''
})};
const tmp = path.join(os.tmpdir(), `govee_${process.pid}.mjs`);
const IMPORT = 'import udp from "@SignalRGB/udp";';
const code = fs.readFileSync(file, 'utf8');
if (!code.includes(IMPORT)) throw new Error('udp import line not found');
fs.writeFileSync(tmp, code.replace(IMPORT, 'const udp = globalThis.__udp;'));

let failed = 0, n = 0;
const check = (name, got, want) => {
	const ok = JSON.stringify(got) === JSON.stringify(want);
	if (!ok) failed++;
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
};

async function start(store) {
	const started = [], list = [];
	globalThis.service = {
		log() {}, broadcast() {}, updateController() {}, suppressController() {}, controllers: list,
		getController: id => list.find(c => c.obj.id === id)?.obj,
		addController: obj => list.push({id: obj.id, obj}),
		removeController: obj => { const i = list.findIndex(c => c.obj === obj); if (i >= 0) list.splice(i, 1); },
		announceController: obj => started.push(obj.id),
		getSetting: (a, b) => store[a + b], saveSetting: (a, b, v) => { store[a + b] = v; }, removeSetting: (a, b) => { delete store[a + b]; }
	};
	const mod = await import(`${pathToFileURL(tmp)}?${n++}`);
	const d = globalThis.discovery = new mod.DiscoveryService();
	d.Update();
	return {mod, d, started, list, store};
}

const A = {id: 'aa:aa:aa:aa:aa:01', ip: '192.0.2.1', sku: 'H1370', device: 'DEV1'};
const B = {id: 'aa:aa:aa:aa:aa:02', ip: '192.0.2.2', sku: 'H6076', device: 'DEV2'};
const info = {name: 'Unknown', supportDreamView: false, supportRazer: false, deviceImage: ''};
const saved = l => [l.id, {id: l.id, paired: true, ip: l.ip, name: 'Unknown Govee SKU', sku: 'Unknown Govee SKU', GoveeInfo: info}];
const cache = (...entries) => ({ipCachecache: JSON.stringify(entries)});
const reply = (l, withId) => ({id: withId ? l.id : undefined, ip: l.ip, response: JSON.stringify({msg: {cmd: 'scan', data: {ip: l.ip, sku: l.sku, device: l.device}}})});

// ---- Phase 1
let t = await start(cache(saved(A), saved(B)));
check('1a saved lights start once', t.started, [A.id, B.id]);

let u = await start({});
u.d.Discovered(reply(A, true)); u.d.Update();
check('1a new light does not start before Link', u.started, []);
u.d.link(u.list[0].obj); u.d.Update();
check('1a new light starts once after Link', u.started, [A.id]);
u.d.unlink(u.list[0].obj);
u = await start(u.store);
check('1a unlinked light stays off after restart', u.started, []);

t = await start(cache(saved(A), saved(B)));
for (const l of [A, B]) t.d.forceDiscovery(reply(l, false));
for (const l of [A, B]) t.d.Discovered(reply(l, true));
t.d.Update();
check('1b replies without an id add no extra entries', t.list.map(c => c.obj.id), [A.id, B.id]);
t = await start(t.store);
check('1b real models are remembered after restart', t.list.map(c => c.obj.sku), ['H1370', 'H6076']);
u = await start(cache(saved(A), [null, {ip: B.ip, sku: B.sku, GoveeInfo: info}]));
check('1b saved entries without an id are dropped', u.list.map(c => c.obj.id), [A.id]);
u = await start({});
u.d.forceDiscovery(reply(A, false)); u.d.Discovered(reply(A, true));
check('1b manual IP check then scan gives one entry', u.list.length, 1);

// ---- One row per light
{
	const calls = {};
	const record = name => (...args) => { (calls[name] ??= []).push(args); };
	const chan = {LedCount: () => 2, SetLedLimit() {}, shouldPulseColors: () => false, getColors: () => new Array(6).fill(7)};
	const render = (sku, supportDreamView, settings = {}) => {
		for (const k of Object.keys(calls)) delete calls[k];
		Object.assign(globalThis, {
			controller: {sku, ip: A.ip, deviceImage: '', supportDreamView}, base64: {Encode: p => Array.from(p)},
			device: {log() {}, addFeature() {}, setName() {}, setImageFromUrl() {}, SetLedLimit() {}, pause() {}, channel: () => chan,
				addChannel: record('addChannel'), addProperty: record('property'), SetIsSubdeviceController: record('isController'), setSize: record('size'),
				setControllableLeds: record('leds'), color: (x, y) => [x, y, 5],
				createColorArray: (c, count) => Array.from({length: count}, () => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))).flat()},
			LightingMode: 'Canvas', forcedColor: '#010203', protocolSelect: 'Auto', blendSegments: 'Auto'
		}, settings);
		// Colors only follow once streaming has been started a few times, so run three seconds of frames.
		const realNow = Date.now;
		let clock = 1e12;
		Date.now = () => clock;
		try { t.mod.Initialize(); sent.length = 0; for (let i = 0; i < 30; i++, clock += 100) t.mod.Render(); }
		finally { Date.now = realNow; }
		return sent.filter(m => m.cmd === 'colorwc' || (m.cmd === 'razer' && Array.isArray(m.data.pt))).at(-1);
	};
	let m = render('H1370', false);
	const fan = calls.leds[0][1];
	check('3 fan is one plain device with two rings of 21', [calls.isController, calls.addChannel, calls.size, fan.length, new Set(fan.map(String)).size], [[[false]], undefined, [[[21, 21]]], 42, 42]);
	check('3 fan rings stay on the canvas', fan.flat().every(v => v >= 0 && v < 21), true);
	check('3 fan sends 42 colors without blending', [m.data.pt[4], m.data.pt[5], m.data.pt.slice(6, 9)], [0, 42, [...fan[0], 5]]);
	m = render('H61F5', false);
	check('3 strip starts at 24 segments', [calls.size, m.data.pt[5], calls.property[0][0].max], [[[[24, 1]]], 24, '100']);
	globalThis.segmentCount = '80'; t.mod.onsegmentCountChanged(); sent.length = 0; t.mod.Render();
	check('3 strip length can be changed', [calls.size.at(-1), sent.at(-1).data.pt[5]], [[[80, 1]], 80]);
	m = render('H61F5', false);
	check('3 strip length is kept after a restart', m.data.pt[5], 80);
	delete globalThis.segmentCount;
	m = render('H9999', false);
	check('3 unknown light is an adjustable strip', [calls.size, m.cmd, calls.property.length], [[[[120, 1]]], 'colorwc', 1]);
	m = render('H6076', true);
	check('3 multi-color light is a plain device', [calls.isController, calls.addChannel, calls.size, calls.leds[0][0].length, calls.leds[0][1].length], [[[false]], undefined, [[[14, 1]]], 14, 14]);
	check('3 floor lamp sends 14 colors, bottom first', [m.data.pt[5], m.data.pt.slice(6, 12), m.data.pt.slice(45, 48), m.data.pt.length], [14, [13, 0, 5, 12, 0, 5], [0, 0, 5], 6 + 14 * 3 + 1]);
	m = render('H60A1', true);
	check('3 multi-color light sends every LED in order', [calls.size, m.data.pt[5], m.data.pt.slice(6, 12)], [[[[13, 1]]], 13, [0, 0, 5, 1, 0, 5]]);
	m = render('H6076', true, {LightingMode: 'Forced'});
	check('3 forced color fills the light', [m.data.pt.slice(6, 9), m.data.pt.slice(45, 48)], [[1, 2, 3], [1, 2, 3]]);
	// TV Mode keeps a light black, whatever the effect or Lighting Mode is.
	const colors = msg => msg.data.pt.slice(6, 6 + 3 * msg.data.pt[5]);
	check('5 TV Mode defaults to off', t.mod.ControllableParameters().find(p => p.property === 'tvMode')?.default, 'false');
	check('5 light follows the effect when the setting is missing', colors(render('H1370', false)).some(c => c), true);
	for (const mode of ['Canvas', 'Forced']) {
		m = render('H1370', false, {tvMode: true, LightingMode: mode});
		check(`5 TV Mode makes the whole fan black (${mode})`, [m.data.pt[5], colors(m).some(c => c)], [42, false]);
	}
	const power = sent.filter(x => x.cmd === 'turn').length;
	globalThis.tvMode = false; sent.length = 0; t.mod.Render();
	check('5 turning TV Mode off brings the light back', colors(sent.at(-1)).some(c => c), true);
	check('5 TV Mode never sends an on/off command', [power, sent.filter(x => x.cmd === 'turn').length], [0, 0]);
	delete globalThis.tvMode;
	const multi = [...code.matchAll(/^\t(H\w+): \{([\s\S]*?)^\t\}/gm)].find(x => /usesSubDevices: true/.test(x[2]))[1];
	render(multi, true);
	check(`3 light made of pieces (${multi}) keeps its channels`, [calls.isController, calls.addChannel.length > 1, calls.leds], [[[true]], true, undefined]);
}

// ---- Phase 2
if (phase === '2') {
	const channel = {LedCount: () => 24, SetLedLimit() {}, shouldPulseColors: () => false, getColors: () => new Array(72).fill(9)};
	Object.assign(globalThis, {
		controller: {sku: A.sku, ip: A.ip, deviceImage: ''}, base64: {Encode: () => 'x'},
		device: {log() {}, addFeature() {}, setName() {}, setImageFromUrl() {}, addChannel() {}, channel: () => channel, SetLedLimit() {}, pause() {}, SetIsSubdeviceController() {}, addProperty() {}, setSize() {}, setControllableLeds() {}, color: () => [9, 9, 9],
			createColorArray: c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))},
		LightingMode: 'Canvas', forcedColor: '#000000', protocolSelect: 'Auto', blendSegments: 'Auto'
	});
	const OFF = {cmd: 'razer', data: {pt: 'uwABsQAL'}};
	let paused = 0;
	device.pause = ms => { paused += ms; };
	const WHITE = {color: {r: 0, g: 0, b: 0}, colorTemInKelvin: 3200};
	const rgb = (r, g, b) => ({color: {r, g, b}, colorTemInKelvin: 0});
	const down = (suspending, settings = {}) => {
		Object.assign(globalThis, {shutdownColor: '#ff8800', TurnOffOnShutdown: false, shutdownMode: 'White', shutdownKelvin: '3200', sleepMode: 'Same as On Shutdown'}, settings);
		t.mod.Initialize(); sent.length = 0; paused = 0; t.mod.Shutdown(suspending);
		return [sent[0].cmd, ...sent.slice(1).map(m => m.cmd === 'colorwc' ? m.data : m)];
	};
	// A light ignores colorwc while it is streaming, and keeps the last one it accepted.
	const lightAfter = messages => messages.reduce((l, m) => m.cmd === 'razer' ? {...l, streaming: m.data.pt !== OFF.data.pt} : l.streaming ? l : {...l, shows: m.data}, {streaming: true, shows: 'effect'});
	for (const [name, suspending] of [['quitting', false], ['PC shutdown', true]]) {
		down(suspending);
		check(`2 ${name} leaves white`, lightAfter(sent), {streaming: false, shows: WHITE});
		const all = [...sent];
		check(`2 ${name} survives any two lost messages`, all.every((_, a) => all.every((_, b) => JSON.stringify(lightAfter(all.filter((_, i) => i !== a && i !== b))) === JSON.stringify({streaming: false, shows: WHITE}))), true);
		check(`2 ${name} takes under a second`, paused < 1000, true);
	}
	check('2 white temperature can be changed', down(false, {shutdownKelvin: '5000'})[1].colorTemInKelvin, 5000);
	check('2 white defaults to 3200 K', [t.mod.ControllableParameters().find(p => p.property === 'shutdownKelvin').default, down(false, {shutdownKelvin: undefined})[1].colorTemInKelvin], ['3200', 3200]);
	check('2 Black applies to sleep/shutdown only', [down(true, {sleepMode: 'Black'})[1], down(false, {sleepMode: 'Black'})[1]], [rgb(0, 0, 0), WHITE]);
	check('2 Color uses Shutdown Color', down(true, {shutdownMode: 'Color'})[1], rgb(255, 136, 0));
	check('5 light still turns white on quit and PC shutdown in TV Mode', [down(false, {tvMode: true}).at(-1), down(true, {tvMode: true}).at(-1)], [WHITE, WHITE]);
	delete globalThis.tvMode;
	check('2 turn-off setting still turns off', down(false, {TurnOffOnShutdown: true})[1], {cmd: 'turn', data: {value: 0}});

	// ---- Blink every 40 seconds. Runs Render against a fake clock and lists when streaming was started.
	const starts = (seconds, setting, at = () => {}) => {
		const realNow = Date.now, times = [];
		let clock = 1e12;
		Date.now = () => clock;
		try {
			globalThis.streamReminder = setting;
			t.mod.Initialize(); sent.length = 0;
			for (let ms = 0; ms <= seconds * 1000; ms += 100, clock += 100) {
				at(ms); t.mod.Render();
				if (sent.some(m => m.cmd === 'razer' && m.data.pt === 'uwABsQEK')) times.push(ms / 1000);
				sent.length = 0;
			}
		} finally { Date.now = realNow; }
		return times;
	};
	const late = times => times.filter(s => s > 5);
	check('4 streaming is not restarted while running', late(starts(600, 'Off')), []);
	check('4 reminder is off when the setting is missing', late(starts(600, undefined)), []);
	// A light that misses everything sent in the first moments, as a desk strip did. A start command that
	// arrives while the light is already showing an effect is a visible blink.
	const boot = missedMs => {
		const realNow = Date.now, light = {streaming: false, showing: false, blinks: 0};
		let clock = 1e12;
		Date.now = () => clock;
		try {
			globalThis.streamReminder = 'Off';
			sent.length = 0; t.mod.Initialize();
			for (let ms = 0; ms <= 10000; ms += 20, clock += 20) {
				t.mod.Render();
				for (const m of sent.splice(0)) {
					if (ms < missedMs || m.cmd !== 'razer') continue;
					if (m.data.pt === 'uwABsQEK') { if (light.showing) light.blinks++; light.streaming = true; }
					else if (light.streaming) light.showing = true;
				}
			}
		} finally { Date.now = realNow; }
		return light;
	};
	for (const missed of [0, 500, 1500]) check(`4 light that misses the first ${missed} ms follows without blinking`, boot(missed), {streaming: true, showing: true, blinks: 0});
	check('4 reminder can be turned back on', late(starts(130, 'Every 40 seconds')).length, 3);
	check('4 reminder defaults to off', t.mod.ControllableParameters().find(p => p.property === 'streamReminder')?.default, 'Off');
	check('4 changing the setting restarts streaming briefly', late(starts(60, 'Off', ms => { if (ms === 20000) t.mod.onstreamReminderChanged?.(); })).every(s => s >= 20 && s <= 22), true);
}

fs.unlinkSync(tmp);
console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
