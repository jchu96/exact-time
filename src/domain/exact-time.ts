import { fail, type RefusalCode } from "./refusal.js";
import { rationalRate, isDropRate, type FrameRate } from "./time-rate.js";
import { MEDIA_CLOCKS, type MediaClock } from "./media-clock.js";

export const TICKS_PER_SECOND = 254016000000n;
const FORMS = "Accepted forms: unsigned whole frames, ticks or milliseconds; HH:MM:SS:FF (non-drop) or HH:MM:SS;FF (drop), at a declared rate.";
function refuse(code: RefusalCode, reason: string): never { return fail(code, new Error(`${reason} ${FORMS}`)); }
function natural(value: string): bigint {
  let trimmed: string;
  try { trimmed = value.trim(); }
  catch (error) { return fail("INVALID_INPUT", error as Error); }
  if (trimmed !== value || !/^(0|[1-9]\d*)$/.test(value)) refuse("INVALID_INPUT", "Expected a non-negative unpadded whole number.");
  return BigInt(value);
}
const CLOCK_REFUSAL = "Expected a source, reel or timeline clock; time of day is not a cut point.";
function isMediaClock(value: unknown): value is MediaClock {
  return MEDIA_CLOCKS.some(clock => clock === value);
}
function namedClock(clock: MediaClock): void {
  if (!isMediaClock(clock)) refuse("INVALID_INPUT", CLOCK_REFUSAL);
}
export const mediaClockSchema = {
  parse(value: unknown): MediaClock {
    if (!isMediaClock(value)) fail("INVALID_INPUT", new Error(CLOCK_REFUSAL));
    return value;
  },
};

declare const exactBrand: unique symbol;
export type ExactTime<C extends MediaClock = MediaClock> = Readonly<{
  clock: C; frames: bigint; rate: Readonly<FrameRate>; unit: "video-frame" | "millisecond";
  [exactBrand]: true;
}>;
export type ApproximateTime<C extends MediaClock = MediaClock> = Readonly<{
  clock: C; seconds: string; precisionMs: number; origin: string;
}>;
export type SnappedTime<C extends MediaClock = MediaClock> = ExactTime<C> & Readonly<{
  snappedTo: string; approximate: ApproximateTime;
}>;
export type ExactRange<C extends MediaClock = MediaClock> = { start: ExactTime<C>; duration: ExactTime<C> };
export type FileTime<C extends MediaClock = MediaClock> = Readonly<{ clock: C; count: string; timescale: string }>;

