package com.javadaba.contexts.fluxor.domain.ports;

import com.javadaba.contexts.fluxor.domain.FluxorDevice;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface FluxorDeviceRepository {

    void save(FluxorDevice device);

    Optional<FluxorDevice> findById(UUID id);

    Optional<FluxorDevice> findByTokenHash(String tokenHash);

    List<FluxorDevice> findByAccount(UUID accountId);

    /** No-op if the device does not belong to {@code accountId} (never reveal existence). */
    void revoke(UUID id, UUID accountId, Instant revokedAt);

    /** Revokes an active device owned by the account and opens its Undo window. */
    void unlink(UUID id, UUID accountId, Instant revokedAt, Instant undoUntil);

    /** Restores an owned, manually unlinked device while its Undo window is open. */
    boolean restore(UUID id, UUID accountId, Instant now);

    /** Deletes a bounded batch of manual unlinks whose Undo window has closed. */
    int deleteExpiredUnlinks(Instant now);

    /** Throttled by the caller to ~1/min per device -- see {@code FluxorDeviceAuthFilter}. */
    void touchLastSeen(UUID id, Instant lastSeenAt);
}
