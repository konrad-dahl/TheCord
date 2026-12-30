import type { VoiceTransport } from "./transport";
import type { VoiceEpochKey, VoiceHold, VoiceKeySignal, VoiceKeySource } from "./types";

/** What the follower needs of the connection. */
type Connection = Pick<VoiceTransport, "rekey" | "suspend">;

/**
 * Keeps one encrypted call on the key of the epoch the server's group is in. It asks the device for the key again whenever the
 * page hears of something that may have changed it, hands it to the connection, and says when the microphone has to stay closed.
 *
 * It fails closed: from the moment a key could not be had, came back blocked, or took longer than PATIENCE_MS though the group is
 * known to have moved on, the microphone is held and the device has nothing to send with. It asks again after a wait that grows
 * (a commit that was refused, or a network that was away, announces its end to nobody) until the key is good.
 *
 * An answer counts only for what had been heard when it was asked for, or what it shows to have in it: one that is behind an
 * epoch heard of since, or that crossed the word of a removal, is thrown away and asked for again. So a burst of commits costs two
 * fetches and not one each, and a late answer never opens a microphone that was closed for something it does not know of.
 */

/** A held call asks again after this long, doubling to the cap. */
export const HOLD_RETRY_MIN_MS = 1_000;
export const HOLD_RETRY_MAX_MS = 15_000;
/** How long a call goes on with a key the group has left, while the next is fetched: the others hear it no longer than this either. */
export const PATIENCE_MS = 2_000;
/** Sound that no key opens asks at most this often, doubling to the cap while the answer is the key it already has. */
export const NEEDED_MIN_MS = 2_000;
export const NEEDED_MAX_MS = 60_000;

export class KeyFollower {
  private transport: Connection | null = null;
  private current: VoiceEpochKey | null = null;
  /** The newest epoch the page has heard the group is in. */
  private announced: { groupId: string; epoch: number } | null = null;
  private hold: VoiceHold | null = null;
  private people: string[] = [];
  private unsubscribe: (() => void) | null = null;
  private running = false;
  /** Something was heard that the fetch under way, or the one made before there was a connection, may have missed. */
  private again = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Since when something is known that the key in use may not answer to, and what closes the microphone PATIENCE_MS later. */
  private since: number | undefined;
  private patience: ReturnType<typeof setTimeout> | undefined;
  /** How many times the microphone was closed for want of a key: a key that was on its way in meanwhile does not open it. */
  private suspensions = 0;
  private tries = 0;
  private fetchedAt = 0;
  /** The fetch is asked for by sound that did not open, and how many of those in a row brought nothing new. */
  private forSound = false;
  private fruitless = 0;

  constructor(
    private readonly source: VoiceKeySource,
    private readonly channelId: string,
    /** Why the microphone is held, or that it is not any more, and for a device nothing vouches for the people it is said to be of. */
    private readonly onHold: (hold: VoiceHold | null, people: string[]) => void,
    /** Whether a removed device is still in the group, which holds nothing and is for the person to know. */
    private readonly onLingering: (lingering: boolean) => void = () => {},
  ) {}

  /** The first key, before there is a connection. What is heard from here on is not missed. */
  async start(): Promise<VoiceEpochKey> {
    this.unsubscribe = this.source.subscribe((signal) => this.hear(signal));
    const key = await this.source.key(this.channelId);
    this.took(key);
    return key;
  }

  /** The connection made with the first key: the keys after it go to this. What was heard before it has waited since then. */
  attach(transport: Connection): void {
    this.transport = transport;
    if (this.again || (this.current && this.past(this.current))) {
      if (this.since !== undefined) this.arm();
      this.refresh();
    } else {
      this.disarm();
      if (this.hold) this.retry();
    }
  }

  /** Sound arrived that no key opens: the group may have moved on. A person whose device is in no group sounds like that all the time. */
  needed(): void {
    if (this.stopped || this.running || this.timer !== undefined || !this.transport) return;
    this.forSound = true;
    const wait = this.fetchedAt + Math.min(NEEDED_MIN_MS * 2 ** this.fruitless, NEEDED_MAX_MS) - Date.now();
    if (wait <= 0) this.refresh();
    else this.timer = setTimeout(() => this.refresh(), wait);
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    clearTimeout(this.timer);
    this.disarm();
  }

