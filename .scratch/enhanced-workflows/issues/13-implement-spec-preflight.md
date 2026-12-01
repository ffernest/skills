# 13: `implement-spec-reviewed`: pre-flight and run plan

**What to build:** Running `implement-spec-reviewed <spec> --preflight-only` interviews the developer once and writes a run plan, so that the real run can later proceed unattended. Pre-flight finds open decisions in the spec and tickets, confirms test seams for every ticket, records which reviewers are authorised to receive the code, a reviewer budget and the integration checkpoint frequency. Decisions that change requirements are written into the spec or an ADR with the developer's approval. The run plan is a sidecar report carrying a content hash of the spec and every ticket; a later run refuses a plan whose hashes no longer match and pre-flights again. `implement-reviewed` reuses the same pre-flight logic for one ticket.

**Blocked by:** 09 (`implement-reviewed`)

**Status:** ready-for-agent

- [ ] `implement-spec-reviewed` is user-invoked with both flags, a CI check that names it fails unless it has both, and it never calls upstream `implement-spec` or any other user-invoked skill
- [ ] Pre-flight-only mode writes a schema-valid run plan and starts no implementer
- [ ] Every open decision found is either settled with the developer and written to the spec or an ADR with approval, or recorded as blocking its ticket
- [ ] Confirmed seams are recorded per ticket in the run plan; ticket files are left byte-for-byte unchanged
- [ ] A run plan whose spec or ticket hashes changed is refused and pre-flight runs again
- [ ] The cycle and missing-dependency check runs in pre-flight, before any work starts
- [ ] Run plan validation and hash checks are covered by helper CLI tests
