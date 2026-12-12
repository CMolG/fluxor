package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.FlowVersion;
import com.javadaba.contexts.fluxor.domain.FluxorException;
import com.javadaba.contexts.fluxor.domain.FluxorFlow;
import com.javadaba.contexts.fluxor.domain.ports.FlowVersionRepository;
import com.javadaba.contexts.fluxor.domain.ports.FluxorFlowRepository;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Releasing a version of a flow (JAVA-2403): the flow as it stands is frozen under the next number, and
 * the list answers every release. A flow that does not compile has no document to freeze, and a flow
 * unchanged since its last release has nothing new to freeze: both answer 409 with the reason.
 */
@ApplicationScoped
public class FlowVersionService {

    private final FluxorFlowRepository flows;
    private final FlowVersionRepository versions;
    private final Clock clock;

    @Inject
    public FlowVersionService(FluxorFlowRepository flows, FlowVersionRepository versions) {
        this(flows, versions, Clock.systemUTC());
    }

    FlowVersionService(FluxorFlowRepository flows, FlowVersionRepository versions, Clock clock) {
        this.flows = flows;
        this.versions = versions;
        this.clock = clock;
    }

    /** {@code POST /fluxor/v1/flows/{id}/versions} (session). */
    public FlowVersion release(UUID accountId, UUID flowId) {
        FluxorFlow flow = requireOwned(accountId, flowId);
        if (flow.definition() == null) {
            throw new FluxorException("flow_not_compilable",
                    "This flow does not compile yet, so there is nothing to release.", 409);
        }
        List<FlowVersion> released = versions.list(flowId);
        if (!released.isEmpty() && released.get(0).definition().equals(flow.definition())) {
            throw new FluxorException("nothing_new_to_release", "This flow has not changed since version "
                    + released.get(0).number() + ". Edit it first.", 409);
        }
        return versions.release(flowId, flow.name(), flow.definition(), flow.canvas(), Instant.now(clock));
    }

    /** {@code GET /fluxor/v1/flows/{id}/versions} (session), newest first. */
    public List<FlowVersion> list(UUID accountId, UUID flowId) {
        requireOwned(accountId, flowId);
        return versions.list(flowId);
    }

    private FluxorFlow requireOwned(UUID accountId, UUID flowId) {
        return flows.findById(flowId)
                .filter(f -> f.accountId().equals(accountId))
                .orElseThrow(() -> new FluxorException("flow_not_found", "Flow not found: " + flowId, 404));
    }
}
