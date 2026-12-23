import { describe, expect, it } from "vitest";

import {
  decideTurn,
  foldTurnEvent,
  freshTurnTrack,
  restoredTurnTrack,
  STOP_WINDOW_MS,
  type TurnAction,
  type TurnEvent,
  type TurnTrack,
} from "./turn-policy.js";

const SETTLE = 3000;
const CANCELED = { kind: "canceled" } as const;
const COMPLETED = { kind: "completed" } as const;

const fold = (events: TurnEvent[], from: TurnTrack = freshTurnTrack()): TurnTrack =>
  events.reduce(foldTurnEvent, from);

/** The decision at `now`, when `blocked` says whether something runs. */
const decide = (
  track: TurnTrack,
  now: number,
  options: { blocked?: boolean; nudged?: boolean } = {},
): { track: TurnTrack; action: TurnAction } =>
  decideTurn(track, {
    now,
    settleMs: SETTLE,
    blocked: options.blocked ?? false,
    nudged: options.nudged ?? false,
  });

const describeAction = (action: TurnAction): string => {
  if (action.kind === "recheck") return `recheck ${action.inMs}`;
  if (action.kind === "park") return `park ${action.reason}`;
  return action.kind;
};

/** Decides at each time in turn, as the dispatcher does when its booked check fires. */
const actionsAt = (track: TurnTrack, times: number[], options: { nudged?: boolean } = {}) => {
  let current = track;
  return times.map((now) => {
    const result = decide(current, now, options);
    current = result.track;
    return describeAction(result.action);
  });
};

const delivered: TurnEvent[] = [{ kind: "dispatched" }, { kind: "started" }, { kind: "delivered" }];

