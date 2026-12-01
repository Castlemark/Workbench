# 06: Enable macOS self-update if proven

Status: ready-for-agent

**What to build:** Replace the manual release action with the shared self-update flow on Apple Silicon only if 02 proves a viable path under current ad-hoc signing and normal Gatekeeper enforcement.

**Blocked by:** 02, 05

- [ ] Start only on a positive feasibility result from 02. If no path is proven, do not implement this ticket; 05 is the v1 macOS outcome and Windows/Linux delivery proceeds independently.
- [ ] Use the shared launch/Settings discovery, deferral, consent, progress, release-checksum verification, and quit safeguards. Keep the existing DMG distribution available and produce any required update payload and metadata alongside it.
- [ ] Demonstrate a packaged baseline-to-next upgrade on Apple Silicon without bypassing Gatekeeper or requiring new signing credentials. Verify restart into the new version, quit cancellation, corrupt payload rejection, and recovery from interrupted apply.
