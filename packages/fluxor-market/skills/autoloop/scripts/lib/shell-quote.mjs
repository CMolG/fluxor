// One POSIX single-quote helper for every command line the supervisor builds for a shell: the value lands inside
// single quotes, and a quote in it closes them, escapes itself and opens them again (`'\''`).

/** `value` as one POSIX shell word. */
export const quote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;
