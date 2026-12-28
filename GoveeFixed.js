import udp from "@SignalRGB/udp";
// Fork of https://gitlab.com/signalrgb/govee at 439d7bf. Local changes are marked FORK.
export function Name() { return "Govee (Fixed)"; }
export function Version() { return "1.0.9"; }
export function Type() { return "network"; }
export function Publisher() { return "Community fork"; }
export function Size() { return [22, 1]; }
/* global
controller:readonly
discovery: readonly
shutdownMode:readonly
shutdownKelvin:readonly
sleepMode:readonly
shutdownColor:readonly
LightingMode:readonly
forcedColor:readonly
TurnOffOnShutdown:readonly
protocolSelect:readonly
blendSegments:readonly
segmentCount:readonly
streamReminder:readonly
tvMode:readonly
*/
export function ControllableParameters() {
	return [
		// FORK: tvMode, shutdownMode, shutdownKelvin and sleepMode are new.
		{property:"tvMode", group:"lighting", label:"TV Mode", description: "Keeps this light black until you turn it off again. On Shutdown still applies when SignalRGB or the PC shuts down", type:"boolean", default:"false"},
		{property:"shutdownMode", group:"lighting", label:"On Shutdown", description: "What the light is left showing when SignalRGB or the PC shuts down. White uses the temperature below, Color uses Shutdown Color", type:"combobox", values:["White", "Color"], default:"White"},
		{property:"shutdownKelvin", group:"lighting", label:"Shutdown White (Kelvin)", description: "Lower is warmer. Only used when On Shutdown is White", type:"number", min:"2000", max:"9000", step:"100", default:"3200"},
		{property:"sleepMode", group:"lighting", label:"On Sleep or PC Shutdown", description: "SignalRGB reports sleep and PC shutdown the same way, so this covers both", type:"combobox", values:["Same as On Shutdown", "Black"], default:"Same as On Shutdown"},
		{property:"shutdownColor", group:"lighting", label:"Shutdown Color", description: "This color is applied to the device when the System, or SignalRGB is shutting down", min:"0", max:"360", type:"color", default:"#000000"},
		{property:"LightingMode", group:"lighting", label:"Lighting Mode", description: "Determines where the device's RGB comes from. Canvas will pull from the active Effect, while Forced will override it to a specific color", type:"combobox", values:["Canvas", "Forced"], default:"Canvas"},
		{property:"forcedColor", group:"lighting", label:"Forced Color", description: "The color used when 'Forced' Lighting Mode is enabled", min:"0", max:"360", type:"color", default:"#009bde"},
		{property:"TurnOffOnShutdown", group:"settings", label:"Turn off on unlink process", description: "This turns off the device during the unlink/disabling of the device process or shutdown of the app", type:"boolean", default:"false"},
		{property:"protocolSelect", group:"settings", label:"Protocol", description: "Determines which protocol will be used to control the device. Auto picks the best protocol this device is known to support, and is the right choice unless you're troubleshooting. (Not all protocols works on a device)", type:"combobox", values:["Auto", "Dreamview", "RazerV1", "RazerV2", "Static"], default:"Auto"},
		{property:"blendSegments", group:"settings", label:"Blend Between Segments", description: "Lets the device fade between the colors we send instead of applying each one to its own segment. Auto follows what the device library says. Softer on a strip, wrong on anything built from separate physical pieces like a curtain, where it blends across a gap that is not there in the light.", type:"combobox", values:["Auto", "On", "Off"], default:"Auto"},
		// FORK: streamReminder is new. The reminder used to be always on.
		{property:"streamReminder", group:"settings", label:"Streaming Reminder", description: "Tells the light to start streaming again every 40 seconds. This can make a light blink, so leave it Off unless the light freezes while SignalRGB is running. Changing this setting also restarts streaming", type:"combobox", values:["Off", "Every 40 seconds"], default:"Off"},
	];
}

/** @type {GoveeProtocol} */
let govee;

const UnknownSkuLedCount = 120;

/** Channels this device renders through, in the order their colors go on the wire.
 * @type {{name: string, ledCount: number}[]} */
let channels = [];

/** FORK: LED positions for a light shown as one plain device. Empty when the light uses channels.
 * @type {number[][]} */
let ledPositions = [];

/** FORK: segment count to use until the user changes it. 0 when the light has a fixed count. */
let variableDefaultCount = 0;

/** Most segments offered for a light that isn't in the library. */
const MaxSegmentCount = 255;

/** Protocol used while protocolSelect is left on "Auto". Resolved per device from the
 * library, so a device only ever gets a protocol it's known to support. */
let autoProtocol = "Static";

/** Reset per Initialize so the first outbound frame is logged once. Initialize completing
 * does not mean Render is running, and the two failure modes look identical on the device. */
let loggedFirstFrame = false;

/** Frames since Initialize. Logged periodically so a render loop that never starts, or one
 * that starts and later stops, is visible instead of silent. */
let renderCount = 0;

/** Whether the socket has been seen connected since Initialize, so the setup commands can be
 * asserted once it actually is. */
let sawConnectedSocket = false;

/** So the "not initialized yet" warning is logged once rather than every frame. */
let loggedMissingProtocol = false;

/** Whether this device should let the firmware fade between the colors we send. Seeded from the
 * library per device, since whether blending helps depends on the device being one continuous run
 * of LEDs rather than several separate pieces. */
let blendByDefault = true;

/** FORK: only used when Streaming Reminder is on. Timestamp, not a frame count -- a frame count means
 * a different interval on every device. */
const StreamingAssertInterval = 40000;

/** FORK: streaming is started several times, because a light that misses the command ignores every
 * color. No colors are sent until the last one, because a start in the middle of an effect is a blink. */
const StreamingStartRepeats = 5;
const StreamingStartGap = 500;
let streamingStartsLeft = 0;
let lastStreamingAssert = 0;

export function Initialize(){
	loggedFirstFrame = false;
	renderCount = 0;
	sawConnectedSocket = false;
	lastStreamingAssert = 0;
	streamingStartsLeft = StreamingStartRepeats;
	device.addFeature("base64");

	device.setName(controller.sku);
	device.setImageFromUrl(controller.deviceImage);

	if(UDPServer !== undefined) {
		UDPServer.stop();
		UDPServer = undefined;
	}
	//Make sure we don't have a server floating around still.

	UDPServer = new UdpSocketServer({
		ip : controller.ip,
		broadcastPort : 4003,
	});

	UDPServer.start();
	//Establish a new udp server. This is now required for using udp.send.

	fetchDeviceInfoFromTableAndConfigure();

	govee = new GoveeProtocol(controller.ip, controller.supportDreamView, controller.supportRazer);

	govee.setDeviceState(true);
	govee.SetStreamingMode(true);
}

