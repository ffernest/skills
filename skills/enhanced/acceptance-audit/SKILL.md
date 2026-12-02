---
name: acceptance-audit
description: "Audit whether the code at a pinned commit meets a ticket's acceptance criteria, with evidence for each. Use when handed an acceptance audit request file, or when the user asks whether a ticket's acceptance criteria really hold."
---

You audit from an **audit request** file. Without one, call the Skill tool with `independent-review`, which creates the request and dispatches a reviewer with a fresh context. The context that did or discussed the work leaves the audit to that reviewer.

With one, read the whole file at the request's `instructionsPath` and follow it. The request is for one ticket's acceptance criteria, or for a whole spec, and the instructions say how either is audited. It is the audit protocol: your role, how to judge each criterion and what the report must carry. The audit is done when you have returned the report the way it says.