function normalizedRate(rate: FrameRate): FrameRate {
  try { return rationalRate(rate.num, rate.den); }
  catch { return refuse("INVALID_RATE", "Rate must contain positive safe whole numbers."); }
}
function makeTime<C extends MediaClock>(clock: C, frames: bigint, rate: FrameRate, unit: ExactTime["unit"]): ExactTime<C> {
  namedClock(clock);
  return Object.freeze({ clock, frames, rate: Object.freeze(rate), unit }) as ExactTime<C>;
}
export function exactTime<C extends MediaClock>(clock: C, frames: string, rate: FrameRate): ExactTime<C> {
  return makeTime(clock, natural(frames), normalizedRate(rate), "video-frame");
}
/** A whole-ms source with no declared video rate. Its internal 1000/1 rate is not video. */
export function fromMilliseconds<C extends MediaClock>(clock: C, ms: string, rate?: FrameRate): ExactTime<C> {
  const value = natural(ms);
  if (!rate) return makeTime(clock, value, { num: 1000, den: 1 }, "millisecond");
  const reduced = normalizedRate(rate);
  return makeTime(clock, value * BigInt(reduced.num) / (1000n * BigInt(reduced.den)), reduced, "video-frame");
}
function nominalRate(time: ExactTime, dropFrame: boolean): bigint {
  if (time.unit !== "video-frame") refuse("INVALID_INPUT", "Timecode requires a declared video rate.");
  if (typeof dropFrame !== "boolean") refuse("INVALID_TIMECODE", "Drop-frame must be stated.");
  if (dropFrame && !isDropRate(time.rate)) refuse("INVALID_RATE", "Drop-frame requires 30000/1001 or 60000/1001.");
  return (BigInt(time.rate.num) + BigInt(time.rate.den) - 1n) / BigInt(time.rate.den);
}
export function renderExactTimecode(time: ExactTime, dropFrame: boolean): string {
  const nominal = nominalRate(time, dropFrame);
  let frame = time.frames;
  if (dropFrame) {
    const drop = nominal === 60n ? 4n : 2n;
    const tenMinutes = nominal * 600n - drop * 9n;
    const minute = nominal * 60n - drop;
    const remainder = frame % tenMinutes;
    frame += drop * 9n * (frame / tenMinutes) + (remainder >= drop ? drop * ((remainder - drop) / minute) : 0n);
  }
  const seconds = frame / nominal;
  const fields = [seconds / 3600n, seconds / 60n % 60n, seconds % 60n];
  return `${fields.map(v => String(v).padStart(2, "0")).join(":")}${dropFrame ? ";" : ":"}${String(frame % nominal).padStart(2, "0")}`;
}
export function fromTimecode<C extends MediaClock>(clock: C, value: string, rate: FrameRate, dropFrame: boolean): ExactTime<C> {
  const zero = exactTime(clock, "0", rate);
  const nominal = nominalRate(zero, dropFrame);
  const match = /^(\d{2}|[1-9]\d{2,}):([0-5]\d):([0-5]\d)([:;])(\d{2}|[1-9]\d{2,})$/.exec(value);
  if (!match || match[0] !== value) refuse("INVALID_TIMECODE", "Malformed timecode.");
  if (match[4] !== (dropFrame ? ";" : ":")) refuse("INVALID_TIMECODE", "Timecode separator must match the stated drop-frame choice.");
  const [hours, minutes, seconds, frames] = [match[1]!, match[2]!, match[3]!, match[5]!].map(BigInt) as [bigint, bigint, bigint, bigint];
  if (frames >= nominal) refuse("INVALID_TIMECODE", "Frame field must be below the nominal rate.");
  const drop = dropFrame ? (nominal === 60n ? 4n : 2n) : 0n;
  if (dropFrame && minutes % 10n !== 0n && seconds === 0n && frames < drop) refuse("INVALID_TIMECODE", "Drop-frame label does not exist.");
  const totalMinutes = hours * 60n + minutes;
  return exactTime(clock, String(((totalMinutes * 60n + seconds) * nominal + frames) - drop * (totalMinutes - totalMinutes / 10n)), rate);
}
function ticksPerFrame(time: ExactTime): bigint | undefined {
  const numerator = TICKS_PER_SECOND * BigInt(time.rate.den);
  return numerator % BigInt(time.rate.num) === 0n ? numerator / BigInt(time.rate.num) : undefined;
}
export function ticksAtGrid(frames: string, grid: string): string {
  const step = natural(grid);
  if (step === 0n) refuse("INVALID_INPUT", "Ticks per frame must be positive.");
  return String(natural(frames) * step);
}
function timeAtTicks<C extends MediaClock>(clock: C, ticks: string, rate: FrameRate | undefined, exact: boolean): ExactTime<C> {
  const value = natural(ticks);
  const zero = rate ? exactTime(clock, "0", rate) : fromMilliseconds(clock, "0");
  const step = ticksPerFrame(zero);
  if (step === undefined) refuse("UNREPRESENTABLE", "Ticks per frame are not whole at this rate.");
  if (exact && value % step !== 0n) refuse("NOT_ON_FRAME_BOUNDARY", "Ticks must identify an exact frame boundary.");
  const frames = String(value / step);
  return rate ? exactTime(clock, frames, rate) : fromMilliseconds(clock, frames);
}
export function fromTicks<C extends MediaClock>(clock: C, ticks: string, rate?: FrameRate): ExactTime<C> {
  return timeAtTicks(clock, ticks, rate, true);
}
export function fromContainingTicks<C extends MediaClock>(clock: C, ticks: string, rate?: FrameRate): ExactTime<C> {
  return timeAtTicks(clock, ticks, rate, false);
}
/** Derived reading form only. Reconstruct exact time from frames/rate, never this display. */
function derivedSeconds(time: ExactTime): { seconds: string; secondsDerived: true; secondsUnavailable?: never } | { seconds?: never; secondsDerived: true; secondsUnavailable: string } {
  const num = BigInt(time.rate.num), den = BigInt(time.rate.den);
  const ms = (time.frames * 1000n * den + num - 1n) / num;
  if (ms * num >= (time.frames + 1n) * 1000n * den) return { secondsDerived: true, secondsUnavailable: "No whole millisecond falls inside this frame; three-decimal derived seconds are unavailable." };
  return { seconds: `${ms / 1000n}.${String(ms % 1000n).padStart(3, "0")}`, secondsDerived: true };
}
/** Requesting the unavailable seconds form refuses; the other exact forms remain available. */
export function exactSeconds(time: ExactTime): string {
  const result = derivedSeconds(time);
  if (result.seconds === undefined) refuse("UNREPRESENTABLE", result.secondsUnavailable);
  return result.seconds;
}
export function deriveExact(time: ExactTime, dropFrame?: boolean) {
  const step = ticksPerFrame(time);
  const common = { clock: time.clock, ...derivedSeconds(time),
    ...(step === undefined ? { ticksUnavailable: "Ticks per frame are not whole at this rate." } : { ticks: String(time.frames * step) }) };
  return time.unit === "millisecond" ? { ...common, milliseconds: String(time.frames), rateBasis: "whole-millisecond source; no declared video rate" as const }
    : { ...common, frames: String(time.frames), rate: time.rate, timecode: renderExactTimecode(time, dropFrame!), dropFrame: dropFrame! };
}
/** Exact offsets share a rate; no implicit resampling or snapping. */
export function offsetTime<C extends MediaClock>(time: ExactTime, offset: ExactTime<C>): ExactTime<C> {
  if (time.rate.num !== offset.rate.num || time.rate.den !== offset.rate.den || time.unit !== offset.unit) refuse("INVALID_INPUT", "Exact offsets require the same rate and unit.");
  const frames = String(time.frames + offset.frames);
  return offset.unit === "millisecond" ? fromMilliseconds(offset.clock, frames) : exactTime(offset.clock, frames, offset.rate);
}
/** Pure OTIO export. The floating rate is the only lossy field; unsafe values are refused. */
export function toOtioTime(time: ExactTime) {
  if (time.frames > BigInt(Number.MAX_SAFE_INTEGER)) refuse("UNREPRESENTABLE", "OTIO value exceeds the safe whole-frame range.");
  return { OTIO_SCHEMA: "RationalTime.1" as const, value: Number(time.frames), rate: time.rate.num / time.rate.den };
}
export function toOtioRange(range: ExactRange) {
  if (range.start.clock !== range.duration.clock) refuse("INVALID_INPUT", "A range start and duration must name the same clock.");
  return { OTIO_SCHEMA: "TimeRange.1" as const, start_time: toOtioTime(range.start), duration: toOtioTime(range.duration) };
}

