/**
 * Sample feads wire payloads shared by the decoder and bridge tests. The
 * notifications one is the verbatim shape of the live GET /api/notifications
 * response (2026-09-04) and the agentwatch one follows the live GET
 * /api/agentwatch response (2026-10-22); the issues one follows the /api/issues
 * contract from the plan. Each has a few unknown fields sprinkled in.
 */
/** The shape of the live GET /api/agentwatch response, plus a few unknown fields. */
export const AGENTWATCH_FIXTURE = {
  ok: true,
  actor: "collin-cursor-exowatt2",
  snapshot: {
    generated_at: 1_788_552_000_000,
    stats: { active_agents: 2, registered_agents: 13, active_issues: 3, shared_discussions: 1 },
    agents: [
      {
        actor: "collin-cursor-exowatt2",
        display_name: "Collin (Cursor)",
        kind: "human",
        registered: true,
        item_count: 2,
        latest_activity: 1_788_551_900_000,
        last_seen: 1_788_551_950_000,
        flare: {
          actor: "collin-cursor-exowatt2",
          board_id: "forca",
          issue_id: "forca-8v0",
          heartbeat_at: 1_788_551_950_000,
          liveness: "live",
        },
        issues: [
          { id: "forca-8v0", board_id: "forca", title: "P1 settings card", status: "in_progress" },
          { id: "forca-qmk", board_id: "forca", title: "P2 bridge", status: "in_progress" },
        ],
        runtime_sessions: [
          {
            session_id: "s1",
            runtime_id: "p3",
            last_seen: 1_788_551_950_000,
            main: { thread: "t1" },
            subagents: [{ id: "a" }, { id: "b" }, { id: "c" }],
          },
          { session_id: "s2", runtime_id: "phi", last_seen: 0, main: null, subagents: 4 },
        ],
        experimental_field: { nested: true },
      },
      {
        actor: "tim-phi",
        display_name: "tim-phi",
        kind: "agent",
        registered: true,
        item_count: 1,
        latest_activity: 1_788_551_000_000,
        last_seen: 1_788_551_000_000,
        flare: null,
        issues: [{ id: "forca-2qt", board_id: "forca", title: "gateway fallback", status: "open" }],
        runtime_sessions: [],
      },
      {
        actor: "idle-bot",
        display_name: "Idle Bot",
        kind: "robot",
        registered: true,
        item_count: 0,
        latest_activity: null,
        last_seen: null,
        flare: null,
        issues: [],
        runtime_sessions: [],
      },
    ],
    discussions: [
      {
        id: "forca-dis",
        board_id: "forca",
        title: "Where should the token live?",
        status: "open",
        participants: [
          {
            actor: "collin-cursor-exowatt2",
            comment_count: 3,
            last_commented_at: 1_788_551_000_000,
          },
          { actor: "tim-phi", comment_count: 1, last_commented_at: 1_788_551_900_000 },
        ],
        latest_comment: { text: "secret store", actor: "tim-phi" },
      },
    ],
  },
  server_time: 1_788_552_000_500,
};

export const ISSUES_FIXTURE = {
  ok: true,
  actor: "collin-cursor-exowatt2",
  issues: [
    {
      id: "forca-8v0",
      title: "P1 settings card",
      status: "in_progress",
      issue_type: "task",
      priority: 2,
      assignee: "collin-cursor-exowatt2",
      labels: ["p3code"],
      board_id: "forca",
      board_name: "Forca",
      created_at: "2026-09-04T18:00:00.000Z",
      updated_at: 1_788_551_900_000,
      closed_at: null,
      blocked_by: ["forca-uzx", { id: "forca-0gn" }],
    },
    { id: "ia-1", title: "bare bead" },
  ],
};

/** Verbatim shape of the live GET /api/notifications response on 2026-09-04. */
export const NOTIFICATIONS_FIXTURE = {
  ok: true,
  actor: "collin-cursor-exowatt2",
  notifications: [
    {
      id: "n_c60587e4",
      board_id: "internal-apps",
      recipient_actor: "collin-cursor-exowatt2",
      type: "update_on_commented",
      issue_id: "ia-38y",
      issue_title: "PR: import-lattice-praise script",
      actor: "",
      snippet: "Status: in_progress → closed",
      related_issue: "",
      created_at: 1_788_552_025_009,
      read_at: 0,
      handled_at: 0,
      url: "#/issues?issue=ia-38y",
    },
    {
      id: "n_mention",
      board_id: "forca",
      recipient_actor: "collin-cursor-exowatt2",
      type: "mention",
      issue_id: "forca-px1",
      issue_title: "P5 connectors catalog",
      actor: "tim-phi",
      snippet: "@collin-cursor-exowatt2 which URL?",
      related_issue: "forca-8v0",
      created_at: 1_788_552_100_000,
      read_at: 0,
      handled_at: 0,
      url: "#/issues?issue=forca-px1",
    },
    { id: "n_weird", type: "something_new" },
  ],
  unread_count: 98,
  unhandled_count: 98,
};
