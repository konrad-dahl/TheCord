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
 * Signals that come while a key is being fetched are answered by one more fetch, so a burst of commits costs two and not one each.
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
  private unsubscribe: (() => void) | null = null;
  private running = false;
  /** Something was heard that the fetch under way, or the one made before there was a connection, may have missed. */
  private again = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private patience: ReturnType<typeof setTimeout> | undefined;
  private tries = 0;
  private fetchedAt = 0;
  /** The fetch is asked for by sound that did not open, and how many of those in a row brought nothing new. */
  private forSound = false;
  private fruitless = 0;

  constructor(
    private readonly source: VoiceKeySource,
    private readonly channelId: string,
    private readonly onHold: (hold: VoiceHold | null) => void,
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

  /** The connection made with the first key: the keys after it go to this. */
  attach(transport: Connection): void {
    this.transport = transport;
    if (this.again) this.refresh();
    else if (this.hold) this.retry();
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
    const known = this.current;
    if (signal.type === "epoch" && !(this.announced?.groupId === signal.groupId && this.announced.epoch >= signal.epoch)) this.announced = signal;
    // Every message says its epoch, and most are of the one this call is in
    if (signal.type === "epoch" && known && !this.hold && signal.groupId === known.groupId && signal.epoch <= known.epoch) return;
    const transport = this.transport;
    if (signal.type !== "changed" && transport && !this.stopped) this.patience ??= setTimeout(() => this.suspend(transport), PATIENCE_MS);
    this.refresh();
  }

  private refresh(): void {
    if (this.stopped) return;
    if (this.running || !this.transport) this.again = true;
    else void this.run(this.transport);
  }

  private disarm(): void {
    clearTimeout(this.patience);
    this.patience = undefined;
  }

  /** The microphone closes on this device whatever the page does, and the page is told why. */
  private suspend(transport: Connection): void {
    this.say("no_key");
    void transport.suspend().catch(() => {});
  }

  private async run(transport: Connection): Promise<void> {
    this.running = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    do {
      this.again = false;
      const { announced } = this;
      try {
        const key = await this.source.key(this.channelId);
        if (this.stopped) return;
        // The device could not follow the group there: this is the key of whoever has left since
        if (key.groupId === announced?.groupId && key.epoch < announced.epoch) throw new Error("The group is past this key's epoch");
        // A blocked key closes the microphone before anything waits for it, and a good one is in place before it opens
        if (key.blocked) this.say(key.blocked);
        await transport.rekey(key);
        if (this.stopped) return;
        this.took(key);
        // What was heard meanwhile may be of an epoch after this one
        if (!this.again) this.disarm();
      } catch {
        if (this.stopped) return;
        this.disarm();
        this.suspend(transport);
      }
    } while (this.again);
    this.running = false;
    if (this.hold) this.retry();
    else this.tries = 0;
  }

  private took(key: VoiceEpochKey): void {
    const same = this.current?.groupId === key.groupId && this.current.epoch === key.epoch;
    if (!this.stopped && !!key.lingering !== !!this.current?.lingering) this.onLingering(!!key.lingering);
    if (!same) this.fruitless = 0;
    else if (this.forSound) this.fruitless += 1;
    this.forSound = false;
    this.current = key;
    this.fetchedAt = Date.now();
    this.say(key.blocked ?? null);
  }

  private say(hold: VoiceHold | null): void {
    if (this.stopped || hold === this.hold) return;
    this.hold = hold;
    this.onHold(hold);
  }

  private retry(): void {
    const wait = Math.min(HOLD_RETRY_MIN_MS * 2 ** this.tries, HOLD_RETRY_MAX_MS);
    this.tries += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), wait);
  }
}
