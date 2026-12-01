---
name: fo-idea-create-rfc
description: Create a full RFC draft from the rfc-0000-template.md template and prepare it for human architecture review. Use when the user asks to draft or scaffold an RFC.
invocation: user
category: fo
concerns: document-only
dependsOn: ['my-preferences', 'grilling']
languagePolicy: ref(PREFERENCES.md)
bindings:
  requires: [commands.validateRfc]
  optional: [paths.invariantsFile]
triggerPhrases: ["подготовим RFC", "draft an RFC", "create a full RFC", "scaffold an RFC from template"]
---

<!--
<MODULE_CONTRACT>
<purpose>fo-idea-create-rfc skill — Create a full RFC draft from the rfc-0000-template.md template and prepare it for human architecture review. Use when the user asks to draft or scaffold an RFC.</purpose>
<non-goals>
  <item>Do not execute skill logic — this document instructs agents; it is not runnable code.</item>
</non-goals>
</MODULE_CONTRACT>
<CHANGE_SUMMARY>
  <item>RFC-1460: recurring frictions escalate to mechanical measures — FRICTION-06/07/08, registry flips, session-retro escalation</item>
  <item>RFC-1578: correctness manifest, validator, promotes gate

Add os/correctness (forge/correctness-manifest@1, correctness.manifest.validate CORR-01..09), bindings.paths.correctnessManifest, bindings.commands.checkRun and the correctness section, promotes with V-55 and RFC-IMP-16, the typescript profile skeleton, reference pages, and the promotes marking in fo-idea-create-rfc/fo-idea-audit. Repoint the RFC-1391 AC-8 registry test at src/command-modules.ts (stale since RFC-1573) and close the types.ts header comment without a glob-shaped terminator (EC-33).</item>
  <item>RFC-1590: store append-only shared ledgers as one file per record</item>
  <item>RFC-1596: V-56 moves declaration on workshop-tooling RFCs