  private hear(signal: VoiceKeySignal): void {
    // Whether an answer that is on its way may lack this without showing it: an epoch of the same group is held against the answer's own
    let missed = true;
    if (signal.type === "epoch") {
      const known = this.current;
      if (!(this.announced?.groupId === signal.groupId && this.announced.epoch >= signal.epoch)) this.announced = signal;
      // Every message says its epoch, and most are of the one this call is in
      if (known && !this.hold && signal.groupId === known.groupId && signal.epoch <= known.epoch) return;
      missed = !!known && signal.groupId !== known.groupId;
    }
    if (signal.type !== "changed") this.arm();
    this.refresh(missed);
  }

  private refresh(missed = false): void {
    if (this.stopped) return;
    if (this.running || !this.transport) this.again ||= missed;
    else void this.run(this.transport);
  }

  /** The microphone closes PATIENCE_MS after the first thing heard that no key has answered to. Before there is a connection only the time is kept. */
  private arm(): void {
    this.since ??= Date.now();
    const { transport } = this;
    if (!transport || this.stopped) return;
    this.patience ??= setTimeout(() => {
      this.disarm();
      this.suspend(transport);
    }, Math.max(0, this.since + PATIENCE_MS - Date.now()));
  }

  private disarm(): void {
    clearTimeout(this.patience);
    this.patience = undefined;
    this.since = undefined;
  }

  /** The microphone closes on this device whatever the page does, and the page is told why. */
  private suspend(transport: Connection): void {
    this.suspensions += 1;
    this.say("no_key");
    void transport.suspend().catch(() => {});
  }

  /** The key is of an epoch the group is known to have left: whoever has left since holds it. */
  private past(key: VoiceEpochKey, known = this.announced): boolean {
    return [known, this.current].some((other) => other?.groupId === key.groupId && other.epoch > key.epoch);
  }

  private async run(transport: Connection): Promise<void> {
    this.running = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    do {
      this.again = false;
      const heard = this.announced;
      try {
        const key = await this.source.key(this.channelId);
        if (this.stopped) return;
        // The device could not follow the group there
        if (this.past(key, heard)) throw new Error("The group is past this key's epoch");
        this.again ||= this.past(key);
        // What was heard since the question may be against it. A blocked key only closes the microphone, so that one is taken
        if (this.again && !key.blocked) continue;
        // It closes before anything waits for it, and a good key is in place before it opens
        if (key.blocked) this.say(key.blocked, key.unvouched);
        const { suspensions } = this;
        await transport.rekey(key);
        if (this.stopped) return;
        this.again ||= this.past(key) || suspensions !== this.suspensions;
        this.took(key, !this.again);
        if (!this.again) this.disarm();
        else if (this.hold && !key.blocked) await transport.suspend();
      } catch (error) {
        if (this.stopped) return;
        // Once per hold, not for every try: the person is told that there is no key, and the log says why
        if (this.hold !== "no_key") console.error("Failed to get the next key for the call:", error);
        this.disarm();
        this.suspend(transport);
      }
    } while (this.again);
    this.running = false;
    if (this.hold) this.retry();
    else this.tries = 0;
  }

  /** The key is in place. Unless it is `sure`, something was heard meanwhile, and what is held stays held. */
  private took(key: VoiceEpochKey, sure = true): void {
    const same = this.current?.groupId === key.groupId && this.current.epoch === key.epoch;
    if (!this.stopped && !!key.lingering !== !!this.current?.lingering) this.onLingering(!!key.lingering);
    if (!same) this.fruitless = 0;
    else if (this.forSound) this.fruitless += 1;
    this.forSound = false;
    this.current = key;
    this.fetchedAt = Date.now();
    if (sure || key.blocked) this.say(key.blocked ?? null, key.unvouched);
  }

  private say(hold: VoiceHold | null, people: string[] = []): void {
    if (this.stopped || (hold === this.hold && people.join() === this.people.join())) return;
    this.hold = hold;
    this.people = people;
    this.onHold(hold, people);
  }

  private retry(): void {
    const wait = Math.min(HOLD_RETRY_MIN_MS * 2 ** this.tries, HOLD_RETRY_MAX_MS);
    this.tries += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), wait);
  }
}
