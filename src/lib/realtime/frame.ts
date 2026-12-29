/**
 * Writes an event as text once, however many connections it goes to: the bus hands each of them the same object, so what
 * was written for the first is what the others are sent. A published event is not changed afterwards. The text is kept
 * only as long as the event itself is.
 */
export function oncePerEvent<E extends object>(write: (event: E) => string): (event: E) => string {
  const written = new WeakMap<E, string>();
  return (event) => {
    let text = written.get(event);
    if (text === undefined) {
      text = write(event);
      written.set(event, text);
    }
    return text;
  };
}
