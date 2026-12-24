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
 *    end of that turn, and lapses after STOP_WINDOW_MS. A Stop of a turn that began before the
 *    task was handed over, of a chat that runs after the task's turn, and the daemon's own
 *    interrupt for a cancelled task are ignored.
 * 5. A delivery callback never moves the turn (it can come after the turn), and one the store
 *    refuses (an attempt that is over) is not folded. An error stays until it was acted on.
 * 6. A message that starts no turn and leaves the agent idle for a minute (time with a turn
 *    running does not count) is taken back and the task is handed over again (a Stop holds the
 *    agent's queue). It goes only if the provider had not admitted it, and a failed withdraw or
 *    release is tried again 10 s later; while a turn runs or a message waits the dispatcher looks
 *    again every 10 s, because nothing tells it when a message is withdrawn.
 *
 * 7. The task's turn is whatever starts after the queue hands the task's or the reminder's message
 *    to the provider (`dispatched`, from the queue's `beforeDispatch`). A chat turn that starts,
 *    fails, is stopped or ends while the message is still queued is not the task's: nothing it
 *    does is counted, and a cancel does not interrupt it. A message restored after a restart has
 *    no such hook; the delivery callback marks it, and a turn that ran before that is missed. When the
 *    message replaces a running turn, that turn's end arrives after `dispatched`; the task's first
 *    `started` clears whatever ended in between.
 *
 * 8. A cancelled task's message that the queue cannot take back (it is `dispatching`: handed to the
 *    provider, or waiting for the agent to load, possibly across a restart) still starts a turn. That
 *    turn is cancelled work, but only once the provider has admitted the message (`onAdmitted`):
 *    the turn that starts after that is its turn and is interrupted at once, and the Bot's next task
 *    is not handed over until it is over. A turn that starts earlier (the user's chat) is never
 *    touched. The mark expires by its own timer (30 s after admission, 5 s after a restart's
 *    delivery callback, 10 min while the message still waits), whether or not the Bot has work. A
 *    message the queue hands back (`onHandedBack`) is withdrawn at once. This is the dispatcher's `doomed` mark, outside the track: the
 *    track belongs to the task that was cancelled. After a restart the mark is gone; the delivery
 *    callback of a message whose task is cancelled (or on a later attempt) does the same.
 *
 * Edges the events cannot tell apart (a turn carries no message id): a Stop followed within
 * STOP_WINDOW_MS by a cancel from a replacing prompt counts as the Stop; a Stop whose turn ends
 * later than that is a turn end. Both err toward what the user last did.
 *
 * What ended the turn × when it ended (rows) → the task's state, and who wakes the queue:
 *
 *   how the turn ends / is replaced        before the receipt        receipt written, not        after run.delivered
 *                                                                    yet run.delivered
 *   ------------------------------------------------------------------------------------------------------------------------
 *   Bot reports done in the turn           message queued, not       report -> done; the         report -> done; the store
 *                                          started: not possible     store change wakes it       change wakes the queue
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
 *   message never starts a turn            taken back after 60 s     (same)                      (not applicable)
 *   (a Stop holds the agent's queue)       idle; task handed over
 *                                          again
 *   a later turn (the user's chat,   ignored                 ignored: the task's turn is  ignored: only the task's
 *   a worker's notice) ends or fails                           over, what runs now is not   own turn can fail or
 *   while the Bot waits for workers                            the task's                   park it
 *   a later turn fails with a provider                         the error is held; a later   the error is held; a later
 *   error, then the idle rule reaches                          turn that completes clears   turn that completes clears
 *   the point of parking `no_report`                           it; else the task is         it; else the task is
 *                                                              failed with it (or held      failed with it (or held
 *                                                              for sign-in) at that point   for sign-in) at that point
 *   cancelling while the queue hands     taken back; else a mark   mark: interrupted when      (not applicable: delivered
 *   the message over (`dispatching`,       (`doomed`), set before     the turn starts, or at       turns are stopped by stopWork)
 *   agent still loading)                   the cancel is stored       its delivery callback; the
 *                                                                    next task waits for its end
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
  /** `auth`: the provider said so with a code (the account is not signed in), not by its words. */
  | { kind: "failed"; error: string; auth?: boolean };

/** What was seen of the turns of one agent since its running task was handed over. */
export interface TurnTrack {
  /** A turn began since the hand-over; a Stop or an end before that is not about the task. */
  started: boolean;
  /** The task's own turn: not begun, running, or over. Later turns (chat, notices) are strays. */
  turn: "none" | "running" | "over";
  /** When a Stop was asked for the task's turn and that turn has not ended; it lapses (STOP_WINDOW_MS). */
  stopAt: number | null;
  /** When the task's turn ended as cancelled after a Stop; it is parked once the agent is still there. */
  parkStopAt: number | null;
  /** How the last turn ended, until a turn starts or the end is acted on. */
  end: TurnOutcome | null;
  /** The daemon is interrupting the task's turn for a cancelled task. */
  own: boolean;
  /** Since when nothing has run, for the idle rule. */
  idleSince: number | null;
  /** When the message was handed to the agent (task or reminder), for a message that never starts. */
  sentAt: number;
  /** The message was dispatched and its turn has not started: what ends now may be the replaced chat's. */
  awaitingStart: boolean;
  /**
   * A provider error in a turn after the task's own turn (the Bot handling a worker's message).
   * It fails nothing while the Bot may still wait; it is what the task ends with if the idle rule
   * would otherwise park it as `no_report`. A later turn that completes clears it.
   */
  lateError: { error: string; auth?: boolean } | null;
}

/**
 * A Stop whose turn ends cancelled this long after it counts. The agent tells its stop listeners
 * before it knows whether the provider takes the Stop, so a refused Stop must not turn a later
 * reload or replacing prompt into a Stop.
 */
export const STOP_WINDOW_MS = 30_000;

export type TurnEvent =
  | { kind: "started" }
  /** The queue is about to hand the task's or the reminder's message to the provider. */
  | { kind: "dispatched" }
  | { kind: "ended"; outcome: TurnOutcome; now: number }
  | { kind: "stopped"; now: number }
  /** The task's or the reminder's message reached the Bot (the store accepted it). */
  | { kind: "delivered" }
  /** The reminder was handed to the agent: its next turn is the task's again. */
  | { kind: "reminderSent"; now: number }
  | { kind: "ownInterrupt" };

export function freshTurnTrack(now = 0): TurnTrack {
  return {
    started: false,
    turn: "none",
    stopAt: null,
    parkStopAt: null,
    end: null,
    own: false,
    idleSince: null,
    sentAt: now,
    awaitingStart: false,
    lateError: null,
  };
}

/** The track of a task whose turn died with the last process: it counts as ended. */
export function restoredTurnTrack(): TurnTrack {
  return { ...freshTurnTrack(), started: true, turn: "over", end: { kind: "completed" } };
}

/**
 * From the hand-over on the next turn is the task's. Whatever ran or ended before (the user's chat,
 * a Stop of it, an error of it) was not about the task and is dropped.
 */
function dispatchedTrack(track: TurnTrack): TurnTrack {
  return {
    ...track,
    started: true,
    turn: "none",
    own: false,
    stopAt: null,
    parkStopAt: null,
    end: null,
    idleSince: null,
    awaitingStart: true,
  };
}

function startedTrack(track: TurnTrack): TurnTrack {
  // A turn that begins before the message was dispatched is the chat's, not the task's.
  if (!track.started) return track;
  if (track.awaitingStart) {
    // The task's own turn. Whatever ended since the hand-over was the chat turn it replaced.
    return {
      ...track,
      awaitingStart: false,
      own: false,
      stopAt: null,
      parkStopAt: null,
      end: null,
      idleSince: null,
      turn: "running",
    };
  }
  // A new turn is not the one a Stop or an interrupt was for. An error stays until it has been
  // acted on, so a turn that starts right after a failed one cannot hide the failure.
  return {
    ...track,
    own: false,
    stopAt: null,
    end: track.end?.kind === "failed" ? track.end : null,
    idleSince: null,
    turn: track.turn === "none" ? "running" : track.turn,
  };
}

function endedTrack(track: TurnTrack, outcome: TurnOutcome, now: number): TurnTrack {
  if (track.own) return { ...track, own: false, stopAt: null, end: null, turn: "over" };
  // The end of a turn that began before the task was handed over says nothing about it.
  if (!track.started) return track;
  // Once the task's own turn is over, the turns after it are the user's chat or a worker's
  // notice: one that fails or is stopped must not fail or park a task that waits for workers.
  if (track.turn === "over") return { ...track, lateError: lateErrorAfter(track, outcome) };
  const stopped =
    outcome.kind === "canceled" && track.stopAt !== null && now - track.stopAt <= STOP_WINDOW_MS;
  return {
    ...track,
    turn: "over",
    stopAt: null,
    parkStopAt: stopped ? now : track.parkStopAt,
    end: stopped ? null : endAfter(track.end, outcome),
    idleSince: null,
  };
}

function lateErrorAfter(track: TurnTrack, outcome: TurnOutcome): TurnTrack["lateError"] {
  if (outcome.kind === "failed") {
    return { error: outcome.error, ...(outcome.auth ? { auth: true } : {}) };
  }
  return outcome.kind === "completed" ? null : track.lateError;
}

/** An error that has not been acted on is not replaced by a later turn that went well. */
function endAfter(prior: TurnOutcome | null, next: TurnOutcome): TurnOutcome {
  return prior?.kind === "failed" ? prior : next;
}

export function foldTurnEvent(track: TurnTrack, event: TurnEvent): TurnTrack {
  switch (event.kind) {
    case "dispatched":
      return dispatchedTrack(track);
    case "started":
      return startedTrack(track);
    case "delivered":
      // The message left the queue (the turn ahead of it, if any, is over): a Stop or an end from
      // now on is about the task. This never moves `turn`: the callback can come after the turn.
      return { ...track, started: true };
    case "reminderSent":
      // The reminder's turn is the task's again. Turns ahead of it say nothing until it is delivered.
      return {
        ...track,
        started: false,
        turn: "none",
        stopAt: null,
        end: null,
        idleSince: null,
        sentAt: event.now,
        awaitingStart: false,
      };
    case "ownInterrupt":
      return { ...track, own: true };
    case "stopped":
      // Only the task's own turn can be stopped for it; a chat that runs after it cannot.
      if (!track.started || track.own || track.turn === "over") return track;
      return { ...track, stopAt: event.now };
    case "ended":
      return endedTrack(track, event.outcome, event.now);
  }
}

export type TurnAction =
  /** A turn runs or an event will come: nothing to do, nothing to book. */
  | { kind: "wait" }
  /** Look again in `inMs`. */
  | { kind: "recheck"; inMs: number }
  | { kind: "park"; reason: "stopped" | "no_report" }
  | { kind: "nudge" }
  | { kind: "failed"; error: string; auth?: boolean };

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
    return {
      track: { ...track, end: null },
      action: {
        kind: "failed",
        error: track.end.error,
        ...(track.end.auth ? { auth: true } : {}),
      },
    };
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
  const settled = { ...track, idleSince: null, end: null, lateError: null };
  if (!ctx.nudged)
    return { track: { ...settled, lateError: track.lateError }, action: { kind: "nudge" } };
  if (track.lateError) {
    const { error, auth } = track.lateError;
    return { track: settled, action: { kind: "failed", error, ...(auth ? { auth: true } : {}) } };
  }
  return { track: settled, action: { kind: "park", reason: "no_report" } };
}
