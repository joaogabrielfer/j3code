/* oxlint-disable t3code/no-untranslated-copy -- J3 copy stays English until its localization pass */
import type { J3CreateGraphInput } from "@t3tools/contracts";

const CLIP_ML_LAB_CWD = "/home/joaogabriel/personal/programming/projects/clip-ml-lab";

/**
 * Mirrors the user's real OpenBot production setup (audited from ~/.config/OpenBot/openbot.db)
 * into J3 hybrid programmatic graphs: deterministic ./lume & telemetry kernels + RW GPU locks
 * + agent editorial steps + explicit human approval gates where required.
 */
export function buildOpenBotMirrorGraphs(
  agentId: string | null,
): ReadonlyArray<J3CreateGraphInput> {
  return [
    {
      agentId,
      name: "Produção diária @jones.em.corte (primary)",
      description:
        "Daily 12:00 America/Recife primary TikTok clip pipeline: deterministic storage guard + Lume plan/propose/package (shared GPU lease) -> editorial slate -> exclusive GPU inspect -> artifact receipt.",
      enabled: true,
      kind: "graph",
      nodes: [
        {
          id: "trigger",
          kind: "trigger",
          label: "Daily 12:00 (Recife)",
          config: { triggerKind: "cron", cron: "0 12 * * *", timezone: "America/Recife" },
        },
        {
          id: "storage",
          kind: "shell",
          label: "Storage guard",
          config: {
            argv: ["python3", "scripts/storage_guard.py"],
            cwd: CLIP_ML_LAB_CWD,
            timeoutSec: 30,
            stdoutFormat: "text",
          },
        },
        {
          id: "gpu_shared",
          kind: "gpu_lease",
          label: "GPU shared (lume-worker)",
          config: {
            resource: "gpu:clipml-worker",
            mode: "shared",
            action: "ensure_warm",
            workerUrl: "http://127.0.0.1:8766",
          },
        },
        {
          id: "plan",
          kind: "tool",
          label: "lume plan (primary)",
          config: {
            tool: "lume_plan_day",
            command: ["./lume", "plan", "--channel", "primary", "--mine-top", "3"],
            cwd: CLIP_ML_LAB_CWD,
          },
        },
        {
          id: "propose",
          kind: "tool",
          label: "lume propose (9 target)",
          config: {
            tool: "lume_propose_clips",
            command: ["./lume", "propose", "--channel", "primary", "--count", "12"],
            cwd: CLIP_ML_LAB_CWD,
          },
        },
        {
          id: "tier_gate",
          kind: "gate",
          label: "Tier A/B pre-render gate",
          config: { expression: "ok == true" },
        },
        {
          id: "editorial",
          kind: "agent",
          label: "Central de Cortes · slate & schedule",
          config: {
            agentId: agentId ?? "central-de-cortes",
            promptTemplate:
              "Select up to 9 clips (7 today + 2 next morning) from the Lume primary proposals, coordinate @radar-viral-scout & @narrative-scout-ge60s if more candidates are needed, run ./lume package & ./lume inspect, schedule on TikTok Studio (shared profile @jones.em.corte), and update USED-WINDOWS + receipts. Keep clip-ml-lab read-only.",
          },
        },
        {
          id: "publish_art",
          kind: "artifact_publish",
          label: "Publish daily receipt",
          config: {
            slug: "cortes-primary-daily-receipt",
            title: "Daily Cortes Receipt · @jones.em.corte",
          },
        },
      ],
      edges: [
        { id: "e1", from: "trigger", to: "storage" },
        { id: "e2", from: "storage", to: "gpu_shared" },
        { id: "e3", from: "gpu_shared", to: "plan" },
        { id: "e4", from: "plan", to: "propose" },
        { id: "e5", from: "propose", to: "tier_gate" },
        { id: "e6", from: "tier_gate", to: "editorial" },
        { id: "e7", from: "editorial", to: "publish_art" },
      ],
    },
    {
      agentId,
      name: "Produção diária @radical.em.corte (canal2)",
      description:
        "Daily 16:00 America/Recife multi_voice_hub pipeline: 6/day floor, >=50% >=60s, max 2/creator, browser profile canal2.",
      enabled: true,
      kind: "graph",
      nodes: [
        {
          id: "trigger",
          kind: "trigger",
          label: "Daily 16:00 (Recife)",
          config: { triggerKind: "cron", cron: "0 16 * * *", timezone: "America/Recife" },
        },
        {
          id: "gpu_shared",
          kind: "gpu_lease",
          label: "GPU shared (lume-worker)",
          config: {
            resource: "gpu:clipml-worker",
            mode: "shared",
            action: "ensure_warm",
            workerUrl: "http://127.0.0.1:8766",
          },
        },
        {
          id: "plan",
          kind: "tool",
          label: "lume plan (multi_voice_hub)",
          config: {
            tool: "lume_plan_day",
            command: ["./lume", "plan", "--channel", "multi_voice_hub", "--mine-top", "4"],
            cwd: CLIP_ML_LAB_CWD,
          },
        },
        {
          id: "producer",
          kind: "agent",
          label: "Produtor @radical.em.corte",
          config: {
            agentId: agentId ?? "produtor-radical-em-corte",
            promptTemplate:
              "Run multi_voice_hub production (6/day floor, >=50% >=60s, max 2/creator). Coordinate @radar-viral-scout & @narrative-scout-ge60s with 3 USED-WINDOWS files, package/inspect via ./lume, schedule via browser profile canal2 (1 now + 3 18:00-23:59 + 2 next morning).",
          },
        },
      ],
      edges: [
        { id: "e1", from: "trigger", to: "gpu_shared" },
        { id: "e2", from: "gpu_shared", to: "plan" },
        { id: "e3", from: "plan", to: "producer" },
      ],
    },
    {
      agentId,
      name: "Produção diária @trampo.em.corte (canal3)",
      description:
        "Daily 20:00 America/Recife everyday_econ_lab pipeline: 6/day floor, >=45% >=60s, 1 experimental cut, browser profile canal3 + Studio 7d ingest.",
      enabled: true,
      kind: "graph",
      nodes: [
        {
          id: "trigger",
          kind: "trigger",
          label: "Daily 20:00 (Recife)",
          config: { triggerKind: "cron", cron: "0 20 * * *", timezone: "America/Recife" },
        },
        {
          id: "gpu_shared",
          kind: "gpu_lease",
          label: "GPU shared (lume-worker)",
          config: {
            resource: "gpu:clipml-worker",
            mode: "shared",
            action: "ensure_warm",
            workerUrl: "http://127.0.0.1:8766",
          },
        },
        {
          id: "plan",
          kind: "tool",
          label: "lume plan (everyday_econ_lab)",
          config: {
            tool: "lume_plan_day",
            command: ["./lume", "plan", "--channel", "everyday_econ_lab", "--mine-top", "3"],
            cwd: CLIP_ML_LAB_CWD,
          },
        },
        {
          id: "producer",
          kind: "agent",
          label: "Produtor @trampo.em.corte",
          config: {
            agentId: agentId ?? "produtor-trampo-em-corte",
            promptTemplate:
              "Run everyday_econ_lab production (6/day floor, >=45% >=60s, 1 experimental). Coordinate scouts, package/inspect via ./lume, schedule via browser profile canal3 (1 tonight ~22:00 + 5 next day before 19:59), and ingest 7d TikTok Studio retention.",
          },
        },
      ],
      edges: [
        { id: "e1", from: "trigger", to: "gpu_shared" },
        { id: "e2", from: "gpu_shared", to: "plan" },
        { id: "e3", from: "plan", to: "producer" },
      ],
    },
    {
      agentId,
      name: "Coleta intraday Lume (10:30 / 18:30 / 23:30)",
      description:
        "Headless deterministic intraday telemetry snapshots across active channels (zero agent tokens on normal runs).",
      enabled: true,
      kind: "graph",
      nodes: [
        {
          id: "trigger",
          kind: "trigger",
          label: "10:30, 18:30, 23:30 (Recife)",
          config: { triggerKind: "cron", cron: "30 10,18,23 * * *", timezone: "America/Recife" },
        },
        {
          id: "primary_snap",
          kind: "shell",
          label: "telemetry_db --intraday-snapshot",
          config: {
            argv: ["python3", "scripts/telemetry_db.py", "--intraday-snapshot"],
            cwd: CLIP_ML_LAB_CWD,
            timeoutSec: 120,
            stdoutFormat: "text",
          },
        },
        {
          id: "canal2_snap",
          kind: "tool",
          label: "lume intraday (multi_voice_hub)",
          config: {
            tool: "lume_intraday",
            command: ["./lume", "intraday", "--channel", "multi_voice_hub"],
            cwd: CLIP_ML_LAB_CWD,
          },
        },
        {
          id: "canal3_snap",
          kind: "tool",
          label: "lume intraday (everyday_econ_lab)",
          config: {
            tool: "lume_intraday",
            command: ["./lume", "intraday", "--channel", "everyday_econ_lab"],
            cwd: CLIP_ML_LAB_CWD,
          },
        },
      ],
      edges: [
        { id: "e1", from: "trigger", to: "primary_snap" },
        { id: "e2", from: "primary_snap", to: "canal2_snap" },
        { id: "e3", from: "canal2_snap", to: "canal3_snap" },
      ],
    },
    {
      agentId,
      name: "Weekly Jones metrics & charts (Fri 12:30)",
      description:
        "Friday statistical report: daily snapshot -> grade predictions -> learn edit policy -> generate charts -> Central digest.",
      enabled: true,
      kind: "graph",
      nodes: [
        {
          id: "trigger",
          kind: "trigger",
          label: "Fridays 12:30 (Recife)",
          config: { triggerKind: "cron", cron: "30 12 * * 5", timezone: "America/Recife" },
        },
        {
          id: "grade",
          kind: "shell",
          label: "Daily snapshot + grade",
          config: {
            argv: ["python3", "scripts/prediction_tracker.py", "--grade"],
            cwd: CLIP_ML_LAB_CWD,
            timeoutSec: 120,
            stdoutFormat: "text",
          },
        },
        {
          id: "charts",
          kind: "shell",
          label: "Generate weekly charts",
          config: {
            argv: ["python3", "scripts/generate_statistical_report_charts.py"],
            cwd: CLIP_ML_LAB_CWD,
            timeoutSec: 180,
            stdoutFormat: "text",
          },
        },
        {
          id: "digest",
          kind: "agent",
          label: "Central de Cortes · weekly digest",
          config: {
            agentId: agentId ?? "central-de-cortes",
            promptTemplate:
              "Inspect the newly generated weekly charts under Shared/jones-clip-lab/weekly-charts/, verify cleanup_media.py = 0, and write a concise statistical digest + top 2 concrete actions.",
          },
        },
      ],
      edges: [
        { id: "e1", from: "trigger", to: "grade" },
        { id: "e2", from: "grade", to: "charts" },
        { id: "e3", from: "charts", to: "digest" },
      ],
    },
    {
      agentId,
      name: "Comment engagement queue (Faísca)",
      description:
        "Exclusive GPU lease shuts down warm worker, runs ./lume engage --generate, and pauses for human review before any reply is posted.",
      enabled: true,
      kind: "graph",
      nodes: [
        {
          id: "trigger",
          kind: "trigger",
          label: "Manual / 3x daily",
          config: { triggerKind: "manual", timezone: "America/Recife" },
        },
        {
          id: "gpu_excl",
          kind: "gpu_lease",
          label: "GPU exclusive (free VRAM)",
          config: {
            resource: "gpu:clipml-worker",
            mode: "exclusive",
            action: "shutdown",
            workerUrl: "http://127.0.0.1:8766",
          },
        },
        {
          id: "engage",
          kind: "tool",
          label: "lume engage --generate",
          config: {
            tool: "lume_engage_queue",
            command: ["./lume", "engage", "--generate"],
            cwd: CLIP_ML_LAB_CWD,
          },
        },
        {
          id: "review",
          kind: "human_approval",
          label: "Approve comment drafts",
          config: {
            title: "Review Faísca comment reply drafts",
            description:
              "Drafts respect control_holdout and daily caps. Approve to log replies after manual posting.",
          },
        },
      ],
      edges: [
        { id: "e1", from: "trigger", to: "gpu_excl" },
        { id: "e2", from: "gpu_excl", to: "engage" },
        { id: "e3", from: "engage", to: "review" },
      ],
    },
    {
      agentId,
      name: "Daily career & LinkedIn briefing (12:00)",
      description:
        "Daily 12:00 America/Recife Career Scout briefing (Recife/remote Rust/FP/Linux jobs + <=2 LinkedIn drafts) with mandatory human approval before publishing.",
      enabled: true,
      kind: "graph",
      nodes: [
        {
          id: "trigger",
          kind: "trigger",
          label: "Daily 12:00 (Recife)",
          config: { triggerKind: "cron", cron: "0 12 * * *", timezone: "America/Recife" },
        },
        {
          id: "briefing",
          kind: "agent",
          label: "Career Scout · daily briefing",
          config: {
            agentId: agentId ?? "career-scout",
            promptTemplate:
              "Check CVs at /home/joaogabriel/personal/cv, GitHub joaogabrielfer, and notes; update ~/OpenBot/Shared/Data/agent-data.db; produce <=2 LinkedIn drafts and 3-5 verified Rust/FP/compilers/Linux jobs in Recife or remote Brazil. Never auto-publish.",
          },
        },
        {
          id: "approve_linkedin",
          kind: "human_approval",
          label: "Approve LinkedIn publish",
          config: {
            title: "Approve LinkedIn draft before publishing",
            description: "Requires explicit approval of exact content, account, and schedule time.",
          },
        },
      ],
      edges: [
        { id: "e1", from: "trigger", to: "briefing" },
        { id: "e2", from: "briefing", to: "approve_linkedin" },
      ],
    },
  ];
}
