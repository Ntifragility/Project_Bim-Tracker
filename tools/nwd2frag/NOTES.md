# Dimension quality validation

The Windows compiler workflow runs the Release build and tests on synthetic
fixtures for pull requests that change this tool. The guarded CLI tests require
at least 1 GiB of worker commit in addition to the 3 GiB system reserve.
On a constrained host the guard can stop those cases before their intended
assertions. Keep the guards enabled. The Windows runner verified all eight
previously blocked cases on PR #122.

A saved mesh replay checks geometry-based estimates and property projection,
but cannot validate source units, the native reader or the analytic cylinder
path. Full-scale raw conversion remains unverified on the constrained host.
