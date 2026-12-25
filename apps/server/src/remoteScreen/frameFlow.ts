// Adapted from Alma's electron/screen-frame-flow.ts (https://github.com/yetone/alma).
// Copyright (c) 2025-2026 yetone. MIT License; see third-party-licenses.config.json.

const MAX_IN_FLIGHT = 2;
/** Video pictures are small, and at 30 a second several share one round trip. */
const MAX_VIDEO_IN_FLIGHT = 6;
const MAX_IN_FLIGHT_BYTES = 600_000;
/** A picture not drawn by now counts as lost, so one missing ack cannot stop the rest. */
const ACK_TIMEOUT_MS = 3_000;
/** Slower than this from send to drawn: take smaller pictures. */
const SLOW_MS = 900;
/** Faster than this for a while: take sharper ones again. */
const FAST_MS = 300;
const STEP_DOWN_GAP_MS = 2_000;
const STEP_UP_GAP_MS = 6_000;
/** The link's own round trip, up to this, is no sign of a picture too big for it. */
const ROUND_TRIP_ALLOWANCE_MS = 400;
const ROUND_TRIP_SAMPLES = 16;
/** A gap this long between drawn pictures while newer ones were on their way is a stall. */
const STALL_MS = 1_000;

export interface FlowTier {
  readonly maxWidth: number;
  /** For JPEG. */
  readonly quality: number;
  /** For video, in bits per second. */
  readonly bitrate: number;
}

/** Sharpest first. */
export const FLOW_TIERS: readonly FlowTier[] = [
  { maxWidth: 1920, quality: 0.6, bitrate: 8_000_000 },
  { maxWidth: 1600, quality: 0.5, bitrate: 4_000_000 },
  { maxWidth: 1280, quality: 0.5, bitrate: 2_000_000 },
  { maxWidth: 960, quality: 0.45, bitrate: 1_000_000 },
  { maxWidth: 640, quality: 0.4, bitrate: 500_000 },
];

/**
 * Decides when the next picture may leave and how large it is, from the viewer's acks alone. The
 * socket's own buffer says nothing: a relay reads it at once and queues further down, where old
 * pictures would pile up for seconds.
 */
export class FrameFlow {
  /** Whether pictures build on each other, as in H.264. */
  video = false;
  private readonly inFlight = new Map<number, { readonly at: number; readonly bytes: number }>();
  private tierIndex = 0;
  private tierChangedAt = 0;
  private fastSince: number | null = null;
  private delivery = 0;
  private readonly recent: number[] = [];
  private sentCount = 0;
  private ackedCount = 0;
  private lostCount = 0;
  private stallCount = 0;
  private longestDelivery = 0;

  tier(): FlowTier {
    return FLOW_TIERS[this.tierIndex]!;
  }

  canSend(now: number): boolean {
    this.expire(now);
    // On a slow link a second picture would only arrive older.
    const most =
      this.delivery >= this.slowMark() / 2 ? 1 : this.video ? MAX_VIDEO_IN_FLIGHT : MAX_IN_FLIGHT;
    if (this.inFlight.size >= most) return false;
    let bytes = 0;
    for (const frame of this.inFlight.values()) bytes += frame.bytes;
    return bytes < MAX_IN_FLIGHT_BYTES;
  }

  sent(sequence: number, bytes: number, now: number): void {
    this.sentCount += 1;
    this.inFlight.set(sequence, { at: now, bytes });
  }

  /** The viewer drew `sequence`. Pictures before it were overtaken and are not waited on. */
  acked(sequence: number, now: number): void {
    const frame = this.inFlight.get(sequence);
    if (frame === undefined) return;
    for (const earlier of this.inFlight.keys())
      if (earlier <= sequence) this.inFlight.delete(earlier);
    const delivery = now - frame.at;
    this.ackedCount += 1;
    this.longestDelivery = Math.max(this.longestDelivery, delivery);
    if (delivery >= STALL_MS) this.stallCount += 1;
    this.delivery = this.delivery === 0 ? delivery : this.delivery * 0.7 + delivery * 0.3;
    this.adapt(now);
    this.recent.push(delivery);
    if (this.recent.length > ROUND_TRIP_SAMPLES) this.recent.shift();
  }

  summary() {
    return {
      video: this.video,
      sent: this.sentCount,
      acked: this.ackedCount,
      lost: this.lostCount,
      stalls: this.stallCount,
      deliveryMs: Math.round(this.delivery),
      longestDeliveryMs: Math.round(this.longestDelivery),
      maxWidth: this.tier().maxWidth,
    };
  }

  private expire(now: number): void {
    for (const [sequence, frame] of this.inFlight) {
      // Still on its way: take the next one smaller without waiting to hear how slow this was.
      if (now - frame.at > this.slowMark()) this.stepDown(now);
      if (now - frame.at < ACK_TIMEOUT_MS) continue;
      this.inFlight.delete(sequence);
      this.lostCount += 1;
      this.stallCount += 1;
    }
  }

  private roundTrip(): number {
    return this.recent.length === 0 ? 0 : Math.min(ROUND_TRIP_ALLOWANCE_MS, ...this.recent);
  }

  private slowMark(): number {
    return SLOW_MS + this.roundTrip();
  }

  private adapt(now: number): void {
    if (this.delivery > this.slowMark()) {
      this.fastSince = null;
      this.stepDown(now);
      return;
    }
    if (this.delivery >= FAST_MS + this.roundTrip()) {
      this.fastSince = null;
      return;
    }
    this.fastSince ??= now;
    if (
      this.tierIndex > 0 &&
      now - this.fastSince >= STEP_UP_GAP_MS &&
      now - this.tierChangedAt >= STEP_UP_GAP_MS
    ) {
      this.tierIndex -= 1;
      this.tierChangedAt = now;
      this.fastSince = now;
    }
  }

  private stepDown(now: number): void {
    if (this.tierIndex === FLOW_TIERS.length - 1) return;
    if (this.tierChangedAt !== 0 && now - this.tierChangedAt < STEP_DOWN_GAP_MS) return;
    this.tierIndex += 1;
    this.tierChangedAt = now;
  }
}
