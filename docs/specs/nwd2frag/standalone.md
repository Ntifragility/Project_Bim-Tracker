# Standalone compiler build verification
Own this spec and .github/workflows/nwd2frag.yml. On compiler pull requests
publish the self-contained Windows x64 executable to temporary runner storage.
Verify it starts without a sibling DLL and that its guarded worker rejects
a malformed synthetic input without publishing a manifest. Retain a short-lived
test artifact and SHA-256. No release tags, production deployment or write token.