export function Render(){
	// Initialize assigns govee only after fetchDeviceInfoFromTableAndConfigure has run, so if that
	// throws -- or Render is reached before Initialize at all -- govee is undefined and every call
	// below fails with "Cannot read property of undefined". Bail instead of throwing once per frame.
	if(govee === undefined){
		if(!loggedMissingProtocol){
			loggedMissingProtocol = true;
			device.log("Render called before the device finished initializing. Nothing to send yet.");
		}

		return;
	}

	// Uncomment to trace the render loop. Distinguishes a loop that never starts from one
	// that starts and later stops -- neither is otherwise visible, since a device holds its
	// last color rather than going dark.
	// if(renderCount % 300 === 0){
	// 	device.log(`Render tick ${renderCount}.`);
	// }

	// Initialize starts the socket and then sends the setup commands straight away, before
	// connect() has reported back, so they can go out on a socket that is not ready yet.
	// Watch for the connection landing instead and assert them then. A flag check per frame,
	// no blocking, and it works no matter how long the socket takes.
	if(!sawConnectedSocket && UDPServer !== undefined && UDPServer.connected){
		sawConnectedSocket = true;
		govee.setDeviceState(true);
		lastStreamingAssert = 0;
		streamingStartsLeft = StreamingStartRepeats;
	}

	MaintainStreaming();

	renderCount++;

	if(streamingStartsLeft === 0){
		// FORK: TV Mode sends black instead of switching the light off, so a fan isn't stopped with it.
		govee.SendRGB(typeof tvMode !== "undefined" && tvMode ? "#000000" : undefined);
	}

	device.pause(10);
}

/** FORK: starts streaming, and repeats that on a timer only if the user asks for it.
 *
 * The timer was always on, in case lights leave stream mode after a minute as the protocol reference
 * says. An H1370, an H61F5 and an H6076 all kept streaming for 90 seconds without it. */
function MaintainStreaming(){
	const sinceLast = Date.now() - lastStreamingAssert;
	const reminding = typeof streamReminder !== "undefined" && streamReminder === "Every 40 seconds" && sinceLast > StreamingAssertInterval;
	const starting = streamingStartsLeft > 0 && sinceLast >= StreamingStartGap;

	if(starting || reminding){
		streamingStartsLeft = Math.max(0, streamingStartsLeft - 1);
		lastStreamingAssert = Date.now();
		govee.SetStreamingMode(true);
	}
}

/** FORK: also gives a way to recover a light that lost power without restarting SignalRGB. */
export function onstreamReminderChanged(){
	streamingStartsLeft = StreamingStartRepeats;
}

/** FORK: how many times the shutdown color is sent. */
const ShutdownRepeats = 5;

export function Shutdown(SystemSuspending){
	// Shutdown runs on paths where Initialize never completed -- a device that failed to come up,
	// or a reload racing teardown -- so govee can be undefined here. Throwing in Shutdown is
	// particularly bad: the host discards the result on the app-exit path, so it surfaces as the
	// shutdown color silently not applying rather than as an error.
	if(govee === undefined){
		return;
	}

	// Hand control back to the device first. Anything streamed at it before this point is
	// discarded along with the stream, which is why the shutdown color never stuck.
	if(TurnOffOnShutdown){
		govee.SetStreamingMode(false);
		govee.setDeviceState(false);

		return;
	}

	// colorwc sets the device's own state, so it survives us going away. Color properties
	// arrive as objects rather than hex strings, so the conversion goes through
	// createColorArray like everywhere else. SendStaticColor skips SetStaticColor's
	// render-loop pause, which has no business running while the device is being torn down.
	//
	// FORK: SystemSuspending appears to be true during a real PC shutdown too, so always sending
	// black for it meant the shutdown color only applied when quitting the app.
	//
	// The whole sequence is repeated, spread over about half a second. It is unacknowledged UDP with
	// no later chance to correct it, and a light that misses the end of the stream ignores every
	// color after it. Repeating only the color left that one packet as a single point of failure.
	const black = SystemSuspending && sleepMode === "Black";

	for(let i = 0; i < ShutdownRepeats; i++){
		govee.SetStreamingMode(false);
		device.pause(30);

		if(black){
			govee.SendStaticColor([0, 0, 0]);
		}else if(shutdownMode === "Color"){
			govee.SendStaticColor(device.createColorArray(shutdownColor, 1, "Inline"));
		}else{
			govee.SendWhite(Number(shutdownKelvin) || 3200);
		}

		device.pause(80);
	}
}

function fetchDeviceInfoFromTableAndConfigure() {
	variableDefaultCount = 0;

	if(!GoveeDeviceLibrary.hasOwnProperty(controller.sku)){
		device.log(`SKU (${controller.sku}) not found on the library, using ${UnknownSkuLedCount} LEDs!`);
		device.setName(`Govee: ${controller.sku}`);
		// An unrecognised device gets the one protocol every Govee light accepts.
		autoProtocol = "Static";
		ConfigureVariableDevice(UnknownSkuLedCount, MaxSegmentCount);

		return;
	}

	const GoveeDeviceInfo = GoveeDeviceLibrary[controller.sku];
	blendByDefault = GoveeDeviceInfo.blendSegments ?? true;
	device.setName(`Govee ${GoveeDeviceInfo.sku} - ${GoveeDeviceInfo.name}`);
	autoProtocol = GetAutoProtocol(GoveeDeviceInfo);
	device.log(`Auto protocol for ${GoveeDeviceInfo.sku} resolved to ${autoProtocol}.`);

	// FORK: only lights made of several pieces need a controller row with channels under it.
	if(GoveeDeviceInfo.usesSubDevices){
		ConfigureChannels(GetChannelLayout(GoveeDeviceInfo));
	}else if(GoveeDeviceInfo.hasVariableLedCount){
		ConfigureVariableDevice(GoveeDeviceInfo.ledCount, GoveeDeviceInfo.maxLedCount ?? MaxSegmentCount);
	}else{
		ConfigureSingleDevice(GoveeDeviceInfo.ledCount, GoveeDeviceInfo.layout);
	}
}

function GetAutoProtocol(GoveeDeviceInfo){
	if(GoveeDeviceInfo.supportDreamView){
		return "Dreamview";
	}

	if(GoveeDeviceInfo.supportRazer){
		return "RazerV1";
	}

	// Everything else only ever responded to plain colorwc commands.
	return "Static";
}

/** Whether to let the firmware fade between the colors we send. Auto defers to the library, since
 * whether blending helps depends on the device being one continuous run of LEDs rather than
 * several separate pieces. */
function ShouldBlend(){
	if(blendSegments === "On"){
		return true;
	}

	if(blendSegments === "Off"){
		return false;
	}

	return blendByDefault;
}

function GetChannelLayout(GoveeDeviceInfo){
	// Devices built from multiple segments (paired light bars and the like) get a channel
	// each, so every segment can be given its own component.
	if(GoveeDeviceInfo.usesSubDevices){
		return GoveeDeviceInfo.subdevices.map((subdevice, index) => ({
			name: `Channel ${index + 1}`,
			ledCount: subdevice.ledCount
		}));
	}

	return [{ name: `Channel 1`, ledCount: GoveeDeviceInfo.ledCount }];
}

/** FORK: show the light as one plain device, rather than as a controller with the light repeated
 * underneath it. Without a layout of its own, a light is a row of LEDs in the order it chains them.
 * @param {{size: number[], positions: number[][]}} [layout] */
function ConfigureSingleDevice(ledCount, layout){
	channels = [];
	ledPositions = layout?.positions ?? Array.from({length: ledCount}, (_, index) => [index, 0]);

	device.SetIsSubdeviceController(false);
	device.setSize(layout?.size ?? [ledCount, 1]);
	device.setControllableLeds(ledPositions.map((_, index) => `LED ${index + 1}`), ledPositions);
}

