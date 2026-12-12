package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.FluxorDevice;
import com.javadaba.contexts.fluxor.domain.ports.FluxorDeviceRepository;

import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** In memory, with {@code JdbcFluxorDeviceRepository}'s semantics: revoke is a no-op for another account. */
class FakeDeviceRepository implements FluxorDeviceRepository {
    private final Map<UUID, FluxorDevice> byId = new HashMap<>();
    private final Map<UUID, Instant> undoUntil = new HashMap<>();

    @Override
    public void save(FluxorDevice device) {
        byId.put(device.id(), device);
    }

    @Override
    public Optional<FluxorDevice> findById(UUID id) {
        return Optional.ofNullable(byId.get(id));
    }

    @Override
    public Optional<FluxorDevice> findByTokenHash(String tokenHash) {
        return byId.values().stream().filter(d -> d.tokenHash().equals(tokenHash)).findFirst();
    }

    @Override
    public List<FluxorDevice> findByAccount(UUID accountId) {
        return byId.values().stream().filter(d -> d.accountId().equals(accountId)).toList();
    }

    @Override
    public void revoke(UUID id, UUID accountId, Instant revokedAt) {
        FluxorDevice d = byId.get(id);
        if (d != null && d.accountId().equals(accountId) && d.revokedAt() == null) {
            byId.put(id, new FluxorDevice(d.id(), d.accountId(), d.name(), d.tokenHash(), d.createdAt(),
                    d.lastSeenAt(), revokedAt, d.signInFamily()));
        }
    }

    @Override
    public void unlink(UUID id, UUID accountId, Instant revokedAt, Instant deadline) {
        FluxorDevice d = byId.get(id);
        if (d != null && d.accountId().equals(accountId) && !d.isRevoked()) {
            revoke(id, accountId, revokedAt);
            undoUntil.put(id, deadline);
        }
    }

    @Override
    public boolean restore(UUID id, UUID accountId, Instant now) {
        FluxorDevice d = byId.get(id);
        Instant deadline = undoUntil.get(id);
        if (d == null || !d.accountId().equals(accountId) || deadline == null || deadline.isBefore(now)) {
            return false;
        }
        byId.put(id, new FluxorDevice(d.id(), d.accountId(), d.name(), d.tokenHash(), d.createdAt(),
                d.lastSeenAt(), null, d.signInFamily()));
        undoUntil.remove(id);
        return true;
    }

    @Override
    public int deleteExpiredUnlinks(Instant now) {
        var expired = undoUntil.entrySet().stream()
                .filter(entry -> entry.getValue().isBefore(now))
                .map(Map.Entry::getKey)
                .toList();
        for (UUID id : expired) {
            undoUntil.remove(id);
            byId.remove(id);
        }
        return expired.size();
    }

    @Override
    public void touchLastSeen(UUID id, Instant lastSeenAt) {
        FluxorDevice d = byId.get(id);
        if (d != null) {
            byId.put(id, new FluxorDevice(d.id(), d.accountId(), d.name(), d.tokenHash(), d.createdAt(),
                    lastSeenAt, d.revokedAt(), d.signInFamily()));
        }
    }
}
