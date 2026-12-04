# exact-time

A video timestamp can fall between two frames. exact-time lets an editing panel, a Python script and a Node application agree on which frame to use, even when the frame rate is fractional.

## Which time do you have?

| Input | Entry point | Frame selection |
| --- | --- | --- |
| Decimal seconds, as text | `snapDecimalSeconds(clock, seconds, rate, edge)` | `"start"` rounds up to the next boundary, `"end"` rounds down, and `"instant"` picks the frame containing the time. An exact boundary stays put. The edge is required. |
| Whole milliseconds an editor wrote by rounding a frame start down | `fromPremiereMilliseconds(clock, ms, rate)` | Recovers the frame that wrote that value. A gap reports the neighboring frames. `toPremiereMilliseconds(time)` writes the value back. Both entries accept rates up to and including 1000 frames per second. |
| A frame and the rounding rule to store with it | `toRuledMilliseconds(time, rule)` | Writes the floored frame start (`"floored-start"`) or the first whole millisecond inside the frame (`"first-inside"`). |
| A millisecond value carrying its rule | `fromRuledMilliseconds(clock, value, rate)` | Recovers the frame that writes those milliseconds under the stored rule. |
| Whole milliseconds written for a frame, with the rule unknown | `fromFrameMilliseconds(clock, ms, rate)` | Finds a frame start strictly less than 1 ms away. Reports a floored start, the first whole millisecond inside, or an exact boundary. |
| A playhead instant in whole milliseconds | `fromMilliseconds(clock, ms, rate)` | Returns the frame containing the instant. Omitting the video rate preserves a millisecond source. |
| A whole millisecond required to be an exact frame boundary (Node) | `fromBoundaryMilliseconds(clock, ms, rate)` or `exactMilliseconds(time)` | The reader requires an exact boundary. The writer returns `undefined` for a frame start between milliseconds. |
| A whole frame count or a tick count on a frame boundary | `exactTime(clock, frames, rate)` or `fromTicks(clock, ticks, rate)` | Preserves the exact position. The tick grid has 254,016,000,000 ticks per second. |
| A tick count anywhere within a frame | `fromContainingTicks(clock, ticks, rate)` | Returns the frame containing the tick, including its first tick, and requires whole ticks per frame. Omitting the rate selects the containing whole millisecond. |
| A frame count and a known grid in ticks per frame | `ticksAtGrid(frames, grid)` | Multiplies the unsigned frame count by the positive ticks-per-frame count and returns the exact tick count as a decimal string. |
| A timestamp from a variable-rate stream or an audio sample index | `fileTime(clock, count, timescale)` | Preserves the count in the file’s own units. Supply a target frame rate when converting to frames. |

Pass counts as decimal strings and choose the clock the value belongs to (`source`, `reel` or `timeline`). A range is empty when its selected start is at or beyond its selected end.

**At 24000/1001 fps**, frame 300 starts at 12.5125 seconds. An editor writes it as 12512 whole milliseconds. Reading `"12512"` with `fromPremiereMilliseconds` returns frame 300. Given `"12.512"` as decimal seconds instead, the instant is still in frame 299, and a range starting there begins at frame 300.

## Store a frame in whole milliseconds

The ruled writer and reader accept rates through 1000 fps. Store both fields together. The milliseconds must be unpadded whole-number text, and the rule must be either `"floored-start"` or `"first-inside"`. The reader refuses a value that no frame writes under its rule.

```js
const rate = { num: 24000, den: 1001 };
const frame = exactTime("timeline", "300", rate);
const saved = toRuledMilliseconds(frame, "first-inside"); // { milliseconds: "12513", rule: "first-inside" }
fromRuledMilliseconds("timeline", saved, rate).frames;   // 300n
fromFrameMilliseconds("timeline", "12512", rate).rule;   // "floored-start", also frame 300
```

The bare reader accepts rates through 500 fps, where at most one start can qualify. It reports `"exact"` when the frame starts on the supplied millisecond.

## Read and write a timeline time or range

Pass a parsed `RationalTime.1` object to `fromOtioTime(clock, object)`, or a `TimeRange.1` object to `fromOtioRange(clock, object)`. A range returns its start and duration on the caller’s clock. Both must have the same rate.

