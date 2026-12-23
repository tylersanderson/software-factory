import { describe, expect, test, vi } from "vitest";
import { FactoryError } from "../../src/core/errors.js";
import {
  pollPrWatchSnapshots,
  PR_WATCH_DEFAULT_INTERVAL_SECONDS,
  PR_WATCH_DEFAULT_TIMEOUT_SECONDS,
  summarizePrWatchChecks,
  validatePrWatchTiming,
  type PrWatchCheck,
  type PrWatchCheckConclusion,
  type PrWatchCheckStatus,
} from "../../src/core/pr-watch.js";

function check(
  name: string,
  status: PrWatchCheckStatus,
  conclusion: PrWatchCheckConclusion | null,
  overrides: Partial<PrWatchCheck> = {},
): PrWatchCheck {
  return {
    name,
    workflowName: "CI",
    status,
    conclusion,
    runId: 101,
    jobId: 202,
    url: "https://github.com/example/repo/actions/runs/101/job/202",
    ...overrides,
  };
}

describe("pr watch timing validation", () => {
  test("uses conservative documented defaults", () => {
    expect(validatePrWatchTiming({})).toEqual({
      timeoutSeconds: PR_WATCH_DEFAULT_TIMEOUT_SECONDS,
      intervalSeconds: PR_WATCH_DEFAULT_INTERVAL_SECONDS,
    });
  });

  test("rejects non-integer, zero, negative, and over-limit values", () => {
    for (const input of [
      { timeoutSeconds: 0 },
      { timeoutSeconds: -1 },
      { timeoutSeconds: 1.5 },
      { timeoutSeconds: 3601 },
      { intervalSeconds: 0 },
      { intervalSeconds: -1 },
      { intervalSeconds: 1.5 },
      { intervalSeconds: 301 },
    ]) {
      let caught: unknown;
      try {
        validatePrWatchTiming(input);
      } catch (error) {
        caught = error;
      }
      expect(caught, JSON.stringify(input)).toBeInstanceOf(FactoryError);
      expect((caught as FactoryError).code).toBe("INVALID_INPUT");
    }
  });
});

