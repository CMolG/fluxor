package com.javadaba.contexts.fluxor.application.fakes;

import com.javadaba.contexts.fluxor.domain.FlowVersion;
import com.javadaba.contexts.fluxor.domain.ports.FlowVersionRepository;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** In-memory twin of the flow version store: numbers each flow's releases from 1 and never updates one. */
public final class InMemoryFlowVersionRepository implements FlowVersionRepository {

    private final List<FlowVersion> stored = new ArrayList<>();

    @Override
    public FlowVersion release(UUID flowId, String name, Map<String, Object> definition,
            Map<String, Object> canvas, Instant releasedAt) {
        int number = (int) stored.stream().filter(v -> v.flowId().equals(flowId)).count() + 1;
        FlowVersion version = new FlowVersion(flowId, number, name, definition, canvas, releasedAt);
        stored.add(version);
        return version;
    }

    @Override
    public List<FlowVersion> list(UUID flowId) {
        return stored.stream().filter(v -> v.flowId().equals(flowId))
                .sorted(Comparator.comparingInt(FlowVersion::number).reversed()).toList();
    }
}
