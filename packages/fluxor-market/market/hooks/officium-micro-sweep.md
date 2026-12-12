# officium-micro-sweep: Close a Long Sweep at a Checkpoint

When the loop sweeps an epic, one session builds its checkpoints in order. A long sweep gets slower and more expensive as its context grows. This hook closes the session at a checkpoint boundary once it built enough checkpoints, or once its context grew enough. The loop then restarts the sweep on the same claim in a fresh session. Every checkpoint ends in a commit and a board write, so nothing is lost.

It acts only in a loop session the supervisor launched with the limits, which it does when the loop's config has `microSweep`:

```json
{ "microSweep": { "checkpoints": 3, "tokens": 60000, "roles": ["core-implementer"] } }
```

Outside the loop, or without that setting, it does nothing.