describe("pr watch check summarization", () => {
  test("reports a missing empty check set as indeterminate terminal state", () => {
    expect(summarizePrWatchChecks({ checks: [], checksIncomplete: false }, 0, false)).toMatchObject(
      {
        status: "missing",
        conclusion: "indeterminate",
        timedOut: false,
      },
    );
  });

  test("keeps active states running and preserves their most advanced state", () => {
    const cases: Array<{ checks: PrWatchCheck[]; expected: string }> = [
      { checks: [check("queued", "queued", null)], expected: "queued" },
      {
        checks: [check("queued", "queued", null), check("pending", "pending", null)],
        expected: "pending",
      },
      {
        checks: [check("queued", "queued", null), check("running", "in_progress", null)],
        expected: "in_progress",
      },
    ];
    for (const { checks, expected } of cases) {
      expect(summarizePrWatchChecks({ checks, checksIncomplete: false }, 2, false)).toMatchObject({
        status: expected,
        conclusion: null,
        timedOut: false,
      });
    }
  });

  test("reports failure and cancellation terminal conclusions", () => {
    for (const conclusion of ["failure", "cancelled"] as const) {
      expect(
        summarizePrWatchChecks(
          { checks: [check("done", "completed", conclusion)], checksIncomplete: false },
          3,
          false,
        ),
      ).toMatchObject({ status: "completed", conclusion });
    }
  });

  test("treats skipped jobs as compatible with success but not as success alone", () => {
    expect(
      summarizePrWatchChecks(
        {
          checks: [
            check("passed", "completed", "success"),
            check("skipped", "completed", "skipped"),
          ],
          checksIncomplete: false,
        },
        0,
        false,
      ),
    ).toMatchObject({ conclusion: "success" });

    expect(
      summarizePrWatchChecks(
        { checks: [check("skipped", "completed", "skipped")], checksIncomplete: false },
        0,
        false,
      ),
    ).toMatchObject({ conclusion: "skipped" });
  });

  test("completed checks with missing or indeterminate conclusions do not pass", () => {
    for (const conclusion of [
      null,
      "neutral",
      "timed_out",
      "action_required",
      "startup_failure",
      "stale",
      "indeterminate",
    ] as const) {
      const outcome = summarizePrWatchChecks(
        { checks: [check("done", "completed", conclusion)], checksIncomplete: false },
        0,
        false,
      );
      expect(outcome.status).toBe("completed");
      expect(outcome.conclusion).not.toBe("success");
    }
  });

  test("incomplete pagination prevents apparently successful or all-skipped results", () => {
    for (const checks of [
      [check("passed", "completed", "success")],
      [check("skipped", "completed", "skipped")],
    ]) {
      expect(summarizePrWatchChecks({ checks, checksIncomplete: true }, 0, false)).toMatchObject({
        status: "completed",
        conclusion: "indeterminate",
      });
    }
  });

  test("a terminal required non-Actions check prevents Actions-only success", () => {
    expect(
      summarizePrWatchChecks(
        {
          checks: [check("passed", "completed", "success")],
          checksIncomplete: false,
          requiredChecks: [
            {
              context: "external-required",
              provider: "external",
              providerInspectable: true,
              status: "completed",
              conclusion: "success",
            },
          ],
          requiredChecksIncomplete: false,
        },
        0,
        false,
      ),
    ).toMatchObject({ status: "completed", conclusion: "indeterminate" });
  });

  test("a missing required Actions check remains active and times out indeterminate", () => {
    const snapshot = {
      checks: [check("passed", "completed", "success")],
      checksIncomplete: false,
      requiredChecks: [
        {
          context: "verify-complete",
          provider: "github-actions" as const,
          providerInspectable: true,
          status: "missing" as const,
          conclusion: null,
        },
      ],
      requiredChecksIncomplete: false,
    };
    expect(summarizePrWatchChecks(snapshot, 0, false)).toMatchObject({
      status: "pending",
      conclusion: null,
    });
    expect(summarizePrWatchChecks(snapshot, 10, true)).toMatchObject({
      status: "pending",
      conclusion: "indeterminate",
      timedOut: true,
    });
  });

  test("incomplete required-check evidence is indeterminate even when Actions fail", () => {
    expect(
      summarizePrWatchChecks(
        {
          checks: [check("failed", "completed", "failure")],
          checksIncomplete: false,
          requiredChecks: [],
          requiredChecksIncomplete: true,
        },
        0,
        false,
      ),
    ).toMatchObject({ status: "completed", conclusion: "indeterminate" });
  });

  test("timeout is explicitly indeterminate even while checks are active", () => {
    expect(
      summarizePrWatchChecks(
        { checks: [check("running", "in_progress", null)], checksIncomplete: false },
        10,
        true,
      ),
    ).toMatchObject({ status: "in_progress", conclusion: "indeterminate", timedOut: true });
  });
});

