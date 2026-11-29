# R32 installation candidate (PAPER_ONLY)
Source: d2a39618f624530dbb24526881af9364f5a1970a. All 15 runtime files reuse the original Git blobs. Not an accepted production release.
Requires Node.js 22+, authenticated GitHub CLI (or R32_GH_TOKEN), and R32_HELIUS_API_KEY configured outside the repository.
Stop old server, extract ZIP, run START.bat. Keep the existing R32_DATA_DIR or %LOCALAPPDATA%\MemeSniperR32 unchanged. Do not delete the old installation until the new one starts.
Check /api/diag at http://127.0.0.1:3030; pause entries for observation. Existing paper positions may still exit independently. No real orders. Dots stay paused.
