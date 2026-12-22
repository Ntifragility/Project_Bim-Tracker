# Dimension quality validation

The focused Release tests passed, including a 513-occurrence streaming
round trip with dimensions enabled and disabled. The full suite reached
31/39. Eight guarded CLI cases could not exercise their intended path.
The host had insufficient commit left for a 1 GiB worker after the 3 GiB
reserve, even after shutting down the compiler server and retrying without
a build. Keep the guard unchanged. Rerun dotnet test nwd2frag.slnx -c Release
on Windows with adequate commit headroom before release. A full large-model
conversion is still unverified.