/** FORK: for lights sold or cut to different lengths, and for unrecognised ones. */
function ConfigureVariableDevice(defaultCount, maxCount){
	device.addProperty({property: "segmentCount", group: "settings", label: "Segment Count", description: "How many separately colored segments this light has. Lower it if the light freezes or part of an effect is missing from the end. Raise it if the end of the light stays dark.", type: "number", min: "1", max: String(maxCount), step: "1", default: String(defaultCount)});
	variableDefaultCount = defaultCount;
	ConfigureSingleDevice(GetSegmentCount());
}

function GetSegmentCount(){
	const count = typeof segmentCount === "undefined" ? NaN : Math.round(Number(segmentCount));

	return count >= 1 ? count : variableDefaultCount;
}

/** Called by SignalRGB when the Segment Count setting changes. */
export function onsegmentCountChanged(){
	if(variableDefaultCount > 0){
		ConfigureSingleDevice(GetSegmentCount());
	}
}

function ConfigureChannels(layout){
	channels = layout;
	ledPositions = [];
	device.SetIsSubdeviceController(true);

	let totalLedCount = 0;

	for(const channel of channels){
		device.addChannel(channel.name, channel.ledCount);
		device.channel(channel.name).SetLedLimit(channel.ledCount);
		totalLedCount += channel.ledCount;
	}

	device.SetLedLimit(totalLedCount);
}

// -------------------------------------------<( Discovery Service )>--------------------------------------------------
let UDPServer;

export function DiscoveryService() {
	this.IconUrl = "https://assets.signalrgb.com/brands/govee/logo.png";
	this.firstRun = true;

	this.Initialize = function(){
		service.log("Searching for Govee network devices...");
	};

	this.UdpBroadcastPort = 4001;
	this.UdpListenPort = 4002;
	this.UdpBroadcastAddress = "239.255.255.250";

	this.lastPollTime = 0;
	this.PollInterval = 60000;

	this.cache = new IPCache();
	this.activeSockets = new Map();
	this.activeSocketTimer = Date.now();

	this.LoadCachedDevices = function(){
		service.log("Loading Cached Devices...");

		// FORK: copied to an array because the loop can now remove entries.
		for(const [key, value] of Array.from(this.cache.Entries())){
			service.log(`Found Cached Device: [${key}: ${JSON.stringify(value)}]`);

			// FORK: entries saved without an id are not real devices. See ResolveId.
			if(!value?.id || value.id === "Unknown ID"){
				service.log("Dropping a cached entry that has no id.");
				this.cache.Remove(key);
				continue;
			}

			this.CreateControllerDevice(value);
			this.checkCachedDevice(value.ip);

			// A device in the cache is one the user has already accepted, so control it unless they
			// have explicitly said not to. The stored flag is named "paired", but the only thing it
			// ever means is "ignored": unlink writes false, nothing else does. Requiring true left
			// anyone whose flag was lost -- or never written -- with a device that appears in the
			// list and does nothing, recoverable only by pressing Link, which is not a thing we can
			// ask of people.
			if(value.paired !== false){
				this.link(value)
			}
		}
	};

	this.checkCachedDevice = function(ipAddress) {
		service.log(`Checking IP: ${ipAddress}`);

		if(UDPServer !== undefined) {
			UDPServer.stop();
			UDPServer = undefined;
		}

		const socketServer = new UdpSocketServer({
			ip : ipAddress,
			isDiscoveryServer : true
		});

		this.activeSockets.set(ipAddress, socketServer);
		this.activeSocketTimer = Date.now();
		socketServer.start();
	};

	this.clearSockets = function() {
		if(Date.now() - this.activeSocketTimer > 10000 && this.activeSockets.size > 0) {
			service.log("Clearing inactive devices Sockets. All cached devices should have responded by now if they were online.");

			for(const [key, value] of this.activeSockets.entries()){
				service.log(`Clearing Socket for IP: [${key}]`);
				value.stop();
				this.activeSockets.delete(key);
				//Clear would be more efficient here, however it doesn't kill the socket instantly.
				//We instead would be at the mercy of the GC.
			}
		}
	};

	this.CheckForDevices = function(){
		if(Date.now() - discovery.lastPollTime < discovery.PollInterval){
			return;
		}

		discovery.lastPollTime = Date.now();
		service.log("Broadcasting device scan...");
		service.broadcast(JSON.stringify({
			msg: {
				cmd: "scan",
				data: {
					account_topic: "reserve",
				},
			}
		}));
	};

	this.Discovered = function(value) {
		const response	= JSON.parse(value.response);

		// Check if the response packet has the "scan" response from Govee
		if(response.msg.cmd != "scan"){
			return;
		}

		// Check if the response packet has the ip field in the response from Govee
		const isValid = response.msg.data.hasOwnProperty("ip");

		if(!isValid){
			service.log(`Potential Govee device ${response.msg.data.sku} found at ${value.ip} discarded since it's missing an IP field. If this is a Matter device, is not supported yet.`);
			service.log(response.msg.data)
			return;
		}

		const id = this.ResolveId(value.id, response.msg.data);

		if(id === undefined){
			service.log(`Ignoring a reply from ${response.msg.data.ip} that cannot be matched to a device.`);
			return;
		}

		// Only log the find once, but always fall through to CreateControllerDevice so a
		// cached device whose controller went missing is rebuilt on the next scan.
		if(!this.cache.Has(id)){
			service.log(`Govee device ${response.msg.data.sku} discovered at ${response.msg.data.ip}!`);
		}

		this.CreateControllerDevice(value, id);
	};

	/** FORK: replies to a direct IP check arrive without an id. They all used to share one controller
	 * with a blank id, which took on the model and IP of whichever device answered last and could
	 * drive it a second time. Match them to the device they came from instead. */
	this.ResolveId = function(id, data){
		if(id && service.getController(id) !== undefined){
			return id;
		}

		const known = Array.from(service.controllers).map(cont => cont.obj);
		const sameDevice = data.device ? known.find(obj => obj.device === data.device) : undefined;

		if(sameDevice){
			return sameDevice.id;
		}

		if(id){
			return id;
		}

		// An IP can move between devices, so it is only trusted when there is nothing better.
		return known.find(obj => obj.ip === data.ip)?.id ?? data.device;
	};

	this.forceDiscovery = function(value) {
		this.Discovered(value);
	};

	this.purgeIPCache = function() {
		this.cache.PurgeCache();
	};

	this.Update = function(){

		if(this.firstRun){
			this.LoadCachedDevices();
			this.firstRun = false;
		}

		for(const cont of service.controllers){
			cont.obj.update();
		}

		this.clearSockets();
		this.CheckForDevices();
	};

	this.getSocket = function(key) {
		return this.activeSockets.get(key);
	};

	this.Shutdown = function(){

	};

	this.remove = function(controllerObj = false){

		if (controllerObj) {
			service.log(`Stopping UDP Socket for ${controllerObj.ip}`);
			const udpSocket = this.getSocket(controllerObj.ip);
			if(udpSocket){
				udpSocket.stop();
				this.activeSockets.delete(controllerObj.ip);
			}

			service.log(`Removing from cache: ${controllerObj.id}`);
			this.cache.Remove(controllerObj.id)
			
			service.log(`Removing controller: ${controllerObj.id}`);
			service.suppressController(controllerObj);
			service.removeController(controllerObj);
		} else {
			this.cache.PurgeCache();
			const cachedDevices = this.cache.Entries()
			console.log(cachedDevices);
	
			for(const [key, value] of cachedDevices){
				service.log(`Removing Cached Device: [${key}: ${JSON.stringify(value)}]`);
				service.suppressController(value);
				service.removeController(value);
			}

			this.cache.DumpCache();
		}

	};

	this.CreateControllerDevice = function(value, id = value.id){
		// Cache entries are keyed by their own id, so going through the cache to find the
		// controller id is a round trip to the same value. Ask the service directly.
		const controller = service.getController(id);

		if(controller === undefined){
			service.log(`No controller found for ${id}, creating one!`);
			service.addController(new GoveeController(value, id));
		}else{
			controller.updateWithValue(value);
		}
	};

	this.link = function(controllerObj){
		service.log(`Linking controller: ${controllerObj.id} - Paired: ${controllerObj.paired} `);

		const controller = service.getController(controllerObj.id);

		if(controller === undefined){
			service.log(`Cannot link ${controllerObj.id}, no controller exists for it.`);

			return;
		}

		controller.paired = true;

		// Update controller
		controller.updateWithValue(controller);
		controller.initialized = true;
		service.announceController(controller);

		// Update cache
		this.cacheControllerInfo(controller);

		service.log(`Linked controller: ${controller.id} - Paired: ${controller.paired} `);
	}

	this.unlink = function(controllerObj) {
		service.log(`Unlinking controller: ${JSON.stringify(controllerObj)}`);

		const controller = service.getController(controllerObj.id);

		if(controller === undefined){
			service.log(`Cannot unlink ${controllerObj.id}, no controller exists for it.`);

			return;
		}

		// Sockets are keyed by IP, not by controller id.
		service.log(`Stopping UDP Socket for ${controllerObj.ip}`);
		const udpSocket = this.getSocket(controllerObj.ip);
		if(udpSocket){
			udpSocket.stop();
			this.activeSockets.delete(controllerObj.ip);
		}

		controller.paired = false;

		controller.updateWithValue(controller);
		service.suppressController(controller);

		// Update cache
		this.cacheControllerInfo(controller);
	}

	this.cacheControllerInfo = function(value) {
		discovery.cache.Add(
			value.id, {
				id: value.id,
				paired: value.paired,
				ip: value.ip,
				name: value.sku,
				GoveeInfo: value.GoveeInfo,
				supportDreamView: value.GoveeInfo.supportDreamView,
				supportRazer: value.GoveeInfo.supportRazer,
				deviceImage: value.GoveeInfo.deviceImage,
				device: value.device,
				sku: value.sku,
				bleVersionHard: value.bleVersionHard,
				bleVersionSoft: value.bleVersionSoft,
				wifiVersionHard: value.wifiVersionHard,
				wifiVersionSoft: value.wifiVersionSoft,
				initialized: value.initialized
			}
		);
	}
}