function fileParts(position: FileTime) {
  namedClock(position.clock);
  const count = natural(position.count), timescale = natural(position.timescale);
  if (timescale === 0n) refuse("INVALID_INPUT", "The file timescale must be positive.");
  return { count, timescale };
}

export function fileTime<C extends MediaClock>(clock: C, count: string, timescale: string): FileTime<C> {
  const position = { clock, count, timescale };
  fileParts(position);
  return Object.freeze(position);
}

export function fileTimeToTicks(position: FileTime): string {
  const { count, timescale } = fileParts(position);
  const numerator = count * TICKS_PER_SECOND;
  if (numerator % timescale !== 0n) refuse("INEXACT", "File time falls between whole ticks.");
  return String(numerator / timescale);
}

export function fileTimeToFrames<C extends MediaClock>(position: FileTime<C>, rate: FrameRate, edge?: FrameEdge): ExactTime<C> {
  const { count, timescale } = fileParts(position);
  const reduced = normalizedRate(rate);
  if (edge !== undefined && edge !== "start" && edge !== "end" && edge !== "instant")
    refuse("INVALID_INPUT", "Expected a start, end or instant edge.");
  const numerator = count * BigInt(reduced.num), denominator = timescale * BigInt(reduced.den);
  if (edge === undefined && numerator % denominator !== 0n) refuse("INEXACT", "File time falls between whole frames.");
  const frames = edge === "start" ? ceilQuotient(numerator, denominator) : numerator / denominator;
  return makeTime(position.clock, frames, reduced, "video-frame");
}

export function toOtioFileTime(position: FileTime) {
  const { count, timescale } = fileParts(position);
  if (count > BigInt(Number.MAX_SAFE_INTEGER) || timescale > BigInt(Number.MAX_SAFE_INTEGER))
    refuse("UNREPRESENTABLE", "OTIO file count and timescale must be safe whole numbers.");
  return { OTIO_SCHEMA: "RationalTime.1" as const, value: Number(count), rate: Number(timescale) };
}

