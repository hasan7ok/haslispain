# Project architecture

- Use shared generated avatar assets through PixelAvatar and PixelCharacter so profile, auth, rewards, and navigation stay visually consistent when artwork changes.
- Keep the authenticated home as an editorial learning overview composed from existing game-state and culture data, preserving all learning routes.
- Keep theme state centralized in ThemeContext; theme controls consume the shared context so visual selection and applied CSS never diverge.
- Keep Spanish playback in a shared browser-speech controller so all controls share playing, stopping, and error states without adding a paid audio dependency.
- Store supplementary learning preferences per authenticated user through one shared hook; journals remain in their existing cloud table to preserve ownership and saved content.- Sync game state and learning tools to the user_progress table via CloudProgressSync, keeping localStorage as the fast cache, so progress follows the learner across devices.
- Keep academic document parsing/export in a lazy-loaded chat tool; originals stay in browser memory, DOCX translation inserts preserve the original OOXML package, and PDF export is explicitly rasterized to preserve Arabic rendering.
- Academic translation inference runs only in the authenticated translate-document Edge Function behind a server-side enablement flag; temporary database batch claims deduplicate calls and preserve terminal/unknown outcomes without automatic inference replay.
- Scope game caches by authenticated account and cancel stale synchronization before upload; this prevents shared-device progress crossing accounts.
- Validate actual request bytes, atomically consume AI quotas server-side, and reject active OOXML content before extraction or export; this prevents quota races and unsafe preserved documents.