```js
const start = { OTIO_SCHEMA: "RationalTime.1", value: 86472, rate: 23.976023976023978 };
const time = fromOtioTime("source", start); // frame 86472 at 24000/1001
const range = fromOtioRange("source", {
  OTIO_SCHEMA: "TimeRange.1",
  start_time: start,
  duration: { ...start, value: 96 },
}); // starts at frame 86472 and lasts 96 frames
```

The numeric frame count must be whole and between 0 and 9,007,199,254,740,991 inclusive. A positive whole rate within that same safe range reads as N/1, including rates such as 12 and 120. The readers also recognize the exact doubles for 24000/1001, 48000/1001, 30000/1001 and 60000/1001.

For any other fractional rate, pass its known rational as the third argument to either reader. For example, `fromOtioTime("source", { ...start, rate: 14.985014985014985 }, { num: 15000, den: 1001 })` returns frame 86472 at 15000/1001. An explicit rate must match the file’s double exactly, including both rates in a range. A fractional rate such as `23.976` raises `INVALID_RATE` without a matching explicit rational.

The format carries no drop-frame choice. Supply that choice when rendering timecode.

`toOtioTime` and `toOtioRange` are available in all three builds. The writer divides the rational rate’s numerator by its denominator. Keep that double at full precision when serializing it. Use the same clock when reading the object back.

```js
const rate = { num: 30000, den: 1001 };
const pick = exactTime("source", "107894", rate);
const wire = toOtioTime(pick); // { OTIO_SCHEMA: "RationalTime.1", value: 107894, rate: 29.97002997002997 }
const restored = fromOtioTime("source", JSON.parse(JSON.stringify(wire)));
// restored.frames is 107894n, at 30000/1001 on the source clock.

const duration = exactTime("source", "96", rate);
const span = toOtioRange({ start: pick, duration });
const range = fromOtioRange("source", span); // start 107894, duration 96 frames
```

## Work in the file’s own time units

Pass the count and the positive timescale (units per second) as unpadded decimal strings. A variable-rate clip can use its stream timestamps directly. Audio at 48 kHz uses sample indices with timescale `"48000"`.

```js
const position = fileTime("source", "25", "600"); // 25/600 second
fileTimeToTicks(position);                        // "10584000000"
const rate = { num: 25, den: 1 };                 // position is at 25/24 frames
try {
  fileTimeToFrames(position, rate);
} catch (error) {
  console.log(error.code);                        // INEXACT
}
fileTimeToFrames(position, rate, "start").frames; // 2n
fileTimeToFrames(position, rate, "end").frames;   // 1n
fileTimeToFrames(position, rate, "instant").frames; // 1n

const wire = toOtioFileTime(position);            // { OTIO_SCHEMA: "RationalTime.1", value: 25, rate: 600 }
fromOtioFileTime("source", wire);                 // { clock: "source", count: "25", timescale: "600" }
```

An exact boundary stays on the same frame for every edge. A fractional tick raises `INEXACT`. The OTIO file-time writer accepts counts and timescales up to 9,007,199,254,740,991 and raises `UNREPRESENTABLE` above that limit.

## Convert between sample counts and frames

A sample count at a whole rate is `fileTime(clock, samples, rate)`, with the sample count and samples per second supplied as decimal strings. Pass an edge to `snapFileTime` to get the selected frame and the signed distance from the input to its start. The movement is a reduced fraction of a second. To recover a whole count at a chosen timescale, pass the frame to `framesToFileTime`.

```js
const audio = fileTime("source", "2001", "48000");
const frame = snapFileTime(audio, { num: 24, den: 1 }, "end");
frame.frames;   // 1n
frame.movement; // { numerator: -1n, denominator: 48000n }
framesToFileTime(frame, "48000"); // { clock: "source", count: "2000", timescale: "48000" }
```

## Use as a dependency

Add this line to the `dependencies` object in your application's `package.json`:

```json
"exact-time": "https://github.com/jchu96/exact-time/releases/download/v0.1.6/exact-time-0.1.6.tgz"
```

Run `npm install` or `bun install`, then use `import { fromTicks } from "exact-time"` or `require("exact-time")`. The tarball includes both Node builds and their TypeScript declarations. No build or install script is required.

Verify the tarball against its SHA-256 entry in the release's `SHA256SUMS` as shown below. Commit your lockfile so future installs can check the same archive against the package manager's integrity digest. A SHA-512 integrity value and the release's SHA-256 value fingerprint the same bytes with different algorithms.

## Use a release