class GoveeController{
	 constructor(value, id = value?.id){
		this.id = id ?? "Unknown ID";
		// Discovery responses carry no pairing state, and this constructor persists straight
		// to the cache below. Without the cache fallback a scan reply that arrives before the
		// cached devices load rebuilds the controller as unpaired and writes that over the
		// stored true, so the device stops linking itself on startup.
		this.paired = value?.paired ?? discovery.cache.Get(this.id)?.paired ?? false;

		let response;

		// Handle discovery or cached device
		if (value.response) {
			const packet = JSON.parse(value.response).msg;
			response = packet.data;
		} else {
			response = value
		}

		service.log(response);

		this.ip = response?.ip ?? "Unknown IP";
		this.name = response?.sku ?? "Unknown SKU";


		this.GoveeInfo = this.GetGoveeDevice(response.sku);
		this.supportDreamView = this.GoveeInfo?.supportDreamView;
		this.supportRazer = this.GoveeInfo?.supportRazer;
		this.deviceImage = this.GoveeInfo?.deviceImage;

		this.device = response.device;
		this.sku = response?.sku ?? "Unknown Govee SKU";
		this.bleVersionHard = response?.bleVersionHard ?? "Unknown";
		this.bleVersionSoft = response?.bleVersionSoft ?? "Unknown";
		this.wifiVersionHard = response?.wifiVersionHard ?? "Unknown";
		this.wifiVersionSoft = response?.wifiVersionSoft ?? "Unknown";
		this.initialized = false;

		this.DumpControllerInfo();

		if(this.name !== "Unknown SKU") {
			this.cacheControllerInfo(this);
		}
	}

	GetGoveeDevice(sku){
		if(GoveeDeviceLibrary.hasOwnProperty(sku)){
		  return GoveeDeviceLibrary[sku];
		}

		return {
			name: "Unknown",
			supportDreamView: false,
			supportRazer: false,
			deviceImage: "https://assets.signalrgb.com/brands/products/govee_ble/icon@2x.png"
		};
	}

	DumpControllerInfo(){
		service.log(`id: ${this.id}`);
		service.log(`ip: ${this.ip}`);
		service.log(`device: ${this.device}`);
		service.log(`sku: ${this.sku}`);
		service.log(`bleVersionHard: ${this.bleVersionHard}`);
		service.log(`bleVersionSoft: ${this.bleVersionSoft}`);
		service.log(`wifiVersionHard: ${this.wifiVersionHard}`);
		service.log(`wifiVersionSoft: ${this.wifiVersionSoft}`);
		service.log(`Supports Razer: ${this.supportRazer ? 'yes': 'no'}`);
		service.log(`Supports DreamView: ${this.supportDreamView ? 'yes': 'no'}`);
	}

	updateWithValue(value){
		// FORK: the id never changes after creation, so it is no longer overwritten here.
		// Discovery responses carry no pairing state, so only take it when it's actually
		// present. Assigning it blindly unpaired the device on every scan reply.
		this.paired = value.paired ?? this.paired;

		let response;

		// Handle discovery or cached device
		if (value.response) {
			response = JSON.parse(value.response).msg.data;
		} else {
			response = value
		}

		this.ip = response?.ip ?? "Unknown IP";
		this.device = response.device ?? this.device;
		const previousSku = this.sku;
		this.sku = response?.sku ?? this.sku ?? "Unknown Govee SKU";
		this.bleVersionHard = response?.bleVersionHard ?? "Unknown";
		this.bleVersionSoft = response?.bleVersionSoft ?? "Unknown";
		this.wifiVersionHard = response?.wifiVersionHard ?? "Unknown";
		this.wifiVersionSoft = response?.wifiVersionSoft ?? "Unknown";

		// FORK: a device saved without its model stayed "Unknown Govee SKU" on every start, because
		// the real model was never written back. Save it so the next start uses the right settings.
		if(this.sku !== previousSku){
			this.name = this.sku;
			this.GoveeInfo = this.GetGoveeDevice(this.sku);
			this.supportDreamView = this.GoveeInfo.supportDreamView;
			this.supportRazer = this.GoveeInfo.supportRazer;
			this.deviceImage = this.GoveeInfo.deviceImage;
			this.cacheControllerInfo(this);
			service.log(`${this.id} is a ${this.sku}, not ${previousSku}. Restart SignalRGB to apply it.`);
		}

		service.updateController(this);
	}

