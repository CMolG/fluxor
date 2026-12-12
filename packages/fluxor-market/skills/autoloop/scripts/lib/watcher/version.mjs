// The watcher's own version, apart from the skill's: it moves only when watch.mjs or
// lib/watcher/** change, so `ensure` can tell a newer installed copy from an older pulled one and keep it.
// `tests/watcher-version.test.mjs` fails when that code changed and this pair did not.
export const WATCHER_VERSION = '1.0.4';
export const WATCHER_CODE_SHA256 = 'f445fcd77bbef81cddd666ea6e32dd5c717997de8641aaf1cee1a0d8a332c8d1';
