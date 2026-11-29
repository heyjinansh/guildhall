# Your workforce

This folder holds **your** specialists and projects. It starts empty: launch
the app (`npm run dev`), and the setup wizard fills it in. You can also add
YAML files by hand; see `demo/workforce/` for complete examples.

```
workforce/
  specialists/   reusable, skill-based agents (and their variants)
  projects/      one file per project: generalist, spec, team, channels
```

Everything you add here is git-ignored, so your personal agents and projects stay
on this machine and never end up in a commit. Runtime data (vaults, memory,
approvals, usage) lives in the also-ignored `.guildhall/` folder.