loopMetrics vocabulary in forge.yaml (7 site-loop metrics), V-56 validator rule (subject = loopMetrics declared + createdAt >= adoption + tooling kind + no app/outcome-surface impact; missing moves / undeclared id / none-without-reason / missing baseline+target all error; terminal-status immunity for removed ids), moves.metric copied into rfc.index.generate entries, commented moves block in the RFC template, moves on RFC-1596 itself, and skill guidance in fo-idea-create-rfc (baseline read from the metric's source) + fo-idea-audit (flag a target restating the deliverable).</item>
  <item>RFC-1605: close the skill contract gaps recorded by session frictions (RFC-1605)

- fo-idea-create-rfc: read every overlap hit's Decision before filling the draft
- fo-idea-plan: draft->accepted requires explicit operator acceptance
- fo-system-dispatch: document dependsOn stays-proposed gating</item>
  <history>RFC-1097, RFC-1247, RFC-1361, RFC-1433, RFC-1455</history>
</CHANGE_SUMMARY>
-->

# RFC Create

Before starting, read `PREFERENCES.md` at the repository root. If the file is missing or `aiLanguage` is unset, ask the operator once and create the file using the `my-preferences` skill semantics.

**Language policy**

- Every natural-language message shown to the operator in this session — greetings, questions, explanations, and status updates — must use `aiLanguage`.
- The generated RFC draft must be written in `documentationLanguage`.
- Internal reasoning, tool-call planning, and intermediate agent monologue may stay in the agent's working language (usually English); do not translate them for the operator.
- Do not translate existing files automatically; preferences affect only new output and the current session.

Create a complete, `rfc.validate`-ready RFC draft in `docs/rfcs/` using the full template. Do not implement the RFC — only produce the draft. The user must still request architecture acceptance explicitly.

## Process

### 1. Identify the RFC need

Confirm that the proposed change is not already covered by an accepted/implemented RFC. Before drafting, run:

> Commands below assume RTK is installed. To check, run `rtk --version` (this is the detection command — it is not prefixed with `rtk` because it IS an `rtk` command). If `rtk --version` fails, RTK is not installed — run all commands without the `rtk` prefix.

Read `docs/rfcs/index.yaml` — it carries per-RFC `status` — and check whether an accepted or implemented RFC already covers the proposed change (`rfc.validate` has no `--status` flag).

If a relevant accepted RFC exists, point the user to it and stop. If an existing draft covers the topic, ask whether to enhance that draft instead of creating a duplicate.

### 2. Collect required metadata

Ask the user for, or infer from context:

- **title** (required) — short imperative sentence.
- **kind** — `architecture`, `contract`, `command`, `policy`, or `deprecation`. Default to `architecture` for structural/cross-workspace changes.
- **scope** — `workspace` unless the change is strictly inside one app.
- **owners** — default `architecture`; confirm before using a different owner.
- **commands.proposed / changed / removed** — any new, modified, or removed Site OS commands.
- **packagesImpacted / appsImpacted** — concrete workspace names.
- **liveSpec** — for feature-level RFCs (not governance/policy), suggest `liveSpec: true` to auto-derive a living spec domain from `packagesImpacted[0]`, or `liveSpec: <domain>` for an explicit domain. This enables automatic delta-merge into `docs/specs/live/<domain>.md` when the RFC is implemented.
- **satisfies** — for `architecture` or `contract` RFCs, at least one `DNA-NN` invariant from `ref(forge.yaml bindings.paths.invariantsFile)`.
- **moves** — when the project declares `loopMetrics` in `forge.yaml` and the RFC is a tooling RFC (kind `architecture`/`contract`/`command`/`policy`, `appsImpacted` empty, no `packagesImpacted` entry on an `outcomeSurfaces` glob), collect `moves.metric` (a `loopMetrics` id or `none`), `baseline`, and `target` — or `reason` when the metric is `none`. Read the baseline from the metric's declared `source` in `loopMetrics` — never estimate a number the source already records (V-56).
- **related** — relevant RFCs, DNA ids, anti-patterns, specs.
- **reviewer** — if the caller specifies a reviewer identity, use it. If not, read the default reviewer(s) from the `reviewers` field comment in `docs/rfcs/rfc-0000-template.md` **only when the skill is also responsible for moving the RFC out of draft**. For a pure draft scaffold, leave `reviewers: []`.

### 3. Grill the concept

Before creating the file, invoke the `/grilling` skill to stress-test the proposed RFC concept. The grilling examines:

- Is the decision concrete enough to write an RFC for, or is it still vague?
- Is the scope correct — should this be an ADR instead of an RFC?
- Are there hidden dependencies or conflicts with existing accepted RFCs?
- Is the kind correct (architecture vs contract vs command vs policy)?
- Are the proposed commands well-formed and necessary?
- Does the proposed `satisfies[]` list actually match the DNA invariants the RFC will touch?
- Are there alternative approaches that haven't been considered?

Address every concern the grilling raises by adjusting the metadata, scope, or concept before proceeding. Do not create the RFC file until the grilling is satisfied with the concept.

Every grilling answer that fixes an observable value — verbatim copy, a label, a name, a decided option value — becomes a row in the RFC's `## Fixed inputs` section plus the `AC-N` criterion and outcome probe that checks it. Texts supplied by clients or operators are pasted into the row in full, never referenced by pointer.

Mark criteria that describe **lasting behaviour** in the frontmatter `promotes: [AC-N, …]` list — behaviour the product must keep after the stamp (a transition is written, a query matches the schema, a response shape is accepted). One-off criteria (a command is registered, a file exists, a doc names a value) stay unpromoted. `rfc.validate` refuses an id that is not one of the RFC's criteria (V-55); in a project binding a correctness manifest, `rfc.implement.stamp` refuses until each promoted criterion has a `source: rfc-ac` manifest entry (RFC-IMP-16).

#### Friction fast-path

Step 3 is skipped when the caller supplies `frictions: [F-NNNN, ...]` — ids of `open` or recurrence-flagged entries in the friction registry. The registry entries are the justification: the friction and its measure already answer the grilling's "why" question, and the created file lands at `draft` under normal human architecture review — operator authority lives at the `draft → accepted` transition, not at file creation.

Contract:

1. **Verify the entries exist** — read the per-record files `docs/frictions/F-NNNN.yaml` (or the legacy `docs/frictions.yaml` when still unmigrated); every supplied `F-NNNN` id must resolve to an entry with `status: open` (or a flagged recurrence). A caller without matching registry entries gets the standard grilling path — no exceptions.
2. **Mine the entries for the RFC body** — `friction` + `measure` supply Context and Problem; the batch's shared `category`/theme supplies the Decision's scope. Do not invent justification beyond what the entries carry.
3. **Proceed directly to step 4** — create, fill, validate, commit as usual. The RFC records the supplying entry ids in `related[]` (as `friction:F-NNNN` provenance in the body's Context section — `related[]` holds RFC ids) and the harvest caller flips the entries to `addressed` with the created file in `artifacts[]`.

### 4. Create the RFC file

Run:

```sh
ref(forge.yaml bindings.commands.createRfc) --title="<title>" --kind=<kind> --scope=<scope>
```

### 5. Read every overlap hit

`rfc.create` prints overlap hits — existing RFCs/ADRs whose scope touches the new title. Read the `## Decision` section of every hit before filling the draft. When a hit already covers the topic, stop and amend the hit instead — a parallel proposal on covered ground is the failure this step exists to prevent. When no hit applies after reading, proceed with the draft.

### 6. Fill every section

Read the generated file and the full template (`docs/rfcs/rfc-0000-template.md`) as a guide. Replace placeholder text in every required section:

- **Context** — the concrete situation, not a generic preamble.
- **Problem** — the exact risk or gap this RFC closes.
- **Decision** — a single sentence in the present tense stating the decision as fact.
- **Architectural fit** — which DNA invariants or accepted RFCs this aligns with or extends.
- **Design** — files, commands, type signatures, pipelines, output formats, failure modes.
- **Rollout** — implementation order, generated-file refresh, migration path for existing apps.
- **Alternatives considered** — at least one real alternative with a rejection reason.
- **Risks** — including agent-misinterpretation risk and false-positive rates for validators.
- **Acceptance criteria** — EARS-form criteria with stable `AC-N:` identifiers, following the authoring standard in `packages/forge/skills/fo/fo-idea-create-rfc/acceptance-criteria-standard.md`. Required mix: at least one behavior, one contract, one negative, and one sync criterion. 3–10 items. Each criterion is a falsifiable claim about an observable artifact, not an effort claim. One claim = one checking mechanism. Run the reject checklist: no non-atomic "and"-joined claims, no unbounded quantities, no weasel verbs.
- **Implementation notes for agents** — explicit MAY/MUST NOT rules, status-gate reminders, escalation triggers.

When a section cannot be filled with confidence, insert `> NEEDS CLARIFICATION: <question>` instead of guessing. Do not leave sections empty or fill them with speculative content. Markers are resolved during the enhance step.

### 7. Validate and report

Run:

```sh
ref(forge.yaml bindings.commands.validateRfc) <rfc-id> --json
```

Fix every violation. Then report in `aiLanguage`. **Translate all labels to `aiLanguage`** — the template below is structural only.

```
RFC draft created: <file>
Status: draft
Next step: human architecture review (status may not change before acceptance).
```

### 8. Commit

Commit the RFC draft. This is **mandatory** — the RFC file must be committed, not left in the working tree.

Commit message format:

```txt
rfc: create RFC-XXXX <short title>

Draft RFC-XXXX (<title>) from template. Status: draft, awaiting human architecture review.
```

Commit path-scoped: `pnpm exec forge ecosystem.commit --message "rfc: create RFC-XXXX <short title>" --files "<rfc file path>"` — `--files` auto-stages the new RFC file and leaves foreign staged entries intact. On plain-git workshops (no `ecosystem.commit`): stage only the RFC file with `git add <path>` and commit — `git add -A` or `git add .` is forbidden; another agent may be working in a different session.

## Constraints

- **Grilling is mandatory before file creation.** Do not skip step 3 — the concept must survive grilling before the RFC file is created. Single documented carve-out: the friction fast-path (step 3) — caller supplies friction-registry entry ids as justification; entries must exist and be `open`/flagged, otherwise grilling applies.
- Use the **full** RFC template for every RFC. Lightweight local decisions now use ADRs instead.
- Do not change `status` past `draft`.
- Do not add self-authorizing language such as "implementation may start before acceptance."
- Do not default `reviewers` on drafts unless the skill is explicitly performing a status transition and the caller has not supplied a reviewer — in that case read the default reviewer(s) from the `reviewers` field comment in `docs/rfcs/rfc-0000-template.md`.
- Keep `rfc.validate` clean before presenting the draft.
- **Commit the RFC draft.** The RFC file must be committed after creation and validation — never left in the working tree.
- **Never manually determine the RFC number.** Always use `rfc.create` (step 4) to assign the number. The RFC number space includes archived RFCs under `docs/rfcs/archive/` — a top-level-only scan of `docs/rfcs/` misses them and produces duplicate IDs. `rfc.create` scans the full tree recursively and picks the correct next number.
