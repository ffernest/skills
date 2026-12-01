# 17: Antigravity and Cursor packaging, plus compatibility matrix

**What to build:** The bundle also installs natively in Antigravity and in Cursor. The build adds a native Antigravity plugin manifest and a release zip with its sha256 for a marketplace route, and a Cursor plugin manifest or a documented skills.sh route. Upgrades and rollbacks leave no duplicate skills. A release compatibility matrix records host versions, install routes, adapters and what was actually tested.

**Blocked by:** 01 (Bundle tracer: generated downstream bundle with one placeholder skill)

**Status:** ready-for-agent

- [ ] `agy plugin validate --strict` passes on the generated bundle
- [ ] Registering a custom Antigravity marketplace is verified, or the matrix documents it as unsupported
- [ ] Cursor installs from a local checkout in a disposable workspace (design T23, local install; ticket 18 covers the published ref)
- [ ] Antigravity workspace and global installs are verified in the CLI (T24, T25)
- [ ] Upgrade and rollback leave each skill registered once (T26)
- [ ] The compatibility matrix lists host versions, adapters, model evidence and limitations