	update(){
		// Only announce once the user has linked the device. Announcing an unpaired controller
		// registers it as a device before Link is pressed, and it ends up conflicting.
		if(!this.initialized && this.paired){
			this.initialized = true;
			service.updateController(this);
			service.announceController(this);
		}
	}

	cacheControllerInfo(value){
		discovery.cache.Add(
			value.id, {
				id: value.id,
				paired: value.paired,
				ip: value.ip,
				name: value.sku,
				GoveeInfo: value.GoveeInfo,
				supportDreamView: value.GoveeInfo.supportDreamView,
				supportRazer: value.GoveeInfo.supportRazer,
				deviceImage: value.GoveeInfo.deviceImage,
				device: value.device,
				sku: value.sku,
				bleVersionHard: value.bleVersionHard,
				bleVersionSoft: value.bleVersionSoft,
				wifiVersionHard: value.wifiVersionHard,
				wifiVersionSoft: value.wifiVersionSoft,
				initialized: value.initialized
			}
		);
	}
}

class GoveeProtocol {

	constructor(ip, supportDreamView, supportRazer){
		this.ip = ip;
		this.port = 4003;
		this.lastPacket = 0;
		this.supportDreamView = supportDreamView;
		this.supportRazer = supportRazer;
	}

	setDeviceState(on){
		UDPServer.send(JSON.stringify({
			"msg": {
				"cmd": "turn",
				"data": {
					"value": on ? 1 : 0
				}
			}
		}));
	}

	SetBrightness(value) {
		UDPServer.send(JSON.stringify({
			"msg": {
				"cmd":"brightness",
				"data": {
					"value":value
				}
			}
		}));
	}

	/** Hands control of the device to the network, or gives it back. Nothing to do with the
	 * Razer protocol despite the JSON envelope -- "razer" is simply how the LAN API carries
	 * any encoded packet, colour frames included. The payloads decode to
	 * BB 00 01 B1 01 0A and BB 00 01 B1 00 0B: command 0xB1, enable and disable. Colour
	 * frames (0xB0) are ignored unless this has been enabled.
	 *
	 * NOT FREE TO SEND. Enabling costs a brief blank on the device as it re-enters stream mode.
	 * One is unnoticeable at startup; on a repeat it reads as a black flash, and sending it every
	 * 150 frames was the source of the flicker reports. Send it when control is actually being
	 * taken, never on a timer, and never as a cheap "just in case". */
	SetStreamingMode(enable){
		UDPServer.send(JSON.stringify({msg:{cmd:"razer", data:{pt:enable?"uwABsQEK":"uwABsQAL"}}}));
	}

	calculateXorChecksum(packet) {
		let checksum = 0;

		for (let i = 0; i < packet.length; i++) {
		  checksum ^= packet[i];
		}

		return checksum;
	}

	// Byte 4, before the colour count, changes how the device treats the colours. We sent 0x01 for
	// years without knowing what it meant. Measured on an H70BC curtain: at 0x00 a colour fills its
	// segment cleanly, at 0x01 it bleeds into the neighbouring segment. Anything above 1 behaves
	// like 1, which rules out a bit flag.
	//
	// 0x00 is the right default. SignalRGB hands us one colour per addressable segment and expects
	// them applied as given, and on a curtain the bleed crosses a physical gap between strands that
	// does not exist in the light. Whatever the field is really called, we want the version that
	// does not smear our pixels.
	createDreamViewPacket(colors, mode = 0x00) {
		// Define the Dreamview protocol header

		const packetToCheck = [mode & 0xff, colors.length / 3].concat(colors);

		const header = [0xBB, (packetToCheck.length >> 8 & 0xff), (packetToCheck.length & 0xff), 0xB0];
		const fullPacket = header.concat(packetToCheck);
		const checksum = this.calculateXorChecksum(fullPacket);
		fullPacket.push(checksum);

		return fullPacket;
	}

	createRazerPacketV1(colors) {
		// Define the Razer protocol header
		const header = [0xBB, 0x00, 0x0E, 0xB0, 0x01, colors.length / 3];
		const fullPacket = header.concat(colors);
		fullPacket.push(0); // Checksum

		return fullPacket;
	}

	createRazerPacketV2(colors) {
		// Define the Razer protocol header
		const header = [0xBB, 0x00, 0x0E, 0xB0, 0x01, colors.length];
		const fullPacket = header.concat(colors);
		fullPacket.push(this.calculateXorChecksum(fullPacket)); // Checksum

		return fullPacket;
	}

	SendStaticColor(RGBData){
		UDPServer.send(JSON.stringify({
			msg: {
				cmd: "colorwc",
				data: {
					color: {r: RGBData[0], g: RGBData[1], b: RGBData[2]},
					colorTemInKelvin: 0
				}
			}
		}));
	}

	/** FORK: white by color temperature, so the device can use its white LEDs instead of mixing RGB. */
	SendWhite(kelvin){
		UDPServer.send(JSON.stringify({
			msg: {
				cmd: "colorwc",
				data: {
					color: {r: 0, g: 0, b: 0},
					colorTemInKelvin: kelvin
				}
			}
		}));
	}

	SetStaticColor(RGBData){
		this.SendStaticColor(RGBData);

		// colorwc changes device state rather than streaming a frame, so the render loop has
		// to throttle itself or it floods the device. Only wanted on the render path.
		device.pause(100);
	}

	SendEncodedPacket(packet){
		const command = base64.Encode(packet);

		if(!loggedFirstFrame){
			loggedFirstFrame = true;
			device.log(`Streaming started: ${packet.length} byte frame over ${channels.length || 1} channel(s).`);
		}

		// Debug
		//device.log(`[${protocolSelect}] segments=${(packet.length - 7)/3 | 0} raw packet bytes=${packet.length}`);

		const now = Date.now();

		if (now - this.lastPacket > 1000) {
			UDPServer.send(JSON.stringify({
				msg: {
					cmd: "status",
					data: {}
				}
			}));
			this.lastPacket = now;
		}

		UDPServer.send(JSON.stringify({
			msg: {
				cmd: "razer",
				data: {
					pt: command,
				},
			},
		}));
	}

	/** FORK: colors for a light shown as one plain device. */
	GetDeviceRGB(overrideColor){
		const fixedColor = overrideColor || (LightingMode === "Forced" ? forcedColor : undefined);

		if(fixedColor){
			return device.createColorArray(fixedColor, ledPositions.length, "Inline");
		}

		const colors = [];

		for(const [x, y] of ledPositions){
			const color = device.color(x, y);
			colors.push(color[0], color[1], color[2]);
		}

		return colors;
	}

