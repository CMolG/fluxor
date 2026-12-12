package com.javadaba.contexts.fluxor.domain;

/**
 * Thrown by {@code DevicePairingService#claim} when an exchange fails. Three outcomes, and no more:
 * the pairing ran out its time ({@link Reason#EXPIRED}), this client tried too often and must wait
 * ({@link Reason#LOCKED_OUT}, with when to try again), and everything else ({@link Reason#GENERIC}).
 * A wrong PIN, an unknown PIN, a replayed token and an ambiguous PIN collision all share GENERIC, with
 * one constant message: the answer never tells whether a PIN exists for someone else (a direct port of
 * the local bridge's {@code GENERIC_AUTH_ERROR}).
 */
public class PairingClaimException extends RuntimeException {

    /** Why the claim failed, as far as the caller may be told. */
    public enum Reason {
        EXPIRED, LOCKED_OUT, GENERIC
    }

    private final Reason reason;
    private final long retryAfterSeconds;

    public PairingClaimException() {
        this(Reason.GENERIC, 0);
    }

    public PairingClaimException(Reason reason, long retryAfterSeconds) {
        super("Could not pair Fluxor");
        this.reason = reason;
        this.retryAfterSeconds = retryAfterSeconds;
    }

    public Reason reason() {
        return reason;
    }

    /** Seconds until another attempt is allowed; 0 unless {@link Reason#LOCKED_OUT}. */
    public long retryAfterSeconds() {
        return retryAfterSeconds;
    }
}
