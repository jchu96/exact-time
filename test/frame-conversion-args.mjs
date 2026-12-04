// Restore the port's native exact time when a fixture supplies a writer's input.
export function frameConversionArgs(api, op, args) {
  if (op !== 'toRuledMilliseconds' && op !== 'framesToFileTime') return args;
  const [time, option] = args;
  const native = time.unit === 'millisecond'
    ? api.fromMilliseconds(time.clock, time.frames)
    : api.exactTime(time.clock, time.frames, time.rate);
  return [native, option];
}
