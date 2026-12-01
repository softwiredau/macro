# Captcha: clearing a human check on the agent's own tab

`solveCaptcha` clears a reCAPTCHA (v2, v3) or Cloudflare Turnstile check on the browser's current
tab, and says what the page did after. Anything else and any failure go to a person: the agent stops
without retrying and asks its owner to Take over the screen, complete the check, and Hand back
(`handOff` in `index.ts`).

```
solveCaptcha ─ driver lease (browser/driver.ts) ─ harness run (relay /brain/captcha/runs)
  up to 2 attempts, plain code (solve.ts):
    detect → relay /brain/captcha/solve → harness → CapSolver → inject + callback → observe
```

| File          | What it holds                                                                                |
| ------------- | -------------------------------------------------------------------------------------------- |
| `detect.ts`   | Which check a page shows, from facts read off it. Pure.                                      |
| `page.ts`     | The page side over CDP: read the facts, inject the token, run the widget's callback (`data-callback`, or reCAPTCHA's own `___grecaptcha_cfg` for a widget rendered from script), settle. |
| `brain.ts`    | The harness's solve route, through the relay; its answers are parsed, refusals are values.   |
| `solve.ts`    | One solve start to finish, and the observed outcome.                                         |
| `submit.ts`   | After a solve the page took in place, the page's own submit: what it got back, as one span.  |
| `submit-process.ts` | That watch as a detached process of its own, which outlives the script that solved.    |
| `index.ts`    | `solveCaptcha`: the lease, a detect first, the run and its attempts, the answer with `next`. |

- **No model.** Every step is code: find the widget, have the harness solve it, put the token in
  and run the widget's callback, look again. A model-driven fallback for pages the code can't read
  would be another `Solver` (`index.ts`) in the same run; there is none yet, so those go to a person.
- **No key here.** CapSolver's key stays in the harness. The agent reaches it through the relay
  with the relay's capability.
- **What CapSolver gets:** the task type, the page's origin and path (no query or fragment), the
  site key, and the widget's action, cdata or `data-s`. Never cookies, page text, a proxy or a user
  agent.
- **The outcome is observed.** `solved` needs evidence: the page moved to another origin or path
  since right before the token went in, or the challenge is gone. The widget's callback running is
  not evidence (the solver runs it). `injected` means the token is in the form and the challenge is
  still shown. What `solveCaptcha` returns is the best attempt: a solved one, else the last.
  The page gets 5 s to navigate after the token, except when the widget's callback ran: then it
  is looked at after about 1 s, unless its own site's requests are still in flight or a navigation
  has started, in which case the wait goes on (up to 5 s) until it is quiet or it navigates. A page
  that only enables its button answers fast; one that checks the token with its server and then
  redirects is still seen navigating. Timers the callback sets while it runs are waited for too
  (up to 5 s), so a page that moves on `setTimeout(next, 2000)` is also seen navigating.
  Ending the run tells the harness that outcome's kind (and a `solved`
  one's evidence, nothing else of it), which it keeps on the run; a failed end doesn't fail the call.
- **Bounded.** One harness run per call and at most 2 attempts; a second only after `unsolvable`,
  `timeout` or `stillChallenged`. The whole solve has a 5-minute deadline (`config.ts`): past it,
  the harness calls abort and `solveCaptcha` answers `timeout`, inside the driver lease's 7-minute
  staleness. The harness enforces each agent's solve budgets.
- **One driver.** The solver holds the browser lease for the run, so the agent's own browser steps
  refuse while it does. The owner's take-over (`$HOME/state/screen-driver`, written by the harness)
  beats both, and each attempt checks it again before it touches the page.
- **Never silent.** The run blocks for a minute or more, so once the harness has started it, `solveCaptcha`
  tells whoever waits on the task under way a line, and one with how it went after (also when the
  run throws). It goes through `tellRunningTask` in `later`, the one place this area depends on
  another: the running agent's task (its boot id from the boot record, so a run a restart cut off is
  nobody's), as milestones that skip the ten-minute rule but never repeat the last line posted. A
  refused start says nothing: nobody waited. No task running (a shell): nobody is told.
- **Spans:** `captcha.solve_captcha` (with `captcha.attempts`), `captcha.solve` per attempt,
  `captcha.harness_solve` and `captcha.apply` (what putting the token in did: fields filled, where
  the callback was found, whether it ran), with the kind, host, outcome, evidence and CapSolver
  task id. Never the token, site key, the challenge page's path, or any query.
- **The page's own submit.** After an `injected` or `challengeGone` solve, the agent presses the
  page's Continue itself, seconds later. A detached process (`submit-process.ts`, started through
  `CaptchaPorts.watchSubmit`) watches the solved tab, over a DevTools connection of its own and
  never the browser lease, for up to 2 minutes (`submitWatchMs`) for the first POST or PUT document,
  XHR or fetch Chrome counts the same site as the page (an XHR or fetch only when a press started
  it, so not the page's analytics or polling). It records one span, `captcha.page_submit`
  (a child of the solve's): run and solve ids, method, host and path (no query), status, the time
  since the token went in, how late the watch started, and a top-level `error` or `code` from a JSON answer when it is a short
  code (`^[a-z0-9_.-]{1,64}$`), read from at most 64 KB and never kept otherwise; or
  `captcha.submit.seen=false`. It disconnects at that answer, when the tab closes, when its time is
  up, or on SIGTERM. It never blocks or fails the solve.