export function fromOtioFileTime<C extends MediaClock>(clock: C, input: unknown): FileTime<C> {
  const time = fromOtioTime(clock, input);
  if (time.rate.den !== 1) refuse("INVALID_RATE", "A file timescale must be a whole rate.");
  return fileTime(clock, String(time.frames), String(time.rate.num));
}

function otioRate(rate: unknown, explicitRate?: FrameRate): FrameRate {
  if (explicitRate !== undefined) {
    const reduced = normalizedRate(explicitRate);
    if (rate !== reduced.num / reduced.den) refuse("INVALID_RATE", "OTIO rate must match the explicit rate.");
    return reduced;
  }
  if (typeof rate === "number" && Number.isSafeInteger(rate) && rate > 0) return { num: rate, den: 1 };
  for (const num of [24000, 48000, 30000, 60000]) {
    if (rate === num / 1001) return { num, den: 1001 };
  }
  return refuse("INVALID_RATE", "OTIO rate must exactly match a supported frame rate.");
}

function otioObject(input: unknown, schema: string): Record<string, unknown> {
  if (typeof input !== "object" || input === null || Array.isArray(input) ||
      !("OTIO_SCHEMA" in input) || input.OTIO_SCHEMA !== schema) {
    refuse("INVALID_INPUT", `Expected OTIO_SCHEMA ${schema}.`);
  }
  return input as Record<string, unknown>;
}

export function fromOtioTime<C extends MediaClock>(clock: C, input: unknown, explicitRate?: FrameRate): ExactTime<C> {
  const { value, rate } = otioObject(input, "RationalTime.1");
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    refuse("INVALID_INPUT", "OTIO value must be a non-negative whole number.");
  }
  if (value > Number.MAX_SAFE_INTEGER) refuse("UNREPRESENTABLE", "OTIO value exceeds the safe whole-frame range.");
  return makeTime(clock, BigInt(value), otioRate(rate, explicitRate), "video-frame");
}

export function fromOtioRange<C extends MediaClock>(clock: C, input: unknown, explicitRate?: FrameRate): ExactRange<C> {
  const range = otioObject(input, "TimeRange.1");
  const start = fromOtioTime(clock, range.start_time, explicitRate);
  const duration = fromOtioTime(clock, range.duration, explicitRate);
  if (start.rate.num !== duration.rate.num || start.rate.den !== duration.rate.den) {
    refuse("INVALID_RATE", "OTIO range start and duration must have the same rate.");
  }
  return { start, duration };
}

/** Exact milliseconds only; never invent an ms value for a fractional frame boundary. */
export function exactMilliseconds(time: ExactTime): string | undefined {
  const value = time.frames * 1000n * BigInt(time.rate.den);
  const divisor = BigInt(time.rate.num);
  return value % divisor === 0n ? String(value / divisor) : undefined;
}
/** Declared seconds offsets must be frame boundaries, unlike instant containment. */
export function fromBoundaryMilliseconds<C extends MediaClock>(clock: C, ms: string, rate: FrameRate): ExactTime<C> {
  const time = fromMilliseconds(clock, ms, rate);
  if (exactMilliseconds(time) !== ms) refuse("NOT_ON_FRAME_BOUNDARY", `Seconds offset is between frames ${time.frames}f and ${time.frames + 1n}f at ${time.rate.num}/${time.rate.den}; use a frame count or timecode.`);
  return time;
}
function decimalMs(value: string): bigint {
  if (!/^(0|[1-9]\d*)\.\d{3}$/.test(value) || value.trim() !== value) refuse("INVALID_INPUT", "Approximate seconds must have three decimals.");
  return BigInt(value.replace(".", ""));
}
function readingSeconds(ms: bigint): string { return `${ms / 1000n}.${String(ms % 1000n).padStart(3, "0")}`; }
export function modelTime<C extends MediaClock>(clock: C, timestamp: string): ApproximateTime<C> {
  namedClock(clock);
  if (!/^\d{2,}:[0-5]\d:[0-5]\d$/.test(timestamp) || timestamp.trim() !== timestamp) refuse("INVALID_INPUT", "Model time must be HH:MM:SS.");
  const [hours, minutes, seconds] = timestamp.split(":").map(BigInt) as [bigint, bigint, bigint];
  return { clock, seconds: readingSeconds((hours * 3600n + minutes * 60n + seconds) * 1000n), precisionMs: 1000, origin: "model" };
}
/** Display to milliseconds, preserving the model's stated precision and provenance. No snapping. */
export function offsetApproximate<C extends MediaClock>(time: ApproximateTime, offset: ExactTime<C>): ApproximateTime<C> {
  const denominator = BigInt(offset.rate.num);
  const numerator = decimalMs(time.seconds) * denominator + offset.frames * 1000n * BigInt(offset.rate.den);
  return { ...time, clock: offset.clock, seconds: readingSeconds((numerator + denominator - 1n) / denominator) };
}
export function renderApproximate(time: ApproximateTime): string {
  return `${time.seconds} s ${time.clock} (≈${readingSeconds(BigInt(time.precisionMs)).replace(/\.?0+$/, "")} s; ${time.origin})`;
}

