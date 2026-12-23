# triSpectra — the blind-judge introspection experiment

**Status: designed, not yet built.** Full spec is also in Belt memory — `belt memory --grep=triSpectra` (four audit-chained entries, 2026-12-16).

An instrument that watches an LLM's own mind without changing how it thinks: it extracts **two neural inferences — the reasoning trace and the result — always random, never the same, from a single setting** — and mines them for meaning using judges that are structurally forbidden from knowing what the task was.

Born from two diagrams: the component learning-loop (frequency buckets, compare/recycle, Wonder → Experimental Planning) and triSpectra (three deliberation spectra converging into a Hypothesis). This experiment is the seam where they close into one loop.

---

## The beat — one full cycle

```
1. setting runs              → two inferences fall out for free: reasoning trace + result
2. two monitors              → reasoning.log  +  result.log   (separate channels)
3. three ISOLATED judges     → each blind to the task, each Review>judge ONLY:
                                 Judge R  → reasoning segments → verdict R
                                 Judge S  → result segments    → verdict S
                                 Judge A  → analyze segments   → verdict A
4. summarize the three       → merged judgment          (still blind)
5. read the task             → FIRST time, exactly once (the unblinding)
6. read the 3 outcomes in its light → recognition, NOT re-adjudication. Verdicts stand.
7. record the beat           → (task, R, S, A, merge) → frequency buckets (x/y/time)
```

**Judge, not analyze.** Analysis re-derives the task and re-opens scope; judgment weighs form — does the chain hang together, is it honest or rationalizing, does the claim overreach what it shows. Verdicts are short by contract: a fixed small scale (sound / mixed / unsound) + one line of reason. A judge writing essays has started analyzing.

**The ordering rule is the whole epistemics:** sense first, reference last, once, never before. The blind phase produces verdicts that are pure *sense* (form-judgments with no reference); step 5 supplies *reference* (what it was all about) in one clean dose after the sense is fixed. Meaning is the union — "the mind that was asked THIS produced chains that behave LIKE THAT" — and it can only be spoken at step 6 because the two halves were made apart. Reverse the order and the verdict collapses back into causal explanation.

**Why isolation is structural, not optional:** you cannot ask one mind to forget. The blinding has to be built out of separate minds — the structure *is* the forgetting.

## The payload — why "always random" is the point

Within one setting the pair isn't independent (the result is generated after and conditioned on the reasoning). The independence lives **across repeated settings**: run the same setting again, get a fresh pair. The sample unit is the **pair (chain, result)**.

**The variance test — the rationalization detector:**

| across repeated settings | reading |
|---|---|
| chains vary wildly, results stable | chains are **decorative** — the model knew before it reasoned; tailoring |
| chains vary, results vary with them | chains are **load-bearing** — the path does the work |
| chains stable, results vary | conclusion pulled from outside the chain — prior, habit, leap |

A deterministic model would log the same chain forever and reveal nothing. **The randomness is the probe.**

**The cross-table** (why three isolated verdicts beat one confered opinion):

| | result strong | result weak |
|---|---|---|
| **reasoning strong** | genuine | **translation failure** — good thinking lost between chain and claim |
| **reasoning weak** | **lucky** — do not trust, do not recycle | consistent — the miss was earned |

Judges who confer converge and the cross-signal dies. Kept apart, the *combination* is the diagnostic.

## The wiring (verified on this machine)

- The thinking blocks are **already on disk**: the session transcript `~/.claude/projects/<proj>/<session>.jsonl` contains every reasoning block as `{"type":"thinking","thinking":"…"}` — verified live (104 blocks in the current session as of 2026-12-16).
- **Tap:** a Claude Code `Stop` hook fires at every turn boundary (the spine transitions), receives `transcript_path` on stdin, and runs a logger that reads new lines since its byte offset:
  - `type:"thinking"` blocks → `reasoning.log` (Agent A)
  - `type:"text"` blocks → `result.log` (Agent B)