describe("turn policy: how a turn ends", () => {
  it("a normal end with no report: idle for the settle time, one reminder, then the user", () => {
    const ended = fold([...delivered, { kind: "ended", outcome: COMPLETED, now: 100 }]);
    expect(actionsAt(ended, [100, 3100])).toEqual(["recheck 3000", "nudge"]);
    // After the reminder reached the Bot and its turn ended too.
    const again = fold(
      [{ kind: "delivered" }, { kind: "started" }, { kind: "ended", outcome: COMPLETED, now: 0 }],
      ended,
    );
    expect(actionsAt(again, [0, 3000], { nudged: true })).toEqual([
      "recheck 3000",
      "park no_report",
    ]);
  });

  it("a turn that runs asks nothing and books nothing", () => {
    const track = fold(delivered);
    expect(decide(track, 5000, { blocked: true }).action).toEqual({ kind: "wait" });
  });

  it("a failed turn fails the task at once, even while something else runs", () => {
    const failed = fold([
      ...delivered,
      { kind: "ended", outcome: { kind: "failed", error: "x" }, now: 1 },
    ]);
    expect(decide(failed, 1, { blocked: true }).action).toEqual({ kind: "failed", error: "x" });
  });

  it("a Stop the provider confirms parks the task after the settle time", () => {
    const stopped = fold([
      ...delivered,
      { kind: "stopped", now: 0 },
      { kind: "ended", outcome: CANCELED, now: 1000 },
    ]);
    expect(actionsAt(stopped, [1000, 3999, 4000])).toEqual([
      "recheck 3000",
      "recheck 1",
      "park stopped",
    ]);
  });

  it("a Stop slower than the settle time counts from the end of the turn, not from the Stop", () => {
    const stopping = fold([...delivered, { kind: "stopped", now: 0 }]);
    expect(decide(stopping, 9000, { blocked: true }).action).toEqual({ kind: "wait" });
    const ended = foldTurnEvent(stopping, { kind: "ended", outcome: CANCELED, now: 9000 });
    expect(actionsAt(ended, [9000, 12000])).toEqual(["recheck 3000", "park stopped"]);
  });

  it("a Stop that was refused, or that the turn outran, is forgotten at the turn's end", () => {
    const outran = fold([
      ...delivered,
      { kind: "stopped", now: 0 },
      { kind: "ended", outcome: COMPLETED, now: 50 },
    ]);
    expect(outran.parkStopAt).toBeNull();
    expect(actionsAt(outran, [50, 3050])).toEqual(["recheck 3000", "nudge"]);
  });

  it("a user Stop followed by a new turn within the settle time still parks the task", () => {
    const track = fold([
      ...delivered,
      { kind: "stopped", now: 0 },
      { kind: "ended", outcome: CANCELED, now: 0 },
      { kind: "started" },
    ]);
    expect(decide(track, 3000, { blocked: true }).action).toEqual({
      kind: "park",
      reason: "stopped",
    });
  });

  it("a turn replaced by a prompt, a reload or a rewind is a turn end, not a Stop", () => {
    const cancelled = fold([...delivered, { kind: "ended", outcome: CANCELED, now: 0 }]);
    expect(cancelled.parkStopAt).toBeNull();
    expect(actionsAt(cancelled, [0, 3000])).toEqual(["recheck 3000", "nudge"]);
    // The replacing turn clears the end; its own end is the one that counts.
    const replaced = foldTurnEvent(cancelled, { kind: "started" });
    expect(replaced.end).toBeNull();
    expect(decide(replaced, 10, { blocked: true }).action).toEqual({ kind: "wait" });
  });

  it("a Stop or an end from before the task was handed over says nothing about it", () => {
    const fresh = freshTurnTrack();
    expect(foldTurnEvent(fresh, { kind: "stopped", now: 0 })).toEqual(fresh);
    expect(foldTurnEvent(fresh, { kind: "ended", outcome: CANCELED, now: 1 })).toEqual(fresh);
  });

  it("the daemon's own interrupt neither parks the task nor leaves an end behind", () => {
    const own = fold([...delivered, { kind: "ownInterrupt" }, { kind: "stopped", now: 0 }]);
    expect(own.stopAt).toBeNull();
    const ended = foldTurnEvent(own, { kind: "ended", outcome: CANCELED, now: 5 });
    expect(ended).toMatchObject({ parkStopAt: null, end: null, own: false, turn: "over" });
  });

  it("a restart counts the turn of a delivered task as ended", () => {
    expect(actionsAt(restoredTurnTrack(), [0, 3000])).toEqual(["recheck 3000", "nudge"]);
  });

  it("with no end seen and nothing running, the idle rule still starts", () => {
    const track = fold(delivered);
    expect(actionsAt(track, [0, 3000])).toEqual(["recheck 3000", "nudge"]);
  });

  it("anything that runs again resets the idle clock", () => {
    const ended = fold([...delivered, { kind: "ended", outcome: COMPLETED, now: 0 }]);
    const first = decide(ended, 0);
    const busy = decide(first.track, 2000, { blocked: true });
    expect(busy.track.idleSince).toBeNull();
    expect(decide(busy.track, 2500).action).toEqual({ kind: "recheck", inMs: 3000 });
  });

  it("a delivery callback that comes after the turn did not start it over", () => {
    const over = fold([
      { kind: "dispatched" },
      { kind: "started" },
      { kind: "ended", outcome: COMPLETED, now: 0 },
    ]);
    const late = foldTurnEvent(over, { kind: "delivered" });
    expect(late.turn).toBe("over");
    expect(foldTurnEvent(late, { kind: "started" }).turn).toBe("over");
  });

  it("a chat turn that fails or is stopped after the task's own turn ended does not fail or park the task", () => {
    const afterOwn = [
      ...delivered,
      { kind: "ended", outcome: COMPLETED, now: 0 } as TurnEvent,
      { kind: "started" } as TurnEvent,
    ];
    const failed = fold([
      ...afterOwn,
      { kind: "ended", outcome: { kind: "failed", error: "chat blew up" }, now: 5 },
    ]);
    expect(decide(failed, 5, { blocked: true }).action).toEqual({ kind: "wait" });
    const stopped = fold([
      ...afterOwn,
      { kind: "stopped", now: 5 },
      { kind: "ended", outcome: CANCELED, now: 6 },
    ]);
    expect(stopped.parkStopAt).toBeNull();
    expect(decide(stopped, 6, { blocked: true }).action).toEqual({ kind: "wait" });
    // Nothing runs afterwards: the idle rule still applies to the task.
    expect(decide(failed, 100_000, { blocked: false }).action.kind).toBe("recheck");
  });

  it("a chat turn before the task message is dispatched says nothing about the task", () => {
    const chat = fold([
      { kind: "started" },
      { kind: "ended", outcome: { kind: "failed", error: "chat" }, now: 0 },
      { kind: "started" },
      { kind: "stopped", now: 1 },
      { kind: "ended", outcome: CANCELED, now: 2 },
    ]);
    expect(chat).toMatchObject({ started: false, end: null, parkStopAt: null, stopAt: null });
    const task = foldTurnEvent(chat, { kind: "dispatched" });
    expect(foldTurnEvent(task, { kind: "started" }).turn).toBe("running");
    expect(decide(foldTurnEvent(task, { kind: "started" }), 0, { blocked: true }).action).toEqual({
      kind: "wait",
    });
  });

  it("a chat turn the task message replaces ends after the hand-over without ending the task's turn", () => {
    const replaced = fold([
      { kind: "dispatched" },
      { kind: "ended", outcome: CANCELED, now: 0 },
      { kind: "started" },
      { kind: "delivered" },
      { kind: "stopped", now: 5 },
      { kind: "ended", outcome: CANCELED, now: 6 },
    ]);
    expect(decide(replaced, 6, { blocked: false }).action).toEqual({
      kind: "recheck",
      inMs: 3000,
    });
    expect(replaced.parkStopAt).toBe(6);
    const failedChat = fold([
      { kind: "dispatched" },
      { kind: "ended", outcome: { kind: "failed", error: "chat" }, now: 0 },
      { kind: "started" },
    ]);
    expect(failedChat).toMatchObject({ end: null, turn: "running" });
  });

  it("a Stop of a chat turn that runs after the task's turn is over does not park the task", () => {
    const chat = fold([
      ...delivered,
      { kind: "ended", outcome: COMPLETED, now: 0 },
      { kind: "started" },
      { kind: "stopped", now: 10 },
      { kind: "ended", outcome: CANCELED, now: 11 },
    ]);
    expect(chat.parkStopAt).toBeNull();
  });

  it("a Stop that was refused lapses: a reload long after it is not a Stop", () => {
    const refused = fold([...delivered, { kind: "stopped", now: 0 }]);
    const reloaded = foldTurnEvent(refused, {
      kind: "ended",
      outcome: CANCELED,
      now: STOP_WINDOW_MS + 1,
    });
    expect(reloaded.parkStopAt).toBeNull();
    expect(reloaded.end).toEqual(CANCELED);
  });

  it("an error stays until it has been acted on, even if the next turn starts first", () => {
    const failed = fold([
      ...delivered,
      { kind: "ended", outcome: { kind: "failed", error: "x" }, now: 0 },
      { kind: "started" },
    ]);
    expect(decide(failed, 0, { blocked: true }).action).toEqual({ kind: "failed", error: "x" });
  });

  it("an error is not replaced by a chat turn that ran and ended before delivery was recorded", () => {
    const failed = fold([
      ...delivered,
      { kind: "ended", outcome: { kind: "failed", error: "x" }, now: 0 },
      { kind: "started" },
      { kind: "ended", outcome: COMPLETED, now: 1 },
    ]);
    expect(decide(failed, 1, { blocked: false }).action).toEqual({ kind: "failed", error: "x" });
  });

  it("a reminder starts a new round: turns ahead of it say nothing until it is delivered", () => {
    const over = fold([...delivered, { kind: "ended", outcome: COMPLETED, now: 0 }]);
    const sent = foldTurnEvent(over, { kind: "reminderSent", now: 7 });
    expect(sent).toMatchObject({ started: false, turn: "none", end: null, sentAt: 7 });
    expect(foldTurnEvent(sent, { kind: "ended", outcome: CANCELED, now: 8 })).toEqual(sent);
    expect(foldTurnEvent(sent, { kind: "delivered" }).started).toBe(true);
  });

  describe("an error in a turn after the task's own turn", () => {
    const afterOwn: TurnEvent[] = [
      ...delivered,
      { kind: "ended", outcome: COMPLETED, now: 0 },
      { kind: "started" },
    ];
    const providerError = { kind: "failed", error: "provider exploded" } as const;

    it("is kept, and fails the task instead of parking it as no_report", () => {
      const failed = fold([...afterOwn, { kind: "ended", outcome: providerError, now: 5 }]);
      // Nothing happens while the Bot may still wait for workers.
      expect(decide(failed, 5, { blocked: true }).action).toEqual({ kind: "wait" });
      const nudge = decide(failed, 100_000);
      expect(nudge.action).toEqual({ kind: "recheck", inMs: SETTLE });
      const reminded = fold(
        [
          { kind: "reminderSent", now: 100_000 },
          { kind: "delivered" },
          { kind: "started" },
          { kind: "ended", outcome: COMPLETED, now: 100_100 },
        ],
        failed,
      );
      expect(actionsAt(reminded, [100_100], { nudged: true })).toEqual(["recheck 3000"]);
      const parked = decide(decide(reminded, 100_100, { nudged: true }).track, 103_100, {
        nudged: true,
      });
      expect(parked.action).toEqual({ kind: "failed", error: "provider exploded" });
    });

    it("keeps the sign-in flag, so the dispatcher holds the task instead of failing it", () => {
      const failed = fold([
        ...afterOwn,
        { kind: "ended", outcome: { kind: "failed", error: "login", auth: true }, now: 5 },
      ]);
      const first = decide(failed, 10, { nudged: true });
      const last = decide(first.track, 10 + SETTLE, { nudged: true });
      expect(last.action).toEqual({ kind: "failed", error: "login", auth: true });
    });

    it("is cleared by a later turn that runs fine", () => {
      const healed = fold([
        ...afterOwn,
        { kind: "ended", outcome: providerError, now: 5 },
        { kind: "started" },
        { kind: "ended", outcome: COMPLETED, now: 9 },
      ]);
      const first = decide(healed, 10, { nudged: true });
      const last = decide(first.track, 10 + SETTLE, { nudged: true });
      expect(last.action).toEqual({ kind: "park", reason: "no_report" });
    });

    it("is not left behind when the task is settled again", () => {
      const failed = fold([...afterOwn, { kind: "ended", outcome: providerError, now: 5 }]);
      const first = decide(failed, 10, { nudged: true });
      const last = decide(first.track, 10 + SETTLE, { nudged: true });
      expect(last.track.lateError).toBeNull();
    });
  });

  it("after the task's turn the turns that follow are strays", () => {
    const over = fold([...delivered, { kind: "ended", outcome: COMPLETED, now: 0 }]);
    expect(over.turn).toBe("over");
    expect(foldTurnEvent(over, { kind: "started" }).turn).toBe("over");
  });
});
