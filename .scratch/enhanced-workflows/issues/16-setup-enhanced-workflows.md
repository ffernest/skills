# 16: `setup-enhanced-workflows`

**What to build:** A user-invoked setup skill configures the reviewer and policies for a repo after upstream setup: it asks for the reviewer mode, adapter and full model ID, writes the config, and verifies the chosen reviewer is actually available and authenticated before declaring setup done.

**Blocked by:** 04 (External `claude -p` reviewer with model verification)

**Status:** ready-for-agent

- [ ] Upstream `setup-matt-pocock-skills` and its outputs are left untouched
- [ ] The written config validates against its schema
- [ ] Setup fails with a clear reason when the chosen reviewer is missing or not logged in
- [ ] Re-running setup updates the config in place
