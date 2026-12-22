/**
 * What a Bot task does when the turn that works on it ends, or is replaced, or never ends. Pure:
 * `foldTurnEvent` keeps what was seen of one agent's turns for its running task, `decideTurn`
 * says what the daemon does next. `BotTaskDispatcher` feeds events in and carries actions out;
 * nothing here reads a clock or a store.
 *
 * Rules the table below comes from:
 * 1. A task is parked as `stopped` only when its turn has ended as cancelled after a Stop was
 *    asked for it, and the agent is still there after the settle time (an archive stops the turn
 *    first and removes the agent a moment later).
 * 2. A turn that ends any other way (done, no report, cancelled by a replacing prompt, a reload
 *    or a rewind, failed) is a turn end: idle for the settle time, then one reminder, then the
 *    task waits for the user. A failed turn fails the task, unless it failed for want of sign-in.
 * 3. A task that is `running` on a live agent always has a turn running, or a check booked: when
 *    nothing runs and no end was seen (a restart, a lost event) the idle rule starts anyway.
 * 4. A Stop that was not carried out (refused, or the turn finished first) is forgotten at the
 *    end of that turn. A Stop of a turn that began before the task was handed over is ignored,
 *    and so is the daemon's own interrupt for a cancelled task.
 *
 * What ended the turn × when it ended (rows) → the task's state, and who wakes the queue:
 *
 *   how the turn ends / is replaced        before the receipt        receipt written, not        after run.delivered
 *                                                                    yet run.delivered
 *   ------------------------------------------------------------------------------------------------------------------------
 *   Bot reports done in the turn           (not possible: the        report -> done; the         report -> done; the store
 *                                          Bot has no task yet)      store change wakes it       change wakes the queue
 *   ends normally, no report               ignored (turn of a        idle rule once delivered    idle 3 s -> reminder ->
 *                                          chat before the task)     (delivered() wakes it)      waiting_user no_report;
 *                                                                                                timer `turn:<agent>`
 *   provider error                         ignored                   failTurn once delivered     failed, or sign-in hold
 *   Stop confirmed by the provider         Stop ignored (not the     parkStopAt set; parked      parked `stopped` after 3 s
 *   (turn_canceled after a Stop)           task's turn)              `stopped` after 3 s         if the agent is still there
 *   Stop slower than 3 s                   -                         wait: the turn runs         wait: the turn runs; the 3 s
 *                                                                                                start at its end
 *   Stop refused / turn finishes first     -                         forgotten at the turn end;  forgotten at the turn end;
 *                                                                    normal end rule             normal end rule
 *   interrupt with a replacing turn        ignored                   end cleared by the new      end cleared by the new turn;
 *                                                                    turn; its end is a turn     its end is a turn end
 *                                                                    end
 *   /clear, archive                        agent gone: the running   same                         agent gone: back to the
 *                                          task goes back to the                                   front of the queue and a
 *                                          front of the queue                                      new agent is opened; a
 *                                                                                                  Stop seen first waits 3 s
 *                                                                                                  and finds the agent gone
 *   reload, rewind (turn cancelled,        ignored                   idle rule                   idle 3 s -> reminder
 *   no Stop, no replacing turn)
 *   cancelling the task                    message taken back        stopWork interrupts the     stopWork interrupts the
 *                                                                    task's turn (own mark)      task's turn (own mark), or
 *                                                                                                sends the cancel notice
 *                                                                                                behind a stray turn
 *   daemon restarts                        task still queued or      receipt found -> delivered, delivered -> the turn died:
 *                                          running undelivered:      and the turn counts as      counts as ended -> idle rule
 *                                          message sent again        ended -> idle rule
 *
 * Residual: an archive that takes longer than the settle time after the turn ended parks the task
 * as `stopped` before the agent is gone.
 */

export type TurnOutcome =
  | { kind: "completed" }
  | { kind: "canceled" }
  | { kind: "failed"; error: string };