From a checkout of this repository, download all assets for the chosen tag into a new directory and verify their SHA-256 fingerprints. Keep the tag and the verified fingerprint of each file you use with your application.

```sh
gh release download v0.1.6 --dir exact-time-v0.1.6
(cd exact-time-v0.1.6 && shasum -a 256 -c SHA256SUMS)
```

On Linux, `sha256sum --check SHA256SUMS` also verifies the download. On a subsequent install, compare the downloaded files against your saved fingerprints.

**Node.js** — Copy `exact-time.mjs` and its TypeScript declaration `exact-time.d.mts` beside your code. CommonJS callers use `require("./exact-time.cjs")` with `exact-time.d.cts` alongside it.

```js
import { snapDecimalSeconds } from "./exact-time.mjs";

const film = { num: 24000, den: 1001 };
const cut = snapDecimalSeconds("timeline", "12.512", film, "start");
console.log(cut.frames); // 300n
```

**Python** — Copy `exact_time.py` beside your script. It uses the standard library.

```python
from exact_time import fromPremiereMilliseconds

film = {"num": 24000, "den": 1001}
print(fromPremiereMilliseconds("timeline", "12512", film)["frames"])  # 300
```

**ExtendScript panel** — Copy `exact-time.jsx` beside the panel’s host script and include it before calling `ExactTime`. The ES3 implementation returns frame counts as decimal strings.

```js
#include "exact-time.jsx"
var film = { num: 24000, den: 1001 };
var frame = ExactTime.exactTime("timeline", "300", film);
var ms = ExactTime.toPremiereMilliseconds(frame); // "12512"
```

## Validators

Use `MEDIA_CLOCKS` to enumerate the accepted names in order and `mediaClockSchema.parse(value)` to check a stored clock. It returns the clock name or raises `INVALID_INPUT` with the same message in Node, Python and ExtendScript. Node callers can also use `rateSchema` and `timecodeSpecSchema` to validate a rate or timecode specification.

Node exposes a frozen array and Python exposes a tuple. ExtendScript hosts without `Object.freeze` receive an array snapshot. Editing that snapshot has no effect on validation.

## Refusal codes

Read `error.code` in JavaScript and ExtendScript or `exc.code` in Python to distinguish conversion refusals. For example, `fromTicks("source", "1", { num: 25, den: 1 })` raises `NOT_ON_FRAME_BOUNDARY`. The same input to `fromContainingTicks` selects frame zero.

| Code | Meaning |
| --- | --- |
| `NOT_ON_FRAME_BOUNDARY` | The requested exact position falls between frame boundaries. |
| `INEXACT` | The file-clock position falls between whole ticks or exact frame boundaries, or a frame start falls between whole file counts. |
| `INVALID_RATE` | The rate or rate specification is invalid, ambiguous or unsupported for the conversion. Ruled milliseconds accept up to 1000 fps and the bare frame reader accepts up to 500 fps. |
| `INVALID_TIMECODE` | The label, separator, frame field or explicit drop-frame choice is invalid or missing. |
| `UNREPRESENTABLE` | The requested representation is unavailable, such as fractional ticks per frame or a millisecond that no frame writes under the chosen rule. The bare reader also uses this code when no frame start is strictly less than 1 ms away. |
| `INVALID_INPUT` | Another input requirement failed, such as the clock, count syntax, grid size, video-frame unit, frame edge or ruled value shape. |

## Limits

The TypeScript rate validators accept ordinary rate objects with numeric fields. A getter that mutates the object during validation can change the outcome. A refusal throws a plain `RangeError` or `TypeError` with a message and no `issues` array. When migrating from the earlier in-tool module, use the code to classify refusals and the message for display.

## Test and build

Use Node 22.12+ or 24 and Python 3.11 or 3.13. With `python3` on your path, run:

```sh
npm ci
npm run check
```

The suite checks clock types, the independent oracle, and all 279 contract rows against both Node builds, Python and the ES3 file. The ES3 tests use Node’s VM. The table and the two design records explain the conversion rules. [Case table](contracts/time-cases.json) · [Exact frames](docs/adr/0027-exact-rational-frame-times.md) · [Choosing a frame](docs/adr/0028-time-to-frame.md)

Run `npm run release` to rebuild the standalone files, dependency tarball and their `SHA256SUMS` manifest in `dist/`. A matching version tag such as `v0.1.6` attaches those files to a GitHub release after the test matrix passes.

Distributed under the [MIT license](LICENSE).
