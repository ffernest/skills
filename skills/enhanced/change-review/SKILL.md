---
name: change-review
description: "Review one axis (Standards or Spec) of the diff between a pinned base and HEAD, with evidence for each finding. Use when handed a change review request file, or when the user asks whether a diff follows the repo's standards or does what its ticket asked."
---

You review from a **change review request** file. Without one, call the Skill tool with `independent-review`, which creates the requests and dispatches a reviewer with a fresh context for each axis. The context that wrote or discussed the change leaves the review to those reviewers.

With one, read the whole file at the request's `instructionsPath` and follow it. It is the review protocol: your role, your axis, what each finding must carry and what the report must be. Judge only the axis the request names. The review is done when you have returned the report the way it says.
