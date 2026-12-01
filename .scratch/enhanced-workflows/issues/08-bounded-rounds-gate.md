# 08: Bounded review rounds and the completion gate

**What to build:** `review-and-resolve` runs the review and fix loop for at most three substantive rounds by default, stops early once all gates pass, and stops and escalates when the last round still has material findings. Every run ends in COMPLETE, COMPLETE_WITH_WARNINGS, BLOCKED or FAILED. Only COMPLETE and COMPLETE_WITH_WARNINGS set the ticket to `resolved` and tick the verified criteria. Waivers, deferrals and round extensions need the developer's explicit, recorded approval.

**Blocked by:** 07 (`review-resolve --mode repair`, single round)

**Status:** ready-for-agent

- [ ] A clean first review completes early when all other gates pass (design T06)
- [ ] Three rounds with a remaining blocker end BLOCKED with the ticket open and work preserved (T07)
- [ ] An approved non-blocking exception ends COMPLETE_WITH_WARNINGS with evidence and a follow-up (T08)
- [ ] The finding lifecycle (open, accepted, fixed pending verification, verified; disputed to waived; deferred to tracked; retracted) is enforced by the helper CLI
- [ ] No model-invoked skill can approve a waiver, deferral, new ticket or round extension
- [ ] On COMPLETE the ticket gets `resolved` and only verified criteria are ticked
- [ ] A run summary records outcome, rounds, unresolved IDs, approved exceptions, gates, final HEAD, ticket state and next action