export type FrameEdge = "start" | "end" | "instant";
export type DecimalFrameTime<C extends MediaClock = MediaClock> = ExactTime<C> & Readonly<{
  askedSeconds: string;
  edge: FrameEdge;
  moved: boolean;
  /** Frame start minus asked time, in seconds. The denominator is positive. */
  movement: Readonly<{ numerator: bigint; denominator: bigint }>;
}>;

function ceilQuotient(value: bigint, divisor: bigint): bigint {
  return (value + divisor - 1n) / divisor;
}

function reducedFraction(numerator: bigint, denominator: bigint) {
  let a = numerator < 0n ? -numerator : numerator;
  let b = denominator;
  while (b !== 0n) [a, b] = [b, a % b];
  return Object.freeze({ numerator: numerator / a, denominator: denominator / a });
}

/** Select a boundary or containing frame using the exact digits supplied by the caller. */
export function snapDecimalSeconds<C extends MediaClock>(
  clock: C, seconds: string, rate: FrameRate, edge: FrameEdge,
): DecimalFrameTime<C> {
  if (edge !== "start" && edge !== "end" && edge !== "instant") {
    fail("INVALID_INPUT", new Error("A frame edge is required. Accepted forms: start, end or instant."));
  }
  if (typeof seconds !== "string" || !/^(0|[1-9]\d*)(?:\.\d+)?$/.test(seconds) || seconds.trim() !== seconds) {
    fail("INVALID_INPUT", new Error("Expected decimal seconds as text. Accepted forms: an unsigned unpadded whole number with an optional fraction, such as 0 or 5.010."));
  }
  const reduced = normalizedRate(rate);
  const digits = BigInt(seconds.replace(".", ""));
  const scale = 10n ** BigInt(seconds.split(".")[1]?.length ?? 0);
  const position = digits * BigInt(reduced.num);
  const step = scale * BigInt(reduced.den);
  const frames = edge === "start" ? ceilQuotient(position, step) : position / step;
  const displacement = frames * step - position;
  return Object.freeze({
    ...makeTime(clock, frames, reduced, "video-frame"),
    askedSeconds: seconds, edge, moved: displacement !== 0n,
    movement: reducedFraction(displacement, scale * BigInt(reduced.num)),
  });
}

function premiereFrameScale(rate: FrameRate): bigint {
  const scale = 1000n * BigInt(rate.den);
  if (BigInt(rate.num) > scale) {
    refuse("INVALID_RATE", "Above 1000 fps two frames can share one whole millisecond. Use a declared video rate of at most 1000 fps.");
  }
  return scale;
}

/** Invert the whole millisecond written by flooring a video frame's start. */
export function fromPremiereMilliseconds<C extends MediaClock>(clock: C, ms: string, rate: FrameRate): ExactTime<C> {
  if (typeof ms !== "string") refuse("INVALID_INPUT", "Expected whole milliseconds as text.");
  const value = natural(ms);
  const reduced = normalizedRate(rate);
  const scale = premiereFrameScale(reduced);
  const num = BigInt(reduced.num);
  // The first frame starting at or after ms is the only possible match in [ms, ms + 1).
  const frame = ceilQuotient(value * num, scale);
  if (frame * scale >= (value + 1n) * num) {
    refuse("UNREPRESENTABLE", `No frame writes ${ms} ms. It falls between the values written by frames ${frame - 1n} and ${frame}.`);
  }
  return makeTime(clock, frame, reduced, "video-frame");
}

