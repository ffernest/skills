# 12: `review-resolve-spec --mode repair`

**What to build:** Repair mode for a whole spec schedules repairs of reopened tickets in dependency order through the bounded loop, then audits the integrated HEAD against every ticket and the spec under the completion gate.

**Blocked by:** 08 (Bounded review rounds and the completion gate), 11 (`review-resolve-spec` in audit and reopen modes)

**Status:** ready-for-agent

- [ ] Repairs run in dependency order and each goes through the bounded gate
- [ ] The integrated HEAD is re-audited after repairs, and the spec stays incomplete while any mandatory gap remains
- [ ] Both behaviours affected by a cross-ticket regression are verified after repair (design T10, T17)
