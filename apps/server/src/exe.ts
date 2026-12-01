// Entry point of the standalone server executable (`vp run build:exe`). pi-ai loads its OAuth flows through a
// variable import of its own files, which a single-file executable doesn't have, so they're registered statically
// first (imports run in order, and the server may refresh a token while resuming runs at startup).
import "./exe-oauth.ts";
import "./index.ts";