/** What was seen of the turns of one agent since its running task was handed over. */
export interface TurnTrack {
  /** A turn began since the hand-over; a Stop or an end before that is not about the task. */
  started: boolean;
  /** The task's own turn: not begun, running, or over. Later turns (chat, notices) are strays. */
  turn: "none" | "running" | "over";
  /** A Stop was asked and the turn it was for has not ended. */
  stopPending: boolean;
  /** When the task's turn ended as cancelled after a Stop; it is parked once the agent is still there. */
  parkStopAt: number | null;
  /** How the last turn ended, until a turn starts or the end is acted on. */
  end: TurnOutcome | null;
  /** The daemon is interrupting the task's turn for a cancelled task. */
  own: boolean;
  /** Since when nothing has run, for the idle rule. */
  idleSince: number | null;
}

export type TurnEvent =
  | { kind: "started" }
  | { kind: "ended"; outcome: TurnOutcome; now: number }
  | { kind: "stopped" }
  | { kind: "delivered" }
  | { kind: "ownInterrupt" };

export function freshTurnTrack(): TurnTrack {
  return {
    started: false,
    turn: "none",
    stopPending: false,
    parkStopAt: null,
    end: null,
    own: false,
    idleSince: null,
  };
}

/** The track of a task whose turn died with the last process: it counts as ended. */
export function restoredTurnTrack(): TurnTrack {
  return { ...freshTurnTrack(), started: true, turn: "over", end: { kind: "completed" } };
}

export function foldTurnEvent(track: TurnTrack, event: TurnEvent): TurnTrack {
  switch (event.kind) {
    case "started":
      // A new turn is not the one a Stop or an interrupt was for.
      return {
        ...track,
        started: true,
        own: false,
        stopPending: false,
        end: null,
        idleSince: null,
        turn: track.turn === "none" ? "running" : track.turn,
      };
    case "delivered":
      // A task or reminder message reached the Bot (the turn ahead of it, if any, is over): its
      // next turn is the task's, and a Stop or an end from now on is about it.
      return { ...track, started: true, turn: "none" };
    case "ownInterrupt":
      return { ...track, own: true };
    case "stopped":
      if (!track.started || track.own) return track;
      return { ...track, stopPending: true };
    case "ended": {
      if (track.own) return { ...track, own: false, stopPending: false, end: null, turn: "over" };
      // The end of a turn that began before the task was handed over says nothing about it.
      if (!track.started) return track;
      const stopped = event.outcome.kind === "canceled" && track.stopPending;
      return {
        ...track,
        turn: "over",
        stopPending: false,
        parkStopAt: stopped ? event.now : track.parkStopAt,
        end: stopped ? null : event.outcome,
        idleSince: null,
      };
    }
  }
}

export type TurnAction =
  /** A turn runs or an event will come: nothing to do, nothing to book. */
  | { kind: "wait" }
  /** Look again in `inMs`. */
  | { kind: "recheck"; inMs: number }
  | { kind: "park"; reason: "stopped" | "no_report" }
  | { kind: "nudge" }
  | { kind: "failed"; error: string };

export interface TurnContext {
  now: number;
  settleMs: number;
  /** A turn, permission, awaited worker, background work, wakeup or queued message is pending. */
  blocked: boolean;
  /** The reminder was already sent for this attempt. */
  nudged: boolean;
}

/** The next step for a delivered, running task on a live agent. */
export function decideTurn(
  track: TurnTrack,
  ctx: TurnContext,
): { track: TurnTrack; action: TurnAction } {
  if (track.parkStopAt !== null) {
    const waited = ctx.now - track.parkStopAt;
    if (waited < ctx.settleMs) {
      return { track, action: { kind: "recheck", inMs: ctx.settleMs - waited } };
    }
    return {
      track: { ...track, parkStopAt: null, end: null },
      action: { kind: "park", reason: "stopped" },
    };
  }
  if (track.end?.kind === "failed") {
    return { track: { ...track, end: null }, action: { kind: "failed", error: track.end.error } };
  }
  if (ctx.blocked) return { track: { ...track, idleSince: null }, action: { kind: "wait" } };

  // Nothing runs. Whether an end was seen or not, the idle rule applies.
  const since = track.idleSince ?? ctx.now;
  const waited = ctx.now - since;
  if (waited < ctx.settleMs) {
    return {
      track: { ...track, idleSince: since },
      action: { kind: "recheck", inMs: ctx.settleMs - waited },
    };
  }
  const settled = { ...track, idleSince: null, end: null };
  return {
    track: settled,
    action: ctx.nudged ? { kind: "park", reason: "no_report" } : { kind: "nudge" },
  };
}