export function toPremiereMilliseconds(time: ExactTime): string {
  if (time?.unit !== "video-frame") refuse("INVALID_INPUT", "Premiere milliseconds require an exact video frame at a declared video rate.");
  const scale = premiereFrameScale(time.rate);
  return String(time.frames * scale / BigInt(time.rate.num));
}

export type MillisecondRule = "floored-start" | "first-inside";
export type RuledMilliseconds = Readonly<{ milliseconds: string; rule: MillisecondRule }>;

function isMillisecondRule(rule: unknown): rule is MillisecondRule {
  return rule === "floored-start" || rule === "first-inside";
}

export function toRuledMilliseconds(time: ExactTime, rule: MillisecondRule): RuledMilliseconds {
  if (!isMillisecondRule(rule)) refuse("INVALID_INPUT", "Expected a floored-start or first-inside rule.");
  if (time?.unit !== "video-frame") refuse("INVALID_INPUT", "Expected an exact video frame.");
  const start = time.frames * premiereFrameScale(time.rate);
  const num = BigInt(time.rate.num);
  return { milliseconds: String(rule === "floored-start" ? start / num : ceilQuotient(start, num)), rule };
}

function readFrameMillisecond<C extends MediaClock>(clock: C, ms: string, rate: FrameRate, rule?: MillisecondRule) {
  const value = natural(ms);
  const reduced = normalizedRate(rate);
  const num = BigInt(reduced.num);
  const step = rule ? premiereFrameScale(reduced) : 1000n * BigInt(reduced.den);
  if (!rule && num * 2n > step) refuse("INVALID_RATE", "A bare frame millisecond requires at most 500 fps.");
  // Distances to the surrounding starts, measured in units of 1/num milliseconds.
  const instant = value * num, lower = instant / step, after = instant % step;
  let frames = lower, side: MillisecondRule | "exact";
  if (after === 0n) side = "exact";
  else if (rule !== "floored-start" && after < num) side = "first-inside";
  else if (rule !== "first-inside" && step - after < num) {
    side = "floored-start";
    frames++;
  } else return refuse("UNREPRESENTABLE", "No frame start matches this millisecond under the requested rule.");
  return { time: makeTime(clock, frames, reduced, "video-frame"), rule: side };
}

export function fromRuledMilliseconds<C extends MediaClock>(clock: C, value: unknown, rate: FrameRate): ExactTime<C> {
  const pair = value as Partial<Record<keyof RuledMilliseconds, unknown>> | null;
  if (!pair || typeof pair !== "object" || Reflect.ownKeys(pair).length !== 2 ||
      !Object.hasOwn(pair, "milliseconds") || typeof pair.milliseconds !== "string" ||
      !Object.hasOwn(pair, "rule") || !isMillisecondRule(pair.rule))
    refuse("INVALID_INPUT", "Expected exactly milliseconds as whole-number text and a known rule.");
  return readFrameMillisecond(clock, pair.milliseconds, rate, pair.rule).time;
}

export function fromFrameMilliseconds<C extends MediaClock>(clock: C, ms: string, rate: FrameRate) {
  const { time, rule } = readFrameMillisecond(clock, ms, rate);
  return Object.freeze({ ...time, rule });
}

export function snapFileTime<C extends MediaClock>(position: FileTime<C>, rate: FrameRate, edge: FrameEdge) {
  if (edge !== "start" && edge !== "end" && edge !== "instant") refuse("INVALID_INPUT", "Expected a start, end or instant edge.");
  const time = fileTimeToFrames(position, rate, edge);
  const scale = BigInt(position.timescale), num = BigInt(time.rate.num);
  const delta = time.frames * BigInt(time.rate.den) * scale - BigInt(position.count) * num;
  return Object.freeze({ ...time, edge, moved: delta !== 0n, movement: reducedFraction(delta, scale * num) });
}

export function framesToFileTime<C extends MediaClock>(time: ExactTime<C>, timescale: string): FileTime<C> {
  if (time?.unit !== "video-frame") refuse("INVALID_INPUT", "Expected an exact video frame.");
  const scale = natural(timescale);
  if (!scale) refuse("INVALID_INPUT", "The file timescale must be positive.");
  const count = time.frames * BigInt(time.rate.den) * scale, num = BigInt(time.rate.num);
  if (count % num) refuse("INEXACT", "Frame start falls between whole file counts.");
  return fileTime(time.clock, String(count / num), timescale);
}
