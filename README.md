# Govee (Fixed) for SignalRGB

An unofficial fork of SignalRGB's own Govee add-on, https://gitlab.com/signalrgb/govee, based on
`main` at `439d7bf`. The original work is by the SignalRGB / WhirlwindFX team. This fork is not
affiliated with SignalRGB or Govee.

## What's different

- **Each light starts once.** On `main` as of `439d7bf`, every linked light is started twice, so two
  copies send it different colors. This fix is the maintainers' own (`81f539f`), not yet merged.
- **No blank-ID card.** Replies without an ID are matched to the light they came from.
- **Models are remembered.** Lights saved as "Unknown Govee SKU" get their real model back after a restart.
- **White on shutdown.** New per-light settings: On Shutdown (White or Color), Shutdown White (Kelvin),
  and On Sleep or PC Shutdown (Same as On Shutdown, or Black). "Turn off on unlink process" overrides
  them, so leave it off.
- **One row per light.** A light is no longer listed as a controller with itself underneath. Lights
  made of several pieces still are, so each piece can be placed separately.
- **H1370 ceiling fan and H61F5 strip added.** The fan is laid out as two rings of 21 LEDs: the
  outer ring is the light facing the room, the inner ring is the glow on the ceiling. The
  strip has a Segment Count setting (24 to start), as do other variable-length and unknown lights.
- **H6076 floor lamp corrected.** It has 14 segments, not 68, so effects now cover the whole lamp.
  Rotate it 90 degrees clockwise on the layout to stand it up.
- **TV Mode.** A per-light switch that keeps the light black until you turn it off. The On Shutdown
  setting still applies.
- **No timed "start streaming" command.** The official add-on sends it every 40 seconds, which can make a
  light blink. It is now off by default. If a light freezes, or loses power while SignalRGB is running,
  change its Streaming Reminder setting.

## Install

1. In SignalRGB, turn off the original Govee add-on. Both would control the same lights.
2. Add this repository's URL as an add-on, then restart SignalRGB.
3. Open the Govee (Fixed) page and click Link on each light.

LAN Control must be on for each light in the Govee Home app.

## Known issues

- Devices that do not support LAN Control do not work.
- Scanning for devices may take a very long time.
- Devices that do not support Razer Chroma show up as a single zone.

## Test status

Tested on three real lights with SignalRGB on Windows 11: an H1370 ceiling fan, an H61F5 strip and an
H6076 floor lamp. Effects, quitting SignalRGB and a full PC shutdown were all checked, using the default
white. Other models and settings have only been tested against simulated lights. To run those tests:

    node tests/govee.test.mjs GoveeFixed.js 2