	GetChannelRGB(channelName, overrideColor){
		const componentChannel = device.channel(channelName);
		const ChannelLedCount = componentChannel.LedCount();

		if(overrideColor) {
			return device.createColorArray(overrideColor, ChannelLedCount, "Inline");
		}

		if(LightingMode === "Forced"){
			return device.createColorArray(forcedColor, ChannelLedCount, "Inline");
		}

		if(componentChannel.shouldPulseColors()){
			const pulseColor = device.getChannelPulseColor(channelName);
			const pulseCount = componentChannel.LedLimit();

			return device.createColorArray(pulseColor, pulseCount, "Inline");
		}

		return componentChannel.getColors("Inline");
	}

	SendRGB(overrideColor) {
		let RGBData = channels.length === 0 ? this.GetDeviceRGB(overrideColor) : [];
		let packet  = [];

		// Segments go on the wire in channel order, matching how the device chains them.
		for(const channel of channels){
			RGBData = RGBData.concat(this.GetChannelRGB(channel.name, overrideColor));
		}

		switch (protocolSelect === "Auto" ? autoProtocol : protocolSelect) {
			// One Dreamview frame, with the length computed. The old split into V1/V2 was really
			// a broken implementation sitting next to a correct one, not two protocol versions.
			case "Dreamview":
				packet = this.createDreamViewPacket(RGBData, ShouldBlend() ? 0x01 : 0x00);
				this.SendEncodedPacket(packet);
				break;
			case "RazerV1":
				packet = this.createRazerPacketV1(RGBData);
				this.SendEncodedPacket(packet);
				break;
			case "RazerV2":
				packet = this.createRazerPacketV2(RGBData);
				this.SendEncodedPacket(packet);
				break;
			case "Static":
				this.SetStaticColor(RGBData.slice(0, 3));
				break;
		
			default:
				this.SetStaticColor(RGBData.slice(0, 3));
				break;
		}
	}
}

class UdpSocketServer{
	constructor (args) {
		this.count = 0;
		/** @type {udpSocket | null} */
		this.server = null;
		this.listenPort = args?.listenPort ?? 0;
		this.broadcastPort = args?.broadcastPort ?? 4001;
		this.ipToConnectTo = args?.ip ?? "239.255.255.250";
		this.isDiscoveryServer = args?.isDiscoveryServer ?? false;
		this.connected = false;

		this.log = (msg) => { this.isDiscoveryServer ? service.log(msg) : device.log(msg); };

		this.responseCallbackFunction = (msg) => { this.log("No Response Callback Set Callback cannot function"); msg; };
	}

	setCallbackFunction(responseCallbackFunction) {
		this.responseCallbackFunction = responseCallbackFunction;
	}

	write(packet, address, port) {
		if(!this.server) {
			this.server = udp.createSocket();
		}

		this.server.write(packet, address, port);
	}

	send(packet) {
		if(!this.server) {
			this.server = udp.createSocket();
			this.log("Defining new UDP Socket so we can send data.");
		}

		this.server.send(packet);
	}

	start(){
		this.server = udp.createSocket();

		if(this.server){
			// Given we're passing class methods to the server, we need to bind the context (this instance) to the function pointer
			this.server.on('error', this.onError.bind(this));
			this.server.on('message', this.onMessage.bind(this));
			this.server.on('listening', this.onListening.bind(this));
			this.server.on('connection', this.onConnection.bind(this));
			this.server.bind(this.listenPort);
			this.server.connect(this.ipToConnectTo, this.broadcastPort);
		}
	};

	stop(){
		this.connected = false;

		if(this.server) {
			this.server.disconnect();
			this.server.close();
		}
	}

	onConnection(){
		this.connected = true;
		this.log('Connected to remote socket!');
		this.log("Socket information:");
		this.log(this.server.remoteAddress(), {pretty: true});

		if(this.isDiscoveryServer) {
			this.log("Sending Check to socket and waiting for device to respond...");

			const bytesWritten = this.server.send(JSON.stringify({
				msg: {
					cmd: "scan",
					data: {
						account_topic: "reserve",
					},
				}
			}));

			if(bytesWritten === -1){
				this.log('Error sending data to remote socket');
			}
		}
	};

	onListenerResponse(msg) {
		this.log('Data received from client');
		this.log(msg, {pretty: true});
	}

	onListening(){
		const address = this.server.address();
		this.log(`Server is listening at port ${address.port}`);

		// Check if the socket is bound (no error means it's bound but we'll check anyway)
		this.log(`Socket Bound: ${this.server.state === this.server.BoundState}`);
	};
	onMessage(msg){
		this.log('Data received from client');
		this.log(msg, {pretty: true});

		if(this.isDiscoveryServer) {
			discovery.forceDiscovery(msg);
			this.server.close();
		}
	};
	onError(code, message){
		this.log(`Error: ${code} - ${message}`);
		this.server.close(); // We're done here
	};
}

class IPCache{
	constructor(){
		this.cacheMap = new Map();
		this.persistanceId = "ipCache";
		this.persistanceKey = "cache";

		this.PopulateCacheFromStorage();
	}
	Add(key, value){
		service.log(`Adding ${key} to IP Cache...`);

		this.cacheMap.set(key, value);
		this.Persist();
	}

	Remove(key){
		this.cacheMap.delete(key);
		this.Persist();
	}
	Has(key){
		return this.cacheMap.has(key);
	}
	Get(key){
		return this.cacheMap.get(key);
	}
	Entries(){
		return this.cacheMap.entries();
	}

	PurgeCache() {
		service.removeSetting(this.persistanceId, this.persistanceKey);
		service.log("Purging IP Cache from storage!");
	}

	PopulateCacheFromStorage(){
		service.log("Populating IP Cache from storage...");

		const storage = service.getSetting(this.persistanceId, this.persistanceKey);

		if(storage === undefined){
			service.log(`IP Cache is empty...`);

			return;
		}

		let mapValues;

		try{
			mapValues = JSON.parse(storage);
		}catch(e){
			service.log(e);
		}

		if(mapValues === undefined){
			service.log("Failed to load cache from storage! Cache is invalid!");

			return;
		}

		if(mapValues.length === 0){
			service.log(`IP Cache is empty...`);
		}

		this.cacheMap = new Map(mapValues);
	}

	Persist(){
		service.log("Saving IP Cache...");
		service.saveSetting(this.persistanceId, this.persistanceKey, JSON.stringify(Array.from(this.cacheMap.entries())));
	}

	DumpCache(){
		for(const [key, value] of this.cacheMap.entries()){
			service.log([key, value]);
		}
	}
}

// eslint-disable-next-line max-len
/** @typedef { {name: string, ledCount: number, size: number[], ledNames: string[], ledPositions: number[][] } } GoveeSubdevice */
/** blendSegments: whether the device should fade between the colors we send rather than applying
 * each to its own segment. Absent means blend, matching what shipped before the byte was
 * understood. Set false on anything built from separate physical pieces -- on a curtain the fade
 * crosses the gap between two hanging strands, a seam that exists in the data order and not in
 * the light. */
// eslint-disable-next-line max-len
/** FORK: evenly spaced segments around a circle, clockwise from the top. */
function RingPositions(count, center, radius){
	return Array.from({length: count}, (_, index) => {
		const angle = (index + 0.5) * 2 * Math.PI / count;

		return [Math.round(center + radius * Math.sin(angle)), Math.round(center - radius * Math.cos(angle))];
	});
}