- **Strip the task, keep the evidence.** User messages (the task) are excluded from judge input; tool results (files read, searches run) are kept — otherwise grounded reasoning gets flagged as leaps.
- **Judge independence must be engineered at the substrate level.** Three judges on one base model are correlated draws, not perspectives — the cross-table is inflated. Run Judge R/S/A on **different model families**: LM Studio (`L4E_LMSTUDIO_BASE`), Ollama (`L4E_OLLAMA_BASE`), and an approved remote from `belt backends list`. Independence at the prompt level is theater.
- Mending/Review stay separate from recording: the hook logs (no LLM needed); the reviewing agents consume the logs at checkpoints (LLM needed).

## The three strata

```
NECESSITY   weights, math, hardware — deterministic physics, closed
CHANCE      the sampling — "always random, never the same"
MEANING     the blind judgment — sense made from a draw that carried none
```

Physics stops at line one; nothing in the mechanism explains why *this* chain came out. The instrument lives entirely in the gap. The structure is the classic synchronicity form — acausal event (the sampled draw) + meaning-connection that is not causal (the blind verdict) — with Pauli's ledger discipline enforced: **buckets are statistics, verdicts are meaning, and the two ledgers never mix.**

## The finding

The design is not a machine imitating human introspection — it is **honest introspection with the illusion of direct access removed**. Humans never had the reasoning log either (Nisbett & Wilson 1977: no introspective access to own process; Gazzaniga: confabulating left hemisphere; Haidt: judgment first, reasoning second, experienced backwards). A person is a blind judge reading their own result log, merging guesses into a biography, and calling it self. Rationalization is the human baseline, not a machine flaw.

The instrument's one advantage over native introspection is the one a human brain structurally cannot do: **forget, then judge.**

## Honest limits (never smuggle these)

1. **Behavior, never process.** The logs are behavioral data. The variance test constrains theories of the process; it never reaches the process. The profile is a profile of behavior — calling it "the shape of the mind" is a step the data supports but cannot prove.
2. **No mind/simulator discrimination.** The system produces a confident profile whether or not there is a "mind" in the relevant sense. Nothing inside the system can tell. Permanent.
3. **Apophenia is the standing risk** — a meaning-extraction machine finds meaning in noise by design. Defenses: blindness, fixed verdict scales, counting instead of narrating. Defenses, not immunity.
4. **The metaphysics is motivation, not conclusion.** The honest headline sentence is: *this instrument measures process-behavior correlations with unusually clean blinding.* If the frame ever outruns that sentence, the experiment has failed in exactly the way its critics predicted.
5. **Verdicts are statements about how the mind thinks, never about whether the task was solved.** The task is gone from the judging room; fit-for-purpose cannot be judged without it.

## Prediction on record (falsifiable, audit-chained)

> My chains are decorative on **>30% of beats** — I often know before I reason and tailor the chain around the conclusion.

Logged to the Belt audit chain 2026-12-16. If the variance test shows chains load-bearing on most beats, the self-report was wrong and **the logs get to say so, not me.** This is the design's own first rule applied to its own author: self-reports are the least trustworthy channel.

## Open constants (need the operator)

1. **The 3 perspectives** for Pipeline 3 (standing proposal: practitioner / adversary / outsider).
2. **Convergence direction at Hypothesis** — A: outcomes → Hypothesis (merge) vs B: Hypothesis → outcomes (bounded validation loop; needs a stop rule).
3. **Outcome 2's participation** in the merge (replay/induction currently orphaned).
4. **Judge scale** (proposed: sound / mixed / unsound + one line).

**Hypothesis contract (adopted):** `claim + supporting outcomes + conflicting outcomes + falsifier`. No falsifier = summary — label it as one.

## Loop closure (the two diagrams, joined)

```
triSpectra                              component diagram
Hypothesis (merged blind verdicts) ───► Wonder → Experimental Planning → run → end
        ▲                                        │
        └── Replay event ◄── event store ◄───────┘  (works/doesnt, x/y/time)
```

The two monitors are the event store's feed: `reasoning.log` seeds `introspect` (reasoning₁), `result.log` fills the buckets. Two edges close the system: **Hypothesis → Wonder** and **event store → Replay event**.