describe("pr watch polling loop", () => {
  test.each(["success", "failure", "cancelled"] as const)(
    "does not sleep when the first snapshot is already terminal (%s)",
    async (conclusion) => {
      const sleep = vi.fn(() => Promise.resolve());
      const outcome = await pollPrWatchSnapshots({
        timeoutSeconds: 5,
        intervalSeconds: 1,
        loadSnapshot: () => ({
          checks: [check("done", "completed", conclusion)],
          checksIncomplete: false,
        }),
        sleep,
      });
      expect(outcome.conclusion).toBe(conclusion);
      expect(sleep).not.toHaveBeenCalled();
    },
  );

  test.each([
    { timeoutSeconds: 90, intervalSeconds: 15, sleeps: [15000, 15000], timedOut: false },
    { timeoutSeconds: 90, intervalSeconds: 20, sleeps: [20000, 10000], timedOut: false },
    { timeoutSeconds: 5, intervalSeconds: 15, sleeps: [5000], timedOut: true },
    { timeoutSeconds: 30, intervalSeconds: 30, sleeps: [30000], timedOut: true },
  ])(
    "bounds startup polling for $timeoutSeconds s timeout at $intervalSeconds s intervals",
    async ({ timeoutSeconds, intervalSeconds, sleeps, timedOut }) => {
      let now = 0;
      const loadSnapshot = vi.fn(() => ({ checks: [], checksIncomplete: false }));
      const sleep = vi.fn(async (milliseconds: number) => {
        now += milliseconds;
      });
      const outcome = await pollPrWatchSnapshots({
        timeoutSeconds,
        intervalSeconds,
        loadSnapshot,
        now: () => now,
        sleep,
      });
      expect(sleep.mock.calls).toEqual(sleeps.map((delay) => [delay]));
      expect(loadSnapshot).toHaveBeenCalledTimes(sleeps.length + 1);
      expect(outcome).toMatchObject({
        status: "missing",
        conclusion: "indeterminate",
        timedOut,
        elapsedSeconds: Math.min(timeoutSeconds, 30),
      });
    },
  );

  test("continues normal polling past the grace period once checks appear", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const snapshots = [
      { checks: [], checksIncomplete: false },
      { checks: [check("running", "in_progress", null)], checksIncomplete: false },
      { checks: [check("running", "in_progress", null)], checksIncomplete: false },
      { checks: [check("passed", "completed", "success")], checksIncomplete: false },
    ];
    let loads = 0;
    const outcome = await pollPrWatchSnapshots({
      timeoutSeconds: 90,
      intervalSeconds: 15,
      loadSnapshot: () => snapshots[loads++]!,
      now: () => now,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        now += milliseconds;
      },
    });
    expect(sleeps).toEqual([15000, 15000, 15000]);
    expect(outcome).toMatchObject({ conclusion: "success", elapsedSeconds: 45, timedOut: false });
  });

  test("does not treat an incomplete empty snapshot as a scheduling delay", async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const outcome = await pollPrWatchSnapshots({
      timeoutSeconds: 90,
      intervalSeconds: 15,
      loadSnapshot: () => ({
        checks: [],
        checksIncomplete: true,
      }),
      sleep,
    });
    expect(sleep).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      status: "missing",
      conclusion: "indeterminate",
      checksIncomplete: true,
      timedOut: false,
    });
  });

  test("waits the requested interval between active snapshots", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const snapshots = [
      { checks: [check("running", "in_progress", null)], checksIncomplete: false },
      { checks: [check("passed", "completed", "success")], checksIncomplete: false },
    ];
    let loads = 0;
    const outcome = await pollPrWatchSnapshots({
      timeoutSeconds: 5,
      intervalSeconds: 1,
      loadSnapshot: () => snapshots[Math.min(loads++, snapshots.length - 1)]!,
      now: () => now,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        now += milliseconds;
      },
    });
    expect(loads).toBe(2);
    expect(sleeps).toEqual([1000]);
    expect(outcome).toMatchObject({ conclusion: "success", elapsedSeconds: 1, timedOut: false });
  });

  test("caps the final sleep at the requested timeout and returns a timeout result", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const outcome = await pollPrWatchSnapshots({
      timeoutSeconds: 5,
      intervalSeconds: 10,
      loadSnapshot: () => ({
        checks: [check("running", "in_progress", null)],
        checksIncomplete: false,
      }),
      now: () => now,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        now += milliseconds;
      },
    });
    expect(sleeps).toEqual([5000]);
    expect(outcome).toMatchObject({
      status: "in_progress",
      conclusion: "indeterminate",
      timedOut: true,
      elapsedSeconds: 5,
    });
  });
});