/** @typedef { {name: string, deviceImage: string, sku: string, state: number, supportRazer: boolean, supportDreamView: boolean, ledCount: number, hasVariableLedCount?: boolean, maxLedCount?: number, layout?: {size: number[], positions: number[][]}, usesSubDevices?: boolean, subdevices?: GoveeSubdevice[], blendSegments?: boolean } } GoveeDevice */
/** @type {Object.<string, GoveeDevice>} */
const GoveeDeviceLibrary = {
	H6061: {
		name: "Glide Hexa Light Panels",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6061.png",
		sku: "H6061",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 30
	},
	H6062: {
		name: "Glide Wall Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6062.png",
		sku: "H6062",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 29, // This can support more? 5 * Segment Count - 1?
		hasVariableLedCount: true,
	},
	H6065: {
		name: "Glide Y Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6065.png",
		sku: "H6065",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H6066: {
		name: "Glide Hexa Pro Light Panels",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6066.png",
		sku: "H6066",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H6067: {
		name: "Glide Tri Light Panels",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6067.png",
		sku: "H6067",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H6609: {
		name: "Gaming Light Strip G1",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6609.png",
		sku: "H6609",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 20
	},
	H610A: {
		name: "Glide Lively Wall Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h610a.png",
		sku: "H610A",
		state: 1,
		supportRazer: false,
		supportDreamView: true,
		ledCount: 24
	},
	H610B: {
		name: "Glide Music Wall Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h610b.png",
		sku: "H610B",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H6087: {
		name: "RGBIC Fixture Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6087.png",
		sku: "H6087",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H6056: {
		name: "Flow Plus Light Bar",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6056.png",
		sku: "H6056",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 0,
		usesSubDevices: true,
		subdevices: [
			{
				name: "Flow Plus Light Bar",
				ledCount: 3,
				size: [1, 3],
				ledNames: ["Led 1", "Led 2", "Led 3"],
				ledPositions: [[0, 0], [0, 1], [0, 2]],
			},
			{
				name: "Flow Plus Light Bar",
				ledCount: 3,
				size: [1, 3],
				ledNames: ["Led 1", "Led 2", "Led 3"],
				ledPositions: [[0, 0], [0, 1], [0, 2]],
			},
		]
	},
	H6046: {
		name: "RGBIC TV Light Bars",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6046.png",
		sku: "H6046",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 0,
		usesSubDevices: true,
		subdevices: [
			{
				name: "RGBIC TV Light Bars",
				ledCount: 10,
				size: [1, 10],
				ledNames: ["Led 1", "Led 2", "Led 3", "Led 4", "Led 5", "Led 6", "Led 7", "Led 8", "Led 9", "Led 10"],
				ledPositions: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9]],
			},
			{
				name: "RGBIC TV Light Bars",
				ledCount: 10,
				size: [1, 10],
				ledNames: ["Led 1", "Led 2", "Led 3", "Led 4", "Led 5", "Led 6", "Led 7", "Led 8", "Led 9", "Led 10"],
				ledPositions: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9]],
			},
		]
	},
	H6047: {
		name: "RGBIC Gaming Light Bars",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6047.png",
		sku: "H6047",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H6048: {
		name: "RGBIC TV Light Bars Pro",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6048.png",
		sku: "H6048",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 0,
		usesSubDevices: true,
		subdevices: [
			{
				name: "RGBIC TV Light Bars Pro",
				ledCount: 10,
				size: [1, 10],
				ledNames: ["Led 1", "Led 2", "Led 3", "Led 4", "Led 5", "Led 6", "Led 7", "Led 8", "Led 9", "Led 10"],
				ledPositions: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9]],
			},
			{
				name: "RGBIC TV Light Bars Pro",
				ledCount: 10,
				size: [1, 10],
				ledNames: ["Led 1", "Led 2", "Led 3", "Led 4", "Led 5", "Led 6", "Led 7", "Led 8", "Led 9", "Led 10"],
				ledPositions: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9]],
			},
		]
	},
	H6051: {
		name: "Table Lamp Lite",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6052.png",
		sku: "H6051",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 15
	},
	H6059: {
		name: "RGB Night Light Mini",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6059.png",
		sku: "H6059",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H6052: {
		name: "RGBICWW Table Lamp",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6052.png",
		sku: "H6052",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H61A0: {
		name: "3m RGBIC Neon Rope Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61a0.png",
		sku: "H61A0",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H61A1: {
		name: "2m RGBIC Neon Rope Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61a0.png",
		sku: "H61A1",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H61A2: {
		name: "5m RGBIC Neon Rope Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61a0.png",
		sku: "H61A2",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 70
	},
	H61A3: {
		name: "4m RGBIC Neon Rope Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61a0.png",
		sku: "H61A3",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H619A: {
		name: "5m RGBIC Pro Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h619a.png",
		sku: "H619A",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 20
	},
	H619B: {
		name: "7.5m RGBIC Pro Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h619a.png",
		sku: "H619B",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H619C: {
		name: "10m RGBIC Pro Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h619a.png",
		sku: "H619C",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H619D: {
		name: "2*7.5m RGBIC Pro Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h619a.png",
		sku: "H619D",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H619E: {
		name: "2*10m RGBIC Pro Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h619a.png",
		sku: "H619E",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 30
	},
	H619Z: {
		name: "3m RGBIC Pro Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h619a.png",
		sku: "H619Z",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 12
	},
	H61B2: {
		name: "3m RGBIC Neon TV Backlight",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61b2.png",
		sku: "H61B2",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H61B5: {
		name: "3m RGBIC Neon TV Backlight",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61b2.png",
		sku: "H61B5",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 15
	},
	H61C2: {
		name: "RGBIC LED Neon Rope Lights for Desks",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61c2.png",
		sku: "H61C2",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 16
	},
	H61C3: {
		name: "RGBIC LED Neon Rope Lights for Desks",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61c2.png",
		sku: "H61C3",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 42
	},
	H61C5: {
		name: "RGBIC LED Neon Rope Lights for Desks",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61c2.png",
		sku: "H61C5",
		state: 1,
		supportDreamView: true,
		supportRazer: true,
		ledCount: 15
	},
	H61E0: {
		name: "LED Strip Light M1",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61e0.png",
		sku: "H61E0",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 20
	},
	H61E1: {
		name: "LED Strip Light M1",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61e0.png",
		sku: "H61E1",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H6172: {
		name: "10m Outdoor RGBIC Strip Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6172.png",
		sku: "H6172",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H615A: {
		name: "5m RGB Strip Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h615a.png",
		sku: "H615A",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H6110: {
		name: "2*5m MultiColor Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6110.png",
		sku: "H6110",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H618A: {
		name: "5m RGBIC Basic Strip Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h618a.png",
		sku: "H618A",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1,
		usesSubDevices: true,
		subdevices: [
			{
				name: "RGBIC Basic Strip Light",
				ledCount: 10,
				size: [1, 10],
				ledNames: ["Led 1", "Led 2", "Led 3", "Led 4", "Led 5", "Led 6", "Led 7", "Led 8", "Led 9", "Led 10"],
				ledPositions: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9]],
			},
		]
	},
	H618C: {
		name: "10m RGBIC Basic Strip Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h618a.png",
		sku: "H618C",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 12
	},
	H618E: {
		name: "2*10m RGBIC Bassic Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h618a.png",
		sku: "H618E",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H6117: {
		name: "2*5m RGBIC Strip Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6117.png",
		sku: "H6117",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H61A5: {
		name: "10m RGBIC Neon Rope Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61a0.png",
		sku: "H61A5",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 30
	},
	H615B: {
		name: "10m RGB Strip Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h615a.png",
		sku: "H615B",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H615C: {
		name: "15m RGB Strip Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h615a.png",
		sku: "H615C",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H615D: {
		name: "15m RGB Strip Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h615a.png",
		sku: "H615D",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H618F: {
		name: "2*15m RGBIC LED Strip Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h618a.png",
		sku: "H618F",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H6072: {
		name: "RGBICWW Floor Lamp",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6072.png",
		sku: "H6072",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 8
	},
	H6073: {
		name: "Smart RGB Floor Lamp",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6073.png",
		sku: "H6073",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	// FORK: was 68. Measured on the device: it shows the first 14 colors and drops the rest, so only
	// the first fifth of an effect was visible. The first segment is at the bottom of the lamp, so the
	// row runs right to left: turned 90 degrees clockwise on the layout, it stands the right way up.
	H6076: {
		name: "RGBICW Floor Lamp Basic",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6076.png",
		sku: "H6076",
		state: 1,
		supportRazer: false,
		supportDreamView: true,
		ledCount: 14,
		layout: {size: [14, 1], positions: Array.from({length: 14}, (_, index) => [13 - index, 0])}
	},
	H6079: {
		name: "RGBICWW Floor Lamp Pro",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6079.png",
		sku: "H6079",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 10,
	},
	H7060: {
		name: "4 Pack RGBIC Flood Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h7060.png",
		sku: "H7060",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H7061: {
		name: "2 Pack RGBIC Flood Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h7060.png",
		sku: "H7061",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H7062: {
		name: "6 Pack RGBIC Flood Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h7060.png",
		sku: "H7062",
		state: 1,
		supportRazer: false,
		supportDreamView: false,
		ledCount: 1
	},
	H70B1: {
		name: "Curtain Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h70b1.png",
		sku: "H70B1",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 10
	},
	H70BC: {
		name: "Netflix Curtain Lights",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h70b1.png",
		sku: "H70BC",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		// 400 physical LEDs in 20 hanging strands, but DreamView only addresses the strands: one
		// colour lights one whole strand, and colour index maps to strand 1:1. Verified on
		// hardware. Sending any other count makes the device spread the colours across the strands
		// in a way that does not match what was sent, and above 20 it blanks entirely. LedFx report
		// the same ceiling independently: "H70B1 Curtain Lights: ceases to work about 20".
		ledCount: 20,
		// Separate hanging strands, so blending fades across a gap that is not there in the light.
		blendSegments: false
	},
	H61D5: {
		name: "RGBIC Neon Lights 2",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61d5.png",
		sku: "H61D5",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 68,
		hasVariableLedCount: true
	},
	H6167: {
		name: "RGBIC TV Light Bars",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6168.png",
		sku: "H6167",
		state: 1,
		supportDreamView: true,
		supportRazer: true,
		ledCount: 10
	},
	H6168: {
		name: "RGBIC TV Light Bars",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h6168.png",
		sku: "H6168",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 0,
		usesSubDevices: true,
		subdevices: [
			{
				name: "RGBIC TV Light Bars",
				ledCount: 10,
				size: [1, 10],
				ledNames: ["Led 1", "Led 2", "Led 3", "Led 4", "Led 5", "Led 6", "Led 7", "Led 8", "Led 9", "Led 10"],
				ledPositions: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9]],
			},
			{
				name: "RGBIC TV Light Bars",
				ledCount: 10,
				size: [1, 10],
				ledNames: ["Led 1", "Led 2", "Led 3", "Led 4", "Led 5", "Led 6", "Led 7", "Led 8", "Led 9", "Led 10"],
				ledPositions: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [0, 6], [0, 7], [0, 8], [0, 9]],
			},
		]
	},
	H7075: {
		name: "Govee Outdoor Wall Light, 1500LM",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h7075.png",
		sku: "H7075",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 10
	},
	H606A: {
		name: "Hex Glide Ultra",
		deviceImage : "https://assets.signalrgb.com/devices/brands/govee/wifi/h606a.png",
		sku: "H606A",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 10, // Linked panels that goes up to 21 per controller
		hasVariableLedCount: true
	},
	H8022 : {
		name: "RGBIC Table Lamp",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h8022.png",
		sku: "H8022",
		state: 1,
		supportDreamView: true,
		supportRazer: true,
		ledCount: 15
	},
	H8072: {
		name: "RGBIC Floor Lamp",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h8072.png",
		sku: "H8072",
		state: 1,
		supportDreamView: true,
		supportRazer: true,
		ledCount: 15
	},
	H7053: {
		name: "Outdoor Ground Lights 2",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h7053.png",
		sku: "H7053",
		state: 1,
		supportRazer: false,
		supportDreamView: true,
		ledCount: 30
	},
	H61B3: {
		name: "3m RGBIC LED Strip Light with Cover",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61b2.png",
		sku: "H61B3",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 30
	},
	H7039: {
		name: "Smart Outdoor String Lights 2",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h7039.png",
		sku: "H7039",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 45
	},
	// FORK: a ring lit along its bottom and top edges, 21 LEDs each. Drawn as two rings, one inside
	// the other, the way the Govee app does, so the two edges can show different colors. The outer
	// ring is the light facing the room and the inner ring is the glow on the ceiling.
	// Checked on the device: the room side comes first, and both run clockwise seen from below. The
	// app only offers 14 segments, but 42 colors land one per LED. Other counts are spread unevenly
	// unless they divide into 42, and frames of 56 or more are ignored.
	H1370: {
		name: "Ceiling Fan with Lights",
		deviceImage: "https://assets.signalrgb.com/brands/products/govee_ble/icon@2x.png",
		sku: "H1370",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 42,
		blendSegments: false,
		layout: {size: [21, 21], positions: [...RingPositions(21, 10, 10), ...RingPositions(21, 10, 5)]}
	},
	// FORK: measured on one strip, which takes 24 colors and ignores frames with more. Strips can be
	// cut or extended, so the count is a setting.
	H61F5: {
		name: "Strip Light 2 Pro",
		deviceImage: "https://assets.signalrgb.com/brands/products/govee_ble/icon@2x.png",
		sku: "H61F5",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 24,
		hasVariableLedCount: true,
		maxLedCount: 100
	},
	H60A1: {
		name: "Smart Ceiling Light",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h60a1.png",
		sku: "H60A1",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 13
	},
	H702A: {
		name: "S14 Bulb Outdoor String Lights 2",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h702a.png",
		sku: "H702A",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 15
	},
	H61E6: {
		name: "COB LED Strip Light Pro",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h61e6.png",
		sku: "H61E6",
		state: 1,
		supportRazer: true,
		supportDreamView: true,
		ledCount: 60
	},
	H612C: {
		name: " RGBIC LED Strip Lights With Protective Coating",
		deviceImage: "https://assets.signalrgb.com/devices/brands/govee/wifi/h612c.png",
		sku: "H612C",
		state: 1,
		supportRazer: false,
		supportDreamView: true,
		ledCount: 20
	},
};